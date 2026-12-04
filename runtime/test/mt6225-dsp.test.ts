import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createDspIdma} from '../src/core/mt6225/dsp-idma.js';
import {createH888Dsp} from '../src/core/mt6225/h888-dsp.js';

test('DSP IDMA uses program word addresses and a distinct 16-bit data window', () => {
  const port = createDspIdma();
  port(0x6002f000, 4, 0x50ad38);
  port(0x60310000, 4, 0x72ad39);
  port(0x60100000, 2, 0x1234);
  port(0x60310000, 2, 0xabcd);
  assert.equal(port(0x6002f000, 4), 0x50ad38);
  assert.equal(port(0x60310000, 4), 0x72ad39);
  assert.equal(port(0x60100002, 2), 0xabcd);
  assert.equal(port(0x60100000, 2), 0x1234);
});

test('H888 DSP patch handshake consumes descriptors and signals protocol completion', () => {
  const {access, patchTable} = createH888Dsp();
  const exchange = 0x50000000;
  const register = 0x80300000;
  assert.equal(access(exchange, 2), 0);
  access(register, 2, 12);
  access(register, 2, 13);
  assert.equal(access(exchange, 2), 0x5555);
  access(exchange, 2, 0);
  access(exchange + 2, 2, 0x6666);
  const target = 0x4000 + 0x201;
  function stage(header, command) {
    for (const [i, word] of [header, 0x53a1, 0x201, 1].entries()) access(exchange + 0x20 + 2 * i, 2, word);
    access(exchange + 0x260, 2, command);
    assert.equal(access(exchange + 0x260, 2), 0);
  }
  stage(0xa534, 0x1111);
  assert.equal(patchTable.get(target), 0x3453a1);
  assert.equal(access(exchange, 2), 0);
  stage(0x5a34, 0x2222);
  assert.ok(!patchTable.has(target));
  assert.equal(access(exchange, 2), 0x5555);
});

test('H888 frame requests are consumed on DTIRQ and overlays require real IDMA writes', () => {
  const {access, frameInterrupt} = createH888Dsp();
  const shared = 0x50000000, control = 0x80300000;
  access(control, 2, 12);
  access(control, 2, 13);
  access(shared + 0x596, 2, 1);
  assert.equal(access(shared + 0x596, 2), 1);
  frameInterrupt();
  assert.equal(access(shared + 0x596, 2), 0);
  access(shared + 0x45e, 2, 0x8008);
  access(control + 8, 2, 0);
  assert.equal(access(shared + 0xe, 2), 0x8888);
  access(shared + 0xe, 2, 0);
  access(shared + 0x45e, 2, 0);
  access(control + 8, 2, 1);
  assert.equal(access(shared + 0xe, 2), 0);
  access(0x60041000, 4, 0xa02640);
  assert.equal(access(0x60041000, 4), 0xa02640);
  access(control + 8, 2, 1);
  assert.equal(access(shared + 0xe, 2), 0x8888);
});

test('H888 wavetable mailbox consumes RTMIDI words after the WT overlay and bank descriptors are available', () => {
  const reads = [];
  const {access, frameInterrupt} = createH888Dsp((address, size) => {
    reads.push([address, size]);
    return 1;
  });
  const shared = 0x50000000, control = 0x80300000;
  access(control, 2, 12);
  access(control, 2, 13);
  access(shared + 0x24, 4, 0x1000);
  access(shared + 0x28, 4, 0x2000);
  access(shared + 0x34, 4, 0x08001000);
  access(shared + 0xae, 2, 1);
  frameInterrupt();
  assert.equal(access(shared + 0xae, 2), 1);
  access(shared + 0x45e, 2, 0x8008);
  access(control + 8, 2, 0);
  access(0x60041000, 4, 0xa02640);
  access(shared + 0x45e, 2, 0);
  access(control + 8, 2, 1);
  frameInterrupt();
  assert.equal(access(shared + 0xae, 2), 2);
  access(shared + 0x22, 2, 2);
  frameInterrupt();
  assert.equal(access(shared + 0x22, 2), 0);
  assert.deepEqual(reads, [[0x1000, 4], [0x2000, 2], [0x08001000, 2], [0x08001002, 2]]);
  access(shared + 0xae, 2, 3);
  frameInterrupt();
  assert.equal(access(shared + 0xae, 2), 0);
});
