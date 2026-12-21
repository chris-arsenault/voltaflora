import { QueryClientProvider } from "@tanstack/react-query";
import { queryClient } from "../catalog/queryClient";
import { StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import "../styles/seedbank.css";
import { MarketOverlayHost } from "./SeedbankOverlayHost";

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
      <QueryClientProvider client={queryClient}>
        <MarketOverlayHost />
      </QueryClientProvider>
    </StrictMode>
  );
}
