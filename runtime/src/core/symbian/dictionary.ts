import type {ArmCpu} from '../handset/arm';
import type {Descriptors} from './descriptors';
import type {SymbianDrives} from './drives';
import type {FileServer} from './file-server';
import type {S60Link} from './linker';
import {decodePermanent,encodePermanent,limit,permanentUid} from './permanent-store';
import {externalizeText,header,internalizeText,readHeader,readStreamText,readWidths,streamLowWord,writeWidths} from './file-streams';

interface StoreHost {
  fs:FileServer;
  alloc:(size:number)=>number;
  free:(ptr:number)=>void;
  leave:(error:number)=>never;
  virtual:S60Link['virtual'];
}
interface FileStore {
  id:number;
  file:Exclude<ReturnType<FileServer['openDictionary']>,number>;
  saved:Map<number,Uint8Array>;
}

function unpack(bytes:Uint8Array,id:number,leave:StoreHost['leave']){
  const corrupt=()=>leave(-20);
  const {type,root,streams}=decodePermanent(bytes,leave);
  if(type[1]!==0x100000e4||type[2]!==id)return corrupt();
  const read=(handle:number)=>{
    const data=streams.get(handle)??corrupt();
    streams.delete(handle);
    return data;
  };
  const dictionary=read(root);
  const view=new DataView(dictionary.buffer,dictionary.byteOffset,dictionary.length);
  let pos=0;
  const total=readHeader(()=>dictionary[pos++]??corrupt(),corrupt);
  if(pos+8*total!==dictionary.length)return corrupt();
  const saved=new Map<number,Uint8Array>();
  for(;pos<dictionary.length;pos+=8){
    const uid=view.getUint32(pos,true);
    if(saved.has(uid))return corrupt();
    saved.set(uid,read(view.getUint32(pos+4,true)));
  }
  return saved;
}

function pack(id:number,entries:Map<number,Uint8Array>){
  const cardinality=header(entries.size),rootSize=cardinality.length+8*entries.size;
  if(rootSize>limit)return;
  const dictionary=new Uint8Array(rootSize),view=new DataView(dictionary.buffer);
  const streams=new Map<number,Uint8Array>([[1,dictionary]]);
  dictionary.set(cardinality);
  let pos=cardinality.length;
  for(const uid of [...entries.keys()].sort((a,b)=>a-b)){
    const handle=streams.size+1;
    view.setUint32(pos,uid,true);view.setUint32(pos+4,handle,true);pos+=8;
    streams.set(handle,entries.get(uid)!);
  }
  return encodePermanent({type:[permanentUid,0x100000e4,id],root:1,streams});
}

type Entries=Map<number,Uint8Array|null>;
interface Stream {
  entries:Entries;
  uid:number;
  writable:boolean;
  data:Uint8Array;
  pos:number;
  buffer?:number;
  // Permanent file streams have a separate stream and store commit.
  permanent?:{fixed:boolean;pending:boolean;cancel?:()=>void;changed:()=>void};
}

// Keep legacy EIKCORE OpenIniFileLC saves as one private file per UID.
// Explicit CDictionaryFileStore instances are keyed by their RFs paths.
export class IniStores {
  private readonly stores=new Map<number,Entries>();
  private readonly named=new Map<number,FileStore>();
  private readonly streams=new Map<number,Stream>();
  private remaining=16*1024*1024;
  constructor(private readonly cpu:ArmCpu,private readonly des:Descriptors,private readonly drives:SymbianDrives,
              private readonly host?:StoreHost){}

  private path(uid:number){return this.drives.privatePath+'retro-ini\\'+uid.toString(16)+'.bin';}
  private charge(size:number){
    if(size>this.remaining)throw Error('S60 应用设置数据超过预算');
    this.remaining-=size;
  }
  open(address:number){
    if(this.stores.has(address)||this.streams.has(address))throw Error('S60 应用设置已经打开');
    if(this.stores.size>=32)throw Error('S60 应用设置句柄过多');
    this.stores.set(address,new Map());
  }

  // RStoreReadStream / RStoreWriteStream share the same serialization and
  // commit boundary as RDictionary streams, but IDs are local to a store.
  attach(address:number,entries:Map<number,Uint8Array>,uid:number,writable:boolean,data:Uint8Array,
         permanent?:Stream['permanent'],expose=false){
    if(this.stores.has(address)||this.streams.has(address))return -14;
    if(this.streams.size>=512)return -4;
    this.cpu.range(address,4);
    const stream:Stream={entries,uid,writable,data,pos:0,permanent};
    if(expose&&this.host){
      const buffer=this.host.alloc(40);
      if(!buffer)return -4;
      try{
        this.cpu.u32(buffer,buffer+4);
        for(let i=0;i<9;i++)this.cpu.u32(buffer+4+i*4,this.host.virtual('HPermanentStoreBuf',i));
        this.cpu.u32(address,buffer);
        stream.buffer=buffer;
      }catch(error){this.host.free(buffer);throw error;}
    }
    this.streams.set(address,stream);
    return 0;
  }
  inUse(entries:Map<number,Uint8Array>,query:'pending'|'open'|number){
    for(const stream of this.streams.values())if(stream.entries===entries&&
      (query==='open'||(query==='pending'?stream.permanent?.pending:stream.uid===query)))return true;
    return false;
  }
  detach(entries:Map<number,Uint8Array>){
    for(const [ptr,stream] of this.streams)if(stream.entries===entries)this.close(ptr);
  }
  // MStreamBuf::SeekL and SizeL target the stream's source/sink, not
  // the stack RStoreReadStream object. EMark=0 queries without moving.
  buffer(slot:number):number|undefined{
    const {cpu,host}=this,ptr=cpu.reg(0);
    if(!host||!ptr)return;
    for(const [address,stream] of this.streams)if(stream.buffer===ptr){
      const b=cpu.reg(1),c=cpu.reg(2);
      if(slot===0){this.close(address);return 0;}
      if(slot===1){if(stream.writable)this.publish(stream);return 0;}
      if(slot===8){
        if(c>2||!b&&c===1||b&&b!==(stream.writable?2:1))host.leave(-6);
        const size=stream.data.length;
        const requested=(c===0?0:c===1?stream.pos:size)+(cpu.reg(3)|0);
        const result=Math.min(size,Math.max(0,requested));
        if(b)stream.pos=result;
        if(result!==requested)host.leave(-25);
        return result;
      }
      if(slot===2&&!stream.writable){
        if(c>0x0fffffff)host.leave(-6);
        const count=Math.min(c,stream.data.length-stream.pos);
        this.charge(count);
        if(count)cpu.write(b,stream.data.subarray(stream.pos,stream.pos+count));
        stream.pos+=count;
        return count;
      }
      if(slot===5&&stream.writable){
        if(c>0x0fffffff)host.leave(-6);
        if(c){
          const bytes=cpu.read(b,c);
          this.reserve(stream,c).set(bytes);
        }
        return 0;
      }
    }
  }
  readHeapText(address:number,max:number){
    const stream=this.streams.get(address);
    if(!stream||stream.writable||!this.host)return;
    return readStreamText(max,this.host.leave,()=>{
      this.charge(1);
      if(stream.pos<stream.data.length)return stream.data[stream.pos++];
    });
  }
  private openFile(fs:number,name:number,id:number){
    const host=this.host!;
    if(this.stores.size>=32)host.leave(-4);
    const file=host.fs.openDictionary(fs,name,limit);
    if(typeof file==='number')return host.leave(file);
    let address=0;
    try{
      this.charge(file.data?.length??0);
      const saved=file.data?.length?unpack(file.data,id,host.leave):new Map<number,Uint8Array>();
      address=host.alloc(12);
      if(!address)host.leave(-4);
      this.cpu.u32(address,address+4);
      for(let i=0;i<2;i++)this.cpu.u32(address+4+i*4,host.virtual('CDictionaryFileStore',i));
      if(!file.data?.length){
        const error=file.commit(pack(id,saved)!);
        if(error)host.leave(error);
      }
      this.open(address);
      this.named.set(address,{id,file,saved});
      return address;
    }catch(error){
      if(address)host.free(address);
      file.close();
      throw error;
    }
  }
  destroy(slot:number){
    const ptr=this.cpu.reg(0);
    if(slot>1||!this.named.has(ptr))return;
    this.close(ptr,slot===1);
    return ptr;
  }
  close(address:number,release=true){
    const entries=this.stores.get(address);
    if(entries){
      for(const [id,stream] of this.streams)if(stream.entries===entries)this.streams.delete(id);
      this.stores.delete(address);
      const named=this.named.get(address);
      if(named){
        this.named.delete(address);
        named.file.close();
        if(release)this.host!.free(address);
      }
    }else{
      const stream=this.streams.get(address);
      stream?.permanent?.cancel?.();
      if(stream?.buffer){
        if(this.cpu.u32(address)===stream.buffer)this.cpu.u32(address,0);
        this.host!.free(stream.buffer);
      }
      this.streams.delete(address);
    }
  }

  private publish(stream:Stream){
    if(!stream.entries.has(stream.uid))this.charge(32);
    if(stream.permanent){
      stream.permanent.changed();
      stream.permanent.pending=false;
      stream.permanent.cancel=undefined;
      stream.permanent.fixed=true;
    }
    stream.entries.set(stream.uid,stream.data);
  }

  // OpenL overwrites a fixed-size frame in place. CreateL/ReplaceL
  // build a new one. Copy on write keeps other readers and the last
  // successful stream commit independent of subsequent edits.
  private reserve(stream:Stream,count:number){
    const offset=stream.pos,end=offset+count;
    if(stream.permanent?.fixed&&end>stream.data.length)this.host!.leave(-9);
    const size=Math.max(end,stream.data.length);
    this.charge(size);
    const next=new Uint8Array(size);
    next.set(stream.data);
    stream.data=next;
    stream.pos=end;
    if(stream.permanent)stream.permanent.pending=true;
    return next.subarray(offset,end);
  }

  call(n:number,push:(a:number)=>void):number|undefined{
    const {cpu,drives}=this;
    const a=cpu.reg(0),b=cpu.reg(1),c=cpu.reg(2);
    if((n===453||n===454)&&this.host){
      const ptr=this.openFile(a,b,c);
      if(n===454)push(ptr);
      return ptr;
    }
    if(n===474||n===475||n===476||n===477){
      const entries=this.stores.get(b);
      if(!entries||this.streams.has(a)||this.stores.has(a))return;
      if(this.streams.size>=512)throw Error('S60 设置流句柄过多');
      const writable=n>=476;
      let data:Uint8Array|null|undefined;
      if(writable)data=new Uint8Array();
      else if(entries.has(c))data=entries.get(c);
      else if(this.named.has(b))data=this.named.get(b)!.saved.get(c);
      else{
        const path=this.path(c);
        this.charge(drives.stat(path).size??0);
        data=drives.read(path);
      }
      // RDictionaryReadStream attaches an empty source for an absent UID.
      if(!data&&this.named.has(b))data=new Uint8Array();
      if(!data)throw Error('S60 设置流不存在');
      cpu.range(a,4);
      this.streams.set(a,{entries,uid:c,writable,data,pos:0});
      if(n&1)push(a);
      return 0;
    }
    const stream=this.streams.get(n===3?c:n===7||n===13||n===15?b:a);
    if(stream){
      const fail=(code:number):never=>{
        if(this.host)this.host.leave(code);
        throw Error('S60 设置流错误 '+code);
      };
      const reserve=(count:number)=>this.reserve(stream,count);
      if(n===3&&stream.writable){ // ExternalizeL(TPoint, RWriteStream&)
        const next=reserve(8),view=new DataView(next.buffer,next.byteOffset,8);
        view.setUint32(0,a,true);view.setUint32(4,b,true);return 0;
      }
      if(!stream.writable&&(n===15||n===103||n===104||n===107||n===108||n===110)){
        const unit=n===104||n>=108?2:1,descriptor=n>=107;
        const count=n===15?8:n===108?cpu.u32(b+4):c;
        if(count>0x0fffffff)fail(-6);
        if(descriptor&&count>cpu.u32(b+4))fail(-9);
        const end=stream.pos+count*unit;
        if(end>stream.data.length)fail(-25);
        const ptr=n===15?a:descriptor?this.des.source(b,unit).ptr:b;
        this.charge(end-stream.pos);
        if(descriptor){
          if(unit===1)this.des.setLength8(b,count);
          else this.des.setLength16(b,count);
        }
        if(count)cpu.write(ptr,stream.data.subarray(stream.pos,end));
        stream.pos=end;
        return 0;
      }
      if(stream.writable&&(n===170||n===171||n===175||n===176||n===177)){
        const unit=n===171||n>=176?2:1;
        const input=n<=171?{ptr:b,length:c}:this.des.source(b,unit);
        const count=n===176?input.length:c;
        if(count>input.length||count>0x0fffffff)fail(-6);
        if(count){
          const source=cpu.read(input.ptr,count*unit);
          reserve(source.length).set(source);
        }
        return 0;
      }
      if(n===7||n===13){
        if(stream.writable!==(n===7))return;
        const leave=this.host?.leave??((code:number):never=>{throw Error('S60 设置流错误 '+code);});
        if(stream.writable){
          externalizeText(cpu,this.des,a,leave,reserve);
        }else{
          let pos=stream.pos;
          internalizeText(cpu,this.des,a,leave,()=>{this.charge(1);return stream.data[pos++];});
          stream.pos=pos;
        }
        return 0;
      }
      if(n===(stream.writable?168:112)||stream.writable&&n===179){this.close(a);return 0;}
      if(n===(stream.writable?169:102)){push(a);return 0;}
      const width=(stream.writable?writeWidths:readWidths).get(n);
      if(width){
        if(stream.writable){
          const low=streamLowWord(cpu,n),next=reserve(width);
          for(let i=0;i<width;i++)next[i]=(i<4?low:cpu.reg(3))>>>((i&3)*8);
          return 0;
        }
        if(stream.pos+width>stream.data.length){
          if(this.host)this.host.leave(-25);
          throw Error('S60 设置流提前结束');
        }
        this.charge(width);
        const data=new DataView(stream.data.buffer,stream.data.byteOffset+stream.pos,width);
        stream.pos+=width;
        if(width===8)cpu.reg(1,data.getUint32(4,true));
        if(width===1)return n===113?data.getInt8(0):data.getUint8(0);
        if(width===2)return n===95?data.getInt16(0,true):data.getUint16(0,true);
        return n===96?data.getInt32(0,true):data.getUint32(0,true);
      }
      if(n===105&&!stream.writable){
        const end=stream.pos+cpu.u32(b+4);
        if(end>stream.data.length){
          if(this.host)this.host.leave(-25);
          throw Error('S60 设置流提前结束');
        }
        this.charge(end-stream.pos);
        let result='';
        for(let pos=stream.pos;pos<end;pos+=4096){
          const stop=Math.min(end,pos+4096);
          result+=String.fromCharCode(...stream.data.subarray(pos,stop));
        }
        this.des.write8(b,result);stream.pos=end;return 0;
      }
      if(n===174&&stream.writable){
        const text=this.des.read8(b);
        const next=reserve(text.length);
        for(let i=0;i<text.length;i++)next[i]=text.charCodeAt(i);
        return 0;
      }
      if(n===178&&stream.writable){
        this.publish(stream);return 0;
      }
    }
    const entries=this.stores.get(a);
    if(!entries)return;
    const named=this.named.get(a);
    switch(n){
      case 609:return Number(entries.has(b)?!!entries.get(b):named?named.saved.has(b):drives.stat(this.path(b)).size!==undefined);
      case 610:
        if(!named)return;
        for(const data of entries.values())if(data)return 0;
        for(const uid of named.saved.keys())if(!entries.has(uid))return 0;
        return 1;
      case 355:case 358:
        if(named&&!named.saved.has(b)){entries.delete(b);return 0;}
        if(!entries.has(b))this.charge(32);
        entries.set(b,null);return 0;
      case 354:case 357:
        if(named&&entries.size){
          const next=new Map(named.saved);
          for(const [uid,data] of entries)if(data)next.set(uid,data);else next.delete(uid);
          const encoded=pack(named.id,next);
          if(encoded)this.charge(encoded.length);
          const error=encoded?named.file.commit(encoded):-40;
          if(error)return n===354?error:this.host!.leave(error);
          named.saved=next;
        }else if(!named)drives.updateFiles([...entries].map(([uid,data])=>[this.path(uid),data]));
        entries.clear();return 0;
      case 356:case 359:entries.clear();return 0;
    }
  }
}
