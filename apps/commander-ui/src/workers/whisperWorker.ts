import { env, pipeline } from "@huggingface/transformers";
import { collapseRepetitionLoop } from "../utils/recordpassHelpers";

// Ensure free, offline-cacheable CPU (WASM) execution inside Tauri/mobile WebViews
const DEFAULT_EU_WASM_BASE = "https://models.skillpass.space/transformers/4.3.2/dist/";
const DEFAULT_EU_HF_HOST = "https://models.skillpass.space/hf/";

env.allowLocalModels = false;
env.useBrowserCache = true;
env.remoteHost = DEFAULT_EU_HF_HOST;
env.remotePathTemplate = "{model}/resolve/{revision}/";

const DEFAULT_LOCAL_ORT_MJS = new URL("/ort/ort-wasm-simd-threaded.mjs", self.location.origin).href;

const onnxBackend = (
  env.backends as
    | {
        onnx?: {
          wasm?: {
            proxy?: boolean;
            numThreads?: number;
            wasmPaths?: string | { mjs: string; wasm: string };
          };
        };
      }
    | undefined
)?.onnx;

function applyWasmPaths(wasmBaseUrl?: string) {
  if (!onnxBackend?.wasm) return;
  const cleanWasmBase = (wasmBaseUrl || DEFAULT_EU_WASM_BASE).replace(/\/+$/, "") + "/";
  // Keep proxy disabled and single-threaded inside Tauri WebView (no COOP/COEP required).
  onnxBackend.wasm.proxy = false;
  onnxBackend.wasm.numThreads = 1;
  // Serve ES glue from 'self' (CSP-compliant) while streaming the 14 MB .wasm from EU Cosmos mirror.
  // Explicitly pin the non-asyncify artifact since models.skillpass.space hosts ort-wasm-simd-threaded.wasm.
  onnxBackend.wasm.wasmPaths = {
    mjs: DEFAULT_LOCAL_ORT_MJS,
    wasm: `${cleanWasmBase}ort-wasm-simd-threaded.wasm`,
  };
}

applyWasmPaths(DEFAULT_EU_WASM_BASE);

function configureWorkerMirrors(wasmBaseUrl?: string, modelsRemoteHost?: string, offlineOnly?: boolean) {
  if (offlineOnly) {
    env.allowRemoteModels = false;
  } else {
    env.allowRemoteModels = true;
  }
  const cleanHost = (modelsRemoteHost || DEFAULT_EU_HF_HOST).replace(/\/+$/, "") + "/";
  env.remoteHost = cleanHost;
  env.remotePathTemplate = "{model}/resolve/{revision}/";
  applyWasmPaths(wasmBaseUrl);
}

type AsrCallable = ((
  audio: Float32Array,
  options?: Record<string, unknown>
) => Promise<{ text?: string } | Array<{ text?: string }>>) & {
  dispose?: () => Promise<void>;
};

let activeModelId = "";
let activeMirrorKey = "";
let activePipeline: AsrCallable | null = null;
let loadPromise: Promise<AsrCallable> | null = null;

async function ensurePipeline(
  modelId: string,
  wasmBaseUrl?: string,
  modelsRemoteHost?: string,
  offlineOnly?: boolean
): Promise<AsrCallable> {
  configureWorkerMirrors(wasmBaseUrl, modelsRemoteHost, offlineOnly);
  const wasmKey =
    typeof onnxBackend?.wasm?.wasmPaths === "string"
      ? onnxBackend.wasm.wasmPaths
      : onnxBackend?.wasm?.wasmPaths
        ? `${onnxBackend.wasm.wasmPaths.mjs}|${onnxBackend.wasm.wasmPaths.wasm}`
        : "";
  const mirrorKey = `${env.remoteHost}|${wasmKey}|${Boolean(offlineOnly)}`;
  if (activePipeline && activeModelId === modelId && activeMirrorKey === mirrorKey) {
    return activePipeline;
  }
  if (loadPromise && activeModelId === modelId && activeMirrorKey === mirrorKey) {
    return loadPromise;
  }

  if (activePipeline && (activeModelId !== modelId || activeMirrorKey !== mirrorKey)) {
    try {
      await activePipeline.dispose?.();
    } catch {
      // ignore dispose errors
    }
    activePipeline = null;
  }

  activeModelId = modelId;
  activeMirrorKey = mirrorKey;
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
    activeMirrorKey = "";
    throw err;
  }
}

interface WorkerRequest {
  type: "LOAD" | "TRANSCRIBE" | "UNLOAD";
  requestId?: string;
  modelId: string;
  audio?: Float32Array;
  language?: string;
  wasmBaseUrl?: string;
  modelsRemoteHost?: string;
  offlineOnly?: boolean;
}

self.addEventListener("message", async (ev: MessageEvent<WorkerRequest>) => {
  const msg = ev.data;
  if (!msg) return;

  if (msg.type === "UNLOAD") {
    try {
      await activePipeline?.dispose?.();
    } catch {
      // ignore dispose errors
    }
    activePipeline = null;
    loadPromise = null;
    activeModelId = "";
    activeMirrorKey = "";
    self.postMessage({ type: "UNLOADED" });
    return;
  }

  if (msg.type === "LOAD") {
    try {
      await ensurePipeline(msg.modelId, msg.wasmBaseUrl, msg.modelsRemoteHost, msg.offlineOnly);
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
      const transcriber = await ensurePipeline(
        msg.modelId,
        msg.wasmBaseUrl,
        msg.modelsRemoteHost,
        msg.offlineOnly
      );
      const audioSec = msg.audio.length / 16000;
      const opts: Record<string, unknown> = {
        task: "transcribe",
        return_timestamps: false,
        no_repeat_ngram_size: 4,
        repetition_penalty: 1.15,
        max_new_tokens: Math.min(256, Math.max(48, Math.ceil(audioSec * 12))),
      };
      if (audioSec > 28) {
        opts.chunk_length_s = 28;
        opts.stride_length_s = 4;
      }
      if (msg.language && msg.language !== "auto") {
        opts.language = msg.language;
      }
      const output = await transcriber(msg.audio, opts);
      const rawText = Array.isArray(output) ? output[0]?.text || "" : output?.text || "";
      const cleaned = collapseRepetitionLoop(rawText.trim());
      const elapsedMs = Math.round(performance.now() - t0);
      self.postMessage({
        type: "RESULT",
        requestId: msg.requestId,
        text: cleaned,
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
