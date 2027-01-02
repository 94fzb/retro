// SPDX-License-Identifier: MIT
import type {ArmCpu} from './arm';

// Private ABI shared with native/mrp-arm/src/services.rs. A platform binds
// only its own stateless operations and retains all other calls on the host.
export const enum ArmService {
  SignedDiv=1, UnsignedDiv=2,
  At8=3, At16=4, Ptr8=5, Ptr16=6, Count=7, ArrayAt=8, PointerAt=9, Width=10, Height=11,
  From565=12, To565=13, SetBlue=14, SetGreen=15, SetRed=16, SetAlpha=17,
  CopySmall=18, DrawPoint=19, Append8=20, Append16=21, Compare8=22, Compare16=23,
  FloatBase=0x40
}

const header=9,capacity=64,words=header+capacity*2,slots=16384;
export class ArmServices {
  static create(cpu:ArmCpu){
    const core=cpu.exports;
    if(core.mrp_service_table?.length!==2||!core.mrp_run_services||!core.mrp_run_loops)return;
    const ptr=core.mrp_service_table(header,capacity);
    if(ptr)return new ArmServices(cpu,ptr);
  }
  private state!:Uint32Array;
  private ops!:Uint8Array;
  private constructor(private readonly cpu:ArmCpu,private readonly ptr:number){
    this.refresh();
    this.ops.fill(0);
    this.state.fill(0,0,header);
  }
  private refresh(){
    const buffer=this.cpu.exports.memory.buffer;
    this.state=new Uint32Array(buffer,this.ptr,words);
    this.ops=new Uint8Array(buffer,this.ptr+words*4,slots);
  }
  bind(slot:number,op:number){
    if(!Number.isInteger(slot)||slot<0||slot>=slots||!Number.isInteger(op)||op<0||op>255)
      throw new RangeError('ARM 服务索引或操作无效');
    if(!this.ops.length)this.refresh();
    this.ops[slot]=op;
  }
  setDisplay(table:number,buffer:number,width:number,height:number){
    if(!this.state.length)this.refresh();
    const s=this.state;
    s[4]=table;s[5]=buffer;s[6]=width;s[7]=height;
  }
  get byteBudget(){
    if(!this.state.length)this.refresh();
    return this.state[8];
  }
  set byteBudget(value:number){
    if(!this.state.length)this.refresh();
    this.state[8]=value;
  }
  // Read count and the ordered trace immediately, before any reentry.
  get count(){return this.state[0];}
  slot(index:number){return this.state[header+index*2];}
  lr(index:number){return this.state[header+index*2+1];}
  run(budget:number,maxCalls:number,stackLow:number,stackHigh:number){
    if(!this.state.length)this.refresh();
    const s=this.state;
    s[0]=0;s[1]=Math.max(0,Math.min(maxCalls,capacity));
    s[2]=stackLow;s[3]=stackHigh;
    return this.cpu.run(budget,this.cpu.exports.mrp_run_services);
  }
}
