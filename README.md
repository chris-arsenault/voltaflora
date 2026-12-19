# Voltaflora

Voltaflora is a browser-based modular synthesizer for building sounds and sketching short patterns, paired with an in-app cloud library and standalone free Marketplace (`https://market.voltaflora.ahara.io`). Play a phrase on repeat while you patch, let a sequencer inside the rack drive the instrument, route parallel Send A/B/C or Kit Bus effect racks, or pair a piano roll with a kit whose pads each have their own synthesis graph.

[Playing and patching](docs/playing.md) · [Engine and development](docs/architecture.md) · [Sample credits and licenses](frontend/public/audio/credits.txt)

## Run locally

Use Node.js 24, pnpm 10.29.3, Rust (edition 2024), Docker (for PostgreSQL 16 tests) and Make. From the repository root run

```sh
make install
make dev
```

Open [localhost:8000](http://localhost:8000/) and press **Play**. To run the local Rust catalog API against a PostgreSQL 16 database, set `DATABASE_URL` and run `cargo run --manifest-path backend/Cargo.toml --bin voltaflora-dev`, and run the Marketplace dev server with `pnpm --dir frontend exec vite --config vite.market.config.ts`. Use a browser with Web Audio and AudioWorklet support. For a phone or another computer, use HTTPS. A plain HTTP LAN address can load the interface while leaving the audio worklet unavailable.

Vite bundles the React and TypeScript synth workspace (`frontend/dist`), a separate AudioWorklet for the synth engine, and the standalone Marketplace SPA (`frontend/dist-market`).

## Try a sound in a minute

1. Open **Files → Agent text → Example project** (or browse **Files → Open → Project** / the Marketplace). Review the import and confirm **Steps at dusk** as a project. This replaces the session, so export any work you want to keep first.
2. Press **Space** to play. Open **Sequence** and watch the pattern strip. The melody repeats while the drum pattern changes in the second bar.
3. In **Rack**, load a patch into the main instrument or click **Load effect** on Send A/B/C or the Kit bus. Check the destination before confirming. The same notes and beats now play against the new sound.
4. Expand **Scratchpad** in the footer, draw a short phrase and switch it on. Tweak the rack while the phrase repeats. Switch it off to hear the sequence again.

## Visualizer

Toggle **Visualizer** in the bottom bar to show or hide [Olos](https://github.com/chris-arsenault/olos). You can edit the rack and sequence while the window floats above the workspace. Drag its title bar to move the window and the lower-right corner to resize it. You can also focus either grip and use the arrow keys. Hold Shift for larger steps.

Use the main transport or press **Space** to play or pause. Choose **Next scene** to change the visuals. With the window focused, **Esc** closes it and leaves playback running. Olos analyzes the live stereo mix in your browser and requires WebGL 2 with floating-point render targets.

## Cloud catalog, Marketplace, and local saves

All seven Voltaflora v1 document kinds—**Project**, **Patch**, **Effect** (`fx`), **Kit**, **Sequence** (`sketch`), **Notes**, and **Drums**—are stored in PostgreSQL as a normalized, content-addressed DAG of bit-packed components plus mixer data:

- **Browse & live-audition**: Search by text, document kind, category, tag, or constituent module (`Resonator`, `Turing`, `Duplex`, etc.) and audition any item or sub-component live through Web Audio in both the in-app library (**Files → Open**) and the standalone Marketplace (`https://market.voltaflora.ahara.io`).
- **Use in Voltaflora**: Every Marketplace item and normalized sub-component links to `https://voltaflora.ahara.io/?open=<slug>`, staging Voltaflora's non-destructive import review dialog so your active session is never overwritten without confirmation.
- **Sign in, save & share**: Sign in with your Ahara account (shared Cognito PKCE across both sites) to save items as **Private** or **Shared** (public), star favorites, or publish `#v1.` links, `.txt` recipes, and `.json` files.
- **Local browser saves & backups**: Use **Files → Save** to store items in browser storage or download `.json` / `.txt` / `.wav` files offline. Use **Back up library** and **Import file → Merge library** to migrate local browser storage across origins.

To ask an agent to design a sound or effect rack, give it `/agent-guide.md` and `/agent-reference.md` (linked from **Files → Agent text**) as files or URLs.

## Checks and deployment

Run `make ci` with Rust, Docker, and Terraform installed, and `BROWSER=chromium make browser release` for end-to-end Playwright verification across both apps. See [engine checks](docs/architecture.md#run-the-checks) for browser dependencies and individual suites.

Ahara's shared workflow checks pull requests and builds, migrates (`db/migrations`), and deploys `main` across `https://voltaflora.ahara.io`, `https://market.voltaflora.ahara.io`, and `https://api.voltaflora.ahara.io`. Deploy cross-repo registrations via CI in dependency order: `ahara-auth` → `ahara-infra` → `voltaflora` (followed by an `ahara-infra` apply to fold `/ahara/auth-trigger/clients/voltaflora` into the Cognito client map).

The bundled recordings have their own credits and licenses. Keep [credits.txt](frontend/public/audio/credits.txt) with redistributed recordings.
