import type {ArmCpu} from '../handset/arm';
import type {Descriptors} from './descriptors';
import type {S60Link} from './linker';

// APPARCU.DEF, BAFLu.DEF. A direct launch has no document or extra
// arguments. Never expose the browser URL, command line or host processes.
type Line={kind:'bafl.dll'|'apparc.dll';fields:Map<number,number>;values:Map<number,number>};
export class CommandLines {
  private readonly lines=new Map<number,Line>();
  constructor(private readonly cpu:ArmCpu,private readonly des:Descriptors,private readonly exe:string,
    private readonly alloc:(size:number)=>number,private readonly free:(p:number)=>void,
    private readonly virtual:S60Link['virtual'],private readonly push:(p:number)=>void,
    private readonly leave:(code:number)=>never){}

  private field(line:Line,ordinal:number,text:string,width:1|2){
    if(text.length>65536)this.leave(-22);
    const addr=this.alloc(4+text.length*width);
    this.cpu.u32(addr,text.length);
    if(width===1)this.cpu.write(addr+4,Uint8Array.from(text,ch=>ch.charCodeAt(0)));
    else for(let i=0;i<text.length;i++)this.cpu.u16(addr+4+i*2,text.charCodeAt(i));
    const previous=line.fields.get(ordinal);
    if(previous)this.free(previous);
    line.fields.set(ordinal,addr);
  }

  call(library:'apparc.dll'|'bafl.dll',n:number):number|undefined{
    const {cpu,des}=this,a=cpu.reg(0),b=cpu.reg(1),c=cpu.reg(2);
    const args=library==='bafl.dll',del=args?222:68;
    if(args?n===220||n===221:n===65||n===67){
      if(this.lines.size>=128)this.leave(-4);
      const addr=this.alloc(20);
      cpu.u32(addr,addr+8);
      cpu.u32(addr+8,this.virtual(library,del+1));cpu.u32(addr+12,this.virtual(library,del));
      cpu.u32(addr+16,this.virtual('euser.dll',2129));
      const line:Line={kind:library,fields:new Map(),values:new Map()};
      try{
        if(args)this.field(line,349,this.exe,2);
        else for(const field of [137,140,246,325])this.field(line,field,'',field===137||field===246?2:1);
      }catch(error){
        for(const p of line.fields.values())this.free(p);
        this.free(addr);
        throw error;
      }
      this.lines.set(addr,line);
      if(n===221||n===67)this.push(addr);
      return addr;
    }
    if(!args&&n===243){
      // APACMDLN.CPP supplies an owned object even for an empty command line.
      cpu.u32(a,0);
      const created=this.call('apparc.dll',65);
      if(!created)return -4;
      cpu.u32(a,created);return 0;
    }
    const view=args?n===349:[137,140,246,325].includes(n);
    const line=this.lines.get(view?b:a);
    if(!line||line.kind!==library)return;
    if(n>=del&&n<=del+2){
      this.lines.delete(a);
      for(const p of line.fields.values())this.free(p);
      if(n===del)this.free(a);
      return a;
    }
    if(args){
      if(n===350)return 1;
      if(n===349){
        if(c!==0)throw Error('S60 命令行参数序号越界');
        cpu.u32(a,0x10000000|this.exe.length);cpu.u32(a+4,line.fields.get(349)!+4);
        return a;
      }
      return;
    }
    switch(n){
      case 56:case 199:case 200:case 250:case 252:case 255:case 258:{
        const getter=({56:139,199:224,200:224,250:251,252:253,255:256,258:254} as Record<number,number>)[n];
        line.values.set(getter,n===200?0:b);return 0;
      }
      case 139:case 224:case 251:case 253:case 254:case 256:return line.values.get(n)??0;
      case 57:case 324:this.field(line,n===57?140:325,des.read8(b),1);return 0;
      case 59:case 239:this.field(line,n===59?137:246,des.read16(b),2);return 0;
      case 137:case 140:case 246:case 325:{
        const field=line.fields.get(n)!;
        cpu.u32(a,0x10000000|cpu.u32(field));cpu.u32(a+4,field+4);return a;
      }
    }
  }
}
