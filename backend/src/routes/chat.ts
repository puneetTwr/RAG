import { Router, type Response } from "express";
import { rateLimit } from "express-rate-limit";
import { z } from "zod";
import { currentUser, requireAuth } from "../auth/middleware.js";
import { config } from "../config.js";
import {
  addMessage,
  createConversation,
  deleteConversation,
  getConversation,
  listConversations,
  listMessages,
  type MessageRow,
} from "../db/conversations.js";
import { listDocuments } from "../db/documents.js";
import { getDb } from "../db/index.js";
import { deleteDocumentLinksAndRedact } from "../db/redact.js";
import { HttpError } from "../lib/http.js";
import { NOT_FOUND, RefusalError, generateAnswer, type StructuredAnswer } from "../llm/answer.js";
import { describeLlmError } from "../llm/client.js";
import { standaloneQuery, type Turn } from "../llm/rewrite.js";
import { nothingRelevant, searchPassages } from "../retrieval/search.js";

const chatLimiter = rateLimit({ windowMs: 60 * 1000, limit: 20, standardHeaders: true, legacyHeaders: false });

const askBody = z.object({
  conversationId: z.string().uuid().optional(),
  question: z.string().trim().min(1, "Ask a question.").max(config.limits.maxQuestionChars),
  /** Optional: restrict the search to these documents. */
  documentIds: z.array(z.string().uuid()).max(100).optional(),
});

/** Annotate stored answers with whether each cited document version is still current. */
function presentMessages(userId: string, rows: MessageRow[]) {
  const current = new Map(listDocuments(getDb(), userId).map((d) => [d.id, d.version]));
  return rows.map((m) => {
    let answer: (StructuredAnswer & { sources: (StructuredAnswer["sources"][number] & { outdated: boolean })[] }) | null =
      null;
    if (m.answer) {
      const parsed = JSON.parse(m.answer) as StructuredAnswer;
      answer = {
        ...parsed,
        sources: parsed.sources.map((s) => ({ ...s, outdated: current.get(s.documentId) !== s.version })),
      };
    }
    return { id: m.id, role: m.role, content: m.content, status: m.status, answer, createdAt: m.created_at };
  });
}

export const chatRouter = Router();
chatRouter.use(requireAuth);

chatRouter.get("/conversations", (req, res) => {
  const rows = listConversations(getDb(), currentUser(req).id);
  res.json({ conversations: rows.map((c) => ({ id: c.id, title: c.title, updatedAt: c.updated_at })) });
});

chatRouter.get("/conversations/:id", (req, res) => {
  const user = currentUser(req);
  const conv = getConversation(getDb(), user.id, req.params.id);
  if (!conv) throw new HttpError(404, "Conversation not found.");
  res.json({
    conversation: { id: conv.id, title: conv.title, updatedAt: conv.updated_at },
    messages: presentMessages(user.id, listMessages(getDb(), conv.id)),
  });
});

chatRouter.delete("/conversations/:id", (req, res) => {
  if (!deleteConversation(getDb(), currentUser(req).id, req.params.id)) throw new HttpError(404, "Conversation not found.");
  res.json({ ok: true });
});

function sse(res: Response, event: string, data: unknown) {
  res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

/**
 * Ask a question. Responds with Server-Sent Events:
 *   meta   { conversationId, title }
 *   status { stage: "searching" | "writing" }
 *   delta  { text }                 (live answer text)
 *   done   { message }              (final message with verified citations)
 *   error  { error }
 */
chatRouter.post("/ask", chatLimiter, async (req, res) => {
  const user = currentUser(req);
  const db = getDb();
  const body = askBody.parse(req.body);

  const docs = listDocuments(db, user.id);
  const ready = docs.filter((d) => d.status === "ready");
  if (ready.length === 0) {
    throw new HttpError(409, docs.length ? "Your documents are still processing. Try again in a moment." : "Upload a document first.");
  }
  // Only keep ids the user actually owns.
  const owned = new Set(ready.map((d) => d.id));
  const documentIds = body.documentIds?.filter((id) => owned.has(id));
  if (body.documentIds && body.documentIds.length > 0 && documentIds?.length === 0) {
    throw new HttpError(400, "None of the selected documents are ready.");
  }

  let conv = body.conversationId ? getConversation(db, user.id, body.conversationId) : undefined;
  if (body.conversationId && !conv) throw new HttpError(404, "Conversation not found.");
  conv ??= createConversation(db, user.id, body.question.slice(0, 80));

  const history: Turn[] = listMessages(db, conv.id)
    .filter((m) => m.status !== "error" && m.status !== "redacted")
    .map((m) => ({ role: m.role, content: m.content }));
  addMessage(db, { conversationId: conv.id, role: "user", content: body.question });

  res.status(200);
  res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
  res.setHeader("Cache-Control", "no-cache, no-transform");
  res.setHeader("Connection", "keep-alive");
  res.setHeader("X-Accel-Buffering", "no");
  res.flushHeaders();

  const abort = new AbortController();
  res.on("close", () => {
    if (!res.writableEnded) abort.abort();
  });

  sse(res, "meta", { conversationId: conv.id, title: conv.title });
  try {
    sse(res, "status", { stage: "searching" });
    const query = await standaloneQuery(body.question, history);
    const result = await searchPassages(db, user.id, query, { documentIds });

    let answer: StructuredAnswer;
    if (nothingRelevant(result)) {
      // Don't let the model improvise when retrieval found nothing at all.
      answer = { segments: [{ text: NOT_FOUND, sources: [] }], sources: [], status: "not_found" };
      sse(res, "delta", { text: NOT_FOUND });
    } else {
      sse(res, "status", { stage: "writing" });
      answer = await generateAnswer(body.question, result.passages, history, (text) => sse(res, "delta", { text }), abort.signal);
    }

    const text = answer.segments.map((s) => s.text).join("").trim();
    const saved = addMessage(db, {
      conversationId: conv.id,
      role: "assistant",
      content: text,
      answer,
      status: answer.status,
      sourceDocumentIds: answer.sources.map((s) => s.documentId),
    });
    // If a cited document was deleted while we were answering, the delete
    // couldn't redact this message (it didn't exist yet). Check now.
    const stillThere = new Set(listDocuments(db, user.id).map((d) => d.id));
    if (answer.sources.some((s) => !stillThere.has(s.documentId))) {
      deleteDocumentLinksAndRedact(db, saved.id);
    }
    sse(res, "done", { message: presentMessages(user.id, [listMessages(db, conv.id).find((m) => m.id === saved.id)!])[0] });
  } catch (err) {
    if (abort.signal.aborted) {
      res.end();
      return;
    }
    const error = err instanceof RefusalError ? "I can't help with that request." : describeLlmError(err);
    if (!(err instanceof RefusalError)) console.error("[chat] answer failed:", (err as Error).message);
    const saved = addMessage(db, { conversationId: conv.id, role: "assistant", content: error, status: "error" });
    sse(res, "error", { error, messageId: saved.id });
  }
  res.end();
});
