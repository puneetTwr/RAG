import { REDACTED_ANSWER } from "./documents.js";
import type { DB } from "./index.js";

/** Redact a single message whose cited document no longer exists. */
export function deleteDocumentLinksAndRedact(db: DB, messageId: string): void {
  db.prepare("UPDATE messages SET content = ?, answer = NULL, status = 'redacted' WHERE id = ?").run(
    REDACTED_ANSWER,
    messageId,
  );
  db.prepare("DELETE FROM message_sources WHERE message_id = ?").run(messageId);
}
