# Voltaflora

Voltaflora is a browser-based modular synthesizer for building sounds and sketching short patterns. Play a phrase on repeat while you patch, let a sequencer inside the rack drive the instrument, or pair a piano roll with a kit whose pads each have their own synthesis graph.

[Playing and patching](docs/playing.md) · [Engine and development](docs/architecture.md) · [Sample credits and licenses](frontend/public/audio/credits.txt)

## Run locally

Use Node.js 24, pnpm 10.29.3 and Make. From the repository root run

```sh
make install
make dev
```

Open [localhost:8000](http://localhost:8000/) and press **Play**. Use a browser with Web Audio and AudioWorklet support. For a phone or another computer, use HTTPS. A plain HTTP LAN address can load the interface while leaving the audio worklet unavailable.

Vite bundles the React and TypeScript workspace and emits a separate AudioWorklet for the synth engine. Projects, recordings and exports stay in the browser.

## Try a sound in a minute

1. Open **Files → Agent text → Example project**. Review the import and confirm **Steps at dusk** as a project. This replaces the session, so export any work you want to keep first.
2. Press **Space** to play. Open **Sequence** and watch the pattern strip. The melody repeats while the drum pattern changes in the second bar.
3. In **Rack**, load a patch into the main instrument. Check the destination before confirming. The same notes and beats now play against the new sound.
4. Expand **Scratchpad** in the footer, draw a short phrase and switch it on. Tweak the rack while the phrase repeats. Switch it off to hear the sequence again.

## Visualizer

Toggle **Visualizer** in the bottom bar to show or hide [Olos](https://github.com/chris-arsenault/olos). You can edit the rack and sequence while the window floats above the workspace. Drag its title bar to move the window and the lower-right corner to resize it. You can also focus either grip and use the arrow keys. Hold Shift for larger steps.

Use the main transport or press **Space** to play or pause. Choose **Next scene** to change the visuals. With the window focused, **Esc** closes it and leaves playback running. Olos analyzes the live stereo mix in your browser and requires WebGL 2 with floating-point render targets.

## Save and share

Use **Files → Save → Project** and download the JSON to move a session between browsers. Named saves and automatic recovery live in browser storage. Clearing site data or changing the site's origin can make them unavailable.

**Moving an existing library** — run this version on the original browser origin first. Match the scheme, host and port exactly, including the difference between `localhost` and `127.0.0.1`. Choose **Files → Save → Back up library**. On the new site, choose **Files → Open → Import file**, select the backup and review **Merge library**. This copies favorites, named saves and older instruments and projects. Recovery and working copies appear as named projects. Different saves with the same name get numbered suffixes. Your open session stays in place.

To ask an agent to design a sound, give it `/agent-guide.md` and `/agent-reference.md` (linked from **Files → Agent text**) as files or URLs. The guide specifies the document kinds and commands. The reference lists every module with its sockets, controls, ranges and options. Ask for a `Voltaflora patch 1` document and review the result in the text editor before loading it. See [an editable example](docs/playing.md#write-a-patch-as-text).

## Checks and deployment

Run `make ci` with Terraform installed. See [engine checks](docs/architecture.md#run-the-checks) for browser dependencies and individual suites.

Ahara's shared workflow checks pull requests and builds and deploys `main`. The website module serves `frontend/dist` through S3 and CloudFront at `https://voltaflora.ahara.io`. Before the first deployment, publish the MP3 MIME mapping in ahara-tf-patterns and apply the Voltaflora deployer registration in ahara-infra. The deployer uses GitHub OIDC and the shared state bucket. For an authorized manual deployment, run `make deploy` with the AWS environment configured.

The bundled recordings have their own credits and licenses. Keep [credits.txt](frontend/public/audio/credits.txt) with redistributed recordings.
