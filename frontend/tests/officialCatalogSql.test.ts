import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "vitest";
import { fromBase64Url, gunzipText } from "../src/documents/agentGzip";
import { decomposeDocument, type ComponentRecord } from "../src/documents/componentGraph";
import { DOCUMENT_KINDS, type DocumentKind } from "../src/documents/documentKinds";
import {
  buildOfficialCatalogSeeds,
  type OfficialCatalogSeedItem,
} from "./fixtures/officialCatalog";

const here = fileURLToPath(new URL(".", import.meta.url));
const sqlPath = resolve(here, "../../db/migrations/003_gzip_agent_text.sql");

const BUILTIN_MODULES = new Set([
  "out",
  "instout",
  "fxin",
  "fxout",
  "strips",
  "summer",
  "sendin",
  "sendout",
  "kit",
]);

function sqlStr(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

function sqlHexBytea(bytes: Uint8Array): string {
  let hex = "";
  for (let i = 0; i < bytes.length; i++) hex += bytes[i].toString(16).padStart(2, "0");
  return `'\\x${hex}'::bytea`;
}

function sqlShaBytea(hex: string): string {
  return `'\\x${hex}'::bytea`;
}

function sqlTextArray(values: string[]): string {
  if (values.length === 0) return "ARRAY[]::text[]";
  return `ARRAY[${values.map(sqlStr).join(", ")}]::text[]`;
}

interface ParsedStats {
  modules: Set<string>;
  banks: Set<string>;
  instrumentCount: number;
  voiceCount: number;
  moduleCount: number;
  wireCount: number;
  modCount: number;
  padCount: number;
  bars: number;
  bpmX100: number;
  meterPacked: number;
  noteCount: number;
}

function recordModuleOrBank(cmd: string, rest: string, st: ParsedStats): void {
  const token = rest.split(/\s+/)[0] ?? "";
  if (cmd === "Add") {
    const slug = token.toLowerCase();
    if (slug && !BUILTIN_MODULES.has(slug)) {
      st.modules.add(slug);
      st.moduleCount++;
    }
    return;
  }
  const slug = token.replace(/^"|"$/g, "").toLowerCase();
  if (slug && !slug.startsWith("data:")) st.banks.add(slug);
}

const RACK_COUNTERS: Record<
  string,
  keyof Pick<ParsedStats, "wireCount" | "modCount" | "padCount">
> = {
  Connect: "wireCount",
  Map: "modCount",
  Pad: "padCount",
};

function applyRackCommand(cmd: string, rest: string, st: ParsedStats): void {
  if (cmd === "Add" || cmd === "Sample") {
    recordModuleOrBank(cmd, rest, st);
    return;
  }
  const field = RACK_COUNTERS[cmd];
  if (field) st[field]++;
}

const MUSIC_HANDLERS: Record<string, (rest: string, st: ParsedStats) => void> = {
  Voices: (r, st) => {
    st.voiceCount = Math.max(st.voiceCount, Number.parseInt(r, 10) || 0);
  },
  Instruments: (r, st) => {
    st.instrumentCount = Math.max(st.instrumentCount, Number.parseInt(r, 10) || 0);
  },
  Tempo: (r, st) => {
    st.bpmX100 = Math.round((Number.parseFloat(r) || 0) * 100);
  },
  Bars: (r, st) => {
    st.bars = Number.parseInt(r, 10) || 0;
  },
  Meter: (r, st) => {
    const [n, d] = r.split("/").map((x) => Number.parseInt(x, 10) || 4);
    st.meterPacked = ((n & 0xff) << 8) | (d & 0xff);
  },
  Note: (_r, st) => {
    st.noteCount++;
  },
};

function applyMusicCommand(cmd: string, rest: string, st: ParsedStats): void {
  MUSIC_HANDLERS[cmd]?.(rest, st);
}

function parseTextStats(text: string, kindCode: number) {
  const st: ParsedStats = {
    modules: new Set<string>(),
    banks: new Set<string>(),
    instrumentCount: 0,
    voiceCount: 0,
    moduleCount: 0,
    wireCount: 0,
    modCount: 0,
    padCount: 0,
    bars: 0,
    bpmX100: 0,
    meterPacked: 0,
    noteCount: 0,
  };
  for (const rawLine of text.split("\n")) {
    const line = rawLine.trim();
    const sp = line.indexOf(" ");
    if (sp <= 0) continue;
    applyRackCommand(line.slice(0, sp), line.slice(sp + 1), st);
    applyMusicCommand(line.slice(0, sp), line.slice(sp + 1), st);
  }
  if (kindCode === 0 || kindCode === 1) {
    st.instrumentCount = Math.max(1, st.instrumentCount);
    st.voiceCount = Math.max(1, st.voiceCount);
  }
  return { ...st, moduleSlugs: [...st.modules].sort(), bankSlugs: [...st.banks].sort() };
}

function appendComponentSql(
  lines: string[],
  compEntries: Array<{ rec: ComponentRecord; text: string }>
): void {
  lines.push(
    "INSERT INTO components (sha256, codec_version, kind_code, own_bytes, raw_size, module_slugs, bank_slugs, feature_bits, instrument_count, voice_count, module_count, wire_count, mod_count, pad_count, bars, bpm_x100, meter_packed, note_count, created_at) VALUES"
  );
  compEntries.forEach(({ rec, text }, idx) => {
    const kc = DOCUMENT_KINDS.indexOf(rec.kind as DocumentKind);
    const st = parseTextStats(text, kc);
    const gzBytes = fromBase64Url(rec.ownBytesB64);
    const comma = idx === compEntries.length - 1 ? "" : ",";
    lines.push(
      `    (${sqlShaBytea(rec.sha256)}, 2, ${kc}, ${sqlHexBytea(gzBytes)}, ${rec.rawSize}, ${sqlTextArray(st.moduleSlugs)}, ${sqlTextArray(st.bankSlugs)}, 0, ${st.instrumentCount}, ${st.voiceCount}, ${st.moduleCount}, ${st.wireCount}, ${st.modCount}, ${st.padCount}, ${st.bars}, ${st.bpmX100}, ${st.meterPacked}, ${st.noteCount}, '2026-01-01T00:00:00Z')${comma}`
    );
  });
  lines.push("ON CONFLICT (sha256) DO NOTHING;", "");

  const refRows: string[] = [];
  for (const { rec } of compEntries) {
    for (const ref of rec.refs) {
      refRows.push(
        `    (${sqlShaBytea(rec.sha256)}, ${sqlStr(ref.role)}, ${ref.slot}, ${sqlShaBytea(ref.childSha256)})`
      );
    }
  }
  if (refRows.length > 0) {
    lines.push("INSERT INTO component_refs (parent_sha256, role, slot, child_sha256) VALUES");
    lines.push(refRows.join(",\n"));
    lines.push("ON CONFLICT (parent_sha256, role, slot) DO NOTHING;", "");
  }
}

function appendItemsSql(
  lines: string[],
  seedRows: Array<{ seed: OfficialCatalogSeedItem; rootSha: string; moduleSlugs: string[] }>
): void {
  lines.push(
    "INSERT INTO catalog_items (slug, owner_sub, kind_code, root_sha256, title, summary, category, audition_style, play_hint, visibility, is_official, sort_rank, search_text, created_at, updated_at) VALUES"
  );
  seedRows.forEach(({ seed, rootSha, moduleSlugs }, idx) => {
    const kc = DOCUMENT_KINDS.indexOf(seed.kind);
    const searchText = [seed.kind, "voltaflora", ...seed.tags, ...moduleSlugs].join(" ");
    const comma = idx === seedRows.length - 1 ? "" : ",";
    lines.push(
      `    (${sqlStr(seed.slug)}, NULL, ${kc}, ${sqlShaBytea(rootSha)}, ${sqlStr(seed.title)}, ${sqlStr(seed.summary)}, ${sqlStr(seed.category)}, ${sqlStr(seed.auditionStyle)}, ${sqlStr(seed.playHint)}, 'public', TRUE, ${seed.sortRank}, ${sqlStr(searchText)}, '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')${comma}`
    );
  });
  lines.push(
    "ON CONFLICT (slug) DO UPDATE SET root_sha256 = EXCLUDED.root_sha256, title = EXCLUDED.title, summary = EXCLUDED.summary, category = EXCLUDED.category, audition_style = EXCLUDED.audition_style, play_hint = EXCLUDED.play_hint, sort_rank = EXCLUDED.sort_rank, search_text = EXCLUDED.search_text;",
    ""
  );
  for (const { seed } of seedRows) {
    for (const tag of seed.tags) {
      lines.push(
        `INSERT INTO catalog_item_tags (item_id, tag) SELECT id, ${sqlStr(tag)} FROM catalog_items WHERE slug = ${sqlStr(seed.slug)} ON CONFLICT DO NOTHING;`
      );
    }
  }
  lines.push("");
}

async function generateGzipMigrationSql(): Promise<string> {
  const seeds = buildOfficialCatalogSeeds();
  const compMap = new Map<string, { rec: ComponentRecord; text: string }>();
  const seedRows: Array<{
    seed: OfficialCatalogSeedItem;
    rootSha: string;
    moduleSlugs: string[];
  }> = [];

  for (const seed of seeds) {
    const bundle = await decomposeDocument(seed.doc);
    for (const rec of bundle.components) {
      if (!compMap.has(rec.sha256)) {
        compMap.set(rec.sha256, { rec, text: await gunzipText(fromBase64Url(rec.ownBytesB64)) });
      }
    }
    const rootEntry = compMap.get(bundle.rootSha256)!;
    const kc = DOCUMENT_KINDS.indexOf(rootEntry.rec.kind as DocumentKind);
    seedRows.push({
      seed,
      rootSha: bundle.rootSha256,
      moduleSlugs: parseTextStats(rootEntry.text, kc).moduleSlugs,
    });
  }

  const lines: string[] = [
    "-- Migrate catalog storage from bit-packed binary + ref_modules to gzipped agent text + TEXT[] slugs.",
    "-- Leaves 001_catalog.sql and 002_official_catalog.sql immutable.",
    "",
    "ALTER TABLE components DROP CONSTRAINT IF EXISTS components_codec_version_check;",
    "ALTER TABLE components ALTER COLUMN codec_version SET DEFAULT 2;",
    "ALTER TABLE components ADD CONSTRAINT components_codec_version_check CHECK (codec_version IN (1, 2));",
    "ALTER TABLE components ADD COLUMN IF NOT EXISTS module_slugs TEXT[] NOT NULL DEFAULT '{}';",
    "ALTER TABLE components ADD COLUMN IF NOT EXISTS bank_slugs TEXT[] NOT NULL DEFAULT '{}';",
    "CREATE INDEX IF NOT EXISTS idx_components_module_slugs ON components USING gin(module_slugs);",
    "CREATE INDEX IF NOT EXISTS idx_components_bank_slugs ON components USING gin(bank_slugs);",
    "",
    "DELETE FROM catalog_items WHERE is_official = TRUE;",
    "DELETE FROM component_refs WHERE parent_sha256 IN (SELECT sha256 FROM components WHERE codec_version = 1);",
    "DELETE FROM components WHERE codec_version = 1 AND NOT EXISTS (SELECT 1 FROM catalog_items WHERE root_sha256 = sha256);",
    "",
    "DROP TABLE IF EXISTS component_modules;",
    "DROP TABLE IF EXISTS component_sample_banks;",
    "DROP TABLE IF EXISTS ref_modules;",
    "DROP TABLE IF EXISTS ref_sample_banks;",
    "",
  ];
  appendComponentSql(lines, [...compMap.values()]);
  appendItemsSql(lines, seedRows);
  return lines.join("\n");
}

test("003_gzip_agent_text.sql covers all 41 official catalog items with gzipped agent text", async () => {
  const generated = await generateGzipMigrationSql();
  if (process.env.UPDATE_OFFICIAL_SQL === "1") {
    await writeFile(sqlPath, generated, "utf8");
  }
  const actual = await readFile(sqlPath, "utf8");
  expect(actual).toContain("ADD COLUMN IF NOT EXISTS module_slugs");
  for (const seed of buildOfficialCatalogSeeds()) {
    expect(actual).toContain(`'${seed.slug}'`);
  }
});
