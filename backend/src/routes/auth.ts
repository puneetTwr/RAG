import bcrypt from "bcryptjs";
import { Router, type Response } from "express";
import { rateLimit } from "express-rate-limit";
import { z } from "zod";
import { SESSION_COOKIE, currentUser, requireAuth } from "../auth/middleware.js";
import { config } from "../config.js";
import { getDb } from "../db/index.js";
import { createSession, createUser, deleteSession, deleteUser, findUserByEmail } from "../db/users.js";
import { HttpError } from "../lib/http.js";

const credentials = z.object({
  email: z.string().trim().toLowerCase().email("Enter a valid email address.").max(254),
  password: z.string().min(8, "Password must be at least 8 characters.").max(200),
});

// Slows down credential stuffing / brute force. Per IP.
const authLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 30, standardHeaders: true, legacyHeaders: false });

// A fixed hash to compare against when the email doesn't exist, so response
// time doesn't reveal which emails have accounts.
const DUMMY_HASH = bcrypt.hashSync("not-a-real-password", 10);

function startSession(res: Response, userId: string) {
  const { token, expiresAt } = createSession(getDb(), userId, config.sessionTtlDays * 24 * 60 * 60 * 1000);
  res.cookie(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: config.cookieSecure,
    path: "/",
    expires: new Date(expiresAt),
  });
}

export const authRouter = Router();

authRouter.post("/signup", authLimiter, async (req, res) => {
  const { email, password } = credentials.parse(req.body);
  const db = getDb();
  if (findUserByEmail(db, email)) throw new HttpError(409, "An account with this email already exists.");
  const user = createUser(db, email, await bcrypt.hash(password, 12));
  startSession(res, user.id);
  res.status(201).json({ user: { id: user.id, email: user.email } });
});

authRouter.post("/login", authLimiter, async (req, res) => {
  const { email, password } = credentials.extend({ password: z.string().min(1).max(200) }).parse(req.body);
  const user = findUserByEmail(getDb(), email);
  const ok = await bcrypt.compare(password, user?.password_hash ?? DUMMY_HASH);
  if (!user || !ok) throw new HttpError(401, "Email or password is incorrect.");
  startSession(res, user.id);
  res.json({ user: { id: user.id, email: user.email } });
});

authRouter.post("/logout", (req, res) => {
  const token = req.cookies?.[SESSION_COOKIE] as string | undefined;
  if (token) deleteSession(getDb(), token);
  res.clearCookie(SESSION_COOKIE, { path: "/" });
  res.json({ ok: true });
});

authRouter.get("/me", requireAuth, (req, res) => {
  res.json({ user: currentUser(req) });
});

/** Permanently deletes the account and all of its documents, chunks and chats. */
authRouter.delete("/account", requireAuth, async (req, res) => {
  const { password } = z.object({ password: z.string().min(1) }).parse(req.body);
  const db = getDb();
  const me = currentUser(req);
  const user = findUserByEmail(db, me.email);
  if (!user || !(await bcrypt.compare(password, user.password_hash))) {
    throw new HttpError(401, "Password is incorrect.");
  }
  deleteUser(db, me.id);
  res.clearCookie(SESSION_COOKIE, { path: "/" });
  res.json({ ok: true });
});
