import { useCallback, useEffect, useState, type ChangeEvent } from "react";
import { gunzipText, isGzipBytes, parseAnyDocumentInput } from "../documents/agentGzip";
import type { ShareDocumentKind } from "../documents/documentKinds";
import { labels } from "../documents/documents";
import { kindSingularLabel } from "./format";
import { isSlottedKind, openLoadSlotModal } from "./seedbankBridge";
import { MarketDocumentPreview } from "./SeedbankDocumentPreview";
import {
  extractProjectSubParts,
  saveCutItem,
  type StudioProjectPart,
} from "../storage/studioStore";

export interface ImportSheetModalProps {
  onClose: () => void;
}

interface ParsedImport {
  kind: ShareDocumentKind;
  name: string;
  doc: Record<string, unknown>;
  parts: StudioProjectPart[];
}

async function decodeRawInput(input: string | Uint8Array): Promise<string> {
  if (typeof input === "string") return input;
  if (isGzipBytes(input)) return gunzipText(input);
  return new TextDecoder().decode(input);
}

async function parseImportPayload(input: string | Uint8Array): Promise<ParsedImport | null> {
  const text = await decodeRawInput(input);
  if (!text.trim()) return null;
  const doc = await parseAnyDocumentInput(text);
  const kind = String(doc.kind || "") as ShareDocumentKind;
  if (!Object.hasOwn(labels, kind)) throw Error("Unrecognized Voltaflora document kind.");
  const name =
    typeof doc.name === "string" && doc.name.trim() ? doc.name.trim() : kindSingularLabel(kind);
  const parts = kind === "project" ? extractProjectSubParts(doc) : [];
  return { kind, name, doc, parts };
}

function ImportPreviewSection({
  parsed,
  busy,
  onOpenPrimary,
  onSaveCut,
  onExtractPart,
}: {
  parsed: ParsedImport;
  busy: boolean;
  onOpenPrimary: () => void;
  onSaveCut: () => void;
  onExtractPart: (part: StudioProjectPart) => void;
}) {
  return (
    <div className="mkImportPreviewBox">
      <div className="mkImportPreviewHead">
        <span className={`mkKindBadge kind-${parsed.kind}`}>{kindSingularLabel(parsed.kind)}</span>
        <strong>{parsed.name}</strong>
      </div>
      <div className="mkDetailStageMedia mkImportStage">
        <MarketDocumentPreview kind={parsed.kind} doc={parsed.doc} />
      </div>
      <div className="mkDetailActions">
        <button
          type="button"
          className="mkBtn mkBtnPrimary"
          disabled={busy}
          onClick={onOpenPrimary}
        >
          {parsed.kind === "project"
            ? "Open as New Project"
            : `Load ${kindSingularLabel(parsed.kind)} into Studio`}
        </button>
        {parsed.kind !== "project" && (
          <button type="button" className="mkBtn" disabled={busy} onClick={onSaveCut}>
            Save to My Cuts
          </button>
        )}
      </div>
      {parsed.parts.length > 0 && (
        <div className="mkImportExtractRow">
          <small>Or extract one part into your current session:</small>
          <div className="mkImportPartPills">
            {parsed.parts.map((part) => (
              <button
                key={part.key}
                type="button"
                className="mkBtn mkBtnSm mkBtnGhost"
                disabled={busy}
                onClick={() => onExtractPart(part)}
              >
                {part.label}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

function useImportModalState(onClose: () => void) {
  const [rawText, setRawText] = useState("");
  const [parsed, setParsed] = useState<ParsedImport | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const runParse = useCallback(async (input: string | Uint8Array) => {
    setError("");
    try {
      setParsed(await parseImportPayload(input));
    } catch (err) {
      setParsed(null);
      setError(err instanceof Error ? err.message : String(err));
    }
  }, []);

  const handleText = useCallback(
    (e: ChangeEvent<HTMLTextAreaElement>) => {
      setRawText(e.target.value);
      void runParse(e.target.value);
    },
    [runParse]
  );

  const handleFile = useCallback(
    async (e: ChangeEvent<HTMLInputElement>) => {
      const file = e.target.files?.[0];
      if (!file) return;
      const bytes = new Uint8Array(await file.arrayBuffer());
      await runParse(bytes);
      setRawText(`Loaded file: ${file.name} (${bytes.byteLength} bytes)`);
    },
    [runParse]
  );

  const runAction = useCallback(
    async (fn: () => Promise<void>) => {
      if (busy) return;
      setBusy(true);
      try {
        await fn();
        onClose();
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setBusy(false);
      }
    },
    [busy, onClose]
  );

  return { rawText, parsed, error, busy, handleText, handleFile, runAction };
}

function loadImportedDoc(
  kind: ShareDocumentKind,
  name: string,
  doc: Record<string, unknown>,
  onClose: () => void,
  runAction: (fn: () => Promise<void>) => Promise<void>,
  initialPinTag?: string
): void {
  if (isSlottedKind(kind)) {
    onClose();
    openLoadSlotModal({ kind, title: name, doc, closeDrawerOnCommit: true });
    return;
  }
  void runAction(async () => {
    const { loadDocumentLossless } = await import("../storage/studioSessionBridge");
    await loadDocumentLossless(doc, { targetKind: kind, titleOverride: name, initialPinTag });
  });
}

export function ImportSheetModal({ onClose }: ImportSheetModalProps) {
  const { rawText, parsed, error, busy, handleText, handleFile, runAction } =
    useImportModalState(onClose);

  const handleOpenPrimary = useCallback(() => {
    if (!parsed) return;
    loadImportedDoc(
      parsed.kind,
      parsed.name,
      parsed.doc,
      onClose,
      runAction,
      parsed.kind === "project" ? "Imported" : undefined
    );
  }, [onClose, parsed, runAction]);

  const handleSaveCut = useCallback(() => {
    if (!parsed || parsed.kind === "project") return;
    const cutKind = parsed.kind;
    void runAction(async () => {
      await saveCutItem(cutKind, parsed.name, parsed.doc, { pinTag: "Imported" });
      const { toast } = await import("../editor/dom");
      toast(`Saved "${parsed.name}" to My Cuts`);
    });
  }, [parsed, runAction]);

  const handleExtractPart = useCallback(
    (part: StudioProjectPart) => {
      loadImportedDoc(part.kind, part.name, part.doc, onClose, runAction);
    },
    [onClose, runAction]
  );

  return (
    <div className="mkModalBackdrop" role="presentation">
      <div
        className="mkModal mkImportModal"
        role="dialog"
        aria-modal="true"
        aria-label="Import soundware or project"
      >
        <div className="mkModalHead">
          <h2>Import Agent Text or File</h2>
          <button type="button" className="mkBtn mkBtnSm" aria-label="Close" onClick={onClose}>
            ×
          </button>
        </div>
        <div className="mkModalForm">
          <label className="mkFullField">
            <span>Paste Agent Text, vfgz: string, or JSON</span>
            <textarea
              rows={5}
              value={rawText}
              onChange={handleText}
              placeholder={'Voltaflora project 1 "My Track"\n...  or  vfgz:...'}
            />
          </label>
          <label className="mkImportFileRow">
            <span>Or choose a file (.txt, .vf.gz, .json):</span>
            <input type="file" accept=".txt,.json,.gz,.vf.gz,.md" onChange={handleFile} />
          </label>
          {error && <div className="mkAudioBanner error">{error}</div>}
          {parsed && (
            <ImportPreviewSection
              parsed={parsed}
              busy={busy}
              onOpenPrimary={handleOpenPrimary}
              onSaveCut={handleSaveCut}
              onExtractPart={handleExtractPart}
            />
          )}
        </div>
      </div>
    </div>
  );
}
