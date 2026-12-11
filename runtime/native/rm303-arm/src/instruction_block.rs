// SPDX-License-Identifier: MIT
use super::{condition_passed, instruction_page, ordinary_access, reg, Cpu, FetchCache, ThumbTransfer, FETCH_CACHE, IRQ_LINE, PAGE_SLOTS};

// Stay inside Wasm until a device, a special instruction, or a timer
// needs the board. Unknown instructions have no effects here and are retried
// by the normal decoder at the exact same PC.
pub(super) fn run(cpu: &mut Cpu, limit: u32) -> u32 {
    if IRQ_LINE.get() && cpu.irq_enable() { return 0; }
    let mode = cpu.mode();
    let privileged = mode != armv4t_emu::Mode::User;
    let mut pc = cpu.reg_get(mode, reg::PC);
    let mut flags = cpu.reg_get(mode, reg::CPSR);
    FETCH_CACHE.with(|cell| {
        // No host callbacks are permitted inside the block.
        let cache = unsafe { &mut *cell.get() };
        let max = limit.min(cache.budget);
        if max == 0 || instruction_page(cache, pc, privileged).is_none() { return 0; }
        let mut regs = Registers(std::array::from_fn(|r| cpu.reg_get(mode, r as u8)));
        let mut count = 0;
        let mut last_pc = 0;
        let mut last_word = 0;
        let mut last_width = 0;
        let mut page = u32::MAX;
        let mut words = std::ptr::null::<u32>();
        while count < max {
            let thumb_mode = flags & 32 != 0;
            let width = if thumb_mode { 2 } else { 4 };
            if pc & (width - 1) != 0 { break; }
            if pc >> 10 != page {
                let Some(mapped) = instruction_page(cache, pc, privileged) else { break };
                page = pc >> 10;
                words = mapped;
            }
            // A board call or a mapping change ends the block. Read RAM
            // directly on every fetch to observe stores within this block.
            let packed = unsafe { words.add(((pc & 1023) >> 2) as usize).read() };
            let word = if thumb_mode { (packed >> ((pc & 2) * 8)) & 0xffff } else { packed };
            // Fold only a proven two-instruction countdown in this page.
            // No memory or board state changes in the loop. Leave its final
            // zero, carry and signed overflow transitions to the decoder.
            if !thumb_mode && word & 0xfff0_0fff == 0xe250_0001 && pc & 1023 < 1020 {
                let rd = ((word >> 12) & 15) as u8;
                if rd != reg::PC && u32::from(rd) == (word >> 16) & 15 {
                    let branch = unsafe { words.add((((pc & 1023) >> 2) + 1) as usize).read() };
                    let value = regs.read(rd);
                    if matches!(branch, 0x2afffffd | 0x1afffffd) && (2..=0x7fff_ffff).contains(&value) {
                        let pairs = (value - 1).min((max - count) / 2);
                        if pairs > 0 {
                            regs.write(rd, value - pairs);
                            flags = (flags & 0x0fff_ffff) | (1 << 29);
                            let end = count + 2 * pairs;
                            for i in count.max(end.saturating_sub(32))..end {
                                cache.trace[(cache.cursor.wrapping_add(i) & 31) as usize] = pc + 4 * ((i - count) & 1);
                            }
                            count = end;
                            last_pc = pc + 4;
                            last_word = branch;
                            last_width = 4;
                            continue;
                        }
                    }
                }
            }
            let next = if thumb_mode {
                thumb(&mut regs, cache, privileged, &mut flags, pc, word)
            } else {
                arm(&mut regs, cache, privileged, &mut flags, pc, word)
            };
            let Some(next) = next else { break };
            cache.trace[(cache.cursor.wrapping_add(count) & 31) as usize] = pc;
            last_word = word;
            last_width = width;
            last_pc = pc;
            // A DACR write can revoke access to the very next fetch, even
            // on the same page. Revalidate before using the local pointer.
            if !thumb_mode && word & 0x0fff_0fff == 0x0e03_0f10 { page = u32::MAX; }
            pc = next;
            count += 1;
        }
        if count != 0 {
            for r in 0..15 { cpu.reg_set(mode, r, regs.read(r)); }
            cpu.reg_set(mode, reg::CPSR, flags);
            cpu.reg_set(mode, reg::PC, pc);
            cache.pending += count;
            cache.budget -= count;
            cache.cursor = cache.cursor.wrapping_add(count);
            cache.last_pc = last_pc;
            cache.last_word = last_word;
            cache.last_width = last_width;
        }
        count
    })
}

struct Registers([u32; 16]);
impl Registers {
    #[inline]
    fn read(&self, index: u8) -> u32 { self.0[index as usize] }
    #[inline]
    fn write(&mut self, index: u8, value: u32) { self.0[index as usize] = value; }
}

#[inline]
fn thumb(regs: &mut Registers, cache: &FetchCache, privileged: bool,
        flags: &mut u32, pc: u32, word: u32) -> Option<u32> {
    let mut next = pc.wrapping_add(2);
    let rd = (word & 7) as u8;
    let rs = ((word >> 3) & 7) as u8;
    match word {
        0x0000..=0x17ff => {
            let value = regs.read(rs);
            let shift = (word >> 6) & 31;
            let (result, carry) = match word >> 11 {
                0 if shift == 0 => (value, (*flags >> 29) & 1),
                0 => (value << shift, (value >> (32 - shift)) & 1),
                1 if shift == 0 => (0, value >> 31),
                1 => (value >> shift, (value >> (shift - 1)) & 1),
                _ if shift == 0 => ((value as i32 >> 31) as u32, value >> 31),
                _ => ((value as i32 >> shift) as u32, (value >> (shift - 1)) & 1),
            };
            *flags = nz(*flags & !(1 << 29), result) | (carry << 29);
            regs.write(rd, result);
        }
        0x1800..=0x1fff => {
            let left = regs.read(rs);
            let operand = (word >> 6) & 7;
            let right = if word & 0x400 != 0 { operand } else { regs.read(operand as u8) };
            let result = arithmetic(flags, left, right, word & 0x200 != 0);
            regs.write(rd, result);
        }
        0x2000..=0x3fff => {
            let target = ((word >> 8) & 7) as u8;
            let imm = word & 255;
            let operation = (word >> 11) & 3;
            let result = if operation == 0 {
                *flags = nz(*flags, imm);
                imm
            } else { arithmetic(flags, regs.read(target), imm, operation != 2) };
            if operation != 1 { regs.write(target, result); }
        }
        0x4000..=0x43ff => {
            let op = (word >> 6) & 15;
            let left = regs.read(rd);
            let right = regs.read(rs);
            let result = match op {
                0 | 8 => left & right, 1 => left ^ right,
                9 => arithmetic(flags, 0, right, true),
                10 | 11 => arithmetic(flags, left, right, op == 10),
                12 => left | right,
                13 => {
                    *flags &= !(1 << 29);
                    left.wrapping_mul(right)
                }
                14 => left & !right, 15 => !right,
                _ => return None,
            };
            *flags = nz(*flags, result);
            if !matches!(op, 8 | 10 | 11) { regs.write(rd, result); }
        }
        0x4400..=0x47ff => {
            let target = rd | ((word >> 4) & 8) as u8;
            let source = ((word >> 3) & 15) as u8;
            let right = if source == reg::PC { pc.wrapping_add(4) } else { regs.read(source) };
            match (word >> 8) & 3 {
                3 => {
                    if word & 0xff87 == 0x4780 {
                        if source == reg::PC { return None; }
                        regs.write(reg::LR, next | 1);
                    }
                    next = interwork(flags, right);
                }
                0 if target != reg::PC => regs.write(target, regs.read(target).wrapping_add(right)),
                2 if target != reg::PC => regs.write(target, right),
                1 if target != reg::PC => { arithmetic(flags, regs.read(target), right, true); }
                _ => return None,
            }
        }
        0x4800..=0x9fff => {
            let op = ThumbTransfer::decode(|r| regs.read(r), word, pc);
            let store = if op.load { None } else { Some(regs.read(op.rd) & op.mask()) };
            let Some(raw) = ordinary_access(cache, op.aligned(), op.width, privileged, store) else { return None };
            if op.load { regs.write(op.rd, op.value(raw)); }
        }
        0xa000..=0xafff => {
            let base = if word & 0x800 != 0 { regs.read(reg::SP) } else { pc.wrapping_add(4) & !3 };
            regs.write(((word >> 8) & 7) as u8, base.wrapping_add(4 * (word & 255)));
        }
        0xb000..=0xb0ff => {
            let offset = 4 * (word & 127);
            let sp = regs.read(reg::SP);
            regs.write(reg::SP, if word & 128 == 0 { sp.wrapping_add(offset) } else { sp.wrapping_sub(offset) });
        }
        0xb400..=0xb5ff | 0xbc00..=0xbdff => {
            let pop = word & 0x800 != 0;
            let mut list = word & 255;
            if word & 0x100 != 0 { list |= 1 << if pop { reg::PC } else { reg::LR }; }
            let size = list.count_ones() * 4;
            let sp = regs.read(reg::SP);
            let address = if pop { sp } else { sp.wrapping_sub(size) };
            transfer_words(regs, cache, privileged, list, address, pop)?;
            regs.write(reg::SP, if pop { sp.wrapping_add(size) } else { address });
            if list & (1 << reg::PC) != 0 { next = interwork(flags, regs.read(reg::PC)); }
        }
        0xc000..=0xcfff => {
            let base = ((word >> 8) & 7) as u8;
            let list = word & 255;
            if list & (1 << base) != 0 { return None; }
            let address = regs.read(base);
            transfer_words(regs, cache, privileged, list, address, word & 0x800 != 0)?;
            regs.write(base, address.wrapping_add(list.count_ones() * 4));
        }
        0xd000..=0xddff => {
            if condition_passed(*flags, (word >> 8) & 15) {
                next = pc.wrapping_add(4).wrapping_add(((word as i8 as i32) << 1) as u32);
            }
        }
        0xe000..=0xe7ff => { next = pc.wrapping_add(4).wrapping_add(((word << 21) as i32 >> 20) as u32); }
        0xe800..=0xefff => {
            let target = regs.read(reg::LR).wrapping_add((word & 0x7ff) * 2);
            regs.write(reg::LR, next | 1);
            *flags &= !32;
            next = target & !3;
        }
        0xf000..=0xf7ff => {
            regs.write(reg::LR, pc.wrapping_add(4).wrapping_add(((word << 21) as i32 >> 9) as u32));
        }
        0xf800..=0xffff => {
            let link = regs.read(reg::LR);
            regs.write(reg::LR, next | 1);
            next = link.wrapping_add((word & 0x7ff) * 2);
        }
        _ => return None,
    }
    Some(next)
}

// The menu compositor uses ARM shifts, multiplies and conditional loads in
// its inner loops. Stay in the block for these common side-effect-free cases.
#[inline]
fn arm(regs: &mut Registers, cache: &FetchCache, privileged: bool,
       flags: &mut u32, pc: u32, word: u32) -> Option<u32> {
    let next = pc.wrapping_add(4);
    let cond = word >> 28;
    if word & 0xfe00_0000 == 0xfa00_0000 {
        regs.write(reg::LR, next);
        *flags |= 32;
        return Some(pc.wrapping_add(8).wrapping_add(((word << 8) as i32 >> 6) as u32).wrapping_add((word >> 23) & 2));
    }
    if cond == 15 { return None; }
    let class = (word >> 25) & 7;
    let rn = ((word >> 16) & 15) as u8;
    let rd = ((word >> 12) & 15) as u8;
    let rm = (word & 15) as u8;
    let passes = cond == 14 || condition_passed(*flags, cond);
    if word & 0x0fff_ffd0 == 0x012f_ff10 && rm != reg::PC {
        if !passes { return Some(next); }
        let target = regs.read(rm);
        if word & 32 != 0 { regs.write(reg::LR, next); }
        return Some(interwork(flags, target));
    }
    if class == 5 {
        if !passes { return Some(next); }
        if word & (1 << 24) != 0 { regs.write(reg::LR, next); }
        return Some(pc.wrapping_add(8).wrapping_add(((word << 8) as i32 >> 6) as u32));
    }
    if class == 7 && word & 0x0f00_0f10 == 0x0e00_0f10 {
        if !passes { return Some(next); }
        if !privileged { return None; }
        let op = word & 0x0fff_0fff;
        match op {
            0x0e11_0f10 if rd != reg::PC => regs.write(rd, super::CONTROL.get()),
            0x0e12_0f10 if rd != reg::PC => regs.write(rd, super::TTBR.get()),
            0x0e13_0f10 if rd != reg::PC => regs.write(rd, super::DACR.get()),
            0x0e03_0f10 if rd != reg::PC && super::SHARED_DOMAINS.get() => super::DACR.set(regs.read(rd)),
            op if super::coherent_maintenance(op) => {}
            _ => return None,
        }
        return Some(next);
    }
    if class == 4 && word & (1 << 22) == 0 && rn != reg::PC {
        let list = word & 0xffff;
        let writeback = word & (1 << 21) != 0;
        let load = word & (1 << 20) != 0;
        if (writeback && list & (1 << rn) != 0) || (!load && list & (1 << reg::PC) != 0) { return None; }
        if !passes { return Some(next); }
        let base = regs.read(rn);
        let size = list.count_ones() * 4;
        let up = word & (1 << 23) != 0;
        let pre = word & (1 << 24) != 0;
        let changed = if up { base.wrapping_add(size) } else { base.wrapping_sub(size) };
        let address = if up { base } else { changed }.wrapping_add(4 * u32::from(up == pre));
        transfer_words(regs, cache, privileged, list, address, load)?;
        if writeback { regs.write(rn, changed); }
        return Some(if list & (1 << reg::PC) != 0 { interwork(flags, regs.read(reg::PC)) } else { next });
    }
    let halfword = word & 0x0e00_00f0 == 0x0000_00b0; // LDRH / STRH
    if class == 2 || class == 3 || halfword {
        let literal = rn == reg::PC && word & 0x0330_0000 == 0x0110_0000;
        // Keep unprivileged transfers, PC special cases and reserved encodings in the decoder.
        if word & 0x0120_0000 == 0x0020_0000 { return None; }
        let offset = if halfword {
            if rd == reg::PC || rn == reg::PC { return None; }
            if word & (1 << 22) != 0 {
                ((word >> 4) & 0xf0) | (word & 15)
            } else {
                if word & 0xf00 != 0 || rm == reg::PC { return None; }
                regs.read(rm)
            }
        } else {
            if (rd == reg::PC && word & 0x0050_0000 != 0x0010_0000) || (rn == reg::PC && !literal) ||
                (class == 3 && (word & 16 != 0 || rm == reg::PC)) { return None; }
            if class == 2 { word & 4095 } else { shift(regs.read(rm), word, *flags) }
        };
        if !passes { return Some(next); }
        let base = if literal { pc.wrapping_add(8) } else { regs.read(rn) };
        let changed = if word & (1 << 23) != 0 { base.wrapping_add(offset) } else { base.wrapping_sub(offset) };
        let pre = word & (1 << 24) != 0;
        let address = if pre { changed } else { base };
        let width = if halfword { 2 } else if word & (1 << 22) != 0 { 1 } else { 4 };
        let load = word & (1 << 20) != 0;
        if load {
            let value = ordinary_access(cache, address, width, privileged, None)?;
            regs.write(rd, value);
        } else {
            ordinary_access(cache, address, width, privileged, Some(regs.read(rd)))?;
        }
        if (!pre || word & (1 << 21) != 0) && (!load || rn != rd) { regs.write(rn, changed); }
        return Some(if rd == reg::PC { interwork(flags, regs.read(rd)) } else { next });
    }
    if word & 0x0ff0_f0f0 == 0x0000_0090 {
        let rs = ((word >> 8) & 15) as u8;
        if [rn, rs, rm].contains(&reg::PC) { return None; }
        if passes { regs.write(rn, regs.read(rm).wrapping_mul(regs.read(rs))); }
        return Some(next);
    }
    if class > 1 || rd == reg::PC || rn == reg::PC || (class == 0 && (word & 16 != 0 || rm == reg::PC)) {
        return None;
    }
    let op = (word >> 21) & 15;
    let set_flags = word & (1 << 20) != 0;
    if (8..=11).contains(&op) && !set_flags { return None; }
    if !passes { return Some(next); }
    let rhs = if class == 1 { (word & 255).rotate_right(((word >> 8) & 15) * 2) }
              else { shift(regs.read(rm), word, *flags) };
    let lhs = regs.read(rn);
    if set_flags {
        let result = match op {
            2 | 10 => arithmetic(flags, lhs, rhs, true),
            3 => arithmetic(flags, rhs, lhs, true),
            4 | 11 => arithmetic(flags, lhs, rhs, false),
            _ => return None,
        };
        if op < 8 { regs.write(rd, result); }
    } else {
        let result = match op {
            0 => lhs & rhs, 1 => lhs ^ rhs, 2 => lhs.wrapping_sub(rhs), 3 => rhs.wrapping_sub(lhs),
            4 => lhs.wrapping_add(rhs), 12 => lhs | rhs, 13 => rhs, 14 => lhs & !rhs,
            15 => !rhs, _ => return None,
        };
        regs.write(rd, result);
    }
    Some(next)
}

#[inline]
fn interwork(flags: &mut u32, target: u32) -> u32 {
    *flags = (*flags & !32) | ((target & 1) << 5);
    target & if target & 1 == 0 { !3 } else { !1 }
}

#[inline]
fn shift(value: u32, word: u32, flags: u32) -> u32 {
    let amount = (word >> 7) & 31;
    match (word >> 5) & 3 {
        0 => value << amount,
        1 if amount == 0 => 0,
        1 => value >> amount,
        2 => ((value as i32) >> if amount == 0 { 31 } else { amount }) as u32,
        _ if amount == 0 => (value >> 1) | ((flags << 2) & 0x8000_0000),
        _ => value.rotate_right(amount),
    }
}

// Validate a complete single-page transfer before any register or RAM update.
#[inline]
fn transfer_words(regs: &mut Registers, cache: &FetchCache, privileged: bool,
                  mut list: u32, address: u32, load: bool) -> Option<()> {
    let size = list.count_ones() * 4;
    if size == 0 || address & 3 != 0 || (address & 1023) + size > 1024 { return None; }
    let page = address >> 10;
    let half = ((page ^ (page >> 7)) as usize) & (PAGE_SLOTS - 1);
    let slot = 2 * half + usize::from(!load);
    let tag = 1 + page * 2 + u32::from(privileged);
    if cache.ram_tags[slot] != tag || !super::domain_allows(cache.ram_domains[slot]) || cache.ram_base == 0 { return None; }
    let offset = cache.ram_offsets[slot] as usize + (address & 1023) as usize;
    if offset + size as usize > 32 * 1024 * 1024 || (!load && cache.table_pages[offset >> 12] != 0) { return None; }
    let mut ptr = (cache.ram_base + offset) as *mut u32;
    while list != 0 {
        let r = list.trailing_zeros() as u8;
        if load { regs.write(r, unsafe { ptr.read() }); }
        else { unsafe { ptr.write(regs.read(r)); } }
        list &= list - 1;
        ptr = unsafe { ptr.add(1) };
    }
    Some(())
}

#[inline]
fn nz(flags: u32, value: u32) -> u32 {
    (flags & 0x3fff_ffff) | (value & 0x8000_0000) | (u32::from(value == 0) << 30)
}

#[inline]
fn arithmetic(flags: &mut u32, left: u32, right: u32, subtract: bool) -> u32 {
    let (value, carry, overflow) = if subtract {
        let result = left.wrapping_sub(right);
        (result, left >= right, (left ^ right) & (left ^ result))
    } else {
        let (result, carry) = left.overflowing_add(right);
        (result, carry, !(left ^ right) & (left ^ result))
    };
    *flags = nz(*flags & 0x0fff_ffff, value) | (u32::from(carry) << 29) | ((overflow >> 31) << 28);
    value
}
