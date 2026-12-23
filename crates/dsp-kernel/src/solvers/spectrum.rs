use std::cell::RefCell;

pub const SIZE: usize = 16384;
pub const BINS: usize = SIZE / 2 + 1;
pub const HOP: usize = 2048;
pub const PACKET_LEN: usize = 2 * BINS + 1;

struct Spectrum {
    real: Vec<f64>,
    imag: Vec<f64>,
    order: Vec<usize>,
    twiddles: Vec<(f64, f64)>,
    window: Vec<f64>,
    derivative: Vec<f64>,
    power_scale: f64,
}

impl Spectrum {
    fn new() -> Self {
        let mut window = Vec::with_capacity(SIZE);
        let mut derivative = Vec::with_capacity(SIZE);
        for i in 0..SIZE {
            let phase = std::f64::consts::TAU * i as f64 / SIZE as f64;
            let (s1, c1) = phase.sin_cos();
            let (s2, c2) = (2.0 * phase).sin_cos();
            let (s3, c3) = (3.0 * phase).sin_cos();
            window.push(0.35875 - 0.48829 * c1 + 0.14128 * c2 - 0.01168 * c3);
            // Derivative in window-phase units, so its frequency correction is in bins.
            derivative.push(0.48829 * s1 - 0.28256 * s2 + 0.03504 * s3);
        }
        let power_scale = 4.0 / (SIZE as f64 * window.iter().map(|w| w * w).sum::<f64>());
        let order = (0..SIZE)
            .map(|i| i.reverse_bits() >> (usize::BITS - SIZE.ilog2()))
            .collect();
        let twiddles = (0..SIZE / 2)
            .map(|i| (-std::f64::consts::TAU * i as f64 / SIZE as f64).sin_cos())
            .collect();
        Self {
            real: vec![0.0; SIZE],
            imag: vec![0.0; SIZE],
            order,
            twiddles,
            window,
            derivative,
            power_scale,
        }
    }

    fn transform(&mut self) {
        let mut half = 1;
        while half < SIZE {
            let span = 2 * half;
            let stride = SIZE / span;
            for (real, imag) in self
                .real
                .chunks_exact_mut(span)
                .zip(self.imag.chunks_exact_mut(span))
            {
                for a in 0..half {
                    let b = a + half;
                    let (s, c) = self.twiddles[a * stride];
                    let re = real[b] * c - imag[b] * s;
                    let im = real[b] * s + imag[b] * c;
                    real[b] = real[a] - re;
                    imag[b] = imag[a] - im;
                    real[a] += re;
                    imag[a] += im;
                }
            }
            half = span;
        }
    }

    fn measure_bin(&self, bin: usize) -> (f64, f64) {
        let mirror = (SIZE - bin) % SIZE;
        let re = (self.real[bin] + self.real[mirror]) * 0.5;
        let im = (self.imag[bin] - self.imag[mirror]) * 0.5;
        let derivative_re = (self.imag[bin] + self.imag[mirror]) * 0.5;
        let derivative_im = (self.real[mirror] - self.real[bin]) * 0.5;
        let norm = re * re + im * im;
        let mut power = norm * self.power_scale;
        let mut position = bin as f64;
        if bin == 0 || bin == SIZE / 2 {
            power *= 0.5;
        } else if power > 1e-12 {
            let shift = (re * derivative_im - im * derivative_re) / norm;
            // The Blackman–Harris main lobe spans four bins on either side.
            if shift.abs() <= 4.0 {
                position = (position - shift).clamp(0.0, (BINS - 1) as f64);
            }
        }
        (position, power)
    }

    fn analyze(&mut self, samples: &[f64], head: usize, packet: &mut [f64]) {
        for i in 0..SIZE {
            let sample = samples[(head + i) % SIZE];
            // A single complex FFT carries the windowed signal and its derivative.
            self.real[self.order[i]] = sample * self.window[i];
            self.imag[self.order[i]] = sample * self.derivative[i];
        }
        self.transform();
        let (levels, centers) = packet[..2 * BINS].split_at_mut(BINS);
        levels.fill(0.0);
        centers.fill(0.0);
        for bin in 0..BINS {
            let (position, power) = self.measure_bin(bin);
            let target = position.round() as usize;
            levels[target] += power;
            centers[target] += position * power;
        }
        for bin in 0..BINS {
            let power = levels[bin];
            if power > 0.0 {
                centers[bin] /= power;
                levels[bin] = power.sqrt();
            } else {
                centers[bin] = bin as f64;
            }
        }
        packet[2 * BINS] += 1.0;
    }
}

thread_local! {
    static SPECTRUM: RefCell<Spectrum> = RefCell::new(Spectrum::new());
    static DISPLAY_INPUT: RefCell<Vec<f64>> = RefCell::new(vec![0.0; SIZE]);
    static DISPLAY_PACKET: RefCell<Vec<f64>> = RefCell::new(vec![0.0; PACKET_LEN]);
}

pub fn push_sample(ring: &mut [f64], packet: &mut [f64], sample: f64) -> f64 {
    let head = ring[0] as usize;
    ring[head + 1] = sample;
    let head = (head + 1) % SIZE;
    ring[0] = head as f64;
    if head.is_multiple_of(HOP) {
        SPECTRUM.with_borrow_mut(|spectrum| spectrum.analyze(&ring[1..], head, packet));
    }
    packet[1]
}

#[unsafe(no_mangle)]
pub extern "C" fn spectrum_input_ptr() -> *mut f64 {
    DISPLAY_INPUT.with_borrow_mut(Vec::as_mut_ptr)
}

#[unsafe(no_mangle)]
pub extern "C" fn spectrum_analyze() -> *const f64 {
    DISPLAY_INPUT.with_borrow(|samples| {
        DISPLAY_PACKET.with_borrow_mut(|packet| {
            SPECTRUM.with_borrow_mut(|spectrum| spectrum.analyze(samples, 0, packet));
            packet.as_ptr()
        })
    })
}
