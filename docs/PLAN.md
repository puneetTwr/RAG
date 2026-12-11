# Status

## Done
- Backend: auth, ingestion (PDF/DOCX/TXT/MD/CSV, table-aware), versioning with rollback, local
  embeddings + hybrid search, cited answers over SSE, deletion with redaction, account deletion.
- Backend tests: 22 passing (`npm test`), Claude mocked.
- Frontend: sign in / sign up, documents panel (upload, versions, delete, overviews, AI-instruction
  warning, scoping), chat (streaming, citation markers, sources with quotes, passage viewer,
  outdated/unverified/not-found/redacted states), account deletion.
- Verified through the Next.js proxy: signup, upload, list, 413 on a 27 MB file, SSE events, missing-
  credentials error. `npm run build` succeeds for both packages.
- Docs: README, AI_SETUP.md, DEMO.md.

## Not yet verified (needs Claude credentials)
- A real answer end to end: citation mapping against live API output, follow-up rewriting, document
  overviews, refusal fallback.
- That the answer stream arrives token by token through the Next.js rewrite (no buffering). If it
  buffers, add `frontend/app/api/chat/ask/route.ts` that proxies with a streamed body.
- Tuning `retrieval.topK` / `minSimilarity` on real, long documents.

## Next steps
1. Set `ANTHROPIC_API_KEY` in `.env` (or `ant auth login`), run `npm run dev`, walk through
   `docs/DEMO.md` with real documents (long PDF with tables, DOCX, CSV, a doc with an injection
   line, a re-upload with changed figures, a delete).
2. Fix whatever that shows; commit.
3. Record the demo video.
4. Push: sign in to GitHub on this machine (`git credential-manager github login` or
   `gh auth login`), then `git push -u origin main`.
