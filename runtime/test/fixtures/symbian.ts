import {deflateSync} from 'node:zlib';

const uid = 0xf123abcd;
function word(value:number) {
  const b=Buffer.alloc(4);
  b.writeUInt32LE(value);
  return b;
}
function sized(body: Buffer) {
  return Buffer.concat([word(body.length),body,Buffer.alloc((-body.length)&3)]);
}
function field(type:number,...parts: Buffer[]) {
  return Buffer.concat([word(type),sized(Buffer.concat(parts))]);
}
function array(type:number,...items: Buffer[]) {
  return field(2,word(type),...items.map(item=>item.subarray(4)));
}
const str=(s:string)=>field(1,Buffer.from(s,'utf16le'));
const wide=(n:number)=>Buffer.concat([word(n),word(0)]);
function packed(payload:Buffer,method=1,size=payload.length) {
  return field(3,word(method),wide(size),method?deflateSync(payload):payload);
}
const app=Buffer.from('local application'), image=Buffer.from('icon');
function description(path:string, index:number, bytes:Buffer, op=1) {
  const caps=index===0?[field(41,word(1))]:[];
  return field(24,str(path),str(''),...caps,field(25,word(1),field(37,Buffer.alloc(20))),
    word(op),word(0),wide(bytes.length),wide(bytes.length),word(index));
}
function install(files:Buffer[],ifs:Buffer[]=[],embedded:Buffer[]=[]) {
  return field(28,array(24,...files),array(13,...embedded),array(26,...ifs));
}
const target='!:\\sys\\bin\\counter.exe';
function sample({method=1,path=target,index=0,app:payload=app,fileSize=Number(payload.length),unit=0,extra=false,declaredUid=uid,ctrlSize=0,
  languageIds=[1,31],title='',additional=[] as Buffer[],options=field(16,array(33))}={}) {
  // Synthetic metadata and payloads. Hashes and signatures are not verified.
  const info=field(14,field(9,word(uid)),str('vendor'),array(1,...languageIds.map(id=>str(title||(id===31?'计数器':'Counter')))),
    array(1,...languageIds.map(id=>str(id===31?'作者':'Author'))),field(4,word(2),word(5),word(20)),field(8),Buffer.of(0,0));
  const languages=field(15,array(11,...languageIds.map(id=>field(11,word(id)))));
  const branches:Buffer[]=extra?[field(26,field(29),install([description('C:\\one',1,image)]),
    array(27,field(27,field(29),install([description('C:\\two',1,image)]))))]:[];
  branches.push(...additional);
  const block=install([description(path,index,payload),description('!:\\resource\\icon.mif',1,image),
    description('!:\\private\\data',9,Buffer.alloc(0),8)],branches,extra?[field(13)]:[]);
  const controller=field(13,info,options,languages,field(17),field(19),block,field(39),field(40,word(unit)));
  const data=field(30,array(31,field(31,array(32,field(32,packed(payload,method,fileSize)),field(32,packed(image,0))))));
  return Buffer.concat([word(0x10201a7a),word(0),word(declaredUid),word(0),
    field(12,field(34,Buffer.alloc(2)),field(35,Buffer.alloc(2)),packed(controller,method,ctrlSize||controller.length),data)]);
}

// Original EKA2 fixture. The instruction words below include the ELF import
// slots. No SDK, third-party application, firmware or cross-compiler required.
function exe(code:number[],slots:number[]|Record<string,number[]>=[],library='euser{000a0000}[100039e5].dll'){
  const groups=Object.entries(Array.isArray(slots)?slots.length?{[library]:slots}:{}:slots);
  const start=156, size=code.length*4, block=start+size;
  let name=groups.reduce((size,[,list])=>size+8+4*list.length,4);
  const bytes=Buffer.alloc(block+(groups.length?groups.reduce((size,[key])=>size+key.length+1,name):0));
  const put=(p:number,n:number)=>bytes.writeUInt32LE(n,p);
  put(0,0x1000007a);put(8,uid);put(16,0x434f5045);put(44,0x1200002a);
  put(48,size);put(56,4096);put(60,65536);put(64,16384);put(76,0x8000);
  put(96,size);put(100,start);put(122,0x2001);put(128,uid);
  code.forEach((n,i)=>put(start+4*i,n));
  if(groups.length){
    put(84,groups.length);put(108,block);
    put(block,bytes.length-block);
    let offset=block+4;
    for(const [key,list] of groups){
      put(offset,name);put(offset+4,list.length);
      list.forEach((v,i)=>put(offset+8+i*4,v*4));
      bytes.write(key,block+name);
      offset+=8+4*list.length;
      name+=key.length+1;
    }
  }
  return bytes;
}
export {uid,word,field,str,array,app,image,description,install,target,sample,exe};

// Format the percentage and traffic size used by UC. The first TReal is
// in r2/r3 and the second must skip a stack word after the %S pointer.
// Return TDesC16::Compare so a wrong result also fails the guest test.
export function formatProbe(){
  const code=[
    0xe92d4010,0xe24dd058, // save r4/lr and reserve 88 bytes
    0xe3a00203,0xe58d0010,0xe3a00020,0xe58d0014, // TBuf16<32> at SP+16
    0,0xe58d0000, // 6: store descriptor address for %S at SP
    0xe3a02000,0xe58d2008,0xe59f3038,0xe58d300c, // 3.875 at SP+8
    0xe28d0010,0,0xe59f3024, // 13: template address in r1, 12.5 in r2/r3
    0xe59fc018,0xe12fff3c, // TDes16::Format
    0xe28d0010,0,0xe59fc00c,0xe12fff3c, // 18: expected text, TDesC16::Compare
    0xe28dd058,0xe8bd8010,
    973,1822,0x40290000,0x400f0000,
  ];
  function literal(pc:number,reg:number,text:string){
    code[pc]=0xe28f0000+(reg<<12)+4*(code.length-pc-2); // adr rN, TBufC16
    code.push(text.length);
    for(let i=0;i<text.length;i+=2)code.push((text.charCodeAt(i)|(text.charCodeAt(i+1)<<16))>>>0);
  }
  literal(6,0,'流量');
  literal(13,1,'%.2lf%% %S %.1fM');
  literal(18,1,'12.50% 流量 3.9M');
  return sample({app:exe(code,[23,24])});
}

// Exercise the ARM vtable sequence used for a dotted line in an off-screen
// 8x1 bitmap. Return zero only for black at x=0 followed by white at x=1.
export function dottedPenProbe(){
  const code=[0xe92d4010,0xe24dd038]; // save r4/lr and reserve 56 bytes
  const imports:{pc:number;lib:string;n:number}[]=[];
  function call(lib:string,n:number){
    imports.push({pc:code.length,lib,n});
    code.push(0,0xe12fff3c);
  }
  function draw(slot:number,arg:number){
    code.push(0xe1a00004,arg,0xe594c000,0xe59cc000+4*slot,0xe12fff3c); // blx gc->vptr[slot]
  }
  code.push(0xe1a0000d);call('fbscli.dll',31); // CFbsBitmap at SP
  code.push(0xe3a00008,0xe58d0018,0xe3a00001,0xe58d001c); // TSize(8,1)
  code.push(0xe1a0000d,0xe28d1018,0xe3a0200c);call('fbscli.dll',26); // EColor16MA
  code.push(0xe1a0000d);call('bitgdi.dll',44); // CFbsBitmapDevice::NewL
  code.push(0xe28d1020);call('bitgdi.dll',14); // CreateContext
  code.push(0xe59d4020,0xe3a004ff,0xe58d0024); // gc in r4 and black at SP+36
  draw(16,0xe3a01002); // EDottedPen
  draw(15,0xe28d1024); // SetPenColor
  code.push(0xe3a00001,0xe58d0018);
  draw(17,0xe28d1018); // SetPenSize(1,1)
  code.push(0xe3a00000,0xe58d0028,0xe58d002c,0xe58d0034,0xe3a00008,0xe58d0030,0xe28d2030);
  draw(27,0xe28d1028); // DrawLine((0,0),(8,0))
  code.push(0xe1a0000d);call('fbscli.dll',108); // DataAddress
  code.push(0xe5d01000,0xe5d00004,0xe22000ff,0xe1800001,0xe28dd038,0xe8bd8010);
  const slots:Record<string,number[]>={};
  for(const {pc,lib,n} of imports){
    code[pc]=0xe59fc000+4*(code.length-pc-2);
    (slots[lib]??=[]).push(code.length);
    code.push(n);
  }
  return sample({app:exe(code,slots)});
}

// First boot creates a one-byte file via RFs / RFile, subsequent boots read
// its byte as the process exit code. No special host hooks or host filesystem.
export function storageProbe(value=42,fail=false,optional=false,file='data'){
  const name=Buffer.alloc(Math.ceil(file.length/2)*4);
  name.write(file,'utf16le');
  const code=[
    0xe92d4010,0xe24dd020, // push {r4,lr}; sub sp,sp,#32
    0xe1a0000d,0xe3e01000, // RFs at SP
    0,0xe12fff3c,          // 4: Connect
    0xe28d0004,0xe1a0100d,0,0xe3a03000, // RFile at SP+4, read mode
    0,0xe12fff3c,          // 10: Open
    0xe3500000,0x1a00000a, // bne create (25)
    0xe3a00203,0xe58d000c, // TBuf8 at SP+12
    0xe3a00001,0xe58d0010, // capacity 1
    0xe28d0004,0xe28d100c,
    0,0xe12fff3c,          // 20: Read
    0xe5dd0014,0xe28dd020,0xe8bd8010, // ldrb from SP+20; return
    0xe28d0004,0xe1a0100d,0,0xe3a03c02, // EFileWrite
    0,0xe12fff3c,          // 29: Create
    0xe28d0004,0,          // descriptor containing the byte
    0,0xe12fff3c,          // 33: Write
    0xe28dd020,fail?0xe5900000:0xe8bd8010,
    68,93,255,105,97,      // 37: EFSRV slots
    1,value,               // 42: TBufC8
    file.length,...Array.from({length:name.length/4},(_,i)=>name.readUInt32LE(4*i)), // 44: TBufC16
  ];
  const slots=[4,10,20,29,33].map((pc,i)=>{
    const slot=37+i;
    code[pc]=0xe59fc000+4*(slot-pc-2); // ldr ip, [pc,#offset]
    return slot;
  });
  for(const i of [8,27])code[i]=0xe28f2000+4*(44-i-2);
  code[32]=0xe28f1000+4*(42-32-2);
  const program=exe(code,slots,'efsrv{000a0000}[100039e4].dll');
  if(!optional)return sample({app:program});
  return sample({app:program,
    options:field(16,array(33,field(33,array(1,str('Helper'),str('辅助程序'))))),
    additional:[field(26,field(29,word(14),word(1)),
      install([description('!:/sys/bin/helper.exe',0,program)]),array(27))],
  });
}
