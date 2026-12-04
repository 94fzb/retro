// SPDX-License-Identifier: MIT
// ARM and DSP each own a 16-slot ring in RAP shared SRAM. The low half of
// each header publishes that side's producer index, the high half its
// consumer index for the opposite ring. Indices wrap at 32, slots at 16.
const arm = 0x3800, dsp = 0x3c00;
const data = 1, received = 2, space = 4, freed = 8, ready = 16, reset = 32;
const irq = new Map([[received, 19], [freed, 21], [reset, 23]]);
const slot = (base: number, index: number) => base + 4 + 16 * (index & 15);
const next = (index: number) => (index + 1) & 31;

// Optional DSP peer. The ARM executes its own IRQ handlers, allocator and
// PhoNet router.
export function createMdi(ram: DataView, interrupts: Pick<ReturnType<typeof import('./interrupts').createInterrupts>, 'raise' | 'clear'>,
  writeShared?: (offset: number, bytes: number[]) => void, playTone?: (value: number) => void,
  onMtcState?: (state: number) => void, readSharedByte?: (offset: number) => number) {
  let signals = 0, phase = 'off', tx = 0, rx = 0, addressed = 0, linkReplies = 0, measurementReplies = 0;
  let clockBuffer: number | undefined, querying = false, setting = false, clockConfirmed = false;
  let networkRegistration: number | undefined, signalStrengthPercent: number | undefined, registrationPending = false, signalPending = false;
  const networkTransaction = 0x31;
  const occupiedSlots = () => (ram.getUint16(dsp, true) - ram.getUint16(arm + 2, true)) & 31;

  function notify(line: number) {
    signals |= line;
    interrupts.raise(irq.get(line)!);
  }

  function send(words: number[]) {
    const producer = ram.getUint16(dsp, true);
    const pos = slot(dsp, producer);
    words.forEach((word, i: number) => ram.setUint32(pos + 4 * i, word, true));
    ram.setUint16(dsp, next(producer), true);
    rx++;
    notify(received);
  }

  // PN_NETWORK returns status replies in allocated shared blocks.
  // The registration and RSSI transactions have the same counted subblock layout.
  function readNetworkSubblock(at: number, message: number, subblock: number) {
    const offset = ram.getUint32(at + 12, true);
    const size = 6 + ram.getUint16(at + 4);
    if (size < 12 || offset + size > 0x02000000) return;
    const read = (index: number) => readSharedByte!(offset + index);
    if (read(8) !== networkTransaction || read(9) !== message || read(10) !== 0) return;
    const count = read(11);
    let cursor = 12, status;
    for (let i = 0; i < count; i++) {
      if (cursor + 2 > size) return;
      const id = read(cursor), length = read(cursor + 1);
      if (length < 2 || cursor + length > size) return;
      if (id === subblock && length >= 3) status = read(cursor + 2);
      cursor += length;
    }
    return status;
  }

  function drain() {
    const end = ram.getUint16(arm, true);
    let index = ram.getUint16(dsp + 2, true);
    if (end > 31 || index > 31 || ((end - index) & 31) > 16) return;
    while (index !== end) {
      const at = slot(arm, index);
      const control = ram.getUint32(at + 8, true);
      let reply;
      // MCUSW's link monitor sends a short PhoNet resource DA probe to
      // device 7C, with both object IDs and its two payload bytes zero.
      const linkProbe = phase === 'online' && ram.getUint32(at, true) === 0xda007c12 &&
        ram.getUint32(at + 4, true) === 0x00000400 && control === 0x04000000;
      // STServer requests a measurement from DSP object 6. Its receiver
      // reads a big-endian status after message 008A, then reads the
      // measurement only on success. The simulated peer has no measurement.
      const measurement = phase === 'online' && ram.getUint32(at, true) === 0xe6007c12 &&
        ram.getUint16(at + 4) === 6 && ram.getUint8(at + 6) === 6 && (control >>> 8) === 0x06000d;
      if (phase === 'config') {
        // The guest announces a shared buffer and the endian marker.
        if (control !== 0x18010000 || ram.getUint32(at + 4, true) !== 0x01020304) break;
        const size = ram.getUint32(at, true), offset = ram.getUint32(at + 12, true);
        if (writeShared && size >= 24 && offset + size <= 0x02000000) clockBuffer = offset;
        // A synthetic COMM_ISI_VERSION_GET_REQ to PN_COMMGR lets the router
        // learn the DSP address through the same input path as other peers.
        // Descriptor words hold the six-byte header and compact ISI payload.
        reply = [0x107c0012, 0x00000600, 0x0400f001, 0x00000012];
      } else if (linkProbe) {
        // Return the compact message from the DSP to the ARM. The guest
        // cancels its link timeout when this arrives through the RX ring.
        reply = [0xda7c0012, 0x00000400, 0x04000000, 0];
      } else if ((control >>> 24 & 6) === 6) {
        // The sender transferred ownership of a shared block. Return its
        // offset in the deallocation descriptor, slot mask bit 2.
        reply = [0, 0, 0x09020004, ram.getUint32(at + 12, true)];
      }
      // The TIME server replies to our read before we submit the civil date
      // through the same TIME_DATE_SET_REQ used by PC Suite compatible tools.
      const clockReply = ram.getUint32(at, true) === 0x19007c12 && ram.getUint8(at + 6) === 1;
      const setDate = clockReply && querying && (control & 0xffff) === 0x0b42;
      // Reserve both slots before consuming a measurement request. A space
      // notification may retry the same descriptor after the ARM drains RX.
      if (occupiedSlots() + Number(!!reply) + Number(measurement) + Number(setDate) > 16) break;
      index = next(index);
      ram.setUint16(dsp + 2, index, true);
      tx++;
      // MTC_STATE_INFO_IND carries the phone state and transition status.
      if (ram.getUint32(at, true) === 0x1500ff12 && ram.getUint32(at + 4, true) === 0x37000600 &&
          (control >>> 8) === 0x0600c0) onMtcState?.(ram.getUint32(at + 12, true));
      if (linkProbe) linkReplies++;
      if (phase === 'config') phase = 'online';
      else if (ram.getUint8(at + 1) === 0x7c && ram.getUint8(at) === 0x12) addressed++;
      // Audio resource F3, DSP object 6, tone request 00. Consume the
      // payload while the ARM buffer still belongs to this peer.
      if (playTone && ram.getUint32(at, true) === 0xf3007c12 &&
          ram.getUint32(at + 4, true) === 0x45061800 && (control >>> 8) === 0x060000) {
        playTone(ram.getUint32(at + 12, true));
      }
      if (ram.getUint32(at, true) === 0x0a007c12 && ram.getUint8(at + 6) === 0x39 &&
          (control >>> 24 & 6) === 6 && (control & 0xff) === networkTransaction) {
        const message = (control >>> 8) & 0xff;
        if (message === 1 && registrationPending) {
          networkRegistration = readNetworkSubblock(at, message, 0);
          registrationPending = false;
        }
        if (message === 0x0c && signalPending) {
          const strength = readNetworkSubblock(at, message, 4);
          signalStrengthPercent = strength !== undefined && strength <= 100 ? strength : undefined;
          signalPending = false;
        }
      }
      if (reply) send(reply);
      if (setDate) {
        const date = new Date(), year = date.getFullYear();
        const packet = [0x12, 0, 0x7c, 0x19, 0, 18, 0, 1, 0x43, 1, 0, 1, 1, 12, 1, 3,
          year >>> 8, year & 255, date.getMonth() + 1, date.getDate(), date.getHours(), date.getMinutes(), date.getSeconds(), 0];
        writeShared!(clockBuffer!, packet);
        send([0x197c0012, 0x01001200, 0x06000143, clockBuffer!]);
        querying = false;
        setting = true;
      }
      if (clockReply && setting && (control & 0xffff) === 0x0243) {
        setting = false;
        clockConfirmed = true;
      }
      if (measurement) {
        const requester = ram.getUint8(at + 7), transaction = ram.getUint8(at + 8);
        send([0xe67c0012, (6 << 24) | (requester << 16) | 0x0600, 0x04008a00 | transaction, 0x00000100]);
        measurementReplies++;
      }
      notify(freed);
    }
    if (index === end) signals &= ~data;
  }

  return {
    queryNetworkRegistration() {
      if (!readSharedByte || phase !== 'online' || occupiedSlots() > 14) return false;
      // NET_REG_STATUS_GET_REQ from our own PhoNet object 39 to the ARM NET service.
      send([0x0a7c0012, 0x39000600, 0x04000000 | networkTransaction, 0]);
      // NET_RSSI_GET_REQ selects GSM (0) and the current cell (2).
      send([0x0a7c0012, 0x39000600, 0x04000b00 | networkTransaction, 0x0200]);
      registrationPending = signalPending = true;
      return true;
    },
    get signalStrengthPercent() { return signalStrengthPercent; },
    get networkRegistration() { return networkRegistration; },
    syncClock() {
      if (clockBuffer === undefined || setting || phase !== 'online' || occupiedSlots() >= 16) return false;
      send([0x197c0012, 0x01000600, 0x04000a42, 0]);
      querying = true;
      clockConfirmed = false;
      return true;
    },
    get clockConfirmed() { return clockConfirmed; },
    start() {
      for (const source of irq.values()) interrupts.clear(source);
      phase = 'reset';
      networkRegistration = undefined;
      signalStrengthPercent = undefined;
      registrationPending = signalPending = false;
      clockBuffer = undefined;
      querying = setting = clockConfirmed = false;
      signals = 0;
      tx = rx = addressed = linkReplies = measurementReplies = 0;
      notify(reset);
    },
    set(mask: number) {
      signals |= mask;
      if (phase === 'reset' && mask & ready) {
        phase = 'ack';
        signals &= ~ready;
      }
      if ((phase === 'config' || phase === 'online') && mask & (data | space)) {
        signals &= ~space;
        drain();
      }
    },
    clear(mask: number) {
      signals &= ~mask;
      for (const [line, source] of irq) if (mask & line) interrupts.clear(source);
      if (phase === 'ack' && mask & reset) {
        phase = 'config';
        notify(reset);
      }
    },
    get signals() { return signals >>> 0; },
    state() { return { phase, tx, rx, addressed, linkReplies, measurementReplies }; },
  };
}
