import {RAM_BASE,type ArmCpu} from '../handset/arm';
import {Heap} from '../handset/heap';
import type {S60Link} from './linker';
import type {GuestThread} from './thread';

// e32cmn.h MAllocator and RAllocator, heap_hybrid.cpp UserHeap::ChunkHeap.
// The first RAM page is reserved by linkS60. errno occupies its first word.
// Keep the shared EABI table and built-in heap identities here so asking for
// the current allocator doesn't depend on free cells in that allocator.
const table=RAM_BASE+32,firstHandle=RAM_BASE+128;
interface Entry {heap:Heap;chunk:boolean;refs:number}

export class Allocators {
  private readonly entries=new Map<number,Entry>();
  private readonly selected=new Map<GuestThread,Heap>();
  private readonly shared=new Set<GuestThread>();
  private installed=false;

  constructor(private readonly cpu:ArmCpu,private readonly chunks:Heap,private readonly virtual:S60Link['virtual'],
    private readonly reserve:(length:number)=>number){}

  current(thread:GuestThread){return this.selected.get(thread)??thread.heap;}
  share(thread:GuestThread){this.shared.add(thread);}

  private install(ptr:number,heap:Heap,chunk:boolean){
    if(!this.installed){
      [695,694,697,1604,698,696,1605,1606,693,2134].forEach((n,i)=>
        this.cpu.u32(table+4*i,this.virtual('euser.dll',n)));
      this.installed=true;
    }
    this.cpu.fill(ptr,0,32);
    this.cpu.u32(ptr,table);
    this.cpu.u32(ptr+4,1);
    this.entries.set(ptr,{heap,chunk,refs:1});
    return ptr;
  }

  address(thread:GuestThread){
    const heap=this.current(thread);
    for(const [ptr,entry] of this.entries)if(entry.heap===heap)return ptr;
    for(let ptr=firstHandle;ptr<RAM_BASE+4096;ptr+=32)
      if(!this.entries.has(ptr))return this.install(ptr,heap,false);
    throw Error('S60 线程堆句柄超限');
  }

  private release(ptr:number){
    const entry=this.entries.get(ptr)!;
    this.entries.delete(ptr);
    this.cpu.fill(ptr,0,32);
    if(entry.chunk)this.chunks.free(ptr);
  }

  // A child can have changed its active allocator without changing
  // ownership of its original stack + private heap reservation.
  forget(thread:GuestThread){
    this.selected.delete(thread);
    if(this.shared.delete(thread))return thread.stackStart;
    for(const [ptr,entry] of this.entries)
      if(entry.heap===thread.heap&&!entry.chunk)this.release(ptr);
    return thread.heap.start;
  }

  create(name:number,min:number,max:number,grow:number,align:number){
    // Local chunks only. As with RChunk::CreateLocal, reserve the maximum
    // mapping once, charging the shared RAM meter only on the outer heap.
    if(name||min>max||max>this.cpu.size||!max||grow>=0x80000000||
       ![0,4,8].includes(align)||this.entries.size>=128)return 0;
    const length=Math.ceil(max/4096)*4096;
    const ptr=this.reserve(length);
    if(!ptr)return 0;
    return this.install(ptr,new Heap(this.cpu,ptr+32,ptr+length),true);
  }

  lookup(ptr:number){return this.entries.get(ptr)?.heap;}

  select(thread:GuestThread,ptr:number){
    const heap=this.lookup(ptr);
    if(!heap)return;
    const previous=this.address(thread);
    if(heap===thread.heap)this.selected.delete(thread);
    else this.selected.set(thread,heap);
    return previous;
  }

  access(ptr:number,open:boolean){
    const entry=this.entries.get(ptr);
    if(!entry)return;
    if(!open&&entry.refs===1){
      if(!entry.chunk||[...this.selected.values()].includes(entry.heap)||
        [...this.shared].some(child=>child.heap===entry.heap))return;
      this.release(ptr);
    }else{
      entry.refs+=open?1:-1;
      this.cpu.u32(ptr+4,entry.refs);
    }
    return 0;
  }
}
