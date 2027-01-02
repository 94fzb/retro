import type {ArmCpu} from '../handset/arm';
import type {S60Link} from './linker';

// featdiscoveryu.def. A query returns only the optional features explicitly
// published by the virtual device. Do not probe the host or infer support
// from a DLL having been linked.
export class FeatureDiscovery {
  private readonly objects=new Set<number>();
  constructor(private readonly cpu:ArmCpu,private readonly alloc:(size:number)=>number,
    private readonly free:(ptr:number)=>void,private readonly virtual:S60Link['virtual'],
    private readonly push:(ptr:number)=>void,private readonly leave:(reason:number)=>never,
    private readonly supported:ReadonlySet<number>=new Set()){}

  call(library:'featdiscovery.dll'|'CFeatureDiscovery',n:number){
    const {cpu}=this,a=cpu.reg(0);
    if(library==='CFeatureDiscovery'){
      if(n>1||!this.objects.delete(a))return;
      if(n===1)this.free(a);
      return 0;
    }
    switch(n){
      case 1:case 13:return Number(this.supported.has(a));
      case 2:case 3:{
        if(this.objects.size>=128)this.leave(-4);
        const ptr=this.alloc(20);
        cpu.u32(ptr,ptr+8);cpu.u32(ptr+4,0);
        cpu.u32(ptr+8,this.virtual('CFeatureDiscovery',0));
        cpu.u32(ptr+12,this.virtual('CFeatureDiscovery',1));
        cpu.u32(ptr+16,this.virtual('euser.dll',2129));
        this.objects.add(ptr);
        if(n===3)this.push(ptr);
        return ptr;
      }
      case 4:case 16:
        if(this.objects.has(a))return Number(this.supported.has(cpu.reg(1)));
    }
  }
}
