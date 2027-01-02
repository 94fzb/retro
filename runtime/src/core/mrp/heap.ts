// SPDX-License-Identifier: MIT
import {Heap as ArmHeap} from '../handset/heap';

export class Heap extends ArmHeap {
  // Exact requested ends, excluding allocator padding, for guest blocks only.
  private readonly guestEnds = new Map<number, number>();
  private readonly guestSizes = new Map<number, number>();
  private readonly resources=new Set<number>();
  guestSize(address:number){return this.guestSizes.get(address);}
  markResource(address:number){if(this.guestSizes.has(address))this.resources.add(address);}
  resourceSize(address:number){return this.resources.has(address)?this.guestSize(address):undefined;}
  private trackGuest(address: number, size: number) {
    if (size > 0) {
      this.guestEnds.set(address + size, address);
      this.guestSizes.set(address, size);
    }
  }
  private forgetGuest(address: number) {
    const size=this.guestSizes.get(address);
    if(size!==undefined)this.guestEnds.delete(address+size);
    this.resources.delete(address);
    this.guestSizes.delete(address);
  }
  readonly nativeRegions:{start:number;end:number}[]=[];
  nativeBias=0;

  // The SDK discovers a list node by allocating two small blocks and freeing
  // the first. Nodes contain a base-relative next offset and a byte length;
  // end-start is the terminator. There is no public pointer to the list head.
  writeNative(){
    for(let i=0;i<this.freeBlocks.length;i++){
      const block=this.freeBlocks[i];
      this.cpu.u32(block.start,(this.freeBlocks[i+1]?.start??this.end)-this.start);
      this.cpu.u32(block.start+4,block.end-block.start);
    }
  }
  private borrowed?:{start:number;end:number};
  readNative(reportedLeft: number,canBorrow?:(base:number,start:number,end:number)=>boolean){
    const blocks:typeof this.freeBlocks=[],seen=new Set<number>();let address=this.freeBlocks[0]?.start??this.end;
    const invalid=(reason: string)=>{throw new Error('MRP 原生堆空闲链表损坏：'+reason);};
    while(address!==this.end){
      if(address<this.start||address>this.end-8||address%4)invalid('节点越界或未对齐');
      if(seen.has(address))invalid('循环链接');
      if(seen.size>=65536)invalid('节点数量超过上限');
      seen.add(address);
      const next=this.cpu.u32(address),length=this.cpu.u32(address+4);
      if(length<8||length%4||length>this.end-address)invalid('块长度无效');
      blocks.push({start:address,end:address+length});address=this.start+next;
    }
    const sorted=blocks.slice().sort((a,b)=>a.start-b.start);
    for(let i=1;i<sorted.length;i++)if(sorted[i].start<sorted[i-1].end)invalid('空闲块重叠');
    const left=blocks.reduce((n,b)=>n+b.end-b.start,0),oldLeft=this.left;
    const changed=blocks.length!==this.freeBlocks.length||blocks.some((b,i)=>b.start!==this.freeBlocks[i].start||b.end!==this.freeBlocks[i].end);
    // Some SDK loaders temporarily count an inserted arena twice, then undo
    // that extra count after consuming it. Preserve their bookkeeping across
    // host allocations; only the validated list determines usable capacity.
    let bias=this.nativeBias;
    if(reportedLeft===left)bias=0;
    else if(reportedLeft!==left+bias){
      if(!changed||left<=oldLeft||reportedLeft!==left+bias+(left-oldLeft))invalid('空闲容量与链表不一致');
      bias+=left-oldLeft;
    }
    if(!changed){this.nativeBias=bias;return;}
    if(this.borrowed)invalid('临时借用期间链表被改写');
    // Some SDKs inject one double-counted workspace immediately after a
    // sentinel. Only accept that exact splice. The owner remains allocated.
    const inserted=blocks[1];
    const splice=inserted && !this.nativeBias && bias===inserted.end-inserted.start &&
      blocks.length===this.freeBlocks.length+1 && blocks[0].end-blocks[0].start===8 &&
      this.freeBlocks.every((b,j)=>{
        const next=blocks[j===0?0:j+1];
        return b.start===next.start && b.end===next.end;
      });
    let borrowed;
    const relinquished=[];let i=0;
    for(const [p,length] of [...this.allocations].sort((a,b)=>a[0]-b[0])){
      while(i<sorted.length&&sorted[i].end<=p)i++;
      if(i<sorted.length&&sorted[i].start<p+length){
        if(this.hostAllocations.has(p)){
          if(!splice || sorted[i]!==inserted || inserted.start<p || inserted.end>p+length ||
             !canBorrow?.(p,inserted.start,inserted.end))invalid('覆盖宿主保留内存');
          borrowed=inserted;
          continue;
        }
        relinquished.push(p);
      }
    }
    // The SDK takes over an arena and may later pass locally allocated pieces
    // to mr_free(p,len). Retain its bounds, not a stale whole-arena handle.
    for(const p of relinquished){this.nativeRegions.push({start:p,end:p+this.allocations.get(p)!});this.allocations.delete(p);this.forgetGuest(p);}
    this.nativeRegions.sort((a,b)=>a.start-b.start);
    for(let i=1;i<this.nativeRegions.length;i++)if(this.nativeRegions[i].start<=this.nativeRegions[i-1].end){this.nativeRegions[i-1].end=Math.max(this.nativeRegions[i-1].end,this.nativeRegions[i].end);this.nativeRegions.splice(i--,1);}
    // Preserve link order: the loader's next malloc(1) must reclaim its small
    // sentinel, even when the newly inserted arena has a lower address.
    this.borrowed=borrowed;
    this.account(oldLeft-left);
    this.freeBlocks=blocks;this.nativeBias=bias;
  }
  override alloc(length:number,guest=false){
    const b=this.borrowed;
    if(b){
      const first=this.freeBlocks[0];
      if(!guest || !Number.isInteger(length) || length<1 ||
         (first===b ? Math.ceil(length/8)*8!==b.end-b.start : length>8))
        throw Error('MRP 原生堆临时借用尺寸无效');
      if(first===b){
        this.freeBlocks.shift();
        this.borrowed=undefined;
        this.account(b.end-b.start);
        this.cpu.fill(b.start,0,length);
        return b.start;
      }
    }
    const address=super.alloc(length,guest);
    if(address&&guest)this.trackGuest(address,length);
    return address;
  }
  override allocationLength(address:number,supplied=0){
    if(this.borrowed)throw Error("MRP 原生堆临时借用期间不能释放或调整内存");
    const known=this.allocations.get(address);if(known!==undefined)return known;
    const length=Math.ceil(supplied/8)*8,end=address+length;
    if(!Number.isInteger(supplied)||supplied<=0||address%4||!this.nativeRegions.some((b)=>address>=b.start&&end<=b.end))throw new Error('MRP 释放或 realloc 使用未知内存：0x'+address.toString(16));
    if(this.freeBlocks.some((b)=>address<b.end&&end>b.start)||[...this.allocations].some(([p,n])=>address<p+n&&end>p))throw new Error('MRP 原生堆释放范围重叠：0x'+address.toString(16));
    return length;
  }
  override free(address:number,supplied=0){
    if(!address)return;
    // SDKs may trim the unused tail after decoding a resource. Only split at
    // an aligned offset when the byte count identifies the exact requested
    // end before padding, never an arbitrary subrange.
    const base=this.guestEnds.get(address+supplied);
    if(base!==undefined&&address>base&&(address-base)%8===0&&Number.isInteger(supplied)&&supplied>0){
      const prefix=address-base,tail=this.allocations.get(base)!-prefix;
      if(tail>=8){
        this.forgetGuest(base);
        this.allocations.set(base,prefix);
        this.trackGuest(base,prefix);
        this.allocations.set(address,tail);
      }
    }
    let length=this.allocationLength(address,supplied);
    const requested=this.guestSizes.get(address);
    this.forgetGuest(address);
    // Some SDKs return an aligned prefix of a guest allocation and later
    // free the remaining payload separately. Keep that payload live.
    if(this.allocations.has(address)&&!this.hostAllocations.has(address)&&
       Number.isInteger(supplied)&&supplied>=8&&supplied%8===0&&length-supplied>=8){
      this.allocations.set(address+supplied,length-supplied);
      if(requested!==undefined)this.trackGuest(address+supplied,requested-supplied);
      length=supplied;
    }
    this.releaseBlock(address,length);
  }
}
