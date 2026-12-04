// SPDX-License-Identifier: MIT
// Each running phone owns its audio graph. Unlock is called directly from a user gesture.
export class BrowserSpeaker {
  private closed = false;

  constructor(public context: AudioContext | null = null) {}

  async unlock(onOpen?: (context: AudioContext) => void) {
    if (this.closed) return;
    if (!this.context) {
      const Context = globalThis.AudioContext ||
        (globalThis as typeof globalThis & {webkitAudioContext?: typeof AudioContext}).webkitAudioContext;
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
