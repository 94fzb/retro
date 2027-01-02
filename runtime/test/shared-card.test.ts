import assert from 'node:assert/strict';
import test from 'node:test';
import {createCardImage,createSdCard,rm303CardBytes} from '../src/core/handset/sd-card';
import {CardImage} from '../src/platform/handset/shared-card';
import {entries,expandLegacyCard,freeCardBytes,mountVolume,readCardFile,writeCardFile} from '../src/platform/handset/card-volume';

test('256 MiB FAT16 capacity matches SDSC CSD and its last addressable sector',()=>{
  const image=createCardImage(new Uint8Array(rm303CardBytes)), card=createSdCard(image);
  const boot=new DataView(image.buffer);
  assert.equal(boot.getUint16(19,true),0);
  assert.equal(boot.getUint32(32,true)*512,rm303CardBytes);
  card.command(55,0);card.command(41,0);card.command(2,0);card.command(3,0);
  const [,mid,low]=card.command(9,65536)!;
  const cSize=((mid&1023)<<2)|(low>>>30);
  assert.equal((cSize+1)*(1<<(((low>>>15)&7)+2))*(1<<((mid>>>16)&15)),image.length);
  card.command(7,65536);
  card.command(24,image.length-512);
  for(let n=0;n<128;n++)card.transfer(4,0x98765432);
  card.command(17,image.length-512);
  assert.equal(card.transfer(4),0x98765432);
  card.command(12,0);
  assert.equal(card.command(17,image.length)![0]>>>31,1);
});

test('expansion preserves a nested long name, full bytes, hidden flag and volume label',async()=>{
  const old=createCardImage(), large=createCardImage(new Uint8Array(rm303CardBytes));
  const original=await mountVolume(old);
  original.setLabel('RETRO');original.mkdir('/旧照片');
  const file='/旧照片/测试 - 2007.bin',bytes=Uint8Array.from({length:140130},(_,n)=>n%241);
  writeCardFile(original,file,bytes);original.chmod(file,2,2);original.unmount();
  await expandLegacyCard(old,large);
  const next=await mountVolume(large);
  try {
    assert.deepEqual(readCardFile(next,file),bytes);
    assert.equal(entries(next,'/旧照片')[0].isHidden,true);
    assert.equal(next.getLabel()[0],'RETRO');
  }finally{next.unmount();}
});

test('sparse card keeps FAT16 geometry, allocates only populated 32 KiB blocks and snapshots queued writes',async()=>{
  const image=new CardImage();
  assert.equal(image.length,rm303CardBytes);
  assert.equal(image.allocatedBytes,65536);
  assert.equal(image.changed,false);
  const offset=32768*16-2;
  assert.deepEqual(image.subarray(offset,offset+6),new Uint8Array(6));
  image.set([12,34,56,78],offset);
  const queued=image.takeChanges();
  image.set([90,23],offset+1);
  assert.deepEqual(image.subarray(offset,offset+4),Uint8Array.of(12,90,23,78));
  assert.deepEqual([...queued.values()].map(block=>[block[0],block[32767]]),[[0,34],[56,0]]);
  assert.equal(image.allocatedBytes,131072);
  assert.throws(()=>image.set([1,2],image.length-1),RangeError);
  assert.throws(()=>image.restore(1,new Uint8Array(32768)));
  assert.throws(()=>image.restore(0,new Uint8Array(12)));
  const controller=createSdCard(image);
  controller.command(7,65536);
  controller.command(25,image.length-1024,2);
  for(let i=0;i<256;i++)controller.transfer(4,12345+i);
  controller.command(18,image.length-1024,2);
  for(let i=0;i<256;i++)assert.equal(controller.transfer(4),12345+i);
  assert.equal(image.allocatedBytes,163840);
});

test('FatFs writes across sparse blocks and reopens the same card with old IndexedDB block keys',async()=>{
  const image=new CardImage(),copy=new CardImage();
  const disk=await mountVolume(image);
  const file=Uint8Array.from({length:300001},(_,i)=>i%241);
  const free=freeCardBytes(disk,image);
  try{
    disk.mkdir('/软件');
    writeCardFile(disk,'/软件/长文件名.bin',file);
    assert.ok(freeCardBytes(disk,image)<free);
  }finally{disk.unmount();}
  for(const [at,data] of image.takeChanges())copy.restore(at,structuredClone(data));
  const loaded=await mountVolume(copy);
  try{
    assert.deepEqual(readCardFile(loaded,'/软件/长文件名.bin'),file);
    assert.ok(copy.allocatedBytes<512*1024);
    assert.equal(copy.changed,false);
  }finally{loaded.unmount();}
});
