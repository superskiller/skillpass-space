import {
  api,
  cancelNativeMicRecording,
  drainNativeMicChunk,
  getMacosSpeechStatus,
  getNativeMicLevel,
  setNativeMicPaused,
  startNativeMicRecording,
  stopNativeMicRecording,
  transcribeMacosSpeechWav,
} from "../api/client";
import { getActiveUiLang, translatePair } from "../i18n/I18nContext";
import { resolveWhisperWorkerUrls } from "./sovereignty";
import {
  collapseRepetitionLoop,
  decodeWavBase64ToPcm16k,
  downsampleTo16kAntiAliased,
  encodePcm16kToWavBase64,
  normalizeSpeechPcm,
  trimSilenceAndDetectSpeech,
  whisperLangToBcp47,
  whisperLangToIso2,
  type VadTrimResult,
} from "./recordpassHelpers";

export { trimSilenceAndDetectSpeech, type VadTrimResult };

export interface WhisperModelOption {
  id: string;
  labelHu: string;
  labelEn: string;
  diskMb: number;
  ramMb: number;
  cpuTier: "recommended" | "balanced" | "heavy";
}

export const WHISPER_MODELS: WhisperModelOption[] = [
  {
    id: "onnx-community/whisper-base",
    labelHu: "Whisper Base (EU Cosmos alapértelmezett · pontos magyar · ~75 MB)",
    labelEn: "Whisper Base (EU Cosmos default · accurate · ~75 MB)",
    diskMb: 75,
    ramMb: 210,
    cpuTier: "recommended",
  },
  {
    id: "Xenova/whisper-tiny",
    labelHu: "Whisper Tiny (Ultra könnyű · angolhoz ajánlott · ~40 MB)",
    labelEn: "Whisper Tiny (Ultra-light · best for English · ~40 MB)",
    diskMb: 40,
    ramMb: 120,
    cpuTier: "balanced",
  },
  {
    id: "onnx-community/whisper-small",
    labelHu: "Whisper Small (Legpontosabb magyar · ~240 MB)",
    labelEn: "Whisper Small (Highest accuracy · ~240 MB)",
    diskMb: 240,
    ramMb: 520,
    cpuTier: "heavy",
  },
];

export const WHISPER_LANGUAGES = [
  { code: "auto", label: "Auto" },
  { code: "hungarian", label: "Magyar" },
  { code: "english", label: "English" },
  { code: "german", label: "Deutsch" },
  { code: "spanish", label: "Español" },
  { code: "french", label: "Français" },
  { code: "italian", label: "Italiano" },
  { code: "portuguese", label: "Português" },
  { code: "dutch", label: "Nederlands" },
  { code: "polish", label: "Polski" },
  { code: "czech", label: "Čeština" },
  { code: "slovak", label: "Slovenčina" },
  { code: "romanian", label: "Română" },
  { code: "serbian", label: "Srpski" },
  { code: "croatian", label: "Hrvatski" },
  { code: "bulgarian", label: "Български" },
  { code: "turkish", label: "Türkçe" },
  { code: "greek", label: "Ελληνικά" },
  { code: "russian", label: "Русский" },
  { code: "ukrainian", label: "Українська" },
  { code: "danish", label: "Dansk" },
  { code: "norwegian", label: "Norsk" },
  { code: "swedish", label: "Svenska" },
  { code: "hebrew", label: "עברית" },
  { code: "arabic", label: "العربية" },
  { code: "hindi", label: "हिन्दी" },
  { code: "bengali", label: "বাংলা" },
  { code: "chinese", label: "中文" },
  { code: "japanese", label: "日本語" },
  { code: "korean", label: "한국어" },
  { code: "vietnamese", label: "Tiếng Việt" },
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
  return downsampleTo16kAntiAliased(input, srcRate, 16000);
}

export interface AudioInputDeviceOption {
  deviceId: string;
  label: string;
}

export async function listAudioInputDevices(): Promise<AudioInputDeviceOption[]> {
  if (!navigator.mediaDevices?.enumerateDevices) return [];
  try {
    const all = await navigator.mediaDevices.enumerateDevices();
    return all
      .filter((d) => d.kind === "audioinput")
      .map((d, idx) => ({
        deviceId: d.deviceId,
        label: d.label || `Microphone ${idx + 1}`,
      }));
  } catch {
    return [];
  }
}

export class Pcm16kRecorder {
  private stream: MediaStream | null = null;
  private ctx: AudioContext | null = null;
  private source: MediaStreamAudioSourceNode | null = null;
  private processor: ScriptProcessorNode | null = null;
  private silentGain: GainNode | null = null;
  private chunks: Float32Array[] = [];
  private sampleRate = 16000;
  private startedAt = 0;
  private timerId: number | null = null;
  private paused = false;
  private lastLevel = 0;

  async start(
    onMeter: (level: number, durationSec: number) => void,
    deviceId?: string
  ): Promise<void> {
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

    const baseAudio: MediaTrackConstraints = {
      channelCount: 1,
      echoCancellation: false,
      noiseSuppression: false,
      autoGainControl: true,
    };
    try {
      this.stream = await navigator.mediaDevices.getUserMedia({
        audio: deviceId ? { ...baseAudio, deviceId: { exact: deviceId } } : baseAudio,
        video: false,
      });
    } catch {
      this.stream = await navigator.mediaDevices.getUserMedia({
        audio: baseAudio,
        video: false,
      });
    }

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

    // Use native hardware sample rate in WebView and downsample with our anti-aliased filter
    const ctx = new AudioCtx();
    if (ctx.state === "suspended") {
      try {
        await ctx.resume();
      } catch {
        // ignore resume errors
      }
    }
    this.ctx = ctx;
    this.sampleRate = ctx.sampleRate || 48000;
    this.chunks = [];
    this.startedAt = Date.now();

    const src = ctx.createMediaStreamSource(this.stream);
    const proc = ctx.createScriptProcessor(4096, 1, 1);
    const silentGain = ctx.createGain();
    silentGain.gain.value = 0;
    this.paused = false;
    this.lastLevel = 0;

    proc.onaudioprocess = (ev) => {
      if (this.paused) {
        this.lastLevel = 0;
        ev.outputBuffer.getChannelData(0).fill(0);
        return;
      }
      const ch = ev.inputBuffer.getChannelData(0);
      this.chunks.push(new Float32Array(ch));
      ev.outputBuffer.getChannelData(0).fill(0);
      let sumSq = 0;
      const step = 4;
      let cnt = 0;
      for (let i = 0; i < ch.length; i += step) {
        sumSq += ch[i] * ch[i];
        cnt++;
      }
      const rms = Math.sqrt(sumSq / Math.max(1, cnt));
      this.lastLevel = Math.min(1, rms * 14);
    };

    src.connect(proc);
    proc.connect(silentGain);
    silentGain.connect(ctx.destination);
    this.source = src;
    this.processor = proc;
    this.silentGain = silentGain;

    this.timerId = window.setInterval(() => {
      const sec = Math.floor((Date.now() - this.startedAt) / 1000);
      onMeter(this.paused ? 0 : this.lastLevel, sec);
    }, 90);
  }

  setPaused(paused: boolean) {
    this.paused = paused;
    if (paused) this.lastLevel = 0;
  }

  drainChunk(): Float32Array {
    if (this.chunks.length === 0) return new Float32Array(0);
    const take = this.chunks.splice(0);
    const totalLen = take.reduce((acc, c) => acc + c.length, 0);
    const merged = new Float32Array(totalLen);
    let offset = 0;
    for (const c of take) {
      merged.set(c, offset);
      offset += c.length;
    }
    return resampleTo16k(merged, this.sampleRate);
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
      this.silentGain?.disconnect();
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
    this.silentGain = null;
    this.source = null;
    this.ctx = null;
    this.stream = null;
    this.chunks = [];
  }
}

export class WhisperDictationController {
  private static readonly LOAD_TIMEOUT_MS = 90_000;
  private static readonly TRANSCRIBE_TIMEOUT_MS = 45_000;

  private worker: Worker | null = null;
  private recorder = new Pcm16kRecorder();
  private listeners = new Set<(st: DictationState) => void>();
  private pending = new Map<
    string,
    {
      resolve: (res: { text: string; elapsedMs: number }) => void;
      reject: (err: Error) => void;
      timeoutId: number;
    }
  >();
  private loadResolvers: Array<{
    resolve: () => void;
    reject: (err: Error) => void;
    timeoutId: number;
  }> = [];
  private idleTimerId: number | null = null;
  private idleUnloadSec = 300;
  private vadEnabled = true;
  private vadThreshold = 0.004;
  private usingNativeMic = false;
  private nativePollTimer: number | null = null;
  private nativeStartedAt = 0;
  private paused = false;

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

  private failAndResetWorker(errText: string) {
    const err = new Error(errText);
    const pendingEntries = Array.from(this.pending.values());
    this.pending.clear();
    for (const entry of pendingEntries) {
      window.clearTimeout(entry.timeoutId);
      entry.reject(err);
    }
    const resolvers = this.loadResolvers.splice(0);
    for (const r of resolvers) {
      window.clearTimeout(r.timeoutId);
      r.reject(err);
    }
    if (this.worker) {
      try {
        this.worker.terminate();
      } catch {
        // ignore terminate errors
      }
      this.worker = null;
    }
    this.emit({ phase: "error", readyModelId: "", audioLevel: 0, errorMsg: errText });
  }

  private ensureWorker(): Worker {
    if (this.worker) return this.worker;
    const w = new Worker(new URL("../workers/whisperWorker.ts", import.meta.url), {
      type: "module",
    });
    w.onerror = (ev) => {
      ev.preventDefault?.();
      this.failAndResetWorker(ev.message || "Whisper CPU worker error");
    };
    w.onmessageerror = () => {
      this.failAndResetWorker("Whisper CPU worker message serialization error");
    };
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
        // Never clobber an active recording phase back to idle when background pre-warm finishes
        this.emit({
          phase: this.state.phase === "recording" ? "recording" : "idle",
          readyModelId,
          progressPct: 100,
          progressFile: "",
          errorMsg: "",
        });
        const resolvers = this.loadResolvers.splice(0);
        resolvers.forEach((r) => {
          window.clearTimeout(r.timeoutId);
          r.resolve();
        });
      } else if (type === "UNLOADED") {
        this.emit({ phase: "idle", readyModelId: "", progressPct: 0, progressFile: "" });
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
        this.bumpIdleUnload();
        const entry = this.pending.get(reqId);
        if (entry) {
          window.clearTimeout(entry.timeoutId);
          this.pending.delete(reqId);
          entry.resolve({ text, elapsedMs });
        }
      } else if (type === "ERROR") {
        const errText = String(data.error || "Ismeretlen Whisper CPU hiba");
        const reqId = data.requestId ? String(data.requestId) : "";
        this.emit({ phase: "error", errorMsg: errText });
        if (reqId && this.pending.has(reqId)) {
          const entry = this.pending.get(reqId)!;
          window.clearTimeout(entry.timeoutId);
          this.pending.delete(reqId);
          entry.reject(new Error(errText));
        }
        const resolvers = this.loadResolvers.splice(0);
        resolvers.forEach((r) => {
          window.clearTimeout(r.timeoutId);
          r.reject(new Error(errText));
        });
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
      const entry = {
        resolve,
        reject,
        timeoutId: 0,
      };
      entry.timeoutId = window.setTimeout(() => {
        if (!this.loadResolvers.includes(entry)) return;
        this.failAndResetWorker(
          translatePair(
            getActiveUiLang(),
            "A Whisper CPU modell betöltése túllépte az időkeretet (90 mp).",
            "Whisper CPU model loading timed out (90 s)."
          )
        );
      }, WhisperDictationController.LOAD_TIMEOUT_MS);
      this.loadResolvers.push(entry);
      w.postMessage({ type: "LOAD", modelId: target, ...mirror });
    });
  }

  private preloadBackground(modelId?: string): void {
    const target = modelId || this.state.modelId;
    if (this.state.readyModelId === target || this.loadResolvers.length > 0) return;
    try {
      const w = this.ensureWorker();
      const mirror = resolveWhisperWorkerUrls();
      w.postMessage({ type: "LOAD", modelId: target, ...mirror });
    } catch {
      // non-fatal — transcribePcm will trigger load if needed
    }
  }

  private clearNativePoll() {
    if (this.nativePollTimer !== null) {
      window.clearInterval(this.nativePollTimer);
      this.nativePollTimer = null;
    }
  }

  async startRecording(opts?: {
    preferredDeviceId?: string;
    useNativeMacAudio?: boolean;
  }): Promise<"native_coreaudio" | "webview"> {
    this.clearNativePoll();
    this.usingNativeMic = false;
    this.emit({ phase: "recording", audioLevel: 0, durationSec: 0, errorMsg: "" });
    const tryNative =
      opts?.useNativeMacAudio !== false &&
      !opts?.preferredDeviceId &&
      typeof window !== "undefined" &&
      Boolean(window.__TAURI_INTERNALS__) &&
      /Mac/i.test(navigator.platform || navigator.userAgent);
    if (tryNative) {
      try {
        const started = await startNativeMicRecording();
        if (started) {
          this.usingNativeMic = true;
          this.nativeStartedAt = Date.now();
          this.nativePollTimer = window.setInterval(() => {
            if (this.state.phase !== "recording") return;
            const sec = Math.floor((Date.now() - this.nativeStartedAt) / 1000);
            void getNativeMicLevel().then((lv) => {
              if (this.state.phase === "recording") {
                this.emit({ audioLevel: Math.max(0, Math.min(1, lv)), durationSec: sec });
              }
            });
          }, 90);
          return "native_coreaudio";
        }
      } catch {
        // Fall through cleanly to WebView getUserMedia
      }
    }
    try {
      await this.recorder.start((audioLevel, durationSec) => {
        if (this.state.phase === "recording") {
          this.emit({ audioLevel, durationSec });
        }
      }, opts?.preferredDeviceId);
      // Pre-warm the ONNX WASM pipeline in the background only if needed
      this.preloadBackground(this.state.modelId);
      return "webview";
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.emit({ phase: "error", errorMsg: msg });
      throw err;
    }
  }

  configurePowerSaving(opts: { idleUnloadSec?: number; vadEnabled?: boolean; vadThreshold?: number }) {
    if (typeof opts.idleUnloadSec === "number") {
      this.idleUnloadSec = opts.idleUnloadSec;
    }
    if (typeof opts.vadEnabled === "boolean") {
      this.vadEnabled = opts.vadEnabled;
    }
    if (typeof opts.vadThreshold === "number") {
      this.vadThreshold = opts.vadThreshold;
    }
  }

  private bumpIdleUnload() {
    if (this.idleTimerId !== null) {
      window.clearTimeout(this.idleTimerId);
      this.idleTimerId = null;
    }
    if (this.idleUnloadSec > 0) {
      this.idleTimerId = window.setTimeout(() => {
        this.unloadModel();
      }, this.idleUnloadSec * 1000);
    }
  }

  unloadModel() {
    if (this.idleTimerId !== null) {
      window.clearTimeout(this.idleTimerId);
      this.idleTimerId = null;
    }
    if (this.worker && this.state.phase === "idle") {
      this.worker.postMessage({ type: "UNLOAD", modelId: this.state.modelId });
      this.emit({ readyModelId: "", progressPct: 0, progressFile: "" });
    }
  }

  async transcribePcm(
    pcm: Float32Array,
    language: string
  ): Promise<{ text: string; elapsedMs: number; speechDurationMs: number }> {
    let audio = pcm;
    let speechDurationMs = Math.round((pcm.length / 16000) * 1000);
    if (this.vadEnabled) {
      const vad = trimSilenceAndDetectSpeech(pcm, this.vadThreshold, 16000);
      if (!vad.hasSpeech) {
        this.emit({ phase: "idle", audioLevel: 0 });
        return { text: "", elapsedMs: 0, speechDurationMs: 0 };
      }
      audio = vad.audio;
      speechDurationMs = vad.speechDurationMs;
    }
    if (audio.length < 2400) {
      this.emit({ phase: "idle", audioLevel: 0 });
      return { text: "", elapsedMs: 0, speechDurationMs: 0 };
    }
    audio = normalizeSpeechPcm(audio);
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
      const timeoutMs = needDownload
        ? WhisperDictationController.LOAD_TIMEOUT_MS
        : WhisperDictationController.TRANSCRIBE_TIMEOUT_MS;
      const timeoutId = window.setTimeout(() => {
        if (!this.pending.has(requestId)) return;
        this.failAndResetWorker(
          translatePair(
            getActiveUiLang(),
            "Az átírás túllépte az időkeretet — a feldolgozó újraindítva.",
            "Transcription timed out — worker restarted."
          )
        );
      }, timeoutMs);
      this.pending.set(requestId, {
        resolve: (res) => resolve({ ...res, speechDurationMs }),
        reject,
        timeoutId,
      });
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

  setPaused(paused: boolean) {
    this.paused = paused;
    if (this.usingNativeMic) {
      void setNativeMicPaused(paused);
    } else {
      this.recorder.setPaused(paused);
    }
    if (paused && this.state.phase === "recording") {
      this.emit({ audioLevel: 0 });
    }
  }

  isPaused(): boolean {
    return this.paused;
  }

  async drainChunkAudio(): Promise<{
    pcm: Float32Array;
    wavBase64?: string;
    peakRms: number;
    source: "native_coreaudio" | "webview";
  }> {
    if (this.usingNativeMic) {
      const res = await drainNativeMicChunk();
      if (!res.ok) {
        return { pcm: new Float32Array(0), peakRms: 0, source: "native_coreaudio" };
      }
      return {
        pcm: decodeWavBase64ToPcm16k(res.wav_base64),
        wavBase64: res.wav_base64,
        peakRms: res.peak_rms || 0,
        source: "native_coreaudio",
      };
    }
    const pcm = this.recorder.drainChunk();
    let peakRms = 0;
    const win = 320;
    for (let i = 0; i < pcm.length; i += win) {
      const end = Math.min(pcm.length, i + win);
      let s = 0;
      for (let j = i; j < end; j++) s += pcm[j] * pcm[j];
      const rms = Math.sqrt(s / Math.max(1, end - i));
      if (rms > peakRms) peakRms = rms;
    }
    return { pcm, peakRms, source: "webview" };
  }

  async stopAndCollectAudio(): Promise<{
    pcm: Float32Array;
    wavBase64?: string;
    peakRms: number;
    source: "native_coreaudio" | "webview";
  }> {
    if (this.usingNativeMic) {
      this.clearNativePoll();
      this.usingNativeMic = false;
      this.emit({ phase: "transcribing", audioLevel: 0 });
      const res = await stopNativeMicRecording();
      if (!res.ok) {
        this.emit({ phase: "idle", audioLevel: 0 });
        throw new Error(res.error || "CoreAudio stop failed");
      }
      const pcm = decodeWavBase64ToPcm16k(res.wav_base64);
      return {
        pcm,
        wavBase64: res.wav_base64,
        peakRms: res.peak_rms || 0,
        source: "native_coreaudio",
      };
    }
    const pcm = this.recorder.stopAndCollect();
    let peakRms = 0;
    const win = 320;
    for (let i = 0; i < pcm.length; i += win) {
      const end = Math.min(pcm.length, i + win);
      let s = 0;
      for (let j = i; j < end; j++) s += pcm[j] * pcm[j];
      const rms = Math.sqrt(s / Math.max(1, end - i));
      if (rms > peakRms) peakRms = rms;
    }
    return { pcm, peakRms, source: "webview" };
  }

  stopAndCollectPcm(): Float32Array {
    return this.recorder.stopAndCollect();
  }

  async stopAndTranscribe(language: string): Promise<{ text: string; elapsedMs: number }> {
    const audio = this.recorder.stopAndCollect();
    const res = await this.transcribePcm(audio, language);
    return { text: res.text, elapsedMs: res.elapsedMs };
  }

  cancelRecording() {
    this.clearNativePoll();
    if (this.usingNativeMic) {
      this.usingNativeMic = false;
      void cancelNativeMicRecording();
    } else {
      this.recorder.stopAndDiscard();
    }
    this.emit({ phase: "idle", audioLevel: 0, durationSec: 0 });
  }

  dispose() {
    this.clearNativePoll();
    if (this.usingNativeMic) {
      this.usingNativeMic = false;
      void cancelNativeMicRecording();
    }
    if (this.idleTimerId !== null) {
      window.clearTimeout(this.idleTimerId);
      this.idleTimerId = null;
    }
    for (const entry of this.pending.values()) {
      window.clearTimeout(entry.timeoutId);
    }
    for (const r of this.loadResolvers) {
      window.clearTimeout(r.timeoutId);
    }
    this.recorder.stopAndDiscard();
    this.worker?.terminate();
    this.worker = null;
    this.pending.clear();
    this.loadResolvers = [];
  }
}

export class ChunkedPcm16kRecorder {
  private streams: MediaStream[] = [];
  private ctx: AudioContext | null = null;
  private processor: ScriptProcessorNode | null = null;
  private chunks: Float32Array[] = [];
  private sampleRate = 16000;
  private chunkTimer: number | null = null;
  private meterTimer: number | null = null;
  private startedAt = 0;

  async start(opts: {
    includeSystemAudio?: boolean;
    chunkSeconds?: number;
    onChunk: (pcm16k: Float32Array, elapsedSec: number) => void;
    onMeter?: (level: number, elapsedSec: number) => void;
  }): Promise<{ gotSystemAudio: boolean }> {
    this.stop();
    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error("Microphone unavailable");
    }
    const micStream = await navigator.mediaDevices.getUserMedia({
      audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      video: false,
    });
    this.streams = [micStream];

    let gotSystemAudio = false;
    let sysStream: MediaStream | null = null;
    if (opts.includeSystemAudio && navigator.mediaDevices.getDisplayMedia) {
      try {
        sysStream = await navigator.mediaDevices.getDisplayMedia({ audio: true, video: true });
        // Drop video tracks immediately to save CPU/RAM — we only need audio.
        sysStream.getVideoTracks().forEach((t) => t.stop());
        if (sysStream.getAudioTracks().length > 0) {
          this.streams.push(sysStream);
          gotSystemAudio = true;
        }
      } catch {
        gotSystemAudio = false;
      }
    }

    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    let ctx: AudioContext;
    try {
      ctx = new AudioCtx({ sampleRate: 16000 });
    } catch {
      ctx = new AudioCtx();
    }
    if (ctx.state === "suspended") {
      try {
        await ctx.resume();
      } catch {
        // ignore resume errors
      }
    }
    this.ctx = ctx;
    this.sampleRate = ctx.sampleRate || 48000;
    this.chunks = [];
    this.startedAt = Date.now();

    const proc = ctx.createScriptProcessor(4096, 1, 1);
    const silentGain = ctx.createGain();
    silentGain.gain.value = 0;
    const micSrc = ctx.createMediaStreamSource(micStream);
    micSrc.connect(proc);
    if (sysStream && sysStream.getAudioTracks().length > 0) {
      const sysSrc = ctx.createMediaStreamSource(sysStream);
      sysSrc.connect(proc);
    }

    let lastLevel = 0;
    proc.onaudioprocess = (ev) => {
      const ch = ev.inputBuffer.getChannelData(0);
      this.chunks.push(new Float32Array(ch));
      ev.outputBuffer.getChannelData(0).fill(0);
      let sum = 0;
      for (let i = 0; i < ch.length; i += 8) sum += Math.abs(ch[i]);
      lastLevel = Math.min(1, (sum / (ch.length / 8)) * 5.5);
    };
    proc.connect(silentGain);
    silentGain.connect(ctx.destination);
    this.processor = proc;

    const flush = () => {
      if (this.chunks.length === 0) return;
      const take = this.chunks.splice(0);
      const total = take.reduce((a, b) => a + b.length, 0);
      const merged = new Float32Array(total);
      let off = 0;
      for (const c of take) {
        merged.set(c, off);
        off += c.length;
      }
      const pcm = resampleTo16k(merged, this.sampleRate);
      opts.onChunk(pcm, Math.floor((Date.now() - this.startedAt) / 1000));
    };

    const chunkMs = Math.max(8000, (opts.chunkSeconds || 15) * 1000);
    this.chunkTimer = window.setInterval(flush, chunkMs);
    this.meterTimer = window.setInterval(() => {
      opts.onMeter?.(lastLevel, Math.floor((Date.now() - this.startedAt) / 1000));
    }, 150);

    return { gotSystemAudio };
  }

  flushAndStop(): Float32Array {
    const take = this.chunks.splice(0);
    const rate = this.sampleRate;
    this.stop();
    if (take.length === 0) return new Float32Array(0);
    const total = take.reduce((a, b) => a + b.length, 0);
    const merged = new Float32Array(total);
    let off = 0;
    for (const c of take) {
      merged.set(c, off);
      off += c.length;
    }
    return resampleTo16k(merged, rate);
  }

  stop() {
    if (this.chunkTimer !== null) {
      window.clearInterval(this.chunkTimer);
      this.chunkTimer = null;
    }
    if (this.meterTimer !== null) {
      window.clearInterval(this.meterTimer);
      this.meterTimer = null;
    }
    try {
      this.processor?.disconnect();
    } catch {
      // ignore
    }
    this.ctx?.close().catch(() => {});
    this.streams.forEach((s) => s.getTracks().forEach((t) => t.stop()));
    this.streams = [];
    this.processor = null;
    this.ctx = null;
    this.chunks = [];
  }
}

export function playRecordCue(kind: "start" | "stop" | "success" | "error") {
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    const tones: Record<string, [number, number, number]> = {
      start: [520, 680, 0.09],
      stop: [520, 380, 0.09],
      success: [660, 880, 0.11],
      error: [260, 190, 0.16],
    };
    const [f1, f2, dur] = tones[kind] || tones.start;
    osc.type = "sine";
    osc.frequency.setValueAtTime(f1, ctx.currentTime);
    osc.frequency.exponentialRampToValueAtTime(f2, ctx.currentTime + dur);
    gain.gain.setValueAtTime(0.06, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + dur + 0.02);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + dur + 0.03);
    window.setTimeout(() => ctx.close().catch(() => {}), 250);
  } catch {
    // Web Audio unavailable — ignore silently
  }
}

export interface HybridTranscribeResult {
  text: string;
  elapsedMs: number;
  speechDurationMs: number;
  engineUsed: "cloud_byok" | "whisper_cli" | "macos_speech" | "wasm" | "none";
  modelUsed: string;
  peakRms: number;
  emptyReason?: "mic_silent" | "empty_asr";
}

export interface HybridTranscribeOptions {
  pcm: Float32Array;
  wavBase64?: string;
  language: string;
  asrEngine?: string;
  nativeWhisperModel?: string;
  hasWhisperCli?: boolean;
  nativeModelsInstalled?: string[];
  cloudAsrProvider?: string;
  cloudAsrModel?: string;
  cloudAsrConfigured?: boolean;
  macosSpeechAllowServer?: boolean;
  allowQuietFallback?: boolean;
  dictionaryHints?: string[];
  contextHint?: string;
  controller: WhisperDictationController;
  vadEnabled?: boolean;
  vadThreshold?: number;
}

/**
 * Four-tier Hybrid ASR orchestrator:
 *   1. Opt-in Cloud Pro BYOK (Groq / OpenAI / Gemini / ElevenLabs — ONLY when user configured key)
 *   2. Native cross-platform whisper.cpp (Metal on macOS / AVX2 on Win & Linux)
 *   3. macOS Apple Speech.framework (on-device, or server-backed only when user opted in)
 *   4. Local WASM CPU fallback (Whisper Base q8)
 */
export async function transcribePcmHybrid(
  opts: HybridTranscribeOptions
): Promise<HybridTranscribeResult> {
  const t0 = performance.now();
  let audio = opts.pcm;
  let speechDurationMs = Math.round((opts.pcm.length / 16000) * 1000);
  let peakRms = 0;

  if (opts.vadEnabled !== false) {
    const vad = trimSilenceAndDetectSpeech(
      opts.pcm,
      opts.vadThreshold ?? 0.004,
      16000,
      { allowQuietFallback: opts.allowQuietFallback !== false }
    );
    peakRms = vad.peakRms;
    if (!vad.hasSpeech) {
      return {
        text: "",
        elapsedMs: 0,
        speechDurationMs: 0,
        engineUsed: "none",
        modelUsed: "",
        peakRms,
        emptyReason: "mic_silent",
      };
    }
    audio = vad.audio;
    speechDurationMs = vad.speechDurationMs;
  }
  if (audio.length < 2400) {
    return {
      text: "",
      elapsedMs: 0,
      speechDurationMs: 0,
      engineUsed: "none",
      modelUsed: "",
      peakRms,
      emptyReason: "mic_silent",
    };
  }
  audio = normalizeSpeechPcm(audio);

  const requested = (opts.asrEngine || "auto").toLowerCase();
  const bcp47 = whisperLangToBcp47(opts.language);
  const iso2 = whisperLangToIso2(opts.language);
  const nativeModel = opts.nativeWhisperModel || "ggml-large-v3-turbo-q5_0.bin";
  const hasNativeModel = Boolean(
    opts.hasWhisperCli &&
      (opts.nativeModelsInstalled || []).includes(nativeModel)
  );
  const hasCloudByok = Boolean(opts.cloudAsrProvider && opts.cloudAsrConfigured);
  const hints = (opts.dictionaryHints || []).slice(0, 30);

  const order: Array<"cloud_byok" | "whisper_cli" | "macos_speech" | "wasm"> =
    requested === "cloud_byok"
      ? ["cloud_byok", "whisper_cli", "macos_speech", "wasm"]
      : requested === "whisper_cli"
        ? ["whisper_cli", "macos_speech", "wasm"]
        : requested === "macos_speech"
          ? ["macos_speech", "whisper_cli", "wasm"]
          : requested === "wasm"
            ? ["wasm"]
            : ["cloud_byok", "whisper_cli", "macos_speech", "wasm"];

  let wavB64: string | null = null;
  const getWav = () => {
    if (wavB64 === null) wavB64 = encodePcm16kToWavBase64(audio, 16000);
    return wavB64;
  };

  for (const engine of order) {
    if (engine === "cloud_byok") {
      if (!hasCloudByok) continue;
      try {
        const res = await api.transcribeRecordPassCloud({
          wav_base64: getWav(),
          language: iso2,
          provider: opts.cloudAsrProvider,
          model: opts.cloudAsrModel,
          context_hint: opts.contextHint || "",
        });
        if (res.ok && res.text.trim()) {
          return {
            text: collapseRepetitionLoop(res.text.trim()),
            elapsedMs: res.elapsed_ms || Math.round(performance.now() - t0),
            speechDurationMs,
            engineUsed: "cloud_byok",
            modelUsed: res.model || `${opts.cloudAsrProvider}`,
            peakRms,
          };
        }
      } catch {
        // fall through cleanly to local engine
      }
      continue;
    }

    if (engine === "whisper_cli") {
      if (requested !== "whisper_cli" && !hasNativeModel) continue;
      try {
        const res = await api.transcribeRecordPassNative({
          wav_base64: getWav(),
          language: iso2,
          model_file: nativeModel,
          context_hint: opts.contextHint || "",
        });
        if (res.ok && res.text.trim()) {
          return {
            text: collapseRepetitionLoop(res.text.trim()),
            elapsedMs: res.elapsed_ms || Math.round(performance.now() - t0),
            speechDurationMs,
            engineUsed: "whisper_cli",
            modelUsed: nativeModel,
            peakRms,
          };
        }
      } catch {
        // fall through cleanly to next engine
      }
      continue;
    }

    if (engine === "macos_speech") {
      try {
        const st = await getMacosSpeechStatus(bcp47);
        const allowServer = Boolean(opts.macosSpeechAllowServer);
        if (!st.on_device && !(allowServer && st.available)) continue;
        const res = await transcribeMacosSpeechWav(getWav(), bcp47, hints, allowServer);
        if (res.ok && res.text.trim()) {
          return {
            text: collapseRepetitionLoop(res.text.trim()),
            elapsedMs: res.elapsed_ms || Math.round(performance.now() - t0),
            speechDurationMs,
            engineUsed: "macos_speech",
            modelUsed: bcp47,
            peakRms,
          };
        }
      } catch {
        // fall through cleanly to WASM fallback
      }
      continue;
    }

    if (engine === "wasm") {
      const wasmRes = await opts.controller.transcribePcm(audio, opts.language);
      const clean = collapseRepetitionLoop(wasmRes.text.trim());
      return {
        text: clean,
        elapsedMs: wasmRes.elapsedMs || Math.round(performance.now() - t0),
        speechDurationMs: wasmRes.speechDurationMs || speechDurationMs,
        engineUsed: "wasm",
        modelUsed: opts.controller.getState().modelId,
        peakRms,
        emptyReason: clean ? undefined : "empty_asr",
      };
    }
  }

  return {
    text: "",
    elapsedMs: Math.round(performance.now() - t0),
    speechDurationMs,
    engineUsed: "none",
    modelUsed: "",
    peakRms,
    emptyReason: "empty_asr",
  };
}

// =========================================================================
// Shared Persistent Background Recording Session (survives tab/app switches)
// =========================================================================

export interface BgRecordStatus {
  active: boolean;
  paused: boolean;
  elapsedSec: number;
  maxMinutes: number; // 0 = unlimited
  chunkCount: number;
  wordCount: number;
  engineLabel: string;
  source: "view" | "overlay";
  minimized: boolean;
  target: "dictate" | "polish" | "note";
}

let sharedController: WhisperDictationController | null = null;
export function getSharedRecordPassController(initialModelId?: string): WhisperDictationController {
  if (!sharedController) {
    sharedController = new WhisperDictationController(initialModelId);
  }
  return sharedController;
}

const DEFAULT_BG_STATUS: BgRecordStatus = {
  active: false,
  paused: false,
  elapsedSec: 0,
  maxMinutes: 0,
  chunkCount: 0,
  wordCount: 0,
  engineLabel: "",
  source: "view",
  minimized: false,
  target: "dictate",
};

let currentBgStatus: BgRecordStatus = { ...DEFAULT_BG_STATUS };
const bgListeners = new Set<(st: BgRecordStatus) => void>();
let bgActionHandler: ((cmd: "pause" | "resume" | "stop" | "show") => void) | null = null;

export function getBgRecordStatus(): BgRecordStatus {
  return currentBgStatus;
}

export function emitBgRecordStatus(next: BgRecordStatus) {
  currentBgStatus = next;
  for (const fn of bgListeners) {
    fn(currentBgStatus);
  }
}

export function subscribeBgRecordStatus(fn: (st: BgRecordStatus) => void): () => void {
  bgListeners.add(fn);
  fn(currentBgStatus);
  return () => {
    bgListeners.delete(fn);
  };
}

export function registerBgRecordActionHandler(
  fn: ((cmd: "pause" | "resume" | "stop" | "show") => void) | null
) {
  bgActionHandler = fn;
}

export function dispatchBgRecordAction(cmd: "pause" | "resume" | "stop" | "show") {
  bgActionHandler?.(cmd);
}
