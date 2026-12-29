# Voltaflora

Voltaflora is a browser-based modular synthesizer for building sounds, sketching patterns, and authoring dynamic modular rigs in the **Perform** tab (Bench components, named Transitions, States, Cues, and reversible Layers), paired with an integrated Soundware Marketplace (`https://voltaflora.ahara.io/market`) and right-hand Studio browser drawer. Play a phrase on repeat while you patch, let a sequencer inside the rack drive the instrument, route parallel Send A/B/C or Kit Bus effect racks, or pair a piano roll with a kit whose pads each have their own synthesis graph.

[Playing and patching](docs/playing.md) · [Engine and development](docs/architecture.md) · [Sample credits and licenses](frontend/public/audio/credits.txt)

## Run locally

Use Node.js 24, pnpm 10.29.3, Rust (edition 2024), Docker (for PostgreSQL 16 tests) and Make. From the repository root run

```sh
make install
make dev
```

Open [localhost:8000](http://localhost:8000/) and press **Play** (or visit `/market` for the full-screen Marketplace). To run the local Rust catalog API against a PostgreSQL 16 database, set `DATABASE_URL` and run `cargo run --manifest-path backend/Cargo.toml --bin voltaflora-dev`. Use a browser with Web Audio and AudioWorklet support. For a phone or another computer, use HTTPS. A plain HTTP LAN address can load the interface while leaving the audio worklet unavailable.

Vite bundles the unified code-split React and TypeScript workspace + Marketplace (`frontend/dist`) and a separate AudioWorklet for the synth engine.

## Drive a synth from another browser application

See the [browser integration guide](INTEGRATION.md) for runnable headless, dynamic rig, and React
examples, Seedbank loading, offline HTML exports and dependency updates. Agents
can also call `get_guide(topic="integration")` through MCP.

For plain HTML/JS pages with zero build setup, import `createSynth` or `createRig` directly from
the hosted ES module at `https://voltaflora.ahara.io/engine/v1/engine.js`. For bundled Vite apps,
install `github:chris-arsenault/voltaflora#main&path:/frontend` as `voltaflora` and add
`voltaflora()` from `voltaflora/vite` to the host's Vite plugins—importing from `voltaflora/engine`
(`createSynth`), `voltaflora/rig` (`createRig`), or `voltaflora/embed` (`EmbeddedRack`). The plugin
bundles the worklet and WASM, including inline assets for a single-file Vite library build.

```ts
import { createSynth } from "voltaflora/engine";
import { createRig } from "voltaflora/rig";

const synth = createSynth({ document: projectText });
synth.set({ "filter.Cutoff": 0.35 });
playButton.onclick = async () => {
  await synth.play({ fade: 0.6 });
  synth.setKey({ root: "D", scale: "Phrygian" }, { quantize: "bar" });
  synth.trigger({ degree: [0, 2, 4], duration: "1/4", quantize: "1/8" });
};
stopButton.onclick = () => synth.stop({ fade: 0.6 });

// Or drive a self-contained dynamic modular rig (Bench, States, Cues, Layers, Transitions):
const rig = createRig({ document: rigProjectText });
await rig.play("explore", { fade: 0.6 });
rig.cue("tension_up");
rig.layer("submerged", true);
rig.trigger({ drum: "clap", quantize: "beat" });
rig.state("combat");
```

Pass Voltaflora 1 project text for a full arrangement, or patch text for a
self-playing rack. Patches get no extra notes. Optionally pass a shared host
`context` (`AudioContext`) and `destination` (`AudioNode`), `sampleBaseUrl` for
remote sample banks, `onStatusChange(running, error)`, `onBar(bar)`, and
`onBeat(beat, bar)`. Call `play()` from a user gesture and `dispose()` when
leaving the scene.

Use `module.Param` for the main instrument and prefix the address with `2/`,
`3/` or `4/` for other instruments. `set(values, { fade? })` takes normalized
0–1 knob positions and rejects unknown, automated, or non-finite entries as an
atomic batch. Continuous knobs ramp smoothly over `fade` seconds while integer
parameters snap cleanly. Remap melodies live across all 27 scales without DSP
recompilation via `setKey` (or `key` inside rig `State`/`Cue`/`Layer` patches),
and fire beat- and key-aware one-shot melodic notes, chords, or drum hits with
`trigger` on either `createSynth` or `createRig`. Hot-swap parts at silence with
`instrument(1..4).set`, `drums.set`, `fx("A" | "B" | "C").set`, `sequence.set`,
and `load`—each fading out over `fade / 2`, swapping at zero gain, and fading
back in over `fade / 2`.

## Try a sound in a minute

1. Open **Files → Agent text → Example project** (or browse **Files → Open → Project** / the Marketplace). Review the import and confirm **Steps at dusk** as a project. This replaces the session, so export any work you want to keep first.
2. Press **Space** to play. Open **Sequence** and watch the pattern strip. The melody repeats while the drum pattern changes in the second bar.
3. In **Rack**, load a patch into the main instrument or click **Load effect** on Send A/B/C or the Kit bus. Check the destination before confirming. The same notes and beats now play against the new sound.
4. Expand **Scratchpad** in the footer, draw a short phrase and switch it on. Tweak the rack while the phrase repeats. Switch it off to hear the sequence again.

## Visualizer

Toggle **Visualizer** in the bottom bar to show or hide [Olos](https://github.com/chris-arsenault/olos). You can edit the rack and sequence while the window floats above the workspace. Drag its title bar to move the window and the lower-right corner to resize it. You can also focus either grip and use the arrow keys. Hold Shift for larger steps.

Use the main transport or press **Space** to play or pause. Choose **Next scene** to change the visuals. With the window focused, **Esc** closes it and leaves playback running. Olos analyzes the live stereo mix in your browser and requires WebGL 2 with floating-point render targets.

## Cloud catalog, Marketplace, and local saves

All seven Voltaflora document kinds—**Project**, **Patch**, **Effect** (`fx`), **Kit**, **Sequence** (`sketch`), **Notes**, and **Drums**—are stored in PostgreSQL as plain agent text. A project also stores each instrument, send effect, kit and sequence as a named part, so you can open one part without the rest:

- **Browse & live-audition**: Search by text, document kind, category, tag, or constituent module (`Resonator`, `Turing`, `Duplex`, etc.) and audition any item or part live through Web Audio in both the right-hand Studio drawer and full-screen Marketplace (`https://voltaflora.ahara.io/market`).
- **Variations**: Load a patch from Seedbank, change its knobs or cables and share it, and it is saved as a variation of the original. The list shows one card for the original with a count. Its page lists every variation and what changed. Adding, removing or replacing a module makes a new patch.
- **Use in Voltaflora**: Every Marketplace item, and every part listed under **What’s inside**, loads directly into your live Studio session through Voltaflora's non-destructive import review dialog so your active session is never overwritten without confirmation.
- **Sign in, save & share**: Open **My Studio** and choose **Share** on a project or saved cut. Sign in with your Ahara account to share the whole item or one part of a project. Anyone with the link can open it, and it stays out of the Seedbank list unless you choose **Listed in Seedbank**. You can also keep it to yourself. Sharing again updates the same Seedbank item. The same view exports MP3, WAV and agent text (`.txt`, `.vf.gz`, `vfgz:...`), and text export works without signing in.
- **Local browser saves & backups**: Use **Files → Save** to store items in browser storage or download `.json` / `.txt` / `.vf.gz` / `.wav` files offline. Use **Back up library** and **Import file → Merge library** to migrate local browser storage across origins.

To ask an agent to design a sound or effect rack, give it `/agent-guide.md` and `/agent-reference.md` (linked from **Files → Agent text**) as files or URLs, or connect a signed-in agent directly to the Seedbank MCP server at `https://api.voltaflora.ahara.io/mcp` (stateless Streamable HTTP with Ahara CIMD sign-in for chat agents or Ahara API keys for CLI/scripts). Over MCP, agents can browse, inspect, validate, create, update, star, and delete Seedbank items in plain Voltaflora 1 agent text.

### MCP audio

Call `render_mp3` with an accessible Seedbank `id_or_slug` or a complete unsaved `agent_text` document. Rendering leaves the catalog unchanged.

- `mode: "preview"` (default) returns up to ten seconds of inline MP3 audio. Playback depends on the MCP client.
- `mode: "download"` exports the arrangement or selected loop at 44.1 kHz, 192 kbps stereo, up to five minutes. The API returns a 15-minute download link and the measured loudness. Anyone with the link can download the file until it expires. A one-day S3 lifecycle rule schedules permanent deletion of the MP3. S3 rounds expiration up to midnight UTC and removes files asynchronously.
- `normalize: true` applies one gain to a whole download, toward −14 LUFS with true peaks at or below −1 dB. It never limits, so a piece with strong peaks stays quieter than the target.
- A download runs as a job in the `voltaflora-render` Lambda. The call waits up to 20 seconds, then returns `status: "rendering"` and a `renderId`. Call `render_mp3` again with only `render_id` to collect it.
- Patches, effects and kits use Studio’s audition phrases.

Run `pnpm --dir frontend build:render` before testing locally and after renderer changes. The development API returns the download as an embedded MCP resource. The production build packages Node, Studio’s renderer, DSP kernel and samples in a layer shared by the API Lambda (previews) and the render Lambda (downloads).

## Checks and deployment

Run `make ci` with Rust, Docker, and Terraform installed, and `BROWSER=chromium make browser release` for end-to-end Playwright verification across both apps. See [engine checks](docs/architecture.md#run-the-checks) for browser dependencies and individual suites.

Ahara's shared workflow checks pull requests and builds, migrates (`db/migrations`), and deploys `main` across `https://voltaflora.ahara.io` (Studio + `/seedbank`), `https://api.voltaflora.ahara.io`, and `https://api.voltaflora.ahara.io/mcp`. Deploy cross-repo registrations via CI in dependency order: `ahara-auth` → `ahara-infra` → `voltaflora` (followed by an `ahara-infra` apply to fold `/ahara/auth-trigger/clients/voltaflora` into the Cognito client map).

The bundled recordings have their own credits and licenses. Keep [credits.txt](frontend/public/audio/credits.txt) with redistributed recordings.
