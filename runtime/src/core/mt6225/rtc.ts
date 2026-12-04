// SPDX-License-Identifier: MIT
// MT6225 RTC, §4.11. A 32 kHz source drives the 1/8-second dividers and
// calendar. The board clock is expressed in 26 MHz units, including sleep.
export function createRtc(clock: () => number, setIrq?: (active: boolean) => void, initialDate = new Date()) {
  const quantum = 26_000_000 / 8;
  const calendar = new Date(initialDate);
  let eighth = 0, next = clock() + quantum, weekdayOffset = 0;
  let irqEnable = 0, incrementEnable = 0, status = 0, alarmMask = 0;
  const alarm = Uint8Array.of(0, 0, 0, 1, 1, 1, 0);
  const masks = [63, 63, 31, 31, 7, 15, 127];
  function fields() {
    return [calendar.getSeconds(), calendar.getMinutes(), calendar.getHours(), calendar.getDate(),
      (calendar.getDay() + weekdayOffset) % 7 + 1, calendar.getMonth() + 1, (calendar.getFullYear() - 2000) & 127];
  }
  function poll(now: number) {
    while (now >= next) {
      const phase = ++eighth % 8;
      let increments = 512;
      if (!(phase & 1)) increments |= 256;
      if (!(phase & 3)) increments |= 128;
      let triggered = 0;
      if (!phase) {
        const before = fields();
        calendar.setTime(calendar.getTime() + 1000);
        const after = fields();
        for (let i = 0; i < after.length; i++) {
          if (before[i] !== after[i]) increments |= 1 << i;
        }
        if (irqEnable & 1 && after.every((v, i) => (alarmMask & (1 << i)) || v === alarm[i])) triggered |= 1;
      }
      if (irqEnable & 2 && incrementEnable & increments) triggered |= 2;
      if (triggered) {
        status |= triggered;
        if (irqEnable & 4) irqEnable &= ~triggered;
        setIrq?.(true);
      }
      next += quantum;
    }
  }
  function access(offset: number, width: number, value?: number) {
    if (width !== 2 || offset % 4) return;
    poll(clock());
    const write = value !== undefined;
    switch (offset) {
      case 4: {
        if (write) return;
        const pending = status;
        status = 0;
        setIrq?.(false);
        return pending;
      }
      case 8: if (write) irqEnable = value & 7; return irqEnable;
      case 12: if (write) incrementEnable = value & 1023; return incrementEnable;
      case 16: if (write) alarmMask = value & 127; return alarmMask;
    }
    if (offset >= 0x30 && offset <= 0x48) {
      const i = (offset - 0x30) / 4;
      if (write) alarm[i] = value & masks[i];
      return alarm[i];
    }
    const i = (offset - 0x14) / 4;
    if (i < 0 || i > 6) return;
    if (write) {
      const v = value & masks[i];
      switch (i) {
        case 0: calendar.setSeconds(v); break;
        case 1: calendar.setMinutes(v); break;
        case 2: calendar.setHours(v); break;
        case 3: calendar.setDate(v); break;
        case 4: weekdayOffset = (v - 1 - calendar.getDay() + 7) % 7; break;
        case 5: calendar.setMonth(v - 1); break;
        case 6: calendar.setFullYear(2000 + v); break;
      }
    }
    return fields()[i];
  }
  return {access, poll, get nextExpiry() { return next; }};
}
