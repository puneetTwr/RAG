import { config } from "../config.js";
import { getDb } from "../db/index.js";
import {
  beginNewVersion,
  completeVersion,
  countDocuments,
  createDocument,
  failVersion,
  findByName,
  getDocument,
  setSummary,
  type DocumentRow,
} from "../db/documents.js";
import { HttpError } from "../lib/http.js";
import { summarizeDocument } from "../llm/summarize.js";
import { embedPassages, toBlob } from "../retrieval/embed.js";
import { chunkPages } from "./chunk.js";
import { SUPPORTED_TYPES, extensionOf, parseDocument } from "./parse.js";

export interface UploadInput {
  userId: string;
  filename: string;
  buffer: Buffer;
  /** Explicit "upload a new version of this document". */
  replaceDocumentId?: string;
}

export interface UploadResult {
  document: DocumentRow;
  /** True when this upload replaced an existing document (new version). */
  replaced: boolean;
}

/**
 * Accept an upload and queue it for processing. Returns immediately; the
 * document is 'processing' until the background job finishes.
 *
 * Versioning: a file with the same name as an existing document, or an
 * explicit replaceDocumentId, becomes a new version of that document.
 */
export function acceptUpload(input: UploadInput): UploadResult {
  const db = getDb();
  const name = cleanFilename(input.filename);
  const ext = extensionOf(name);
  const mime = SUPPORTED_TYPES[ext];
  if (!mime) throw new HttpError(415, `Unsupported file type "${ext || name}". Use PDF, DOCX, TXT, MD or CSV.`);
  if (input.buffer.length === 0) throw new HttpError(422, "The file is empty.");
  if (input.buffer.length > config.limits.maxFileBytes) throw new HttpError(413, "File is too large.");
  const meta = { name, mime, sizeBytes: input.buffer.length };

  let target: DocumentRow | undefined;
  if (input.replaceDocumentId) {
    target = getDocument(db, input.userId, input.replaceDocumentId);
    if (!target) throw new HttpError(404, "Document not found.");
    const clash = findByName(db, input.userId, name);
    // Keep the old name if the new filename belongs to a different document.
    if (clash && clash.id !== target.id) meta.name = target.name;
  } else {
    target = findByName(db, input.userId, name);
  }

  let doc: DocumentRow;
  if (target) {
    if (target.status === "processing") {
      throw new HttpError(409, `"${target.name}" is still being processed. Try again when it's ready.`);
    }
    doc = beginNewVersion(db, input.userId, target.id, meta);
  } else {
    if (countDocuments(db, input.userId) >= config.limits.maxDocsPerUser) {
      throw new HttpError(403, `You can keep up to ${config.limits.maxDocsPerUser} documents. Delete some to upload more.`);
    }
    doc = createDocument(db, input.userId, meta);
  }

  enqueue(() => processVersion(doc, input.buffer));
  return { document: doc, replaced: Boolean(target) };
}

function cleanFilename(name: string): string {
  // Multer gives latin1-decoded names; browsers send UTF-8.
  let decoded = name;
  try {
    decoded = Buffer.from(name, "latin1").toString("utf8");
    if (decoded.includes("�")) decoded = name;
  } catch {
    /* keep original */
  }
  const base = decoded.split(/[\\/]/).pop() ?? "document";
  return base.replace(/[\u0000-\u001f]/g, "").trim().slice(0, 200) || "document";
}

// ---------------------------------------------------------------------------
// Background processing: one job at a time (embedding is CPU-bound).
// ---------------------------------------------------------------------------

let queue: Promise<void> = Promise.resolve();
let pending = 0;

function enqueue(job: () => Promise<void>): void {
  pending++;
  queue = queue
    .then(job)
    .catch((err) => console.error("[ingest] job crashed:", (err as Error).message))
    .finally(() => {
      pending--;
    });
}

/** For tests: resolves when all queued ingestion jobs have finished. */
export async function drainIngestQueue(): Promise<void> {
  while (pending > 0) await queue;
}

async function processVersion(doc: DocumentRow, buffer: Buffer): Promise<void> {
  const db = getDb();
  const ref = { id: doc.id, userId: doc.user_id, version: doc.version };
  const started = Date.now();
  try {
    const parsed = await parseDocument(buffer, doc.name);
    const chunks = chunkPages(parsed.pages, config.chunking);
    if (chunks.length === 0) throw new HttpError(422, "No text could be extracted from this file.");

    // Prefix the document name so passages like "Total: 4.2m" still match
    // questions that mention which report/contract they're about.
    const vectors = await embedPassages(chunks.map((c) => `${doc.name}\n${c.text}`));
    const stored = completeVersion(
      db,
      ref,
      chunks.map((c, i) => ({ ...c, embedding: toBlob(vectors[i]!) })),
      parsed.pageCount,
    );
    if (!stored) return; // deleted or superseded meanwhile
    console.log(`[ingest] ${doc.id} v${doc.version}: ${chunks.length} chunks in ${Date.now() - started}ms`);

    // Best effort: a short overview so users know what's in documents they didn't write.
    const fullText = parsed.pages.map((p) => p.text).join("\n\n");
    summarizeDocument(doc.name, fullText)
      .then((summary) => {
        if (summary) setSummary(db, ref, summary);
      })
      .catch((err) => console.warn(`[ingest] summary skipped for ${doc.id}:`, (err as Error).message));
  } catch (err) {
    const message =
      err instanceof HttpError ? err.message : "This file could not be processed. Check that it opens correctly and try again.";
    if (!(err instanceof HttpError)) console.error(`[ingest] ${doc.id} failed:`, (err as Error).message);
    failVersion(db, ref, message);
  }
}
