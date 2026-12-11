import { FinishReason, GoogleGenAI, type Content, type GenerateContentResponse } from "@google/genai";
import { config } from "../config.js";
import type { Passage } from "../retrieval/search.js";
import {
  NOT_FOUND,
  RefusalError,
  SYSTEM_PROMPT,
  assembleAnswer,
  citableBlocks,
  pageLabel,
  type RawSegment,
  type StructuredAnswer,
} from "./answer.js";
import type { Turn } from "./rewrite.js";

/**
 * Gemini provider. Gemini has no equivalent of Claude's search_result
 * citations, so the model cites block ids ("2.3" = passage 2, block 3) in a
 * JSON answer and the server looks the ids up. Quotes shown to the user are
 * always the passage's own text, never model-written, and ids that don't
 * exist are dropped, so an answer can't cite text it wasn't given.
 */

let client: GoogleGenAI | undefined;

export class MissingGeminiKeyError extends Error {}

export function getGemini(): GoogleGenAI {
  if (client) return client;
  const apiKey = process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY;
  if (!apiKey) throw new MissingGeminiKeyError("GEMINI_API_KEY is not set.");
  client = new GoogleGenAI({ apiKey });
  return client;
}

/** For tests. */
export function setGemini(c: GoogleGenAI | undefined): void {
  client = c;
}

const BLOCKED: ReadonlySet<string> = new Set([
  FinishReason.SAFETY,
  FinishReason.RECITATION,
  FinishReason.BLOCKLIST,
  FinishReason.PROHIBITED_CONTENT,
  FinishReason.SPII,
]);

/** Text of a response, or a RefusalError if Gemini blocked it. */
export function responseText(res: GenerateContentResponse): string {
  if (res.promptFeedback?.blockReason) throw new RefusalError("The model declined to answer this question.");
  const reason = res.candidates?.[0]?.finishReason;
  if (reason && BLOCKED.has(reason)) throw new RefusalError("The model declined to answer this question.");
  if (reason === FinishReason.MAX_TOKENS) throw new Error("Gemini response was cut off (MAX_TOKENS).");
  return res.text ?? "";
}

// ---------------------------------------------------------------- answers

const ANSWER_FORMAT = `
Output format (Gemini):
Each search result is a <passage> whose lines are numbered blocks like [2.3] (passage 2, block 3).
Reply with JSON: {"segments": [{"text": "...", "cites": ["2.3", ...]}, ...]}.
- Split the answer into segments of one sentence, bullet, or short paragraph each. The segment texts are joined in order to form the answer, so include spaces, newlines and Markdown (such as "- " for bullets) inside the text.
- "cites" lists the ids of the blocks that directly support that segment. Every factual claim must cite at least one block. Use [] only for segments with no factual claim.
- Never write block ids, passage numbers or quotation marks for citations inside "text".
- When the answer is not in the search results, the first segment's text starts with exactly "${NOT_FOUND}".`;

const ANSWER_SCHEMA = {
  type: "object",
  required: ["segments"],
  properties: {
    segments: {
      type: "array",
      items: {
        type: "object",
        required: ["text", "cites"],
        properties: {
          text: { type: "string" },
          cites: { type: "array", items: { type: "string", description: 'Block id such as "2.3".' } },
        },
      },
    },
  },
} as const;

/** Keep document text from closing our wrapper tags. */
function neutralize(text: string): string {
  return text.replace(/<\/?(passage|search_results|question)\b/gi, (m) => m.replace("<", "&lt;"));
}

/** Search results as numbered blocks, plus a lookup from block id to its exact text. */
export function renderPassages(passages: Passage[]): { prompt: string; blocks: Map<string, { passageIndex: number; text: string }> } {
  const blocks = new Map<string, { passageIndex: number; text: string }>();
  const parts = passages.map((p, i) => {
    const page = pageLabel(p);
    const title = page ? `${p.documentName} (${page})` : p.documentName;
    const lines = citableBlocks(p.text).map((text, j) => {
      const id = `${i + 1}.${j + 1}`;
      blocks.set(id, { passageIndex: i, text });
      return `[${id}] ${neutralize(text)}`;
    });
    return `<passage id="${i + 1}" title="${neutralize(title).replace(/"/g, "'")}">\n${lines.join("\n")}\n</passage>`;
  });
  return { prompt: `<search_results>\n${parts.join("\n")}\n</search_results>`, blocks };
}

/** Parse the model's JSON and keep only citations of blocks we actually sent. */
export function parseGeminiAnswer(
  json: string,
  blocks: Map<string, { passageIndex: number; text: string }>,
): RawSegment[] {
  const parsed = JSON.parse(json) as { segments?: { text?: unknown; cites?: unknown }[] };
  const raw: RawSegment[] = [];
  for (const seg of parsed.segments ?? []) {
    const text = typeof seg.text === "string" ? seg.text : "";
    if (!text) continue;
    const citations: RawSegment["citations"] = [];
    for (const id of Array.isArray(seg.cites) ? seg.cites : []) {
      const block = blocks.get(String(id).trim().replace(/^\[|\]$/g, ""));
      if (block) citations.push({ passageIndex: block.passageIndex, quote: block.text });
    }
    raw.push({ text, citations });
  }
  return raw;
}

function historyContents(history: Turn[]): Content[] {
  const contents: Content[] = history
    .slice(-6)
    .map((t) => ({ role: t.role === "assistant" ? "model" : "user", parts: [{ text: t.content.slice(0, 2000) }] }));
  if (contents[0]?.role === "model") contents.shift();
  return contents;
}

export async function generateAnswerGemini(
  question: string,
  passages: Passage[],
  history: Turn[],
  onText: (delta: string) => void,
  signal?: AbortSignal,
): Promise<StructuredAnswer> {
  const { prompt, blocks } = renderPassages(passages);
  const res = await getGemini().models.generateContent({
    model: config.geminiModel,
    contents: [
      ...historyContents(history),
      { role: "user", parts: [{ text: `${prompt}\n<question>${neutralize(question)}</question>` }] },
    ],
    config: {
      systemInstruction: SYSTEM_PROMPT + "\n" + ANSWER_FORMAT,
      responseMimeType: "application/json",
      responseJsonSchema: ANSWER_SCHEMA,
      maxOutputTokens: 16000,
      abortSignal: signal,
    },
  });
  const answer = assembleAnswer(parseGeminiAnswer(responseText(res), blocks), passages);
  // Structured output arrives whole, so the UI gets the answer in one delta.
  onText(answer.segments.map((s) => s.text).join(""));
  return answer;
}

// ---------------------------------------------------------------- utility calls

/** One-shot JSON or text call for summaries and query rewriting. */
export async function geminiUtility(opts: {
  system: string;
  prompt: string;
  schema?: object;
  maxOutputTokens?: number;
}): Promise<string> {
  const res = await getGemini().models.generateContent({
    model: config.geminiUtilityModel,
    contents: [{ role: "user", parts: [{ text: opts.prompt }] }],
    config: {
      systemInstruction: opts.system,
      maxOutputTokens: opts.maxOutputTokens ?? 4000,
      ...(opts.schema ? { responseMimeType: "application/json", responseJsonSchema: opts.schema } : {}),
    },
  });
  return responseText(res);
}
