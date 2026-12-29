# Integrating Voltaflora into a Browser Application

Voltaflora can be integrated in two ways:

| Integration                       | Entry point                                                                  | Best for                                                                                                                                                                                       |
| --------------------------------- | ---------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Hosted ES module (zero build)** | `https://voltaflora.ahara.io/engine/v1/engine.js`                            | Plain HTML/JS pages, games, prototypes, or any site that wants headless synthesis (`createSynth`) or dynamic modular rigs (`createRig`) without a bundler, package install, or authentication. |
| **Bundled Vite package**          | `voltaflora/engine`, `voltaflora/rig`, `voltaflora/embed`, `voltaflora/vite` | Bundled web apps, single-file offline builds, or interactive React 19 rack embeds (`EmbeddedRack`).                                                                                            |

For Voltaflora 1 document syntax, see the [authoring guide](https://voltaflora.ahara.io/agent-guide.md). For exact module codes, socket names, and parameter ranges, see the [module reference](https://voltaflora.ahara.io/agent-reference.md) (or call `get_module_reference` via MCP). This guide is also available via MCP with `get_guide(topic="integration")`.

---

## Quick Start: Plain HTML (Zero Build)

Import `createSynth` directly from `https://voltaflora.ahara.io/engine/v1/engine.js`. No npm install, Vite plugin, local asset copies, or authentication are required—the hosted module loads its own content-hashed AudioWorklet, WebAssembly DSP kernel, and default sample bank origin automatically over CORS:

```html
<!doctype html>
<html>
  <body>
    <button id="play">Play</button>
    <input
      id="brightness"
      type="range"
      min="0"
      max="1"
      step="0.01"
      value="0.5"
    />

    <script type="module">
      import { createSynth } from "https://voltaflora.ahara.io/engine/v1/engine.js";

      const vfText = await (await fetch("./pad.vf")).text();
      const button = document.getElementById("play");
      const brightness = document.getElementById("brightness");
      let playing = false;

      const synth = createSynth({
        document: vfText,
        onStatusChange(running, error) {
          playing = running;
          button.textContent = running ? "Pause" : "Play";
          if (error) console.error(error);
        },
      });

      brightness.oninput = () =>
        synth.set({ "tone.A": brightness.valueAsNumber });

      button.onclick = async () => {
        if (playing) return synth.stop({ fade: 0.4 });
        await synth.play({ fade: 0.4 });
      };

      window.addEventListener("pagehide", (event) => {
        if (event.persisted) synth.stop();
        else synth.dispose();
      });
    </script>
  </body>
</html>
```

If you prefer a bare specifier across multiple scripts in plain HTML, map it with a standard HTML import map:

```html
<script type="importmap">
  {
    "imports": {
      "voltaflora/engine": "https://voltaflora.ahara.io/engine/v1/engine.js"
    }
  }
</script>
```

Serve your page over HTTPS or `localhost` (browsers restrict `AudioWorklet` to secure contexts).

---

## Bundled Setup (Vite)

Use the Vite package when you want to bundle Voltaflora locally, export single-file offline HTML builds, or embed the interactive React rack (`EmbeddedRack`). Voltaflora targets **Node 24** and **pnpm 10** with Vite 7:

```json
{
  "private": true,
  "type": "module",
  "dependencies": {
    "voltaflora": "github:chris-arsenault/voltaflora#main&path:/frontend"
  },
  "devDependencies": {
    "vite": "^7.3.8"
  }
}
```

Register the Vite plugin in `vite.config.ts`:

```ts
import { defineConfig } from "vite";
import { voltaflora } from "voltaflora/vite";

export default defineConfig({
  base: "./",
  plugins: [voltaflora()],
});
```

Run `pnpm exec vite` on `localhost` or serve over HTTPS (browsers restrict `AudioWorklet` to secure contexts). Verify production asset URLs with `pnpm exec vite build && pnpm exec vite preview`.

---

## Authoring a Sound Document for External Control

Save a Voltaflora 1 document alongside your source (for example, `pad.vf`). For parameters driven continuously by host code, expose stable module IDs—or route through a `macro` module so a single host input shapes multiple parameters with independent depth, curve, and smoothing (`slew`, in milliseconds):

```voltaflora
Voltaflora project 1 "Warm Pad"
Master volume 0.45

Patch "Glass"
Voices 2
Add macro as tone
Configure tone.names ["Brightness","Space","Motion","Drive"]
Add osc
Add filter
Set filter.Cutoff to 180 Hz
Set filter.Res to 0.12
Add env
Set env.Attack to 90 ms
Set env.Release to 480 ms
Add vca
Set vca.Level to 0.5
Add reverb as room
Set room.Mix to 0.12
Connect note.Pitch to osc.Pitch
Connect note.Gate to env.Gate
Connect osc.Out to filter.In
Connect filter.Out to vca.In
Connect env.Env to vca.CV
Connect vca.Out to room.In
Connect room.Out to instrument
Map tone.A to filter.Cutoff by 0.55 with {"slew":80}
Map tone.A to filter.Res by 0.30 with {"slew":120}
Map tone.B to room.Mix by 0.65 with {"slew":180}

Sketch "Pulse"
Bars 1
Tempo 84
Play D3 at 0 for 14
```

Parameter addresses take the form `<moduleId>.<Param>` for Instrument 1 and `2/<moduleId>.<Param>`, `3/...`, `4/...` for Instruments 2–4. Above, `Add macro as tone` exposes `tone.A` through `tone.D`.

---

## Headless Synthesis (`voltaflora/engine`)

Create one synth instance per active scene or audio layer. Values set before `play()` or while paused are retained and applied when playback starts.

```ts
import { createSynth } from "voltaflora/engine";
import padProject from "./pad.vf?raw";

const button = document.querySelector<HTMLButtonElement>("#play")!;
const brightness = document.querySelector<HTMLInputElement>("#brightness")!;
const space = document.querySelector<HTMLInputElement>("#space")!;
let playing = false;

const synth = createSynth({
  document: padProject,
  onStatusChange(running, error) {
    playing = running;
    button.textContent = running ? "Pause" : "Play";
    if (error) console.error(error);
  },
});

function syncControls() {
  synth.set({
    "tone.A": brightness.valueAsNumber,
    "tone.B": space.valueAsNumber,
  });
}

syncControls();
brightness.oninput = space.oninput = syncControls;

button.onclick = async () => {
  if (playing) return synth.stop({ fade: 0.4 });
  button.disabled = true;
  try {
    await synth.play({ fade: 0.4 });
  } finally {
    button.disabled = false;
  }
};

window.addEventListener("pagehide", (event) => {
  if (event.persisted) synth.stop();
  else synth.dispose();
});
```

### API Reference

| Operation                                                                                             | Contract                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| ----------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `createSynth({ document, context?, destination?, sampleBaseUrl?, onStatusChange?, onBar?, onBeat? })` | Synchronous. Accepts Voltaflora 1 `project` or `patch` text (a `patch` needs a self-playing signal path because no audition notes are added). Optionally share a host `AudioContext` and route output to a custom `destination` `AudioNode`. `onBar(bar)` fires on 1-indexed bar boundaries and `onBeat(beat, bar)` fires on 1-indexed beat boundaries. Throws on invalid documents.                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `await synth.play({ fade? })`                                                                         | Call from a user gesture. Starts or resumes playback, optionally fading master gain in over `fade` seconds.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `synth.stop({ fade? })`                                                                               | Pauses the transport, optionally fading master gain out over `fade` seconds before stopping. Retains current knob positions.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `synth.set(values, { fade? })`                                                                        | Atomic batch of normalized `0..1` knob positions (clamped). Prefix instruments 2–4 with `2/`, `3/`, or `4/`. Pass `{ fade }` (seconds) to ramp continuous parameters smoothly on the audio thread; integer/choice parameters snap cleanly. Unknown knobs, knobs with enabled arrangement automation, or non-finite values reject the entire batch. Unchanged values are skipped.                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `synth.setTempo(bpm, { quantize? })`                                                                  | Updates tempo (`35..250` BPM) immediately or quantized to `"beat"` or `"bar"` without recompiling DSP.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `synth.setTranspose(semitones, { instrument?, quantize? })`                                           | Transposes melodic notes (`-48..48` semitones) globally or for one instrument (`1..4`). Newly triggered notes enter in the new key while ringing tails finish cleanly; drums are untouched.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `synth.setKey(key \| null, { from?, instrument?, quantize?, mode? })`                                 | Remaps melodic playback across all 27 Voltaflora scales (diatonic/modal, pentatonic/symmetric, Arabic maqam/microtonal) without DSP recompilation. `key` is `{ root, scale }` (`root`: `0..11` or note name like `"D"`, `"F#"`, `"Bb"`) or `null` to restore the track's authored/baseline key. Options: `from` (explicit source key override), `instrument` (`1..4`), `quantize` (`"immediate" \| "beat" \| "bar"`), and `mode` (`"degree" \| "nearest"`, default `"degree"`).                                                                                                                                                                                                                                                                                                                                                   |
| `synth.getKey(instrument?)`                                                                           | Returns the active `{ root, scale, transpose }` for `instrument` (`1..4`, default `1`).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `synth.trigger(spec)`                                                                                 | Fires a groove-quantized (`quantize`: `"immediate" \| "1/16" \| "1/8" \| "beat" \| "bar"`) one-shot melodic note/chord or drum hit directly through the live instrument voice pool or kit bus and shared Send A/B/C reverb/delay tails (zero DSP recompile; immediate triggers also work while paused). Melodic triggers accept `instrument` (`1..4`, default `1`), either 0-based scale `degree` (single or array, with `octave` `-1..9`, default `4`) or `pitch` (MIDI `0..127` or note name, single or array, snapped into active key + transpose while `inKey !== false`), `velocity` (`0..1`, default `0.85`), and `duration` (seconds `> 0..30` or `"1/16" \| "1/8" \| "1/4" \| "1/2" \| "1/1"`, default `0.25`). Drum triggers accept `drum` (1-based pad index or pad/sound name) and `velocity` (`0..1`, default `0.9`). |
| `synth.setLoop([first, last] \| null, { quantize? })`                                                 | Sets or clears a 1-indexed inclusive loop region (`quantize`: `"immediate" \| "bar" \| "loop"`).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `synth.instrument(1..4).set(doc, { fade?, quantize? })`                                               | Dip-swaps a `patch`, `notes`, or `{ patch?, notes? }` document on one instrument while other instruments and shared sends keep playing.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `synth.instrument(1..4).setPattern(n \| order, { quantize? })`                                        | Switches among authored melodic patterns (`1..16`, `0` for rest) immediately or on `"bar"`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `synth.drums.set(doc, { fade?, quantize? })`                                                          | Dip-swaps a `drums`, `kit`, or `{ drums?, kit? }` document.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `synth.drums.setPattern(n \| order, { quantize? })`                                                   | Switches among authored drum patterns (`1..16`, `0` for rest) immediately or on `"bar"`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `synth.fx("A" \| "B" \| "C").set(fxDoc, { fade?, quantize? })`                                        | Dip-swaps a send bus effect rack without dipping dry instruments.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `synth.sequence.set(sketchDoc, { fade?, quantize? })`                                                 | Dip-swaps the full arrangement (`sketch`) while keeping instruments and sends loaded.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `synth.load(projectDoc, { fade?, quantize? })`                                                        | Dip-swaps the entire project over master gain.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `synth.dispose()`                                                                                     | Releases audio resources. Only closes the `AudioContext` if Voltaflora created it.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |

Convert physical inputs to normalized knob travel with `(value - min) / (max - min)`. The engine applies each parameter's own taper, so passing raw Hz (such as `440`) pins a frequency knob to `1`. To drive a parameter that also carries authored arrangement automation, target a `macro` mapped onto it instead.

---

## Dynamic Music and Adaptive Soundtracks

Applications that already own an `AudioContext` (for example, games mixing music alongside procedural or sample-based SFX) can share it via `context` and `destination`. Voltaflora registers its AudioWorklet module once per `AudioContext` and never closes a host-owned context on `dispose()`.

```ts
import { createSynth } from "voltaflora/engine";
import baseTrack from "./base.vf?raw";
import intenseBassPatch from "./intense-bass.patch.txt?raw";
import chaseDrums from "./chase.drums.txt?raw";
import hallFx from "./hall.fx.txt?raw";

const context = new AudioContext();
const musicBus = context.createGain();
musicBus.gain.value = 0.5;
musicBus.connect(context.destination);

const synth = createSynth({
  document: baseTrack,
  context,
  destination: musicBus,
  onBar(bar) {
    // Sync bar-level visual pulses or game cues to the 1-indexed bar clock.
  },
  onBeat(beat, bar) {
    // Sync per-beat HUD animations or rhythm windows (1-indexed beat and bar).
  },
});

await synth.play({ fade: 0.8 });

// Smooth knob ramps (continuous params interpolate; integer/choice params snap).
synth.set({ "strips.Inst2Vol": 0.9, "filter.Cutoff": 0.72 }, { fade: 2.5 });

// Quantized musical changes (zero DSP recompilation).
synth.setTempo(118, { quantize: "bar" });
synth.setKey({ root: "D", scale: "Phrygian" }, { quantize: "bar" });
synth.setTranspose(+2, { quantize: "bar" });
synth.setLoop([5, 8], { quantize: "bar" });
synth.drums.setPattern([2, 2, 2, 3], { quantize: "bar" });

// Beat- and key-aware one-shot triggers routed through live voices and Send A/B/C tails.
synth.trigger({
  degree: [0, 2, 4],
  octave: 4,
  duration: "1/4",
  quantize: "1/8",
});
synth.trigger({ drum: "clap", velocity: 0.9, quantize: "beat" });

// Restore the track's authored/baseline key.
synth.setKey(null, { quantize: "bar" });

// Per-slot dip-swaps: fade/2 down to silence, swap at 0, fade/2 back up.
synth.instrument(2).set(intenseBassPatch, { fade: 4, quantize: "bar" });
synth.drums.set(chaseDrums, { fade: 2, quantize: "bar" });
synth.fx("A").set(hallFx, { fade: 3 });
```

### Transition Patterns

- **Adaptive morphing (1× CPU, never silent):** swap one slot at a time with `instrument(1..4).set`, `drums.set`, `fx("A" | "B" | "C").set`, or `sequence.set`. `fade` specifies total dip duration (`fade / 2` down, swap at zero gain, `fade / 2` back up). Because the session mixer and sends run in a separate DSP part, swapping Instrument 1 keeps Send A/B/C reverb and delay tails ringing across the transition.
- **Whole-track scene swap (1× CPU):** call `synth.load(nextProjectText, { fade: 2 })` to dip the master gain to silence, load the new project, and fade back in.
- **Overlapping multi-track crossfade (2× CPU during the fade):** instantiate a second synth sharing the same `context` and `destination`, fade the outgoing synth out while fading the incoming synth in, and dispose the outgoing instance once stopped:

```ts
let active = createSynth({ document: trackA, context, destination: musicBus });
await active.play({ fade: 0.6 });

async function crossfadeTo(nextDocument: string, seconds = 2.8) {
  const outgoing = active;
  const incoming = createSynth({
    document: nextDocument,
    context,
    destination: musicBus,
  });
  active = incoming;
  outgoing.stop({ fade: seconds });
  setTimeout(() => outgoing.dispose(), seconds * 1000 + 250);
  await incoming.play({ fade: seconds });
}
```

---

## Dynamic Modular Rigs (`createRig`)

For interactive soundtracks authored as a single project document with `Bench`, `Transition`, `State`, `Cue`, and `Layer` sections (see [agent-guide.md](https://voltaflora.ahara.io/agent-guide.md) Section 10 and [example.rig.md](https://voltaflora.ahara.io/example.rig.md)), use `createRig` instead of hand-orchestrating `createSynth` calls. `createRig` tracks active states, cues, and layers, computes minimal diffs, schedules multi-bar staggered transitions, and restores baseline (`"$base"`) parts automatically.

### Modular-First Hierarchy

Author and drive dynamic rigs in three tiers from lightest to heaviest:

1. **Macros first (`rig.set` / `set`):** morph timbre continuously inside one voice (`drive`, `filter.Cutoff`, envelope decay, send levels) with zero DSP recompile and zero dip.
2. **Musical & mixer shifts second:** change `tempo`, `key` (modal/scale remapping), `transpose`, `loop`, authored `pattern`s, mixer faders (`strips.*`), and beat/key-aware one-shot stingers (`rig.trigger`) with zero DSP recompile.
3. **Bench hot-swaps third:** swap in an unloaded `Bench` `patch`, `fx`, `notes`, `drums`, `kit`, or `sketch` only when a slot genuinely needs a different synthesis circuit, effect rack, or rhythm while the rest of the rig keeps breathing.

Use full **`State`** transitions for clean level or mood resets, partial **`Cue`** triggers for orthogonal deltas, and reversible **`Layer`** toggles for stackable conditions. Declare an explicit source key in `.vf` `Sketch` or `Notes` tracks with the optional `Key <Root> <Scale>` line (for example `Key D Minor` or `Key F# Dorian`) so modal remapping (`key` in `State`/`Cue`/`Layer`/`apply` or `synth.setKey`) maps degrees from the exact authored key.

### Importing `createRig`

**Zero-build hosted ES module** (plain HTML/JS):

```js
import { createRig } from "https://voltaflora.ahara.io/engine/v1/engine.js";
```

**Bundled Vite application:**

```ts
import { createRig } from "voltaflora/rig";
import rigProject from "./soundtrack.vf?raw";
```

### Usage Example

```ts
import { createRig } from "voltaflora/rig";
import rigProject from "./signal-basin.vf?raw";

const rig = createRig({
  document: rigProject,
  context,
  destination: musicBus,
});

// Inspect declared bench items, transitions, states, cues, and layers.
console.log(rig.list());

// Start playback directly in a named state (from a user gesture).
await rig.play("explore", { fade: 0.5 });

// Tier 1: smooth continuous macro control (zero DSP recompile).
rig.set({ "rig.A": 0.45 }, { fade: 1.0 });

// Orthogonal cue layered on top of the active state.
rig.cue("tension_up");

// Reversible condition layer: toggle on, then off to restore underlying state/cues.
rig.layer("submerged", true);
rig.layer("submerged", false);

// Full state transition (uses its authored staggered Transition profile).
rig.state("combat");

// Ad-hoc partial rig patch (same schema as State/Cue/Layer JSON, including modal key remapping).
rig.apply(
  {
    tempo: 134,
    key: { root: "D", scale: "Phrygian" },
    set: { "2/low.Cutoff": 0.8 },
  },
  { quantize: "bar", fade: 0.5 },
);

// Beat- and key-aware one-shot stingers/SFX routed through the live rig voices and sends.
rig.trigger({
  degree: [0, 2, 4],
  octave: 5,
  duration: "1/8",
  quantize: "1/16",
});

// Read current live state, layers, tempo, loop, and loaded bench slots (including per-slot key).
const status = rig.snapshot();

// Pause or release resources when leaving the scene.
rig.stop({ fade: 0.6 });
rig.dispose();
```

### `Rig` API Reference

| Operation                                                                                           | Contract                                                                                                                                                                                                                                                                                                                                                                  |
| --------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `createRig({ document, context?, destination?, sampleBaseUrl?, onStatusChange?, onBar?, onBeat? })` | Synchronous. Requires a Voltaflora 1 `project` document (with or without rig sections). Accepts the same options as `createSynth`. Exposes the underlying `Synth` on `rig.synth`.                                                                                                                                                                                         |
| `await rig.play(initialState?, { fade? })`                                                          | Call from a user gesture. Starts or resumes playback, optionally applying `initialState` cleanly before starting (or transitioning into it if already playing).                                                                                                                                                                                                           |
| `rig.state(name, { transition?, fade?, quantize?, steps?, keepLayers? })`                           | Transitions to a declared `State` (or `"$base"` to reset the whole stage). Clears applied cues and active layers unless `keepLayers: true`.                                                                                                                                                                                                                               |
| `rig.cue(name, { transition?, fade?, quantize?, steps? })`                                          | Applies a declared partial `Cue` on top of the active state without resetting unmentioned slots or layers.                                                                                                                                                                                                                                                                |
| `rig.layer(name, active, { transition?, fade?, quantize?, steps? })`                                | Toggles a declared reversible `Layer` on (`true`) or off (`false`). Active layers compose in order; turning one off restores underlying state/cue/base values.                                                                                                                                                                                                            |
| `rig.apply(patch, { transition?, fade?, quantize?, steps? })`                                       | Validates and applies an ad-hoc `RigPatch` (`tempo`, `key`, `transpose`, `loop`, `sequence`, `inst`, `drums`, `fx`, `set`) using the same diff and transition scheduler. `key` accepts global `{ root, scale }`, `null` (restore authored/baseline key), or a per-slot map `{"1".."4": { root, scale } \| null}`; staggered `Transition` steps accept `"key"` in `apply`. |
| `rig.set(values, { fade? })`                                                                        | Smoothly sets normalized `0..1` knob values directly on the audio thread and keeps the rig's live knob cache in sync.                                                                                                                                                                                                                                                     |
| `rig.trigger(spec)`                                                                                 | Fires a beat- and key-aware one-shot melodic note/chord or drum hit directly through the live rig synth (`NoteTrigger \| DrumTrigger`, same contract as `synth.trigger`).                                                                                                                                                                                                 |
| `rig.snapshot()`                                                                                    | Returns `{ activeState, activeLayers, playing, tempo, loop, slots }` describing what is currently live on stage, including per-instrument resolved `key` (`{ root, scale }`) and `transpose` on `slots.inst[1..4]`.                                                                                                                                                       |
| `rig.list()`                                                                                        | Returns `{ bench, transitions, states, cues, layers }` listing every declared id/name in the project.                                                                                                                                                                                                                                                                     |
| `rig.stop({ fade? })`                                                                               | Cancels pending staggered transition steps and stops transport (optionally fading out over `fade` seconds).                                                                                                                                                                                                                                                               |
| `rig.dispose()`                                                                                     | Cancels pending transitions and disposes the underlying synth. Only closes `AudioContext` if Voltaflora created it.                                                                                                                                                                                                                                                       |

---

## Embedded Interactive Rack (`voltaflora/embed`)

For interactive tutorials or constrained editors, mount `EmbeddedRack` in a React 19 application. Add `react@19`, `react-dom@19`, and `@vitejs/plugin-react` to your host, and enable both `voltaflora()` and `react()` in `vite.config.ts`.

```tsx
import { createRoot } from "react-dom/client";
import { EmbeddedRack, type RackExercisePolicy } from "voltaflora/embed";
import agentText from "./pad.vf?raw";

const policy: RackExercisePolicy = {
  modules: ["osc", "filter", "vca"],
  editable: { params: { "filter.Cutoff": [0.15, 0.75] } },
  inspect: ["scope", "spectrum"],
};

createRoot(document.getElementById("root")!).render(
  <EmbeddedRack
    agentText={agentText}
    policy={policy}
    height={560}
    title="Filter cutoff study"
  />,
);
```

Keep the `policy` object referentially stable across renders—replacing it reloads the exercise.

- Pass Voltaflora 1 text via `agentText`, or a parsed document object via `document`.
- `modules` controls visible module IDs; hidden modules still run in the audio graph. `inspect` pins `"scope"`, `"spectrum"`, or module inspection panels. Neither grants edit permissions.
- Omit `editable` for a read-only audition. `editable.params` accepts an address list or a map of booleans and normalized `[min, max]` ranges (exact keys override `module.*`, then `*`). Ranges constrain the user's base knob position; modulation can still move the effective value beyond them.
- Omit `wires`, `mods`, `analog`, and `bypass` for knob-only exercises, or enable them selectively with `true` or allowlists of ports, destinations/routes, and module IDs. The sequence stays locked in embedded exercises.
- Optional props include `sampleBaseUrl` (for remote sample banks) and `openInVoltafloraUrl` (to link out to the full Studio).

---

## Loading Remote Documents and Sample Banks

Documents can be bundled at build time (`?raw`) or fetched at runtime from the public Seedbank API:

```ts
export async function loadSound(
  slug: string,
  signal?: AbortSignal,
): Promise<string> {
  const url =
    "https://api.voltaflora.ahara.io/api/public/items/" +
    encodeURIComponent(slug) +
    "/document";
  const response = await fetch(url, { signal });
  if (!response.ok)
    throw new Error("Seedbank request failed (" + response.status + ")");
  const { agentText } = await response.json();
  if (typeof agentText !== "string")
    throw new Error("Missing Voltaflora document text");
  return agentText;
}
```

Pass `sampleBaseUrl` (for example `"https://voltaflora.ahara.io"`) to `createSynth`, `createRig`, or `EmbeddedRack` in bundled apps whenever a document uses recorded `sampler` banks. When using the hosted module (`https://voltaflora.ahara.io/engine/v1/engine.js`), sample banks default to `https://voltaflora.ahara.io` automatically. Pure-synth documents (including synthesized drums) require no external audio files.

---

## Single-File Offline Builds and Dependency Updates

To bundle a self-contained offline HTML file:

1. Run Vite's programmatic `build()` with `plugins: [voltaflora()]`, `build.write: false`, and `build.lib` configured with `formats: ["iife"]`.
2. In library builds, `voltaflora()` inlines the AudioWorklet processor and Vite inlines the WebAssembly kernel into the single JS chunk.
3. Escape closing `</script>` tags, inline the chunk into your HTML template alongside any bundled `.vf` document text, and verify offline playback by opening the exported file directly. (Documents using remote sample banks still need network access unless those MP3 zones are packaged separately.)

Always commit your package manager lockfile (`pnpm-lock.yaml`). Even when `package.json` tracks `#main`, frozen installs stay pinned to the exact commit recorded in the lockfile until you explicitly run `pnpm update voltaflora --no-save` and verify your build.

---

## Performance, Build Size, and Technical Constraints

### Bundle Size and Runtime Requirements

Using `voltaflora/engine` adds a fixed upfront runtime cost and minimal per-track size:

- **WebAssembly DSP kernel (`dsp_kernel.wasm`):** ~241 KB raw (~90 KB gzip). Compiled with WASM SIMD128, supported across current Chromium, Firefox, and Safari releases.
- **Total headless engine:** ~386 KB gzip (~1.1 MB raw) via the hosted `/engine/v1/` bundle (`engine.js` ~157 KB gzip, minified AudioWorklet ~139 KB gzip, WASM ~90 KB gzip), or ~550–675 KB gzip in Vite app/single-file builds. Does not bundle React.
- **Per-track documents:** a complete 4-instrument, 16-bar pure-synth project is typically 6–12 KB of plain text (~2–4 KB gzip).
- **Browser & security constraints:** requires Web Audio, `AudioWorklet` (HTTPS or `localhost`), WebAssembly, and a user gesture to unlock playback. If your host enforces a strict `Content-Security-Policy`, include `'wasm-unsafe-eval'` for WASM compilation. Share one `AudioContext` across synths and SFX to stay well below browser context limits (~6 concurrent contexts in Chromium/Safari).

### CPU Utilization and Patch Budgeting

All audio synthesis runs on the browser's dedicated AudioWorklet thread. `createSynth` runs in `audioOnly` mode, disabling Studio scopes, spectrums, and meters. Main-thread work during steady-state playback is limited to posting control messages; graph compilation happens on the main thread only when loading or swapping a `patch`, `kit`, or `fx` document.

Simpler patches use significantly less CPU:

- **Rough audio-thread budget:** a lean 1–2 instrument patch typically uses ~1–3% of an audio render quantum on a modern desktop; a dense 4-instrument + modular drum kit + shimmer reverb + tape delay project typically uses ~4–12% on desktop (expect 2–4× higher utilization on mobile or low-power laptops).
- **`Voices × Unison` scales linearly:** every per-voice module executes once per voice lane. Reducing `Voices` from 8 to 4 or `Unison` from 3 to 1 cuts voice DSP cost proportionally.
- **Share heavy effects on sends:** `reverb`, `shimmer`, `clouds`, `convolver`, `additive`, `spectrum`, `membrane`, `cavity`, `formant`, `vocoder`, `mycelium`, and `distortion` are the heaviest modules. Place one shared `reverb` or `delay` on `Send A` / `Send B` rather than duplicating heavy effects inside each instrument or voice.
- **Zero-recompile vs. structural swaps:** `set`, `setTempo`, `setKey`, `setTranspose`, `setLoop`, `setPattern`, and `trigger` perform zero DSP recompilation. Swapping a `patch`, `kit`, or `fx` compiles only the changed part on the main thread (typically a few to a few tens of milliseconds) and installs it at the zero-gain point of the dip—so any brief reload hiccup occurs at silence.
- **1× vs. 2× CPU transitions:** per-slot dip-swaps (`instrument(n).set`, `drums.set`, `fx.set`, `sequence.set`) and `load` stay at 1× CPU. Overlapping two full projects with two `createSynth` instances runs 2× CPU until the outgoing synth finishes fading and is disposed; benchmark heavy transitions on your lowest target device.

### Pre-Rendered Audio vs. Live Synthesis

| Factor                                             | Pre-rendered MP3 loops                      | Live `voltaflora/engine`                                                                                                                  |
| -------------------------------------------------- | ------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| **Bundle size (1 short loop, ~30–60s)**            | Smaller (~400–850 KB)                       | Comparable (~386 KB gzip hosted engine + ~3 KB track)                                                                                     |
| **Bundle size (multi-track soundtrack, 10+ cues)** | Large (~6–8+ MB at 112 kbps)                | Much smaller (~386 KB gzip engine + ~30–50 KB gzip for all tracks)                                                                        |
| **Runtime CPU**                                    | Near-zero (browser audio decode)            | Scales with patch complexity (light for lean racks; budget carefully on mobile)                                                           |
| **Interactivity**                                  | Volume crossfades only                      | Smooth knob ramps, quantized tempo/modal-key/loop/pattern shifts, beat/key-aware one-shot triggers, and per-slot instrument/drum/FX swaps |
| **Loop seams**                                     | Requires offline tail-blending              | Continuous real-time reverb and delay tails across every loop and section change                                                          |
| **Hardware floor**                                 | Identical playback anywhere `<audio>` works | Requires AudioWorklet + WASM SIMD128; dense patches can underrun on weak hardware                                                         |

Use pre-rendered MP3s for one or two static background loops or ultra-low-CPU targets. Use live Voltaflora when shipping many cues (especially in offline or single-file builds) or when the soundtrack should react dynamically to application state.
