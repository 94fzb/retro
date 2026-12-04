import type {PaRoot} from '../s40/crypto.js';
import type {ArmExports} from './arm-exports';
// SPDX-License-Identifier: MIT
import { createPaCallbacks } from './pa-device.js';

// The startup PA call uses physical DDR pointers. Keep the descriptor
// bytes and the overlapping buffers together as they were at dispatch.
const inDdr = (address: number, size: number) => address >= 0x10000000 && address + size <= 0x12000000;

export function capturePaCrypt(stack: number, translate: (value0: number) => any, dram: (value0: string, address: any, value2: number) => any) {
  if (!Number.isInteger(stack) || stack < 0 || (stack & 3) || stack + 12 > 0x100000000) return;
  const args = [];
  for (let i = 0; i < 3; i++) {
    const address = translate(stack + i * 4);
    if (!inDdr(address, 4) || (address & 3)) return;
    args.push(dram('read', address, 4));
  }
  const [request, response, index] = args;
  if (index !== 1 || !inDdr(request, 24) || !inDdr(response, 12) || ((request | response) & 3)) return;
  const operation = dram('read', request + 2, 1);
  if (operation !== 12) return;
  const input = dram('read', request + 12, 4), length = dram('read', request + 16, 4);
  const capacity = dram('read', request + 20, 4), output = dram('read', response + 4, 4);
  if (!capacity || capacity > 65536 || !inDdr(output, capacity) ||
      input < output || input + length > output + capacity) return;
  // The input is a view into the output. The two descriptor structures
  // are independent allocations and must remain so after relocation.
  if ((request < response + 12 && response < request + 24) ||
      (request < output + capacity && output < request + 24) ||
      (response < output + capacity && output < response + 12)) return;
  const copy = (base: number, size: number) => Uint8Array.from({ length: size }, (_, i) => dram('read', base + i, 1));
  return { index, operation, length, inputOffset: input - output, responseAddress: response, outputAddress: output,
    request: copy(request, 24), response: copy(response, 12), buffer: copy(output, capacity) };
}

// Execute in a separate instance of the board's ARM core. Only the private
// copies are mapped. The diagnostic reports unavailable ROM services to the
// guest. Handset mode supplies the virtual device callbacks at the same slots.
function* executePaCrypt(arm: WebAssembly.Module, unit: any, call: any, dram: (value0: string, value1: any, value2: number, value3: number) => void, root?: PaRoot) {
  const code = 0x10000, globals = 0x20000, params = 0x30100, request = 0x30200;
  const response = 0x30300, table = 0x31000, buffer = 0x40000, stack = 0x70000, callbacks = 0x90000;
  if (unit.code.length > globals - code || unit.initializedData.length + unit.workspaceBytes > params - globals ||
      call.buffer.length > 65536) throw new Error('PA 模块或调用缓冲区超出回放内存');
  const bytes = new Uint8Array(0x80000), view = new DataView(bytes.buffer);
  const word = (a: number, value: number) => view.setUint32(a, value, true);
  // ARM entry: mov sp,r1 / mov r9,r2 / blx r3. Return to address 12.
  [0xe1a0d001, 0xe1a09002, 0xe12fff33].forEach((op, i) => word(4 * i, op));
  bytes.set(unit.code, code);
  bytes.set(unit.initializedData, globals);
  bytes.set(call.request, request);
  bytes.set(call.response, response);
  bytes.set(call.buffer, buffer);
  word(params, request);
  word(params + 4, response);
  word(params + 12, table);
  bytes[params + 16] = 1;
  word(request + 12, buffer + call.inputOffset);
  word(response + 4, buffer);
  for (let i = 0; i < 384; i += 4) word(table + i, callbacks + i + 1);

  function read(address: number, width: number) {
    if (width === 1) return view.getUint8(address);
    if (width === 2) return view.getUint16(address, true);
    return view.getUint32(address, true);
  }
  const initialLength = read(response + 8, 4);
  const rom = new Error('PA called ROM'), returned = new Error('PA returned');
  let slot;
  const bus = {
    fetch(address: number, width: number) {
      if (address === 12) throw returned;
      if (address >= callbacks && address < callbacks + 384) {
        slot = address - callbacks;
        throw rom;
      }
      if (address >= 12 && (address < code || address + width > code + unit.code.length))
        throw new Error('PA 取指超出模块');
      return read(address, width);
    },
    read,
    write(address: number, width: number, value: number) {
      if (address < globals || address + width > stack) throw new Error('PA 写入超出工作内存');
      if (width === 1) view.setUint8(address, value);
      else if (width === 2) view.setUint16(address, value, true);
      else word(address, value);
    },
    configure_mmu() {},
    wait_for_interrupt() { throw new Error('PA 请求了外部中断'); },
  };
  const cpu = new WebAssembly.Instance(arm, { board: bus }).exports as ArmExports;
  cpu.start(0, params, stack, globals, code + 1);
  const ranges = [[request, 24], [response, 12], [buffer, call.buffer.length]];
  const calls = [];
  const invoke = root && createPaCallbacks(root, bytes, globals, unit.initializedData.length + unit.workspaceBytes, buffer, call.buffer.length);
  for (let i = 0; i < 64; i++) {
    try {
      cpu.run(10000);
      break;
    } catch (error) {
      if (error === returned) {
        const status = read(response, 4), length = read(response + 8, 4);
        const lengthChanged = length !== initialLength;
        const bufferChanged = !call.buffer.every((b: number, j: number) => b === bytes[buffer + j]);
        if (dram) {
          if (read(response + 4, 4) !== buffer) throw new Error('PA 更改了输出地址');
          if (bufferChanged) {
            for (let j = 0; j < call.buffer.length; j++)
              if (bytes[buffer + j] !== call.buffer[j]) dram('write', call.outputAddress + j, 1, bytes[buffer + j]);
          }
          if (lengthChanged) dram('write', call.responseAddress + 8, 4, length);
          dram('write', call.responseAddress, 4, status);
        }
        return { calls, returned: cpu.register(0) >>> 0, status, lengthChanged, bufferChanged };
      }
      if (error !== rom) throw error;
      calls.push(slot);
      if (slot === 0xec) {
        const first = cpu.register(0) >>> 0, last = cpu.register(1) >>> 0;
        const inside = first <= last && ranges.some(([base, size]) => first >= base && last < base + size);
        cpu.return_from_service(Number(inside));
      } else if (invoke) {
        const reg = (i: number) => cpu.register(i) >>> 0;
        const sp = reg(13);
        if (sp < buffer + call.buffer.length || sp + 4 > stack) throw new Error('PA 回调栈越界');
        cpu.return_from_service(yield invoke(slot!, reg(0), reg(1), reg(2), reg(3), sp, stack));
      } else if (slot === 0x24) cpu.return_from_service(0);
      else throw new Error('PA 请求了未建模的 ROM 回调 0x' + slot!.toString(16));
    }
  }
  throw new Error('PA 未在回放指令预算内返回');
}

export function runPaCrypt(arm: WebAssembly.Module, unit: any, call: any, dram?: any) {
  return executePaCrypt(arm, unit, call, dram).next().value;
}

export async function runPaCryptOnDevice(arm: WebAssembly.Module, unit: any, call: any, dram: any, root: PaRoot) {
  const program = executePaCrypt(arm, unit, call, dram, root);
  let step = program.next();
  while (!step.done) step = program.next(await step.value);
  return step.value;
}

export function replayPaCrypt(arm: WebAssembly.Module, unit: any, call: any) {
  return runPaCrypt(arm, unit, call);
}
