// SPDX-License-Identifier: MIT
/** Inspect only the constructor. Creating an audio graph needs a user gesture. */
export function browserAudioContext():typeof AudioContext|undefined {
  try {
    if(typeof globalThis.AudioContext==='function')return globalThis.AudioContext;
    const legacy=(globalThis as typeof globalThis & {webkitAudioContext?:typeof AudioContext}).webkitAudioContext;
    if(typeof legacy==='function')return legacy;
  } catch { /* Browser policy may deny access to Web Audio. */ }
}

// Each running phone owns its audio graph. Unlock is called directly from a user gesture.
export class BrowserSpeaker {
  private closed = false;

  constructor(public context: AudioContext | null = null) {}

  async unlock(onOpen?: (context: AudioContext) => void) {
    if (this.closed) return;
    if (!this.context) {
      const Context = browserAudioContext();
      if (!Context) throw new Error('浏览器不支持 Web Audio');
      this.context = new Context();
      onOpen?.(this.context);
    }
    if (this.context.state !== 'running') await this.context.resume();
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    void this.context?.close?.();
    this.context = null;
  }
}
