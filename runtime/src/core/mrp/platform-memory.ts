// SPDX-License-Identifier: MIT
import type {MrpVM} from './vm.js';
import type {ArmCpu} from './cpu.js';

type Service = 1001 | 1012 | 1014;
type Block = {service: Service; size: number};

export function validPlatformOutputs(cpu: ArmCpu, output: number, lengthOut: number, callbackOut: number) {
  if (!output) return false;
  const fields = [output, lengthOut, callbackOut].filter(Boolean).sort((a,b) => a-b);
  for (let i = 0; i < fields.length; i++) {
    cpu.range(fields[i], 4);
    if (i && fields[i] - fields[i-1] < 4) return false;
  }
  return true;
}

// mr_mem_get grants one arena at engine startup. An EXT cannot borrow
// or return the live VM's arena as a second heap.
export class MrpEngineMemory {
  private owner:'idle'|'native'|'vm'|'closed'='idle';
  constructor(private readonly cpu:ArmCpu,private readonly base:number,private readonly end:number) {}

  start(start:number) {
    if(this.owner!=='idle'||start<this.base||start>=this.end)throw Error('MRP 引擎内存已占用或范围无效');
    this.cpu.range(start,this.end-start);
    this.owner='vm';
    return {start,end:this.end};
  }
  get(output:number,lengthOut:number){
    if(this.owner!=='idle'||!lengthOut||this.base>=this.end||
        !validPlatformOutputs(this.cpu,output,lengthOut,0))return -1;
    this.cpu.range(this.base,this.end-this.base);
    this.cpu.u32(output,this.base);
    this.cpu.u32(lengthOut,this.end-this.base);
    this.owner='native';
    return 0;
  }
  release(base:number,length:number) {
    if(this.owner!=='native'||base!==this.base||length!==this.end-this.base)return -1;
    this.owner='closed';
    return 0;
  }
  close() {this.owner='closed';}
}

// SkyEngine mr_platEx exposes a second LCD, internal cache and extended
// scratch RAM. They share a host allocation budget but not release handles.
export class MrpPlatformMemory {
  private readonly live = new Map<number, Block>();

  // SDKs suballocate scratch strings in a live platform arena. The zero
  // size prefix describes only a wrapper, never a separately owned block.
  containsScratchHeader(pointer: number) {
    for (const [base, block] of this.live) {
      if (block.service !== 1001 && pointer > base && pointer + 4 <= base + block.size) return true;
    }
    return false;
  }

  containsWorkspace(base:number,start:number,end:number){
    const block=this.live.get(base);
    return block?.service===1014 && start>=base && end<=base+block.size;
  }

  owns(pointer: number) { return this.live.has(pointer); }

  checkDrawing(check: (address: number, length: number) => void) {
    for (const [start, block] of this.live) check(start, block.size);
  }

  allocate(vm: MrpVM, service: Service, length: number, output: number, lengthOut: number, callbackOut: number) {
    const lcd = vm.width * vm.height * 2;
    const size = service === 1001 ? lcd : length;
    if (!size || size > 0x7fffffff || (service === 1001 && length)) return -1;
    const cpu = vm.cpu;
    if (!validPlatformOutputs(cpu, output, lengthOut, callbackOut)) return -1;
    let available = 1024 * 1024;
    let extra = 2 * lcd;
    let second = false;
    for (const block of this.live.values()) {
      available -= block.size;
      if (block.service === 1014) extra -= block.size;
      if (block.service === 1001) second = true;
    }
    const fits = size <= available && this.live.size < 16 &&
      (service !== 1014 || size <= extra) && (service !== 1001 || !second);
    const pointer = fits ? vm.allocate(size) : 0;
    if (pointer) {
      this.live.set(pointer, {service, size});
      cpu.fill(pointer, 0, size);
    }
    cpu.u32(output, pointer);
    if (lengthOut && service !== 1012) cpu.u32(lengthOut, pointer ? size : 0);
    if (callbackOut) cpu.u32(callbackOut, 0);
    // For 1012 and 1014 the caller tests *output even on MR_SUCCESS.
    return !pointer && service === 1001 ? -1 : 0;
  }

  release(vm: MrpVM, service: 1002 | 1013 | 1015, pointer: number, length: number) {
    const block = this.live.get(pointer);
    if (!block || service !== block.service + 1) return -1;
    // The reference 1015 example passes 0. Some SDKs pass sizeof(pointer).
    if (service === 1002 ? length !== block.size : length !== 0 && !(service === 1015 && length === 4)) return -1;
    this.live.delete(pointer);
    try { vm.free(pointer); }
    catch (error) { this.live.set(pointer, block); throw error; }
    return 0;
  }
}
