import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import type { KernelHandle, KernelReadout } from "olos/kernel";
import { Icon } from "./Icon";
import { useDialogFrame } from "./useDialogFrame";

export interface VisualizerSource {
  connect: () => Promise<AudioNode>;
  isPlaying: () => boolean;
}

function status(readout: KernelReadout) {
  if (readout.renderFailure || readout.gpu?.contextLost)
    return "Olos lost access to WebGL. Reopen the visualizer to retry.";
  if (readout.contextState === "failed") return "Olos could not start audio analysis.";
  if (readout.frozen) return "Press Play to start the visualizer";
  return readout.render?.passesExecuted ? "" : "Preparing scene…";
}

function useOlos(audio: VisualizerSource, open: boolean) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const kernel = useRef<KernelHandle | null>(null);
  const [message, setMessage] = useState("Loading Olos…");

  useEffect(() => {
    const screen = canvas.current;
    if (!open || !screen) return;
    let closed = false;
    async function start(target: HTMLCanvasElement) {
      const [source, olos] = await Promise.all([audio.connect(), import("olos/kernel")]);
      if (closed) return;
      const support = olos.resolveAvailability("audio-node");
      if (!support.available) {
        setMessage("Olos requires WebGL 2 with floating-point textures and Web Audio.");
        return;
      }
      kernel.current = olos.startKernel({
        source,
        canvas: target,
        isPlaying: audio.isPlaying,
        trackId: "voltaflora",
        trackDurationSeconds: 0,
        prefersReducedMotion: support.prefersReducedMotion,
        readoutHz: 8,
        onReadout(readout) {
          target.dataset.analysis = readout.analysisPath;
          target.parentElement?.style.setProperty(
            "--level",
            String(Math.min(1, readout.bus.continuous.rms * 4))
          );
          setMessage(status(readout));
        },
      });
      kernel.current.setConductor(olos.createConductor());
    }
    start(screen).catch((error: unknown) => {
      if (closed) return;
      console.error("Olos could not start", error);
      setMessage("Could not start Olos. Close and reopen the visualizer to retry.");
    });
    return () => {
      closed = true;
      kernel.current?.stop();
      kernel.current = null;
    };
  }, [open, audio]);

  return {
    canvas,
    message,
    reset: () => setMessage("Loading Olos…"),
    next: () => kernel.current?.newScene(),
  };
}

interface ControlProps {
  running: boolean;
  next: () => void;
  close: () => void;
}

function OlosControls({ running, next, close }: ControlProps) {
  const play = running ? "Pause" : "Play";
  return (
    <>
      <button
        type="button"
        data-do="play"
        className="ghost olosPlay"
        aria-label={play}
        title={play + " (Space)"}
      >
        <Icon name={running ? "pause" : "play"} />
      </button>
      <button type="button" data-do="stop" className="ghost" title="Stop" aria-label="Stop">
        <Icon name="stop" />
      </button>
      <button
        type="button"
        className="ghost"
        title="Next scene"
        aria-label="Next scene"
        onClick={next}
      >
        <Icon name="nextScene" />
      </button>
      <button
        type="button"
        className="ghost"
        title="Close (Esc)"
        aria-label="Close visualizer"
        onClick={close}
      >
        <Icon name="close" />
      </button>
    </>
  );
}

function modalKeys(event: KeyboardEvent) {
  // Keep the transport shortcut but isolate the rack and score shortcuts behind the modal.
  if (event.code !== "Space") event.stopPropagation();
}

export function Visualizer({ audio, running }: { audio: VisualizerSource; running: boolean }) {
  const [open, setOpen] = useState(false);
  const { dialog, grip } = useDialogFrame(open);
  const { canvas, message, reset, next } = useOlos(audio, open);
  function show() {
    reset();
    setOpen(true);
  }
  function close() {
    dialog.current?.close();
  }
  const dismiss = () => setOpen(false);

  return (
    <>
      <button
        type="button"
        className="ghost openOlos"
        title="Open Olos visualizer"
        aria-label="Open visualizer"
        aria-haspopup="dialog"
        onClick={show}
      >
        <Icon name="visualizer" />
        <span>Visualizer</span>
      </button>
      {open &&
        createPortal(
          <dialog
            ref={dialog}
            className="olosWindow"
            aria-label="Olos visualizer"
            onClose={dismiss}
            onKeyDown={modalKeys}
          >
            <div className="olosBar">
              <button
                type="button"
                className="ghost olosMove"
                aria-label="Move visualizer"
                title="Drag or use arrow keys to move"
                {...grip}
              >
                <Icon name="visualizer" />
                Olos
              </button>
              <OlosControls running={running} next={next} close={close} />
            </div>
            <canvas ref={canvas} aria-label="Music visualization" />
            {message && (
              <div className="olosMessage" role="status">
                {message}
              </div>
            )}
            <button
              type="button"
              className="ghost olosResize"
              title="Drag or use arrow keys to resize"
              aria-label="Resize visualizer"
              data-resize="true"
              {...grip}
            >
              <Icon name="resize" />
            </button>
          </dialog>,
          document.body
        )}
    </>
  );
}
