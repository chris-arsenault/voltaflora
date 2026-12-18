import { useLayoutEffect, useRef, type KeyboardEvent, type PointerEvent } from "react";

type Frame = Pick<DOMRect, "left" | "top" | "width" | "height">;
const edge = 8;

function fit(frame: Frame, workspace?: DOMRect) {
  const right = document.documentElement.clientWidth - edge;
  const bottom = (workspace?.bottom ?? window.innerHeight) - edge;
  const upper = Math.max(edge, Math.min((workspace?.top ?? 0) + edge, bottom - 190));
  const width = Math.min(right - edge, Math.max(284, frame.width));
  const height = Math.min(bottom - upper, Math.max(190, frame.height));
  const left = Math.max(edge, Math.min(right - width, frame.left));
  const top = Math.max(upper, Math.min(bottom - height, frame.top));
  return { left, top, width, height };
}

function initialFrame(workspace: DOMRect) {
  const width = Math.min(workspace.width - 2 * edge, 520, Math.max(370, workspace.width * 0.38));
  const height = (width * 9) / 16 + 42;
  return {
    width,
    height,
    left: workspace.right - width - 2 * edge,
    top: workspace.bottom - height - 2 * edge,
  };
}

function adjust(frame: Frame, resize: boolean, dx: number, dy: number) {
  if (!resize) return fit({ ...frame, left: frame.left + dx, top: frame.top + dy });
  return fit({
    ...frame,
    width: Math.min(frame.width + dx, document.documentElement.clientWidth - edge - frame.left),
    height: Math.min(frame.height + dy, window.innerHeight - edge - frame.top),
  });
}

const arrows = new Map([
  ["ArrowLeft", [-1, 0]],
  ["ArrowRight", [1, 0]],
  ["ArrowUp", [0, -1]],
  ["ArrowDown", [0, 1]],
]);

export function useDialogFrame(open: boolean) {
  const dialog = useRef<HTMLDialogElement>(null);
  const frame = useRef<Frame | null>(null);
  const drag = useRef<{ id: number; x: number; y: number; start: Frame } | null>(null);

  function place(next: Frame) {
    frame.current = next;
    const { style } = dialog.current!;
    style.left = next.left + "px";
    style.top = next.top + "px";
    style.width = next.width + "px";
    style.height = next.height + "px";
  }

  useLayoutEffect(() => {
    const node = dialog.current;
    if (!open || !node) return;
    const main = document.querySelector("main")!;
    function constrain() {
      const workspace = main.getBoundingClientRect();
      place(fit(frame.current ?? initialFrame(workspace), workspace));
    }
    constrain();
    node.show();
    const observer = new ResizeObserver(constrain);
    observer.observe(main);
    return () => {
      observer.disconnect();
      drag.current = null;
      node.close();
    };
  }, [open]);

  const grip = {
    onPointerDown(e: PointerEvent<HTMLButtonElement>) {
      if (e.button !== 0 || drag.current) return;
      e.currentTarget.setPointerCapture(e.pointerId);
      drag.current = { id: e.pointerId, x: e.clientX, y: e.clientY, start: frame.current! };
    },
    onPointerMove(e: PointerEvent<HTMLButtonElement>) {
      const from = drag.current;
      if (from?.id !== e.pointerId) return;
      place(
        adjust(
          from.start,
          Boolean(e.currentTarget.dataset.resize),
          e.clientX - from.x,
          e.clientY - from.y
        )
      );
    },
    onLostPointerCapture() {
      drag.current = null;
    },
    onKeyDown(e: KeyboardEvent<HTMLButtonElement>) {
      const delta = arrows.get(e.key);
      if (!delta) return;
      e.preventDefault();
      e.stopPropagation();
      const step = e.shiftKey ? 40 : 10;
      place(
        adjust(
          frame.current!,
          Boolean(e.currentTarget.dataset.resize),
          delta[0] * step,
          delta[1] * step
        )
      );
    },
  };
  return { dialog, grip };
}
