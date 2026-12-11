"use client";

import { useEffect, useState } from "react";
import { api, pageLabel, type AnswerSource, type Message, type Passage } from "@/lib/api";

/** Minimal, safe rendering: paragraphs, bullet lines and **bold**. No HTML injection. */
function RichText({ text }: { text: string }) {
  const parts = text.split(/(\*\*[^*]+\*\*)/g);
  return (
    <>
      {parts.map((p, i) =>
        p.startsWith("**") && p.endsWith("**") ? <strong key={i}>{p.slice(2, -2)}</strong> : <span key={i}>{p}</span>,
      )}
    </>
  );
}

const STATUS_BANNER: Record<string, { cls: string; text: string } | undefined> = {
  not_found: {
    cls: "bg-slate-100 text-slate-700",
    text: "No supporting passage was found in your documents, so no answer was given.",
  },
  unverified: {
    cls: "bg-amber-50 text-amber-900",
    text: "This answer has no citations to your documents. Don't rely on it without checking.",
  },
};

export function AssistantMessage({ message, onShowPassage }: { message: Message; onShowPassage: (s: AnswerSource) => void }) {
  const [highlight, setHighlight] = useState<number | null>(null);

  if (message.status === "error") {
    return <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{message.content}</p>;
  }
  if (message.status === "redacted") {
    return <p className="rounded-lg bg-slate-100 px-3 py-2 text-sm italic text-slate-500">{message.content}</p>;
  }

  const answer = message.answer;
  const banner = STATUS_BANNER[message.status];
  return (
    <div className="space-y-3">
      {banner && <p className={`rounded-md px-3 py-1.5 text-xs ${banner.cls}`}>{banner.text}</p>}
      <div className="whitespace-pre-wrap text-sm leading-relaxed text-slate-800">
        {answer
          ? answer.segments.map((seg, i) => (
              <span key={i} className={seg.sources.some((n) => n === highlight) ? "rounded bg-indigo-50" : undefined}>
                <RichText text={seg.text} />
                {seg.sources.map((n) => (
                  <button
                    key={n}
                    className="cite"
                    title="Show source"
                    onMouseEnter={() => setHighlight(n)}
                    onMouseLeave={() => setHighlight(null)}
                    onClick={() => {
                      const src = answer.sources.find((s) => s.n === n);
                      if (src) onShowPassage(src);
                    }}
                  >
                    {n}
                  </button>
                ))}
              </span>
            ))
          : message.content}
      </div>
      {answer && answer.sources.length > 0 && (
        <SourceList sources={answer.sources} highlight={highlight} setHighlight={setHighlight} onShow={onShowPassage} />
      )}
    </div>
  );
}

function SourceList({
  sources,
  highlight,
  setHighlight,
  onShow,
}: {
  sources: AnswerSource[];
  highlight: number | null;
  setHighlight: (n: number | null) => void;
  onShow: (s: AnswerSource) => void;
}) {
  return (
    <div className="space-y-1.5">
      <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">Sources</p>
      {sources.map((s) => (
        <div
          key={s.n}
          onMouseEnter={() => setHighlight(s.n)}
          onMouseLeave={() => setHighlight(null)}
          className={`rounded-lg border bg-white p-2 text-xs ${highlight === s.n ? "border-indigo-300" : "border-slate-200"}`}
        >
          <div className="mb-1 flex flex-wrap items-center gap-1.5">
            <span className="cite translate-y-0">{s.n}</span>
            <span className="font-medium text-slate-800">{s.documentName}</span>
            <span className="text-slate-500">
              v{s.version}
              {pageLabel(s) && ` · ${pageLabel(s)}`}
            </span>
            {s.outdated && (
              <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-medium text-amber-800">
                Older version — re-ask for current answer
              </span>
            )}
            <button onClick={() => onShow(s)} className="ml-auto text-indigo-600 hover:underline">
              Show passage
            </button>
          </div>
          {s.quotes.map((q, i) => (
            <blockquote key={i} className="mt-1 border-l-2 border-indigo-200 pl-2 text-slate-600">
              “{q}”
            </blockquote>
          ))}
        </div>
      ))}
    </div>
  );
}

/** Modal with the full retrieved passage, quotes highlighted. */
export function PassageModal({ source, onClose }: { source: AnswerSource; onClose: () => void }) {
  const [passage, setPassage] = useState<Passage | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    setPassage(null);
    setError(null);
    api
      .passage(source.chunkId)
      .then((r) => !cancelled && setPassage(r.passage))
      .catch((e: Error) => !cancelled && setError(e.message));
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => {
      cancelled = true;
      window.removeEventListener("keydown", onKey);
    };
  }, [source.chunkId, onClose]);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4" onClick={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        className="max-h-[80vh] w-full max-w-2xl overflow-hidden rounded-xl bg-white shadow-xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3">
          <div>
            <p className="text-sm font-medium">{source.documentName}</p>
            <p className="text-xs text-slate-500">
              Version {source.version}
              {pageLabel(source) && ` · ${pageLabel(source)}`}
            </p>
          </div>
          <button onClick={onClose} className="rounded px-2 py-1 text-sm hover:bg-slate-100" aria-label="Close">
            ✕
          </button>
        </div>
        <div className="max-h-[65vh] overflow-y-auto p-4">
          {error && <p className="text-sm text-slate-600">{error}</p>}
          {!error && !passage && <p className="text-sm text-slate-500">Loading…</p>}
          {passage && (
            <>
              {!passage.current && (
                <p className="mb-3 rounded bg-amber-50 px-2 py-1 text-xs text-amber-900">
                  This passage is from an older version of the document.
                </p>
              )}
              <pre className="whitespace-pre-wrap font-sans text-sm leading-relaxed text-slate-700">
                <Highlighted text={passage.text} quotes={source.quotes} />
              </pre>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

/** Highlight cited quotes inside the passage. Quotes may have collapsed whitespace, so match loosely. */
function Highlighted({ text, quotes }: { text: string; quotes: string[] }) {
  const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const patterns = quotes
    .filter((q) => q.length > 3)
    .map((q) => escape(q.trim()).replace(/\s+/g, "\\s+"));
  if (patterns.length === 0) return <>{text}</>;
  const re = new RegExp(`(${patterns.join("|")})`, "g");
  const parts = text.split(re);
  return (
    <>
      {parts.map((p, i) =>
        i % 2 === 1 ? (
          <mark key={i} className="rounded bg-yellow-100 px-0.5">
            {p}
          </mark>
        ) : (
          <span key={i}>{p}</span>
        ),
      )}
    </>
  );
}
