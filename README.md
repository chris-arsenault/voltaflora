# Voltaflora

Voltaflora is a browser-based modular synthesizer for building sounds and sketching short patterns. Play a phrase on repeat while you patch, let a sequencer inside the rack drive the instrument, or pair a piano roll with a kit whose pads each have their own synthesis graph.

[Playing and patching](docs/playing.md) · [Engine and development](docs/architecture.md) · [Sample credits and licenses](dist/audio/credits.txt)

## Run locally

From the repository root, serve the app with Python 3.

```sh
python3 -m http.server 8000 --bind 127.0.0.1 --directory dist
```

Open [localhost:8000](http://localhost:8000/) and press **Play**. Use a current browser with Web Audio and AudioWorklet support. For a phone or another computer, serve the same directory over HTTPS. A plain HTTP LAN address can load the interface while leaving the audio worklet unavailable.

**Edit the files in `dist/` directly.** They are the application source. There is no dependency install or build step. For static hosting, publish that directory with its relative paths intact, including `audio/`. Serve JavaScript modules with a JavaScript MIME type.

## Try a sound in a minute

1. Open **Files → Agent text → Example project**. Review the import and confirm **Steps at dusk** as a project. This replaces the session, so export any work you want to keep first.
2. Press **Space** to play. Open **Sequence** and watch the pattern strip. The melody repeats while the drum pattern changes in the second bar.
3. In **Rack**, load a patch into the main instrument. Check the destination before confirming. The same notes and beats now play against the new sound.
4. Expand **Scratchpad** in the footer, draw a short phrase and switch it on. Tweak the rack while the phrase repeats. Switch it off to hear the sequence again.

## Save and share

Use **Files → Save → Project** and download the JSON to move a session between browsers. Named saves and automatic recovery live in browser storage. Clearing site data or changing the site's origin can make them unavailable.

To ask an agent to design a sound, choose **Files → Agent text → Download agent guide**. The guide is generated from the module registry, including parameter ranges and socket types. Ask for a `Voltaflora patch 1` document and review the result in the text editor before loading it. See [an editable example](docs/playing.md#write-a-patch-as-text).

## Contribute

Start with the [engine walkthrough and checks](docs/architecture.md). Run `node test.mjs` from the repository root for the core suite. Additional scripts exercise the factory racks, recorded samples and resonators.

The bundled recordings have their own credits and licenses. Keep [credits.txt](dist/audio/credits.txt) with redistributed recordings.
