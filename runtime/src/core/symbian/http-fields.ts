import type {ArmCpu} from '../handset/arm';
import {MAX_HEADERS,MAX_REQUEST} from '../handset/http-wire';
import type {Descriptors} from './descriptors';
import type {StringPools} from './string-pools';

// SymbianSource httptransportfw/{EABI/httpU.def,core/{RHTTPPropertySet,
// rhttpheaders,CHeaders}.cpp,core/CHeaderField.h}. A THTTPHdrVal occupies
// three words. String values store an RString or RStringF inline.
type Value=[type:number,low:number,high:number];
interface Field {
  parts:Value[];
  raw?:{ptr:number;length:number};
  // Content-Type has a single part. The field owns both folded names and values.
  parameters?:Map<number,Value>;
}
interface Collection {pool:number;fields:Map<number,Field>}
const enum Err {NotFound=-1,NoMemory=-4,NotSupported=-5}
const isString=([type]:Value)=>type===1||type===3;
const token=/^[!#$%&'*+.^_~|\x60a-zA-Z0-9-]+$/;
const headerValue=/^[\t\x20-\x7e\x80-\xff]*$/;
function trimOWS(value:string){
  let start=0,end=value.length;
  while(start<end&&(value[start]===' '||value[start]==='\t'))start++;
  while(end>start&&(value[end-1]===' '||value[end-1]==='\t'))end--;
  return value.slice(start,end);
}

// CHttpGeneralHeaderReader::DecodeContentTypeL separates a single media type
// from its folded parameters. A quoted value may contain a semicolon.
function* contentParameters(value:string){
  const pair=/;[ \t]*([^;= \t]+)[ \t]*=[ \t]*(?:"((?:[^"\\]|\\.)*)"|([^;" \t]+))[ \t]*(?=;|$)/y;
  pair.lastIndex=value.indexOf(';');
  if(pair.lastIndex<0)return;
  for(let match;(match=pair.exec(value));){
    const [,name,quoted,plain]=match;
    if(!token.test(name)||plain!==undefined&&!token.test(plain))continue;
    const text=quoted===undefined?plain:quoted.replace(/\\(.)/g,'$1');
    if(text)yield [name,text] as const;
  }
}

export class HttpFields {
  private readonly collections=new Map<number,Collection>();

  constructor(private readonly cpu:ArmCpu,private readonly des:Descriptors,
    private readonly strings:StringPools,private readonly leave:(reason:number,name:string)=>never,
    private readonly allocate:(size:number)=>number,private readonly free:(ptr:number)=>void){}

  create(handle:number):void{
    this.destroy(handle);
    this.collections.set(handle,{pool:this.cpu.u32(handle),fields:new Map()});
  }

  destroy(handle:number):void{
    const collection=this.collections.get(handle);
    if(!collection)return;
    this.clear(collection);
    this.collections.delete(handle);
  }

  private read(ptr:number):Value{
    return [this.cpu.u32(ptr),this.cpu.u32(ptr+4),this.cpu.u32(ptr+8)];
  }

  private write(ptr:number,value:Value){
    this.cpu.range(ptr,12);
    value.forEach((word,i)=>this.cpu.u32(ptr+4*i,word));
    return ptr;
  }

  private retain(value:Value){
    return !isString(value)||this.strings.retain(value[1],value[2]);
  }

  private release(value:Value){
    if(isString(value))this.strings.release(value[1],value[2]);
  }

  private remove({fields,pool}:Collection,name:number){
    const field=fields.get(name);
    if(!field)return Err.NotFound;
    if(field.raw)this.free(field.raw.ptr);
    for(const part of field.parts)this.release(part);
    if(field.parameters)for(const [key,value] of field.parameters){
      this.strings.release(pool,key);
      this.release(value);
    }
    this.strings.release(pool,name);
    fields.delete(name);
    return 0;
  }

  private clear(collection:Collection){
    for(const name of collection.fields.keys())this.remove(collection,name);
  }

  private collection(handle:number){
    const collection=this.collections.get(handle);
    if(!collection)throw Error('S60 HTTP 头句柄无效');
    return collection;
  }

  /** Match the logical HTTP socket's case, value and size rules. Body length
   * and authority still need to be checked against the transaction itself. */
  requestHeaders(handle:number):Record<string,string>{
    const {fields,pool}=this.collection(handle);
    if(fields.size>100)throw Error('HTTP 请求头过多');
    const headers:Record<string,string>=Object.create(null);
    let size=2;
    for(const [key,{raw,parts}] of fields){
      const name=this.strings.text(pool,key);
      if(!token.test(name))throw Error('HTTP 请求头名称无效');
      const lower=name.toLowerCase();
      if(Object.hasOwn(headers,lower))throw Error('重复的 HTTP 请求头');
      if(['transfer-encoding','upgrade','expect'].includes(lower))throw Error('不支持此 HTTP 请求传输方式');
      size+=name.length+4;
      let value='';
      if(raw){
        size+=raw.length;
        if(size>MAX_HEADERS)throw Error('HTTP 请求头超过 16 KiB');
        this.des.charge(raw.length);
        value=String.fromCharCode(...this.cpu.read(raw.ptr,raw.length));
      }else{
        for(const [i,[type,lo,hi]] of parts.entries()){
          if(type!==0&&type!==1&&type!==3)throw Error('不支持此 HTTP 请求头类型');
          const part=type===0?String(lo|0):this.strings.text(lo,hi);
          size+=part.length+(i?2:0);
          if(size>MAX_HEADERS)throw Error('HTTP 请求头超过 16 KiB');
          value+=(i?', ':'')+part;
        }
      }
      if(!headerValue.test(value))throw Error('HTTP 请求头值无效');
      headers[lower]=trimOWS(value);
    }
    const length=headers['content-length'];
    if(length!==undefined&&(!/^\d+$/.test(length)||Number(length)>MAX_REQUEST))
      throw Error('HTTP 请求体长度无效');
    return headers;
  }

  /** A response owns the borrowed raw descriptors and any decoded values.
   * Build a replacement first so a failed allocation cannot leak a partial set. */
  responseHeaders(handle:number,headers:readonly string[][]):void{
    const previous=this.collection(handle),{pool}=previous;
    if(headers.length>128)throw Error('HTTP 响应头过多');
    const combined=new Map<string,string>();
    let size=2;
    for(const [name,value] of headers){
      if(typeof name!=='string'||typeof value!=='string')throw Error('HTTP 响应头无效');
      size+=name.length+value.length+4;
      if(size>MAX_HEADERS)throw Error('HTTP 响应头超过 16 KiB');
      if(!token.test(name)||!headerValue.test(value))throw Error('HTTP 响应头无效');
      const lower=name.toLowerCase(),old=combined.get(lower);
      combined.set(lower,old===undefined?value:old+', '+value);
    }
    const next:Collection={pool,fields:new Map()};
    try{
      for(const [name,value] of combined){
        const key=this.strings.fromText(pool,name,true);
        const field:Field={parts:[]};
        next.fields.set(key,field);
        const ptr=this.allocate(Math.max(1,value.length));
        if(!ptr)throw Error('S60 HTTP 响应头内存不足');
        field.raw={ptr,length:value.length};
        if(value.length)this.cpu.write(ptr,Uint8Array.from(value,c=>c.charCodeAt(0)));
        if(name==='content-length'){
          const length=trimOWS(value);
          if(/^\d+$/.test(length)&&Number(length)<=0x7fffffff)field.parts.push([0,Number(length),0]);
        }else if(name==='content-type'){
          const mime=trimOWS(value.split(';',1)[0]),parts=mime.split('/');
          if(parts.length!==2||!parts.every(part=>token.test(part)))continue;
          field.parts.push([3,pool,this.strings.fromText(pool,mime,true)]);
          for(const [name,text] of contentParameters(value)){
            const parameters=field.parameters??=new Map<number,Value>();
            if(parameters.size>=128)throw Error('HTTP 响应头参数过多');
            const key=this.strings.fromText(pool,name,true);
            if(parameters.has(key)){this.strings.release(pool,key);continue;}
            try{parameters.set(key,[3,pool,this.strings.fromText(pool,text,true)]);}
            catch(error){this.strings.release(pool,key);throw error;}
          }
        }
      }
    }catch(error){
      this.clear(next);
      throw error;
    }
    this.clear(previous);
    this.collections.set(handle,next);
  }

  // THTTPHdrFieldIter is returned via a hidden result pointer. Its two
  // words borrow the CHeaders handle and hold the index (-1 at end).
  private iterator(n:number,a:number,b:number){
    if(n===141||n===142)return a;
    const {cpu}=this,handle=cpu.u32(n===195?b:a);
    const fields=this.collections.get(handle)?.fields;
    if(!fields)return;
    cpu.range(a,8);
    let index=cpu.u32(a+4)|0;
    if(n===225)return Number(index===-1);
    if(n===195||n===140){
      cpu.u32(a,handle);
      index=0;
    }else if(n===144&&index>=0)index++;
    if(index<0||index>=fields.size)index=-1;
    cpu.u32(a+4,index);
    // operator() returns a one-word RStringTokenF, without taking a reference.
    if(n===143)return index<0?0:[...fields.keys()][index];
    return n===195?a:0;
  }

  call(n:number):number|undefined{
    const {cpu}=this,a=cpu.reg(0),b=cpu.reg(1),c=cpu.reg(2),d=cpu.reg(3);
    if(n===195||n===225||n>=140&&n<=144)return this.iterator(n,a,b);
    switch(n){
      case 4:case 10:case 15:return this.write(a,[0,b,0]);
      case 5:case 7:case 12:return this.write(a,[1,b,c]);
      case 6:case 8:case 13:return this.write(a,[3,b,c]);
      case 11:case 16:return this.write(a,[4,0,0]);
      case 183:return cpu.u32(a+4);
      case 184:case 186:cpu.write(a,cpu.read(b+4,8));return a;
      case 185:{ // Copy has a hidden result pointer. Str/StrF above only borrow.
        cpu.range(a,12);
        const value=this.read(b);
        if(this.retain(value))return this.write(a,value);
        return;
      }
      case 187:return cpu.u32(a);
      case 189:case 190:{
        const [type,lo,hi]=this.read(a);
        const equal=type===b&&lo===c&&(type===0||hi===d);
        return Number(n===189?equal:!equal);
      }
      case 122:case 123:cpu.u32(a,0);return a;
      case 33:case 34:case 35:case 36:case 37:case 119:case 120:case 121:
      case 193:case 194:case 196:case 197:case 217:case 299:case 301:case 303:case 304:break;
      default:return;
    }
    const collection=this.collections.get(cpu.u32(a));
    if(!collection)return;
    if(n===121||n===35){this.clear(collection);return 0;}
    const {pool,fields}=collection;
    if(b!==pool||!c)return;
    const field=fields.get(c);
    switch(n){
      case 33:return this.remove(collection,c);
      case 120:this.remove(collection,c);return 0;
      case 217:
        if(!field?.parts.length)return 0;
        this.write(d,field.parts[0]);
        return 1;
      case 193:
        if(field?.raw&&!field.parts.length)this.leave(Err.NotSupported,'FieldPartsL');
        return field?.parts.length??0;
      case 194:case 301:{ // TPtrC8 borrows storage until the field changes.
        if(!field?.raw){
          const error=field?Err.NotSupported:Err.NotFound;
          return n===301?this.leave(error,'GetRawFieldL'):error;
        }
        cpu.range(d,8);
        cpu.u32(d,0x10000000|field.raw.length);
        cpu.u32(d+4,field.raw.ptr);
        return 0;
      }
      case 196:
        if(field?.raw&&!field.parts.length)return Err.NotSupported;
        if(!field?.parts[d])return Err.NotFound;
        this.write(cpu.argument(4),field.parts[d]);
        return 0;
      case 197:{ // GetParam: the parameter RStringF straddles r3 and the stack.
        if(d!==pool||cpu.argument(6)!==0)return Err.NotFound;
        const parameter=field?.parameters?.get(cpu.argument(4));
        if(!parameter)return Err.NotFound;
        this.write(cpu.argument(5),parameter);
        return 0;
      }
      case 36:
        if(field?.raw)return Err.NotSupported;
        if(!field?.parts[d])return Err.NotFound;
        this.release(field.parts.splice(d,1)[0]);
        if(!field.parts.length)this.remove(collection,c);
        return 0;
    }
    // SetProperty replaces a value while SetField appends a part.
    const property=n===119||n===299,raw=n===34||n===303;
    const fail=(reason:number)=>n===119||n===34||n===37?
      this.leave(reason,property?'SetPropertyL':raw?'SetRawFieldL':'SetFieldL'):reason;
    if(!field&&fields.size>=128)return fail(Err.NoMemory);
    if(raw){
      if(field?.parts.length)return fail(Err.NotSupported);
      // CHeaders::SetRawFieldL appends the separator only on later writes.
      const chunks=field?.raw?[field.raw,this.des.source(cpu.argument(4),1)]:[];
      chunks.push(this.des.source(d,1));
      const length=chunks.reduce((sum,chunk)=>sum+chunk.length,0);
      if(length>65536)return fail(Err.NoMemory);
      const ptr=this.allocate(Math.max(1,length));
      if(!ptr)return fail(Err.NoMemory);
      if(!field&&!this.strings.retain(pool,c)){this.free(ptr);return;}
      let at=ptr;
      for(const chunk of chunks){
        if(chunk.length)cpu.write(at,cpu.read(chunk.ptr,chunk.length));
        at+=chunk.length;
      }
      if(field?.raw)this.free(field.raw.ptr);
      fields.set(c,{parts:[],raw:{ptr,length}});
      return 0;
    }
    if(field?.raw!==undefined)return fail(Err.NotSupported);
    if(!property&&field&&field.parts.length>=128)return fail(Err.NoMemory);
    // The first three words are this and the folded field name. The value
    // straddles r3 and the first two caller stack slots.
    const value:Value=[d,cpu.argument(4),cpu.argument(5)];
    if(!this.retain(value))return;
    if(!field){
      if(!this.strings.retain(pool,c)){this.release(value);return;}
      fields.set(c,{parts:[value]});
    }else if(property){
      for(const old of field.parts)this.release(old);
      field.parts=[value];
    }else field.parts.push(value);
    return 0;
  }
}
