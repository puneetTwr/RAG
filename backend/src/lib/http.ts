import type { NextFunction, Request, Response } from "express";
import { ZodError } from "zod";

/** An error whose message is safe to show to the user. */
export class HttpError extends Error {
  constructor(
    public status: number,
    message: string,
    public code?: string,
  ) {
    super(message);
  }
}

export function errorHandler(err: unknown, _req: Request, res: Response, _next: NextFunction): void {
  if (res.headersSent) {
    res.end();
    return;
  }
  if (err instanceof HttpError) {
    res.status(err.status).json({ error: err.message, code: err.code });
    return;
  }
  if (err instanceof ZodError) {
    const first = err.issues[0];
    res.status(400).json({ error: first ? `${first.path.join(".") || "input"}: ${first.message}` : "Invalid input" });
    return;
  }
  const maybe = err as { code?: string; message?: string };
  if (maybe?.code === "LIMIT_FILE_SIZE") {
    res.status(413).json({ error: "File is too large." });
    return;
  }
  // Never echo internal error details (they can contain document text or paths).
  console.error("[error]", maybe?.message ?? err);
  res.status(500).json({ error: "Something went wrong. Please try again." });
}
