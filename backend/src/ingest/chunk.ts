import type { PageText } from "./parse.js";

export interface Chunk {
  ordinal: number;
  pageStart: number | null;
  pageEnd: number | null;
  text: string;
}

export interface ChunkOptions {
  targetChars: number;
  maxChars: number;
  overlapChars: number;
}

interface Line {
  text: string;
  page: number | null;
  /** Blank line before this one: a natural place to cut. */
  breakBefore: boolean;
  /** Header row of the table this line belongs to, if it's a table row. */
  tableHeader?: string;
}

const isTableRow = (s: string) => s.includes(" | ");

/**
 * Split pages into overlapping chunks along line boundaries.
 *
 * - Prefers to cut at paragraph breaks once a chunk reaches targetChars,
 *   never exceeds maxChars (over-long lines are split at sentence boundaries).
 * - Never cuts a table row in half, and when a chunk starts in the middle of a
 *   table it repeats that table's header row, so "4.2" in a continuation chunk
 *   still says which column it belongs to.
 * - Tracks page ranges so every citation can say "p. 12-13".
 */
export function chunkPages(pages: PageText[], opts: ChunkOptions): Chunk[] {
  const lines = toLines(pages, opts.maxChars);
  const chunks: Chunk[] = [];
  let current: Line[] = [];
  let size = 0;

  const flush = () => {
    const body = current.filter((l) => l.text.trim());
    if (body.length === 0) return;
    const first = body[0]!;
    let text = body.map((l) => l.text).join("\n");
    if (first.tableHeader && first.text !== first.tableHeader && !body.some((l) => l.text === first.tableHeader)) {
      text = `${first.tableHeader}\n${text}`;
    }
    const pagesIn = body.map((l) => l.page).filter((p): p is number => p !== null);
    chunks.push({
      ordinal: chunks.length,
      pageStart: pagesIn.length ? Math.min(...pagesIn) : null,
      pageEnd: pagesIn.length ? Math.max(...pagesIn) : null,
      text,
    });
  };

  for (const line of lines) {
    const len = line.text.length + 1;
    const atGoodBreak = line.breakBefore || (line.page !== current[current.length - 1]?.page);
    const overTarget = size >= opts.targetChars && atGoodBreak;
    const overMax = size + len > opts.maxChars;
    if (current.length > 0 && (overTarget || overMax)) {
      flush();
      // Start the next chunk with the tail of this one, so a fact that spans the
      // cut is still retrievable from at least one chunk.
      const tail: Line[] = [];
      let tailSize = 0;
      for (let i = current.length - 1; i >= 0; i--) {
        const l = current[i]!;
        if (tailSize + l.text.length + 1 > opts.overlapChars) break;
        tail.unshift(l);
        tailSize += l.text.length + 1;
      }
      // Don't let the overlap alone push the next chunk past maxChars.
      current = tailSize + len <= opts.maxChars ? tail : [];
      size = current === tail ? tailSize : 0;
    }
    current.push(line);
    size += len;
  }
  flush();
  return chunks;
}

function toLines(pages: PageText[], maxChars: number): Line[] {
  const out: Line[] = [];
  for (const page of pages) {
    let pendingBreak = true;
    let tableHeader: string | undefined;
    let prevWasTable = false;
    for (const raw of page.text.split("\n")) {
      const text = raw.trimEnd();
      if (!text.trim()) {
        pendingBreak = true;
        continue;
      }
      const table = isTableRow(text);
      if (table && !prevWasTable) tableHeader = text;
      if (!table) tableHeader = undefined;
      prevWasTable = table;
      for (const piece of splitLong(text, maxChars)) {
        out.push({ text: piece, page: page.page, breakBefore: pendingBreak, tableHeader: table ? tableHeader : undefined });
        pendingBreak = false;
      }
    }
  }
  return out;
}

/** Split a single over-long line at sentence boundaries, then hard-wrap as a last resort. */
function splitLong(text: string, maxChars: number): string[] {
  const limit = Math.floor(maxChars * 0.8);
  if (text.length <= limit) return [text];
  const sentences = text.match(/[^.!?]+(?:[.!?]+["')\]]*\s*|$)/g) ?? [text];
  const pieces: string[] = [];
  let buf = "";
  for (const s of sentences) {
    if (buf && buf.length + s.length > limit) {
      pieces.push(buf.trim());
      buf = "";
    }
    if (s.length > limit) {
      for (let i = 0; i < s.length; i += limit) pieces.push(s.slice(i, i + limit).trim());
    } else buf += s;
  }
  if (buf.trim()) pieces.push(buf.trim());
  return pieces.filter(Boolean);
}
