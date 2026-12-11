// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

test('cached Thumb blocks match every register at budget, branch and fetch-page boundaries', async () => {
  const wasm = await readFile(new URL('../src/core/rm303/arm.wasm', import.meta.url));
  const rom = new Uint16Array(1024).fill(0xe7fe); // b .
  async function core(cached) {
    const misses = [];
    const { instance } = await WebAssembly.instantiate(wasm, { board: {
      fetch(address) { misses.push(address); return rom[address >>> 1]; },
      read: assert.fail, write: assert.fail, configure_mmu() {}, wait_for_interrupt: assert.fail,
    } });
    const cpu = instance.exports;
    const header = new Uint32Array(cpu.memory.buffer, cpu.fetch_cache_address(), 38);
    const tags = new Uint32Array(cpu.memory.buffer, header.byteOffset + header.byteLength, cpu.fetch_cache_slots());
    const code = new Uint16Array(cpu.memory.buffer, tags.byteOffset + tags.byteLength, 512);
    return (pc, limit, fuel, lhs, rhs) => {
      cpu.start(0, 0, rhs, 3, 0);
      cpu.call_thumb(pc, lhs, 1);
      misses.length = 0;
      header.fill(0);
      if (cached) {
        header[1] = fuel;
        tags[0] = 2; // First KiB of privileged flash.
        code.set(rom.subarray(0, 512));
      }
      assert.equal(cached ? cpu.run_cached(limit) : cpu.run(limit), 1);
      return { regs: Array.from({length: 17}, (_, i) => cpu.register(i)), misses: misses.slice() };
    };
  }
  const reference = await core(false), fast = await core(true);
  function compare(pc, limit, fuel = limit, lhs = 0, rhs = 0) {
    const expected = reference(pc, limit, fuel, lhs, rhs);
    const actual = fast(pc, limit, fuel, lhs, rhs);
    assert.deepEqual(actual.regs, expected.regs);
    // No refill in this fixture. Only the first page and its clock budget can be cached.
    let remaining = fuel;
    assert.deepEqual(actual.misses, expected.misses.filter(addr => addr >= 1024 || remaining-- <= 0));
  }
  for (const op of [0x0008, 0x0808, 0x1008, 0x07c8, 0x17c8, 0x1840, 0x1a40,
    0x3001, 0x3801, 0x2801, 0x4348, 0x4288, 0x4248, 0x42c8, 0x4388]) {
    rom.set([0x2800, op]); // Start with carry set, including for zero shifts and MUL.
    for (const value of [0, 1, 0x7fffffff, 0x80000000, 0xffffffff]) {
      compare(0, 2, 2, value, 1);
      compare(0, 2, 2, 1, value);
    }
  }
  // SUBS/BNE backwards, BL forwards, BX LR, B forwards, then BL backwards.
  rom.set([0x3801, 0xd1fd, 0xf000, 0xf802, 0xe002, 0xe7fe, 0x3101, 0x4770, 0xf7ff, 0xfffc]);
  for (let limit = 2; limit <= 24; limit++) compare(0, limit, limit, 3);
  rom.set([0x3001, 0x3001, 0x3001, 0x3001], 510);
  compare(1020, 4); // Cross an unmapped fetch-cache page.
  compare(1020, 4, 1); // Timer deadline before the page boundary.
});

test('cached Thumb loads and stores match the decoder for all addressing modes and alignments', async () => {
  const wasm = await readFile(new URL('../src/core/rm303/arm.wasm', import.meta.url));
  let instruction;
  async function core() {
    const calls = [];
    const { instance } = await WebAssembly.instantiate(wasm, { board: {
      fetch: () => instruction,
      read(address, width, privileged) {
        calls.push([address, width, privileged]);
        return 0x89abcdef;
      },
      write(...args) { calls.push(args); },
      configure_mmu() {}, wait_for_interrupt: assert.fail,
    } });
    return { cpu: instance.exports, calls };
  }
  const reference = await core(), fast = await core();
  for (let op = 0x4800; op < 0xa000; op += 0x200) {
    for (let alignment = 0; alignment < 4; alignment++) {
      instruction = op | 0x4a;
      for (const [index, { cpu, calls }] of [reference, fast].entries()) {
        calls.length = 0;
        cpu.start(0, 0, 0x1010 + alignment, 0x89fedcba, 0x3000);
        cpu.call_thumb(2, 1, 0);
        assert.equal(index ? cpu.run_cached(1) : cpu.run(1), 1);
      }
      assert.deepEqual(fast.calls, reference.calls);
      for (const reg of [0, 1, 2, 3, 13, 15, 16]) {
        assert.equal(fast.cpu.register(reg), reference.cpu.register(reg), instruction.toString(16));
      }
    }
  }
});

test('ARM halfword transfers match the decoder in cached RAM and on the board bus', async () => {
  const wasm = await readFile(new URL('../src/core/rm303/arm.wasm', import.meta.url));
  const program = [
    0xe1e102b4, // strh r0,[r1,#0x24]!
    0xe01130b2, // ldrh r3,[r1],-r2
    0x01c130b0, // strheq r3,[r1] (condition false)
    0xe18130b2, // strh r3,[r1,r2]
    0xe05130b4, // ldrh r3,[r1],#-4
  ];
  async function execute(cached, mapped, alignment) {
    const bus = [];
    const { instance } = await WebAssembly.instantiate(wasm, { board: {
      fetch: pc => program[pc / 4],
      read(address, width) {
        assert.equal(width, 2);
        bus.push(['read', address]);
        return ram.getUint16(address - 1024, true);
      },
      write(address, width, value) {
        assert.equal(width, 2);
        bus.push(['write', address, value]);
        ram.setUint16(address - 1024, value, true);
      },
      configure_mmu() {}, wait_for_interrupt: assert.fail,
    }});
    const cpu = instance.exports, base = cpu.dram_address(), memory = cpu.memory.buffer;
    const ram = new DataView(memory, base, 128);
    const slots = cpu.fetch_cache_slots();
    const header = new Uint32Array(memory, cpu.fetch_cache_address(), 38);
    const tags = new Uint32Array(memory, header.byteOffset + header.byteLength, slots);
    const code = new Uint32Array(memory, tags.byteOffset + tags.byteLength, slots * 256);
    const ramTags = new Uint32Array(memory, code.byteOffset + code.byteLength, slots * 2);
    cpu.start(0, 0x89abcdef, 1024 + alignment, 6, 0);
    header[1] = program.length;
    tags[0] = 2;
    code.set(program);
    if (mapped) ramTags[2] = ramTags[3] = 4; // Privileged read/write of the second KiB.
    assert.equal(cached ? cpu.run_cached(program.length) : cpu.run(program.length), 1);
    return {bus, bytes: Array.from(new Uint8Array(memory, base, 128)),
      regs: Array.from({length: 17}, (_, i) => cpu.register(i))};
  }
  for (const alignment of [0, 1]) {
    const reference = await execute(false, false, alignment);
    for (const mapped of [false, true]) {
      const result = await execute(true, mapped, alignment);
      assert.deepEqual(result.regs, reference.regs);
      assert.deepEqual(result.bytes, reference.bytes);
      assert.deepEqual(result.bus, mapped ? [] : reference.bus);
    }
  }
});

test('ARMv5 STRD and LDRD transfer both registers in order and apply writeback', async () => {
  const memory = new DataView(new ArrayBuffer(256));
  const transfers = [];
  const program = [
    0xe1c200f8, // strd r0,r1,[r2,#8]
    0x01c200f0, // strdeq r0,r1,[r2] (condition false)
    0xe1e240d8, // ldrd r4,r5,[r2,#8]!
    0xe00240f3, // strd r4,r5,[r2],-r3
    0xe18260d3, // ldrd r6,r7,[r2,r3]
  ];
  const wasm = await readFile(new URL('../src/core/rm303/arm.wasm', import.meta.url));
  const { instance } = await WebAssembly.instantiate(wasm, { board: {
    fetch: address => program[address / 4],
    read(address, width) {
      transfers.push(['read', address, width]);
      return memory.getUint32(address, true);
    },
    write(address, width, value) {
      transfers.push(['write', address, width]);
      memory.setUint32(address, value, true);
    },
    wait_for_interrupt() {}, configure_mmu() {},
  } });
  const cpu = instance.exports;
  cpu.start(0, 0x12345678, 0x87654321, 128, 8);
  for (const _ of program) assert.equal(cpu.run(1), 1);
  assert.deepEqual(transfers, [
    ['write', 136, 4], ['write', 140, 4], ['read', 136, 4], ['read', 140, 4],
    ['write', 136, 4], ['write', 140, 4], ['read', 136, 4], ['read', 140, 4],
  ]);
  assert.deepEqual([2, 4, 5, 6, 7].map(i => cpu.register(i) >>> 0), [
    128, 0x12345678, 0x87654321, 0x12345678, 0x87654321,
  ]);
});

test('ARM immediate logical instructions preserve carry for a zero rotation', async () => {
  const wasm = await readFile(new URL('../src/core/rm303/arm.wasm', import.meta.url));
  const program = new Uint32Array(3);
  const { instance } = await WebAssembly.instantiate(wasm, { board: {
    fetch: address => program[address / 4], read: assert.fail, write: assert.fail,
    configure_mmu() {}, wait_for_interrupt: assert.fail,
  } });
  const cpu = instance.exports;
  const header = new Uint32Array(cpu.memory.buffer, cpu.fetch_cache_address(), 38);
  const tags = new Uint32Array(cpu.memory.buffer, header.byteOffset + header.byteLength, cpu.fetch_cache_slots());
  const code = new Uint32Array(cpu.memory.buffer, tags.byteOffset + tags.byteLength, program.length);
  for (const cached of [false, true]) {
    for (const op of [0, 1, 8, 9, 12, 13, 14, 15]) {
      for (const [input, immediate, carry] of [[81, 0xc0, 1], [0, 0xc0, 0], [0, 0x102, 1], [81, 0x104, 0]]) {
        // CMP sets carry from the image height. A following STRLO/MOVLO
        // clamps it to one only if carry is still clear after the logical op.
        const firstOperand = op === 13 || op === 15 ? 0 : 1;
        const logical = 0xe2100000 | (op << 21) | (firstOperand << 16) | immediate;
        program.set([0xe3500001, logical, 0x33a02001]);
        cpu.start(0, input, 0, 81, 0);
        if (cached) {
          header[1] = 3;
          tags[0] = 2;
          code.set(program);
        }
        assert.equal(cached ? cpu.run_cached(3) : cpu.run(3), 1);
        assert.equal((cpu.register(16) >>> 29) & 1, carry);
        assert.equal(cpu.register(2), carry ? 81 : 1);
      }
    }
  }
});

test('ARMv5TE fixed-point multiply uses signed halves and preserves a sticky overflow flag', async () => {
  const wasm = await readFile(new URL('../src/core/rm303/arm.wasm', import.meta.url));
  const program = [
    0xe1640180, // smulbb r4,r0,r1
    0xe16501e0, // smultt r5,r0,r1
    0xe12601a0, // smulwb r6,r0,r1
    0xe12721c0, // smlawt r7,r0,r1,r2
    0xe1083180, // smlabb r8,r0,r1,r3
    0x016401e0, // smultteq r4,r0,r1 (condition false)
    0xe14541a0, // smlaltb r4,r5,r0,r1
  ];
  const { instance } = await WebAssembly.instantiate(wasm, { board: {
    fetch: address => program[address / 4], read: assert.fail, write: assert.fail,
    wait_for_interrupt: assert.fail, configure_mmu() {},
  } });
  const cpu = instance.exports;
  cpu.start(0, 0xfffe0003, 0x0004fffb, 100, 0x80000000);
  for (const [reg, expected] of [[4,-15], [5,-8], [6,9], [7,92], [8,0x7ffffff1], [4,-15]]) {
    assert.equal(cpu.run(1), 1);
    assert.equal(cpu.register(reg), expected);
  }
  assert.equal(cpu.run(1), 1);
  assert.deepEqual([cpu.register(5), cpu.register(4)], [-8, -5]);
  assert.ok(cpu.register(16) & (1 << 27));
});

test('a DACR write takes effect at the next fetch on the current cached page', async () => {
  const wasm = await readFile(new URL('../src/core/rm303/arm.wasm', import.meta.url));
  const misses = [];
  const { instance } = await WebAssembly.instantiate(wasm, { board: {
    fetch(pc) { misses.push(pc); return 0xe3a01007; }, // mov r1,#7
    read: assert.fail, write: assert.fail, configure_mmu() {}, wait_for_interrupt: assert.fail,
  } });
  const cpu = instance.exports;
  const slots = cpu.fetch_cache_slots(), memory = cpu.memory.buffer;
  const header = new Uint32Array(memory, cpu.fetch_cache_address(), 38);
  const tags = new Uint32Array(memory, header.byteOffset + header.byteLength, slots);
  const code = new Uint32Array(memory, tags.byteOffset + tags.byteLength, 256 * slots);
  const masks = new Uint32Array(memory, code.byteOffset + code.byteLength + 4 * slots * 4, slots);
  const domains = new Uint32Array(memory, cpu.domain_access_address(), 1);
  cpu.start(0, 0, 0, 0, 0);
  domains[0] = 1;
  header[1] = 2;
  tags[0] = 2;
  masks[0] = 1;
  code.set([0xee030f10, 0xe3a010ff]); // mcr p15,0,r0,c3,c0,0 / mov r1,#255
  assert.ok(cpu.run_cached(2));
  assert.deepEqual(misses, [4]);
  assert.equal(domains[0], 0);
  assert.equal(cpu.register(1), 7);
});

test('LDM exception returns use the restored CPSR to align the PC', async () => {
  const wasm = await readFile(new URL('../src/core/rm303/arm.wasm', import.meta.url));
  const program = [0xe16ff000, 0xe8f18004]; // MSR SPSR_fsxc,r0; LDMIA r1!,{r2,pc}^
  for (const [flags, address, aligned] of [[0x33, 0x103, 0x102], [0x33, 0x102, 0x102], [0x13, 0x103, 0x100]]) {
    const {instance} = await WebAssembly.instantiate(wasm, {board: {
      fetch: pc => program[pc / 4],
      read: pc => pc === 0x80 ? 0x1234 : address, write: assert.fail,
      configure_mmu() {}, wait_for_interrupt: assert.fail,
    }});
    const cpu = instance.exports;
    cpu.start(0, flags, 0x80, 0, 0);
    assert.equal(cpu.run(2), 1);
    assert.equal(cpu.register(1), 0x88);
    assert.equal(cpu.register(2), 0x1234);
    assert.equal(cpu.register(15), aligned);
    assert.equal(cpu.register(16) & 0x3f, flags);
  }
});
