export type TourView = "keep" | "rack-main" | "rack-drums" | "seq-roll" | "seq-drums" | "seq-auto";

export interface TourStop {
  id: string;
  /** CSS selector to highlight; empty centres the popover on screen. */
  selector: string;
  title: string;
  text: string;
  side: "top" | "right" | "bottom" | "left";
  view: TourView;
  /** Rack zone to unfold before highlighting, if any. */
  unfold?: string;
  /** Reveal A/B variations strip for this stop. */
  variations?: boolean;
  /** Expand the footer Scratchpad drawer for this stop. */
  scratchpad?: boolean;
  /** Expand compact transport settings on narrow screens for this stop. */
  expandTransport?: boolean;
  /** Allow real pointer and keyboard interaction inside the highlighted area. */
  tryIt: boolean;
}

export const TOUR_STOPS: readonly TourStop[] = [
  {
    id: "welcome",
    selector: "",
    title: "Welcome to Voltaflora",
    text: "This tour points out where everything lives and leaves your project untouched. Use Next or the arrow keys to step through, and Escape to stop at any time.",
    side: "bottom",
    view: "keep",
    tryIt: false,
  },
  {
    id: "transport",
    selector: '[data-help-id="transport-play"]',
    title: "Transport and timing",
    text: "Press Play or Space to start and pause the audio engine, and Stop to rewind. Set tempo in BPM, change the time signature, or shape offbeats with Swing. Try it now.",
    side: "bottom",
    view: "keep",
    tryIt: true,
  },
  {
    id: "project",
    selector: "#transport",
    title: "Project, undo and master volume",
    text: "Click the project title to rename it, use Undo and Redo (Ctrl/⌘ Z) to step through edits, and adjust or mute the master stereo output on the right.",
    side: "bottom",
    view: "keep",
    expandTransport: true,
    tryIt: false,
  },
  {
    id: "tabs",
    selector: '[data-help-id="workspace-tabs"]',
    title: "Rack and Sequence",
    text: "Voltaflora divides into two connected views: Rack for modular synthesis, drum kits, parallel sends and mixing, and Sequence for the piano roll, drum patterns and automation.",
    side: "bottom",
    view: "rack-main",
    tryIt: false,
  },
  {
    id: "notes",
    selector: '[data-zone="notes"]',
    title: "Note input",
    text: "Incoming notes enter the rack here as Pitch, Velocity, Gate and Trigger signals. Striped ribbons bundle matching voice signals; click Details to expose articulation, expression and newest-held note lanes.",
    side: "bottom",
    view: "rack-main",
    unfold: "notes",
    tryIt: false,
  },
  {
    id: "instrument",
    selector: '[data-zone="main"] > .zonebar',
    title: "Instruments and voice controls",
    text: "Switch between up to four independent instruments (+), jump to the Drums kit, load a factory or saved patch, and configure polyphony, unison, modulation routes and cable display.",
    side: "bottom",
    view: "rack-main",
    unfold: "main",
    tryIt: false,
  },
  {
    id: "patching",
    selector: '[data-zone="main"] > .zonebody',
    title: "Modules, cables and modulation",
    text: "Add oscillators, filters, envelopes, resonators and sequencers with + Module. Drag from an output socket to an input for a cable, or onto a knob for modulation. Hover any cable or control to inspect live signals — try it now.",
    side: "top",
    view: "rack-main",
    unfold: "main",
    tryIt: true,
  },
  {
    id: "variations",
    selector: "#tracks",
    title: "A/B variations",
    text: "A/B in the header reveals two patch banks per instrument. Copy a sound across to experiment safely, Morph between A and B, or Mutate controls to explore variations.",
    side: "bottom",
    view: "rack-main",
    variations: true,
    tryIt: false,
  },
  {
    id: "drums",
    selector: '[data-zone="main"] .kitGrid',
    title: "Drum kit and pads",
    text: "Each drum pad runs its own synthesis or sample patch with dedicated level, pan, gate and choke group. Pads sum into the Kit bus before feeding the Drums mixer strip.",
    side: "top",
    view: "rack-drums",
    unfold: "main",
    tryIt: false,
  },
  {
    id: "sends",
    selector: '[data-zone="sends"]',
    title: "Effect sends",
    text: "Sends A, B and C process parallel copies shared across every instrument and the drum kit — ideal for reverb and delay. Patch processors between a send's IN and OUT terminals.",
    side: "top",
    view: "rack-main",
    unfold: "sends",
    tryIt: false,
  },
  {
    id: "mixer",
    selector: '[data-zone="mix"]',
    title: "Compositional mixer",
    text: "Balance every instrument, the drum kit and effect returns before the stereo output. Adjust volume, pan, Mute/Solo and post-fader send levels, or click a source link to jump straight to its rack.",
    side: "top",
    view: "rack-main",
    unfold: "mix",
    tryIt: false,
  },
  {
    id: "roll",
    selector: ".piano",
    title: "Piano roll",
    text: "Click empty grid cells to write notes, drag a note's right edge to resize or slide pitch, and right-drag vertically for velocity. Pick a root and scale — including modal and microtonal maqam scales — and use Fold to collapse out-of-key rows. Try it now.",
    side: "top",
    view: "seq-roll",
    tryIt: true,
  },
  {
    id: "patterns",
    selector: ".prPatterns",
    title: "Pattern strip",
    text: "Arrange up to 16 bars across your instruments and drums. Matching numbers on a row share edits; choose Duplicate for an independent variation, Loop bar to isolate one bar, or drag the loop bar below to set the playback range.",
    side: "top",
    view: "seq-roll",
    tryIt: false,
  },
  {
    id: "drum-steps",
    selector: ".dmPanel",
    title: "Drum step editor",
    text: "Paint rhythmic hits across the kit, audition individual pads, and shape per-step Velocity, Chance, Ratchets and timing Nudge in the lane underneath.",
    side: "top",
    view: "seq-drums",
    tryIt: false,
  },
  {
    id: "automation",
    selector: ".auBody",
    title: "Parameter automation",
    text: "Draw or record time-varying curves for any rack knob across your bars, or right-click a knob in the rack and choose Automate. Repeat links copies across bars; Detach lets one copy diverge.",
    side: "top",
    view: "seq-auto",
    tryIt: false,
  },
  {
    id: "scratchpad",
    selector: "footer",
    title: "Scratchpad audition loop",
    text: "Pick or sketch a one-bar phrase in the footer and flip the switch to solo-audition the focused instrument while you patch, leaving your main sequence untouched.",
    side: "top",
    view: "rack-main",
    scratchpad: true,
    tryIt: false,
  },
  {
    id: "monitors",
    selector: '[data-help-id="footer-monitors"]',
    title: "Visualizer and audio load",
    text: "Open the floating Olos WebGL visualizer to watch the live stereo mix, and inspect CPU or MEM for real-time audio processor load and per-instrument DSP cost.",
    side: "top",
    view: "rack-main",
    tryIt: false,
  },
  {
    id: "files",
    selector: '[data-help-id="header-files"]',
    title: "Share, Files and agent text",
    text: "Share copies a self-contained URL encoding your project. Files opens factory patches and kits, saves projects or WAV audio, backs up browser saves, and links the Markdown authoring guide for AI agents.",
    side: "bottom",
    view: "rack-main",
    tryIt: false,
  },
  {
    id: "help",
    selector: '[data-help-id="help"]',
    title: "Help and shortcuts",
    text: "Open the searchable reference, every keyboard and pointer gesture, and this tour whenever you need them — or press ? from anywhere in the workspace.",
    side: "bottom",
    view: "rack-main",
    tryIt: false,
  },
];
