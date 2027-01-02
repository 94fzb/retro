// SPDX-License-Identifier: MIT
import {ArmCpu as HandsetArm,RAM_BASE,TRAP_BASE,RETURN_ADDRESS,TrapField} from '../handset/arm';
import type {ArmServices} from '../handset/arm-services';
import {systemClock} from '../handset/clock';
import {handsetMemory} from '../handset/memory';
export {RAM_BASE,TRAP_BASE,RETURN_ADDRESS};

const CALL_BUDGET=40_000_000;
const HOST_BUDGET=100_000;
// An arbitrary host passed to call() must see every trap. Only the built-in
// SDK dispatcher can opt in, and it can withdraw the grant between slices.
interface CallOptions {
  budget?:number;
  loading?:boolean;
  services?:()=>ArmServices|undefined;
  recent?:string[];
}
// Some SDKs inflate the same database for every item in a menu. Only
// complete, verified compressed members qualify, with a second hard cap
// even when the caller reads the same member in an unbounded loop.
export class MrpCallBudget {
  private extra = 0;
  private readonly members=new Set<number>();
  private expanded=0;
  private fontBytes=0;
  constructor(private readonly explicitLimit?: number,private readonly loading=false) {}
  get limit(){return this.explicitLimit ?? CALL_BUDGET+this.extra+Math.min(20_000_000,18*this.fontBytes);}
  // Some SDKs verify the complete font in the same callback that inflates
  // game assets. Only a contiguous first pass can extend this call.
  fontRead(offset:number,length:number){
    if(offset===this.fontBytes && Number.isSafeInteger(length) && length>0)
      this.fontBytes+=length;
  }
  compressedRead(expanded:number,offset?:number){
    if(!Number.isSafeInteger(expanded)||expanded<=0||this.explicitLimit!==undefined)return;
    // Level loaders also unpack sets of distinct resources after the user
    // starts a game. Repeated reads of one member cannot qualify a batch.
    if(offset!==undefined && this.members.size<4)this.members.add(offset);
    this.expanded+=expanded;
    if(this.loading)this.extra=Math.min(80_000_000,256*this.expanded);
    else if(this.members.size>=4 && this.expanded>=49152)
      this.extra=Math.min(80_000_000,1536*this.expanded);
    else this.extra=Math.min(CALL_BUDGET,32*this.expanded);
  }
}
export class ArmCpu extends HandsetArm {
  /** Sum of retired guest steps in completed calls, independent of per-call budgets. */
  instructions=0;
  private activeBudget?: MrpCallBudget;
  fontRead(offset:number,length:number){this.activeBudget?.fontRead(offset,length);}
  compressedRead(expanded:number,offset?:number){this.activeBudget?.compressedRead(expanded,offset);}
  static async create(wasm: BufferSource,size=handsetMemory.mrpMainRam){
    const result=await WebAssembly.instantiate(wasm,{});
    return new ArmCpu(result.instance,size);
  }
  // File indexes can compare hundreds of thousands of short names.
  // Charge by the actual prefix inspected, even for unbounded strcmp.
  private shortComparison=false;
  compared(bytes:number){this.shortComparison=bytes<=16;}
  private imageBytes=0;
  chargeImage(bytes:number){
    if(!Number.isSafeInteger(bytes)||bytes<0||bytes>32*1024*1024-this.imageBytes)
      throw this.diagnostic('MRP 回调图片处理量超过 32 MiB');
    this.imageBytes+=bytes;
  }
  // SDK startup can scan all 8 MiB for optional native structures (~37M
  // instructions). Keep a finite limit while yielding every few milliseconds.
  async call(address: number,args: any,host: (id: number, value1: this) => any,options: CallOptions={}){
    if(this.busy)throw new Error('MRP 不允许重入 ARM 执行器');
    this.imageBytes=0;
    this.range(address&~1,address&1?2:4);this.busy=true;
    let used=0;
    try{
      const sp=RAM_BASE+this.size-256;this.reg(13,sp);this.reg(14,RETURN_ADDRESS);
      args.forEach((v: any,i: number)=>i<4?this.reg(i,v):this.u32(sp+(i-4)*4,v));this.branch(address);
      const allowance=this.activeBudget=new MrpCallBudget(options.budget,options.loading);
      let calls=0,clockPolls=0,turn=0,yieldedAt=systemClock.monotonicMs();
      while(!this.stopped){
        const budget=allowance.limit;
        if(used>=budget||calls>=HOST_BUDGET)throw this.diagnostic(`MRP 回调超过执行预算（指令${used}，接口开销${Math.ceil(calls)}）`);
        // A batch may continue to the next host trap. Reserve the last
        // eighth so only the regular dispatcher can reach the call limit.
        const slice=Math.min(20000,budget-used),maxCalls=(HOST_BUDGET-calls)*8-1;
        const services=maxCalls>0?options.services?.():undefined;
        const result=services?services.run(slice,maxCalls,0,0xffffffff):this.run(slice);
        const trap=result===1?this.trapState:undefined;
        used+=trap?.[TrapField.Steps]??this.exports.mrp_steps();
        if(services&&services.count){
          const n=services.count;
          calls+=n/8;
          turn+=n;
          clockPolls=0;
          const recent=options.recent;
          if(recent){
            // Only the final eight entries survive in the diagnostic trace.
            recent.splice(0,Math.max(0,recent.length+n-8));
            for(let i=Math.max(0,n-8);i<n;i++)recent.push('0x'+(services.slot(i)*4).toString(16));
          }
        }
        if(result===1){
          const id=((trap?.[TrapField.PC]??this.reg(15))-TRAP_BASE)/4;
          // A single 240x320 fade can plot multiple full frames. Charge
          // point, clock and small copy operations in groups of eight, keeping a hard
          // cap on both guest instructions and all other host operations.
          const offset=id*4;
          const cheap=offset===0x1dc||offset===0x84||
            ((offset===0x0c||offset===0x10)&&this.reg(2)<=32);
          calls+=cheap?1/8:1;
          // Busy waits poll GetTime without returning to the worker. Let
          // real time advance without resetting either execution limit.
          clockPolls=offset===0x84?clockPolls+1:0;
          if(clockPolls&&clockPolls%128===0){
            // Match the nested timer cadence of a browser worker for long
            // clock-only spins. Fast hosts otherwise spend the entire call
            // allowance polling before a multi-frame wait can finish.
            await new Promise(resolve=>setTimeout(resolve,clockPolls>=1024?4:1));
            if(this.stopped)return 0;
          }
          this.shortComparison=false;
          const value=await host(id,this);
          if(offset===0x28 && this.shortComparison)calls-=7/8;
          if(this.stopped)return 0;
          this.returnFromHost(value||0,this.reg(14));
        }else if(result===3)throw this.diagnostic(`MRP 非法内存访问 0x${(this.exports.mrp_fault()>>>0).toString(16)}`);
        else if(result===4)throw this.diagnostic('MRP 未定义或不支持的 ARM/Thumb 指令');
        else if(result===5)throw this.diagnostic('MRP 不支持处理器特权模式');
        // Yield by elapsed work, not the number of cheap host calls. Browser
        // timer clamping otherwise makes pixel-heavy native applications crawl.
        if(result!==2)turn++;
        if(turn>=16){
          turn%=16;
          if(systemClock.monotonicMs()-yieldedAt>=8){await new Promise(resolve=>setTimeout(resolve,0));yieldedAt=systemClock.monotonicMs();}
        }
        if(result===2)return this.stopped?0:this.reg(0)|0;
      }
      return 0;
    }finally{this.instructions+=used;this.activeBudget=undefined;this.busy=false;}
  }
}
