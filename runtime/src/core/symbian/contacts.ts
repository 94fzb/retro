// SymbianSource qtmobility: contactsmodel/eabi/cntmodlv2_sqliteu.def,
// inc/{cntdb,cntdef,cntfilt}.h and src/{cntiter,cntfilt,cntdef}.cpp.
import type {ArmCpu} from '../handset/arm';
import type {Descriptors} from './descriptors';
import type {FixedArrays} from './fixed-arrays';
import type {S60Link} from './linker';

const defaultName='C:Contacts.cdb',nullId=-1;
const filterBits=new Map([[3,1],[4,2],[5,4],[8,16],[9,8]]);
const types=new Map([[0x10001309,2],[0x1000130a,4],[0x10004ff1,8],[0x10004f95,16]]);

// Every process starts with an empty, read-only phonebook. No host address
// book, file or network lookup. Lists returned to the client are mutable.
export class Contacts {
  private readonly databases=new Map<number,number>(); // DB -> borrowed SortedItemsL
  private readonly filters=new Set<number>();
  private readonly lists=new Set<number>();
  constructor(private readonly cpu:ArmCpu,private readonly des:Descriptors,private readonly fixed:FixedArrays,
    private readonly allocate:(size:number)=>number,private readonly free:(p:number)=>void,
    private readonly virtual:S60Link['virtual'],private readonly push:(p:number)=>void,
    private readonly leave:(reason:number)=>never){}

  private make(size:number,destructor:number){
    if(this.databases.size+this.filters.size+this.lists.size>=512)this.leave(-4);
    const {cpu}=this,ptr=this.allocate(size+12);
    if(!ptr)this.leave(-4);
    cpu.fill(ptr,0,size);
    cpu.u32(ptr,ptr+size);
    cpu.u32(ptr+size,this.virtual('cntmodel.dll',destructor+1));
    cpu.u32(ptr+size+4,this.virtual('cntmodel.dll',destructor));
    cpu.u32(ptr+size+8,this.virtual('euser.dll',2129)); // CBase::Extension_
    return ptr;
  }

  // Keep CArrayFixFlat authoritative. The guest can call Count, operator[],
  // InsertL and Remove inline through iIds and the normal euser dispatcher.
  private array(n:number,self:number,b=0,c=0,d=0){
    const {cpu}=this,previous=[cpu.reg(0),cpu.reg(1),cpu.reg(2),cpu.reg(3)];
    cpu.reg(0,self);cpu.reg(1,b);cpu.reg(2,c);cpu.reg(3,d);
    try{
      const result=this.fixed.call(n);
      if(result===undefined)this.leave(-8);
      return result;
    }finally{previous.forEach((v,i)=>cpu.reg(i,v));}
  }

  private items(list:number){
    if(!this.lists.has(list))this.leave(-8);
    return list+8;
  }

  private ids(copy=0,cleanup=false){
    const {cpu}=this,source=copy?this.items(copy):0;
    // Embed the 24-byte CArrayFixFlat, with one extra word for AddL's value.
    const ptr=this.make(36,86),items=ptr+8;
    cpu.u32(ptr+4,items);
    let initialized=false;
    try{
      this.array(259,items,4);
      initialized=true;
      const count=source?this.array(246,source):0;
      if(count)this.array(251,items,0,this.array(243,source),count);
      if(cleanup)this.push(ptr);
      this.lists.add(ptr);
      return ptr;
    }catch(error){
      if(initialized)this.array(267,items);
      this.free(ptr);
      throw error;
    }
  }

  private destroyIds(ptr:number,deleting:boolean){
    const items=this.items(ptr);
    this.array(267,items);
    this.lists.delete(ptr);
    if(deleting)this.free(ptr);
    return deleting?0:ptr;
  }

  private listCall(n:number,a:number,b:number,c:number){
    const {cpu}=this,items=this.items(a);
    if(n>=86&&n<=88)return this.destroyIds(a,n===86);
    const count=this.array(246,items);
    if(n===80){
      cpu.u32(a+32,b);
      return this.array(250,items,count,a+32);
    }
    if(n===414){
      this.des.charge(4*count);
      for(let i=0;i<count;i++)if(this.fixed.pointerAt(items,i)===b)return i;
      return -1;
    }
    if(n===79){
      this.des.charge(8*count);
      for(let i=0;i<(count>>1);i++){
        const x=this.array(243,items,i),y=this.array(243,items,count-1-i),old=cpu.u32(x);
        cpu.u32(x,cpu.u32(y));cpu.u32(y,old);
      }
      return 0;
    }
    if(n===83){
      if(b>=count||c>=count)this.leave(-6);
      if(b!==c){
        this.array(250,items,b<c?c+1:c,this.array(243,items,b));
        this.array(247,items,b<c?b:b+1);
      }
      return 0;
    }
  }

  private filter(n:number,a:number,b:number){
    const {cpu}=this;
    if(n===11||n===13){
      const ptr=this.make(32,15);
      this.filters.add(ptr);
      if(n===13)this.push(ptr);
      return ptr;
    }
    if(!this.filters.has(a))return;
    // iIds at +4, TTime at +8, TInclude at +16 and type bits at +20.
    const ids=cpu.u32(a+4),flags=cpu.u32(a+20),bit=filterBits.get(n);
    if(bit){cpu.u32(a+20,b?flags|bit:flags&~bit);return 0;}
    if(n===2)return Number(!!(flags&(1|(types.get(b)??0))));
    if(n===1||n===6||n===7){
      cpu.u32(a+16,b?(n===1?1:n===7?2:3):0);
      return 0;
    }
    if(n===14){
      cpu.u32(a+16,0);
      if(ids)this.array(245,this.items(ids));
      return 0;
    }
    if(n>=15&&n<=17){
      if(ids)this.destroyIds(ids,true);
      this.filters.delete(a);
      if(n===15)this.free(a);
      return n===15?0:a;
    }
  }

  private exists(path:number){
    const name=this.des.read16(path);
    if(name.length>190)this.leave(-6);
    if(!/^[A-Za-z]:[^\\/:*?"<>|]+$/.test(name))this.leave(-28); // KErrBadName
    return name.toLowerCase()===defaultName.toLowerCase();
  }

  call(n:number):number|undefined{
    const {cpu}=this,a=cpu.reg(0),b=cpu.reg(1),c=cpu.reg(2);
    if(n<=17)return this.filter(n,a,b);
    if(n>=60&&n<=67){
      if(n>=66){
        if(!this.databases.has(b))return;
        cpu.range(a,8);
        cpu.u32(a,b);cpu.u32(a+4,nullId);
        return a;
      }
      if(!this.databases.has(cpu.u32(a)))return;
      if(n===60)this.leave(-1);
      cpu.u32(a+4,nullId);
      return n===63?0:nullId;
    }
    if(n===81||n===82||n===84||n===85)return this.ids(n===81||n===84?a:0,n>=84);
    if(this.lists.has(a))return this.listCall(n,a,b,c);
    if(n===127){cpu.u32(a,2);return 1;} // C:
    if(n===151){this.des.write16(a,defaultName);return 0;}
    if(n===589)return Number(this.exists(a));
    if(n===590)return 1;
    if(n===219||n===220){
      if(n===220&&!this.exists(a))this.leave(-1);
      const db=this.make(8,234);
      this.databases.set(db,0);
      return db;
    }
    const sorted=this.databases.get(a);
    if(sorted===undefined)return;
    switch(n){
      case 110:case 117:{ // SortArrayL/LC: only the empty result is defined here.
        if(b&&this.array(246,this.items(b)))this.leave(-1);
        return this.ids(0,n===117);
      }
      case 119:case 120:case 121:case 122:case 128:case 129:case 130:case 131:
      case 191:case 192:case 193:case 197:case 198:
        return this.leave(-1); // No item, no write to the output descriptor.
      case 124:{
        if(sorted)return sorted;
        const list=this.ids();
        this.databases.set(a,list);
        return list;
      }
      case 126:return 0; // CloseContactL on an unopened ID is harmless.
      case 147:{
        if(!this.filters.has(b))return;
        const previous=cpu.u32(b+4);
        if(previous)this.array(245,this.items(previous));
        else cpu.u32(b+4,this.ids());
        return 0;
      }
      case 169:case 223: // MatchPhoneNumberL and FindLC
        this.des.read16(b);
        return this.ids(0,n===223);
      case 222:return 0;
      case 234:case 235:case 236:
        if(sorted)this.destroyIds(sorted,true);
        this.databases.delete(a);
        if(n===234)this.free(a);
        return n===234?0:a;
      case 438:return nullId;
    }
  }
}
