# Voltaflora

## Critical rules

- Work on the current branch. Push and deploy only on explicit request.
- Keep document version 1, instrument IDs, port names, storage keys and bank URLs compatible. Preserve the recording credits and the original render fixtures.
- Edit source under `frontend/src`. Vite regenerates `frontend/dist` on each build.

## Project overview

Voltaflora is a modular synthesizer and sequencer that runs in the browser. A dedicated AudioWorklet renders stereo sound while the editor manages graphs, patterns and files. There is no backend, database or migration service.

## Code layout

| Path | Responsibility |
| --- | --- |
| `frontend/src/main.tsx`, `workspace.tsx` | Mount the workspace before the editor binds controls |
| `frontend/src/editor`, `views`, `components` | Editing actions, React controls, score, canvas views and dialogs |
| `frontend/src/engine`, `modules`, `audio` | Graph compilation, DSP and worklet protocol |
| `frontend/src/sequencing`, `library`, `documents` | Events, presets, save formats, recovery and transfers |
| `frontend/src/samples`, `frontend/public/audio` | Zone metadata, decoder and versioned MP3s |
| `frontend/tests` | Vitest, pre-conversion fixtures and Playwright journeys |
| `infrastructure/terraform` | Ahara website and Terraform state |

## Architecture patterns

The editor owns the saved graph. The audio thread owns active voice and effect state. Keep DOM dependencies out of the processor bundle. Allocate DSP buffers during setup. Preserve the separate scratchpad transport and preflight imports against their actual destination. Keep canvas and drag targets mounted when refreshing React controls.

## Development commands

| Command | Purpose |
| --- | --- |
| `make install dev` | Install the lockfile and start Vite |
| `make ci` | Lint, format check, unit tests, coverage, type check and production bundle |
| `make browser release` | Test development and production in the selected Playwright browser |
| `make deploy` | Manual deploy using the configured AWS environment |

See [the architecture guide](docs/architecture.md) for the test inventory. In Sulion, use the configured credential broker for secret-backed commands. Elsewhere, supply ordinary AWS credentials through the environment.
