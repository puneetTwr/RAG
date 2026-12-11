// Typed client for the Express API (proxied at /api by next.config.ts).

export interface User {
  id: string;
  email: string;
}

export interface DocumentSummary {
  summary: string;
  topics: string[];
  suggested_questions: string[];
  ai_instructions_found: boolean;
}

export interface Doc {
  id: string;
  name: string;
  version: number;
  status: "processing" | "ready" | "failed";
  error: string | null;
  mime: string;
  sizeBytes: number;
  pageCount: number | null;
  chunkCount: number;
  summary: DocumentSummary | null;
  createdAt: number;
  updatedAt: number;
}

export interface AnswerSource {
  n: number;
  chunkId: number;
  documentId: string;
  documentName: string;
  version: number;
  pageStart: number | null;
  pageEnd: number | null;
  quotes: string[];
  outdated?: boolean;
}

export interface AnswerSegment {
  text: string;
  sources: number[];
}

export interface StructuredAnswer {
  segments: AnswerSegment[];
  sources: AnswerSource[];
  status: "ok" | "not_found" | "unverified";
}

export type MessageStatus = "ok" | "not_found" | "unverified" | "error" | "redacted";

export interface Message {
  id: string;
  role: "user" | "assistant";
  content: string;
  status: MessageStatus;
  answer: StructuredAnswer | null;
  createdAt: number;
}

export interface Conversation {
  id: string;
  title: string;
  updatedAt: number;
}

export interface Passage {
  documentId: string;
  documentName: string;
  version: number;
  current: boolean;
  pageStart: number | null;
  pageEnd: number | null;
  text: string;
}

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(`/api${path}`, {
    ...init,
    credentials: "same-origin",
    headers: init.body instanceof FormData ? init.headers : { "Content-Type": "application/json", ...init.headers },
  });
  const data = (await res.json().catch(() => ({}))) as { error?: string };
  if (!res.ok) throw new ApiError(res.status, data.error ?? `Request failed (${res.status})`);
  return data as T;
}

const json = (body: unknown) => JSON.stringify(body);

export const api = {
  me: () => request<{ user: User }>("/auth/me"),
  signup: (email: string, password: string) =>
    request<{ user: User }>("/auth/signup", { method: "POST", body: json({ email, password }) }),
  login: (email: string, password: string) =>
    request<{ user: User }>("/auth/login", { method: "POST", body: json({ email, password }) }),
  logout: () => request<{ ok: true }>("/auth/logout", { method: "POST" }),
  deleteAccount: (password: string) =>
    request<{ ok: true }>("/auth/account", { method: "DELETE", body: json({ password }) }),

  documents: () => request<{ documents: Doc[] }>("/documents"),
  upload: (file: File, replaceDocumentId?: string) => {
    const form = new FormData();
    if (replaceDocumentId) form.append("replaceDocumentId", replaceDocumentId);
    form.append("file", file);
    return request<{ document: Doc; replaced: boolean }>("/documents", { method: "POST", body: form });
  },
  deleteDocument: (id: string) => request<{ ok: true }>(`/documents/${id}`, { method: "DELETE" }),
  passage: (chunkId: number) => request<{ passage: Passage }>(`/passages/${chunkId}`),

  conversations: () => request<{ conversations: Conversation[] }>("/chat/conversations"),
  conversation: (id: string) =>
    request<{ conversation: Conversation; messages: Message[] }>(`/chat/conversations/${id}`),
  deleteConversation: (id: string) => request<{ ok: true }>(`/chat/conversations/${id}`, { method: "DELETE" }),
};

export type AskEvent =
  | { event: "meta"; data: { conversationId: string; title: string } }
  | { event: "status"; data: { stage: "searching" | "writing" } }
  | { event: "delta"; data: { text: string } }
  | { event: "done"; data: { message: Message } }
  | { event: "error"; data: { error: string; messageId?: string } };

/** POST a question and yield Server-Sent Events as they arrive. */
export async function* ask(
  body: { question: string; conversationId?: string; documentIds?: string[] },
  signal?: AbortSignal,
): AsyncGenerator<AskEvent> {
  const res = await fetch("/api/chat/ask", {
    method: "POST",
    credentials: "same-origin",
    headers: { "Content-Type": "application/json", Accept: "text/event-stream" },
    body: JSON.stringify(body),
    signal,
  });
  if (!res.ok || !res.body) {
    const data = (await res.json().catch(() => ({}))) as { error?: string };
    throw new ApiError(res.status, data.error ?? `Request failed (${res.status})`);
  }
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += value;
    let sep: number;
    while ((sep = buffer.indexOf("\n\n")) !== -1) {
      const raw = buffer.slice(0, sep);
      buffer = buffer.slice(sep + 2);
      let event = "message";
      let data = "";
      for (const line of raw.split("\n")) {
        if (line.startsWith("event: ")) event = line.slice(7).trim();
        else if (line.startsWith("data: ")) data += line.slice(6);
      }
      if (data) yield { event, data: JSON.parse(data) } as AskEvent;
    }
  }
}

export function pageLabel(p: { pageStart: number | null; pageEnd: number | null }): string {
  if (p.pageStart === null) return "";
  return p.pageEnd !== null && p.pageEnd !== p.pageStart ? `pp. ${p.pageStart}–${p.pageEnd}` : `p. ${p.pageStart}`;
}

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}
