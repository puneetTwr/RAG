import request from "supertest";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// Claude is mocked: these tests cover auth, isolation, versioning and deletion.
vi.mock("./llm/summarize.js", () => ({ summarizeDocument: vi.fn(async () => null) }));
vi.mock("./llm/rewrite.js", () => ({ standaloneQuery: vi.fn(async (q: string) => q) }));
vi.mock("./llm/answer.js", async (orig) => {
  const real = await orig<typeof import("./llm/answer.js")>();
  return {
    ...real,
    // Echo the top passage back as a fully cited answer.
    generateAnswer: vi.fn(async (_q: string, passages: import("./retrieval/search.js").Passage[], _h: unknown, onText: (t: string) => void) => {
      const p = passages[0]!;
      onText(p.text);
      return {
        segments: [{ text: p.text, sources: [1] }],
        sources: [
          { n: 1, chunkId: p.chunkId, documentId: p.documentId, documentName: p.documentName, version: p.version, pageStart: p.pageStart, pageEnd: p.pageEnd, quotes: [p.text] },
        ],
        status: "ok" as const,
      };
    }),
  };
});

import { createApp } from "./app.js";
import { openDb, setDb, type DB } from "./db/index.js";
import { drainIngestQueue } from "./ingest/pipeline.js";
import { searchPassages } from "./retrieval/search.js";

const app = createApp();
let db: DB;

async function signup(email: string) {
  const agent = request.agent(app);
  const res = await agent.post("/api/auth/signup").send({ email, password: "correct horse battery" });
  expect(res.status).toBe(201);
  return { agent, id: res.body.user.id as string };
}

async function uploadText(agent: request.Agent, name: string, text: string, replaceDocumentId?: string) {
  const req = agent.post("/api/documents");
  if (replaceDocumentId) req.field("replaceDocumentId", replaceDocumentId);
  const res = await req.attach("file", Buffer.from(text), name);
  expect(res.status).toBe(202);
  await drainIngestQueue();
  return res.body as { document: { id: string; version: number }; replaced: boolean };
}

function parseSse(text: string) {
  return text
    .trim()
    .split("\n\n")
    .map((block) => {
      const event = /^event: (.*)$/m.exec(block)?.[1];
      const data = /^data: (.*)$/m.exec(block)?.[1];
      return { event, data: data ? JSON.parse(data) : null };
    });
}

beforeAll(async () => {
  // Load the embedding model once (downloads on first run).
  setDb(openDb(":memory:"));
}, 300_000);

beforeEach(() => {
  db = openDb(":memory:");
  setDb(db);
});

describe("auth", () => {
  it("signs up, reads /me, logs out", async () => {
    const { agent } = await signup("a@example.com");
    expect((await agent.get("/api/auth/me")).body.user.email).toBe("a@example.com");
    await agent.post("/api/auth/logout");
    expect((await agent.get("/api/auth/me")).status).toBe(401);
  });

  it("rejects duplicate emails, bad passwords and cross-origin posts", async () => {
    await signup("a@example.com");
    expect((await request(app).post("/api/auth/signup").send({ email: "A@example.com", password: "whatever123" })).status).toBe(409);
    expect((await request(app).post("/api/auth/login").send({ email: "a@example.com", password: "wrong" })).status).toBe(401);
    expect((await request(app).post("/api/auth/signup").send({ email: "b@example.com", password: "short" })).status).toBe(400);
    expect(
      (await request(app).post("/api/auth/login").set("Origin", "https://evil.example").send({ email: "a@example.com", password: "x" }))
        .status,
    ).toBe(403);
  });

  it("requires auth for documents and chat", async () => {
    expect((await request(app).get("/api/documents")).status).toBe(401);
    expect((await request(app).post("/api/chat/ask").send({ question: "hi" })).status).toBe(401);
  });
});

describe("documents", () => {
  it("keeps each user's documents, passages and search results private", async () => {
    const alice = await signup("alice@example.com");
    const bob = await signup("bob@example.com");
    const { document } = await uploadText(alice.agent, "secret.txt", "The launch code for project Falcon is 7781.");

    expect((await bob.agent.get("/api/documents")).body.documents).toHaveLength(0);
    expect((await bob.agent.get(`/api/documents/${document.id}`)).status).toBe(404);
    expect((await bob.agent.delete(`/api/documents/${document.id}`)).status).toBe(404);
    const chunk = db.prepare("SELECT rowid FROM chunks LIMIT 1").get() as { rowid: number };
    expect((await bob.agent.get(`/api/passages/${chunk.rowid}`)).status).toBe(404);
    expect((await searchPassages(db, bob.id, "Falcon launch code")).passages).toHaveLength(0);
    // Bob can't even scope a question to Alice's document.
    await uploadText(bob.agent, "mine.txt", "Bob's grocery list: apples.");
    const ask = await bob.agent.post("/api/chat/ask").send({ question: "launch code?", documentIds: [document.id] });
    expect(ask.status).toBe(400);

    const mine = await searchPassages(db, alice.id, "Falcon launch code");
    expect(mine.passages[0]?.text).toContain("7781");
  }, 120_000);

  it("re-uploading the same name replaces the old version everywhere", async () => {
    const { agent, id } = await signup("v@example.com");
    const first = await uploadText(agent, "Policy.txt", "The refund window is 14 days.");
    const second = await uploadText(agent, "policy.TXT", "The refund window is 30 days.");
    expect(second.replaced).toBe(true);
    expect(second.document.id).toBe(first.document.id);

    const docs = (await agent.get("/api/documents")).body.documents;
    expect(docs).toHaveLength(1);
    expect(docs[0]).toMatchObject({ version: 2, status: "ready" });

    const res = await searchPassages(db, id, "refund window days");
    expect(res.passages.map((p) => p.text).join(" ")).not.toContain("14 days");
    expect(res.passages[0]!.text).toContain("30 days");
    const rows = db.prepare("SELECT COUNT(*) AS n FROM chunks WHERE text LIKE '%14 days%'").get() as { n: number };
    expect(rows.n).toBe(0);
    const fts = db.prepare("SELECT COUNT(*) AS n FROM chunks_fts WHERE chunks_fts MATCH '\"14\"'").get() as { n: number };
    expect(fts.n).toBe(0);
  }, 120_000);

  it("explicit replace works with a different filename; a broken new version rolls back", async () => {
    const { agent } = await signup("r@example.com");
    const { document } = await uploadText(agent, "contract-v1.txt", "Term: 12 months.");
    const v2 = await uploadText(agent, "contract-v2.txt", "Term: 24 months.", document.id);
    expect(v2.document).toMatchObject({ id: document.id, version: 2 });

    // A file that can't be parsed as PDF must not destroy the working version.
    await uploadText(agent, "contract-v3.pdf", "not really a pdf", document.id);
    const doc = (await agent.get(`/api/documents/${document.id}`)).body.document;
    expect(doc).toMatchObject({ version: 2, status: "ready" });
    expect(doc.error).toMatch(/Still using version 2/);
  }, 120_000);

  it("rejects unsupported and empty files", async () => {
    const { agent } = await signup("u@example.com");
    expect((await agent.post("/api/documents").attach("file", Buffer.from("x"), "a.exe")).status).toBe(415);
    expect((await agent.post("/api/documents").attach("file", Buffer.alloc(0), "a.txt")).status).toBe(422);
  });
});

describe("chat", () => {
  it("streams a cited answer and stores it", async () => {
    const { agent } = await signup("c@example.com");
    await uploadText(agent, "handbook.txt", "Employees get 25 days of paid annual leave per year.");
    const res = await agent.post("/api/chat/ask").send({ question: "How many days of annual leave?" }).buffer(true);
    expect(res.status).toBe(200);
    const events = parseSse(res.text);
    expect(events.map((e) => e.event)).toEqual(["meta", "status", "status", "delta", "done"]);
    const done = events.at(-1)!.data.message;
    expect(done.status).toBe("ok");
    expect(done.answer.sources[0]).toMatchObject({ documentName: "handbook.txt", outdated: false });

    const conv = await agent.get(`/api/chat/conversations/${events[0]!.data.conversationId}`);
    expect(conv.body.messages.map((m: { role: string }) => m.role)).toEqual(["user", "assistant"]);
  }, 120_000);

  it("answers 'not found' without calling the model when nothing matches", async () => {
    const { generateAnswer } = await import("./llm/answer.js");
    vi.mocked(generateAnswer).mockClear();
    const { agent } = await signup("n@example.com");
    await uploadText(agent, "recipes.txt", "Mix flour, sugar and butter. Bake for twenty minutes.");
    const res = await agent.post("/api/chat/ask").send({ question: "Quantum chromodynamics gluon confinement" }).buffer(true);
    const done = parseSse(res.text).at(-1)!;
    expect(done.data.message.status).toBe("not_found");
    expect(generateAnswer).not.toHaveBeenCalled();
  }, 120_000);

  it("marks sources outdated after a new version, and redacts answers when the document is deleted", async () => {
    const { agent } = await signup("d@example.com");
    const { document } = await uploadText(agent, "prices.txt", "The Pro plan costs 49 dollars per month.");
    const res = await agent.post("/api/chat/ask").send({ question: "How much is the Pro plan?" }).buffer(true);
    const convId = parseSse(res.text)[0]!.data.conversationId as string;

    await uploadText(agent, "prices.txt", "The Pro plan costs 59 dollars per month.");
    let msgs = (await agent.get(`/api/chat/conversations/${convId}`)).body.messages;
    expect(msgs[1].answer.sources[0].outdated).toBe(true);

    expect((await agent.delete(`/api/documents/${document.id}`)).status).toBe(200);
    msgs = (await agent.get(`/api/chat/conversations/${convId}`)).body.messages;
    expect(msgs[1]).toMatchObject({ status: "redacted", answer: null });
    expect(msgs[1].content).not.toContain("49");
    const left = db.prepare("SELECT (SELECT COUNT(*) FROM chunks) + (SELECT COUNT(*) FROM chunks_fts) AS n").get() as { n: number };
    expect(left.n).toBe(0);
  }, 120_000);

  it("deleting the account removes all of the user's data", async () => {
    const { agent } = await signup("gone@example.com");
    await uploadText(agent, "notes.txt", "Private notes about the merger.");
    await agent.post("/api/chat/ask").send({ question: "What about the merger?" }).buffer(true);
    expect((await agent.delete("/api/auth/account").send({ password: "correct horse battery" })).status).toBe(200);
    for (const table of ["users", "sessions", "documents", "chunks", "chunks_fts", "conversations", "messages", "message_sources"]) {
      const { n } = db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number };
      expect(n, table).toBe(0);
    }
  }, 120_000);
});
