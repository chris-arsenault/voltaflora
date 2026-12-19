import type { Patch, Session, Wire } from "../engine/model";
import { owner } from "../engine/voices";
import { replaceEffectRack, SEND_BUSES } from "../library/effectRack";
import {
  avoidNodeIdCollisions,
  expectedSources,
  isConsoleNode,
  replaceInstrument,
  syncConsoleChannels,
} from "../library/instrumentRack";
import { addInstrument } from "../library/multiInstrument";
import { padPatch } from "../library/kit";
import { addSend, mixer, sends, strips } from "../library/sketch";
import type { ComponentBundle, ComponentRecord } from "./componentGraph";
import { computeComponentSha256 } from "./componentGraph";
import { decodeKitComposite, decodeSketchComposite, rebuildInlinePadPatch } from "./componentPack";
import {
  decodeProjectComposite,
  type ProjectCompositeHeader,
  type ProjectSlotMeta,
} from "./componentProjectPack";
import { blankRack, documentOf } from "./documents";
import { decodeShareBytes } from "./shareCodec";
import type { ComponentRole } from "./shareSchema";
import { fromBase64Url, inflateBytes } from "./shareStream";

interface ComposeContext {
  bySha: Map<string, ComponentRecord>;
  rawCache: Map<string, Uint8Array>;
  getRaw: (rec: ComponentRecord) => Promise<Uint8Array>;
  findRef: (rec: ComponentRecord, role: ComponentRole, slot: number) => ComponentRecord;
  build: (sha: string, title: string) => Promise<Record<string, unknown>>;
}

function purePatchToPadPatch(pure: Patch, name: string): Patch {
  const base = padPatch("empty");
  base.name = base.label = name;
  const synthNodes = structuredClone(pure.nodes.filter((n) => n.t !== "instout"));
  const synthWires = pure.wires.map(([src, dst]): Wire => [
    src,
    dst === "instout.In" ? "strips.Main" : dst,
  ]);
  base.nodes.push(...synthNodes);
  base.wires.push(...synthWires);
  base.mods = structuredClone(pure.mods);
  base.lanes = structuredClone(pure.lanes);
  base.groups = structuredClone(pure.groups ?? []);
  base.settings = structuredClone(pure.settings);
  if (pure.locks) base.locks = structuredClone(pure.locks);
  if (pure.lockInit !== undefined) base.lockInit = pure.lockInit;
  return base;
}

function applyCustomConsoleToSession(g: Session, customConsole: Patch): void {
  const synthNodes = g.nodes.filter((n) => !isConsoleNode(n));
  const synthIds = new Set(synthNodes.map((n) => n.id));
  const customCopy = structuredClone(customConsole);
  avoidNodeIdCollisions(customCopy, synthNodes);
  const synthWires = g.wires.filter(
    ([a, b]) => b === "strips.Main" || synthIds.has(owner(b)) || synthIds.has(owner(a))
  );
  const synthMods = g.mods.filter((m) => synthIds.has(owner(m.dest)));
  const synthLanes0 = g.lanes[0].filter((l) => synthIds.has(owner(l.dest)));
  const synthLanes1 = g.lanes[1].filter((l) => synthIds.has(owner(l.dest)));
  g.nodes = [...synthNodes, ...customCopy.nodes];
  g.wires = [...synthWires, ...customCopy.wires];
  g.mods = [...synthMods, ...customCopy.mods];
  g.lanes = [
    [...synthLanes0, ...customCopy.lanes[0]],
    [...synthLanes1, ...customCopy.lanes[1]],
  ];
}

function applyProjectMixerLevels(g: Session, header: ProjectCompositeHeader): void {
  const stripNode = strips(g);
  const summerNode = mixer(g);
  const sources = expectedSources(header.slots.length);
  for (let i = 0; i < sources.length; i++) {
    const src = sources[i];
    const st = header.strips[i];
    if (!st) continue;
    stripNode.p[src + "Vol"] = st.vol;
    stripNode.p[src + "Pan"] = st.pan;
    for (const s of header.sends) {
      if (Object.hasOwn(stripNode.p, src + "Send" + s.bus)) {
        stripNode.p[src + "Send" + s.bus] = st.sends[s.bus] ?? 0;
      }
    }
  }
  for (const s of header.sends) {
    if (Object.hasOwn(summerNode.p, s.bus + "Vol")) summerNode.p[s.bus + "Vol"] = s.vol;
    if (Object.hasOwn(summerNode.p, s.bus + "Pan")) summerNode.p[s.bus + "Pan"] = s.pan;
  }
  g.lanes[0].push(...structuredClone(header.consoleLanes[0]));
  g.lanes[1].push(...structuredClone(header.consoleLanes[1]));
}

function composeLeafNode(
  rec: ComponentRecord,
  raw: Uint8Array,
  title: string
): Record<string, unknown> {
  const leaf = decodeShareBytes(raw);
  leaf.name = title;
  if (rec.kind === "patch") {
    const p = leaf.patch as Patch;
    p.name = p.label = title;
  } else if (rec.kind === "fx") {
    const fx = leaf.fx as Patch;
    fx.name = fx.label = title;
  } else if (rec.kind === "notes") {
    (leaf.notes as Record<string, unknown>).notesName = title;
  } else {
    (leaf.drums as Record<string, unknown>).drumsName = title;
  }
  return leaf;
}

async function composeSketchNode(
  ctx: ComposeContext,
  rec: ComponentRecord,
  raw: Uint8Array,
  title: string
): Promise<Record<string, unknown>> {
  const head = decodeSketchComposite(raw);
  const tracks: Array<Record<string, unknown>> = [];
  for (let i = 0; i < head.trackNames.length; i++) {
    const childRec = ctx.findRef(rec, "notes_track", i);
    const childDoc = await ctx.build(childRec.sha256, head.trackNames[i] || title);
    const notesPiece = structuredClone(childDoc.notes as Record<string, unknown>);
    if (head.trackNames[i]) notesPiece.notesName = head.trackNames[i];
    else delete notesPiece.notesName;
    tracks.push(notesPiece);
  }
  const drumsRec = ctx.findRef(rec, "drums_track", 0);
  const drumsDoc = await ctx.build(drumsRec.sha256, head.drumsName || title);
  const drumsPiece = structuredClone(drumsDoc.drums as Record<string, unknown>);
  if (head.drumsName) drumsPiece.drumsName = head.drumsName;
  else delete drumsPiece.drumsName;
  const sketchObj: Record<string, unknown> = {
    sketchName: title,
    bars: head.bars,
    meter: head.meter,
    bpm: head.bpm,
    notes: tracks[0],
    drums: drumsPiece,
    scratch: head.scratch,
  };
  if (tracks.length > 1) sketchObj.tracks = tracks.slice(1);
  if (head.swing) sketchObj.swing = head.swing;
  if (head.loop) sketchObj.loop = head.loop;
  if (head.loops) sketchObj.loops = head.loops;
  return { voltaflora: 1, kind: "sketch", name: title, sketch: sketchObj };
}

async function composeKitNode(
  ctx: ComposeContext,
  rec: ComponentRecord,
  raw: Uint8Array,
  title: string
): Promise<Record<string, unknown>> {
  const head = decodeKitComposite(raw);
  const pads = [];
  for (let i = 0; i < head.pads.length; i++) {
    const pMeta = head.pads[i];
    let padGraph: Patch;
    if (pMeta.storage.mode === 2) {
      const padChild = ctx.findRef(rec, "kit_pad", i);
      const padDoc = await ctx.build(padChild.sha256, pMeta.name);
      padGraph = purePatchToPadPatch(padDoc.patch as Patch, pMeta.name);
    } else {
      padGraph = rebuildInlinePadPatch(pMeta.name, pMeta.storage);
    }
    pads.push({
      patch: padGraph,
      level: pMeta.level,
      pan: pMeta.pan,
      gate: pMeta.gate,
      choke: pMeta.choke,
    });
  }
  let bus = padPatch("sum");
  bus.name = bus.label = head.busName;
  if (head.hasBusFx) {
    const busChild = ctx.findRef(rec, "kit_bus", 0);
    const busFxDoc = await ctx.build(busChild.sha256, head.busName);
    const temp = blankRack();
    replaceEffectRack(temp, { kind: "kitBus" }, busFxDoc.fx as Patch);
    bus = temp.kit.bus;
    bus.name = bus.label = head.busName;
  }
  return { voltaflora: 1, kind: "kit", name: title, kit: { kitName: title, pads, bus } };
}

async function mountExtraProjectInstruments(
  ctx: ComposeContext,
  rec: ComponentRecord,
  g: Session,
  slots: ProjectSlotMeta[]
): Promise<void> {
  for (let i = 1; i < slots.length; i++) {
    const sMeta = slots[i];
    const instDoc = await ctx.build(ctx.findRef(rec, "inst_a", i).sha256, sMeta.name);
    addInstrument(g, instDoc.patch as Patch);
    const layer = g.layers[i - 1];
    layer.name = sMeta.name;
    layer.label = sMeta.label ?? sMeta.name;
    layer.compareBank = sMeta.bank;
    if (sMeta.muted) layer.muted = true;
    if (sMeta.solo) layer.solo = true;
    if (sMeta.hasAlt) {
      const altDoc = await ctx.build(
        ctx.findRef(rec, "inst_b", i).sha256,
        sMeta.altName ?? sMeta.name
      );
      layer.comparison = altDoc.patch as Patch;
    }
  }
}

async function mountProjectSends(
  ctx: ComposeContext,
  rec: ComponentRecord,
  g: Session,
  header: ProjectCompositeHeader
): Promise<void> {
  if (header.customConsole) applyCustomConsoleToSession(g, header.customConsole);
  else syncConsoleChannels(g);

  for (const s of header.sends) {
    const busIdx = SEND_BUSES.indexOf(s.bus);
    if (s.hasFxRef) {
      const fxDoc = await ctx.build(ctx.findRef(rec, "send_fx", busIdx).sha256, "Send " + s.bus);
      replaceEffectRack(g, { kind: "send", bus: s.bus }, fxDoc.fx as Patch);
    } else if (!sends(g).includes(s.bus)) {
      addSend(g, 0, "empty", s.bus);
    }
  }
  applyProjectMixerLevels(g, header);
}

async function composeProjectNode(
  ctx: ComposeContext,
  rec: ComponentRecord,
  raw: Uint8Array,
  title: string
): Promise<Record<string, unknown>> {
  const head = decodeProjectComposite(raw);
  const slot0 = head.slots[0];
  const g = blankRack(slot0.name);
  g.volume = head.volume;
  const inst0Doc = await ctx.build(ctx.findRef(rec, "inst_a", 0).sha256, slot0.name);
  replaceInstrument(g, 0, inst0Doc.patch as Patch);
  g.name = slot0.name;
  g.label = slot0.label ?? slot0.name;
  if (slot0.muted) g.muted = true;
  if (slot0.solo) g.solo = true;

  let alt0: Patch | null = null;
  if (slot0.hasAlt) {
    const alt0Doc = await ctx.build(
      ctx.findRef(rec, "inst_b", 0).sha256,
      slot0.altName ?? slot0.name
    );
    alt0 = alt0Doc.patch as Patch;
  }

  await mountExtraProjectInstruments(ctx, rec, g, head.slots);
  await mountProjectSends(ctx, rec, g, head);

  const out = documentOf(g, "project", title, alt0, slot0.bank);
  const sketchDoc = await ctx.build(ctx.findRef(rec, "sketch", 0).sha256, head.sketchName);
  out.sketch = sketchDoc.sketch;
  if (head.hasKit) {
    const kitDoc = await ctx.build(ctx.findRef(rec, "kit", 0).sha256, head.kitName ?? "Studio kit");
    out.kit = kitDoc.kit;
  } else {
    delete out.kit;
  }
  return out;
}

export async function composeDocument(
  bundle: ComponentBundle,
  targetSha256 = bundle.rootSha256,
  overrideName?: string
): Promise<Record<string, unknown>> {
  const bySha = new Map<string, ComponentRecord>();
  for (const rec of bundle.components) bySha.set(rec.sha256, rec);
  const rawCache = new Map<string, Uint8Array>();

  const ctx: ComposeContext = {
    bySha,
    rawCache,
    async getRaw(rec: ComponentRecord): Promise<Uint8Array> {
      let bytes = rawCache.get(rec.sha256);
      if (!bytes) {
        bytes = await inflateBytes(fromBase64Url(rec.ownBytesB64));
        const verified = await computeComponentSha256(rec.kind, bytes, rec.refs);
        if (verified !== rec.sha256) throw Error("Component SHA-256 mismatch");
        rawCache.set(rec.sha256, bytes);
      }
      return bytes;
    },
    findRef(rec: ComponentRecord, role: ComponentRole, slot: number): ComponentRecord {
      const found = rec.refs.find((r) => r.role === role && r.slot === slot);
      if (!found) throw Error("Missing component reference " + role + "[" + slot + "]");
      const child = bySha.get(found.childSha256);
      if (!child) throw Error("Missing child component " + found.childSha256);
      return child;
    },
    async build(sha: string, title: string): Promise<Record<string, unknown>> {
      const rec = bySha.get(sha);
      if (!rec) throw Error("Component not found in bundle: " + sha);
      const raw = await ctx.getRaw(rec);
      if (rec.kind === "sketch") return composeSketchNode(ctx, rec, raw, title);
      if (rec.kind === "kit") return composeKitNode(ctx, rec, raw, title);
      if (rec.kind === "project") return composeProjectNode(ctx, rec, raw, title);
      return composeLeafNode(rec, raw, title);
    },
  };

  const isRoot = targetSha256 === bundle.rootSha256;
  const rootTitle = overrideName ?? (isRoot ? bundle.name : "Component");
  return ctx.build(targetSha256, rootTitle);
}
