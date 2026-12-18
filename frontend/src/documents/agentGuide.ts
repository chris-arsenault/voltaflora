import type { Patch } from "../engine/model";
import { banks } from "../samples/banks";
import {
  directions,
  times,
  kinds,
  modes,
  orders,
  sequenceDefaults,
  sequencing,
} from "../sequencing/sequencing";
import { labels } from "../modules/tone";
import { types, generatorTypes } from "../modules/modules";
import { expressionPorts } from "../engine/expression";
import { feels } from "../sequencing/groove";
import { divisions } from "../sequencing/rhythm";
import { divisions as delay } from "../modules/stereoFx";
import { sounds } from "./musicText";
import { reductions } from "../engine/voices";
import { defaults } from "../sequencing/music";

export const sample = `Voltaflora patch 1 "Copper Rain"
# A velocity-sensitive struck voice with a dark stereo tail.
Voices 4
Add complex as bell
Set bell.Ratio to 2
Set bell.Index to 0.36
Add env as strike
Set strike.Attack to 3 ms
Set strike.Decay to 370 ms
Set strike.Sustain to 14%
Set strike.Release to 530 ms
Set strike.Gain to 0.22
Add filter as tone
Set tone.Cutoff to 1400 Hz
Set tone.Res to 0.27
Add vca as amp
Set amp.Level to 0.72
Connect note.Pitch to bell.Pitch
Connect note.Gate to strike.Gate
Connect bell.Out to tone.In
Connect tone.Out to amp.In
Connect strike.Env to amp.CV
Connect amp.Out to instrument
Map note.Velocity to strike.Gain by 0.78
Map note.Velocity to bell.Index by 0.13
Map note.Accent to tone.Cutoff by 0.21
Send A
Add reverb as hall in A
Set hall.Decay to 3.4 s
Set hall.Mix to 100%
Set strips.MainSendA to 24%
Connect Ain.Stereo to hall.In
Connect hall.Out to Aout.In
`;

export const exampleProject = `Voltaflora project 1 "Steps at dusk"
Master volume 0.6
Patch "Lantern"
Voices 4
Add osc as lead
Set lead.Wave to Tri
Add env
Add vca
Connect note.Pitch to lead.Pitch
Connect note.Gate to env.Gate
Connect lead.Out to vca.In
Connect env.Env to vca.CV
Connect vca.Out to instrument
Map note.Velocity to vca.Level by 0.55
Set vca.Level to 0.35

Sketch "Dusk"
Bars 2
Tempo 110
Meter 4/4
Swing "16th swing" at 56
Instrument order 1 1
Pattern 1
Play D3 at 0 for 3 velocity 0.84 accent
Play A3 at 3 for 1 velocity 0.56 staccato
Play C4 at 6 for 2 velocity 0.7
Play F4 at 9 for 5 velocity 0.68 with {"slides":[[0.5,0],[1,-2]]}
Pad 1 plays kick on 1/16
Pad 2 plays snare on 1/16
Pad 3 plays hat on 1/16
Drum order 1 2
Beat 1
Hits 1 at 0 6 10
Hits 2 at 4 12
Hits 3 at 2 6 10 14
Beat 2
Hits 1 at 0 7 10
Hits 2 at 4 12
Hits 3 at 2 6 10
Hit 3 at 14 velocity 0.6 chance 85 ratchets 3
Scratchpad
Play D3 at 0 for 6
Play A3 at 8 for 6
`;

function catalog() {
  const ports = (o: any) =>
    Object.entries<any>(o)
      .map(([k, v]) => k + " (" + (Array.isArray(v) ? v.join("|") : v) + ")")
      .join(", ") || "none";
  const knobs = (o: any) =>
    Object.entries<any>(o)
      .map(
        ([k, [lo, hi, base, u, int]]) =>
          k +
          " " +
          lo +
          ".." +
          hi +
          (labels[u] ? " " + labels[u].join("|") : u ? " " + u : "") +
          (int ? " integer" : "") +
          " default " +
          base
      )
      .join(", ") || "none";
  return Object.keys(types)
    .sort()
    .filter((k) => !["summer", "kit", "strips", "sendin", "sendout"].includes(k))
    .map((k) => {
      const t = types[k];
      return [
        k + " — " + t.name + ". " + t.description,
        "  Inputs " + ports(t.inputs),
        "  Outputs " + ports(t.outputs),
        "  Controls " + knobs(t.params),
        reductions[k] ? "  Method " + reductions[k][3].map((v, i) => i + " " + v).join(", ") : "",
      ]
        .filter(Boolean)
        .join("\n");
    })
    .join("\n\n");
}
export function guide() {
  return `VOLTAFLORA 1  /  AUTHORING GUIDE

Write one UTF-8 .txt file using the commands below. Return a downloadable file. Keep commentary outside the file. No plugin, network access, JavaScript, or source checkout is needed. For an instrument request, write only a patch. The musician will keep their current notes and drums. Use an entire project only when asked for both sound and music.

Name the file SoundName.patch.txt or use the matching document kind. Use one command per line. Blank lines and lines starting with # are ignored. Match capitalization of module codes, names, controls and sockets. Use straight quotes for strings. The reader is deterministic. Use only the vocabulary in this guide. To try a file, open the folder in Voltaflora, choose Import file or paste into Agent text, review the result, then load it. For edits, start from the musician's exported text and preserve unrelated lines.

WORKING PATCH
${sample}
WORKING PROJECT
${exampleProject}
DOCUMENTS
Begin with exactly one header. Replace the quoted name.
Voltaflora patch 1 "Name"       Rack commands only
Voltaflora notes 1 "Name"       Bars, Meter and instrument commands
Voltaflora kit 1 "Name"         Pad racks and a stereo kit bus, no patterns
Voltaflora drums 1 "Name"       Bars, Meter and pad or beat commands
Voltaflora sketch 1 "Name"      Timing, instrument, drums and scratchpad
Voltaflora project 1 "Name"     Master volume, Patch "Name", rack commands, optional Alternate patch "Name" with its own rack, then Sketch "Name" and music commands. Active bank A or Active bank B identifies the first patch. Master volume runs from 0 to 1.

RACK
Add osc as lead
Set lead.Wave to Square
Set lead.Tune to -12
Connect note.Pitch to lead.Pitch
Map note.Pitch to tone.Cutoff by 0.35 with {"center":60,"span":24}

Use the module codes in the catalog. Declare modules before using them. Omit “as lead” to use the module code as its name. Give repeats different names starting with a letter. The mixer and drum bus are built in. Send the final audio or stereo output to instrument. Avoid a drone by patching note.Gate into env.Gate and env.Env into vca.CV. Connect note.Pitch explicitly. Use sensible gain. A patch can have up to 128 modules including the mixer and send boundaries. Use unitdelay to choose the one-sample boundary in a feedback loop.

Connect wires from listed outputs to compatible inputs. Each input takes one wire. Check every connection against both socket types before returning the file. Multiple destinations may share an output. The built-in sources are ${Object.entries<any>(
    expressionPorts
  )
    .map(([k, v]) => k + " (" + v + ")")
    .join(", ")}.
Map any scalar output to a control by a signed normalized depth from -1 to 1. Optional “via source.Out” scales depth. Optional “with” accepts a JSON object of route settings. curve is 0.5, 1, 2 or 3. polarity is "native", "positive" or "bipolar". slew is 0–3000 ms. Pitch uses center and span. Velocity uses low and high in 0–1. A transfer has 33 values in 0–1. Use a voice reducer before mapping a per-voice signal to a shared control.

Use actual values from the catalog. Filter Mode and delay Type accept the named choices or their zero-based indices. Configure filter.bypass true passes dry input through an effect while its processor continues to run. Percent controls accept 0–1 or 0%–100% within their listed range. Numeric values may carry the listed unit. Wave accepts Sine, Saw, Square or Tri. Division accepts ${delay.map((v) => v.label).join(", ")}. A dot is dotted and T means triplet. A value followed by “ normalized” is the raw knob position from 0 to 1.

Voices accepts 1, 2, 3, 4, 6 or 8 and defaults to 4. Unison accepts 1–4 and defaults to 1. Other examples follow.
Voice glide 55
Voice legato true
Voice detune 12
Voice width 0.7
Voice phase 0.25
Voice steal "Oldest"
Voice sleep false
Configure lead.scope "auto"
Configure lead.local {"count":3,"cents":7}
Automate tone.Cutoff Smooth [[0,0.2],[0.6,0.8],[1,0.2]]
Automate scratch tone.Res Linear off [[0,0.1],[1,0.5]]

Scope is "auto", "voice" or "shared". Voice and shared wires are inferred unless overridden. Local unison applies to osc, complex and terrain. Automation uses Linear, Smooth or Step with strictly increasing normalized times from 0 through 1 and normalized control positions. Add “off” before the array to bypass. For beat-anchored lanes the array can instead be an object such as {"points":[[0,0],[1,1]],"motion":{"span":64,"range":[0.1,0.8],"repeat":{"start":16,"size":16,"points":[[0,0],[0.5,1],[1,0]],"variants":{}}}}. The span, start and size use sixteenth notes. The optional range scales the curve. Repeat plays linked copies from start through the end. Variants maps zero-based occurrence numbers to independent point arrays. Set paused to true inside repeat to restore the underlying curve. Use Configure module.property followed by a JSON value for specialized settings, including complex.carrier, complex.modWave, complex.topology, complex.back, complex.modTune, env.contour, lfo.mode, lfo.sync, lfo.division, macro.names, mseg.points, mycelium.edges, and reducer.method. The complex module accepts carrier and modWave values "Sine", "Triangle", "Saw" or "Square", topology "Through-zero", "Phase" or "Exponential", back -3..3 and tune or modTune -24..24 semitones. Exports include extended configuration as needed. Preserve Rack and Group records from exports when editing.

SOUND SOURCES

String, membrane and cavity take Strike or Gate, Pitch, Velocity and external audio at In. Patch CV directly to a material socket to add its normalized value. Musical tuning keeps the fundamental on Pitch. Physical tuning lets dimensions and material change it. Bridge is a second audio pickup. Energy is a positive control signal. The exciter can drive multiple In sockets. Bow and breath sustain with Gate.
For additive, Configure alias.spectrum takes exactly 64 amplitudes in [0,1], fundamental first.
To load a recorded bank use Configure sampler.sample {"bank":"grand","version":1,"name":"Concert grand"}. Connect Pitch, Velocity, Gate and Trigger. Use Set sampler.Mode to 1 for gated playback. Dynamics sets velocity-dependent gain and Blend fades between adjacent velocity layers. Select overrides the keyboard map using a zero-based integer or normalized CV. Keep imported user recordings embedded.
${Object.entries<any>(banks)
  .filter(([, v]) => v.group !== "Release")
  .map(([k, v]) => k + " — " + v.name + " (" + v.group + ", " + v.layers + " layers)")
  .join("\n")}

RACK SEQUENCING

Use Configure alias.seq followed by a JSON object before wiring. Omitted settings keep defaults. Short arrays overwrite the first steps. Unwired clocks follow the project. External clocks advance on rising edges. Rates are ${Object.keys(times).join(", ")}. Directions are ${directions.join(", ")}. Address is a zero-based integer or 0–1 CV. Enable loop for reset at the loop boundary.

stepseq accepts length 1–32, mode ${modes.join(", ")}, relative, pitch (integer semitones from -24 to 24 around Root or Base, or C4 in absolute mode), gate (0 rest, 1 play, 2 tie, 3 skip), velocity, accent and chance (0–1), slide (0 or 1), ratchet (1–8), a and b (-1 to 1).
cartesian uses size 4 or 8 and independent rate, direction, yRate and yDirection. Pitch, gate and a use row-major arrays with a fixed stride of eight, even at size 4.
cvseq accepts length 1–64, bipolar, cv (-1 to 1) and curve (0 hold, 1 linear, 2 smooth).
arp accepts Notes from collect, order ${orders.join(", ")}, latch, retrigger, length 1–32 and binary mask. Feed shared Event into allocator.In for voice allocation, including Chord mode. Allocator uses instrument voices and unison. Its steal policy is Oldest, Lowest or Quietest.
seqswitch uses count 2–8 and kind ${kinds.join(", ")}. Connect In1 through InN to Out, or enable reverse for In to Out1 through OutN.
divider has eight outputs P1–P8. Positive ratio entries multiply and negative ones divide, magnitude 1–32. Each offset is a fraction of one output cycle, zero to less than one.

Settings with default values. Long lanes show the first value, repeated to capacity.
${Object.keys(sequencing)
  .map(
    (k) =>
      k +
      " " +
      JSON.stringify(sequenceDefaults(k), (key, v) =>
        Array.isArray(v) && v.length > 8 ? v.slice(0, 1) : v
      )
  )
  .join("\n")}

Send A adds a return and connects the two post-fader sends to Ain and Aout to the mixer. A, B and C are available. Add effects “in A” and connect Ain.Stereo through them to Aout.In. Use Ain.Mono for a mono input. Set return effects fully wet. Set strips.MainSendA or strips.DrumsSendA to a nonzero amount. Mixer controls include strips.MainVol, strips.DrumsVol, strips.MainPan, strips.DrumsPan, summer.AVol and summer.APan. Channel gain accepts a linear amplitude or dB up to +6 dB. Pan runs from -1 to 1. Send amounts run from 0 to 1. Additional mixer inputs use Channel In1, summer.In1, summer.In1Vol and summer.In1Pan. Preserve any generated port IDs on existing Send lines. Clear connections disables default wiring and requires all dry mixer links to be written explicitly.

A generative patch can use Generate gate from eu.Gate and Generate pitch from quant.Pitch. Generator bindings accept ${Object.entries<any>(
    generatorTypes
  )
    .map(([k, v]) => k + " (" + v.join("|") + ")")
    .join(
      ", "
    )}. The sketch controls playback mode. To make a playable instrument, assume clip playback and wire the note sources directly. Use note.Pitch for pitch, note.Gate for the held note and note.Trigger for a 2 ms pulse at each new note.

MUSIC
Time starts at 0 in sixteenth notes. A 4/4 bar is 16 units. A quarter is 4, an eighth is 2 and an eighth triplet is 4/3. Bars accepts 1–16. Meter has 1–16 beats with denominator 2, 4, 8 or 16. Tempo is 35–250 quarter notes per minute. Swing amount is 0–100. Choose ${Object.keys(feels).join(", ")}. Loop bars 2 to 4 includes both endpoints. Playback clip uses the notes, Playback generator uses the rack generator. A Phrase command takes one JSON object, for example ${jsonDefaults()}.

Use Play C4 at 0 for 2 velocity 0.8. Accepts MIDI pitches 0–127 (including fractional microtones such as 63.5) or spellings such as Bb3, F#5, E4-50c, D#4+25c and C4 (60). Simultaneous notes make chords. Velocity defaults to 0.8. Optional flags are accent, staccato, slur and tie. Other modifiers include pressure, pressureEnd, timbre, timbreEnd, gate, strength, voice and bend. For example, “with {"slides":[[0.4,0],[1,7]]}” holds the pitch for 40% of the note, then rises seven semitones. Keep id and to fields on linked notes.

Use absolute times for a plain sequence. For reusable bars, use Instrument order and Pattern as in the example. A number 1–16 reuses that pattern. Zero is a rest. Use one number per bar. Pattern, Beat and Scratchpad times are local. Declare all nonzero patterns and beats. The two rows have independent numbers. Notes and Drums commands with quoted names label the rows. Scratchpad starts a separate one-bar loop. Stored loop starts another saved scratch loop.

KIT RACKS
Use a standalone kit header or append Kit "Name" after all project music. For each numbered pad, write a JSON settings object and normal rack commands. Finish with one Kit bus section. An example follows.

Voltaflora kit 1 "Wire kit"
Pad 1 {"name":"Deep","gate":120,"level":0.85,"pan":0,"choke":0}
Add kick
Connect note.Trigger to kick.Trigger
Connect note.Velocity to kick.Velocity
Connect note.Pitch to kick.Pitch
Connect kick.Out to instrument
Pad 2 {"name":"Snap"}
Add sampler
Configure sampler.sample 1
Connect note.Trigger to sampler.Trigger
Connect note.Gate to sampler.Gate
Connect note.Pitch to sampler.Pitch
Connect note.Velocity to sampler.Velocity
Connect sampler.Stereo to instrument
Kit bus "Stereo"
Connect kit.Pair to instrument

The local note sockets follow the pad's hit. Gate is 1–4000 ms, level 0–2, pan -1 to 1. Choke 0 disables choking, 1–16 share a group. In the bus, kit.Pair supplies the sum. Sampler sample indices 0–7 are kick, snare, closed hat, open hat, tom, clap, rim, silence. Preserve imported sample objects verbatim. Mode 0 plays once, 1 follows Gate and 2 loops while Gate is high. Default root is MIDI 36.
Every rack can receive pad1.Trigger (trigger), Gate, Pitch, Velocity, Chance (0–1), Ratchets and Index (integer, zero-based index), Nudge (-1..1) and Event (note event). Use pad1 through pad32. mainHeld.Pitch, Velocity, Gate and Trigger follow the newest held melody voice with a one-sample delay.

Pads 1–3 default to kick, snare and hat. Add further pads sequentially up to 32. Pad sounds are ${sounds.join(", ")}. Grids are ${Object.keys(divisions).join(", ")}. A pad can end with “with {"level":0.8,"pitch":48,"bars":1,"muted":false,"solo":false}”. In a modular kit the sound name seeds new slots. Use a kit file to replace existing pad sounds. Hits lists times. Hit sets one step with optional velocity 0–1, chance 0–100, ratchets 1–8, nudge -240..240 ticks, pitch and sound. Use times on multiples of 1/6 of a sixteenth. Without Drum order, the beat repeats across the sketch.

MODULE CATALOG
${catalog()}
`;
}
const jsonDefaults = () => JSON.stringify(defaults);
