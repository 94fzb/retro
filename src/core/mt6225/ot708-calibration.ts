// SPDX-License-Identifier: MIT
// KN16Z030 component test. The stock settings screen allocates the point
// array, registers the event callback and draws each page on its LCD.
export function startOt708Calibration({cpu, stub, caller, ram, touch, runUntil, read}: {cpu: any; stub: any; caller: any; ram: any; touch: any; runUntil: any; read: any}) {
  const stack = 0x007fc000;
  const scratch = stack - 0x3000;
  const returned = caller + 0xd0;
  stub.setUint32(0x80, 0xe59fd020, true); // ldr sp, [pc, #32]
  stub.setUint32(0x84, 0xe59fc020, true); // ldr ip, [pc, #32]
  stub.setUint32(0x88, 0xe12fff3c, true); // blx ip
  stub.setUint32(0x8c, 0xe59ff01c, true); // ldr pc, [pc, #28]
  stub.setUint32(0xa8, stack, true);
  stub.setUint32(0xb0, returned, true);
  function call(entry: number, first = 0, second = 0, stop = returned) {
    stub.setUint32(0xac, entry | 1, true);
    cpu.start(caller + 0x80, first, second, 0, 0);
    runUntil(stop);
    return cpu.register(0) >>> 0;
  }
  // Use the first language's resource tables. Stop once the firmware has
  // bound them, before the language settings service writes to NVRAM.
  call(0x081bd78c, 0, 0, 0x081bd7dc);
  call(0x082cd5c8); // Initialize native MMI pen events.
  call(0x08224104); // Allocate the auxiliary GDI layer.
  call(0x0816363c); // Enter LCD touch calibration.
  const context = ram.getUint32(0x00543924 + 20, true);
  if (!context || ram.getUint8(0x00543924) !== 1) throw new Error('原厂校准页面初始化未完成');
  function prompt(stage: number) {
    const pointer = call(0x0818c374, 0x2c22 + stage);
    let message = '';
    for (let i = 0; i < 512; i += 2) {
      const unit = read(pointer + i, 2);
      if (!unit) return message.replace(/\s+/g, ' ').trim();
      message += String.fromCharCode(unit);
    }
    throw new Error('原厂校准提示文案缺少结束符');
  }
  let finished = false;
  function tap(x: number, y: number) {
    if (finished) return;
    const previous = ram.getUint8(0x00543924);
    touch.setContact(x, y, true);
    try {
      if (!call(0x08631f70)) throw new Error('原厂驱动未检测到按压');
      call(0x08791638, scratch, scratch + 2);
    } finally {
      touch.setContact(x, y, false);
    }
    const raw = [ram.getUint16(scratch, true), ram.getUint16(scratch + 2, true)];
    if (previous < 4) {
      // Read the callback through the firmware's pen-handler table. The
      // standalone caller delivers a sampled tap directly to this callback.
      const callback = call(0x082cd594, 0);
      if (callback !== 0x0814e7b5) throw new Error('原厂触屏事件回调与该校准页不匹配');
      call(callback);
    } else {
      finished = true;
    }
    return {prompt: finished ? '' : prompt(ram.getUint8(0x00543924)), finished, raw};
  }
  return {prompt: prompt(1), tap};
}
