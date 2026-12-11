"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { api, type Conversation, type Doc, type User } from "@/lib/api";
import { ChatView } from "./ChatView";
import { DocumentsPanel } from "./DocumentsPanel";

interface Toast {
  id: number;
  msg: string;
  kind: "info" | "error";
}

export function AppShell({ user }: { user: User }) {
  const router = useRouter();
  const [documents, setDocuments] = useState<Doc[]>([]);
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [conversationId, setConversationId] = useState<string | null>(null);
  const [scope, setScope] = useState<string[]>([]);
  const [queued, setQueued] = useState<{ text: string; nonce: number } | null>(null);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [showSettings, setShowSettings] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const toastId = useRef(0);

  const notify = useCallback((msg: string, kind: "info" | "error" = "info") => {
    const id = ++toastId.current;
    setToasts((t) => [...t, { id, msg, kind }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), kind === "error" ? 8000 : 4500);
  }, []);

  const refreshDocs = useCallback(async () => {
    try {
      setDocuments((await api.documents()).documents);
    } catch (err) {
      if ((err as { status?: number }).status === 401) router.replace("/login");
    }
  }, [router]);

  const refreshConversations = useCallback(async () => {
    try {
      setConversations((await api.conversations()).conversations);
    } catch {
      /* non-fatal */
    }
  }, []);

  useEffect(() => {
    void refreshDocs();
    void refreshConversations();
  }, [refreshDocs, refreshConversations]);

  // Poll while anything is processing, and announce when it finishes.
  const prevStatus = useRef<Map<string, Doc["status"]>>(new Map());
  useEffect(() => {
    for (const d of documents) {
      const before = prevStatus.current.get(d.id);
      if (before === "processing" && d.status === "ready" && !d.error) notify(`"${d.name}" is ready (v${d.version}).`);
      if (before === "processing" && d.status === "failed") notify(`"${d.name}" failed: ${d.error ?? "unknown error"}`, "error");
      if (before === "processing" && d.status === "ready" && d.error) notify(d.error, "error");
    }
    prevStatus.current = new Map(documents.map((d) => [d.id, d.status]));
    // Keep polling a little after "ready" so the overview (generated afterwards) shows up.
    const needsPoll = documents.some((d) => d.status === "processing" || (d.status === "ready" && !d.summary && Date.now() - d.updatedAt < 60_000));
    if (!needsPoll) return;
    const t = setTimeout(() => void refreshDocs(), 2000);
    return () => clearTimeout(t);
  }, [documents, refreshDocs, notify]);

  const onConversationStarted = useCallback(
    (id: string) => {
      setConversationId(id);
      void refreshConversations();
    },
    [refreshConversations],
  );
  const onAnswered = useCallback(() => {
    void refreshConversations();
  }, [refreshConversations]);

  return (
    <div className="flex h-full flex-col">
      <header className="flex items-center justify-between border-b border-slate-200 bg-white px-4 py-2">
        <div className="flex items-center gap-2">
          <button
            className="rounded px-2 py-1 text-slate-600 hover:bg-slate-100 md:hidden"
            onClick={() => setSidebarOpen((o) => !o)}
            aria-label="Toggle sidebar"
          >
            ☰
          </button>
          <span className="font-semibold">DocChat</span>
        </div>
        <div className="flex items-center gap-1 text-sm text-slate-600">
          <span className="hidden px-2 sm:inline">{user.email}</span>
          <button onClick={() => setShowSettings(true)} className="rounded px-2 py-1 hover:bg-slate-100">
            Account
          </button>
          <button
            onClick={async () => {
              await api.logout();
              router.replace("/login");
            }}
            className="rounded px-2 py-1 hover:bg-slate-100"
          >
            Sign out
          </button>
        </div>
      </header>

      <div className="flex min-h-0 flex-1">
        <aside
          className={`${sidebarOpen ? "flex" : "hidden"} w-80 shrink-0 flex-col border-r border-slate-200 bg-slate-50 md:flex`}
        >
          <div className="max-h-[40%] shrink-0 overflow-y-auto border-b border-slate-200 p-3">
            <button
              onClick={() => {
                setConversationId(null);
                setSidebarOpen(false);
              }}
              className="mb-2 w-full rounded-lg bg-indigo-600 px-3 py-2 text-sm font-medium text-white hover:bg-indigo-700"
            >
              + New chat
            </button>
            <ul className="space-y-0.5">
              {conversations.map((c) => (
                <li key={c.id} className="group flex items-center">
                  <button
                    onClick={() => {
                      setConversationId(c.id);
                      setSidebarOpen(false);
                    }}
                    className={`min-w-0 flex-1 truncate rounded px-2 py-1.5 text-left text-sm ${
                      c.id === conversationId ? "bg-white font-medium shadow-sm" : "text-slate-700 hover:bg-white"
                    }`}
                    title={c.title}
                  >
                    {c.title}
                  </button>
                  <button
                    onClick={async () => {
                      await api.deleteConversation(c.id);
                      if (c.id === conversationId) setConversationId(null);
                      void refreshConversations();
                    }}
                    className="ml-1 hidden rounded px-1.5 text-xs text-slate-400 hover:bg-red-50 hover:text-red-600 group-hover:block"
                    aria-label={`Delete conversation ${c.title}`}
                    title="Delete conversation"
                  >
                    ✕
                  </button>
                </li>
              ))}
            </ul>
          </div>
          <DocumentsPanel
            documents={documents}
            refresh={refreshDocs}
            notify={notify}
            scope={scope}
            setScope={setScope}
            onAsk={(text) => {
              setConversationId(null);
              setQueued({ text, nonce: Date.now() });
              setSidebarOpen(false);
            }}
          />
        </aside>

        <main className="flex min-w-0 flex-1 flex-col">
          <ChatView
            conversationId={conversationId}
            onConversationStarted={onConversationStarted}
            onAnswered={onAnswered}
            documents={documents}
            scope={scope}
            queued={queued}
          />
        </main>
      </div>

      <div className="pointer-events-none fixed bottom-4 right-4 z-50 flex w-80 flex-col gap-2">
        {toasts.map((t) => (
          <div
            key={t.id}
            role="status"
            className={`pointer-events-auto rounded-lg px-3 py-2 text-sm shadow-lg ${
              t.kind === "error" ? "bg-red-600 text-white" : "bg-slate-800 text-white"
            }`}
          >
            {t.msg}
          </div>
        ))}
      </div>

      {showSettings && <AccountDialog email={user.email} onClose={() => setShowSettings(false)} />}
    </div>
  );
}

function AccountDialog({ email, onClose }: { email: string; onClose: () => void }) {
  const router = useRouter();
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4" onClick={onClose}>
      <div role="dialog" aria-modal="true" className="w-full max-w-md rounded-xl bg-white p-5 shadow-xl" onClick={(e) => e.stopPropagation()}>
        <h2 className="text-lg font-medium">Account</h2>
        <p className="mt-1 text-sm text-slate-600">Signed in as {email}</p>
        <div className="mt-5 rounded-lg border border-red-200 p-4">
          <h3 className="text-sm font-medium text-red-800">Delete account</h3>
          <p className="mt-1 text-xs text-slate-600">
            Permanently deletes your account, all documents, all extracted text and all conversations. This can&apos;t be undone.
          </p>
          <form
            className="mt-3 flex gap-2"
            onSubmit={async (e) => {
              e.preventDefault();
              setBusy(true);
              setError(null);
              try {
                await api.deleteAccount(password);
                router.replace("/signup");
              } catch (err) {
                setError((err as Error).message);
                setBusy(false);
              }
            }}
          >
            <input
              type="password"
              required
              placeholder="Confirm password"
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="min-w-0 flex-1 rounded-md border border-slate-300 px-3 py-1.5 text-sm"
            />
            <button disabled={busy} className="rounded-md bg-red-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-red-700 disabled:opacity-60">
              Delete
            </button>
          </form>
          {error && <p className="mt-2 text-xs text-red-700">{error}</p>}
        </div>
        <div className="mt-4 text-right">
          <button onClick={onClose} className="rounded px-3 py-1.5 text-sm hover:bg-slate-100">
            Close
          </button>
        </div>
      </div>
    </div>
  );
}
