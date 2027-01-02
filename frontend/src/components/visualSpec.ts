// A display is a consumer of typed output cells. State-only displays use
// the processor's own phase or a settings diagram. No synthetic clock.
const groups = [
  ["envelope", "env"],
  ["segments", "mseg"],
  ["orbit", "lfo"],
  ["function", "slope"],
  ["oscillator", "osc", "Out"],
  ["duplex", "complex", "Out Mod"],
  ["fold", "fold"],
  ["filter", "filter stereofilter envfilter"],
  ["delay", "delay"],
  ["sweep", "chorus phaser ensemble flanger tremolo rotary"],
  [
    "diagram",
    "reverb shimmer lpg tape drive amp wah convolver clouds compressor eq pitchshift freqshift ringmod vocoder specmorph bitcrush stutter scratch resbank reed wavetable corrupt fluid tract",
  ],
  ["scan", "terrain"],
  ["network", "mycelium"],
  ["sample", "sampler"],
  ["modes", "resonator"],
  ["macros", "macro"],
  ["register", "turing", "Step"],
  ["coin", "bernoulli", "A B"],
  ["rhythm", "eu"],
  ["xy", "chaos", "X Y"],
  ["scope", "scope"],
  ["clock", "busclock", "Pulse Ramp"],
  ["wave", "noise unitdelay mix vca osc3 envvca fadelfo chordvoice subharm", "Out"],
  ["wave", "out stereo busin", "Pair"],
  ["wave", "split", "L R"],
  ["wave", "sidechain", "Out Env"],
  ["percussion", "kick snare metal crash", "Out"],
  ["level", "stochastic hold slew map p2cv", "Out"],
  ["spread", "spread", "Out"],
  ["level", "band", "Level"],
  ["pitch", "quant hzpitch", "Pitch"],
  ["pitch", "freq", "Hz"],
  ["pitch", "chordread", "Pitch Count"],
  ["pitch", "clip dejavu", "Pitch Gate Velocity"],
  ["edge", "edge", "Rise Fall"],
  ["edge", "burst", "Pulse End"],
  ["edge", "glitch", "Gate Intensity A B"],
  ["edge", "cmp", "Gate"],
  ["event", "event eventmap", "Event"],
  ["event", "unpack", "On Pitch Vel"],
  ["frame", "buffer", "Frame"],
  ["bins", "spectrum", "Bins"],
  ["selector", "pitchselect gateselect cvselect", "Out"],
  [
    "reducer",
    "voicecount collect excite stereosum voicesum voiceselect voicereduce gatereduce triggermerge",
    "Out",
  ],
  ["sequencing", "stepseq cvseq cartesian arp seqswitch allocator divider trancegate"],
  ["body", "string membrane cavity"],
  ["wave", "distortion exciter formant vector additive", "Out"],
  ["fixed", "kit summer strips sendin sendout instout fxin fxout"],
  ["terminal", "stereoout"],
];
const catalog = new Map();
for (const [kind, list, outputs = ""] of groups)
  for (const id of list.split(" ")) {
    if (catalog.has(id)) throw Error("Duplicate display " + id);
    catalog.set(
      id,
      Object.freeze({ kind, ports: Object.freeze(outputs ? outputs.split(" ") : []) })
    );
  }
export function bindDisplays(types: any) {
  for (const [id, d] of Object.entries<any>(types)) {
    const display = d.display ?? catalog.get(id);
    if (!display || !display.ports.every((k: any) => Object.hasOwn(d.outputs, k)))
      throw Error("Invalid display binding " + id);
    d.display = display;
  }
}
