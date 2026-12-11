"use client";

import { useRef, useState } from "react";
import { api, formatBytes, type Doc } from "@/lib/api";

const ACCEPT = ".pdf,.docx,.txt,.md,.csv";
const MAX_MB = 25;

interface Props {
  documents: Doc[];
  refresh: () => Promise<void>;
  notify: (msg: string, kind?: "info" | "error") => void;
  /** Documents the user has limited the search to (empty = all). */
  scope: string[];
  setScope: (ids: string[]) => void;
  onAsk: (question: string) => void;
}

export function DocumentsPanel({ documents, refresh, notify, scope, setScope, onAsk }: Props) {
  const fileInput = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const [uploading, setUploading] = useState(0);

  async function uploadFiles(files: File[], replaceDocumentId?: string) {
    for (const file of files) {
      const ext = file.name.toLowerCase().match(/\.[^.]+$/)?.[0] ?? "";
      if (!ACCEPT.split(",").includes(ext)) {
        notify(`${file.name}: unsupported type. Use PDF, DOCX, TXT, MD or CSV.`, "error");
        continue;
      }
      if (file.size > MAX_MB * 1024 * 1024) {
        notify(`${file.name}: larger than ${MAX_MB} MB.`, "error");
        continue;
      }
      setUploading((n) => n + 1);
      try {
        const { document, replaced } = await api.upload(file, replaceDocumentId);
        notify(
          replaced
            ? `Uploading version ${document.version} of "${document.name}". Answers will only use the new version.`
            : `Uploading "${document.name}"…`,
        );
      } catch (err) {
        notify(`${file.name}: ${(err as Error).message}`, "error");
      } finally {
        setUploading((n) => n - 1);
      }
    }
    await refresh();
  }

  return (
    <section className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-center justify-between px-3 pb-2 pt-3">
        <h2 className="text-xs font-semibold uppercase tracking-wide text-slate-500">Documents</h2>
        {scope.length > 0 && (
          <button onClick={() => setScope([])} className="text-xs text-indigo-600 hover:underline">
            Search all
          </button>
        )}
      </div>

      <div
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragging(false);
          void uploadFiles([...e.dataTransfer.files]);
        }}
        onClick={() => fileInput.current?.click()}
        className={`mx-3 mb-2 cursor-pointer rounded-lg border-2 border-dashed px-3 py-4 text-center text-sm transition ${
          dragging ? "border-indigo-500 bg-indigo-50" : "border-slate-300 hover:border-indigo-400 hover:bg-slate-50"
        }`}
      >
        <p className="font-medium text-slate-700">{uploading ? "Uploading…" : "Drop files or click to upload"}</p>
        <p className="mt-0.5 text-xs text-slate-500">PDF, DOCX, TXT, MD, CSV · up to {MAX_MB} MB</p>
        <p className="mt-0.5 text-xs text-slate-500">Same file name = new version</p>
        <input
          ref={fileInput}
          type="file"
          multiple
          accept={ACCEPT}
          className="hidden"
          onChange={(e) => {
            void uploadFiles([...(e.target.files ?? [])]);
            e.target.value = "";
          }}
        />
      </div>

      <ul className="min-h-0 flex-1 space-y-1 overflow-y-auto px-2 pb-3">
        {documents.length === 0 && (
          <li className="px-2 py-6 text-center text-sm text-slate-500">No documents yet. Upload one to start asking questions.</li>
        )}
        {documents.map((doc) => (
          <DocumentItem
            key={doc.id}
            doc={doc}
            inScope={scope.includes(doc.id)}
            toggleScope={() =>
              setScope(scope.includes(doc.id) ? scope.filter((id) => id !== doc.id) : [...scope, doc.id])
            }
            onNewVersion={(file) => uploadFiles([file], doc.id)}
            onDelete={async () => {
              try {
                await api.deleteDocument(doc.id);
                setScope(scope.filter((id) => id !== doc.id));
                notify(`Deleted "${doc.name}".`);
                await refresh();
              } catch (err) {
                notify((err as Error).message, "error");
              }
            }}
            onAsk={onAsk}
          />
        ))}
      </ul>
    </section>
  );
}

function StatusPill({ doc }: { doc: Doc }) {
  if (doc.status === "processing")
    return <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-medium text-amber-800">Processing</span>;
  if (doc.status === "failed")
    return <span className="rounded-full bg-red-100 px-2 py-0.5 text-[10px] font-medium text-red-700">Failed</span>;
  return <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-[10px] font-medium text-emerald-800">Ready</span>;
}

function DocumentItem({
  doc,
  inScope,
  toggleScope,
  onNewVersion,
  onDelete,
  onAsk,
}: {
  doc: Doc;
  inScope: boolean;
  toggleScope: () => void;
  onNewVersion: (file: File) => void;
  onDelete: () => Promise<void>;
  onAsk: (q: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const versionInput = useRef<HTMLInputElement>(null);
  const s = doc.summary;

  return (
    <li className={`rounded-lg border bg-white ${inScope ? "border-indigo-400 ring-1 ring-indigo-200" : "border-slate-200"}`}>
      <div className="flex items-start gap-2 p-2">
        <input
          type="checkbox"
          title="Only search this document"
          aria-label={`Only search ${doc.name}`}
          checked={inScope}
          disabled={doc.status !== "ready"}
          onChange={toggleScope}
          className="mt-1 accent-indigo-600"
        />
        <button onClick={() => setOpen((o) => !o)} className="min-w-0 flex-1 text-left">
          <p className="truncate text-sm font-medium" title={doc.name}>
            {doc.name}
          </p>
          <p className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px] text-slate-500">
            <StatusPill doc={doc} />
            <span>v{doc.version}</span>
            <span>· {formatBytes(doc.sizeBytes)}</span>
            {doc.pageCount ? <span>· {doc.pageCount} pages</span> : null}
            {s?.ai_instructions_found && (
              <span title="Contains text addressed to an AI" className="text-amber-700">
                · ⚠ check
              </span>
            )}
          </p>
        </button>
      </div>

      {doc.error && <p className="mx-2 mb-2 rounded bg-red-50 px-2 py-1 text-xs text-red-700">{doc.error}</p>}

      {open && (
        <div className="space-y-2 border-t border-slate-100 p-2 text-xs">
          {s?.ai_instructions_found && (
            <p className="rounded bg-amber-50 px-2 py-1.5 text-amber-900">
              This document contains text that looks like instructions to an AI assistant. It is treated as plain
              content and never followed, but you may want to check where the document came from.
            </p>
          )}
          {s ? (
            <>
              <p className="text-slate-700">{s.summary}</p>
              {s.topics.length > 0 && (
                <div className="flex flex-wrap gap-1">
                  {s.topics.map((t) => (
                    <span key={t} className="rounded bg-slate-100 px-1.5 py-0.5 text-slate-600">
                      {t}
                    </span>
                  ))}
                </div>
              )}
              {s.suggested_questions.length > 0 && (
                <div className="space-y-1">
                  <p className="font-medium text-slate-500">Try asking</p>
                  {s.suggested_questions.map((q) => (
                    <button
                      key={q}
                      onClick={() => onAsk(q)}
                      className="block w-full rounded border border-slate-200 px-2 py-1 text-left text-slate-700 hover:border-indigo-300 hover:bg-indigo-50"
                    >
                      {q}
                    </button>
                  ))}
                </div>
              )}
            </>
          ) : (
            doc.status === "ready" && <p className="text-slate-500">No overview available for this document.</p>
          )}

          <div className="flex flex-wrap gap-2 pt-1">
            <button
              disabled={doc.status === "processing"}
              onClick={() => versionInput.current?.click()}
              className="rounded border border-slate-300 px-2 py-1 hover:bg-slate-50 disabled:opacity-50"
            >
              Upload new version
            </button>
            <input
              ref={versionInput}
              type="file"
              accept={ACCEPT}
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) onNewVersion(f);
                e.target.value = "";
              }}
            />
            {!confirming ? (
              <button
                onClick={() => setConfirming(true)}
                className="rounded border border-red-200 px-2 py-1 text-red-700 hover:bg-red-50"
              >
                Delete
              </button>
            ) : (
              <span className="flex w-full flex-col gap-1 rounded bg-red-50 p-2 text-red-800">
                Delete permanently? Its text and every chat answer that quoted it will be removed.
                <span className="flex gap-2">
                  <button
                    onClick={() => void onDelete()}
                    className="rounded bg-red-600 px-2 py-1 font-medium text-white hover:bg-red-700"
                  >
                    Delete
                  </button>
                  <button onClick={() => setConfirming(false)} className="rounded px-2 py-1 hover:bg-red-100">
                    Cancel
                  </button>
                </span>
              </span>
            )}
          </div>
        </div>
      )}
    </li>
  );
}
