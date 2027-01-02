// SPDX-License-Identifier: MIT
import type {HandsetAudio} from '../../core/handset/devices';
import type {RuntimeSettingsStore} from './settings';
import {BrowserSpeaker} from './speaker';

interface Voice {
  gain: GainNode;
  start: number;
  guestMs: number;
  oscillators: Set<OscillatorNode>;
}

/** Pass the host's settings to apply live volume and mute to both firmware
 * audio paths. Hosts without a settings store retain their original levels. */
export function createToneOutput(context?: AudioContext, warn: (message: string) => void = console.warn,
  settings?: Pick<RuntimeSettingsStore, 'getSnapshot' | 'subscribe'>): HandsetAudio {
  const speaker = new BrowserSpeaker(context);
  let active: Voice | undefined, recording: AudioBufferSourceNode | undefined, generation = 0;
  const voices = new Set<Voice>();
  let master: GainNode | undefined, unsubscribe: (() => void) | undefined;
  // Subscribe only when the guest first produces sound. Keep every voice
  // on its original timeline while muted, including scheduled tone changes.
  function output(context: AudioContext) {
    if (!settings) return context.destination;
    if (!master) {
      const gain = context.createGain();
      const update = () => {
        const {volume, muted} = settings.getSnapshot().audio;
        gain.gain.setValueAtTime(muted ? 0 : volume / 100, context.currentTime);
      };
      update();
      unsubscribe = settings.subscribe(update);
      gain.connect(context.destination);
      master = gain;
    }
    return master;
  }
  function silence() {
    generation++;
    if (recording) {
      recording.onended = null;
      recording.stop();
      recording.disconnect();
      recording = undefined;
    }
    for (const {oscillators, gain} of voices) {
      for (const osc of oscillators) {
        osc.onended = null;
        osc.stop();
        osc.disconnect();
      }
      gain.disconnect();
    }
    voices.clear();
    active = undefined;
  }
  return {
    unlock: () => speaker.unlock(),
    async playEncoded(bytes: Uint8Array) {
      const context = speaker.context;
      if (context?.state !== 'running') return;
      const request = ++generation;
      try {
        // decodeAudioData takes ownership of the buffer. Keep guest memory intact.
        const buffer = await context.decodeAudioData(new Uint8Array(bytes).buffer);
        if (request !== generation || context.state !== 'running') return;
        recording?.stop();
        const source = context.createBufferSource();
        source.buffer = buffer;
        source.connect(output(context));
        source.onended = () => {
          source.disconnect();
          if (recording === source) recording = undefined;
        };
        recording = source;
        source.start();
      } catch (error) {
        if (request === generation) warn('浏览器无法播放固件音频。' + (error instanceof Error ? error.message : String(error)));
      }
    },
    // The CPU can issue start and stop within the same browser event loop.
    // Keep the firmware's requested interval on the audio timeline.
    tone(frequencies: number[], guestMs: number) {
      const context = speaker.context;
      if (context?.state !== 'running') return;
      const now = context.currentTime;
      let start = now;
      if (active) {
        start = Math.max(now, active.start + Math.max(0, guestMs - active.guestMs) / 1000);
        for (const osc of active.oscillators) osc.stop(start);
        active = undefined;
      }
      if (!frequencies.length) return;
      const gain = context.createGain();
      gain.gain.value = 0.12 / frequencies.length;
      gain.connect(output(context));
      const voice = {gain, start, guestMs, oscillators: new Set<OscillatorNode>()};
      voices.add(voice);
      active = voice;
      for (const frequency of frequencies) {
        const osc = context.createOscillator();
        osc.frequency.value = frequency;
        osc.connect(gain);
        voice.oscillators.add(osc);
        osc.onended = () => {
          osc.disconnect();
          voice.oscillators.delete(osc);
          if (!voice.oscillators.size) { gain.disconnect(); voices.delete(voice); }
        };
        osc.start(start);
      }
    },
    silence,
    close() {
      unsubscribe?.();
      unsubscribe = undefined;
      silence();
      master?.disconnect();
      master = undefined;
      speaker.close();
    },
  };
}
