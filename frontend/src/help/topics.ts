export interface HelpBlock {
  heading: string;
  paragraphs: readonly string[];
  bullets?: readonly string[];
}

export interface HelpTopic {
  id: string;
  title: string;
  summary: string;
  blocks: readonly HelpBlock[];
}

export interface ShortcutEntry {
  keys: readonly string[];
  label: string;
  detail: string;
}

export interface ShortcutGroup {
  title: string;
  entries: readonly ShortcutEntry[];
}

export const SHORTCUTS_TOPIC = "shortcuts";
export const CONTENTS_TOPIC = "contents";
export const DEFAULT_TOPIC = "getting-started";

export const SHORTCUT_GROUPS: readonly ShortcutGroup[] = [
  {
    title: "Workspace and transport",
    entries: [
      {
        keys: ["Space"],
        label: "Play or pause",
        detail: "Start or pause the stereo audio engine.",
      },
      { keys: ["?"], label: "Open Help", detail: "Open this guide, shortcuts list and tour." },
      {
        keys: ["Ctrl/⌘ S"],
        label: "Pin version",
        detail:
          "Pin a version of your project. The Saved menu beside the project name also shares and exports it.",
      },
      {
        keys: ["Ctrl/⌘ Z", "Ctrl/⌘ Shift Z"],
        label: "Undo and Redo",
        detail: "Step backward or forward through session edits.",
      },
      {
        keys: ["Esc"],
        label: "Cancel or close",
        detail: "Cancel an active cable drag, regroup an expanded ribbon, or close a dialog.",
      },
    ],
  },
  {
    title: "Rack, cables and modulation",
    entries: [
      {
        keys: ["Drag socket → socket"],
        label: "Patch a cable",
        detail:
          "Connect an output to any compatible input. Solid cables are per-voice; dashed are shared.",
      },
      {
        keys: ["Drag output → knob"],
        label: "Map modulation",
        detail: "Create a colored modulation arc on a parameter. Drag the arc to adjust depth.",
      },
      {
        keys: ["Right-click knob / arc"],
        label: "Automate or shape curve",
        detail:
          "Open modulation response curves and depth multipliers, or jump to parameter automation.",
      },
      {
        keys: ["Hover / right-click cable"],
        label: "Inspect, branch or insert",
        detail:
          "Trace live signals on hover, or right-click to branch, insert a module or disconnect.",
      },
      {
        keys: ["Drag title onto cable"],
        label: "Splice processor inline",
        detail: "Drop a compatible module onto an existing cable to wire it inline automatically.",
      },
      {
        keys: ["Double-click knob / fader"],
        label: "Reset to default",
        detail: "Return a rack parameter to its default or a mixer fader to unity (0 dB).",
      },
    ],
  },
  {
    title: "Piano roll and drum editor",
    entries: [
      {
        keys: ["Click empty cell"],
        label: "Add note or drum hit",
        detail: "Write a note in the piano roll or toggle a step in the drum grid.",
      },
      {
        keys: ["Shift-click / Shift-drag"],
        label: "Remove or select",
        detail:
          "Shift-click deletes an event. Shift-drag selects notes in the roll or erases drum steps.",
      },
      {
        keys: ["Right-drag event"],
        label: "Adjust expression",
        detail:
          "Change note velocity vertically, or edit the active Velocity, Chance, Ratchets or Nudge lane.",
      },
      {
        keys: ["Drag note right edge"],
        label: "Resize or pitch slide",
        detail: "Drag horizontally to change duration, or pull to another key for a pitch slide.",
      },
      {
        keys: ["Ctrl/⌘ D"],
        label: "Duplicate selection",
        detail: "Duplicate selected notes or automation points into the following range.",
      },
    ],
  },
];

export const HELP_TOPICS: readonly HelpTopic[] = [
  {
    id: "getting-started",
    title: "Quick start & playback",
    summary: "Start audio, set timing and swing, audition with Scratchpad, and monitor CPU load.",
    blocks: [
      {
        heading: "Transport, tempo and swing",
        paragraphs: [
          "Press Play in the transport bar or hit Space to start the Web Audio synth worklet. Stop rewinds to the beginning of the active loop range.",
          "Set BPM, time signature and Swing in the center transport strip. Swing shifts offbeats across every melodic instrument row and the drum kit together.",
        ],
      },
      {
        heading: "Scratchpad and live monitoring",
        paragraphs: [
          "Expand Scratchpad in the footer to sketch or pick a one-bar phrase and flip its switch on. While active, Scratchpad solo-auditions the focused instrument with its own one-bar automation without modifying your main sequence.",
          "Visualizer opens the floating Olos WebGL window over the workspace. Click CPU or MEM in the footer at any time to inspect real-time audio processor load and per-instrument DSP cost.",
        ],
      },
    ],
  },
  {
    id: "rack-patching",
    title: "Rack, cables & modulation",
    summary: "Wire per-voice and shared signals, map modulation curves, and morph A/B variations.",
    blocks: [
      {
        heading: "Signals, cables and voice scope",
        paragraphs: [
          "Note input delivers Pitch, Velocity, Gate and Trigger into the rack. Striped ribbons bundle matching voice signals; click a ribbon to fan out individual voices and press Esc to regroup. Click Details to expose articulation, expression and newest-held note lanes.",
          "Drag an output socket to an input socket to patch a cable. Solid cables carry independent polyphonic voices; dashed cables carry a shared signal. Use Voice Sum or Voice Select when transitioning from polyphonic voices into a shared processor.",
        ],
        bullets: [
          "Hover any cable or socket to trace upstream/downstream flow and read live values.",
          "Drag a processor's title bar onto a cable to splice it inline, or click its power icon to bypass.",
          "Minimize a module card (−) or fold a rack section header to tidy wiring without changing sound.",
        ],
      },
      {
        heading: "Modulation and A/B variations",
        paragraphs: [
          "Drag any output onto a knob to map modulation, then drag the colored arc around the knob to set depth. Right-click the arc (or click the modulation routes button in the instrument bar) to draw custom response curves and add a secondary via multiplier.",
          "Click A/B in the header to reveal two patch banks for the focused instrument. Copy A to B before experimenting, Morph smoothly between the two banks, or Mutate controls for fresh timbres.",
        ],
      },
    ],
  },
  {
    id: "instruments-mix",
    title: "Instruments, drums & mixer",
    summary: "Layer up to four instruments, build synthesized or sampled drum kits, and mix sends.",
    blocks: [
      {
        heading: "1–4 instruments and the drum kit",
        paragraphs: [
          "A project starts with one melodic instrument and can add or duplicate up to four independent instruments using + in the Instrument bar or Sequence pattern strip. Each instrument has its own synthesis rack, voice settings, A/B bank and pattern row.",
          "Select Drums in the Instrument bar to edit the eight-pad drum kit. Every pad has its own modular patch or sampler plus Level, Pan, Gate time and Choke group, summing into Σ Kit bus before feeding the Drums mixer channel.",
        ],
      },
      {
        heading: "Compositional effect sends and mixer",
        paragraphs: [
          "Effect sends (Send A, B and C) and the Mixer belong to the whole composition rather than a single patch, so loading a new instrument patch preserves your shared reverbs, delays and mix balance.",
          "Add a send, patch an effect (typically 100% wet) between its IN and OUT terminals, and turn up the post-fader send dial on any instrument or Drums strip. Click a strip's source link in the Mixer to jump straight to its rack.",
        ],
      },
    ],
  },
  {
    id: "sequence-patterns",
    title: "Piano roll, drums & patterns",
    summary: "Compose across 16 bars with modal and microtonal scales, slides and drum expression.",
    blocks: [
      {
        heading: "Piano roll and microtonal scales",
        paragraphs: [
          "Open Sequence to write melodies and chords in the piano roll. Click empty grid space to add notes, drag horizontally to resize, pull a note's right edge to another row for a continuous pitch slide, and right-drag vertically for velocity.",
          "Choose a root and scale — including Western modes, pentatonic/world scales and quarter-tone Arabic maqam scales — then toggle Fold to collapse out-of-key rows so every visible lane stays in scale.",
        ],
      },
      {
        heading: "Pattern strip and drum steps",
        paragraphs: [
          "Each cell in the bottom pattern strip references a pattern number on its own row. Two bars marked 1 share edits automatically; click Duplicate to fork an independent variation for the selected bar, or Loop bar to repeat one bar across all rows.",
          "Switch Sequence to Drums to paint step hits across all pads and sculpt per-hit Velocity, Chance probability, Ratchets and timing Nudge in the lane underneath.",
        ],
      },
    ],
  },
  {
    id: "automation",
    title: "Parameter automation",
    summary: "Draw, repeat or record time-varying parameter curves across bars.",
    blocks: [
      {
        heading: "Drawing, repeating and recording lanes",
        paragraphs: [
          "Right-click any rack knob and choose Automate, or switch Sequence to Automation and pick a parameter target. Drag across the bar ruler to select a time span (hold Shift for fine grid divisions) and draw or bend segments directly.",
          "Repeat links copies of a phrase through the remaining bars; Detach lets a single bar diverge. Arm a lane's record button and move the knob during playback to capture live motion.",
          "Automation sets the moving baseline for a knob while modulation adds offsets on top. Leave headroom below 100% if velocity or LFO modulation should still open the control further.",
        ],
      },
    ],
  },
  {
    id: "files-sharing",
    title: "Files, share links & agents",
    summary: "Import files, share projects, export MP3 or WAV audio, or author with AI.",
    blocks: [
      {
        heading: "Export MP3 or WAV audio",
        paragraphs: [
          "Open Saved beside the project name, choose Share or export, then MP3 audio or WAV audio. Both download up to five minutes of stereo audio from your loop or full sequence. With scratchpad playback active, you get one bar of the focused instrument.",
        ],
      },
      {
        heading: "Scoped imports and share links",
        paragraphs: [
          "Every load in Files stages a confirmation preview showing the exact destination and what will be replaced. Even from a full Project file, you can choose to import just a Patch into one instrument or pad, a Kit, a Sequence, or a single Notes/Drums row.",
          "In My Studio, choose Share on a project or saved cut. Pick the whole project or one part of it, then choose who can open it: anyone with the link, everyone browsing Seedbank, or only you. Sharing the same item again updates the shared copy.",
        ],
      },
      {
        heading: "Authoring patches and projects with AI agents",
        paragraphs: [
          "Files → Agent text opens the human-readable Voltaflora 1 text format for the current session along with direct links to /agent-guide.md (syntax and concepts) and /agent-reference.md (generated module, socket and parameter reference). Hand both links to an AI coding agent and paste its document back to review and load.",
        ],
      },
    ],
  },
];

export interface HelpSearchHit {
  topicId: string;
  category: string;
  title: string;
  snippet: string;
}

function makeSnippet(source: string, words: readonly string[]): string {
  const lower = source.toLowerCase();
  const firstPos = words.reduce((best, w) => {
    const idx = lower.indexOf(w);
    return idx >= 0 && idx < best ? idx : best;
  }, source.length);
  const start = Math.max(0, firstPos - 36);
  const slice = source.slice(start, start + 132).trim();
  return (start > 0 ? "…" : "") + slice + (start + 132 < source.length ? "…" : "");
}

export function searchHelp(rawQuery: string): HelpSearchHit[] {
  const words = rawQuery.toLowerCase().trim().split(/\s+/).filter(Boolean);
  if (!words.length) return [];

  const hits: HelpSearchHit[] = [];
  for (const topic of HELP_TOPICS) {
    for (const block of topic.blocks) {
      const text = [topic.title, block.heading, ...block.paragraphs, ...(block.bullets ?? [])].join(
        " "
      );
      const lower = text.toLowerCase();
      if (words.every((w) => lower.includes(w))) {
        hits.push({
          topicId: topic.id,
          category: topic.title,
          title: block.heading,
          snippet: makeSnippet([block.paragraphs[0], ...(block.bullets ?? [])].join(" "), words),
        });
      }
    }
  }

  for (const group of SHORTCUT_GROUPS) {
    for (const entry of group.entries) {
      const text = `${group.title} ${entry.keys.join(" ")} ${entry.label} ${entry.detail}`;
      const lower = text.toLowerCase();
      if (words.every((w) => lower.includes(w))) {
        hits.push({
          topicId: SHORTCUTS_TOPIC,
          category: "Shortcuts and gestures",
          title: `${entry.label} (${entry.keys.join(" / ")})`,
          snippet: entry.detail,
        });
      }
    }
  }

  return hits;
}
