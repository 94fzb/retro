import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import {ArmCpu,RAM_BASE} from '../src/core/mrp/cpu';
import {Bitmaps,type BitmapMemory} from '../src/core/symbian/bitmaps';
import {Display} from '../src/core/symbian/display';

const wasm=readFile(new URL('../src/core/mrp/arm.wasm',import.meta.url));
const first=RAM_BASE+0x100, second=first+0x40, size=second+0x40, point=size+8, out=point+8;
async function setup(virtual?:(type:string,slot:number)=>number,mappings?:BitmapMemory) {
  const cpu=await ArmCpu.create(await wasm);
  let next=RAM_BASE+0x1000;
  const maps=new Bitmaps(cpu,length=>{
    const p=next;
    next+=Math.ceil(length/8)*8;
    cpu.fill(p,0,length);
    return p;
  },virtual,undefined,mappings);
  function call(library:string, n:number, ...args:number[]) {
    for (let i=0;i<4;i++) cpu.reg(i,args[i]??0);
    return maps.call(library,n);
  }
  const fbs=(n:number,...args:number[])=>call('fbscli.dll',n,...args);
  const gdi=(n:number,...args:number[])=>call('bitgdi.dll',n,...args);
  function create(ptr:number,width:number,height:number,mode:number) {
    cpu.u32(size,width);cpu.u32(size+4,height);
    return fbs(26,ptr,size,mode);
  }
  function pixel(ptr:number,x:number,y:number,device=false) {
    cpu.u32(point,x);cpu.u32(point+4,y);
    cpu.u32(out,0x98765432);
    assert.equal(device ? gdi(183,ptr,out,point) : fbs(132,ptr,out,point),0);
    return cpu.u32(out);
  }
  assert.equal(fbs(31,first),first);
  assert.equal(fbs(32,second),second);
  return {cpu,call,fbs,gdi,create,pixel,maps};
}

test('FBS DataAddress releases mapped pixels on resize and the last shared reference only',async()=>{
  const released:number[]=[];
  let next=RAM_BASE+0x20000;
  const {cpu,fbs,gdi,create}=await setup(undefined,{
    allocate:length=>{const address=next;next+=length;return address;},
    free:address=>released.push(address),
  });
  assert.equal(create(first,32,24,8),0);
  const old=fbs(108,first)!;
  assert.equal(old,RAM_BASE+0x20000);
  assert.equal(fbs(30,second,fbs(130,first)!),0);
  assert.equal(fbs(108,second),old);
  const device=gdi(44,first)!;
  assert.equal(fbs(15,first,7),0);
  assert.equal(fbs(108,first),old);
  cpu.u32(size,64);
  assert.equal(fbs(27,second,size),0);
  assert.deepEqual(released,[old]);
  const current=fbs(108,first)!;
  assert.notEqual(current,old);
  assert.equal(fbs(25,first),0);
  assert.equal(fbs(34,second),0);
  assert.deepEqual(released,[old]);
  assert.equal(gdi(48,device),0);
  assert.deepEqual(released,[old,current]);
});

test('CFbsBitmap Resize preserves packed rows and shared handles and invalidates pending conversions',async()=>{
  const {cpu,fbs,gdi,create,maps,pixel}=await setup();
  function resize(w:number,h:number){
    cpu.u32(size,w);cpu.u32(size+4,h);
    return fbs(27,first,size);
  }
  assert.equal(resize(3,2),-2);
  assert.equal(create(first,3,2,1),0);
  const handle=fbs(130,first)!;
  assert.equal(fbs(30,second,handle),0);
  const device=gdi(44,second)!;
  const original=maps.bitmapSource(first)!.identity;
  const ptr=fbs(108,first)!;
  cpu.u32(ptr,0xfffffffd);
  assert.equal(resize(-1,2),-6);
  assert.equal(resize(0x7fffffff,2),-40);
  assert.equal(resize(3,2),0);
  assert.equal(maps.bitmapSource(first)!.identity,original);
  assert.equal(resize(35,3),0);
  assert.equal(fbs(130,first),handle);
  assert.equal(maps.bitmapTarget(second,original),undefined);
  assert.equal(fbs(225,second),8);
  assert.equal(pixel(device,2,1,true),0xffffffff);
  const expanded=fbs(108,second)!;
  assert.deepEqual(Array.from({length:6},(_,i)=>cpu.u32(expanded+4*i)),[5,0,7,0,0,0]);
  assert.equal(resize(2,1),0);
  assert.equal(cpu.u32(fbs(108,first)!),1);
});

test('CFbsBitmap SetDisplayMode converts mapped rows in place within the original bit depth',async()=>{
  const {cpu,fbs,create,maps,pixel}=await setup();
  assert.equal(fbs(15,first,8),-2);
  assert.equal(create(first,4,2,11),0);
  assert.equal(fbs(30,second,fbs(130,first)!),0);
  const ptr=fbs(108,first)!;
  const colors=Array.from({length:8},(_,i)=>0xff001122+i*0x100101);
  colors.forEach((color,i)=>cpu.u32(ptr+i*4,color));
  const original=maps.bitmapSource(first)!.identity;
  assert.equal(fbs(15,second,8),0);
  assert.equal(maps.bitmapTarget(first,original),undefined);
  assert.equal(fbs(108,first),ptr);
  assert.equal(fbs(109,first),8);
  assert.equal(fbs(121,first),11);
  assert.equal(fbs(225,first),12);
  assert.equal(fbs(15,second,9),-6);
  assert.equal(fbs(15,second,11),0);
  assert.deepEqual(Array.from({length:8},(_,i)=>pixel(first,i%4,i>>2)),colors);
  assert.equal(create(first,4,2,7),0);
  assert.equal(fbs(15,first,8),-6);
});

test('CFbsBitmap creates white RGB565 rows with padding, TSize uses a hidden pointer',async()=>{
  const {cpu,fbs,create,pixel}=await setup();
  assert.equal(fbs(130,first),0);
  assert.equal(fbs(108,first),0);
  assert.equal(create(first,3,2,7),0);
  assert.equal(fbs(117,out,first),out);
  assert.deepEqual([cpu.u32(out),cpu.u32(out+4)],[3,2]);
  assert.equal(fbs(109,first),7);
  assert.equal(fbs(14,3,7),8);
  assert.equal(fbs(225,first),8);
  assert.equal(pixel(first,2,1),0xffffffff);
  assert.equal(pixel(first,3,0),0x98765432);
  assert.equal(pixel(first,0,-1),0x98765432);
  const data=fbs(108,first)!;
  cpu.u16(data+12,0xf800);
  assert.equal(pixel(first,2,1),0xffff0000);
  assert.equal(pixel(first,2,0),0xffffffff);
});

const util=RAM_BASE+0x500, otherUtil=util+40;
test('CFbsBitmap GetScanLine wraps points and bounds raw and converted rows by whole pixels',async()=>{
  const {cpu,fbs,create}=await setup();
  assert.equal(create(first,3,2,7),0);
  const src=fbs(108,first)!;
  cpu.write(src+8,[0,248,224,7,31,0,99,99]);
  cpu.reg(13,util);cpu.u32(util,12);
  cpu.u32(point,3);cpu.u32(point+4,-1);
  cpu.u32(out,0x20000000);cpu.u32(out+4,11);cpu.u32(out+8,otherUtil);
  cpu.fill(otherUtil,0xcc,16);
  assert.equal(fbs(110,first,out,point,3),0);
  assert.equal(cpu.u32(out),0x20000008);
  assert.deepEqual([cpu.u32(otherUtil),cpu.u32(otherUtil+4),cpu.u32(otherUtil+8)],
    [0xffff0000,0xff00ff00,0xcccccccc]);
  cpu.u32(util,7);cpu.u32(point,-2);
  assert.equal(fbs(110,first,out,point,20),0);
  assert.equal(cpu.u32(out),0x20000004);
  assert.equal(cpu.u32(otherUtil),0x001f07e0);
  assert.equal(cpu.u32(otherUtil+4),0xff00ff00);
  cpu.u32(out,0x10000000);
  assert.throws(()=>fbs(110,first,out,point,1),/只读/);
});

test('CFbsBitmap GetScanLine repacks partial mask bytes into an inline descriptor',async()=>{
  const {cpu,fbs,create}=await setup();
  assert.equal(create(first,13,1,1),0);
  cpu.u16(fbs(108,first)!,0x1b57);
  cpu.reg(13,util);cpu.u32(util,1);
  cpu.u32(point,3);cpu.u32(point+4,0);
  cpu.u32(out,0x30000000);cpu.u32(out+4,4);cpu.u32(out+8,0xcccccccc);
  assert.equal(fbs(110,first,out,point,10),0);
  assert.equal(cpu.u32(out),0x30000002);
  assert.equal(cpu.u16(out+8),0x1b57>>>3);
  assert.equal(cpu.u16(out+10),0xcccc);
});

test('TBitmapUtil copies raw RGB565 values between cursors and wraps signed SetPos',async()=>{
  const {cpu,create,fbs,pixel}=await setup();
  assert.equal(create(first,2,2,7),0);
  assert.equal(create(second,2,2,7),0);
  assert.equal(fbs(56,util,first),util);
  assert.equal(fbs(57,otherUtil,second),otherUtil);
  cpu.u32(point,-1);cpu.u32(point+4,-1);
  // Begin clamps negative coordinates, whereas SetPos wraps them.
  assert.equal(fbs(47,util,point),0);
  assert.equal(fbs(55,util,0x1234f800),0);
  assert.equal(fbs(136,util),0xf800);
  assert.equal(fbs(49,util,point),0);
  assert.equal(fbs(55,util,0x07e0),0);
  cpu.u32(point,1);cpu.u32(point+4,0);
  assert.equal(fbs(48,otherUtil,point,util),0);
  assert.equal(fbs(54,otherUtil,util),0);
  assert.equal(fbs(136,otherUtil),0x07e0);
  assert.equal(fbs(52,util),0);
  assert.equal(fbs(136,util),0xf800);
  assert.equal(fbs(46,otherUtil),0);
  assert.equal(fbs(46,util),0);
  assert.equal(pixel(first,0,0),0xffff0000);
  assert.equal(pixel(first,1,1),0xff00ff00);
  assert.equal(pixel(second,1,0),0xff00ff00);
});

test('TBitmapUtil EGray2 crosses word and row boundaries without changing adjacent bits',async()=>{
  const {cpu,create,fbs}=await setup();
  assert.equal(create(first,32,2,1),0);
  const data=fbs(108,first)!;
  fbs(56,util,first);
  cpu.u32(point,31);cpu.u32(point+4,0);
  fbs(47,util,point);
  assert.equal(fbs(55,util,2),0);
  assert.equal(fbs(136,util),0);
  assert.equal(fbs(52,util),0);
  assert.equal(fbs(136,util),1);
  fbs(55,util,0);
  assert.equal(fbs(50,util),0);
  assert.equal(fbs(136,util),0);
  assert.equal(fbs(51,util),0);
  assert.equal(fbs(136,util),1);
  assert.equal(fbs(53,util),0);
  assert.equal(fbs(136,util),0);
  assert.equal(fbs(46,util),0);
  assert.equal(cpu.u32(data),0x7fffffff);
  assert.equal(cpu.u32(data+4),0xfffffffe);
});

test('TBitmapUtil EColor16M writes unaligned BGR and skips scanline padding in both directions',async()=>{
  const {cpu,create,fbs}=await setup();
  assert.equal(create(first,2,2,8),0);
  const data=fbs(108,first)!;
  fbs(57,util,first);
  cpu.u32(point,1);cpu.u32(point+4,0);
  fbs(47,util,point);
  assert.equal(fbs(55,util,0xff112233),0);
  assert.equal(fbs(52,util),0);
  assert.equal(fbs(55,util,0x445566),0);
  assert.equal(fbs(50,util),0);
  assert.equal(fbs(136,util),0x112233);
  assert.equal(fbs(46,util),0);
  assert.deepEqual([...cpu.read(data+3,12)],[0x33,0x22,0x11,255,255,255,255,255,255,0x66,0x55,0x44]);
});

test('Header returns a 40-byte value for the current decoded bitmap and clears it after Reset',async()=>{
  const {cpu,fbs,create}=await setup();
  const header=RAM_BASE+0xa00;
  assert.equal(create(first,3,2,10),0);
  assert.equal(fbs(131,header,first),header);
  assert.deepEqual(Array.from({length:10},(_,i)=>cpu.u32(header+4*i)),[56,40,3,2,0,0,12,1,0,0]);
  fbs(25,first);
  assert.equal(fbs(131,header,first),header);
  assert.ok(cpu.read(header,40).every(byte=>byte===0));
});

test('Duplicate shares writable pixels, locks and Reset belong to individual clients',async()=>{
  const {cpu,fbs,create,pixel}=await setup();
  assert.equal(create(first,1,1,10),0);
  const handle=fbs(130,first)!;
  assert.ok(handle);
  assert.equal(fbs(30,second,handle),0);
  assert.equal(fbs(130,second),handle);
  assert.equal(fbs(133,first,1),0);
  assert.throws(()=>fbs(107,second,1),/计数/);
  const address=fbs(108,first)!;
  assert.equal(fbs(108,second),address);
  cpu.u16(address,0x456);
  assert.equal(fbs(107,first,1),0);
  assert.equal(fbs(133,first,1),0);
  assert.equal(fbs(10,first),0);
  assert.throws(()=>fbs(10,first),/计数/);
  assert.equal(fbs(25,first),0);
  assert.equal(fbs(130,first),0);
  assert.equal(pixel(second,0,0),0xff445566);
  assert.equal(fbs(34,second),0);
  assert.equal(fbs(130,second),undefined);
  assert.equal(fbs(30,first,handle),-19);
});

test('Bitmap device retains its target and an off-screen context plots into the same surface',async()=>{
  const {cpu,fbs,gdi,create,pixel}=await setup();
  assert.throws(()=>gdi(44,first),/句柄/);
  assert.equal(create(first,5,3,7),0);
  const handle=fbs(130,first)!;
  const device=gdi(44,first)!;
  assert.ok(device);
  assert.equal(gdi(164,device),7);
  assert.equal(gdi(167,out,device),out);
  assert.deepEqual([cpu.u32(out),cpu.u32(out+4)],[5,3]);
  assert.equal(gdi(14,device,out),0);
  const gc=cpu.u32(out);
  assert.equal(gdi(201,gc),device);
  cpu.u32(out,0xff00ff00);
  assert.equal(gdi(90,gc,out),0);
  cpu.u32(point,4);cpu.u32(point+4,2);
  assert.equal(gdi(133,gc,point),0);
  assert.equal(pixel(first,4,2),0xff00ff00);
  assert.equal(fbs(25,first),0);
  assert.equal(pixel(device,4,2,true),0xff00ff00);
  assert.equal(gdi(162,gc),0);
  assert.equal(gdi(48,device),0);
  assert.equal(gdi(164,device),undefined);
  assert.equal(fbs(30,second,handle),-19);
});

test('packed grayscale, BGR and BGRA use TDisplayMode depth and TRgb byte order',async()=>{
  const {cpu,create,fbs,pixel}=await setup();
  for (const [mode,pitch,raw,rgb] of [
    [1,4,2,0xffffffff],[2,4,4,0xff555555],[3,4,0xa0,0xffaaaaaa],[4,4,0x9100,0xff919191],
    [8,12,0x0a0b0c,0xff0a0b0c],[11,8,0x33112233,0xff112233],[12,8,0x80336699,0x80336699],
  ]) {
    assert.equal(create(first,2,1,mode),0);
    assert.equal(fbs(225,first),pitch);
    cpu.u32(fbs(108,first)!,raw);
    assert.equal(pixel(first,mode<=4 ? 1 : 0,0),rgb);
  }
});

test('FBS rejects bad dimensions, budgets live storage once per shared surface and releases it',async()=>{
  const {fbs,create}=await setup();
  assert.equal(create(first,-1,2,7),-6);
  assert.equal(create(first,1,1,9),-6);
  assert.equal(create(first,0x7fffffff,0x7fffffff,7),-40);
  assert.equal(create(first,2048,2048,12),0);
  assert.equal(fbs(30,second,fbs(130,first)!),0);
  assert.equal(create(first,1,1,7),-4);
  assert.equal(fbs(25,second),0);
  assert.equal(create(first,1,1,7),0);
});

test('FBS refreshes expansion work after a host yield while live storage stays charged',async()=>{
  const {maps,create}=await setup();
  for(let i=0;i<4;i++)assert.equal(create(first,2048,2048,12),0);
  assert.equal(create(first,1,1,7),-4);
  maps.nextSlice();
  assert.equal(create(first,2048,2048,12),0);
  maps.nextSlice();
  assert.equal(create(second,1,1,7),-4);
  assert.equal(create(first,1,1,7),0);
});

test('unknown APIs, objects, screen requests and unsupported modes remain unhandled',async()=>{
  const {call,fbs,create,gdi}=await setup();
  assert.equal(call('other.dll',31,first),undefined);
  assert.equal(create(first,8,8,6),undefined);
  assert.equal(fbs(22,first),undefined);
  assert.equal(fbs(26,first+4,0,7),undefined);
  assert.equal(gdi(59,first),undefined);
  assert.equal(gdi(14,first,out),undefined);
  assert.throws(()=>fbs(31,RAM_BASE-4),/越界/);
  assert.throws(()=>fbs(26,first,0,7),/越界/);
});

async function offscreen() {
  const slots=new Map<number,[string,number]>();
  const env=await setup((type,slot)=>{
    const address=0xf0000000+4*slots.size;
    slots.set(address,[type,slot]);
    return address;
  });
  const {cpu,call,gdi,create}=env;
  function invoke(ptr:number,slot:number,...args:number[]) {
    const trap=cpu.u32(cpu.u32(ptr)+slot*4);
    return call(...slots.get(trap)!,...args);
  }
  function rect(...coords:number[]) {
    coords.forEach((value,i)=>cpu.u32(out+4*i,value));
    return out;
  }
  assert.equal(create(first,5,5,7),0);
  const device=gdi(44,first)!;
  assert.equal(gdi(14,device,out),0);
  const gc=cpu.u32(out);
  const draw=(slot:number,b=0)=>invoke(gc,slot,gc,b);
  return {...env,slots,device,gc,invoke,draw,rect};
}

test('off-screen device and context publish reusable vtables and use AAPCS for SizeInPixels',async()=>{
  const {cpu,device,gc,invoke,draw,slots}=await offscreen();
  assert.deepEqual(slots.get(cpu.u32(cpu.u32(gc)+4*16)),['OffscreenGc',16]);
  assert.deepEqual(slots.get(cpu.u32(cpu.u32(device)+4*3)),['OffscreenDevice',3]);
  assert.equal(invoke(device,3,device),7);
  assert.equal(invoke(device,4,out,device),out);
  assert.deepEqual([cpu.u32(out),cpu.u32(out+4)],[5,5]);
  assert.equal(draw(3),device);
  assert.equal(invoke(device,6,device,out),0);
  const other=cpu.u32(out);
  assert.notEqual(other,gc);
  assert.equal(cpu.u32(other),cpu.u32(gc));
  assert.equal(draw(16,2),0); // EDottedPen
  assert.equal(invoke(other,16,other,5),0); // EDotDotDashPen
  assert.equal(draw(19,2),0);
  assert.equal(draw(19,99),undefined);
  assert.equal(draw(77),undefined);
});

test('DrawRect respects the original border, clip, null pen and solid brush in RGB565',async()=>{
  const {draw,rect,pixel,gdi,gc}=await offscreen();
  assert.equal(draw(15,rect(0xffff0000)),0);
  assert.equal(draw(18,rect(0xff00ff00)),0);
  assert.equal(draw(19,1),0);
  assert.equal(draw(6,rect(1,1,5,5)),0);
  assert.equal(draw(34,rect(-2,0,4,4)),0);
  assert.equal(pixel(first,0,1),0xffffffff);
  assert.equal(pixel(first,1,1),0xff00ff00);
  assert.equal(pixel(first,3,1),0xffff0000);
  assert.equal(pixel(first,1,3),0xffff0000);
  assert.equal(pixel(first,4,4),0xffffffff);
  assert.equal(draw(7),0);
  assert.equal(draw(16,0),0);
  assert.equal(gdi(151,gc,rect(0,0,5,5)),0);
  assert.equal(pixel(first,4,4),0xff00ff00);
  assert.equal(draw(8),0);
  assert.equal(draw(34,rect(0,0,5,5)),0);
  assert.equal(pixel(first,0,0),0xff000000);
  assert.equal(pixel(first,2,2),0xff00ff00);
});

test('Clear fills with brush colour even for null brush and clips before charging pixels',async()=>{
  const {draw,rect,pixel}=await offscreen();
  assert.equal(draw(18,rect(0xff0000ff)),0);
  assert.equal(draw(54),0);
  assert.equal(pixel(first,4,4),0xff0000ff);
  assert.equal(draw(18,rect(0xffff0000)),0);
  assert.equal(draw(55,rect(-0x80000000,2,3,0x7fffffff)),0);
  assert.equal(pixel(first,2,2),0xffff0000);
  assert.equal(pixel(first,2,1),0xff0000ff);
  assert.equal(pixel(first,3,2),0xff0000ff);
});

test('off-screen drawing charges the bounded destination area before entering a pixel loop',async()=>{
  const {gdi,cpu,create}=await setup();
  assert.equal(create(first,8192,4096,1),0);
  const device=gdi(44,first)!;
  assert.equal(gdi(14,device,out),0);
  assert.throws(()=>gdi(135,cpu.u32(out)),/预算/);
});

const mask=out+128, srcRect=mask+64, dest=srcRect+16, stack=dest+32;
const red=0xffff0000, green=0xff00ff00, blue=0xff0000ff, white=0xffffffff, black=0xff000000;
async function transferFixture() {
  const env=await offscreen();
  const {cpu,create,fbs,gc,invoke,pixel}=env;
  assert.equal(create(second,3,2,7),0);
  const data=fbs(108,second)!;
  // RGB565 with one padding word per row.
  [0xf800,0x07e0,0x001f,0x1234,0x001f,0x07e0,0xf800,0x4321]
    .forEach((color,i)=>cpu.u16(data+2*i,color));
  fbs(31,mask);
  cpu.reg(13,stack);
  cpu.u32(stack,mask);
  function coords(where:number,...values:number[]) {
    values.forEach((v,i)=>cpu.u32(where+4*i,v));
  }
  coords(srcRect,0,0,3,2);
  const blit=(slot:number,source=second)=>invoke(gc,slot,gc,dest,source,srcRect);
  const row=(y:number)=>Array.from({length:5},(_,x)=>pixel(first,x,y));
  return {...env,coords,blit,row};
}

test('SetOrigin translates the brush and freezes clipping in device coordinates until Reset',async()=>{
  const {gdi,gc,draw,rect,row}=await transferFixture();
  assert.equal(draw(4,rect(1,1)),0);
  draw(6,rect(0,0,3,3));
  draw(16,0);draw(19,2);draw(21,second);draw(20,rect(1,0));
  draw(34,rect(-1,-1,5,5));
  assert.deepEqual(row(1),[white,blue,red,green,white]);
  assert.equal(gdi(160,gc,rect(-1,0)),0);
  draw(18,rect(red));
  draw(55,rect(2,2,6,3));
  assert.deepEqual(row(2),[white,red,red,red,white]);
  draw(7);draw(54); // Clear() covers the entire bitmap regardless of origin.
  assert.deepEqual(row(0),[red,red,red,red,red]);
  draw(8);draw(25,rect(0,0));
  assert.equal(row(0)[0],black);
});

test('SetOrigin shifts a scaled output and the CopyRect source without shifting source samples or vectors',async()=>{
  const {gc,invoke,draw,rect,coords,blit,row}=await transferFixture();
  draw(4,rect(1,1));
  coords(dest,0,0,4,1);
  coords(srcRect,1,0,3,1);
  assert.equal(blit(40),0);
  assert.deepEqual(row(1),[white,green,green,blue,blue]);
  coords(dest,0,1);
  coords(srcRect,0,0,4,1);
  assert.equal(invoke(gc,56,gc,dest,srcRect),0);
  assert.deepEqual(row(2),row(1));
});

test('off-screen pattern tiles from signed brush origin across clipped draws and leaves Clear solid',async()=>{
  const {gdi,gc,draw,rect,row,fbs}=await transferFixture();
  assert.equal(draw(20,rect(2,-1)),0);
  assert.equal(draw(21,second),0);
  const handle=fbs(130,second)!;
  fbs(25,second);
  assert.equal(gdi(200,gc),1);
  assert.equal(draw(19,2),0);
  draw(16,0);
  draw(6,rect(1,1,5,4));
  assert.equal(draw(34,rect(0,0,5,2)),0);
  assert.equal(draw(34,rect(1,2,5,4)),0);
  assert.deepEqual(row(1),[white,blue,red,green,blue]);
  assert.deepEqual(row(2),[white,red,blue,green,red]);
  draw(18,rect(black));
  draw(54);
  assert.deepEqual(row(2),[white,black,black,black,black]);
  assert.equal(draw(22),0);
  assert.equal(gdi(200,gc),0);
  draw(34,rect(0,0,5,5));
  assert.deepEqual(row(1),[white,black,black,black,black]);
  assert.equal(fbs(30,second,handle),-19);
});

test('bitmap handle patterns release on replacement, Reset and context destruction',async()=>{
  const {gdi,gc,draw,fbs,create}=await transferFixture();
  for(const action of ['replace','reset','delete']){
    const handle=fbs(130,second)!;
    assert.equal(gdi(108,gc,handle),0);
    fbs(25,second);
    assert.equal(gdi(108,gc,handle),0);
    assert.equal(gdi(200,gc),1);
    if(action==='replace'){
      assert.equal(create(second,1,1,7),0);
      assert.equal(draw(21,second),0);
    }else if(action==='reset'){
      assert.equal(draw(8),0);
      assert.equal(gdi(200,gc),0);
      assert.equal(create(second,1,1,7),0);
    }else assert.equal(draw(0),0);
    assert.equal(fbs(30,mask,handle),-19);
  }
});

test('self-pattern samples the original bitmap before writing pen or brush pixels',async()=>{
  const {blit,draw,rect,row}=await transferFixture();
  blit(57);
  draw(21,first);
  draw(19,2);
  draw(20,rect(1,0));
  draw(16,0);
  draw(34,rect(0,0,5,1));
  assert.deepEqual(row(0),[white,red,green,blue,white]);
});

test('RGB565 BitBlt copies only visible words across unequal padded strides',async()=>{
  const {cpu,coords,blit,fbs}=await transferFixture();
  const ptr=fbs(108,first)!;
  cpu.fill(ptr,0x5a,60);
  coords(dest,2,2);
  assert.equal(blit(57),0);
  assert.deepEqual(Array.from({length:12},(_,i)=>cpu.u16(ptr+24+i*2)),[
    0x5a5a,0x5a5a,0xf800,0x07e0,0x001f,0x5a5a,
    0x5a5a,0x5a5a,0x001f,0x07e0,0xf800,0x5a5a,
  ]);
});

test('BitBlt subrect preserves the requested offset after clipping either bitmap',async()=>{
  const {coords,blit,row,gdi,gc,draw,rect}=await transferFixture();
  coords(dest,-1,0);
  assert.equal(blit(57),0);
  assert.deepEqual(row(0),[green,blue,white,white,white]);
  coords(dest,0,2);
  coords(srcRect,-1,0,6,2);
  assert.equal(blit(58),0);
  assert.deepEqual(row(2),[white,red,green,blue,white]);
  assert.equal(row(3)[1],blue);
  coords(dest,0,4);
  draw(6,rect(1,4,4,5));
  assert.equal(gdi(137,gc,dest,second),0);
  assert.deepEqual(row(4),[white,green,blue,white,white]);
  assert.equal(gdi(138,gc,dest,second,srcRect),0);
  assert.deepEqual(row(4),[white,red,green,blue,white]);
});

test('DrawBitmap selects point, scaled whole-image and scaled source-rectangle overloads',async()=>{
  const {gdi,gc,coords,blit,row}=await transferFixture();
  assert.equal(gdi(79,gc,dest,second),0);
  assert.deepEqual(row(0),[red,green,blue,white,white]);
  coords(dest,0,1,5,2);
  assert.equal(gdi(77,gc,dest,second),0);
  assert.deepEqual(row(1),[red,red,green,green,blue]);
  coords(dest,1,2,5,3);
  coords(srcRect,1,1,3,2);
  assert.equal(gdi(78,gc,dest,second,srcRect),0);
  assert.deepEqual(row(2),[white,green,green,red,red]);
  coords(dest,1,3,5,4);
  assert.equal(blit(40),0);
  assert.deepEqual(row(3),row(2));
});

test('binary mask tiles relative to the full source and honors stack invert argument',async()=>{
  const {cpu,create,fbs,coords,blit,row,gdi,gc}=await transferFixture();
  assert.equal(blit(59),undefined);
  assert.equal(create(mask,2,1,1),0);
  cpu.u32(fbs(108,mask)!,1);
  coords(srcRect,1,0,3,1);
  assert.equal(blit(59),0);
  assert.deepEqual(row(0),[white,blue,white,white,white]);
  coords(dest,0,1);
  cpu.u32(stack+4,1);
  assert.equal(gdi(92,gc,dest,second,srcRect),0);
  assert.deepEqual(row(1),[green,white,white,white,white]);
  coords(dest,0,2,4,3);
  assert.equal(blit(41),0);
  assert.deepEqual(row(2),[green,green,white,white,white]);
  coords(dest,0,3,4,4);
  assert.equal(gdi(246,gc,dest,second,srcRect),0);
  assert.deepEqual(row(3),row(2));
});

test('AlphaBlendBitmaps validates bitmap handles, grayscale mode and source intersections',async()=>{
  const {cpu,coords,create,fbs,gdi,gc,blit,row}=await transferFixture();
  coords(stack+4,stack+8);coords(stack+8,1,0);
  assert.equal(blit(62),-6);
  assert.equal(create(mask,3,2,7),0);
  assert.equal(blit(63),-6);
  assert.equal(create(mask,3,2,1),0);
  coords(srcRect,3,0,4,1);
  assert.equal(blit(62),-6);
  coords(srcRect,0,0,2,1);
  assert.equal(blit(63,0),-6);
  cpu.u32(fbs(108,mask)!,0b100);
  for(const [y,n] of [62,63,231,265].entries()){
    coords(dest,1,y);
    assert.equal(n<100?blit(n):gdi(n,gc,dest,second,srcRect),0);
    assert.deepEqual(row(y),[white,white,green,white,white]);
  }
});

test('EGray256 is non-inverting alpha and composes with source and destination alpha',async()=>{
  const {cpu,create,fbs,gdi,coords,pixel}=await transferFixture();
  const target=mask+256;
  fbs(31,target);
  assert.equal(create(target,2,1,12),0);
  const device=gdi(44,target)!;
  assert.equal(gdi(14,device,out),0);
  const gc=cpu.u32(out);
  assert.equal(create(mask,2,1,4),0);
  cpu.u32(fbs(108,mask)!,0xff80);
  assert.equal(create(second,2,1,12),0);
  const from=fbs(108,second)!,to=fbs(108,target)!;
  cpu.u32(from,0x80ff0000);cpu.u32(from+4,0x8000ff00);
  cpu.u32(to,0);cpu.u32(to+4,black);
  coords(srcRect,0,0,2,1);
  cpu.u32(stack+4,1);
  assert.equal(gdi(92,gc,dest,second,srcRect),0);
  assert.equal(pixel(target,0,0),0x40ff0000);
  assert.equal(pixel(target,1,0),0xff008000);
});

test('direct screen blits use the off-screen graphics context and respect the source rectangle',async()=>{
  const {cpu,gdi,maps,coords}=await transferFixture();
  const display=new Display(cpu,maps);
  const device=gdi(44,second)!;
  assert.equal(gdi(14,device,out),0);
  const source=cpu.u32(out);
  coords(dest,0,0);coords(srcRect,1,0,3,1);
  cpu.reg(1,dest);cpu.reg(2,source);cpu.reg(3,srcRect);
  assert.equal(display.draw(58,true),0);
  assert.deepEqual([...display.snapshot()!.rgba.slice(0,8)],[0,255,0,255,0,0,255,255]);
  cpu.reg(2,second); // A bitmap pointer cannot masquerade as a GC.
  assert.equal(display.draw(57,true),undefined);
  gdi(162,source);cpu.reg(1,dest);cpu.reg(2,source);
  assert.equal(display.draw(57,true),undefined);
});

test('overlapping Duplicate and CopyRect read the original image, including GC-to-GC imports',async()=>{
  const {cpu,fbs,gdi,gc,coords,blit,row,invoke}=await transferFixture();
  blit(57);
  const sourceDevice=gdi(44,second)!;
  assert.equal(gdi(14,sourceDevice,out),0);
  const other=cpu.u32(out);
  assert.equal(fbs(30,second,fbs(130,first)!),0);
  coords(dest,1,0);
  assert.equal(blit(58),0);
  assert.deepEqual(row(0),[red,red,green,blue,white]);
  coords(srcRect,1,0,4,1);
  coords(dest,1,0);
  assert.equal(invoke(gc,56,gc,dest,srcRect),0);
  assert.deepEqual(row(0),[red,red,red,green,blue]);
  coords(dest,-1,0);
  coords(srcRect,2,0,5,1);
  assert.equal(gdi(149,gc,dest,srcRect),0);
  assert.deepEqual(row(0),[red,red,green,blue,blue]);
  coords(dest,0,2);
  assert.equal(gdi(139,gc,dest,other),0);
  assert.deepEqual(row(2),[red,green,blue,white,white]);
  coords(dest,0,4);
  coords(srcRect,1,0,3,1);
  assert.equal(gdi(140,gc,dest,other,srcRect),0);
  assert.deepEqual(row(4),[green,blue,white,white,white]);
});

test('EDrawModeWriteAlpha replaces transparent pixels, resetting a GC returns to pen blending',async()=>{
  const {cpu,create,gdi,call,pixel}=await setup();
  create(first,2,1,12);
  const device=gdi(44,first)!;
  assert.equal(gdi(14,device,out),0);
  const gc=cpu.u32(out);
  cpu.u32(point,0x4000ff00);
  assert.equal(gdi(99,gc,point),0);
  assert.equal(call('OffscreenGc',5,gc,0x40),0);
  assert.equal(gdi(135,gc),0);
  assert.equal(pixel(first,0,0),0x4000ff00);
  assert.equal(gdi(136,gc),0);
  cpu.u32(point,0xffff0000);
  gdi(99,gc,point);gdi(135,gc);
  cpu.u32(point,0x800000ff);
  gdi(99,gc,point);gdi(135,gc);
  assert.equal(pixel(first,1,0),0xff7f0080);
  assert.equal(gdi(89,gc,0x20),0);
  assert.equal(gdi(89,gc,0x80),undefined);
});
