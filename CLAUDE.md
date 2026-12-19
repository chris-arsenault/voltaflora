# Voltaflora

## Critical rules

- Work on the current branch. Push and deploy only on explicit request.
- Preserve sample recording credits.
- Never rewrite an already-deployed SQL migration under `db/migrations/`; always add a new numbered migration.
- Edit frontend source under `frontend/src` and Rust catalog API source under `backend/src`. Vite generates `frontend/dist` on each build.

## Project overview

Voltaflora is a modular synthesizer, sequencer, and soundware marketplace (`https://voltaflora.ahara.io`). A dedicated AudioWorklet renders stereo sound while the editor manages graphs, patterns, and files. Musical presets and user saves across all seven document kinds (`project`, `patch`, `fx`, `kit`, `sketch`, `notes`, `drums`) live in shared Ahara PostgreSQL as a normalized, content-addressed Merkle DAG of gzipped agent-text components validated by a Rust ALB Lambda (`voltaflora-api`).

## Code layout

| Path | Responsibility |
| --- | --- |
| `frontend/src/main.tsx`, `workspace.tsx` | Unified router (`/` Studio with right-hand Marketplace drawer, `/market` full-screen storefront) |
| `frontend/src/market/` | Soundware Marketplace storefront, Studio drawer overlay, live Web Audio preview, and direct Studio handoff/publish |
| `frontend/src/catalog/` | Runtime config, Cognito PKCE auth, sole `fetch` API owner, and catalog bundle client |
| `frontend/src/editor`, `views`, `components` | Editing actions, React controls, score, canvas views, and dialogs |
| `frontend/src/engine`, `modules`, `audio` | Graph compilation, DSP (`fxin`/`fxout` effect terminals, instruments, drums), and worklet protocol |
| `frontend/src/sequencing`, `library`, `documents` | Events, effect racks, agent-text recipe codec, gzipped DAG decomposition/composition, and transfers |
| `frontend/src/samples`, `frontend/public/audio` | Zone metadata, decoder, and versioned MP3s |
| `frontend/tests` | Vitest unit suites, extracted preset fixtures, and Playwright browser/release journeys |
| `backend/src`, `backend/tests` | Rust catalog API (`voltaflora-api` Lambda, `voltaflora-dev` local server) and gzipped agent-text validator |
| `db/migrations` | Immutable numbered PostgreSQL migrations and rollbacks |
| `infrastructure/terraform` | Ahara Cognito PKCE client, ALB API, unified CloudFront website (with SQL OpenGraph on `/market/items/:slug`), and state |

## Architecture patterns

The editor owns the saved graph. The audio thread owns active voice and effect state. Keep DOM dependencies out of the processor bundle. Allocate DSP buffers during setup. Preserve the separate scratchpad transport and preflight imports (`?open=<slug>`, Marketplace handoffs, and file desk loads) through non-destructive `confirmLoad` against their actual destination. Keep canvas and drag targets mounted when refreshing React controls.

## Development commands

| Command | Purpose |
| --- | --- |
| `make install dev` | Install the lockfile and start Vite |
| `make reference` | Regenerate `frontend/public/agent-reference.md` |
| `make ci` | Lint, format check, unit + Rust Postgres tests, coverage, type check, and production bundle + Rust binaries |
| `make browser release` | Test development and production Studio + Marketplace journeys against local Postgres + Rust API in Playwright |
| `make deploy` | Manual deploy using the configured AWS environment (GitHub Actions CI on `main` is primary) |

See [the architecture guide](docs/architecture.md) for the test inventory. In Sulion, use the configured credential broker for secret-backed commands. Elsewhere, supply ordinary AWS credentials through the environment.
