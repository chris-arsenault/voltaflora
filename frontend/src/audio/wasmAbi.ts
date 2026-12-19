// Shared binary program format and opcode constants mirroring crates/dsp-kernel/src/opcodes.rs.

export const PROGRAM_MAGIC = 0x56464432; // "VFD2"
export const MAX_VOICE_LANES = 32;

export const TAPER_LINEAR = 0;
export const TAPER_LOG = 1;
export const TAPER_SEND_GAIN = 2;
export const TAPER_FADER = 3;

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

export const OP_CONST_V4 = 0x0001;
export const OP_CONST_S1 = 0x0002;
export const OP_SPLAT_S1_TO_V4 = 0x0003;
export const OP_EXTRACT_LANE_TO_S1 = 0x0004;
export const OP_REDUCE_V4_TO_S1 = 0x0005;
export const OP_WRITE_LANE_FROM_S1 = 0x0006;
export const OP_VOICE_INDEX_V4 = 0x0007;
export const OP_JUMP_IF_LE_S1 = 0x0008;
export const OP_JUMP = 0x0009;

export const OP_STATE_READ_V4 = 0x0010;
export const OP_STATE_WRITE_V4 = 0x0011;
export const OP_STATE_READ_S1 = 0x0012;
export const OP_STATE_WRITE_S1 = 0x0013;
export const OP_NOISE_BIPOLAR_V4 = 0x0014;
export const OP_NOISE_BIPOLAR_S1 = 0x0015;
export const OP_STATE_INDEX_READ_V4 = 0x0016;
export const OP_STATE_INDEX_READ_S1 = 0x0017;
export const OP_STATE_INDEX_WRITE_S1 = 0x0018;

export const UNARY_MOVE = 0x00;
export const UNARY_NEG = 0x01;
export const UNARY_ABS = 0x02;
export const UNARY_SQRT = 0x03;
export const UNARY_FLOOR = 0x04;
export const UNARY_ROUND = 0x05;
export const UNARY_SIN_TURNS = 0x06;
export const UNARY_COS_TURNS = 0x07;
export const UNARY_SIN_RAD = 0x08;
export const UNARY_COS_RAD = 0x09;
export const UNARY_TAN_HALF_PI = 0x0a;
export const UNARY_TAN_RAD = 0x0b;
export const UNARY_ATAN = 0x0c;
export const UNARY_TANH = 0x0d;
export const UNARY_EXP2 = 0x0e;
export const UNARY_EXP = 0x0f;
export const UNARY_LOG2 = 0x10;
export const UNARY_LN = 0x11;
export const UNARY_LOG10 = 0x12;

export const BINARY_ADD = 0x00;
export const BINARY_SUB = 0x01;
export const BINARY_MUL = 0x02;
export const BINARY_DIV = 0x03;
export const BINARY_MIN = 0x04;
export const BINARY_MAX = 0x05;
export const BINARY_POW = 0x06;
export const BINARY_REM_EUCLID = 0x07;

export const TERNARY_FMA = 0x00;
export const TERNARY_CLAMP = 0x01;
export const TERNARY_LERP = 0x02;

export const CMP_EQ = 0x00;
export const CMP_NE = 0x01;
export const CMP_LT = 0x02;
export const CMP_LE = 0x03;
export const CMP_GT = 0x04;
export const CMP_GE = 0x05;

export const V4_UNARY_BASE = 0x0100;
export const V4_BINARY_BASE = 0x0140;
export const V4_TERNARY_BASE = 0x0180;
export const V4_SELECT_BASE = 0x01c0;

export const S1_UNARY_BASE = 0x0200;
export const S1_BINARY_BASE = 0x0240;
export const S1_TERNARY_BASE = 0x0280;
export const S1_SELECT_BASE = 0x02c0;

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
export const OP_HANN_DFT32_S1 = 0x031c;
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

export interface DspWasmExports extends WebAssembly.Exports {
  memory: WebAssembly.Memory;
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
  kernel_prepare_end_sync(ptr: number, pairCount: number): void;
  kernel_end_sync_ptr(ptr: number): number;
  kernel_commit_end_sync(ptr: number, pairCount: number): void;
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
}
