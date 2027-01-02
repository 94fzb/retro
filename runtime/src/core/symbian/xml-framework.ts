// SymbianSource/oss.FCL.sf.os.xmlsrv: xml/xmlfw/{eabi/xmlframework2U.def,
// inc/contenthandler.h,inc/attribute.h} and xmlexpatparser/src/cexpat.cpp.
// Parse local UTF-8 descriptors only. No ECom plug-in, DTD or URL resolution.
import {SaxesParser,type SaxesTagNS,type SaxesAttributeNS} from 'saxes';
import type {ArmCpu} from '../handset/arm';
import type {Descriptors} from './descriptors';
import type {S60Link} from './linker';
import type {StringPools} from './string-pools';

const encoder=new TextEncoder();
const enum Slot {Declaration=0,End=1,Open=2,Close=3,Content=4,Instruction=9,Error=10}
type Event={slot:Slot.Declaration|Slot.Content;text:string}|
  {slot:Slot.Instruction;target:string;body:string}|{slot:Slot.Open|Slot.Close;tag:SaxesTagNS};
const maxDocument=1024*1024;
const attrSize=36; // RTagInfo (3 RString), RString value, TAttributeType
const noType=9; // EAttributeType_NONE
const enum XmlError {
  Syntax=-998,Empty=-997,Invalid=-996,Mismatch=-993,Duplicate=-992,Entity=-989,Encoding=-982,External=-979,
}

function stream(){
  const parser=new SaxesParser({xmlns:true}),events:Event[]=[];
  let depth=0,attributes=0;
  parser.on('doctype',()=>{throw XmlError.External;});
  parser.on('error',error=>{
    const message=error.message;
    if(message.includes('unexpected close tag')){
      // saxes reports the implicit close before it detects a mismatch.
      // Expat never sends OnEndElementL for the unmatched element.
      if(events.at(-1)?.slot===Slot.Close)events.pop();
      throw XmlError.Mismatch;
    }
    if(message.includes('duplicate attribute'))throw XmlError.Duplicate;
    if(message.includes('undefined entity'))throw XmlError.Entity;
    if(message.includes('document must contain a root element'))throw XmlError.Empty;
    throw XmlError.Syntax;
  });
  parser.on('xmldecl',({encoding})=>{
    if(encoding&&!/^utf-?8$/i.test(encoding))throw XmlError.Encoding;
    // The FP1 Expat adapter emits OnStartDocumentL from the declaration
    // handler only. An XML fragment without a declaration doesn't send it.
    events.push({slot:Slot.Declaration,text:encoding??''});
  });
  parser.on('attribute',()=>{if(++attributes>128)throw XmlError.Invalid;});
  parser.on('opentag',tag=>{
    if(++depth>64)throw XmlError.Invalid;
    attributes=0;
    events.push({slot:Slot.Open,tag});
  });
  parser.on('closetag',tag=>{depth--;events.push({slot:Slot.Close,tag});});
  const content=(text:string)=>{if(depth&&text)events.push({slot:Slot.Content,text});};
  parser.on('text',content);
  parser.on('cdata',content);
  parser.on('processinginstruction',({target,body})=>events.push({slot:Slot.Instruction,target,body}));
  return {parser,events,decoder:new TextDecoder('utf-8',{fatal:true}),size:0,failed:false,output:4*maxDocument};
}

interface Parser {
  handler:number;
  pool:number;
  active:boolean;
  input?:ReturnType<typeof stream>;
}

export class XmlFramework {
  private readonly parsers=new Map<number,Parser>();
  constructor(private readonly cpu:ArmCpu,private readonly des:Descriptors,private readonly strings:StringPools,
    private readonly alloc:(bytes:number)=>number,private readonly free:(ptr:number)=>void,
    private readonly virtual:S60Link['virtual'],private readonly push:(ptr:number)=>void,
    private readonly leave:(reason:number)=>never,private readonly invoke:(address:number,...args:number[])=>Promise<number>){}

  private mime(ptr:number){
    if(this.des.source(ptr,1).length>128||!/^(?:text|application)\/xml$/i.test(this.des.read8(ptr)))this.leave(-17551);
  }

  private create(mime:number,handler:number,cleanup:boolean){
    this.mime(mime);
    if(this.parsers.size>=8)this.leave(-4);
    const {cpu}=this;
    cpu.range(cpu.u32(handler),44);
    // CParser, CBase vtable, a private RStringPool and its empty table.
    const ptr=this.alloc(36);
    try{
      cpu.u32(ptr,ptr+8);cpu.u32(ptr+4,ptr+20);
      cpu.u32(ptr+8,this.virtual('CXmlParser',0));cpu.u32(ptr+12,this.virtual('CXmlParser',1));
      cpu.u32(ptr+16,this.virtual('euser.dll',2129));
      cpu.fill(ptr+20,0,16);
      this.strings.open(ptr+20,ptr+24);
      this.parsers.set(ptr,{handler,pool:cpu.u32(ptr+20),active:false});
    }catch(e){this.free(ptr);throw e;}
    if(cleanup)this.push(ptr);
    return ptr;
  }

  private notify(p:Parser,slot:Slot,...args:number[]){
    return this.invoke(this.cpu.u32(this.cpu.u32(p.handler)+4*slot),p.handler,...args);
  }

  private async event(p:Parser,event:Event){
    const {cpu,strings}=this,input=p.input!,tokens:number[]=[],buffers:number[]=[];
    const buffer=(n:number)=>{const ptr=this.alloc(n);buffers.push(ptr);return ptr;};
    const bytes=(text:string)=>{
      // A single large namespace declaration can be repeated on many tags.
      if((input.output-=text.length)<0)throw Error('S60 XML 回调数据超过预算');
      return encoder.encode(text);
    };
    const string=(ptr:number,text:string)=>{
      const data=bytes(text);
      if(data.length>65536)this.leave(-17568);
      let value='';
      for(let offset=0;offset<data.length;offset+=4096)value+=String.fromCharCode(...data.subarray(offset,offset+4096));
      const token=strings.fromText(p.pool,value,false);
      tokens.push(token);
      cpu.u32(ptr,p.pool);cpu.u32(ptr+4,token);
    };
    const tag=(ptr:number,name:SaxesTagNS|SaxesAttributeNS)=>{
      string(ptr,name.uri);string(ptr+8,name.prefix);string(ptr+16,name.local);
    };
    const descriptor=(text:string)=>{
      const data=bytes(text),ptr=buffer(data.length+4);
      cpu.u32(ptr,data.length);
      if(data.length)cpu.write(ptr+4,data);
      return ptr;
    };
    try{
      const {slot}=event;
      if(slot===Slot.Declaration){
        const ptr=buffer(8);
        string(ptr,event.text);
        await this.notify(p,slot,ptr,0);
      }else if(slot===Slot.Open||slot===Slot.Close){
        const ptr=buffer(slot===Slot.Open?56:24);
        tag(ptr,event.tag);
        if(slot===Slot.Close)await this.notify(p,slot,ptr,0);
        else{
          // RAttributeArray = RArrayBase. Namespace declarations aren't attributes.
          const attrs=Object.values(event.tag.attributes).filter(a=>a.name!=='xmlns'&&a.prefix!=='xmlns');
          const array=ptr+24,data=attrs.length?buffer(attrs.length*attrSize):0;
          cpu.fill(array,0,32);
          cpu.u32(array,attrs.length);cpu.u32(array+4,data);cpu.u32(array+8,attrSize);
          cpu.u32(array+16,attrs.length);cpu.u32(array+20,8);
          attrs.forEach((item,i)=>{
            const at=data+i*attrSize;
            tag(at,item);string(at+24,item.value);cpu.u32(at+32,noType);
          });
          await this.notify(p,slot,ptr,array,0);
        }
      }else if(slot===Slot.Content)await this.notify(p,slot,descriptor(event.text),0);
      else if(slot===Slot.Instruction)await this.notify(p,slot,descriptor(event.target),descriptor(event.body),0);
    }finally{
      for(const token of tokens)strings.release(p.pool,token);
      for(const ptr of buffers)this.free(ptr);
    }
  }

  private async parse(p:Parser,fragment:number|undefined,end:boolean){
    const input=p.input??=stream();
    p.active=true;
    try{
      const {length,ptr}=fragment===undefined?{length:0,ptr:0}:this.des.source(fragment,1);
      if((input.size+=length)>maxDocument)this.leave(-17568);
      this.des.charge(length);
      // Match the 2 KiB Expat input chunks. Run guest callbacks outside saxes:
      // a guest Leave must not be converted into a document syntax error.
      for(let offset=0;!input.failed&&(offset<length||end&&offset===length);){
        const done=offset===length,size=Math.min(2048,length-offset);
        let error=0;
        const data=size?this.cpu.read(ptr+offset,size):undefined;
        try{
          const text=input.decoder.decode(data,{stream:!done});
          input.parser.write(text);
          if(done)input.parser.close();
        }catch(e){
          if(typeof e==='number')error=e;
          else if(e instanceof TypeError)error=XmlError.Invalid;
          else throw e;
        }
        for(const event of input.events)await this.event(p,event);
        input.events.length=0;
        if(error){
          input.failed=true;
          await this.notify(p,Slot.Error,error);
        }else if(done)await this.notify(p,Slot.End,0);
        if(done)break;
        offset+=size;
      }
      if(end)p.input=undefined;
      return 0;
    }catch(e){p.input=undefined;throw e;}
    finally{p.active=false;}
  }

  call(library:string,n:number):number|Promise<number>|undefined{
    const {cpu}=this,a=cpu.reg(0),b=cpu.reg(1);
    const p=this.parsers.get(a);
    if(library==='CXmlParser'){
      if(!p||p.active||n>1||cpu.u32(a+20)!==p.pool)return;
      this.parsers.delete(a);
      this.strings.close(a+20);
      if(n===1)this.free(a);
      return a;
    }
    if(n===40||n===41)return this.create(a,b,n===41);
    if(n===49)return cpu.u32(a+32);
    if(n===50){cpu.range(a,attrSize);return a+24;}
    if(n===51||n===56){cpu.range(a,n===51?attrSize:8);return a;}
    if(n>=59&&n<=61){cpu.range(a,24);return a+8*(n-59);}
    if(!p)return;
    if(n===32)return a+20;
    if(p.active)this.leave(-14);
    if(n===33)this.mime(b);
    if(n===33||n===34||n===31){
      p.input=undefined;
      if(n!==31)return 0;
    }
    if(n===31||n===42||n===43)return this.parse(p,n===43?undefined:b,n!==42);
  }
}
