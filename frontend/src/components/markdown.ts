function escapeHtml(raw: string): string {
  return raw
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function formatInline(escaped: string): string {
  const codeSlots: string[] = [];
  const tokenized = escaped.replace(/`([^`]+)`/g, (_m, code: string) => {
    const idx = codeSlots.push(`<code>${code}</code>`) - 1;
    return `@@VF_CODE_${idx}@@`;
  });
  const styled = tokenized
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(/__([^_]+)__/g, "<strong>$1</strong>")
    .replace(/\*([^*]+)\*/g, "<em>$1</em>")
    .replace(/~~([^~]+)~~/g, "<del>$1</del>");
  return styled.replace(/@@VF_CODE_(\d+)@@/g, (_m, idx: string) => codeSlots[Number(idx)] ?? "");
}

function parseTableCells(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/, "").replace(/\|$/, "");
  return trimmed.split("|").map((c) => formatInline(c.trim()));
}

function isTableDivider(line: string): boolean {
  const trimmed = line.trim().replace(/^\|/, "").replace(/\|$/, "");
  if (!trimmed.includes("|")) return false;
  return trimmed.split("|").every((cell) => /^:?-{2,}:?$/.test(cell.trim()));
}

function renderTableRow(headLen: number, row: string[]): string {
  const cells: string[] = [];
  for (let idx = 0; idx < headLen; idx++) {
    cells.push(`<td>${row[idx] ?? ""}</td>`);
  }
  return `<tr>${cells.join("")}</tr>`;
}

function renderTable(lines: string[], start: number): { html: string; next: number } {
  const head = parseTableCells(lines[start]);
  const rows: string[][] = [];
  let i = start + 2;
  while (i < lines.length && lines[i].includes("|") && lines[i].trim() !== "") {
    rows.push(parseTableCells(lines[i]));
    i++;
  }
  const th = head.map((c) => `<th>${c}</th>`).join("");
  const trs = rows.map((r) => renderTableRow(head.length, r)).join("");
  return {
    html: `<table><thead><tr>${th}</tr></thead><tbody>${trs}</tbody></table>`,
    next: i,
  };
}

function isBulletLine(line: string): boolean {
  return /^[-*+]\s+/.test(line.trimStart());
}

function isOrderedLine(line: string): boolean {
  return /^\d+\.\s+/.test(line.trimStart());
}

function stripListMarker(line: string, ordered: boolean): string {
  const trimmed = line.trimStart();
  return ordered ? trimmed.replace(/^\d+\.\s+/, "") : trimmed.slice(2).trimStart();
}

function renderList(
  lines: string[],
  start: number,
  ordered: boolean
): { html: string; next: number } {
  const items: string[] = [];
  let i = start;
  while (i < lines.length && (ordered ? isOrderedLine(lines[i]) : isBulletLine(lines[i]))) {
    items.push(`<li>${formatInline(stripListMarker(lines[i], ordered))}</li>`);
    i++;
  }
  const tag = ordered ? "ol" : "ul";
  return { html: `<${tag}>${items.join("")}</${tag}>`, next: i };
}

function renderCodeFence(lines: string[], start: number): { html: string; next: number } {
  const body: string[] = [];
  let i = start + 1;
  while (i < lines.length && !lines[i].trimStart().startsWith("```")) {
    body.push(lines[i]);
    i++;
  }
  return {
    html: `<pre><code>${body.join("\n")}</code></pre>`,
    next: i < lines.length ? i + 1 : i,
  };
}

function renderHeadingOrRule(trimmed: string): string | null {
  if (/^(?:-{3,}|\*{3,}|_{3,})$/.test(trimmed)) return "<hr>";
  const heading = /^(#{1,4})\s+(\S.*)$/.exec(trimmed);
  if (!heading) return null;
  const level = heading[1].length;
  return `<h${level}>${formatInline(heading[2])}</h${level}>`;
}

function renderQuote(lines: string[], start: number): { html: string; next: number } {
  const quoteLines: string[] = [];
  let i = start;
  while (i < lines.length && lines[i].trim().startsWith("&gt;")) {
    quoteLines.push(formatInline(lines[i].trim().replace(/^&gt;\s?/, "")));
    i++;
  }
  return { html: `<blockquote>${quoteLines.join("<br>")}</blockquote>`, next: i };
}

function isBlockBoundary(line: string): boolean {
  const t = line.trim();
  return (
    t === "" ||
    t.startsWith("```") ||
    t.startsWith("#") ||
    t.startsWith("&gt;") ||
    isBulletLine(line) ||
    isOrderedLine(line)
  );
}

function renderParagraph(lines: string[], start: number): { html: string; next: number } {
  const para: string[] = [];
  let i = start;
  while (i < lines.length && !isBlockBoundary(lines[i])) {
    para.push(formatInline(lines[i].trim()));
    i++;
  }
  return { html: `<p>${para.join("<br>")}</p>`, next: i };
}

function nextMarkdownBlock(lines: string[], i: number): { html: string; next: number } {
  const line = lines[i];
  const trimmed = line.trim();
  if (trimmed.startsWith("```")) return renderCodeFence(lines, i);
  const single = renderHeadingOrRule(trimmed);
  if (single) return { html: single, next: i + 1 };
  if (trimmed.startsWith("&gt;")) return renderQuote(lines, i);
  if (line.includes("|") && i + 1 < lines.length && isTableDivider(lines[i + 1])) {
    return renderTable(lines, i);
  }
  if (isBulletLine(line)) return renderList(lines, i, false);
  if (isOrderedLine(line)) return renderList(lines, i, true);
  return renderParagraph(lines, i);
}

export function renderMarkdown(raw: string): string {
  const text = typeof raw === "string" ? raw : "";
  if (!text.trim()) return '<p class="mdPlaceholder">Click Edit to add patch notes…</p>';
  const lines = escapeHtml(text.replaceAll("\r\n", "\n")).split("\n");
  const blocks: string[] = [];
  let i = 0;
  while (i < lines.length) {
    if (!lines[i].trim()) {
      i++;
      continue;
    }
    const res = nextMarkdownBlock(lines, i);
    blocks.push(res.html);
    i = res.next;
  }
  return blocks.join("");
}
