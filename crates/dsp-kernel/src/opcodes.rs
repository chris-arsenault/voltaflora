//! Shared binary program format and opcode constants for the DSP hyperkernel.
//! Domain-agnostic by construction: contains zero synth/effect catalog identifiers.

pub const PROGRAM_MAGIC: u32 = 0x5646_4433; // "VFD3" (solver segments; arithmetic is emitted as WASM)
pub const MAX_VOICE_LANES: usize = 32;
pub const MAX_VOICE_GROUPS: usize = MAX_VOICE_LANES / 4;

// Parameter tapers (matches frontend/src/engine/values.ts)
pub const TAPER_LINEAR: u32 = 0;
pub const TAPER_LOG: u32 = 1;
pub const TAPER_SEND_GAIN: u32 = 2;
pub const TAPER_FADER: u32 = 3;
pub const TAPER_QUAD: u32 = 4;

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

// Cross-voice reduction modes for `kernel_reduce_voices`
pub const REDUCE_SUM: u32 = 0;
pub const REDUCE_EQUAL_POWER: u32 = 1; // sum / sqrt(N)
pub const REDUCE_MEAN: u32 = 2; // sum / N
pub const REDUCE_MAX: u32 = 3;
pub const REDUCE_MIN: u32 = 4;
pub const REDUCE_RMS: u32 = 5;
pub const REDUCE_COUNT_POS: u32 = 6;
pub const REDUCE_ANY_POS: u32 = 7;
pub const REDUCE_ALL_POS: u32 = 8;

// Domain-agnostic stateful DSP solver opcodes (0x0300..0x033F)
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
pub const OP_SPECTRUM_S1: u32 = 0x031C;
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
pub const OP_STFT_MORPH_V4: u32 = 0x0329;
pub const OP_STFT_MORPH_S1: u32 = 0x032A;
