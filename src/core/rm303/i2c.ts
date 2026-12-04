// SPDX-License-Identifier: MIT
// RAP's HAL_I2C uses the OMAP v1 register layout and IRQ 123. Revision
// 0x36 transfers up to two bytes per DATA access, least significant first.
const nack = 2, done = 4, rx = 8, tx = 16, busy = 0x1000, singleByte = 0x8000;

// The DAC and headphone amplifier keep independent register pointers across a
// repeated START. A controller reset does not reset either chip.
function audioDevices() {
  const codec = new Uint8Array(128);
  // TLV320DAC33 power-up mute and device ID from the Nokia/TI Linux driver.
  function resetCodec() {
    codec.fill(0);
    codec[0x2f] = codec[0x30] = codec[0x45] = codec[0x48] = 0x80;
    codec.set([0xda, 0x33, 3], 0x7d);
  }
  resetCodec();
  let codecPointer = 0, increment = false;
  // TPA6130A2-compatible control interface. S40 first reads all five
  // registers, then selects register 4 to check the amplifier revision.
  const amp = Uint8Array.of(0, 1, 0xc0, 0, 1);
  let ampPointer = 0;
  return new Map([
    [0x19, {
      select(value: number) { codecPointer = value & 127; increment = Boolean(value & 128); },
      byte(value: number|undefined) {
        const reg = codecPointer;
        if (increment) codecPointer = (reg + 1) & 127;
        if (value !== undefined && reg < 0x7d) {
          if (reg === 1 && (value & 128)) resetCodec();
          else codec[reg] = value;
        }
        return codec[reg];
      },
    }],
    [0x60, {
      select(value: number) { ampPointer = value; },
      byte(value: number|undefined) {
        const reg = ampPointer++;
        if (value !== undefined && reg >= 1 && reg <= 3) amp[reg] = value;
        return amp[reg] ?? 0;
      },
    }],
  ]);
}

export function createI2c(interrupts: ReturnType<typeof import('./interrupts').createInterrupts>, now: () => any) {
  const config = new Map();
  const devices = audioDevices();
  let device: any, selectRegister = false;
  let resetDone = true, status = 0, remaining = 0, direction = 0;
  let addressDeadline = Infinity;

  function updateIrq() {
    if (status & config.get(4) & 0x3f) interrupts.raise(123);
    else interrupts.clear(123);
  }
  function reset() {
    for (const offset of [4, 0x14, 0x18, 0x20, 0x24, 0x28, 0x2c, 0x30, 0x34, 0x38]) config.set(offset, 0);
    remaining = status = direction = 0;
    addressDeadline = Infinity;
    updateIrq();
  }
  function completeWord(count: number) {
    remaining -= count;
    config.set(0x18, remaining);
    status &= ~(tx | rx | singleByte);
    if (!remaining) {
      status |= done;
      direction = 0;
      if (config.get(0x24) & 2) {
        config.set(0x24, config.get(0x24) & ~2);
        status &= ~busy;
      }
    } else {
      status |= direction;
      if (direction === rx && remaining === 1) status |= singleByte;
    }
    updateIrq();
  }
  reset();
  function advance(time: number) {
    if (time < addressDeadline) return;
    addressDeadline = Infinity;
    status = (status & ~busy) | nack;
    updateIrq();
  }
  function transfer(operation: string, offset: number, width: number, value: number) {
    if ((width !== 2 && width !== 4) || (offset & 3)) return;
    if (offset === 0x1c) {
      if (!remaining || (direction === tx ? operation !== 'write' : operation !== 'read')) return;
      const count = Math.min(2, remaining);
      let input = 0;
      for (let i = 0; i < count; i++) {
        const output = value >>> (8 * i) & 255;
        if (operation === 'read') input |= device.byte() << (8 * i);
        else if (selectRegister) {
          selectRegister = false;
          device.select(output);
        } else device.byte(output);
      }
      completeWord(count);
      // The revision-0x36 ISR checks SBD *after* reading DATA.
      if (operation === 'read') status = (status & ~singleByte) | (count === 1 ? singleByte : 0);
      return operation === 'read' ? input : true;
    }
    if (operation === 'read') {
      if (offset === 0x00) return 0x36;
      if (offset === 0x08) return status;
      if (offset === 0x10) return Number(resetDone);
      return config.get(offset);
    }
    if (operation !== 'write') return;
    if (offset === 0x08) {
      status &= ~(value & 0x3f);
      if (value & rx) status &= ~singleByte;
      // Acknowledge the old word. The next ready word can already be in DATA.
      if (remaining) {
        status |= direction;
        if (direction === rx && remaining === 1) status |= singleByte;
      }
    } else if (offset === 0x20 && (value & 2)) {
      reset();
      resetDone = false;
    } else if (offset === 0x24) {
      if (value & 1) {
        if (!(value & 0x8000) || !(value & 0x400)) return;
        device = devices.get(config.get(0x2c));
        if (!device) {
          // A retry can start inside the ISR before it acknowledges the
          // preceding NACK. Sample the new address ACK after nine clocks
          // at the virtual bus's nominal 400 kHz (235.2 MHz RAP clock).
          direction = remaining = 0;
          config.set(offset, value & ~3);
          addressDeadline = now() + 5292;
          status = (status & nack) | busy;
          updateIrq();
          return true;
        }
        addressDeadline = Infinity;
        remaining = config.get(0x18);
        config.set(offset, value & 0xfffe);
        direction = value & 0x200 ? tx : rx;
        selectRegister = direction === tx;
        status = busy;
        completeWord(0);
        return true;
      }
      if (value & 2 || !(value & 0x8000)) {
        addressDeadline = Infinity;
        status &= ~(busy | tx | rx | singleByte);
        direction = remaining = 0;
      }
      config.set(offset, value & 0xfffd);
      if (value & 0x8000) resetDone = true;
    } else if (config.has(offset)) config.set(offset, value & 0xffff);
    else return;
    updateIrq();
    return true;
  }
  return { transfer, advance, get deadline() { return addressDeadline; } };
}
