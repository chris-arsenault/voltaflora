import type { Patch } from "../engine/model";
export const categories = {
  "Sound sources":
    "osc osc3 complex noise terrain mycelium excite distortion vector additive formant chordvoice subharm wavetable reed fluid",
  Resonators: "string cavity membrane exciter resonator tract",
  "Samples & drums": "sampler kick snare metal crash",
  "Tone & dynamics": "filter envfilter stereofilter lpg fold drive amp eq compressor vca envvca",
  Effects:
    "reverb shimmer convolver clouds chorus ensemble flanger phaser tremolo rotary wah pitchshift freqshift ringmod vocoder specmorph tape bitcrush corrupt resbank trancegate stutter scratch delay",
  Modulation: "env slope lfo fadelfo mseg macro chaos stochastic hold slew map",
  Sequencing: "stepseq cvseq cartesian arp seqswitch allocator",
  "Timing & gates":
    "busclock divider eu turing dejavu bernoulli burst glitch edge triggermerge cmp gateselect",
  "Notes & pitch": "clip quant pitchselect p2cv freq hzpitch event eventmap unpack chordread",
  Voices: "spread voicecount collect stereosum voicesum voiceselect voicereduce gatereduce",
  "Mix & routing": "bus compin compout mix stereo split out cvselect unitdelay notes",
  Analysis: "scope buffer spectrum band",
};
export function picker(
  dialog: any,
  types: any,
  groups: any,
  btn: any,
  esc: any,
  initial: any,
  choices?: any
) {
  const sections = Object.entries(categories).map<[string, any[]]>(([name, list]) => [
    name,
    list
      .split(" ")
      .filter((k) => k !== "compout")
      .map((k) => ({ ...types[k], action: "new:" + k })),
  ]);
  if (choices) {
    for (const [name, list] of sections) {
      for (let i = list.length - 1; i >= 0; i--) {
        const d = list[i],
          key = d.action.slice(4),
          path = choices[key];
        if (!path) {
          list.splice(i, 1);
          continue;
        }
        d.action = "splice:" + key;
        d.path = path.input + " / " + path.output + " · " + path.type;
      }
    }
    for (let i = sections.length - 1; i >= 0; i--)
      if (!sections[i][1].length) sections.splice(i, 1);
    if (!sections.some(([name]) => name === initial)) initial = sections[0]?.[0];
  }
  if (groups.length)
    sections.push([
      "Saved groups",
      groups.map((g: Patch, i: any) => ({
        name: g.name,
        description: g.nodes.length + " modules",
        action: "insert:" + i,
        color: "#a1edbb",
      })),
    ]);
  const items = sections.flatMap(([group, list]) =>
    list.map((d) => ({
      group,
      action: d.action,
      name: d.name,
      desc: d.description,
      color: d.color,
      id: d.action.startsWith("insert:") ? "group:" + d.name : d.action.split(":")[1],
      meta: d.path,
    }))
  );
  browser(dialog.querySelector(".moduleBrowser"), {
    items,
    scope: "modules",
    title: "modules",
    initial,
  });
}
import { browser } from "./soundBrowser";
