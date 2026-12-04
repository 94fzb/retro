// SPDX-License-Identifier: MIT
// Virtual FIFO channels 11..14, MT6225 §3.4.1.4 and Table 7. Both the
// UART and the access port move individual bytes through the same guest RAM.
export function createUartDma(clock: () => number, memory: (value0: any, value1: number, value2?: number) => void, transmit: (port: number, value1: any) => void, characterCycles: (port: number) => number, setIrq: (active: boolean) => void) {
  const channels = Array.from({length: 4}, () => ({
    control: 0, base: 0, size: 0, threshold: 0, alert: 0, read: 0, write: 0,
    count: 0, started: false, pending: false, condition: false, next: Infinity,
  }));
  let next = Infinity;
  const rx = (c: any) => Boolean(c.control & 0x40000);
  const uart = (c: any) => ((c.control >>> 20 & 31) - 8) >> 1;
  function update(c: any) {
    const condition = c.started && Boolean(c.control & 0x8000) &&
      (rx(c) ? c.count >= c.threshold : c.count <= c.threshold);
    if (condition && !c.condition) c.pending = true;
    c.condition = condition;
    setIrq(channels.some(ch => ch.pending));
    next = Math.min(...channels.map(ch => ch.next));
  }
  function put(c: any, value: number) {
    if (!c.started || !c.size || c.count === c.size) return false;
    memory(c.base + c.write, 1, value & 255);
    c.write = (c.write + 1) % c.size;
    c.count++;
    return true;
  }
  function take(c: any) {
    if (!c.started || !c.count) return;
    const value = memory(c.base + c.read, 1);
    c.read = (c.read + 1) % c.size;
    c.count--;
    return value;
  }
  function poll(now: number) {
    if (now < next) return;
    for (const c of channels) {
      while (c.next <= now) {
        const port = uart(c);
        transmit(port, take(c));
        c.next = c.count ? c.next + characterCycles(port) : Infinity;
      }
      update(c);
    }
  }
  function access(address: number, width: number, value?: number) {
    const writing = value !== undefined;
    poll(clock());
    if (address >= 0x78000000 && address <= 0x78000300 && (address & 255) === 0 && width === 1) {
      const c = channels[(address >>> 8) & 3];
      if (rx(c) === writing) return;
      let out = 0;
      if (writing) {
        if (put(c, value) && c.next === Infinity) c.next = clock() + characterCycles(uart(c));
      } else out = take(c) ?? 0;
      update(c);
      return out;
    }
    if (address === 0x80030000 && !writing && width === 4) {
      return channels.reduce((flags, c, i) => flags | (((+c.started) | (+c.pending << 1)) << ((i + 10) * 2)), 0);
    }
    if (address < 0x80030b00 || address >= 0x80030f00 || address % 4 || (width !== 2 && width !== 4)) return;
    const c = channels[(address - 0x80030b00) >>> 8];
    switch (address & 255) {
      case 0x10: if (writing) { c.threshold = value & 0xffff; update(c); } return c.threshold;
      case 0x14: if (writing) { c.control = value >>> 0; update(c); } return c.control;
      case 0x18:
        if (writing) {
          const start = Boolean(value & 0x8000);
          if (start && !c.started) {
            c.count = c.read = c.write = 0;
            if (uart(c) < 0 || uart(c) > 2) throw new Error('虚拟 FIFO 的 UART 主设备未映射');
          }
          if (!start) c.next = Infinity;
          c.started = start;
          update(c);
        }
        return c.started ? 0x8000 : 0;
      case 0x1c: if (!writing) return c.pending ? 0x8000 : 0; break;
      case 0x20: if (writing) { if (value & 0x8000) c.pending = false; update(c); return 0; } break;
      case 0x2c: if (writing) c.base = value >>> 0; return c.base;
      case 0x30: if (!writing) return c.base + c.write; break;
      case 0x34: if (!writing) return c.base + c.read; break;
      case 0x38: if (!writing) return c.count; break;
      case 0x3c: if (!writing) return (c.count > c.alert ? 4 : 0) | (c.count ? 0 : 2) | Number(c.size > 0 && c.count === c.size); break;
      case 0x40: if (writing) c.alert = value & 0xffff; return c.alert;
      case 0x44: if (writing) c.size = value & 0xffff; return c.size;
    }
  }
  function receive(port: number, byte: number) {
    const c = channels[port];
    if (!c || uart(c) !== port || !rx(c) || !put(c, byte)) return false;
    update(c);
    return true;
  }
  return {access, receive, poll, get nextExpiry() { return next; }};
}
