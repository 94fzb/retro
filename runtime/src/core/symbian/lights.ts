import type {ArmCpu} from '../handset/arm';
import type {S60Link} from './linker';

// HWRMLightClientU.DEF, HWRMLight.h. Only the guest LCD and keyboard
// have backlights. No host brightness changes, flashes or wake locks.
export class Lights {
  private readonly clients=new Set<number>();
  private readonly targets=[1,2].map(mask=>({mask,owner:0,client:0,status:1,until:0}));
  private table=0;
  constructor(private readonly cpu:ArmCpu,private readonly alloc:(n:number)=>number,
    private readonly free:(p:number)=>void,private readonly virtual:S60Link['virtual'],
    private readonly push:(p:number)=>void,private readonly leave:(reason:number)=>never,
    private readonly now:()=>number){}

  call(library:string,n:number){
    const {cpu}=this,ptr=cpu.reg(0),target=cpu.reg(1),duration=cpu.reg(2);
    if(library==='hwrmlightclient.dll'&&n>=1&&n<=4){
      if(this.clients.size>=32)this.leave(-4);
      if(!this.table){
        this.table=this.alloc(17*4);
        for(let i=0;i<=16;i++)cpu.u32(this.table+i*4,i===2?this.virtual('euser.dll',2129):this.virtual('CHWRMLight',i));
      }
      const address=this.alloc(4);
      cpu.u32(address,this.table);
      this.clients.add(address);
      if(n>=3)this.push(address);
      return address;
    }
    if(!this.clients.has(ptr))return;
    if(library==='hwrmlightclient.dll'){
      if(n<7||n>9)return;
      n=n===7?1:0;
    }
    if(n<=1){
      for(const t of this.targets){
        if(t.owner===ptr)t.owner=0;
        if(t.client===ptr){t.client=0;t.status=1;t.until=0;}
      }
      this.clients.delete(ptr);
      if(n===1)this.free(ptr);
      return ptr;
    }
    if(n===16)return 3;
    if(n===15){
      const light=this.targets.find(t=>t.mask===target);
      return light?light.until&&light.until<=this.now()?1:light.status:0;
    }
    if(n<3||n>14)return;
    const mask=target===0x80000000?3:target;
    if(!mask||mask>3){
      if(n===5)return 0;
      this.leave(mask?-5:-6);
    }
    const selected=this.targets.filter(t=>t.mask&mask);
    if(n===5){
      for(const t of selected)if(t.owner===ptr)t.owner=0;
      return 0;
    }
    if(selected.some(t=>t.owner&&t.owner!==ptr))this.leave(-14);
    if(n<=4){
      for(const t of selected)t.owner=ptr;
      return 0;
    }
    const ms=n%3?duration:0;
    if(ms>2147482||n===8&&cpu.reg(3)>100||n===11&&cpu.argument(5)>100)this.leave(-6);
    const until=ms?this.now()+ms:0;
    for(const t of selected){
      t.status=n<9?1:n<12?3:2;
      t.until=until;t.client=ptr;
    }
    return 0;
  }
}
