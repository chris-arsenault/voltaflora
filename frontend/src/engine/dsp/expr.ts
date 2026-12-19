// Compile-time Pratt expression parser for `dsp` tagged-template equations.
// Parses mathematical notation once at graph-trace time into flat SIMD hyperkernel opcodes,
// folding literal constants and fusing `a * b + c` into single FMA instructions.

import { BINARY_MUL, CMP_NE, TERNARY_FMA, UNARY_NEG } from "../../audio/wasmAbi";
import {
  BIN_PRECEDENCE,
  BINARY_CALL_ALIASES,
  BINARY_OPCODES,
  CMP_CODES,
  CONSTANTS,
  evalConstCmp,
  FOLD_BINARY,
  simplifyBinaryIdentity,
  SINGLE_OPS,
  TERNARY_CALL_CODES,
  TWO_CHAR_OPS,
  UNARY_CALLS,
} from "./exprTables";
import type { ProgramBuilder } from "./program";
import type { DspArg, DspTemplateTag, Expr, SignalExpr } from "./types";

type Token =
  | { kind: "num"; value: number }
  | { kind: "slot"; index: number }
  | { kind: "id"; name: string }
  | { kind: "op"; text: string }
  | { kind: "eof" };

type AstNode =
  | { kind: "lit"; value: number }
  | { kind: "ref"; expr: Expr }
  | { kind: "unary"; op: string; arg: AstNode }
  | { kind: "binary"; op: string; left: AstNode; right: AstNode }
  | { kind: "cmp"; cmp: number; left: AstNode; right: AstNode }
  | { kind: "ternary"; cond: AstNode; ifTrue: AstNode; ifFalse: AstNode }
  | { kind: "call"; name: string; args: AstNode[] };

const NUM_RE = /^\d*\.?\d+(?:[eE][+-]?\d+)?/;
const ID_RE = /^[A-Za-z_]\w*/;

function tokenizeSegment(chunk: string, out: Token[]): void {
  let i = 0;
  while (i < chunk.length) {
    const ch = chunk[i];
    if (ch <= " ") {
      i++;
      continue;
    }
    const pair = chunk.slice(i, i + 2);
    if (TWO_CHAR_OPS.has(pair)) {
      out.push({ kind: "op", text: pair });
      i += 2;
      continue;
    }
    if (SINGLE_OPS.has(ch)) {
      out.push({ kind: "op", text: ch });
      i++;
      continue;
    }
    i += readRegexToken(chunk.slice(i), out);
  }
}

function readRegexToken(rest: string, out: Token[]): number {
  const numMatch = NUM_RE.exec(rest);
  if (numMatch) {
    out.push({ kind: "num", value: Number(numMatch[0]) });
    return numMatch[0].length;
  }
  const idMatch = ID_RE.exec(rest);
  if (idMatch) {
    out.push({ kind: "id", name: idMatch[0] });
    return idMatch[0].length;
  }
  throw new Error(`Unexpected token in dsp expression near "${rest.slice(0, 16)}"`);
}

function tokenizeTemplate(strings: TemplateStringsArray, argCount: number): Token[] {
  const tokens: Token[] = [];
  for (let i = 0; i < strings.length; i++) {
    tokenizeSegment(strings[i], tokens);
    if (i < argCount) tokens.push({ kind: "slot", index: i });
  }
  tokens.push({ kind: "eof" });
  return tokens;
}

class PrattParser {
  private pos = 0;
  constructor(
    private readonly tokens: Token[],
    private readonly args: DspArg[]
  ) {}

  private peek(): Token {
    return this.tokens[this.pos];
  }

  private next(): Token {
    return this.tokens[this.pos++];
  }

  private isOp(text: string): boolean {
    const t = this.peek();
    return t.kind === "op" && t.text === text;
  }

  private expectOp(text: string): void {
    const tok = this.next();
    if (tok.kind !== "op" || tok.text !== text) {
      throw new Error(`Expected "${text}" in dsp expression`);
    }
  }

  parseFull(): AstNode {
    const root = this.parseExpr(0);
    if (this.peek().kind !== "eof") {
      throw new Error("Unexpected trailing tokens in dsp expression");
    }
    return root;
  }

  private parseCallArgs(): AstNode[] {
    this.expectOp("(");
    if (this.isOp(")")) {
      this.next();
      return [];
    }
    const list: AstNode[] = [this.parseExpr(0)];
    while (this.isOp(",")) {
      this.next();
      list.push(this.parseExpr(0));
    }
    this.expectOp(")");
    return list;
  }

  private parseIdentifier(name: string): AstNode {
    if (this.isOp("(")) {
      return { kind: "call", name, args: this.parseCallArgs() };
    }
    if (Object.hasOwn(CONSTANTS, name)) {
      return { kind: "lit", value: CONSTANTS[name] };
    }
    throw new Error(`Unknown identifier "${name}" in dsp expression`);
  }

  private parseOpPrimary(text: string): AstNode {
    if (text === "-" || text === "+") {
      const inner = this.parseExpr(35);
      return text === "+" ? inner : { kind: "unary", op: "-", arg: inner };
    }
    if (text === "(") {
      const inner = this.parseExpr(0);
      this.expectOp(")");
      return inner;
    }
    throw new Error(`Unexpected operator "${text}" in dsp expression`);
  }

  private parsePrimary(): AstNode {
    const tok = this.next();
    if (tok.kind === "num") return { kind: "lit", value: tok.value };
    if (tok.kind === "slot") {
      const arg = this.args[tok.index];
      if (typeof arg === "number") return { kind: "lit", value: arg };
      if (!arg.isParam && arg.constValue !== undefined) {
        return { kind: "lit", value: arg.constValue };
      }
      return { kind: "ref", expr: arg };
    }
    if (tok.kind === "id") return this.parseIdentifier(tok.name);
    if (tok.kind === "op") return this.parseOpPrimary(tok.text);
    throw new Error("Expected operand in dsp expression");
  }

  parseExpr(minBp: number): AstNode {
    let lhs = this.parsePrimary();
    while (true) {
      const tok = this.peek();
      if (tok.kind !== "op") break;
      if (tok.text === "?" && minBp <= 5) {
        this.next();
        const ifTrue = this.parseExpr(0);
        this.expectOp(":");
        lhs = { kind: "ternary", cond: lhs, ifTrue, ifFalse: this.parseExpr(5) };
        continue;
      }
      const prec = BIN_PRECEDENCE[tok.text];
      if (!prec || prec[0] < minBp) break;
      this.next();
      const rhs = this.parseExpr(prec[1]);
      const cmp = CMP_CODES[tok.text];
      lhs =
        cmp === undefined
          ? { kind: "binary", op: tok.text, left: lhs, right: rhs }
          : { kind: "cmp", cmp, left: lhs, right: rhs };
    }
    return lhs;
  }
}

function lowerCall(b: ProgramBuilder, name: string, args: AstNode[]): number | Expr {
  const unary = UNARY_CALLS[name];
  if (unary && args.length === 1) {
    const a0 = lowerNode(b, args[0]);
    return typeof a0 === "number" ? unary[1](a0) : b.emitUnary(unary[0], a0);
  }
  const binAlias = BINARY_CALL_ALIASES[name];
  if (binAlias && args.length === 2) {
    return lowerBinary(b, binAlias, args[0], args[1]);
  }
  const ternCode = TERNARY_CALL_CODES[name];
  if (ternCode !== undefined && args.length === 3) {
    const x = b.coerceArg(lowerNode(b, args[0]));
    const y = b.coerceArg(lowerNode(b, args[1]));
    const z = b.coerceArg(lowerNode(b, args[2]));
    return b.emitTernary(ternCode, x, y, z);
  }
  if (name === "select" && args.length === 3) {
    return lowerTernary(b, args[0], args[1], args[2]);
  }
  throw new Error(`Unsupported dsp function "${name}" with ${args.length} arguments`);
}

function tryFuseFma(
  b: ProgramBuilder,
  leftNode: AstNode,
  rightNode: AstNode
): number | Expr | null {
  if (leftNode.kind !== "binary" || leftNode.op !== "*") return null;
  const a = lowerNode(b, leftNode.left);
  const c = lowerNode(b, leftNode.right);
  const d = lowerNode(b, rightNode);
  if (typeof a === "number" && typeof c === "number" && typeof d === "number") {
    return a * c + d;
  }
  if (a === 0 || c === 0) return d;
  if (d === 0) {
    return (
      simplifyBinaryIdentity(b, "*", a, c) ??
      b.emitBinary(BINARY_MUL, b.coerceArg(a), b.coerceArg(c))
    );
  }
  return b.emitTernary(TERNARY_FMA, b.coerceArg(a), b.coerceArg(c), b.coerceArg(d));
}

function lowerBinary(
  b: ProgramBuilder,
  op: string,
  leftNode: AstNode,
  rightNode: AstNode
): number | Expr {
  if (op === "+") {
    const fused = tryFuseFma(b, leftNode, rightNode);
    if (fused !== null) return fused;
  }
  const l = lowerNode(b, leftNode);
  const r = lowerNode(b, rightNode);
  if (typeof l === "number" && typeof r === "number") return FOLD_BINARY[op](l, r);
  const simplified = simplifyBinaryIdentity(b, op, l, r);
  if (simplified !== null) return simplified;
  return b.emitBinary(BINARY_OPCODES[op], b.coerceArg(l), b.coerceArg(r));
}

function lowerTernary(
  b: ProgramBuilder,
  cond: AstNode,
  ifTrue: AstNode,
  ifFalse: AstNode
): number | Expr {
  if (cond.kind === "cmp") {
    const l = lowerNode(b, cond.left);
    const r = lowerNode(b, cond.right);
    if (typeof l === "number" && typeof r === "number") {
      return evalConstCmp(cond.cmp, l, r) ? lowerNode(b, ifTrue) : lowerNode(b, ifFalse);
    }
    return b.emitSelect(
      cond.cmp,
      b.coerceArg(l),
      b.coerceArg(r),
      b.coerceArg(lowerNode(b, ifTrue)),
      b.coerceArg(lowerNode(b, ifFalse))
    );
  }
  const c = lowerNode(b, cond);
  if (typeof c === "number") return c === 0 ? lowerNode(b, ifFalse) : lowerNode(b, ifTrue);
  return b.emitSelect(
    CMP_NE,
    c,
    b.constExpr(0, c.poly),
    b.coerceArg(lowerNode(b, ifTrue)),
    b.coerceArg(lowerNode(b, ifFalse))
  );
}

function lowerUnary(b: ProgramBuilder, arg: AstNode): number | Expr {
  const v = lowerNode(b, arg);
  return typeof v === "number" ? -v : b.emitUnary(UNARY_NEG, v);
}

function lowerCmp(b: ProgramBuilder, cmp: number, left: AstNode, right: AstNode): number | Expr {
  const l = lowerNode(b, left);
  const r = lowerNode(b, right);
  if (typeof l === "number" && typeof r === "number") return evalConstCmp(cmp, l, r) ? 1 : 0;
  return b.emitSelect(cmp, b.coerceArg(l), b.coerceArg(r), b.constExpr(1), b.constExpr(0));
}

function lowerNode(b: ProgramBuilder, node: AstNode): number | Expr {
  if (node.kind === "lit") return node.value;
  if (node.kind === "ref") return node.expr;
  if (node.kind === "unary") return lowerUnary(b, node.arg);
  if (node.kind === "binary") return lowerBinary(b, node.op, node.left, node.right);
  if (node.kind === "cmp") return lowerCmp(b, node.cmp, node.left, node.right);
  if (node.kind === "ternary") return lowerTernary(b, node.cond, node.ifTrue, node.ifFalse);
  return lowerCall(b, node.name, node.args);
}

const dspTagBuilders = new WeakMap<DspTemplateTag, ProgramBuilder>();

export function getBuilderForDsp(dsp: DspTemplateTag): ProgramBuilder | undefined {
  return dspTagBuilders.get(dsp);
}

export function createDspTag(builder: ProgramBuilder): DspTemplateTag {
  const tag: DspTemplateTag = (strings: TemplateStringsArray, ...args: DspArg[]): SignalExpr => {
    const tokens = tokenizeTemplate(strings, args.length);
    const ast = new PrattParser(tokens, args).parseFull();
    const lowered = lowerNode(builder, ast);
    const expr = typeof lowered === "number" ? builder.constExpr(lowered) : lowered;
    return expr as SignalExpr;
  };
  dspTagBuilders.set(tag, builder);
  return tag;
}
