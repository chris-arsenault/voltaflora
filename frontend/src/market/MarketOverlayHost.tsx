import { useEffect } from "react";
import { MarketApp } from "./MarketApp";
import { closeMarket, useMarketBridge } from "./marketBridge";

export function MarketOverlayHost() {
  const bridge = useMarketBridge();

  useEffect(() => {
    if (bridge.surface !== "drawer") return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") closeMarket();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [bridge.surface]);

  if (bridge.surface === "studio") return null;

  const isDrawer = bridge.surface === "drawer";
  return (
    <div
      className={isDrawer ? "mkOverlay mkOverlay-drawer" : "mkOverlay mkOverlay-full"}
      role={isDrawer ? "complementary" : undefined}
      aria-label={isDrawer ? "Voltaflora Soundware Browser" : undefined}
    >
      <MarketApp mode={isDrawer ? "drawer" : "full"} />
    </div>
  );
}
