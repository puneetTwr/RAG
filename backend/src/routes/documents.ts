import { Router } from "express";
import { rateLimit } from "express-rate-limit";
import multer from "multer";
import { z } from "zod";
import { currentUser, requireAuth } from "../auth/middleware.js";
import { config } from "../config.js";
import { getDb } from "../db/index.js";
import { deleteDocument, getDocument, listDocuments, type DocumentRow } from "../db/documents.js";
import { acceptUpload } from "../ingest/pipeline.js";
import { HttpError } from "../lib/http.js";

// Uploads are held in memory only while they're processed; the original file is
// never written to disk, so there's nothing to forget to delete later.
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: config.limits.maxFileBytes, files: 1, fields: 5 },
});

const uploadLimiter = rateLimit({ windowMs: 60 * 60 * 1000, limit: 60, standardHeaders: true, legacyHeaders: false });

export function presentDocument(d: DocumentRow) {
  let summary: unknown = null;
  if (d.summary) {
    try {
      summary = JSON.parse(d.summary);
    } catch {
      summary = null;
    }
  }
  return {
    id: d.id,
    name: d.name,
    version: d.version,
    status: d.status,
    error: d.error,
    mime: d.mime,
    sizeBytes: d.size_bytes,
    pageCount: d.page_count,
    chunkCount: d.chunk_count,
    summary,
    createdAt: d.created_at,
    updatedAt: d.updated_at,
  };
}

export const documentsRouter = Router();
documentsRouter.use(requireAuth);

documentsRouter.get("/", (req, res) => {
  res.json({ documents: listDocuments(getDb(), currentUser(req).id).map(presentDocument) });
});

documentsRouter.post("/", uploadLimiter, upload.single("file"), (req, res) => {
  if (!req.file) throw new HttpError(400, "Choose a file to upload.");
  const { replaceDocumentId } = z
    .object({ replaceDocumentId: z.string().uuid().optional() })
    .parse(req.body ?? {});
  const result = acceptUpload({
    userId: currentUser(req).id,
    filename: req.file.originalname,
    buffer: req.file.buffer,
    replaceDocumentId,
  });
  res.status(202).json({ document: presentDocument(result.document), replaced: result.replaced });
});

documentsRouter.get("/:id", (req, res) => {
  const doc = getDocument(getDb(), currentUser(req).id, req.params.id);
  if (!doc) throw new HttpError(404, "Document not found.");
  res.json({ document: presentDocument(doc) });
});

documentsRouter.delete("/:id", (req, res) => {
  const ok = deleteDocument(getDb(), currentUser(req).id, req.params.id);
  if (!ok) throw new HttpError(404, "Document not found.");
  res.json({ ok: true });
});

/** Full text of one passage, for "show me where this came from". Current versions only. */
export const passagesRouter = Router();
passagesRouter.use(requireAuth);
passagesRouter.get("/:chunkId", (req, res) => {
  const chunkId = Number(req.params.chunkId);
  if (!Number.isInteger(chunkId)) throw new HttpError(400, "Invalid passage id.");
  const row = getDb()
    .prepare(
      `SELECT c.text, c.page_start, c.page_end, c.version AS chunk_version, d.id AS document_id, d.name, d.version
       FROM chunks c JOIN documents d ON d.id = c.document_id
       WHERE c.rowid = ? AND c.user_id = ? AND d.user_id = ?`,
    )
    .get(chunkId, currentUser(req).id, currentUser(req).id) as
    | {
        text: string;
        page_start: number | null;
        page_end: number | null;
        chunk_version: number;
        document_id: string;
        name: string;
        version: number;
      }
    | undefined;
  if (!row) throw new HttpError(404, "This passage no longer exists. The document was deleted or replaced by a newer version.");
  res.json({
    passage: {
      documentId: row.document_id,
      documentName: row.name,
      version: row.chunk_version,
      current: row.chunk_version === row.version,
      pageStart: row.page_start,
      pageEnd: row.page_end,
      text: row.text,
    },
  });
});
