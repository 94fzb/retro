// SPDX-License-Identifier: MIT
export const RAM_BASE=0x01000000,TRAP_BASE=0xf0000000,RETURN_ADDRESS=0xf0100000;
export const enum TrapField {Steps, SP, PC, LR, R0, R1, Count}
import type {ArmExports} from './arm-exports';
import {ArmLoops} from './arm-loops';

// ABI names in the native library retain their original mrp_ prefix.
export class ArmCpu {
  declare exports: ArmExports;
  declare size: number;
  declare ramPointer: number;
  declare busy: boolean;
  declare stopped: boolean;
  declare watched: {address: number; length: number; pointer: number};

  static async create(wasm: BufferSource,size:number){
    const result=await WebAssembly.instantiate(wasm,{});
    return new ArmCpu(result.instance,size);
  }
  constructor(instance: Pick<WebAssembly.Instance, "exports">,size: number){
    this.exports=instance.exports as ArmExports;this.size=size;this.ramPointer=this.exports.mrp_init(size);
    if(!this.ramPointer)throw new Error('ARM 内存大小无效');
    this.busy=false;this.stopped=false;
  }
  private bigEndian=false;
  private loops?:ArmLoops;
  private trapView?:Uint32Array;
  /** Same status and counters as mrp_run, including across loop exits. */
  run(budget:number,execute=this.exports.mrp_run_loops){
    const core=this.exports;
    if(!execute||this.bigEndian)return core.mrp_run(budget);
    const limit=Math.min(budget>>>0,1_000_000);
    let status=execute(limit,0);
    while(status>=RAM_BASE){
      const used=core.mrp_steps();
      const extra=(this.loops??=new ArmLoops(this,RAM_BASE)).run(status,limit-used);
      status=execute(limit,used+extra);
    }
    return status;
  }
  // Borrow only after run() returns a host call. Nested guest execution
  // overwrites this snapshot, so copy anything needed across a callback.
  get trapState(){
    const core=this.exports;
    if(this.bigEndian||!core.mrp_run_loops||!core.mrp_trap_state)return;
    if(!this.trapView?.length){
      this.trapView=new Uint32Array(core.memory.buffer,core.mrp_trap_state(),TrapField.Count);
    }
    return this.trapView;
  }
  returnFromHost(value:number,lr:number){
    if(this.exports.mrp_return)this.exports.mrp_return(value,lr);
    else{
      this.reg(0,value);
      this.reg(14,lr);
      this.branch(lr);
    }
  }
  get littleEndian(){return !this.bigEndian;}
  setBigEndian(enabled:boolean){this.exports.mrp_big_endian(Number(enabled));this.bigEndian=enabled;}
  get bytes(){return new Uint8Array(this.exports.memory.buffer,this.ramPointer,this.size);}
  // Reuse a bounded view for primitive reads in the drawing loop. Grow
  // can detach the previous WebAssembly buffer, so don't retain it across
  // a buffer change. range() still checks every address before access.
  private data?: DataView;
  private get words(){
    const buffer=this.exports.memory.buffer;
    if(this.data?.buffer!==buffer)this.data=new DataView(buffer,this.ramPointer,this.size);
    return this.data;
  }
  range(address: number,length=1){
    if(!Number.isInteger(address)||!Number.isInteger(length)||address<RAM_BASE||length<0||address-RAM_BASE>this.size-length)throw new Error(`ARM 内存越界：0x${Number(address).toString(16)}，${length} 字节`);
    return address-RAM_BASE;
  }
  read(address: number,length: number){const p=this.range(address,length);return this.bytes.subarray(p,p+length);}
  write(address: number,bytes: ArrayLike<number>){this.bytes.set(bytes,this.range(address,bytes.length));this.markWritten(address,bytes.length);}
  fill(address: number,value: number,length: number){this.read(address,length).fill(value);this.markWritten(address,length);}
  watchWrites(address: number,length: number){
    this.range(address,length);const pointer=this.exports.mrp_watch_writes(address,length);
    if(!pointer)throw new Error('ARM 显存写入跟踪范围无效');
    if(this.watched?.address!==address||this.watched.length!==length)this.loops?.invalidate();
    this.watched={address,length,pointer};
  }
  get dirtyPixels(){const w=this.watched;return new Uint8Array(this.exports.memory.buffer,w.pointer,w.length/2);}
  markWritten(address: number,length: number){
    const w=this.watched;if(!w||!length)return;
    const begin=Math.max(address,w.address),end=Math.min(address+length,w.address+w.length);
    if(begin<end)this.dirtyPixels.fill(1,Math.floor((begin-w.address)/2),Math.ceil((end-w.address)/2));
  }
  u32(address: number): number;
  u32(address: number, value: number): void;
  u32(address: number,value?: number){const p=this.range(address,4),v=this.words;if(value===undefined)return v.getUint32(p,this.littleEndian);v.setUint32(p,value>>>0,this.littleEndian);this.markWritten(address,4);}
  u16(address: number): number;
  u16(address: number, value: number): void;
  u16(address: number,value?: number){const p=this.range(address,2),v=this.words;if(value===undefined)return v.getUint16(p,this.littleEndian);v.setUint16(p,value,this.littleEndian);this.markWritten(address,2);}
  reg(index: number): number;
  reg(index: number, value: number): void;
  reg(index: number,value?: number){if(value===undefined)return this.exports.mrp_reg_get(index)>>>0;this.exports.mrp_reg_set(index,value>>>0);}
  branch(address: number){this.reg(16,(this.reg(16)&~32)|(address&1?32:0));this.reg(15,address&~1);}
  argument(index: number){return index<4?this.reg(index):this.u32(this.reg(13)+(index-4)*4);}
  diagnostic(reason: string){return new Error(`${reason}；PC=0x${(this.exports.mrp_pc()>>>0).toString(16)}，LR=0x${this.reg(14).toString(16)}，R0=0x${this.reg(0).toString(16)}`);}
}
