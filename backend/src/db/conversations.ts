import crypto from "node:crypto";
import { tx, type DB } from "./index.js";

export interface ConversationRow {
  id: string;
  user_id: string;
  title: string;
  created_at: number;
  updated_at: number;
}

export type MessageStatus = "ok" | "not_found" | "unverified" | "error" | "redacted";

export interface MessageRow {
  id: string;
  conversation_id: string;
  role: "user" | "assistant";
  content: string;
  answer: string | null;
  status: MessageStatus;
  created_at: number;
}

export function listConversations(db: DB, userId: string): ConversationRow[] {
  return db
    .prepare("SELECT * FROM conversations WHERE user_id = ? ORDER BY updated_at DESC LIMIT 200")
    .all(userId) as unknown as ConversationRow[];
}

export function getConversation(db: DB, userId: string, id: string): ConversationRow | undefined {
  return db.prepare("SELECT * FROM conversations WHERE id = ? AND user_id = ?").get(id, userId) as
    | ConversationRow
    | undefined;
}

export function createConversation(db: DB, userId: string, title: string): ConversationRow {
  const now = Date.now();
  const id = crypto.randomUUID();
  db.prepare("INSERT INTO conversations (id, user_id, title, created_at, updated_at) VALUES (?, ?, ?, ?, ?)").run(
    id,
    userId,
    title,
    now,
    now,
  );
  return getConversation(db, userId, id)!;
}

export function deleteConversation(db: DB, userId: string, id: string): boolean {
  const res = db.prepare("DELETE FROM conversations WHERE id = ? AND user_id = ?").run(id, userId);
  return Number(res.changes) > 0;
}

export function listMessages(db: DB, conversationId: string): MessageRow[] {
  return db
    .prepare("SELECT * FROM messages WHERE conversation_id = ? ORDER BY created_at, rowid")
    .all(conversationId) as unknown as MessageRow[];
}

export function addMessage(
  db: DB,
  m: {
    conversationId: string;
    role: "user" | "assistant";
    content: string;
    answer?: unknown;
    status?: MessageStatus;
    sourceDocumentIds?: string[];
  },
): MessageRow {
  return tx(db, () => {
    const id = crypto.randomUUID();
    const now = Date.now();
    db.prepare(
      "INSERT INTO messages (id, conversation_id, role, content, answer, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
    ).run(
      id,
      m.conversationId,
      m.role,
      m.content,
      m.answer === undefined ? null : JSON.stringify(m.answer),
      m.status ?? "ok",
      now,
    );
    const link = db.prepare("INSERT OR IGNORE INTO message_sources (message_id, document_id) VALUES (?, ?)");
    for (const docId of new Set(m.sourceDocumentIds ?? [])) link.run(id, docId);
    db.prepare("UPDATE conversations SET updated_at = ? WHERE id = ?").run(now, m.conversationId);
    return db.prepare("SELECT * FROM messages WHERE id = ?").get(id) as unknown as MessageRow;
  });
}
