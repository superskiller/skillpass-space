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
