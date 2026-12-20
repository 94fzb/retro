import type {MrpExports} from './arm-exports';
// SPDX-License-Identifier: MIT
export const RAM_BASE=0x01000000,TRAP_BASE=0xf0000000,RETURN_ADDRESS=0xf0100000;
const CALL_BUDGET=40_000_000;
// Some SDKs inflate the same database for every item in a menu. Only
// complete, verified compressed members qualify, with a second hard cap
// even when the caller reads the same member in an unbounded loop.
export class MrpCallBudget {
  private extra = 0;
  constructor(private readonly explicitLimit?: number) {}
  get limit(){return this.explicitLimit ?? CALL_BUDGET+this.extra;}
  compressedRead(expanded: number){
    if(Number.isSafeInteger(expanded)&&expanded>0)
      this.extra=Math.min(CALL_BUDGET,this.extra+32*expanded);
  }
}
export class ArmCpu {
  private activeBudget?: MrpCallBudget;
  compressedRead(expanded: number){this.activeBudget?.compressedRead(expanded);}
  declare exports: MrpExports;
  declare size: number;
  declare ramPointer: number;
  declare busy: boolean;
  declare stopped: boolean;
  declare watched: {address: number; length: number; pointer: number};

  static async create(wasm: BufferSource,size=8*1024*1024){
    const result=await WebAssembly.instantiate(wasm,{});
    return new ArmCpu(result.instance,size);
  }
  constructor(instance: Pick<WebAssembly.Instance, "exports">,size: number){
    this.exports=instance.exports as MrpExports;this.size=size;this.ramPointer=this.exports.mrp_init(size);
    if(!this.ramPointer)throw new Error('MRP ARM 内存大小无效');
    this.busy=false;this.stopped=false;
  }
  private bigEndian=false;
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
    if(!Number.isInteger(address)||!Number.isInteger(length)||address<RAM_BASE||length<0||address-RAM_BASE>this.size-length)throw new Error(`MRP 内存越界：0x${Number(address).toString(16)}，${length} 字节`);
    return address-RAM_BASE;
  }
  read(address: number,length: number){const p=this.range(address,length);return this.bytes.subarray(p,p+length);}
  write(address: number,bytes: ArrayLike<number>){this.bytes.set(bytes,this.range(address,bytes.length));this.markWritten(address,bytes.length);}
  fill(address: number,value: number,length: number){this.read(address,length).fill(value);this.markWritten(address,length);}
  watchWrites(address: number,length: number){
    this.range(address,length);const pointer=this.exports.mrp_watch_writes(address,length);
    if(!pointer)throw new Error('MRP 显存写入跟踪范围无效');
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
  private imageBytes=0;
  chargeImage(bytes:number){
    if(!Number.isSafeInteger(bytes)||bytes<0||bytes>32*1024*1024-this.imageBytes)
      throw this.diagnostic('MRP 回调图片处理量超过 32 MiB');
    this.imageBytes+=bytes;
  }
  diagnostic(reason: string){return new Error(`${reason}；PC=0x${(this.exports.mrp_pc()>>>0).toString(16)}，LR=0x${this.reg(14).toString(16)}，R0=0x${this.reg(0).toString(16)}`);}
  // SDK startup can scan all 8 MiB for optional native structures (~37M
  // instructions). Keep a finite limit while yielding every few milliseconds.
  async call(address: number,args: any,host: (id: number, value1: this) => any,options: {budget?: number}={}){
    if(this.busy)throw new Error('MRP 不允许重入 ARM 执行器');
    this.imageBytes=0;
    this.range(address&~1,address&1?2:4);this.busy=true;
    try{
      const sp=RAM_BASE+this.size-256;this.reg(13,sp);this.reg(14,RETURN_ADDRESS);
      args.forEach((v: any,i: number)=>i<4?this.reg(i,v):this.u32(sp+(i-4)*4,v));this.branch(address);
      const allowance=this.activeBudget=new MrpCallBudget(options.budget);
      let used=0,calls=0,clockPolls=0,turn=0,yieldedAt=performance.now();
      while(!this.stopped){
        const budget=allowance.limit;
        if(used>=budget||calls>=100000)throw this.diagnostic(`MRP 回调超过执行预算（指令${used}，接口开销${Math.ceil(calls)}）`);
        const slice=Math.min(20000,budget-used),result=this.exports.mrp_run(slice);used+=this.exports.mrp_steps();
        if(result===2)return this.reg(0)|0;
        if(result===1){
          const id=(this.reg(15)-TRAP_BASE)/4;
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
          const value=await host(id,this);
          if(this.stopped)return 0;
          this.reg(0,value||0);this.branch(this.reg(14));
        }else if(result===3)throw this.diagnostic(`MRP 非法内存访问 0x${(this.exports.mrp_fault()>>>0).toString(16)}`);
        else if(result===4)throw this.diagnostic('MRP 未定义或不支持的 ARM/Thumb 指令');
        else if(result===5)throw this.diagnostic('MRP 不支持处理器特权模式');
        // Yield by elapsed work, not the number of cheap host calls. Browser
        // timer clamping otherwise makes pixel-heavy native applications crawl.
        if(++turn%16===0&&performance.now()-yieldedAt>=8){await new Promise(resolve=>setTimeout(resolve,0));yieldedAt=performance.now();}
      }
      return 0;
    }finally{this.activeBudget=undefined;this.busy=false;}
  }
}
