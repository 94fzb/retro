import test from 'node:test';
import assert from 'node:assert/strict';
import {createFileSystemNor, createNorChipPort} from '../src/core/mt6225/nor.js';

const spansion = [0x0001, 0x227e, 0x2230, 0x2200];
const toshiba = [0x0098, 0x006f];
const chip = 0x0c000000;

function command(port, base, opcode, target = base + 0xaaa) {
  port(base + 0xaaa, 2, 0xaa);
  port(base + 0x554, 2, 0x55);
  port(target, 2, opcode);
}

test('OT-708 physical chip select returns the IDs of each fitted NOR', () => {
  for (const ids of [toshiba, spansion]) {
    const port = createNorChipPort(chip, chip, ids);
    command(port, chip, 0x90);
    const offsets = [0, 2, 0x1c, 0x1e].slice(0, ids.length);
    assert.deepEqual(offsets.map(offset => port(chip + offset, 2)), ids);
    port(chip, 2, 0xf0);
    assert.equal(port(chip, 2), undefined);
  }
});

test('Spansion exposes the customer words at byte offset 0x100 in sector read mode', () => {
  const port = createNorChipPort(chip, chip, spansion);
  command(port, chip, 0x88);
  assert.equal(port(chip + 0x100, 2), 0xffff);
  assert.throws(() => port(chip, 2), /原厂只读区/);
  command(port, chip, 0x90);
  port(chip, 2, 0);
  assert.equal(port(chip + 0x100, 2), undefined);
});

test('Spansion buffer writes commit on sector confirmation and erase by physical sector', () => {
  const port = createFileSystemNor(0, [[0x20000, 1], [0x8000, 2]], spansion);
  command(port, 0, 0x25, 0x20000);
  port(0x20000, 2, 2); // Three load cycles, including two writes to the same word.
  port(0x20040, 2, 0x2345);
  port(0x20042, 2, 0xf0ff);
  port(0x20040, 2, 0xff0f);
  assert.equal(port(0x20040, 2), 0xffff);
  port(0x20000, 2, 0x29);
  assert.equal(port(0x20040, 2), 0xff0f);
  assert.equal(port(0x20042, 2), 0xf0ff);
  command(port, 0, 0xa0);
  port(0x28040, 2, 0x1234);
  command(port, 0, 0x80);
  command(port, 0, 0x30, 0x20000);
  assert.equal(port(0x20040, 2), 0xffff);
  assert.equal(port(0x28040, 2), 0x1234);
});
