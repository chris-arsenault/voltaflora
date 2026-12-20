//! Domain-agnostic uniform partitioned 512-point FFT / 256-sample overlap-add stereo convolver.
//! Consumes time-domain impulse responses uploaded into a `SampleSlab` by TypeScript (`synthIrChannel`).

use alloc::vec;
use alloc::vec::Vec;

use crate::kernel::SampleSlab;
use crate::math;

const BLOCK: usize = 256;
const FFT_N: usize = 512;
const BINS: usize = FFT_N / 2 + 1;
const MAX_PARTS: usize = 96;

#[derive(Clone)]
struct FftTables {
    bit_rev: Vec<u16>,
    tw_cos: Vec<f32>,
    tw_sin: Vec<f32>,
}

impl FftTables {
    fn new() -> Self {
        let mut bit_rev = vec![0_u16; FFT_N];
        for (i, slot) in bit_rev.iter_mut().enumerate() {
            let mut x = i;
            let mut r = 0;
            for _ in 0..9 {
                r = (r << 1) | (x & 1);
                x >>= 1;
            }
            *slot = r as u16;
        }
        let mut tw_cos = vec![0.0_f32; FFT_N / 2];
        let mut tw_sin = vec![0.0_f32; FFT_N / 2];
        for i in 0..(FFT_N / 2) {
            let turns = -(i as f64) / (FFT_N as f64);
            tw_cos[i] = math::cos_turns_s(turns) as f32;
            tw_sin[i] = math::sin_turns_s(turns) as f32;
        }
        Self {
            bit_rev,
            tw_cos,
            tw_sin,
        }
    }

    fn fft_in_place(&self, re: &mut [f32; FFT_N], im: &mut [f32; FFT_N], inverse: bool) {
        for (i, &br) in self.bit_rev.iter().enumerate() {
            let j = br as usize;
            if i < j {
                re.swap(i, j);
                im.swap(i, j);
            }
        }
        let sign = if inverse { -1.0_f32 } else { 1.0_f32 };
        let mut len = 2;
        while len <= FFT_N {
            let half = len >> 1;
            let step = FFT_N / len;
            let mut i = 0;
            while i < FFT_N {
                for k in 0..half {
                    let idx = k * step;
                    let wr = self.tw_cos[idx];
                    let wi = sign * self.tw_sin[idx];
                    let u_re = re[i + k];
                    let u_im = im[i + k];
                    let h_re = re[i + k + half];
                    let h_im = im[i + k + half];
                    let v_re = h_re * wr - h_im * wi;
                    let v_im = h_re * wi + h_im * wr;
                    re[i + k] = u_re + v_re;
                    im[i + k] = u_im + v_im;
                    re[i + k + half] = u_re - v_re;
                    im[i + k + half] = u_im - v_im;
                }
                i += len;
            }
            len <<= 1;
        }
        if inverse {
            let inv_n = 1.0_f32 / (FFT_N as f32);
            for i in 0..FFT_N {
                re[i] *= inv_n;
                im[i] *= inv_n;
            }
        }
    }
}

#[derive(Clone)]
struct ConvolverChannel {
    in_buf: [f32; BLOCK],
    out_buf: [f32; BLOCK],
    overlap: [f32; BLOCK],
    fdl_re: Vec<f32>,
    fdl_im: Vec<f32>,
    ir_re: Vec<f32>,
    ir_im: Vec<f32>,
}

impl ConvolverChannel {
    fn new() -> Self {
        Self {
            in_buf: [0.0; BLOCK],
            out_buf: [0.0; BLOCK],
            overlap: [0.0; BLOCK],
            fdl_re: vec![0.0; MAX_PARTS * BINS],
            fdl_im: vec![0.0; MAX_PARTS * BINS],
            ir_re: vec![0.0; MAX_PARTS * BINS],
            ir_im: vec![0.0; MAX_PARTS * BINS],
        }
    }

    fn load_ir_from_slab(
        &mut self,
        tables: &FftTables,
        slab: &SampleSlab,
        ch: usize,
        parts: usize,
    ) {
        let mut fft_re = [0.0_f32; FFT_N];
        let mut fft_im = [0.0_f32; FFT_N];
        let stride = (slab.channels as usize).max(1);
        let ch_off = ch.min(stride - 1);
        for p in 0..parts {
            fft_re.fill(0.0);
            fft_im.fill(0.0);
            let start = p * BLOCK;
            for (i, dst_re) in fft_re.iter_mut().enumerate().take(BLOCK) {
                let frame = start + i;
                if frame < slab.frames {
                    *dst_re = slab.data[frame * stride + ch_off];
                }
            }
            tables.fft_in_place(&mut fft_re, &mut fft_im, false);
            let dst = p * BINS;
            self.ir_re[dst..dst + BINS].copy_from_slice(&fft_re[..BINS]);
            self.ir_im[dst..dst + BINS].copy_from_slice(&fft_im[..BINS]);
        }
    }

    fn process_block(&mut self, tables: &FftTables, fdl_head: usize, active_parts: usize) {
        let mut fft_re = [0.0_f32; FFT_N];
        let mut fft_im = [0.0_f32; FFT_N];
        fft_re[..BLOCK].copy_from_slice(&self.in_buf);
        tables.fft_in_place(&mut fft_re, &mut fft_im, false);
        let head_off = fdl_head * BINS;
        self.fdl_re[head_off..head_off + BINS].copy_from_slice(&fft_re[..BINS]);
        self.fdl_im[head_off..head_off + BINS].copy_from_slice(&fft_im[..BINS]);

        let mut acc_re = [0.0_f32; BINS];
        let mut acc_im = [0.0_f32; BINS];
        for p in 0..active_parts {
            let slot = (fdl_head + MAX_PARTS - p) % MAX_PARTS;
            let x_off = slot * BINS;
            let h_off = p * BINS;
            let x_re = &self.fdl_re[x_off..x_off + BINS];
            let x_im = &self.fdl_im[x_off..x_off + BINS];
            let h_re = &self.ir_re[h_off..h_off + BINS];
            let h_im = &self.ir_im[h_off..h_off + BINS];
            for k in 0..BINS {
                acc_re[k] += x_re[k] * h_re[k] - x_im[k] * h_im[k];
                acc_im[k] += x_re[k] * h_im[k] + x_im[k] * h_re[k];
            }
        }

        fft_re[0] = acc_re[0];
        fft_im[0] = 0.0;
        fft_re[FFT_N / 2] = acc_re[BINS - 1];
        fft_im[FFT_N / 2] = 0.0;
        for k in 1..(FFT_N / 2) {
            fft_re[k] = acc_re[k];
            fft_im[k] = acc_im[k];
            fft_re[FFT_N - k] = acc_re[k];
            fft_im[FFT_N - k] = -acc_im[k];
        }
        tables.fft_in_place(&mut fft_re, &mut fft_im, true);
        for i in 0..BLOCK {
            self.out_buf[i] = fft_re[i] + self.overlap[i];
            self.overlap[i] = fft_re[i + BLOCK];
        }
    }
}

#[derive(Clone)]
pub struct StereoConvolverInstance {
    tables: FftTables,
    ch_l: ConvolverChannel,
    ch_r: ConvolverChannel,
    active_parts: usize,
    fdl_head: usize,
    block_pos: usize,
    loaded_slab_id: u32,
    loaded_slab_gen: u32,
}

impl Default for StereoConvolverInstance {
    fn default() -> Self {
        Self::new()
    }
}

impl StereoConvolverInstance {
    pub fn new() -> Self {
        Self {
            tables: FftTables::new(),
            ch_l: ConvolverChannel::new(),
            ch_r: ConvolverChannel::new(),
            active_parts: 0,
            fdl_head: 0,
            block_pos: 0,
            loaded_slab_id: 0,
            loaded_slab_gen: 0,
        }
    }

    pub fn sync_slab(&mut self, slab_id: u32, slab_gen: u32, slab: Option<&SampleSlab>) {
        if self.loaded_slab_id == slab_id && self.loaded_slab_gen == slab_gen {
            return;
        }
        self.loaded_slab_id = slab_id;
        self.loaded_slab_gen = slab_gen;
        let Some(ir) = slab else {
            self.active_parts = 0;
            return;
        };
        let parts = ir.frames.div_ceil(BLOCK).clamp(1, MAX_PARTS);
        self.active_parts = parts;
        self.ch_l.load_ir_from_slab(&self.tables, ir, 0, parts);
        self.ch_r.load_ir_from_slab(&self.tables, ir, 1, parts);
    }

    pub fn step(&mut self, l: f64, r: f64) -> (f64, f64) {
        if self.active_parts == 0 {
            return (0.0, 0.0);
        }
        let pos = self.block_pos;
        self.ch_l.in_buf[pos] = l as f32;
        self.ch_r.in_buf[pos] = r as f32;
        let out_l = self.ch_l.out_buf[pos] as f64;
        let out_r = self.ch_r.out_buf[pos] as f64;
        if pos + 1 == BLOCK {
            self.block_pos = 0;
            self.ch_l
                .process_block(&self.tables, self.fdl_head, self.active_parts);
            self.ch_r
                .process_block(&self.tables, self.fdl_head, self.active_parts);
            self.fdl_head = (self.fdl_head + 1) % MAX_PARTS;
        } else {
            self.block_pos = pos + 1;
        }
        (out_l, out_r)
    }
}
