import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import {ArmCpu,RAM_BASE} from '../src/core/mrp/cpu';
import {Descriptors} from '../src/core/symbian/descriptors';
import {SymbianDrives} from '../src/core/symbian/drives';
import {FileServer} from '../src/core/symbian/file-server';
import {OpenCFiles,estlibStdio} from '../src/core/symbian/open-c-files';

const wasm=readFile(new URL('../src/core/mrp/arm.wasm',import.meta.url));
const path=RAM_BASE+64,mode=path+1024,out=mode+32;
async function setup(failAllocation=false){
  const cpu=await ArmCpu.create(await wasm),des=new Descriptors(cpu);
  const drives=new SymbianDrives({uid:0x20001111,name:'App',vendor:'Retro',version:'1',warnings:[],
    files:[
      {path:'C:/private/00000002/hidden',index:0,operation:1,bytes:Uint8Array.of(70)},
      {path:'C:/private/20001111/Initial.bin',index:1,operation:1,bytes:Uint8Array.of(1,2,3)},
      {path:'C:/data/installed',index:2,operation:1,bytes:Uint8Array.of(99)},
    ]});
  const fs=new FileServer(cpu,des,drives);
  let next=RAM_BASE+0x40000,error=0;
  const freed:number[]=[],logs:string[]=[];
  const libc=new OpenCFiles(cpu,des,fs,n=>failAllocation?0:(next+=n)-n,p=>freed.push(p),e=>error=e,line=>logs.push(line));
  function call(n:number,...args:number[]){
    for(let i=0;i<4;i++)cpu.reg(i,args[i]??0);
    return libc.call(n)!;
  }
  function open(name:string,flags='rb',wide=false){
    const encoding=wide?'utf16le':'utf8';
    cpu.write(path,Buffer.from(name+'\0',encoding));
    cpu.write(mode,Buffer.from(flags+'\0',encoding));
    return call(wide?481:90,path,mode);
  }
  return {cpu,des,drives,fs,freed,logs,call,open,errno:()=>error};
}

test('Open C stdio handles binary input, inline getc, partial objects, seek and pushback',async()=>{
  const {cpu,drives,open,call,errno,freed}=await setup();
  drives.write(drives.privatePath+'书.pdf',Uint8Array.of(0,255,128,42,15));
  const file=open('书.pdf');
  assert.ok(file);
  assert.equal(cpu.u16(file+12),4);
  assert.equal(call(409,0x41,file),0x41);
  assert.equal(call(117,file),0x41);
  assert.equal(call(106,file),0);
  cpu.u32(file+4,-1); // __sgetc macro
  assert.equal(call(17,file),0);
  assert.equal(cpu.u32(file+4),0);
  assert.equal(call(83,file),255);
  assert.equal(call(106,file),2);
  assert.equal(call(97,out,2,2,file),1);
  assert.deepEqual([...cpu.read(out,3)],[128,42,15]);
  assert.equal(call(79,file),1);
  assert.equal(call(80,file),0);
  assert.equal(call(117,file),-1);
  assert.equal(call(409,9,file),9);
  assert.equal(call(106,file),4);
  assert.equal(call(79,file),0);
  assert.equal(call(97,out,1,1,file),1);
  assert.equal(cpu.read(out,1)[0],9);
  assert.equal(call(79,file),0);
  assert.equal(call(83,file),-1);
  assert.equal(call(102,file,-2,2),0);
  assert.equal(call(117,file),42);
  assert.equal(call(409,1,file),1);
  assert.equal(call(102,file,-3,1),0);
  assert.equal(call(117,file),0);
  assert.equal(call(102,file,-1,0),-1);
  assert.equal(errno(),22);
  assert.equal(call(106,file),1);
  assert.equal(call(97,0,0,100,file),0);
  assert.equal(call(97,out,0x10000,0x10000,file),0);
  assert.equal(call(80,file),1);
  call(51,file);
  assert.equal(call(80,file),0);
  assert.equal(call(75,file),0);
  assert.equal(call(75,file),-1);
  assert.equal(errno(),9);
  assert.deepEqual(freed,[file]);
});

test('Open C vfprintf consumes an aligned va_list on the guest stack, charging padding and rejecting invalid streams',async()=>{
  const {cpu,des,call,errno}=await setup();
  const fp=call(18),list=out+4;
  cpu.write(path,Buffer.from('%llx %s %05d\0'));
  cpu.write(mode,Buffer.from('TTF\0'));
  cpu.u32(list,123);cpu.u32(list+4,2);cpu.u32(list+8,1);
  cpu.u32(list+12,mode);cpu.u32(list+16,-2);
  assert.equal(call(417,fp,path,list),'100000002 TTF -0002'.length);
  assert.equal(des.formatC(path,0,list),'100000002 TTF -0002');
  assert.equal(call(417,0,path,list),-1);
  assert.equal(errno(),9);
  assert.throws(()=>call(417,fp,path,list+1),/未对齐/);
  cpu.write(path,Buffer.from('%50000d\0'));
  const before=des.remainingBytes;
  assert.equal(call(337,0,0,path,12),50000);
  assert(before-des.remainingBytes>=50000);
});

test('Open C uses private guest paths and participates in RFile exclusions',async()=>{
  const {cpu,des,fs,drives,open,call,errno}=await setup();
  assert.equal(open('C:/PrIvAtE/00000002/hidden'),0);
  assert.equal(errno(),13);
  for(const name of ['C:/dir/../escape','file:///test','//host/folder','E:/missing'])assert.equal(open(name),0);
  for(const name of ['C:/PrIvAtE/00000002/hidden','C:/dir/../escape','file:///test','//host/folder',
    'C:/data/installed','C:/sys/bin/app.exe','E:/resource/data','Z:/file'])assert.equal(open(name,'wb'),0);
  for(const flags of ['r+','rbb','wr','xb','a++','w+b+'])assert.equal(open('new',flags),0);
  assert.equal(drives.stat(drives.privatePath+'new').size,undefined);
  cpu.write(path,[0xff,0]);cpu.write(mode,[114,0]);
  assert.equal(call(90,path,mode),0);
  assert.equal(errno(),86);
  assert.equal(open('a'.repeat(257)),0);
  assert.equal(errno(),63);
  drives.write('E:/file',Uint8Array.of(3));
  const session=out+4,handle=out+8,file=open('E:/file');
  assert.ok(file);
  assert.equal(open('e:/FILE','wb'),0);
  assert.equal(errno(),16);
  assert.equal(drives.read('E:/file')![0],3);
  des.initBuf16(path,256);des.write16(path,'E:\\file');
  assert.equal(fs.connect(session),0);
  cpu.reg(3,0x200);
  assert.equal(fs.call(93,handle,session,path),-14);
  assert.equal(fs.call(65,session,path),-14);
  assert.equal(call(75,file),0);
  cpu.reg(3,0x200);
  assert.equal(fs.call(93,handle,session,path),0);
  assert.equal(open('e:/FILE'),0);
  assert.equal(errno(),16);
});

test('Open C wfopen streams an authorized card without a whole-file copy or private save',async()=>{
  const {cpu,drives,open,call}=await setup();
  const size=2*1024*1024,reads:number[][]=[];
  assert.equal(open('E:/书.pdf','r',true),0);
  drives.mountCard({capacity:size,free:0,entries:[{path:'E:\\书.pdf',directory:false,readOnly:true,size}],
    read(name,start,length){
      assert.equal(name,'E:\\书.pdf');
      reads.push([start,length]);return new Uint8Array(length).fill(245);
    },async commit(){assert.fail('no card writes');}});
  assert.equal(open('e:/书.PDF','wb',true),0);
  const f=open('e:/书.PDF','rb',true);
  assert.ok(f);assert.deepEqual(reads,[]);
  assert.equal(call(102,f,-4,2),0);
  assert.equal(call(97,out,1,8,f),4);
  assert.equal(cpu.u32(out),0xf5f5f5f5);
  assert.deepEqual(reads,[[size-4,4]]);
  assert.equal(call(75,f),0);
  await drives.commitCard();
  assert.deepEqual(drives.snapshot().files,[]);
});

test('ESTLIB public stdio uses the same isolated streams, cursor and EOF flags as Open C',async()=>{
  const {cpu,drives,call}=await setup();
  const est=(n:number,...args:number[])=>call(estlibStdio.get(n)!,...args);
  drives.write(drives.privatePath+'a.bin',Uint8Array.of(42,99));
  cpu.write(path,Buffer.from('a.bin\0'));cpu.write(mode,Buffer.from('rb\0'));
  const fp=est(140,path,mode);
  assert.ok(fp);
  assert.equal(est(144,out,1,3,fp),2);
  assert.equal(est(133,fp),1);
  assert.equal(est(148,fp,1,0),0);
  assert.equal(est(152,fp),1);
  assert.equal(est(136,fp),99);
  assert.equal(est(131,fp),0);
  assert.equal(est(136,fp),-1);
  cpu.write(mode,Buffer.from('wb\0'));
  const writer=est(140,path,mode);
  assert.ok(writer);
  assert.equal(drives.stat(drives.privatePath+'a.bin').size,0);
  cpu.write(out,[0,255,128,1]);
  assert.equal(est(153,out,2,2,writer),2);
  assert.equal(est(152,writer),4);
  assert.equal(est(135,writer),0);
  assert.equal(est(131,writer),0);
  assert.equal(est(153,out,2,2,writer),0);
  const restarted=await setup();
  restarted.drives.restore(JSON.parse(JSON.stringify(drives.snapshot())));
  const reader=restarted.open('A.bin');
  assert.equal(restarted.call(97,out,1,4,reader),4);
  assert.deepEqual([...restarted.cpu.read(out,4)],[0,255,128,1]);
});

test('update streams invalidate read-ahead, zero fill holes and append after seeking',async()=>{
  const {cpu,fs,des,drives,call,open}=await setup();
  const fp=open('文本','w+b',true);
  assert.ok(fp);
  const session=out+64,handle=out+72;
  des.initBuf16(path,256);des.write16(path,'文本');
  assert.equal(fs.connect(session),0);
  cpu.reg(3,1); // shared reader still excluded
  assert.equal(fs.call(93,handle,session,path),-14);
  cpu.write(out,[10,11,12,13]);
  assert.equal(call(113,out,2,2,fp),2);
  assert.equal(call(102,fp,0,0),0);
  assert.equal(call(83,fp),10);
  assert.equal(call(102,fp,0,1),0);
  assert.equal(call(93,255,fp),255);
  assert.equal(call(102,fp,-1,1),0);
  assert.equal(call(83,fp),255);
  assert.equal(call(102,fp,2,2),0);
  assert.equal(call(93,99,fp),99);
  assert.equal(call(75,fp),0);
  const append=open('文本','ab+',true);
  assert.equal(call(83,append),10);
  assert.equal(call(102,append,0,0),0);
  assert.equal(call(93,42,append),42);
  assert.equal(call(106,append),8);
  assert.equal(call(75,append),0);
  assert.deepEqual([...drives.read(drives.privatePath+'文本')!],[10,255,12,13,0,0,99,42]);
});

test('SIS private defaults use a copy on first write only, keeping installed bytes and SID isolation',async()=>{
  const {cpu,fs,drives,call,open,errno}=await setup();
  const fp=open('initial.BIN','rb+');
  assert.ok(fp);
  assert.equal(call(83,fp),1);
  assert.deepEqual(drives.snapshot().files,[]);
  assert.equal(call(102,fp,1,0),0);
  assert.equal(call(93,42,fp),42);
  assert.equal(call(93,43,fp),43);
  assert.equal(call(93,44,fp),44);
  assert.equal(open('retro-stdio/initial.bin'),0);
  assert.equal(errno(),16);
  assert.equal(call(102,fp,0,0),0);
  assert.equal(call(97,out,1,4,fp),4);
  assert.deepEqual([...cpu.read(out,4)],[1,42,43,44]);
  assert.equal(call(75,fp),0);
  assert.deepEqual([...drives.read(drives.privatePath+'Initial.bin')!],[1,2,3]);
  const entry=fs.entry('initial.bin');
  assert(typeof entry!=='number'&&entry.size===4);
  const restarted=await setup();
  restarted.drives.restore(drives.snapshot());
  const reader=restarted.open('C:/PrIvAtE/20001111/INITIAL.BIN');
  assert.equal(restarted.call(97,out,1,4,reader),4);
  assert.deepEqual([...restarted.cpu.read(out,4)],[1,42,43,44]);
  assert.equal(restarted.call(75,reader),0);
  const replacement=restarted.open('initial.bin','wb');
  assert.ok(replacement);
  assert.equal(restarted.call(93,7,replacement),7);
  assert.equal(restarted.call(75,replacement),0);
  const replaced=restarted.open('initial.bin');
  assert.equal(restarted.call(83,replaced),7);
  assert.equal(restarted.call(83,replaced),-1);
});

test('stdio errors preserve cursor and bytes, enforce rights independently of guest FILE flags',async()=>{
  const {cpu,drives,call,open,errno}=await setup();
  const fp=open('x','wb');
  assert.ok(fp);
  assert.equal(call(113,0,0,4,fp),0);
  assert.equal(call(80,fp),0);
  assert.equal(call(83,fp),-1);
  assert.equal(errno(),9);
  assert.equal(call(80,fp),1);
  call(51,fp);
  assert.equal(call(113,0,65536,65536,fp),0);
  assert.equal(errno(),84);
  assert.equal(call(80,fp),1);
  assert.equal(call(113,0,1,SymbianDrives.maxFileSize+1,fp),0);
  assert.equal(errno(),27);
  assert.throws(()=>call(113,0,1,2,fp),/内存越界/);
  assert.equal(call(102,fp,SymbianDrives.maxFileSize,0),0);
  assert.equal(call(93,2,fp),-1);
  assert.equal(errno(),27);
  assert.equal(call(106,fp),SymbianDrives.maxFileSize);
  assert.equal(call(75,fp),0);
  const reader=open('x');
  cpu.u16(reader+12,8);
  assert.equal(call(93,77,reader),-1);
  assert.equal(errno(),9);
  assert.equal(call(80,reader),1);
  assert.equal(drives.stat(drives.privatePath+'x').size,0);
  const limited=await setup(true);
  limited.drives.write(drives.privatePath+'x',Uint8Array.of(2));
  assert.equal(limited.open('x','w'),0);
  assert.equal(limited.errno(),12);
  assert.deepEqual([...limited.drives.read(drives.privatePath+'x')!],[2]);
});

test('mounted card quota failures stay local, commit successful writes outside private saves',async()=>{
  const {cpu,drives,call,open,errno}=await setup();
  let committed=false;
  drives.mountCard({capacity:2,free:2,entries:[],read(){assert.fail('empty card');},
    async commit({files}){
      assert.deepEqual(files,[{path:'E:\\file',bytes:Uint8Array.of(5,6)}]);committed=true;
    }});
  const fp=open('E:/file','wb');
  cpu.write(out,[5,6,7]);
  assert.equal(call(113,out,2,1,fp),1);
  assert.equal(call(113,out+2,1,1,fp),0);
  assert.equal(errno(),28);
  assert.equal(call(80,fp),1);
  assert.equal(call(106,fp),2);
  assert.equal(call(75,fp),0);
  assert.deepEqual(drives.snapshot().files,[]);
  await drives.commitCard();
  assert(committed);
});

test('ESTLIB formatted and character output uses the guest file or explicit stdout',async()=>{
  const {cpu,drives,call,open,logs}=await setup();
  const est=(n:number,...args:number[])=>call(estlibStdio.get(n)!,...args);
  const fp=open('log','w');
  cpu.write(out,Buffer.from('%d\0'));
  cpu.u32(out+4,14);
  assert.equal(est(141,fp,out,12),2);
  assert.equal(est(142,0x12c,fp),44);
  assert.equal(est(278,fp,out,out+4),2);
  assert.equal(est(211,32,fp),32);
  assert.equal(est(143,out,fp),2);
  assert.equal(est(131,fp),0);
  assert.equal(Buffer.from(drives.read(drives.privatePath+'log')!).toString(),'12,14 %d');
  assert.deepEqual(logs,[]);
  assert.equal(est(153,out,1,2,call(20)),2);
  assert.equal(est(141,call(18),out,5),1);
  assert.deepEqual(logs,['%d','5']);
});
