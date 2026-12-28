import {
  assertRigName,
  BENCH_KINDS,
  emptyRig,
  hasRigContent,
  validateProjectRig,
  type BenchKind,
  type ProjectRig,
  type RigPatch,
  type TransitionProfile,
} from "../rig/model";
import { parseJSON } from "./documents";

export interface RigLineEntry {
  lineNum: number;
  text: string;
}

const RIG_HEADER_RE = /^(?:Bench|Transition|State|Cue|Layer)(?:\s|$)/i;
const BENCH_PREFIX_RE = /^Bench\s+(\S+)\s+/i;
const RECORD_PREFIX_RE = /^(Transition|State|Cue|Layer)\s+/i;
const VOLTAFLORA_HEADER_RE = /^Voltaflora \w+ 1 /i;
const BENCH_KIND_SET = new Set<string>(BENCH_KINDS);

type RecordSection = "transitions" | "states" | "cues" | "layers";

const RECORD_SECTIONS: Record<string, { section: RecordSection; label: string }> = {
  transition: { section: "transitions", label: "transition" },
  state: { section: "states", label: "state" },
  cue: { section: "cues", label: "cue" },
  layer: { section: "layers", label: "layer" },
};

interface BenchBlock {
  kind: BenchKind;
  id: string;
  lineNum: number;
  body: string[];
}

export function isRigHeader(line: string): boolean {
  return RIG_HEADER_RE.test(line);
}

export function collectRigEntries(lines: readonly string[], startIndex: number): RigLineEntry[] {
  const entries: RigLineEntry[] = [];
  for (let i = startIndex; i < lines.length; i++) {
    const text = lines[i].trim();
    if (!text || text.startsWith("#")) continue;
    entries.push({ lineNum: i + 1, text });
  }
  return entries;
}

function stripBenchBody(docText: string): string[] {
  const raw = docText.replace(/\r\n/g, "\n").split("\n");
  const out: string[] = [];
  let strippedHeader = false;
  for (const line of raw) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    if (!strippedHeader && VOLTAFLORA_HEADER_RE.test(trimmed)) {
      strippedHeader = true;
      continue;
    }
    out.push(trimmed);
  }
  return out;
}

function writeRecordSection(
  lines: string[],
  keyword: string,
  records: Record<string, unknown>
): void {
  const keys = Object.keys(records).sort();
  if (keys.length === 0) return;
  lines.push("");
  for (const name of keys) {
    lines.push(`${keyword} ${JSON.stringify(name)} ${JSON.stringify(records[name])}`);
  }
}

export function writeRigSections(lines: string[], rig?: ProjectRig | null): void {
  if (!rig || !hasRigContent(rig)) return;
  for (const kind of BENCH_KINDS) {
    const bucket = rig.bench[kind];
    for (const id of Object.keys(bucket).sort()) {
      lines.push("", `Bench ${kind} ${JSON.stringify(id)}`, ...stripBenchBody(bucket[id]));
    }
  }
  writeRecordSection(lines, "Transition", rig.transitions);
  writeRecordSection(lines, "State", rig.states);
  writeRecordSection(lines, "Cue", rig.cues);
  writeRecordSection(lines, "Layer", rig.layers);
}

function parseQuotedPrefix(rest: string): [string, string] {
  if (!rest.startsWith('"')) throw Error('Expected a quoted name ("...")');
  let i = 1;
  while (i < rest.length) {
    const ch = rest[i];
    if (ch === "\\") {
      i += 2;
      continue;
    }
    if (ch === '"') {
      const name = parseJSON(rest.slice(0, i + 1));
      if (typeof name !== "string") throw Error("Expected a string name");
      return [name, rest.slice(i + 1).trim()];
    }
    i++;
  }
  throw Error("Unterminated quoted name");
}

function parseBenchHeader(line: string, lineNum: number, rig: ProjectRig): BenchBlock {
  const match = BENCH_PREFIX_RE.exec(line);
  if (!match) throw Error('Expected Bench <kind> "<id>"');
  const kind = match[1].toLowerCase();
  if (!BENCH_KIND_SET.has(kind)) throw Error(`Unknown bench kind "${match[1]}"`);
  const rest = line.slice(match[0].length).trim();
  const [id, trailing] = parseQuotedPrefix(rest);
  if (trailing) throw Error(`Unexpected text after Bench ${kind} id`);
  const benchKind = kind as BenchKind;
  assertRigName(id, `bench ${benchKind}`);
  if (id === "$base") throw Error('Bench id "$base" is reserved');
  if (Object.hasOwn(rig.bench[benchKind], id)) {
    throw Error(`Duplicate bench ${benchKind} "${id}"`);
  }
  return { kind: benchKind, id, lineNum, body: [] };
}

function parseRecordHeader(line: string, rig: ProjectRig): void {
  const match = RECORD_PREFIX_RE.exec(line);
  if (!match) throw Error('Expected <Header> "<name>" <json>');
  const meta = RECORD_SECTIONS[match[1].toLowerCase()];
  const rest = line.slice(match[0].length).trim();
  const [name, jsonText] = parseQuotedPrefix(rest);
  assertRigName(name, meta.label);
  if (!jsonText) throw Error(`Expected JSON object for ${meta.label} "${name}"`);
  const target = rig[meta.section] as Record<string, unknown>;
  if (Object.hasOwn(target, name)) throw Error(`Duplicate ${meta.label} "${name}"`);
  const payload = parseJSON(jsonText);
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    throw Error(`Expected JSON object for ${meta.label} "${name}"`);
  }
  target[name] = payload as TransitionProfile | RigPatch;
}

function flushBenchBlock(
  rig: ProjectRig,
  block: BenchBlock,
  readSubDoc: (text: string) => unknown
): void {
  const header = `Voltaflora ${block.kind} 1 ${JSON.stringify(block.id)}`;
  const docText = block.body.length > 0 ? `${header}\n${block.body.join("\n")}\n` : `${header}\n`;
  try {
    readSubDoc(docText);
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    throw Error(`Line ${block.lineNum} · Bench ${block.kind} "${block.id}": ${message}`);
  }
  rig.bench[block.kind][block.id] = docText;
}

function handleRigHeader(entry: RigLineEntry, rig: ProjectRig): BenchBlock | null {
  try {
    if (/^Bench(?:\s|$)/i.test(entry.text)) {
      return parseBenchHeader(entry.text, entry.lineNum, rig);
    }
    parseRecordHeader(entry.text, rig);
    return null;
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    throw Error(`Line ${entry.lineNum} · ${message}`);
  }
}

export function parseRigLines(
  entries: ReadonlyArray<RigLineEntry>,
  readSubDoc: (text: string) => unknown
): ProjectRig {
  const rig = emptyRig();
  let activeBench: BenchBlock | null = null;
  for (const entry of entries) {
    if (isRigHeader(entry.text)) {
      if (activeBench) flushBenchBlock(rig, activeBench, readSubDoc);
      activeBench = handleRigHeader(entry, rig);
      continue;
    }
    if (!activeBench) {
      throw Error(
        `Line ${entry.lineNum} · Unexpected line outside Bench block: ${entry.text.slice(0, 60)}`
      );
    }
    activeBench.body.push(entry.text);
  }
  if (activeBench) flushBenchBlock(rig, activeBench, readSubDoc);
  validateProjectRig(rig);
  return rig;
}
