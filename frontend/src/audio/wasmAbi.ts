// Shared binary program format and opcode constants mirroring crates/dsp-kernel/src/opcodes.rs.

export const PROGRAM_MAGIC = 0x56464433; // "VFD3"
export const MAX_VOICE_LANES = 32;

export const TAPER_LINEAR = 0;
export const TAPER_LOG = 1;
export const TAPER_SEND_GAIN = 2;
export const TAPER_FADER = 3;
export const TAPER_QUAD = 4;

export const MOD_SRC_BIPOLAR = 0;
export const MOD_SRC_UNIPOLAR = 1;
export const MOD_SRC_PITCH = 2;
export const MOD_SRC_VEL_RANGE = 3;
export const MOD_SRC_INTEGER = 4;
export const MOD_SRC_HZ = 5;

export const POLARITY_NATIVE = 0;
export const POLARITY_BIPOLAR = 1;
export const POLARITY_POSITIVE = 2;

export const SEG_SHARED_TICK16 = 1;
export const SEG_SHARED_SAMPLE = 2;
export const SEG_POLY_TICK16 = 3;
export const SEG_POLY_SAMPLE = 4;

export const REDUCE_SUM = 0;
export const REDUCE_EQUAL_POWER = 1;
export const REDUCE_MEAN = 2;
export const REDUCE_MAX = 3;
export const REDUCE_MIN = 4;
export const REDUCE_RMS = 5;
export const REDUCE_COUNT_POS = 6;
export const REDUCE_ANY_POS = 7;
export const REDUCE_ALL_POS = 8;

export const SOLVER_OPCODE_BASE = 0x0300;
export const OP_TABLE_LERP_V4 = 0x0301;
export const OP_TABLE_LERP_S1 = 0x0302;
export const OP_DELAY_READ_V4 = 0x0303;
export const OP_DELAY_READ_S1 = 0x0304;
export const OP_DELAY_WRITE_V4 = 0x0305;
export const OP_DELAY_WRITE_S1 = 0x0306;
export const OP_BIQUAD_V4 = 0x0307;
export const OP_BIQUAD_S1 = 0x0308;
export const OP_ALLPASS1_CHAIN_V4 = 0x0309;
export const OP_ALLPASS1_CHAIN_S1 = 0x030a;
export const OP_ALLPASS2_CHAIN_V4 = 0x030b;
export const OP_ALLPASS2_CHAIN_S1 = 0x030c;
export const OP_SVF_ZDF_V4 = 0x030d;
export const OP_SVF_ZDF_S1 = 0x030e;
export const OP_MODAL_BANK_V4 = 0x030f;
export const OP_MODAL_BANK_S1 = 0x0310;
export const OP_HARMONIC_BANK_V4 = 0x0311;
export const OP_HARMONIC_BANK_S1 = 0x0312;
export const OP_COUPLED_NET_V4 = 0x0313;
export const OP_COUPLED_NET_S1 = 0x0314;
export const OP_FDN8_V4 = 0x0315;
export const OP_FDN8_S1 = 0x0316;
export const OP_FFT_CONVOLVER_V4 = 0x0317;
export const OP_FFT_CONVOLVER_S1 = 0x0318;
export const OP_SAMPLE_PLAY_V4 = 0x0319;
export const OP_SAMPLE_PLAY_S1 = 0x031a;
export const OP_FRAME_PUSH_S1 = 0x031b;
export const OP_SPECTRUM_S1 = 0x031c;
export const OP_REDUCE_MASKED_V4_TO_S1 = 0x031d;
export const OP_PACK_ALL_LANES = 0x031e;
export const OP_PACK_HELD_LANES = 0x031f;
export const OP_EVENT_TRANSFORM_S1 = 0x0320;
export const OP_VOICE_ALLOCATE_V4 = 0x0321;
export const OP_SEQ_TIMER_S1 = 0x0322;
export const OP_SEQ_AXIS_S1 = 0x0323;
export const OP_CHORD_ARP_S1 = 0x0324;
export const OP_PIECEWISE_CURVE_V4 = 0x0325;
export const OP_PIECEWISE_CURVE_S1 = 0x0326;
export const OP_SHIFT_LFSR_V4 = 0x0327;
export const OP_SHIFT_LFSR_S1 = 0x0328;
export const OP_STFT_MORPH_V4 = 0x0329;
export const OP_STFT_MORPH_S1 = 0x032a;

export interface DspWasmExports extends WebAssembly.Exports {
  memory: WebAssembly.Memory;
  spectrum_input_ptr(): number;
  spectrum_analyze(): number;
  kernel_create(sampleRate: number): number;
  kernel_destroy(ptr: number): void;
  kernel_prepare_upload(ptr: number, wordLen: number, constLen: number): void;
  kernel_upload_words_ptr(ptr: number): number;
  kernel_upload_consts_ptr(ptr: number): number;
  kernel_load_program(ptr: number): number;
  kernel_set_param(ptr: number, idx: number, normValue: number): void;
  kernel_set_active_lanes(ptr: number, activeLanes: number, monitorLane: number): void;
  kernel_set_lane_idle_mask(ptr: number, idleMask: number): void;
  kernel_prepare_ext_stream(ptr: number, targetCount: number, maxFrames: number): void;
  kernel_ext_targets_ptr(ptr: number): number;
  kernel_commit_ext_targets(ptr: number, targetCount: number): void;
  kernel_ext_stream_ptr(ptr: number): number;
  kernel_set_ext_frames(ptr: number, frames: number): void;
  kernel_prepare_watch_stream(ptr: number, targetCount: number, maxFrames: number): void;
  kernel_watch_targets_ptr(ptr: number): number;
  kernel_commit_watch_targets(ptr: number, targetCount: number): void;
  kernel_watch_stream_ptr(ptr: number): number;
  kernel_params_ptr(ptr: number): number;
  kernel_baselines_ptr(ptr: number): number;
  kernel_use_baseline_ptr(ptr: number): number;
  kernel_effective_ptr(ptr: number): number;
  kernel_effective_lanes_ptr(ptr: number): number;
  kernel_actual_ptr(ptr: number): number;
  kernel_mod_depths_ptr(ptr: number): number;
  kernel_mod_activity_ptr(ptr: number): number;
  kernel_regs_v4_ptr(ptr: number): number;
  kernel_regs_s1_ptr(ptr: number): number;
  kernel_state_slot_ptr(ptr: number, slot: number): number;
  kernel_state_slot_len(ptr: number, slot: number): number;
  kernel_out_l_ptr(ptr: number): number;
  kernel_out_r_ptr(ptr: number): number;
  kernel_out_l_f64_ptr(ptr: number): number;
  kernel_out_r_f64_ptr(ptr: number): number;
  kernel_alloc_slab(
    ptr: number,
    slabId: number,
    channels: number,
    sampleRate: number,
    frames: number
  ): number;
  kernel_free_slab(ptr: number, slabId: number): void;
  kernel_render(ptr: number, frames: number): void;
  kernel_set_program(ptr: number, tableIndex: number): void;
  __indirect_function_table: WebAssembly.Table;
}
