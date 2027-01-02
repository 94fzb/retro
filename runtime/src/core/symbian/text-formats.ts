import type {ArmCpu} from '../handset/arm';
import type {S60Link} from './linker';

// S60v3 TXTFRMAT.H. Preserve simple scalar formatting on round trips.
// Do not alias guest-owned tabs, borders or bullets into a new paragraph.
const paragraphSize=92,characterSize=112;
// TXTFRMAT.H attribute order. Offsets are in CParaFormat / TCharFormat.
// Borders, bullets and tab arrays are not scalar values.
const paraFields=[20,12,24,28,32,36,40,44,48,52,56,60,64,68,72,76,80,-1,-1,-1,-1,-1,88];
const charFields=[36,0,8,16,96,100,100,100,24,20,40,32,28];
export function copyTextFormat(to:Uint8Array,from:Uint8Array,paragraph:boolean,mask:number){
  const fields=paragraph?paraFields:charFields;
  for(let i=0;i<fields.length;i++){
    const offset=fields[i];
    if(offset<0||!(mask&(1<<i)))continue;
    if(!paragraph&&offset===100){
      const bits=[1,2,12][i-5];
      to[offset]=(to[offset]&~bits)|(from[offset]&bits);
    }else{
      const bytes=paragraph?(offset===12?8:4):(offset===40?56:offset<16?8:4);
      to.set(from.subarray(offset,offset+bytes),offset);
    }
  }
}
export class TextFormats {
  private readonly layers=new Map<number,{paragraph:boolean;mask:number}>();
  private table=0;
  constructor(private readonly cpu:ArmCpu,private readonly allocate:(bytes:number)=>number,
              private readonly free:(address:number)=>void,private readonly virtual:S60Link['virtual']){}
  private reset(ptr:number,paragraph:boolean){
    const {cpu}=this;
    cpu.fill(ptr,0,paragraph?paragraphSize:characterSize);
    if(paragraph){cpu.u32(ptr+12,0xffffffff);cpu.u32(ptr+76,1);}
    else{cpu.u32(ptr+4,0xff000000);cpu.u32(ptr+12,0xffffffff);cpu.u32(ptr+96,100);}
  }
  private copy(to:number,from:number,paragraph:boolean,mask:number){
    const {cpu}=this,size=paragraph?paragraphSize:characterSize;
    copyTextFormat(cpu.read(to,size),cpu.read(from,size),paragraph,mask);
    cpu.markWritten(to,size);
  }
  private scalar(p:number){
    return !this.cpu.u32(p+4)&&!this.cpu.u32(p+8)&&!this.cpu.u32(p+84);
  }
  private create(paragraph:boolean,format?:number,mask=0){
    if(this.layers.size>=256)throw Error('S60 文本格式层过多');
    const {cpu}=this;
    if(format!==undefined){
      cpu.range(format,paragraph?paragraphSize:characterSize);
      if(paragraph&&!this.scalar(format))return;
    }
    if(!this.table){
      this.table=this.allocate(8);
      for(let i=0;i<2;i++)cpu.u32(this.table+4*i,this.virtual('CFormatLayer',i));
    }
    const ptr=this.allocate(4+(paragraph?paragraphSize:characterSize));
    cpu.u32(ptr,this.table);
    this.reset(ptr+4,paragraph);
    if(format!==undefined)this.copy(ptr+4,format,paragraph,mask);
    this.layers.set(ptr,{paragraph,mask});
    return ptr;
  }
  call(library:string,n:number){
    const {cpu}=this;
    const a=cpu.reg(0),b=cpu.reg(1),c=cpu.reg(2);
    if(library==='eikcore.dll'&&(n===244||n===245))return this.create(n===245);
    if(library==='etext.dll'&&(n===117||n===122))return this.create(n===122);
    if(library==='etext.dll'&&(n===116||n===120))return this.create(n===120,a,cpu.u32(b));
    const layer=this.layers.get(a);
    if(!layer)return;
    if(library==='CFormatLayer'&&(n===0||n===1)){
      this.layers.delete(a);
      if(n)this.free(a);
      return a;
    }
    if(library!=='etext.dll')return;
    const {paragraph}=layer;
    if(n===(paragraph?123:118)){
      if(paragraph&&!this.scalar(b))return;
      layer.mask=cpu.u32(c);
      this.reset(a+4,paragraph);
      this.copy(a+4,b,paragraph,layer.mask);
      return 0;
    }
    const effective=n===(paragraph?281:274);
    if(effective||n===(paragraph?284:276)){
      if(paragraph&&!this.scalar(b))return;
      const skip=effective?0:cpu.u32(c);
      const table=paragraph?cpu.u32(b):0;
      this.reset(b,paragraph);
      if(paragraph)cpu.u32(b,table);
      this.copy(b,a+4,paragraph,layer.mask&~skip);
      if(!effective)cpu.u32(c,layer.mask|skip);
      return 0;
    }
  }
}
