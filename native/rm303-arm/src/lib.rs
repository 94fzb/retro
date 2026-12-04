// SPDX-License-Identifier: MIT
use armv4t_emu::{reg, Cpu, Exception, Memory};
use std::cell::{Cell, OnceCell, RefCell, UnsafeCell};
mod instruction_block;

#[link(wasm_import_module = "board")]
extern "C" {
    fn read(address: u32, width: u32, privileged: bool) -> u32;
    fn write(address: u32, width: u32, value: u32, privileged: bool);
    fn fetch(address: u32, width: u32, privileged: bool, cacheable_run: bool) -> u32;
    fn wait_for_interrupt();
    fn configure_mmu(control: u32, table: u32, domains: u32);
}

struct Bus { instruction: u32, last_read: Option<u32>, privileged: bool, cacheable: bool }
impl Bus {
    #[inline]
    fn load(&self, address: u32, width: u32) -> u32 {
        if self.cacheable {
            if let Some(value) = cached_access(address, width, self.privileged, None) { return value; }
        }
        unsafe { read(address, width, self.privileged) }
    }
    #[inline]
    fn store(&self, address: u32, width: u32, value: u32) {
        if self.cacheable && cached_access(address, width, self.privileged, Some(value)).is_some() { return; }
        unsafe { write(address, width, value, self.privileged); }
    }
}
impl Memory for Bus {
    fn r8(&mut self, a: u32) -> u8 { self.load(a, 1) as u8 }
    fn r16(&mut self, a: u32) -> u16 { self.load(a, 2) as u16 }
    fn r32(&mut self, a: u32) -> u32 {
        let word = self.load(a, 4);
        self.last_read = Some(word);
        word
    }
    fn w8(&mut self, a: u32, v: u8) { self.store(a, 1, v.into()); }
    fn w16(&mut self, a: u32, v: u16) { self.store(a, 2, v.into()); }
    fn w32(&mut self, a: u32, v: u32) { self.store(a, 4, v); }
    fn x16(&mut self, _: u32) -> u16 { self.instruction as u16 }
    fn x32(&mut self, _: u32) -> u32 { self.instruction }
}

// Each browser instance has its own CPU. Preserve the registers immediately
// before a faulting instruction, including when a bus import stops execution.
thread_local! {
    static CPU: RefCell<Cpu> = RefCell::new(Cpu::new());
    static LOOP_START: Cell<Cpu> = Cell::new(Cpu::new());
    static CONTROL: Cell<u32> = const { Cell::new(0x78) };
    static TTBR: Cell<u32> = const { Cell::new(0) };
    static SHARED_DOMAINS: Cell<bool> = const { Cell::new(false) };
    static DACR: Cell<u32> = const { Cell::new(0) };
    static TLB_LOCKDOWN: Cell<u32> = const { Cell::new(0) };
    static CONTEXT_ID: Cell<u32> = const { Cell::new(0) };
    static YIELD_RUN: Cell<bool> = const { Cell::new(false) };
    static IRQ_LINE: Cell<bool> = const { Cell::new(false) };
    static IRQ_ENTRIES: Cell<u32> = const { Cell::new(0) };
}

fn condition_passed(flags: u32, cond: u32) -> bool {
    let n = flags >> 31 != 0;
    let z = flags & (1 << 30) != 0;
    let c = flags & (1 << 29) != 0;
    let v = flags & (1 << 28) != 0;
    if cond == 15 { return false; }
    (match cond >> 1 {
        0 => z, 1 => c, 2 => n, 3 => v, 4 => c && !z, 5 => n == v,
        6 => !z && n == v, _ => true,
    }) ^ (cond & 1 != 0)
}

// ARMv5TE signed multiply instructions select the top or bottom half of a
// register. Only the 32-bit accumulating forms can set the sticky Q flag.
fn signed_multiply(cpu: &mut Cpu, word: u32) -> bool {
    let mode = cpu.mode();
    let flags = cpu.reg_get(mode, reg::CPSR);
    let pc = cpu.reg_get(mode, reg::PC);
    if word >> 28 == 15 { return false; }
    if condition_passed(flags, word >> 28) {
        let dest = ((word >> 16) & 15) as u8;
        let acc = ((word >> 12) & 15) as u8;
        let rs = ((word >> 8) & 15) as u8;
        let rm = (word & 15) as u8;
        if [dest, acc, rs, rm].contains(&reg::PC) { return false; }
        let kind = (word >> 21) & 3;
        let x = word & (1 << 5) != 0;
        let y = word & (1 << 6) != 0;
        let half = |value: u32, top: bool| (if top { value >> 16 } else { value }) as i16 as i32;
        let a = cpu.reg_get(mode, rm);
        let b = half(cpu.reg_get(mode, rs), y);
        let product = if kind == 1 { ((a as i32 as i64 * b as i64) >> 16) as i32 }
                      else { half(a, x) * b };
        if kind == 2 { // SMLALxy
            if dest == acc { return false; }
            let pair = ((cpu.reg_get(mode, dest) as u64) << 32) | cpu.reg_get(mode, acc) as u64;
            let sum = pair.wrapping_add(product as u64);
            cpu.reg_set(mode, acc, sum as u32);
            cpu.reg_set(mode, dest, (sum >> 32) as u32);
        } else if kind == 0 || (kind == 1 && !x) { // SMLAxy or SMLAWy
            let (sum, overflow) = product.overflowing_add(cpu.reg_get(mode, acc) as i32);
            cpu.reg_set(mode, dest, sum as u32);
            if overflow { cpu.reg_set(mode, reg::CPSR, flags | (1 << 27)); }
        } else { // SMULxy or SMULWy
            if acc != 0 { return false; }
            cpu.reg_set(mode, dest, product as u32);
        }
    }
    cpu.reg_set(mode, reg::PC, pc.wrapping_add(4));
    true
}

// Addressing mode 3. In ARMv5TE the L=0 encodings with S=1 transfer
// a pair of words. The ARMv4 decoder treats both as halfword stores.
fn doubleword(cpu: &mut Cpu, word: u32, privileged: bool) -> bool {
    let mode = cpu.mode();
    let pc = cpu.reg_get(mode, reg::PC);
    if word >> 28 == 15 { return false; }
    if condition_passed(cpu.reg_get(mode, reg::CPSR), word >> 28) {
        let rd = ((word >> 12) & 15) as u8;
        let rn = ((word >> 16) & 15) as u8;
        let pre = word & (1 << 24) != 0;
        let writeback = !pre || word & (1 << 21) != 0;
        if rd & 1 != 0 || rd >= 14 || (writeback && (rn == reg::PC || rn == rd || rn == rd + 1)) {
            return false;
        }
        let base = if rn == reg::PC { pc.wrapping_add(8) } else { cpu.reg_get(mode, rn) };
        let offset = if word & (1 << 22) != 0 {
            ((word >> 4) & 0xf0) | (word & 15)
        } else {
            let rm = (word & 15) as u8;
            if rm == reg::PC || word & 0xf00 != 0 { return false; }
            cpu.reg_get(mode, rm)
        };
        let adjusted = if word & (1 << 23) != 0 { base.wrapping_add(offset) } else { base.wrapping_sub(offset) };
        let addr = if pre { adjusted } else { base };
        if addr & 3 != 0 { return false; }
        let second = addr.wrapping_add(4);
        if word & 32 == 0 {
            let low = unsafe { read(addr, 4, privileged) };
            let high = unsafe { read(second, 4, privileged) };
            cpu.reg_set(mode, rd, low);
            cpu.reg_set(mode, rd + 1, high);
        } else {
            unsafe {
                write(addr, 4, cpu.reg_get(mode, rd), privileged);
                write(second, 4, cpu.reg_get(mode, rd + 1), privileged);
            }
        }
        if writeback { cpu.reg_set(mode, rn, adjusted); }
    }
    cpu.reg_set(mode, reg::PC, pc.wrapping_add(4));
    true
}

#[inline]
fn coherent_maintenance(op: u32) -> bool {
    matches!(op, 0x0e08_0f17 | 0x0e08_0f37 | 0x0e08_0f35 | 0x0e08_0f36 |
        0x0e07_0f9a | 0x0e07_0f3a | 0x0e07_0f3e | 0x0e07_0f15 | 0x0e07_0f35 |
        0x0e07_0f3d | 0x0e07_0f36)
}

// Software memory is coherent. A test-and-clean finds no dirty cache lines.
fn coprocessor(cpu: &mut Cpu, word: u32) -> bool {
    let mode = cpu.mode();
    let flags = cpu.reg_get(mode, reg::CPSR);
    if word >> 28 == 15 { return false; }
    if condition_passed(flags, word >> 28) {
        if mode == armv4t_emu::Mode::User { return false; }
        let rd = ((word >> 12) & 15) as u8;
        match word & 0x0fff_0fff {
            // CP14 Jazelle ID. A trivial Jazelle implementation reports
            // zero and leaves bytecode execution to the software runtime.
            0x0ef0_0e10 if rd != reg::PC => cpu.reg_set(mode, rd, 0),
            // The accelerated bytecode engine is absent. Its configuration
            // and opcode table writes have no effect in the trivial model.
            0x0ee0_0e10 | 0x0ee2_0e10 | 0x0ee3_0e10 | 0x0ee4_0e10 if rd != reg::PC => {}
            0x0e17_0f7a | 0x0e17_0f7e if rd == reg::PC => {
                cpu.reg_set(mode, reg::CPSR, (flags & 0x0fff_ffff) | (1 << 30));
            }
            op if coherent_maintenance(op) => {}
            0x0e07_0f90 => unsafe { wait_for_interrupt(); }
            0x0e11_0f10 if rd != reg::PC => cpu.reg_set(mode, rd, CONTROL.get()),
            0x0e01_0f10 if rd != reg::PC => {
                let value = cpu.reg_get(mode, rd);
                if value & 0x80 != 0 { return false; }
                CONTROL.set(value);
                unsafe { configure_mmu(value, TTBR.get(), DACR.get()); }
            }
            0x0e12_0f10 if rd != reg::PC => cpu.reg_set(mode, rd, TTBR.get()),
            0x0e13_0f10 if rd != reg::PC => cpu.reg_set(mode, rd, DACR.get()),
            0x0e1a_0f10 if rd != reg::PC => cpu.reg_set(mode, rd, TLB_LOCKDOWN.get()),
            0x0e0a_0f10 if rd != reg::PC => TLB_LOCKDOWN.set(cpu.reg_get(mode, rd)),
            // The reset address space uses FCSE PID 0. A nonzero PID would
            // require moving low virtual addresses before the table walk.
            0x0e1d_0f10 if rd != reg::PC => cpu.reg_set(mode, rd, 0),
            0x0e0d_0f10 if rd != reg::PC && cpu.reg_get(mode, rd) == 0 => {}
            0x0e1d_0f30 if rd != reg::PC => cpu.reg_set(mode, rd, CONTEXT_ID.get()),
            0x0e0d_0f30 if rd != reg::PC => CONTEXT_ID.set(cpu.reg_get(mode, rd)),
            0x0e02_0f10 | 0x0e03_0f10 if rd != reg::PC => {
                let value = cpu.reg_get(mode, rd);
                if word & (1 << 16) != 0 { DACR.set(value); } else { TTBR.set(value); }
                unsafe { configure_mmu(CONTROL.get(), TTBR.get(), DACR.get()); }
            }
            _ => return false,
        }
    }
    cpu.reg_set(mode, reg::PC, cpu.reg_get(mode, reg::PC).wrapping_add(4));
    true
}

#[no_mangle]
pub extern "C" fn start(entry: u32, r0: u32, r1: u32, r2: u32, r3: u32) {
    let mut cpu = Cpu::new();
    for (index, value) in [r0, r1, r2, r3].into_iter().enumerate() {
        cpu.reg_set(cpu.mode(), index as u8, value);
    }
    cpu.reg_set(cpu.mode(), reg::PC, entry);
    CPU.set(cpu);
    CONTROL.set(0x78);
    TTBR.set(0);
    DACR.set(0);
    TLB_LOCKDOWN.set(0);
    CONTEXT_ID.set(0);
    IRQ_ENTRIES.set(0);
    unsafe { configure_mmu(0x78, 0, 0); }
}

// Let a peripheral gate the clock after the current instruction commits.
// Returning normally also restores the Wasm stack on every idle transition.
#[no_mangle]
pub extern "C" fn yield_run() { YIELD_RUN.set(true); }

#[no_mangle]
pub extern "C" fn set_irq_line(asserted: bool) { IRQ_LINE.set(asserted); }

#[no_mangle]
pub extern "C" fn irq_entries() -> u32 { IRQ_ENTRIES.get() }

#[no_mangle]
pub extern "C" fn remember_cpu() { LOOP_START.set(CPU.with_borrow(|cpu| *cpu)); }

#[no_mangle]
pub extern "C" fn cpu_repeated() -> bool { CPU.with_borrow(|cpu| *cpu) == LOOP_START.get() }

// Called after observing an unconditional SUBS Rn,Rn,#1 / BHS or BNE
// loop. Leave the zero, negative and overflow transitions to the decoder.
#[no_mangle]
pub extern "C" fn repeat_subs(rd: u32, iterations: u32) -> u32 {
    if rd >= 15 { return 0; }
    let mut cpu = CPU.with_borrow(|cpu| *cpu);
    let mode = cpu.mode();
    let value = cpu.reg_get(mode, rd as u8);
    if value == 0 || value > 0x7fff_fffe { return 0; }
    let count = iterations.min(value - 1);
    cpu.reg_set(mode, rd as u8, value - count);
    CPU.set(cpu);
    count
}

#[no_mangle]
pub extern "C" fn register(index: u32) -> u32 {
    CPU.with_borrow(|cpu| cpu.reg_get(cpu.mode(), index as u8))
}

// Invoke a driver callback on a diagnostic machine after board initialization.
// Keep the active stack, CPU mode and MMU mappings established by the firmware.
#[no_mangle]
pub extern "C" fn call_thumb(entry: u32, argument: u32, return_address: u32) {
    let mut cpu = CPU.with_borrow(|cpu| *cpu);
    let mode = cpu.mode();
    let flags = cpu.reg_get(mode, reg::CPSR);
    cpu.reg_set(mode, 0, argument);
    cpu.reg_set(mode, reg::LR, return_address);
    cpu.reg_set(mode, reg::CPSR, flags | 0x20);
    cpu.reg_set(mode, reg::PC, entry & !1);
    CPU.set(cpu);
}

// Complete a board ROM service using the caller's interworking return address.
#[no_mangle]
pub extern "C" fn return_from_service(result: u32) {
    let mut cpu = CPU.with_borrow(|cpu| *cpu);
    let mode = cpu.mode();
    let target = cpu.reg_get(mode, reg::LR);
    let flags = cpu.reg_get(mode, reg::CPSR);
    cpu.reg_set(mode, 0, result);
    cpu.reg_set(mode, reg::CPSR, (flags & !32) | ((target & 1) << 5));
    cpu.reg_set(mode, reg::PC, target & if target & 1 == 0 { !3 } else { !1 });
    CPU.set(cpu);
}

// These Thumb encodings only change registers. The decoder cannot access
// the board or reject them, so no pre-instruction rollback copy is needed.
fn thumb_register_only(word: u32) -> bool {
    matches!(word, 0x0000..=0x43ff | 0xa000..=0xafff | 0xb000..=0xb0ff |
                   0xd000..=0xddff | 0xe000..=0xe7ff | 0xf000..=0xffff)
}

// Ordinary ARM data processing and branches touch no board state. Exclude
// the miscellaneous encodings sharing the TST/TEQ/CMP/CMN opcode space.
fn arm_register_only(word: u32) -> bool {
    if word >> 28 == 15 { return false; }
    if (word >> 25) & 7 == 5 { return true; }
    if (word >> 26) & 3 != 0 || (word >> 12) & 15 == 15 { return false; }
    if word & (1 << 25) == 0 && word & (1 << 4) != 0 { return false; }
    let op = (word >> 21) & 15;
    !(8..=11).contains(&op) || word & (1 << 20) != 0
}

#[inline]
fn step(cpu: &mut Cpu, pc: u32, thumb: bool, privileged: bool, word: u32, cacheable: bool) -> bool {
    if thumb && word & 0xff87 == 0x4780
        || !thumb && word & 0x0fff_fff0 == 0x012f_ff30 {
        let mode = cpu.mode();
        let flags = cpu.reg_get(mode, reg::CPSR);
        if thumb || condition_passed(flags, word >> 28) {
            let rm = if thumb { (word >> 3) & 15 } else { word & 15 };
            if rm == 15 { return false; }
            let target = cpu.reg_get(mode, rm as u8);
            cpu.reg_set(mode, reg::LR, pc.wrapping_add(if thumb { 2 } else { 4 }) | u32::from(thumb));
            cpu.reg_set(mode, reg::CPSR, (flags & !32) | ((target & 1) << 5));
            cpu.reg_set(mode, reg::PC, target & if target & 1 == 0 { !3 } else { !1 });
        } else {
            cpu.reg_set(mode, reg::PC, pc.wrapping_add(4));
        }
        true
    } else if thumb && word & 0xff87 == 0x4487 {
        // Thumb ADD PC, Rm uses the executing instruction's PC + 4,
        // including at a halfword boundary. armv4t_emu uses PC + 2
        // for the destination operand, shifting switch targets back.
        let mode = cpu.mode();
        let rm = ((word >> 3) & 15) as u8;
        if rm == reg::PC { return false; }
        let target = pc.wrapping_add(4).wrapping_add(cpu.reg_get(mode, rm));
        cpu.reg_set(mode, reg::PC, target & !1);
        true
    } else if thumb && word & 0xf800 == 0xe800 {
        // Thumb BLX (immediate), second half. The first half prepared LR.
        let mode = cpu.mode();
        let target = cpu.reg_get(mode, reg::LR).wrapping_add((word & 0x7ff) << 1);
        cpu.reg_set(mode, reg::LR, pc.wrapping_add(2) | 1);
        cpu.reg_set(mode, reg::CPSR, cpu.reg_get(mode, reg::CPSR) & !32);
        cpu.reg_set(mode, reg::PC, target & !3);
        true
    } else if !thumb && word & 0xfe00_0000 == 0xfa00_0000 {
        let mode = cpu.mode();
        let displacement = (((word << 8) as i32) >> 6) as u32;
        let target = pc.wrapping_add(8).wrapping_add(displacement).wrapping_add((word >> 23) & 2);
        cpu.reg_set(mode, reg::LR, pc.wrapping_add(4));
        cpu.reg_set(mode, reg::CPSR, cpu.reg_get(mode, reg::CPSR) | 32);
        cpu.reg_set(mode, reg::PC, target);
        true
    } else if !thumb && word & 0x0f90_0090 == 0x0100_0080 {
        signed_multiply(cpu, word)
    } else if !thumb && word & 0x0e10_00d0 == 0x0000_00d0 {
        doubleword(cpu, word, privileged)
    } else if !thumb && word & 0x0fff_0ff0 == 0x016f_0f10 {
        let mode = cpu.mode();
        let rd = ((word >> 12) & 15) as u8;
        let rm = (word & 15) as u8;
        if rd == reg::PC || rm == reg::PC || word >> 28 == 15 { return false; }
        if condition_passed(cpu.reg_get(mode, reg::CPSR), word >> 28) {
            cpu.reg_set(mode, rd, cpu.reg_get(mode, rm).leading_zeros());
        }
        cpu.reg_set(mode, reg::PC, pc.wrapping_add(4));
        true
    } else if !thumb && word & 0x0f00_0010 == 0x0e00_0010 {
        coprocessor(cpu, word)
    } else {
        // With Jazelle disabled, BXJ Rm executes BX Rm and uses the
        // fallback address supplied by the guest, preserving LR.
        let instruction = if !thumb && word & 0x0fff_fff0 == 0x012f_ff20 && word >> 28 != 15 {
            (word & !0x30) | 0x10
        } else { word };
        let mut bus = Bus { instruction, last_read: None, privileged, cacheable };
        let load_pc = if thumb {
            word & 0xff00 == 0xbd00
        } else {
            word & 0x0c50_f000 == 0x0410_f000 || word & 0x0e50_8000 == 0x0810_8000
        };
        let exception_return = !thumb && word & 0x0e50_8000 == 0x0850_8000;
        let decoded = cpu.step(&mut bus);
        // The ARMv4 core dispatches SWI at the low vector. ARMv5 can
        // relocate that exception vector to the top of virtual memory.
        let is_swi = if thumb { word & 0xff00 == 0xdf00 } else { word & 0x0f00_0000 == 0x0f00_0000 };
        if decoded && is_swi && CONTROL.get() & 0x2000 != 0 &&
            cpu.mode() == armv4t_emu::Mode::Supervisor && cpu.reg_get(cpu.mode(), reg::PC) == 8 {
            cpu.reg_set(cpu.mode(), reg::PC, 0xffff0008);
        }
        if decoded && (load_pc || exception_return) {
            if let Some(target) = bus.last_read {
                let mode = cpu.mode();
                let flags = cpu.reg_get(mode, reg::CPSR);
                // LDM with S and PC restores the execution state from SPSR.
                // Regular loads into PC interwork using the loaded address.
                let thumb_target = if exception_return { flags & 32 != 0 } else { target & 1 != 0 };
                if !exception_return {
                    cpu.reg_set(mode, reg::CPSR, (flags & !32) | (u32::from(thumb_target) << 5));
                }
                cpu.reg_set(mode, reg::PC, target & if thumb_target { !1 } else { !3 });
            }
        }
        decoded
    }
}

// Single-register Thumb transfers have no writeback. An external access must
// finish before changing PC or Rd, including if the bus stops the instruction.
struct ThumbTransfer {
    address: u32, width: u32, rd: u8, load: bool, signed: bool,
}
impl ThumbTransfer {
    #[inline]
    fn decode(read: impl Fn(u8) -> u32, word: u32, pc: u32) -> Self {
        let literal = word < 0x5000;
        let stack = word >= 0x9000;
        let rd = if literal || stack { (word >> 8) & 7 } else { word & 7 } as u8;
        let reg = |index| read(index as u8);
        let rb = reg((word >> 3) & 7);
        let load_bit = word & 0x0800 != 0;
        let (base, offset, width, load, signed) = if literal {
            (pc.wrapping_add(4) & !3, (word & 255) * 4, 4, true, false)
        } else if stack {
            (read(reg::SP), (word & 255) * 4, 4, load_bit, false)
        } else if word < 0x6000 {
            let op = (word >> 9) & 7;
            let width = [4, 2, 1, 1, 4, 2, 1, 2][op as usize];
            (rb, reg((word >> 6) & 7), width, op >= 3, op == 3 || op == 7)
        } else {
            let width = if word >= 0x8000 { 2 } else if word & 0x1000 != 0 { 1 } else { 4 };
            (rb, ((word >> 6) & 31) * width, width, load_bit, false)
        };
        Self { address: base.wrapping_add(offset), width, rd, load, signed }
    }
    fn aligned(&self) -> u32 { self.address & !(self.width - 1) }
    fn mask(&self) -> u32 { u32::MAX >> ((4 - self.width) * 8) }
    fn value(&self, raw: u32) -> u32 {
        match (self.width, self.signed) {
            (4, _) => raw.rotate_right((self.address & 3) * 8),
            (1, true) => raw as i8 as u32,
            (2, true) => raw as i16 as u32,
            _ => raw & self.mask(),
        }
    }
}
fn thumb_transfer(slot: &RefCell<Cpu>, word: u32, pc: u32, bus: &Bus) {
    let (op, mode, source) = {
        let cpu = slot.borrow();
        let mode = cpu.mode();
        let op = ThumbTransfer::decode(|r| cpu.reg_get(mode, r), word, pc);
        let source = cpu.reg_get(mode, op.rd);
        (op, mode, source)
    };
    if op.load {
        let value = op.value(bus.load(op.aligned(), op.width));
        slot.borrow_mut().reg_set(mode, op.rd, value);
    } else { bus.store(op.aligned(), op.width, source & op.mask()); }
    slot.borrow_mut().reg_set(mode, reg::PC, pc.wrapping_add(2));
}
#[no_mangle]
pub extern "C" fn run(limit: u32) -> bool { run_cpu(limit, false) }

// Shared with machine.js. A 1 KiB page does not cross an ARMv5 permission
// boundary. The board only installs translations whose descriptors it watches.
const PAGE_SLOTS: usize = 256;
#[no_mangle]
pub extern "C" fn fetch_cache_slots() -> usize { PAGE_SLOTS }
#[repr(C)]
struct FetchCache {
    pending: u32,
    budget: u32,
    last_pc: u32,
    last_word: u32,
    last_width: u32,
    cursor: u32,
    trace: [u32; 32],
    tags: [u32; PAGE_SLOTS],
    words: [[u32; 256]; PAGE_SLOTS],
    ram_tags: [u32; PAGE_SLOTS * 2],
    ram_offsets: [u32; PAGE_SLOTS * 2],
    code_domains: [u32; PAGE_SLOTS],
    ram_domains: [u32; PAGE_SLOTS * 2],
    table_pages: [u8; 8192],
    ram_base: usize,
}
thread_local! {
    static FETCH_CACHE: UnsafeCell<FetchCache> = const { UnsafeCell::new(FetchCache {
        pending: 0, budget: 0, last_pc: 0, last_word: 0, last_width: 0, cursor: 0,
        trace: [0; 32], tags: [0; PAGE_SLOTS], words: [[0; 256]; PAGE_SLOTS],
        ram_tags: [0; PAGE_SLOTS * 2], ram_offsets: [0; PAGE_SLOTS * 2],
        code_domains: [0; PAGE_SLOTS], ram_domains: [0; PAGE_SLOTS * 2],
        table_pages: [0; 8192], ram_base: 0,
    }) };
}

#[no_mangle]
pub extern "C" fn fetch_cache_address() -> usize { FETCH_CACHE.with(|cache| cache.get() as usize) }

// The board's page walker and the fast CPU read the same access register.
#[no_mangle]
pub extern "C" fn domain_access_address() -> usize {
    SHARED_DOMAINS.set(true);
    DACR.with(|domains| domains.as_ptr() as usize)
}

#[inline]
fn domain_allows(mask: u32) -> bool { DACR.get() & mask == mask }

#[inline]
fn instruction_page(cache: &FetchCache, pc: u32, privileged: bool) -> Option<*const u32> {
    let page = pc >> 10;
    let slot = ((page ^ (page >> 7)) as usize) & (PAGE_SLOTS - 1);
    let tag = 1 + page * 2 + u32::from(privileged);
    if cache.tags[slot] == tag && domain_allows(cache.code_domains[slot]) { return Some(cache.words[slot].as_ptr()); }
    // The ROM service entry is intercepted by the board, even if the guest
    // maps a readable page there. RAM code is read live, including DMA writes.
    if page == (0xffff0808 >> 10) || cache.ram_tags[2 * slot] != tag || !domain_allows(cache.ram_domains[2 * slot]) { return None; }
    let offset = cache.ram_offsets[2 * slot] as usize;
    if offset > 32 * 1024 * 1024 - 1024 || cache.ram_base == 0 { return None; }
    Some((cache.ram_base + offset) as *const u32)
}

#[inline]
fn cached_fetch(pc: u32, thumb: bool, privileged: bool) -> Option<u32> {
    FETCH_CACHE.with(|cache| {
        // No import or host callback runs while this reference is live.
        let cache = unsafe { &mut *cache.get() };
        let width = if thumb { 2 } else { 4 };
        if cache.budget == 0 || pc & (width - 1) != 0 { return None; }
        let words = instruction_page(cache, pc, privileged)?;
        let packed = unsafe { words.add(((pc & 1023) >> 2) as usize).read() };
        let word = if thumb { (packed >> ((pc & 2) * 8)) & 0xffff } else { packed };
        cache.budget -= 1;
        cache.pending += 1;
        cache.trace[(cache.cursor & 31) as usize] = pc;
        cache.cursor = cache.cursor.wrapping_add(1);
        cache.last_pc = pc;
        cache.last_width = width;
        cache.last_word = word;
        Some(word)
    })
}

// The board and the CPU share one RAM allocation. The panel DMA, page table
// walker and firmware loads therefore observe one another's writes immediately.
thread_local! { static DRAM: OnceCell<Box<[Cell<u32>]>> = const { OnceCell::new() }; }
#[no_mangle]
pub extern "C" fn dram_address() -> usize {
    let base = DRAM.with(|ram| ram.get_or_init(|| vec![Cell::new(0); 8 * 1024 * 1024].into_boxed_slice()).as_ptr() as usize);
    FETCH_CACHE.with(|cache| unsafe { (*cache.get()).ram_base = base; });
    base
}

#[inline]
fn cached_access(address: u32, width: u32, privileged: bool, store: Option<u32>) -> Option<u32> {
    FETCH_CACHE.with(|cell| ordinary_access(unsafe { &*cell.get() }, address, width, privileged, store))
}

#[inline]
fn ordinary_access(cache: &FetchCache, address: u32, width: u32, privileged: bool, store: Option<u32>) -> Option<u32> {
    if address & (width - 1) != 0 { return None; }
    let page = address >> 10;
    let half = ((page ^ (page >> 7)) as usize) & (PAGE_SLOTS - 1);
    let slot = 2 * half + usize::from(store.is_some());
    let tag = 1 + page * 2 + u32::from(privileged);
    if cache.ram_tags[slot] != tag || !domain_allows(cache.ram_domains[slot]) {
        if store.is_some() || cache.tags[half] != tag || !domain_allows(cache.code_domains[half]) { return None; }
        let word = cache.words[half][((address >> 2) & 255) as usize];
        return Some((word >> ((address & 3) * 8)) & (u32::MAX >> ((4 - width) * 8)));
    }
    let offset = cache.ram_offsets[slot] as usize + (address & 1023) as usize;
    // The board only installs aligned, complete RAM pages.
    if offset >= 32 * 1024 * 1024 || cache.ram_base == 0 { return None; }
    let ptr = (cache.ram_base + offset) as *mut u8;
    if let Some(value) = store {
        if cache.table_pages[offset >> 12] != 0 { return None; }
        unsafe { match width {
            1 => ptr.write(value as u8), 2 => ptr.cast::<u16>().write(value as u16),
            _ => ptr.cast::<u32>().write(value),
        }}
        Some(0)
    } else {
        Some(unsafe { match width {
            1 => ptr.read() as u32, 2 => ptr.cast::<u16>().read() as u32,
            _ => ptr.cast::<u32>().read(),
        }})
    }
}

#[no_mangle]
pub extern "C" fn run_cached(limit: u32) -> bool { run_cpu(limit, true) }

fn run_cpu(limit: u32, cacheable: bool) -> bool {
    CPU.with(|slot| {
        let mut remaining = limit;
        YIELD_RUN.set(false);
        while remaining > 0 && !YIELD_RUN.get() {
            if cacheable && remaining > 1 {
                let used = instruction_block::run(&mut slot.borrow_mut(), remaining);
                remaining -= used;
                if remaining == 0 { break; }
            }
            remaining -= 1;
            if IRQ_LINE.get() {
                // No board import runs while this mutable borrow is live.
                let mut cpu = slot.borrow_mut();
                if cpu.irq_enable() {
                    let flags = cpu.reg_get(cpu.mode(), reg::CPSR);
                    cpu.exception(Exception::Interrupt);
                    let mode = cpu.mode();
                    cpu.reg_set(mode, reg::CPSR, (flags & !0xbf) | 0x92);
                    if CONTROL.get() & 0x2000 != 0 { cpu.reg_set(mode, reg::PC, 0xffff0018); }
                    IRQ_ENTRIES.set(IRQ_ENTRIES.get().wrapping_add(1));
                }
            }
            let (pc, thumb, privileged) = {
                let cpu = slot.borrow();
                let mode = cpu.mode();
                (cpu.reg_get(mode, reg::PC), cpu.thumb_mode(), mode != armv4t_emu::Mode::User)
            };
            let read_board = || unsafe { fetch(pc, if thumb { 2 } else { 4 }, privileged, cacheable) };
            let word = if cacheable { cached_fetch(pc, thumb, privileged).unwrap_or_else(read_board) }
                       else { read_board() };
            if cacheable && thumb && (0x4800..0xa000).contains(&word) {
                let bus = Bus { instruction: word, last_read: None, privileged, cacheable };
                thumb_transfer(slot, word, pc, &bus);
            } else if (thumb && thumb_register_only(word)) || (!thumb && arm_register_only(word)) {
                let mut bus = Bus { instruction: word, last_read: None, privileged, cacheable };
                let mut cpu = slot.borrow_mut();
                // ARM's immediate shifter passes C through when rotate_imm is
                // zero. armv4t_emu clears C in this case for logical S ops.
                // Rd = PC (exception return) is excluded by arm_register_only.
                let logical_imm = !thumb && word & 0x0e10_0f00 == 0x0210_0000 &&
                    matches!((word >> 21) & 15, 0 | 1 | 8 | 9 | 12..=15);
                let mode = cpu.mode();
                let keep_carry = logical_imm && cpu.reg_get(mode, reg::CPSR) & (1 << 29) != 0;
                if !cpu.step(&mut bus) { return false; }
                if keep_carry {
                    let flags = cpu.reg_get(mode, reg::CPSR);
                    cpu.reg_set(mode, reg::CPSR, flags | (1 << 29));
                }
            } else {
                let mut cpu = *slot.borrow();
                if !step(&mut cpu, pc, thumb, privileged, word, cacheable) { return false; }
                *slot.borrow_mut() = cpu;
            }
        }
        true
    })
}
