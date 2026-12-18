# Engine and development

[Voltaflora](../README.md) · [Playing and patching](playing.md)

The application uses browser ES modules and a JavaScript AudioWorklet. The editor owns the project. The worklet owns the running voices, oscillator phases, envelope state and effect tails. To trace a change, start with the kind of data it affects.

## From an edit to a sound

1. [app.js](../dist/app.js) starts the audio context and connects the stereo worklet to the browser destination. The editor resolves the selected playback range and validates edits before publishing them.
2. [updates.js](../dist/updates.js) removes editor metadata, orders nodes by ID for comparison and sends a full graph or changes. Moving a panel on screen does not determine the order in which it sounds.
3. [processor.js](../dist/processor.js) handles messages for graphs, parameters, sample data and transport. Scratchpad playback uses a separate `Ensemble`. Both receive rack edits, so switching back restores the main playback context with the edited sound.
4. [ensemble.js](../dist/ensemble.js) schedules events, allocates voices, coordinates drum pads and renders into left and right buffers. [plan.js](../dist/plan.js) binds sockets and controls to executable operations. [engine.js](../dist/engine.js) also provides a single-engine render path. Start with `Ensemble` to reproduce whole-session behavior.
5. [visual-feed.js](../dist/visual-feed.js), [cable-meter.js](../dist/cable-meter.js) and [playheads.js](../dist/playheads.js) supply display data. For a visualization that drifts from playback, check which voice is monitored and which state the worklet publishes before changing the drawing code.

## Three independent routing decisions

**What does the signal mean?** [bindings.js](../dist/bindings.js) describes domains, units, rates and lifetimes. Pitch is a MIDI note number, velocity is held intensity, gate is a state and trigger is a pulse. A stereo pair, a note collection and a scalar each have different representations. A cable must satisfy its destination's input signature. A modulation mapping instead transforms a source into a parameter change.

**How many values travel along the cable?** [voices.js](../dist/voices.js) propagates voice scope through dependencies, including modulation. A module can become per-voice without a Pitch socket. In the [Touch patch](playing.md#write-a-patch-as-text), the oscillator follows Pitch, the envelope follows Gate and the VCA receives both paths. Each active note can therefore release independently.

A free-running LFO with no voice dependency can be shared across those voices. To put a single shared processor after the VCA, insert **Voice Sum** before it. To choose one held pitch, use **Voice Select** instead. A shared control receiving per-voice modulation needs a suitable reducer. The mixer handles voice summation at its inputs.

**When is the value available?** [graph.js](../dist/graph.js) groups cyclic dependencies and orders nodes deterministically within each group. Back edges read a previous value. Use a Unit Delay to specify where a sample of delay belongs in a feedback path. Reordering cards in the rack is a visual operation.

## Controls and automation

A node stores knob positions in `n.p` as normalized values. In [plan.js](../dist/plan.js), an enabled automation lane supplies the baseline in place of the static position. Mapped sources contribute offsets. The result is clamped and [values.js](../dist/values.js) converts it into the parameter's units, including logarithmic ranges and fader tapers.

For example, a base level of 0.25 plus velocity 0.8 at depth 0.65 gives 0.77. If automation holds that same control at 0.7, the sum reaches 1.22 and clamps to 1. This explains why some mappings flatten near the ends of a sweep.

## Project ownership and compatibility

- [documents.js](../dist/documents.js) defines what each save owns. Follow `documentOf` when exporting and `prepare` when importing. Test replacement against a populated session so unintended changes to other parts are visible.
- [recipe.js](../dist/recipe.js) reads and writes the text format with [rack-text.js](../dist/rack-text.js) and [music-text.js](../dist/music-text.js). The UI calls the music document **Sequence**. Its serialized kind is still `sketch`. Keep that distinction when editing labels.
- [agent-guide.js](../dist/agent-guide.js) builds the downloadable guide from the registry and supplies the built-in examples. Update format instructions there when adding syntax. A second hand-maintained socket catalog would drift.
- [file-desk.js](../dist/file-desk.js) stores named saves under `voltaflora-library-1`. [recovery.js](../dist/recovery.js) maintains a separate working project under `voltaflora-scratch-1` with a 500 ms debounce. Failed restoration pauses automatic writes to protect the previous copy. Export current work before troubleshooting storage.

## Add a module

1. Find a similar module in [modules.js](../dist/modules.js) or one of its imported families. Choose a stable type ID and declare the accepted input domains, output domains, parameter ranges, defaults, units and description. IDs and socket names appear in saved patches.
2. Implement `prepare(ctx)` directly or supply the corresponding [kernel](../dist/kernels.js). It returns a tick function. Read input cells through `r`, write output cells through `o`, read converted parameters from `p`, and keep DSP state in `s`. Use `sr` for sample-rate-dependent calculations. Allocate buffers during preparation and reuse them during rendering.
3. Add the type to [catalog.js](../dist/catalog.js). Check that the browser and generated agent guide expose it. If it needs a live display, trace [visual-spec.js](../dist/visual-spec.js) through the worklet feed to [visual-panels.js](../dist/visual-panels.js).
4. Exercise an actual patch. Check rejected connections, overlapping notes and release tails, bypass, text export and reimport. For a shared effect, verify where voices sum. For a new factory patch, identify a connection whose removal should audibly change the result.

## Run the checks

Run these from the repository root with Node.js 24 (tested with 24.24.0). The sample check also calls `ffmpeg` from PATH. No npm packages are required.

| Command | Coverage |
| --- | --- |
| `node test.mjs` | Graph validation, playback, control mapping, document behavior and rack sequencers |
| `node library-check.mjs` | Factory instrument names, patch loading, preservation of music and rendered output |
| `node rack-check.mjs` | Compares seeded renders with and without characteristic patch connections |
| `node sample-check.mjs` | Decodes the MP3 banks and exercises recorded zones and sampler playback |
| `node resonance.mjs` | Checks resonator excitation, tuning, numerical limits and oscillator sweeps |

These scripts exercise the engine outside the browser. For an editor or worklet change, also serve the app, start playback, edit a sounding control, switch Scratchpad on and off, and reload an exported project. For a touch change, verify scrolling, dragging and selection on a phone over HTTPS.
