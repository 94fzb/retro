// SPDX-License-Identifier: MIT
const MiB=1024*1024;

// Bytes per instance. Java's cumulative allocation budget is not a RAM size.
export const handsetMemory=Object.freeze({
  s60Ram:64*MiB,
  mrpMainRam:8*MiB,
  mrpExtraRam:2*MiB,
  rm303Dram:32*MiB,
  javaAllocationBudget:256*MiB,
});

export interface MemoryUsage {
  readonly capacity:number;
  readonly used:number;
  readonly peak:number;
}

/** Track simultaneous reservations, including a transient second block during
 * realloc. Only disjoint regions should contribute to the same meter. */
export class MemoryMeter {
  private current=0;
  private high=0;
  constructor(readonly capacity:number,reserved=0){
    if(!Number.isSafeInteger(capacity)||capacity<0)throw RangeError('内存容量无效');
    this.change(reserved);
  }
  get left(){return this.capacity-this.current;}
  change(delta:number){
    const next=this.current+delta;
    if(!Number.isSafeInteger(next)||next<0||next>this.capacity)throw RangeError('内存计数越界');
    this.current=next;
    this.high=Math.max(this.high,next);
  }
  snapshot():MemoryUsage{
    return {capacity:this.capacity,used:this.current,peak:this.high};
  }
}
