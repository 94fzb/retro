// SPDX-License-Identifier: MIT
//! Synchronous operations for the shared ARM core. Only the host can bind
//! slots or grant a budget. Guest addresses never refer to this table.
use super::{arithmetic, reg, resume, run, snapshot, views, Machine, Mode, Ram, BASE, MACHINE, TRAPS};

// Matches core/handset/arm-services.ts. No allocation or memory growth while
// executing. Trace entries contain the slot and the original return address.
#[repr(C)]
struct Table {
    count: u32,
    limit: u32,
    stack_low: u32,
    stack_high: u32,
    display: [u32; 4],
    byte_budget: u32,
    trace: [[u32; 2]; 64],
    slots: [u8; 16384],
}

static mut TABLE: Table = Table {
    count: 0, limit: 0, stack_low: 0, stack_high: 0, display: [0; 4],
    byte_budget: 0, trace: [[0; 2]; 64], slots: [0; 16384],
};

pub(super) unsafe fn reset() {
    TABLE.limit = 0;
    TABLE.count = 0;
    TABLE.slots.fill(0);
}

#[no_mangle]
pub extern "C" fn mrp_service_table(header_words: u32, entries: u32) -> u32 {
    if header_words != 9 || entries != 64 { return 0; }
    (&raw const TABLE) as u32
}

// Validate all four bytes before mutating, including for unaligned TRgb.
fn color(ram: &mut Ram, op: u8, a: u32, b: u32) -> Option<u32> {
    if op == 12 {
        let (r, g, b) = ((a >> 11) & 31, (a >> 5) & 63, a & 31);
        return Some(0xff00_0000 | ((r << 3 | r >> 2) << 16)
            | ((g << 2 | g >> 4) << 8) | (b << 3 | b >> 2));
    }
    let p = a.checked_sub(BASE)? as usize;
    let rgb = ram.bytes.get_mut(p..)?.first_chunk_mut::<4>()?;
    if op == 13 {
        let x = u32::from_le_bytes(*rgb);
        return Some(((x >> 8) & 0xf800) | ((x >> 5) & 0x7e0) | ((x >> 3) & 31));
    }
    rgb[(op - 14) as usize] = b as u8;
    ram.written(a, 4);
    Some(0)
}

// Only short copies qualify for the reduced MRP callback cost. Keep the
// original overlap semantics, including an empty copy with null arguments.
fn copy(ram: &mut Ram, dst: u32, src: u32, len: u32) -> Option<u32> {
    if len > 32 { return None; }
    if len != 0 {
        let last = ram.bytes.len().checked_sub(len as usize)?;
        let from = src.checked_sub(BASE)? as usize;
        let to = dst.checked_sub(BASE)? as usize;
        if from > last || to > last { return None; }
        ram.bytes.copy_within(from..from + len as usize, to);
        ram.written(dst, len);
    }
    Some(dst)
}

// MRP may redirect any screen field between two calls. Only a live match
// for the physical RGB565 display can bypass the SDK's offscreen checks.
fn point(ram: &mut Ram, display: [u32; 4], x: u32, y: u32, pixel: u32) -> Option<u32> {
    let [table, buffer, width, height] = display;
    if !(1..=640).contains(&width) || !(1..=640).contains(&height) { return None; }
    let word = |addr: u32| {
        let bytes = ram.bytes.get(addr.checked_sub(BASE)? as usize..)?;
        Some(u32::from_le_bytes(*bytes.first_chunk()?))
    };
    for (i, expected) in [buffer, width, height, 16].into_iter().enumerate() {
        if word(word(table.checked_add(0x16c + i as u32 * 4)?)?)? != expected { return None; }
    }
    let (x, y) = (x as i16 as u32, y as i16 as u32);
    if x < width && y < height {
        let addr = buffer.checked_add((y * width + x) * 2)?;
        let dst = ram.bytes.get_mut(addr.checked_sub(BASE)? as usize..)?;
        *dst.first_chunk_mut()? = (pixel as u16).to_le_bytes();
        ram.written(addr, 2);
    }
    Some(0)
}

// None means retry the unmodified call in the original host dispatcher.
fn handle(m: &mut Machine, op: u8, table: &mut Table) -> Option<u32> {
    let a = m.cpu.reg_get(Mode::User, 0);
    let b = m.cpu.reg_get(Mode::User, 1);
    match op {
        1 | 2 | 0x40..=0x70 => arithmetic::apply(&mut m.cpu, op),
        3..=11 => views::read(&m.ram.bytes, op, a, b),
        12..=17 => color(&mut m.ram, op, a, b),
        18 => copy(&mut m.ram, a, b, m.cpu.reg_get(Mode::User, 2)),
        19 => point(&mut m.ram, table.display, a, b, m.cpu.reg_get(Mode::User, 2)),
        20..=23 => views::edit(&mut m.ram, op, a, b, &mut table.byte_budget),
        _ => None,
    }
}

#[no_mangle]
pub unsafe extern "C" fn mrp_run_services(budget: u32, mut used: u32) -> u32 {
    let m = MACHINE.as_mut().unwrap();
    let table = &mut TABLE;
    let enabled = !m.ram.big_endian;
    let limit = table.limit.min(table.trace.len() as u32);
    loop {
        let status = run(m, budget, used, enabled);
        if status != 1 || !enabled || table.count >= limit {
            return snapshot(m, status);
        }
        // run() only signals a trap on aligned PCs in the 64 KiB trap range.
        let slot = (m.last_pc - TRAPS) >> 2;
        let op = table.slots[slot as usize];
        let sp = m.cpu.reg_get(Mode::User, reg::SP);
        if op == 0 || sp < table.stack_low || sp > table.stack_high {
            return snapshot(m, status);
        }
        let lr = m.cpu.reg_get(Mode::User, reg::LR);
        let Some(value) = handle(m, op, table) else { return snapshot(m, status); };
        table.trace[table.count as usize] = [slot, lr];
        table.count += 1;
        resume(&mut m.cpu, value, lr);
        used = m.steps;
    }
}
