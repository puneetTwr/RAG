import cookieParser from "cookie-parser";
import express from "express";
import helmet from "helmet";
import { checkOrigin } from "./auth/middleware.js";
import { errorHandler } from "./lib/http.js";
import { authRouter } from "./routes/auth.js";
import { chatRouter } from "./routes/chat.js";
import { documentsRouter, passagesRouter } from "./routes/documents.js";

export function createApp() {
  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", "loopback");
  app.use(helmet());
  app.use(express.json({ limit: "100kb" }));
  app.use(cookieParser());
  app.use(checkOrigin);

  app.get("/api/health", (_req, res) => {
    res.json({ ok: true });
  });
  app.use("/api/auth", authRouter);
  app.use("/api/documents", documentsRouter);
  app.use("/api/passages", passagesRouter);
  app.use("/api/chat", chatRouter);

  app.use("/api", (_req, res) => {
    res.status(404).json({ error: "Not found" });
  });
  app.use(errorHandler);
  return app;
}
