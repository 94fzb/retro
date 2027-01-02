import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import {ArmCpu,RAM_BASE,TRAP_BASE} from '../src/core/handset/arm';
import {ColumnLists} from '../src/core/symbian/column-list';
import {Descriptors} from '../src/core/symbian/descriptors';
import {SymbianDrives} from '../src/core/symbian/drives';
import {FileServer} from '../src/core/symbian/file-server';
import {FixedArrays} from '../src/core/symbian/fixed-arrays';
import type {LibraryCall} from '../src/core/symbian/linker';
import {AppUi} from '../src/core/symbian/ui';

const wasm=readFile(new URL('../src/core/mrp/arm.wasm',import.meta.url));

async function setup(){
  const cpu=await ArmCpu.create(await wasm,1024*1024),des=new Descriptors(cpu);
  const drives=new SymbianDrives({uid:0x21000001,name:'demo',vendor:'test',version:'1',warnings:[],files:[]});
  const freed:number[]=[],traps:LibraryCall[]=[];
  let heap=RAM_BASE+256;
  const alloc=(size:number)=>{const a=heap;heap+=(size+3)&~3;return a;};
  const free=(p:number)=>{freed.push(p);};
  const fail=(n:number):never=>{throw Error('Leave '+n);};
  const virtual=(library:string,ordinal:number)=>TRAP_BASE+4*(traps.push({library,identity:library,ordinal})-1);
  const arrays=new FixedArrays(cpu,alloc,free,fail,virtual);
  const columns=new ColumnLists(cpu,arrays,alloc,free,virtual,fail,async()=>0);
  // EIK_APP_INFO refers to R_AVKON_SOFTKEYS_OPTIONS_BACK.
  const resources=Buffer.alloc(48);
  resources.writeUInt32LE(0x101f4a6b);resources.writeUInt32LE(0x08cc0017,36);
  [20,20,20,40].forEach((v,i)=>resources.writeUInt16LE(v,40+2*i));
  const ui=new AppUi(cpu,des,alloc,virtual,new FileServer(cpu,des,drives),resources,free,undefined,columns);
  const stack=alloc(16);
  cpu.reg(13,stack);
  function args(...values:number[]){
    for(let i=0;i<4;i++)cpu.reg(i,values[i]??0);
    for(let i=4;i<8;i++)cpu.u32(stack+(i-4)*4,values[i]??0);
  }
  function call(library:string,ordinal:number,...values:number[]){
    args(...values);
    return ui.call({library,identity:library,ordinal});
  }
  function vcall(address:number,slot:number,...values:number[]){
    const trap=cpu.u32(cpu.u32(address)+slot*4),{library,ordinal}=traps[(trap-TRAP_BASE)/4];
    return call(library,ordinal,address,...values);
  }
  return {cpu,des,drives,ui,alloc,freed,args,call,vcall};
}

test('CBA virtual methods resolve live commands, CCoeControl children and owned label text',async()=>{
  const {cpu,des,ui,freed,call,vcall}=await setup();
  const cba=call('eikcoctl.dll',897)!,group=cpu.u32(cba+84);
  assert.equal(vcall(group,23),2);
  assert.equal(vcall(group,22,0),3000);
  assert.equal(vcall(group,10,3001),2);
  assert.equal(vcall(group,20,404),0);
  assert.equal(vcall(group,21,3001),0);
  const button=vcall(group,20,3001)!;
  assert.equal(vcall(button,29),1);
  const label=vcall(button,30,0)!;
  const text=()=>des.read16(cpu.u32(label+100));
  assert.equal(text(),'返回');
  vcall(group,11,3001,1);
  assert.equal(call('cone.dll',284,button),1);
  assert.equal(ui.softkey('SoftRight'),undefined);
  assert.equal(vcall(group,22,2),3001);
  call('cone.dll',62,button,0);
  assert.equal(vcall(group,27,2),0);
  vcall(button,4,0);
  assert.equal(vcall(group,14,3001),0);
  vcall(group,28,2,1);
  assert.equal(ui.softkey('SoftRight'),3001);
  vcall(group,6,0x08cc001a);
  assert.equal(vcall(group,20,3009),button);
  assert.equal(text(),'退出');
  vcall(group,9,2,3009);
  assert.equal(text(),'返回');
  assert.equal(call('eikcoctl.dll',898,cba),cba);
  assert.ok([cba,button,label].every(p=>freed.includes(p)));
  assert.equal(vcall(group,22,0),undefined);
  assert.notEqual(call('eikcoctl.dll',897),cba);
});

test('label inlines expose a stable reserved HBufC, line count and format flags',async()=>{
  const {cpu,des,alloc,freed,call,vcall}=await setup();
  const label=alloc(132),source=alloc(48);
  const op=(n:number,b=0)=>call('eikcoctl.dll',n,label,b);
  assert.equal(op(1135),label);
  assert.ok(cpu.u32(label+104));
  assert.equal(op(1503),1);
  op(1131,0);op(1119,1);op(1120,1);op(1129,4);
  assert.equal(op(1502),4);
  op(1128,8);
  const text=cpu.u32(label+100);
  des.initBuf16(source,20);des.write16(source,'前\n后\n');
  op(1134,source);
  assert.equal(cpu.u16(label+108),0x4602);
  assert.equal(op(1500),8);
  des.write16(source,'123456789');
  assert.throws(()=>op(1134,source),/预留/);
  assert.equal(des.read16(text),'前\n后\n');
  vcall(label,1);
  assert.deepEqual(freed,[text,label]);
});

test('CEikLabel measures a multiline caption with the selected font, line gap and margins',async()=>{
  const {cpu,des,alloc,call}=await setup();
  const label=alloc(132),source=alloc(48),size=alloc(8);
  const op=(n:number,b=0)=>call('eikcoctl.dll',n,label,b);
  op(1136);
  des.initBuf16(source,20);des.write16(source,'ABC\n甲乙\n');
  op(1134,source);
  op(1132,call('eikcore.dll',352,call('cone.dll',182)!));
  op(1129,3);op(619,2);
  assert.equal(call('eikcoctl.dll',1116,size,label),size);
  assert.deepEqual([cpu.u32(size),cpu.u32(size+4)],[32,35]);
  assert.deepEqual(cpu.read(label+28,8),cpu.read(size,8));
});

test('native labels draw centred browser text over the control colour and clip to the owner window',async t=>{
  const prior=Object.getOwnPropertyDescriptor(globalThis,'OffscreenCanvas');
  const texts:string[]=[];
  class Canvas {
    canvas=this;
    constructor(readonly width:number,readonly height:number){}
    getContext(){return this;}
    measureText(){return {width:4,actualBoundingBoxAscent:2,actualBoundingBoxDescent:1};}
    clearRect(){}
    fillText(s:string){texts.push(s);}
    getImageData(x:number,y:number,w:number,h:number){return {data:new Uint8ClampedArray(w*h*4).fill(255)};}
  }
  Object.defineProperty(globalThis,'OffscreenCanvas',{configurable:true,value:Canvas});
  t.after(()=>{
    if(prior)Object.defineProperty(globalThis,'OffscreenCanvas',prior);
    else Reflect.deleteProperty(globalThis,'OffscreenCanvas');
  });
  const {cpu,des,ui,call,vcall,alloc}=await setup();
  const owner=alloc(128),label=alloc(132),source=alloc(48),out=alloc(4);
  const cone=(n:number,...args:number[])=>call('cone.dll',n,...args);
  const op=(n:number,b=0)=>call('eikcoctl.dll',n,label,b);
  cone(64,owner);cone(25,owner);op(1135);cone(39,label,owner);
  const rect=(ptr:number,...values:number[])=>values.forEach((v,i)=>cpu.u32(ptr+20+i*4,v));
  rect(owner,7,8,18,55);
  rect(label,5,4,24,40);
  des.initBuf16(source,20);des.write16(source,'中\n文');op(1134,source);
  assert.equal(op(618,0x11),0);op(1117,0x20);
  const colour=(a:number)=>call('eikcore.dll',327,cone(182)!,55,a);
  const original=colour(owner);
  assert.equal(cone(27,label,58,0xff112233),0);
  cone(27,label,55,0xffaaaaaa);cone(27,label,55,0xff123456);
  assert.equal(colour(label),0xff123456);assert.equal(colour(owner),original);
  assert.equal(cone(283,label,55,out),1);assert.equal(cpu.u32(out),0xff123456);
  assert.equal(cone(283,owner,55,out),0);assert.equal(cpu.u32(out),0xff123456);
  assert.equal(vcall(label,41),0);
  assert.deepEqual(texts,['中','文']);
  const {rgba}=ui.display.snapshot()!;
  const pixel=(x:number,y:number)=>{const at=(240*y+x)*4;return rgba[at]<<16|rgba[at+1]<<8|rgba[at+2];};
  assert.equal(pixel(12,12),0x112233);
  // Unclipped layout places the 4px glyph at x=22. The owner ends at 25.
  assert.equal(pixel(21,27),0x112233);
  assert.equal(pixel(22,27),0x123456);
  assert.equal(pixel(24,43),0x123456);
  assert.equal(pixel(25,43),0xffffff);
  assert.equal(pixel(11,12),0xffffff);
  cone(11,label,0);assert.equal(op(1504),0);
  assert.deepEqual(texts,['中','文']);
  cone(11,label,1);op(1118,0);assert.equal(op(1504),0);
  assert.deepEqual(texts,['中','文','中','文']);
  op(1130);assert.equal(op(1118,2),undefined);
});

test('CEikImage draws aligned masked pixels and clips a large bitmap without resampling',async()=>{
  const {cpu,ui,alloc,call,vcall}=await setup();
  const image=alloc(128),size=alloc(8),picture=alloc(24),mask=alloc(24);
  cpu.u32(size,2);cpu.u32(size+4,1);
  function create(address:number,mode:number){
    call('fbscli.dll',31,address);
    assert.equal(call('fbscli.dll',26,address,size,mode),0);
    return call('fbscli.dll',108,address)!;
  }
  const pixels=create(picture,7),bits=create(mask,1);
  cpu.u16(pixels,0xf800);cpu.u16(pixels+2,0x001f);cpu.u32(bits,2);
  call('eikcoctl.dll',1110,image);
  call('eikcoctl.dll',1097,image,picture,mask);
  call('eikcoctl.dll',618,image,0x22);
  cpu.u32(image+28,5);cpu.u32(image+32,3);
  assert.equal(vcall(image,41),0);
  const color=(x:number,y:number)=>{
    const i=4*(240*y+x),rgba=ui.display.snapshot()!.rgba;
    return [...rgba.slice(i,i+3)];
  };
  assert.deepEqual(color(3,2),[255,0,0]);
  assert.notDeepEqual(color(4,2),[0,0,255]);
  cpu.u32(image+28,1);cpu.u32(image+32,1);cpu.u32(bits,0);
  assert.equal(call('eikcoctl.dll',1495,image),0);
  assert.deepEqual(color(0,0),[255,0,0]);
  assert.notDeepEqual(color(1,0),[0,0,255]);
});

test('navigation labels copy their descriptor and leave the stack when destroyed',async()=>{
  const {cpu,des,alloc,freed,call,vcall}=await setup();
  const app=alloc(256),text=alloc(64);
  call('avkon.dll',217,app);
  const status=call('avkon.dll',2919,app)!;
  const pane=call('eikcoctl.dll',1376,status,0x100059bd)!;
  des.initBuf16(text,24);des.write16(text,'标题');
  const decorator=call('avkon.dll',2624,pane,text)!;
  des.write16(text,'changed');
  const label=vcall(decorator+84,2)!;
  assert.equal(des.read16(cpu.u32(label+100)),'标题');
  assert.equal(call('avkon.dll',3235,decorator),2);
  vcall(pane,47,decorator);
  assert.equal(call('avkon.dll',2629,pane),decorator);
  vcall(decorator,1);
  assert.equal(call('avkon.dll',2629,pane),0);
  assert.ok(freed.includes(label));
});

test('navigation images are owned by the decorator, not by stack membership',async()=>{
  const {alloc,freed,call,vcall}=await setup();
  const app=alloc(256),bitmap=alloc(24);
  call('avkon.dll',217,app);call('fbscli.dll',31,bitmap);
  const status=call('avkon.dll',2919,app)!;
  assert.equal(call('eikcoctl.dll',1371,status,0x100059bd),3);
  const pane=call('eikcoctl.dll',1376,status,0x100059bd)!;
  const decorator=call('avkon.dll',2621,pane,bitmap,0)!;
  const image=vcall(decorator+84,2)!;
  assert.equal(call('eikcoctl.dll',1497,image),bitmap);
  assert.equal(call('avkon.dll',3235,decorator),3);
  assert.equal(vcall(pane,47,decorator),0);
  vcall(pane+92,4,decorator);
  assert.equal(call('avkon.dll',2629,pane),decorator);
  vcall(pane,48);
  assert.equal(call('avkon.dll',2629,pane),0);
  assert.deepEqual(freed,[]);
  vcall(pane,47,decorator);
  vcall(decorator,1);
  assert.equal(call('avkon.dll',2629,pane),0);
  assert.deepEqual(freed,[bitmap,image,decorator]);
  assert.equal(call('eikcoctl.dll',1497,image),undefined);
});

test('CListItemDrawer retains inline geometry, flags and graphics context, and owns its data',async()=>{
  const {cpu,ui,args,alloc,freed}=await setup();
  const list=alloc(92),inRect=alloc(16),out=alloc(16),data=alloc(12);
  const destroyed:number[][]=[];
  const call=(n:number,...values:number[])=>{
    args(...values);
    return ui.graphics!.call('eikcoctl.dll',n,async(...params)=>{destroyed.push(params);return 0;});
  };
  [14,32,45,67].forEach((v,i)=>cpu.u32(inRect+4*i,v));
  assert.equal(call(414,list),list);
  assert.equal(call(1271,list),10);
  assert.equal(call(1272,list),2);
  call(407,list,inRect);call(1875,out,list);
  assert.deepEqual(cpu.read(out,8),cpu.read(inRect,8));
  call(404,list,inRect);
  assert.deepEqual(cpu.read(list+20,16),cpu.read(inRect,16));
  call(411,list,1234);
  assert.equal(call(1281,list),1234);
  call(413,list,0x180);call(413,list,16);call(403,list,1);
  assert.equal(cpu.u32(list+88),129);
  call(401,list,128);
  assert.equal(cpu.u32(list+88),1);
  cpu.u32(data,data+4);cpu.u32(data+8,12345);
  call(412,list,data);
  assert.equal(await call(417,list),list);
  assert.deepEqual(destroyed,[[12345,data]]);
  assert.equal(call(411,list,0),undefined);
  assert.deepEqual(freed,[]);
  const other=alloc(92);
  call(414,other);
  assert.equal(await call(415,other),0);
  assert.deepEqual(freed,[other]);
});

test('formatted graphic lists share icon ownership and display two guest-provided fields',async()=>{
  const {cpu,des,ui,args,alloc}=await setup();
  const list=alloc(256),items=alloc(20),text=alloc(64);
  cpu.u32(items,items+4);cpu.u32(items+12,990);cpu.u32(items+16,991);
  des.initBuf16(text,28);
  const call=(library:string,n:number,...values:number[])=>{
    args(...values);
    return ui.graphics!.call(library,n,async(addr,out)=>{
      if(addr===990)return 1;
      assert.equal(addr,991);
      const label='0\t短片\t.mp4';
      des.write16(text,label);cpu.u32(out,0x10000000|label.length);cpu.u32(out+4,text+8);
      return 0;
    });
  };
  const avkon=(n:number,...values:number[])=>call('avkon.dll',n,...values);
  assert.equal(avkon(2564,list),list);
  const drawer=avkon(3283,list) as number,model=avkon(3286,list) as number;
  const data=avkon(3383,drawer) as number;
  assert.equal(avkon(3377,drawer),data);
  avkon(2322,data,1,2,3,4);
  avkon(2315,data,1);
  assert.equal(avkon(2310,data),1);
  avkon(2311,data,items);
  assert.equal(avkon(3321,data),items);
  avkon(2313,data,0);
  await call('eikcoctl.dll',605,model,items);
  assert.deepEqual(ui.graphics!.frame(list,()=>true)?.rows,[{label:'短片',value:'.mp4',icon:undefined}]);
});
