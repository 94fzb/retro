// SPDX-License-Identifier: MIT
import type {HandsetBattery} from '../handset/devices';

// NOLO's serial controller at 0x20030700. Each transaction selects a
// companion chip and a five-bit register number. Early boot uses 16-bit words.
export function createCbus(powerOff: () => void = () => {}, rtcStore?: Pick<Awaited<ReturnType<typeof import('./flash-store').openFlashStore>>, 'rtc' | 'saveRtc'>,
  browserClock = false, setRetuInterrupt: (high: boolean) => void = () => {}, battery?: HandsetBattery) {
  const control = new Map();
  const setupOffsets = [4, 0x14, 0x2c, 0x30, 0x34, 0x38, 0x3c];
  // Revision readouts for AVilma (1) and Betty (2) on an RM-303 board.
  const chips = new Map([
    [1, new Map([[0, 0x295], [1, 1], [2, 0], [4, 0], [8, 0], [9, 0], [0xd, 0], [0xe, 0]])],
    // Betty starts with no charger or USB cable attached. CCR1 and CCR2
    // are the read/write common controls at 8 and 9.
    [2, new Map([[0, 0xb22], [1, 0], [2, 0], [3, 0xffff], [4, 0], [5, 0], [6, 0], [7, 0], [8, 0], [9, 0], [0xc, 0]])],
  ]);
  // On a fitted battery the SIM holder is accessible to the reader. The
  // driver samples STATUS[13] before registering its interrupts and trying
  // both SIM voltages. An empty holder returns no answer to either reset.
  const fittedBatteryStatus = (1 << 13) | (1 << 8);
  // AVilma's RTC alarm hours/minutes and calibration latches (Retu
  // RTCHMAR and RTCCALR). No alarm has been configured at cold boot.
  const vilma = chips.get(1)!;
  const saved = rtcStore?.rtc;
  vilma.set(5, saved?.alarm ?? 0);
  vilma.set(6, saved?.calibration ?? 1);
  // Amplifiers and the AVilma codec channels start disabled.
  for (const index of [0x18, 0x19, 0x1a, 0x1b, 0x1c, 0x1d, 0x1e, 0x1f]) vilma.set(index, 0);
  let data = 0;
  // Retu/Vilma watchdog counts down in seconds. Start the board with a
  // freshly fed watchdog (Linux retu_wdt uses the same 63-second reload).
  let watchdogDeadline = 63;
  // A new board counts from midnight. The backup oscillator keeps ticking
  // while a saved handset is powered off.
  // Retu RTCDSR holds days/seconds and RTCHMR holds hours/minutes.
  const civilSeconds = (date: Date) => Math.floor(date.getTime() / 1000) - date.getTimezoneOffset() * 60;
  const bootDay = browserClock ? Math.floor(civilSeconds(new Date()) / 86400) : 0;
  const oscillator = (seconds: number) => browserClock ? civilSeconds(new Date()) - bootDay * 86400 : Math.floor(seconds);
  let rtcOffset = browserClock ? 0 : saved ? saved.seconds + Math.max(0, Math.floor((Date.now() - saved.wall) / 1000)) : 0;
  function rtcTime(tick: number) {
    // The eight-bit day register wraps, including a host clock moved backwards.
    const period = 256 * 86400;
    return ((tick + rtcOffset) % period + period) % period;
  }
  function updateInterrupt() {
    setRetuInterrupt(!!(vilma.get(1)! & ~vilma.get(2)!));
  }
  let simDeadline = Infinity;
  let lastSecond = oscillator(0) + rtcOffset;
  function advanceSimTimer(cycles: number) {
    if (cycles >= simDeadline) {
      simDeadline = Infinity;
      vilma.set(1, vilma.get(1)! | (1 << 10));
      updateInterrupt();
    }
  }
  function advanceRtc(seconds: number) {
    const current = oscillator(seconds) + rtcOffset;
    if (current === lastSecond) return;
    // AVilma latches RTC second, minute and day boundaries in IDR. A
    // suspended browser can cross several boundaries before its next slice.
    let events = 1 << 2;
    if (Math.floor(current / 60) !== Math.floor(lastSecond / 60)) events |= 1 << 3;
    if (Math.floor(current / 86400) !== Math.floor(lastSecond / 86400)) events |= 1 << 4;
    lastSecond = current;
    vilma.set(1, vilma.get(1)! | events);
    updateInterrupt();
  }
  function saveRtc(seconds: number) {
    rtcStore?.saveRtc({ seconds: rtcTime(oscillator(seconds)), wall: Date.now(),
      alarm: vilma.get(5)!, calibration: vilma.get(6)! });
  }
  // Starting the machine represents a one-second press of the power key.
  // Its live active-low contact is sampled independently of the event latch.
  let powerKeyHeld = true;
  // The RAP alternate pin group exposes AVilma's codec and SIM loop paths
  // on port 2. SLEEPX shares the SIM return path when Betty routes it there.
  function port2Inputs(mux: number, output: number) {
    const bit = (n: number) => (output >>> n) & 1;
    let inputs = 0;
    if ((vilma.get(0x18)! & 0x10) && (vilma.get(0x19)! & 0x2000)) {
      const route = vilma.get(0x1a)!;
      const channel = (vilma.get(0x18)! >>> 5) & 7;
      if ((mux & 2) && channel === 0 && (route & 0x2000)) inputs |= bit(16) << 16;
      if ((mux & 1) && channel === 4 && (route & 0x1000)) inputs |= bit(15) << 16;
    }
    if (vilma.get(0x0e)! & 0x2000) {
      if ((mux & 12) === 12 && !(vilma.get(0x1c)! & 8) && bit(18)) inputs |= bit(17) << 17;
      if ((mux & 32) && (chips.get(2)!.get(7)! & 0x10)) inputs |= bit(20) << 18;
    }
    return inputs;
  }
  function transfer(operation: string, offset: number, value: number, seconds = 0) {
    if (powerKeyHeld && seconds >= 1) {
      powerKeyHeld = false;
      vilma.set(1, vilma.get(1)! | 1);
      updateInterrupt();
    }
    if (operation === 'read') {
      if (offset === 0x08) return 0; // Synchronous transfers have completed.
      if (offset === 0x20) return data;
      return control.get(offset);
    }
    if (operation !== 'write') return;
    if (setupOffsets.includes(offset)) {
      control.set(offset, value);
      return true;
    }
    if (offset === 0x20) {
      data = value;
      return true;
    }
    if (offset !== 0x18 && offset !== 0x1c) return;
    if (control.get(4) !== 1) return;
    const chip = chips.get(value >>> 6);
    const index = value & 31;
    if (!chip) return;
    if (offset === 0x18 && (value & 32)) {
      if (chip === vilma && index === 0x16) {
        data = fittedBatteryStatus | (powerKeyHeld ? 0 : 1 << 5);
        return true;
      }
      if (chip === vilma && (index === 3 || index === 4)) {
        const elapsed = rtcTime(oscillator(seconds));
        const days = Math.floor(elapsed / 86400) & 255;
        data = index === 3 ? (days << 8) | elapsed % 60
          : (Math.floor(elapsed / 3600) % 24 << 8) | Math.floor(elapsed / 60) % 60;
        return true;
      }
      if (chip === vilma && index === 0x17) {
        data = Math.max(0, Math.ceil(watchdogDeadline - seconds));
        return true;
      }
      // Betty's FR measurement has no charger input on the battery-only board.
      if (chip === chips.get(2) && index === 0x0d) { data = 0; return true; }
      if (!chip.has(index)) return;
      data = chip.get(index)!;
      // AVilma register 8 latches the selected ADC channel in bits 13:10.
      // Channel 1 is the battery identification input. Model a fitted normal
      // battery at midscale, outside the service-resistor ranges.
      if (chip === vilma && index === 8) {
        const channel = (data >>> 10) & 15;
        // Virtual discharge curve. Keep the fitted pack's original full-charge
        // reading and give its voltage input a 20% swing down to empty.
        const sample = channel === 1 ? 512 : channel === 2 ? 0xfc :
          channel === 8 ? Math.round(0x250 * (0.8 + 0.2 * (battery?.read().level ?? 1))) : 0;
        data = (data & ~1023) | sample;
      }
      return true;
    }
    if (offset === 0x1c && !(value & 32) && index !== 0) {
      const bits = control.get(0x2c);
      if (bits === undefined || bits > 15) return;
      const written = data & ((1 << (bits + 1)) - 1);
      if (chip === vilma && index === 0x16) return true; // STATUS is read-only.
      if (chip === vilma && (index === 3 || index === 4)) {
        const now = oscillator(seconds);
        const elapsed = rtcTime(now);
        const high = written >>> 8, low = written & 255;
        if (index === 3 && low < 60) {
          rtcOffset = high * 86400 + (Math.floor(elapsed / 60) % 1440) * 60 + low - now;
        } else if (index === 4 && high < 24 && low < 60) {
          rtcOffset = Math.floor(elapsed / 86400) * 86400 + high * 3600 + low * 60 + elapsed % 60 - now;
        }
        lastSecond = now + rtcOffset;
      } else if (chip === vilma && index === 1) chip.set(1, chip.get(1)! & ~written); // IDR is write-one-to-clear.
      else if (chip === vilma && index === 9) chip.set(9, chip.get(9)! & ~written); // ADC sample flags are write-to-clear.
      else if (chip === vilma && index === 0x17) {
        watchdogDeadline = seconds + (written & 63);
        // S40 writes zero to AVilma's watchdog to cut board power after
        // the user declines startup. Ordinary watchdog feeds are positive.
        if (written === 0) powerOff();
      }
      else {
        chip.set(index, written);
        // The SIM driver arms the AVilma interface timer with the count
        // in 1D and its enable in 1C. Expiry latches IDR bit 10.
        if (chip === vilma && index === 0x1c)
          simDeadline = (written & 0x85) === 0x85 ? Math.ceil((seconds + (vilma.get(0x1d)! || 1) / 32768) * 235200000) : Infinity;
      }
      if (chip === vilma && (index === 1 || index === 2)) updateInterrupt();
      if (chip === vilma && index >= 3 && index <= 6) saveRtc(seconds);
      return true;
    }
  }
  return {
    transfer, port2Inputs, saveRtc, advanceRtc, advanceSimTimer,
    get simDeadline() { return simDeadline; },
    get keypadLight() {
      // S40 gates the keypad independently in CCR2 while fading Betty's 7-bit LED PWM.
      const betty = chips.get(2)!;
      return (betty.get(9)! & 0x81) === 0x81 ? (betty.get(5)! & 127) / 127 : 0;
    },
  };
}
