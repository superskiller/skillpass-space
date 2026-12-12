import { getActiveUiLang, translatePair } from "../i18n/I18nContext";
import { resolveWhisperWorkerUrls } from "./sovereignty";

export interface WhisperModelOption {
  id: string;
  labelHu: string;
  labelEn: string;
}

export const WHISPER_MODELS: WhisperModelOption[] = [
  {
    id: "Xenova/whisper-tiny",
    labelHu: "Whisper Tiny (EU Cosmos alapértelmezett · ~40 MB)",
    labelEn: "Whisper Tiny (EU Cosmos default · ~40 MB)",
  },
  {
    id: "onnx-community/whisper-base",
    labelHu: "Whisper Base (Pontos · CPU ~75 MB)",
    labelEn: "Whisper Base (Balanced · CPU ~75 MB)",
  },
  {
    id: "onnx-community/whisper-small",
    labelHu: "Whisper Small (Legpontosabb magyar · ~240 MB)",
    labelEn: "Whisper Small (Highest accuracy · ~240 MB)",
  },
];

export const WHISPER_LANGUAGES = [
  { code: "hungarian", label: "Magyar" },
  { code: "english", label: "English" },
  { code: "german", label: "Deutsch" },
  { code: "spanish", label: "Español" },
  { code: "french", label: "Français" },
  { code: "auto", label: "Automatikus" },
];

export interface DictationState {
  phase: "idle" | "loading" | "recording" | "transcribing" | "error";
  modelId: string;
  readyModelId: string;
  progressPct: number;
  progressFile: string;
  audioLevel: number;
  durationSec: number;
  lastElapsedMs: number | null;
  errorMsg: string;
}

function resampleTo16k(input: Float32Array, srcRate: number): Float32Array {
  const targetRate = 16000;
  if (srcRate === targetRate || input.length === 0) {
    return input;
  }
  const ratio = srcRate / targetRate;
  const outLen = Math.max(1, Math.round(input.length / ratio));
  const out = new Float32Array(outLen);
  for (let i = 0; i < outLen; i++) {
    const pos = i * ratio;
    const i0 = Math.floor(pos);
    const i1 = Math.min(input.length - 1, i0 + 1);
    const frac = pos - i0;
    out[i] = input[i0] * (1 - frac) + input[i1] * frac;
  }
  return out;
}

export class Pcm16kRecorder {
  private stream: MediaStream | null = null;
  private ctx: AudioContext | null = null;
  private source: MediaStreamAudioSourceNode | null = null;
  private processor: ScriptProcessorNode | null = null;
  private chunks: Float32Array[] = [];
  private sampleRate = 16000;
  private startedAt = 0;
  private timerId: number | null = null;

  async start(onMeter: (level: number, durationSec: number) => void): Promise<void> {
    this.stopAndDiscard();
    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error(
        translatePair(
          getActiveUiLang(),
          "A mikrofon nem elérhető ebben a böngészőben/WebView-ban.",
          "Microphone is unavailable in this browser/WebView."
        )
      );
    }

    this.stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        channelCount: 1,
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
      video: false,
    });

    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) {
      throw new Error(
        translatePair(
          getActiveUiLang(),
          "AudioContext nem támogatott.",
          "AudioContext is not supported."
        )
      );
    }

    const ctx = new AudioCtx();
    this.ctx = ctx;
    this.sampleRate = ctx.sampleRate || 48000;
    this.chunks = [];
    this.startedAt = Date.now();

    const src = ctx.createMediaStreamSource(this.stream);
    const proc = ctx.createScriptProcessor(4096, 1, 1);
    let lastLevel = 0;

    proc.onaudioprocess = (ev) => {
      const ch = ev.inputBuffer.getChannelData(0);
      this.chunks.push(new Float32Array(ch));
      let sum = 0;
      for (let i = 0; i < ch.length; i += 8) {
        sum += Math.abs(ch[i]);
      }
      lastLevel = Math.min(1, (sum / (ch.length / 8)) * 5.5);
    };

    src.connect(proc);
    proc.connect(ctx.destination);
    this.source = src;
    this.processor = proc;

    this.timerId = window.setInterval(() => {
      const sec = Math.floor((Date.now() - this.startedAt) / 1000);
      onMeter(lastLevel, sec);
    }, 120);
  }

  stopAndCollect(): Float32Array {
    const totalLen = this.chunks.reduce((acc, c) => acc + c.length, 0);
    const merged = new Float32Array(totalLen);
    let offset = 0;
    for (const c of this.chunks) {
      merged.set(c, offset);
      offset += c.length;
    }
    const rate = this.sampleRate;
    this.cleanup();
    return resampleTo16k(merged, rate);
  }

  stopAndDiscard(): void {
    this.cleanup();
  }

  private cleanup() {
    if (this.timerId !== null) {
      window.clearInterval(this.timerId);
      this.timerId = null;
    }
    try {
      this.processor?.disconnect();
    } catch {
      // ignore
    }
    try {
      this.source?.disconnect();
    } catch {
      // ignore
    }
    if (this.ctx) {
      this.ctx.close().catch(() => {});
    }
    this.stream?.getTracks().forEach((t) => t.stop());
    this.processor = null;
    this.source = null;
    this.ctx = null;
    this.stream = null;
    this.chunks = [];
  }
}

export class WhisperDictationController {
  private worker: Worker | null = null;
  private recorder = new Pcm16kRecorder();
  private listeners = new Set<(st: DictationState) => void>();
  private pending = new Map<
    string,
    { resolve: (res: { text: string; elapsedMs: number }) => void; reject: (err: Error) => void }
  >();
  private loadResolvers: Array<{
    resolve: () => void;
    reject: (err: Error) => void;
  }> = [];

  private state: DictationState = {
    phase: "idle",
    modelId: WHISPER_MODELS[0].id,
    readyModelId: "",
    progressPct: 0,
    progressFile: "",
    audioLevel: 0,
    durationSec: 0,
    lastElapsedMs: null,
    errorMsg: "",
  };

  constructor(initialModelId?: string) {
    if (initialModelId && WHISPER_MODELS.some((m) => m.id === initialModelId)) {
      this.state.modelId = initialModelId;
    }
  }

  subscribe(fn: (st: DictationState) => void): () => void {
    this.listeners.add(fn);
    fn(this.state);
    return () => {
      this.listeners.delete(fn);
    };
  }

  getState(): DictationState {
    return this.state;
  }

  private emit(patch: Partial<DictationState>) {
    this.state = { ...this.state, ...patch };
    for (const fn of this.listeners) {
      fn(this.state);
    }
  }

  private ensureWorker(): Worker {
    if (this.worker) return this.worker;
    const w = new Worker(new URL("../workers/whisperWorker.ts", import.meta.url), {
      type: "module",
    });
    w.onmessage = (ev: MessageEvent<Record<string, unknown>>) => {
      const data = ev.data || {};
      const type = String(data.type || "");
      if (type === "PROGRESS") {
        const prog = (data.progress || {}) as {
          progress?: number;
          loaded?: number;
          total?: number;
          file?: string;
          status?: string;
        };
        let pct = this.state.progressPct;
        if (typeof prog.progress === "number") {
          pct = Math.min(100, Math.max(0, Math.round(prog.progress)));
        } else if (prog.loaded && prog.total) {
          pct = Math.min(100, Math.round((prog.loaded / prog.total) * 100));
        }
        const file = prog.file ? String(prog.file).split("/").pop() || "" : this.state.progressFile;
        this.emit({
          phase: this.state.phase === "recording" ? "recording" : "loading",
          progressPct: pct,
          progressFile: file,
        });
      } else if (type === "READY") {
        const readyModelId = String(data.modelId || this.state.modelId);
        this.emit({
          phase: "idle",
          readyModelId,
          progressPct: 100,
          progressFile: "",
          errorMsg: "",
        });
        const resolvers = this.loadResolvers.splice(0);
        resolvers.forEach((r) => r.resolve());
      } else if (type === "RESULT") {
        const reqId = String(data.requestId || "");
        const text = String(data.text || "");
        const elapsedMs = Number(data.elapsedMs || 0);
        this.emit({
          phase: "idle",
          readyModelId: this.state.modelId,
          lastElapsedMs: elapsedMs,
          errorMsg: "",
        });
        const entry = this.pending.get(reqId);
        if (entry) {
          this.pending.delete(reqId);
          entry.resolve({ text, elapsedMs });
        }
      } else if (type === "ERROR") {
        const errText = String(data.error || "Ismeretlen Whisper CPU hiba");
        const reqId = data.requestId ? String(data.requestId) : "";
        this.emit({ phase: "error", errorMsg: errText });
        if (reqId && this.pending.has(reqId)) {
          const entry = this.pending.get(reqId)!;
          this.pending.delete(reqId);
          entry.reject(new Error(errText));
        }
        const resolvers = this.loadResolvers.splice(0);
        resolvers.forEach((r) => r.reject(new Error(errText)));
      }
    };
    this.worker = w;
    return w;
  }

  setModel(modelId: string) {
    if (this.state.modelId === modelId) return;
    this.emit({
      modelId,
      readyModelId: this.state.readyModelId === modelId ? modelId : "",
      progressPct: 0,
      progressFile: "",
      errorMsg: "",
    });
  }

  async preload(modelId?: string): Promise<void> {
    const target = modelId || this.state.modelId;
    if (this.state.readyModelId === target) return;
    this.emit({
      phase: "loading",
      modelId: target,
      progressPct: 0,
      progressFile: "",
      errorMsg: "",
    });
    const w = this.ensureWorker();
    const mirror = resolveWhisperWorkerUrls();
    return new Promise((resolve, reject) => {
      this.loadResolvers.push({ resolve, reject });
      w.postMessage({ type: "LOAD", modelId: target, ...mirror });
    });
  }

  async startRecording(): Promise<void> {
    this.emit({ phase: "recording", audioLevel: 0, durationSec: 0, errorMsg: "" });
    try {
      await this.recorder.start((audioLevel, durationSec) => {
        if (this.state.phase === "recording") {
          this.emit({ audioLevel, durationSec });
        }
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.emit({ phase: "error", errorMsg: msg });
      throw err;
    }
  }

  async stopAndTranscribe(language: string): Promise<{ text: string; elapsedMs: number }> {
    const audio = this.recorder.stopAndCollect();
    if (audio.length < 3200) {
      this.emit({ phase: "idle", audioLevel: 0, durationSec: 0 });
      return { text: "", elapsedMs: 0 };
    }

    const needDownload = this.state.readyModelId !== this.state.modelId;
    this.emit({
      phase: needDownload ? "loading" : "transcribing",
      audioLevel: 0,
      errorMsg: "",
    });

    const w = this.ensureWorker();
    const mirror = resolveWhisperWorkerUrls();
    const requestId = `req_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    return new Promise((resolve, reject) => {
      this.pending.set(requestId, { resolve, reject });
      w.postMessage(
        {
          type: "TRANSCRIBE",
          requestId,
          modelId: this.state.modelId,
          language,
          audio,
          ...mirror,
        },
        [audio.buffer]
      );
    });
  }

  cancelRecording() {
    this.recorder.stopAndDiscard();
    this.emit({ phase: "idle", audioLevel: 0, durationSec: 0 });
  }

  dispose() {
    this.recorder.stopAndDiscard();
    this.worker?.terminate();
    this.worker = null;
    this.pending.clear();
    this.loadResolvers = [];
  }
}
