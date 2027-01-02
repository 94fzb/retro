// SPDX-License-Identifier: MIT
import type {ArmCpu} from './arm';
import {MemoryMeter} from './memory';

interface Block {start:number;end:number}

/** Bounded, first-fit ARM heap. Address ownership and block coalescing are
 * shared. A platform can separately interpret its own native allocator ABI. */
export class Heap {
  freeBlocks:Block[];
  private deferred?:Block[];
  readonly allocations=new Map<number,number>();
  readonly hostAllocations=new Set<number>();

  private readonly meter:MemoryMeter;
  constructor(readonly cpu:ArmCpu,readonly start:number,readonly end:number,private readonly total?:MemoryMeter){
    cpu.range(start,end-start);
    this.meter=new MemoryMeter(end-start);
    this.freeBlocks=[{start,end}];
  }
  get left(){return this.meter.left;}
  get largestFreeBlock(){
    // Querying availability must not release addresses deferred by an event.
    if(!this.deferred?.length)return this.freeBlocks.reduce((max,b)=>Math.max(max,b.end-b.start),0);
    let largest=0,previous=-1,size=0;
    for(const block of this.freeBlocks.concat(this.deferred).sort((a,b)=>a.start-b.start)){
      size=(block.start===previous?size:0)+block.end-block.start;
      largest=Math.max(largest,size);
      previous=block.end;
    }
    return largest;
  }
  get usage(){return this.meter.snapshot();}
  protected account(delta:number){
    this.meter.change(delta);
    this.total?.change(delta);
  }

  alloc(length: number,guest=false){
    if(!Number.isInteger(length)||length<0||length>this.cpu.size)return 0;
    const requested=length;
    length=Math.max(8,Math.ceil(length/8)*8);
    let i=this.freeBlocks.findIndex((b)=>b.end-b.start>=length);
    if(i<0&&this.deferred?.length){
      this.reclaim();
      i=this.freeBlocks.findIndex((b)=>b.end-b.start>=length);
    }
    if(i<0)return 0;
    const block=this.freeBlocks[i],address=block.start;
    if(block.end-block.start-length<8)length=block.end-block.start;
    block.start+=length;if(block.start===block.end)this.freeBlocks.splice(i,1);
    this.allocations.set(address,length);
    this.account(length);
    if(!guest)this.hostAllocations.add(address);
    // Some SDKs use padding for adjacent allocator metadata.
    this.cpu.fill(address,0,guest?requested:length);
    return address;
  }

  allocationLength(address:number,_supplied?:number){
    const length=this.allocations.get(address);
    if(length===undefined)throw Error('释放或 realloc 使用未知内存：0x'+address.toString(16));
    return length;
  }

  free(address:number,supplied?:number){
    if(address)this.releaseBlock(address,this.allocationLength(address,supplied));
  }

  protected releaseBlock(address:number,length:number){
    this.account(-length);
    this.allocations.delete(address);
    this.hostAllocations.delete(address);
    this.releaseRange(address,length);
  }

  // A shrinking HBufC may still have borrowed pointers into its prefix.
  // Keep the live block and return just its aligned tail to the free list.
  shrinkInPlace(address:number,length:number){
    const old=this.allocationLength(address);
    if(!Number.isInteger(length)||length<1||length>old)return false;
    const size=Math.ceil(length/8)*8;
    if(old-size>=8){
      this.allocations.set(address,size);
      this.account(size-old);
      this.releaseRange(address+size,old-size);
    }
    return true;
  }

  // A pinned native allocation can grow only into the following free block.
  // Keep realloc's ordinary move/free policy unchanged for other ABIs.
  growInPlace(address:number,length:number){
    const old=this.allocationLength(address);
    if(!Number.isInteger(length)||length<=old||length>this.cpu.size)return false;
    const end=address+old;
    let extra=Math.ceil(length/8)*8-old;
    const adjacent=(b:Block)=>b.start===end&&b.end-end>=extra;
    let index=this.freeBlocks.findIndex(adjacent);
    if(index<0&&this.deferred?.length){
      this.reclaim();
      index=this.freeBlocks.findIndex(adjacent);
    }
    if(index<0)return false;
    const block=this.freeBlocks[index];
    if(block.end-end-extra<8)extra=block.end-end;
    this.cpu.fill(end,0,extra);
    block.start+=extra;
    if(block.start===block.end)this.freeBlocks.splice(index,1);
    this.allocations.set(address,old+extra);
    this.account(extra);
    return true;
  }

  protected releaseRange(address:number,length:number){
    const block={start:address,end:address+length};
    if(this.deferred)this.deferred.push(block);
    else{this.freeBlocks.push(block);this.coalesce();}
  }

  // A synchronous guest event may tear down mutually observing objects.
  // Revoke ownership and update usage immediately, but prefer other addresses
  // for temporary allocations until the event returns. Reclaim on pressure.
  async withDeferredReuse<T>(run:()=>Promise<T>):Promise<T>{
    if(this.deferred)return run();
    this.deferred=[];
    try{return await run();}
    finally{this.reclaim();this.deferred=undefined;}
  }

  protected reclaim(){
    if(!this.deferred?.length)return false;
    this.freeBlocks=this.freeBlocks.concat(this.deferred);
    this.deferred.length=0;
    this.coalesce();
    return true;
  }

  private coalesce(){
    this.freeBlocks.sort((a,b)=>a.start-b.start);
    let n=0;
    for(const block of this.freeBlocks){
      if(n&&this.freeBlocks[n-1].end===block.start)this.freeBlocks[n-1].end=block.end;
      else this.freeBlocks[n++]=block;
    }
    this.freeBlocks.length=n;
  }

  realloc(address:number,length:number,guest=false,oldLength?:number){
    if(!address)return this.alloc(length,guest);
    if(!length){this.free(address,oldLength);return 0;}
    const old=this.allocationLength(address,oldLength);
    const next=this.alloc(length,!this.hostAllocations.has(address));
    if(next){
      this.cpu.write(next,this.cpu.read(address,Math.min(old,length)));
      this.free(address,oldLength);
    }
    return next;
  }
}
