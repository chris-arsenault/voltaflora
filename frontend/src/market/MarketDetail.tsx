import { useCallback, useState, type MouseEvent } from "react";
import { fetchCatalogItemDocument, fetchSubComponentDocument } from "../catalog/client";
import { buildMarketplaceItemUrl, buildUseInVoltafloraUrl } from "../catalog/config";
import type { CatalogItemDetail, CatalogItemSummary, SubComponentSummary } from "../catalog/types";
import {
  buildItemStatPills,
  exportDocumentJson,
  exportDocumentRecipeText,
  formatBytes,
  formatSubComponentRole,
  kindSingularLabel,
} from "./format";
import { MarketOwnerPanel } from "./MarketOwnerPanel";
import type { MarketAudioController } from "./useMarketAudio";

export interface MarketDetailProps {
  detail: CatalogItemDetail;
  audio: MarketAudioController;
  onBack: () => void;
  onOpenDetail: (slug: string) => void;
  onFilterModule: (slug: string) => void;
  onToggleStar: () => void;
  onUpdated: (next: CatalogItemDetail) => void;
  onDeleted: () => void;
}

interface SubComponentRowProps {
  parentSlug: string;
  sub: SubComponentSummary;
  audio: MarketAudioController;
  onOpenDetail: (slug: string) => void;
}

function SubComponentRow({ parentSlug, sub, audio, onOpenDetail }: SubComponentRowProps) {
  const roleTitle = formatSubComponentRole(sub);
  const key = `sub:${sub.sha256}:${sub.role}:${sub.slot}`;
  const isPlaying = audio.playingKey === key;
  const useUrl = buildUseInVoltafloraUrl(parentSlug, {
    componentSha256: sub.sha256,
    targetKind: sub.kind,
  });

  const handlePlay = useCallback(() => {
    audio.toggle(key, roleTitle, () => fetchSubComponentDocument(sub.sha256, roleTitle));
  }, [audio, key, roleTitle, sub.sha256]);

  const handleOpenLinked = useCallback(() => {
    if (sub.linkedItemSlug) onOpenDetail(sub.linkedItemSlug);
  }, [onOpenDetail, sub.linkedItemSlug]);

  return (
    <div className={`mkSubRow depth-${sub.depth}`} data-component-sha={sub.sha256}>
      <div className="mkSubInfo">
        <button
          type="button"
          className={isPlaying ? "mkPlayBtn playing" : "mkPlayBtn"}
          aria-label={isPlaying ? `Stop ${roleTitle}` : `Preview ${roleTitle}`}
          onClick={handlePlay}
        >
          {isPlaying ? "■" : "▶"}
        </button>
        <strong>{roleTitle}</strong>
        <span className={`mkKindBadge kind-${sub.kind}`}>{kindSingularLabel(sub.kind)}</span>
        <span className="mkAuthorText">{formatBytes(sub.packedSize)} packed</span>
        {sub.linkedItemSlug && (
          <button type="button" className="mkChip" onClick={handleOpenLinked}>
            Catalog: {sub.linkedItemTitle} ↗
          </button>
        )}
        {sub.modules.slice(0, 4).map((m) => (
          <span key={m.slug} className="mkStatPill">
            {m.name}
          </span>
        ))}
      </div>
      <div className="mkDetailActions">
        <a className="mkBtn mkBtnSm mkBtnPrimary" href={useUrl}>
          Use {kindSingularLabel(sub.kind)} in Voltaflora
        </a>
      </div>
    </div>
  );
}

function DetailExportBar({
  item,
  isPlaying,
  onPlay,
  loadRootDoc,
}: {
  item: CatalogItemSummary;
  isPlaying: boolean;
  onPlay: () => void;
  loadRootDoc: () => Promise<Record<string, unknown>>;
}) {
  const [copiedMsg, setCopiedMsg] = useState("");
  const useUrl = buildUseInVoltafloraUrl(item.slug);

  const handleCopyLink = useCallback(async () => {
    const shareUrl = buildMarketplaceItemUrl(item.slug);
    try {
      await navigator.clipboard.writeText(shareUrl);
      setCopiedMsg("Link copied!");
    } catch {
      setCopiedMsg(shareUrl);
    }
  }, [item.slug]);

  const handleTxt = useCallback(async () => {
    exportDocumentRecipeText(await loadRootDoc(), item.title);
  }, [item.title, loadRootDoc]);

  const handleJson = useCallback(async () => {
    exportDocumentJson(await loadRootDoc(), item.title);
  }, [item.title, loadRootDoc]);

  return (
    <div className="mkDetailActions">
      <a className="mkBtn mkBtnPrimary" href={useUrl}>
        Use in Voltaflora ↗
      </a>
      <button type="button" className="mkBtn" onClick={onPlay}>
        {isPlaying ? "Stop Preview" : "▶ Live Audio Preview"}
      </button>
      <button type="button" className="mkBtn" onClick={handleCopyLink}>
        Copy Link
      </button>
      <button type="button" className="mkBtn" onClick={handleTxt}>
        Download .txt
      </button>
      <button type="button" className="mkBtn" onClick={handleJson}>
        Download .json
      </button>
      {copiedMsg && <span className="mkAuthorText">{copiedMsg}</span>}
    </div>
  );
}

function DetailHeroSection({
  item,
  isPlaying,
  onPlay,
  onToggleStar,
  loadRootDoc,
}: {
  item: CatalogItemSummary;
  isPlaying: boolean;
  onPlay: () => void;
  onToggleStar: () => void;
  loadRootDoc: () => Promise<Record<string, unknown>>;
}) {
  const stats = buildItemStatPills(item);
  return (
    <section className="mkDetailHero">
      <div className="mkDetailHead">
        <div className="mkBadgeRow">
          <span className={`mkKindBadge kind-${item.kind}`}>{kindSingularLabel(item.kind)}</span>
          <span className="mkStatPill">{item.category}</span>
          <span className="mkAuthorText">
            by {item.isOfficial ? "Voltaflora" : `@${item.authorHandle}`}
          </span>
          {item.visibility === "private" && <span className="mkPrivatePill">Private</span>}
        </div>
        <button
          type="button"
          className="mkStarBtn"
          aria-pressed={item.starred}
          onClick={onToggleStar}
        >
          <span>★ Star</span>
          <span>({item.starCount})</span>
        </button>
      </div>
      <div className="mkDetailTitleGroup">
        <button
          type="button"
          className={isPlaying ? "mkPlayBtn playing" : "mkPlayBtn"}
          aria-label={isPlaying ? `Stop ${item.title}` : `Preview ${item.title}`}
          onClick={onPlay}
        >
          {isPlaying ? "■" : "▶"}
        </button>
        <h1>{item.title}</h1>
      </div>
      <p className="mkSummary">{item.summary || item.playHint}</p>
      <div className="mkStatsRow">
        {stats.map((s) => (
          <span key={s} className="mkStatPill">
            {s}
          </span>
        ))}
        {item.tags.map((t) => (
          <span key={t} className="mkStatPill">
            #{t}
          </span>
        ))}
      </div>
      <DetailExportBar
        item={item}
        isPlaying={isPlaying}
        onPlay={onPlay}
        loadRootDoc={loadRootDoc}
      />
    </section>
  );
}

function DetailModulesSection({
  item,
  onFilterModule,
}: {
  item: CatalogItemSummary;
  onFilterModule: (slug: string) => void;
}) {
  const handleModClick = useCallback(
    (e: MouseEvent<HTMLButtonElement>) => {
      const slug = e.currentTarget.dataset.mod;
      if (slug) onFilterModule(slug);
    },
    [onFilterModule]
  );
  if (item.modules.length === 0 && item.sampleBanks.length === 0) return null;
  return (
    <section className="mkDetailSection">
      <h2>Modules &amp; Sound Sources ({item.modules.length})</h2>
      <div className="mkFacetList">
        {item.modules.map((m) => (
          <button
            key={m.slug}
            type="button"
            className="mkChip"
            data-mod={m.slug}
            onClick={handleModClick}
          >
            <span>{m.name}</span>
            <small>{m.family}</small>
          </button>
        ))}
        {item.sampleBanks.map((b) => (
          <span key={b.slug} className="mkStatPill">
            Sample bank: {b.name}
          </span>
        ))}
      </div>
    </section>
  );
}

export function MarketDetail(props: MarketDetailProps) {
  const {
    detail,
    audio,
    onBack,
    onOpenDetail,
    onFilterModule,
    onToggleStar,
    onUpdated,
    onDeleted,
  } = props;
  const { item, subComponents } = detail;
  const previewKey = `item:${item.slug}`;
  const isPlaying = audio.playingKey === previewKey;

  const loadRootDoc = useCallback(
    () =>
      fetchCatalogItemDocument(item.slug, {
        expectedSha256: item.rootSha256,
        titleOverride: item.title,
      }),
    [item.rootSha256, item.slug, item.title]
  );

  const handlePlayRoot = useCallback(() => {
    audio.toggle(previewKey, item.title, loadRootDoc, item.auditionStyle || "Keys");
  }, [audio, item.auditionStyle, item.title, loadRootDoc, previewKey]);

  return (
    <div className="mkDetail">
      <div>
        <button type="button" className="mkBtn mkBtnSm" onClick={onBack}>
          ← Back to catalog
        </button>
      </div>
      <DetailHeroSection
        item={item}
        isPlaying={isPlaying}
        onPlay={handlePlayRoot}
        onToggleStar={onToggleStar}
        loadRootDoc={loadRootDoc}
      />
      <DetailModulesSection item={item} onFilterModule={onFilterModule} />
      {subComponents.length > 0 && (
        <section className="mkDetailSection">
          <h2>Normalized Component Graph ({subComponents.length} reusable components)</h2>
          <div className="mkSubList">
            {subComponents.map((sub) => (
              <SubComponentRow
                key={`${sub.role}:${sub.slot}:${sub.sha256}`}
                parentSlug={item.slug}
                sub={sub}
                audio={audio}
                onOpenDetail={onOpenDetail}
              />
            ))}
          </div>
        </section>
      )}
      {item.isOwner && (
        <MarketOwnerPanel detail={detail} onUpdated={onUpdated} onDeleted={onDeleted} />
      )}
    </div>
  );
}
