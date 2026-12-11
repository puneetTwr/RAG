# AI setup

Built with **Claude Code** (Claude Opus 5.5) in VS Code. I set the product rules and
architecture, reviewed each step, and committed after every feature.

## Rules file

[`CLAUDE.md`](../CLAUDE.md) at the repo root. It turns the six user quotes from the brief into
non-negotiable rules ("a wrong answer is worse than no answer", "every query filters by
`user_id`", "documents are untrusted input", …) plus stack conventions. The point was to stop
the assistant from "helpfully" adding things that would quietly break a promise, like a
general-knowledge fallback when retrieval comes up empty.

## Main prompts

**Building the product.** The working pattern was:
1. Give it the brief and ask for a plan that maps each user quote to a concrete mechanism.
2. Build one vertical feature at a time (auth → ingestion → retrieval → answers → UI), with a
   smoke test against real data before each commit.
3. Write tests that assert the user promises directly (isolation, versioning, deletion), not
   just that functions return something.

**Runtime prompts** (what the app sends to Claude):
- Answer generation: [`SYSTEM_PROMPT` in `backend/src/llm/answer.ts`](../backend/src/llm/answer.ts).
  It allows only the search results, requires an exact "not found" sentence, says to call out
  conflicting sources, and treats document text as untrusted. Passages go in as `search_result`
  blocks with citations enabled, so grounding is enforced by the API rather than by asking nicely.
- Follow-up rewriting: [`backend/src/llm/rewrite.ts`](../backend/src/llm/rewrite.ts).
- Document overview + prompt-injection flag (structured JSON output):
  [`backend/src/llm/summarize.ts`](../backend/src/llm/summarize.ts).

## Where the AI was wrong, and how I caught it

**The "nothing relevant" threshold was a guess, and it was wrong.** The design skips the model
entirely when retrieval finds nothing relevant, to stop the model from improvising an answer.
The assistant picked a similarity cutoff of `0.45` for the `bge-small` embedding model and
presented it as a reasonable default. The integration test *"answers 'not found' without calling
the model when nothing matches"* failed. The test asks about quantum chromodynamics against a
cookie recipe, and the answer came back `ok`. I had the assistant measure real scores instead
of reasoning about them:

```
                                          recipes  handbook  prices
Quantum chromodynamics gluon confinement   0.439    0.362    0.363
How many days of annual leave?             0.465    0.851    0.542
How much is the Pro plan?                  0.399    0.526    0.848
```

The quantum query's best match scored 0.4507, a hair over the cutoff, and unrelated pairs reach
~0.47 with this model, while real matches score 0.75+. The cutoff is now `0.5`, chosen from the
measurements, with the reasoning written next to it in `config.ts`. Lesson: numbers that gate
correctness get measured, not reasoned about.

**Two more, caught earlier:**
- **Tables silently lost their columns.** The PDF layout code inserted ` | ` on wide gaps between
  text items, which looked right, but pdf.js emits whitespace-only items that span the gap. Rows
  came out as `Q2 5.1 21%`. Caught by a smoke test on a generated PDF with a real table before
  committing; fixed by skipping whitespace-only items. A unit test now locks it in.
- **Stale library knowledge.** The first PDF code used `isEvalSupported` and
  `PDFDocumentProxy.destroy()`, which don't exist in pdf.js v6. `tsc --noEmit` caught both; I had
  the assistant read the installed type definitions instead of relying on memory. Same story with
  Next.js 16, which ships an `AGENTS.md` warning that its APIs differ from training data. We read
  the bundled docs before configuring it (that is where the 10 MB proxy body limit came up; it
  is raised to 30 MB as a precaution, and a 27 MB upload through the proxy was tested).
