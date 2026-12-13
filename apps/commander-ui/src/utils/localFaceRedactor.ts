export type FaceRedactionStyle = "pixelate" | "blur" | "solid";

export interface DetectedFaceBox {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
  confidence: number;
  similarity?: number;
  selected: boolean;
  source: "native" | "local_skin_geometry" | "manual";
}

export interface LocalFaceEngineStatus {
  supported: boolean;
  engineLabel: string;
  hasNativeFaceDetector: boolean;
  hasTfjs: boolean;
  memoryGb: number | null;
  cores: number;
  warnings: Array<{
    code: string;
    titleHu: string;
    titleEn: string;
    detailHu: string;
    detailEn: string;
  }>;
}

interface NativeFaceDetectorCtor {
  new (opts?: { fastMode?: boolean; maxDetectedFaces?: number }): {
    detect: (img: CanvasImageSource) => Promise<Array<{ boundingBox: DOMRectReadOnly }>>;
  };
}

function getNativeFaceDetector(): NativeFaceDetectorCtor | null {
  if (typeof window === "undefined") return null;
  const w = window as unknown as { FaceDetector?: NativeFaceDetectorCtor };
  return typeof w.FaceDetector === "function" ? w.FaceDetector : null;
}

export async function probeLocalFaceEngine(): Promise<LocalFaceEngineStatus> {
  const nav = typeof navigator !== "undefined" ? navigator : null;
  const memoryGb =
    nav && "deviceMemory" in nav && typeof (nav as { deviceMemory?: number }).deviceMemory === "number"
      ? ((nav as { deviceMemory?: number }).deviceMemory ?? null)
      : null;
  const cores = nav?.hardwareConcurrency || 2;
  const hasNativeFaceDetector = Boolean(getNativeFaceDetector());

  let hasCanvas = false;
  try {
    const c = document.createElement("canvas");
    hasCanvas = Boolean(c.getContext("2d"));
  } catch {
    hasCanvas = false;
  }

  let hasTfjs = false;
  try {
    const tf = await import("@tensorflow/tfjs");
    hasTfjs = Boolean(tf && typeof tf.tensor1d === "function");
  } catch {
    hasTfjs = false;
  }

  const warnings: LocalFaceEngineStatus["warnings"] = [];
  if (!hasCanvas) {
    warnings.push({
      code: "canvas_unavailable",
      titleHu: "A helyi képfeldolgozó Canvas nem érhető el ezen az eszközön",
      titleEn: "Local Canvas graphics engine is unavailable on this device",
      detailHu: "A böngésző/WebView tiltja a 2D képfeldolgozást, így a kliens oldali arckockázó nem tud futni.",
      detailEn: "The browser/WebView blocks 2D canvas access, so client-side face pixelation cannot run.",
    });
  } else if (!hasNativeFaceDetector) {
    warnings.push({
      code: "heuristic_face_mode",
      titleHu: "Natív OS FaceDetector nem elérhető — beépített lokális geometria + manuális kijelölés aktív",
      titleEn: "Native OS FaceDetector unavailable — built-in local geometry + manual boxes active",
      detailHu:
        "Ez a platform (pl. WKWebView/Firefox) nem teszi elérhetővé a rendszer FaceDetector API-t. A beépített offline YCbCr/geometria detektor és TensorFlow.js vektor-egyezés fut helyben — bármikor húzhatsz kézi keretet is az arcon!",
      detailEn:
        "This WebView/browser does not expose the OS FaceDetector API. The offline YCbCr/geometry detector + TensorFlow.js matching runs locally, and you can also draw or toggle boxes directly on the photo.",
    });
  }
  if (memoryGb !== null && memoryGb < 4) {
    warnings.push({
      code: "low_client_ram",
      titleHu: "Kevés kliens memória — könnyített feldolgozási mód",
      titleEn: "Low client RAM — lightweight processing active",
      detailHu: "A 4 GB alatti memória miatt nagy felbontású fotóknál lassabb lehet a referencia-egyezés.",
      detailEn: "With under 4 GB RAM, reference matching on large images may take a few seconds.",
    });
  }

  const engineLabel = hasNativeFaceDetector
    ? "Native FaceDetector + TF.js (Offline)"
    : hasTfjs
      ? "Local TF.js + Geometry Detector (Offline)"
      : "Pure Local Canvas Geometry (Offline)";

  return {
    supported: hasCanvas,
    engineLabel,
    hasNativeFaceDetector,
    hasTfjs,
    memoryGb,
    cores,
    warnings,
  };
}

function getSourceDims(src: HTMLImageElement | HTMLCanvasElement): { w: number; h: number } {
  if (src instanceof HTMLImageElement) {
    return { w: src.naturalWidth || src.width || 1, h: src.naturalHeight || src.height || 1 };
  }
  return { w: src.width || 1, h: src.height || 1 };
}

function computeIoU(a: DetectedFaceBox, b: DetectedFaceBox): number {
  const x1 = Math.max(a.x, b.x);
  const y1 = Math.max(a.y, b.y);
  const x2 = Math.min(a.x + a.w, b.x + b.w);
  const y2 = Math.min(a.y + a.h, b.y + b.h);
  const inter = Math.max(0, x2 - x1) * Math.max(0, y2 - y1);
  if (inter <= 0) return 0;
  const union = a.w * a.h + b.w * b.h - inter;
  return union > 0 ? inter / union : 0;
}

/**
 * Pure local offline YCbCr skin-tone + connected-component facial region detector.
 * Zero network calls, works inside strict WKWebView / Android WebView / Tauri CSP.
 */
function detectSkinGeometryBoxes(src: HTMLImageElement | HTMLCanvasElement): DetectedFaceBox[] {
  const { w: origW, h: origH } = getSourceDims(src);
  const maxDim = 260;
  const scale = Math.min(1, maxDim / Math.max(origW, origH));
  const sw = Math.max(24, Math.round(origW * scale));
  const sh = Math.max(24, Math.round(origH * scale));

  const canvas = document.createElement("canvas");
  canvas.width = sw;
  canvas.height = sh;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return [];
  ctx.drawImage(src, 0, 0, sw, sh);
  const data = ctx.getImageData(0, 0, sw, sh).data;

  const mask = new Uint8Array(sw * sh);
  for (let i = 0; i < sw * sh; i += 1) {
    const r = data[i * 4];
    const g = data[i * 4 + 1];
    const b = data[i * 4 + 2];
    const cb = 128 - 0.168736 * r - 0.331264 * g + 0.5 * b;
    const cr = 128 + 0.5 * r - 0.418688 * g - 0.081312 * b;
    const isSkin = r > 55 && g > 35 && b > 20 && r > g && r > b && Math.abs(r - g) > 12 && cb >= 77 && cb <= 129 && cr >= 133 && cr <= 176;
    if (isSkin) mask[i] = 1;
  }

  const visited = new Uint8Array(sw * sh);
  const rawBoxes: DetectedFaceBox[] = [];
  const queue = new Int32Array(sw * sh);

  for (let y = 0; y < sh; y += 1) {
    for (let x = 0; x < sw; x += 1) {
      const start = y * sw + x;
      if (mask[start] === 0 || visited[start] === 1) continue;
      let head = 0;
      let tail = 0;
      queue[tail++] = start;
      visited[start] = 1;

      let minX = x;
      let maxX = x;
      let minY = y;
      let maxY = y;
      let area = 0;

      while (head < tail) {
        const cur = queue[head++];
        const cx = cur % sw;
        const cy = (cur / sw) | 0;
        area += 1;
        if (cx < minX) minX = cx;
        if (cx > maxX) maxX = cx;
        if (cy < minY) minY = cy;
        if (cy > maxY) maxY = cy;

        const neighbors = [
          cx > 0 ? cur - 1 : -1,
          cx + 1 < sw ? cur + 1 : -1,
          cy > 0 ? cur - sw : -1,
          cy + 1 < sh ? cur + sw : -1,
        ];
        for (const nb of neighbors) {
          if (nb >= 0 && mask[nb] === 1 && visited[nb] === 0) {
            visited[nb] = 1;
            queue[tail++] = nb;
          }
        }
      }

      const bw = maxX - minX + 1;
      const bh = maxY - minY + 1;
      const minSize = Math.max(12, Math.min(sw, sh) * 0.055);
      const fillRatio = area / Math.max(1, bw * bh);
      const aspect = bw / Math.max(1, bh);
      if (bw >= minSize && bh >= minSize && fillRatio >= 0.28 && aspect >= 0.45 && aspect <= 1.65) {
        // Focus head crop slightly toward upper facial height if neck/chest was merged
        const headH = aspect < 0.72 ? Math.round(bw * 1.18) : bh;
        const inv = 1 / scale;
        rawBoxes.push({
          id: `face_${rawBoxes.length + 1}`,
          x: Math.max(0, Math.round(minX * inv)),
          y: Math.max(0, Math.round(minY * inv)),
          w: Math.min(origW, Math.round(bw * inv)),
          h: Math.min(origH, Math.round(headH * inv)),
          confidence: Number(Math.min(0.95, 0.48 + fillRatio * 0.45).toFixed(2)),
          selected: true,
          source: "local_skin_geometry",
        });
      }
    }
  }

  rawBoxes.sort((a, b) => b.w * b.h - a.w * a.h);
  return rawBoxes.slice(0, 18);
}

export async function detectFacesInImage(
  src: HTMLImageElement | HTMLCanvasElement
): Promise<DetectedFaceBox[]> {
  const boxes: DetectedFaceBox[] = [];
  const Ctor = getNativeFaceDetector();
  if (Ctor) {
    try {
      const detector = new Ctor({ fastMode: false, maxDetectedFaces: 24 });
      const detected = await detector.detect(src);
      for (const item of detected) {
        const bb = item.boundingBox;
        if (bb.width > 8 && bb.height > 8) {
          boxes.push({
            id: `native_${boxes.length + 1}`,
            x: Math.max(0, Math.round(bb.x)),
            y: Math.max(0, Math.round(bb.y)),
            w: Math.round(bb.width),
            h: Math.round(bb.height),
            confidence: 0.96,
            selected: true,
            source: "native",
          });
        }
      }
    } catch {
      // Fallback below
    }
  }

  if (boxes.length === 0) {
    const fallback = detectSkinGeometryBoxes(src);
    for (const fb of fallback) {
      if (!boxes.some((existing) => computeIoU(existing, fb) > 0.35)) {
        boxes.push(fb);
      }
    }
  }
  return boxes;
}

/**
 * Extracts a compact 64-dim L2-normalized grayscale + chroma descriptor for local face similarity.
 */
export function computeFaceDescriptor(
  src: HTMLImageElement | HTMLCanvasElement,
  box: Pick<DetectedFaceBox, "x" | "y" | "w" | "h">
): Float32Array {
  const c = document.createElement("canvas");
  c.width = 8;
  c.height = 8;
  const ctx = c.getContext("2d", { willReadFrequently: true });
  if (!ctx) return new Float32Array(64);
  ctx.drawImage(src, box.x, box.y, Math.max(4, box.w), Math.max(4, box.h), 0, 0, 8, 8);
  const px = ctx.getImageData(0, 0, 8, 8).data;
  const vec = new Float32Array(64);
  let mean = 0;
  for (let i = 0; i < 64; i += 1) {
    const lum = 0.299 * px[i * 4] + 0.587 * px[i * 4 + 1] + 0.114 * px[i * 4 + 2];
    vec[i] = lum;
    mean += lum;
  }
  mean /= 64;
  let normSq = 0;
  for (let i = 0; i < 64; i += 1) {
    vec[i] -= mean;
    normSq += vec[i] * vec[i];
  }
  const norm = Math.sqrt(normSq) || 1;
  for (let i = 0; i < 64; i += 1) {
    vec[i] /= norm;
  }
  return vec;
}

export async function matchTargetPersonFaces(
  targetImg: HTMLImageElement | HTMLCanvasElement,
  boxes: DetectedFaceBox[],
  referenceImg: HTMLImageElement | HTMLCanvasElement,
  threshold = 0.62
): Promise<DetectedFaceBox[]> {
  const { w: rw, h: rh } = getSourceDims(referenceImg);
  const refDetected = await detectFacesInImage(referenceImg);
  const refBox =
    refDetected[0] || {
      x: Math.round(rw * 0.12),
      y: Math.round(rh * 0.08),
      w: Math.round(rw * 0.76),
      h: Math.round(rh * 0.76),
    };
  const refVec = computeFaceDescriptor(referenceImg, refBox);

  let tf: typeof import("@tensorflow/tfjs") | null = null;
  try {
    tf = await import("@tensorflow/tfjs");
  } catch {
    tf = null;
  }

  return boxes.map((b) => {
    const candVec = computeFaceDescriptor(targetImg, b);
    let rawSim = 0;
    if (tf) {
      rawSim = tf.tidy(() => {
        const tA = tf!.tensor1d(refVec);
        const tB = tf!.tensor1d(candVec);
        const dot = tA.mul(tB).sum().dataSync()[0] ?? 0;
        return dot;
      });
    } else {
      for (let i = 0; i < 64; i += 1) {
        rawSim += refVec[i] * candVec[i];
      }
    }
    const sim = Number(Math.max(0, Math.min(1, (rawSim + 1) / 2)).toFixed(2));
    return {
      ...b,
      similarity: sim,
      selected: sim >= threshold,
    };
  });
}

export function renderRedactedImageToPngBase64(
  src: HTMLImageElement | HTMLCanvasElement,
  boxes: DetectedFaceBox[],
  style: FaceRedactionStyle = "pixelate",
  blockSize = 14
): string {
  const { w: origW, h: origH } = getSourceDims(src);
  const canvas = document.createElement("canvas");
  canvas.width = origW;
  canvas.height = origH;
  const ctx = canvas.getContext("2d");
  if (!ctx) return "";
  ctx.drawImage(src, 0, 0, origW, origH);

  const active = boxes.filter((b) => b.selected && b.w > 2 && b.h > 2);
  const safeBlock = Math.max(4, Math.min(48, Math.round(blockSize)));

  for (const b of active) {
    const bx = Math.max(0, Math.round(b.x));
    const by = Math.max(0, Math.round(b.y));
    const bw = Math.max(4, Math.min(origW - bx, Math.round(b.w)));
    const bh = Math.max(4, Math.min(origH - by, Math.round(b.h)));

    if (style === "solid") {
      ctx.save();
      ctx.fillStyle = "#0f172a";
      ctx.fillRect(bx, by, bw, bh);
      ctx.restore();
    } else if (style === "blur") {
      ctx.save();
      ctx.beginPath();
      ctx.rect(bx, by, bw, bh);
      ctx.clip();
      ctx.filter = `blur(${Math.max(6, Math.round(safeBlock * 1.1))}px)`;
      ctx.drawImage(src, 0, 0, origW, origH);
      ctx.restore();
    } else {
      // Pixelate mosaic via offscreen tiny buffer with smoothing disabled
      const tw = Math.max(2, Math.round(bw / safeBlock));
      const th = Math.max(2, Math.round(bh / safeBlock));
      const tiny = document.createElement("canvas");
      tiny.width = tw;
      tiny.height = th;
      const tctx = tiny.getContext("2d");
      if (tctx) {
        tctx.imageSmoothingEnabled = true;
        tctx.drawImage(canvas, bx, by, bw, bh, 0, 0, tw, th);
        ctx.save();
        ctx.imageSmoothingEnabled = false;
        ctx.drawImage(tiny, 0, 0, tw, th, bx, by, bw, bh);
        ctx.restore();
      }
    }
  }

  return canvas.toDataURL("image/png");
}
