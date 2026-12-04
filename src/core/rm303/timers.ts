// SPDX-License-Identifier: MIT
// RAP's 8.192 kHz kernel alarm (IRQ 44) and 9.6 MHz event timer (IRQ 36).
// Deadlines are expressed in cycles of the board's nominal 235.2 MHz clock.
export function createTimers(raise: (irq: number) => void, clear: (irq: number) => void) {
  const alarms: {base: number; hz: number; source: number; armed?: boolean; deadline?: number; sample?: number}[] = [
    // MCUSW converts its 5 ms system ticks to compare counts using 5 * 8.192.
    // The separate free-running counter at 0x20040490 uses the full 32.768 kHz.
    { base: 0x20040100, hz: 8192, source: 44 },
    { base: 0x20040180, hz: 9600000, source: 36 },
  ];
  // MCUSW arms the RAP watchdog with 0x50000 ticks and advertises a
  // 10000 ms interval. Both MCUSW and UPDAPP service it by writing zero.
  const watchdog = { period: 0, deadline: Infinity };
  let next = Infinity;
  function schedule() {
    next = Math.min(watchdog.deadline, ...alarms.map(alarm => alarm.armed ? Math.ceil(alarm.deadline! * 235200000 / alarm.hz) : Infinity));
  }
  return {
    nextDeadline() { return next; },
    advance(now: number) {
      if (now < next) return;
      if (now >= watchdog.deadline) return 'watchdog';
      for (const alarm of alarms) {
        if (alarm.armed && Math.floor(now * alarm.hz / 235200000) >= alarm.deadline!) {
          alarm.armed = false;
          raise(alarm.source);
        }
      }
      schedule();
    },
    transfer(operation: string, address: number, width: number, value: number, now: number) {
      if (width !== 4 || operation === 'fetch') return;
      if (address === 0x20040508 || address === 0x20040504) {
        if (operation !== 'write') return;
        if (address === 0x20040508) watchdog.period = value;
        else if (value !== 0) return;
        watchdog.deadline = watchdog.period ? now + Math.ceil(watchdog.period * 235200000 / 32768) : Infinity;
        schedule();
        return true;
      }
      const alarm = alarms[address >= 0x20040180 ? 1 : 0];
      const offset = address - alarm.base;
      const ticks = Math.floor(now * alarm.hz / 235200000);
      if (operation === 'read') {
        if (offset === 0x68) return 0; // No posted compare write outstanding.
        if (offset === 0x28) return alarm.deadline === undefined ? 0 : (alarm.deadline - ticks) >>> 0;
        if (offset === 0x10) return alarm.sample ?? 0;
      } else if (offset === 0x14) {
        alarm.sample = ticks >>> 0;
        return true;
      } else if (offset === 0x28 || (offset === 0x48 && alarm.deadline !== undefined)) {
        clear(alarm.source);
        alarm.deadline = offset === 0x28 ? ticks + value : alarm.deadline! + (value | 0);
        alarm.armed = offset === 0x48 || value !== 0;
        schedule();
        return true;
      }
    },
  };
}
