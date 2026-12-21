import { useLayoutEffect } from "react";
import { ImportSheetModal } from "./ImportSheetModal";
import { LoadSlotModal } from "./LoadSlotModal";
import { PinVersionModal } from "./PinVersionModal";
import { MarketApp } from "./SeedbankApp";
import { closeMarket, closeShareView, closeStudioModal, useMarketBridge } from "./seedbankBridge";

export function MarketOverlayHost() {
  const bridge = useMarketBridge();

  useLayoutEffect(() => {
    if (bridge.surface !== "drawer") return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && bridge.activeModal === "none" && !bridge.pendingLoad) {
        if (bridge.shareItemId) closeShareView();
        else closeMarket();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [bridge.activeModal, bridge.pendingLoad, bridge.shareItemId, bridge.surface]);

  const isDrawer = bridge.surface === "drawer";
  const showOverlay = bridge.surface !== "studio";

  return (
    <>
      {showOverlay && (
        <div
          className={isDrawer ? "mkOverlay mkOverlay-drawer" : "mkOverlay mkOverlay-full"}
          role={isDrawer ? "complementary" : undefined}
          aria-label={isDrawer ? "Voltaflora Studio Browser" : undefined}
        >
          <MarketApp mode={isDrawer ? "drawer" : "full"} />
        </div>
      )}
      {bridge.activeModal === "pin" && <PinVersionModal onClose={closeStudioModal} />}
      {bridge.activeModal === "import" && <ImportSheetModal onClose={closeStudioModal} />}
      {bridge.pendingLoad && <LoadSlotModal pending={bridge.pendingLoad} />}
    </>
  );
}
