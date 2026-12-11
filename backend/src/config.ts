import path from "node:path";

function num(name: string, fallback: number): number {
  const raw = process.env[name];
  if (!raw) return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n)) throw new Error(`Env ${name} must be a number, got "${raw}"`);
  return n;
}

/**
 * Which LLM answers questions. Explicit LLM_PROVIDER wins; otherwise use Gemini
 * only when a Gemini key is the sole key configured.
 */
function llmProvider(): "claude" | "gemini" {
  const raw = process.env.LLM_PROVIDER?.trim().toLowerCase();
  if (raw === "claude" || raw === "gemini") return raw;
  if (raw) throw new Error(`Env LLM_PROVIDER must be "claude" or "gemini", got "${raw}"`);
  const hasGemini = Boolean(process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY);
  return hasGemini && !process.env.ANTHROPIC_API_KEY ? "gemini" : "claude";
}

export const config = {
  port: num("PORT", 4000),
  dataDir: path.resolve(process.env.DATA_DIR ?? "./data"),
  webOrigin: process.env.WEB_ORIGIN ?? "http://localhost:3000",
  cookieSecure: process.env.COOKIE_SECURE === "true",
  sessionTtlDays: num("SESSION_TTL_DAYS", 14),

  answerModel: process.env.ANSWER_MODEL ?? "claude-opus-5-5",
  utilityModel: process.env.UTILITY_MODEL ?? "claude-opus-5-5",

  llmProvider: llmProvider(),
  /** Gemini models, used only when llmProvider is "gemini". */
  geminiModel: process.env.GEMINI_MODEL ?? "gemini-flash-latest",
  geminiUtilityModel: process.env.GEMINI_UTILITY_MODEL ?? process.env.GEMINI_MODEL ?? "gemini-flash-latest",

  embeddingModel: process.env.EMBEDDING_MODEL ?? "Xenova/bge-small-en-v1.5",

  limits: {
    maxFileBytes: num("MAX_FILE_MB", 25) * 1024 * 1024,
    maxDocsPerUser: num("MAX_DOCS_PER_USER", 100),
    maxQuestionChars: 2000,
  },

  retrieval: {
    /** How many candidates each retriever (vector, keyword) contributes before fusion. */
    candidates: 40,
    /** How many passages are sent to the model. */
    topK: 8,
    /**
     * If the best vector similarity is below this AND keyword search finds nothing,
     * we answer "not found" without calling the model at all.
     */
    minSimilarity: 0.5,
  },

  chunking: {
    targetChars: 1200,
    maxChars: 1800,
    overlapChars: 200,
  },
} as const;
