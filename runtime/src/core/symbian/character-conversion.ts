// CHARCONV EABI. UIDs: charconvfw/charconv_fw/inc/charconv.h. MIB values
// come from the IANA character set registry. Name lookup does not prepare
// a converter or make optional conversion plug-ins available.
import type {ArmCpu} from '../handset/arm';
import {gbkPair,gbkUnit} from '../handset/gbk';
import type {Descriptors} from './descriptors';
import type {FixedArrays} from './fixed-arrays';

type Codec='ascii'|'latin1'|'cp1252'|'utf8'|'gbk'|'gb2312';
type Charset={uid:number;mib:number;name:string;aliases?:string[];codec?:Codec};
const sets:Charset[]=[
  {uid:0x10004cc6,mib:3,name:'US-ASCII',aliases:['ascii','iso-ir-6'],codec:'ascii'},
  {uid:0x10003b10,mib:4,name:'ISO-8859-1',aliases:['latin1','iso-ir-100'],codec:'latin1'},
  {uid:0x100012b6,mib:2252,name:'windows-1252',aliases:['cp1252'],codec:'cp1252'},
  {uid:0x1000582d,mib:106,name:'UTF-8',codec:'utf8'},
  {uid:0x1000582c,mib:1012,name:'UTF-7'},
  {uid:0x101f3fae,mib:1014,name:'UTF-16LE'},
  {uid:0x101f4052,mib:1013,name:'UTF-16BE'},
  {uid:0x10000fbe,mib:2025,name:'GB2312',codec:'gb2312'},
  {uid:0x10003ecb,mib:113,name:'GBK',aliases:['cp936'],codec:'gbk'},
  {uid:0x10287038,mib:114,name:'GB18030'},
  {uid:0x10000fbf,mib:2026,name:'Big5'},
  {uid:0x10000fbd,mib:17,name:'Shift_JIS'},
  {uid:0x10006067,mib:18,name:'EUC-JP'},
];
const label=(name:string)=>name.toLowerCase().replace(/[-_]/g,'');
const byName=new Map<string,number>();
for(const set of sets)for(const name of [set.name,...set.aliases??[]])byName.set(label(name),set.uid);

// GB2312 has 6,763 ideographs plus the assigned cells in the first nine
// symbol rows. TextDecoder('gb2312') accepts GBK extensions as well.
function inGb2312(pair:number){
  const row=pair>>>8,col=pair&255;
  if(col<0xa1||col>0xfe)return false;
  if(row>=0xb0&&row<=0xf7)return row!==0xd7||col<0xfa;
  switch(row){
    case 0xa1:case 0xa3:return true;
    case 0xa2:return col>=0xb1&&col<=0xe2||col>=0xe5&&col<=0xee||col>=0xf1&&col<=0xfc;
    case 0xa4:return col<=0xf3;
    case 0xa5:return col<=0xf6;
    case 0xa6:return col<=0xb8||col>=0xc1&&col<=0xd8;
    case 0xa7:return col<=0xc1||col>=0xd1&&col<=0xf1;
    case 0xa8:return col<=0xba||col>=0xc5&&col<=0xe9;
    case 0xa9:return col>=0xa4&&col<=0xef;
    default:return false;
  }
}

// charconv.h SCharacterSet = identifier, flags, HBufC* name. Only advertise
// codecs the runtime can actually prepare. None require a plug-in filename.
const available=sets.filter(set=>set.codec);
export function availableCharacterSets(cpu:ArmCpu,fixed:FixedArrays){
  const bytes=(name:string)=>4+4*Math.ceil(name.length/2);
  const {self,data,extra}=fixed.createRecords(12,available.length,
    available.reduce((total,set)=>total+bytes(set.name),0));
  let ptr=extra;
  for(const [i,{uid,name}] of available.entries()){
    cpu.u32(data+12*i,uid);
    cpu.u32(data+12*i+8,ptr);
    cpu.u32(ptr,name.length);
    for(let j=0;j<name.length;j++)cpu.u16(ptr+4+j*2,name.charCodeAt(j));
    ptr+=bytes(name);
  }
  return self;
}

// AutoDetectCharacterSetL. Confidence is a heuristic over the supplied
// sample and available local codecs. A file probe may cut the last
// multibyte character in half, unlike a complete document conversion.
export function detectCharacterSet(cpu:ArmCpu,des:Descriptors,fixed:FixedArrays){
  const confidence=cpu.reg(0),identifier=cpu.reg(1),array=fixed.records(cpu.reg(2),12);
  if(!array)return;
  cpu.range(confidence,4);cpu.range(identifier,4);
  const candidates=new Set<number>();
  for(let i=0;i<array.count;i++)candidates.add(cpu.u32(array.data+i*12));
  const {ptr,length}=des.source(cpu.reg(3),1),size=Math.min(length,65536);
  des.charge(size);
  const sample=size?cpu.read(ptr,size):new Uint8Array();
  let best=0,uid=0;
  const offer=(codec:Codec,score:number)=>{
    const candidate=available.find(s=>s.codec===codec)!;
    if(score>best&&candidates.has(candidate.uid)){best=score;uid=candidate.uid;}
  };
  if(size&&!sample.some(b=>b===0||b<9||b>13&&b<32)){
    const ascii=sample.every(b=>b<128);
    if(ascii)offer('ascii',100);
    try{
      const text=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(sample,{stream:true});
      if(text.length)offer('utf8',text.charCodeAt(0)===0xfeff?100:ascii?80:95);
    }catch{/* Try the installed legacy encodings below. */}
    if(best<90&&!ascii){
      let count=0,gb2312=true;
      for(let i=0;i<size;i++){
        if(sample[i]<128)continue;
        if(i+1===size)break;
        const pair=sample[i]<<8|sample[++i];
        if(!gbkUnit(pair)){count=0;break;}
        if(!inGb2312(pair))gb2312=false;
        count++;
      }
      if(count){
        const score=Math.min(90,50+count*5);
        if(gb2312)offer('gb2312',score);
        offer('gbk',score);
      }
    }
    offer('cp1252',30);offer('latin1',30);
  }
  cpu.u32(confidence,best);cpu.u32(identifier,uid);
  return 0;
}

// SymbianSource charconvplugins/data/{gbk,gb2312}.ctl: every non-ASCII
// lead takes one trailing byte, and a replacement is the full-width ？.
function chinese(cpu:ArmCpu,des:Descriptors,out:number,input:number,encode:boolean,
                 gb2312:boolean,count?:number,first?:number){
  const {ptr,length}=des.source(input,encode?2:1),capacity=cpu.u32(out+4);
  const limit=Math.min(length,encode?capacity:2*capacity);
  des.charge(limit*(encode?2:1));
  const source=limit?cpu.read(ptr,limit*(encode?2:1)):new Uint8Array();
  const bytes=new Uint8Array(2*Math.min(length,capacity));
  let read=0,used=0,errors=0,offset=-1;
  while(read<length&&used<(encode?capacity:2*capacity)){
    const unit=encode?source[2*read]|source[2*read+1]<<8:source[read];
    if(encode){
      if(unit<128){bytes[used++]=unit;read++;continue;}
      if(used+2>capacity)break;
      let pair=gb2312&&unit===0x30fb?0xa1a4:unit===0x2015?0xa1aa:gbkPair(unit);
      if(!pair||gb2312&&(!inGb2312(pair)||unit===0xb7||unit===0x2014)){
        if(!errors++)offset=read;
        pair=0xa3bf;
      }
      bytes[used++]=pair>>>8;bytes[used++]=pair;
      read++;
    }else{
      if(unit>=128&&read+1>=length){
        if(!read)return -20;
        break;
      }
      const pair=unit<<8|source[read+1];
      let value=unit<128?unit:gb2312&&!inGb2312(pair)?undefined:
        pair===0xa1a4&&gb2312?0x30fb:pair===0xa1aa?0x2015:gbkUnit(pair);
      if(value===undefined){
        if(!errors++)offset=read;
        value=0xfffd;
      }
      bytes[used++]=value;bytes[used++]=value>>>8;
      read+=unit<128?1:2;
    }
  }
  if(encode)des.writeBytes(out,[bytes.subarray(0,used)]);
  else{
    des.setLength16(out,used/2);
    des.charge(used);
    if(used)cpu.write(des.source(out,2).ptr,bytes.subarray(0,used));
  }
  if(count!==undefined)cpu.u32(count,errors);
  if(first!==undefined)cpu.u32(first,offset);
  return length-read;
}

export function convertCharacters(cpu:ArmCpu,des:Descriptors,n:number,converters:Map<number,number>,
                                  alloc:(size:number)=>number,leave:(code:number)=>never){
  const a=cpu.reg(0),b=cpu.reg(1),c=cpu.reg(2),d=cpu.reg(3);
  // HBufC owns its data. An empty result still returns a valid allocation.
  function heapString(data:Uint8Array,width:1|2){
    des.charge(data.length);
    const ptr=alloc(4+Math.max(width,data.length));
    cpu.u32(ptr,data.length/width);
    if(data.length)cpu.write(ptr+4,data);
    return ptr;
  }
  // CnvUtfConverter has static methods: the input of either L variant is r0.
  if(n===2)return des.toUtf8(a,b);
  if(n===4)return des.fromUtf8(a,b);
  if(n===6){
    const text=des.read16(a);
    if(/[\ud800-\udfff]/u.test(text))return leave(-20); // KErrCorrupt
    return heapString(new TextEncoder().encode(text),1);
  }
  if(n===8){
    const {ptr,length}=des.source(a,1);
    des.charge(length);
    const bytes=length?cpu.read(ptr,length):new Uint8Array();
    let text:string;
    try{text=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes);}
    catch{return leave(-20);}
    const units=new Uint16Array(text.length);
    for(let i=0;i<text.length;i++)units[i]=text.charCodeAt(i);
    return heapString(new Uint8Array(units.buffer),2);
  }

  const selected=converters.get(a);
  if(selected===undefined)return;
  if(n===22){
    // This setting applies to tables with unspecified byte order. Our
    // single-byte, UTF-8 and GB tables all have a fixed order.
    if(b>1)return;
    cpu.u32(a+12,b);
    return 0;
  }
  if(n===25)return byName.get(label(des.read8(b)))??0;
  if(n===23)return sets.find(s=>s.mib===b)?.uid??0;
  if(n===21||n===24||n===16){
    const set=sets.find(s=>s.uid===b);
    if(n===21)return set?.mib??0;
    if(n===24)return set?heapString(new TextEncoder().encode(set.name),1):0;
    converters.set(a,set?.codec?b:0);
    return set?.codec?0:1; // EAvailable, ENotAvailable
  }
  const codec=sets.find(s=>s.uid===selected)?.codec;
  if(!codec)return;
  if(n>=33&&n<=35){
    const count=n>=34?cpu.argument(4):undefined,first=n===35?cpu.argument(5):undefined;
    cpu.u32(d,0); // Stateless, leave incomplete input bytes for the caller.
    if(codec==='gbk'||codec==='gb2312')return chinese(cpu,des,b,c,false,codec==='gb2312',count,first);
    if(codec!=='utf8')return des.singleByte(b,c,false,codec,count,first);
    if(count!==undefined)cpu.u32(count,0);
    if(first!==undefined)cpu.u32(first,-1);
    return des.fromUtf8(b,c);
  }
  if(n===36||n===38||n===39){
    const count=n===36?undefined:d,first=n===39?cpu.argument(4):undefined;
    if(codec==='gbk'||codec==='gb2312')return chinese(cpu,des,b,c,true,codec==='gb2312',count,first);
    return codec==='utf8'?des.toUtf8(b,c,count,first):des.singleByte(b,c,true,codec,count,first);
  }
}
