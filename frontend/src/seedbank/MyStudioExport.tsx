import { exportDocumentText, type TextExportFormat } from "../storage/studioExport";
import { useCallback, useState } from "react";
import { readShareDocument, WHOLE_ITEM } from "../storage/studioShares";
import type { ShareSubject } from "./publishSubject";

const TEXT_EXPORTS: Array<{ format: TextExportFormat; label: string; title: string }> = [
  { format: "txt", label: "Agent text (.txt)", title: "Readable Voltaflora text" },
  { format: "gz", label: "Compact file (.vf.gz)", title: "Compressed file for Import" },
  { format: "copy", label: "Copy as text", title: "Compressed text to paste into chat or email" },
];

export function ExportSection({ subject, isActive }: { subject: ShareSubject; isActive: boolean }) {
  const [status, setStatus] = useState("");
  const { item, partKey, name } = subject;
  const wholeProject = item.kind === "project" && partKey === WHOLE_ITEM;

  const exportText = useCallback(
    async (format: TextExportFormat) => {
      try {
        const doc = await readShareDocument(item.id, partKey);
        setStatus(await exportDocumentText(doc, name, format));
      } catch (err) {
        setStatus(err instanceof Error ? err.message : "Could not export this.");
      }
    },
    [item.id, name, partKey]
  );
  const exportAudio = (format: "mp3" | "wav") =>
    void import("../editor/files").then((m) => m.renderAudio(format));

  return (
    <section className="mkStudioSection" aria-label="Export">
      <div className="mkStudioSectionHead">
        <h3>Export</h3>
      </div>
      <div className="mkShareExports">
        {wholeProject && isActive && (
          <>
            <button type="button" className="mkBtn mkBtnSm" onClick={() => exportAudio("mp3")}>
              MP3 audio
            </button>
            <button type="button" className="mkBtn mkBtnSm" onClick={() => exportAudio("wav")}>
              WAV audio
            </button>
          </>
        )}
        {TEXT_EXPORTS.map((x) => (
          <button
            key={x.format}
            type="button"
            className="mkBtn mkBtnSm"
            title={x.title}
            onClick={() => void exportText(x.format)}
          >
            {x.label}
          </button>
        ))}
      </div>
      {wholeProject && !isActive && (
        <p className="mkVerEmpty">Open this project to export it as audio.</p>
      )}
      {status && (
        <p className="mkVerEmpty" role="status">
          {status}
        </p>
      )}
    </section>
  );
}
