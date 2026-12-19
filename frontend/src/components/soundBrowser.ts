import { createElement } from "react";
import type { Sound } from "../library/soundSearch";
import { SoundLibrary, type Options } from "./SoundLibrary";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";

export interface SoundBrowserHandle<T extends Sound> {
  (): void;
  update: (options: Options<T>) => void;
}

export function browser<T extends Sound>(
  container: HTMLElement,
  options: Options<T>
): SoundBrowserHandle<T> {
  const dialog = container.closest("dialog");
  const root = createRoot(container);
  let mounted = true;
  container.classList.add("soundBrowser");
  const update = (next: Options<T>) => {
    if (!mounted) return;
    flushSync(() => root.render(createElement(SoundLibrary<T>, next)));
  };
  update(options);
  const dispose = (() => {
    if (!mounted) return;
    mounted = false;
    dialog?.removeEventListener("close", dispose);
    root.unmount();
  }) as SoundBrowserHandle<T>;
  dispose.update = update;
  dialog?.addEventListener("close", dispose, { once: true });
  return dispose;
}
