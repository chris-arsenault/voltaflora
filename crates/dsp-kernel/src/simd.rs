//! Portable 4-lane `F64x4` (`[f64x2; 2]` on `wasm32` `+simd128`) and `U64x4` SIMD wrappers.
//! Maps directly to twin `core::arch::wasm32::v128` (`f64x2_*` / `u64x2_*`) vectors on `wasm32`
//! and falls back to `[f64; 4]` / `[u64; 4]` on native hosts for deterministic `cargo test`.

#[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
mod imp {
    use core::arch::wasm32::*;
    use core::ops::{Add, Div, Mul, Neg, Sub};

    #[derive(Clone, Copy, Debug)]
    #[repr(C, align(16))]
    pub struct F64x4(pub v128, pub v128);

    #[derive(Clone, Copy, Debug)]
    #[repr(C, align(16))]
    pub struct Mask4(pub v128, pub v128);

    #[derive(Clone, Copy, Debug)]
    #[repr(C, align(16))]
    pub struct U64x4(pub v128, pub v128);

    impl F64x4 {
        #[inline(always)]
        pub fn splat(v: f64) -> Self {
            let s = f64x2_splat(v);
            Self(s, s)
        }

        #[inline(always)]
        pub fn new(a: f64, b: f64, c: f64, d: f64) -> Self {
            Self(f64x2(a, b), f64x2(c, d))
        }

        /// # Safety
        /// `p` must be valid for reading 4 contiguous `f64` values.
        #[inline(always)]
        pub unsafe fn load_ptr(p: *const f64) -> Self {
            unsafe {
                Self(
                    v128_load(p as *const v128),
                    v128_load(p.add(2) as *const v128),
                )
            }
        }

        /// # Safety
        /// `p` must be valid for writing 4 contiguous `f64` values.
        #[inline(always)]
        pub unsafe fn store_ptr(self, p: *mut f64) {
            unsafe {
                v128_store(p as *mut v128, self.0);
                v128_store(p.add(2) as *mut v128, self.1);
            }
        }

        #[inline(always)]
        pub fn from_array(arr: [f64; 4]) -> Self {
            unsafe { Self::load_ptr(arr.as_ptr()) }
        }

        #[inline(always)]
        pub fn to_array(self) -> [f64; 4] {
            let mut out = [0.0_f64; 4];
            unsafe { self.store_ptr(out.as_mut_ptr()) };
            out
        }

        #[inline(always)]
        pub fn lane0(self) -> f64 {
            f64x2_extract_lane::<0>(self.0)
        }

        #[inline(always)]
        pub fn set_lane0(&mut self, val: f64) {
            self.0 = f64x2_replace_lane::<0>(self.0, val);
        }

        #[inline(always)]
        pub fn lane(self, idx: usize) -> f64 {
            match idx & 3 {
                0 => f64x2_extract_lane::<0>(self.0),
                1 => f64x2_extract_lane::<1>(self.0),
                2 => f64x2_extract_lane::<0>(self.1),
                _ => f64x2_extract_lane::<1>(self.1),
            }
        }

        #[inline(always)]
        pub fn with_lane(self, idx: usize, val: f64) -> Self {
            match idx & 3 {
                0 => Self(f64x2_replace_lane::<0>(self.0, val), self.1),
                1 => Self(f64x2_replace_lane::<1>(self.0, val), self.1),
                2 => Self(self.0, f64x2_replace_lane::<0>(self.1, val)),
                _ => Self(self.0, f64x2_replace_lane::<1>(self.1, val)),
            }
        }

        #[inline(always)]
        pub fn fma(self, b: Self, c: Self) -> Self {
            Self(
                f64x2_add(f64x2_mul(self.0, b.0), c.0),
                f64x2_add(f64x2_mul(self.1, b.1), c.1),
            )
        }

        #[inline(always)]
        pub fn abs(self) -> Self {
            Self(f64x2_abs(self.0), f64x2_abs(self.1))
        }

        #[inline(always)]
        pub fn sqrt(self) -> Self {
            Self(f64x2_sqrt(self.0), f64x2_sqrt(self.1))
        }

        #[inline(always)]
        pub fn floor(self) -> Self {
            Self(f64x2_floor(self.0), f64x2_floor(self.1))
        }

        #[inline(always)]
        pub fn round(self) -> Self {
            Self(f64x2_nearest(self.0), f64x2_nearest(self.1))
        }

        #[inline(always)]
        pub fn min(self, other: Self) -> Self {
            Self(f64x2_pmin(other.0, self.0), f64x2_pmin(other.1, self.1))
        }

        #[inline(always)]
        pub fn max(self, other: Self) -> Self {
            Self(f64x2_pmax(other.0, self.0), f64x2_pmax(other.1, self.1))
        }

        #[inline(always)]
        pub fn clamp(self, lo: Self, hi: Self) -> Self {
            self.max(lo).min(hi)
        }

        #[inline(always)]
        pub fn eq_mask(self, other: Self) -> Mask4 {
            Mask4(f64x2_eq(self.0, other.0), f64x2_eq(self.1, other.1))
        }

        #[inline(always)]
        pub fn ne_mask(self, other: Self) -> Mask4 {
            Mask4(f64x2_ne(self.0, other.0), f64x2_ne(self.1, other.1))
        }

        #[inline(always)]
        pub fn lt_mask(self, other: Self) -> Mask4 {
            Mask4(f64x2_lt(self.0, other.0), f64x2_lt(self.1, other.1))
        }

        #[inline(always)]
        pub fn le_mask(self, other: Self) -> Mask4 {
            Mask4(f64x2_le(self.0, other.0), f64x2_le(self.1, other.1))
        }

        #[inline(always)]
        pub fn gt_mask(self, other: Self) -> Mask4 {
            Mask4(f64x2_gt(self.0, other.0), f64x2_gt(self.1, other.1))
        }

        #[inline(always)]
        pub fn ge_mask(self, other: Self) -> Mask4 {
            Mask4(f64x2_ge(self.0, other.0), f64x2_ge(self.1, other.1))
        }

        #[inline(always)]
        pub fn select(mask: Mask4, if_true: Self, if_false: Self) -> Self {
            Self(
                v128_bitselect(if_true.0, if_false.0, mask.0),
                v128_bitselect(if_true.1, if_false.1, mask.1),
            )
        }

        #[inline(always)]
        pub fn from_bits(bits: U64x4) -> Self {
            Self(bits.0, bits.1)
        }
    }

    impl Add for F64x4 {
        type Output = Self;
        #[inline(always)]
        fn add(self, rhs: Self) -> Self {
            Self(f64x2_add(self.0, rhs.0), f64x2_add(self.1, rhs.1))
        }
    }

    impl Sub for F64x4 {
        type Output = Self;
        #[inline(always)]
        fn sub(self, rhs: Self) -> Self {
            Self(f64x2_sub(self.0, rhs.0), f64x2_sub(self.1, rhs.1))
        }
    }

    impl Mul for F64x4 {
        type Output = Self;
        #[inline(always)]
        fn mul(self, rhs: Self) -> Self {
            Self(f64x2_mul(self.0, rhs.0), f64x2_mul(self.1, rhs.1))
        }
    }

    impl Div for F64x4 {
        type Output = Self;
        #[inline(always)]
        fn div(self, rhs: Self) -> Self {
            Self(f64x2_div(self.0, rhs.0), f64x2_div(self.1, rhs.1))
        }
    }

    impl Neg for F64x4 {
        type Output = Self;
        #[inline(always)]
        fn neg(self) -> Self {
            Self(f64x2_neg(self.0), f64x2_neg(self.1))
        }
    }

    impl Mask4 {
        #[inline(always)]
        pub fn all_true(self) -> bool {
            i64x2_all_true(v128_and(self.0, self.1))
        }
    }

    impl U64x4 {
        #[inline(always)]
        pub fn splat(v: u64) -> Self {
            let s = u64x2_splat(v);
            Self(s, s)
        }

        #[inline(always)]
        pub fn new(a: u64, b: u64, c: u64, d: u64) -> Self {
            Self(u64x2(a, b), u64x2(c, d))
        }

        #[inline(always)]
        pub fn shl<const N: u32>(self) -> Self {
            Self(u64x2_shl(self.0, N), u64x2_shl(self.1, N))
        }

        #[inline(always)]
        pub fn shr_u<const N: u32>(self) -> Self {
            Self(u64x2_shr(self.0, N), u64x2_shr(self.1, N))
        }

        #[inline(always)]
        pub fn bit_or(self, rhs: Self) -> Self {
            Self(v128_or(self.0, rhs.0), v128_or(self.1, rhs.1))
        }

        #[inline(always)]
        pub fn bit_xor(self, rhs: Self) -> Self {
            Self(v128_xor(self.0, rhs.0), v128_xor(self.1, rhs.1))
        }
    }
}

#[cfg(not(all(target_arch = "wasm32", target_feature = "simd128")))]
mod imp {
    use core::ops::{Add, Div, Mul, Neg, Sub};

    #[derive(Clone, Copy, Debug, PartialEq)]
    #[repr(C, align(16))]
    pub struct F64x4(pub [f64; 4]);

    #[derive(Clone, Copy, Debug, PartialEq, Eq)]
    #[repr(C, align(16))]
    pub struct Mask4(pub [bool; 4]);

    #[derive(Clone, Copy, Debug, PartialEq, Eq)]
    #[repr(C, align(16))]
    pub struct U64x4(pub [u64; 4]);

    impl F64x4 {
        #[inline(always)]
        pub fn splat(v: f64) -> Self {
            Self([v; 4])
        }

        #[inline(always)]
        pub fn new(a: f64, b: f64, c: f64, d: f64) -> Self {
            Self([a, b, c, d])
        }

        /// # Safety
        /// `p` must be valid for reading 4 contiguous `f64` values.
        #[inline(always)]
        pub unsafe fn load_ptr(p: *const f64) -> Self {
            Self(unsafe { core::ptr::read_unaligned(p as *const [f64; 4]) })
        }

        /// # Safety
        /// `p` must be valid for writing 4 contiguous `f64` values.
        #[inline(always)]
        pub unsafe fn store_ptr(self, p: *mut f64) {
            unsafe { core::ptr::write_unaligned(p as *mut [f64; 4], self.0) };
        }

        #[inline(always)]
        pub fn from_array(arr: [f64; 4]) -> Self {
            Self(arr)
        }

        #[inline(always)]
        pub fn to_array(self) -> [f64; 4] {
            self.0
        }

        #[inline(always)]
        pub fn lane0(self) -> f64 {
            self.0[0]
        }

        #[inline(always)]
        pub fn set_lane0(&mut self, val: f64) {
            self.0[0] = val;
        }

        #[inline(always)]
        pub fn lane(self, idx: usize) -> f64 {
            self.0[idx & 3]
        }

        #[inline(always)]
        pub fn with_lane(mut self, idx: usize, val: f64) -> Self {
            self.0[idx & 3] = val;
            self
        }

        #[inline(always)]
        pub fn fma(self, b: Self, c: Self) -> Self {
            Self([
                self.0[0] * b.0[0] + c.0[0],
                self.0[1] * b.0[1] + c.0[1],
                self.0[2] * b.0[2] + c.0[2],
                self.0[3] * b.0[3] + c.0[3],
            ])
        }

        #[inline(always)]
        pub fn abs(self) -> Self {
            Self(self.0.map(f64::abs))
        }

        #[inline(always)]
        pub fn sqrt(self) -> Self {
            Self(self.0.map(f64::sqrt))
        }

        #[inline(always)]
        pub fn floor(self) -> Self {
            Self(self.0.map(f64::floor))
        }

        #[inline(always)]
        pub fn round(self) -> Self {
            Self(self.0.map(f64::round_ties_even))
        }

        #[inline(always)]
        pub fn min(self, other: Self) -> Self {
            Self([
                if self.0[0] < other.0[0] {
                    self.0[0]
                } else {
                    other.0[0]
                },
                if self.0[1] < other.0[1] {
                    self.0[1]
                } else {
                    other.0[1]
                },
                if self.0[2] < other.0[2] {
                    self.0[2]
                } else {
                    other.0[2]
                },
                if self.0[3] < other.0[3] {
                    self.0[3]
                } else {
                    other.0[3]
                },
            ])
        }

        #[inline(always)]
        pub fn max(self, other: Self) -> Self {
            Self([
                if self.0[0] > other.0[0] {
                    self.0[0]
                } else {
                    other.0[0]
                },
                if self.0[1] > other.0[1] {
                    self.0[1]
                } else {
                    other.0[1]
                },
                if self.0[2] > other.0[2] {
                    self.0[2]
                } else {
                    other.0[2]
                },
                if self.0[3] > other.0[3] {
                    self.0[3]
                } else {
                    other.0[3]
                },
            ])
        }

        #[inline(always)]
        pub fn clamp(self, lo: Self, hi: Self) -> Self {
            self.max(lo).min(hi)
        }

        #[inline(always)]
        pub fn eq_mask(self, other: Self) -> Mask4 {
            Mask4([
                self.0[0] == other.0[0],
                self.0[1] == other.0[1],
                self.0[2] == other.0[2],
                self.0[3] == other.0[3],
            ])
        }

        #[inline(always)]
        pub fn ne_mask(self, other: Self) -> Mask4 {
            Mask4([
                self.0[0] != other.0[0],
                self.0[1] != other.0[1],
                self.0[2] != other.0[2],
                self.0[3] != other.0[3],
            ])
        }

        #[inline(always)]
        pub fn lt_mask(self, other: Self) -> Mask4 {
            Mask4([
                self.0[0] < other.0[0],
                self.0[1] < other.0[1],
                self.0[2] < other.0[2],
                self.0[3] < other.0[3],
            ])
        }

        #[inline(always)]
        pub fn le_mask(self, other: Self) -> Mask4 {
            Mask4([
                self.0[0] <= other.0[0],
                self.0[1] <= other.0[1],
                self.0[2] <= other.0[2],
                self.0[3] <= other.0[3],
            ])
        }

        #[inline(always)]
        pub fn gt_mask(self, other: Self) -> Mask4 {
            Mask4([
                self.0[0] > other.0[0],
                self.0[1] > other.0[1],
                self.0[2] > other.0[2],
                self.0[3] > other.0[3],
            ])
        }

        #[inline(always)]
        pub fn ge_mask(self, other: Self) -> Mask4 {
            Mask4([
                self.0[0] >= other.0[0],
                self.0[1] >= other.0[1],
                self.0[2] >= other.0[2],
                self.0[3] >= other.0[3],
            ])
        }

        #[inline(always)]
        pub fn select(mask: Mask4, if_true: Self, if_false: Self) -> Self {
            Self([
                if mask.0[0] {
                    if_true.0[0]
                } else {
                    if_false.0[0]
                },
                if mask.0[1] {
                    if_true.0[1]
                } else {
                    if_false.0[1]
                },
                if mask.0[2] {
                    if_true.0[2]
                } else {
                    if_false.0[2]
                },
                if mask.0[3] {
                    if_true.0[3]
                } else {
                    if_false.0[3]
                },
            ])
        }

        #[inline(always)]
        pub fn from_bits(bits: U64x4) -> Self {
            Self(bits.0.map(f64::from_bits))
        }
    }

    impl Add for F64x4 {
        type Output = Self;
        #[inline(always)]
        fn add(self, rhs: Self) -> Self {
            Self([
                self.0[0] + rhs.0[0],
                self.0[1] + rhs.0[1],
                self.0[2] + rhs.0[2],
                self.0[3] + rhs.0[3],
            ])
        }
    }

    impl Sub for F64x4 {
        type Output = Self;
        #[inline(always)]
        fn sub(self, rhs: Self) -> Self {
            Self([
                self.0[0] - rhs.0[0],
                self.0[1] - rhs.0[1],
                self.0[2] - rhs.0[2],
                self.0[3] - rhs.0[3],
            ])
        }
    }

    impl Mul for F64x4 {
        type Output = Self;
        #[inline(always)]
        fn mul(self, rhs: Self) -> Self {
            Self([
                self.0[0] * rhs.0[0],
                self.0[1] * rhs.0[1],
                self.0[2] * rhs.0[2],
                self.0[3] * rhs.0[3],
            ])
        }
    }

    impl Div for F64x4 {
        type Output = Self;
        #[inline(always)]
        fn div(self, rhs: Self) -> Self {
            Self([
                self.0[0] / rhs.0[0],
                self.0[1] / rhs.0[1],
                self.0[2] / rhs.0[2],
                self.0[3] / rhs.0[3],
            ])
        }
    }

    impl Neg for F64x4 {
        type Output = Self;
        #[inline(always)]
        fn neg(self) -> Self {
            Self([-self.0[0], -self.0[1], -self.0[2], -self.0[3]])
        }
    }

    impl Mask4 {
        #[inline(always)]
        pub fn all_true(self) -> bool {
            self.0[0] && self.0[1] && self.0[2] && self.0[3]
        }
    }

    impl U64x4 {
        #[inline(always)]
        pub fn splat(v: u64) -> Self {
            Self([v; 4])
        }

        #[inline(always)]
        pub fn new(a: u64, b: u64, c: u64, d: u64) -> Self {
            Self([a, b, c, d])
        }

        #[inline(always)]
        pub fn shl<const N: u32>(self) -> Self {
            Self(self.0.map(|x| x << N))
        }

        #[inline(always)]
        pub fn shr_u<const N: u32>(self) -> Self {
            Self(self.0.map(|x| x >> N))
        }

        #[inline(always)]
        pub fn bit_or(self, rhs: Self) -> Self {
            Self([
                self.0[0] | rhs.0[0],
                self.0[1] | rhs.0[1],
                self.0[2] | rhs.0[2],
                self.0[3] | rhs.0[3],
            ])
        }

        #[inline(always)]
        pub fn bit_xor(self, rhs: Self) -> Self {
            Self([
                self.0[0] ^ rhs.0[0],
                self.0[1] ^ rhs.0[1],
                self.0[2] ^ rhs.0[2],
                self.0[3] ^ rhs.0[3],
            ])
        }
    }
}

pub use imp::{F64x4, Mask4, U64x4};

impl F64x4 {
    #[inline(always)]
    pub fn zero() -> Self {
        Self::splat(0.0)
    }

    #[inline(always)]
    pub fn one() -> Self {
        Self::splat(1.0)
    }

    #[inline(always)]
    pub fn sum_lanes(self, active_lanes: usize) -> f64 {
        let a = self.to_array();
        match active_lanes {
            0 => 0.0,
            1 => a[0],
            2 => a[0] + a[1],
            3 => a[0] + a[1] + a[2],
            _ => (a[0] + a[1]) + (a[2] + a[3]),
        }
    }

    #[inline(always)]
    pub fn rem_euclid(self, rhs: Self) -> Self {
        let safe_rhs = Self::select(rhs.eq_mask(Self::zero()), Self::one(), rhs);
        let q = (self / safe_rhs).floor();
        let r = self - q * safe_rhs;
        Self::select(rhs.eq_mask(Self::zero()), Self::zero(), r)
    }

    /// Exact match for ECMAScript `Math.round(x)` (ties round toward `+inf`).
    #[inline(always)]
    pub fn round_js(self) -> Self {
        let fl = self.floor();
        Self::select((self - fl).ge_mask(Self::splat(0.5)), fl + Self::one(), fl)
    }
}

/// 4-lane independent xorshift64 PRNG returning bipolar `[-1.0, 1.0)` `f64` samples.
#[inline(always)]
pub fn xorshift64_bipolar(state: &mut U64x4) -> F64x4 {
    let mut x = *state;
    x = x.bit_xor(x.shl::<13>());
    x = x.bit_xor(x.shr_u::<7>());
    x = x.bit_xor(x.shl::<17>());
    *state = x;
    // Place top 52 random bits into IEEE-754 f64 [2.0, 4.0) mantissa and subtract 3.0 -> [-1.0, 1.0).
    let bits = x.shr_u::<12>().bit_or(U64x4::splat(0x4000_0000_0000_0000));
    F64x4::from_bits(bits) - F64x4::splat(3.0)
}

/// Scalar xorshift64 PRNG returning bipolar `[-1.0, 1.0)` `f64` samples (matches lane 0 of `xorshift64_bipolar`).
#[inline(always)]
pub fn xorshift64_bipolar_s(state: &mut u64) -> f64 {
    let mut x = *state;
    x ^= x << 13;
    x ^= x >> 7;
    x ^= x << 17;
    *state = x;
    f64::from_bits((x >> 12) | 0x4000_0000_0000_0000) - 3.0
}
