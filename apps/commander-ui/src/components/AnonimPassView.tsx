import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowLeft,
  Brain,
  CheckCircle2,
  Cpu,
  Download,
  Eye,
  FileCode2,
  FileText,
  Film,
  FolderOpen,
  Image as ImageIcon,
  Layers,
  Loader2,
  Lock,
  Plus,
  RefreshCw,
  ScanSearch,
  Search,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Trash2,
  Unlock,
  Upload,
  UserCheck,
  Users,
} from "lucide-react";
import { api } from "../api/client";
import { FolderPickerModal } from "./FolderPickerModal";
import { ModuleSkeleton } from "./ModuleSkeleton";
import { AdvancedDisclosure } from "./AdvancedDisclosure";
import { KitCard, KitOptionToggleCard, KitTruncate, KitWizardStepper } from "./DesignKit";
import { AppIconBadge } from "../utils/appIcons";
import { readViewCache, writeViewCache } from "../utils/viewCache";
import { useI18n } from "../i18n/I18nContext";
import type {
  DetectedFaceBox,
  FaceRedactionStyle,
  LocalFaceEngineStatus,
} from "../utils/localFaceRedactor";
import type {
  AnonimCapabilitiesDto,
  AnonimEntityLinkDto,
  AnonimItemDto,
  AnonimJobDto,
  AnonimScanResultDto,
} from "../types/api";

interface AnonimPassViewProps {
  isMobile?: boolean;
  defaultPath?: string | null;
  initialTargetPath?: string | null;
  onClearInitialTarget?: () => void;
  onShowToast: (msg: string) => void;
  onOpenContactsPass?: () => void;
  onOpenBrainPass?: () => void;
  onOpenMdPassWithPath?: (path?: string) => void;
}

type AnonimTab = "scan" | "library" | "faces" | "contacts";
type MediaFilter = "all" | "document" | "image" | "video";

function fmtSize(bytes: number): string {
  if (!bytes || bytes < 1024) return `${bytes || 0} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export const AnonimPassView: React.FC<AnonimPassViewProps> = ({
  isMobile = false,
  defaultPath,
  initialTargetPath,
  onClearInitialTarget,
  onShowToast,
  onOpenContactsPass,
  onOpenBrainPass,
  onOpenMdPassWithPath,
}) => {
  const { tr, trf } = useI18n();

  const initialCache = useMemo(
    () =>
      readViewCache<{
        caps: AnonimCapabilitiesDto | null;
        jobs: AnonimJobDto[];
        items: AnonimItemDto[];
        links: AnonimEntityLinkDto[];
      }>("anonimpass_v1"),
    []
  );

  const [tab, setTab] = useState<AnonimTab>("scan");
  const [wizardStep, setWizardStep] = useState<number>(1);
  const [caps, setCaps] = useState<AnonimCapabilitiesDto | null>(() => initialCache?.caps ?? null);
  const [jobs, setJobs] = useState<AnonimJobDto[]>(() => initialCache?.jobs ?? []);
  const [items, setItems] = useState<AnonimItemDto[]>(() => initialCache?.items ?? []);
  const [entityLinks, setEntityLinks] = useState<AnonimEntityLinkDto[]>(
    () => initialCache?.links ?? []
  );
  const [loading, setLoading] = useState(!initialCache);
  const hasCacheRef = useRef<boolean>(Boolean(initialCache));

  // Scan & Anonymize Config State
  const [targetPath, setTargetPath] = useState(
    () => initialTargetPath || defaultPath?.replace(/^local:\/\//, "") || ""
  );
  const [selectedPaths, setSelectedPaths] = useState<string[]>([]);
  const [outputDir, setOutputDir] = useState("");
  const [showPickerFor, setShowPickerFor] = useState<"target" | "output" | null>(null);
  const [includeSubfolders, setIncludeSubfolders] = useState(true);
  const [scanResult, setScanResult] = useState<AnonimScanResultDto | null>(null);
  const [scanning, setScanning] = useState(false);
  const [processing, setProcessing] = useState(false);

  const [writeMdFiles, setWriteMdFiles] = useState(true);
  const [indexInBrain, setIndexInBrain] = useState(true);
  const [syncToContacts, setSyncToContacts] = useState(true);
  const [useLocalLlm, setUseLocalLlm] = useState(true);
  const [textModel, setTextModel] = useState("");
  const [visionModel, setVisionModel] = useState("");
  const [sensitivity, setSensitivity] = useState("confidential");

  const [redactNames, setRedactNames] = useState(true);
  const [redactTitles, setRedactTitles] = useState(true);
  const [redactPhones, setRedactPhones] = useState(true);
  const [redactEmails, setRedactEmails] = useState(true);
  const [redactAddresses, setRedactAddresses] = useState(true);
  const [redactWebsites, setRedactWebsites] = useState(true);
  const [redactCompanies, setRedactCompanies] = useState(true);
  const [redactFinancialTax, setRedactFinancialTax] = useState(true);
  const [redactSecrets, setRedactSecrets] = useState(true);
  const [redactBusinessSecrets, setRedactBusinessSecrets] = useState(true);
  const [customSecretTermsRaw, setCustomSecretTermsRaw] = useState("");

  // Library Search & Inspector
  const [searchQuery, setSearchQuery] = useState("");
  const [mediaFilter, setMediaFilter] = useState<MediaFilter>("all");
  const [selectedItemId, setSelectedItemId] = useState<string | null>(null);
  const [rehydratedText, setRehydratedText] = useState<string | null>(null);
  const [rehydrating, setRehydrating] = useState(false);

  // Face Redactor Studio State
  const [faceEngine, setFaceEngine] = useState<LocalFaceEngineStatus | null>(null);
  const [faceSourcePath, setFaceSourcePath] = useState("");
  const [faceSourceItemId, setFaceSourceItemId] = useState<string | null>(null);
  const [faceImgSrc, setFaceImgSrc] = useState<string | null>(null);
  const [faceMode, setFaceMode] = useState<"all_faces" | "target_person">("all_faces");
  const [faceStyle, setFaceStyle] = useState<FaceRedactionStyle>("pixelate");
  const [blockSize, setBlockSize] = useState(14);
  const [matchThreshold, setMatchThreshold] = useState(0.62);
  const [faceBoxes, setFaceBoxes] = useState<DetectedFaceBox[]>([]);
  const [refImgSrc, setRefImgSrc] = useState<string | null>(null);
  const [detectingFaces, setDetectingFaces] = useState(false);
  const [savingFaces, setSavingFaces] = useState(false);
  const [lastSavedFacePath, setLastSavedFacePath] = useState<string | null>(null);

  const faceCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const loadedTargetImgRef = useRef<HTMLImageElement | null>(null);
  const loadedRefImgRef = useRef<HTMLImageElement | null>(null);
  const dragStartRef = useRef<{ x: number; y: number } | null>(null);

  const loadAll = useCallback(async () => {
    if (!hasCacheRef.current) setLoading(true);
    try {
      const [c, j, it, lnk] = await Promise.all([
        api.anonimCapabilities().catch(() => null),
        api.listAnonimJobs().catch(() => []),
        api.listAnonimItems({ limit: 200 }).catch(() => []),
        api.listAnonimEntityLinks().catch(() => []),
      ]);
      if (c) {
        setCaps(c);
        setTextModel((prev) => prev || c.text_models[0] || "");
        setVisionModel((prev) => prev || c.vision_models[0] || "");
      }
      setJobs(j);
      setItems(it);
      setEntityLinks(lnk);
      hasCacheRef.current = true;
      writeViewCache("anonimpass_v1", { caps: c, jobs: j, items: it, links: lnk });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAll();
    void (async () => {
      try {
        const mod = await import("../utils/localFaceRedactor");
        const st = await mod.probeLocalFaceEngine();
        setFaceEngine(st);
      } catch {
        // non-fatal
      }
    })();
  }, [loadAll]);

  const handleScan = useCallback(
    async (overridePath?: string, overridePaths?: string[]) => {
      const multi = overridePaths ?? selectedPaths;
      const p = (overridePath ?? (multi[0] || targetPath)).trim();
      if (!p && multi.length === 0) {
        onShowToast(
          tr("Válassz ki egy fájlt vagy mappát a szkenneléshez.", "Select a file or folder to scan.")
        );
        return;
      }
      setScanning(true);
      try {
        const res = await api.anonimScan({
          path: p,
          paths: multi.length > 0 ? multi : undefined,
          include_subfolders: includeSubfolders,
        });
        setScanResult(res);
      } catch (e) {
        onShowToast(String(e));
      } finally {
        setScanning(false);
      }
    },
    [includeSubfolders, onShowToast, selectedPaths, targetPath, tr]
  );

  // Auto-load target path when opened from FilePass right-click context menu
  useEffect(() => {
    if (!initialTargetPath) return;
    const cleaned = initialTargetPath.replace(/^local:\/\//, "");
    setTargetPath(cleaned);
    setSelectedPaths([]);
    setTab("scan");
    void handleScan(cleaned, []);
    onClearInitialTarget?.();
  }, [handleScan, initialTargetPath, onClearInitialTarget]);

  const handleProcess = async () => {
    const p = (selectedPaths[0] || targetPath).trim();
    if (!p && selectedPaths.length === 0) {
      onShowToast(tr("Adj meg egy fájl vagy mappa útvonalat!", "Specify a file or folder path!"));
      return;
    }
    setProcessing(true);
    try {
      const customTerms = customSecretTermsRaw
        .split(/[,\n]+/)
        .map((s) => s.trim())
        .filter((s) => s.length >= 3);
      const res = await api.anonimProcess({
        path: p,
        paths: selectedPaths.length > 0 ? selectedPaths : undefined,
        include_subfolders: includeSubfolders,
        output_dir: outputDir.trim(),
        write_md_files: writeMdFiles,
        index_in_brain: indexInBrain,
        sync_to_contacts: syncToContacts,
        use_local_llm: useLocalLlm,
        text_model: textModel,
        vision_model: visionModel,
        redact_names: redactNames,
        redact_titles: redactTitles,
        redact_phones: redactPhones,
        redact_emails: redactEmails,
        redact_addresses: redactAddresses,
        redact_websites: redactWebsites,
        redact_companies: redactCompanies,
        redact_ibans: redactFinancialTax,
        redact_tax_ids: redactFinancialTax,
        redact_cards: redactFinancialTax,
        redact_secrets: redactSecrets,
        redact_business_secrets: redactBusinessSecrets,
        custom_secret_terms: customTerms,
        sensitivity,
      });
      await loadAll();
      if (res.items.length > 0) {
        setSelectedItemId(res.items[0].id);
        setTab("library");
      }
      onShowToast(
        trf(
          "AnonimPass kész: {0} fájl feldolgozva és anonimizálva!",
          "AnonimPass completed: {0} files converted & anonymized!",
          [res.items.length]
        )
      );
    } catch (e) {
      onShowToast(String(e));
    } finally {
      setProcessing(false);
    }
  };

  const filteredItems = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return items.filter((it) => {
      if (mediaFilter !== "all" && it.media_kind !== mediaFilter) return false;
      if (!q) return true;
      return (
        it.file_name.toLowerCase().includes(q) ||
        it.markdown_anonymized.toLowerCase().includes(q) ||
        it.visual_description.toLowerCase().includes(q) ||
        it.ocr_text.toLowerCase().includes(q) ||
        it.transcript_text.toLowerCase().includes(q) ||
        it.tags.some((tg) => tg.toLowerCase().includes(q))
      );
    });
  }, [items, mediaFilter, searchQuery]);

  const selectedItem = useMemo(
    () => filteredItems.find((i) => i.id === selectedItemId) ?? (!isMobile ? filteredItems[0] ?? null : null),
    [filteredItems, isMobile, selectedItemId]
  );

  const handleRehydrate = async (id: string) => {
    setRehydrating(true);
    try {
      const resp = await api.rehydrateAnonimItem(id);
      setRehydratedText(resp.markdown_rehydrated);
      onShowToast(tr("Helyi Vault visszafejtés kész (audit naplózva).", "Local Vault rehydration ready (audited)."));
    } catch (e) {
      onShowToast(String(e));
    } finally {
      setRehydrating(false);
    }
  };

  const handleDeleteItem = async (id: string) => {
    try {
      await api.deleteAnonimItem(id);
      if (selectedItemId === id) setSelectedItemId(null);
      await loadAll();
    } catch (e) {
      onShowToast(String(e));
    }
  };

  // --- Face Redactor Canvas Logic ---
  const drawFaceCanvas = useCallback(
    (img: HTMLImageElement | null, boxes: DetectedFaceBox[]) => {
      const canvas = faceCanvasRef.current;
      if (!canvas || !img) return;
      const w = img.naturalWidth || img.width || 640;
      const h = img.naturalHeight || img.height || 480;
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      ctx.clearRect(0, 0, w, h);
      ctx.drawImage(img, 0, 0, w, h);

      for (const b of boxes) {
        if (b.selected) {
          if (faceStyle === "solid") {
            ctx.fillStyle = "rgba(15, 23, 42, 0.92)";
            ctx.fillRect(b.x, b.y, b.w, b.h);
          } else {
            const safeBlock = Math.max(4, Math.min(48, Math.round(blockSize)));
            const tw = Math.max(2, Math.round(b.w / safeBlock));
            const th = Math.max(2, Math.round(b.h / safeBlock));
            const tiny = document.createElement("canvas");
            tiny.width = tw;
            tiny.height = th;
            const tctx = tiny.getContext("2d");
            if (tctx) {
              tctx.drawImage(img, b.x, b.y, b.w, b.h, 0, 0, tw, th);
              ctx.save();
              ctx.imageSmoothingEnabled = false;
              ctx.drawImage(tiny, 0, 0, tw, th, b.x, b.y, b.w, b.h);
              ctx.restore();
            }
          }
        }
        ctx.save();
        ctx.lineWidth = Math.max(2, Math.round(w / 320));
        ctx.strokeStyle = b.selected ? "#10b981" : "#94a3b8";
        ctx.setLineDash(b.selected ? [] : [6, 4]);
        ctx.strokeRect(b.x, b.y, b.w, b.h);
        ctx.fillStyle = b.selected ? "#10b981" : "#64748b";
        ctx.font = `bold ${Math.max(12, Math.round(w / 45))}px sans-serif`;
        const simLabel =
          typeof b.similarity === "number" ? ` ${Math.round(b.similarity * 100)}%` : "";
        ctx.fillText(
          `${b.selected ? "█" : "○"}${simLabel}`,
          Math.max(4, b.x + 4),
          Math.max(16, b.y - 4)
        );
        ctx.restore();
      }
    },
    [blockSize, faceStyle]
  );

  useEffect(() => {
    drawFaceCanvas(loadedTargetImgRef.current, faceBoxes);
  }, [drawFaceCanvas, faceBoxes]);

  const runFaceDetectionOnImage = useCallback(
    async (img: HTMLImageElement, modeOverride?: "all_faces" | "target_person") => {
      setDetectingFaces(true);
      try {
        const mod = await import("../utils/localFaceRedactor");
        let boxes = await mod.detectFacesInImage(img);
        const activeMode = modeOverride ?? faceMode;
        if (activeMode === "target_person" && loadedRefImgRef.current && boxes.length > 0) {
          boxes = await mod.matchTargetPersonFaces(
            img,
            boxes,
            loadedRefImgRef.current,
            matchThreshold
          );
        }
        setFaceBoxes(boxes);
        drawFaceCanvas(img, boxes);
        if (boxes.length === 0) {
          onShowToast(
            tr(
              "Nem észleltünk automatikus arcot — húzz keretet kézzel a fotón!",
              "No faces auto-detected — drag a rectangle on the photo manually!"
            )
          );
        }
      } finally {
        setDetectingFaces(false);
      }
    },
    [drawFaceCanvas, faceMode, matchThreshold, onShowToast, tr]
  );

  const openItemInFaceRedactor = async (item: AnonimItemDto) => {
    setFaceSourceItemId(item.id);
    setFaceSourcePath(item.source_path);
    setLastSavedFacePath(item.redacted_image_path || null);
    setTab("faces");
    try {
      const url = await api.anonimMediaPreviewUrl(item.source_path);
      const img = new Image();
      img.crossOrigin = "anonymous";
      img.onload = () => {
        loadedTargetImgRef.current = img;
        setFaceImgSrc(url);
        void runFaceDetectionOnImage(img);
      };
      img.onerror = () => {
        onShowToast(tr("A kép előnézete nem tölthető be.", "Could not load image preview."));
      };
      img.src = url;
    } catch (e) {
      onShowToast(String(e));
    }
  };

  const handleUploadLocalPhoto = (file: File | null, isReference: boolean) => {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const dataUrl = String(reader.result || "");
      const img = new Image();
      img.onload = () => {
        if (isReference) {
          loadedRefImgRef.current = img;
          setRefImgSrc(dataUrl);
          setFaceMode("target_person");
          if (loadedTargetImgRef.current) {
            void runFaceDetectionOnImage(loadedTargetImgRef.current, "target_person");
          }
        } else {
          loadedTargetImgRef.current = img;
          setFaceSourceItemId(null);
          setFaceSourcePath(file.name);
          setFaceImgSrc(dataUrl);
          setLastSavedFacePath(null);
          void runFaceDetectionOnImage(img);
        }
      };
      img.src = dataUrl;
    };
    reader.readAsDataURL(file);
  };

  const handleCanvasPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = faceCanvasRef.current;
    if (!canvas || !loadedTargetImgRef.current) return;
    const rect = canvas.getBoundingClientRect();
    const scaleX = canvas.width / Math.max(1, rect.width);
    const scaleY = canvas.height / Math.max(1, rect.height);
    const px = Math.round((e.clientX - rect.left) * scaleX);
    const py = Math.round((e.clientY - rect.top) * scaleY);
    dragStartRef.current = { x: px, y: py };
  };

  const handleCanvasPointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = faceCanvasRef.current;
    const start = dragStartRef.current;
    dragStartRef.current = null;
    if (!canvas || !start) return;
    const rect = canvas.getBoundingClientRect();
    const scaleX = canvas.width / Math.max(1, rect.width);
    const scaleY = canvas.height / Math.max(1, rect.height);
    const px = Math.round((e.clientX - rect.left) * scaleX);
    const py = Math.round((e.clientY - rect.top) * scaleY);
    const dx = Math.abs(px - start.x);
    const dy = Math.abs(py - start.y);

    if (dx < 10 && dy < 10) {
      // Click toggles existing face box selection
      setFaceBoxes((prev) =>
        prev.map((b) =>
          px >= b.x && px <= b.x + b.w && py >= b.y && py <= b.y + b.h
            ? { ...b, selected: !b.selected }
            : b
        )
      );
    } else if (dx >= 12 && dy >= 12) {
      // Drag creates a custom manual redaction region
      const newBox: DetectedFaceBox = {
        id: `manual_${Date.now()}`,
        x: Math.min(start.x, px),
        y: Math.min(start.y, py),
        w: dx,
        h: dy,
        confidence: 1,
        selected: true,
        source: "manual",
      };
      setFaceBoxes((prev) => [...prev, newBox]);
    }
  };

  const handleSaveRedactedImage = async () => {
    if (!loadedTargetImgRef.current) return;
    setSavingFaces(true);
    try {
      const mod = await import("../utils/localFaceRedactor");
      const pngDataUrl = mod.renderRedactedImageToPngBase64(
        loadedTargetImgRef.current,
        faceBoxes,
        faceStyle,
        blockSize
      );
      const selectedCnt = faceBoxes.filter((b) => b.selected).length;
      const resp = await api.saveAnonimRedactedImage({
        item_id: faceSourceItemId || undefined,
        source_path: faceSourcePath || "photo.png",
        output_dir: outputDir.trim() || undefined,
        image_base64_png: pngDataUrl,
        face_count: faceBoxes.length,
        faces_redacted_count: selectedCnt,
        face_mode: faceMode,
      });
      setLastSavedFacePath(resp.redacted_image_path);
      await loadAll();
      onShowToast(
        trf(
          "Kikockázott, EXIF-mentes kép elmentve: {0}",
          "Redacted EXIF-free photo saved: {0}",
          [resp.redacted_image_path]
        )
      );
    } catch (e) {
      onShowToast(String(e));
    } finally {
      setSavingFaces(false);
    }
  };

  if (loading && items.length === 0) {
    return <ModuleSkeleton variant="dashboard" />;
  }

  return (
    <div className="suite-page">
      {/* Unified .sp-mod-header */}
      <div className="sp-mod-header">
        <div className="sp-mod-title-group">
          <AppIconBadge appId="anonimpass" size="lg" />
          <div>
            <h2>{"AnonimPass"}</h2>
            <div className="muted-sm">
              {tr(
                "Helyi PII & üzleti titok anonimizáló (.md + ContactsPass ID), kép/videó indexelő és fotó arc-kockázó",
                "Local PII & trade-secret anonymizer (.md + ContactsPass IDs), media indexer & face pixelator"
              )}
            </div>
          </div>
        </div>
        <div className="sp-mod-actions">
          {caps?.mdpass_engine && (
            <span
              className="sp-chip"
              title={tr(
                "PDF, DOCX, XLSX/XLS/ODS, PPTX, ODT, EPUB, EML/MSG, IPYNB, HTML, RSS, RTF, CSV, ZIP, kép/hang OCR",
                "PDF, DOCX, XLSX/XLS/ODS, PPTX, ODT, EPUB, EML/MSG, IPYNB, HTML, RSS, RTF, CSV, ZIP, image/audio OCR"
              )}
              style={{
                background: "rgba(5, 150, 105, 0.12)",
                color: "#059669",
                fontWeight: 600,
              }}
            >
              {`MDPass Rust · ${caps.mdpass_formats_count ?? 0}`}
            </span>
          )}
          {onOpenMdPassWithPath && (
            <button
              type="button"
              className="btn-sm"
              onClick={() => onOpenMdPassWithPath(targetPath.trim() || undefined)}
            >
              <FileCode2 size={14} /> <span>{"MDPass"}</span>
            </button>
          )}
          {onOpenBrainPass && (
            <button type="button" className="btn-sm" onClick={onOpenBrainPass}>
              <Brain size={14} /> <span>{"BrainPass"}</span>
            </button>
          )}
          {onOpenContactsPass && (
            <button type="button" className="btn-sm" onClick={onOpenContactsPass}>
              <Users size={14} /> <span>{"ContactsPass"}</span>
            </button>
          )}
          <button
            type="button"
            className="icon-btn"
            onClick={() => void loadAll()}
            title={tr("Frissítés", "Refresh")}
          >
            <RefreshCw size={15} />
          </button>
        </div>
      </div>

      {/* High-Contrast Pill Tabs */}
      <div className="sp-pill-tabs" role="tablist">
        <button
          type="button"
          role="tab"
          aria-selected={tab === "scan"}
          className={`sp-pill-tab ${tab === "scan" ? "active" : ""}`}
          onClick={() => setTab("scan")}
        >
          <ScanSearch size={14} />
          <span>{tr("Szkennelés & Átírás", "Scan & Anonymize")}</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "library"}
          className={`sp-pill-tab ${tab === "library" ? "active" : ""}`}
          onClick={() => setTab("library")}
        >
          <Layers size={14} />
          <span>{trf("Kereshető Tároló ({0})", "Searchable Library ({0})", [items.length])}</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "faces"}
          className={`sp-pill-tab ${tab === "faces" ? "active" : ""}`}
          onClick={() => setTab("faces")}
        >
          <UserCheck size={14} />
          <span>{tr("Fotó Arc-Kockázó", "Face Pixelator")}</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "contacts"}
          className={`sp-pill-tab ${tab === "contacts" ? "active" : ""}`}
          onClick={() => setTab("contacts")}
        >
          <Users size={14} />
          <span>{trf("ContactsPass ID Térkép ({0})", "ContactsPass IDs ({0})", [entityLinks.length])}</span>
        </button>
      </div>

      {/* TAB 1: BEGINNER-FRIENDLY 3-STEP WIZARD */}
      {tab === "scan" && (
        <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
          {/* Visual 3-card overview of what AnonimPass does */}
          <div className="sp-wiz-hero-grid-3">
            <KitCard accentColor="#0f766e" padding="12px 14px">
              <div style={{ display: "flex", alignItems: "center", gap: 9 }}>
                <span className="sp-kit-icon-badge" style={{ background: "rgba(15,118,110,0.12)", color: "#0f766e" }}>
                  <FileText size={16} />
                </span>
                <div style={{ minWidth: 0 }}>
                  <strong style={{ fontSize: 13 }}>{tr("Dokumentumok → .md", "Documents → .md")}</strong>
                  <div className="muted-sm">{tr("Word, Excel, PDF, TXT + ContactsPass ID", "Word, Excel, PDF, TXT + ContactsPass IDs")}</div>
                </div>
              </div>
            </KitCard>
            <KitCard accentColor="#0284c7" padding="12px 14px">
              <div style={{ display: "flex", alignItems: "center", gap: 9 }}>
                <span className="sp-kit-icon-badge" style={{ background: "rgba(2,132,199,0.12)", color: "#0284c7" }}>
                  <ImageIcon size={16} />
                </span>
                <div style={{ minWidth: 0 }}>
                  <strong style={{ fontSize: 13 }}>{tr("Fotók & Szkennelések", "Photos & Scans")}</strong>
                  <div className="muted-sm">{tr("OCR szöveg + helyi arc-kockázás", "OCR text + local face redaction")}</div>
                </div>
              </div>
            </KitCard>
            <KitCard accentColor="#7c3aed" padding="12px 14px">
              <div style={{ display: "flex", alignItems: "center", gap: 9 }}>
                <span className="sp-kit-icon-badge" style={{ background: "rgba(124,58,237,0.12)", color: "#7c3aed" }}>
                  <Film size={16} />
                </span>
                <div style={{ minWidth: 0 }}>
                  <strong style={{ fontSize: 13 }}>{tr("Videók & Hanganyagok", "Videos & Audio")}</strong>
                  <div className="muted-sm">{tr("Kereshető Whisper átirat & összefoglaló", "Searchable Whisper transcript & summary")}</div>
                </div>
              </div>
            </KitCard>
          </div>

          <KitWizardStepper
            activeStep={wizardStep}
            onSelectStep={setWizardStep}
            steps={[
              {
                id: 1,
                title: tr("1. Fájlok kiválasztása", "1. Pick Files"),
                subtitle: tr("Tallózás & előszkennelés", "Browse & pre-scan"),
              },
              {
                id: 2,
                title: tr("2. Mit védjünk ki?", "2. Choose Rules"),
                subtitle: tr("Személyes adatok & titkok", "PII & trade secrets"),
              },
              {
                id: 3,
                title: tr("3. Futtatás & Eredmény", "3. Run & Review"),
                subtitle: tr("100% lokális feldolgozás", "100% local processing"),
              },
            ]}
          />

          {/* Step 1: Pick files/folder */}
          <section className="sp-surface-card" style={{ borderLeft: "3px solid #2563eb" }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
              <strong style={{ fontSize: 14 }}>
                {tr("1. Melyik fájlt vagy mappát szeretnéd biztonságosan feldolgozni?", "1. Which file or folder would you like to anonymize?")}
              </strong>
              {caps && (
                <span className="pill-badge">
                  <Cpu size={11} />{" "}
                  {trf("{0} GB RAM · {1} mag", "{0} GB RAM · {1} cores", [caps.total_ram_gb, caps.cpu_cores])}
                </span>
              )}
            </div>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
              <input
                className="path-input"
                style={{ flex: "1 1 280px", minWidth: 0 }}
                value={targetPath}
                onChange={(e) => setTargetPath(e.target.value)}
                placeholder={tr(
                  "Válassz fájlt vagy mappát a Tallózás gombbal...",
                  "Pick a file or folder with Browse..."
                )}
              />
              <button
                type="button"
                className="btn-primary btn-sm"
                onClick={() => setShowPickerFor("target")}
              >
                <FolderOpen size={14} /> {tr("Tallózás (BrowsePass)", "Browse (BrowsePass)")}
              </button>
              <button
                type="button"
                className="btn-sm"
                disabled={scanning}
                onClick={async () => {
                  await handleScan();
                  setWizardStep(2);
                }}
              >
                {scanning ? <Loader2 size={14} className="spin" /> : <ScanSearch size={14} />}{" "}
                {tr("Előszkennelés", "Pre-Scan")}
              </button>
            </div>

            {selectedPaths.length > 0 && (
              <div className="picker-chip-list">
                <span className="muted-sm">{trf("Kijelölt fájlok/mappák ({0}):", "Selected files/folders ({0}):", [selectedPaths.length])}</span>
                {selectedPaths.map((sp) => (
                  <span key={sp} className="pill-badge" style={{ display: "inline-flex", alignItems: "center", gap: 5 }}>
                    <KitTruncate text={sp.split("/").pop() || sp} inline style={{ maxWidth: 220 }} />
                    <button
                      type="button"
                      className="icon-btn"
                      style={{ padding: 0, width: 16, height: 16 }}
                      onClick={() => setSelectedPaths((prev) => prev.filter((x) => x !== sp))}
                      aria-label={tr("Eltávolítás", "Remove")}
                    >
                      {"×"}
                    </button>
                  </span>
                ))}
                <button type="button" className="btn-xs" onClick={() => setSelectedPaths([])}>
                  {tr("Kijelölés törlése", "Clear Selection")}
                </button>
              </div>
            )}

            <div className="sp-wiz-hero-grid-3" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(240px, 1fr))" }}>
              <KitOptionToggleCard
                checked={includeSubfolders}
                onChange={setIncludeSubfolders}
                icon={<FolderOpen size={15} />}
                iconBg="rgba(37,99,235,0.12)"
                iconColor="#2563eb"
                title={tr("Almappák bevonása", "Include Subfolders")}
                description={tr("A mappa alatti összes fájlt átnézi.", "Recursively scans all nested folders.")}
              />
            </div>

            {scanResult && (
              <div style={{ display: "flex", flexDirection: "column", gap: 8, marginTop: 4 }}>
                <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
                  <span className="pill-badge ok">
                    <FileText size={12} /> {trf("{0} dokumentum", "{0} documents", [scanResult.docs_count])}
                  </span>
                  <span className="pill-badge">
                    <ImageIcon size={12} /> {trf("{0} kép", "{0} images", [scanResult.images_count])}
                  </span>
                  <span className="pill-badge">
                    <Film size={12} /> {trf("{0} videó", "{0} videos", [scanResult.videos_count])}
                  </span>
                  <span className="muted-sm">{fmtSize(scanResult.total_bytes)}</span>
                </div>
                <div className="anonim-scan-list">
                  {scanResult.files.slice(0, 60).map((f) => (
                    <div key={f.path} className="anonim-scan-row">
                      <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
                        {f.media_kind === "image" ? (
                          <ImageIcon size={14} color="#0284c7" />
                        ) : f.media_kind === "video" ? (
                          <Film size={14} color="#7c3aed" />
                        ) : (
                          <FileText size={14} color="#0f766e" />
                        )}
                        <KitTruncate text={f.rel_path} />
                      </div>
                      <span className="muted-sm" style={{ flexShrink: 0 }}>
                        {`${f.ext.toUpperCase() || "?"} · ${fmtSize(f.byte_size)}`}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </section>

          {/* Step 2: Visual Toggle Cards + AdvancedDisclosure */}
          <section className="sp-surface-card" style={{ borderLeft: "3px solid #10b981" }}>
            <strong style={{ fontSize: 14 }}>
              {tr("2. Válaszd ki, mit szeretnél automatikusan elvégezni", "2. Choose what to protect and export")}
            </strong>

            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(260px, 1fr))", gap: 10 }}>
              <KitOptionToggleCard
                checked={syncToContacts}
                onChange={setSyncToContacts}
                icon={<Users size={15} />}
                iconBg="rgba(16,185,129,0.12)"
                iconColor="#10b981"
                title={tr("Személyes adatok → ContactsPass ID", "Personal Data → ContactsPass IDs")}
                description={tr("Nevek, e-mailek, telefonok és cégnevek cseréje visszafejthető kulcspárra.", "Replaces names, emails, phones & companies with reversible IDs.")}
              />
              <KitOptionToggleCard
                checked={redactBusinessSecrets}
                onChange={(v) => {
                  setRedactBusinessSecrets(v);
                  setRedactSecrets(v);
                }}
                icon={<ShieldCheck size={15} />}
                iconBg="rgba(239,68,68,0.12)"
                iconColor="#ef4444"
                title={tr("Üzleti titkok & API kulcsok takarása", "Redact Trade Secrets & API Keys")}
                description={tr("Titoktartási záradékok, kulcsok és kódnevek eltávolítása.", "Strips secrets, API keys, and sensitive clauses.")}
              />
              <KitOptionToggleCard
                checked={writeMdFiles}
                onChange={setWriteMdFiles}
                icon={<FileText size={15} />}
                iconBg="rgba(37,99,235,0.12)"
                iconColor="#2563eb"
                title={tr("Tiszta .anon.md fájlok mentése", "Save Clean .anon.md Files")}
                description={tr("Kereshető Markdown kimenet készül a lemezre.", "Writes searchable anonymized Markdown files to disk.")}
              />
              <KitOptionToggleCard
                checked={indexInBrain}
                onChange={setIndexInBrain}
                icon={<Brain size={15} />}
                iconBg="rgba(124,58,237,0.12)"
                iconColor="#7c3aed"
                title={tr("BrainPass Vault indexelés", "Index in BrainPass Vault")}
                description={tr("Az AI agentek csak a biztonságos verziót kereshetik.", "Allows AI agents to search only the redacted version.")}
              />
            </div>

            <AdvancedDisclosure
              title={tr(
                "Bővebben / Részletes PII szabályok, kimeneti mappa & lokális AI modellek",
                "More / Granular PII Rules, Output Folder & Local AI Models"
              )}
              badge={tr("Haladó", "Advanced")}
            >
              <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
                {caps && (
                  <div className="anonim-cap-grid">
                    <div className="anonim-cap-card">
                      <div className="muted-sm">{tr("Lokális szövegmodell (Ollama)", "Local Text LLM (Ollama)")}</div>
                      <strong>
                        {caps.ollama_online && caps.text_models.length > 0
                          ? trf("Aktív ({0} modell)", "Online ({0} models)", [caps.text_models.length])
                          : tr("Offline / Rust motor aktív", "Offline / Rust rule engine active")}
                      </strong>
                    </div>
                    <div className="anonim-cap-card">
                      <div className="muted-sm">{tr("Kép OCR & Vision leírás", "Image OCR & Vision Caption")}</div>
                      <strong>
                        {caps.vision_models.length > 0
                          ? caps.vision_models[0]
                          : caps.has_tesseract
                            ? "Tesseract OCR"
                            : tr("Nincs telepítve", "Not installed")}
                      </strong>
                    </div>
                    <div className="anonim-cap-card">
                      <div className="muted-sm">{tr("Videó átírás (FFmpeg + Whisper)", "Video Indexer (FFmpeg + Whisper)")}</div>
                      <strong>
                        {caps.has_ffmpeg && caps.has_whisper_cli
                          ? tr("Teljes lokális videó-átírás", "Full local video transcription")
                          : caps.has_ffmpeg
                            ? tr("Kockakinyerés kész (Whisper hiányzik)", "Frame extract ready (no Whisper)")
                            : tr("Nincs ffmpeg", "No ffmpeg")}
                      </strong>
                    </div>
                    <div className="anonim-cap-card">
                      <div className="muted-sm">{tr("Fotó arc-kockázó motor", "Photo Face Redactor")}</div>
                      <strong>{faceEngine?.engineLabel || tr("Helyi Canvas", "Local Canvas")}</strong>
                    </div>
                  </div>
                )}

                {caps?.warnings.map((w) => (
                  <div key={w.code} className={`anonim-warn-banner ${w.severity === "error" ? "is-error" : ""}`}>
                    <AlertTriangle size={16} style={{ flexShrink: 0, color: "#d97706", marginTop: 2 }} />
                    <div>
                      <strong>{tr(w.title_hu, w.title_en)}</strong>
                      <div className="muted-sm">{tr(w.detail_hu, w.detail_en)}</div>
                    </div>
                  </div>
                ))}

                {writeMdFiles && (
                  <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
                    <input
                      className="path-input"
                      style={{ flex: "1 1 240px", minWidth: 0 }}
                      value={outputDir}
                      onChange={(e) => setOutputDir(e.target.value)}
                      placeholder={tr(
                        "Kimeneti .anon.md mappa (üres = eredeti mappa/anonim_md)",
                        "Output .anon.md folder (empty = source/anonim_md)"
                      )}
                    />
                    <button type="button" className="btn-sm" onClick={() => setShowPickerFor("output")}>
                      <FolderOpen size={14} /> {tr("Célmappa", "Output Dir")}
                    </button>
                    <select
                      value={sensitivity}
                      onChange={(e) => setSensitivity(e.target.value)}
                      style={{ maxWidth: 180 }}
                    >
                      <option value="confidential">{tr("Bizalmas", "Confidential")}</option>
                      <option value="restricted">{tr("Szigorúan bizalmas", "Restricted")}</option>
                      <option value="internal">{tr("Belső vállalati", "Internal")}</option>
                    </select>
                  </div>
                )}

                <KitOptionToggleCard
                  checked={useLocalLlm}
                  onChange={setUseLocalLlm}
                  icon={<Cpu size={15} />}
                  iconBg="rgba(15,118,110,0.12)"
                  iconColor="#0f766e"
                  title={tr("Lokális LLM/Vision használata", "Use Local LLM/Vision")}
                  description={tr("A feldolgozás internetkapcsolat nélkül a gépeden fut.", "Runs entirely offline on your machine.")}
                />

                {useLocalLlm && caps && (
                  <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
                    <label style={{ display: "flex", flexDirection: "column", gap: 4, flex: "1 1 200px" }}>
                      <span className="muted-sm">{tr("Lokális szövegmodell", "Local Text LLM")}</span>
                      <select value={textModel} onChange={(e) => setTextModel(e.target.value)}>
                        <option value="">{tr("Beépített Rust szabálymotor", "Built-in Rust rule engine")}</option>
                        {caps.text_models.map((m) => (
                          <option key={m} value={m}>
                            {m}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label style={{ display: "flex", flexDirection: "column", gap: 4, flex: "1 1 200px" }}>
                      <span className="muted-sm">{tr("Lokális Vision modell (képekhez)", "Local Vision LLM (for images)")}</span>
                      <select value={visionModel} onChange={(e) => setVisionModel(e.target.value)}>
                        <option value="">{tr("Tesseract OCR / Metaadatok", "Tesseract OCR / Metadata")}</option>
                        {caps.vision_models.map((m) => (
                          <option key={m} value={m}>
                            {m}
                          </option>
                        ))}
                      </select>
                    </label>
                  </div>
                )}

                <div className="anonim-policy-grid">
                  {[
                    { val: redactNames, set: setRedactNames, hu: "Személynevek", en: "Personal names" },
                    { val: redactTitles, set: setRedactTitles, hu: "Titulusok / Beosztások", en: "Titles & roles" },
                    { val: redactCompanies, set: setRedactCompanies, hu: "Cégnevek", en: "Company names" },
                    { val: redactPhones, set: setRedactPhones, hu: "Telefonszámok", en: "Phone numbers" },
                    { val: redactEmails, set: setRedactEmails, hu: "E-mail címek", en: "Email addresses" },
                    { val: redactAddresses, set: setRedactAddresses, hu: "Lakcím / Székhely", en: "Addresses" },
                    { val: redactWebsites, set: setRedactWebsites, hu: "Weboldalak / URL-ek", en: "Websites & URLs" },
                    { val: redactFinancialTax, set: setRedactFinancialTax, hu: "IBAN, adószám, kártyák", en: "IBAN, tax IDs, cards" },
                    { val: redactSecrets, set: setRedactSecrets, hu: "API kulcsok / privát kulcsok", en: "API & private keys" },
                    { val: redactBusinessSecrets, set: setRedactBusinessSecrets, hu: "Üzleti titok záradékok", en: "Business secrets" },
                  ].map((opt) => (
                    <label key={opt.en} className={`anonim-toggle-pill ${opt.val ? "active" : ""}`}>
                      <input
                        type="checkbox"
                        checked={opt.val}
                        onChange={(e) => opt.set(e.target.checked)}
                      />
                      <span>{tr(opt.hu, opt.en)}</span>
                    </label>
                  ))}
                </div>

                {redactBusinessSecrets && (
                  <label style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                    <span className="muted-sm">
                      {tr(
                        "Egyedi üzleti titok kifejezések / kódnevek (vesszővel vagy új sorral elválasztva):",
                        "Custom trade-secret keywords / codenames (comma or newline separated):"
                      )}
                    </span>
                    <input
                      className="path-input"
                      value={customSecretTermsRaw}
                      onChange={(e) => setCustomSecretTermsRaw(e.target.value)}
                      placeholder={tr(
                        "pl. Projekt Főnix, 42% árrés, Exkluzív beszállítói kulcs",
                        "e.g. Project Phoenix, 42% margin, Exclusive vendor deal"
                      )}
                    />
                  </label>
                )}
              </div>
            </AdvancedDisclosure>
          </section>

          {/* Step 3: Prominent Run CTA */}
          <section
            className="sp-surface-card"
            style={{
              borderLeft: "3px solid #7c3aed",
              display: "flex",
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 12,
              flexWrap: "wrap",
            }}
          >
            <div style={{ minWidth: 0, flex: "1 1 240px" }}>
              <strong style={{ fontSize: 14 }}>
                {tr("3. Készen állsz? Indítsd el a biztonságos feldolgozást", "3. Ready? Start local anonymization")}
              </strong>
              <div className="muted-sm">
                {tr(
                  "Egyetlen bájt sem hagyja el a gépedet — a kulcspárok titkosítva a Vaultba kerülnek.",
                  "Zero data leaves your device — key pairs stay encrypted inside your Vault."
                )}
              </div>
            </div>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              <button
                type="button"
                className="btn-sm"
                onClick={() => setTab("faces")}
              >
                <UserCheck size={14} /> {tr("Fotó Arc-Kockázó", "Face Pixelator")}
              </button>
              <button
                type="button"
                className="btn-primary"
                style={{ minHeight: 38, height: "auto", padding: "8px 14px", maxWidth: "100%", whiteSpace: "normal", textAlign: "center", lineHeight: 1.25 }}
                disabled={processing}
                onClick={async () => {
                  setWizardStep(3);
                  await handleProcess();
                }}
              >
                {processing ? <Loader2 size={15} className="spin" /> : <Sparkles size={15} />}{" "}
                {tr("Anonimizálás & .md átírás indítása", "Run Anonymize & .md Export")}
              </button>
            </div>
          </section>

          {/* Recent Jobs Summary */}
          {jobs.length > 0 && (
            <section className="sp-surface-card">
              <strong>{tr("Legutóbbi feldolgozási futások", "Recent AnonimPass Runs")}</strong>
              <div className="anonim-scan-list">
                {jobs.slice(0, 6).map((j) => (
                  <div key={j.id} className="anonim-scan-row">
                    <div style={{ minWidth: 0 }}>
                      <KitTruncate text={j.root_path} as="strong" style={{ fontSize: 12.5 }} />
                      <div className="muted-sm">
                        {trf(
                          "{0} fájl · {1} PII token · {2} titok · {3} új ContactsPass",
                          "{0} files · {1} PII tokens · {2} secrets · {3} ContactsPass created",
                          [j.processed_files, j.pii_tokens_count, j.secrets_redacted_count, j.contacts_created]
                        )}
                      </div>
                    </div>
                    <span className="pill-badge ok">
                      <CheckCircle2 size={12} /> {j.status}
                    </span>
                  </div>
                ))}
              </div>
            </section>
          )}
        </div>
      )}

      {/* TAB 2: SEARCHABLE LIBRARY & DETAIL */}
      {tab === "library" && (
        <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
            <div className="superapp-search" style={{ flex: "1 1 240px", minWidth: 0 }}>
              <Search size={14} />
              <input
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder={tr(
                  "Keresés szövegben, képleírásban, címkében, OCR-ben, videó-átiratban...",
                  "Search Markdown, image captions, tags, OCR, video transcripts..."
                )}
              />
            </div>
            {(
              [
                { id: "all", hu: "Mind", en: "All" },
                { id: "document", hu: "Dokumentumok", en: "Documents" },
                { id: "image", hu: "Képek", en: "Images" },
                { id: "video", hu: "Videók", en: "Videos" },
              ] as Array<{ id: MediaFilter; hu: string; en: string }>
            ).map((mf) => (
              <button
                key={mf.id}
                type="button"
                className={`crm-kpi-pill ${mediaFilter === mf.id ? "active" : ""}`}
                onClick={() => setMediaFilter(mf.id)}
              >
                {tr(mf.hu, mf.en)}
              </button>
            ))}
          </div>

          {filteredItems.length === 0 ? (
            <div className="sp-surface-card" style={{ alignItems: "center", textAlign: "center", padding: 32 }}>
              <ShieldCheck size={28} color="#0f766e" />
              <strong>{tr("Még nincs anonimizált elem a keresőben", "No anonymized items indexed yet")}</strong>
              <span className="muted-sm">
                {tr(
                  "A Szkennelés & Átírás fülön válassz ki dokumentumokat, képeket vagy videókat.",
                  "Pick documents, images or videos on the Scan & Anonymize tab."
                )}
              </span>
            </div>
          ) : (
            <div className="anonim-library-split">
              {(!isMobile || !selectedItem) && (
                <div className="anonim-item-list">
                  {filteredItems.map((it) => (
                    <button
                      key={it.id}
                      type="button"
                      className={`anonim-item-btn ${selectedItem?.id === it.id ? "active" : ""}`}
                      onClick={() => {
                        setSelectedItemId(it.id);
                        setRehydratedText(null);
                      }}
                    >
                      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
                        <span style={{ display: "flex", alignItems: "center", gap: 6, fontWeight: 700, minWidth: 0 }}>
                          {it.media_kind === "image" ? (
                            <ImageIcon size={14} color="#0284c7" />
                          ) : it.media_kind === "video" ? (
                            <Film size={14} color="#7c3aed" />
                          ) : (
                            <FileText size={14} color="#0f766e" />
                          )}
                          <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                            {it.file_name}
                          </span>
                        </span>
                        <span className="pill-badge">{it.ext.toUpperCase()}</span>
                      </div>
                      <div className="muted-sm" style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                        <span>{trf("{0} PII", "{0} PII", [it.pii_tokens_count])}</span>
                        {it.secrets_redacted_count > 0 && (
                          <span>{trf("{0} titok", "{0} secret", [it.secrets_redacted_count])}</span>
                        )}
                        {it.faces_redacted_count > 0 && (
                          <span>{trf("{0} arc kockázva", "{0} faces blurred", [it.faces_redacted_count])}</span>
                        )}
                      </div>
                    </button>
                  ))}
                </div>
              )}

              {selectedItem && (
                <div className="sp-surface-card">
                  {isMobile && (
                    <button
                      type="button"
                      data-mobile-back="true"
                      className="btn-sm"
                      style={{ alignSelf: "flex-start" }}
                      onClick={() => {
                        setSelectedItemId(null);
                        setRehydratedText(null);
                      }}
                    >
                      <ArrowLeft size={14} /> {tr("Vissza a listához", "Back to list")}
                    </button>
                  )}

                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 10, flexWrap: "wrap" }}>
                    <div>
                      <h3 style={{ margin: 0 }}>{selectedItem.file_name}</h3>
                      <div className="muted-sm">{selectedItem.source_path}</div>
                      {selectedItem.output_md_path && (
                        <div className="muted-sm">
                          {trf("Kimeneti .md: {0}", "Saved .md: {0}", [selectedItem.output_md_path])}
                        </div>
                      )}
                    </div>
                    <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                      {selectedItem.media_kind === "image" && (
                        <button
                          type="button"
                          className="btn-sm"
                          onClick={() => void openItemInFaceRedactor(selectedItem)}
                        >
                          <UserCheck size={13} /> {tr("Arc-kockázó megnyitása", "Open Face Pixelator")}
                        </button>
                      )}
                      {selectedItem.media_kind === "document" && (
                        <button
                          type="button"
                          className="btn-sm"
                          disabled={rehydrating}
                          onClick={() =>
                            rehydratedText !== null
                              ? setRehydratedText(null)
                              : void handleRehydrate(selectedItem.id)
                          }
                        >
                          {rehydratedText !== null ? <Lock size={13} /> : <Unlock size={13} />}{" "}
                          {rehydratedText !== null
                            ? tr("Anonimizált nézet", "Show Anonymized")
                            : tr("Helyi Vault visszafejtés", "Local Vault Rehydrate")}
                        </button>
                      )}
                      <button
                        type="button"
                        className="icon-btn"
                        onClick={() => void handleDeleteItem(selectedItem.id)}
                        title={tr("Törlés", "Delete")}
                      >
                        <Trash2 size={14} />
                      </button>
                    </div>
                  </div>

                  {selectedItem.tags.length > 0 && (
                    <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                      {selectedItem.tags.map((tg) => (
                        <span key={tg} className="pill-badge">
                          {`#${tg}`}
                        </span>
                      ))}
                    </div>
                  )}

                  {selectedItem.entity_mappings.length > 0 && (
                    <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
                      <strong style={{ fontSize: 12 }}>
                        {tr("ContactsPass párosítások:", "ContactsPass IDs:")}
                      </strong>
                      {selectedItem.entity_mappings.map((m, mi) => (
                        <span key={mi} className="anonim-entity-chip">
                          {`${m.anon_id} · ${m.field_kind} (${m.masked_preview})`}
                        </span>
                      ))}
                    </div>
                  )}

                  <div className="anonim-md-preview">
                    {rehydratedText !== null ? rehydratedText : selectedItem.markdown_anonymized}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* TAB 3: LOCAL FACE REDACTOR STUDIO */}
      {tab === "faces" && (
        <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
          <section className="sp-surface-card">
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
              <div>
                <strong>{tr("Lokális Fotó Arc-Kockázó (100% offline)", "Local Photo Face Pixelator (100% offline)")}</strong>
                <div className="muted-sm">
                  {faceEngine
                    ? faceEngine.engineLabel
                    : tr("Kliensoldali Canvas / TensorFlow.js betöltése...", "Loading local Canvas / TensorFlow.js...")}
                </div>
              </div>
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                <label className="btn-sm" style={{ cursor: "pointer" }}>
                  <Upload size={13} /> {tr("Fotó kiválasztása", "Load Photo")}
                  <input
                    type="file"
                    accept="image/*"
                    style={{ display: "none" }}
                    onChange={(e) => handleUploadLocalPhoto(e.target.files?.[0] ?? null, false)}
                  />
                </label>
                {faceImgSrc && (
                  <button
                    type="button"
                    className="btn-primary btn-sm"
                    disabled={savingFaces}
                    onClick={() => void handleSaveRedactedImage()}
                  >
                    {savingFaces ? <Loader2 size={13} className="spin" /> : <Download size={13} />}{" "}
                    {tr("Kikockázott kép mentése (.anon.png)", "Save Redacted (.anon.png)")}
                  </button>
                )}
              </div>
            </div>

            {faceEngine?.warnings.map((w) => (
              <div key={w.code} className="anonim-warn-banner">
                <ShieldAlert size={16} style={{ flexShrink: 0, color: "#d97706", marginTop: 2 }} />
                <div>
                  <strong>{tr(w.titleHu, w.titleEn)}</strong>
                  <div className="muted-sm">{tr(w.detailHu, w.detailEn)}</div>
                </div>
              </div>
            ))}

            {/* Controls Row */}
            <div style={{ display: "flex", gap: 10, flexWrap: "wrap", alignItems: "center" }}>
              <div className="seg-group">
                <button
                  type="button"
                  className={`seg-btn ${faceMode === "all_faces" ? "active" : ""}`}
                  onClick={() => {
                    setFaceMode("all_faces");
                    setFaceBoxes((prev) => prev.map((b) => ({ ...b, selected: true })));
                  }}
                >
                  {tr("Minden arc", "All faces")}
                </button>
                <button
                  type="button"
                  className={`seg-btn ${faceMode === "target_person" ? "active" : ""}`}
                  onClick={() => {
                    setFaceMode("target_person");
                    if (loadedTargetImgRef.current && loadedRefImgRef.current) {
                      void runFaceDetectionOnImage(loadedTargetImgRef.current, "target_person");
                    }
                  }}
                >
                  {tr("Csak adott személy keresése", "Match specific person")}
                </button>
              </div>

              {faceMode === "target_person" && (
                <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                  <label className="btn-sm" style={{ cursor: "pointer" }}>
                    <Plus size={13} />{" "}
                    {refImgSrc
                      ? tr("Referencia arc cseréje", "Change Reference Face")
                      : tr("Referencia fotó feltöltése", "Upload Reference Face")}
                    <input
                      type="file"
                      accept="image/*"
                      style={{ display: "none" }}
                      onChange={(e) => handleUploadLocalPhoto(e.target.files?.[0] ?? null, true)}
                    />
                  </label>
                  <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12 }}>
                    <span>{trf("Küszöb: {0}%", "Threshold: {0}%", [Math.round(matchThreshold * 100)])}</span>
                    <input
                      type="range"
                      min={0.45}
                      max={0.88}
                      step={0.03}
                      value={matchThreshold}
                      onChange={(e) => {
                        const val = Number(e.target.value);
                        setMatchThreshold(val);
                        setFaceBoxes((prev) =>
                          prev.map((b) =>
                            typeof b.similarity === "number"
                              ? { ...b, selected: b.similarity >= val }
                              : b
                          )
                        );
                      }}
                    />
                  </label>
                </div>
              )}

              <select
                value={faceStyle}
                onChange={(e) => setFaceStyle(e.target.value as FaceRedactionStyle)}
              >
                <option value="pixelate">{tr("Mozaik kockázás", "Mosaic Pixelate")}</option>
                <option value="blur">{tr("Elmosás (Blur)", "Blur")}</option>
                <option value="solid">{tr("Tömör kitakarás", "Solid Blackout")}</option>
              </select>

              <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12 }}>
                <span>{tr("Méret:", "Block:")}</span>
                <input
                  type="range"
                  min={6}
                  max={36}
                  value={blockSize}
                  onChange={(e) => setBlockSize(Number(e.target.value))}
                />
              </label>

              {loadedTargetImgRef.current && (
                <button
                  type="button"
                  className="btn-xs"
                  disabled={detectingFaces}
                  onClick={() =>
                    loadedTargetImgRef.current &&
                    void runFaceDetectionOnImage(loadedTargetImgRef.current)
                  }
                >
                  {detectingFaces ? <Loader2 size={12} className="spin" /> : <Eye size={12} />}{" "}
                  {tr("Újra-észlelés", "Re-detect")}
                </button>
              )}
            </div>

            {/* Interactive Canvas Area */}
            <div className="anonim-face-canvas-wrap">
              {!faceImgSrc ? (
                <div style={{ textAlign: "center", maxWidth: 420 }}>
                  <ImageIcon size={30} color="#0284c7" />
                  <div style={{ fontWeight: 700, marginTop: 6 }}>
                    {tr("Válassz egy képet a feldolgozottak közül vagy tölts be fotót!", "Pick a scanned image or load a local photo!")}
                  </div>
                  <div className="muted-sm">
                    {tr(
                      "Kattints egy keretre a ki/bekapcsoláshoz, vagy húzz új téglalapot az egérrel/ujjal.",
                      "Click a detected box to toggle it, or drag to draw a custom redaction box."
                    )}
                  </div>
                </div>
              ) : (
                <canvas
                  ref={faceCanvasRef}
                  className="anonim-face-canvas"
                  onPointerDown={handleCanvasPointerDown}
                  onPointerUp={handleCanvasPointerUp}
                />
              )}
            </div>

            {lastSavedFacePath && (
              <div className="anonim-warn-banner" style={{ borderColor: "rgba(16,185,129,0.45)", background: "rgba(16,185,129,0.08)" }}>
                <CheckCircle2 size={16} color="#10b981" />
                <div>
                  <strong>{tr("Kikockázott kép mentve (EXIF eltávolítva)", "Redacted photo saved (EXIF stripped)")}</strong>
                  <div className="muted-sm">{lastSavedFacePath}</div>
                </div>
              </div>
            )}
          </section>
        </div>
      )}

      {/* TAB 4: CONTACTSPASS ID MAP */}
      {tab === "contacts" && (
        <section className="sp-surface-card">
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
            <div>
              <strong>{tr("Anonimizált → ContactsPass Egyedi Azonosító Térkép", "Anonymized → ContactsPass Unique ID Map")}</strong>
              <div className="muted-sm">
                {tr(
                  "A dokumentumokból kivett személyek és cégek egyedi SP-CID / SP-ORG azonosítóval kerülnek be a ContactsPass-ba.",
                  "Persons & companies extracted from documents receive deterministic SP-CID / SP-ORG IDs in ContactsPass."
                )}
              </div>
            </div>
            {onOpenContactsPass && (
              <button type="button" className="btn-primary btn-sm" onClick={onOpenContactsPass}>
                <Users size={14} /> {tr("Megnyitás ContactsPass-ban", "Open in ContactsPass")}
              </button>
            )}
          </div>

          {entityLinks.length === 0 ? (
            <div className="muted-sm" style={{ padding: "12px 0" }}>
              {tr(
                "Még nem jött létre anonimizált személy- vagy cégkapcsolat. Futtass egy dokumentum-szkennelést a ContactsPass opcióval!",
                "No anonymized entity links yet. Run a document scan with ContactsPass sync enabled!"
              )}
            </div>
          ) : (
            <div className="anonim-scan-list">
              {entityLinks.map((lnk) => (
                <div key={lnk.id} className="anonim-scan-row">
                  <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                    <span className="anonim-entity-chip">{lnk.anon_token}</span>
                    <span>{lnk.display_label}</span>
                  </div>
                  <span className="pill-badge">{lnk.entity_kind}</span>
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      {showPickerFor !== null && (
        <FolderPickerModal
          title={
            showPickerFor === "output"
              ? tr("Kimeneti .anon.md mappa választása", "Choose .anon.md output folder")
              : tr("Szkennelendő fájlok vagy mappa választása", "Select files or folder to scan")
          }
          initialUri={(showPickerFor === "output" ? outputDir : targetPath) || undefined}
          returnFormat="path"
          allowFiles={showPickerFor === "target"}
          multiple={showPickerFor === "target"}
          onSelect={(chosen) => {
            if (showPickerFor === "output") {
              setOutputDir(chosen);
            } else {
              setSelectedPaths([]);
              setTargetPath(chosen);
              void handleScan(chosen, []);
            }
            setShowPickerFor(null);
          }}
          onSelectMultiple={(chosenList) => {
            if (showPickerFor === "target" && chosenList.length > 0) {
              setSelectedPaths(chosenList);
              setTargetPath(chosenList[0]);
              void handleScan(chosenList[0], chosenList);
            }
            setShowPickerFor(null);
          }}
          onClose={() => setShowPickerFor(null)}
        />
      )}
    </div>
  );
};
