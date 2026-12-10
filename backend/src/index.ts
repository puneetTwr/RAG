import { createApp } from "./app.js";
import { config } from "./config.js";
import { getDb } from "./db/index.js";
import { purgeExpiredSessions } from "./db/users.js";

const db = getDb();
purgeExpiredSessions(db);

const app = createApp();
app.listen(config.port, () => {
  console.log(`[api] listening on http://localhost:${config.port}`);
});
