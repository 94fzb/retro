import assert from 'node:assert/strict';
import test from 'node:test';
import {crc32, inflateSync} from 'node:zlib';
import {getPackageIcon} from '../src/core/package-icon';
import {inspectRom} from '../src/core/nes/rom';
import {makeNesFixture} from './nes-fixture';

// Solid teal images, including a 512 × 1 PNG at the allowed edge.
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAgAAAAABCAIAAAAn2YEhAAAAF0lEQVR4nGMUWNDAMApGwSgYBaNg5AEAKssBMlweDEYAAAAASUVORK5CYII=','base64');
const gif=Buffer.from('R0lGODdhAQABAIEAABCggAAAAAAAAAAAACwAAAAAAQABAAAIBAABBAQAOw==','base64');
const bmp=Buffer.from('Qk06AAAAAAAAADYAAAAoAAAAAQAAAAEAAAABABgAAAAAAAQAAADEDgAAxA4AAAAAAAAAAAAAgKAQAA==','base64');

async function checkIcon(icon:Blob|undefined, type:string, bytes:Buffer) {
  assert.ok(icon instanceof Blob);
  assert.equal(icon.type,type);
  assert.deepEqual(Buffer.from(await icon.arrayBuffer()),bytes);
}

test('JAR prefers MIDlet-Icon, then the first MIDlet icon, then the fallback',async()=>{
  const files=new Map([['res/app.png',png],['first.gif',gif]]);
  const midlets=[{icon:'/first.gif'},{icon:'/res/app.png'}];
  const jar={files,midlets,properties:{'midlet-icon':'/res/app.png'}};
  await checkIcon(getPackageIcon(jar,gif),'image/png',png);
  await checkIcon(getPackageIcon({...jar,properties:{}},png),'image/gif',gif);
  files.delete('res/app.png');
  await checkIcon(getPackageIcon(jar,png),'image/gif',gif);
  await checkIcon(getPackageIcon({...jar,files:new Map()},png),'image/png',png);
});

test('MRP matches icon names case-insensitively without guessing from artwork',async()=>{
  const files=new Map([['logo.bmp',bmp],['cover.png',png]]);
  assert.equal(getPackageIcon({files}),undefined);
  await checkIcon(getPackageIcon({files},gif),'image/gif',gif);
  files.set('ICON_Logo.GiF',gif);
  await checkIcon(getPackageIcon({files},png),'image/gif',gif);
  files.delete('ICON_Logo.GiF');
  files.set('Icon.PNG',png);
  await checkIcon(getPackageIcon({files},gif),'image/png',png);
});

test('NES has no embedded icon and accepts only supported fallback images',async()=>{
  const rom=inspectRom(makeNesFixture());
  assert.equal(getPackageIcon(rom),undefined);
  assert.equal(getPackageIcon(rom,bmp),undefined);
  await checkIcon(getPackageIcon(rom,gif),'image/gif',gif);
  await checkIcon(getPackageIcon(rom,png),'image/png',png);
});

test('embedded and fallback icons enforce 512 pixels per edge and 256 KiB',()=>{
  const wide=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAgEAAAABCAIAAADIG+ofAAAAF0lEQVR4nGMUWNDAMApGwSgYBaNgRAIALmEBMsas4mcAAAAASUVORK5CYII=','base64');
  const tall=Buffer.from('R0lGODdhAQABAoEAABCggAAAAAAAAAAAACwAAAAAAQABAgAIJwABCBxIsKDBgwgTKlzIsKHDhxAjSpxIsaLFixgzatzIsaPHjxEDAgA7','base64');
  // Insert a valid PNG text chunk before IEND to vary file size independently of dimensions.
  function padded(size:number) {
    const chunk=Buffer.alloc(size-png.length,0x20);
    chunk.writeUInt32BE(chunk.length-12);
    chunk.write('tEXtNote\0',4);
    chunk.writeUInt32BE(crc32(chunk.subarray(4,-4)),chunk.length-4);
    return Buffer.concat([png.subarray(0,-12),chunk,png.subarray(-12)]);
  }
  const limit=256*1024;
  assert.equal(getPackageIcon({files:new Map()},padded(limit))?.size,limit);
  for(const bytes of [wide,tall,padded(limit+1),png.subarray(0,12),bmp]) {
    const name=bytes===tall?'icon_logo.gif':'icon.png';
    assert.equal(getPackageIcon({files:new Map([[name,bytes]])}),undefined);
    assert.equal(getPackageIcon({files:new Map()},bytes),undefined);
  }
});

// Inspect the generated PNG independently of browser APIs, including the
// zlib checksum, scanline boundaries and byte order of the decoded pixels.
async function pixels(icon: Blob|undefined, w: number, h: number) {
  assert.equal(icon?.type,'image/png');
  const bytes = Buffer.from(await icon!.arrayBuffer());
  assert.equal(bytes.readUInt32BE(16),w);
  assert.equal(bytes.readUInt32BE(20),h);
  for (let p=8; p<bytes.length;) {
    const end = p + 8 + bytes.readUInt32BE(p);
    assert.equal(bytes.readUInt32BE(end),crc32(bytes.subarray(p+4,end)));
    p = end + 4;
  }
  const raw = inflateSync(bytes.subarray(41,41+bytes.readUInt32BE(33)));
  assert.equal(raw.length,(4*w+1)*h);
  return (x:number,y:number) => raw.readUInt32BE(y*(4*w+1)+1+4*x);
}

test('MRP prioritizes an explicit icon over numeric resources, covers and site fallback', async()=>{
  const files=new Map([['cover.bmp',Buffer.alloc(240*320*2)],['9.png',png],['7.gif',gif]]);
  await checkIcon(getPackageIcon({files,appId:7},png),'image/gif',gif);
  files.set('res/App_Icon.PNG',png);
  await checkIcon(getPackageIcon({files,appId:7},gif),'image/png',png);
  files.set('ICON_LOGO.GIF',gif);
  await checkIcon(getPackageIcon({files,appId:7},png),'image/gif',gif);
});

test('MRP restores RGB565 icons, reviewed branding and multipart title screens', async()=>{
  const red = Buffer.from([0,248]), blue = Buffer.from([31,0]);
  const files = new Map([['icon.bmp',Buffer.alloc(32*32*2,red)]]);
  const small = await pixels(getPackageIcon({files}),32,32);
  assert.equal(small(0,0),0xff0000ff);
  files.set('iconsel.bmp',Buffer.alloc(32*32*2,blue));
  assert.equal(getPackageIcon({files}),undefined);
  files.clear();
  files.set('logo.bmp',Buffer.alloc(96*97*2,red));
  assert.equal(getPackageIcon({files}),undefined);
  await pixels(getPackageIcon({files,packageFilename:'IPQQ.mrp'}),95,96);
  files.set('logo.bmp',Buffer.alloc(137*136*2));
  assert.equal(getPackageIcon({files,packageFilename:'IPQQ.mrp'}),undefined);
  files.set('open0.bmp',Buffer.alloc(240*160*2,red));
  assert.equal(getPackageIcon({files,packageFilename:'gxyjbx.mrp'}),undefined);
  files.set('open1.bmp',Buffer.alloc(240*160*2,blue));
  const cover = await pixels(getPackageIcon({files,packageFilename:'gxyjbx.mrp'}),72,96);
  assert.equal(cover(0,47),0xff0000ff);
  assert.equal(cover(0,48),0x0000ffff);
});

test('MRP checks palette dimensions, counts and individual indices, including unsampled pixels',async()=>{
  const data = Buffer.alloc(11+240*320);
  data.set([240,0,64,1,0,2,0,0,248,31,0]);
  data.fill(1,11+240*160);
  const files = new Map([['cover.png',data]]);
  const cover = await pixels(getPackageIcon({files},gif),72,96);
  assert.equal(cover(71,0),0xff0000ff);
  assert.equal(cover(0,95),0x0000ffff);
  data[11]=2;
  await checkIcon(getPackageIcon({files},gif),'image/gif',gif);
  data[11]=0;data[5]=255;data[6]=255;
  assert.equal(getPackageIcon({files}),undefined);
  data[0]=255;data[1]=255;
  assert.equal(getPackageIcon({files}),undefined);
});

test('MRP reads bottom-up BMPs, including padded 8-bit BMP256 files',async()=>{
  const data = Buffer.alloc(64+4*2);
  data.write('BM');data.writeUInt32LE(data.length,2);data.writeUInt32LE(62,10);
  data.writeUInt32LE(40,14);data.writeUInt32LE(2,18);data.writeUInt32LE(2,22);
  data.writeUInt16LE(1,26);data.writeUInt16LE(8,28);data.writeUInt32LE(2,46);
  data.set([255,0,0,0,0,255,0,0],54);
  data.set([0,1,0,0,1,0,0,0],62);
  const files=new Map([['appicon.bmp256',data]]);
  const icon=await pixels(getPackageIcon({files}),2,2);
  assert.equal(icon(0,0),0x00ff00ff);
  assert.equal(icon(0,1),0x0000ffff);
  data.writeUInt32LE(0xffffffff,10);
  assert.equal(getPackageIcon({files}),undefined);
  const rgb = await pixels(getPackageIcon({files:new Map([['icon.bmp',bmp]])}),1,1);
  assert.equal(rgb(0,0),0x10a080ff);
});

test('MRP tiled menu uses complete tiles with valid headers only',async()=>{
  const menu = Buffer.alloc(2+300*515);
  menu.writeUInt16LE(300);
  for (let n=0;n<300;n++) {
    const pos=2+515*n;
    menu.set([16,16,0],pos);
    if (n===299) menu.fill(255,pos+3,pos+515);
  }
  const files=new Map([['menu.tmp',menu]]);
  const icon=await pixels(getPackageIcon({files}),72,96);
  assert.equal(icon(71,95),0xffffffff);
  assert.equal(icon(0,0),0x000000ff);
  menu[2+515*299]=0;
  assert.equal(getPackageIcon({files}),undefined);
});
