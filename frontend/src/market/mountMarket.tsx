import { StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import "../styles/market.css";
import { MarketOverlayHost } from "./MarketOverlayHost";

let marketRoot: Root | null = null;

export function mountMarketOverlay(): void {
  if (marketRoot) return;
  let container = document.getElementById("marketRoot");
  if (!container) {
    container = document.createElement("div");
    container.id = "marketRoot";
    document.body.appendChild(container);
  }
  marketRoot = createRoot(container);
  marketRoot.render(
    <StrictMode>
      <MarketOverlayHost />
    </StrictMode>
  );
}
