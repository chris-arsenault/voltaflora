import { useCallback, useEffect, useRef, useState } from "react";
import { listenDocument, stopPreview } from "../library/listen";

export type AudioPlaybackPhase = "idle" | "loading" | "playing" | "error";

export interface ActiveAudioMeta {
  label: string;
  kindLabel?: string;
  authorLabel?: string;
  slug?: string;
  useHref?: string;
}

export interface MarketAudioController {
  phase: AudioPlaybackPhase;
  playingKey: string | null;
  loadingKey: string | null;
  activeMeta: ActiveAudioMeta | null;
  statusMessage: string;
  isError: boolean;
  toggle: (
    key: string,
    label: string,
    loadDoc: () => Promise<Record<string, unknown>>,
    auditionNotes?: string,
    meta?: Omit<ActiveAudioMeta, "label">
  ) => void;
  stop: () => void;
}

export function useMarketAudio(): MarketAudioController {
  const [phase, setPhase] = useState<AudioPlaybackPhase>("idle");
  const [playingKey, setPlayingKey] = useState<string | null>(null);
  const [loadingKey, setLoadingKey] = useState<string | null>(null);
  const [activeMeta, setActiveMeta] = useState<ActiveAudioMeta | null>(null);
  const [statusMessage, setStatusMessage] = useState("");
  const activeKeyRef = useRef<string | null>(null);

  const stop = useCallback(() => {
    stopPreview();
    activeKeyRef.current = null;
    setPhase("idle");
    setPlayingKey(null);
    setLoadingKey(null);
    setActiveMeta(null);
    setStatusMessage("");
  }, []);

  useEffect(() => () => stopPreview(), []);

  const toggle = useCallback(
    (
      key: string,
      label: string,
      loadDoc: () => Promise<Record<string, unknown>>,
      auditionNotes = "",
      meta?: Omit<ActiveAudioMeta, "label">
    ) => {
      const wasSame = activeKeyRef.current === key;
      stop();
      if (wasSame) return;

      activeKeyRef.current = key;
      setPhase("loading");
      setPlayingKey(key);
      setLoadingKey(key);
      setActiveMeta({ label, ...meta });
      setStatusMessage(`Synthesizing preview for "${label}"…`);

      void listenDocument(
        loadDoc,
        auditionNotes,
        () => {
          if (activeKeyRef.current === key) {
            setPhase("playing");
            setLoadingKey(null);
            setStatusMessage(`Playing "${label}" (live Web Audio)`);
          }
        },
        () => {
          if (activeKeyRef.current === key) stop();
        }
      ).catch((err: unknown) => {
        if (activeKeyRef.current === key) {
          stopPreview();
          activeKeyRef.current = null;
          setPhase("error");
          setPlayingKey(null);
          setLoadingKey(null);
          setStatusMessage(err instanceof Error ? err.message : "Could not audition item.");
        }
      });
    },
    [stop]
  );

  return {
    phase,
    playingKey,
    loadingKey,
    activeMeta,
    statusMessage,
    isError: phase === "error",
    toggle,
    stop,
  };
}
