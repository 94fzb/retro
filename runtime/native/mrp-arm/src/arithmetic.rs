// SPDX-License-Identifier: MIT
//! Register-only AAPCS helpers. The caller commits r0 and the return branch.
//! On None the original arguments must still be available for host dispatch.
use super::{Cpu, Mode};

fn double(lo: u32, hi: u32) -> f64 {
    f64::from_bits((u64::from(hi) << 32) | u64::from(lo))
}

fn result(cpu: &mut Cpu, value: f64, wide: bool) -> Option<u32> {
    // Arithmetic NaN payloads may differ between Wasm engines and JS.
    if value.is_nan() { return None; }
    if !wide { return Some((value as f32).to_bits()); }
    let bits = value.to_bits();
    cpu.reg_set(Mode::User, 1, (bits >> 32) as u32);
    Some(bits as u32)
}

pub(super) fn apply(cpu: &mut Cpu, op: u8) -> Option<u32> {
    let lo = cpu.reg_get(Mode::User, 0);
    let hi = cpu.reg_get(Mode::User, 1);
    if op == 1 || op == 2 {
        if hi == 0 { return None; }
        let quotient = if op == 1 {
            // INT_MIN / -1 wraps to INT_MIN in the guest register.
            (lo as i32).wrapping_div(hi as i32) as u32
        } else {
            lo / hi
        };
        cpu.reg_set(Mode::User, 1, lo.wrapping_sub(quotient.wrapping_mul(hi)));
        return Some(quotient);
    }

    // Match softFloat in core/symbian/soft-float.ts. The binary32 block
    // repeats the binary64 ordinals at +17. Compute in double, round once.
    let ordinal = op.checked_sub(0x40)?;
    let wide = match ordinal {
        7 => return result(cpu, double(lo, hi), false),
        24 => return result(cpu, f32::from_bits(lo) as f64, true),
        41 | 42 => return result(cpu, lo as i32 as f64, ordinal == 41),
        45 | 46 => return result(cpu, lo as f64, ordinal == 45),
        // Sign inversion is exact even for signed zero and signaling NaNs.
        21 => {
            cpu.reg_set(Mode::User, 1, hi ^ 0x8000_0000);
            return Some(lo);
        }
        38 => return Some(lo ^ 0x8000_0000),
        8 | 10 | 12..=23 => true,
        25 | 27 | 29..=40 => false,
        _ => return None,
    };
    let a = if wide { double(lo, hi) } else { f32::from_bits(lo) as f64 };
    let operation = if wide { ordinal } else { ordinal - 17 };
    // Rust float-to-integer casts truncate, saturate and map NaN to zero.
    if operation == 8 { return Some(a as i32 as u32); }
    if operation == 10 { return Some(a as u32); }
    let b = if wide {
        double(cpu.reg_get(Mode::User, 2), cpu.reg_get(Mode::User, 3))
    } else {
        f32::from_bits(hi) as f64
    };
    let value = match operation {
        12 => a + b,
        13 => return Some((a == b) as u32),
        14 => return Some((a >= b) as u32),
        15 => return Some((a > b) as u32),
        16 => return Some((a <= b) as u32),
        17 => return Some((a < b) as u32),
        18 => return Some((a.is_nan() || b.is_nan()) as u32),
        19 => a / b,
        20 => a * b,
        22 => b - a,
        23 => a - b,
        _ => return None,
    };
    result(cpu, value, wide)
}
