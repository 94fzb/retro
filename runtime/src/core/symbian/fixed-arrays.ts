import type {ArmCpu} from '../handset/arm';
import {Descriptors} from './descriptors';
import {compareArrayKeys} from './descriptor-arrays';
import type {S60Link} from './linker';
import {sortRecords} from './array-sort';

// CArrayFixBase (e32base.h). Backing records live in the guest heap. The
// observable iCount is inline, while the host owns the allocation metadata.
interface Storage {data:number;capacity:number;count:number;size:number;granularity:number}
type Invoke=(address:number,...args:number[])=>Promise<number>;

// e32std.h TKeyCmpNumeric, ordered from ECmpTInt8 through ECmpTInt64.
const numericWidths=[1,2,4,4,1,2,4,4,8];

export class FixedArrays {
  private readonly arrays=new Map<number,Storage>();
  private remaining=32*1024*1024;
  private keyTable=0;
  private flatTable=0;
  constructor(private readonly cpu:ArmCpu,private readonly allocate:(size:number)=>number,
              private readonly free:(address:number)=>void,
              private readonly leave:(reason:number)=>never,
              private readonly virtual:S60Link['virtual'],private readonly des=new Descriptors(cpu)){}

  private charge(size:number){
    if(size>this.remaining)throw Error('S60 固定数组超过预算');
    this.remaining-=size;
  }

  pointerAt(self:number,index:number){
    const array=this.arrays.get(self);
    if(!array||array.size!==4||!Number.isInteger(index)||index<0||index>=array.count)return;
    return this.cpu.u32(array.data+index*4);
  }

  // Service-produced CArrayFixFlat<T>. Optional extra storage belongs to
  // the object, so pointers to embedded names survive record insertions
  // and the ordinary deleting destructor reclaims the entire allocation.
  createRecords(size:number,count:number,extraBytes=0){
    if(this.arrays.size>=4096)this.leave(-4);
    if(!Number.isInteger(size)||size<1||size>65536||!Number.isInteger(count)||count<1||count>65536||
       !Number.isInteger(extraBytes)||extraBytes<0||extraBytes>65536)throw Error('S60 固定数组参数无效');
    this.charge(size*count+extraBytes);
    const self=this.allocate(36+extraBytes);
    if(!self)this.leave(-4);
    let data=0;
    try{
      data=this.allocate(size*count);
      if(!data)this.leave(-4);
      const {cpu}=this;
      cpu.fill(self,0,36+extraBytes);
      cpu.fill(data,0,size*count);
      cpu.u32(self,self+24);cpu.u32(self+4,count);cpu.u32(self+8,count);cpu.u32(self+12,size);
      cpu.u32(self+24,this.virtual('euser.dll',257));
      cpu.u32(self+28,this.virtual('euser.dll',256));
      cpu.u32(self+32,this.virtual('euser.dll',2129));
      this.arrays.set(self,{data,size,capacity:count,count,granularity:count});
      return {self,data,extra:self+36};
    }catch(error){
      if(data)this.free(data);
      this.free(self);
      throw error;
    }
  }

  records(self:number,size:number){
    const array=this.arrays.get(self);
    if(!array||array.size!==size)return;
    this.charge(array.count*size);
    return {data:array.data,count:array.count};
  }

  // CArrayPtrFlat::ResetAndDestroy. Detach the backing store before
  // entering destructors so a nested call cannot delete the same slots.
  takePointers(self:number){
    const array=this.arrays.get(self);
    if(!array||array.size!==4)throw Error('S60 图标指针数组无效');
    this.charge(array.count*4);
    const items=Array.from({length:array.count},(_,i)=>this.cpu.u32(array.data+i*4));
    if(array.data)this.free(array.data);
    array.data=array.count=array.capacity=0;
    this.cpu.u32(self+4,0);
    return items;
  }

  // Numeric fields may be unaligned. Compare signed 64-bit values by halves
  // so neighbouring keys above Number.MAX_SAFE_INTEGER stay distinct.
  private compare(type:number,left:number,right:number,length?:number){
    const {cpu}=this;
    if(type<18){
      // us_func.cpp: TKey(offset,TKeyCmpText) stores ECmpCollated16+1
      // plus the mode. The build-independent variants are Unicode on S60.
      const width=type%3===1?1:2,mode=type%9-type%3;
      return compareArrayKeys(this.des.readKey(left,width,mode===3,length),this.des.readKey(right,width,mode===3,length),mode);
    }
    const value=(p:number)=>{
      switch(type){
        case 18:return cpu.read(p,1)[0]<<24>>24;
        case 19:return cpu.u16(p)<<16>>16;
        case 20:case 21:return cpu.u32(p)|0;
        case 22:return cpu.read(p,1)[0];
        case 23:return cpu.u16(p);
        default:return cpu.u32(p);
      }
    };
    if(type===26){
      const diff=(cpu.u32(left+4)|0)-(cpu.u32(right+4)|0);
      if(diff)return Math.sign(diff);
    }
    return Math.sign(value(left)-value(right));
  }

  private keyField(key:number,size:number){
    const {cpu}=this;
    cpu.range(key,28);
    const offset=cpu.u32(key+4),type=cpu.u32(key+12);
    const length=type<9?cpu.u32(key+8):undefined;
    const width=length!==undefined?length*(type%3===1?1:2):type<18?4:numericWidths[type-18];
    if(width===undefined||offset+width>size)throw Error('S60 数组键越界');
    return {offset,type,length};
  }

  private bind(key:number,self:number,array:Storage){
    const field=this.keyField(key,array.size);
    this.cpu.u32(key+20,array.size);
    this.cpu.u32(key+24,self); // opaque buffer handle, stable across reallocations
    return field;
  }

  // ub_array.cpp and us_func.cpp. A derived TKeyArrayFix may store pointers
  // in the array while returning descriptors from its own virtual At().
  // Only the unmodified system vtable can compare record fields directly.
  keyCall(n:244|1557|1599,invoke:Invoke){
    const {cpu}=this,a=cpu.reg(0),b=cpu.reg(1);
    if(n===1599){
      if(cpu.u32(a)===this.keyTable)return this.call(n);
      return this.compareVirtual(a,b,cpu.reg(2),invoke);
    }
    const array=this.arrays.get(a);
    if(!array||n===244&&!array.count||cpu.u32(b)===this.keyTable)return this.call(n);
    return this.setVirtualKey(a,array,b,n===244,invoke);
  }

  private async compareVirtual(key:number,left:number,right:number,invoke:Invoke){
    const {cpu}=this,at=cpu.u32(cpu.u32(key)+4);
    const type=cpu.u32(key+12);
    const length=type<9?cpu.u32(key+8):undefined;
    if(type>26||length!==undefined&&length>65536)throw Error('S60 数组键参数无效');
    const first=await invoke(at,key,left),second=await invoke(at,key,right);
    return this.compare(type,first,second,length);
  }

  private async setVirtualKey(self:number,array:Storage,key:number,sort:boolean,invoke:Invoke){
    const {cpu}=this,{size,data,count}=array;
    const check=()=>{
      if(this.arrays.get(self)!==array||array.count!==count||array.data!==data)
        throw Error('S60 排序期间数组已变更');
    };
    // Supply the same opaque buffer handle that #217 and #1550 use.
    await invoke(cpu.u32(cpu.u32(key)+8),key,self,size);
    check();
    if(!sort||count<2)return 0;
    const compare=cpu.u32(cpu.u32(key));
    return sortRecords(cpu,data,count,size,compare,async(fn,left,right)=>{
      this.charge(8+2*size);
      const order=await invoke(fn,key,(left-data)/size,(right-data)/size);
      check();
      return order;
    });
  }

  // ub_array.cpp Find/FindIsq, us_func.cpp User::BinarySearch. The latter
  // returns the last comparison and writes an insertion position on misses.
  private find(self:number,array:Storage,ptr:number,key:number,ordered:boolean){
    const {count,size,data}=array;
    if(!count)return {index:0,result:-1};
    const {offset,type,length}=this.bind(key,self,array);
    this.cpu.u32(key+16,ptr);
    const compare=(i:number)=>this.compare(type,data+i*size+offset,ptr+offset,length);
    if(!ordered){
      for(let i=0;i<count;i++){
        this.charge(8);
        if(!compare(i))return {index:i,result:0};
      }
      return {index:count,result:1};
    }
    let lo=0,hi=count-1,result=-1;
    while(lo<=hi){
      this.charge(8);
      const mid=(lo+hi)>>1;
      result=compare(mid);
      if(!result)return {index:mid,result};
      if(result<0)lo=mid+1;
      else hi=mid-1;
    }
    return {index:lo,result};
  }

  call(n:number){
    if((n<239||n>268)&&(n<1553||n>1558)&&(n<217||n>223)&&n!==1550&&n!==1599)return;
    const {cpu}=this,a=cpu.reg(0),b=cpu.reg(1),c=cpu.reg(2);
    if(n>=218&&n<=223){
      // Inline EABI TKeyArrayFix. Keys are stack values and may be copied.
      // Derived keys can pass zero to the numeric base constructor and
      // replace Compare. Preserve that value instead of guessing a type.
      const descriptor=n===218||n===221,text=n===219||n===222;
      const length=text?cpu.reg(3):0;
      if((b|0)<0||length>65536||(descriptor||text?c>8:c!==0&&!numericWidths[c-18]))throw Error('S60 数组键参数无效');
      cpu.range(a,28);
      if(!this.keyTable){
        this.keyTable=this.allocate(12);
        if(!this.keyTable)this.leave(-4);
        [1599,1550,217].forEach((ordinal,i)=>cpu.u32(this.keyTable+4*i,this.virtual('euser.dll',ordinal)));
      }
      cpu.fill(a,0,28);
      cpu.u32(a,this.keyTable);
      cpu.u32(a+4,b);
      cpu.u32(a+8,length);
      cpu.u32(a+12,descriptor?c+9:c);
      return a;
    }
    if(n===217){
      const array=this.arrays.get(b);
      if(!array||array.size!==c)return;
      this.bind(a,b,array);
      return 0;
    }
    if(n===1550||n===1599){
      const array=this.arrays.get(cpu.u32(a+24));
      if(!array||cpu.u32(a+20)!==array.size)return;
      const {offset,type,length}=this.keyField(a,array.size);
      const at=(i:number)=>{
        if(i===0xffffffff)return cpu.u32(a+16)+offset; // KIndexPtr
        if(i>=array.count)throw Error('S60 固定数组下标越界');
        return array.data+i*array.size+offset;
      };
      return n===1550?at(b):this.compare(type,at(b),at(c),length);
    }
    const flat=n===259||n===260||n===264||n===265;
    if(n===254||n===255||flat){
      const granularity=flat?b:cpu.reg(3),size=flat?4:c;
      // Views can own several small lists per control. Their backing stores
      // still count against the guest heap and the byte-copy budget.
      if(this.arrays.size>=4096)this.leave(-4);
      if(!size||size>65536||!granularity||granularity>65536||this.arrays.has(a))
        throw Error('S60 固定数组参数无效');
      cpu.range(a,24);
      // EABI exports the TInt and TUid specializations. Both own four-byte
      // records and are commonly deleted through CBase on the cleanup stack.
      if(flat){
        if(!this.flatTable){
          this.flatTable=this.allocate(8);
          if(!this.flatTable)this.leave(-4);
          cpu.u32(this.flatTable,this.virtual('euser.dll',267));
          cpu.u32(this.flatTable+4,this.virtual('euser.dll',266));
        }
        cpu.u32(a,this.flatTable);
      }
      cpu.fill(a+4,0,20);
      cpu.u32(a+8,granularity);cpu.u32(a+12,size);cpu.u32(a+16,flat?0:b);
      this.arrays.set(a,{data:0,capacity:0,count:0,size,granularity});
      return a;
    }
    const array=this.arrays.get(a);
    if(!array)return;
    const {size,count,data,capacity,granularity}=array;
    if(n===1556||n===1558){
      const {index,result}=this.find(a,array,b,c,n===1558);
      cpu.u32(cpu.reg(3),index);
      return result;
    }
    if(n===1557||n===244){
      if(n===244&&!count)return 0;
      const {offset,type,length}=this.bind(b,a,array);
      if(n===1557||count===1)return 0;
      this.charge(count*(size+8*Math.ceil(Math.log2(count))));
      const order=Array.from({length:count},(_,i)=>i*size);
      order.sort((x,y)=>this.compare(type,data+x+offset,data+y+offset,length));
      const bytes=cpu.read(data,count*size).slice();
      order.forEach((from,i)=>cpu.write(data+i*size,bytes.subarray(from,from+size)));
      return 0;
    }
    if(n===246)return count;
    if(n===245||n>=256&&n<=268){
      if(data)this.free(data);
      array.count=array.data=array.capacity=0;cpu.u32(a+4,0);
      if(n!==245)this.arrays.delete(a);
      if(n===256||n===261||n===266){this.free(a);return 0;}
      return n===245?0:a;
    }
    if(n===253){
      if(count===capacity)return 0;
      const next=Math.ceil(count/granularity)*granularity;
      if(next>=capacity)return 0;
      this.charge(next*size);
      const address=next?this.allocate(next*size):0;
      if(next&&!address)return 0;
      if(count)cpu.write(address,cpu.read(data,count*size));
      if(data)this.free(data);
      array.data=address;array.capacity=next;
      return 0;
    }
    if(n===250||n===240||n===251||n===239||n===242){
      const ordered=n===239||n===242,amount=n===240||n===251?cpu.reg(3):1;
      let index=b;
      if(ordered){
        const found=this.find(a,array,b,c,true);
        if(!found.result&&n===239)this.leave(-11);
        index=found.index+(found.result===0?1:0);
      }
      if(index>count||count+amount>65536)throw Error('S60 固定数组插入越界');
      if(!amount)return 0;
      this.charge((count-index+amount)*size);
      const item=cpu.read(ordered?b:c,n===251?size*amount:size).slice();
      if(count+amount>capacity){
        const next=Math.min(65536,Math.max(2*capacity,granularity,count+amount));
        this.charge(next*size);
        const address=this.allocate(next*size);
        if(!address)throw Error('S60 固定数组内存不足');
        if(data){cpu.write(address,cpu.read(data,count*size));this.free(data);}
        array.data=address;array.capacity=next;
      }
      const at=array.data+index*size;
      if(index<count)cpu.write(at+size*amount,cpu.read(at,(count-index)*size));
      for(let i=0;i<amount*size;i+=item.length)cpu.write(at+i,item);
      array.count+=amount;cpu.u32(a+4,array.count);return ordered?index:0;
    }
    if(n===247||n===248||n===1553||n===243){
      const amount=n===248?c:1;
      if(b+amount>count)throw Error('S60 固定数组下标越界');
      const at=data+b*size;
      if(n!==247&&n!==248)return at;
      const tail=(count-b-amount)*size;
      this.charge(tail);
      if(tail)cpu.write(at,cpu.read(at+amount*size,tail));
      array.count-=amount;cpu.u32(a+4,array.count);
      return 0;
    }
  }
}
