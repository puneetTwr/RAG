import crypto from "node:crypto";
import type { DB } from "./index.js";

export interface UserRow {
  id: string;
  email: string;
  password_hash: string;
  created_at: number;
}

export function createUser(db: DB, email: string, passwordHash: string): UserRow {
  const row: UserRow = {
    id: crypto.randomUUID(),
    email,
    password_hash: passwordHash,
    created_at: Date.now(),
  };
  db.prepare("INSERT INTO users (id, email, password_hash, created_at) VALUES (?, ?, ?, ?)").run(
    row.id,
    row.email,
    row.password_hash,
    row.created_at,
  );
  return row;
}

export function findUserByEmail(db: DB, email: string): UserRow | undefined {
  return db.prepare("SELECT * FROM users WHERE email = ?").get(email) as UserRow | undefined;
}

export function findUserById(db: DB, id: string): UserRow | undefined {
  return db.prepare("SELECT * FROM users WHERE id = ?").get(id) as UserRow | undefined;
}

/** Deletes the user and, via ON DELETE CASCADE, every document, chunk, conversation and session. */
export function deleteUser(db: DB, id: string): void {
  // message_sources rows cascade from messages; chunks cascade from documents
  // and the FTS trigger removes their keyword-index entries.
  db.prepare("DELETE FROM users WHERE id = ?").run(id);
}

const hashToken = (token: string) => crypto.createHash("sha256").update(token).digest("hex");

export function createSession(db: DB, userId: string, ttlMs: number): { token: string; expiresAt: number } {
  const token = crypto.randomBytes(32).toString("base64url");
  const expiresAt = Date.now() + ttlMs;
  db.prepare("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)").run(
    hashToken(token),
    userId,
    expiresAt,
  );
  return { token, expiresAt };
}

export function userForSession(db: DB, token: string): { id: string; email: string } | undefined {
  const row = db
    .prepare(
      `SELECT u.id, u.email, s.expires_at FROM sessions s JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = ?`,
    )
    .get(hashToken(token)) as { id: string; email: string; expires_at: number } | undefined;
  if (!row) return undefined;
  if (row.expires_at < Date.now()) {
    deleteSession(db, token);
    return undefined;
  }
  return { id: row.id, email: row.email };
}

export function deleteSession(db: DB, token: string): void {
  db.prepare("DELETE FROM sessions WHERE token_hash = ?").run(hashToken(token));
}

export function purgeExpiredSessions(db: DB): void {
  db.prepare("DELETE FROM sessions WHERE expires_at < ?").run(Date.now());
}
