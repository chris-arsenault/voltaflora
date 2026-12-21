import { queryClient } from "../catalog/queryClient";
import { useCallback, type MouseEvent } from "react";
import { catalogDocument } from "../catalog/client";
import { buildUseInVoltafloraUrl } from "../catalog/config";
import type { CatalogItemSummary, CatalogTag, PartSummary } from "../catalog/types";
import { formatBytes, formatPartPlace, kindSingularLabel } from "./format";
import { ModuleCapabilityBadges } from "./SeedbankCapabilityFacets";
import { PlayIcon, StopIcon } from "./SeedbankIcons";
import { OriginalLink } from "./SeedbankVariations";
import { UseStudioLink } from "./UseStudioLink";
import type { MarketAudioController } from "./useSeedbankAudio";

export interface PartRowProps {
  item: CatalogItemSummary;
  part: PartSummary;
  audio: MarketAudioController;
  onOpenDetail: (slug: string) => void;
}

export function PartRow({ item, part, audio, onOpenDetail }: PartRowProps) {
  const { slug, updatedAt: version } = item;
  const place = formatPartPlace(part.part);
  const key = `part:${slug}:${part.part}`;
  const isPlaying = audio.playingKey === key;
  const isLoading = audio.loadingKey === key;
  const useUrl = buildUseInVoltafloraUrl(slug, { part: part.part, targetKind: part.kind });

  const handlePlay = useCallback(() => {
    const load = () => queryClient.fetchQuery(catalogDocument(slug, { part: part.part, version }));
    audio.toggle(key, part.name, load, "", {
      kindLabel: kindSingularLabel(part.kind),
      useHref: useUrl,
    });
  }, [audio, key, part.kind, part.name, part.part, slug, useUrl, version]);

  const handleOpenLinked = useCallback(() => {
    if (part.linkedItemSlug) onOpenDetail(part.linkedItemSlug);
  }, [onOpenDetail, part.linkedItemSlug]);

  return (
    <div className={`mkSubRow depth-${part.depth}`} data-part={part.part}>
      <div className="mkSubInfo">
        <button
          type="button"
          className={`mkPlayBtn ${isPlaying ? "playing" : ""} ${isLoading ? "loading" : ""}`}
          aria-label={isPlaying ? `Stop ${part.name}` : `Preview ${part.name}`}
          onClick={handlePlay}
        >
          {isPlaying ? <StopIcon /> : <PlayIcon />}
        </button>
        <div className="mkSubTitleBlock">
          <div className="mkSubTitleRow">
            <strong>{part.name}</strong>
            {place !== part.name && <small>{place}</small>}
            <span className={`mkKindBadge kind-${part.kind}`}>{kindSingularLabel(part.kind)}</span>
          </div>
          {part.modules.length > 0 && (
            <div className="mkSubModules">
              {part.modules.slice(0, 5).map((m) => (
                <span key={m.slug} className="mkStatPill">
                  {m.name}
                </span>
              ))}
            </div>
          )}
        </div>
        {part.linkedItemSlug && (
          <button type="button" className="mkChip mkLinkedChip" onClick={handleOpenLinked}>
            In Seedbank: {part.linkedItemTitle}
          </button>
        )}
        {part.original && <OriginalLink original={part.original} onOpenDetail={onOpenDetail} />}
      </div>
      <div className="mkDetailActions">
        <UseStudioLink
          slug={slug}
          part={part.part}
          targetKind={part.kind}
          className="mkBtn mkBtnSm mkBtnPrimary"
        >
          Use {kindSingularLabel(part.kind)} in Voltaflora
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
        <span className="mkSpecLabel">Size</span>
        <strong>{formatBytes(item.textSize)}</strong>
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
  tagLabels,
  onFilterTag,
}: {
  tags: string[];
  tagLabels?: CatalogTag[];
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
        const meta = tagLabels?.find((t) => t.slug === slug);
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

export function MarketDetailSkeleton() {
  return (
    <div className="mkDetail" aria-hidden="true">
      <div className="mkSkelBtn wide" />
      <div className="mkDetailHero">
        <div className="mkSkelMedia hero" />
        <div className="mkDetailInfoCol">
          <div className="mkSkelLine w55" />
          <div className="mkSkelLine w95 tall" />
          <div className="mkSkelLine w70" />
        </div>
      </div>
    </div>
  );
}
