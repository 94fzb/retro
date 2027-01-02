import assert from 'node:assert/strict';
import test from 'node:test';
import {readResource,readResourceText} from '../src/core/symbian/resources';

// Construct fresh RSC bytes. The terminal offset is also the start of the index.
function fixture(records:number[][],compressed:number[]=[],max=1024){
  let offset=19+Math.ceil(records.length/8);
  const index=offset+records.reduce((n,r)=>n+r.length,0);
  const file=new Uint8Array(index+2*(records.length+1));
  const view=new DataView(file.buffer);
  view.setUint32(0,0x101f4a6b,true);
  view.setUint16(17,max,true);
  for(const n of compressed)file[19+((n-1)>>>3)]|=1<<((n-1)&7);
  for(const [i,bytes] of records.entries()){
    view.setUint16(index+2*i,offset,true);
    file.set(bytes,offset);
    offset+=bytes.length;
  }
  view.setUint16(file.length-2,index,true);
  return file;
}

function scsu(...bytes:number[]){
  return readResourceText(fixture([[bytes.length,...bytes]],[1]),1);
}

test('RSC reads qualified and local IDs, including empty items and nonzero offsets',()=>{
  const records:number[][]=Array.from({length:117},()=>[]);
  records[0]=[4,0,0,0,1,0x90,0x60,0x49];
  records[2]=[1,2,3,4];
  records[116]=[3,0x41,0x42,0x43];
  const file=fixture(records,[117]);
  const storage=new Uint8Array(file.length+7);
  storage.set(file,3);
  const view=storage.subarray(3,3+file.length);
  assert.deepEqual(readResource(view,0x49609001),Uint8Array.from(records[0]));
  assert.equal(readResource(view,2).length,0);
  assert.equal(readResourceText(view,0x49609075),'ABC');
  assert.equal(readResourceText(view,117),'ABC');
  readResource(view,3).fill(0);
  assert.deepEqual(view,file);
  assert.throws(()=>readResource(view,0x49608075),/签名/);
  for(const id of [0,0x49609000,118,1.25,0x100000001])
    assert.throws(()=>readResource(view,id),/编号/);
  // Link values with the top bit set can arrive in a signed or unsigned register.
  records[0][7]=0xc9;
  const high=fixture(records);
  assert.deepEqual(readResource(high,0xc9609003|0),readResource(high,0xc9609003));
});

test('SCSU decodes single-byte windows, Unicode mode and supplementary code points',()=>{
  assert.equal(scsu(0x41,0xe9,0x12,0x91,0x02,0x41),'AéБÁ');
  assert.equal(scsu(0x0e,0x4e,0x2d,0x0f,0x65,0x87,0xf0,0xe0,1,0xe0,0x41),'中文\ue001A');
  assert.equal(scsu(0x18,0xf9,0x81,0x19,0x68,0x80,0x1a,0x08,0x91),'Á\ue000Б');
  assert.equal(scsu(0x0b,1,0xec,0xc2),'🙂');
  assert.equal(scsu(0x0f,0xf1,1,0xec,0xc2),'🙂');
  assert.equal(readResourceText(fixture([[0xff,0xfe,0,0,0x61,0]]),1),'\ufeff\0a');
});

test('RSC interleaves binary and SCSU runs, aligns UTF-16 and resets each window set',()=>{
  const bytes=fixture([
    [3,0x18,0xf9,0x81,1,0x66,1,0x81],
    [0,1,0xfe,1,0x42],
    [0x80,0x80,...Array(128).fill(0x78)],
  ],[1,2,3],256);
  assert.deepEqual([...readResource(bytes,1)],[0xc1,0,0x66,0xab,0x81,0]);
  assert.deepEqual([...readResource(bytes,2)],[0xfe,0xab,0x42,0]);
  assert.equal(readResourceText(bytes,3),'x'.repeat(128));
});

test('RSC reader bounds-checks index, compression, declared output and text records',()=>{
  const file=fixture([[1,2],[0,1]]);
  const view=new DataView(file.buffer);
  assert.throws(()=>readResource(file,0x101),/编号/);
  assert.throws(()=>readResource(file,0x1001),/签名/);
  assert.throws(()=>readResource(file.subarray(0,20),1),/文件长度/);
  view.setUint32(0,0x101f5010,true);
  assert.throws(()=>readResource(file,1),/字典压缩/);
  view.setUint32(0,1,true);
  assert.throws(()=>readResource(file,1),/类型/);
  view.setUint32(0,0x101f4a6b,true);
  view.setUint16(file.length-4,19,true);
  assert.throws(()=>readResource(file,1),/资源偏移/);
  view.setUint16(file.length-2,0xffff,true);
  assert.throws(()=>readResource(file,1),/索引/);
  for(const compressed of [[0x80],[3,65],[1,0x0e],[1,0x0c],[2,0x0f,0xf2],[2,0x18,0],[2,0x18,0xaf]])
    assert.throws(()=>readResource(fixture([compressed],[1]),1),/RSC/);
  assert.throws(()=>readResource(fixture([[1,0x41]],[1],1),1),/声明大小/);
  assert.throws(()=>readResource(fixture([[0,2,0,0]],[1],1),1),/声明大小/);
  assert.throws(()=>readResourceText(fixture([[0]]),1),/偶数/);
  assert.throws(()=>readResourceText(fixture([[0,0xd8]]),1),/编码/);
});
