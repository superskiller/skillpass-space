import { getActiveUiLang, translatePair } from "../i18n/I18nContext";

// Pure TypeScript Layered Adobe Photoshop (.psd v1, 8-bit RGBA) encoder & decoder
// Encodes standard Photoshop layers + embeds editable ScreenPass vector/text JSON
// in Image Resource ID 0x0430 so exported .psd files open in Photoshop AND reload cleanly.

export interface PsdLayerInput {
  id: string;
  name: string;
  visible: boolean;
  rgba: Uint8ClampedArray; // width * height * 4 (full-canvas sized)
}

export interface PsdEditableMeta {
  schema: "skillpass.screenpass.v1";
  width: number;
  height: number;
  layers: unknown[];
}

export interface DecodedPsdResult {
  width: number;
  height: number;
  compositeRgba: Uint8ClampedArray | null;
  editableMeta: PsdEditableMeta | null;
}

const RESOURCE_ID_SCREENPASS = 0x0430;

class ByteWriter {
  private buf: number[] = [];

  u8(v: number) {
    this.buf.push(v & 0xff);
  }

  u16(v: number) {
    this.buf.push((v >> 8) & 0xff, v & 0xff);
  }

  i16(v: number) {
    this.u16(v < 0 ? 0x10000 + v : v);
  }

  u32(v: number) {
    this.buf.push((v >>> 24) & 0xff, (v >>> 16) & 0xff, (v >>> 8) & 0xff, v & 0xff);
  }

  i32(v: number) {
    this.u32(v >>> 0);
  }

  bytes(arr: Uint8Array | Uint8ClampedArray | number[]) {
    for (let i = 0; i < arr.length; i++) {
      this.buf.push(arr[i] & 0xff);
    }
  }

  ascii(str: string) {
    for (let i = 0; i < str.length; i++) {
      this.buf.push(str.charCodeAt(i) & 0xff);
    }
  }

  pascalString4(name: string) {
    const enc = new TextEncoder().encode(name.slice(0, 255));
    const len = enc.length;
    this.u8(len);
    this.bytes(enc);
    const total = 1 + len;
    const pad = (4 - (total % 4)) % 4;
    for (let i = 0; i < pad; i++) this.u8(0);
  }

  zeros(count: number) {
    for (let i = 0; i < count; i++) this.buf.push(0);
  }

  toUint8Array(): Uint8Array {
    return new Uint8Array(this.buf);
  }
}

function splitChannelsUncompressed(
  rgba: Uint8ClampedArray,
  pixelCount: number
): [Uint8Array, Uint8Array, Uint8Array, Uint8Array] {
  const r = new Uint8Array(pixelCount);
  const g = new Uint8Array(pixelCount);
  const b = new Uint8Array(pixelCount);
  const a = new Uint8Array(pixelCount);
  for (let i = 0, p = 0; i < pixelCount; i++, p += 4) {
    r[i] = rgba[p];
    g[i] = rgba[p + 1];
    b[i] = rgba[p + 2];
    a[i] = rgba[p + 3];
  }
  return [r, g, b, a];
}

export function encodeLayeredPsd(
  width: number,
  height: number,
  compositeRgba: Uint8ClampedArray,
  layers: PsdLayerInput[],
  editableMeta: PsdEditableMeta
): Uint8Array {
  const w = Math.max(1, Math.round(width));
  const h = Math.max(1, Math.round(height));
  const pixelCount = w * h;

  const out = new ByteWriter();

  // 1. File Header (26 bytes)
  out.ascii("8BPS");
  out.u16(1); // Version 1 (PSD)
  out.zeros(6); // Reserved
  out.u16(4); // Channels: RGBA
  out.u32(h);
  out.u32(w);
  out.u16(8); // Depth: 8-bit
  out.u16(3); // Color mode: RGB

  // 2. Color Mode Data Section (4 bytes length = 0)
  out.u32(0);

  // 3. Image Resources Section (embeds ScreenPass editable meta under 0x0430)
  const metaJsonBytes = new TextEncoder().encode(JSON.stringify(editableMeta));
  const resBody = new ByteWriter();
  resBody.ascii("8BIM");
  resBody.u16(RESOURCE_ID_SCREENPASS);
  resBody.u8(0); // Empty pascal string (1 byte)
  resBody.u8(0); // Pad to even (2 bytes)
  resBody.u32(metaJsonBytes.length);
  resBody.bytes(metaJsonBytes);
  if (metaJsonBytes.length % 2 === 1) resBody.u8(0);
  const resBytes = resBody.toUint8Array();
  out.u32(resBytes.length);
  out.bytes(resBytes);

  // 4. Layer and Mask Information Section
  const effectiveLayers =
    layers.length > 0
      ? layers
      : [{ id: "bg", name: translatePair(getActiveUiLang(), "Háttér", "Background"), visible: true, rgba: compositeRgba }];

  const layerInfo = new ByteWriter();
  layerInfo.i16(effectiveLayers.length);

  const channelDataPerLayer: Array<Uint8Array[]> = [];
  for (const layer of effectiveLayers) {
    const chSizeWithCompression = 2 + pixelCount;
    // Bounding rect (top, left, bottom, right)
    layerInfo.u32(0);
    layerInfo.u32(0);
    layerInfo.u32(h);
    layerInfo.u32(w);
    // Channels (4: -1 Alpha, 0 R, 1 G, 2 B)
    layerInfo.u16(4);
    for (const cid of [-1, 0, 1, 2]) {
      layerInfo.i16(cid);
      layerInfo.u32(chSizeWithCompression);
    }
    layerInfo.ascii("8BIM");
    layerInfo.ascii("norm"); // normal blend mode
    layerInfo.u8(255); // opacity 100%
    layerInfo.u8(0); // clipping base
    layerInfo.u8(layer.visible ? 0 : 2); // flags: bit 1 = hidden
    layerInfo.u8(0); // filler

    const extra = new ByteWriter();
    extra.u32(0); // Layer mask data = 0
    extra.u32(0); // Layer blending ranges = 0
    extra.pascalString4(layer.name || "Layer");
    const extraBytes = extra.toUint8Array();
    layerInfo.u32(extraBytes.length);
    layerInfo.bytes(extraBytes);

    const [r, g, b, a] = splitChannelsUncompressed(layer.rgba, pixelCount);
    channelDataPerLayer.push([a, r, g, b]);
  }

  // Channel image data (compression = 0 Raw)
  for (const chList of channelDataPerLayer) {
    for (const ch of chList) {
      layerInfo.u16(0); // raw uncompressed
      layerInfo.bytes(ch);
    }
  }

  const layerInfoBytes = layerInfo.toUint8Array();
  const paddedLayerInfoLen =
    layerInfoBytes.length + (layerInfoBytes.length % 2 === 1 ? 1 : 0);

  const lmiSection = new ByteWriter();
  lmiSection.u32(paddedLayerInfoLen);
  lmiSection.bytes(layerInfoBytes);
  if (layerInfoBytes.length % 2 === 1) lmiSection.u8(0);
  lmiSection.u32(0); // Global layer mask info = 0
  const lmiBytes = lmiSection.toUint8Array();
  out.u32(lmiBytes.length);
  out.bytes(lmiBytes);

  // 5. Image Data Section (flattened composite, compression = 0 Raw, planar R/G/B/A)
  out.u16(0); // Raw
  const [cr, cg, cb, ca] = splitChannelsUncompressed(compositeRgba, pixelCount);
  out.bytes(cr);
  out.bytes(cg);
  out.bytes(cb);
  out.bytes(ca);

  return out.toUint8Array();
}

export function decodeLayeredPsd(buffer: ArrayBuffer): DecodedPsdResult {
  const bytes = new Uint8Array(buffer);
  const dv = new DataView(buffer);
  if (bytes.length < 26) {
    throw new Error(
      translatePair(
        getActiveUiLang(),
        "Érvénytelen PSD fájl (túl rövid fejléc).",
        "Invalid PSD file (header too short)."
      )
    );
  }
  const sig = String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]);
  if (sig !== "8BPS") {
    throw new Error(
      translatePair(
        getActiveUiLang(),
        "Nem Adobe Photoshop (.psd) fájlformátum.",
        "Not an Adobe Photoshop (.psd) file format."
      )
    );
  }
  const channels = dv.getUint16(12, false);
  const height = dv.getUint32(14, false);
  const width = dv.getUint32(18, false);
  const depth = dv.getUint16(22, false);

  let pos = 26;
  const colorModeLen = dv.getUint32(pos, false);
  pos += 4 + colorModeLen;

  // Image Resources Section
  let editableMeta: PsdEditableMeta | null = null;
  if (pos + 4 <= bytes.length) {
    const imgResLen = dv.getUint32(pos, false);
    pos += 4;
    const imgResEnd = Math.min(bytes.length, pos + imgResLen);
    let rpos = pos;
    while (rpos + 12 <= imgResEnd) {
      const rSig = String.fromCharCode(
        bytes[rpos],
        bytes[rpos + 1],
        bytes[rpos + 2],
        bytes[rpos + 3]
      );
      if (rSig !== "8BIM") break;
      const rid = dv.getUint16(rpos + 4, false);
      const nameLen = bytes[rpos + 6];
      const nameTotal = 1 + nameLen + ((1 + nameLen) % 2);
      const sizeOffset = rpos + 6 + nameTotal;
      if (sizeOffset + 4 > imgResEnd) break;
      const dataSize = dv.getUint32(sizeOffset, false);
      const dataStart = sizeOffset + 4;
      const dataEnd = Math.min(imgResEnd, dataStart + dataSize);
      if (rid === RESOURCE_ID_SCREENPASS) {
        try {
          const jsonText = new TextDecoder().decode(bytes.slice(dataStart, dataEnd));
          const parsed = JSON.parse(jsonText) as PsdEditableMeta;
          if (parsed && parsed.schema === "skillpass.screenpass.v1") {
            editableMeta = parsed;
          }
        } catch {
          // Ignore malformed optional metadata
        }
      }
      rpos = dataStart + dataSize + (dataSize % 2);
    }
    pos = imgResEnd;
  }

  // Layer & Mask Info
  if (pos + 4 <= bytes.length) {
    const lmiLen = dv.getUint32(pos, false);
    pos += 4 + lmiLen;
  }

  // Composite Image Data (supports raw uncompressed RGB/RGBA fallback)
  let compositeRgba: Uint8ClampedArray | null = null;
  if (pos + 2 <= bytes.length && depth === 8 && channels >= 3) {
    const compression = dv.getUint16(pos, false);
    pos += 2;
    const px = width * height;
    if (compression === 0 && pos + px * channels <= bytes.length) {
      compositeRgba = new Uint8ClampedArray(px * 4);
      const rOff = pos;
      const gOff = pos + px;
      const bOff = pos + px * 2;
      const aOff = channels >= 4 ? pos + px * 3 : -1;
      for (let i = 0, p = 0; i < px; i++, p += 4) {
        compositeRgba[p] = bytes[rOff + i];
        compositeRgba[p + 1] = bytes[gOff + i];
        compositeRgba[p + 2] = bytes[bOff + i];
        compositeRgba[p + 3] = aOff >= 0 ? bytes[aOff + i] : 255;
      }
    }
  }

  return { width, height, compositeRgba, editableMeta };
}
