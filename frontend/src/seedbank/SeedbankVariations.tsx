import { queryClient } from "../catalog/queryClient";
import { useCallback } from "react";
import { catalogDocument } from "../catalog/client";
import { buildUseInVoltafloraUrl } from "../catalog/config";
import type {
  CatalogItemDetail,
  CatalogItemSummary,
  ItemLink,
  VariationSummary,
} from "../catalog/types";
import { formatChanges } from "./format";
import { PlayIcon, StopIcon } from "./SeedbankIcons";
import { UnlistedPill } from "./UnlistedPill";
import { UseStudioLink } from "./UseStudioLink";
import type { MarketAudioController } from "./useSeedbankAudio";

type OpenDetail = (slug: string) => void;

/** Links a variation back to the patch it was made from. */
export function OriginalLink({
  original,
  onOpenDetail,
}: {
  original: ItemLink;
  onOpenDetail: OpenDetail;
}) {
  const { slug, title } = original;
  const handleOpen = useCallback(() => onOpenDetail(slug), [onOpenDetail, slug]);
  return (
    <button type="button" className="mkChip mkLinkedChip" onClick={handleOpen}>
      Variation of {title}
    </button>
  );
}

/** Says that a card stands for several versions, or which patch it varies. */
export function VariationBadge({ item }: { item: CatalogItemSummary }) {
  if (item.original) return <span className="mkCatInline">Variation of {item.original.title}</span>;
  if (item.variationCount === 0) return null;
  return (
    <span className="mkVariationPill">
      {item.variationCount} {item.variationCount === 1 ? "variation" : "variations"}
    </span>
  );
}

function VariationRow({
  variation,
  audio,
  onOpenDetail,
}: {
  variation: VariationSummary;
  audio: MarketAudioController;
  onOpenDetail: OpenDetail;
}) {
  const { slug, title } = variation;
  const key = `item:${slug}`;
  const isPlaying = audio.playingKey === key;
  const author = variation.isOfficial ? "Voltaflora" : `@${variation.authorHandle}`;
  const handleOpen = useCallback(() => onOpenDetail(slug), [onOpenDetail, slug]);
  const handlePlay = useCallback(() => {
    audio.toggle(key, title, () => queryClient.fetchQuery(catalogDocument(slug, { title })), "", {
      kindLabel: "Patch",
      authorLabel: author,
      slug,
      useHref: buildUseInVoltafloraUrl(slug),
    });
  }, [audio, author, key, slug, title]);

  return (
    <div className="mkSubRow mkVariationRow" data-slug={slug}>
      <div className="mkSubInfo">
        <button
          type="button"
          className={`mkPlayBtn ${isPlaying ? "playing" : ""} ${audio.loadingKey === key ? "loading" : ""}`}
          aria-label={isPlaying ? `Stop ${title}` : `Preview ${title}`}
          onClick={handlePlay}
        >
          {isPlaying ? <StopIcon /> : <PlayIcon />}
        </button>
        <div className="mkSubTitleBlock">
          <div className="mkSubTitleRow">
            <button type="button" className="mkTitleLink" onClick={handleOpen}>
              {title}
            </button>
            <span className="mkAuthorBadge">{author}</span>
            <UnlistedPill visibility={variation.visibility} />
          </div>
          <span className="mkChanges">{formatChanges(variation.changes)}</span>
        </div>
      </div>
      <div className="mkDetailActions">
        <UseStudioLink slug={slug} targetKind="patch" className="mkBtn mkBtnSm mkBtnPrimary">
          Use Patch in Voltaflora
        </UseStudioLink>
      </div>
    </div>
  );
}

/** The other versions of a patch, or how this one differs from its original. */
export function DetailVariations({
  detail,
  audio,
  onOpenDetail,
}: {
  detail: CatalogItemDetail;
  audio: MarketAudioController;
  onOpenDetail: OpenDetail;
}) {
  const { item, variations, changes } = detail;
  if (item.original) {
    return (
      <section className="mkDetailSection">
        <h2>What’s different</h2>
        <OriginalLink original={item.original} onOpenDetail={onOpenDetail} />
        <ul className="mkChangeList">
          {(changes.length > 0 ? changes : [formatChanges([])]).map((change) => (
            <li key={change}>{change}</li>
          ))}
        </ul>
      </section>
    );
  }
  if (variations.length === 0) return null;
  return (
    <section className="mkDetailSection">
      <h2>Variations ({variations.length})</h2>
      <div className="mkSubList">
        {variations.map((v) => (
          <VariationRow key={v.slug} variation={v} audio={audio} onOpenDetail={onOpenDetail} />
        ))}
      </div>
    </section>
  );
}
