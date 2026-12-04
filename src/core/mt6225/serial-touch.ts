// SPDX-License-Identifier: MIT
export function createSerialTouch(setPenLine: (high: boolean) => void, pins: {input: number; output: number; clock: number; select: number; busy: number}, xRange: number[], yRange: number[], maxY = 319) {
  let down = false, rawX = 0, rawY = 0;
  let dataIn = 0, dataOut = 0, clock = false;
  let command = 0, commandBits = 0, sample = 0, remaining = 0;

  function setContact(x: number, y: number, pressed: boolean) {
    if (pressed) {
      if (!Number.isFinite(x) || !Number.isFinite(y)) throw new RangeError('无效的触屏坐标');
      rawX = Math.round(xRange[0] + Math.max(0, Math.min(239, x)) * (xRange[1] - xRange[0]) / 239);
      rawY = Math.round(yRange[0] + Math.max(0, Math.min(maxY, y)) * (yRange[1] - yRange[0]) / maxY);
    }
    if (down !== pressed) {
      down = pressed;
      setPenLine(!down);
    }
  }

  function convert(channel: number) {
    if (!down) return 0;
    // The stock pressure check computes X * (Z2 - Z1) / Z1 / 4.
    // A single browser contact models a steady pressure of about 256.
    const z1 = Math.round(rawX / 2);
    switch (channel) {
      case 1: return rawY;
      case 3: return z1;
      case 4: return z1 + 512;
      case 5: return rawX;
      default: return 0;
    }
  }

  function writeOutput(bank: number, value: number) {
    if (bank === (pins.input >>> 4)) dataIn = value >>> (pins.input & 15) & 1;
    if (bank !== (pins.clock >>> 4)) return;
    const nextClock = Boolean(value & (1 << (pins.clock & 15)));
    if (value & (1 << (pins.select & 15))) { // Both boards wire chip select on the clock's GPIO bank.
      commandBits = remaining = dataOut = 0;
    } else if (nextClock && !clock) {
      if (remaining) {
        dataOut = sample >>> --remaining & 1;
      } else if (commandBits || dataIn) { // Commands begin with a set start bit.
        command = (command << 1 | dataIn) & 255;
        if (++commandBits === 8) {
          sample = convert(command >>> 4 & 7);
          remaining = 12;
          commandBits = 0;
        }
      }
    }
    clock = nextClock;
  }

  function readInput(bank: number, value: number) {
    if (bank === (pins.output >>> 4)) {
      const mask = 1 << (pins.output & 15);
      value = (value & ~mask) | (dataOut ? mask : 0);
    }
    if (bank === (pins.busy >>> 4)) value &= ~(1 << (pins.busy & 15));
    return value;
  }
  return {setContact, writeOutput, readInput};
}
