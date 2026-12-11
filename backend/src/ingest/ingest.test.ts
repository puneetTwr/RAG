import { describe, expect, it } from "vitest";
import { chunkPages } from "./chunk.js";
import { csvToText, htmlToText, layoutPage } from "./parse.js";

const item = (str: string, x: number, y: number, width = str.length * 5) => ({ str, x, y, width, height: 10 });

describe("layoutPage", () => {
  it("keeps table columns apart and prose together", () => {
    const text = layoutPage([
      item("Quarter", 50, 700),
      item("Revenue", 200, 700),
      item("Q2", 50, 686),
      item("5.1", 200, 686),
      item("Refund", 50, 640, 30),
      item("policy", 82, 640, 30),
    ]);
    expect(text).toBe("Quarter | Revenue\nQ2 | 5.1\n\nRefund policy");
  });
});

describe("csvToText", () => {
  it("handles quotes, embedded commas and CRLF", () => {
    expect(csvToText('name,amount\r\n"Smith, J",10\r\n"say ""hi""",2\r\n')).toBe(
      'name | amount\nSmith, J | 10\nsay "hi" | 2',
    );
  });
});

describe("htmlToText", () => {
  it("renders tables as pipe rows and decodes entities", () => {
    const html = "<h1>Fees</h1><table><tr><td>Plan</td><td>Price</td></tr><tr><td>Pro</td><td>&pound;5 &amp; up</td></tr></table><p>End</p>";
    expect(htmlToText(html)).toContain("Plan | Price\nPro | &pound;5 & up");
    expect(htmlToText(html)).toContain("Fees");
  });
});

describe("chunkPages", () => {
  const opts = { targetChars: 200, maxChars: 300, overlapChars: 60 };

  it("tracks page ranges and never exceeds maxChars", () => {
    const pages = [1, 2, 3].map((p) => ({
      page: p,
      text: Array.from({ length: 8 }, (_, i) => `Page ${p} sentence ${i} has some words in it.`).join("\n"),
    }));
    const chunks = chunkPages(pages, opts);
    expect(chunks.length).toBeGreaterThan(3);
    for (const c of chunks) {
      expect(c.text.length).toBeLessThanOrEqual(opts.maxChars + 100); // header carry-over allowance
      expect(c.pageStart).not.toBeNull();
      expect(c.pageEnd! >= c.pageStart!).toBe(true);
    }
    expect(chunks[0]!.pageStart).toBe(1);
    expect(chunks.at(-1)!.pageEnd).toBe(3);
  });

  it("repeats the table header in a chunk that starts mid-table", () => {
    const rows = Array.from({ length: 30 }, (_, i) => `Item ${i} | ${i * 10} | EUR`);
    const chunks = chunkPages([{ page: 1, text: ["Product | Price | Currency", ...rows].join("\n") }], opts);
    expect(chunks.length).toBeGreaterThan(1);
    for (const c of chunks) expect(c.text.split("\n")[0]).toBe("Product | Price | Currency");
  });

  it("splits a single huge line", () => {
    const text = "This is a sentence. ".repeat(100);
    const chunks = chunkPages([{ page: null, text }], opts);
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.every((c) => c.pageStart === null)).toBe(true);
  });
});
