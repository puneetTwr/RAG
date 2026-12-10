import crypto from "node:crypto";
import { tx, type DB } from "./index.js";

export type DocStatus = "processing" | "ready" | "failed";

export interface DocumentRow {
  id: string;
  user_id: string;
  name: string;
  name_key: string;
  version: number;
  status: DocStatus;
  error: string | null;
  mime: string;
  size_bytes: number;
  page_count: number | null;
  chunk_count: number;
  summary: string | null;
  created_at: number;
  updated_at: number;
}

export const nameKey = (name: string) => name.trim().toLowerCase();

export function listDocuments(db: DB, userId: string): DocumentRow[] {
  return db
    .prepare("SELECT * FROM documents WHERE user_id = ? ORDER BY updated_at DESC")
    .all(userId) as unknown as DocumentRow[];
}

export function countDocuments(db: DB, userId: string): number {
  const row = db.prepare("SELECT COUNT(*) AS n FROM documents WHERE user_id = ?").get(userId) as { n: number };
  return row.n;
}

/** Ownership-checked lookup. Returns undefined for other users' documents. */
export function getDocument(db: DB, userId: string, id: string): DocumentRow | undefined {
  return db.prepare("SELECT * FROM documents WHERE id = ? AND user_id = ?").get(id, userId) as
    | DocumentRow
    | undefined;
}

export function findByName(db: DB, userId: string, name: string): DocumentRow | undefined {
  return db.prepare("SELECT * FROM documents WHERE user_id = ? AND name_key = ?").get(userId, nameKey(name)) as
    | DocumentRow
    | undefined;
}

export function createDocument(
  db: DB,
  userId: string,
  meta: { name: string; mime: string; sizeBytes: number },
): DocumentRow {
  const now = Date.now();
  const id = crypto.randomUUID();
  db.prepare(
    `INSERT INTO documents (id, user_id, name, name_key, version, status, mime, size_bytes, created_at, updated_at)
     VALUES (?, ?, ?, ?, 1, 'processing', ?, ?, ?, ?)`,
  ).run(id, userId, meta.name, nameKey(meta.name), meta.mime, meta.sizeBytes, now, now);
  return getDocument(db, userId, id)!;
}

/**
 * Start a new version. Bumping documents.version immediately takes the old
 * version's chunks out of retrieval (they no longer match), so no answer can
 * come from the old file once the user has uploaded a newer one.
 */
export function beginNewVersion(
  db: DB,
  userId: string,
  id: string,
  meta: { name: string; mime: string; sizeBytes: number },
): DocumentRow {
  const now = Date.now();
  db.prepare(
    `UPDATE documents SET version = version + 1, status = 'processing', error = NULL,
       name = ?, name_key = ?, mime = ?, size_bytes = ?, summary = NULL, updated_at = ?
     WHERE id = ? AND user_id = ?`,
  ).run(meta.name, nameKey(meta.name), meta.mime, meta.sizeBytes, now, id, userId);
  return getDocument(db, userId, id)!;
}

export interface NewChunk {
  ordinal: number;
  pageStart: number | null;
  pageEnd: number | null;
  text: string;
  embedding: Uint8Array;
}

/**
 * Atomically: insert the new version's chunks, delete every older version's
 * chunks (and their keyword-index rows, via trigger), and mark the document ready.
 * Returns false if the document was deleted or re-versioned while we worked.
 */
export function completeVersion(
  db: DB,
  doc: { id: string; userId: string; version: number },
  chunks: NewChunk[],
  pageCount: number | null,
): boolean {
  return tx(db, () => {
    const current = db
      .prepare("SELECT version, status FROM documents WHERE id = ? AND user_id = ?")
      .get(doc.id, doc.userId) as { version: number; status: string } | undefined;
    if (!current || current.version !== doc.version || current.status !== "processing") return false;

    const insert = db.prepare(
      `INSERT INTO chunks (document_id, user_id, version, ordinal, page_start, page_end, text, embedding)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const c of chunks) {
      insert.run(doc.id, doc.userId, doc.version, c.ordinal, c.pageStart, c.pageEnd, c.text, c.embedding);
    }
    db.prepare("DELETE FROM chunks WHERE document_id = ? AND version <> ?").run(doc.id, doc.version);
    db.prepare(
      `UPDATE documents SET status = 'ready', error = NULL, page_count = ?, chunk_count = ?, updated_at = ?
       WHERE id = ?`,
    ).run(pageCount, chunks.length, Date.now(), doc.id);
    return true;
  });
}

/**
 * Ingestion failed. If an earlier version is still intact, roll back to it
 * (keeping the error so the UI can say "v3 failed, still using v2"); otherwise
 * mark the document failed.
 */
export function failVersion(db: DB, doc: { id: string; userId: string; version: number }, error: string): void {
  tx(db, () => {
    const current = db
      .prepare("SELECT version FROM documents WHERE id = ? AND user_id = ?")
      .get(doc.id, doc.userId) as { version: number } | undefined;
    if (!current || current.version !== doc.version) return;
    const prev = db
      .prepare("SELECT MAX(version) AS v, COUNT(*) AS n FROM chunks WHERE document_id = ? AND version < ?")
      .get(doc.id, doc.version) as { v: number | null; n: number };
    db.prepare("DELETE FROM chunks WHERE document_id = ? AND version = ?").run(doc.id, doc.version);
    if (prev.v !== null && prev.n > 0) {
      db.prepare(
        `UPDATE documents SET version = ?, status = 'ready', chunk_count = ?, error = ?, updated_at = ? WHERE id = ?`,
      ).run(prev.v, prev.n, `Upload of a newer version failed: ${error} Still using version ${prev.v}.`, Date.now(), doc.id);
    } else {
      db.prepare(`UPDATE documents SET status = 'failed', error = ?, updated_at = ? WHERE id = ?`).run(
        error,
        Date.now(),
        doc.id,
      );
    }
  });
}

export function setSummary(db: DB, doc: { id: string; version: number }, summary: unknown): void {
  db.prepare("UPDATE documents SET summary = ? WHERE id = ? AND version = ?").run(
    JSON.stringify(summary),
    doc.id,
    doc.version,
  );
}

/** Documents left 'processing' by a crash/restart can't resume (we don't keep uploads on disk). */
export function recoverInterrupted(db: DB): number {
  const stuck = db.prepare("SELECT id, user_id, version FROM documents WHERE status = 'processing'").all() as {
    id: string;
    user_id: string;
    version: number;
  }[];
  for (const d of stuck) {
    failVersion(db, { id: d.id, userId: d.user_id, version: d.version }, "Processing was interrupted by a server restart. Please upload the file again.");
  }
  return stuck.length;
}

export const REDACTED_ANSWER = "This answer was removed because a document it quoted has been deleted.";

/**
 * Hard-delete a document: its chunks (and keyword-index rows) cascade, and any
 * chat answer that quoted it is redacted, because those answers contain text
 * taken from the document.
 */
export function deleteDocument(db: DB, userId: string, id: string): boolean {
  return tx(db, () => {
    const doc = getDocument(db, userId, id);
    if (!doc) return false;
    db.prepare(
      `UPDATE messages SET content = ?, answer = NULL, status = 'redacted'
       WHERE id IN (SELECT message_id FROM message_sources WHERE document_id = ?)`,
    ).run(REDACTED_ANSWER, id);
    db.prepare("DELETE FROM message_sources WHERE document_id = ?").run(id);
    db.prepare("DELETE FROM documents WHERE id = ? AND user_id = ?").run(id, userId);
    return true;
  });
}
