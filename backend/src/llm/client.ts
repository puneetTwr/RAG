import Anthropic from "@anthropic-ai/sdk";

let client: Anthropic | undefined;

/**
 * Lazily constructed so the server can start (and serve auth, uploads, search)
 * even before Claude credentials are configured. The SDK resolves credentials
 * from ANTHROPIC_API_KEY or an `ant auth login` profile.
 */
export function getClient(): Anthropic {
  client ??= new Anthropic({ maxRetries: 2, timeout: 120_000 });
  return client;
}

/** For tests. */
export function setClient(c: Anthropic | undefined): void {
  client = c;
}

/** Server-side refusal fallback for Claude Opus 5.5 / Sonnet 5.5 requests. */
export const FALLBACK_BETA = "server-side-fallback-2026-07-01";

/** Map SDK errors to a message that's safe and useful to show users. */
export function describeLlmError(err: unknown): string {
  if (err instanceof Anthropic.AuthenticationError || err instanceof Anthropic.PermissionDeniedError) {
    return "The server's Claude API credentials are missing or invalid. Ask the administrator to set ANTHROPIC_API_KEY.";
  }
  if (err instanceof Anthropic.RateLimitError) return "The AI service is busy right now. Please try again in a moment.";
  if (err instanceof Anthropic.APIConnectionError) return "Couldn't reach the AI service. Please try again.";
  if (err instanceof Anthropic.APIError) return "The AI service returned an error. Please try again.";
  const msg = (err as Error)?.message ?? "";
  if (/api key|apiKey|authentication|credentials/i.test(msg)) {
    return "The server's Claude API credentials are missing. Ask the administrator to set ANTHROPIC_API_KEY.";
  }
  return "Something went wrong while generating the answer. Please try again.";
}
