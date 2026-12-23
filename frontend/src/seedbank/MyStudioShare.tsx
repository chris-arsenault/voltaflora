import { useCallback, useEffect, useMemo, useState, type ChangeEvent, type FormEvent } from "react";
import { startSignIn, useCatalogAuth } from "../catalog/auth";
import { hasCatalogApi, buildMarketplaceItemUrl } from "../catalog/config";
import { ExportSection } from "./MyStudioExport";
import { findStudioShare, readShareDocument, WHOLE_ITEM } from "../storage/studioShares";
import {
  decodeStudioDoc,
  extractProjectSubParts,
  useStudioStore,
  type StudioItemRecord,
  type StudioProjectPart,
} from "../storage/studioStore";
import { kindSingularLabel } from "./format";
import { ShareFields, type ShareDraft } from "./MyStudioShareFields";
import { closeShareView } from "./marketStore";
import { PlayIcon, StopIcon } from "./SeedbankIcons";
import type { MarketAudioController } from "./useSeedbankAudio";
import { UnlistedPill } from "./UnlistedPill";
import {
  copyLink,
  doneMessage,
  emptyDraft,
  publishSubject,
  type ShareSubject,
} from "./publishSubject";
import { useQuery, useMutation } from "@tanstack/react-query";
import { catalogCategories, catalogDetail, invalidatePublishedItems } from "../catalog/client";
import { CatalogApiError } from "../catalog/api";
import type { CatalogItemSummary, CatalogCategory } from "../catalog/types";

interface ShareCallbacks {
  onViewItem: (slug: string) => void;
}

function useProjectParts(item: StudioItemRecord): StudioProjectPart[] {
  const [parts, setParts] = useState<StudioProjectPart[]>([]);
  useEffect(() => {
    if (item.kind !== "project") return;
    let cancelled = false;
    decodeStudioDoc(item.draftGzB64, item.name)
      .then((doc) => {
        if (!cancelled) setParts(extractProjectSubParts(doc));
      })
      .catch(() => {
        if (!cancelled) setParts([]);
      });
    return () => {
      cancelled = true;
    };
  }, [item.draftGzB64, item.kind, item.name]);
  return parts;
}

function LinkedItemBar({
  linked,
  setMessage,
  onViewItem,
}: {
  linked: CatalogItemSummary;
  setMessage: (text: string) => void;
  onViewItem: (slug: string) => void;
}) {
  async function onCopy() {
    setMessage(
      (await copyLink(linked.slug)) ? "Link copied." : buildMarketplaceItemUrl(linked.slug)
    );
  }
  return (
    <div className="mkShareLinked">
      <span>
        Shared as <strong>{linked.title}</strong>
        <UnlistedPill visibility={linked.visibility} />
      </span>
      <div className="mkLocalActions">
        {linked.visibility !== "private" && (
          <button type="button" className="mkBtn mkBtnSm" onClick={onCopy}>
            Copy link
          </button>
        )}
        <button
          type="button"
          className="mkBtn mkBtnSm mkBtnGhost"
          onClick={() => onViewItem(linked.slug)}
        >
          View in Seedbank
        </button>
      </div>
    </div>
  );
}

interface ShareFormProps extends ShareCallbacks {
  subject: ShareSubject;
  audio: MarketAudioController;
}

function publishLabel(publishing: boolean, linked: boolean, visibility: string) {
  if (publishing) return linked ? "Updating…" : "Sharing…";
  if (linked) return "Update shared copy";
  return visibility === "private" ? "Save to my account" : "Share and copy link";
}

function ShareActions({
  subject,
  audio,
  draft,
  linked,
  publishing,
  loading,
  unlink,
}: {
  subject: ShareSubject;
  audio: MarketAudioController;
  draft: ShareDraft;
  linked: boolean;
  publishing: boolean;
  loading: boolean;
  unlink: () => void;
}) {
  const playKey = `share:${subject.item.id}:${subject.partKey}`;
  const isPlaying = audio.playingKey === playKey;

  const handlePlay = () =>
    audio.toggle(
      playKey,
      draft.title || subject.name,
      () => readShareDocument(subject.item.id, subject.partKey),
      draft.auditionNotes,
      { kindLabel: kindSingularLabel(subject.kind) }
    );

  return (
    <div className="mkShareActions">
      <button type="submit" className="mkBtn mkBtnPrimary" disabled={publishing || loading}>
        {publishLabel(publishing, linked, draft.visibility)}
      </button>
      <button type="button" className="mkBtn mkBtnGhost" onClick={handlePlay}>
        {isPlaying ? <StopIcon /> : <PlayIcon />}
        <span>{isPlaying ? "Stop" : "Preview"}</span>
      </button>
      {linked && (
        <button type="button" className="mkResetLink" onClick={unlink}>
          Share as a separate item
        </button>
      )}
    </div>
  );
}
function categoryName(categories: { name: string }[], name: string) {
  return categories.some((c) => c.name === name) ? name : (categories[0]?.name ?? "");
}
function ShareFeedback({ message, error }: { message: string; error?: string }) {
  return (
    <>
      {error && (
        <p className="mkFormError" role="alert">
          {error}
        </p>
      )}
      {message && (
        <p className="mkShareDone" role="status">
          {message}
        </p>
      )}
    </>
  );
}

interface PublishFormProps extends ShareFormProps {
  existing: CatalogItemSummary | null;
  categories: CatalogCategory[];
  isPending: boolean;
  categoryError: Error | null;
}

function SeedbankShareForm({
  subject,
  audio,
  onViewItem,
  existing,
  categories,
  isPending,
  categoryError,
}: PublishFormProps) {
  const auth = useCatalogAuth();
  const [fields, setFields] = useState<ShareDraft>(() => ({
    ...emptyDraft(subject.name),
    ...existing,
  }));
  const draft = useMemo(
    () => ({ ...fields, category: categoryName(categories, fields.category) }),
    [fields, categories]
  );
  const [message, setMessage] = useState("");
  const [separate, setSeparate] = useState(false);
  const publish = useMutation({
    mutationFn: (target: CatalogItemSummary | null) =>
      publishSubject(subject, draft, target, auth.isAdmin),
    onSuccess: async (saved, target) => {
      const copied = saved.visibility !== "private" && (await copyLink(saved.slug));
      setMessage(doneMessage(saved, Boolean(target), copied));
      setSeparate(false);
      await invalidatePublishedItems();
    },
  });
  const linked = separate ? null : (publish.data ?? publish.variables ?? existing);

  const { reset } = publish;
  const unlink = useCallback(() => {
    setSeparate(true);
    setMessage("");
    reset();
  }, [reset]);
  const error = publish.error?.message ?? categoryError?.message;
  const change = useCallback(
    (patch: Partial<ShareDraft>) => setFields((prev) => ({ ...prev, ...patch })),
    []
  );
  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setMessage("");
    publish.mutate(linked);
  }
  return (
    <form className="mkShareForm" onSubmit={handleSubmit} aria-label="Share to Seedbank">
      {linked && <LinkedItemBar linked={linked} setMessage={setMessage} onViewItem={onViewItem} />}
      <ShareFields
        kind={subject.kind}
        draft={draft}
        categories={categories}
        categoriesLoading={isPending}
        isAdmin={auth.isAdmin}
        accountLabel={auth.accountLabel}
        tutorialWorkspace={
          subject.partKey === WHOLE_ITEM ? subject.item.tutorialWorkspace : undefined
        }
        onChange={change}
      />
      <ShareActions
        audio={audio}
        draft={draft}
        subject={subject}
        linked={Boolean(linked)}
        publishing={publish.isPending}
        loading={isPending}
        unlink={unlink}
      />
      <ShareFeedback message={message} error={error} />
    </form>
  );
}

function ShareLookup(props: ShareFormProps) {
  const { item, partKey, name, kind } = props.subject;
  const categories = useQuery(catalogCategories);
  const matching = useMemo(
    () => categories.data?.categories.filter((c) => c.kind === kind) ?? [],
    [categories.data, kind]
  );
  const viewer = useCatalogAuth((s) => s.sub);
  const [id] = useState(() => findStudioShare(item.id, partKey, name)?.catalogId);
  const { data, isLoading, error } = useQuery({
    ...catalogDetail(id ?? "", viewer),
    enabled: Boolean(id),
  });
  if (isLoading) return <p className="mkVerEmpty">Checking your shared copy…</p>;
  if (error && !(error instanceof CatalogApiError && error.status === 404)) {
    return (
      <p className="mkFormError" role="alert">
        Could not check your shared copy. Close this view and try again.
      </p>
    );
  }
  return (
    <SeedbankShareForm
      categories={matching}
      isPending={categories.isPending}
      categoryError={categories.error}
      {...props}
      existing={data?.item.canEdit ? data.item : null}
    />
  );
}

function SeedbankShareSection(props: ShareFormProps) {
  const auth = useCatalogAuth();
  if (!hasCatalogApi() || !auth.configured) {
    return (
      <p className="mkVerEmpty">
        Seedbank isn’t set up in this environment. You can still export below.
      </p>
    );
  }
  if (!auth.authenticated) {
    return (
      <div className="mkShareSignIn">
        <p className="mkVerEmpty">
          Sign in to share this with a link, or save a private copy to your account.
        </p>
        <button type="button" className="mkBtn mkBtnPrimary" onClick={() => void startSignIn()}>
          Sign in to share
        </button>
      </div>
    );
  }
  return <ShareLookup key={auth.sub} {...props} />;
}

function PartPicker({
  parts,
  value,
  onSelect,
}: {
  parts: StudioProjectPart[];
  value: string;
  onSelect: (key: string) => void;
}) {
  const handleChange = useCallback(
    (e: ChangeEvent<HTMLSelectElement>) => onSelect(e.target.value),
    [onSelect]
  );
  return (
    <label className="mkFullField">
      What to share
      <select value={value} onChange={handleChange}>
        <option value={WHOLE_ITEM}>Whole project</option>
        {parts.map((p) => (
          <option key={p.key} value={p.key}>
            {p.label === p.name ? p.label : `${p.label}: ${p.name}`}
          </option>
        ))}
      </select>
    </label>
  );
}

export function MyStudioShare({
  item,
  audio,
  onViewItem,
}: ShareCallbacks & { item: StudioItemRecord; audio: MarketAudioController }) {
  const activeProjectId = useStudioStore((s) => s.activeProjectId);
  const [partKey, setPartKey] = useState(WHOLE_ITEM);
  const parts = useProjectParts(item);
  const part = parts.find((p) => p.key === partKey);
  const kind = part?.kind ?? item.kind;
  const name = part?.name ?? item.name;
  const subject = useMemo<ShareSubject>(
    () => ({ item, partKey: part?.key ?? WHOLE_ITEM, kind, name }),
    [item, kind, name, part?.key]
  );

  return (
    <div className="mkStudioPanel mkSharePanel">
      <div className="mkShareHead">
        <button type="button" className="mkBtn mkBtnSm mkBtnGhost" onClick={closeShareView}>
          ← My Studio
        </button>
        <h2>Share “{item.name}”</h2>
      </div>
      <div className="mkShareForm">
        {item.kind === "project" && (
          <PartPicker parts={parts} value={subject.partKey} onSelect={setPartKey} />
        )}
        <SeedbankShareSection
          key={subject.partKey}
          subject={subject}
          audio={audio}
          onViewItem={onViewItem}
        />
      </div>
      <ExportSection subject={subject} isActive={activeProjectId === item.id} />
    </div>
  );
}
