import type Anthropic from "@anthropic-ai/sdk";
import { describe, expect, it } from "vitest";
import type { Passage } from "../retrieval/search.js";
import { NOT_FOUND, buildMessages, citableBlocks, structureAnswer } from "./answer.js";

const passage = (chunkId: number, name: string, page: number | null = 1): Passage => ({
  chunkId,
  documentId: `doc-${name}`,
  documentName: name,
  version: 2,
  pageStart: page,
  pageEnd: page,
  text: "x",
  similarity: 0.8,
  keywordRank: null,
});

const cite = (index: number, chunkId: number, cited_text: string) => ({
  type: "search_result_location" as const,
  search_result_index: index,
  source: `chunk:${chunkId}`,
  title: null,
  cited_text,
  start_block_index: 0,
  end_block_index: 1,
});

function message(content: unknown[]): Anthropic.Beta.BetaMessage {
  return { content, stop_reason: "end_turn" } as unknown as Anthropic.Beta.BetaMessage;
}

describe("citableBlocks", () => {
  it("splits prose into sentences and keeps table rows whole", () => {
    const blocks = citableBlocks(
      "The refund window is thirty days from purchase.\nIt applies to all plans offered by us.\n\nPlan | Price\nPro | 10",
    );
    expect(blocks).toEqual([
      "The refund window is thirty days from purchase.",
      "It applies to all plans offered by us.",
      "Plan | Price",
      "Pro | 10",
    ]);
  });
});

describe("structureAnswer", () => {
  const passages = [passage(11, "a.pdf"), passage(22, "b.pdf", 4)];

  it("numbers sources by first citation and collects quotes", () => {
    const res = structureAnswer(
      message([
        { type: "text", text: "Revenue was 5.1m", citations: [cite(1, 22, "Q2 | 5.1")] },
        { type: "text", text: " and refunds take 30 days", citations: [cite(0, 11, "Refunds: 30 days."), cite(1, 22, "Q2 | 5.1")] },
        { type: "text", text: ".", citations: null },
      ]),
      passages,
    );
    expect(res.status).toBe("ok");
    expect(res.sources.map((s) => [s.n, s.documentName, s.chunkId])).toEqual([
      [1, "b.pdf", 22],
      [2, "a.pdf", 11],
    ]);
    expect(res.sources[0]!.quotes).toEqual(["Q2 | 5.1"]);
    expect(res.segments.map((s) => s.sources)).toEqual([[1], [2, 1], []]);
  });

  it("ignores citations whose source doesn't match what was sent", () => {
    const res = structureAnswer(message([{ type: "text", text: "Claim", citations: [cite(0, 999, "forged")] }]), passages);
    expect(res.sources).toHaveLength(0);
    expect(res.status).toBe("unverified");
  });

  it("detects the not-found reply", () => {
    const res = structureAnswer(message([{ type: "text", text: `${NOT_FOUND} Related: none.` }]), passages);
    expect(res.status).toBe("not_found");
  });
});

describe("buildMessages", () => {
  it("puts passages as search_result blocks before the question and drops a leading assistant turn", () => {
    const msgs = buildMessages("What is X?", [passage(5, "a.pdf")], [
      { role: "assistant", content: "orphan" },
      { role: "user", content: "earlier" },
      { role: "assistant", content: "answer" },
    ]);
    expect(msgs[0]).toEqual({ role: "user", content: "earlier" });
    const last = msgs.at(-1)!;
    expect(last.role).toBe("user");
    const content = last.content as Anthropic.Beta.BetaContentBlockParam[];
    expect(content[0]).toMatchObject({ type: "search_result", source: "chunk:5", title: "a.pdf (p. 1)", citations: { enabled: true } });
    expect(content.at(-1)).toEqual({ type: "text", text: "What is X?" });
  });
});
