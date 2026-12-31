export interface VadTrimResult {
  audio: Float32Array;
  hasSpeech: boolean;
  speechDurationMs: number;
  trimmedLeadMs: number;
  trimmedTrailMs: number;
  peakRms: number;
}

/**
 * Adaptive CPU-friendly energy VAD + leading/trailing silence trimmer (16 kHz mono PCM).
 * Computes peak RMS first, adapts threshold for quiet mics, keeps 280 ms padding on both
 * ends, and optionally keeps the full recording instead of dropping quiet user speech.
 */
export function trimSilenceAndDetectSpeech(
  pcm: Float32Array,
  threshold = 0.004,
  sampleRate = 16000,
  opts?: { allowQuietFallback?: boolean }
): VadTrimResult {
  if (!pcm || pcm.length === 0) {
    return {
      audio: new Float32Array(0),
      hasSpeech: false,
      speechDurationMs: 0,
      trimmedLeadMs: 0,
      trimmedTrailMs: 0,
      peakRms: 0,
    };
  }
  const winSize = Math.max(160, Math.round(sampleRate * 0.02)); // 20 ms frames
  const padSamples = Math.round(sampleRate * 0.28); // 280 ms padding
  const numFrames = Math.ceil(pcm.length / winSize);
  const frameRms = new Float32Array(numFrames);

  let peakRms = 0;
  for (let f = 0; f < numFrames; f++) {
    const start = f * winSize;
    const end = Math.min(pcm.length, start + winSize);
    let sumSq = 0;
    for (let i = start; i < end; i++) {
      sumSq += pcm[i] * pcm[i];
    }
    const rms = Math.sqrt(sumSq / Math.max(1, end - start));
    frameRms[f] = rms;
    if (rms > peakRms) peakRms = rms;
  }

  // Truly dead/muted microphone — no usable signal
  if (peakRms < 0.0006) {
    return {
      audio: new Float32Array(0),
      hasSpeech: false,
      speechDurationMs: 0,
      trimmedLeadMs: 0,
      trimmedTrailMs: 0,
      peakRms,
    };
  }

  const effThreshold = Math.max(0.0015, Math.min(threshold, peakRms * 0.14));
  let firstActive = -1;
  let lastActive = -1;
  for (let f = 0; f < numFrames; f++) {
    if (frameRms[f] >= effThreshold) {
      if (firstActive === -1) firstActive = f;
      lastActive = f;
    }
  }

  if (firstActive === -1 || lastActive === -1) {
    if (opts?.allowQuietFallback !== false && pcm.length >= Math.round(sampleRate * 0.35)) {
      return {
        audio: pcm,
        hasSpeech: true,
        speechDurationMs: Math.round((pcm.length / sampleRate) * 1000),
        trimmedLeadMs: 0,
        trimmedTrailMs: 0,
        peakRms,
      };
    }
    return {
      audio: new Float32Array(0),
      hasSpeech: false,
      speechDurationMs: 0,
      trimmedLeadMs: 0,
      trimmedTrailMs: 0,
      peakRms,
    };
  }

  const startIdx = Math.max(0, firstActive * winSize - padSamples);
  const endIdx = Math.min(pcm.length, (lastActive + 1) * winSize + padSamples);
  const sliced = pcm.slice(startIdx, endIdx);
  return {
    audio: sliced,
    hasSpeech: sliced.length >= Math.round(sampleRate * 0.15),
    speechDurationMs: Math.round((sliced.length / sampleRate) * 1000),
    trimmedLeadMs: Math.round((startIdx / sampleRate) * 1000),
    trimmedTrailMs: Math.round(((pcm.length - endIdx) / sampleRate) * 1000),
    peakRms,
  };
}

export function formatDurationClock(totalSec: number): string {
  const s = Math.max(0, Math.floor(totalSec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  if (h > 0) {
    return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(sec).padStart(2, "0")}`;
  }
  return `${String(m).padStart(2, "0")}:${String(sec).padStart(2, "0")}`;
}

export function uiLangToWhisperLang(uiLang?: string | null): string {
  const map: Record<string, string> = {
    hu: "hungarian",
    en: "english",
    de: "german",
    es: "spanish",
    tr: "turkish",
    ro: "romanian",
    sk: "slovak",
    sr: "serbian",
    he: "hebrew",
    ar: "arabic",
    fr: "french",
    ru: "russian",
    uk: "ukrainian",
    pl: "polish",
    cs: "czech",
    el: "greek",
    pt: "portuguese",
    zh: "chinese",
    hi: "hindi",
    bn: "bengali",
    ja: "japanese",
    ko: "korean",
    it: "italian",
    vi: "vietnamese",
    nl: "dutch",
    da: "danish",
    no: "norwegian",
    sv: "swedish",
    bg: "bulgarian",
    hr: "croatian",
  };
  const key = (uiLang || "hu").toLowerCase().slice(0, 2);
  return map[key] || "auto";
}

/**
 * Generates a concise single-line NotesPass title (max 52 chars) from dictated text.
 */
export function makeNotesPassTitle(text: string): string {
  const firstLine = (text || "").trim().split(/\r?\n/)[0] || "";
  const compact = firstLine.replace(/\s+/g, " ").trim();
  if (!compact) return "RecordPass";
  const maxLen = 52;
  if (compact.length <= maxLen) return compact;
  const sliced = compact.slice(0, maxLen - 1);
  const lastSpace = sliced.lastIndexOf(" ");
  const cut = lastSpace >= 20 ? sliced.slice(0, lastSpace) : sliced;
  return `${cut.replace(/[.,;:!?-]+$/, "").trim()}…`;
}

/**
 * Triangular-weighted low-pass downsampler to 16 kHz mono PCM.
 * Eliminates high-frequency aliasing distortion when converting 48 kHz / 44.1 kHz mic streams.
 */
export function downsampleTo16kAntiAliased(
  input: Float32Array,
  srcRate: number,
  targetRate = 16000
): Float32Array {
  if (!input || input.length === 0 || srcRate <= 0 || srcRate === targetRate) {
    return input;
  }
  const ratio = srcRate / targetRate;
  const outLen = Math.max(1, Math.round(input.length / ratio));
  const out = new Float32Array(outLen);
  if (ratio < 1) {
    // Upsample with linear interpolation
    for (let i = 0; i < outLen; i++) {
      const pos = i * ratio;
      const i0 = Math.floor(pos);
      const i1 = Math.min(input.length - 1, i0 + 1);
      const frac = pos - i0;
      out[i] = input[i0] * (1 - frac) + input[i1] * frac;
    }
    return out;
  }
  // Low-pass triangular kernel spanning [-ratio, +ratio] around each target sample center
  const halfWidth = Math.max(1, ratio);
  for (let i = 0; i < outLen; i++) {
    const center = (i + 0.5) * ratio;
    const start = Math.max(0, Math.floor(center - halfWidth));
    const end = Math.min(input.length - 1, Math.ceil(center + halfWidth));
    let sum = 0;
    let wSum = 0;
    for (let j = start; j <= end; j++) {
      const w = Math.max(0, 1 - Math.abs(j - center) / halfWidth);
      if (w > 0) {
        sum += input[j] * w;
        wSum += w;
      }
    }
    out[i] = wSum > 0 ? sum / wSum : input[Math.min(input.length - 1, Math.round(center))];
  }
  return out;
}

/**
 * Removes DC offset and normalizes quiet speech toward 0.88 peak (max 24x gain)
 * with gentle soft saturation above 0.92 so peaks never clip harshly.
 * Leaves dead silence (< 0.0008 peak) untouched.
 */
export function normalizeSpeechPcm(pcm: Float32Array): Float32Array {
  if (!pcm || pcm.length === 0) return pcm;
  let sum = 0;
  for (let i = 0; i < pcm.length; i++) sum += pcm[i];
  const mean = sum / pcm.length;

  let peak = 0;
  for (let i = 0; i < pcm.length; i++) {
    const v = Math.abs(pcm[i] - mean);
    if (v > peak) peak = v;
  }

  let gain = 1;
  if (peak >= 0.0008 && peak < 0.72) {
    gain = Math.min(24, 0.88 / peak);
  }

  const out = new Float32Array(pcm.length);
  for (let i = 0; i < pcm.length; i++) {
    const v = (pcm[i] - mean) * gain;
    if (v > 0.92) {
      out[i] = 0.92 + 0.08 * Math.tanh((v - 0.92) / 0.08);
    } else if (v < -0.92) {
      out[i] = -0.92 - 0.08 * Math.tanh((-v - 0.92) / 0.08);
    } else {
      out[i] = v;
    }
  }
  return out;
}

/**
 * Deterministic anti-hallucination guard: collapses any 2–8 word phrase repeated
 * >= 3 consecutive times (with optional comma/space separators) down to 1 occurrence.
 */
export function collapseRepetitionLoop(text: string): string {
  const clean = (text || "").trim();
  if (!clean) return "";
  const tokens = clean.split(/\s+/);
  if (tokens.length < 6) return clean;

  const norm = (tok: string) =>
    tok.toLowerCase().replace(/^[.,;:!?„"“'()[\]]+|[.,;:!?„"“'()[\]]+$/g, "");

  const out: string[] = [];
  let i = 0;
  while (i < tokens.length) {
    let collapsed = false;
    const maxN = Math.min(8, Math.floor((tokens.length - i) / 3));
    for (let n = 2; n <= maxN; n++) {
      let reps = 1;
      while (i + (reps + 1) * n <= tokens.length) {
        let same = true;
        for (let k = 0; k < n; k++) {
          if (norm(tokens[i + k]) !== norm(tokens[i + reps * n + k])) {
            same = false;
            break;
          }
        }
        if (same) {
          reps++;
        } else {
          break;
        }
      }
      if (reps >= 3) {
        for (let k = 0; k < n; k++) {
          out.push(tokens[i + k]);
        }
        i += reps * n;
        collapsed = true;
        break;
      }
    }
    if (!collapsed) {
      out.push(tokens[i]);
      i++;
    }
  }
  return out.join(" ").replace(/,\s*$/, "").trim();
}

const WHISPER_LANG_TO_ISO2: Record<string, string> = {
  auto: "auto",
  hungarian: "hu",
  english: "en",
  german: "de",
  spanish: "es",
  turkish: "tr",
  romanian: "ro",
  slovak: "sk",
  serbian: "sr",
  hebrew: "he",
  arabic: "ar",
  french: "fr",
  russian: "ru",
  ukrainian: "uk",
  polish: "pl",
  czech: "cs",
  greek: "el",
  portuguese: "pt",
  chinese: "zh",
  hindi: "hi",
  bengali: "bn",
  japanese: "ja",
  korean: "ko",
  italian: "it",
  vietnamese: "vi",
  dutch: "nl",
  danish: "da",
  norwegian: "no",
  swedish: "sv",
  bulgarian: "bg",
  croatian: "hr",
};

const ISO2_TO_REGION = new Map<string, string>([
  ["hu", "HU"],
  ["en", "US"],
  ["de", "DE"],
  ["es", "ES"],
  ["tr", "TR"],
  ["ro", "RO"],
  ["sk", "SK"],
  ["sr", "RS"],
  ["he", "IL"],
  ["ar", "SA"],
  ["fr", "FR"],
  ["ru", "RU"],
  ["uk", "UA"],
  ["pl", "PL"],
  ["cs", "CZ"],
  ["el", "GR"],
  ["pt", "PT"],
  ["zh", "CN"],
  ["hi", "IN"],
  ["bn", "BD"],
  ["ja", "JP"],
  ["ko", "KR"],
  ["it", "IT"],
  ["vi", "VN"],
  ["nl", "NL"],
  ["da", "DK"],
  ["no", "NO"],
  ["sv", "SE"],
  ["bg", "BG"],
  ["hr", "HR"],
]);

export function whisperLangToIso2(lang?: string | null): string {
  const key = (lang || "auto").trim().toLowerCase();
  if (WHISPER_LANG_TO_ISO2[key]) return WHISPER_LANG_TO_ISO2[key];
  if (key.length === 2 && ISO2_TO_REGION.has(key)) return key;
  return "auto";
}

export function whisperLangToBcp47(lang?: string | null): string {
  const iso = whisperLangToIso2(lang);
  const code = iso === "auto" ? "hu" : iso;
  const langTag = code === "no" ? "nb" : code;
  const region = ISO2_TO_REGION.get(code);
  return region ? `${langTag}-${region}` : "en-US";
}

/**
 * Pure 44-byte RIFF PCM16 mono 16 kHz WAV encoder + chunked base64 output.
 */
export function encodePcm16kToWavBase64(pcm: Float32Array, sampleRate = 16000): string {
  const numSamples = pcm.length;
  const dataLen = numSamples * 2;
  const buf = new ArrayBuffer(44 + dataLen);
  const view = new DataView(buf);
  const writeStr = (off: number, s: string) => {
    for (let i = 0; i < s.length; i++) view.setUint8(off + i, s.charCodeAt(i));
  };
  writeStr(0, "RIFF");
  view.setUint32(4, 36 + dataLen, true);
  writeStr(8, "WAVE");
  writeStr(12, "fmt ");
  view.setUint32(16, 16, true); // PCM chunk size
  view.setUint16(20, 1, true); // linear PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true); // byte rate
  view.setUint16(32, 2, true); // block align
  view.setUint16(34, 16, true); // bits per sample
  writeStr(36, "data");
  view.setUint32(40, dataLen, true);

  let off = 44;
  for (let i = 0; i < numSamples; i++) {
    const s = Math.max(-1, Math.min(1, pcm[i]));
    view.setInt16(off, s < 0 ? s * 0x8000 : s * 0x7fff, true);
    off += 2;
  }

  const bytes = new Uint8Array(buf);
  const chunk = 0x8000;
  let binary = "";
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  if (typeof btoa === "function") {
    return btoa(binary);
  }
  return Buffer.from(bytes).toString("base64");
}

/**
 * Decodes a base64-encoded 44-byte RIFF PCM16 mono WAV back into Float32Array [-1, 1].
 */
export function decodeWavBase64ToPcm16k(wavBase64: string): Float32Array {
  if (!wavBase64) return new Float32Array(0);
  let bytes: Uint8Array;
  if (typeof atob === "function") {
    const bin = atob(wavBase64);
    bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  } else {
    bytes = new Uint8Array(Buffer.from(wavBase64, "base64"));
  }
  if (bytes.length <= 44) return new Float32Array(0);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let dataOffset = 44;
  let dataLen = bytes.length - 44;
  // Scan chunks safely in case extra metadata precedes `data`
  if (bytes.length >= 12 && view.getUint32(0, false) === 0x52494646) {
    let pos = 12;
    while (pos + 8 <= bytes.length) {
      const id = view.getUint32(pos, false);
      const sz = view.getUint32(pos + 4, true);
      if (id === 0x64617461) {
        dataOffset = pos + 8;
        dataLen = Math.min(sz, bytes.length - dataOffset);
        break;
      }
      pos += 8 + sz + (sz % 2);
    }
  }
  const count = Math.floor(dataLen / 2);
  const out = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    const sample = view.getInt16(dataOffset + i * 2, true);
    out[i] = sample < 0 ? sample / 0x8000 : sample / 0x7fff;
  }
  return out;
}

/**
 * Joins dictated text cleanly after `before`, adding a single space when continuing
 * non-whitespace text unless `insert` starts with punctuation or a newline.
 */
export function smartJoinInsertedText(before: string, insert: string): string {
  const ins = insert || "";
  if (!ins) return "";
  if (!before || /\s$/.test(before)) return ins;
  if (/^[\s.,;:!?…)\]}>"”'\n\r]/.test(ins)) return ins;
  return ` ${ins}`;
}
