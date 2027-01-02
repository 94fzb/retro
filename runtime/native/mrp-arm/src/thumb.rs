// SPDX-License-Identifier: MIT
//! Bounded Thumb arithmetic, branches and ARM interworking. Always read the
//! current code. Data transfers and uncommon encodings stay in the full CPU.
use super::{condition, reg, Machine, Mode, BASE};

#[inline]
fn nz(flags: u32, value: u32) -> u32 {
    (flags & 0x3fff_ffff) | (value & 0x8000_0000) | ((value == 0) as u32) << 30
}

#[inline]
fn arithmetic(flags: &mut u32, lhs: u32, rhs: u32, sub: bool) -> u32 {
    let result = if sub { lhs.wrapping_sub(rhs) } else { lhs.wrapping_add(rhs) };
    let carry = if sub { lhs >= rhs } else { result < lhs };
    let overflow = (lhs ^ result) & (lhs ^ if sub { rhs } else { !rhs });
    *flags = nz(*flags & 0x0fff_ffff, result) | ((carry as u32) << 29) | ((overflow >> 31) << 28);
    result
}

// A Thumb BLX often lands on an ARM import veneer: LDR PC,[PC,+/-imm12].
// Resolve this single unconditional A32 instruction from live aligned RAM.
// The caller charges it separately and lets the normal CPU handle a miss.
#[inline]
fn literal_branch(bytes: &[u8], pc: u32) -> Option<u32> {
    let words = bytes.as_chunks::<4>().0;
    let read = |addr: u32| words.get((addr.wrapping_sub(BASE) >> 2) as usize)
        .map(|&word| u32::from_le_bytes(word));
    let op = read(pc)?;
    if op & 0xff7f_f003 != 0xe51f_f000 { return None; }
    let offset = op & 4095;
    read(if op & 0x0080_0000 == 0 { pc + 8 - offset } else { pc + 8 + offset })
}

#[inline(never)]
pub(super) fn run(m: &mut Machine, limit: u32) {
    let cpu = &mut m.cpu;
    let ram = &m.ram;
    let mut pc = cpu.reg_get(Mode::User, reg::PC);
    let mut flags = cpu.reg_get(Mode::User, reg::CPSR);
    if pc & 1 != 0 || flags & 0x3f != 0x30 || ram.big_endian || ram.fault.is_some() {
        return;
    }
    let mut regs: [u32; 8] = std::array::from_fn(|r| cpu.reg_get(Mode::User, r as u8));
    let mut lr = cpu.reg_get(Mode::User, reg::LR);
    let mut last = pc;
    let mut steps = m.steps;
    let code = ram.bytes.as_chunks::<2>().0;
    while steps < limit {
        let Some(&bytes) = code.get((pc.wrapping_sub(BASE) >> 1) as usize) else { break; };
        let op = u16::from_le_bytes(bytes) as u32;
        let mut next = pc + 2;
        let rd = (op & 7) as usize;
        let rs = ((op >> 3) & 7) as usize;
        let high = ((op >> 8) & 7) as usize;
        let imm = op & 255;
        match op {
            0..=0x17ff => {
                let n = regs[rs];
                let shift = (op >> 6) & 31;
                let (value, carry) = match (op >> 11, shift) {
                    (0, 0) => (n, (flags >> 29) & 1),
                    (0, _) => (n << shift, (n >> (32 - shift)) & 1),
                    (1, 0) => (0, n >> 31),
                    (1, _) => (n >> shift, (n >> (shift - 1)) & 1),
                    (_, 0) => ((n as i32 >> 31) as u32, n >> 31),
                    _ => ((n as i32 >> shift) as u32, (n >> (shift - 1)) & 1),
                };
                regs[rd] = value;
                flags = nz(flags & !(1 << 29), value) | (carry << 29);
            }
            0x1800..=0x1fff => {
                let operand = (op >> 6) & 7;
                let rhs = if op & 0x400 != 0 { operand } else { regs[operand as usize] };
                regs[rd] = arithmetic(&mut flags, regs[rs], rhs, op & 0x200 != 0);
            }
            0x2000..=0x27ff => {
                regs[high] = imm;
                flags = nz(flags, imm);
            }
            0x2800..=0x3fff => {
                let result = arithmetic(&mut flags, regs[high], imm, op >> 11 != 6);
                if op >= 0x3000 { regs[high] = result; }
            }
            0x4000..=0x43ff => {
                let (a, b) = (regs[rd], regs[rs]);
                let kind = (op >> 6) & 15;
                let result = match kind {
                    0 | 8 => a & b,
                    1 => a ^ b,
                    9 => arithmetic(&mut flags, 0, b, true),
                    10 | 11 => arithmetic(&mut flags, a, b, kind == 10),
                    12 => a | b,
                    13 => { flags &= !(1 << 29); a.wrapping_mul(b) }
                    14 => a & !b,
                    15 => !b,
                    _ => break,
                };
                flags = nz(flags, result);
                if !matches!(kind, 8 | 10 | 11) { regs[rd] = result; }
            }
            0x4700..=0x47ff if op & 7 == 0 => { // BX / BLX register
                let src = ((op >> 3) & 15) as u8;
                let target = match src {
                    0..=7 => regs[src as usize],
                    reg::LR => lr,
                    reg::PC => break,
                    _ => cpu.reg_get(Mode::User, src),
                };
                if op & 128 != 0 { lr = next | 1; }
                flags = (flags & !32) | ((target & 1) << 5);
                next = target & if target & 1 != 0 { !1 } else { !3 };
            }
            0xa000..=0xafff => {
                let base = if op & 0x800 != 0 { cpu.reg_get(Mode::User, reg::SP) } else { (pc + 4) & !3 };
                regs[high] = base.wrapping_add(4 * imm);
            }
            0xd000..=0xddff => {
                if condition((op >> 8) & 15, flags) {
                    next = (pc + 4).wrapping_add(((op as i8 as i32) << 1) as u32);
                }
            }
            0xe000..=0xe7ff => next = (pc + 4).wrapping_add(((op << 21) as i32 >> 20) as u32),
            0xf000..=0xf7ff => lr = (pc + 4).wrapping_add(((op << 21) as i32 >> 9) as u32),
            0xe800..=0xefff | 0xf800..=0xffff => {
                next = lr.wrapping_add((op & 0x7ff) * 2);
                if op & 0x1000 == 0 { flags &= !32; next &= !3; }
                else if next & 1 != 0 { break; }
                lr = (pc + 2) | 1;
            }
            _ => break,
        }
        last = pc;
        pc = next;
        steps += 1;
        if flags & 32 == 0 {
            if steps < limit {
                if let Some(target) = literal_branch(&ram.bytes, pc) {
                    last = pc;
                    steps += 1;
                    flags |= (target & 1) << 5;
                    pc = target & if target & 1 != 0 { !1 } else { !3 };
                }
            }
            break;
        }
    }
    if steps != m.steps {
        for r in 0..8 { cpu.reg_set(Mode::User, r, regs[r as usize]); }
        cpu.reg_set(Mode::User, reg::LR, lr);
        cpu.reg_set(Mode::User, reg::PC, pc);
        cpu.reg_set(Mode::User, reg::CPSR, flags);
        m.steps = steps;
        m.last_pc = last;
    }
}
