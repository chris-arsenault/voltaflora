# Integrate Voltaflora into a browser app

Choose the entry point by who turns the knobs.

| Host | Import | What it owns |
| --- | --- | --- |
| Visualization, game, or custom controls | `createSynth` from `voltaflora/engine` | The host controls playback, smooth knob ramps, musical parameters (tempo, transpose, loop, patterns), and per-slot dip-swaps (`instrument`, `drums`, `fx`, `sequence`, `load`). |
| React lesson or interactive example | `EmbeddedRack` from `voltaflora/embed` | The rack supplies playback, editing, reset and inspection. The host selects the controls learners can change. |
| Either build | `voltaflora` from `voltaflora/vite` | The Vite plugin packages the audio worklet and WebAssembly kernel. |

Both examples below run locally with the same small project. No account or Seedbank publication is required. For document syntax, use the [authoring guide](https://voltaflora.ahara.io/agent-guide.md). Look up exact module, port and parameter names in the [module reference](https://voltaflora.ahara.io/agent-reference.md) or call `get_module_reference`. Retrieve this guide through MCP with `get_guide(topic="integration")`.

## Install once

In the host's package directory, use Node 24 and pnpm 10. Add this dependency to `package.json`, then run `pnpm install`. A new host can start with this entire file.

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

Add the plugin to the host's existing plugin list. For a new app, save this as `vite.config.ts`.

```ts
import { defineConfig } from "vite";
import { voltaflora } from "voltaflora/vite";

export default defineConfig({
  base: "./",
  plugins: [voltaflora()],
});
```

Run `pnpm exec vite` on localhost or use HTTPS. The browser needs Web Audio, AudioWorklet and WebAssembly. Use `pnpm exec vite build` and `pnpm exec vite preview` to check production asset URLs. Deploy the entire `dist/` directory for a normal Vite app.

## A shared sound document

Save this as `fold.vf` beside `index.html`. It reduces XHG111Delta's Fold space project to two independent inputs. Twist opens the filter and adds resonance. Reflection changes the room mix. The authored note repeats on the synth clock.

```voltaflora
Voltaflora project 1 "Fold"
Master volume 0.4
Patch "Glass"
Voices 1
Add macro as space
Configure space.names ["Twist","Scale","Reflection","Density"]
Add osc
Add filter
Set filter.Cutoff to 160 Hz
Set filter.Res to 0.1
Add env
Set env.Attack to 80 ms
Set env.Release to 500 ms
Add vca
Set vca.Level to 0.5
Add reverb as room
Set room.Mix to 0.1
Connect note.Pitch to osc.Pitch
Connect note.Gate to env.Gate
Connect osc.Out to filter.In
Connect filter.Out to vca.In
Connect env.Env to vca.CV
Connect vca.Out to room.In
Connect room.Out to instrument
Map space.A to filter.Cutoff by 0.55 with {"slew":80}
Map space.A to filter.Res by 0.35 with {"slew":120}
Map space.C to room.Mix by 0.65 with {"slew":180}
Sketch "Orbit"
Bars 1
Tempo 80
Play D3 at 0 for 14
```

Keep the module IDs stable. The address `space.A` comes from `Add macro as space` and knob `A`. The label “Twist” is for display. A macro has four positions, A through D. One output can drive several parameters, each with its own depth, response curve and smoothing time. The `slew` values above are milliseconds.

## Headless playback like XHG111Delta

Save this as `index.html`. The sliders stand in for XHG's fold twist and surface reflectivity.

```html
<!doctype html>
<meta charset="utf-8">
<title>Fold</title>
<button id="sound">Play</button>
<label>Twist <input id="twist" type="range" min="-0.8" max="0.8" step="0.01" value="0"></label>
<label>Reflection <input id="reflection" type="range" min="0" max="1" step="0.01" value="0.3"></label>
<output id="status"></output>
<script type="module" src="./main.ts"></script>
```

Save the following as `main.ts`. Create one synth for the lifetime of the scene. Initial values and changes made while paused are retained.

```ts
import { createSynth } from "voltaflora/engine";
import projectText from "./fold.vf?raw";

const button = document.querySelector<HTMLButtonElement>("#sound")!;
const twist = document.querySelector<HTMLInputElement>("#twist")!;
const reflection = document.querySelector<HTMLInputElement>("#reflection")!;
const status = document.querySelector<HTMLOutputElement>("#status")!;
let playing = false;

const synth = createSynth({
  document: projectText,
  onStatusChange(running, error) {
    playing = running;
    button.textContent = running ? "Pause" : "Play";
    status.value = error ?? "";
  },
});

function update() {
  synth.set({
    "space.A": (twist.valueAsNumber + 0.8) / 1.6,
    "space.C": reflection.valueAsNumber,
  });
}
update();
twist.oninput = reflection.oninput = update;

button.onclick = async () => {
  if (playing) return synth.stop();
  button.disabled = true;
  try {
    await synth.play();
  } catch (error) {
    status.value = String(error);
  } finally {
    button.disabled = false;
  }
};
window.addEventListener("pagehide", event => {
  if (event.persisted) synth.stop();
  else synth.dispose();
});
```

Press **Play** and sweep Twist. The tone should brighten while the note timing stays fixed. In an animation, read the scene after applying input, drift and keyframes. Send one `set` per changed frame. The host calls the synth directly. No polling of the rack UI is needed.

| Operation | Contract |
| --- | --- |
| `createSynth({ document, context?, destination?, sampleBaseUrl?, onStatusChange?, onBar? })` | Synchronous. Pass Voltaflora 1 project or patch text. Optionally share the host's `AudioContext` and connect to a custom `destination` `AudioNode`. `onBar` fires with the 1-indexed bar number on bar boundaries. |
| `await synth.play({ fade? })` | Call from a click or tap. Starts or resumes playback, optionally fading master gain in over `fade` seconds. |
| `synth.stop({ fade? })` | Pauses the transport (optionally fading out over `fade` seconds before stopping) and retains current positions. |
| `synth.set(values, { fade? })` | Sets normalized 0–1 knob positions in one atomic batch. Prefix instruments 2–4 with `2/`, `3/`, or `4/`. Pass `{ fade }` (seconds) to ramp continuous parameters smoothly; integer/choice parameters snap cleanly. Unknown knobs, enabled arrangement automation, or non-finite values reject the entire batch. |
| `synth.setTempo(bpm, { quantize? })` | Changes tempo (35–250 BPM) immediately or quantized to `"beat"` or `"bar"` without recompiling DSP. |
| `synth.setTranspose(semitones, { instrument?, quantize? })` | Transposes melodic notes (-48..48 semitones) on all instruments or one slot (`1..4`). Newly triggered notes enter in the new key while ringing tails finish cleanly; drums are untouched. |
| `synth.setLoop([first, last] \| null, { quantize? })` | Sets or clears a 1-indexed inclusive loop region (`quantize`: `"immediate" \| "bar" \| "loop"`). |
| `synth.instrument(1..4).set(doc, { fade?, quantize? })` | Dip-swaps a `patch`, `notes`, or `{ patch?, notes? }` document on one instrument (`fade/2` down to silence, swap, `fade/2` back up) while other instruments and shared sends keep playing. |
| `synth.instrument(1..4).setPattern(n \| order, { quantize? })` | Switches among authored melodic patterns (`1..16`, `0` rest) immediately or on `"bar"`. |
| `synth.drums.set(doc, { fade?, quantize? })` | Dip-swaps a `drums`, `kit`, or `{ drums?, kit? }` document. |
| `synth.drums.setPattern(n \| order, { quantize? })` | Switches among authored drum patterns (`1..16`, `0` rest) immediately or on `"bar"`. |
| `synth.fx("A" \| "B" \| "C").set(fxDoc, { fade?, quantize? })` | Dip-swaps a send bus effect rack without dipping dry instruments. |
| `synth.sequence.set(sketchDoc, { fade?, quantize? })` | Dip-swaps the full arrangement (`sketch`) while keeping instruments and sends. |
| `synth.load(projectDoc, { fade?, quantize? })` | Dip-swaps the entire project over master gain. |
| `synth.dispose()` | Releases audio resources. Only closes the `AudioContext` if Voltaflora created it. |

Convert a physical input with `(value - min) / (max - min)` for a nonzero range. The engine applies the knob's own taper, so sending 440 to a frequency knob pins it to its maximum. To keep authored automation on a destination, drive a separate macro mapped to it.

## Dynamic game music

Games that already own an `AudioContext` for sound effects can route Voltaflora into their music bus with `context` and `destination`. Disposing a synth never closes a host-owned `AudioContext`, and the AudioWorklet module is registered once per context.

```ts
import { createSynth } from "voltaflora/engine";
import baseTrack from "./base.vf?raw";
import bossBassPatch from "./boss-bass.patch.txt?raw";
import chaseDrums from "./chase.drums.txt?raw";
import cavernFx from "./cavern.fx.txt?raw";

const context = new AudioContext();
const musicGain = context.createGain();
musicGain.gain.value = 0.5;
musicGain.connect(context.destination);

const synth = createSynth({
  document: baseTrack,
  context,
  destination: musicGain,
  onBar(bar) {
    // Optional 1-indexed bar callback for beat-synced visuals or cues.
  },
});

await synth.play({ fade: 0.8 });

// Smooth knob ramps (continuous knobs interpolate; integer/choice knobs snap).
synth.set({ "strips.Inst2Vol": 0.9, "filter.Cutoff": 0.72 }, { fade: 2.5 });

// Musical transport changes (zero DSP recompilation, quantized to beat/bar/loop).
synth.setTempo(118, { quantize: "bar" });
synth.setTranspose(+2, { quantize: "bar" });
synth.setLoop([5, 8], { quantize: "bar" });
synth.drums.setPattern([2, 2, 2, 3], { quantize: "bar" });

// Per-slot dip-swaps: fade/2 down to silence, swap at 0, fade/2 back up.
// Other instruments and shared Send A/B/C reverb and delay tails stay alive.
synth.instrument(2).set(bossBassPatch, { fade: 4, quantize: "bar" });
synth.drums.set(chaseDrums, { fade: 2, quantize: "bar" });
synth.fx("A").set(cavernFx, { fade: 3 });
```

Choose the transition style by how much of the score changes:

- **Adaptive morphing (1× CPU, never silent):** swap one slot at a time with `instrument(1..4).set`, `drums.set`, `fx("A" | "B" | "C").set`, or `sequence.set`. The session console runs as its own DSP part, so swapping Instrument 1 keeps Send A/B/C reverb and delay tails ringing across the dip.
- **Whole-track scene swap (1× CPU):** call `synth.load(nextProjectText, { fade: 2 })` to dip the master gain to silence, load the next project, and fade back in.
- **Overlapping multi-track crossfade (2× CPU during the fade):** create a second synth on the same `context` and `destination`, fade the outgoing synth down while fading the incoming synth in, and dispose the outgoing synth once its `onStatusChange(false, null)` fires:

```ts
let active = createSynth({ document: trackA, context, destination: musicGain });
await active.play({ fade: 0.6 });

async function crossfadeTo(nextDocument: string, seconds = 2.8) {
  const outgoing = active;
  const incoming = createSynth({
    document: nextDocument,
    context,
    destination: musicGain,
  });
  active = incoming;
  outgoing.stop({ fade: seconds });
  setTimeout(() => outgoing.dispose(), seconds * 1000 + 250);
  await incoming.play({ fade: seconds });
}
```

## Performance, build size, and technical constraints

### Build size and runtime dependencies

Using `voltaflora/engine` adds a fixed engine cost up front and almost nothing per track:

- **WebAssembly DSP kernel (`dsp_kernel.wasm`):** ~241 KB raw (~90 KB gzip). Built with WASM SIMD128 (supported across modern Chromium, Firefox, and Safari).
- **AudioWorklet + main-thread compiler (`voltaflora/engine`):** roughly ~550–675 KB gzip total including the WASM kernel (~1.7–2.1 MB uncompressed; slightly larger in single-file offline IIFE exports where the worklet and WASM are inlined). `voltaflora/engine` has no React dependency; `voltaflora/embed` adds the React rack UI.
- **Per-track documents:** a complete 4-instrument, 16-bar pure-synth project is typically 6–12 KB of plain text (~2–4 KB gzip).
- **Sample banks (optional):** pure-synth projects (including synthesized percussion) require zero extra audio files and run offline. Projects that use recorded `sampler` banks fetch and decode `audio/<bank>-1.mp3` at runtime (requiring CORS on remote origins).
- **Browser requirements:** Web Audio, `AudioWorklet` (requires HTTPS or `localhost`), WebAssembly, and user-gesture unlock. Under a strict `Content-Security-Policy`, allow `'wasm-unsafe-eval'` for WASM compilation. Share one host `context` across synths and SFX to stay well below browser `AudioContext` limits.

### CPU utilization and patch budgeting

DSP runs on the browser's dedicated AudioWorklet thread in `audioOnly` mode (skipping Studio scopes, meters, and spectrums). Main-thread work is limited to lightweight message dispatch during playback, plus compiling changed graphs when loading or swapping a `patch`, `kit`, or `fx` document.

Simpler patches use dramatically less CPU:

- **Rough audio-thread budget:** a lean 1–2 instrument synth patch typically uses ~1–3% of an audio render quantum on a modern desktop; a dense 4-instrument + modular drum kit + shimmer reverb + tape delay project typically uses ~4–12% on desktop (expect 2–4× higher percentages on mobile or low-power laptops).
- **Voices × Unison multiplies cost:** every per-voice module runs once per lane. Reducing `Voices` from 8 to 4 or `Unison` from 3 to 1 cuts voice CPU proportionally.
- **Share heavy effects on sends:** `reverb`, `shimmer`, `clouds`, `convolver`, `additive`, `spectrum`, `membrane`, `cavity`, `formant`, `vocoder`, `mycelium`, and `distortion` are the heaviest modules. Put one shared `reverb` or `delay` on `Send A` / `Send B` instead of duplicating effects inside every instrument or voice.
- **Zero-recompile vs. structural swaps:** `set`, `setTempo`, `setTranspose`, `setLoop`, and `setPattern` do zero DSP recompilation. Swapping a `patch`, `kit`, or `fx` compiles only the changed part on the main thread (typically a few to a few tens of milliseconds) and installs it at the zero-gain point of the dip—so any brief reload hiccup is hidden at silence.
- **1× vs. 2× CPU transitions:** per-slot dip-swaps (`instrument(n).set`, `drums.set`, `fx.set`, `sequence.set`) and `load` stay at 1× CPU. Overlapping two full projects with two `createSynth` instances runs 2× CPU for the duration of the crossfade—always `dispose()` the outgoing synth once its fade finishes, and test heavy transitions on your lowest target device.

### Pre-rendered MP3s vs. live Voltaflora

| Factor | Pre-rendered MP3 loops | Live `voltaflora/engine` |
| --- | --- | --- |
| **Bundle size (1 short loop, ~30–60s)** | Smaller (~400–850 KB) | Larger (~550–675 KB gzip fixed engine + ~3 KB track) |
| **Bundle size (full game soundtrack, 10+ cues)** | Large (~6–8+ MB at 112 kbps) | Much smaller (~550–675 KB engine + ~30–50 KB gzip for all `.vf` tracks) |
| **Runtime CPU** | Near-zero (hardware/browser decode) | Scales with patch complexity (light for simple racks; budget carefully on mobile) |
| **Interactivity** | Volume crossfades only | Smooth knob ramps, tempo/key/loop/pattern shifts, and per-slot instrument/drum/FX swaps |
| **Loop seams** | Requires offline tail-blending tricks | Continuous real-time reverb and delay tails across every loop and section change |
| **Determinism & fallback** | Identical playback on any device with `<audio>` | Requires AudioWorklet + WASM SIMD128; heavier patches can underrun on weak hardware |

As a rule of thumb: use pre-rendered MP3s for one or two static background loops or ultra-low-CPU targets; use live Voltaflora when you ship many cues (especially in offline/single-file builds) or want the music to react dynamically to game state.

## A restricted React rack like Pathiel

Use the same project and Vite plugin. For a new React host, run `pnpm add react@19 react-dom@19` and `pnpm add -D @vitejs/plugin-react@5 @types/react@19 @types/react-dom@19`. Import `react` from `@vitejs/plugin-react` in the Vite config and use `plugins: [voltaflora(), react()]`.

Replace the demo HTML with this `index.html`.

```html
<!doctype html>
<meta charset="utf-8">
<title>Filter exercise</title>
<div id="lesson"></div>
<script type="module" src="./main.tsx"></script>
```

Save this as `main.tsx`. The component imports its own CSS. Keep the policy object stable across renders because replacing it reloads the exercise.

```tsx
import { createRoot } from "react-dom/client";
import { EmbeddedRack, type RackExercisePolicy } from "voltaflora/embed";
import agentText from "./fold.vf?raw";

const policy: RackExercisePolicy = {
  modules: ["osc", "filter", "vca"],
  editable: { params: { "filter.Cutoff": [0.15, 0.75] } },
  inspect: ["scope", "spectrum"],
};

createRoot(document.getElementById("lesson")!).render(
  <EmbeddedRack agentText={agentText} policy={policy} height={560}
    title="Sweep the cutoff" />
);
```

Press **Play**, move Cutoff, then press **Reset**. Only Cutoff should be editable. The hidden envelope, macros and reverb still sound. The range restricts the learner's base position. Modulation can move the effective value beyond that range.

- For text use `agentText`. The rack's `document` prop accepts a parsed Voltaflora document object. The rack can supply an audition phrase for a patch.
- `modules` selects visible module IDs. `inspect` pins `scope`, `spectrum` or module inspection panels. Neither grants editing rights.
- Omit `editable` for a read-only audition. `editable.params` accepts an address list or a map to booleans and normalized ranges. Exact entries override `filter.*` and then `*`.
- Keep `wires`, `mods`, `analog` and `bypass` omitted for knob-only lessons. To grant those capabilities separately, use `true` or lists of ports, modulation destinations or routes, and module IDs respectively. Allowing a connected port can also unlock its visible cable partner. The exercise sequence stays locked.

## Load a Seedbank document

Both demos bundle the local document at build time. For a remotely authored sound, replace the raw import with the text returned by this function. Resolve it before enabling Play or mounting the rack. Pass the returned string as `document` to `createSynth` or as `agentText` to `EmbeddedRack`.

```ts
export async function loadSound(slug: string, signal?: AbortSignal): Promise<string> {
  const url = "https://api.voltaflora.ahara.io/api/public/items/"
    + encodeURIComponent(slug) + "/document";
  const response = await fetch(url, { signal });
  if (!response.ok) throw new Error("Seedbank request failed (" + response.status + ")");
  const { agentText } = await response.json();
  if (typeof agentText !== "string") throw new Error("Missing Voltaflora text");
  return agentText;
}
```

Use a publicly readable slug with the expected module IDs. Handle a missing or incompatible document in the host. Pass `sampleBaseUrl` to either API when the document uses sample banks. The base must serve `audio/<bank>-1.mp3` and allow the host origin. Pathiel uses `https://voltaflora.ahara.io` and passes a Studio link via `openInVoltafloraUrl`. A self-contained synth like Fold needs no MP3 files.

## Standalone HTML and updates

For an offline HTML export, follow [XHG's build](https://github.com/chris-arsenault/websites/blob/main/build.mjs). Use Vite's JavaScript `build()` with `plugins: [voltaflora()]`, `build.write: false` and `build.lib` set to an entry, a global name and `formats: ["iife"]`. The plugin inlines the worklet for library builds. Vite inlines the WASM. Check for a single JavaScript chunk, escape closing script tags, and insert it into the HTML in place of the external script. Keep that script when serializing the page. Embed the document text too. Remote sample banks still require network access unless packaged separately. Reopen the downloaded file offline and test playback.

- [XHG's sound adapter](https://github.com/chris-arsenault/websites/blob/main/apps/xhg111delta/sound.ts) binds scene sliders to [Fold space](https://github.com/chris-arsenault/websites/blob/main/apps/xhg111delta/fold-space.vf). The scene's `voltaflora` object pairs `bindings` with one of `source`, `document` or `seedbank`. This schema belongs to XHG.
- [Pathiel's lesson host](https://github.com/chris-arsenault/pathiel/blob/main/frontend/src/VoltafloraEmbed.tsx) lazy-loads the rack, fetches Seedbank text and passes the lesson policy. Its Markdown fence parser belongs to Pathiel.

Commit the host lockfile. The dependency requests `main`, but a frozen install uses the commit recorded by pnpm. For automatic updates, adapt the [Websites workflow](https://github.com/chris-arsenault/websites/blob/main/.github/workflows/follow-main.yml) or [Pathiel workflow](https://github.com/chris-arsenault/pathiel/blob/main/.github/workflows/follow-main.yml). Both check upstream CI, run `pnpm update voltaflora --no-save`, verify the resolved revision, and build before committing a lockfile refresh. Keep publication under the host's existing deployment rules.
