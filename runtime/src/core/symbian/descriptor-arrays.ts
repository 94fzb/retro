import type {ArmCpu} from '../handset/arm';
import type {Descriptors} from './descriptors';
import type {S60Link} from './linker';

// Public layouts in e32base.h, BADESCA.H and BAMDESCA.H. BAFLu.DEF's
// adjustment thunks confirm that both MDesCArray variants follow CArrayFixBase at +24.
// A view can briefly own hundreds of small label arrays during layout.
// Bound live headers separately from the shared storage and item budgets.
const secondary=24, maxItems=4096, maxArrays=1024;
// Approximate the default Chinese device locale for ECmpCollated. Normal
// and folded comparisons match the existing TDesC Compare / CompareF ABI.
const collator=new Intl.Collator('zh-CN');
export function compareArrayKeys(left:string,right:string,type:number){
  if(type===6)return Math.sign(collator.compare(left,right));
  return left===right?0:left<right?-1:1;
}
interface ArrayState {
  width:1|2;
  granularity:number;
  slots:number;
  capacity:number;
  items:{ptr:number;length:number}[];
}

export class DescriptorArrays {
  private readonly arrays=new Map<number,ArrayState>();
  private readonly tables=new Map<number,number>();
  private remaining=32*1024*1024;

  constructor(private readonly cpu:ArmCpu, private readonly des:Descriptors,
              private readonly allocate:(size:number)=>number, private readonly free:(p:number)=>void,
              private readonly virtual:S60Link['virtual'],
              private readonly leave:(reason:number)=>never) {}

  private reserve(bytes:number) {
    if (bytes>this.remaining) throw Error('S60 描述符数组超过预算');
    this.remaining-=bytes;
    const address=this.allocate(bytes);
    if (!address) this.leave(-4);
    return address;
  }

  private construct(self:number, granularity:number, width:1|2) {
    const {cpu}=this;
    if (!granularity || granularity>maxItems || this.arrays.has(self))
      throw Error('S60 描述符数组初始化无效');
    if(this.arrays.size>=maxArrays)throw Error('S60 描述符数组数量超过预算');
    cpu.range(self,28);
    let table=this.tables.get(width);
    if (!table) {
      // CBase has two destructors and Extension_ before the two Mdca calls.
      // The secondary interface has its own destructor pair and no Extension_.
      table=this.reserve(52);
      cpu.fill(table,0,52);
      for (let i=0;i<5;i++) cpu.u32(table+8+i*4,this.virtual('CDesC'+width*8+'Array',i));
      cpu.u32(table+28,-secondary);
      for (let i=0;i<4;i++) cpu.u32(table+36+i*4,this.virtual('MDesC'+width*8+'Array',i));
      this.tables.set(width,table);
    }
    cpu.fill(self,0,28);
    cpu.u32(self,table+8);
    cpu.u32(self+8,granularity);
    cpu.u32(self+12,4); // Each fixed-length record contains one HBufC pointer.
    cpu.u32(self+secondary,table+36);
    this.arrays.set(self,{width,granularity,slots:0,capacity:0,items:[]});
    return self;
  }

  /** CTextListBoxModel owns a CDesCArrayFlat via its MDesCArray subobject. */
  createTextItems(){
    const ptr=this.reserve(28);
    try{return this.construct(ptr,5,2)+secondary;}
    catch(error){this.free(ptr);throw error;}
  }

  // CCoeEnv::ReadDesC*ArrayResourceL returns a caller-owned Flat array.
  // A nonempty UTF-16 LTEXT begins on a halfword boundary after its byte count.
  fromResource(bytes:Uint8Array,width:1|2){
    return this.readArray(bytes,width,0).self;
  }

  // A TResourceReader may already have consumed an odd number of bytes.
  // Align relative to the source address, not to the start of the array.
  readArray(bytes:Uint8Array,width:1|2,start:number){
    if(bytes.length<2)throw Error('S60 描述符数组资源截断');
    const count=bytes[0]+256*bytes[1];
    if(count>maxItems)throw Error('S60 描述符数组资源过长');
    const self=this.reserve(28);
    let offset=2;
    try{
      this.construct(self,Math.max(1,count),width);
      const array=this.arrays.get(self)!;
      for(let i=0;i<count;i++){
        const length=bytes[offset++];
        if(length&&width===2&&((start+offset)&1)&&bytes[offset++]!==0xab)
          throw Error('S60 描述符数组资源未对齐');
        const end=offset+length*width;
        if(length===undefined||end>bytes.length)throw Error('S60 描述符数组资源截断');
        this.insert(self,array,i,bytes.subarray(offset,end));
        offset=end;
      }
      return {self,offset};
    }catch(error){
      const array=this.arrays.get(self);
      if(array)this.destroy(self,array);
      this.free(self);
      throw error;
    }
  }

  private destroy(self:number,array:ArrayState){
    this.erase(self,array,0,array.items.length);
    if(array.slots)this.free(array.slots);
    this.arrays.delete(self);
    this.cpu.fill(self,0,28);
  }

  appendText(self:number,text:string){
    const array=this.arrays.get(self);
    if(array?.width!==2)return;
    this.insert(self,array,array.items.length,text);
    return 0;
  }

  private insert(self:number, array:ArrayState, index:number, source:number|Uint8Array|string) {
    const {items,granularity,width}=array;
    if (index>items.length || items.length>=maxItems) throw Error('S60 描述符数组插入位置或数量无效');
    const value=typeof source==='number'?(width===1?this.des.read8(source):this.des.read16(source)):source;
    if (items.length===array.capacity) {
      const capacity=Math.min(maxItems,Math.max(granularity,2*array.capacity));
      const next=this.reserve(capacity*4);
      if (array.slots) {
        this.cpu.write(next,this.cpu.read(array.slots,items.length*4));
        this.free(array.slots);
      }
      array.slots=next;
      array.capacity=capacity;
    }
    // AppendL and InsertL own a deep copy, including unpaired UTF-16 units.
    const length=typeof value==='string'?value.length:value.length/width;
    const ptr=this.reserve(4+width*length);
    this.cpu.u32(ptr,length);
    if(length){
      if(value instanceof Uint8Array)this.cpu.write(ptr+4,value);
      else if(width===1)this.cpu.write(ptr+4,Uint8Array.from(value,ch=>ch.charCodeAt(0)));
      else for(let i=0;i<length;i++)this.cpu.u16(ptr+4+2*i,value.charCodeAt(i));
    }
    items.splice(index,0,{ptr,length});
    return this.sync(self,array,index);
  }

  private erase(self:number, array:ArrayState, index:number, count:number) {
    const {items}=array;
    if (index>items.length || count>items.length-index) throw Error('S60 描述符数组删除范围无效');
    // Ownership is tracked outside guest RAM. A modified slot must never
    // allow the array destructor to release a different heap allocation.
    for (const item of items.splice(index,count)) this.free(item.ptr);
    if (count) this.cpu.fill(array.slots+4*items.length,0,count*4);
    return this.sync(self,array,index);
  }

  private sync(self:number, {items,slots}:ArrayState, start:number) {
    this.cpu.u32(self+4,items.length); // CArrayFixBase::Count is usually inline.
    for (let i=start;i<items.length;i++) this.cpu.u32(slots+4*i,items[i].ptr);
    return 0;
  }

  private key(array:ArrayState,ptr:number,type:number) {
    const text=array.width===1?this.des.read8(ptr):this.des.read16(ptr);
    return type===3?text.toLowerCase():text;
  }

  // BAFL delegates to CArrayFixBase. Find returns the count on a miss via
  // the out parameter; FindIsq writes where a new element should be inserted.
  private find(array:ArrayState,source:number,type:number,ordered:boolean){
    const items=array.items;
    if(!items.length)return {index:0,result:-1};
    const target=this.key(array,source,type);
    const at=(i:number)=>compareArrayKeys(this.key(array,items[i].ptr,type),target,type);
    if(!ordered){
      const index=items.findIndex((_,i)=>!at(i));
      return index<0?{index:items.length,result:1}:{index,result:0};
    }
    let lo=0,hi=items.length-1,result=-1;
    while(lo<=hi){
      const index=(lo+hi)>>1;
      result=at(index);
      if(!result)return {index,result};
      if(result<0)lo=index+1;
      else hi=index-1;
    }
    return {index:lo,result};
  }

  call(library:string,n:number):number|undefined {
    if (library==='euser.dll') {
      if (n!==246 && n!==1553 && n!==243) return;
    } else if (library!=='bafl.dll' && library!=='CDesC16Array' && library!=='MDesC16Array'
               && library!=='CDesC8Array' && library!=='MDesC8Array') return;
    const {cpu}=this;
    const a=cpu.reg(0), b=cpu.reg(1), c=cpu.reg(2);
    if (library==='CDesC16Array'||library==='CDesC8Array') {
      if (n===2 && this.arrays.has(a)) return -5; // CBase::Extension_
      n=(library==='CDesC8Array'?[23,22,0,296,297]:[48,47,0,311,312])[n];
    } else if (library==='MDesC16Array'||library==='MDesC8Array') {
      n=(library==='MDesC8Array'?[394,393,409,410]:[398,397,413,414])[n];
    } else if (library==='euser.dll') {
      const array=this.arrays.get(a);
      if (!array) return;
      if (n===246) return array.items.length; // CountR
      if (b>=array.items.length) throw Error('S60 描述符数组下标越界');
      return array.slots+4*b; // At / AtR, a pointer to the HBufC* record
    }

    // Flat and Seg differ in the storage strategy of the underlying buffer.
    // Both expose owned HBufC* records through the same indexed operations.
    if (n===77 || n===78 || n===103 || n===104) return this.construct(a,b,1);
    if (n===98 || n===99 || n===169 || n===170) return this.construct(a,b,2);
    // MdcaPoint returns a TPtrC by value. Its hidden result address
    // precedes the object pointer in the EABI argument list.
    const point=n===297 || n===312 || n===410 || n===414;
    const self=(point?b:a)-(n>=393?secondary:0);
    const array=this.arrays.get(self);
    if (!array) return;
    switch (n) {
      case 12:case 13:case 37:case 38:{
        const {index,result}=this.find(array,b,c,true);
        if(!result&&(n===12||n===37))this.leave(-11);
        const position=result?index:index+1;
        this.insert(self,array,position,b);
        return position;
      }
      case 14:case 39:{
        const sorted=array.items.map(item=>({item,key:this.key(array,item.ptr,b)}));
        sorted.sort((x,y)=>compareArrayKeys(x.key,y.key,b));
        array.items=sorted.map(x=>x.item);
        return this.sync(self,array,0);
      }
      case 294:case 295:case 309:case 310:{
        const {index,result}=this.find(array,b,cpu.reg(3),n===295||n===310);
        cpu.u32(c,index);
        return result;
      }
      case 15:case 40:return this.erase(self,array,0,array.items.length);
      case 16:case 17:case 41:case 42:return this.erase(self,array,b,n===16||n===41?1:c);
      case 18:case 43:return this.insert(self,array,array.items.length,b);
      case 19:case 44:return this.insert(self,array,b,c);
      case 296:case 311:case 409:case 413:return array.items.length;
      case 297:case 312:case 410:case 414:{
        const item=array.items[c];
        if (!item) throw Error('S60 描述符数组下标越界');
        cpu.range(a,8);
        cpu.u32(a,0x10000000|item.length);
        cpu.u32(a+4,item.ptr+4);
        return a;
      }
      case 22:case 23:case 24:case 47:case 48:case 49:
      case 79:case 80:case 81:case 100:case 101:case 102:
      case 105:case 106:case 107:case 171:case 172:case 173:
      case 393:case 394:case 397:case 398:
      case 401:case 402:case 403:case 404:case 405:case 406:case 407:case 408:
        this.destroy(self,array);
        if ([22,47,79,100,105,171,393,397,401,403,405,407].includes(n)){
          this.free(self);
          return 0;
        }
        // ARM C++ ABI: non-deleting destructors return this. The caller
        // can subtract a member offset before destroying the enclosing CBase.
        return self;
    }
  }
}
