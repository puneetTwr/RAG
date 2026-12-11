import { config } from "../config.js";
import { FALLBACK_BETA, getClient } from "./client.js";

export interface Turn {
  role: "user" | "assistant";
  content: string;
}

const REWRITE_SYSTEM =
  "Rewrite the user's latest message as one standalone search query for searching their documents. " +
  "Resolve pronouns and references using the conversation. Output only the query, no quotes or commentary. " +
  "If the message is already standalone, output it unchanged.";

/**
 * Follow-up questions ("what about the 2023 one?") retrieve badly on their own.
 * Rewrite them into a standalone search query using recent turns. If anything
 * goes wrong we fall back to the raw question: retrieval still works, just less well.
 */
export async function standaloneQuery(question: string, history: Turn[]): Promise<string> {
  if (history.length === 0) return question;
  try {
    const transcript = history
      .slice(-6)
      .map((t) => `${t.role === "user" ? "User" : "Assistant"}: ${t.content.slice(0, 1500)}`)
      .join("\n");
    const prompt = `<conversation>\n${transcript}\n</conversation>\n<latest_message>${question}</latest_message>`;
    if (config.llmProvider === "gemini") {
      const { geminiUtility } = await import("./gemini.js");
      const text = (await geminiUtility({ system: REWRITE_SYSTEM, prompt, maxOutputTokens: 2000 })).trim();
      return text && text.length < 1000 ? text : question;
    }
    const res = await getClient().beta.messages.create({
      model: config.utilityModel,
      max_tokens: 2000,
      betas: [FALLBACK_BETA],
      fallbacks: "default",
      output_config: { effort: "low" },
      system: REWRITE_SYSTEM,
      messages: [{ role: "user", content: prompt }],
    });
    if (res.stop_reason === "refusal") return question;
    const text = res.content
      .filter((b) => b.type === "text")
      .map((b) => (b.type === "text" ? b.text : ""))
      .join("")
      .trim();
    return text && text.length < 1000 ? text : question;
  } catch (err) {
    console.warn("[rewrite] falling back to raw question:", (err as Error).message);
    return question;
  }
}
