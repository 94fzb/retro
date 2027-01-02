// SPDX-License-Identifier: MIT
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readArchive,crc32} from '../src/core/j2me/jar';

function archive(data:Buffer,size=data.length,name='a.png'){
  const filename=Buffer.from(name),offset=30+filename.length+data.length;
  const end=offset+46+filename.length;
  const file=Buffer.alloc(end+22);
  file.writeUInt32LE(0x04034b50);
  file.writeUInt32LE(0x02014b50,offset);
  for(const pos of [14,offset+16]){
    file.writeUInt32LE(crc32(data),pos);
    file.writeUInt32LE(data.length,pos+4);
    file.writeUInt32LE(size,pos+8);
    file.writeUInt16LE(filename.length,pos+12);
  }
  filename.copy(file,30);
  filename.copy(file,offset+46);
  data.copy(file,30+filename.length);
  file.writeUInt32LE(0x06054b50,end);
  file.writeUInt16LE(1,end+8);
  file.writeUInt16LE(1,end+10);
  file.writeUInt32LE(end-offset,end+12);
  file.writeUInt32LE(offset,end+16);
  return file;
}

test('MIDlet flash padding is limited to three FF bytes after a complete ZIP',async()=>{
  const zip=archive(Buffer.from('data'));
  const padded=Buffer.concat([zip,Buffer.alloc(3,255)]);
  assert.equal((await readArchive(padded,undefined,true)).size,1);
  await assert.rejects(readArchive(padded));
  for(const byte of [0,255])await assert.rejects(readArchive(Buffer.concat([padded,Buffer.of(byte)]),undefined,true));
  await assert.rejects(readArchive(Buffer.concat([zip,Buffer.of(0)]),undefined,true));
});

test('only the final IEND byte may be restored after ZIP CRC verification',async()=>{
  const png=Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000049454e44ae4260','hex');
  const zip=archive(png,png.length+1);
  const fixed=(await readArchive(zip,undefined,true)).get('a.png')!;
  assert.deepEqual([...fixed],[...png,130]);
  await assert.rejects(readArchive(zip));
  await assert.rejects(readArchive(archive(png,png.length+1,'a.class'),undefined,true));
  zip[42]^=1;
  await assert.rejects(readArchive(zip,undefined,true),/校验/);
  png[png.length-1]^=1;
  await assert.rejects(readArchive(archive(png,png.length+1),undefined,true),/校验/);
});
