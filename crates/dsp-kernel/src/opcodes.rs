//! Shared binary program format and opcode constants for the DSP hyperkernel.
//! Domain-agnostic by construction: contains zero synth/effect catalog identifiers.

pub const PROGRAM_MAGIC: u32 = 0x5646_4432; // "VFD2" (multi-group 1..32 voice SIMD)
pub const MAX_VOICE_LANES: usize = 32;
pub const MAX_VOICE_GROUPS: usize = MAX_VOICE_LANES / 4;

// Parameter tapers (matches frontend/src/engine/values.ts)
pub const TAPER_LINEAR: u32 = 0;
pub const TAPER_LOG: u32 = 1;
pub const TAPER_SEND_GAIN: u32 = 2;
pub const TAPER_FADER: u32 = 3;

// Modulation source domain response kinds (matches frontend/src/engine/bindings.ts)
pub const MOD_SRC_BIPOLAR: u32 = 0; // audio, cv (-1..1)
pub const MOD_SRC_UNIPOLAR: u32 = 1; // gate, trigger, simple velocity (0..1)
pub const MOD_SRC_PITCH: u32 = 2; // (v - center) / span clamped [-1, 1]
pub const MOD_SRC_VEL_RANGE: u32 = 3; // (v - low) / (high - low) clamped [0, 1]
pub const MOD_SRC_INTEGER: u32 = 4; // v / 32
pub const MOD_SRC_HZ: u32 = 5; // v / 20000

// Modulation polarity overrides
pub const POLARITY_NATIVE: u32 = 0;
pub const POLARITY_BIPOLAR: u32 = 1; // 0..1 -> 2*v - 1
pub const POLARITY_POSITIVE: u32 = 2; // -1..1 -> (v + 1)*0.5

// Segment execution rates & voice scopes
pub const SEG_SHARED_TICK16: u32 = 1;
pub const SEG_SHARED_SAMPLE: u32 = 2;
pub const SEG_POLY_TICK16: u32 = 3;
pub const SEG_POLY_SAMPLE: u32 = 4;

// Cross-voice reduction modes for OP_REDUCE_V4_TO_S1
pub const REDUCE_SUM: u32 = 0;
pub const REDUCE_EQUAL_POWER: u32 = 1; // sum / sqrt(N)
pub const REDUCE_MEAN: u32 = 2; // sum / N
pub const REDUCE_MAX: u32 = 3;
pub const REDUCE_MIN: u32 = 4;
pub const REDUCE_RMS: u32 = 5;
pub const REDUCE_COUNT_POS: u32 = 6;
pub const REDUCE_ANY_POS: u32 = 7;
pub const REDUCE_ALL_POS: u32 = 8;

// Constants & cross-width transfers
pub const OP_CONST_V4: u32 = 0x0001;
pub const OP_CONST_S1: u32 = 0x0002;
pub const OP_SPLAT_S1_TO_V4: u32 = 0x0003;
pub const OP_EXTRACT_LANE_TO_S1: u32 = 0x0004;
pub const OP_REDUCE_V4_TO_S1: u32 = 0x0005;
pub const OP_WRITE_LANE_FROM_S1: u32 = 0x0006;
pub const OP_VOICE_INDEX_V4: u32 = 0x0007; // writes [4*g, 4*g+1, 4*g+2, 4*g+3] into dst_v4
pub const OP_JUMP_IF_LE_S1: u32 = 0x0008; // if s1[lhs] <= s1[rhs] { pc += skip }
pub const OP_JUMP: u32 = 0x0009; // pc += skip

// Persistent state slots (survive structural graph re-traces by 64-bit state_key)
pub const OP_STATE_READ_V4: u32 = 0x0010;
pub const OP_STATE_WRITE_V4: u32 = 0x0011;
pub const OP_STATE_READ_S1: u32 = 0x0012;
pub const OP_STATE_WRITE_S1: u32 = 0x0013;
pub const OP_NOISE_BIPOLAR_V4: u32 = 0x0014;
pub const OP_NOISE_BIPOLAR_S1: u32 = 0x0015;
// Dynamic indexed read/write into a state slot: offset = base + floor(idx_reg)
pub const OP_STATE_INDEX_READ_V4: u32 = 0x0016;
pub const OP_STATE_INDEX_READ_S1: u32 = 0x0017;
pub const OP_STATE_INDEX_WRITE_S1: u32 = 0x0018;

// Unary opcodes (0x0100 + kind for V4, 0x0200 + kind for S1)
pub const UNARY_MOVE: u32 = 0x00;
pub const UNARY_NEG: u32 = 0x01;
pub const UNARY_ABS: u32 = 0x02;
pub const UNARY_SQRT: u32 = 0x03;
pub const UNARY_FLOOR: u32 = 0x04;
pub const UNARY_ROUND: u32 = 0x05;
pub const UNARY_SIN_TURNS: u32 = 0x06;
pub const UNARY_COS_TURNS: u32 = 0x07;
pub const UNARY_SIN_RAD: u32 = 0x08;
pub const UNARY_COS_RAD: u32 = 0x09;
pub const UNARY_TAN_HALF_PI: u32 = 0x0A;
pub const UNARY_TAN_RAD: u32 = 0x0B;
pub const UNARY_ATAN: u32 = 0x0C;
pub const UNARY_TANH: u32 = 0x0D;
pub const UNARY_EXP2: u32 = 0x0E;
pub const UNARY_EXP: u32 = 0x0F;
pub const UNARY_LOG2: u32 = 0x10;
pub const UNARY_LN: u32 = 0x11;
pub const UNARY_LOG10: u32 = 0x12;

// Binary opcodes (0x0140 + kind for V4, 0x0240 + kind for S1)
pub const BINARY_ADD: u32 = 0x00;
pub const BINARY_SUB: u32 = 0x01;
pub const BINARY_MUL: u32 = 0x02;
pub const BINARY_DIV: u32 = 0x03;
pub const BINARY_MIN: u32 = 0x04;
pub const BINARY_MAX: u32 = 0x05;
pub const BINARY_POW: u32 = 0x06;
pub const BINARY_REM_EUCLID: u32 = 0x07;

// Ternary & comparison-select opcodes (0x0180 + kind for V4, 0x0280 + kind for S1)
pub const TERNARY_FMA: u32 = 0x00; // a * b + c
pub const TERNARY_CLAMP: u32 = 0x01; // clamp(a, b, c)
pub const TERNARY_LERP: u32 = 0x02; // a + (b - a) * c

// Quaternary select opcodes (0x01C0 + kind for V4, 0x02C0 + kind for S1):
// if lhs <cmp> rhs { if_true } else { if_false }
pub const CMP_EQ: u32 = 0x00;
pub const CMP_NE: u32 = 0x01;
pub const CMP_LT: u32 = 0x02;
pub const CMP_LE: u32 = 0x03;
pub const CMP_GT: u32 = 0x04;
pub const CMP_GE: u32 = 0x05;

pub const V4_UNARY_BASE: u32 = 0x0100;
pub const V4_BINARY_BASE: u32 = 0x0140;
pub const V4_TERNARY_BASE: u32 = 0x0180;
pub const V4_SELECT_BASE: u32 = 0x01C0;

pub const S1_UNARY_BASE: u32 = 0x0200;
pub const S1_BINARY_BASE: u32 = 0x0240;
pub const S1_TERNARY_BASE: u32 = 0x0280;
pub const S1_SELECT_BASE: u32 = 0x02C0;

// Domain-agnostic stateful DSP solver opcodes (0x0300..0x033F)
pub const SOLVER_OPCODE_BASE: u32 = 0x0300;
pub const OP_TABLE_LERP_V4: u32 = 0x0301;
pub const OP_TABLE_LERP_S1: u32 = 0x0302;
pub const OP_DELAY_READ_V4: u32 = 0x0303;
pub const OP_DELAY_READ_S1: u32 = 0x0304;
pub const OP_DELAY_WRITE_V4: u32 = 0x0305;
pub const OP_DELAY_WRITE_S1: u32 = 0x0306;
pub const OP_BIQUAD_V4: u32 = 0x0307;
pub const OP_BIQUAD_S1: u32 = 0x0308;
pub const OP_ALLPASS1_CHAIN_V4: u32 = 0x0309;
pub const OP_ALLPASS1_CHAIN_S1: u32 = 0x030A;
pub const OP_ALLPASS2_CHAIN_V4: u32 = 0x030B;
pub const OP_ALLPASS2_CHAIN_S1: u32 = 0x030C;
pub const OP_SVF_ZDF_V4: u32 = 0x030D;
pub const OP_SVF_ZDF_S1: u32 = 0x030E;
pub const OP_MODAL_BANK_V4: u32 = 0x030F;
pub const OP_MODAL_BANK_S1: u32 = 0x0310;
pub const OP_HARMONIC_BANK_V4: u32 = 0x0311;
pub const OP_HARMONIC_BANK_S1: u32 = 0x0312;
pub const OP_COUPLED_NET_V4: u32 = 0x0313;
pub const OP_COUPLED_NET_S1: u32 = 0x0314;
pub const OP_FDN8_V4: u32 = 0x0315;
pub const OP_FDN8_S1: u32 = 0x0316;
pub const OP_FFT_CONVOLVER_V4: u32 = 0x0317;
pub const OP_FFT_CONVOLVER_S1: u32 = 0x0318;
pub const OP_SAMPLE_PLAY_V4: u32 = 0x0319;
pub const OP_SAMPLE_PLAY_S1: u32 = 0x031A;
pub const OP_FRAME_PUSH_S1: u32 = 0x031B;
pub const OP_HANN_DFT32_S1: u32 = 0x031C;
pub const OP_REDUCE_MASKED_V4_TO_S1: u32 = 0x031D;
pub const OP_PACK_ALL_LANES: u32 = 0x031E;
pub const OP_PACK_HELD_LANES: u32 = 0x031F;
pub const OP_EVENT_TRANSFORM_S1: u32 = 0x0320;
pub const OP_VOICE_ALLOCATE_V4: u32 = 0x0321;
pub const OP_SEQ_TIMER_S1: u32 = 0x0322;
pub const OP_SEQ_AXIS_S1: u32 = 0x0323;
pub const OP_CHORD_ARP_S1: u32 = 0x0324;
pub const OP_PIECEWISE_CURVE_V4: u32 = 0x0325;
pub const OP_PIECEWISE_CURVE_S1: u32 = 0x0326;
pub const OP_SHIFT_LFSR_V4: u32 = 0x0327;
pub const OP_SHIFT_LFSR_S1: u32 = 0x0328;
