// SymbianSource persistentstorage/store: INC/S32STOR.H, S32FILE.H,
// S32FILE.INL, UFILE/UF_DIR.CPP and UF_PERM.CPP. Direct stores identify
// streams by byte offset. Permanent stores have a separate TOC of IDs.
import {TRAP_BASE,type ArmCpu} from '../handset/arm';
import {SymbianDrives} from './drives';
import type {FileServer} from './file-server';
import type {IniStores} from './dictionary';
import type {S60Link} from './linker';
import {decodePermanent,directUid,encodePermanent,limit,permanentUid,uidCheck,type StoreImage} from './permanent-store';

type File=Exclude<ReturnType<FileServer['openDictionary']>,number>;
interface Store extends StoreImage {
  file:File;
  writable:boolean;
  original?:Uint8Array;
  dirty:boolean;
  free:number[];
}
const typeOffset=60,table=80,slots=17,maxSize=SymbianDrives.maxFileSize;

function decode(bytes:Uint8Array,leave:(code:number)=>never):StoreImage{
  if(bytes.length<20)leave(-20);
  const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
  const word=(i:number)=>view.getUint32(i,true);
  if(word(12)!==uidCheck(bytes))leave(-20);
  if(word(0)===permanentUid)return decodePermanent(bytes,leave);
  if(word(0)!==directUid)leave(-5);
  const root=word(16);
  if(root&&(root<20||root>bytes.length))leave(-20);
  const streams=new Map<number,Uint8Array>();
  if(bytes.length>20||root)streams.set(20,bytes.subarray(20));
  return {type:[directUid,word(4),word(8)],root,streams};
}

function encode(store:Store){
  if(store.type[0]===permanentUid)return encodePermanent(store);
  let size=20;
  for(const [id,data] of store.streams){
    if(id!==size||size+data.length>maxSize)return;
    size+=data.length;
  }
  if(store.root&&(store.root<20||store.root>size))return;
  const bytes=new Uint8Array(size),view=new DataView(bytes.buffer);
  store.type.forEach((v,i)=>view.setUint32(4*i,v,true));
  view.setUint32(12,uidCheck(bytes),true);view.setUint32(16,store.root,true);
  for(const [offset,data] of store.streams)bytes.set(data,offset);
  return bytes;
}

export class FileStores {
  private readonly stores=new Map<number,Store>();
  constructor(private readonly cpu:ArmCpu,private readonly fs:FileServer,
    private readonly link:Pick<S60Link,'calls'|'virtual'>,private readonly alloc:(size:number)=>number,
    private readonly free:(p:number)=>void,private readonly leave:(code:number)=>never,
    private readonly push:(p:number)=>void,private readonly pushStream:(p:number)=>void,
    private readonly ini:IniStores){}

  // The EABI pointer can refer to an imported address directly or through
  // the standard ARM import veneer LDR pc,[pc,#-4]. Reject user factories.
  private layout(p:number,create:boolean){
    if(p<TRAP_BASE&&!(p&3)&&this.cpu.u32(p)===0xe51ff004)p=this.cpu.u32(p+4);
    const call=this.link.calls[(p-TRAP_BASE)/4];
    if(call?.library!=='estor.dll')return;
    if(call.ordinal===(create?365:373))return directUid;
    if(call.ordinal===(create?430:372))return permanentUid;
  }

  private type(ptr:number,store:StoreImage){
    this.cpu.u32(ptr+4,store.root);
    store.type.forEach((v,i)=>this.cpu.u32(ptr+typeOffset+i*4,v));
  }

  private open(n:number,session:number,name:number,mode:number){
    const {cpu,fs}=this,create=n>=38;
    const layout=n===26||n===33?0:this.layout(cpu.reg(3),create);
    if(layout===undefined)return;
    const writable=!!(mode&0x200);
    if(create&&!writable)this.leave(-21);
    if(this.stores.size>=32)this.leave(-4);
    let file=fs.openDictionary(session,name,layout===permanentUid?limit:maxSize);
    if(file===-21&&!writable){
      // Public packaged resources may be opened for reading only.
      const target=fs.target(name,fs.session(session));
      if(typeof target==='number')return this.leave(target);
      const reader=fs.openReader(target.path);
      if(typeof reader==='number')return this.leave(reader);
      try{
        if(reader.size>maxSize)this.leave(-40);
        const data=reader.read(0,reader.size);
        if(!data)this.leave(-2);
        file={data,close:reader.close,commit:()=>-21};
      }catch(error){reader.close();throw error;}
    }
    if(typeof file==='number')return this.leave(file);
    let ptr=0;
    try{
      if(!create&&!file.data)this.leave(-1);
      if((n===38||n===40)&&file.data)this.leave(-11);
      const image:StoreImage=create?{type:[layout,0,0],root:0,streams:new Map()}:decode(file.data!,this.leave);
      if(layout&&layout!==image.type[0])this.leave(-5);
      ptr=this.alloc(table+slots*4);
      if(!ptr)this.leave(-4);
      cpu.fill(ptr,0,table);
      cpu.u32(ptr,ptr+table);
      this.type(ptr,image);
      for(let i=0;i<slots;i++)cpu.u32(ptr+table+i*4,i===2?this.link.virtual('euser.dll',2129):this.link.virtual('CFileStore',i));
      if(n===33||n===34||n===40||n===48)this.push(ptr);
      this.stores.set(ptr,{...image,file,writable,original:create?undefined:file.data,dirty:create,free:image.free??[]});
      return ptr;
    }catch(error){
      file.close();
      if(ptr)this.free(ptr);
      throw error;
    }
  }

  private destroy(ptr:number,store:Store,deleting:boolean){
    this.ini.detach(store.streams);
    this.stores.delete(ptr);
    store.file.close();
    if(deleting)this.free(ptr);
    return deleting?0:ptr;
  }

  private commit(store:Store){
    if(!store.writable)return 0;
    if(this.ini.inUse(store.streams,'pending'))return -14;
    if(store.root&&!store.streams.has(store.root)&&store.type[0]===permanentUid)return -1;
    const bytes=encode(store);
    if(!bytes)return -40;
    const error=store.file.commit(bytes);
    if(!error){store.original=bytes;store.dirty=false;}
    return error;
  }

  private revert(ptr:number,store:Store){
    this.ini.detach(store.streams);
    const image:StoreImage=store.original?decode(store.original,this.leave):
      {type:[store.type[0],0,0],streams:new Map(),root:0};
    Object.assign(store,image,{free:image.free??[],dirty:!store.original});
    this.type(ptr,image);
    return 0;
  }

  private setRoot(ptr:number,store:Store,id:number){
    if(!store.writable)this.leave(-21);
    // CreateLC reserves an ID before its first stream commit. A caller
    // can already set that ID as root. commit() still rejects an open
    // transaction and a root whose stream has since been abandoned.
    if(id&&!store.streams.has(id)&&!this.ini.inUse(store.streams,id))this.leave(-1);
    store.root=id;
    store.dirty=true;
    this.cpu.u32(ptr+4,id);
    return 0;
  }

  // UT_PERM.CPP DoAllocL: recycle the head of the free list, advancing
  // the four-bit generation so old handles cannot refer to a new stream.
  private nextId(store:Store){
    const previous=store.free.at(-1);
    if(previous!==undefined)return (previous+0x1000000)&0xfffffff;
    if(store.streams.size>=2048)return this.leave(-40);
    return store.streams.size+1;
  }

  private extend(store:Store){
    if(!store.writable)this.leave(-21);
    if(store.type[0]!==permanentUid)this.leave(-5);
    if(this.ini.inUse(store.streams,'pending'))this.leave(-14);
    const id=this.nextId(store);
    store.free.pop();
    store.streams.set(id,new Uint8Array());
    store.dirty=true;
    return id;
  }

  private remove(store:Store,id:number){
    if(!id)return 0;
    if(!store.writable)return -21;
    if(store.type[0]!==permanentUid)return -5;
    if(this.ini.inUse(store.streams,id))return -14;
    if(!store.streams.delete(id))return -1;
    store.free.push(id);
    store.dirty=true;
    return 0;
  }

  private collect(store:Store,compact:boolean){
    if(store.type[0]!==permanentUid)this.leave(-5);
    if(!store.writable)this.leave(-21);
    if(this.ini.inUse(store.streams,'open'))this.leave(-14);
    if(store.dirty||!store.original)return this.leave(-18);
    // A normal commit already repacks every frame. Older SIS settings
    // files may still contain gaps and previous TOCs. Do not turn an
    // uncommitted stream edit into a side effect of compaction.
    const bytes=encodePermanent(store);
    if(!bytes)return this.leave(-40);
    const available=store.original.length-bytes.length;
    if(available<0)return this.leave(-20);
    if(compact&&available){
      const error=store.file.commit(bytes);
      if(error)this.leave(error);
      store.original=bytes;
    }
    return available;
  }

  private stream(n:number,ptr:number,store:Store,id:number){
    const direct=store.type[0]===directUid,create=n===411||n===413,writable=n>=408;
    let data:Uint8Array|undefined;
    if(writable){
      if(!store.writable)this.leave(-21);
      if(direct){
        if(!create)this.leave(-5);
        if(store.streams.size>=2048)this.leave(-40);
        id=20;
        for(const [offset,bytes] of store.streams)id=offset+bytes.length;
        if(store.streams.has(id))this.leave(-14);
      }else{
        if(this.ini.inUse(store.streams,'pending'))this.leave(-14);
        if(create)id=this.nextId(store);
        else if(!store.streams.has(id))this.leave(-1);
        else if(this.ini.inUse(store.streams,id))this.leave(-14);
      }
      data=n===408||n===409?store.streams.get(id)!:new Uint8Array();
    }else{
      data=store.streams.get(id);
      if(!data&&direct){
        for(const [offset,bytes] of store.streams)
          if(id>=offset&&id<offset+bytes.length){data=bytes.subarray(id-offset);break;}
      }
      if(!data)return this.leave(-1);
    }
    const transaction=writable&&!direct?{
      fixed:n===408||n===409,pending:true,
      changed:()=>{store.dirty=true;},
      cancel:create?()=>{store.free.push(id);store.dirty=true;}:undefined,
    }:undefined;
    const error=this.ini.attach(ptr,store.streams,id,writable,data,transaction,!direct);
    if(error)this.leave(error);
    if(create){
      if(direct)store.streams.set(id,data);
      else store.free.pop();
    }
    if(n===385||n===409||n===413||n===415)this.pushStream(ptr);
    return create?id:0;
  }

  close(ptr:number){this.ini.close(ptr);}

  virtual(n:number):number|undefined{
    const ptr=this.cpu.reg(0),store=this.stores.get(ptr);
    if(!store)return;
    switch(n){
      case 0:case 1:return this.destroy(ptr,store,n===1);
      case 3:return this.extend(store);
      case 4:{const error=this.remove(store,this.cpu.reg(1));if(error)this.leave(error);return 0;}
      case 9:{const error=this.commit(store);if(error)this.leave(error);return 0;}
      case 10:return this.revert(ptr,store);
      case 13:return this.setRoot(ptr,store,this.cpu.reg(1));
      case 14:return store.type[0];
    }
  }

  call(n:number):number|undefined{
    const {cpu}=this,a=cpu.reg(0),b=cpu.reg(1),c=cpu.reg(2);
    if(n===26||n===27||n===33||n===34||n===38||n===40||n===44||n===48)return this.open(n,a,b,c);
    if(n===384||n===385||n===408||n===409||n===411||n===413||n===414||n===415){
      const store=this.stores.get(b);
      if(store)return this.stream(n,a,store,c);
      return;
    }
    const store=this.stores.get(a);
    if(!store)return;
    switch(n){
      case 45:{
        if(!store.writable)this.leave(-21);
        if(cpu.u32(b)!==store.type[0])this.leave(-6);
        store.type=[cpu.u32(b),cpu.u32(b+4),cpu.u32(b+8)];
        store.dirty=true;
        this.type(a,store);
        return 0;
      }
      case 46:case 433:return this.virtual(9);
      case 47:case 151:case 437:return this.revert(a,store);
      case 53:case 54:case 55:case 442:case 443:case 444:return this.destroy(a,store,n===53||n===442);
      case 149:return this.commit(store);
      case 150:this.remove(store,b);return 0; // deprecated Delete traps any leave
      case 152:case 435:return this.virtual(4);
      case 153:case 155:return this.collect(store,n===153);
      case 436:return this.extend(store);
      case 363:case 428:return this.setRoot(a,store,b);
      case 612:case 620:return store.type[0];
    }
  }
}
