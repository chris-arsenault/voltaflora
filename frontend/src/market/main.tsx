import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { initCatalogAuth } from "../catalog/auth";
import "../styles/market.css";
import { MarketApp } from "./MarketApp";

const container = document.getElementById("root") ?? document.body;
const root = createRoot(container);

void initCatalogAuth().finally(() => {
  root.render(
    <StrictMode>
      <MarketApp />
    </StrictMode>
  );
});
