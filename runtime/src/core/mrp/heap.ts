// SPDX-License-Identifier: MIT
export class Heap {
  declare cpu: any;
  declare start: number;
  declare end: number;
  declare freeBlocks: { start: number; end: number; }[] | { start: any; end: any; }[];
  declare allocations: Map<any, any>;
  declare hostAllocations: Set<any>;
  declare nativeRegions: any[];
  declare nativeBias: number;

  constructor(cpu: import('./cpu').ArmCpu,start: number,end: number){this.cpu=cpu;this.start=start;this.end=end;this.freeBlocks=[{start,end}];this.allocations=new Map();this.hostAllocations=new Set();this.nativeRegions=[];this.nativeBias=0;}
  get left(){return this.freeBlocks.reduce((n,b)=>n+b.end-b.start,0);}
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
  readNative(reportedLeft: number){
    const blocks=[],seen=new Set();let address=this.freeBlocks[0]?.start??this.end;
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
    const relinquished=[];let i=0;
    for(const [p,length] of [...this.allocations].sort((a,b)=>a[0]-b[0])){
      while(i<sorted.length&&sorted[i].end<=p)i++;
      if(i<sorted.length&&sorted[i].start<p+length){
        if(this.hostAllocations.has(p))invalid('覆盖宿主保留内存');
        relinquished.push(p);
      }
    }
    // The SDK takes over an arena and may later pass locally allocated pieces
    // to mr_free(p,len). Retain its bounds, not a stale whole-arena handle.
    for(const p of relinquished){this.nativeRegions.push({start:p,end:p+this.allocations.get(p)});this.allocations.delete(p);}
    this.nativeRegions.sort((a,b)=>a.start-b.start);
    for(let i=1;i<this.nativeRegions.length;i++)if(this.nativeRegions[i].start<=this.nativeRegions[i-1].end){this.nativeRegions[i-1].end=Math.max(this.nativeRegions[i-1].end,this.nativeRegions[i].end);this.nativeRegions.splice(i--,1);}
    // Preserve link order: the loader's next malloc(1) must reclaim its small
    // sentinel, even when the newly inserted arena has a lower address.
    this.freeBlocks=blocks;this.nativeBias=bias;
  }
  alloc(length: number,guest=false){
    if(!Number.isInteger(length)||length<0||length>this.cpu.size)return 0;
    const requested=length;
    length=Math.max(8,Math.ceil(length/8)*8);
    const i=this.freeBlocks.findIndex((b)=>b.end-b.start>=length);if(i<0)return 0;
    const block=this.freeBlocks[i],address=block.start;
    if(block.end-block.start-length<8)length=block.end-block.start;
    block.start+=length;if(block.start===block.end)this.freeBlocks.splice(i,1);
    // SDKs can graft a rounded block around a tightly sized native buffer.
    // Its padding may still contain their adjacent allocator metadata.
    this.allocations.set(address,length);if(!guest)this.hostAllocations.add(address);this.cpu.fill(address,0,guest?requested:length);return address;
  }
  allocationLength(address: number,supplied: number){
    const known=this.allocations.get(address);if(known!==undefined)return known;
    const length=Math.ceil(supplied/8)*8,end=address+length;
    if(!Number.isInteger(supplied)||supplied<=0||address%4||!this.nativeRegions.some((b)=>address>=b.start&&end<=b.end))throw new Error('MRP 释放或 realloc 使用未知内存：0x'+address.toString(16));
    if(this.freeBlocks.some((b)=>address<b.end&&end>b.start)||[...this.allocations].some(([p,n])=>address<p+n&&end>p))throw new Error('MRP 原生堆释放范围重叠：0x'+address.toString(16));
    return length;
  }
  free(address: number,supplied: any){
    if(!address)return;
    let length=this.allocationLength(address,supplied);
    // Some SDKs return an aligned prefix of a guest allocation and later
    // free the remaining payload separately. Keep that payload live.
    if(this.allocations.has(address)&&!this.hostAllocations.has(address)&&
       Number.isInteger(supplied)&&supplied>=8&&supplied%8===0&&length-supplied>=8){
      this.allocations.set(address+supplied,length-supplied);
      length=supplied;
    }
    this.allocations.delete(address);this.hostAllocations.delete(address);this.freeBlocks.push({start:address,end:address+length});this.freeBlocks.sort((a,b)=>a.start-b.start);
    for(let i=1;i<this.freeBlocks.length;i++)if(this.freeBlocks[i-1].end===this.freeBlocks[i].start){this.freeBlocks[i-1].end=this.freeBlocks[i].end;this.freeBlocks.splice(i--,1);}
  }
  realloc(address: number,length: number,guest=false,oldLength: any){
    if(!address)return this.alloc(length,guest);if(!length){this.free(address,oldLength);return 0;}
    const old=this.allocationLength(address,oldLength);
    const next=this.alloc(length,!this.hostAllocations.has(address));if(next){this.cpu.write(next,this.cpu.read(address,Math.min(old,length)));this.free(address,oldLength);}return next;
  }
}
