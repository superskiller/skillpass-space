export interface VadTrimResult {
  audio: Float32Array;
  hasSpeech: boolean;
  speechDurationMs: number;
  trimmedLeadMs: number;
  trimmedTrailMs: number;
  peakRms: number;
}

/**
 * Pure CPU-friendly energy VAD + leading/trailing silence trimmer (16 kHz mono PCM).
 * Keeps 200 ms safety padding on both ends so first/last syllables are never clipped.
 */
export function trimSilenceAndDetectSpeech(
  pcm: Float32Array,
  threshold = 0.012,
  sampleRate = 16000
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
  const padSamples = Math.round(sampleRate * 0.2); // 200 ms padding
  const numFrames = Math.ceil(pcm.length / winSize);

  let firstActive = -1;
  let lastActive = -1;
  let peakRms = 0;

  for (let f = 0; f < numFrames; f++) {
    const start = f * winSize;
    const end = Math.min(pcm.length, start + winSize);
    let sumSq = 0;
    for (let i = start; i < end; i++) {
      sumSq += pcm[i] * pcm[i];
    }
    const rms = Math.sqrt(sumSq / Math.max(1, end - start));
    if (rms > peakRms) peakRms = rms;
    if (rms >= threshold) {
      if (firstActive === -1) firstActive = f;
      lastActive = f;
    }
  }

  if (firstActive === -1 || lastActive === -1) {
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
 * Removes DC offset and gently normalizes quiet speech toward 0.7 peak (max 6x gain).
 * Leaves silence untouched so noise floor is never boosted into Whisper hallucinations.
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
  if (peak > 0.004 && peak < 0.55) {
    gain = Math.min(6, 0.7 / peak);
  }

  const out = new Float32Array(pcm.length);
  for (let i = 0; i < pcm.length; i++) {
    const v = (pcm[i] - mean) * gain;
    out[i] = v > 1 ? 1 : v < -1 ? -1 : v;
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
