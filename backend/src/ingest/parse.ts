import mammoth from "mammoth";
import { HttpError } from "../lib/http.js";

/** Text of one page (PDF) or of the whole file (page = null for formats without pages). */
export interface PageText {
  page: number | null;
  text: string;
}

export interface ParsedDocument {
  pages: PageText[];
  pageCount: number | null;
}

export const SUPPORTED_TYPES: Record<string, string> = {
  ".pdf": "application/pdf",
  ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ".txt": "text/plain",
  ".md": "text/markdown",
  ".csv": "text/csv",
};

export function extensionOf(filename: string): string {
  const m = /\.[^.]+$/.exec(filename.toLowerCase());
  return m ? m[0] : "";
}

export async function parseDocument(buffer: Buffer, filename: string): Promise<ParsedDocument> {
  const ext = extensionOf(filename);
  switch (ext) {
    case ".pdf":
      return parsePdf(buffer);
    case ".docx":
      return parseDocx(buffer);
    case ".csv":
      return { pages: [{ page: null, text: csvToText(decodeText(buffer)) }], pageCount: null };
    case ".txt":
    case ".md":
      return { pages: [{ page: null, text: decodeText(buffer) }], pageCount: null };
    default:
      throw new HttpError(415, `Unsupported file type "${ext || filename}". Use PDF, DOCX, TXT, MD or CSV.`);
  }
}

function decodeText(buffer: Buffer): string {
  // Strip a UTF-8 BOM; fatal:false replaces invalid bytes instead of throwing.
  return new TextDecoder("utf-8", { fatal: false }).decode(buffer).replace(/^﻿/, "");
}

// ---------------------------------------------------------------------------
// PDF
// ---------------------------------------------------------------------------

interface TextItem {
  str: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

async function parsePdf(buffer: Buffer): Promise<ParsedDocument> {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const task = pdfjs.getDocument({
    data: new Uint8Array(buffer),
    disableFontFace: true,
    useSystemFonts: false,
    verbosity: 0,
  });
  let doc;
  try {
    doc = await task.promise;
  } catch (err) {
    await task.destroy();
    const name = (err as { name?: string })?.name;
    if (name === "PasswordException") throw new HttpError(422, "This PDF is password-protected. Remove the password and upload it again.");
    throw new HttpError(422, "This file could not be read as a PDF.");
  }

  const pages: PageText[] = [];
  let totalChars = 0;
  try {
    for (let p = 1; p <= doc.numPages; p++) {
      const page = await doc.getPage(p);
      const content = await page.getTextContent();
      const items: TextItem[] = [];
      for (const it of content.items) {
        // Skip whitespace-only items: pdf.js emits them to bridge gaps, which would hide column breaks.
        if (!("str" in it) || !it.str.trim()) continue;
        items.push({
          str: it.str,
          x: it.transform[4] ?? 0,
          y: it.transform[5] ?? 0,
          width: it.width,
          height: Math.abs(it.height || it.transform[3] || 10),
        });
      }
      const text = layoutPage(items);
      totalChars += text.replace(/\s/g, "").length;
      pages.push({ page: p, text });
      page.cleanup();
    }
  } finally {
    await task.destroy();
  }

  if (totalChars < 20) {
    throw new HttpError(
      422,
      "No selectable text found in this PDF. It looks like a scanned image; OCR isn't supported yet.",
    );
  }
  return { pages, pageCount: pages.length };
}

/**
 * Rebuild reading-order lines from positioned text items. Items that sit on the
 * same baseline become one line; a wide horizontal gap between items becomes
 * " | " so table rows keep their column structure ("Q1 | 4.2 | 3.9") instead of
 * collapsing into "Q1 4.2 3.9", which is ambiguous for both retrieval and the model.
 */
export function layoutPage(items: TextItem[]): string {
  if (items.length === 0) return "";
  // Top of page first (PDF y grows upwards), then left to right.
  const sorted = [...items].sort((a, b) => b.y - a.y || a.x - b.x);

  const lines: TextItem[][] = [];
  for (const item of sorted) {
    const line = lines[lines.length - 1];
    const ref = line?.[0];
    if (line && ref && Math.abs(ref.y - item.y) <= Math.max(2, Math.min(ref.height, item.height) * 0.5)) {
      line.push(item);
    } else {
      lines.push([item]);
    }
  }

  const out: string[] = [];
  let prevY: number | undefined;
  let prevHeight = 10;
  for (const line of lines) {
    line.sort((a, b) => a.x - b.x);
    let text = "";
    let cursor: number | undefined;
    for (const it of line) {
      const charW = it.str.length > 0 && it.width > 0 ? it.width / it.str.length : it.height * 0.5;
      if (cursor !== undefined) {
        const gap = it.x - cursor;
        if (gap > Math.max(charW * 3, 12)) text += " | ";
        else if (gap > charW * 0.25 && !text.endsWith(" ") && !it.str.startsWith(" ")) text += " ";
      }
      text += it.str;
      cursor = it.x + it.width;
    }
    text = text.replace(/[ \t]+/g, " ").trim();
    if (!text) continue;
    const y = line[0]!.y;
    // A vertical gap noticeably larger than the line height marks a paragraph break.
    if (prevY !== undefined && prevY - y > prevHeight * 1.8) out.push("");
    out.push(text);
    prevY = y;
    prevHeight = line[0]!.height || prevHeight;
  }
  return out.join("\n");
}

// ---------------------------------------------------------------------------
// DOCX
// ---------------------------------------------------------------------------

async function parseDocx(buffer: Buffer): Promise<ParsedDocument> {
  let html: string;
  try {
    ({ value: html } = await mammoth.convertToHtml({ buffer }));
  } catch {
    throw new HttpError(422, "This file could not be read as a Word document.");
  }
  const text = htmlToText(html);
  if (text.replace(/\s/g, "").length < 5) throw new HttpError(422, "This document appears to be empty.");
  return { pages: [{ page: null, text }], pageCount: null };
}

/** Minimal HTML -> text that keeps paragraphs, headings, list items and table rows. */
export function htmlToText(html: string): string {
  return decodeEntities(
    html
      .replace(/<(script|style)[\s\S]*?<\/\1>/gi, "")
      .replace(/<\/(td|th)>\s*<(td|th)[^>]*>/gi, " | ")
      .replace(/<\/tr>/gi, "\n")
      .replace(/<\/table>/gi, "\n\n")
      .replace(/<h[1-6][^>]*>/gi, "\n\n")
      .replace(/<\/h[1-6]>/gi, "\n\n")
      .replace(/<li[^>]*>/gi, "\n- ")
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<\/p>/gi, "\n\n")
      .replace(/<[^>]+>/g, ""),
  )
    .replace(/[ \t]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function decodeEntities(s: string): string {
  return s
    .replace(/&nbsp;/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#(\d+);/g, (_, d: string) => String.fromCodePoint(Number(d)))
    .replace(/&amp;/g, "&");
}

// ---------------------------------------------------------------------------
// CSV
// ---------------------------------------------------------------------------

/** Render CSV as pipe-separated rows. The chunker repeats the header row in every chunk. */
export function csvToText(csv: string): string {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < csv.length; i++) {
    const c = csv[i]!;
    if (quoted) {
      if (c === '"' && csv[i + 1] === '"') {
        field += '"';
        i++;
      } else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") {
      row.push(field);
      field = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && csv[i + 1] === "\n") i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else field += c;
  }
  if (field || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows
    .filter((r) => r.some((f) => f.trim()))
    .map((r) => r.map((f) => f.replace(/\s+/g, " ").trim()).join(" | "))
    .join("\n");
}
