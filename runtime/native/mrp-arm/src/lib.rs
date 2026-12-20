#![allow(static_mut_refs)]
// SPDX-License-Identifier: MIT
// Bounded application CPU adapter. No phone firmware or Mythroad implementation.
use armv4t_emu::{reg, Cpu, Memory, Mode};
const BASE:u32=0x0100_0000;
const TRAPS:u32=0xf000_0000;
const RETURN:u32=0xf010_0000;
struct Literal { start:u32, bytes:Box<[u8]> }
struct Ram { big_endian:bool, bytes:Vec<u8>, literals:Vec<Literal>, fault:Option<u32>, watch_start:u32, watch_end:u32, dirty:Vec<u8> }
impl Ram {
    // One dirty byte per RGB565 pixel; record even writes of an identical value.
    // The browser must discard retained text when guest code overwrites its area.
    fn written(&mut self,addr:u32,len:u32) {
        let begin=addr.max(self.watch_start);
        let end=addr.saturating_add(len).min(self.watch_end);
        if begin<end {
            let first=((begin-self.watch_start)/2) as usize;
            let last=((end-self.watch_start+1)/2) as usize;
            self.dirty[first..last].fill(1);
        }
    }
    fn range(&mut self,addr:u32,len:usize)->Option<usize> {
        if let Some(offset)=addr.checked_sub(BASE) {
            let p=offset as usize;
            if p<=self.bytes.len() && len<=self.bytes.len()-p {return Some(p);}
        }
        if self.fault.is_none(){self.fault=Some(addr);} None
    }
    // Old CMAP linkers may leave absolute references to string literals.
    // These small regions are readable only as data, never as RAM or code.
    fn read<const N:usize>(&mut self,addr:u32)->[u8;N] {
        if addr<BASE {
            for entry in &self.literals {
                if let Some(offset)=addr.checked_sub(entry.start) {
                    let p=offset as usize;
                    if let Some(bytes)=entry.bytes.get(p..p+N) {
                        return bytes.try_into().unwrap();
                    }
                }
            }
        }
        self.range(addr,N).map_or([0;N],|p|self.bytes[p..p+N].try_into().unwrap())
    }
}
impl Memory for Ram {
    fn r8(&mut self,a:u32)->u8 {self.read::<1>(a)[0]}
    fn r16(&mut self,a:u32)->u16 {let b=self.read(a);if self.big_endian {u16::from_be_bytes(b)} else {u16::from_le_bytes(b)}}
    fn r32(&mut self,a:u32)->u32 {let b=self.read(a);if self.big_endian {u32::from_be_bytes(b)} else {u32::from_le_bytes(b)}}
    fn w8(&mut self,a:u32,v:u8){if let Some(p)=self.range(a,1){self.bytes[p]=v;self.written(a,1);}}
    fn w16(&mut self,a:u32,v:u16){if let Some(p)=self.range(a,2){self.bytes[p..p+2].copy_from_slice(&(if self.big_endian {v.to_be_bytes()} else {v.to_le_bytes()}));self.written(a,2);}}
    fn w32(&mut self,a:u32,v:u32){if let Some(p)=self.range(a,4){self.bytes[p..p+4].copy_from_slice(&(if self.big_endian {v.to_be_bytes()} else {v.to_le_bytes()}));self.written(a,4);}}
}

// Some deployed MRP SDKs emit ARMv5 interworking and arithmetic instructions.
// Implement those encodings here; other instructions use the ARMv4T crate.
fn condition(cond:u32,flags:u32)->bool {
    let n=flags>>31!=0;let z=flags&(1<<30)!=0;let c=flags&(1<<29)!=0;let v=flags&(1<<28)!=0;
    match cond{0=>z,1=>!z,2=>c,3=>!c,4=>n,5=>!n,6=>v,7=>!v,8=>c&&!z,9=>!c||z,10=>n==v,11=>n!=v,12=>!z&&n==v,13=>z||n!=v,14=>true,_=>false}
}

struct Machine {cpu:Cpu,ram:Ram,last_pc:u32,steps:u32}
static mut MACHINE:Option<Machine>=None;
#[no_mangle] pub unsafe extern "C" fn mrp_big_endian(enabled:u32) {
    MACHINE.as_mut().unwrap().ram.big_endian=enabled!=0;
}
// Each Worker owns one instance, with no shared memory or reentry.
#[no_mangle] pub unsafe extern "C" fn mrp_init(size:u32)->u32 {
    if !(1024*1024..=32*1024*1024).contains(&size){return 0;}
    let mut cpu=Cpu::new();cpu.reg_set(Mode::User,reg::CPSR,0x10);
    MACHINE=Some(Machine{cpu,ram:Ram{big_endian:false,bytes:vec![0;size as usize],literals:Vec::new(),fault:None,watch_start:0,watch_end:0,dirty:Vec::new()},last_pc:0,steps:0});
    MACHINE.as_mut().unwrap().ram.bytes.as_mut_ptr() as u32
}
#[no_mangle] pub unsafe extern "C" fn mrp_map_literal(start:u32,len:u32)->u32 {
    let ram=&mut MACHINE.as_mut().unwrap().ram;
    if !(4..=128).contains(&len)||start&3!=0||len&3!=0||
       start<0x80000||start>0x480000-len||ram.literals.len()>=32{return 0;}
    if ram.literals.iter().any(|x|x.start<start+len&&start<x.start+x.bytes.len() as u32){return 0;}
    let mut bytes=vec![0;len as usize].into_boxed_slice();
    let ptr=bytes.as_mut_ptr() as u32;
    ram.literals.push(Literal{start,bytes});
    ptr
}
#[no_mangle] pub unsafe extern "C" fn mrp_watch_writes(address:u32,length:u32)->u32 {
    let ram=&mut MACHINE.as_mut().unwrap().ram;
    if length==0||length>640*640*2||address&1!=0||length&1!=0||ram.range(address,length as usize).is_none(){return 0;}
    ram.watch_start=address;ram.watch_end=address+length;ram.dirty=vec![0;(length/2) as usize];
    ram.dirty.as_mut_ptr() as u32
}
#[no_mangle] pub unsafe extern "C" fn mrp_reg_get(index:u32)->u32 {
    if index>16{return 0;}MACHINE.as_ref().unwrap().cpu.reg_get(Mode::User,index as u8)
}
#[no_mangle] pub unsafe extern "C" fn mrp_reg_set(index:u32,value:u32){
    if index<=16{MACHINE.as_mut().unwrap().cpu.reg_set(Mode::User,index as u8,value);}
}
// 0: budget, 1: host call, 2: returned, 3: memory fault, 4: undefined, 5: privileged mode.
#[no_mangle] pub unsafe extern "C" fn mrp_run(budget:u32)->u32 {
    let m=MACHINE.as_mut().unwrap();m.steps=0;
    for _ in 0..budget.min(1_000_000){
        let pc=m.cpu.reg_get(Mode::User,reg::PC);m.last_pc=pc;
        if pc==RETURN{return 2;}
        if (TRAPS..TRAPS+0x10000).contains(&pc)&&pc&3==0{return 1;}
        if pc<BASE {m.ram.fault=Some(pc);return 3;}
        if m.cpu.mode()!=Mode::User{return 5;}
        m.steps+=1;
        let mut loaded_pc=None;let mut arm_load_pc=false;
        if !m.cpu.thumb_mode(){
            let word=m.ram.r32(pc);
            if m.ram.fault.is_some(){return 3;}
            let flags=m.cpu.reg_get(Mode::User,reg::CPSR);
            // ARMv5 CLZ Rd, Rm. Soft-float conversion uses this to normalize
            // integer operands. The ARMv4T decoder treats it as a data operation.
            if word&0x0fff_0ff0==0x016f_0f10 && word>>28!=15 {
                if condition(word>>28,flags) {
                    let rd=((word>>12)&15) as u8;
                    let rm=(word&15) as u8;
                    if rd==reg::PC || rm==reg::PC {return 4;}
                    let count=m.cpu.reg_get(Mode::User,rm).leading_zeros();
                    m.cpu.reg_set(Mode::User,rd,count);
                }
                m.cpu.reg_set(Mode::User,reg::PC,pc.wrapping_add(4));
                continue;
            }
            // ARMv5 load-to-PC interworking (LDR word / LDM without SPSR restore).
            arm_load_pc=condition(word>>28,flags)&&((word&0x0c50_f000==0x0410_f000)||(word&0x0e50_8000==0x0810_8000));
            // ARM BLX immediate: sign-extended imm24:H:0, relative to PC + 8.
            if word&0xfe00_0000==0xfa00_0000 {
                let offset=(((word&0x00ff_ffff)<<8) as i32>>6) as u32;
                let target=pc.wrapping_add(8).wrapping_add(offset).wrapping_add((word>>23)&2);
                let flags=m.cpu.reg_get(Mode::User,reg::CPSR);
                m.cpu.reg_set(Mode::User,reg::LR,pc.wrapping_add(4));
                m.cpu.reg_set(Mode::User,reg::CPSR,flags|32);
                m.cpu.reg_set(Mode::User,reg::PC,target&!1);
                continue;
            }
            if word&0x0fff_fff0==0x012f_ff30 {
                let flags=m.cpu.reg_get(Mode::User,reg::CPSR);
                if condition(word>>28,flags){
                    let target=m.cpu.reg_get(Mode::User,(word&15) as u8);
                    m.cpu.reg_set(Mode::User,reg::LR,pc.wrapping_add(4));
                    m.cpu.reg_set(Mode::User,reg::CPSR,(flags&!32)|((target&1)<<5));
                    m.cpu.reg_set(Mode::User,reg::PC,target&if target&1!=0{!1}else{!3});
                }else{m.cpu.reg_set(Mode::User,reg::PC,pc.wrapping_add(4));}
                continue;
            }
        }else{
            let half=m.ram.r16(pc);
            if m.ram.fault.is_some(){return 3;}
            // Thumb high-register ADD to PC reads the architectural PC + 4.
            // armv4t_emu 0.1.3 uses its already advanced PC + 2 as destination,
            // which lands SDK switch dispatches one halfword before their case.
            if half&0xff87==0x4487 {
                let source=((half>>3)&15) as u8;
                let value=if source==reg::PC {pc.wrapping_add(4)} else {m.cpu.reg_get(Mode::User,source)};
                m.cpu.reg_set(Mode::User,reg::PC,pc.wrapping_add(4).wrapping_add(value)&!1);
                continue;
            }
            if half&0xff00==0xbd00 {
                let addr=m.cpu.reg_get(Mode::User,reg::SP).wrapping_add((half&255).count_ones()*4);
                loaded_pc=Some(m.ram.r32(addr));
                if m.ram.fault.is_some(){return 3;}
            }
            if half&0xff87==0x4780 {
                let target=m.cpu.reg_get(Mode::User,((half>>3)&15) as u8);
                let flags=m.cpu.reg_get(Mode::User,reg::CPSR);
                m.cpu.reg_set(Mode::User,reg::LR,pc.wrapping_add(2)|1);
                m.cpu.reg_set(Mode::User,reg::CPSR,(flags&!32)|((target&1)<<5));
                m.cpu.reg_set(Mode::User,reg::PC,target&if target&1!=0{!1}else{!3});
                continue;
            }
            // Second half of Thumb BLX immediate; the first half prepares LR.
            if half&0xf800==0xe800 {
                let target=m.cpu.reg_get(Mode::User,reg::LR).wrapping_add(((half&0x7ff) as u32)<<1);
                let flags=m.cpu.reg_get(Mode::User,reg::CPSR);
                m.cpu.reg_set(Mode::User,reg::LR,pc.wrapping_add(2)|1);
                m.cpu.reg_set(Mode::User,reg::CPSR,flags&!32);
                m.cpu.reg_set(Mode::User,reg::PC,target&!3);
                continue;
            }
        }
        let ok=m.cpu.step(&mut m.ram);
        if m.ram.fault.is_some(){return 3;}
        if !ok{return 4;}
        if arm_load_pc{loaded_pc=Some(m.cpu.reg_get(Mode::User,reg::PC));}
        if let Some(target)=loaded_pc {
            let flags=m.cpu.reg_get(Mode::User,reg::CPSR);
            m.cpu.reg_set(Mode::User,reg::CPSR,(flags&!32)|((target&1)<<5));
            m.cpu.reg_set(Mode::User,reg::PC,target&if target&1!=0{!1}else{!3});
        }
    }0
}
#[no_mangle] pub unsafe extern "C" fn mrp_fault()->u32{MACHINE.as_ref().unwrap().ram.fault.unwrap_or(0)}
#[no_mangle] pub unsafe extern "C" fn mrp_pc()->u32{MACHINE.as_ref().unwrap().last_pc}

#[no_mangle] pub unsafe extern "C" fn mrp_steps()->u32{MACHINE.as_ref().unwrap().steps}
