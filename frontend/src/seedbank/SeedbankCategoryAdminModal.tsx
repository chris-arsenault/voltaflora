import { useCallback, useState } from "react";
import type { ShareDocumentKind } from "../documents/documentKinds";
import { SeedbankCategoryAdminTab } from "./SeedbankCategoryAdminTab";
import { SeedbankModuleAdminTab } from "./SeedbankModuleAdminTab";
import { SeedbankTagAdminTab } from "./SeedbankTagAdminTab";

export interface CategoryAdminModalProps {
  initialKind?: ShareDocumentKind;
  onClose: () => void;
  onChanged: () => void;
}

type AdminModalTab = "categories" | "tags" | "modules";

export function SeedbankCategoryAdminModal({
  initialKind = "patch",
  onClose,
  onChanged,
}: CategoryAdminModalProps) {
  const [tab, setTab] = useState<AdminModalTab>("categories");
  const [kind, setKind] = useState<ShareDocumentKind>(initialKind);
  const pickCats = useCallback(() => setTab("categories"), []);
  const pickTags = useCallback(() => setTab("tags"), []);
  const pickMods = useCallback(() => setTab("modules"), []);

  return (
    <div
      className="mkModalBackdrop"
      role="dialog"
      aria-modal="true"
      aria-label="Manage Seedbank taxonomy"
    >
      <div className="mkModal mkCatAdminModal">
        <div className="mkModalHead">
          <h2>Manage Taxonomy</h2>
          <button type="button" className="mkBtn mkBtnSm" onClick={onClose}>
            Close
          </button>
        </div>
        <div className="mkPublishTabs" role="tablist" aria-label="Taxonomy sections">
          <button
            type="button"
            className="mkBtn mkBtnSm"
            aria-pressed={tab === "categories"}
            onClick={pickCats}
          >
            Categories
          </button>
          <button
            type="button"
            className="mkBtn mkBtnSm"
            aria-pressed={tab === "tags"}
            onClick={pickTags}
          >
            Tags
          </button>
          <button
            type="button"
            className="mkBtn mkBtnSm"
            aria-pressed={tab === "modules"}
            onClick={pickMods}
          >
            Modules
          </button>
        </div>
        {tab === "categories" && (
          <SeedbankCategoryAdminTab kind={kind} onSelectKind={setKind} onChanged={onChanged} />
        )}
        {tab === "tags" && <SeedbankTagAdminTab onChanged={onChanged} />}
        {tab === "modules" && <SeedbankModuleAdminTab onChanged={onChanged} />}
      </div>
    </div>
  );
}
