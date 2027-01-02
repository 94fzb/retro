// SymbianSource/oss.FCL.sf.app.messaging email/pop3andsmtpmtm/servermtmutils:
// eabi/imutU.DEF and inc/IMCVCODC.{H,INL}, src/IMCVCODC.CPP.
import type {ArmCpu} from '../handset/arm';
import type {Descriptors} from './descriptors';
import type {S60Link} from './linker';

const alphabet='ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const values=new Int8Array(123).fill(-1);
for(let i=0;i<alphabet.length;i++)values[alphabet.charCodeAt(i)]=i;

/** TImCodecB64 is a guest value type. Keep the partial sextet and shift
 * in the object so a copied instance can continue decoding independently. */
export class Imut {
  private table=0;
  constructor(private readonly cpu:ArmCpu,private readonly des:Descriptors,
    private readonly allocate:(size:number)=>number,private readonly virtual:S60Link['virtual']){}

  private construct(ptr:number){
    if(!this.table){
      const table=this.allocate(20);
      if(!table)throw Error('S60 Base64 虚表内存不足');
      for(let i=0;i<5;i++)this.cpu.u32(table+i*4,this.virtual('TImCodecB64',i));
      this.table=table;
    }
    this.cpu.u32(ptr,this.table);
    // TImFileCodec owns two TInt fields at +4 and +8.
    this.cpu.u32(ptr+12,0);
    this.cpu.u32(ptr+16,6);
    return ptr;
  }

  private decode(ptr:number,input:string,out:number){
    let previous=this.cpu.u32(ptr+12),shift=this.cpu.u32(ptr+16);
    if(shift>6||shift&1)throw Error('S60 Base64 解码状态无效');
    const bytes=new Uint8Array(Math.ceil(input.length*3/4));
    let length=0,padded=false;
    for(let i=0;i<input.length;i++){
      const code=input.charCodeAt(i);
      if(code<43||code>122)continue; // Includes CR/LF and whitespace.
      if(code===61){padded=true;break;}
      const next=values[code];
      if(shift!==6)bytes[length++]=((previous<<6)|next)>>>shift;
      previous=next;
      shift=shift===0?6:shift-2;
    }
    let text='';
    for(let i=0;i<length;i+=4096)text+=String.fromCharCode(...bytes.subarray(i,Math.min(i+4096,length)));
    this.des.write8(out,text);
    // '=' terminates the line immediately, without committing new state.
    if(padded)return 0;
    this.cpu.u32(ptr+12,previous);
    this.cpu.u32(ptr+16,shift);
    return Number(shift!==6);
  }

  call(library:string,n:number):number|undefined{
    const {cpu,des}=this,a=cpu.reg(0),b=cpu.reg(1),c=cpu.reg(2);
    if(library==='TImCodecB64'){
      if(n===2)return 1; // TImFileCodec::PrefixNextLineL, KImAttFinished
      if(n===3){des.write8(b,'');cpu.u32(c,0);return 1;}
      n=[26,25,0,0,24][n];
    }else if(library!=='imut.dll')return;
    if(!(n>=24&&n<=28))return;
    cpu.range(a,20);
    if(n===27||n===28)return this.construct(a);
    if(n===24){cpu.u32(a+16,6);return 0;}
    if(des.source(b,1).length>8*1024*1024)throw Error('S60 Base64 输入超过预算');
    const input=des.read8(b);
    if(n===25)return this.decode(a,input,c);
    // The native loop consumes one final zero byte, even for empty input.
    // It returns the source iterator's distance past the end, not the size.
    des.write8(c,input?btoa(input):'A');
    return 1;
  }
}
