#![cfg_attr(target_arch = "wasm32", no_std)]

extern crate alloc;

#[cfg(target_arch = "wasm32")]
mod alloc_wasm;
pub mod block_vm;
pub mod fast_rec;
pub mod math;
pub mod opcodes;
pub mod opt;
pub mod opt_peel;
pub mod rec_kernels;
pub mod rec_kernels_ext;
pub mod simd;
pub mod solvers;
pub mod vm;

use alloc::boxed::Box;
use vm::KernelInstance;

#[cfg(target_arch = "wasm32")]
#[global_allocator]
static ALLOCATOR: alloc_wasm::WasmFreeListAlloc = alloc_wasm::WasmFreeListAlloc::new();

#[cfg(target_arch = "wasm32")]
#[panic_handler]
fn panic(_info: &core::panic::PanicInfo<'_>) -> ! {
    core::arch::wasm32::unreachable()
}

#[unsafe(no_mangle)]
pub extern "C" fn kernel_create(sample_rate: f64) -> *mut KernelInstance {
    Box::into_raw(Box::new(KernelInstance::new(sample_rate)))
}

/// # Safety
/// `ptr` must be null or a valid pointer returned by `kernel_create` not yet destroyed.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn kernel_destroy(ptr: *mut KernelInstance) {
    if !ptr.is_null() {
        drop(unsafe { Box::from_raw(ptr) });
    }
}

/// # Safety
/// `ptr` must be a valid `KernelInstance` pointer.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn kernel_prepare_upload(
    ptr: *mut KernelInstance,
    word_len: usize,
    const_len: usize,
) {
    if let Some(inst) = unsafe { ptr.as_mut() } {
        inst.prepare_upload(word_len, const_len);
    }
}

/// # Safety
/// `ptr` must be a valid `KernelInstance` pointer.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn kernel_upload_words_ptr(ptr: *mut KernelInstance) -> *mut u32 {
    unsafe { ptr.as_mut() }.map_or(core::ptr::null_mut(), |i| i.upload_words.as_mut_ptr())
}

/// # Safety
/// `ptr` must be a valid `KernelInstance` pointer.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn kernel_upload_consts_ptr(ptr: *mut KernelInstance) -> *mut f64 {
    unsafe { ptr.as_mut() }.map_or(core::ptr::null_mut(), |i| i.upload_consts.as_mut_ptr())
}

/// # Safety
/// `ptr` must be a valid `KernelInstance` pointer.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn kernel_load_program(ptr: *mut KernelInstance) -> u32 {
    unsafe { ptr.as_mut() }.map_or(0, |i| u32::from(i.load_uploaded_program()))
}

/// # Safety
/// `ptr` must be a valid `KernelInstance` pointer.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn kernel_set_param(ptr: *mut KernelInstance, idx: usize, norm_value: f64) {
    if let Some(inst) = unsafe { ptr.as_mut() } {
        inst.set_param(idx, norm_value);
    }
}

/// # Safety
/// `ptr` must be a valid `KernelInstance` pointer.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn kernel_set_active_lanes(
    ptr: *mut KernelInstance,
    active_lanes: usize,
    monitor_lane: usize,
) {
    if let Some(inst) = unsafe { ptr.as_mut() } {
        let clamped = active_lanes.clamp(1, opcodes::MAX_VOICE_LANES);
        if clamped <= inst.num_groups * 4 {
            inst.active_lanes = clamped;
            inst.monitor_lane = monitor_lane.min(clamped - 1);
        }
    }
}

/// # Safety
/// `ptr` must be a valid `KernelInstance` pointer.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn kernel_set_lane_idle_mask(ptr: *mut KernelInstance, idle_mask: u32) {
    if let Some(inst) = unsafe { ptr.as_mut() } {
        inst.set_lane_idle_mask(idle_mask);
    }
}

/// # Safety
/// `ptr` must be a valid `KernelInstance` pointer.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn kernel_prepare_ext_stream(
    ptr: *mut KernelInstance,
    target_count: usize,
    max_frames: usize,
) {
    if let Some(inst) = unsafe { ptr.as_mut() } {
        inst.prepare_ext_stream(target_count, max_frames);
    }
}

/// # Safety
/// `ptr` must be a valid `KernelInstance` pointer.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn kernel_ext_targets_ptr(ptr: *mut KernelInstance) -> *mut u32 {
    unsafe { ptr.as_mut() }.map_or(core::ptr::null_mut(), |i| i.ext_target_words.as_mut_ptr())
}

/// # Safety
/// `ptr` must be a valid `KernelInstance` pointer.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn kernel_commit_ext_targets(ptr: *mut KernelInstance, target_count: usize) {
    if let Some(inst) = unsafe { ptr.as_mut() } {
        inst.commit_ext_targets(target_count);
    }
}

/// # Safety
/// `ptr` must be a valid `KernelInstance` pointer.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn kernel_ext_stream_ptr(ptr: *mut KernelInstance) -> *mut f64 {
    unsafe { ptr.as_mut() }.map_or(core::ptr::null_mut(), |i| i.ext_stream.as_mut_ptr())
}

/// # Safety
/// `ptr` must be a valid `KernelInstance` pointer.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn kernel_set_ext_frames(ptr: *mut KernelInstance, frames: usize) {
    if let Some(inst) = unsafe { ptr.as_mut() } {
        inst.ext_frames = frames;
    }
}

/// # Safety
/// `ptr` must be a valid `KernelInstance` pointer.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn kernel_prepare_watch_stream(
    ptr: *mut KernelInstance,
    target_count: usize,
    max_frames: usize,
) {
    if let Some(inst) = unsafe { ptr.as_mut() } {
        inst.prepare_watch_stream(target_count, max_frames);
    }
}

/// # Safety
/// `ptr` must be a valid `KernelInstance` pointer.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn kernel_watch_targets_ptr(ptr: *mut KernelInstance) -> *mut u32 {
    unsafe { ptr.as_mut() }.map_or(core::ptr::null_mut(), |i| i.watch_target_words.as_mut_ptr())
}

/// # Safety
/// `ptr` must be a valid `KernelInstance` pointer.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn kernel_commit_watch_targets(
    ptr: *mut KernelInstance,
    target_count: usize,
) {
    if let Some(inst) = unsafe { ptr.as_mut() } {
        inst.commit_watch_targets(target_count);
    }
}

/// # Safety
/// `ptr` must be a valid `KernelInstance` pointer.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn kernel_watch_stream_ptr(ptr: *mut KernelInstance) -> *const f64 {
    unsafe { ptr.as_ref() }.map_or(core::ptr::null(), |i| i.watch_stream.as_ptr())
}

/// # Safety
/// `ptr` must be a valid `KernelInstance` pointer.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn kernel_prepare_end_sync(ptr: *mut KernelInstance, pair_count: usize) {
    if let Some(inst) = unsafe { ptr.as_mut() } {
        inst.prepare_end_sync(pair_count);
    }
}

/// # Safety
/// `ptr` must be a valid `KernelInstance` pointer.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn kernel_end_sync_ptr(ptr: *mut KernelInstance) -> *mut u32 {
    unsafe { ptr.as_mut() }.map_or(core::ptr::null_mut(), |i| i.end_sync_words.as_mut_ptr())
}

/// # Safety
/// `ptr` must be a valid `KernelInstance` pointer.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn kernel_commit_end_sync(ptr: *mut KernelInstance, pair_count: usize) {
    if let Some(inst) = unsafe { ptr.as_mut() } {
        inst.commit_end_sync(pair_count);
    }
}

/// # Safety
/// `ptr` must be a valid `KernelInstance` pointer.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn kernel_params_ptr(ptr: *mut KernelInstance) -> *mut f64 {
    unsafe { ptr.as_mut() }.map_or(core::ptr::null_mut(), |i| i.base_params.as_mut_ptr())
}

/// # Safety
/// `ptr` must be a valid `KernelInstance` pointer.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn kernel_baselines_ptr(ptr: *mut KernelInstance) -> *mut f64 {
    unsafe { ptr.as_mut() }.map_or(core::ptr::null_mut(), |i| i.lane_baselines.as_mut_ptr())
}

/// # Safety
/// `ptr` must be a valid `KernelInstance` pointer.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn kernel_use_baseline_ptr(ptr: *mut KernelInstance) -> *mut u8 {
    unsafe { ptr.as_mut() }.map_or(core::ptr::null_mut(), |i| i.use_lane_baseline.as_mut_ptr())
}

/// # Safety
/// `ptr` must be a valid `KernelInstance` pointer.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn kernel_effective_ptr(ptr: *mut KernelInstance) -> *const f64 {
    unsafe { ptr.as_ref() }.map_or(core::ptr::null(), |i| i.effective_params.as_ptr())
}

/// # Safety
/// `ptr` must be a valid `KernelInstance` pointer.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn kernel_effective_lanes_ptr(ptr: *mut KernelInstance) -> *const f64 {
    unsafe { ptr.as_ref() }.map_or(core::ptr::null(), |i| i.effective_lanes.as_ptr())
}

/// # Safety
/// `ptr` must be a valid `KernelInstance` pointer.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn kernel_actual_ptr(ptr: *mut KernelInstance) -> *const f64 {
    unsafe { ptr.as_ref() }.map_or(core::ptr::null(), |i| i.actual_params.as_ptr())
}

/// # Safety
/// `ptr` must be a valid `KernelInstance` pointer.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn kernel_mod_depths_ptr(ptr: *mut KernelInstance) -> *mut f64 {
    unsafe { ptr.as_mut() }.map_or(core::ptr::null_mut(), |i| i.mod_depths.as_mut_ptr())
}

/// # Safety
/// `ptr` must be a valid `KernelInstance` pointer.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn kernel_mod_activity_ptr(ptr: *mut KernelInstance) -> *const f64 {
    unsafe { ptr.as_ref() }.map_or(core::ptr::null(), |i| i.mod_activity.as_ptr())
}

/// # Safety
/// `ptr` must be a valid `KernelInstance` pointer.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn kernel_regs_v4_ptr(ptr: *mut KernelInstance) -> *mut f64 {
    unsafe { ptr.as_mut() }.map_or(core::ptr::null_mut(), |i| {
        i.regs_v4.as_mut_ptr() as *mut f64
    })
}

/// # Safety
/// `ptr` must be a valid `KernelInstance` pointer.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn kernel_regs_s1_ptr(ptr: *mut KernelInstance) -> *mut f64 {
    unsafe { ptr.as_mut() }.map_or(core::ptr::null_mut(), |i| i.regs_s1.as_mut_ptr())
}

/// # Safety
/// `ptr` must be a valid `KernelInstance` pointer.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn kernel_state_slot_ptr(ptr: *mut KernelInstance, slot: usize) -> *mut f64 {
    unsafe { ptr.as_mut() }
        .and_then(|i| i.state_slots.get_mut(slot))
        .map_or(core::ptr::null_mut(), |s| s.data.as_mut_ptr())
}

/// # Safety
/// `ptr` must be a valid `KernelInstance` pointer.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn kernel_state_slot_len(ptr: *mut KernelInstance, slot: usize) -> usize {
    unsafe { ptr.as_ref() }
        .and_then(|i| i.state_slots.get(slot))
        .map_or(0, |s| s.data.len())
}

/// # Safety
/// `ptr` must be a valid `KernelInstance` pointer.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn kernel_out_l_ptr(ptr: *mut KernelInstance) -> *const f32 {
    unsafe { ptr.as_ref() }.map_or(core::ptr::null(), |i| i.out_l.as_ptr())
}

/// # Safety
/// `ptr` must be a valid `KernelInstance` pointer.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn kernel_out_r_ptr(ptr: *mut KernelInstance) -> *const f32 {
    unsafe { ptr.as_ref() }.map_or(core::ptr::null(), |i| i.out_r.as_ptr())
}

/// # Safety
/// `ptr` must be a valid `KernelInstance` pointer.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn kernel_out_l_f64_ptr(ptr: *mut KernelInstance) -> *const f64 {
    unsafe { ptr.as_ref() }.map_or(core::ptr::null(), |i| i.out_l_f64.as_ptr())
}

/// # Safety
/// `ptr` must be a valid `KernelInstance` pointer.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn kernel_out_r_f64_ptr(ptr: *mut KernelInstance) -> *const f64 {
    unsafe { ptr.as_ref() }.map_or(core::ptr::null(), |i| i.out_r_f64.as_ptr())
}

/// # Safety
/// `ptr` must be a valid `KernelInstance` pointer.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn kernel_alloc_slab(
    ptr: *mut KernelInstance,
    slab_id: u32,
    channels: u32,
    sample_rate: f64,
    frames: usize,
) -> *mut f32 {
    unsafe { ptr.as_mut() }.map_or(core::ptr::null_mut(), |i| {
        i.alloc_slab(slab_id, channels, sample_rate, frames)
    })
}

/// # Safety
/// `ptr` must be a valid `KernelInstance` pointer.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn kernel_free_slab(ptr: *mut KernelInstance, slab_id: u32) {
    if let Some(inst) = unsafe { ptr.as_mut() } {
        inst.free_slab(slab_id);
    }
}

/// # Safety
/// `ptr` must be a valid `KernelInstance` pointer.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn kernel_render(ptr: *mut KernelInstance, frames: usize) {
    if let Some(inst) = unsafe { ptr.as_mut() } {
        inst.render(frames);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::opcodes::*;
    use alloc::vec;

    #[test]
    fn transcendental_accuracy_meets_f64_audio_floor() {
        for i in -400..=400 {
            let turns = (i as f64) * 0.005;
            let s = math::sin_turns_s(turns);
            let c = math::cos_turns_s(turns);
            let ref_s = (turns * core::f64::consts::TAU).sin();
            let ref_c = (turns * core::f64::consts::TAU).cos();
            assert!(
                (s - ref_s).abs() < 1e-14,
                "sin mismatch at {turns}: {s} vs {ref_s}"
            );
            assert!(
                (c - ref_c).abs() < 1e-14,
                "cos mismatch at {turns}: {c} vs {ref_c}"
            );
        }
        for i in -100..=100 {
            let x = (i as f64) * 0.08;
            let t = math::tanh_s(x);
            let ref_t = x.tanh();
            assert!(
                (t - ref_t).abs() < 1e-13,
                "tanh mismatch at {x}: {t} vs {ref_t}"
            );

            let e2 = math::exp2_s(x);
            let ref_e2 = x.exp2();
            let rel = (e2 - ref_e2).abs() / ref_e2.max(1e-20);
            assert!(rel < 1e-13, "exp2 rel err {rel} at {x}: {e2} vs {ref_e2}");

            let at = math::atan_s(x);
            let ref_at = x.atan();
            assert!(
                (at - ref_at).abs() < 1e-13,
                "atan mismatch at {x}: {at} vs {ref_at}"
            );
        }
        for i in 1..=200 {
            let x = (i as f64) * 0.25;
            let l2 = math::log2_s(x);
            let ref_l2 = x.log2();
            assert!(
                (l2 - ref_l2).abs() < 1e-13,
                "log2 mismatch at {x}: {l2} vs {ref_l2}"
            );
        }
    }

    #[test]
    fn vm_runs_multi_group_8_voice_phasor_and_preserves_state_across_retrace() {
        let mut inst = KernelInstance::new(48_000.0);
        let consts = vec![0.0_f64, 1.0, 0.5, 0.01];
        let build_words = || -> alloc::vec::Vec<u32> {
            vec![
                PROGRAM_MAGIC,
                1,
                0,
                3,
                2,
                8,
                1,
                1,
                1,
                0x0000_0001,
                0x0000_CAFE,
                1,
                4,
                0,
                0,
                TAPER_LINEAR,
                0,
                1,
                2,
                0,
                0,
                2,
                SEG_POLY_SAMPLE,
                0,
                0,
                4,
                OP_CONST_V4,
                0,
                3,
                OP_STATE_READ_V4,
                0,
                0,
                1,
                V4_BINARY_BASE + BINARY_ADD,
                1,
                0,
                2,
                OP_STATE_WRITE_V4,
                0,
                0,
                2,
                SEG_SHARED_SAMPLE,
                0,
                0,
                1,
                OP_REDUCE_V4_TO_S1,
                2,
                REDUCE_SUM,
                1,
            ]
        };
        assert!(inst.load_program(&build_words(), &consts));
        inst.render(10);
        assert!(
            (inst.regs_s1[1] - 0.8).abs() < 1e-14,
            "got {}",
            inst.regs_s1[1]
        );

        inst.set_param(0, 0.23);
        assert_eq!(inst.regs_s1[0], 0.23);

        assert!(inst.load_program(&build_words(), &consts));
        inst.render(1);
        assert!(
            (inst.regs_s1[1] - 0.88).abs() < 1e-14,
            "phase lost on retrace: {}",
            inst.regs_s1[1]
        );
    }

    #[test]
    fn zero_domain_catalog_identifiers_in_rust_kernel() {
        let sources: &[(&str, &str)] = &[
            ("alloc_wasm.rs", include_str!("alloc_wasm.rs")),
            ("math.rs", include_str!("math.rs")),
            ("opcodes.rs", include_str!("opcodes.rs")),
            ("simd.rs", include_str!("simd.rs")),
            ("vm.rs", include_str!("vm.rs")),
            ("solvers/mod.rs", include_str!("solvers/mod.rs")),
            ("solvers/filters.rs", include_str!("solvers/filters.rs")),
            ("solvers/delays.rs", include_str!("solvers/delays.rs")),
            ("solvers/modal.rs", include_str!("solvers/modal.rs")),
            ("solvers/convolver.rs", include_str!("solvers/convolver.rs")),
            ("solvers/sampler.rs", include_str!("solvers/sampler.rs")),
            ("solvers/routing.rs", include_str!("solvers/routing.rs")),
            ("opt.rs", include_str!("opt.rs")),
            ("opt_peel.rs", include_str!("opt_peel.rs")),
            ("fast_rec.rs", include_str!("fast_rec.rs")),
            ("rec_kernels.rs", include_str!("rec_kernels.rs")),
            ("rec_kernels_ext.rs", include_str!("rec_kernels_ext.rs")),
            ("block_vm.rs", include_str!("block_vm.rs")),
        ];
        // Prohibited Voltaflora module catalog IDs: Rust must remain a closed, domain-agnostic DSP hyperkernel.
        let banned_catalog_ids = [
            "mycelium",
            "trancegate",
            "stepseq",
            "cvseq",
            "seqswitch",
            "busclock",
            "stereofilter",
            "syncdelay",
            "bitcrush",
            "stutter",
            "pitchshift",
            "ringmod",
            "turing",
            "bernoulli",
            "membrane",
            "cavity",
            "flanger",
            "tremolo",
            "rotary",
            "voiceselect",
            "voicereduce",
            "gatereduce",
            "triggermerge",
            "stereosum",
            "chordread",
            "eventmap",
            "sendin",
            "sendout",
            "instout",
        ];
        for &(file, body) in sources {
            let lower = body.to_ascii_lowercase();
            for banned in banned_catalog_ids {
                assert!(
                    !lower.contains(banned),
                    "Domain catalog identifier '{banned}' leaked into Rust kernel file {file}"
                );
            }
        }
    }

    #[test]
    fn solver_primitives_filters_delays_convolver_modal_and_sampler_work() {
        use crate::solvers::{convolver, delays, filters, modal, routing, sampler};
        use crate::vm::SampleSlab;
        use alloc::collections::BTreeMap;
        use alloc::vec;

        // 1. Clean & ZDF SVF filter
        let mut svf_st = [0.0_f64; filters::SVF_ZDF_STRIDE];
        let (lp_clean, hi_clean, bp_clean, _) = filters::eval_svf_zdf_lane(
            &mut svf_st,
            48_000.0,
            filters::SvfZdfInputs {
                x: 0.8,
                cut_hz: 1_200.0,
                res_raw: 0.3,
                mode_f: 0.0,
                circuit_f: -1.0,
                warmth_f: 0.0,
            },
            true,
        );
        assert!(lp_clean.is_finite() && hi_clean.is_finite() && bp_clean.is_finite());
        assert!(lp_clean > 0.0);

        let mut zdf_st = [0.0_f64; filters::SVF_ZDF_STRIDE];
        for c in 0..4 {
            let (out, _, _, _) = filters::eval_svf_zdf_lane(
                &mut zdf_st,
                48_000.0,
                filters::SvfZdfInputs {
                    x: 0.5,
                    cut_hz: 1_500.0,
                    res_raw: 0.5,
                    mode_f: 0.0,
                    circuit_f: c as f64,
                    warmth_f: 0.4,
                },
                true,
            );
            assert!(out.is_finite());
        }

        // 2. Delay ring + FDN8 stereo diffuser
        let mut ring = vec![0.0_f64; 17];
        for i in 0..8 {
            delays::delay_write(&mut ring, 16, i as f64);
        }
        let d_lin = delays::delay_read(&ring, 16, 2.5, 0);
        assert!((d_lin - 5.5).abs() < 1e-12);

        let fdn_layout = delays::compute_fdn8_layout(48_000.0);
        let mut fdn_st = vec![0.0_f64; fdn_layout.total_f64];
        let mut energy = 0.0;
        for n in 0..3000 {
            let imp = if n == 0 { 1.0 } else { 0.0 };
            let (wl, wr) = delays::step_fdn8_lane(
                &mut fdn_st,
                48_000.0,
                &fdn_layout,
                imp,
                imp,
                0.0,
                1.5,
                0.25,
                1.0,
            );
            energy += wl * wl + wr * wr;
        }
        assert!(energy > 1e-4, "FDN8 produced energy={energy}");

        // 3. Uniform partitioned FFT convolver with Dirac IR
        let mut slabs = BTreeMap::new();
        slabs.insert(
            7_u32,
            SampleSlab {
                channels: 2,
                sample_rate: 48_000.0,
                frames: 4,
                data: vec![1.0_f32, 0.5_f32, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0],
            },
        );
        let mut conv = convolver::StereoConvolverInstance::new();
        conv.sync_slab(7, 1, slabs.get(&7));
        let mut sum_l = 0.0;
        let mut sum_r = 0.0;
        for n in 0..520 {
            let x = if n == 0 { 1.0 } else { 0.0 };
            let (yl, yr) = conv.step(x, x);
            sum_l += yl;
            sum_r += yr;
        }
        assert!((sum_l - 1.0).abs() < 1e-5, "convolver L sum={sum_l}");
        assert!((sum_r - 0.5).abs() < 1e-5, "convolver R sum={sum_r}");

        // 4. Modal bank + Hann DFT32
        let mut modal_st = [0.0_f64; 6];
        modal_st[2] = 0.999; // r * cos(w)
        modal_st[3] = 0.03; // r * sin(w)
        modal_st[4] = 1.0; // in_gain
        modal_st[5] = 1.0; // out_gain
        let (im0, _) = modal::step_modal_bank_lane(&mut modal_st, 1, 1.0, 0.0);
        let (im1, _) = modal::step_modal_bank_lane(&mut modal_st, 1, 0.0, 0.0);
        assert_eq!(im0, 0.0);
        assert!((im1 - 0.03).abs() < 1e-12);

        let mut frame_st = vec![0.0_f64; 258];
        let mut spec_st = vec![0.0_f64; 33];
        for i in 0..256 {
            let s = crate::math::sin_turns_s((4.0 * (i as f64)) / 256.0);
            modal::step_frame_push_s1(&mut frame_st, s);
            modal::step_hann_dft32_s1(&frame_st, &mut spec_st);
        }
        assert!(spec_st[3] > 0.4, "bin 4 peak={}", spec_st[3]);

        // 5. Sampler playback + masked lane reduction
        slabs.insert(
            9_u32,
            SampleSlab {
                channels: 1,
                sample_rate: 48_000.0,
                frames: 8,
                data: vec![0.5_f32; 8],
            },
        );
        let mut smp_st = [0.0_f64; sampler::SAMPLER_STATE_STRIDE];
        let mut smp_cfg = [0.0_f64; 14];
        smp_cfg[2] = 9.0;
        let mut rr = 0.0;
        let inp = sampler::SamplePlayInputs {
            trig: 1.0,
            gate: 1.0,
            attack: 1.0,
            pitch: 60.0,
            vel: 1.0,
            start_cv: 0.0,
            rate_cv: 48_000.0,
            select_cv: 0.0,
            sample_lock_slab: -1.0,
            p_start: 0.0,
            p_end: 1.0,
            p_root: 60.0,
            p_fine: 0.0,
            p_attack: 0.0,
            p_release: 10.0,
            p_gain: 1.0,
            p_pan: 0.0,
            p_mode: 0.0,
            p_reverse: 0.0,
            p_tracking: 1.0,
            p_dynamics: 0.0,
            p_blend: 0.0,
            p_crossfade: 0.0,
            p_damper: 0.0,
        };
        let (sl, sr_out, _, _) = sampler::step_sample_play_lane(
            &mut smp_st,
            &smp_cfg,
            &mut rr,
            &slabs,
            48_000.0,
            true,
            &inp,
        );
        assert!((sl - 0.5).abs() < 1e-6 && (sr_out - 0.5).abs() < 1e-6);

        let all_v4 = [
            crate::simd::F64x4::new(10.0, 20.0, 30.0, 40.0), // reg 0: values
            crate::simd::F64x4::new(1.0, 0.0, 1.0, 0.0),     // reg 1: gates
        ];
        let (mean_held, _) = routing::reduce_masked_lanes(
            &all_v4,
            2,
            4,
            routing::ReduceMaskedSpec {
                src_reg: 0,
                gate_reg: 1,
                key_reg: 0,
                mode: 0,
                arg: 0,
            },
        );
        assert!((mean_held - 20.0).abs() < 1e-12);
    }

    #[test]
    fn unified_segment_flag_survives_second_merge_after_tick16_hoist() {
        let mut inst = KernelInstance::new(48_000.0);
        let consts = vec![0.0_f64, 1.0, 0.25];
        let words = vec![
            PROGRAM_MAGIC,
            1, // num_params
            0, // num_mods
            2, // num_v4
            4, // num_s1
            3, // active_lanes (1 SIMD group, 3 voices)
            3, // out_l_reg = S1[3]
            3, // out_r_reg = S1[3]
            2, // 2 state slots (6 words each: key_lo, key_hi, is_poly, stride, init_off, init_len)
            0x0000_0001,
            0x0000_1111,
            0,
            1,
            0,
            0,
            0x0000_0001,
            0x0000_2222,
            0,
            1,
            0,
            0,
            // param 0 (5 words: flags, min_idx, max_idx, base_idx, out_reg=S1[0])
            TAPER_LINEAR,
            0,
            1,
            2,
            0,
            // mod_routes group_count = 0
            0,
            // 4 segments: shared-sample, shared-tick16, shared-sample, poly-sample
            4,
            SEG_SHARED_SAMPLE,
            0,
            0,
            2,
            OP_STATE_READ_S1,
            0,
            0,
            1,
            OP_STATE_WRITE_S1,
            0,
            0,
            1,
            SEG_SHARED_TICK16,
            0,
            0,
            1,
            OP_STATE_WRITE_S1,
            1,
            0,
            0,
            SEG_SHARED_SAMPLE,
            0,
            0,
            1,
            S1_BINARY_BASE + BINARY_ADD,
            0,
            1,
            2,
            SEG_POLY_SAMPLE,
            0,
            0,
            2,
            OP_SPLAT_S1_TO_V4,
            2,
            0,
            OP_REDUCE_V4_TO_S1,
            0,
            REDUCE_SUM,
            3,
        ];
        assert!(inst.load_program(&words, &consts));
        assert!(
            inst.segments.iter().any(|s| !s.tick16 && s.unified),
            "expected post-hoist merged sample segment to retain unified=true"
        );
        inst.render(64);
        assert!(
            (inst.out_l_f64[0] - 0.75).abs() < 1e-12,
            "expected 3 * 0.25 = 0.75, got {}",
            inst.out_l_f64[0]
        );
    }
}
