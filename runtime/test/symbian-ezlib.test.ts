import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import {constants,deflateRawSync,deflateSync} from 'node:zlib';
import {ArmCpu,RAM_BASE} from '../src/core/mrp/cpu';
import {Ezlib} from '../src/core/symbian/ezlib';
import {Descriptors} from '../src/core/symbian/descriptors';

const wasm=readFile(new URL('../src/core/mrp/arm.wasm',import.meta.url));
const s=RAM_BASE+0x100, version=s+64, input=s+0x100, output=s+0x10000;
const NO_FLUSH=0, FINISH=4, END=1, BUF_ERROR=-5, DATA_ERROR=-3;

async function setup(bits=15) {
  const cpu=await ArmCpu.create(await wasm);
  const lib=new Ezlib(cpu);
  const call=(ordinal:number,arg=0)=>{
    cpu.reg(0,s);
    cpu.reg(1,arg);
    cpu.reg(2,version);
    cpu.reg(3,56);
    return lib.call(ordinal);
  };
  const feed=(bytes:Uint8Array)=>{
    cpu.write(input,bytes);
    cpu.u32(s,input);
    cpu.u32(s+4,bytes.length);
  };
  const inflate=(flush:number,space:number)=>{
    cpu.u32(s+12,output);
    cpu.u32(s+16,space);
    return call(61,flush);
  };
  const take=()=>Buffer.from(cpu.read(output,cpu.u32(s+12)-output));
  cpu.write(version,Buffer.from('1.2.0\0'));
  assert.equal(await call(63,bits),0);
  return {cpu,lib,call,feed,inflate,take};
}

test('CEZDecompressor commits complete binary descriptors and reports buffer and data leaves',async()=>{
  const {cpu,lib}=await setup(),des=new Descriptors(cpu);
  const bytes=Buffer.from(Array.from({length:48000},(_,i)=>i&255));
  const wire=deflateSync(bytes);
  des.initBuf8(input,wire.length);
  des.write8(input,wire.toString('latin1'));
  cpu.reg(0,output);cpu.reg(1,input);
  des.initBuf8(output,bytes.length-1);
  des.write8(output,'old');
  assert.equal(await lib.decompress(des),-11503);
  assert.equal(des.read8(output),'old');
  des.initBuf8(output,bytes.length);
  assert.equal(await lib.decompress(des),0);
  assert.deepEqual(Buffer.from(des.read8(output),'latin1'),bytes);
  des.write8(input,'corrupt');
  assert.equal(await lib.decompress(des),-11502);
  assert.deepEqual(Buffer.from(des.read8(output),'latin1'),bytes);
});

test('EZLib uncompress reads exactly one stored, fixed or dynamic member from an archive extent',async()=>{
  const {cpu,lib}=await setup();
  const bytes=Buffer.from('space 123 中文 planet earth 空'.repeat(200));
  const suffix=Buffer.concat([Buffer.from([2,0,64,0]),deflateSync(Buffer.from('next record'))]);
  for(const options of [{level:0},{strategy:constants.Z_FIXED},{}]){
    const member=deflateSync(bytes,options);
    for(const tail of [suffix.subarray(0,4),suffix.subarray(4)]){
      const extent=Buffer.concat([member,tail]);
      cpu.write(input,extent);
      cpu.fill(output,0x55,bytes.length+4);
      cpu.u32(version,bytes.length);
      cpu.reg(0,output);cpu.reg(1,version);cpu.reg(2,input);cpu.reg(3,extent.length);
      assert.equal(await lib.call(69),0);
      assert.equal(cpu.u32(version),bytes.length);
      assert.deepEqual(Buffer.from(cpu.read(output,bytes.length)),bytes);
      assert.equal(cpu.u32(output+bytes.length),0x55555555);
      assert.deepEqual(Buffer.from(cpu.read(input,extent.length)),extent);
    }
  }
});

test('EZLib uncompress walks non-final blocks and rejects an invalid block before the stream end',async()=>{
  const {cpu,lib}=await setup();
  const data=Buffer.from('final block');
  const wire=deflateSync(data);
  // Insert an empty non-final stored block after the zlib header.
  const extent=Buffer.concat([wire.subarray(0,2),Buffer.from([0,0,0,255,255]),wire.subarray(2),wire]);
  cpu.reg(0,output);cpu.reg(1,version);cpu.reg(2,input);cpu.reg(3,extent.length);
  cpu.u32(version,data.length);
  cpu.write(input,extent);
  assert.equal(await lib.call(69),0);
  assert.deepEqual(Buffer.from(cpu.read(output,data.length)),data);
  for(const byte of [2,5]){ // reserved BTYPE, mismatched NLEN
    const damaged=Buffer.from(extent);
    damaged[byte]^=6;
    cpu.write(input,damaged);
    assert.equal(await lib.call(69),DATA_ERROR);
  }
});

test('EZLib uncompress requires the original Adler-32 immediately after the final block',async()=>{
  const {cpu,lib}=await setup();
  const data=Buffer.from('test record'.repeat(100)),wire=deflateSync(data);
  const bad=Buffer.from(wire);
  bad[bad.length-1]^=1;
  cpu.reg(0,output);cpu.reg(1,version);cpu.reg(2,input);
  cpu.u32(version,data.length+1);
  cpu.fill(output,0x55,data.length);
  for(const inputBytes of [wire.subarray(0,-1),wire.subarray(0,4),Buffer.concat([bad,wire.subarray(-4),wire])]){
    cpu.write(input,inputBytes);
    cpu.reg(3,inputBytes.length);
    assert.equal(await lib.call(69),DATA_ERROR);
    assert.equal(cpu.u32(version),data.length+1);
    assert.deepEqual(Buffer.from(cpu.read(output,data.length)),Buffer.alloc(data.length,0x55));
  }
  cpu.write(input,wire);
  cpu.u32(version,data.length-1);
  cpu.reg(3,wire.length+4);
  assert.equal(await lib.call(69),BUF_ERROR);
  assert.equal(cpu.u32(version),data.length-1);
  assert.deepEqual(Buffer.from(cpu.read(output,data.length)),Buffer.alloc(data.length,0x55));
  cpu.reg(3,0xffffffff);
  await assert.rejects(lib.call(69),/输入超过预算/);
});

test('streaming inflate leaves the next record at next_in across partial drains and reset',async()=>{
  for(const bits of [15,-15]){
    const {cpu,call,feed,inflate,take}=await setup(bits);
    const compress=bits===15?deflateSync:deflateRawSync;
    const original=Buffer.from('a record with a trailer '.repeat(128)),wire=compress(original);
    const next=compress(Buffer.from('next'));
    const cut=5;
    feed(wire.subarray(0,cut));
    assert.equal(await inflate(NO_FLUSH,32),0);
    const blocks=[take()];
    feed(Buffer.concat([wire.subarray(cut),next]));
    for(let i=0;i<128;i++){
      const rc=await inflate(NO_FLUSH,37);
      blocks.push(take());
      assert.equal(cpu.u32(s),input+wire.length-cut);
      assert.equal(cpu.u32(s+4),next.length);
      assert.equal(cpu.u32(s+8),wire.length);
      if(rc===END)break;
      assert.equal(rc,0);
    }
    assert.deepEqual(Buffer.concat(blocks),original);
    assert.equal(cpu.u32(s+20),original.length);
    assert.equal(await call(65),0);
    assert.equal(await inflate(FINISH,16),END);
    assert.deepEqual(take(),Buffer.from('next'));
    assert.equal(cpu.u32(s+4),0);
    if(bits===15){
      assert.equal(await call(65),0);
      wire[wire.length-1]^=1;
      feed(Buffer.concat([wire,next]));
      assert.equal(await inflate(NO_FLUSH,32),DATA_ERROR);
      assert.equal(cpu.u32(s+20),0);
    }
  }
});

test('EZLib crc32 starts with a null buffer and resumes across PNG chunk segments',async()=>{
  const {cpu,lib}=await setup();
  const crc=(seed:number,ptr:number,len:number)=>{
    cpu.reg(0,seed);cpu.reg(1,ptr);cpu.reg(2,len);
    return lib.call(51);
  };
  cpu.write(input,Buffer.from('123456789'));
  assert.equal(await crc(42,0,0),0);
  const first=await crc(0,input,4);
  assert.equal(first,0x9be3e0a3);
  assert.equal(await crc(first,input,0),first);
  assert.equal(await crc(first,input+4,5),0xcbf43926);
  assert.equal(await crc(0,input,9),0xcbf43926);
  await assert.rejects(crc(0,RAM_BASE+cpu.size-1,2),/越界/);
  await assert.rejects(crc(0,input,0xffffffff),/预算/);
});

test('inflateInit_ reads r1/r2 and consumes the zlib trailer only after the last PNG row',async()=>{
  const {cpu,lib,call,feed,inflate,take}=await setup();
  assert.equal(await call(62),0);
  const init=(ptr:number,size:number)=>{
    cpu.reg(0,s);cpu.reg(1,ptr);cpu.reg(2,size);cpu.reg(3,0);
    return lib.call(64);
  };
  assert.equal(await init(version,55),-6);
  assert.equal(await init(0,56),-6);
  cpu.write(version,[50]);
  assert.equal(await init(version,56),-6);
  cpu.write(version,[49]);
  assert.equal(await init(version,56),0);
  assert.equal(await init(version,56),-2);
  const row=65,rows=16;
  const pixels=Buffer.from(Array.from({length:row*rows},(_,i)=>i%153));
  const wire=deflateSync(pixels);
  for(const flush of [1,2,3]){
    feed(wire);
    assert.equal(await call(65),0);
    assert.deepEqual([0,4,8,20,24,48].map(i=>cpu.u32(s+i)),[input,wire.length,0,0,0,1]);
    for(let y=0;y<rows;y++){
      const last=y===rows-1;
      assert.equal(await inflate(flush,row),last?END:0);
      assert.deepEqual(take(),pixels.subarray(y*row,(y+1)*row));
      const consumed=wire.length-(last?0:4);
      assert.deepEqual([0,4,8,16,20].map(i=>cpu.u32(s+i)),
        [input+consumed,wire.length-consumed,consumed,0,(y+1)*row]);
    }
  }
  assert.equal(await call(62),0);
  assert.equal(await call(65),-2);
});

test('inflateReset discards failed and pending streams while retaining raw mode',async()=>{
  const {call,feed,inflate,take}=await setup(-15);
  feed(Uint8Array.of(255));
  assert.equal(await inflate(FINISH,32),DATA_ERROR);
  assert.equal(await call(65),0);
  feed(deflateRawSync(Buffer.alloc(100,17)));
  const decoding=inflate(NO_FLUSH,1);
  assert.equal(await call(65),-2);
  assert.equal(await decoding,0);
  assert.equal(await call(65),0);
  const next=Buffer.from('new member');
  feed(deflateRawSync(next));
  assert.equal(await inflate(FINISH,32),END);
  assert.deepEqual(take(),next);
  assert.equal(await call(62),0);
});

for(const bits of [15,-15]) {
  const pack=bits===15 ? deflateSync : deflateRawSync;
  test('EZLib consumes 8192-byte fragments, drains pending output first and ends once, bits='+bits,
    {timeout:5000},async()=>{
      const {cpu,call,feed,inflate,take}=await setup(bits);
      const bytes=Buffer.alloc(23521);
      for(let i=0;i<bytes.length;i++)bytes[i]=i*73+i%31;
      const wire=pack(bytes,{level:0});
      feed(wire.subarray(0,8192));
      assert.equal(await inflate(NO_FLUSH,20),0);
      const chunks=[take()];
      assert.deepEqual(chunks[0],bytes.subarray(0,20));
      assert.deepEqual([0,4,8,12,16,20].map(i=>cpu.u32(s+i)),[input+8192,0,8192,output+20,0,20]);
      // The user of z_stream may reuse its input buffer immediately.
      feed(wire.subarray(8192,16384));
      assert.equal(await inflate(NO_FLUSH,32768),0);
      chunks.push(take());
      assert.ok(chunks[1].length>0);
      assert.deepEqual([0,4,8].map(i=>cpu.u32(s+i)),[input,8192,8192]);
      assert.equal(await inflate(NO_FLUSH,32768),0);
      chunks.push(take());
      assert.equal(cpu.u32(s+8),16384);
      feed(wire.subarray(16384));
      for(let calls=0;;calls++){
        assert.ok(calls<30,'must make progress');
        const rc=await inflate(NO_FLUSH,512);
        chunks.push(take());
        if(rc===END)break;
        assert.equal(rc,0);
      }
      assert.equal(cpu.u32(s+8),wire.length);
      assert.equal(cpu.u32(s+20),bytes.length);
      assert.deepEqual(Buffer.concat(chunks),bytes);
      assert.equal(await inflate(NO_FLUSH,20),END);
      assert.equal(take().length,0);
      assert.equal(await call(62),0);
      assert.equal(cpu.u32(s+28),0);
      assert.equal(await call(62),-2);
    });

  test('EZLib can finish after a short prefix and retry a small output buffer, bits='+bits,
    {timeout:5000},async()=>{
      const {cpu,feed,inflate,take}=await setup(bits);
      const bytes=Buffer.from('Binary\x00and UTF-8 字符串 '.repeat(1200));
      const wire=pack(bytes);
      feed(wire.subarray(0,1));
      assert.equal(await inflate(NO_FLUSH,128),0);
      assert.equal(await inflate(NO_FLUSH,128),BUF_ERROR);
      assert.equal(cpu.u32(s+20),0);
      feed(wire.subarray(1));
      assert.equal(await inflate(FINISH,31),BUF_ERROR);
      const first=take();
      assert.equal(await inflate(FINISH,bytes.length),END);
      assert.deepEqual(Buffer.concat([first,take()]),bytes);
    });
}

test('EZLib reports a corrupt checksum or truncated finish without committing failed output',async()=>{
  const {cpu,call,feed,inflate}=await setup();
  const incomplete=deflateSync(Buffer.from('unverified'.repeat(4096)));
  const corrupt=Buffer.from(incomplete);
  corrupt[corrupt.length-1]^=0xff;
  for(const [wire,flush] of [[corrupt,NO_FLUSH],[incomplete.subarray(0,-1),FINISH]] as const) {
    feed(wire);
    cpu.fill(output,0x55,64);
    assert.equal(await inflate(flush,64),DATA_ERROR);
    assert.equal(cpu.u32(s+20),0);
    assert.deepEqual(Buffer.from(cpu.read(output,64)),Buffer.alloc(64,0x55));
    assert.equal(await inflate(NO_FLUSH,64),DATA_ERROR);
    assert.equal(await call(62),0);
    assert.equal(await call(63,15),0);
  }
});

test('EZLib bounds memory, rejects unsupported flushes and releases a partially consumed stream',async()=>{
  const {cpu,call,feed,inflate}=await setup();
  const wire=deflateSync(Buffer.alloc(4096,123));
  feed(wire);
  assert.equal(await inflate(5,10),undefined);
  assert.equal(await inflate(FINISH,0),BUF_ERROR);
  assert.equal(cpu.u32(s+4),wire.length);
  cpu.u32(s+12,RAM_BASE+cpu.size-1);
  cpu.u32(s+16,2);
  await assert.rejects(call(61,FINISH),/越界/);
  cpu.u32(s+4,0xffffffff);
  await assert.rejects(inflate(NO_FLUSH,10),/预算/);
  feed(wire);
  const busy=inflate(NO_FLUSH,1);
  assert.equal(await call(62),-2);
  assert.equal(await busy,0);
  assert.equal(await call(62),0);
  assert.equal(await call(63,15),0);
  assert.deepEqual([8,20].map(i=>cpu.u32(s+i)),[0,0]);
  assert.equal(await inflate(NO_FLUSH,10),BUF_ERROR);
  assert.equal(await call(62),0);
  cpu.write(version,[50]);
  assert.equal(await call(63,15),-6);
});

test('EZLib cancels excessive expansion and never exposes a successful partial result', {timeout:5000},async()=>{
  const {cpu,call,feed,inflate}=await setup();
  const compressed=deflateSync(Buffer.alloc(32*1024*1024));
  feed(compressed);
  await assert.rejects(inflate(NO_FLUSH,20),/解压超过预算/);
  assert.equal(cpu.u32(s+20),0);
  assert.equal(await inflate(NO_FLUSH,20),DATA_ERROR);
  assert.equal(await call(62),0);
});
