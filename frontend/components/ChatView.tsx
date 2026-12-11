"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { ask, api, type AnswerSource, type Doc, type Message } from "@/lib/api";
import { AssistantMessage, PassageModal } from "./Answer";

interface Props {
  conversationId: string | null;
  onConversationStarted: (id: string) => void;
  onAnswered: () => void;
  documents: Doc[];
  scope: string[];
  /** A question queued from elsewhere (e.g. a suggested question). */
  queued: { text: string; nonce: number } | null;
}

type Stage = "searching" | "writing" | null;

export function ChatView({ conversationId, onConversationStarted, onAnswered, documents, scope, queued }: Props) {
  const [messages, setMessages] = useState<Message[]>([]);
  const [input, setInput] = useState("");
  const [streaming, setStreaming] = useState<string | null>(null);
  const [stage, setStage] = useState<Stage>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [source, setSource] = useState<AnswerSource | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const bottomRef = useRef<HTMLDivElement>(null);
  /** Conversation we created ourselves mid-stream; don't reload it from the server. */
  const ownConversation = useRef<string | null>(null);
  const busy = stage !== null;
  const closeSource = useCallback(() => setSource(null), []);

  const ready = documents.filter((d) => d.status === "ready");
  const processing = documents.some((d) => d.status === "processing");

  useEffect(() => {
    if (conversationId && conversationId === ownConversation.current) return;
    abortRef.current?.abort();
    setStreaming(null);
    setStage(null);
    setLoadError(null);
    if (!conversationId) {
      setMessages([]);
      return;
    }
    let cancelled = false;
    api
      .conversation(conversationId)
      .then((r) => !cancelled && setMessages(r.messages))
      .catch((e: Error) => !cancelled && setLoadError(e.message));
    return () => {
      cancelled = true;
    };
  }, [conversationId]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [messages, streaming]);

  const send = useCallback(
    async (question: string) => {
      const q = question.trim();
      if (!q || busy) return;
      setInput("");
      const temp: Message = {
        id: `local-${Date.now()}`,
        role: "user",
        content: q,
        status: "ok",
        answer: null,
        createdAt: Date.now(),
      };
      setMessages((m) => [...m, temp]);
      setStage("searching");
      setStreaming("");
      const controller = new AbortController();
      abortRef.current = controller;
      try {
        for await (const ev of ask(
          { question: q, conversationId: conversationId ?? undefined, documentIds: scope.length ? scope : undefined },
          controller.signal,
        )) {
          if (ev.event === "meta") {
            if (ev.data.conversationId !== conversationId) {
              ownConversation.current = ev.data.conversationId;
              onConversationStarted(ev.data.conversationId);
            }
          } else if (ev.event === "status") setStage(ev.data.stage);
          else if (ev.event === "delta") setStreaming((s) => (s ?? "") + ev.data.text);
          else if (ev.event === "done") setMessages((m) => [...m, ev.data.message]);
          else if (ev.event === "error")
            setMessages((m) => [
              ...m,
              {
                id: ev.data.messageId ?? `err-${Date.now()}`,
                role: "assistant",
                content: ev.data.error,
                status: "error",
                answer: null,
                createdAt: Date.now(),
              },
            ]);
        }
      } catch (err) {
        if (!controller.signal.aborted) {
          setMessages((m) => [
            ...m,
            {
              id: `err-${Date.now()}`,
              role: "assistant",
              content: (err as Error).message,
              status: "error",
              answer: null,
              createdAt: Date.now(),
            },
          ]);
        }
      } finally {
        setStreaming(null);
        setStage(null);
        onAnswered();
      }
    },
    [busy, conversationId, scope, onConversationStarted, onAnswered],
  );

  // Ask a queued (suggested) question once.
  const lastNonce = useRef<number | null>(null);
  useEffect(() => {
    if (queued && queued.nonce !== lastNonce.current) {
      lastNonce.current = queued.nonce;
      void send(queued.text);
    }
  }, [queued, send]);

  const scopeNames = scope
    .map((id) => documents.find((d) => d.id === id)?.name)
    .filter(Boolean)
    .join(", ");

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto max-w-3xl space-y-6 px-4 py-6">
          {loadError && <p className="text-sm text-red-700">{loadError}</p>}
          {messages.length === 0 && !busy && !loadError && (
            <EmptyState hasDocs={ready.length > 0} processing={processing} />
          )}
          {messages.map((m) =>
            m.role === "user" ? (
              <div key={m.id} className="flex justify-end">
                <p className="max-w-[85%] whitespace-pre-wrap rounded-2xl rounded-br-sm bg-indigo-600 px-4 py-2 text-sm text-white">
                  {m.content}
                </p>
              </div>
            ) : (
              <div key={m.id} className="rounded-2xl rounded-bl-sm border border-slate-200 bg-white p-4 shadow-sm">
                <AssistantMessage message={m} onShowPassage={setSource} />
              </div>
            ),
          )}
          {busy && (
            <div className="rounded-2xl rounded-bl-sm border border-slate-200 bg-white p-4 shadow-sm">
              {streaming ? (
                <p className="whitespace-pre-wrap text-sm leading-relaxed text-slate-800">{streaming}</p>
              ) : (
                <p className="animate-pulse text-sm text-slate-500">
                  {stage === "searching" ? "Searching your documents…" : "Writing the answer…"}
                </p>
              )}
              {streaming && <p className="mt-2 text-xs text-slate-400">Checking sources…</p>}
            </div>
          )}
          <div ref={bottomRef} />
        </div>
      </div>

      <form
        onSubmit={(e) => {
          e.preventDefault();
          void send(input);
        }}
        className="border-t border-slate-200 bg-white px-4 py-3"
      >
        <div className="mx-auto max-w-3xl">
          {scope.length > 0 && (
            <p className="mb-1.5 truncate text-xs text-indigo-700">Searching only: {scopeNames}</p>
          )}
          <div className="flex gap-2">
            <textarea
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  void send(input);
                }
              }}
              rows={1}
              maxLength={2000}
              disabled={ready.length === 0}
              placeholder={ready.length ? "Ask a question about your documents…" : "Upload a document to start"}
              className="max-h-40 min-h-[42px] flex-1 resize-y rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-100 disabled:bg-slate-50"
            />
            {busy ? (
              <button
                type="button"
                onClick={() => abortRef.current?.abort()}
                className="rounded-lg border border-slate-300 px-4 text-sm hover:bg-slate-50"
              >
                Stop
              </button>
            ) : (
              <button
                type="submit"
                disabled={!input.trim() || ready.length === 0}
                className="rounded-lg bg-indigo-600 px-4 text-sm font-medium text-white hover:bg-indigo-700 disabled:opacity-50"
              >
                Ask
              </button>
            )}
          </div>
          <p className="mt-1.5 text-[11px] text-slate-400">
            Answers come only from your documents, with sources. If the answer isn&apos;t in them, you&apos;ll be told so.
          </p>
        </div>
      </form>

      {source && <PassageModal source={source} onClose={closeSource} />}
    </div>
  );
}

function EmptyState({ hasDocs, processing }: { hasDocs: boolean; processing: boolean }) {
  return (
    <div className="py-16 text-center">
      <h2 className="text-lg font-medium text-slate-800">
        {hasDocs ? "Ask anything about your documents" : processing ? "Processing your documents…" : "Upload a document to begin"}
      </h2>
      <p className="mx-auto mt-2 max-w-md text-sm text-slate-500">
        {hasDocs
          ? "Each answer cites the exact passages it used. Click a number to see the source. Tick documents on the left to search only those."
          : "PDF, Word, text, Markdown and CSV files are supported, including long PDFs with tables."}
      </p>
    </div>
  );
}
