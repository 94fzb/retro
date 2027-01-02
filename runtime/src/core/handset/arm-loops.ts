// SPDX-License-Identifier: MIT
// Translate small, frequently taken A32 loops to structured Wasm. The Rust
// interpreter owns all other instructions, watched writes, traps and faults.
import type {ArmCpu} from './arm';

// Return a step count, or its bitwise complement to retire this loop.
type Loop=(remaining:number)=>number;
const MAX_ATTEMPTS=64,MAX_LOOPS=16;
export class ArmLoops {
  private readonly compiled=new Map<number,Loop>();
  private attempts=0;
  constructor(private readonly cpu:ArmCpu,private readonly base:number){}
  invalidate(){this.compiled.clear();}
  run(branch:number,remaining:number){
    let loop=this.compiled.get(branch);
    // Bound both compilation work and live code for each Worker.
    if(!loop&&this.attempts<MAX_ATTEMPTS&&this.compiled.size<MAX_LOOPS){
      this.attempts++;
      try{loop=new Translator(this.cpu,this.base).compile(branch);}
      catch(error){
        // A browser can disallow synchronous Wasm compilation.
        if(!(error instanceof WebAssembly.CompileError||error instanceof WebAssembly.LinkError||
             error instanceof RangeError))throw error;
        this.attempts=MAX_ATTEMPTS;
      }
      if(loop)this.compiled.set(branch,loop);
    }
    // Never retry a partially executed loop on an unexpected exception.
    const executed=loop?.(remaining)??-1;
    if(executed>=0)return executed;
    this.compiled.delete(branch);
    this.cpu.exports.mrp_ignore_loop(branch);
    return ~executed;
  }
}

// All locals are i32. Local 0 holds the budget, 1..17 mirror R0..CPSR.
const PC=16,FLAGS=17,USED=18,A=19,B=20,V=21;
const BLOCK=2,LOOP=3,IF=4,VOID=0x40,END=0x0b,BR=0x0c,BR_IF=0x0d,RETURN=0x0f,CALL=0x10,SELECT=0x1b;
const LOAD=0x28,STORE=0x36,EQZ=0x45,EQ=0x46,NE=0x47,LT=0x49,GT=0x4b,GE=0x4f;
const ADD=0x6a,SUB=0x6b,AND=0x71,OR=0x72,XOR=0x73,SHL=0x74,SHR=0x76;
const get=(i:number)=>[0x20,i],set=(i:number)=>[0x21,i],tee=(i:number)=>[0x22,i];
function int(n:number){
  const out=[0x41]; // i32.const, signed LEB128
  n|=0;
  while(n>63||n< -64){out.push((n&127)|128);n>>=7;}
  out.push(n&127);
  return out;
}
const bytes=(data:number[])=>[...bytesUnsigned(data.length),...data];
const target=(pc:number,word:number)=>(pc+8+((word<<8)>>6))>>>0;

class Translator {
  private readonly code:number[]=[];
  private readonly words=new Map<number,number>();
  private readonly written=new Set<number>();
  private start=0;
  private end=0;
  private leaf?:[number,number];
  private count=0;
  private pending=0;
  constructor(private readonly cpu:ArmCpu,private readonly base:number){}

  private read(pc:number){
    const word=this.cpu.u32(pc);
    this.words.set(pc,word);
    return word;
  }

  compile(end:number):Loop|undefined{
    const word=this.read(end),start=target(end,word);
    if((word&0x0f000000)!==0x0a000000||start<this.base||start>=end||end-start>252)return;
    this.start=start;
    this.end=end;
    // Permit a single direct leaf call. Its return must be unconditional
    // BX LR, and the body cannot change LR or invoke another function.
    for(let pc=start;pc<end;pc+=4){
      const op=this.read(pc);
      if(op>>>24!==0xeb)continue;
      if(this.leaf)return;
      const entry=target(pc,op);
      if(entry<this.base)return;
      let last=entry;
      while(last<entry+96&&last<=this.base+this.cpu.size-4&&this.read(last)!==0xe12fff1e)last+=4;
      if(last>=entry+96||last>this.base+this.cpu.size-4)return;
      this.leaf=[entry,last];
    }
    if(!this.range(start,end,0,false))return;
    this.charge();
    this.flush();
    if(!this.condition(word>>>28))return;
    // Leave PC at the start on a taken branch, otherwise fall through.
    this.code.push(BR_IF,0,...int(end+4),...set(PC));
    if(this.count>64)return;

    const body=[1,V,0x7f]; // One group of V i32 locals
    // Check every word on entry. While executing, all stores overlapping
    // either code range exit to the interpreter before writing anything.
    for(const [pc,value] of this.words){
      body.push(...int(this.cpu.ramPointer+pc-this.base),LOAD,2,0,...int(value),NE,
        IF,VOID,...int(-1),RETURN,END);
    }
    for(let i=1;i<=FLAGS;i++)body.push(...int(i-1),CALL,0,...set(i));
    body.push(...get(PC),...int(start),NE,IF,VOID,...int(-1),RETURN,END);
    // Reserve a full iteration, then charge only instructions actually
    // fetched. A short tail resumes in Rust at the original branch target.
    body.push(BLOCK,VOID,LOOP,VOID,...get(USED),...int(this.count),ADD,...get(0),GT,BR_IF,1,
      ...this.code,END,END);
    this.written.add(PC);
    for(const i of this.written)body.push(...int(i-1),...get(i),CALL,1);
    body.push(...get(USED),END);
    // Two register accessors and this CPU's unshared memory. All module
    // structure and opcodes are fixed by the translator, never guest bytes.
    const binary=new Uint8Array([
      0,97,115,109,1,0,0,0,
      1,...bytes([2,0x60,1,0x7f,1,0x7f,0x60,2,0x7f,0x7f,0]),
      2,...bytes([3,0,1,103,0,0,0,1,115,0,1,0,1,109,2,0,0]),
      3,...bytes([1,0]),7,...bytes([1,1,114,0,2]),10,...bytes([1,...bytes(body)])
    ]);
    const core=this.cpu.exports;
    const instance=new WebAssembly.Instance(new WebAssembly.Module(binary),{
      '':{g:core.mrp_reg_get,s:core.mrp_reg_set,m:core.memory}
    });
    return instance.exports.r as Loop;
  }

  private charge(){
    this.count++;
    this.pending++;
  }
  // A straight-line range always fetches the same number of instructions,
  // including predicated operations. Commit one sum at a control-flow join.
  private flush(){
    if(!this.pending)return;
    this.code.push(...get(USED),...int(this.pending),ADD,...set(USED));
    this.pending=0;
  }
  private condition(cond:number){
    const mask=cond<=1?0x40000000:cond<=3?0x20000000:0;
    if(mask)this.code.push(...get(FLAGS),...int(mask),AND);
    else if(cond===8||cond===9)this.code.push(...get(FLAGS),...int(0x60000000),AND,...int(0x20000000),EQ);
    else return false;
    if(cond&1)this.code.push(EQZ);
    return true;
  }

  private range(start:number,end:number,depth:number,leaf:boolean):boolean{
    if(depth>6)return false;
    for(let pc=start;pc<end;pc+=4){
      const w=this.read(pc),cond=w>>>28;
      this.charge();
      if(w>>>24===0xeb){
        if(leaf||!this.leaf)return false;
        this.written.add(15);
        this.code.push(...int(pc+4),...set(15));
        if(!this.range(...this.leaf,depth,true))return false;
        this.charge(); // BX LR
        continue;
      }
      if(cond!==14&&!this.condition(cond))return false;
      if((w&0x0f000000)===0x0a000000){
        // A conditional forward branch skips a single structured region.
        const dest=target(pc,w);
        if(cond===14||dest<=pc||dest>end)return false;
        this.flush();
        this.code.push(EQZ,IF,VOID);
        if(!this.range(pc+4,dest,depth+1,leaf))return false;
        this.flush();
        this.code.push(END);
        pc=dest-4;
        continue;
      }
      if(cond!==14)this.code.push(IF,VOID);
      if(!this.emit(pc,w,depth+Number(cond!==14),leaf))return false;
      if(cond!==14)this.code.push(END);
    }
    return true;
  }

  private emit(pc:number,w:number,depth:number,leaf:boolean){
    const c=this.code,rn=((w>>>16)&15)+1,rd=((w>>>12)&15)+1,rm=(w&15)+1;
    if(rn===PC||rd===PC||leaf&&rd===15)return false;
    const group=(w>>>25)&7,shift=(w>>>7)&31;
    if(group===2||group===3){
      if((w&0x01600000)!==0x01000000)return false;
      c.push(...get(rn));
      if(group===2)c.push(...int(w&4095));
      else{
        if((w&0x70)||rm===PC)return false;
        c.push(...get(rm),...int(shift),SHL);
      }
      const load=!!(w&0x100000);
      // Unsigned, RAM-relative bounds exclude wrapping addresses and the
      // Wasm allocator. Defer misaligned and watched accesses to Rust.
      c.push(w&0x800000?ADD:SUB,...int(this.base),SUB,...tee(A),...int(this.cpu.size-4),GT,
        ...get(A),...int(3),AND,OR);
      if(!load){
        const protect=(lo:number,hi:number)=>c.push(...get(A),...int(lo-this.base),SUB,...int(hi-lo+4),LT,OR);
        protect(this.start,this.end);
        if(this.leaf)protect(...this.leaf);
        const watch=this.cpu.watched;
        if(watch)protect(watch.address&~3,(watch.address+watch.length-1)&~3);
      }
      // Return ~(used + pending - 1). Rust retries this access, so the
      // partial straight-line range excludes the faulting instruction.
      c.push(IF,VOID,...int(-this.pending),...get(USED),SUB,...set(USED),
        ...int(pc),...set(PC),BR,depth+2,END,...get(A));
      if(load){
        this.written.add(rd);
        c.push(LOAD,2,...bytesUnsigned(this.cpu.ramPointer),...set(rd));
      }else c.push(...get(rd),STORE,2,...bytesUnsigned(this.cpu.ramPointer));
      return true;
    }
    if(group>1)return false;
    if(group===1){
      const rotation=shift&30,imm=w&255;
      c.push(...int((imm>>>rotation)|(imm<<(32-rotation))));
    }else{
      if(rm===PC)return false;
      c.push(...get(rm));
      if((w&0x70)===0){
        if(shift)c.push(...int(shift),SHL);
      }else{
        const rs=((w>>>8)&15)+1;
        if(rs===PC||((w&0xf0)!==0x10&&(w&0xf0)!==0x30))return false;
        c.push(...get(rs),...int(255),AND,...tee(B),w&32?SHR:SHL,...int(0),...get(B),...int(32),LT,SELECT);
      }
    }
    const op=(w>>>20)&31;
    if(op!==26){ // MOV already has the result on the stack
      const reverse=op===6||op===7,add=op===8||op===9;
      const arithmetic=add||reverse||op===4||op===5||op===21;
      if(!arithmetic&&op!==0&&op!==2&&op!==24)return false;
      c.push(...set(reverse?A:B),...get(rn),...set(reverse?B:A),...get(A),...get(B),
        arithmetic?(add?ADD:SUB):op===0?AND:op===2?XOR:OR);
      if(op&1){
        this.written.add(FLAGS);
        c.push(...set(V),...get(FLAGS),...int(0x0fffffff),AND,
          ...get(V),...int(0x80000000),AND,OR,...get(V),EQZ,...int(30),SHL,OR,
          ...(add?[...get(V),...get(A),LT]:[...get(A),...get(B),GE]),...int(29),SHL,OR,
          ...get(A),...get(V),XOR,...get(A),...get(B),XOR);
        if(add)c.push(...int(-1),XOR);
        c.push(AND,...int(31),SHR,...int(28),SHL,OR,...set(FLAGS));
        if(op===21)return true; // CMP
        c.push(...get(V));
      }
    }
    this.written.add(rd);
    c.push(...set(rd));
    return true;
  }
}

function bytesUnsigned(n:number){
  const out=[];
  while(n>127){out.push((n&127)|128);n>>>=7;}
  return [...out,n];
}
