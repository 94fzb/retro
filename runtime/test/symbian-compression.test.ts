import assert from 'node:assert/strict';
import test from 'node:test';
import {expandE32Payload} from '../src/core/symbian/e32-compression';

const deflate=0x101f7afc;
// Independent MSB-first fixture. A=0, length 3=10, EOS=11, distance 1=0.
function stream(bits:string){
  const header='0000000010000010100100100100100100001010110000100100011011010010000100100';
  return Uint8Array.from((header+bits+'0000000').match(/.{8}/g)!,byte=>parseInt(byte,2));
}

test('E32 DEFLATE supports a literal, EOS and overlapping back-references',()=>{
  assert.deepEqual(expandE32Payload(stream('011'),deflate,1,1),Uint8Array.of(65));
  assert.deepEqual(expandE32Payload(stream('010011'),deflate,4,4),new Uint8Array(4).fill(65));
});

test('E32 decodes unaligned prefixes and distinguishes short final codes from truncation',()=>{
  for(let pad=0;pad<8;pad++){
    const data=stream('0'.repeat(pad+1)+'100'.repeat(20)+'11');
    const size=pad+61;
    assert.deepEqual(expandE32Payload(data,deflate,size,size),new Uint8Array(size).fill(65));
    assert.throws(()=>expandE32Payload(data.subarray(0,-1),deflate,size,size),/截断/);
  }
});

test('E32 rejects invalid distances, truncated tables and mismatched sizes',()=>{
  assert.throws(()=>expandE32Payload(stream('10011'),deflate,3,3),/回溯/);
  assert.throws(()=>expandE32Payload(stream('011'),deflate,2,2),/长度/);
  assert.throws(()=>expandE32Payload(stream('0011'),deflate,1,1),/过长/);
  assert.throws(()=>expandE32Payload(stream('011').slice(0,8),deflate,1,1),/截断/);
  assert.throws(()=>expandE32Payload(stream('011'),deflate,67108865,1),/大小/);
  assert.throws(()=>expandE32Payload(stream('011'),0xdeadbeef,1,1),/压缩类型/);
});
