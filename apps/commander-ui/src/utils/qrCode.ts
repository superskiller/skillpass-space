/**
 * Zero-dependency ISO/IEC 18004 Byte-Mode QR Code encoder (Versions 1-20, EC M/L).
 * Renders high-contrast black-on-white SVG & PNG data URLs completely offline.
 */

export type QrErrorLevel = "M" | "L";

export interface QrMatrix {
  version: number;
  size: number;
  ecLevel: QrErrorLevel;
  modules: Uint8Array; // size * size, 1 = dark, 0 = light
}

// ISO/IEC 18004 Table 1 + Table 9 block specs: [ecCodewordsPerBlock, [count, dataCodewords], ...]
type EcBlockSpec = [number, Array<[number, number]>];

const EC_BLOCKS_M: Record<number, EcBlockSpec> = {
  1: [10, [[1, 16]]],
  2: [16, [[1, 28]]],
  3: [26, [[1, 44]]],
  4: [18, [[2, 32]]],
  5: [24, [[2, 43]]],
  6: [16, [[4, 27]]],
  7: [18, [[4, 31]]],
  8: [22, [[2, 38], [2, 39]]],
  9: [22, [[3, 36], [2, 37]]],
  10: [26, [[4, 43], [1, 44]]],
  11: [30, [[1, 50], [4, 51]]],
  12: [22, [[6, 36], [2, 37]]],
  13: [22, [[8, 37], [1, 38]]],
  14: [24, [[4, 40], [5, 41]]],
  15: [24, [[5, 41], [5, 42]]],
  16: [28, [[7, 45], [3, 46]]],
  17: [28, [[10, 46], [1, 47]]],
  18: [26, [[9, 43], [4, 44]]],
  19: [26, [[3, 44], [11, 45]]],
  20: [26, [[3, 41], [13, 42]]],
};

const EC_BLOCKS_L: Record<number, EcBlockSpec> = {
  1: [7, [[1, 19]]],
  2: [10, [[1, 34]]],
  3: [15, [[1, 55]]],
  4: [20, [[1, 80]]],
  5: [26, [[1, 108]]],
  6: [18, [[2, 68]]],
  7: [20, [[2, 78]]],
  8: [24, [[2, 97]]],
  9: [30, [[2, 116]]],
  10: [18, [[2, 68], [2, 69]]],
  11: [20, [[4, 81]]],
  12: [24, [[2, 92], [2, 93]]],
  13: [26, [[4, 107]]],
  14: [30, [[3, 115], [1, 116]]],
  15: [22, [[5, 87], [1, 88]]],
  16: [24, [[5, 98], [1, 99]]],
  17: [28, [[1, 107], [5, 108]]],
  18: [30, [[5, 120], [1, 121]]],
  19: [28, [[3, 113], [4, 114]]],
  20: [28, [[3, 107], [5, 108]]],
};

const ALIGNMENT_COORDS: Record<number, number[]> = {
  1: [],
  2: [6, 18],
  3: [6, 22],
  4: [6, 26],
  5: [6, 30],
  6: [6, 34],
  7: [6, 22, 38],
  8: [6, 24, 42],
  9: [6, 26, 46],
  10: [6, 28, 50],
  11: [6, 30, 54],
  12: [6, 32, 58],
  13: [6, 34, 62],
  14: [6, 26, 46, 66],
  15: [6, 26, 48, 70],
  16: [6, 26, 50, 74],
  17: [6, 30, 54, 78],
  18: [6, 30, 56, 82],
  19: [6, 30, 58, 86],
  20: [6, 34, 62, 90],
};

// GF(256) with primitive polynomial 0x11d
const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
(() => {
  let x = 1;
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) {
    GF_EXP[i] = GF_EXP[i - 255];
  }
})();

function gfMul(a: number, b: number): number {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[GF_LOG[a] + GF_LOG[b]];
}

function rsGeneratorPoly(ecCount: number): Uint8Array {
  let poly = new Uint8Array([1]);
  for (let i = 0; i < ecCount; i++) {
    const next = new Uint8Array(poly.length + 1);
    const factor = GF_EXP[i];
    for (let j = 0; j < poly.length; j++) {
      next[j] ^= poly[j];
      next[j + 1] ^= gfMul(poly[j], factor);
    }
    poly = next;
  }
  return poly;
}

function rsComputeEc(data: Uint8Array, ecCount: number): Uint8Array {
  const gen = rsGeneratorPoly(ecCount);
  const res = new Uint8Array(data.length + ecCount);
  res.set(data, 0);
  for (let i = 0; i < data.length; i++) {
    const coef = res[i];
    if (coef !== 0) {
      for (let j = 0; j < gen.length; j++) {
        res[i + j] ^= gfMul(gen[j], coef);
      }
    }
  }
  return res.slice(data.length);
}

function totalDataCodewords(spec: EcBlockSpec): number {
  return spec[1].reduce((acc, [cnt, dc]) => acc + cnt * dc, 0);
}

function chooseVersionAndEc(byteLen: number, preferredEc: QrErrorLevel): { version: number; ecLevel: QrErrorLevel; spec: EcBlockSpec } {
  const tryOrder: QrErrorLevel[] = preferredEc === "M" ? ["M", "L"] : ["L", "M"];
  for (const ec of tryOrder) {
    const table = ec === "M" ? EC_BLOCKS_M : EC_BLOCKS_L;
    for (let v = 1; v <= 20; v++) {
      const spec = table[v];
      const totalDc = totalDataCodewords(spec);
      const countBits = v <= 9 ? 8 : 16;
      const neededBits = 4 + countBits + byteLen * 8;
      if (neededBits <= totalDc * 8) {
        return { version: v, ecLevel: ec, spec };
      }
    }
  }
  throw new Error(`QR payload too large (${byteLen} bytes > Version 20 capacity)`);
}

function buildBitStream(bytes: Uint8Array, version: number, totalDc: number): Uint8Array {
  const bits: number[] = [];
  const pushBits = (val: number, len: number) => {
    for (let i = len - 1; i >= 0; i--) {
      bits.push((val >> i) & 1);
    }
  };
  pushBits(0b0100, 4); // Byte mode
  pushBits(bytes.length, version <= 9 ? 8 : 16);
  for (let i = 0; i < bytes.length; i++) {
    pushBits(bytes[i], 8);
  }
  const capBits = totalDc * 8;
  const term = Math.min(4, capBits - bits.length);
  for (let i = 0; i < term; i++) bits.push(0);
  while (bits.length % 8 !== 0) bits.push(0);
  const padBytes = [0xec, 0x11];
  let padIdx = 0;
  while (bits.length < capBits) {
    pushBits(padBytes[padIdx % 2], 8);
    padIdx++;
  }
  const out = new Uint8Array(totalDc);
  for (let i = 0; i < totalDc; i++) {
    let b = 0;
    for (let k = 0; k < 8; k++) {
      b = (b << 1) | bits[i * 8 + k];
    }
    out[i] = b;
  }
  return out;
}

function interleaveBlocks(data: Uint8Array, spec: EcBlockSpec): Uint8Array {
  const [ecPerBlock, groups] = spec;
  const dataBlocks: Uint8Array[] = [];
  const ecBlocks: Uint8Array[] = [];
  let offset = 0;
  for (const [count, dcLen] of groups) {
    for (let i = 0; i < count; i++) {
      const slice = data.slice(offset, offset + dcLen);
      offset += dcLen;
      dataBlocks.push(slice);
      ecBlocks.push(rsComputeEc(slice, ecPerBlock));
    }
  }
  const out: number[] = [];
  const maxDc = Math.max(...dataBlocks.map((b) => b.length));
  for (let col = 0; col < maxDc; col++) {
    for (const blk of dataBlocks) {
      if (col < blk.length) out.push(blk[col]);
    }
  }
  for (let col = 0; col < ecPerBlock; col++) {
    for (const blk of ecBlocks) {
      out.push(blk[col]);
    }
  }
  return Uint8Array.from(out);
}

function computeBchFormatInfo(ecLevel: QrErrorLevel, mask: number): number {
  const ecBits = ecLevel === "L" ? 0b01 : 0b00; // L=01, M=00
  const data = (ecBits << 3) | mask;
  let rem = data << 10;
  const poly = 0b10100110111;
  for (let i = 14; i >= 10; i--) {
    if ((rem >> i) & 1) {
      rem ^= poly << (i - 10);
    }
  }
  return ((data << 10) | rem) ^ 0b101010000010010;
}

function computeBchVersionInfo(version: number): number {
  let rem = version << 12;
  const poly = 0b1111100100101;
  for (let i = 17; i >= 12; i--) {
    if ((rem >> i) & 1) {
      rem ^= poly << (i - 12);
    }
  }
  return (version << 12) | rem;
}

function evaluatePenalty(modules: Uint8Array, size: number): number {
  let score = 0;
  const at = (r: number, c: number) => modules[r * size + c];

  // Rule 1: 5+ consecutive same color in row/col
  for (let r = 0; r < size; r++) {
    let run = 1;
    for (let c = 1; c < size; c++) {
      if (at(r, c) === at(r, c - 1)) {
        run++;
        if (run === 5) score += 3;
        else if (run > 5) score += 1;
      } else {
        run = 1;
      }
    }
  }
  for (let c = 0; c < size; c++) {
    let run = 1;
    for (let r = 1; r < size; r++) {
      if (at(r, c) === at(r - 1, c)) {
        run++;
        if (run === 5) score += 3;
        else if (run > 5) score += 1;
      } else {
        run = 1;
      }
    }
  }
  // Rule 2: 2x2 blocks
  for (let r = 0; r < size - 1; r++) {
    for (let c = 0; c < size - 1; c++) {
      const v = at(r, c);
      if (v === at(r, c + 1) && v === at(r + 1, c) && v === at(r + 1, c + 1)) {
        score += 3;
      }
    }
  }
  // Rule 3: finder-like pattern 1011101 with 4 lights
  const patA = [1, 0, 1, 1, 1, 0, 1, 0, 0, 0, 0];
  const patB = [0, 0, 0, 0, 1, 0, 1, 1, 1, 0, 1];
  for (let r = 0; r < size; r++) {
    for (let c = 0; c <= size - 11; c++) {
      let matchA = true;
      let matchB = true;
      for (let k = 0; k < 11; k++) {
        const val = at(r, c + k);
        if (val !== patA[k]) matchA = false;
        if (val !== patB[k]) matchB = false;
      }
      if (matchA) score += 40;
      if (matchB) score += 40;
    }
  }
  for (let c = 0; c < size; c++) {
    for (let r = 0; r <= size - 11; r++) {
      let matchA = true;
      let matchB = true;
      for (let k = 0; k < 11; k++) {
        const val = at(r + k, c);
        if (val !== patA[k]) matchA = false;
        if (val !== patB[k]) matchB = false;
      }
      if (matchA) score += 40;
      if (matchB) score += 40;
    }
  }
  // Rule 4: dark ratio deviation from 50%
  let dark = 0;
  for (let i = 0; i < modules.length; i++) dark += modules[i];
  const pct = (dark * 100) / modules.length;
  const k = Math.abs(pct - 50) / 5;
  score += Math.floor(k) * 10;
  return score;
}

export function encodeQrMatrix(text: string, preferredEc: QrErrorLevel = "M"): QrMatrix {
  const bytes = new TextEncoder().encode(text);
  const { version, ecLevel, spec } = chooseVersionAndEc(bytes.length, preferredEc);
  const totalDc = totalDataCodewords(spec);
  const rawData = buildBitStream(bytes, version, totalDc);
  const codewords = interleaveBlocks(rawData, spec);

  const size = 17 + version * 4;
  const baseModules = new Uint8Array(size * size);
  const reserved = new Uint8Array(size * size);

  const setFixed = (r: number, c: number, dark: boolean) => {
    if (r < 0 || r >= size || c < 0 || c >= size) return;
    baseModules[r * size + c] = dark ? 1 : 0;
    reserved[r * size + c] = 1;
  };

  const placeFinder = (row: number, col: number) => {
    for (let dr = -1; dr <= 7; dr++) {
      for (let dc = -1; dc <= 7; dc++) {
        const r = row + dr;
        const c = col + dc;
        if (r < 0 || r >= size || c < 0 || c >= size) continue;
        const inBorder = dr === -1 || dr === 7 || dc === -1 || dc === 7;
        const dark =
          !inBorder &&
          (dr === 0 ||
            dr === 6 ||
            dc === 0 ||
            dc === 6 ||
            (dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4));
        setFixed(r, c, dark);
      }
    }
  };

  placeFinder(0, 0);
  placeFinder(0, size - 7);
  placeFinder(size - 7, 0);

  // Alignment patterns
  const coords = ALIGNMENT_COORDS[version] || [];
  for (const r0 of coords) {
    for (const c0 of coords) {
      if (reserved[r0 * size + c0]) continue;
      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) {
          const dark = Math.max(Math.abs(dr), Math.abs(dc)) !== 1;
          setFixed(r0 + dr, c0 + dc, dark);
        }
      }
    }
  }

  // Timing patterns
  for (let i = 8; i < size - 8; i++) {
    const dark = i % 2 === 0;
    if (!reserved[6 * size + i]) setFixed(6, i, dark);
    if (!reserved[i * size + 6]) setFixed(i, 6, dark);
  }

  // Dark module
  setFixed(size - 8, 8, true);

  // Reserve format info zones
  for (let i = 0; i < 9; i++) {
    if (i !== 6) {
      reserved[8 * size + i] = 1;
      reserved[i * size + 8] = 1;
    }
  }
  for (let i = 0; i < 8; i++) {
    reserved[8 * size + (size - 1 - i)] = 1;
    if (i < 7) reserved[(size - 1 - i) * size + 8] = 1;
  }

  // Version info (v >= 7)
  if (version >= 7) {
    const vInfo = computeBchVersionInfo(version);
    for (let i = 0; i < 18; i++) {
      const dark = ((vInfo >> i) & 1) === 1;
      const a = Math.floor(i / 3);
      const b = (i % 3) + size - 11;
      setFixed(a, b, dark);
      setFixed(b, a, dark);
    }
  }

  // Build data placement path (zig-zag upward/downward, skipping timing col 6)
  const dataCoords: Array<[number, number]> = [];
  let up = true;
  let col = size - 1;
  while (col > 0) {
    if (col === 6) col--;
    for (let i = 0; i < size; i++) {
      const row = up ? size - 1 - i : i;
      for (let dc = 0; dc < 2; dc++) {
        const c = col - dc;
        if (!reserved[row * size + c]) {
          dataCoords.push([row, c]);
        }
      }
    }
    col -= 2;
    up = !up;
  }

  const maskFns: Array<(r: number, c: number) => boolean> = [
    (r, c) => (r + c) % 2 === 0,
    (r) => r % 2 === 0,
    (_r, c) => c % 3 === 0,
    (r, c) => (r + c) % 3 === 0,
    (r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0,
    (r, c) => ((r * c) % 2) + ((r * c) % 3) === 0,
    (r, c) => (((r * c) % 2) + ((r * c) % 3)) % 2 === 0,
    (r, c) => (((r + c) % 2) + ((r * c) % 3)) % 2 === 0,
  ];

  let bestMask = 0;
  let bestScore = Infinity;
  let bestModules = baseModules;

  for (let mask = 0; mask < 8; mask++) {
    const grid = new Uint8Array(baseModules);
    const maskFn = maskFns[mask];
    let bitIdx = 0;
    const totalBits = codewords.length * 8;
    for (const [r, c] of dataCoords) {
      const bit =
        bitIdx < totalBits
          ? (codewords[bitIdx >> 3] >> (7 - (bitIdx & 7))) & 1
          : 0;
      bitIdx++;
      grid[r * size + c] = bit ^ (maskFn(r, c) ? 1 : 0);
    }

    const fmt = computeBchFormatInfo(ecLevel, mask);
    for (let i = 0; i <= 5; i++) {
      const b = (fmt >> i) & 1;
      grid[8 * size + (size - 1 - i)] = b;
      grid[i * size + 8] = b;
    }
    grid[8 * size + (size - 7)] = (fmt >> 6) & 1;
    grid[7 * size + 8] = (fmt >> 6) & 1;
    grid[8 * size + (size - 8)] = (fmt >> 7) & 1;
    grid[8 * size + 8] = (fmt >> 7) & 1;
    grid[8 * size + 7] = (fmt >> 8) & 1;
    grid[(size - 7) * size + 8] = (fmt >> 8) & 1;
    for (let i = 9; i < 15; i++) {
      const b = (fmt >> i) & 1;
      grid[8 * size + (14 - i)] = b;
      grid[(size - 15 + i) * size + 8] = b;
    }

    const penalty = evaluatePenalty(grid, size);
    if (penalty < bestScore) {
      bestScore = penalty;
      bestMask = mask;
      bestModules = grid;
    }
  }
  void bestMask;
  return { version, size, ecLevel, modules: bestModules };
}

export function renderQrSvg(text: string, pixelSize = 240, quietModules = 4): string {
  const mat = encodeQrMatrix(text, "M");
  const total = mat.size + quietModules * 2;
  const rects: string[] = [];
  for (let r = 0; r < mat.size; r++) {
    let runStart = -1;
    for (let c = 0; c <= mat.size; c++) {
      const dark = c < mat.size && mat.modules[r * mat.size + c] === 1;
      if (dark && runStart < 0) {
        runStart = c;
      } else if (!dark && runStart >= 0) {
        rects.push(
          `<rect x="${runStart + quietModules}" y="${r + quietModules}" width="${c - runStart}" height="1"/>`
        );
        runStart = -1;
      }
    }
  }
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${total} ${total}" width="${pixelSize}" height="${pixelSize}" shape-rendering="crispEdges">`,
    `<rect width="100%" height="100%" fill="#ffffff"/>`,
    `<g fill="#000000">${rects.join("")}</g>`,
    `</svg>`,
  ].join("");
}

export function renderQrPngDataUrl(text: string, pixelSize = 360, quietModules = 4): string {
  const mat = encodeQrMatrix(text, "M");
  const total = mat.size + quietModules * 2;
  const scale = Math.max(2, Math.floor(pixelSize / total));
  const canvasSize = total * scale;
  const canvas = document.createElement("canvas");
  canvas.width = canvasSize;
  canvas.height = canvasSize;
  const ctx = canvas.getContext("2d");
  if (!ctx) return "";
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, canvasSize, canvasSize);
  ctx.fillStyle = "#000000";
  for (let r = 0; r < mat.size; r++) {
    for (let c = 0; c < mat.size; c++) {
      if (mat.modules[r * mat.size + c] === 1) {
        ctx.fillRect((c + quietModules) * scale, (r + quietModules) * scale, scale, scale);
      }
    }
  }
  return canvas.toDataURL("image/png");
}
