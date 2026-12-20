// Intermediate ops traced from module maths and lowered to WASM by ./emit.
// Register operands come first and the destination register last unless noted in emit/registers.ts.

export const OP_SPLAT_S1_TO_V4 = 0x0003;
export const OP_EXTRACT_LANE_TO_S1 = 0x0004;
export const OP_REDUCE_V4_TO_S1 = 0x0005;
export const OP_WRITE_LANE_FROM_S1 = 0x0006;
export const OP_VOICE_INDEX_V4 = 0x0007;
export const OP_IF_GT_S1 = 0x0008;
export const OP_ELSE = 0x0009;
export const OP_END = 0x000a;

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
