import { useLayoutEffect, useRef } from "react";
import { ImportSheetModal } from "./ImportSheetModal";
import { LoadSlotModal } from "./LoadSlotModal";
import { PinVersionModal } from "./PinVersionModal";
import { MarketApp } from "./SeedbankApp";
import { closeMarket, closeShareView, closeStudioModal, useMarketStore } from "./marketStore";

export function MarketOverlayHost() {
  const activeModal = useMarketStore((s) => s.activeModal);
  const pendingLoad = useMarketStore((s) => s.pendingLoad);
  const shareItemId = useMarketStore((s) => s.shareItemId);
  const surface = useMarketStore((s) => s.surface);
  const kind = useMarketStore((s) => s.query.kind);
  const overlay = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    overlay.current?.scrollTo(0, 0);
  }, [kind]);

  useLayoutEffect(() => {
    if (surface !== "drawer") return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && activeModal === "none" && !pendingLoad) {
        if (shareItemId) closeShareView();
        else closeMarket();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [activeModal, pendingLoad, shareItemId, surface]);

  const isDrawer = surface === "drawer";
  const showOverlay = surface !== "studio";

  return (
    <>
      {showOverlay && (
        <div
          ref={overlay}
          className={isDrawer ? "mkOverlay mkOverlay-drawer" : "mkOverlay mkOverlay-full"}
          role={isDrawer ? "complementary" : undefined}
          aria-label={isDrawer ? "Voltaflora Studio Browser" : undefined}
        >
          <MarketApp mode={isDrawer ? "drawer" : "full"} />
        </div>
      )}
      {activeModal === "pin" && <PinVersionModal onClose={closeStudioModal} />}
      {activeModal === "import" && <ImportSheetModal onClose={closeStudioModal} />}
      {pendingLoad && <LoadSlotModal pending={pendingLoad} />}
    </>
  );
}
