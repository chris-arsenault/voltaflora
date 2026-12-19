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
  next: () => void;
  close: () => void;
}

function OlosControls({ next, close }: ControlProps) {
  return (
    <>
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

function windowKeys(event: KeyboardEvent<HTMLDialogElement>) {
  if (event.key === "Escape") {
    event.stopPropagation();
    event.currentTarget.close();
  }
}

export interface VisualizerProps {
  audio: VisualizerSource;
  running?: boolean;
  bpm?: number;
}

function buttonClass(open: boolean, running: boolean) {
  let cls = open ? "active openOlos" : "openOlos";
  if (running) cls += " playing";
  return cls;
}

function useBeatVar(bpm: number) {
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const beatSeconds = 60 / Math.max(35, Math.min(250, bpm || 120));
    button.current?.style.setProperty("--beat", `${beatSeconds.toFixed(4)}s`);
  }, [bpm]);
  return button;
}

export function Visualizer({ audio, running = false, bpm = 120 }: VisualizerProps) {
  const [open, setOpen] = useState(false);
  const button = useBeatVar(bpm);
  const { dialog, grip } = useDialogFrame(open);
  const { canvas, message, reset, next } = useOlos(audio, open);
  function toggle() {
    if (open) return close();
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
        ref={button}
        type="button"
        className={buttonClass(open, running)}
        title={open ? "Hide Olos visualizer" : "Open Olos visualizer"}
        aria-label="Visualizer"
        aria-expanded={open}
        aria-haspopup="dialog"
        onClick={toggle}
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
            onKeyDown={windowKeys}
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
              <OlosControls next={next} close={close} />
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
