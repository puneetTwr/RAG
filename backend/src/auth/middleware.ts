import type { NextFunction, Request, Response } from "express";
import { config } from "../config.js";
import { getDb } from "../db/index.js";
import { userForSession } from "../db/users.js";
import { HttpError } from "../lib/http.js";

export const SESSION_COOKIE = "session";

export interface AuthedUser {
  id: string;
  email: string;
}

declare module "express-serve-static-core" {
  interface Request {
    user?: AuthedUser;
  }
}

export function requireAuth(req: Request, _res: Response, next: NextFunction): void {
  const token = req.cookies?.[SESSION_COOKIE] as string | undefined;
  const user = token ? userForSession(getDb(), token) : undefined;
  if (!user) return next(new HttpError(401, "Please sign in."));
  req.user = user;
  next();
}

/** Narrowing helper for handlers mounted behind requireAuth. */
export function currentUser(req: Request): AuthedUser {
  if (!req.user) throw new HttpError(401, "Please sign in.");
  return req.user;
}

/**
 * CSRF defence for cookie auth: state-changing requests must come from our own
 * web origin. Cookies are also SameSite=Lax, this is a second layer.
 */
export function checkOrigin(req: Request, _res: Response, next: NextFunction): void {
  if (["GET", "HEAD", "OPTIONS"].includes(req.method)) return next();
  const origin = req.get("origin");
  // Requests proxied by Next.js rewrites keep the browser's Origin header.
  // Non-browser clients (curl, tests) send none; they can't carry a victim's cookie.
  if (origin && origin !== config.webOrigin) {
    return next(new HttpError(403, "Cross-origin request blocked."));
  }
  next();
}
