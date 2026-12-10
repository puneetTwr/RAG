import path from "node:path";
import { config } from "../config.js";

/**
 * Embeddings run locally (ONNX, CPU). Document text never goes to a third-party
 * embedding API; the only external call that sees document content is the
 * answer request to Claude, and only for the handful of passages retrieved.
 */

type Extractor = (texts: string[], opts: { pooling: "cls" | "mean"; normalize: boolean }) => Promise<{
  data: Float32Array;
  dims: number[];
}>;

let extractorPromise: Promise<Extractor> | undefined;

async function getExtractor(): Promise<Extractor> {
  extractorPromise ??= (async () => {
    const { pipeline, env } = await import("@huggingface/transformers");
    env.cacheDir = path.join(config.dataDir, "models");
    const fe = await pipeline("feature-extraction", config.embeddingModel, { dtype: "q8" });
    return fe as unknown as Extractor;
  })();
  try {
    return await extractorPromise;
  } catch (err) {
    extractorPromise = undefined; // allow a retry (e.g. the model download failed)
    throw err;
  }
}

/** BGE models expect this instruction on queries (not on passages). */
const QUERY_PREFIX = "Represent this sentence for searching relevant passages: ";

async function embed(texts: string[]): Promise<Float32Array[]> {
  const fe = await getExtractor();
  const out: Float32Array[] = [];
  const batch = 16;
  for (let i = 0; i < texts.length; i += batch) {
    const slice = texts.slice(i, i + batch);
    const res = await fe(slice, { pooling: "cls", normalize: true });
    const dim = res.dims[res.dims.length - 1]!;
    for (let j = 0; j < slice.length; j++) {
      out.push(Float32Array.from(res.data.subarray(j * dim, (j + 1) * dim)));
    }
  }
  return out;
}

export const embedPassages = (texts: string[]) => embed(texts);

export async function embedQuery(text: string): Promise<Float32Array> {
  const [v] = await embed([QUERY_PREFIX + text]);
  return v!;
}

/** Warm the model at startup so the first upload/question isn't slow. */
export function warmEmbeddings(): void {
  getExtractor().then(
    () => console.log("[embed] model ready"),
    (err) => console.error("[embed] failed to load model:", (err as Error).message),
  );
}

export function toBlob(v: Float32Array): Uint8Array {
  return new Uint8Array(v.buffer, v.byteOffset, v.byteLength);
}

export function fromBlob(b: Uint8Array): Float32Array {
  // Copy: the underlying buffer may not be 4-byte aligned.
  const copy = new Uint8Array(b.byteLength);
  copy.set(b);
  return new Float32Array(copy.buffer);
}

export function dot(a: Float32Array, b: Float32Array): number {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i]! * b[i]!;
  return s;
}
