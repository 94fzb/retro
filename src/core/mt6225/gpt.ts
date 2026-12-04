// SPDX-License-Identifier: MIT
// MT6225 data sheet section 4.8. GPT1/2 share one interrupt and two
// read-to-clear status bits. GPT3 is a free-running counter.
export function createGeneralTimers(cpuTicks: () => number, setInterrupt: (active: boolean) => void) {
  const timers = Array.from({length: 3}, () => ({
    control: 0, interval: 0xffff, prescaler: 4, start: 0, expires: Infinity
  }));
  let pending = 0, nextExpiry = Infinity;
  function period(timer: typeof timers[number]) {
    return (timer.interval + 1) * 26_000_000 * 2 ** timer.prescaler / 16000;
  }
  function schedule() {
    nextExpiry = Math.min(timers[0].expires, timers[1].expires);
  }
  function poll(now: number) {
    if (now < nextExpiry) return;
    const previous = pending;
    for (let index = 0; index < 2; index++) {
      const t = timers[index];
      if (now < t.expires) continue;
      pending |= 1 << index;
      if (t.control & 0x4000) {
        // A new DAT written while running takes effect at reload.
        const duration = period(t);
        t.expires += (1 + Math.floor((now - t.expires) / duration)) * duration;
      } else {
        t.control &= ~0x8000;
        t.expires = Infinity;
      }
    }
    schedule();
    if (!previous && pending) setInterrupt(true);
  }
  function access(offset: number, size: number, value?: number) {
    if (size !== 2 || offset % 4 || offset > 0x24) return;
    const now = cpuTicks();
    poll(now);
    if (offset === 0x10 && value === undefined) {
      const result = pending;
      pending = 0;
      if (result) setInterrupt(false);
      return result;
    }
    if (offset === 0x10) return;
    const t = timers[offset < 8 || offset === 0x14 ? 0 : offset < 0x1c ? 1 : 2];
    if (offset === 0 || offset === 8 || offset === 0x1c) {
      if (value !== undefined) {
        t.control = value & (offset === 0x1c ? 1 : 0xc000);
        t.start = now;
        if (offset !== 0x1c) {
          t.expires = t.control & 0x8000 ? now + period(t) : Infinity;
          schedule();
        }
      }
      return t.control;
    }
    if (offset === 4 || offset === 0xc) {
      if (value !== undefined) t.interval = value & 0xffff;
      return t.interval;
    }
    if (offset === 0x20) {
      if (value === undefined) return t.control ? Math.floor((now - t.start) * 16000 / (26_000_000 * 2 ** t.prescaler)) & 0xffff : 0;
      return;
    }
    if (value !== undefined) t.prescaler = value & 7;
    return t.prescaler;
  }
  return {access, poll, get nextExpiry() { return nextExpiry; }};
}
