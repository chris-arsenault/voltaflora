import { useCallback, useEffect, useRef, useState } from "react";
import { listenDocument, stopPreview } from "../library/listen";

export interface MarketAudioController {
  playingKey: string | null;
  statusMessage: string;
  isError: boolean;
  toggle: (
    key: string,
    label: string,
    loadDoc: () => Promise<Record<string, unknown>>,
    style?: string
  ) => void;
  stop: () => void;
}

export function useMarketAudio(): MarketAudioController {
  const [playingKey, setPlayingKey] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState("");
  const [isError, setIsError] = useState(false);
  const activeKeyRef = useRef<string | null>(null);

  const stop = useCallback(() => {
    stopPreview();
    activeKeyRef.current = null;
    setPlayingKey(null);
    setStatusMessage("");
    setIsError(false);
  }, []);

  useEffect(() => () => stopPreview(), []);

  const toggle = useCallback(
    (
      key: string,
      label: string,
      loadDoc: () => Promise<Record<string, unknown>>,
      style = "Keys"
    ) => {
      const wasSame = activeKeyRef.current === key;
      stop();
      if (wasSame) return;

      activeKeyRef.current = key;
      setPlayingKey(key);
      setIsError(false);
      setStatusMessage(`Synthesizing preview for "${label}"…`);

      void listenDocument(
        loadDoc,
        style,
        () => {
          if (activeKeyRef.current === key) {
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
          setPlayingKey(null);
          setIsError(true);
          setStatusMessage(err instanceof Error ? err.message : "Could not audition item.");
        }
      });
    },
    [stop]
  );

  return { playingKey, statusMessage, isError, toggle, stop };
}
