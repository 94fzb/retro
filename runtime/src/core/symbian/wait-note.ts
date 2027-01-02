// Avkon AknWaitNoteWrapper.h/.cpp. MAknBackgroundProcess has no virtual
// destructor. The first two slots are StepL and IsProcessDone, in that order.
import type {ArmCpu} from '../handset/arm';
import type {ActiveScheduler} from './active';
import type {S60Link} from './linker';

type Invoke=(address:number,...args:number[])=>Promise<number>;
type RunCycle=(run:()=>Promise<void>,object:number,slot:number)=>Promise<void>;

export class WaitNotes {
  private readonly wrappers=new Set<number>();
  private running=false;
  constructor(private readonly cpu:ArmCpu,private readonly alloc:(size:number)=>number,
    private readonly free:(ptr:number)=>void,private readonly virtual:S60Link['virtual'],
    private readonly invoke:Invoke,private readonly runCycle:RunCycle){}

  call(n:number,scheduler:ActiveScheduler,pause:()=>Promise<boolean>){
    const {cpu}=this,ptr=cpu.reg(0);
    if(n===1515){
      if(this.wrappers.size>=32)throw Error('S60 等待提示过多');
      const wrapper=this.alloc(24);
      cpu.u32(wrapper,wrapper+4);
      cpu.u32(wrapper+4,this.virtual('avkon.dll',1519));
      cpu.u32(wrapper+8,this.virtual('avkon.dll',1518));
      this.wrappers.add(wrapper);
      return wrapper;
    }
    if(!this.wrappers.has(ptr))return;
    if(n>=1518&&n<=1520){
      this.wrappers.delete(ptr);
      if(n===1518)this.free(ptr);
      return n===1518?0:ptr;
    }
    if((n===1516||n===1517)&&!this.running)return this.execute(ptr,cpu.reg(2),scheduler,pause);
  }

  private async execute(ptr:number,process:number,scheduler:ActiveScheduler,pause:()=>Promise<boolean>){
    const wait=ptr+12;
    this.running=true;
    try{
      await scheduler.call(508,wait);
      try{return await scheduler.startWait(wait,()=>this.steps(ptr,process,pause));}
      finally{await scheduler.call(511,wait);}
    }finally{this.running=false;}
  }

  private async steps(ptr:number,process:number,pause:()=>Promise<boolean>){
    const method=(slot:number,...args:number[])=>this.invoke(this.cpu.u32(this.cpu.u32(process)+slot*4),process,...args);
    let cancelled=false,finished=false;
    // Batch short synchronous steps. Keep the enclosing event's guest
    // budgets and yield between batches so long scans remain cancellable.
    for(let i=0;i<16384;i++){
      if(!this.wrappers.has(ptr))throw Error('S60 等待提示已释放');
      if(i&&!(i%32)&&!cancelled&&await pause()){
        cancelled=true;
        await method(3,-1); // EAknSoftkeyCancel = EEikBidCancel
      }
      await this.runCycle(async()=>{
        if(await method(1)||cancelled){
          await method(2);
          finished=true;
        }else await method(0);
      },process,4); // RunError -> CycleError
      if(finished)return Number(!cancelled);
    }
    throw Error('S60 后台任务超过步数限制');
  }
}
