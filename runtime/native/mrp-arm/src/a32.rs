// SPDX-License-Identifier: MIT
//! Shared ARM user-mode fast path. Cache decoded operations, never guest
//! bytes or absolute branch destinations. Every fetch checks the current word.
use super::{condition, reg, Machine, Mode, BASE};
use std::cell::RefCell;

#[derive(Copy,Clone,PartialEq)]
#[repr(u8)]
enum Op {
    Slow, B, Bl, Bx, Ldr, Str, And, Eor, Sub, Rsb, Add, Cmp, Subs, Rsbs, Adds, Orr, Mov, Bic, Mvn,
}

#[derive(Copy,Clone)]
#[repr(u8)]
enum Source { Imm, Shift, NegativeShift, Lsl, Lsr }

#[derive(Copy,Clone)]
struct Entry {
    word:u32, imm:u32, skip:u16, op:Op, source:Source, rn:u8, rd:u8, rm:u8, rs:u8,
}

// Empty entries always fall back to the full decoder, even on an all-zero
// instruction. The table is local to one Worker and contains no guest pointers.
const EMPTY:Entry = Entry{word:0,imm:0,skip:0,op:Op::Slow,source:Source::Imm,rn:0,rd:0,rm:0,rs:0};
const SLOTS:usize=1024;
thread_local! {
    static CACHE:RefCell<[Entry;SLOTS]>=const{RefCell::new([EMPTY;SLOTS])};
}

// Direct-mapped, per CPU. A collision simply restarts profiling. The branch
// and its target still come from live RAM, even for an already hot loop.
#[derive(Default)]
pub(super) struct LoopHeat([(u32,u8);32]);
impl LoopHeat {
    fn slot(&mut self, pc: u32) -> &mut (u32,u8) {
        &mut self.0[((pc >> 2) & 31) as usize]
    }
    fn hot(&mut self, pc: u32) -> bool {
        let entry = self.slot(pc);
        if entry.0 != pc { *entry = (pc, 1); }
        else if entry.1 < 128 { entry.1 += 1; }
        entry.1 == 128
    }
    pub(super) fn ignore(&mut self, pc: u32) { *self.slot(pc) = (pc, 255); }
}

// Resolve all sixteen NZCV combinations once for each ARM condition.
const fn conditions() -> [u16;16] {
    let mut result=[0;16];
    let mut c=0;
    while c<16 {
        let mut nzcv=0;
        while nzcv<16 {
            if condition(c,nzcv<<28) { result[c as usize]|=1<<nzcv; }
            nzcv+=1;
        }
        c+=1;
    }
    result[15]=0xffff; // Unconditional extensions, always leave to full decoder.
    result
}
const CONDITIONS:[u16;16]=conditions();

#[inline(never)]
fn decode(word:u32, out:&mut Entry) {
    use Op::*;
    let cond=word>>28;
    let rn=((word>>16)&15) as u8;
    let rd=((word>>12)&15) as u8;
    let rm=(word&15) as u8;
    let rs=((word>>8)&15) as u8;
    *out=Entry{word,skip:!CONDITIONS[cond as usize],rn,rd,rm,rs,..EMPTY};
    if cond==15 { return; }
    let shift=(word>>7)&31;
    match (word>>25)&7 {
        5=>{
            out.op=if word&(1<<24)!=0 {Bl} else {B};
            out.imm=(((word<<8) as i32>>6) as u32).wrapping_add(8);
        }
        0 if word&0x0fff_fff0==0x012f_ff10 && rm!=reg::PC=>out.op=Bx,
        2|3=>{
            if word&0x0160_0000!=0x0100_0000 || rn==reg::PC || rd==reg::PC {return;}
            let add=word&(1<<23)!=0;
            if word&(1<<25)==0 {
                let offset=word&0xfff;
                out.imm=if add {offset} else {offset.wrapping_neg()};
            } else {
                if word&0x70!=0 || rm==reg::PC {return;}
                out.imm=shift;
                out.source=if add {Source::Shift} else {Source::NegativeShift};
            }
            out.op=if word&(1<<20)!=0 {Ldr} else {Str};
        }
        0|1=>{
            if rn==reg::PC || rd==reg::PC {return;}
            if word&(1<<25)!=0 {
                out.imm=(word&255).rotate_right(shift&30);
            } else {
                if rm==reg::PC {return;}
                out.imm=shift;
                out.source=match word&0x70 {
                    0=>Source::Shift,
                    0x10|0x30 if word&0x80==0 && rs!=reg::PC=>{
                        if word&32==0 {Source::Lsl} else {Source::Lsr}
                    }
                    _=>return,
                };
            }
            out.op=match (word>>20)&31 {
                0=>And, 2=>Eor, 4=>Sub, 5=>Subs, 6=>Rsb, 7=>Rsbs,
                8=>Add, 9=>Adds, 21=>Cmp, 24=>Orr, 26=>Mov, 28=>Bic,
                30=>Mvn, _=>Slow,
            };
        }
        _=>{}
    }
}

#[inline]
fn arithmetic_flags(flags:u32, value:u32, carry:bool, overflow:bool)->u32 {
    (flags&0x0fff_ffff)|(value&0x8000_0000)|(((value==0)as u32)<<30)
        |((carry as u32)<<29)|((overflow as u32)<<28)
}

pub(super) fn run(m:&mut Machine,limit:u32,loops:bool) -> Option<u32> {
    if m.ram.big_endian {run_mode::<true>(m,limit,loops)}
    else {run_mode::<false>(m,limit,loops)}
}

#[inline(never)]
fn run_mode<const BE:bool>(m:&mut Machine,limit:u32,loops:bool) -> Option<u32> {
    use Op::*;
    let cpu=&mut m.cpu;
    let ram=&mut m.ram;
    let mut pc=cpu.reg_get(Mode::User,reg::PC);
    let mut flags=cpu.reg_get(Mode::User,reg::CPSR);
    if pc&3!=0 || flags&0x3f!=0x10 || ram.fault.is_some() {return None;}
    let mut regs:[u32;16]=std::array::from_fn(|r|cpu.reg_get(Mode::User,r as u8));
    let mut steps=m.steps;
    let mut last=pc;
    let mut hot=None;
    CACHE.with_borrow_mut(|cache| {
        while steps<limit {
            // PC stays aligned across all fast-path branches. Out-of-range
            // and partial final words are handled by the normal decoder.
            let pos=(pc.wrapping_sub(BASE)>>2) as usize;
            let Some(&bytes)=ram.bytes.as_chunks::<4>().0.get(pos) else {break;};
            let word=if BE{u32::from_be_bytes(bytes)}else{u32::from_le_bytes(bytes)};
            let d=&mut cache[pos&(SLOTS-1)];
            if d.word!=word {decode(word,d);}
            let mut next=pc+4;
            if (d.skip>>(flags>>28))&1==0 {
                let rhs=match d.source {
                    Source::Imm=>d.imm,
                    Source::Shift=>regs[(d.rm&15)as usize]<<(d.imm&31),
                    Source::NegativeShift=>(regs[(d.rm&15)as usize]<<(d.imm&31)).wrapping_neg(),
                    Source::Lsl|Source::Lsr=>{
                        let n=regs[(d.rm&15)as usize];
                        let shift=regs[(d.rs&15)as usize]&255;
                        if shift>=32 {0} else if matches!(d.source,Source::Lsl) {n<<shift} else {n>>shift}
                    }
                };
                let lhs=regs[(d.rn&15)as usize];
                let rd=(d.rd&15)as usize;
                match d.op {
                    Slow=>break,
                    B=>{
                        next=pc.wrapping_add(rhs);
                        if loops && word>>28!=14 && (4..=252).contains(&pc.wrapping_sub(next))
                            && next>=BASE && limit-steps>64 && m.loops.hot(pc) {
                            hot=Some(pc);
                        }
                    }
                    Bl=>{regs[reg::LR as usize]=next; next=pc.wrapping_add(rhs);}
                    Bx=>{next=regs[(d.rm&15)as usize]; if next&3!=0{break;}}
                    Ldr|Str=>{
                        let addr=lhs.wrapping_add(rhs);
                        if addr&3!=0 {break;}
                        let p=(addr.wrapping_sub(BASE)>>2) as usize;
                        let Some(bytes)=ram.bytes.as_chunks_mut::<4>().0.get_mut(p) else {break;};
                        if d.op==Ldr {
                            let raw=u32::from_le_bytes(*bytes);
                            regs[rd]=if BE {raw.swap_bytes()} else {raw};
                        }else{
                            let v=regs[rd];
                            *bytes=if BE {v.to_be_bytes()} else {v.to_le_bytes()};
                            if ram.watch_end!=0 {ram.written(addr,4);}
                        }
                    }
                    And=>regs[rd]=lhs&rhs,
                    Eor=>regs[rd]=lhs^rhs,
                    Sub=>regs[rd]=lhs.wrapping_sub(rhs),
                    Rsb=>regs[rd]=rhs.wrapping_sub(lhs),
                    Add=>regs[rd]=lhs.wrapping_add(rhs),
                    Adds=>{
                        let v=lhs.wrapping_add(rhs);
                        flags=arithmetic_flags(flags,v,v<lhs,((lhs^v)&!(lhs^rhs))>>31!=0);
                        regs[rd]=v;
                    }
                    Subs|Rsbs|Cmp=>{
                        let (a,b)=if d.op==Rsbs {(rhs,lhs)} else {(lhs,rhs)};
                        let v=a.wrapping_sub(b);
                        flags=arithmetic_flags(flags,v,a>=b,((a^v)&(a^b))>>31!=0);
                        if d.op!=Cmp {regs[rd]=v;}
                    }
                    Orr=>regs[rd]=lhs|rhs,
                    Mov=>regs[rd]=rhs,
                    Bic=>regs[rd]=lhs&!rhs,
                    Mvn=>regs[rd]=!rhs,
                }
            }
            last=pc;
            pc=next;
            steps+=1;
            if hot.is_some(){break;}
        }
    });
    if steps!=m.steps {
        for r in 0..15 {cpu.reg_set(Mode::User,r,regs[r as usize]);}
        cpu.reg_set(Mode::User,reg::PC,pc);
        cpu.reg_set(Mode::User,reg::CPSR,flags);
        m.steps=steps;
        m.last_pc=last;
    }
    hot
}
