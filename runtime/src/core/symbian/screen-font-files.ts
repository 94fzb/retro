import type {ArmCpu} from '../handset/arm';
import type {FileServer} from './file-server';
import type {ScreenFonts} from './fonts';
import {directUid,uidCheck} from './permanent-store';
import {decodeScsu,ScsuError} from './resources';

interface Typeface {name:string;flags:number;heights:number[]}

// FNTBODY.CPP, FNTSTORE.CPP: the direct GDR store links bitmap sizes to
// SCSU typeface names. Read metadata only. Glyphs still come from the
// existing screen font renderer, never a globally installed browser font.
export function gdrTypefaces(bytes:Uint8Array):Typeface[]|number{
  const data=new DataView(bytes.buffer,bytes.byteOffset,bytes.length);
  const u32=(at:number)=>data.getUint32(at,true);
  if(bytes.length<20||u32(0)!==directUid||u32(4)!==0x10000039)return -5;
  if(uidCheck(bytes)!==u32(12))return -20;
  const root=u32(16);
  if(root<20||root+16>bytes.length)return -20;
  const version=u32(root);
  if(![39,41,42].includes(version))return -5;
  let at=u32(root+12);
  if(at<20||at+4>bytes.length)return -20;
  const count=u32(at),sizes=new Map<number,number>();
  if(!count||count>256)return -20;
  at+=4;
  const fixed=version>=42?32:27;
  for(let i=0;i<count;i++){
    if(at+fixed>bytes.length)return -20;
    const id=u32(at),height=bytes[at+7],sections=u32(at+fixed-4);
    if(!height||height>127||sizes.has(id)||!sections||sections>256)return -20;
    const metrics=u32(at+fixed-12);
    if(metrics<20||metrics+4>bytes.length)return -20;
    sizes.set(id,height);
    at+=fixed;
    for(let j=0;j<sections;j++,at+=12){
      if(at+12>bytes.length||data.getUint16(at,true)>data.getUint16(at+2,true))return -20;
      for(const p of [u32(at+4),u32(at+8)])if(p<20||p+4>bytes.length)return -20;
    }
  }
  if(at+4>bytes.length)return -20;
  const faces:Typeface[]=[],total=u32(at);at+=4;
  if(!total||total>128)return -20;
  for(let i=0;i<total;i++){
    const length=bytes[at++]/4;
    if(!Number.isInteger(length)||length<1||length>24)return -20;
    let name='';
    try{
      decodeScsu(()=>name.length<length?bytes[at++]:undefined,v=>name+=String.fromCharCode(v));
    }catch(error){if(error instanceof ScsuError)return -20;throw error;}
    if(name.length!==length||at+5>bytes.length)return -20;
    const flags=bytes[at++],links=u32(at);at+=4;
    if(!links||links>256||at+links*6>bytes.length)return -20;
    const heights=new Set<number>();
    for(let j=0;j<links;j++,at+=6){
      const height=(sizes.get(u32(at))??0)*bytes[at+5];
      if(!height||height>512)return -20;
      heights.add(height);
    }
    faces.push({name,flags,heights:[...heights].sort((a,b)=>a-b)});
  }
  return faces;
}

export class ScreenFontFiles {
  private next=1;
  private readonly files=new Map<number,{device:number;path:string;refs:number;faces:Typeface[]}>();
  constructor(private readonly cpu:ArmCpu,private readonly alloc:(n:number)=>number,
    private readonly free:(p:number)=>void){}
  remove(device:number,id=0){
    for(const [key,file] of this.files){
      if(file.device===device&&(!id||id===key&&!--file.refs))this.files.delete(key);
    }
    return 0;
  }
  call(n:number,fs:FileServer,fonts:ScreenFonts){
    const {cpu}=this,device=cpu.reg(0),b=cpu.reg(1),c=cpu.reg(2);
    if(n===15){
      cpu.range(c,4);
      const source=fs.target(b);
      if(typeof source==='number')return source;
      if(/^.:\\private\\/i.test(source.path))return -21;
      // A single bitmap store can supply many named faces. Clients often
      // add the same installed file before each font request.
      for(const [id,file] of this.files)if(file.device===device&&file.path===source.path&&source.readOnly){
        file.refs++;
        cpu.u32(c,id);
        return 0;
      }
      if(this.files.size>=16)return -4;
      const bytes=fs.readResource(b,0,2*1024*1024);
      if(typeof bytes==='number')return bytes;
      const faces=gdrTypefaces(bytes);
      if(typeof faces==='number')return faces;
      const id=this.next++;
      this.files.set(id,{device,path:source.path,refs:1,faces});cpu.u32(c,id);
      return 0;
    }
    if(n===16)return this.remove(device,b);
    if(n>=21&&n<=28)return fonts.call('MGraphicsDeviceMap',n-19);
    if(n===17||n===18){
      const len=cpu.u32(c),requested=cpu.u32(c+56);
      if(len>24||requested>512)return -6;
      const name=fonts.readText(c).toLowerCase();
      for(const {faces} of this.files.values()){
        const face=faces.find(f=>f.name.toLowerCase()===name);
        if(!face)continue;
        const height=face.heights.reduce((a,b)=>Math.abs(b-requested)<Math.abs(a-requested)?b:a);
        if(height===requested)break;
        const spec=this.alloc(72);
        if(!spec)return -4;
        try{
          cpu.write(spec,cpu.read(c,72));cpu.u32(spec+56,height);
          cpu.reg(2,spec);
          return fonts.call('CGraphicsDevice',17);
        }finally{cpu.reg(2,c);this.free(spec);}
      }
      return fonts.call('CGraphicsDevice',17);
    }
    if(n<7||n>9)return;
    const faces=[...this.files.values()].flatMap(f=>f.faces);
    if(n===7)return 1+faces.length;
    const index=n===8?c:b;
    if(!index)return fonts.call('CGraphicsDevice',n);
    const face=faces[index-1];
    if(!face)return -6;
    const twips=(px:number)=>Math.round(px*1440/200);
    if(n===9)return c<face.heights.length?twips(face.heights[c]):-6;
    cpu.fill(b,0,72);
    cpu.u32(b,face.name.length);
    for(let i=0;i<face.name.length;i++)cpu.u16(b+4+2*i,face.name.charCodeAt(i));
    cpu.u32(b+52,face.flags);cpu.u32(b+56,face.heights.length);
    cpu.u32(b+60,twips(face.heights[0]));cpu.u32(b+64,twips(face.heights.at(-1)!));
    return 0;
  }
}
