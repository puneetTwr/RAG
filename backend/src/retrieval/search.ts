import { config } from "../config.js";
import type { DB } from "../db/index.js";
import { dot, embedQuery, fromBlob } from "./embed.js";

export interface Passage {
  chunkId: number;
  documentId: string;
  documentName: string;
  version: number;
  pageStart: number | null;
  pageEnd: number | null;
  text: string;
  /** Cosine similarity to the query (0..1-ish). */
  similarity: number;
  /** Rank in keyword search, if it matched. */
  keywordRank: number | null;
}

export interface SearchResult {
  passages: Passage[];
  bestSimilarity: number;
  keywordHits: number;
}

/**
 * The single place that decides which chunks a user may see. Every branch
 * filters by user_id AND restricts to the current version of ready documents.
 */
const VISIBLE_CHUNKS = `
  FROM chunks c
  JOIN documents d ON d.id = c.document_id AND d.version = c.version AND d.status = 'ready'
  WHERE c.user_id = ? AND d.user_id = ?`;

function docFilter(documentIds: string[] | undefined): { sql: string; params: string[] } {
  if (!documentIds || documentIds.length === 0) return { sql: "", params: [] };
  return { sql: ` AND c.document_id IN (${documentIds.map(() => "?").join(",")})`, params: documentIds };
}

const STOPWORDS = new Set(
  "a an and are as at be but by can do does for from had has have how i if in is it its me my of on or our so that the their them then there these they this to was we were what when where which who why will with you your".split(
    " ",
  ),
);

/** Turn free text into a safe FTS5 query: quoted terms OR-ed together. */
export function toFtsQuery(text: string): string | null {
  const terms = (text.toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}'._-]*/gu) ?? [])
    .map((t) => t.replace(/[._'-]+$/, ""))
    .filter((t) => t.length > 1 && !STOPWORDS.has(t));
  const unique = [...new Set(terms)].slice(0, 24);
  if (unique.length === 0) return null;
  return unique.map((t) => `"${t.replace(/"/g, '""')}"`).join(" OR ");
}

export async function searchPassages(
  db: DB,
  userId: string,
  query: string,
  opts: { documentIds?: string[]; topK?: number } = {},
): Promise<SearchResult> {
  const topK = opts.topK ?? config.retrieval.topK;
  const n = config.retrieval.candidates;
  const filter = docFilter(opts.documentIds);

  // --- Vector search (brute force over this user's chunks; fine at per-user scale).
  const qv = await embedQuery(query);
  const rows = db
    .prepare(`SELECT c.rowid AS id, c.embedding AS embedding ${VISIBLE_CHUNKS}${filter.sql}`)
    .all(userId, userId, ...filter.params) as { id: number; embedding: Uint8Array }[];
  const scored = rows.map((r) => ({ id: r.id, sim: dot(qv, fromBlob(r.embedding)) }));
  scored.sort((a, b) => b.sim - a.sim);
  const vectorTop = scored.slice(0, n);
  const simById = new Map(scored.map((s) => [s.id, s.sim]));

  // --- Keyword search (BM25). Catches exact names, numbers, codes and table cells
  // that embeddings tend to blur.
  let keywordTop: { id: number }[] = [];
  const fts = toFtsQuery(query);
  if (fts) {
    keywordTop = db
      .prepare(
        `SELECT c.rowid AS id ${VISIBLE_CHUNKS.replace("FROM chunks c", "FROM chunks_fts JOIN chunks c ON c.rowid = chunks_fts.rowid")}
         ${filter.sql} AND chunks_fts MATCH ? ORDER BY bm25(chunks_fts) LIMIT ?`,
      )
      .all(userId, userId, ...filter.params, fts, n) as { id: number }[];
  }

  // --- Reciprocal rank fusion.
  const K = 60;
  const fused = new Map<number, number>();
  vectorTop.forEach((r, i) => fused.set(r.id, (fused.get(r.id) ?? 0) + 1 / (K + i + 1)));
  const kwRank = new Map<number, number>();
  keywordTop.forEach((r, i) => {
    kwRank.set(r.id, i + 1);
    fused.set(r.id, (fused.get(r.id) ?? 0) + 1 / (K + i + 1));
  });
  const ranked = [...fused.entries()].sort((a, b) => b[1] - a[1]).slice(0, topK);

  const passages: Passage[] = [];
  if (ranked.length > 0) {
    const ids = ranked.map(([id]) => id);
    const details = db
      .prepare(
        `SELECT c.rowid AS id, c.document_id, d.name, c.version, c.page_start, c.page_end, c.text
         ${VISIBLE_CHUNKS} AND c.rowid IN (${ids.map(() => "?").join(",")})`,
      )
      .all(userId, userId, ...ids) as {
      id: number;
      document_id: string;
      name: string;
      version: number;
      page_start: number | null;
      page_end: number | null;
      text: string;
    }[];
    const byId = new Map(details.map((d) => [d.id, d]));
    for (const [id] of ranked) {
      const d = byId.get(id);
      if (!d) continue;
      passages.push({
        chunkId: id,
        documentId: d.document_id,
        documentName: d.name,
        version: d.version,
        pageStart: d.page_start,
        pageEnd: d.page_end,
        text: d.text,
        similarity: simById.get(id) ?? 0,
        keywordRank: kwRank.get(id) ?? null,
      });
    }
  }

  return {
    passages,
    bestSimilarity: vectorTop[0]?.sim ?? 0,
    keywordHits: keywordTop.length,
  };
}

/** Nothing remotely relevant: skip the model call and say so. */
export function nothingRelevant(r: SearchResult): boolean {
  return r.passages.length === 0 || (r.bestSimilarity < config.retrieval.minSimilarity && r.keywordHits === 0);
}
