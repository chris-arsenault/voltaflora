# Engine and development

[Voltaflora](../README.md) · [Playing and patching](playing.md)

Vite compiles the TypeScript application and a separate AudioWorklet module. [main.tsx](../frontend/src/main.tsx) mounts the React workspace before [the editor](../frontend/src/editor/app.ts) restores the session and installs its event handlers. Rack and score drawing stays outside the React render loop. The editor owns the project. The worklet owns the running voices, oscillator phases, envelope state and effect tails. To trace a change, start with the kind of data it affects.

## From an edit to a sound

1. [playback.ts](../frontend/src/editor/playback.ts) starts the audio context and connects the stereo worklet to the browser destination. The editor resolves the selected playback range and validates edits before publishing them.
2. [updates.ts](../frontend/src/audio/updates.ts) removes editor metadata, orders nodes by ID for comparison and sends a full graph or changes. It compiles any part whose structure changed and posts the program with the message, so the audio thread only loads it. Moving a panel on screen does not determine the order in which it sounds.
3. [processor.ts](../frontend/src/audio/processor.ts) handles messages for graphs, parameters, sample data and transport. Scratchpad playback uses a separate `Ensemble`. Both receive rack edits, so switching back restores the main playback context with the edited sound.
4. [ensemble.ts](../frontend/src/engine/ensemble.ts) schedules events, allocates voices across 1–4 melodic instrument parts (`parts[0..3]`, where extra instruments terminate in `instout` and fold into `parts[0]`'s compositional `strips`, sends and `summer`), coordinates drum pads and renders into left and right buffers. [plan.ts](../frontend/src/engine/plan.ts) binds sockets and controls to executable operations. [engine.ts](../frontend/src/engine/engine.ts) also provides a single-engine render path. Start with `Ensemble` to reproduce whole-session behavior.
5. [visualFeed.ts](../frontend/src/audio/visualFeed.ts), [cableMeter.ts](../frontend/src/audio/cableMeter.ts) and [playheads.ts](../frontend/src/audio/playheads.ts) supply display data. For a visualization that drifts from playback, check which voice is monitored and which state the worklet publishes before changing the drawing code.

## From a graph to machine code

Each instrument part is compiled to its own WebAssembly module whenever its graph changes. Turning a knob writes a value and compiles nothing. [programs.ts](../frontend/src/engine/programs.ts) compiles a session on the main thread. `Ensemble.set` takes the result, or compiles in place for offline renders.

1. [compiler.ts](../frontend/src/engine/dsp/compiler.ts) orders the nodes and runs each module's `trace`. [program.ts](../frontend/src/engine/dsp/program.ts) records the result as small operations ([ops.ts](../frontend/src/engine/dsp/ops.ts)) on shared and per-voice registers, grouped into segments that run every sample or every 64 samples.
2. [emitProgram.ts](../frontend/src/engine/dsp/emit/emitProgram.ts) turns the segments into one module. Arithmetic, state access and branches become WebAssembly instructions, with two voices per SIMD value. Registers stay in locals unless another segment, a solver or the host reads them.
3. A compiled program is plain data and holds no addresses, because it crosses threads. Describe how node state appears to displays with a [state view](../frontend/src/engine/dsp/stateViews.ts), and put per-block work such as loading recordings in a [block task](../frontend/src/engine/dsp/blockTasks.ts). Recordings and impulse responses have ids that are only valid on the thread that renders them.
4. [programSlot.ts](../frontend/src/audio/programSlot.ts) links the module to the kernel's memory and installs it in the function table.
5. The Rust [kernel](../crates/dsp-kernel/src/kernel.rs) owns parameters, modulation, state and the frame loop, and calls the emitted code for each segment that is due. Emitted code calls back for [solvers](../crates/dsp-kernel/src/solvers/mod.rs) and transcendental functions.

A change to module maths only touches TypeScript. Run `make wasm` after changing Rust.

## Three independent routing decisions

**What does the signal mean?** [bindings.ts](../frontend/src/engine/bindings.ts) describes domains, units, rates and lifetimes. Pitch is a MIDI note number, velocity is held intensity, gate is a state and trigger is a pulse. A stereo pair, a note collection and a scalar each have different representations. A cable must satisfy its destination's input signature. A modulation mapping instead transforms a source into a parameter change.

**How many values travel along the cable?** [voices.ts](../frontend/src/engine/voices.ts) propagates voice scope through dependencies, including modulation. A module can become per-voice without a Pitch socket. In the [Touch patch](playing.md#write-a-patch-as-text), the oscillator follows Pitch, the envelope follows Gate and the VCA receives both paths. Each active note can therefore release independently.

A free-running LFO with no voice dependency can be shared across those voices. To put a single shared processor after the VCA, insert **Voice Sum** before it. To choose one held pitch, use **Voice Select** instead. A shared control receiving per-voice modulation needs a suitable reducer. The mixer handles voice summation at its inputs.

**When is the value available?** [graph.ts](../frontend/src/engine/graph.ts) groups cyclic dependencies and orders nodes deterministically within each group. Back edges read a previous value. Use a Unit Delay to specify where a sample of delay belongs in a feedback path. Reordering cards in the rack is a visual operation.

## Controls and automation

A node stores knob positions in `n.p` as normalized values. In [plan.ts](../frontend/src/engine/plan.ts), an enabled automation lane supplies the baseline in place of the static position. Mapped sources contribute offsets. The result is clamped and [values.ts](../frontend/src/engine/values.ts) converts it into the parameter's units, including logarithmic ranges and fader tapers.

For example, a base level of 0.25 plus velocity 0.8 at depth 0.65 gives 0.77. If automation holds that same control at 0.7, the sum reaches 1.22 and clamps to 1. This explains why some mappings flatten near the ends of a sweep.

[valueControl.ts](../frontend/src/components/valueControl.ts) defines how a drag or key press changes a value. Rack knobs, depth arcs, panel dials, the automation point dial, step matrix cells, Pad Humanize and embedded racks all use `knobDrag`. Faders use `faderDrag`. New controls take their gestures from this file and keep only their rendering and storage.

## Project ownership and documents

- [documents.ts](../frontend/src/documents/documents.ts) defines what each save owns. Follow `documentOf` when exporting and `prepare` when importing. Test replacement against a populated session so unintended changes to other parts are visible.
- [recipe.ts](../frontend/src/documents/recipe.ts) reads and writes the text format with [rackText.ts](../frontend/src/documents/rackText.ts) and [musicText.ts](../frontend/src/documents/musicText.ts). The UI calls the music document **Sequence**. Its serialized kind is still `sketch`. Keep that distinction when editing labels.
- Four Markdown pages in [frontend/public](../frontend/public) are served as static assets for agents. [agent-guide.md](../frontend/public/agent-guide.md) is the handwritten language guide: document kinds, commands and reader rules. [agent-reference.md](../frontend/public/agent-reference.md) is generated by [agentReference.ts](../frontend/src/documents/agentReference.ts) from the module registry and the reader's tables: sockets, controls, ranges, defaults, choice names, sequencer settings, music names and sample banks. [example.patch.md](../frontend/public/example.patch.md) and [example.project.md](../frontend/public/example.project.md) each carry one document in a fenced block, which `fencedDocument` extracts for the Files dialog. Keep all four in ASCII so they read the same under any charset.
- Run `make reference` after changing a module, a choice list or a sequencer setting. The `reference` suite fails while the checked-in `frontend/public/agent-reference.md` or `backend/schema/agent_registry.json` differs from the generator's output. `Configure` options are validated by hand-written rules in [validation.ts](../frontend/src/documents/validation.ts) and [voices.ts](../frontend/src/engine/voices.ts), so describe a new option in the `options` table of `agentReference.ts`. Update `agent-guide.md` by hand when adding command syntax.
- `voltaflora-api` also serves a stateless Streamable HTTP MCP endpoint at `/mcp` (`https://api.voltaflora.ahara.io/mcp` in production, `http://127.0.0.1:8788/mcp` locally) for Seedbank CRUD only. [mcp.rs](../backend/src/mcp.rs) exposes guide/reference lookup, dry-run validation (`validate_document`), browsing/reading (`get_me`, `list_items`, `get_item`, `get_item_part`), and owner-scoped mutations (`create_item`, `update_item`, `delete_item`, `set_star`). Plain Voltaflora 1 agent text is validated against `backend/schema/agent_registry.json` by [agent_parser.rs](../backend/src/agent_parser.rs) and stored by [store_documents.rs](../backend/src/store_documents.rs). Hosted `/mcp` traffic uses Ahara's shared Cognito CIMD flow and API key edge swapper (`module.edge` + `alb-api` `protected_resource`/`key_auth`).
- The `documents` table holds agent text without its header line. An item owns one row. A project's instruments, send effects, sequence and kit each have a child row, addressed by a readable name such as `instrument-2` or `send-a`, and the project row keeps a `Part <address>` line where each one goes. [document.rs](../backend/src/document.rs) splits and joins the text. If joining would not give back the same lines, the project is stored whole. Smaller parts (`pad-3`, `kit-bus`, `notes-1`, `drums`) are cut from the text when requested. Clients only send and receive whole agent text: `GET /api/public/items/<slug>/document` returns an item, and `?part=<address>` returns one part. Parts belong to their project. They show under **What’s inside** on its page and are never listed as separate Seedbank items.
- A patch loaded from Seedbank carries `From "<slug>"`, kept as `from` on the instrument. On save, [store_variations.rs](../backend/src/store_variations.rs) finds the patch behind that address. If both use the same modules, the new row points at it through `original_id` and `body` holds only the changed lines, written and applied by [variation.rs](../backend/src/variation.rs). The link always goes straight to a whole patch. Editing the original rewrites its variations' stored lines so that their text stays the same. If the original is deleted or its modules change, its oldest variation takes over. Lists group rows by original, except a person's own and starred items. An original that a viewer could not find by browsing is never named to them.
- [legacy.rs](../backend/src/legacy.rs) is the only code that reads the older `components` tables. It copies their items into `documents` when the API starts and answers the `/bundle` and hash addresses that published lessons still use.
- [fileDesk.ts](../frontend/src/views/fileDesk.ts) stores named saves under `voltaflora-library-1`. [recovery.ts](../frontend/src/documents/recovery.ts) maintains a separate working project under `voltaflora-scratch-1` with a 500 ms debounce. Failed restoration pauses automatic writes to protect the previous copy. Export current work before troubleshooting storage.

## Add a module

1. Find a similar module in [modules.ts](../frontend/src/modules/modules.ts) or one of its imported families. Choose a stable type ID and declare the accepted input domains, output domains, parameter ranges, defaults, units and description. IDs and socket names appear in saved patches.
2. Implement `trace(ctx)` or supply the corresponding trace in [kernels.ts](../frontend/src/modules/kernels.ts). It runs once per graph build and describes one sample of work: read inputs through `ctx.r` and parameters through `ctx.p`, write maths in the `ctx.dsp` template tag, keep DSP state in `ctx.state`, and publish sockets with `ctx.setOutput`. Use `ctx.sr` for sample-rate-dependent calculations. Reach for a solver in [solvers.ts](../frontend/src/engine/dsp/solvers.ts) when the work needs a loop over memory, such as a delay line, reverb or resonator bank.
3. Add the type to [catalog.ts](../frontend/src/components/catalog.ts) and run `make reference` to regenerate [agent-reference.md](../frontend/public/agent-reference.md). If it needs a live display, trace [visualSpec.ts](../frontend/src/components/visualSpec.ts) through the worklet feed to [visualPanels.ts](../frontend/src/components/visualPanels.ts).
4. Exercise an actual patch. Check rejected connections, overlapping notes and release tails, bypass, text export and reimport. For a shared effect, verify where voices sum. For a new factory patch, identify a connection whose removal should audibly change the result.

## Run the checks

From the repository root run `make install`, then `make ci`. The sample suite uses a platform-specific FFmpeg binary from the lockfile. To target one suite run `pnpm --dir frontend exec vitest run tests/engine.test.ts` with the desired filename.

| Suite | Coverage |
| --- | --- |
| `engine`, `events`, `voices` | Graph validation, playback, allocation and expression |
| `arrangement`, `automation`, `patterns`, `performance` | Timing, MIDI, piano roll, automation and document imports |
| `mixing`, `cables`, `kit`, `synthesis`, `visuals` | Routing, drums, DSP and visual feedback |
| `library` | Factory instrument names, patch loading, preservation of music and rendered output |
| `rack` | Compares seeded renders with and without characteristic patch connections |
| `samples` | Decodes the MP3 banks and exercises recorded zones and sampler playback |
| `resonance` | Checks resonator excitation, tuning, numerical limits and oscillator sweeps |
| `multiInstrument` | 1–4 instrument racks, compositional sends/mixer isolation, Mute/Solo, `inst2Held..4Held`, multi-row patterns and round-trips |
| `libraryBackup` | Legacy import, conflicts, quota failures and stale reviews |
| `reference` | Compares `agent-reference.md` with the output generated from the module registry |

Install Playwright browsers with `pnpm --dir frontend exec playwright install --with-deps` on a supported system. Run `BROWSER=chromium make browser release` and repeat with `firefox` and `webkit`. These journeys use the development server and production preview. On Firefox hosts with no audio output device, the test renders the worklet in an offline audio graph.

The unit suites exercise the engine outside the browser. For an editor or worklet change, also serve the app, start playback, edit a sounding control, switch Scratchpad on and off, and reload an exported project. For a touch change, verify scrolling, dragging and selection on a phone over HTTPS.


## Migration status

The TypeScript compiler runs with strict checking. React renders the workspace, transport, scratchpad controls, swing selector, sound browsers, and Seedbank. Existing rack, sequencer, dialog and canvas interactions retain their imperative implementations.

Outstanding lint violations are tracked by file and rule in [the ESLint baseline](../frontend/eslint-suppressions.json). ESLint fails if a count increases or becomes stale. Run `pnpm --dir frontend exec eslint . --prune-suppressions` after removing violations.

## Browser icons and link previews

The Ahara website module serves the shared OG server's HTML at the site root. Terraform gives the server the Vite entry script, stylesheet and default preview metadata. There are no project-specific public URLs. The OG server uses static metadata without reading local songs. CloudFront serves `*.md`, `/assets/*`, `/audio/*` and `/masks/*` from the website bucket, including the agent pages and sample credits. The shared website module assigns each uploaded file a content type by extension, so it needs an entry for `.md`.

Edit [favicon.svg](../frontend/public/favicon.svg) for the icon and [brand.ts](../frontend/brand.ts) for the 1200×630 preview artwork. From `frontend`, run `pnpm run brand` with Playwright Chromium and Red Hat Text installed, then commit the generated files under `public/`. The development page uses the same icon paths as Ahara's HTML. Keep the preview image path in [Terraform](../infrastructure/terraform/main.tf) in sync.
