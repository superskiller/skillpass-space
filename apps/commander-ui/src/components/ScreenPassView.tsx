import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowDown,
  ArrowRight,
  ArrowUp,
  Camera,
  Check,
  ChevronDown,
  Circle,
  ClipboardCopy,
  Copy,
  Download,
  Droplet,
  Eye,
  EyeOff,
  FileDown,
  FilePlus2,
  FolderKanban,
  Hash,
  Highlighter,
  Image as ImageIcon,
  Layers,
  Monitor,
  MousePointer2,
  PenTool,
  Plus,
  Redo2,
  Save,
  Scissors,
  ScrollText,
  Square,
  StickyNote,
  Trash2,
  Type,
  Undo2,
  Upload,
  Video,
  X,
} from "lucide-react";
import { api } from "../api/client";
import { ensureSupportTicketSubproject } from "../utils/supportTicketRouting";
import { getActiveUiLang, translatePair, useI18n } from "../i18n/I18nContext";
import type { NoteDto, ProjectDto, RemoteDisplayInfoDto } from "../types/api";
import { decodeLayeredPsd, encodeLayeredPsd, type PsdLayerInput } from "../utils/psdCodec";
import { exportCanvasToMultiPagePdf } from "../utils/pdfExporter";

interface ScreenPassViewProps {
  isMobile?: boolean;
  quickAction?: { action: string; nonce: number } | null;
  onOpenProjectPass?: (projectId?: string) => void;
  onOpenNotesPass?: () => void;
  onOpenClipPass?: () => void;
  onShowToast: (msg: string) => void;
}

type ToolId =
  | "select"
  | "pen"
  | "highlighter"
  | "arrow"
  | "rect"
  | "ellipse"
  | "text"
  | "blur"
  | "step";

interface AnnotationShape {
  id: string;
  tool: Exclude<ToolId, "select">;
  color: string;
  size: number;
  points?: Array<{ x: number; y: number }>;
  x1?: number;
  y1?: number;
  x2?: number;
  y2?: number;
  text?: string;
  stepNumber?: number;
  stepRadius?: number;
  fontSize?: number;
}

interface StudioLayer {
  id: string;
  name: string;
  kind: "raster" | "shapes";
  visible: boolean;
  imageDataUrl?: string;
  shapes: AnnotationShape[];
}

const STUDIO_COLORS = [
  "#EF4444",
  "#2563EB",
  "#10B981",
  "#F59E0B",
  "#7C3AED",
  "#0F172A",
  "#FFFFFF",
];

function loadHtmlImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () =>
      reject(new Error(translatePair(getActiveUiLang(), "Nem sikerült betölteni a képet.", "Failed to load image.")));
    img.src = src;
  });
}

function uint8ToBase64(bytes: Uint8Array): string {
  let bin = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(bin);
}

function downloadBlob(bytes: BlobPart, filename: string, mime: string) {
  const blob = new Blob([bytes], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1200);
}

export const ScreenPassView: React.FC<ScreenPassViewProps> = ({
  isMobile = false,
  quickAction = null,
  onOpenProjectPass,
  onOpenNotesPass,
  onOpenClipPass,
  onShowToast,
}) => {
  const { tr, trf } = useI18n();

  const [displays, setDisplays] = useState<RemoteDisplayInfoDto[]>([]);
  const [selectedDisplay, setSelectedDisplay] = useState<number>(1);
  const [capturing, setCapturing] = useState(false);

  // Canvas document state (atomic past/present/future history)
  const [docName, setDocName] = useState(`screenpass_${Date.now()}`);
  const [canvasW, setCanvasW] = useState(1280);
  const [canvasH, setCanvasH] = useState(720);
  const [history, setHistory] = useState<{
    past: StudioLayer[][];
    present: StudioLayer[];
    future: StudioLayer[][];
  }>({ past: [], present: [], future: [] });
  const layers = history.present;
  const undoCount = history.past.length;
  const redoCount = history.future.length;
  const [activeLayerId, setActiveLayerId] = useState<string>("shapes_1");

  // Drawing & Pro Vector Selection controls
  const [tool, setTool] = useState<ToolId>("arrow");
  const [strokeColor, setStrokeColor] = useState("#EF4444");
  const [strokeSize, setStrokeSize] = useState(4);
  const [stepSize, setStepSize] = useState(24);
  const [textFontSize, setTextFontSize] = useState(26);
  const [stepCounter, setStepCounter] = useState(1);
  const [draftShape, setDraftShape] = useState<AnnotationShape | null>(null);
  const [selectedShape, setSelectedShape] = useState<{ layerId: string; shapeId: string } | null>(null);
  const [textModal, setTextModal] = useState<{
    x: number;
    y: number;
    value: string;
    editingLayerId?: string;
    editingShapeId?: string;
  } | null>(null);
  const [scrollSessionActive, setScrollSessionActive] = useState(false);
  const dragMoveRef = useRef<{
    layerId: string;
    shapeId: string;
    startX: number;
    startY: number;
    originShape: AnnotationShape;
    snapshotBeforeDrag: StudioLayer[];
    moved: boolean;
  } | null>(null);

  // Video recording state
  const [recording, setRecording] = useState(false);
  const [recordSecs, setRecordSecs] = useState(0);
  const [recordedVideoUrl, setRecordedVideoUrl] = useState<string | null>(null);
  const [recordedBlob, setRecordedBlob] = useState<Blob | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const videoChunksRef = useRef<BlobPart[]>([]);

  // Handoff modals
  const [projects, setProjects] = useState<ProjectDto[]>([]);
  const [notes, setNotes] = useState<NoteDto[]>([]);
  const [handoffModal, setHandoffModal] = useState<null | "project" | "note">(null);
  const [handoffProjId, setHandoffProjId] = useState("");
  const [handoffTaskTitle, setHandoffTaskTitle] = useState("");
  const [handoffDescription, setHandoffDescription] = useState("");
  const [handoffPriority, setHandoffPriority] = useState<"low" | "normal" | "high" | "urgent">("normal");
  const [handoffNoteId, setHandoffNoteId] = useState("");
  const [handoffBusy, setHandoffBusy] = useState(false);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const rasterCacheRef = useRef<Map<string, HTMLImageElement>>(new Map());
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const cameraInputRef = useRef<HTMLInputElement | null>(null);
  const [layersOpen, setLayersOpen] = useState(!isMobile);

  const handleStartBlankCanvas = async () => {
    const off = document.createElement("canvas");
    off.width = 1080;
    off.height = 1440;
    const ctx = off.getContext("2d");
    if (ctx) {
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, off.width, off.height);
    }
    await loadImageIntoStudio(off.toDataURL("image/png"), `canvas_${Date.now()}`);
    onShowToast(tr("Üres rajztábla létrehozva!", "Blank canvas created!"));
  };

  useEffect(() => {
    api.screenPassDisplays().then(setDisplays).catch(() => {});
    api
      .listProjects()
      .then((p) => {
        setProjects(p);
        if (p[0]) setHandoffProjId(p[0].id);
      })
      .catch(() => {});
    api.listNotes().then(setNotes).catch(() => {});
  }, []);

  useEffect(() => {
    if (!recording) {
      setRecordSecs(0);
      return;
    }
    const id = window.setInterval(() => setRecordSecs((s) => s + 1), 1000);
    return () => window.clearInterval(id);
  }, [recording]);

  // Preload raster layer images when layers change
  useEffect(() => {
    let changed = false;
    for (const l of layers) {
      if (l.imageDataUrl && !rasterCacheRef.current.has(l.imageDataUrl)) {
        changed = true;
        void loadHtmlImage(l.imageDataUrl).then((img) => {
          rasterCacheRef.current.set(l.imageDataUrl!, img);
          renderCanvas();
        });
      }
    }
    if (!changed) {
      renderCanvas();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [layers, draftShape, canvasW, canvasH]);

  const drawSingleShape = (
    ctx: CanvasRenderingContext2D,
    sh: AnnotationShape,
    baseCanvas?: HTMLCanvasElement
  ) => {
    ctx.save();
    ctx.strokeStyle = sh.color;
    ctx.fillStyle = sh.color;
    ctx.lineWidth = sh.size;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";

    if (sh.tool === "pen" || sh.tool === "highlighter") {
      const pts = sh.points || [];
      if (pts.length > 0) {
        if (sh.tool === "highlighter") {
          ctx.globalAlpha = 0.36;
          ctx.lineWidth = sh.size * 4;
        }
        ctx.beginPath();
        ctx.moveTo(pts[0].x, pts[0].y);
        for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
        ctx.stroke();
      }
    } else if (sh.tool === "rect") {
      const x = Math.min(sh.x1 ?? 0, sh.x2 ?? 0);
      const y = Math.min(sh.y1 ?? 0, sh.y2 ?? 0);
      const w = Math.abs((sh.x2 ?? 0) - (sh.x1 ?? 0));
      const h = Math.abs((sh.y2 ?? 0) - (sh.y1 ?? 0));
      ctx.strokeRect(x, y, w, h);
    } else if (sh.tool === "ellipse") {
      const x1 = sh.x1 ?? 0;
      const y1 = sh.y1 ?? 0;
      const x2 = sh.x2 ?? 0;
      const y2 = sh.y2 ?? 0;
      ctx.beginPath();
      ctx.ellipse(
        (x1 + x2) / 2,
        (y1 + y2) / 2,
        Math.abs(x2 - x1) / 2,
        Math.abs(y2 - y1) / 2,
        0,
        0,
        Math.PI * 2
      );
      ctx.stroke();
    } else if (sh.tool === "arrow") {
      const x1 = sh.x1 ?? 0;
      const y1 = sh.y1 ?? 0;
      const x2 = sh.x2 ?? 0;
      const y2 = sh.y2 ?? 0;
      const headLen = Math.max(12, sh.size * 3.5);
      const angle = Math.atan2(y2 - y1, x2 - x1);
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(x2, y2);
      ctx.lineTo(x2 - headLen * Math.cos(angle - Math.PI / 6), y2 - headLen * Math.sin(angle - Math.PI / 6));
      ctx.lineTo(x2 - headLen * Math.cos(angle + Math.PI / 6), y2 - headLen * Math.sin(angle + Math.PI / 6));
      ctx.closePath();
      ctx.fill();
    } else if (sh.tool === "blur") {
      const x = Math.round(Math.min(sh.x1 ?? 0, sh.x2 ?? 0));
      const y = Math.round(Math.min(sh.y1 ?? 0, sh.y2 ?? 0));
      const w = Math.max(8, Math.round(Math.abs((sh.x2 ?? 0) - (sh.x1 ?? 0))));
      const h = Math.max(8, Math.round(Math.abs((sh.y2 ?? 0) - (sh.y1 ?? 0))));
      if (baseCanvas) {
        const block = 10;
        const small = document.createElement("canvas");
        small.width = Math.max(1, Math.floor(w / block));
        small.height = Math.max(1, Math.floor(h / block));
        const sctx = small.getContext("2d");
        if (sctx) {
          sctx.drawImage(baseCanvas, x, y, w, h, 0, 0, small.width, small.height);
          ctx.imageSmoothingEnabled = false;
          ctx.drawImage(small, 0, 0, small.width, small.height, x, y, w, h);
        }
      } else {
        ctx.fillStyle = "rgba(15, 23, 42, 0.72)";
        ctx.fillRect(x, y, w, h);
      }
      ctx.strokeStyle = "rgba(148, 163, 184, 0.65)";
      ctx.lineWidth = 1;
      ctx.strokeRect(x, y, w, h);
    } else if (sh.tool === "text") {
      const txt = sh.text || "";
      const fontSize = Math.max(12, sh.fontSize ?? Math.max(16, sh.size * 4));
      ctx.font = `700 ${fontSize}px -apple-system, BlinkMacSystemFont, sans-serif`;
      ctx.fillText(txt, sh.x1 ?? 0, sh.y1 ?? 0);
    } else if (sh.tool === "step") {
      const r = Math.max(12, sh.stepRadius ?? Math.max(16, sh.size * 3.6));
      const x = sh.x1 ?? 0;
      const y = sh.y1 ?? 0;
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = "#ffffff";
      ctx.lineWidth = Math.max(2, Math.round(r * 0.12));
      ctx.stroke();
      ctx.fillStyle = "#ffffff";
      ctx.font = `700 ${Math.round(r * 1.08)}px sans-serif`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(String(sh.stepNumber ?? 1), x, y + 1);
    }
    ctx.restore();
  };

  const getShapeBounds = (
    sh: AnnotationShape,
    ctx?: CanvasRenderingContext2D | null
  ): { x: number; y: number; w: number; h: number } => {
    const pad = Math.max(8, sh.size);
    if ((sh.tool === "pen" || sh.tool === "highlighter") && sh.points?.length) {
      let minX = Infinity;
      let minY = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;
      for (const p of sh.points) {
        if (p.x < minX) minX = p.x;
        if (p.y < minY) minY = p.y;
        if (p.x > maxX) maxX = p.x;
        if (p.y > maxY) maxY = p.y;
      }
      return {
        x: minX - pad,
        y: minY - pad,
        w: Math.max(24, maxX - minX + pad * 2),
        h: Math.max(24, maxY - minY + pad * 2),
      };
    }
    if (sh.tool === "step") {
      const r = Math.max(12, sh.stepRadius ?? Math.max(16, sh.size * 3.6));
      return {
        x: (sh.x1 ?? 0) - r,
        y: (sh.y1 ?? 0) - r,
        w: r * 2,
        h: r * 2,
      };
    }
    if (sh.tool === "text") {
      const fontSize = Math.max(12, sh.fontSize ?? Math.max(16, sh.size * 4));
      let tw = Math.max(36, (sh.text || "").length * fontSize * 0.58);
      if (ctx) {
        ctx.save();
        ctx.font = `700 ${fontSize}px -apple-system, BlinkMacSystemFont, sans-serif`;
        tw = Math.max(24, ctx.measureText(sh.text || "").width);
        ctx.restore();
      }
      return {
        x: (sh.x1 ?? 0) - 4,
        y: (sh.y1 ?? 0) - fontSize,
        w: tw + 8,
        h: fontSize * 1.25,
      };
    }
    const minX = Math.min(sh.x1 ?? 0, sh.x2 ?? 0) - pad * 0.5;
    const minY = Math.min(sh.y1 ?? 0, sh.y2 ?? 0) - pad * 0.5;
    const w = Math.max(20, Math.abs((sh.x2 ?? 0) - (sh.x1 ?? 0)) + pad);
    const h = Math.max(20, Math.abs((sh.y2 ?? 0) - (sh.y1 ?? 0)) + pad);
    return { x: minX, y: minY, w, h };
  };

  const translateShape = (sh: AnnotationShape, dx: number, dy: number): AnnotationShape => {
    if (sh.points) {
      return {
        ...sh,
        points: sh.points.map((p) => ({ x: p.x + dx, y: p.y + dy })),
      };
    }
    return {
      ...sh,
      x1: (sh.x1 ?? 0) + dx,
      y1: (sh.y1 ?? 0) + dy,
      x2: sh.x2 !== undefined ? sh.x2 + dx : undefined,
      y2: sh.y2 !== undefined ? sh.y2 + dy : undefined,
    };
  };

  const renderCanvas = useCallback(() => {
    const c = canvasRef.current;
    if (!c) return;
    const ctx = c.getContext("2d");
    if (!ctx) return;
    ctx.clearRect(0, 0, c.width, c.height);
    ctx.fillStyle = "#f8fafc";
    ctx.fillRect(0, 0, c.width, c.height);

    for (const layer of layers) {
      if (!layer.visible) continue;
      if (layer.kind === "raster" && layer.imageDataUrl) {
        const img = rasterCacheRef.current.get(layer.imageDataUrl);
        if (img) {
          ctx.drawImage(img, 0, 0, c.width, c.height);
        }
      }
      for (const sh of layer.shapes) {
        drawSingleShape(ctx, sh, c);
        if (selectedShape && selectedShape.layerId === layer.id && selectedShape.shapeId === sh.id) {
          const b = getShapeBounds(sh, ctx);
          ctx.save();
          ctx.strokeStyle = "#2563eb";
          ctx.lineWidth = 2;
          ctx.setLineDash([6, 4]);
          ctx.strokeRect(b.x - 4, b.y - 4, b.w + 8, b.h + 8);
          ctx.setLineDash([]);
          ctx.fillStyle = "#ffffff";
          for (const [hx, hy] of [
            [b.x - 4, b.y - 4],
            [b.x + b.w + 4, b.y - 4],
            [b.x - 4, b.y + b.h + 4],
            [b.x + b.w + 4, b.y + b.h + 4],
          ]) {
            ctx.beginPath();
            ctx.arc(hx, hy, 4, 0, Math.PI * 2);
            ctx.fill();
            ctx.stroke();
          }
          ctx.restore();
        }
      }
    }
    if (draftShape) {
      drawSingleShape(ctx, draftShape, c);
    }
  }, [layers, draftShape, selectedShape]);

  const commitLayerMutation = useCallback((updater: (prev: StudioLayer[]) => StudioLayer[]) => {
    setHistory((h) => ({
      past: [...h.past.slice(-29), h.present],
      present: updater(h.present),
      future: [],
    }));
  }, []);

  const replaceLayersFresh = useCallback((next: StudioLayer[]) => {
    setSelectedShape(null);
    setHistory({ past: [], present: next, future: [] });
  }, []);

  const handleUndo = useCallback(() => {
    setHistory((h) => {
      if (h.past.length === 0) return h;
      const prev = h.past[h.past.length - 1];
      return {
        past: h.past.slice(0, -1),
        present: prev,
        future: [h.present, ...h.future.slice(0, 29)],
      };
    });
  }, []);

  const handleRedo = useCallback(() => {
    setHistory((h) => {
      if (h.future.length === 0) return h;
      const next = h.future[0];
      return {
        past: [...h.past.slice(-29), h.present],
        present: next,
        future: h.future.slice(1),
      };
    });
  }, []);

  const selectedShapeObj = useMemo(() => {
    if (!selectedShape) return null;
    const layer = layers.find((l) => l.id === selectedShape.layerId);
    const shape = layer?.shapes.find((s) => s.id === selectedShape.shapeId);
    return layer && shape ? { layer, shape } : null;
  }, [layers, selectedShape]);

  const updateSelectedShape = useCallback(
    (patch: Partial<AnnotationShape>) => {
      if (!selectedShape) return;
      commitLayerMutation((prev) =>
        prev.map((l) =>
          l.id === selectedShape.layerId
            ? {
                ...l,
                shapes: l.shapes.map((s) =>
                  s.id === selectedShape.shapeId ? { ...s, ...patch } : s
                ),
              }
            : l
        )
      );
    },
    [selectedShape, commitLayerMutation]
  );

  const deleteSelectedShape = useCallback(() => {
    if (!selectedShape) return;
    const target = selectedShape;
    commitLayerMutation((prev) =>
      prev.map((l) =>
        l.id === target.layerId
          ? { ...l, shapes: l.shapes.filter((s) => s.id !== target.shapeId) }
          : l
      )
    );
    setSelectedShape(null);
  }, [selectedShape, commitLayerMutation]);

  const reorderSelectedShape = useCallback(
    (dir: 1 | -1) => {
      if (!selectedShape) return;
      commitLayerMutation((prev) =>
        prev.map((l) => {
          if (l.id !== selectedShape.layerId) return l;
          const idx = l.shapes.findIndex((s) => s.id === selectedShape.shapeId);
          const swap = idx + dir;
          if (idx < 0 || swap < 0 || swap >= l.shapes.length) return l;
          const next = [...l.shapes];
          [next[idx], next[swap]] = [next[swap], next[idx]];
          return { ...l, shapes: next };
        })
      );
    },
    [selectedShape, commitLayerMutation]
  );

  const duplicateSelectedShape = useCallback(() => {
    if (!selectedShapeObj) return;
    const newId = `sh_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`;
    const copy = translateShape({ ...selectedShapeObj.shape, id: newId }, 24, 24);
    commitLayerMutation((prev) =>
      prev.map((l) =>
        l.id === selectedShapeObj.layer.id ? { ...l, shapes: [...l.shapes, copy] } : l
      )
    );
    setSelectedShape({ layerId: selectedShapeObj.layer.id, shapeId: newId });
  }, [selectedShapeObj, commitLayerMutation]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "z") {
        e.preventDefault();
        if (e.shiftKey) handleRedo();
        else handleUndo();
      } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "y") {
        e.preventDefault();
        handleRedo();
      } else if ((e.key === "Delete" || e.key === "Backspace") && selectedShape) {
        e.preventDefault();
        deleteSelectedShape();
      } else if (e.key === "Escape" && selectedShape) {
        setSelectedShape(null);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [handleUndo, handleRedo, selectedShape, deleteSelectedShape]);

  const loadImageIntoStudio = async (
    dataUrl: string,
    titleHint: string,
    appendVertically = false
  ) => {
    const img = await loadHtmlImage(dataUrl);
    rasterCacheRef.current.set(dataUrl, img);

    if (appendVertically && layers.length > 0 && canvasRef.current) {
      // Stitch existing composite + new captured frame vertically (scrolling capture!)
      const off = document.createElement("canvas");
      const newW = Math.max(canvasW, img.width);
      const newH = canvasH + img.height;
      off.width = newW;
      off.height = newH;
      const octx = off.getContext("2d");
      if (octx) {
        octx.fillStyle = "#ffffff";
        octx.fillRect(0, 0, newW, newH);
        octx.drawImage(canvasRef.current, 0, 0);
        octx.drawImage(img, 0, canvasH);
        const stitchedUrl = off.toDataURL("image/png");
        const stitchedImg = await loadHtmlImage(stitchedUrl);
        rasterCacheRef.current.set(stitchedUrl, stitchedImg);
        setCanvasW(newW);
        setCanvasH(newH);
        commitLayerMutation(() => [
          {
            id: `bg_${Date.now()}`,
            name: tr("Görgetett alap", "Scrolling Base"),
            kind: "raster",
            visible: true,
            imageDataUrl: stitchedUrl,
            shapes: [],
          },
          {
            id: "shapes_1",
            name: tr("Jelölések", "Annotations"),
            kind: "shapes",
            visible: true,
            shapes: [],
          },
        ]);
        setActiveLayerId("shapes_1");
        onShowToast(
          trf("Görgetett rész hozzáfűzve ({0}×{1}px)", "Appended scroll slice ({0}×{1}px)", [newW, newH])
        );
        return;
      }
    }

    setDocName(titleHint.replace(/\.[^.]+$/, "") || `screenpass_${Date.now()}`);
    setCanvasW(img.width);
    setCanvasH(img.height);
    setStepCounter(1);
    replaceLayersFresh([
      {
        id: "bg_raster",
        name: tr("Képernyőkép", "Screenshot"),
        kind: "raster",
        visible: true,
        imageDataUrl: dataUrl,
        shapes: [],
      },
      {
        id: "shapes_1",
        name: tr("Jelölések", "Annotations"),
        kind: "shapes",
        visible: true,
        shapes: [],
      },
    ]);
    setActiveLayerId("shapes_1");
  };

  const handleCapture = async (
    mode: "display" | "all_displays" | "region" | "window",
    appendVertically = false
  ) => {
    setCapturing(true);
    try {
      const res = await api.screenPassCapture({
        mode,
        display_index: selectedDisplay,
      });
      if (!res.captures || res.captures.length === 0) {
        onShowToast(tr("A felvétel megszakítva vagy üres.", "Capture cancelled."));
        return;
      }
      if (mode === "all_displays" && res.captures.length > 1) {
        // Stitch all monitors side-by-side onto a composite studio canvas
        const imgs = await Promise.all(res.captures.map((c) => loadHtmlImage(c.data_url)));
        const totalW = imgs.reduce((s, im) => s + im.width, 0);
        const maxH = Math.max(...imgs.map((im) => im.height));
        const stitch = document.createElement("canvas");
        stitch.width = totalW;
        stitch.height = maxH;
        const sctx = stitch.getContext("2d");
        if (sctx) {
          let x = 0;
          for (const im of imgs) {
            sctx.drawImage(im, x, 0);
            x += im.width;
          }
          await loadImageIntoStudio(
            stitch.toDataURL("image/png"),
            `monitors_${res.captures.length}`,
            appendVertically
          );
          onShowToast(
            trf("{0} monitor rögzítve és összefűzve.", "Captured & stitched {0} displays.", [res.captures.length])
          );
          return;
        }
      }
      const first = res.captures[0];
      await loadImageIntoStudio(first.data_url, first.name, appendVertically);
      if (!appendVertically) {
        onShowToast(trf("Felvétel kész: {0}", "Captured: {0}", [first.name]));
      }
    } catch (e) {
      onShowToast(e instanceof Error ? e.message : String(e));
    } finally {
      setCapturing(false);
    }
  };

  const handleStartVideo = async () => {
    try {
      const stream = await navigator.mediaDevices.getDisplayMedia({
        video: true,
        audio: true,
      });
      mediaStreamRef.current = stream;
      videoChunksRef.current = [];
      const rec = new MediaRecorder(stream, {
        mimeType: MediaRecorder.isTypeSupported("video/webm;codecs=vp9")
          ? "video/webm;codecs=vp9"
          : "video/webm",
      });
      rec.ondataavailable = (ev) => {
        if (ev.data.size > 0) videoChunksRef.current.push(ev.data);
      };
      rec.onstop = () => {
        const blob = new Blob(videoChunksRef.current, { type: "video/webm" });
        setRecordedBlob(blob);
        setRecordedVideoUrl(URL.createObjectURL(blob));
        stream.getTracks().forEach((t) => t.stop());
        setRecording(false);
      };
      stream.getVideoTracks()[0]?.addEventListener("ended", () => {
        if (rec.state !== "inactive") rec.stop();
      });
      mediaRecorderRef.current = rec;
      rec.start(250);
      setRecording(true);
    } catch (e) {
      onShowToast(
        trf("Videó felvétel indítási hiba: {0}", "Video recording start error: {0}", [
          e instanceof Error ? e.message : String(e),
        ])
      );
    }
  };

  const handleStopVideo = () => {
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== "inactive") {
      mediaRecorderRef.current.stop();
    }
  };

  const lastQuickNonceRef = useRef<number>(0);
  useEffect(() => {
    if (!quickAction || quickAction.nonce === lastQuickNonceRef.current) return;
    lastQuickNonceRef.current = quickAction.nonce;
    if (quickAction.action === "record") {
      void handleStartVideo();
    } else if (quickAction.action === "capture") {
      void handleCapture("region");
    } else if (quickAction.action === "capture_display") {
      void handleCapture("display");
    } else if (quickAction.action === "open_latest") {
      void (async () => {
        try {
          const latest = await api.screenPassLatest();
          if (latest?.data_url) {
            await loadImageIntoStudio(latest.data_url, latest.name || `screenpass_${Date.now()}`);
            onShowToast(
              tr(
                "Képernyőkép betöltve — rajzolhatsz rá, mentheted vagy beküldheted ticketként!",
                "Screenshot loaded — annotate, save, or submit as a ticket!"
              )
            );
          }
        } catch (err) {
          onShowToast(err instanceof Error ? err.message : String(err));
        }
      })();
    }
  }, [quickAction]);

  const handleSaveVideoLocal = async () => {
    if (!recordedBlob) return;
    const arr = new Uint8Array(await recordedBlob.arrayBuffer());
    const saved = await api.screenPassSave({
      filename: `${docName}.webm`,
      base64_data: uint8ToBase64(arr),
    });
    onShowToast(trf("Videó elmentve: {0}", "Saved video: {0}", [saved.saved_path]));
  };

  // Pointer coordinates mapped to internal canvas pixels
  const getCanvasPoint = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const c = canvasRef.current;
    if (!c) return { x: 0, y: 0 };
    const rect = c.getBoundingClientRect();
    return {
      x: ((e.clientX - rect.left) / Math.max(1, rect.width)) * c.width,
      y: ((e.clientY - rect.top) / Math.max(1, rect.height)) * c.height,
    };
  };

  const findHitShape = (pt: { x: number; y: number }): { layerId: string; shape: AnnotationShape } | null => {
    const ctx = canvasRef.current?.getContext("2d") || null;
    for (let li = layers.length - 1; li >= 0; li -= 1) {
      const layer = layers[li];
      if (!layer.visible || layer.kind !== "shapes") continue;
      for (let si = layer.shapes.length - 1; si >= 0; si -= 1) {
        const sh = layer.shapes[si];
        const b = getShapeBounds(sh, ctx);
        if (pt.x >= b.x - 8 && pt.x <= b.x + b.w + 8 && pt.y >= b.y - 8 && pt.y <= b.y + b.h + 8) {
          return { layerId: layer.id, shape: sh };
        }
      }
    }
    return null;
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (e.button !== 0 || layers.length === 0) return;
    const pt = getCanvasPoint(e);
    if (tool === "select") {
      const hit = findHitShape(pt);
      if (hit) {
        setSelectedShape({ layerId: hit.layerId, shapeId: hit.shape.id });
        setActiveLayerId(hit.layerId);
        dragMoveRef.current = {
          layerId: hit.layerId,
          shapeId: hit.shape.id,
          startX: pt.x,
          startY: pt.y,
          originShape: hit.shape,
          snapshotBeforeDrag: layers,
          moved: false,
        };
        e.currentTarget.setPointerCapture(e.pointerId);
      } else {
        setSelectedShape(null);
      }
      return;
    }
    if (tool === "text") {
      setTextModal({ x: pt.x, y: pt.y, value: "" });
      return;
    }
    if (tool === "step") {
      const shId = `sh_${Date.now()}`;
      const sh: AnnotationShape = {
        id: shId,
        tool: "step",
        color: strokeColor,
        size: strokeSize,
        stepRadius: stepSize,
        x1: pt.x,
        y1: pt.y,
        stepNumber: stepCounter,
      };
      setStepCounter((n) => n + 1);
      appendShapeToActiveLayer(sh);
      setSelectedShape({ layerId: activeLayerId, shapeId: shId });
      return;
    }
    e.currentTarget.setPointerCapture(e.pointerId);
    setDraftShape({
      id: `sh_${Date.now()}`,
      tool,
      color: strokeColor,
      size: strokeSize,
      points: tool === "pen" || tool === "highlighter" ? [pt] : undefined,
      x1: pt.x,
      y1: pt.y,
      x2: pt.x,
      y2: pt.y,
    });
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const pt = getCanvasPoint(e);
    const dm = dragMoveRef.current;
    if (dm) {
      const dx = pt.x - dm.startX;
      const dy = pt.y - dm.startY;
      if (Math.abs(dx) > 1.5 || Math.abs(dy) > 1.5) {
        dm.moved = true;
        const movedShape = translateShape(dm.originShape, dx, dy);
        setHistory((h) => ({
          ...h,
          present: dm.snapshotBeforeDrag.map((l) =>
            l.id === dm.layerId
              ? {
                  ...l,
                  shapes: l.shapes.map((s) => (s.id === dm.shapeId ? movedShape : s)),
                }
              : l
          ),
        }));
      }
      return;
    }
    if (!draftShape) return;
    setDraftShape((prev) => {
      if (!prev) return null;
      if (prev.tool === "pen" || prev.tool === "highlighter") {
        return { ...prev, points: [...(prev.points || []), pt] };
      }
      return { ...prev, x2: pt.x, y2: pt.y };
    });
  };

  const appendShapeToActiveLayer = (sh: AnnotationShape) => {
    let targetLid = activeLayerId;
    commitLayerMutation((prev) => {
      const hasActive = prev.some((l) => l.id === activeLayerId && l.kind === "shapes");
      if (!hasActive) {
        const newLayerId = `shapes_${Date.now()}`;
        targetLid = newLayerId;
        setActiveLayerId(newLayerId);
        return [
          ...prev,
          {
            id: newLayerId,
            name: tr("Jelölés réteg", "Annotation Layer"),
            kind: "shapes",
            visible: true,
            shapes: [sh],
          },
        ];
      }
      return prev.map((l) =>
        l.id === activeLayerId ? { ...l, shapes: [...l.shapes, sh] } : l
      );
    });
    return targetLid;
  };

  const handlePointerUp = () => {
    const dm = dragMoveRef.current;
    if (dm) {
      dragMoveRef.current = null;
      if (dm.moved) {
        setHistory((h) => ({
          past: [...h.past.slice(-29), dm.snapshotBeforeDrag],
          present: h.present,
          future: [],
        }));
      }
      return;
    }
    if (!draftShape) return;
    const lid = appendShapeToActiveLayer(draftShape);
    setSelectedShape({ layerId: lid, shapeId: draftShape.id });
    setDraftShape(null);
  };

  // Export Helpers
  const handleExportPng = () => {
    const c = canvasRef.current;
    if (!c) return;
    c.toBlob((blob) => {
      if (blob) downloadBlob(blob, `${docName}.png`, "image/png");
    }, "image/png");
  };

  const handleExportPdf = () => {
    const c = canvasRef.current;
    if (!c) return;
    const { pdfBytes, pageCount } = exportCanvasToMultiPagePdf(c);
    downloadBlob(pdfBytes as BlobPart, `${docName}.pdf`, "application/pdf");
    onShowToast(
      trf("Többoldalas PDF mentve ({0} oldal): {1}.pdf", "Saved {0}-page PDF: {1}.pdf", [pageCount, docName])
    );
  };

  const buildPsdBytes = (): Uint8Array | null => {
    const c = canvasRef.current;
    if (!c) return null;
    const ctx = c.getContext("2d");
    if (!ctx) return null;
    const comp = ctx.getImageData(0, 0, c.width, c.height).data;

    const psdLayers: PsdLayerInput[] = layers.map((layer) => {
      const off = document.createElement("canvas");
      off.width = c.width;
      off.height = c.height;
      const octx = off.getContext("2d")!;
      if (layer.kind === "raster" && layer.imageDataUrl) {
        const img = rasterCacheRef.current.get(layer.imageDataUrl);
        if (img) octx.drawImage(img, 0, 0, c.width, c.height);
      }
      for (const sh of layer.shapes) {
        drawSingleShape(octx, sh, c);
      }
      return {
        id: layer.id,
        name: layer.name,
        visible: layer.visible,
        rgba: octx.getImageData(0, 0, c.width, c.height).data,
      };
    });

    return encodeLayeredPsd(c.width, c.height, comp, psdLayers, {
      schema: "skillpass.screenpass.v1",
      width: c.width,
      height: c.height,
      layers,
    });
  };

  const handleExportPsd = () => {
    const psd = buildPsdBytes();
    if (!psd) return;
    downloadBlob(psd as BlobPart, `${docName}.psd`, "image/vnd.adobe.photoshop");
    onShowToast(
      trf(
        "Layeres szerkeszthető PSD elmentve: {0}.psd ({1} réteg)",
        "Saved layered PSD: {0}.psd ({1} layers)",
        [docName, layers.length]
      )
    );
  };

  const handleLoadFileOrPsd = async (file: File) => {
    const buf = await file.arrayBuffer();
    if (file.name.toLowerCase().endsWith(".psd")) {
      const decoded = decodeLayeredPsd(buf);
      if (decoded.editableMeta && decoded.editableMeta.layers.length > 0) {
        setDocName(file.name.replace(/\.psd$/i, ""));
        setCanvasW(decoded.width);
        setCanvasH(decoded.height);
        const restored = decoded.editableMeta.layers as StudioLayer[];
        replaceLayersFresh(restored);
        const firstShapeLayer = restored.find((l) => l.kind === "shapes") || restored[0];
        if (firstShapeLayer) setActiveLayerId(firstShapeLayer.id);
        onShowToast(
          trf("Szerkeszthető réteges PSD betöltve ({0} réteg)!", "Loaded editable layered PSD ({0} layers)!", [restored.length])
        );
        return;
      }
      if (decoded.compositeRgba) {
        const off = document.createElement("canvas");
        off.width = decoded.width;
        off.height = decoded.height;
        const octx = off.getContext("2d")!;
        const imgData = new ImageData(
          new Uint8ClampedArray(decoded.compositeRgba),
          decoded.width,
          decoded.height
        );
        octx.putImageData(imgData, 0, 0);
        await loadImageIntoStudio(off.toDataURL("image/png"), file.name);
        onShowToast(tr("Külső PSD kép rétegként betöltve.", "Loaded external PSD image."));
        return;
      }
    } else {
      const reader = new FileReader();
      reader.onload = async () => {
        if (typeof reader.result === "string") {
          await loadImageIntoStudio(reader.result, file.name);
        }
      };
      reader.readAsDataURL(file);
    }
  };

  const handleSaveLocalFilePass = async () => {
    const c = canvasRef.current;
    if (!c) return;
    const pngDataUrl = c.toDataURL("image/png");
    const saved = await api.screenPassSave({
      filename: `${docName}.png`,
      base64_data: pngDataUrl,
    });
    const psd = buildPsdBytes();
    if (psd) {
      await api.screenPassSave({
        filename: `${docName}.psd`,
        base64_data: uint8ToBase64(psd),
      });
    }
    onShowToast(
      trf("Mentve PNG + layeres PSD: {0}", "Saved PNG + PSD locally: {0}", [saved.saved_path])
    );
  };

  const handleSendToClipPass = async () => {
    const c = canvasRef.current;
    if (!c) return;
    const pngUrl = c.toDataURL("image/png");
    const saved = await api.screenPassSave({
      filename: `${docName}.png`,
      base64_data: pngUrl,
    });
    await api.createClipPassItem({
      kind: "image",
      title: `ScreenPass: ${docName}`,
      content: saved.local_uri,
      image_data: pngUrl,
      source_app: "ScreenPass",
      tags: ["screenpass"],
    });
    onShowToast(tr("Képernyőkép átadva a ClipPass-ba!", "Sent screenshot to ClipPass!"));
    onOpenClipPass?.();
  };

  const handleConfirmHandoff = async (e: React.FormEvent) => {
    e.preventDefault();
    const c = canvasRef.current;
    if (!c) return;
    setHandoffBusy(true);
    try {
      const saved = await api.screenPassSave({
        filename: `${docName}.png`,
        base64_data: c.toDataURL("image/png"),
      });
      if (handoffModal === "project") {
        let targetProjId = handoffProjId;
        if (!targetProjId) {
          const { subProject } = await ensureSupportTicketSubproject(projects, api.createProject);
          setProjects((prev) =>
            prev.some((p) => p.id === subProject.id) ? prev : [...prev, subProject]
          );
          setHandoffProjId(subProject.id);
          targetProjId = subProject.id;
        }
        const descParts = [
          handoffDescription.trim(),
          `${tr("ScreenPass felvétel:", "ScreenPass capture:")} ${saved.local_uri}`,
        ].filter(Boolean);
        const ticketTitle = handoffTaskTitle.trim() || `Ticket: ${docName}`;
        const createdTicket = await api
          .createTicket({
            title: ticketTitle,
            category: "bug",
            priority: handoffPriority,
            body: descParts.join("\n\n"),
          })
          .catch(() => null);
        await api.createProjectTask(targetProjId, {
          title: ticketTitle,
          description: descParts.join("\n\n"),
          priority: handoffPriority,
          attachments: [
            { name: `${docName}.png`, uri: saved.local_uri, kind: "screenpass_ticket" },
          ],
          source_ref: createdTicket
            ? `support_ticket:${createdTicket.id}`
            : "screenpass_ticket",
        });
        setHandoffModal(null);
        setHandoffDescription("");
        onShowToast(
          tr("Ticket beküldve a ProjectPass-ba (fotó csatolva)!", "Ticket submitted to ProjectPass (screenshot attached)!")
        );
        onOpenProjectPass?.(targetProjId);
      } else if (handoffModal === "note") {
        if (handoffNoteId) {
          const cur = notes.find((n) => n.id === handoffNoteId);
          await api.updateNote(handoffNoteId, {
            attachments: [
              ...(cur?.attachments || []),
              {
                id: `att_${Date.now()}`,
                name: `${docName}.png`,
                uri: saved.local_uri,
                kind: "screenpass",
              },
            ],
          });
        } else {
          await api.createNote({
            title: handoffTaskTitle.trim() || `ScreenPass: ${docName}`,
            body: `![${docName}](${saved.local_uri})`,
            attachments: [
              {
                id: `att_${Date.now()}`,
                name: `${docName}.png`,
                uri: saved.local_uri,
                kind: "screenpass",
              },
            ],
          });
        }
        setHandoffModal(null);
        onShowToast(tr("Csatolva NotesPass jegyzethez!", "Attached to NotesPass!"));
        onOpenNotesPass?.();
      }
    } catch (err) {
      onShowToast(String(err));
    } finally {
      setHandoffBusy(false);
    }
  };

  const isTallCanvas = canvasH > canvasW * 1.45;

  return (
    <div className="suite-page screenpass-page">
      <div className="suite-header">
        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
          <div className="screenpass-brand-badge">
            <Camera size={20} color="#fff" />
          </div>
          <div>
            <h2 style={{ margin: 0 }}>ScreenPass</h2>
            <div className="muted-sm">
              {tr("Képernyő, ablak, görgetett oldal & videó felvétel · Rajzoló stúdió · Réteges PSD & Többoldalas PDF", "Screen, region, scrolling & video capture · Layered PSD & Multi-page PDF")}
              {" · "}
              <span style={{ color: "#b45309", fontWeight: 500 }}>
                {tr(
                  "Hibajegy csatolása előtt takard ki a személyes/bizalmas adatokat (PII).",
                  "Redact personal/sensitive data (PII) before attaching to tickets."
                )}
              </span>
            </div>
          </div>
        </div>

        <div className="screenpass-capture-bar">
          {isMobile ? (
            <div className="screenpass-mobile-capture-bar">
              <button
                type="button"
                className="btn-sm primary"
                onClick={() => fileInputRef.current?.click()}
              >
                <ImageIcon size={13} /> {tr("Kép / Képernyőkép", "Open Image")}
              </button>
              <button
                type="button"
                className="btn-sm"
                onClick={() => cameraInputRef.current?.click()}
              >
                <Camera size={13} /> {tr("Fotó készítése", "Take Photo")}
              </button>
              <button
                type="button"
                className="btn-sm"
                onClick={() => void handleStartBlankCanvas()}
              >
                <FilePlus2 size={13} /> {tr("Üres rajztábla", "Blank Canvas")}
              </button>
            </div>
          ) : (
            <>
              {displays.length > 0 && (
                <select
                  className="lang-select"
                  value={selectedDisplay}
                  onChange={(e) => setSelectedDisplay(Number(e.target.value))}
                  title={tr("Kijelző választása", "Select display")}
                >
                  {displays.map((d, i) => (
                    <option key={d.index} value={i + 1}>
                      {d.name} ({d.width}×{d.height})
                    </option>
                  ))}
                </select>
              )}
              <button
                type="button"
                className="btn-sm primary"
                disabled={capturing}
                onClick={() => void handleCapture("display")}
              >
                <Monitor size={13} /> {tr("Képernyő", "Display")}
              </button>
              <button
                type="button"
                className="btn-sm"
                disabled={capturing}
                onClick={() => void handleCapture("all_displays")}
              >
                <Layers size={13} /> {tr("Minden monitor", "All Displays")}
              </button>
              <button
                type="button"
                className="btn-sm"
                disabled={capturing}
                onClick={() => void handleCapture("window")}
              >
                <Square size={13} /> {tr("Ablak", "Window")}
              </button>
              <button
                type="button"
                className="btn-sm"
                disabled={capturing}
                onClick={() => void handleCapture("region")}
              >
                <Scissors size={13} /> {tr("Kijelölt terület", "Region")}
              </button>
              <button
                type="button"
                className={`btn-sm ${scrollSessionActive ? "primary" : ""}`}
                disabled={capturing}
                onClick={() => {
                  if (!scrollSessionActive) {
                    setScrollSessionActive(true);
                    void handleCapture("region", false);
                  } else {
                    void handleCapture("region", true);
                  }
                }}
                title={tr("Görgetett hosszú oldal összefűzése részletekből", "Scrolling capture")}
              >
                <ScrollText size={13} />{" "}
                {scrollSessionActive
                  ? tr("+ Következő görgetett rész", "+ Next Scroll Slice")
                  : tr("Görgetett oldal", "Scrolling")}
              </button>
              {scrollSessionActive && (
                <button
                  type="button"
                  className="btn-xs"
                  onClick={() => setScrollSessionActive(false)}
                >
                  <Check size={12} /> {tr("Görgetés kész", "Done")}
                </button>
              )}
              {!recording ? (
                <button
                  type="button"
                  className="btn-sm"
                  onClick={() => void handleStartVideo()}
                >
                  <Video size={13} color="#ef4444" /> {tr("Videó felvétel", "Record Video")}
                </button>
              ) : (
                <button
                  type="button"
                  className="btn-sm danger"
                  onClick={handleStopVideo}
                >
                  <Video size={13} /> {trf("REC {0}s · Állj", "REC {0}s · Stop", [recordSecs])}
                </button>
              )}
              <button
                type="button"
                className="btn-sm"
                onClick={() => fileInputRef.current?.click()}
              >
                <Upload size={13} /> {tr(".PSD / Kép", "Open .PSD / Image")}
              </button>
            </>
          )}
          <input
            ref={fileInputRef}
            type="file"
            accept=".psd,image/*"
            style={{ display: "none" }}
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void handleLoadFileOrPsd(f);
              e.target.value = "";
            }}
          />
          <input
            ref={cameraInputRef}
            type="file"
            accept="image/*"
            capture="environment"
            style={{ display: "none" }}
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void handleLoadFileOrPsd(f);
              e.target.value = "";
            }}
          />
        </div>
      </div>

      {recordedVideoUrl && (
        <div className="ws-card" style={{ flexDirection: "column", gap: 10 }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", width: "100%" }}>
            <strong>🎬 {tr("Rögzített videó felvétel", "Recorded Video")}</strong>
            <div style={{ display: "flex", gap: 6 }}>
              <button type="button" className="btn-sm primary" onClick={() => void handleSaveVideoLocal()}>
                <Save size={13} /> {tr("Mentés ~/SkillPass/ScreenPass", "Save Locally")}
              </button>
              <a className="btn-sm" href={recordedVideoUrl} download={`${docName}.webm`}>
                <Download size={13} /> .webm
              </a>
              <button type="button" className="icon-btn" onClick={() => setRecordedVideoUrl(null)}>
                <X size={14} />
              </button>
            </div>
          </div>
          <video controls src={recordedVideoUrl} style={{ maxHeight: 280, borderRadius: 10, background: "#000" }} />
        </div>
      )}

      {layers.length === 0 ? (
        <div className="vault-hero-empty">
          <div className="vault-hero-icon" style={{ background: "linear-gradient(135deg, #f43f5e, #ea580c)" }}>
            <Camera size={32} color="#fff" />
          </div>
          <h3>
            {isMobile
              ? tr("Rajzolás & jelölés képen vagy fotón", "Annotate Screenshots, Photos & Canvas")
              : tr("Készíts képernyő- vagy videófelvételt másodpercek alatt", "Capture Screen, Region, Scroll or Video")}
          </h3>
          <p className="muted" style={{ maxWidth: 540 }}>
            {isMobile
              ? tr(
                  "Mobilon nyiss meg egy képernyőképet a galériából, készíts új fotót a kamerával, vagy indíts üres rajztáblát. Jelölheted, kitakarhatod és PDF/PSD-be exportálhatod.",
                  "On mobile, open an image/screenshot from gallery, take a photo, or start a blank canvas. Annotate, redact, and export to PDF/PSD."
                )
              : tr(
                  "Használd a fenti gombokat kijelző, ablak, kijelölt terület vagy több részből összefűzött görgetett oldal felvételéhez. Rajzolhatsz rá, kitakarhatsz érzékeny adatokat, és elmentheted réteges .PSD vagy többoldalas .PDF formátumban is.",
                  "Capture displays, windows, regions or scrolling pages. Annotate, redact sensitive text, and export to PNG, multi-page PDF or layered editable PSD."
                )}
          </p>
          <div className="vault-hero-actions">
            {isMobile ? (
              <>
                <button
                  type="button"
                  className="btn-primary"
                  onClick={() => fileInputRef.current?.click()}
                >
                  <ImageIcon size={14} /> {tr("Kép / Képernyőkép megnyitása", "Open Image / Screenshot")}
                </button>
                <button
                  type="button"
                  className="btn-sm"
                  onClick={() => cameraInputRef.current?.click()}
                >
                  <Camera size={14} /> {tr("Fotó készítése", "Take Photo")}
                </button>
                <button
                  type="button"
                  className="btn-sm"
                  onClick={() => void handleStartBlankCanvas()}
                >
                  <FilePlus2 size={14} /> {tr("Üres rajztábla", "Blank Canvas")}
                </button>
              </>
            ) : (
              <>
                <button type="button" className="btn-primary" onClick={() => void handleCapture("region")}>
                  <Scissors size={14} /> {tr("Kijelölt terület rögzítése", "Capture Region")}
                </button>
                <button type="button" className="btn-sm" onClick={() => void handleCapture("display")}>
                  <Monitor size={14} /> {tr("Teljes képernyő", "Full Display")}
                </button>
              </>
            )}
          </div>
        </div>
      ) : (
        <div className="screenpass-studio-grid">
          {/* Canvas & Drawing Toolbar */}
          <div className="screenpass-canvas-col">
            <div className="screenpass-toolbar">
              {(
                [
                  ["select", MousePointer2, tr("Kijelölés / Mozgatás", "Select / Move")],
                  ["arrow", ArrowRight, tr("Nyíl", "Arrow")],
                  ["rect", Square, tr("Téglalap", "Rectangle")],
                  ["ellipse", Circle, tr("Kör / Ellipszis", "Ellipse")],
                  ["pen", PenTool, tr("Szabad rajz", "Pen")],
                  ["highlighter", Highlighter, tr("Kiemelő", "Highlighter")],
                  ["text", Type, tr("Szöveg", "Text")],
                  ["blur", Droplet, tr("Kitakarás (Blur)", "Blur / Redact")],
                  ["step", Hash, tr("Lépésszám (1,2,3)", "Step Badge")],
                ] as const
              ).map(([tid, Icon, label]) => (
                <button
                  key={tid}
                  type="button"
                  className={`btn-xs ${tool === tid ? "primary" : ""}`}
                  onClick={() => setTool(tid)}
                  title={label}
                >
                  <Icon size={13} /> {label}
                </button>
              ))}

              <div className="screenpass-color-row">
                {STUDIO_COLORS.map((c) => (
                  <button
                    key={c}
                    type="button"
                    className={`sp-ws-color-dot ${strokeColor === c ? "active" : ""}`}
                    style={{ background: c, borderColor: c === "#FFFFFF" ? "#94a3b8" : undefined }}
                    onClick={() => {
                      setStrokeColor(c);
                      if (selectedShapeObj) updateSelectedShape({ color: c });
                    }}
                  />
                ))}
                <input
                  type="color"
                  value={strokeColor}
                  onChange={(e) => {
                    setStrokeColor(e.target.value);
                    if (selectedShapeObj) updateSelectedShape({ color: e.target.value });
                  }}
                  style={{ width: 24, height: 22, padding: 0, border: "1px solid var(--border)", borderRadius: 4 }}
                />
              </div>

              <input
                type="range"
                min={2}
                max={18}
                value={strokeSize}
                onChange={(e) => setStrokeSize(Number(e.target.value))}
                style={{ width: 72 }}
                title={trf("Vastagság: {0}px", "Stroke size: {0}px", [strokeSize])}
              />

              {tool === "step" && (
                <label className="btn-xs" style={{ gap: 5 }} title={tr("Lépésszám kör átmérője", "Step badge size")}>
                  <Hash size={12} /> {stepSize}px
                  <input
                    type="range"
                    min={14}
                    max={64}
                    value={stepSize}
                    onChange={(e) => setStepSize(Number(e.target.value))}
                    style={{ width: 68 }}
                  />
                </label>
              )}

              {tool === "text" && (
                <label className="btn-xs" style={{ gap: 5 }} title={tr("Szöveg betűmérete", "Text font size")}>
                  <Type size={12} /> {textFontSize}px
                  <input
                    type="range"
                    min={14}
                    max={96}
                    value={textFontSize}
                    onChange={(e) => setTextFontSize(Number(e.target.value))}
                    style={{ width: 68 }}
                  />
                </label>
              )}

              <button
                type="button"
                className="btn-xs"
                disabled={undoCount === 0}
                onClick={handleUndo}
                title={tr("Visszavonás (Ctrl/Cmd+Z)", "Undo (Ctrl/Cmd+Z)")}
              >
                <Undo2 size={13} />
              </button>
              <button
                type="button"
                className="btn-xs"
                disabled={redoCount === 0}
                onClick={handleRedo}
                title={tr("Mégis (Ctrl/Cmd+Shift+Z)", "Redo (Ctrl/Cmd+Shift+Z)")}
              >
                <Redo2 size={13} />
              </button>
            </div>

            {selectedShapeObj && (
              <div className="screenpass-inspector-bar">
                <strong style={{ fontSize: 12 }}>
                  {tr("Kijelölt elem", "Selected")}: {selectedShapeObj.shape.tool}
                </strong>
                {selectedShapeObj.shape.tool === "step" && (
                  <>
                    <label className="screenpass-insp-field">
                      <span>#</span>
                      <input
                        type="number"
                        min={1}
                        max={999}
                        value={selectedShapeObj.shape.stepNumber ?? 1}
                        onChange={(e) =>
                          updateSelectedShape({
                            stepNumber: Math.max(1, Number(e.target.value) || 1),
                          })
                        }
                        style={{ width: 52 }}
                      />
                    </label>
                    <label className="screenpass-insp-field">
                      <span>{tr("Méret", "Size")}</span>
                      <input
                        type="range"
                        min={14}
                        max={64}
                        value={selectedShapeObj.shape.stepRadius ?? 24}
                        onChange={(e) =>
                          updateSelectedShape({ stepRadius: Number(e.target.value) })
                        }
                        style={{ width: 76 }}
                      />
                      <span>{selectedShapeObj.shape.stepRadius ?? 24}px</span>
                    </label>
                  </>
                )}
                {selectedShapeObj.shape.tool === "text" && (
                  <>
                    <input
                      className="filter-input"
                      style={{ width: 140, padding: "3px 7px", fontSize: 12 }}
                      value={selectedShapeObj.shape.text || ""}
                      onChange={(e) => updateSelectedShape({ text: e.target.value })}
                      placeholder={tr("Felirat...", "Label...")}
                    />
                    <label className="screenpass-insp-field">
                      <span>{tr("Betű", "Font")}</span>
                      <input
                        type="range"
                        min={14}
                        max={96}
                        value={selectedShapeObj.shape.fontSize ?? 26}
                        onChange={(e) =>
                          updateSelectedShape({ fontSize: Number(e.target.value) })
                        }
                        style={{ width: 76 }}
                      />
                      <span>{selectedShapeObj.shape.fontSize ?? 26}px</span>
                    </label>
                  </>
                )}
                {selectedShapeObj.shape.tool !== "step" &&
                  selectedShapeObj.shape.tool !== "text" && (
                    <label className="screenpass-insp-field">
                      <span>{tr("Vastagság", "Width")}</span>
                      <input
                        type="range"
                        min={2}
                        max={24}
                        value={selectedShapeObj.shape.size}
                        onChange={(e) =>
                          updateSelectedShape({ size: Number(e.target.value) })
                        }
                        style={{ width: 76 }}
                      />
                      <span>{selectedShapeObj.shape.size}px</span>
                    </label>
                  )}
                <div style={{ display: "flex", gap: 4, marginLeft: "auto", flexWrap: "wrap" }}>
                  <button
                    type="button"
                    className="btn-xs"
                    onClick={() => reorderSelectedShape(1)}
                    title={tr("Előre hozás", "Bring forward")}
                  >
                    <ArrowUp size={12} />
                  </button>
                  <button
                    type="button"
                    className="btn-xs"
                    onClick={() => reorderSelectedShape(-1)}
                    title={tr("Hátra küldés", "Send backward")}
                  >
                    <ArrowDown size={12} />
                  </button>
                  <button
                    type="button"
                    className="btn-xs"
                    onClick={duplicateSelectedShape}
                    title={tr("Duplikálás", "Duplicate")}
                  >
                    <Copy size={12} />
                  </button>
                  <button
                    type="button"
                    className="btn-xs danger"
                    onClick={deleteSelectedShape}
                    title={tr("Elem törlése (Del)", "Delete item (Del)")}
                  >
                    <Trash2 size={12} />
                  </button>
                </div>
              </div>
            )}

            {isTallCanvas && (
              <div className="dict-status" style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                <span>
                  {trf("Hosszú felvétel ({0}×{1}px): ajánlott többoldalas PDF formátumban menteni.", "Tall capture ({0}×{1}px): multi-page PDF recommended.", [canvasW, canvasH])}
                </span>
                <button type="button" className="btn-xs primary" onClick={handleExportPdf}>
                  <FileDown size={12} /> {tr("Többoldalas PDF", "Multi-page PDF")}
                </button>
              </div>
            )}

            <div className="screenpass-canvas-stage">
              <canvas
                ref={canvasRef}
                width={canvasW}
                height={canvasH}
                className="screenpass-canvas"
                style={{ cursor: tool === "select" ? "move" : "crosshair" }}
                onPointerDown={handlePointerDown}
                onPointerMove={handlePointerMove}
                onPointerUp={handlePointerUp}
                onDoubleClick={(e) => {
                  const pt = getCanvasPoint(e as unknown as React.PointerEvent<HTMLCanvasElement>);
                  const hit = findHitShape(pt);
                  if (hit && hit.shape.tool === "text") {
                    setTextModal({
                      x: hit.shape.x1 ?? pt.x,
                      y: hit.shape.y1 ?? pt.y,
                      value: hit.shape.text || "",
                      editingLayerId: hit.layerId,
                      editingShapeId: hit.shape.id,
                    });
                  }
                }}
              />
            </div>

            <div className="screenpass-export-bar">
              <input
                className="filter-input"
                style={{ width: 170 }}
                value={docName}
                onChange={(e) => setDocName(e.target.value)}
                placeholder={tr("Fájlnév...", "File name...")}
              />
              <button type="button" className="btn-sm primary" onClick={() => void handleSaveLocalFilePass()}>
                <Save size={13} /> {tr("Mentés (PNG + PSD)", "Save (PNG + PSD)")}
              </button>
              <button type="button" className="btn-sm" onClick={handleExportPng}>
                <Download size={13} /> PNG
              </button>
              <button type="button" className="btn-sm" onClick={handleExportPdf}>
                <FileDown size={13} /> PDF
              </button>
              <button type="button" className="btn-sm" onClick={handleExportPsd}>
                <Layers size={13} /> .PSD
              </button>
              <button type="button" className="btn-sm" onClick={() => void handleSendToClipPass()}>
                <ClipboardCopy size={13} /> ClipPass
              </button>
              <button
                type="button"
                className="btn-sm"
                onClick={() => {
                  setHandoffTaskTitle(docName);
                  setHandoffDescription("");
                  setHandoffPriority("normal");
                  setHandoffModal("project");
                }}
              >
                <FolderKanban size={13} /> {tr("Ticket beküldése", "Submit Ticket")}
              </button>
              <button
                type="button"
                className="btn-sm"
                onClick={() => {
                  setHandoffTaskTitle(docName);
                  setHandoffModal("note");
                }}
              >
                <StickyNote size={13} /> {tr("Jegyzetbe", "To Note")}
              </button>
            </div>
          </div>

          {/* Layers Sidebar */}
          <div className="screenpass-layers-panel">
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <button
                type="button"
                className="btn-xs"
                onClick={() => setLayersOpen((o) => !o)}
                style={{ border: "none", background: "transparent", padding: 0 }}
              >
                <strong style={{ fontSize: 13 }}>
                  <Layers size={14} style={{ verticalAlign: "middle" }} /> {tr("Rétegek (.PSD)", "Layers (.PSD)")} ({layers.length})
                </strong>
                <ChevronDown size={13} />
              </button>
              <button
                type="button"
                className="btn-xs"
                onClick={() => {
                  const id = `shapes_${Date.now()}`;
                  commitLayerMutation((prev) => [
                    ...prev,
                    {
                      id,
                      name: `${tr("Réteg", "Layer")} ${prev.length + 1}`,
                      kind: "shapes",
                      visible: true,
                      shapes: [],
                    },
                  ]);
                  setActiveLayerId(id);
                  setLayersOpen(true);
                }}
              >
                <Plus size={12} /> {tr("Új réteg", "New")}
              </button>
            </div>
            {layersOpen && (
              <div className="screenpass-layers-list">
              {layers.toReversed().map((l) => (
                <React.Fragment key={l.id}>
                  <div
                    className={`screenpass-layer-row ${l.id === activeLayerId ? "active" : ""}`}
                    onClick={() => setActiveLayerId(l.id)}
                  >
                    <button
                      type="button"
                      className="icon-btn"
                      onClick={(e) => {
                        e.stopPropagation();
                        commitLayerMutation((prev) =>
                          prev.map((x) => (x.id === l.id ? { ...x, visible: !x.visible } : x))
                        );
                      }}
                    >
                      {l.visible ? <Eye size={13} /> : <EyeOff size={13} />}
                    </button>
                    <span className="truncate" style={{ flex: 1, fontSize: 12.5 }}>
                      {l.name}
                      {l.kind === "shapes" ? ` (${l.shapes.length})` : ""}
                    </span>
                    {layers.length > 1 && (
                      <button
                        type="button"
                        className="icon-btn"
                        onClick={(e) => {
                          e.stopPropagation();
                          commitLayerMutation((prev) => prev.filter((x) => x.id !== l.id));
                        }}
                      >
                        <Trash2 size={12} />
                      </button>
                    )}
                  </div>
                  {l.kind === "shapes" &&
                    l.shapes.toReversed().map((sh) => {
                      const isSel =
                        selectedShape?.layerId === l.id && selectedShape?.shapeId === sh.id;
                      const label =
                        sh.tool === "step"
                          ? `#${sh.stepNumber ?? 1} · ${tr("Lépés", "Step")}`
                          : sh.tool === "text"
                            ? sh.text || tr("Szöveg", "Text")
                            : sh.tool;
                      return (
                        <div
                          key={sh.id}
                          className={`screenpass-layer-shape-row ${isSel ? "active" : ""}`}
                          onClick={() => {
                            setActiveLayerId(l.id);
                            setSelectedShape({ layerId: l.id, shapeId: sh.id });
                            setTool("select");
                          }}
                        >
                          <span
                            className="screenpass-shape-dot"
                            style={{ background: sh.color }}
                          />
                          <span className="truncate" style={{ flex: 1, fontSize: 11.5 }}>
                            {label}
                          </span>
                          <button
                            type="button"
                            className="icon-btn"
                            onClick={(e) => {
                              e.stopPropagation();
                              commitLayerMutation((prev) =>
                                prev.map((x) =>
                                  x.id === l.id
                                    ? { ...x, shapes: x.shapes.filter((s) => s.id !== sh.id) }
                                    : x
                                )
                              );
                              if (isSel) setSelectedShape(null);
                            }}
                          >
                            <X size={11} />
                          </button>
                        </div>
                      );
                    })}
                </React.Fragment>
              ))}
              </div>
            )}
            <div className="muted-sm" style={{ marginTop: "auto" }}>
              {canvasW} × {canvasH} px
            </div>
          </div>
        </div>
      )}

      {textModal && (
        <div className="modal-backdrop">
          <div className="modal-box" style={{ maxWidth: 380 }} onClick={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <h3>{tr("Szöveg beszúrása", "Insert Text")}</h3>
              <button type="button" className="icon-btn" onClick={() => setTextModal(null)}>
                <X size={15} />
              </button>
            </div>
            <form
              className="task-modal-form"
              onSubmit={(e) => {
                e.preventDefault();
                if (textModal.value.trim()) {
                  if (textModal.editingShapeId && textModal.editingLayerId) {
                    const elid = textModal.editingLayerId;
                    const esid = textModal.editingShapeId;
                    commitLayerMutation((prev) =>
                      prev.map((l) =>
                        l.id === elid
                          ? {
                              ...l,
                              shapes: l.shapes.map((s) =>
                                s.id === esid ? { ...s, text: textModal.value.trim() } : s
                              ),
                            }
                          : l
                      )
                    );
                  } else {
                    const newId = `sh_${Date.now()}`;
                    const lid = appendShapeToActiveLayer({
                      id: newId,
                      tool: "text",
                      color: strokeColor,
                      size: strokeSize,
                      fontSize: textFontSize,
                      x1: textModal.x,
                      y1: textModal.y,
                      text: textModal.value.trim(),
                    });
                    setSelectedShape({ layerId: lid, shapeId: newId });
                  }
                }
                setTextModal(null);
              }}
            >
              <input
                autoFocus
                value={textModal.value}
                onChange={(e) => setTextModal({ ...textModal, value: e.target.value })}
                placeholder={tr("Írd be a feliratot...", "Text label...")}
              />
              <div className="modal-actions">
                <button type="button" className="btn-sm" onClick={() => setTextModal(null)}>
                  {tr("Mégse", "Cancel")}
                </button>
                <button type="submit" className="btn-primary">
                  <Check size={13} /> {tr("Hozzáadás", "Add")}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {handoffModal && (
        <div className="modal-backdrop">
          <div className="modal-box" style={{ maxWidth: 440 }} onClick={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <h3>
                {handoffModal === "project"
                  ? tr("ScreenPass → Ticket beküldése (ProjectPass)", "ScreenPass → Submit Ticket (ProjectPass)")
                  : tr("ScreenPass → NotesPass jegyzet", "Send to NotesPass")}
              </h3>
              <button type="button" className="icon-btn" onClick={() => setHandoffModal(null)}>
                <X size={16} />
              </button>
            </div>
            <form className="task-modal-form" onSubmit={handleConfirmHandoff}>
              {handoffModal === "project" ? (
                <>
                  <label className="task-modal-field">
                    <span>{tr("Projekt", "Project")}</span>
                    <select value={handoffProjId} onChange={(e) => setHandoffProjId(e.target.value)}>
                      {projects.length === 0 && (
                        <option value="">{tr("+ Automatikus: Support & Ticketek", "+ Auto-create: Support & Tickets")}</option>
                      )}
                      {projects.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="task-modal-field">
                    <span>{tr("Prioritás", "Priority")}</span>
                    <select
                      value={handoffPriority}
                      onChange={(e) =>
                        setHandoffPriority(e.target.value as "low" | "normal" | "high" | "urgent")
                      }
                    >
                      <option value="low">{tr("Alacsony", "Low")}</option>
                      <option value="normal">{tr("Normál", "Normal")}</option>
                      <option value="high">{tr("Magas", "High")}</option>
                      <option value="urgent">{tr("Sürgős", "Urgent")}</option>
                    </select>
                  </label>
                </>
              ) : (
                <label className="task-modal-field">
                  <span>{tr("Létező jegyzet (vagy hagyd üresen újhoz)", "Existing note (or blank for new)")}</span>
                  <select value={handoffNoteId} onChange={(e) => setHandoffNoteId(e.target.value)}>
                    <option value="">{tr("+ Új jegyzet létrehozása", "+ Create new note")}</option>
                    {notes.slice(0, 40).map((n) => (
                      <option key={n.id} value={n.id}>
                        {n.title || n.id}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              <label className="task-modal-field">
                <span>{tr("Cím", "Title")}</span>
                <input
                  value={handoffTaskTitle}
                  onChange={(e) => setHandoffTaskTitle(e.target.value)}
                  placeholder={docName}
                />
              </label>
              {handoffModal === "project" && (
                <label className="task-modal-field">
                  <span>{tr("Ticket leírása (opcionális)", "Ticket description (optional)")}</span>
                  <textarea
                    rows={3}
                    value={handoffDescription}
                    onChange={(e) => setHandoffDescription(e.target.value)}
                    placeholder={tr("Mit látsz a képen / mi a teendő?", "Describe the issue or requested action...")}
                  />
                </label>
              )}
              <div className="modal-actions">
                <button type="button" className="btn-sm" onClick={() => setHandoffModal(null)}>
                  {tr("Mégse", "Cancel")}
                </button>
                <button type="submit" className="btn-primary" disabled={handoffBusy}>
                  <Check size={14} /> {tr("Küldés", "Send")}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
