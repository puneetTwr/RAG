import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { config } from "../config.js";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id            TEXT PRIMARY KEY,
  email         TEXT NOT NULL UNIQUE COLLATE NOCASE,
  password_hash TEXT NOT NULL,
  created_at    INTEGER NOT NULL
);

-- Opaque session tokens; only a SHA-256 of the token is stored.
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS sessions_user ON sessions(user_id);

-- One row per logical document. "version" is the CURRENT version number.
-- Only chunks whose version equals documents.version, on a document whose status
-- is 'ready', are ever retrievable.
CREATE TABLE IF NOT EXISTS documents (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name        TEXT NOT NULL,
  name_key    TEXT NOT NULL,             -- lower-cased name, used to detect re-uploads
  version     INTEGER NOT NULL DEFAULT 1,
  status      TEXT NOT NULL CHECK (status IN ('processing','ready','failed')),
  error       TEXT,                      -- last ingestion error, if any
  mime        TEXT NOT NULL,
  size_bytes  INTEGER NOT NULL,
  page_count  INTEGER,
  chunk_count INTEGER NOT NULL DEFAULT 0,
  summary     TEXT,                      -- JSON: { summary, topics[], questions[] }
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS documents_user ON documents(user_id);
CREATE UNIQUE INDEX IF NOT EXISTS documents_user_name ON documents(user_id, name_key);

CREATE TABLE IF NOT EXISTS chunks (
  rowid       INTEGER PRIMARY KEY,
  document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  user_id     TEXT NOT NULL,
  version     INTEGER NOT NULL,
  ordinal     INTEGER NOT NULL,
  page_start  INTEGER,
  page_end    INTEGER,
  text        TEXT NOT NULL,
  embedding   BLOB NOT NULL              -- Float32Array, L2-normalised
);
CREATE INDEX IF NOT EXISTS chunks_user ON chunks(user_id);
CREATE INDEX IF NOT EXISTS chunks_doc ON chunks(document_id, version);

-- Keyword index. External-content FTS5 kept in sync by triggers, so deleting a
-- chunk (directly or via cascade) also removes it from the keyword index.
CREATE VIRTUAL TABLE IF NOT EXISTS chunks_fts USING fts5(
  text, content='chunks', content_rowid='rowid', tokenize='porter unicode61'
);
CREATE TRIGGER IF NOT EXISTS chunks_ai AFTER INSERT ON chunks BEGIN
  INSERT INTO chunks_fts(rowid, text) VALUES (new.rowid, new.text);
END;
CREATE TRIGGER IF NOT EXISTS chunks_ad AFTER DELETE ON chunks BEGIN
  INSERT INTO chunks_fts(chunks_fts, rowid, text) VALUES ('delete', old.rowid, old.text);
END;

CREATE TABLE IF NOT EXISTS conversations (
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title      TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS conversations_user ON conversations(user_id, updated_at);

CREATE TABLE IF NOT EXISTS messages (
  id              TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  role            TEXT NOT NULL CHECK (role IN ('user','assistant')),
  content         TEXT NOT NULL,         -- plain text
  answer          TEXT,                  -- JSON: structured answer with citations (assistant only)
  status          TEXT NOT NULL DEFAULT 'ok' CHECK (status IN ('ok','not_found','unverified','error','redacted')),
  created_at      INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS messages_conv ON messages(conversation_id, created_at);

-- Which documents an assistant message drew on, so deleting a document can
-- redact every answer that quoted it.
CREATE TABLE IF NOT EXISTS message_sources (
  message_id  TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  document_id TEXT NOT NULL,
  PRIMARY KEY (message_id, document_id)
);
CREATE INDEX IF NOT EXISTS message_sources_doc ON message_sources(document_id);
`;

export type DB = DatabaseSync;

export function openDb(file?: string): DB {
  const target = file ?? path.join(config.dataDir, "app.db");
  if (target !== ":memory:") fs.mkdirSync(path.dirname(target), { recursive: true });
  const db = new DatabaseSync(target);
  db.exec("PRAGMA journal_mode = WAL;");
  db.exec("PRAGMA foreign_keys = ON;");
  db.exec("PRAGMA busy_timeout = 5000;");
  // Overwrite freed pages so deleted document text doesn't linger in the file.
  db.exec("PRAGMA secure_delete = ON;");
  db.exec(SCHEMA);
  return db;
}

/** Run fn inside a transaction; rolls back on throw. */
export function tx<T>(db: DB, fn: () => T): T {
  db.exec("BEGIN IMMEDIATE");
  try {
    const out = fn();
    db.exec("COMMIT");
    return out;
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}

let shared: DB | undefined;
export function getDb(): DB {
  shared ??= openDb();
  return shared;
}
/** For tests: swap in a fresh database. */
export function setDb(db: DB): void {
  shared = db;
}
