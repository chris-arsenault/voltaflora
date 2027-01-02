# Voltaflora 1 authoring guide for agents

Voltaflora is a modular synthesizer and sequencer that runs in the browser. It imports sounds
and music from a strict plain-text format. This guide specifies that format: the document kinds,
every command, and the rules the reader enforces. Use it to write one document that a musician
can import.

The companion files for authoring are listed below.

- [agent-reference.md](agent-reference.md) lists every module with its sockets, controls and
  options, and every name list. Read it together with this guide.
- [example.patch.md](example.patch.md), [example.project.md](example.project.md) and
  [example.rig.md](example.rig.md) each hold one complete, commented document.

Authoring a document requires only these files.

Conventions:

- A fenced block gives the form of one or more lines.
- `<angle brackets>` mark a value you supply. `a|b` separates alternatives. `1..16` is an
  inclusive range. Everything else is literal.
- "The reference" means agent-reference.md.

Sections:

1. Output contract
2. Document kinds
3. The basic voice
4. Rack commands
5. Signal types
6. Sound sources
7. Rack sequencers
8. Music commands
9. Kits
10. Dynamic rigs (Bench, Transitions, States, Cues & Layers)
11. Import errors
12. Final check

## 1. Output contract

For browser app integration, use the [integration guide](INTEGRATION.md) or call
`get_guide(topic="integration")` for headless playback, external knob control
and React rack exercises. The instructions below apply to authoring documents.

1. Return one document as a downloadable UTF-8 text file. Put commentary in your reply. The
   file holds only the document. Where you cannot attach a file, reply with the document alone
   in one code block.
2. Name the file after its content and kind: `<Name>.<kind>.txt`.
3. Start with the header from section 2. Blank lines and comments may come before it.
4. Write one command per line. A comment is a whole line that starts with `#`. The reader skips
   comments and blank lines.
5. Copy module codes, module names, sockets and controls letter for letter. They are
   case-sensitive.
6. Use straight double quotes for names, and valid JSON wherever a command takes JSON.
7. Use the commands in this guide and the modules, sockets, controls and names in the reference.
   The reader is deterministic and strict. It loads a document only when every line is valid.
8. Write the smallest kind that answers the request. A request for a sound gets a patch, which
   keeps the musician's notes and drums. A request for both sound and music gets a project.
9. To change existing work, start from the musician's exported text. Edit what was asked and
   keep every other line as exported, including lines this guide leaves undescribed.
10. Tell the musician how to load the file. In Voltaflora, choose Files, then Agent text, paste
    the document and choose Review import. Files, Open, Import file reads a saved file. The
    preview names what the import replaces before anything changes.

## 2. Document kinds

The header is the first command:

```
Voltaflora <kind> 1 "<Name>"
```

The `1` is the format version. The name has 1 to 96 characters.

| Kind      | Holds                                                                                                                                                          | Loading it replaces                                                              |
| --------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| `patch`   | rack commands (section 4)                                                                                                                                      | the selected instrument: modules, voice settings, modulation and rack automation |
| `fx`      | rack commands between `fxin.Stereo` or `fxin.Mono` and `fxout.In`                                                                                              | the selected effect rack (`Send A`, `Send B`, `Send C`, or `Kit bus`)            |
| `notes`   | `Bars`, `Meter` and melody commands (section 8)                                                                                                                | the selected instrument's melody row                                             |
| `drums`   | `Bars`, `Meter` and drum commands (section 8)                                                                                                                  | the drum row                                                                     |
| `sketch`  | timing, 1..4 melody rows, drums and scratchpad (section 8)                                                                                                     | all music and timing; the app calls this a Sequence                              |
| `kit`     | pad racks and a kit bus (section 9)                                                                                                                            | pad sounds, balance, choke groups and the kit bus                                |
| `project` | 1..4 instruments with A/B banks, session sends/mixer, one sketch, an optional kit and optional dynamic rig sections (Bench, Transitions, States, Cues, Layers) | the entire session                                                               |

Where to find common requests:

- A drum machine or beat: write drum hits (section 8, Drums). The factory drum sounds need no kit.
- Custom or recorded drum sounds: add a kit (section 9).
- Bass lines, drums or melodies that play themselves: section 7, Music that plays itself.

A notes or drums document leaves the tempo, the swing and the other row as they are.

A project puts its parts in this order:

```
Voltaflora project 1 "<Name>"
Master volume <0..1>
Active bank <A|B>
Instruments <2..4>
Patch "<Name>"
<rack commands and compositional sends/mixer>
Alternate patch "<Name>"
<rack commands>
Instrument <2..4> bank <A|B>
Instrument <2..4> "<Name>"
<pure instrument rack commands>
Alternate instrument <2..4> "<Name>"
<pure instrument rack commands>
Sketch "<Name>"
<music commands>
Kit "<Name>"
<pad sections and the kit bus>
<optional Bench, Transition, State, Cue and Layer sections (section 10)>
```

- `Patch` and `Sketch` are required, once each, in that order.
- `Master volume` (default 0.64), `Active bank` (default A), `Instruments` (default 1, up to 4),
  `Alternate patch`, `Instrument 2..4` sections, `Kit` and dynamic rig sections are optional.
- `Active bank` names the bank that holds `Patch`. `Alternate patch` is the sound in the other
  bank. Each extra instrument `2..4` has its own optional `Instrument <n> bank <A|B>` and
  `Alternate instrument <n> "<Name>"`.
- Effect sends (`Send A|B|C`) and the session mixer are compositional and live on `Patch`. Place
  instrument-specific delays or effects inline inside that instrument's rack before `instrument`.
- `Kit` comes after all music commands. Dynamic rig sections (`Bench`, `Transition`, `State`,
  `Cue`, `Layer`; section 10) come at the end of the project after `Sketch` and any `Kit`.

## 3. The basic voice

A rack is one instrument's graph of modules. A patch document describes one rack. A playable
rack contains this chain, where `<source>` is a module from Sound sources in the reference that
has a `Pitch` input and an `Out` output:

```
Voltaflora patch 1 "<Name>"
Voices <count>
Add <source> as <voice>
Add env
Add vca
Connect note.Pitch to <voice>.Pitch
Connect note.Gate to env.Gate
Connect <voice>.Out to vca.In
Connect env.Env to vca.CV
Connect vca.Out to instrument
```

Choose the source, set the controls that shape the sound, and add filters, effects, modulation
and sends around the chain. Keep these four properties:

- Pitch reaches every pitched source. Connect `note.Pitch` to each one. An unpatched `Pitch`
  input rests at one fixed note, which the reference lists as Unpatched.
- A gated envelope controls the level. Connect `note.Gate` to an envelope and the envelope to
  `vca.CV`, so each note starts and ends. An unpatched `vca.CV` stays fully open.
- One wire reaches `instrument`. It is the rack's audio output and carries the sound to the
  mixer.
- The level is moderate. Voices add together, so keep the level that reaches `instrument`
  between 0.2 and 0.5 for a full-range polyphonic source.

Section 6 covers sources that take a strike or play a recording.

## 4. Rack commands

Rack commands fill a patch document, each `Patch` section of a project, and each pad and bus of
a kit. Add a module before any line that names it. A readable order is voice settings, then
modules with their `Set` and `Configure` lines, then `Connect`, `Map`, sends and `Automate`.

### Add

```
Add <code>
Add <code> as <name>
Add <code> as <name> in <A|B|C>
```

- `<code>` is a module code from the reference.
- Without `as`, the module's name is its code. Give each further module of the same code its
  own name with `as`.
- A name starts with a letter and continues with letters, digits, `_` or `-`. Each name is
  unique in its rack. Studio shows it on the module and writes it back unchanged.
- Reserved names: `note`, `instrument`, `instout`, `effect`, `return`, `fxin`, `fxout`, `kit`,
  `strips`, `summer`, `sendin`, `sendout`, `mainHeld`,
  `inst2Held` to `inst4Held`, `pad1` to `pad32`, and `Ain`, `Aout`, `Bin`, `Bout`, `Cin`, `Cout`.
- `in A` places the module in send return A. Write `Send A` first.
- A rack holds up to 128 modules. The built-in mixer uses three and each send uses two.

### Set

```
Set <name>.<Control> to <value>
```

The reference gives each control's range, unit and default. A control you leave unset keeps its
default.

| Value form              | Use it for                                                  |
| ----------------------- | ----------------------------------------------------------- |
| `<number>`              | any control, within its range                               |
| `<number> <unit>`       | a control whose range shows a unit; write that same unit    |
| `<number>%`             | a control whose range reads `0..1 or 0%..100%`              |
| `<choice name>`         | a control that lists names; its index works as well         |
| `<position> normalized` | any control; the position along the knob travel from 0 to 1 |

- A control marked for whole numbers takes whole numbers.
- Write each value in the unit its control shows. The reader reads units and does no
  conversion.
- A percentage control takes either a fraction from 0 to 1 or a percentage with its `%` sign.

### Connect

```
Connect <name>.<Output> to <name>.<Input>
Connect <name>.<Output> to instrument
```

- The output's type must appear among the types the input accepts. The reference gives both.
  Section 5 lists converters.
- Each input takes one wire. An output feeds any number of inputs. Combine several signals in
  `mix` ahead of a shared input.
- `instrument` accepts audio or stereo and takes one wire.
- A feedback loop is allowed. Put `unitdelay` on the returning wire to set where the one-sample
  delay falls.

Built-in sources are ready without an `Add` line:

| Source          | Type     | Carries                     |
| --------------- | -------- | --------------------------- |
| `note.Pitch`    | pitch    | MIDI note of the voice      |
| `note.Velocity` | velocity | 0..1 strength of the note   |
| `note.Gate`     | gate     | high while the note is held |
| `note.Trigger`  | trigger  | 2 ms pulse at each new note |
| `note.Slur`     | gate     | high on a slurred note      |
| `note.Staccato` | gate     | high on a staccato note     |
| `note.Accent`   | gate     | high on an accented note    |
| `note.Pressure` | cv       | per-note pressure           |
| `note.Timbre`   | cv       | per-note timbre             |
| `note.Bend`     | cv       | per-note bend               |

Every rack can also read the drum pads and the melody:

- `pad1` to `pad32`, one per drum pad, written as in `pad1.Trigger`: `Trigger` (trigger), `Gate`
  (gate), `Pitch` (pitch), `Velocity` (velocity), `Chance` (cv, 0..1), `Ratchets` (integer),
  `Index` (integer, zero-based), `Nudge` (cv, -1..1) and `Event` (event).
- `mainHeld`, the newest held voice on Instrument 1, one sample late: `Pitch` (pitch), `Velocity`
  (velocity), `Gate` (gate) and `Trigger` (trigger).
- `inst2Held`, `inst3Held` and `inst4Held`, the newest held voice on Instruments 2 to 4, with
  the same four outputs as `mainHeld`.

### Map

```
Map <name>.<Output> to <name>.<Control> by <depth>
Map <name>.<Output> to <name>.<Control> by <depth> via <name>.<Output>
Map <name>.<Output> to <name>.<Control> by <depth> with {<options>}
Map <name>.<Output> to <name>.<Control> by <depth> via <name>.<Output> with {<options>}
```

`Map` adds modulation to a control and leaves the input sockets free.

- `<depth>` is a plain number from -1 to 1. It is a fraction of the control's full travel.
- The source is a scalar output (section 5). Convert a structured output to a scalar first.
- `via` names a second output that scales the depth, such as a macro.
- Any number of `Map` lines can target one control.
- Reduce a per-voice signal with a Voices module from the reference before mapping it to a
  control on a shared module such as a send effect.

Options are a JSON object with any of these keys:

| Key           | Value                                   | Meaning                                                                                                                  |
| ------------- | --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `curve`       | 0.5, 1, 2 or 3                          | response curve, default 1                                                                                                |
| `polarity`    | `"native"`, `"positive"` or `"bipolar"` | `"native"` keeps the source's range, `"positive"` maps a bipolar source to 0..1, `"bipolar"` maps a 0..1 source to -1..1 |
| `slew`        | 0..3000                                 | smoothing in ms                                                                                                          |
| `center`      | 0..127                                  | pitch sources: the note at zero, default 60                                                                              |
| `span`        | 1..127                                  | pitch sources: semitones to full depth, default 60                                                                       |
| `low`, `high` | 0..1, with `low` below `high`           | velocity sources: the input window                                                                                       |
| `transfer`    | array of exactly 33 values in 0..1      | custom response shape                                                                                                    |

### Voice settings

```
Voices <1|2|3|4|6|8>
Unison <1..4>
Voice glide <0..500>
Voice legato <true|false>
Voice detune <0..60>
Voice width <0..1>
Voice phase <0..1>
Voice steal <"Oldest"|"Lowest"|"Quietest">
Voice sleep <true|false>
Label "<text>"
From "<slug>"
```

| Line           | Meaning                                                                                          | Default        |
| -------------- | ------------------------------------------------------------------------------------------------ | -------------- |
| `Voices`       | polyphony                                                                                        | 4              |
| `Unison`       | stacked copies of each voice                                                                     | 1              |
| `Voice glide`  | portamento in ms                                                                                 | 0              |
| `Voice legato` | `true` connects overlapping notes without retriggering                                           | `false`        |
| `Voice detune` | unison detune in cents                                                                           | 10             |
| `Voice width`  | unison stereo width                                                                              | 0.68           |
| `Voice phase`  | unison phase spread                                                                              | 0.25           |
| `Voice steal`  | the voice a new note takes: `"Oldest"`, `"Lowest"` pitch or `"Quietest"`                         | `"Oldest"`     |
| `Voice sleep`  | `true` pauses silent voices after release; `false` keeps drones and self-playing patches running | unset          |
| `Label`        | display label                                                                                    | the patch name |
| `From`         | the Seedbank patch this one is based on                                                          | none           |

Write the value after `Voice <setting>` as JSON: a number, `true` or `false`, or a quoted string.

`From` works in a patch and in each instrument of a project, but not in an effect or a kit. Text
read from Seedbank already has it. Keep the line when you change controls, voices, cables or
modulation. Seedbank then stores your patch as a variation, and lists the original and all its
variations as one entry. If you add, remove or replace a module, the patch becomes a new original
and `From` has no effect.

### Configure

```
Configure <name>.<option> <JSON value>
```

`Configure` sets what a knob cannot. Each module's option table in the reference lists the
options it takes. These apply to many modules:

| Option   | Value                             | Meaning                                                                             |
| -------- | --------------------------------- | ----------------------------------------------------------------------------------- |
| `scope`  | `"auto"`, `"voice"` or `"shared"` | `"auto"`, the default, infers one copy per voice or one shared copy from the wiring |
| `bypass` | `true` or `false`                 | passes the dry input while the processor keeps running                              |
| `local`  | `{"count":1..8,"cents":0..100}`   | unison inside one `osc`, `osc3`, `complex`, `terrain` or `wavetable`                |
| `seq`    | `{<settings>}`                    | sequencer settings, section 7                                                       |

Exports carry further `Configure` lines such as `rackSlot`. Keep them unchanged.

### Automate

```
Automate <name>.<Control> <Linear|Smooth|Step> <points>
Automate <name>.<Control> <Linear|Smooth|Step> off <points>
Automate scratch <name>.<Control> <Linear|Smooth|Step> <points>
```

- `<points>` is a JSON array of `[<time>,<position>]` or `[<time>,<position>,<curve>]`.
- Time runs from 0 at the start of the sequence to 1 at its end. The first time is 0, the last
  is 1, and times rise strictly.
- Position is the knob position from 0 to 1. Curve is 0.1 to 8 and bends a `Linear` segment.
- `off` stores the lane bypassed. `scratch` puts the lane on the scratchpad loop.
- Write these keywords with the capitals shown.

A beat-anchored lane takes an object in place of the array. The second line is the form of
`<repeat>`:

```
{"points":<points>,"motion":{"span":<sixteenths>,"range":[<low>,<high>],"repeat":<repeat>}}
{"start":<sixteenths>,"size":<sixteenths>,"points":<points>,"variants":{"<copy>":<points>}}
```

- `span` is the lane's length, 1 to 2048 sixteenths.
- `range` is optional and scales the curve between two knob positions.
- `repeat` is optional. It plays linked copies of its points from `start` through the end,
  each `size` long. `variants` maps zero-based copy numbers to their own points and can be `{}`.
- `"paused":true` inside `repeat` restores the underlying curve.

### Sends and the mixer

The session mixer has a `Main` strip (Instrument 1), optional `Inst2` to `Inst4` strips when
`Instruments <2..4>` is declared, and a `Drums` strip. Compositional sends and mixer channels are
configured in `Patch`, never inside `Instrument 2..4`. These controls exist on `strips`:

| Control                                                                   | Value                                                                                    | Default            |
| ------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- | ------------------ |
| `strips.MainVol`, `strips.Inst2Vol`..`strips.Inst4Vol`, `strips.DrumsVol` | channel gain: amplitude from 0 to 1.99, or decibels up to +6 dB written as `<number> dB` | 0.86 (1 for Drums) |
| `strips.MainPan`, `strips.Inst2Pan`..`strips.Inst4Pan`, `strips.DrumsPan` | -1 left to 1 right                                                                       | 0                  |

```
Send <A|B|C>
```

`Send` adds a return bus fed after the faders by both strips. A send named `<S>` gives the rack:

| Name                                                                                      | Kind                                   | Purpose                             |
| ----------------------------------------------------------------------------------------- | -------------------------------------- | ----------------------------------- |
| `<S>in.Stereo`                                                                            | output, stereo                         | the send signal                     |
| `<S>in.Mono`                                                                              | output, audio                          | the send signal in mono             |
| `<S>out.In`                                                                               | input, audio or stereo                 | returns the wet signal to the mixer |
| `strips.MainSend<S>`, `strips.Inst2Send<S>`..`strips.Inst4Send<S>`, `strips.DrumsSend<S>` | control, `0..1 or 0%..100%`, default 0 | send amounts                        |
| `summer.<S>Vol`, `summer.<S>Pan`                                                          | control                                | return gain and pan                 |

A send effect is built in this order:

```
Send <S>
Add <effect> as <name> in <S>
Set <name>.Mix to 100%
Set strips.MainSend<S> to <amount>
Connect <S>in.Stereo to <name>.In
Connect <name>.Out to <S>out.In
```

- Set the effect's `Mix` to 100% so the return is fully wet.
- Feed an effect whose `In` accepts only audio from `<S>in.Mono`.
- Raise a send amount above its default of zero so the return is heard.
- An exported `Send` line can carry two port IDs after the letter. Keep them.

```
Channel In<n>
```

`Channel` adds a mixer input. `Channel In<n>` creates the input `summer.In<n>`, which accepts
audio or stereo, and the controls `summer.In<n>Vol` and `summer.In<n>Pan`. Number the inputs
from 1.

```
Clear connections
```

`Clear connections` removes every wire, including the mixer's own. It appears in exports whose
mixer was rewired by hand. Keep it and the wires after it when editing such an export. New
documents rely on the default mixer wiring.

### Generate

```
Generate <event|pitch|gate|velocity> from <name>.<Output>
```

`Generate` binds a module output to the generator that plays when the sketch says
`Playback generator`. `event` takes an event output, `pitch` a pitch output, `gate` a gate or
trigger, and `velocity` a velocity or cv. The musician's sketch chooses the playback mode, so
build a playable instrument on the `note.` sources. In generator playback those sources follow
the bound outputs. Section 7, Music that plays itself, has a complete example.

### Lines that belong to exports

`Rack <setting> <JSON>` and `Group <JSON>` lines store editor state and saved module groups.
Keep them unchanged when editing an export.

## 5. Signal types

A wire carries one type. `Map` takes scalar sources.

| Type       | Class      | Carries                                             |
| ---------- | ---------- | --------------------------------------------------- |
| audio      | scalar     | sample stream, -1..1                                |
| cv         | scalar     | control signal, -1..1                               |
| pitch      | scalar     | MIDI note number, 0..127, fractions allowed         |
| velocity   | scalar     | 0..1, held for the note                             |
| gate       | scalar     | 0 or 1 while held                                   |
| trigger    | scalar     | short pulse                                         |
| hz         | scalar     | frequency, 0..20000                                 |
| integer    | scalar     | count, 0..32                                        |
| stereo     | structured | two audio channels                                  |
| notes      | structured | the held notes, up to 32                            |
| event      | structured | note-on and note-off events with pitch and velocity |
| spectrum   | structured | 8,193 reassigned bins, from DC to Nyquist           |
| buffer     | structured | 256-sample frame                                    |
| excitation | structured | one audio lane per voice, up to 32                  |

Converters. Here a signal is audio, cv, pitch, gate, trigger or velocity.

| From           | To         | Module                                                                                                                               |
| -------------- | ---------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| pitch          | cv         | `p2cv`                                                                                                                               |
| pitch          | hz         | `freq`                                                                                                                               |
| hz             | pitch      | `hzpitch`                                                                                                                            |
| cv             | pitch      | `quant`                                                                                                                              |
| signal         | cv         | `map`, `hold`                                                                                                                        |
| signal         | gate       | `cmp`                                                                                                                                |
| gate           | trigger    | `edge`                                                                                                                               |
| audio          | stereo     | `out`, `stereo`                                                                                                                      |
| stereo         | audio      | `split`                                                                                                                              |
| pitch and gate | event      | `event`                                                                                                                              |
| event          | pitch      | `unpack`                                                                                                                             |
| event          | voices     | `allocator`                                                                                                                          |
| pitch          | notes      | `collect`                                                                                                                            |
| notes          | pitch      | `chordread`                                                                                                                          |
| voices         | one signal | `voicesum` (audio), `voicereduce` (cv, velocity), `gatereduce` (gate), `triggermerge` (trigger), `voiceselect`, `stereosum` (stereo) |

## 6. Sound sources

### Physical models: string, membrane, cavity, reed, tract

- `Strike` takes a trigger or gate for a struck or plucked note. `Gate` sustains friction,
  breath and bow excitation. `In` takes external audio.
- `Pitch` and `Velocity` take the note. `Tuning` set to Musical keeps the fundamental on
  `Pitch`. Physical lets dimensions and material set it.
- A cv wire into a material socket such as `Tension` or `Damping` adds to that control.
- `Out` is the main output. `Bridge` is a second pickup. `Energy` is a positive control signal.
- One `exciter` can drive several `In` sockets. Its Friction, Breath and Bow types sustain while
  `Gate` is high.
- `reed` models a pitched vibrating lip (`Lip` mode, brassy midrange) or single reed (`Reed`
  mode) coupled to a bore waveguide. Connect `note.Pitch` and `note.Gate`, push `Pressure`,
  `Tension` and `Overblow` for barks, growls and register jumps, or couple its `Lip` output and
  `Feedback` input with `cavity` or `tract`.
- `tract` is a six-section Kelly-Lochbaum vocal tract waveguide that accepts arbitrary audio on
  `In` (for example `fluid`, `reed`, `wavetable` or `sampler`). Modulate `Throat`, `Tongue`,
  `Constrict`, `Mouth` and `Length` for gulping, sucking, whispering and talking articulation.

### Procedural liquid, wavetable warp and glitch synthesis

- `fluid` generates seeded turbulent air, viscous flow, Minnaert rising-chirp bubbles and
  obstructed suction sputtering. Gate it with `Gate`, pop bursts with `Trigger`, or patch
  `fluid.Out` straight into `tract.In` or `resbank.In`.
- `wavetable` scans six 8-frame banks (`Analog`, `Vocal`, `Brass`, `Metallic`, `Acid`,
  `Digital`) with continuous `WarpMode` transforms (`Bend`, `AsymSync`, `Fold`, `Stretch`,
  `Remap`), audio-rate `FM`, post-table `Fold`, `analog` drift and `local` unison.
- `fold` is a stereo-capable dispersive wavefolder (`Out` mono, `Pair` stereo) with all-pass
  `Disperse`/`Freq`, `Asym` bias, frequency `Tilt`, `Feedback` and `Skew`.
- `resbank` morphs across four stereo resonant modes (`Peak`, `Notch`, `Band`, and a 4-line
  sub-50 ms saturating `Feedback` delay matrix) with optional `Pitch` tracking, `Spacing`,
  `Dispersion`, `Coupling`, `Drive` and `Damp`.
- `specmorph` transforms between two arbitrary audio or stereo sources (`A` and `B`) via
  1024-point overlap-add STFT spectral morphing (`Morph` geometric interpolation, `Formant`
  envelope/excitation split controlled by `Body`, and `Intersect` shared-harmonic core) or
  `Bridge` mode (the classic resonant pitch-bridge sweep that ramps high-Q resonance onto the
  auto-tracked or `Pitch`-locked note, hands off `A` to `B` inside the ringing core, and opens
  back out). Its `Peak` output exposes the live tracked frequency in Hz.
- `glitch` coordinates deterministic (`Seed`), clock-synced or triggered glitch bursts across
  multiple modules: wire `glitch.Gate` to `stutter.Freeze` or `corrupt.Trigger`, and `Map`
  `glitch.Intensity`, `glitch.A`, `glitch.B` and `glitch.Recover` to targets; all outputs return
  cleanly to `0` after `Recovery` ms so parameters snap back to their authored positions.
- `stutter` (Buffer Mangler) adds seeded `Disorder` slice jumps/omissions, `Reverse`, `Span`
  (1..8 slices), `Retrig`, and unsynced millisecond micro-slices (`Configure stutter.sync false`
  with `Time` down to `5 ms`). `corrupt` adds seeded, triggerable `BitFlip`, `StuckBit`,
  `PacketLoss`, `Underrun` and `Mixed` digital fault bursts.

### Additive

`Configure <name>.spectrum <array>` takes exactly 64 amplitudes from 0 to 1, fundamental first.

### Sampler

```
Configure <name>.sample <0..7>
Configure <name>.sample {"bank":"<id>","version":1,"name":"<Label>"}
```

- A number selects a built-in drum hit: 0 kick, 1 snare, 2 closed hat, 3 open hat, 4 tom,
  5 clap, 6 rim, 7 silence.
- A bank object loads a recorded instrument. `bank` is an id from Sample banks in the
  reference, `version` is 1 and `name` is the label shown in the app.
- Connect `Pitch`, `Velocity`, `Gate` and `Trigger`. `Mode` 0 plays once, 1 follows `Gate` and
  2 loops while `Gate` is high. A keyboard instrument uses `Mode` 1.
- `Dynamics` sets how much velocity changes gain. `Blend` fades between neighboring velocity
  layers. `Select` overrides the key map with a zero-based integer or a 0..1 cv.
- An export can embed a user recording in a sample object. Keep that object unchanged.

## 7. Rack sequencers

```
Configure <name>.seq {<settings>}
```

- Write the `seq` line right after the `Add` line and before any `Connect`, because it sets the
  module's sockets.
- Each sequencer's settings table in the reference gives the accepted values and defaults.
  Settings you omit keep their defaults. An array shorter than its lane replaces the first steps
  and leaves the rest.
- An unwired `Clock` follows the project at `rate`. A wired `Clock` advances on each rising
  edge.
- `Address` takes a zero-based integer or scans the steps with a 0..1 cv.
- A sequencer's `Pitch`, `Gate`, `Trigger` and `Velocity` outputs can drive a voice in place of
  the `note.` sources. That voice plays whenever the transport runs.

Settings shared by the clocked modules:

| Setting     | Meaning                                     |
| ----------- | ------------------------------------------- |
| `rate`      | step length, a rate name from the reference |
| `swing`     | `true` follows the project swing            |
| `loop`      | `true` resets at the loop boundary          |
| `direction` | the order steps play in                     |

What the other settings mean, by module. A lane is an array with one value per step.

| Module      | Settings                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| ----------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `stepseq`   | `length` is the number of steps played. `mode` sets what the `Run` input does: Free keeps stepping and plays while `Run` is high, Gated steps only while `Run` is high, Retrigger also restarts on each `Run` rise, and One-shot plays one pass per `Run` rise. Lanes: `pitch` in whole semitones around `Base`, or around the `Root` input when wired, or around C4 when `relative` is `false`; `gate` 0 rest, 1 play, 2 tie, 3 skip; `velocity`, `accent` and `chance` as fractions; `slide` 0 or 1; `ratchet` repeats per step; `a` and `b` free lanes on outputs `A` and `B`. |
| `cartesian` | `size` is the number of steps along each axis. `rate` and `direction` drive X. `yRate` and `yDirection` drive Y. The lanes `pitch`, `gate` and `a` hold cells row by row with eight per row at either size.                                                                                                                                                                                                                                                                                                                                                                       |
| `cvseq`     | `length` is the number of steps played. `bipolar` set to `true` outputs each value as written, and `false` maps -1..1 onto 0..1. Lanes: `cv` per step; `curve` 0 hold, 1 linear, 2 smooth.                                                                                                                                                                                                                                                                                                                                                                                        |
| `arp`       | `order` picks the next held note, and Chord plays them together. `latch` keeps the notes after the keys are released. `retrigger` restarts the pattern when new notes begin. The `mask` lane plays a step on 1 and rests on 0.                                                                                                                                                                                                                                                                                                                                                    |
| `seqswitch` | `count` inputs of type `kind` step to one output. The sockets are `In1` to `In<count>` and `Out`, or `In` and `Out1` to `Out<count>` when `reverse` is `true`.                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `divider`   | `ratio` holds eight whole numbers for outputs `P1` to `P8`: positive multiplies the clock and negative divides it. `offset` delays each output by a fraction of its cycle.                                                                                                                                                                                                                                                                                                                                                                                                        |
| `busclock`  | `rate` sets the division its Pulse follows.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `allocator` | `steal` picks the voice a new event takes.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |

To arpeggiate held notes, connect `note.Pitch` to `collect.In`, `collect.Out` to `arp.Notes` and
`arp.Event` to `allocator.In`. Then drive the voice from the allocator's `Pitch`, `Gate`,
`Trigger` and `Velocity` outputs in place of the `note.` sources. The allocator follows the
rack's `Voices` and `Unison` settings, which lets Chord order play its notes together.

### Music that plays itself

Modules can compose as the transport runs. There are two ways:

- `Generate` with `Playback generator` plays an instrument from module outputs in place of its
  written notes. Bind `gate` and `pitch`, or `event`. One rack then plays both written notes and
  generated ones.
- A sequencer wired straight to a sound plays whenever the transport runs, in either playback
  mode. Use this for generated drums: connect one `eu` to the `Trigger` of each drum module.

Useful sources are `eu` for rhythms, `turing` through `quant` for pitches, `dejavu` for random
loops of both, and `stepseq` and `arp` for set patterns. Their seeds and settings decide the
result, so the same document always starts the same way. This project has a generated bass and
generated drums:

```voltaflora
Voltaflora project 1 "Self-playing groove"

Patch "Bass"
Voices 1
Add turing
Set turing.Change to 0
Add quant
Set quant.Scale to Minor
Add eu
Set eu.Hits to 7
Add osc
Add env
Add vca
Connect turing.CV to quant.CV
Connect note.Pitch to osc.Pitch
Connect osc.Out to vca.In
Connect note.Gate to env.Gate
Connect env.Env to vca.CV
Connect vca.Out to instrument
Generate pitch from quant.Pitch
Generate gate from eu.Gate

Instrument 2 "Drums"
Voices 1
Add eu
Set eu.Hits to 4
Add kick
Add eu as eu2
Set eu2.Hits to 2
Set eu2.Shift to 4
Add snare
Add eu as eu3
Set eu3.Hits to 11
Add metal
Add mix
Connect eu.Pulse to kick.Trigger
Connect eu2.Pulse to snare.Trigger
Connect eu3.Pulse to metal.Trigger
Connect kick.Out to mix.A
Connect snare.Out to mix.B
Connect metal.Out to mix.C
Connect mix.Out to instrument

Sketch "Groove"
Bars 2
Tempo 110
Notes "Bass"
Playback generator
```

## 8. Music commands

Time counts sixteenth notes from 0. A quarter note is 4, an eighth is 2 and an eighth triplet is
4/3. Times and lengths are decimals or fractions written `<a>/<b>`. A bar holds
beats x 16 / unit sixteenths: 16 in 4/4, 12 in 3/4 and 6/8, 14 in 7/8.

A sketch writes its parts in this order: timing, melody, drums, scratchpad. The reference lists
the swing feels, drum sounds, drum grids and scales under Music names.

### Timing

```
Bars <1..16>
Meter <beats>/<unit>
Tempo <35..250>
Swing "<feel>" at <0..100>
Loop bars <first> to <last>
```

- `Bars` and `Meter` work in notes, drums, sketch and project. `Tempo`, `Swing` and `Loop bars`
  work in sketch and project.
- Defaults: 1 bar, or one bar per entry when an order is given; `Meter` 4/4; `Tempo` 120.
- `Meter` takes 1 to 16 beats and a unit of 2, 4, 8 or 16.
- `Tempo` counts quarter notes per minute.
- `<feel>` is a swing feel name.
- `Loop bars` counts from 1 and includes both ends.

### Melody

```
Notes "<Row name>"
Key <Root> <Scale>
Playback <clip|generator>
Play <pitch> at <time> for <length>
Play <pitch> at <time> for <length> <modifiers>
Play <pitch> at <time> for <length> <modifiers> with {<JSON>}
```

- `Key <Root> <Scale>` is optional (for example `Key D Minor`, `Key F# Dorian`, or
  `Key Bb Hijaz`). `<Root>` is a note name `C`..`B` (with optional `#` or `b`) or integer
  `0..11`, and `<Scale>` is any of the 27 scale names listed under Music names in the
  reference. Declaring `Key` records the track's explicit source key for runtime modal
  remapping (`setKey`, rig `key` patches) and key-aware one-shot triggers (`trigger`); when
  omitted, the engine falls back to `Phrase` key metadata or infers the key from the track's
  notes.
- Pitch is a MIDI number from 0 to 127, fractions included, or a note name: a letter A to G, an
  optional `#` or `b`, an octave, and an optional cents offset written `+<cents>c` or
  `-<cents>c`. C4 is MIDI 60.
- Notes that share a time form a chord.
- Modifiers follow in any order:
  - `velocity <0..1>`, default 0.8
  - the flags `accent`, `staccato`, `slur`, `tie`
  - `pressure`, `pressureEnd`, `timbre`, `timbreEnd`, `bend`, `gate`, `strength`, `strum`, `voice`,
    each followed by a number
- `with` ends the line. Its JSON keys support:
  - `slides`: `[[<position>,<semitones>], ...]` where each pair gives the pitch offset reached at
    that position along the note (positions rise from above 0 to 1).
  - `vibrato`: `[<depthSemitones>,<rateHz>,<startFraction>]` (`0 < depth <= 4`, `0.5 <= rate <= 20`,
    `0 <= start < 1`).
  - `trill`: `[<intervalSemitones>,<steps>,<startFraction>]` (`0.05 <= |interval| <= 24`, whole
    `steps` `2..32`, `0 <= start < 1`).
- Exported notes can carry `id` and `to` in the JSON. Keep both on linked notes.
- `Playback clip`, the default, plays the written notes. `Playback generator` plays the outputs
  that `Generate` binds in the rack (section 7, Music that plays itself). Without any `Generate`
  line it is silent.

```
Phrase {<settings>}
```

`Phrase` composes nothing and changes no sound. `root` and `scale` set the key the piano roll
shows. Exports can carry the other settings from older versions. Keep them.

Write a plain sequence with times counted from the start of the sequence. Write reusable bars
with patterns:

```
Instrument order <n> <n> ...
Pattern <n>
```

- `Instrument order` gives one number per bar, up to 16 bars: 1 to 16 names a pattern and 0 is
  a rest. Write it once, before the first `Play` line.
- `Pattern <n>` starts that pattern. `Play` times inside it count from the start of the bar.
- Define every pattern the order names. Give the order an entry for every bar.

In a multi-instrument `sketch` or `project`, follow Instrument 1's melody block with one section
for each extra instrument (`2..4`) before `Drums`:

```
Instrument <2..4> notes
Key <Root> <Scale>
Playback <clip|generator>
Instrument order <n> <n> ...
Pattern <n>
Play <pitch> at <time> for <length>
```

Each instrument track can carry its own optional `Key <Root> <Scale>` line (and a standalone
`notes` document can declare `Key <Root> <Scale>` in the same way).

### Drums

This is the drum machine: up to 32 pads, each with a factory sound and a row of hits. It is ready
in every sketch and project, and a `drums` document holds a beat on its own. No kit, patch or
recording is needed. No command writes a beat for you, so place the hits yourself. `chance`,
`every`, `ratchets` and `human` add variation. For drums that generate themselves, see
section 7, Music that plays itself. A complete beat:

```voltaflora
Voltaflora drums 1 "Four on the floor"
Bars 2
Pad 4 plays clap on 1/16 with {"level":0.7}
Pad 5 plays openhat on 1/16
Drum order 1 2
Beat 1
Hits 1 at 0 4 8 12
Hits 2 at 4 12
Hits 3 at 0 2 4 6 8 10 12 14
Beat 2
Hits 1 at 0 4 8 12
Hits 2 at 4 12
Hit 2 at 15 velocity 0.5 ratchets 3 roll build
Hit 3 at 6 chance 60
Hit 4 at 12 every 1:2
Hits 5 at 14
```

```
Drums "<Row name>"
Pad <n> plays <sound> on <grid>
Pad <n> plays <sound> on <grid> with {<JSON>}
Hits <pad> at <time> <time> ...
Hit <pad> at <time> <options>
```

- Pads 1 to 3 exist already as kick, snare and hat on 1/16. Add pads 4 to 32 in order.
- `<sound>` is a drum sound name and `<grid>` is a drum grid name.
- Pad JSON keys: `level` 0..1, `pitch` whole MIDI note 0..127 (default 36), `bars` 1..16,
  `human` 0..100 (seeded timing and velocity humanize %), `muted` and `solo` `true` or `false`.
  Keep any other keys an export carries.
- `Hits` lists plain hits. `Hit` sets one hit, with options in any order: `velocity <0..1>`,
  `chance <0..100>`, `ratchets <1..8>`, `roll <even|build|fade|rush|bounce|rise>`, `flam <0..3>`,
  `every <A:B>`, `nudge <-240..240>` ticks, `pitch <note>`, `sound <sound>`.
- A drum time is a multiple of 1/6 of a sixteenth, which covers 32nd notes and triplets.
- A kit (section 9) replaces pad sounds with racks. The sound named here seeds a new kit slot.

```
Drum order <n> <n> ...
Beat <n>
```

`Drum order` and `Beat` work like `Instrument order` and `Pattern`. Write `Drum order` before the
first hit. Hit times inside a `Beat` count from the start of the bar. Beat numbers are separate
from pattern numbers. Without `Drum order` the hits form one beat that repeats across the
sketch.

### Scratchpad

```
Scratchpad
Stored loop
```

In a sketch or project, `Scratchpad` starts a separate one-bar loop for auditioning a sound. The
`Play` lines after it belong to that loop. `Stored loop` starts a further saved loop. An exported
`Stored loop` line can end with `with <JSON>`. Keep it.

Exports can also contain `Offset <0..64>` and `Repeats <1..16>` in the melody. Keep them.

## 9. Kits

A kit gives each drum pad its own rack and sums the pads through a kit bus rack. Write it as a
kit document, or append `Kit "<Name>"` and the same sections after all music in a project.

```
Pad <n> {<settings>}
<rack commands>
Kit bus "<Name>"
<rack commands>
```

- Number pads from 1 in sequence, up to 32. Write every pad before the kit bus. A kit has at
  least one pad and exactly one `Kit bus`.
- Pad settings are JSON: `name`; `level` 0..2 (default 1); `pan` -1..1 (0); `gate` 1..4000 ms
  (125); `choke` 0..16, where 0 is off and pads sharing a number cut each other (0).
- Inside a pad rack the `note.` sources follow that pad's hits: `note.Trigger`,
  `note.Velocity`, `note.Pitch` and `note.Gate`.
- Connect each pad's sound to `instrument`.
- In the bus rack, `kit.Pair` (stereo) carries the sum of the pads. Connect it to `instrument`,
  through effects if wanted.
- A kit document replaces existing pad sounds. `Pad` lines in the music set patterns and mix.

## 10. Dynamic rigs

A `Voltaflora project 1` document can append optional dynamic rig sections after `Sketch` (and
after `Kit` when present). A single project file then holds both the live stage and everything
needed to adapt it at runtime: unloaded `Bench` components, named `Transition` profiles, full
`State` resets, partial `Cue` deltas, and reversible `Layer` overlays. See
[example.rig.md](example.rig.md) for a complete, playable rig project and
[INTEGRATION.md](INTEGRATION.md) for the browser `createRig` runtime API.

### Modular-first authoring philosophy

Design adaptive rigs from the inside out, reaching for heavier changes only when lighter ones
cannot express the musical shift:

1. _Modulate inside a single voice first._ Instead of building separate "soft" and "hard"
   patches, build one expressive patch with a `macro` (for example `hardness` or `space`)
   mapped to `drive`, `filter.Cutoff`, envelope `Decay`/`Release`, and send levels with smooth
   `slew`. Moving a macro morphs timbre continuously with zero DSP recompile and zero audio dip.
2. _Shift the live rig second._ Move mixer faders (`strips.*Vol`), send amounts
   (`strips.*SendA/B/C`), authored bar patterns (`pattern`), `tempo`, `key` (modal/scale
   remapping across all 27 scales), `transpose`, and `loop`. Every one of these runs live with
   zero DSP recompile.
3. _Hot-swap components from the Bench third._ Put alternate `patch`, `fx`, `notes`, `drums`,
   `sketch`, or `kit` parts on the `Bench` only when a slot genuinely needs a different
   synthesis circuit, drum engine, effect rack, or sequence cell while the rest of the rig
   keeps breathing.
4. _Use full `State`s for clean resets and levels, and partial `Cue`s or reversible `Layer`s
   for orthogonal, composable dimensions_ (for example, Biome x Threat x Condition). Declare
   `Key <Root> <Scale>` on melodic tracks whenever states, cues, layers, or host code will remap
   modes or fire key-aware stingers.

### Bench

```
Bench <patch|fx|notes|drums|sketch|kit> "<id>"
<document body lines without the Voltaflora header>
```

- `Bench` stores unloaded alternate components that sit ready until a `State`, `Cue`, `Layer`,
  or runtime `apply()` swaps them onto the live stage.
- Omit the `Voltaflora <kind> 1 "<Name>"` header inside a `Bench` block; the reader synthesizes
  it from `<kind>` and `"<id>"`.
- Body lines must parse as a valid document of `<kind>` and must not contain nested rig headers
  (`Bench`, `Transition`, `State`, `Cue`, `Layer`).
- `<id>` must be 1..64 trimmed characters, unique within its `<kind>`, cannot be `"$base"`, and
  cannot be a forbidden prototype key (`"__proto__"`, `"prototype"`, `"constructor"`).
- Shared-macro best practice: keep the same `macro` module ID (such as `rig.A`/`rig.B`) across
  bench patches that swap into a macro-driven slot, so existing `set` targets in cues, layers,
  and host code keep modulating the new voice seamlessly.

### Transitions

```
Transition "<name>" {"quantize":"bar","fade":0.6}
Transition "<name>" {"quantize":"bar","fade":0.5,"steps":[{"atBar":0,"apply":["set","fxA"],"fade":0.8},{"atBar":1,"apply":["drums","tempo"],"fade":0.6,"quantize":"bar"},{"atBar":2,"apply":["inst1","inst2"],"fade":0.8,"quantize":"bar"}]}
```

A `Transition` defines timing and optional multi-bar choreography for any state, cue, or layer
that names it:

| Field      | Value                                         | Meaning                                                                                                         |
| ---------- | --------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| `quantize` | `"immediate"`, `"beat"`, `"bar"`, or `"loop"` | default boundary alignment (default `"immediate"`)                                                              |
| `fade`     | finite number `>= 0` (seconds)                | dip duration for slot swaps (`fade/2` down, swap at silence, `fade/2` up) and ramp time for `set` (default `0`) |
| `steps`    | non-empty array of step objects               | optional multi-bar staggered schedule                                                                           |

Each entry in `steps` takes:

- `atBar`: non-negative integer (`0` runs at the initial trigger or first quantized bar, `1`
  runs one bar later, and so on).
- `apply`: non-empty array chosen from the 16 transition targets: `tempo`, `key`, `transpose`,
  `loop`, `sequence`, `drums`, `fx`, `fxA`, `fxB`, `fxC`, `inst`, `inst1`, `inst2`, `inst3`,
  `inst4`, `set`.
- Optional `fade` (finite number `>= 0`) and `quantize` overrides for that step.

Any action in a rig diff not matched by a step's `apply` runs at `atBar: 0` with the profile's
default `fade` and `quantize`.

### States, Cues and Layers

```
State "<name>" {<rig patch JSON>}
Cue "<name>" {<rig patch JSON>}
Layer "<name>" {<rig patch JSON>}
```

- `State`: full scene reset. Entering a state replaces the previous state, clears applied cues,
  clears active layers (unless runtime passes `keepLayers: true`), and returns every omitted
  slot and knob to the project's `"$base"` baseline. Entering `"$base"` resets the entire stage
  to the base project.
- `Cue`: partial additive delta applied on top of the active state. Unmentioned slots, knobs,
  and layers keep their current values.
- `Layer`: reversible named overlay toggled on or off (`layer(name, true|false)`). Active
  layers compose in activation order; turning a layer off restores the underlying state, cue,
  or `"$base"` values it covered.

Every `State`, `Cue`, and `Layer` takes a JSON object with any subset of these fields:

| Field        | Accepts                                                                               | Meaning                                                                                                                                                                                        |
| ------------ | ------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `transition` | string                                                                                | name of a declared `Transition` profile                                                                                                                                                        |
| `fade`       | finite number `>= 0`                                                                  | fade override in seconds                                                                                                                                                                       |
| `quantize`   | `"immediate"`, `"beat"`, `"bar"`, or `"loop"`                                         | quantize override                                                                                                                                                                              |
| `tempo`      | finite number `35..250`                                                               | project tempo in BPM                                                                                                                                                                           |
| `key`        | `{"root": <0..11 or note>, "scale": <Scale>}`, `null`, or `{"1".."4": <key \| null>}` | global or per-instrument modal/scale remap (for example `{"root":"D","scale":"Phrygian"}` or `{"1":{"root":"D","scale":"Hijaz"},"2":null}`); `null` restores the track's authored/baseline key |
| `transpose`  | number `-48..48`, or `{"1".."4": -48..48}`                                            | global or per-instrument semitone transpose                                                                                                                                                    |
| `loop`       | `null`, or `[first, last]` integers with `1 <= first <= last <= 16`                   | clear or set 1-indexed inclusive loop bars                                                                                                                                                     |
| `sequence`   | bench `sketch` id or `"$base"`                                                        | hot-swap the arrangement sequence                                                                                                                                                              |
| `inst`       | `{"1".."4": {"patch"?, "notes"?, "pattern"?}}`                                        | per-slot bench `patch` id, bench `notes` id, or `"$base"`; `pattern` is an integer `0..16` or non-empty array of `0..16` (`0` is rest)                                                         |
| `drums`      | `{"beat"?, "kit"?, "pattern"?}`                                                       | bench `drums` id (`beat`), bench `kit` id (`kit`), or `"$base"`; `pattern` is `0..16` or non-empty array of `0..16`                                                                            |
| `fx`         | `{"A" \| "B" \| "C": <bench fx id or "$base">}`                                       | hot-swap a send return effect rack                                                                                                                                                             |
| `set`        | `{"<address>": <0..1>}`                                                               | normalized `0..1` finite knob targets (`<module>.<Control>`, `2/<module>.<Control>`, `strips.*`, `summer.*`)                                                                                   |

### Baseline references and validation rules

- Use `"$base"` in any bench slot (`sequence`, `inst.<n>.patch`, `inst.<n>.notes`,
  `drums.beat`, `drums.kit`, `fx.<bus>`) to return that slot to the base project's original
  document. Do not name a `State` `"$base"`; that name is reserved for resetting the stage to
  the base project.
- Slot keys `"2".."4"` in `inst`, per-instrument `key`, and per-instrument `transpose` require
  `Instruments <n>` on the project with `n` at least that slot number.
- Runtime composition with `key` / `setKey` and `trigger`: authored `State`, `Cue`, and `Layer`
  `key` patches drive the underlying synth's active key/scale cleanly with zero DSP recompile,
  and reversible layers restore the previous state/cue/base key when toggled off. For ad-hoc
  modal shifts on a `Rig`, prefer `rig.apply({ key: ... }, { quantize? })` so the rig keeps its
  live key state, `rig.snapshot()`, and subsequent `State` resets in sync (`setKey` is the
  lower-level `createSynth` method; calling `rig.synth.setKey(...)` directly bypasses rig state
  tracking). Host applications can also call `rig.trigger(...)` for beat-quantized, key-aware
  melodic stingers or drum hits that automatically follow the rig's live key, transpose,
  instrument voices, and Send A/B/C tails.
- Every name (`Bench` id, `Transition`, `State`, `Cue`, `Layer`) must be 1..64 trimmed
  characters, unique within its section, and must not be `"__proto__"`, `"prototype"`, or
  `"constructor"`. Those three prototype keys are also forbidden as JSON keys anywhere inside
  rig JSON.
- Unknown fields in transition profiles, steps, or rig patches are rejected.
- Every referenced `transition` name and bench id (other than `"$base"`) must be declared in
  the same project document.
- Rig sections are only valid on `project` documents.

## 11. Import errors

An error that starts with `Line <n>` quotes its cause. Fix that line. These messages come
without a line number or need translating:

| Message contains                      | Fix                                                                                                                                                   |
| ------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| Start with Voltaflora patch 1         | make the header the first command                                                                                                                     |
| Unknown allocation mode               | set `Voices` to 1, 2, 3, 4, 6 or 8, `Unison` to 1..4 and `Voice steal` to a listed policy                                                             |
| Setting outside supported range       | bring voice settings, pad level, pitch and bars, and hit options into their ranges                                                                    |
| Invalid patch data                    | bring `Tempo`, `Master volume` and note pitches into range; make `Automate` points start at time 0, end at 1 and rise; make slide positions rise to 1 |
| Invalid `<code>` configuration        | give `Configure` a value the module's option table allows                                                                                             |
| Invalid `<code>` `<setting>`          | give the `seq` setting a value its settings table accepts                                                                                             |
| Invalid send                          | write `Send <S>` before `in <S>`                                                                                                                      |
| Missing dry path                      | restore the mixer wires after `Clear connections`                                                                                                     |
| Invalid generator                     | give `Generate` a module output of the right type                                                                                                     |
| Use a decoder before mapping          | convert the `Map` source to a scalar                                                                                                                  |
| Provide an order number for every bar | extend the order to the bar count, with 0 for rests                                                                                                   |
| Missing Pattern, Missing Beat         | define each number the order names                                                                                                                    |
| A project needs both Patch and Sketch | add the missing section header                                                                                                                        |
| A kit needs pads and a Kit bus        | add the `Kit bus` section after the pads                                                                                                              |

## 12. Final check

Confirm each point before you return the document:

1. The first command is a header whose kind matches the request. The file holds only commands,
   comments and blank lines.
2. Every module is added before use. Every code, socket, control and option matches the
   reference letter for letter.
3. Every `Set` value is inside its range, with whole numbers where the control asks for them.
4. Every `Connect` joins an output to an input that accepts its type. No input has two wires.
5. Each pitched source receives a pitch and a gated envelope controls the level. A playable
   instrument takes them from `note.Pitch` and `note.Gate`.
6. One wire reaches `instrument` in each rack.
7. Each send has its `Send` line first, a fully wet effect wired from the send's `Stereo` or
   `Mono` output to its return input, and a send amount above zero.
8. `Map` depths are plain numbers from -1 to 1.
9. JSON values parse, with double quotes around every key and string.
10. In music, each order has one entry per bar, every nonzero entry has its `Pattern` or
    `Beat`, and times count sixteenth notes.
11. An edited export still contains every line you were not asked to change.
12. For dynamic rigs, omit `Voltaflora` headers inside `Bench` blocks, declare every referenced
    Bench ID and `Transition`, and keep every `set` value in `0..1`.
