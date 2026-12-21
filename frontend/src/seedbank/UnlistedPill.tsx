import type { ItemVisibility } from "../catalog/types";

/** Marks an item that browsing and searching Seedbank will not find. */
export function UnlistedPill({ visibility }: { visibility: ItemVisibility }) {
  if (visibility === "public") return null;
  return <span className="mkPrivatePill">{visibility === "link" ? "Link only" : "Private"}</span>;
}
