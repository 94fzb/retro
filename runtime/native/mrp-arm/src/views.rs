// SPDX-License-Identifier: MIT
//! Symbian EUSER views. On a miss the host runs the original
//! handler, including its error reporting. Never latch a CPU memory fault.
use super::{Ram, BASE};

#[inline]
fn tail(bytes: &[u8], addr: u32) -> Option<&[u8]> {
    bytes.get(addr.checked_sub(BASE)? as usize..)
}

#[inline]
fn word(bytes: &[u8], offset: usize) -> Option<u32> {
    Some(u32::from_le_bytes(*bytes.get(offset..)?.first_chunk()?))
}

struct Descriptor {
    kind: u32,
    length: u32,
    capacity: u32,
    ptr: u32,
}

// TDesC8/16. Length and capacity count code units.
// Validate the entire backing range just as Descriptors.info does.
fn descriptor(bytes: &[u8], a: u32, width: u32) -> Option<Descriptor> {
    let obj = tail(bytes, a)?;
    let header = word(obj, 0)?;
    let kind = header >> 28;
    let length = header & 0x0fff_ffff;
    let capacity = if kind < 2 { length } else { word(obj, 4)? };
    if length > capacity || capacity > 0x0fff_ffff {
        return None;
    }
    let ptr = match kind {
        0 => a.checked_add(4)?, // TBufC
        1 => word(obj, 4)?,     // TPtrC
        2 => word(obj, 8)?,     // TPtr
        3 => a.checked_add(8)?, // TBuf
        4 => {
            // A TPtr returned by Des() points at a TBufC header.
            let base = word(obj, 8)?;
            if word(tail(bytes, base)?, 0)? >> 28 != 0 {
                return None;
            }
            base.checked_add(4)?
        }
        _ => return None,
    };
    if width == 2 && ptr & 1 != 0 {
        return None;
    }
    if capacity != 0 || ptr != 0 {
        tail(bytes, ptr)?.get(..capacity.checked_mul(width)? as usize)?;
    }
    Some(Descriptor { kind, length, capacity, ptr })
}

pub(super) fn read(bytes: &[u8], op: u8, a: u32, b: u32) -> Option<u32> {
    let obj = tail(bytes, a)?;
    match op {
        3..=6 => {
            let width = if op == 4 || op == 6 { 2 } else { 1 };
            let d = descriptor(bytes, a, width)?;
            if op >= 5 {
                return Some(d.ptr);
            }
            if b >= d.length {
                return None;
            }
            d.ptr.checked_add(b.checked_mul(width)?)
        }
        7 => word(obj, 0), // RArrayBase / RPointerArrayBase::Count
        8 | 9 => {
            // At returns the address of the slot, even for a pointer array.
            let count = word(obj, 0)?;
            let base = word(obj, 4)?;
            let stride = if op == 9 { 4 } else { word(obj, 8)? };
            let allocated = word(obj, if op == 9 { 8 } else { 16 })?;
            if !(1..=640).contains(&stride) || b >= count || count > allocated {
                return None;
            }
            tail(bytes, base)?.get(..count.checked_mul(stride)? as usize)?;
            base.checked_add(b.checked_mul(stride)?)
        }
        10 | 11 => {
            // TRect::Width / Height uses signed TInt coordinates.
            let offset = if op == 10 { 0 } else { 4 };
            let start = word(obj, offset)? as i32;
            let end = word(obj, offset + 8)? as i32;
            end.checked_sub(start).map(|n| n as u32)
        }
        _ => None,
    }
}

// Only called with ranges validated by descriptor(). Mirror host write
// tracking even when a store does not change the bytes.
#[inline]
fn store(ram: &mut Ram, addr: u32, data: &[u8]) {
    let p = (addr - BASE) as usize;
    ram.bytes[p..p + data.len()].copy_from_slice(data);
    ram.written(addr, data.len() as u32);
}

pub(super) fn edit(ram: &mut Ram, op: u8, a: u32, b: u32, remaining: &mut u32) -> Option<u32> {
    let width = if op & 1 == 0 { 1 } else { 2 };
    let x = descriptor(&ram.bytes, a, width)?;
    match op {
        20 | 21 => {
            if x.kind < 2 || x.length >= x.capacity || *remaining < width {
                return None;
            }
            // TDes::Append(TChar) truncates to the low byte or halfword.
            // Write the unit first, then the two length fields in host order.
            let addr = x.ptr.checked_add(x.length.checked_mul(width)?)?;
            let len = x.length + 1;
            store(ram, addr, &b.to_le_bytes()[..width as usize]);
            store(ram, a, &((x.kind << 28) | len).to_le_bytes());
            if x.kind == 4 {
                store(ram, x.ptr - 4, &len.to_le_bytes());
            }
            *remaining -= width;
            Some(a)
        }
        22 | 23 => {
            let y = descriptor(&ram.bytes, b, width)?;
            // TDesC::Compare charges both complete descriptors, even if the
            // first units differ or both operands borrow the same storage.
            let cost = x.length.checked_add(y.length)?.checked_mul(width)?;
            if cost > 4096 || cost > *remaining {
                return None;
            }
            let n = (x.length.min(y.length) * width) as usize;
            let mut order = x.length.cmp(&y.length);
            if n != 0 && x.ptr != y.ptr {
                let left = &tail(&ram.bytes, x.ptr)?[..n];
                let right = &tail(&ram.bytes, y.ptr)?[..n];
                let prefix = if width == 1 {
                    left.cmp(right)
                } else {
                    // Compare unsigned UTF-16 code units, not byte order.
                    left.as_chunks::<2>().0.iter().copied().map(u16::from_le_bytes)
                        .cmp(right.as_chunks::<2>().0.iter().copied().map(u16::from_le_bytes))
                };
                order = prefix.then(order);
            }
            *remaining -= cost;
            Some(order as i32 as u32)
        }
        _ => None,
    }
}
