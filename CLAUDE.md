# Voltaflora

## Critical rules

- Work on the current branch. Push and deploy only on explicit request.
- Keep document version 1, instrument IDs, port names, storage keys and bank URLs compatible. Preserve the recording credits.
- Edit frontend source under `frontend/src` and Rust catalog API source under `backend/src`. Vite regenerates `frontend/dist` (synth) and `frontend/dist-market` (Marketplace) on each build.

## Project overview

Voltaflora is a modular synthesizer and sequencer that runs in the browser (`https://voltaflora.ahara.io`), paired with a free cloud catalog and standalone Marketplace (`https://market.voltaflora.ahara.io`). A dedicated AudioWorklet renders stereo sound while the editor manages graphs, patterns and files. Musical presets and user saves across all seven v1 document kinds (`project`, `patch`, `fx`, `kit`, `sketch`, `notes`, `drums`) live in shared Ahara PostgreSQL as a normalized, content-addressed Merkle DAG of bit-packed components plus mixer data, validated at the boundary by a Rust ALB Lambda (`voltaflora-api`).

## Code layout

| Path | Responsibility |
| --- | --- |
| `frontend/src/main.tsx`, `workspace.tsx` | Mount the synth workspace before the editor binds controls |
| `frontend/src/market/`, `market.html`, `vite.market.config.ts` | Standalone Marketplace SPA (`frontend/dist-market`) with live Web Audio preview and `Use in Voltaflora` handoff |
| `frontend/src/catalog/` | Runtime config, Cognito PKCE auth, sole `fetch` API owner, and DAG bundle client |
| `frontend/src/editor`, `views`, `components` | Editing actions, React controls, score, canvas views and dialogs |
| `frontend/src/engine`, `modules`, `audio` | Graph compilation, DSP (`fxin`/`fxout` effect terminals, instruments, drums) and worklet protocol |
| `frontend/src/sequencing`, `library`, `documents` | Events, effect racks, `VF\x01`/`C\x01` bit-packed DAG decomposition/composition, and transfers |
| `frontend/src/samples`, `frontend/public/audio` | Zone metadata, decoder and versioned MP3s |
| `frontend/tests` | Vitest unit/compatibility suites, extracted preset fixtures, and Playwright browser/release journeys |
| `backend/src`, `backend/tests` | Rust catalog API (`voltaflora-api` Lambda, `voltaflora-dev` local server) and byte-level `VF\x01`/`C\x01` validator |
| `db/migrations` | PostgreSQL schema (`001_catalog.sql`), generated official catalog (`002_official_catalog.sql`), and rollbacks |
| `infrastructure/terraform` | Ahara Cognito PKCE client, ALB API, synth website, Marketplace website (with SQL OpenGraph), and state |

## Architecture patterns

The editor owns the saved graph. The audio thread owns active voice and effect state. Keep DOM dependencies out of the processor bundle. Allocate DSP buffers during setup. Preserve the separate scratchpad transport and preflight imports (`?open=<slug>` and file desk loads) through non-destructive `confirmLoad` against their actual destination. Keep canvas and drag targets mounted when refreshing React controls. Keep TypeScript and Rust bit-packing schemas synchronized via `make reference` (`backend/schema/share-registry.json` and `db/migrations/002_official_catalog.sql`).

## Development commands

| Command | Purpose |
| --- | --- |
| `make install dev` | Install the lockfile and start Vite |
| `make reference` | Regenerate `agent-reference.md`, `backend/schema/share-registry.json`, and `002_official_catalog.sql` |
| `make ci` | Lint, format check, unit + Rust Postgres tests, coverage, type check, and both production bundles + Rust binaries |
| `make browser release` | Test development and production synth + Marketplace journeys against local Postgres + Rust API in Playwright |
| `make deploy` | Manual deploy using the configured AWS environment (GitHub Actions CI on `main` is primary) |

See [the architecture guide](docs/architecture.md) for the test inventory. In Sulion, use the configured credential broker for secret-backed commands. Elsewhere, supply ordinary AWS credentials through the environment.
