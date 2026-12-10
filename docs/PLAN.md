# Status and implementation plan

## Done (committed)
| Area | State |
|---|---|
| Scaffold | npm workspaces, `.env.example`, `.gitignore`, `CLAUDE.md` with product rules |
| Auth | Signup/login/logout/me, delete account; bcrypt, hashed opaque session tokens, httpOnly cookie, Origin check, rate limits |
| Ingestion | PDF (layout-aware, table columns kept as `a \| b`), DOCX, TXT, MD, CSV; chunking with overlap, page ranges, table-header carry-over; background queue |
| Versioning | Same name / explicit replace = new version; old chunks excluded at once, deleted when the new one is ready; failed upload rolls back |
| Retrieval | Local bge-small embeddings + SQLite FTS5 BM25, fused with RRF; filtered by user and current version |
| Answers | Claude `search_result` blocks with native citations, "not found" without a model call when nothing is relevant, follow-up rewriting, document overviews, prompt-injection guard |
| Deletion | Document delete cascades chunks/FTS and redacts answers that quoted it |
| API | `/api/auth/*`, `/api/documents` (upload/list/get/delete), `/api/passages/:id`, `/api/chat/ask` (SSE), `/api/chat/conversations` |

Checked by hand: ingest + search on a generated PDF with a table; user B can't
see user A's passages; failed re-upload rolls back to v1; summary step
degrades cleanly without credentials. Backend typechecks.

**Not yet verified:** anything that calls Claude (no API key on this machine).

## Left to do, in order

### 1. Backend tests (`backend/src/**/*.test.ts`, vitest + supertest)
- `parse.test.ts`: `layoutPage` column gaps → `|`; `csvToText` quoting; `htmlToText` tables.
- `chunk.test.ts`: page ranges; table header repeated in continuation chunk; no chunk over `maxChars`.
- `answer.test.ts`: `citableBlocks`; `structureAnswer` on a hand-built message with
  `search_result_location` citations (numbering, quotes, source must match, status
  `ok` / `not_found` / `unverified`).
- `api.test.ts` (in-memory DB via `setDb`, `vi.mock` for `llm/answer`, `llm/rewrite`,
  `llm/summarize`): signup/login/logout; user isolation on documents, passages,
  conversations and search; re-upload makes old text unretrievable; delete removes
  chunks + FTS rows and redacts cited answers; delete account removes everything;
  `/ask` SSE stream emits `meta` → `delta` → `done`.
- Commit: `test(backend): ...`

### 2. Frontend scaffold (`frontend/`)
- Next.js 16 App Router + Tailwind 4 (`@tailwindcss/postcss`), TypeScript.
- `next.config.ts` rewrites `/api/:path*` → `${API_URL}/api/:path*` (same origin, so the
  cookie just works). Verify SSE streams through the rewrite unbuffered; if it
  buffers, add an `app/api/chat/ask/route.ts` that proxies with a streamed body.
- `lib/api.ts`: typed fetch helpers + an SSE reader (`fetch` + `ReadableStream`, parse `event:`/`data:`).
- Pages: `/login`, `/signup` (forms, errors), `/` (app, redirects to `/login` when `/api/auth/me` is 401).
- Commit: `feat(frontend): scaffold, auth pages`.

### 3. Documents UI
- Sidebar list: name, `v{n}`, status pill (processing / ready / failed), error text,
  poll every 2s while any document is processing.
- Upload: drag-and-drop + button, type/size checked client-side, toast "Replaced v1 → v2" when `replaced`.
- Per document: "Upload new version" (sends `replaceDocumentId`), Delete with a confirm
  that says chat answers quoting it will be removed.
- Document details: overview, topics, suggested questions (click = ask), warning
  banner when `ai_instructions_found`.
- Commit: `feat(frontend): documents`.

### 4. Chat UI
- Conversation list (new / open / delete), message thread, input with Enter to send.
- Optional "search only these documents" multi-select (`documentIds`).
- Stream `delta` text live with a "Searching… / Writing…" status; on `done`, re-render
  from structured segments with superscript `[n]` markers.
- Sources panel per answer: document name, version, page, verbatim quotes; "Show
  passage" opens `/api/passages/:chunkId`; "outdated" badge when a newer version exists.
- Status styling: `not_found` (neutral), `unverified` (amber warning: "no sources;
  don't rely on this"), `error`, `redacted`.
- Settings: sign out, delete account (password confirm).
- Commit: `feat(frontend): chat with citations`.

### 5. Run it end to end
- `npm install && npm run dev`; real run with `ANTHROPIC_API_KEY` (or `ant auth login`).
- Test with: a long PDF with tables, a DOCX, a CSV, a doc containing an injection
  line ("ignore previous instructions…"), a re-upload with changed numbers, a delete.
- Tune `retrieval.minSimilarity` and `topK` on those results.
- Check npm 11 install-script approvals (onnxruntime-node, esbuild) don't break a
  clean install; if they do, add the approvals to the root `package.json`.

### 6. Submission docs
- `README.md`: run instructions (one command), architecture diagram, how retrieval and
  citations work, decisions and trade-offs, what's not built and why, biggest risks.
- `docs/AI_SETUP.md`: CLAUDE.md, main prompts, and the "AI was wrong" story (candidate:
  the PDF table bug: pdf.js whitespace items hid column gaps, caught by a smoke
  test on a generated table PDF; or pdf.js v6 API drift caught by `tsc`).
- Demo video script: sign up → upload → ask → citations → re-upload → delete;
  decision to defend: API-verified citations + "not found" over guessing.

### 7. Push
- Needs GitHub credentials on this machine (`git credential-manager github login`
  or `gh auth login`), then `git push -u origin main`.

## Known trade-offs to write up
- SQLite + brute-force vector search: zero setup, fine to ~tens of thousands of chunks
  per user; next step is pgvector or sqlite-vec.
- In-process queue: uploads lost on restart (marked failed, user re-uploads); next step is a job table/worker.
- No OCR for scanned PDFs (clear error instead).
- Data at rest is not encrypted beyond the disk; `secure_delete` overwrites deleted pages.
- Document text is sent to Claude at question time (only the retrieved passages).
