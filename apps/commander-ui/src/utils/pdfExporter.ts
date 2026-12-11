// Pure TypeScript Multi-Page PDF Exporter (zero external dependencies)
// Slices tall scrolling captures or large canvases into crisp A4-ratio pages
// and emits a valid PDF 1.4 document with DCTDecode (JPEG) image streams.

import { getActiveUiLang, translatePair } from "../i18n/I18nContext";

export interface PdfImageSlice {
  jpegBytes: Uint8Array;
  width: number;
  height: number;
}

function dataUrlToUint8(dataUrl: string): Uint8Array {
  const b64 = dataUrl.split(",")[1] || "";
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

export function sliceCanvasToPdfPages(sourceCanvas: HTMLCanvasElement): PdfImageSlice[] {
  const w = Math.max(1, sourceCanvas.width);
  const h = Math.max(1, sourceCanvas.height);
  // A4 portrait ratio (210 x 297 mm -> ~1.414)
  const sliceH = Math.max(400, Math.round(w * 1.414));
  const pages: PdfImageSlice[] = [];

  for (let y = 0; y < h; y += sliceH) {
    const partH = Math.min(sliceH, h - y);
    const tile = document.createElement("canvas");
    tile.width = w;
    tile.height = partH;
    const ctx = tile.getContext("2d");
    if (!ctx) continue;
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, w, partH);
    ctx.drawImage(sourceCanvas, 0, y, w, partH, 0, 0, w, partH);
    const jpegUrl = tile.toDataURL("image/jpeg", 0.92);
    pages.push({
      jpegBytes: dataUrlToUint8(jpegUrl),
      width: w,
      height: partH,
    });
  }
  return pages;
}

export function buildMultiPagePdfFromSlices(slices: PdfImageSlice[]): Uint8Array {
  if (slices.length === 0) {
    throw new Error(
      translatePair(getActiveUiLang(), "Nincs exportálható oldal.", "No pages to export.")
    );
  }

  const encoder = new TextEncoder();
  const chunks: Uint8Array[] = [];
  let cursor = 0;
  const offsets: number[] = [0]; // obj 0 free

  const pushStr = (s: string) => {
    const b = encoder.encode(s);
    chunks.push(b);
    cursor += b.length;
  };
  const pushBytes = (b: Uint8Array) => {
    chunks.push(b);
    cursor += b.length;
  };

  const addObj = (body: Uint8Array | string, binaryStream?: Uint8Array, footer?: string) => {
    offsets.push(cursor);
    if (typeof body === "string") pushStr(body);
    else pushBytes(body);
    if (binaryStream) pushBytes(binaryStream);
    if (footer) pushStr(footer);
  };

  pushStr("%PDF-1.4\n%\xFF\xFF\xFF\xFF\n");

  // Object 1: Catalog, Object 2: Pages
  // We allocate IDs dynamically:
  // 1: Catalog
  // 2: Pages
  // For each page i (0..n-1):
  //   pageObj = 3 + i*3
  //   contentsObj = 4 + i*3
  //   imageObj = 5 + i*3
  const pageIds = slices.map((_, idx) => 3 + idx * 3);

  addObj(`1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n`);
  addObj(
    `2 0 obj\n<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(" ")}] /Count ${slices.length} >>\nendobj\n`
  );

  for (let i = 0; i < slices.length; i++) {
    const sl = slices[i];
    const pageId = 3 + i * 3;
    const contentId = 4 + i * 3;
    const imgId = 5 + i * 3;
    // Scale image width cleanly to 595 pt A4 width (proportional height)
    const ptW = 595.28;
    const ptH = Math.max(100, Number(((sl.height / sl.width) * ptW).toFixed(2)));
    const drawCmd = `q\n${ptW} 0 0 ${ptH} 0 0 cm\n/Im0 Do\nQ\n`;

    addObj(
      `${pageId} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${ptW} ${ptH}] /Resources << /XObject << /Im0 ${imgId} 0 R >> >> /Contents ${contentId} 0 R >>\nendobj\n`
    );
    addObj(
      `${contentId} 0 obj\n<< /Length ${drawCmd.length} >>\nstream\n${drawCmd}endstream\nendobj\n`
    );
    addObj(
      `${imgId} 0 obj\n<< /Type /XObject /Subtype /Image /Width ${sl.width} /Height ${sl.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${sl.jpegBytes.length} >>\nstream\n`,
      sl.jpegBytes,
      `\nendstream\nendobj\n`
    );
  }

  const xrefPos = cursor;
  pushStr(`xref\n0 ${offsets.length}\n`);
  pushStr(`0000000000 65535 f \n`);
  for (let i = 1; i < offsets.length; i++) {
    pushStr(`${String(offsets[i]).padStart(10, "0")} 00000 n \n`);
  }
  pushStr(`trailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`);

  const out = new Uint8Array(cursor);
  let pos = 0;
  for (const c of chunks) {
    out.set(c, pos);
    pos += c.length;
  }
  return out;
}

export function exportCanvasToMultiPagePdf(sourceCanvas: HTMLCanvasElement): {
  pdfBytes: Uint8Array;
  pageCount: number;
} {
  const slices = sliceCanvasToPdfPages(sourceCanvas);
  const pdfBytes = buildMultiPagePdfFromSlices(slices);
  return { pdfBytes, pageCount: slices.length };
}
