import { env, pipeline } from "@huggingface/transformers";

// Ensure free, offline-cacheable CPU (WASM) execution inside Tauri/mobile WebViews
env.allowLocalModels = false;
env.useBrowserCache = true;
const onnxBackend = (
  env.backends as { onnx?: { wasm?: { numThreads?: number; wasmPaths?: string } } } | undefined
)?.onnx;
if (onnxBackend?.wasm) {
  onnxBackend.wasm.numThreads = 1;
  // Load 26.8 MB ONNX WASM runtime on-demand (browser-cached) instead of bloating every store installer
  onnxBackend.wasm.wasmPaths =
    "https://cdn.jsdelivr.net/npm/@huggingface/transformers@4.3.2/dist/";
}

type AsrCallable = ((
  audio: Float32Array,
  options?: Record<string, unknown>
) => Promise<{ text?: string } | Array<{ text?: string }>>) & {
  dispose?: () => Promise<void>;
};

let activeModelId = "";
let activePipeline: AsrCallable | null = null;
let loadPromise: Promise<AsrCallable> | null = null;

async function ensurePipeline(modelId: string): Promise<AsrCallable> {
  if (activePipeline && activeModelId === modelId) {
    return activePipeline;
  }
  if (loadPromise && activeModelId === modelId) {
    return loadPromise;
  }

  if (activePipeline && activeModelId !== modelId) {
    try {
      await activePipeline.dispose?.();
    } catch {
      // ignore dispose errors
    }
    activePipeline = null;
  }

  activeModelId = modelId;
  loadPromise = (async () => {
    const createPipe = pipeline as unknown as (
      task: string,
      model: string,
      opts: Record<string, unknown>
    ) => Promise<AsrCallable>;
    const inst = await createPipe("automatic-speech-recognition", modelId, {
      device: "wasm",
      dtype: "q8",
      progress_callback: (info: Record<string, unknown>) => {
        self.postMessage({ type: "PROGRESS", modelId, progress: info });
      },
    });
    activePipeline = inst;
    loadPromise = null;
    return inst;
  })();

  try {
    return await loadPromise;
  } catch (err) {
    loadPromise = null;
    activePipeline = null;
    activeModelId = "";
    throw err;
  }
}

interface WorkerRequest {
  type: "LOAD" | "TRANSCRIBE";
  requestId?: string;
  modelId: string;
  audio?: Float32Array;
  language?: string;
}

self.addEventListener("message", async (ev: MessageEvent<WorkerRequest>) => {
  const msg = ev.data;
  if (!msg) return;

  if (msg.type === "LOAD") {
    try {
      await ensurePipeline(msg.modelId);
      self.postMessage({ type: "READY", modelId: msg.modelId });
    } catch (err) {
      self.postMessage({
        type: "ERROR",
        requestId: msg.requestId,
        error: err instanceof Error ? err.message : String(err),
      });
    }
    return;
  }

  if (msg.type === "TRANSCRIBE") {
    const t0 = performance.now();
    try {
      if (!msg.audio || msg.audio.length === 0) {
        self.postMessage({
          type: "RESULT",
          requestId: msg.requestId,
          text: "",
          elapsedMs: 0,
        });
        return;
      }
      const transcriber = await ensurePipeline(msg.modelId);
      const opts: Record<string, unknown> = {
        task: "transcribe",
        chunk_length_s: 30,
        stride_length_s: 5,
      };
      if (msg.language && msg.language !== "auto") {
        opts.language = msg.language;
      }
      const output = await transcriber(msg.audio, opts);
      const rawText = Array.isArray(output) ? output[0]?.text || "" : output?.text || "";
      const elapsedMs = Math.round(performance.now() - t0);
      self.postMessage({
        type: "RESULT",
        requestId: msg.requestId,
        text: rawText.trim(),
        elapsedMs,
      });
    } catch (err) {
      self.postMessage({
        type: "ERROR",
        requestId: msg.requestId,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }
});
