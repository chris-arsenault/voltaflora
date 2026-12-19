export const FAVICON_VERSION = "2";
const STORAGE_KEY = "voltaflora-favicon-rev";

interface FaviconLinkSpec {
  rel: string;
  href: string;
  type?: string;
  sizes?: string;
}

const FAVICON_LINKS: readonly FaviconLinkSpec[] = [
  { rel: "icon", type: "image/svg+xml", sizes: "any", href: `/favicon.svg?v=${FAVICON_VERSION}` },
  {
    rel: "icon",
    type: "image/png",
    sizes: "32x32",
    href: `/favicon-32x32.png?v=${FAVICON_VERSION}`,
  },
  {
    rel: "icon",
    type: "image/png",
    sizes: "16x16",
    href: `/favicon-16x16.png?v=${FAVICON_VERSION}`,
  },
  { rel: "icon", sizes: "48x48", href: `/favicon.ico?v=${FAVICON_VERSION}` },
  { rel: "apple-touch-icon", href: `/apple-touch-icon.png?v=${FAVICON_VERSION}` },
];

const UNVERSIONED_ICON_PATHS = [
  "/favicon.svg",
  "/favicon-32x32.png",
  "/favicon-16x16.png",
  "/favicon.ico",
  "/apple-touch-icon.png",
] as const;

function readStoredRevision(): string | null {
  try {
    return window.localStorage.getItem(STORAGE_KEY);
  } catch {
    return null;
  }
}

function writeStoredRevision(): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, FAVICON_VERSION);
  } catch {
    // Private browsing or disabled storage; link replacement still updates the tab icon.
  }
}

function createFaviconLink(doc: Document, spec: FaviconLinkSpec): HTMLLinkElement {
  const link = doc.createElement("link");
  link.rel = spec.rel;
  if (spec.type) link.type = spec.type;
  if (spec.sizes) link.setAttribute("sizes", spec.sizes);
  link.href = spec.href;
  return link;
}

function syncHeadLinks(doc: Document): void {
  const head = doc.head;
  if (!head) return;

  const existing = [
    ...head.querySelectorAll<HTMLLinkElement>(
      'link[rel="icon"], link[rel="shortcut icon"], link[rel="apple-touch-icon"]'
    ),
  ];
  const current =
    existing.length === FAVICON_LINKS.length &&
    FAVICON_LINKS.every((spec, index) => existing[index]?.getAttribute("href") === spec.href);
  if (current) return;

  for (const node of existing) node.remove();
  for (const spec of FAVICON_LINKS) head.appendChild(createFaviconLink(doc, spec));
}

function evictImmutableIconCache(): void {
  if (typeof window === "undefined" || typeof fetch !== "function") return;
  if (readStoredRevision() === FAVICON_VERSION) return;

  void Promise.allSettled(
    UNVERSIONED_ICON_PATHS.map((path) => fetch(path, { cache: "reload" }))
  ).then((results) => {
    if (results.some((r) => r.status === "fulfilled" && r.value.ok)) writeStoredRevision();
  });
}

/**
 * Replace unversioned icon links emitted by the shared OG HTML shell with versioned URLs,
 * and evict any prior 1-year `Cache-Control: immutable` browser disk-cache entries once.
 */
export function syncFavicons(doc: Document = document): void {
  syncHeadLinks(doc);
  evictImmutableIconCache();
}
