// SPDX-License-Identifier: MIT
import type {Heap} from './heap.js';

// An SDK loader allocates the expanded size plus 2 KiB, reads a gzip
// member at the end and inflates in place. It returns the aligned tail
// before returning the payload. Neither arbitrary interior pointers nor
// data from a writable file identify such an allocation.
const workspace=2048;
export class MrpInflateBuffer {
  private constructor(readonly base:number,private readonly keep:number,private readonly data:Uint8Array) {}

  static identify(heap:Heap, destination:number, compressed:number, data:Uint8Array) {
    const size=data.length+workspace;
    // Some loaders round the input offset down to a word boundary.
    const offset=size-compressed;
    const exact=destination-offset;
    const base=heap.guestSize(exact)===size?exact:destination-(offset-offset%4);
    if(heap.guestSize(base)!==size)return;
    const keep=Math.ceil(data.length/8)*8;
    if(!keep||compressed>size-4||heap.allocations.get(base)!==keep+workspace||
       heap.hostAllocations.has(base)||heap.cpu.u32(base)!==size-4)return;
    return new MrpInflateBuffer(base,keep,data);
  }

  matchesTail(heap:Heap,address:number,length:number|undefined) {
    const {base,keep,data}=this;
    if(address!==base+keep||length!==data.length+workspace-keep||
       heap.allocations.get(base)!==keep+workspace||heap.hostAllocations.has(base)||
       heap.allocations.has(address))return false;
    // Compare to the package parser's validated output. Do not trust
    // lengths, addresses or an unverified gzip trailer alone.
    const payload=heap.cpu.read(base,data.length);
    for(let i=0;i<data.length;i++)if(payload[i]!==data[i])return false;
    return true;
  }
}
