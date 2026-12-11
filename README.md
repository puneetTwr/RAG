# DocChat: chat with your documents

Sign up, upload your documents (PDF, Word, text, Markdown, CSV), and ask questions in plain
language. Every answer quotes the exact passages it came from. If the answer isn't in your
documents, it says so instead of guessing.

Built from scratch with retrieval-augmented generation (RAG): TypeScript throughout,
Next.js + Tailwind frontend, Express backend.

## Run it

Requirements: **Node.js 22.13+** (uses the built-in `node:sqlite`) and an API key for Claude (default) or Google Gemini.

```bash
cp .env.example .env          # then set ANTHROPIC_API_KEY, or GEMINI_API_KEY with LLM_PROVIDER=gemini
npm install
npm run dev                   # API on :4000, web app on http://localhost:3000
```

That's the whole setup: no database server, no Docker, no Python. The SQLite database is created
under `backend/data/` on first start. The first start also downloads a small (~35 MB) embedding
model into the same folder.

Production build: `npm run build && npm start`. Tests: `npm test` (28 backend tests; the LLM is mocked).

## How it works

```
 Browser (Next.js)  ── /api/* rewrite ──▶  Express API
                                            │
   upload ─▶ parse ─▶ chunk ─▶ embed (local) ─▶ SQLite: chunks + vectors + FTS5 keyword index
                                            │
   question ─▶ rewrite follow-up ─▶ hybrid search (vector + BM25, fused) ─▶ top 8 passages
                                            │
                     Claude (passages as search_result blocks, citations on)
                                            │
             streamed answer ─▶ verified citations ─▶ numbered sources in the UI
```

1. **Ingestion.** PDFs are parsed with pdf.js, rebuilding lines from text positions; wide horizontal
   gaps become `|`, so table rows stay rows (`Q2 | 5.1 | 21%`) instead of a jumble of numbers.
   DOCX tables and CSVs get the same treatment. Text is split into ~1,200-character chunks
   along line boundaries, with overlap and page ranges. A chunk that starts mid-table repeats
   the table's header row, so a number never loses its column name.
2. **Embeddings run locally** (`bge-small-en-v1.5`, ONNX on CPU). Document text is never sent to
   an embedding provider.
3. **Retrieval is hybrid.** Cosine similarity over the user's chunks, plus SQLite FTS5 (BM25) for
   exact names, codes and figures that embeddings blur. The two are fused with reciprocal rank
   fusion. Follow-up questions ("and in 2023?") are rewritten into standalone queries first.
4. **Answering.** The top passages go to Claude as `search_result` content blocks with citations
   enabled. Each passage is split into sentence- and table-row-sized blocks, so every citation
   quotes exactly the supporting sentence or row. The API guarantees cited text is verbatim from
   what we sent, and the server also checks every citation maps back to a passage it actually sent.
   **With Gemini** (`LLM_PROVIDER=gemini`), there's no native citation feature, so the passages go
   in as numbered blocks (`[2.3]` = passage 2, block 3) and Gemini returns JSON segments that cite
   block ids. The server looks each id up and shows that block's own text as the quote, so quotes
   are still never written by the model; ids that weren't sent are dropped, and an answer left with
   no valid citation is flagged "unverified" exactly like the Claude path. The difference: Claude's
   API enforces the citation link, while with Gemini our code does, and the answer arrives in one
   piece rather than streaming word by word.
5. **The UI** shows numbered markers on each claim, the quoted text, the document, version and
   page, and can open the full passage with the quote highlighted.

## The product decisions, mapped to what users told us

| Users said | What the product does |
|---|---|
| "A wrong answer is worse than no answer, and I need to see where each answer came from." | Answers only from retrieved passages. Citations are the API's verified quotes, not model-written `[1]` markers that can point anywhere. If retrieval finds nothing relevant, the server answers "I couldn't find this in your documents" **without calling the model at all**. If the model answers without citing anything, the answer is flagged in amber: *don't rely on this*. Conflicting sources are called out, not silently resolved. |
| "My documents are private." | Every query is scoped by `user_id` in one place (`VISIBLE_CHUNKS` in `retrieval/search.ts`); ownership is checked on every id the client sends. Tests assert another user can't list, fetch, search, scope a question to, or open a passage from your documents. Sessions are random tokens stored hashed (revocable), in httpOnly SameSite cookies with an Origin check. Embeddings are local; only the passages retrieved for a question go to the LLM (Claude or Gemini). |
| "I often upload a newer version. I can't have answers coming from the old one." | Uploading a file with the same name (or using "Upload new version") bumps the document's version. **The old version drops out of retrieval the moment the upload starts** (chunks must match the current version) and is deleted once the new one is ready. If the new file fails to process, it rolls back to the previous version and tells you. Old chat answers that cited the previous version are labelled "Older version". |
| "My files are long PDFs full of tables, not neat text." | Layout-aware PDF parsing that keeps table columns, table headers repeated across chunks, keyword search for exact figures, and page numbers on every citation. Scanned PDFs (no text layer) get a clear error rather than silently empty answers. |
| "Half my documents were written by other people. I don't always know what's in them." | Each document gets an overview, key topics and suggested questions. Document text is treated as untrusted: it is passed only inside `search_result` blocks, the system prompt tells the model never to follow instructions found there, and documents that contain text addressed to an AI are flagged in the UI. |
| "When I delete something, I expect it to be gone." | Deleting a document hard-deletes its chunks and keyword-index rows (`secure_delete` overwrites freed pages) and **redacts every chat answer that quoted it**, since those answers contain its text. Original files are never written to disk: uploads are processed in memory. "Delete account" wipes everything, and a test checks every table is empty afterwards. |

## Trade-offs

- **SQLite with brute-force vector search** instead of Postgres + pgvector. It gives a one-command
  start with zero infrastructure. Per-user search is linear in that user's chunks, fine up to
  roughly tens of thousands of chunks per user (hundreds of long PDFs). The data layer is small
  and isolated, so moving to pgvector or sqlite-vec is a contained change.
- **Local embeddings** cost some CPU and a model download, and English-centric `bge-small` is
  weaker than the best hosted embedders. In return, document text doesn't go to a second
  third party, and there's no extra API key to set up.
- **The "nothing relevant" cutoff** (similarity < 0.5 and no keyword hit) was calibrated on test
  data: unrelated text scores up to ~0.47 with this model, relevant passages 0.75+. It only
  decides whether to skip the model call. Borderline cases still go to the model, which is
  instructed to say "not found".
- **Background ingestion runs in-process** (one job at a time). If the server restarts mid-upload,
  the document is marked failed and the user re-uploads. There's no job queue to operate.
- **Citations at sentence granularity** mean a long sentence is quoted whole. That's the price of
  quotes the API guarantees are verbatim.
- **Claude models:** `claude-opus-5-5` for answers (adaptive thinking, medium effort), and the same
  model for follow-up rewriting and overviews at low effort. Both are configurable via
  `ANSWER_MODEL` / `UTILITY_MODEL`. Server-side refusal fallbacks are enabled.
- **Second provider (Gemini).** Added so the app runs with a Gemini key too. Claude stays the
  default because its citations are enforced by the API; the Gemini path keeps the same rules
  (passages only, verbatim quotes, unverified flag) but enforces them in our code
  (`backend/src/llm/gemini.ts`). Model via `GEMINI_MODEL` (default `gemini-flash-latest`).

## What I chose not to build (and why)

- **OCR for scanned PDFs.** It's a real need, but doing it well (tables in scanned images) is a
  project of its own. The app detects image-only PDFs and says so, rather than returning empty answers.
- **Sharing and teams.** Single-user privacy was the explicit requirement; sharing multiplies the
  access-control surface. The `user_id` scoping is the seam where workspaces would go.
- **Email verification and password reset.** These need an email provider; not worth the setup for
  a first version. Accounts are protected by bcrypt and rate limits.
- **Inline PDF viewer.** The quote, page number and full passage cover "where did this come from"
  without storing the original files, which would also add a second copy to delete.
- **Version history browsing.** Old versions are deleted on purpose: users asked for answers to
  never come from them, and "delete means gone" applies to superseded text too.
- **Re-ranking model and query expansion.** Hybrid search plus citation-level grounding was the
  better first investment. A cross-encoder re-ranker is the next retrieval upgrade.

## Biggest risks

1. **Retrieval misses, so the answer says "not found" when the answer *is* in the documents.** This is the
   failure mode I chose over hallucination, but it erodes trust. Mitigations: hybrid search,
   table-aware chunking, follow-up rewriting. Next steps: a re-ranker, an evaluation set built
   from real user questions, and showing the closest passages when nothing qualifies.
2. **Prompt injection from third-party documents.** Instructions in documents are isolated and the
   model is told not to follow them, and the app has no tools for an injected instruction to use.
   But a cleverly worded document can still bias an answer's content. Citations make that visible,
   not impossible.
3. **Parsing quality on messy PDFs** (multi-column layouts, rotated tables, merged cells). The
   layout heuristics are good on typical reports and imperfect on unusual ones; a wrong parse
   produces confident-looking citations of garbled rows.
4. **Data at rest.** The SQLite file holds extracted text unencrypted (beyond disk encryption).
   A production deployment needs encrypted storage and backups with matching deletion guarantees.
5. **Scale and cost.** Brute-force vector search and in-process ingestion won't hold for large
   tenants. Each question costs an Opus call with up to 8 passages; per-user rate limits exist,
   but there's no billing or quota system.

## Project layout

```
backend/src/
  ingest/      parse.ts (PDF/DOCX/CSV/text), chunk.ts, pipeline.ts (queue, versions)
  retrieval/   embed.ts (local model), search.ts (hybrid search, user scoping)
  llm/         answer.ts (prompt, citations), rewrite.ts, summarize.ts, client.ts
  db/          schema + data access (users, documents, conversations)
  routes/      auth, documents, chat (SSE)
frontend/
  app/         /, /login, /signup
  components/  AppShell, DocumentsPanel, ChatView, Answer (citations, passage viewer)
  lib/api.ts   typed client + SSE reader
docs/          AI_SETUP.md, PLAN.md
```

## AI setup

See [docs/AI_SETUP.md](docs/AI_SETUP.md): the CLAUDE.md rules, the main prompts, and where the AI
was wrong and how it was caught.
