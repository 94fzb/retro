import assert from 'node:assert/strict';
import test from 'node:test';
import {createCardImage,createSdCard,rm303CardBytes} from '../src/core/handset/sd-card';
import {entries,expandLegacyCard,mountVolume,readCardFile,writeCardFile} from '../src/platform/handset/card-volume';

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
