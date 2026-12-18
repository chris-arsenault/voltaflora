import { createElement } from "react";
import type { Sound } from "../library/soundSearch";
import { SoundLibrary, type Options } from "./SoundLibrary";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
export function browser<T extends Sound>(container: HTMLElement, options: Options<T>) {
  const dialog = container.closest("dialog");
  const root = createRoot(container);
  container.classList.add("soundBrowser");
  flushSync(() => root.render(createElement(SoundLibrary<T>, options)));
  function dispose() {
    dialog?.removeEventListener("close", dispose);
    root.unmount();
  }
  dialog?.addEventListener("close", dispose, { once: true });
  return dispose;
}
