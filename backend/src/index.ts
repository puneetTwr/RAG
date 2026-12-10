import { createApp } from "./app.js";
import { config } from "./config.js";
import { getDb } from "./db/index.js";
import { purgeExpiredSessions } from "./db/users.js";
import { recoverInterrupted } from "./db/documents.js";
import { warmEmbeddings } from "./retrieval/embed.js";

const db = getDb();
purgeExpiredSessions(db);
const recovered = recoverInterrupted(db);
if (recovered) console.log(`[ingest] marked ${recovered} interrupted upload(s) as failed`);
warmEmbeddings();

const app = createApp();
app.listen(config.port, () => {
  console.log(`[api] listening on http://localhost:${config.port}`);
});
