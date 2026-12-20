import { useCallback, type MouseEvent } from "react";
import { fetchSubComponentDocument } from "../catalog/client";
import { buildUseInVoltafloraUrl } from "../catalog/config";
import type { CatalogItemSummary, CatalogTag, SubComponentSummary } from "../catalog/types";
import { formatBytes, formatSubComponentRole, kindSingularLabel } from "./format";
import { ModuleCapabilityBadges } from "./SeedbankCapabilityFacets";
import { PlayIcon, StopIcon } from "./SeedbankIcons";
import { UseStudioLink } from "./UseStudioLink";
import type { MarketAudioController } from "./useSeedbankAudio";

export interface SubComponentRowProps {
  parentSlug: string;
  sub: SubComponentSummary;
  audio: MarketAudioController;
  onOpenDetail: (slug: string) => void;
}

export function SubComponentRow({ parentSlug, sub, audio, onOpenDetail }: SubComponentRowProps) {
  const roleTitle = formatSubComponentRole(sub);
  const key = `sub:${sub.sha256}:${sub.role}:${sub.slot}`;
  const isPlaying = audio.playingKey === key;
  const isLoading = audio.loadingKey === key;
  const useUrl = buildUseInVoltafloraUrl(parentSlug, {
    componentSha256: sub.sha256,
    targetKind: sub.kind,
  });

  const handlePlay = useCallback(() => {
    audio.toggle(key, roleTitle, () => fetchSubComponentDocument(sub.sha256, roleTitle), "", {
      kindLabel: kindSingularLabel(sub.kind),
      useHref: useUrl,
    });
  }, [audio, key, roleTitle, sub.kind, sub.sha256, useUrl]);

  const handleOpenLinked = useCallback(() => {
    if (sub.linkedItemSlug) onOpenDetail(sub.linkedItemSlug);
  }, [onOpenDetail, sub.linkedItemSlug]);

  return (
    <div className={`mkSubRow depth-${sub.depth}`} data-component-sha={sub.sha256}>
      <div className="mkSubInfo">
        <button
          type="button"
          className={`mkPlayBtn ${isPlaying ? "playing" : ""} ${isLoading ? "loading" : ""}`}
          aria-label={isPlaying ? `Stop ${roleTitle}` : `Preview ${roleTitle}`}
          onClick={handlePlay}
        >
          {isPlaying ? <StopIcon /> : <PlayIcon />}
        </button>
        <div className="mkSubTitleBlock">
          <div className="mkSubTitleRow">
            <strong>{roleTitle}</strong>
            <span className={`mkKindBadge kind-${sub.kind}`}>{kindSingularLabel(sub.kind)}</span>
            <span className="mkAuthorText">{formatBytes(sub.packedSize)} gzip</span>
          </div>
          {sub.modules.length > 0 && (
            <div className="mkSubModules">
              {sub.modules.slice(0, 5).map((m) => (
                <span key={m.slug} className="mkStatPill">
                  {m.name}
                </span>
              ))}
            </div>
          )}
        </div>
        {sub.linkedItemSlug && (
          <button type="button" className="mkChip mkLinkedChip" onClick={handleOpenLinked}>
            Catalog: {sub.linkedItemTitle} ↗
          </button>
        )}
      </div>
      <div className="mkDetailActions">
        <UseStudioLink
          slug={parentSlug}
          componentSha256={sub.sha256}
          targetKind={sub.kind}
          className="mkBtn mkBtnSm mkBtnPrimary"
        >
          Use {kindSingularLabel(sub.kind)} in Voltaflora
        </UseStudioLink>
      </div>
    </div>
  );
}

function buildTimingSpec(item: CatalogItemSummary): { label: string; value: string } {
  if (item.bpm > 0 && item.bars > 0) {
    return {
      label: "Tempo & Meter",
      value: `${Math.round(item.bpm)} BPM · ${item.bars} bar (${item.meter[0]}/${item.meter[1]})`,
    };
  }
  if (item.bpm > 0) return { label: "Tempo", value: `${Math.round(item.bpm)} BPM` };
  if (item.padCount > 0) return { label: "Drum Pads", value: `${item.padCount} pads` };
  return {
    label: "Polyphony",
    value: item.voiceCount > 1 ? `${item.voiceCount} voices` : "Monophonic / Stereo",
  };
}

export function DetailSpecMatrix({ item }: { item: CatalogItemSummary }) {
  const timing = buildTimingSpec(item);
  return (
    <div className="mkSpecGrid">
      <div className="mkSpecTile">
        <span className="mkSpecLabel">Format</span>
        <strong>{kindSingularLabel(item.kind)}</strong>
      </div>
      <div className="mkSpecTile">
        <span className="mkSpecLabel">Signal Topology</span>
        <strong>
          {item.moduleCount} {item.moduleCount === 1 ? "module" : "modules"} · {item.wireCount}{" "}
          {item.wireCount === 1 ? "cable" : "cables"}
        </strong>
      </div>
      <div className="mkSpecTile">
        <span className="mkSpecLabel">{timing.label}</span>
        <strong>{timing.value}</strong>
      </div>
      <div className="mkSpecTile">
        <span className="mkSpecLabel">Compressed Size</span>
        <strong>
          {formatBytes(item.packedSize)} <small>/ {formatBytes(item.rawSize)} raw</small>
        </strong>
      </div>
    </div>
  );
}

export function DetailCategoryBadge({
  category,
  onClick,
}: {
  category: string;
  onClick?: () => void;
}) {
  if (onClick) {
    return (
      <button type="button" className="mkStatPill mkStatPillBtn" onClick={onClick}>
        {category}
      </button>
    );
  }
  return <span className="mkStatPill">{category}</span>;
}

export function DetailTagList({
  tags,
  tagMap,
  onFilterTag,
}: {
  tags: string[];
  tagMap?: Map<string, CatalogTag>;
  onFilterTag?: (slug: string) => void;
}) {
  const handleTagClick = useCallback(
    (e: MouseEvent<HTMLButtonElement>) => {
      const slug = e.currentTarget.dataset.tag;
      if (slug && onFilterTag) onFilterTag(slug);
    },
    [onFilterTag]
  );
  if (tags.length === 0) return null;

  return (
    <div className="mkStatsRow">
      {tags.map((slug) => {
        const meta = tagMap?.get(slug);
        const label = meta?.label ?? slug;
        const tip = meta?.description
          ? `${meta.group}: ${meta.description}`
          : `Filter by #${label}`;
        return onFilterTag ? (
          <button
            key={slug}
            type="button"
            className="mkTagBadge mkTagBadgeBtn"
            data-tag={slug}
            title={tip}
            onClick={handleTagClick}
          >
            #{label}
          </button>
        ) : (
          <span key={slug} className="mkTagBadge" title={tip}>
            #{label}
          </span>
        );
      })}
    </div>
  );
}

export function DetailModulesSection({
  item,
  onFilterModule,
  onFilterModuleCategory,
}: {
  item: CatalogItemSummary;
  onFilterModule: (slug: string) => void;
  onFilterModuleCategory?: (category: string) => void;
}) {
  const handleModClick = useCallback(
    (e: MouseEvent<HTMLButtonElement>) => {
      const slug = e.currentTarget.dataset.mod;
      if (slug) onFilterModule(slug);
    },
    [onFilterModule]
  );
  const handleCatClick = useCallback(
    (e: MouseEvent<HTMLButtonElement>) => {
      e.stopPropagation();
      const cat = e.currentTarget.dataset.modcat;
      if (cat && onFilterModuleCategory) onFilterModuleCategory(cat);
    },
    [onFilterModuleCategory]
  );
  if (item.modules.length === 0 && item.sampleBanks.length === 0) return null;

  return (
    <section className="mkDetailSection">
      <h2>Modules &amp; Sound Sources ({item.modules.length})</h2>
      <div className="mkModuleGrid">
        {item.modules.map((m) => (
          <div key={m.slug} className="mkModuleCard mkChip">
            <button
              type="button"
              className="mkModuleCardTrigger"
              data-mod={m.slug}
              title={`Filter catalog by ${m.name}`}
              onClick={handleModClick}
            >
              <div className="mkModuleCardHead">
                <strong>{m.name}</strong>
                <ModuleCapabilityBadges capabilities={m.capabilities} compact />
              </div>
            </button>
            {onFilterModuleCategory ? (
              <button
                type="button"
                className="mkModuleCardCatLink"
                data-modcat={m.family}
                title={`Filter catalog by module type: ${m.family}`}
                onClick={handleCatClick}
              >
                {m.family}
              </button>
            ) : (
              <small>{m.family}</small>
            )}
          </div>
        ))}
        {item.sampleBanks.map((b) => (
          <div key={b.slug} className="mkModuleCard static">
            <strong>{b.name}</strong>
            <small>Sample Bank · {b.group}</small>
          </div>
        ))}
      </div>
    </section>
  );
}
