import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import * as pdfjsLib from "pdfjs-dist";
import pdfWorkerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import { getStroke } from "perfect-freehand";
import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
import {
  AlertTriangle,
  Award,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  ExternalLink,
  FileCheck2,
  FileSignature,
  FolderKanban,
  FolderOpen,
  KeyRound,
  Lock,
  PenTool,
  Plus,
  RefreshCw,
  Send,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Trash2,
  Upload,
  Users,
} from "lucide-react";
import { api } from "../api/client";
import { useI18n } from "../i18n/I18nContext";
import type {
  CompanyDto,
  ContactDto,
  ProjectDto,
  SignPassDocMdpMode,
  SignPassEnvelopeDto,
  SignPassFieldDto,
  SignPassFieldType,
  SignPassLegalCapacity,
  SignPassLevel,
  SignPassProviderConfigDto,
  SignPassRole,
  SignPassSignerDto,
  SignPassStateResponseDto,
  SignPassVerifyReportDto,
} from "../types/api";
import {
  extractTemplateVariables,
  hasDapCompanyConflict,
  interpolateSignTemplate,
  normalizeFieldRect,
  parseBulkSignersCsv,
} from "../utils/signpassHelpers";
import { readViewCache, writeViewCache } from "../utils/viewCache";
import { ModuleSkeleton } from "./ModuleSkeleton";

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

type SignPassTab =
  | "envelopes"
  | "editor"
  | "templates"
  | "review"
  | "digital_id"
  | "providers";

interface SignPassViewProps {
  onNotify?: (msg: string, isError?: boolean) => void;
  initialEnvelopeId?: string | null;
  initialSourceUri?: string | null;
  onConsumeInitialContext?: () => void;
  onOpenUriInFilePass?: (uri: string) => void;
  onOpenProjectTask?: (projectId: string, taskId?: string) => void;
  onOpenContactsPass?: () => void;
  onOpenRolePass?: () => void;
  onOpenExternalUrl?: (url: string) => void;
}

const ROLE_COLORS: Record<SignPassRole, string> = {
  preparer: "#64748b",
  approver: "#d97706",
  signer: "#2563eb",
  witness: "#7c3aed",
  observer: "#059669",
};

const FIELD_TYPES: Array<{ id: SignPassFieldType; hu: string; en: string }> = [
  { id: "signature", hu: "Aláírás", en: "Signature" },
  { id: "initials", hu: "Szignó / Monogram", en: "Initials" },
  { id: "date_signed", hu: "Dátum", en: "Date Signed" },
  { id: "text", hu: "Szövegmező", en: "Text Input" },
  { id: "checkbox", hu: "Jelölőnégyzet", en: "Checkbox" },
  { id: "radio", hu: "Választógomb", en: "Radio Button" },
  { id: "dropdown", hu: "Legördülő lista", en: "Dropdown" },
  { id: "company_stamp", hu: "Céges bélyegző", en: "Company Stamp" },
  { id: "attachment_request", hu: "Melléklet kérés", en: "Attachment" },
  { id: "variable_token", hu: "{{Változó}}", en: "{{Variable}}" },
];

const SIGNPASS_CACHE_KEY = "signpass_v1";

function getSvgPathFromStroke(stroke: number[][]): string {
  if (!stroke.length) return "";
  const d = stroke.reduce<Array<string | number>>(
    (acc, [x0, y0], i, arr) => {
      const [x1, y1] = arr[(i + 1) % arr.length];
      acc.push(x0, y0, (x0 + x1) / 2, (y0 + y1) / 2);
      return acc;
    },
    ["M", ...stroke[0], "Q"]
  );
  d.push("Z");
  return d.join(" ");
}

function formatStatusLabel(
  status: string,
  tr: (hu: string, en: string) => string
): { label: string; tone: string } {
  switch (status) {
    case "completed":
      return { label: tr("Aláírva & Lezárva", "Signed & Sealed"), tone: "ok" };
    case "partially_signed":
      return { label: tr("Részben aláírva", "Partially Signed"), tone: "warn" };
    case "sent":
    case "in_progress":
      return { label: tr("Aláírásra vár", "Awaiting Signature"), tone: "info" };
    case "ready_for_review":
      return { label: tr("Áttekintésre kész", "Prepared for Review"), tone: "warn" };
    case "declined":
    case "voided":
    case "expired":
    case "failed":
      return { label: tr("Elutasítva / Visszavonva", "Declined / Voided"), tone: "danger" };
    default:
      return { label: tr("Tervezet", "Draft"), tone: "muted" };
  }
}

export const SignPassView: React.FC<SignPassViewProps> = ({
  onNotify,
  initialEnvelopeId,
  initialSourceUri,
  onConsumeInitialContext,
  onOpenUriInFilePass,
  onOpenProjectTask,
  onOpenContactsPass,
  onOpenRolePass,
  onOpenExternalUrl,
}) => {
  const { tr, trf } = useI18n();
  const cached = useMemo(() => readViewCache<SignPassStateResponseDto>(SIGNPASS_CACHE_KEY), []);
  const [data, setData] = useState<SignPassStateResponseDto | null>(cached);
  const [loading, setLoading] = useState<boolean>(!cached);
  const [busy, setBusy] = useState(false);
  const [activeTab, setActiveTab] = useState<SignPassTab>("envelopes");
  const [searchQ, setSearchQ] = useState("");
  const [selectedId, setSelectedId] = useState<string>(cached?.store.envelopes[0]?.id || "");
  const [projects, setProjects] = useState<ProjectDto[]>([]);
  const [contacts, setContacts] = useState<ContactDto[]>([]);
  const [companies, setCompanies] = useState<CompanyDto[]>([]);

  // Quick create draft form
  const [newTitle, setNewTitle] = useState("");
  const [newBody, setNewBody] = useState("");
  const [newProjectId, setNewProjectId] = useState("");
  const [newTemplateId, setNewTemplateId] = useState("");
  const [newProviderId, setNewProviderId] = useState("prov_skillpass_digital_id");
  const [newLevel, setNewLevel] = useState<SignPassLevel>("ades");
  const [newDocMdp, setNewDocMdp] = useState<SignPassDocMdpMode>("lock_on_final");

  // Signer quick add
  const [signerName, setSignerName] = useState("");
  const [signerEmail, setSignerEmail] = useState("");
  const [signerRole, setSignerRole] = useState<SignPassRole>("signer");
  const [signerCapacity, setSignerCapacity] = useState<SignPassLegalCapacity>("personal");

  // Visual Editor & pdf.js state
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const overlayRef = useRef<HTMLDivElement | null>(null);
  const [pdfPageCount, setPdfPageCount] = useState(1);
  const [pdfPageIdx, setPdfPageIdx] = useState(0);
  const [pdfRenderErr, setPdfRenderErr] = useState("");
  const [activeToolFieldType, setActiveToolFieldType] = useState<SignPassFieldType>("signature");
  const [activeToolSignerId, setActiveToolSignerId] = useState("");
  const [selectedFieldId, setSelectedFieldId] = useState("");

  // Freehand Signature Pad (`perfect-freehand`)
  const [sigPadOpen, setSigPadOpen] = useState(false);
  const [sigPoints, setSigPoints] = useState<Array<[number, number, number]>>([]);
  const [sigStrokes, setSigStrokes] = useState<Array<Array<[number, number, number]>>>([]);
  const [sigLabel, setSigLabel] = useState("");

  // Prepared-for-Me draft points
  const [reviewPointsText, setReviewPointsText] = useState("");
  const [reviewRiskText, setReviewRiskText] = useState("");
  const [reviewAnonimChecked, setReviewAnonimChecked] = useState(true);

  // Template & Bulk Send
  const [tplName, setTplName] = useState("");
  const [tplBody, setTplBody] = useState("");
  const [bulkTplId, setBulkTplId] = useState("");
  const [bulkCsvText, setBulkCsvText] = useState(
    "name,email,legal_capacity,company_name\nNagy Eszter,eszter@pelda.hu,personal,\nKiss Gábor,gabor@ceg.hu,company,Példa Kft."
  );

  // 0 Ft Digital ID form
  const [certLabel, setCertLabel] = useState("");
  const [certCn, setCertCn] = useState("");
  const [certOrg, setCertOrg] = useState("");
  const [certEmail, setCertEmail] = useState("");
  const [certInstallOs, setCertInstallOs] = useState(true);
  const [verifyReport, setVerifyReport] = useState<SignPassVerifyReportDto | null>(null);

  // Provider configuration editing
  const [editProvider, setEditProvider] = useState<SignPassProviderConfigDto | null>(null);
  const [providerSecretInput, setProviderSecretInput] = useState("");
  const [openGuideId, setOpenGuideId] = useState<string>("prov_adobe_sign");

  const loadAll = useCallback(async () => {
    try {
      const [res, prj, cnt, cmp] = await Promise.all([
        api.signpassState(),
        api.listProjects().catch(() => [] as ProjectDto[]),
        api.listContacts().catch(() => [] as ContactDto[]),
        api.listCompanies().catch(() => [] as CompanyDto[]),
      ]);
      setData(res);
      writeViewCache(SIGNPASS_CACHE_KEY, res);
      setProjects(prj);
      setContacts(cnt);
      setCompanies(cmp);
      if (res.store.envelopes.length > 0 && !selectedId) {
        setSelectedId(res.store.envelopes[0].id);
      }
      if (res.store.templates.length > 0 && !bulkTplId) {
        setBulkTplId(res.store.templates[0].id);
      }
    } catch (e) {
      onNotify?.(
        trf("SignPass betöltési hiba: {0}", "Failed to load SignPass: {0}", [String(e)]),
        true
      );
    } finally {
      setLoading(false);
    }
  }, [bulkTplId, onNotify, selectedId, trf]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  // Handle deep links from ProjectPass (`initialEnvelopeId`) or FilePass (`initialSourceUri`)
  useEffect(() => {
    if (initialEnvelopeId) {
      setSelectedId(initialEnvelopeId);
      setActiveTab("envelopes");
      onConsumeInitialContext?.();
    } else if (initialSourceUri) {
      const cleanName = initialSourceUri.split(/[\\/]/).pop() || "Szerződés.pdf";
      setBusy(true);
      api
        .signpassCreateEnvelope({
          title: cleanName.replace(/\.pdf$/i, ""),
          source_file_name: cleanName,
          source_uri: initialSourceUri,
        })
        .then((env) => {
          setSelectedId(env.id);
          setActiveTab("editor");
          onNotify?.(trf("PDF betöltve a SignPass-ba: {0}", "Loaded PDF into SignPass: {0}", [cleanName]));
          void loadAll();
        })
        .catch((e) => onNotify?.(String(e), true))
        .finally(() => {
          setBusy(false);
          onConsumeInitialContext?.();
        });
    }
  }, [initialEnvelopeId, initialSourceUri, loadAll, onConsumeInitialContext, onNotify, trf]);

  const envelopes = data?.store.envelopes ?? [];
  const providers = data?.store.providers ?? [];
  const templates = data?.store.templates ?? [];
  const certs = data?.store.local_certs ?? [];
  const stamps = data?.store.stamps ?? [];
  const auditChain = data?.store.audit_chain ?? [];

  const filteredEnvelopes = useMemo(() => {
    const q = searchQ.trim().toLowerCase();
    if (!q) return envelopes;
    return envelopes.filter(
      (e) =>
        e.title.toLowerCase().includes(q) ||
        e.provider_kind.toLowerCase().includes(q) ||
        e.signers.some((s) => s.name.toLowerCase().includes(q) || s.email.toLowerCase().includes(q))
    );
  }, [envelopes, searchQ]);

  const selectedEnv: SignPassEnvelopeDto | null = useMemo(
    () => envelopes.find((e) => e.id === selectedId) || envelopes[0] || null,
    [envelopes, selectedId]
  );

  useEffect(() => {
    if (selectedEnv && selectedEnv.signers.length > 0 && !activeToolSignerId) {
      setActiveToolSignerId(selectedEnv.signers[0].id);
    }
  }, [activeToolSignerId, selectedEnv]);

  // Render PDF page via local bundled pdfjs-dist worker whenever Visual Editor is active
  useEffect(() => {
    if (activeTab !== "editor" || !selectedEnv) return;
    let cancelled = false;
    setPdfRenderErr("");
    (async () => {
      try {
        const pdfUrl = await api.signpassPdfUrl(selectedEnv.id);
        const task = pdfjsLib.getDocument({ url: pdfUrl });
        const pdfDoc = await task.promise;
        if (cancelled) return;
        const count = pdfDoc.numPages || 1;
        setPdfPageCount(count);
        const safePage = Math.max(1, Math.min(count, pdfPageIdx + 1));
        const page = await pdfDoc.getPage(safePage);
        if (cancelled) return;
        const viewport = page.getViewport({ scale: 1.35 });
        const canvas = canvasRef.current;
        if (!canvas) return;
        const ctx = canvas.getContext("2d");
        if (!ctx) return;
        canvas.width = viewport.width;
        canvas.height = viewport.height;
        await page.render({ canvasContext: ctx, viewport }).promise;
      } catch (e) {
        if (!cancelled) {
          setPdfRenderErr(
            trf("PDF előnézet render hiba: {0}", "PDF preview render error: {0}", [String(e)])
          );
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [activeTab, pdfPageIdx, selectedEnv, selectedEnv?.updated_at_ms, trf]);

  const handleCreateEnvelope = async () => {
    if (!newTitle.trim()) return;
    setBusy(true);
    try {
      const prov = providers.find((p) => p.id === newProviderId);
      const created = await api.signpassCreateEnvelope({
        title: newTitle.trim(),
        body_text: newBody.trim(),
        project_id: newProjectId,
        template_id: newTemplateId,
        provider_id: prov?.id || "prov_skillpass_digital_id",
        provider_kind: prov?.kind || "skillpass_digital_id",
        requested_level: newLevel,
        doc_mdp_mode: newDocMdp,
      });
      setNewTitle("");
      setNewBody("");
      setSelectedId(created.id);
      onNotify?.(tr("SignPass boríték létrehozva.", "SignPass envelope created."));
      await loadAll();
    } catch (e) {
      onNotify?.(String(e), true);
    } finally {
      setBusy(false);
    }
  };

  const handlePdfFileInput = async (file: File | undefined) => {
    if (!file || !selectedEnv) return;
    if (file.size > 64 * 1024 * 1024) {
      onNotify?.(tr("A PDF mérete meghaladja a 64 MB korlátot.", "PDF exceeds the 64 MB limit."), true);
      return;
    }
    setBusy(true);
    try {
      const buf = await file.arrayBuffer();
      const bytes = new Uint8Array(buf);
      let bin = "";
      for (let i = 0; i < bytes.length; i += 0x8000) {
        bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
      }
      const b64 = btoa(bin);
      await api.signpassUploadPdf(selectedEnv.id, file.name, b64);
      onNotify?.(
        trf("PDF feltöltve és Shadow Attack-szűrve: {0}", "PDF uploaded and sanitized: {0}", [file.name])
      );
      await loadAll();
    } catch (e) {
      onNotify?.(String(e), true);
    } finally {
      setBusy(false);
    }
  };

  const handleAddSigner = async () => {
    if (!selectedEnv || !signerName.trim() || !signerEmail.trim()) return;
    const nextSigners: SignPassSignerDto[] = [
      ...selectedEnv.signers,
      {
        id: `sgn_${Date.now()}`,
        name: signerName.trim(),
        email: signerEmail.trim(),
        phone: "",
        role: signerRole,
        legal_capacity: signerCapacity,
        signing_order: selectedEnv.signers.length + 1,
        company_id: "",
        company_name: "",
        contact_id: "",
        skillpass_sub: "",
        signing_mode: "sole",
        status: "pending",
        token_hash_sha256: "",
      },
    ];
    setBusy(true);
    try {
      await api.signpassUpdateEnvelope(selectedEnv.id, { signers: nextSigners });
      setSignerName("");
      setSignerEmail("");
      await loadAll();
    } catch (e) {
      onNotify?.(String(e), true);
    } finally {
      setBusy(false);
    }
  };

  const handleAddCompanySignatory = async (comp: CompanyDto, sigIdx: number) => {
    if (!selectedEnv) return;
    const sig = (comp.authorized_signatories || [])[sigIdx];
    if (!sig) return;
    const nextSigners: SignPassSignerDto[] = [
      ...selectedEnv.signers,
      {
        id: `sgn_${Date.now()}`,
        name: sig.name,
        email: sig.email || comp.billing_email || comp.email || "alairo@ceg.hu",
        phone: sig.phone || comp.phone || "",
        role: "signer",
        legal_capacity: "company",
        signing_order: selectedEnv.signers.length + 1,
        company_id: comp.id,
        company_name: comp.name,
        contact_id: "",
        skillpass_sub: "",
        signing_mode: sig.signing_mode || "sole",
        status: "pending",
        token_hash_sha256: "",
      },
    ];
    setBusy(true);
    try {
      await api.signpassUpdateEnvelope(selectedEnv.id, { signers: nextSigners });
      onNotify?.(
        sig.signing_mode === "joint"
          ? trf(
              "{0} hozzáadva (EGYÜTTES aláírási jog — adj hozzá 2. aláírót is!).",
              "Added {0} (JOINT signing right — add a second co-signer!).",
              [sig.name]
            )
          : trf("{0} ({1}) hozzáadva aláírónak.", "Added {0} ({1}) as signer.", [sig.name, comp.name])
      );
      await loadAll();
    } catch (e) {
      onNotify?.(String(e), true);
    } finally {
      setBusy(false);
    }
  };

  const handleAddContactSigner = async (c: ContactDto) => {
    if (!selectedEnv) return;
    const nextSigners: SignPassSignerDto[] = [
      ...selectedEnv.signers,
      {
        id: `sgn_${Date.now()}`,
        name: c.name,
        email: c.email || "partner@example.hu",
        phone: c.phone || "",
        role: "signer",
        legal_capacity: "personal",
        signing_order: selectedEnv.signers.length + 1,
        company_id: "",
        company_name: c.company || "",
        contact_id: c.id,
        skillpass_sub: c.skillpass_id || "",
        signing_mode: "sole",
        status: "pending",
        token_hash_sha256: "",
      },
    ];
    setBusy(true);
    try {
      await api.signpassUpdateEnvelope(selectedEnv.id, { signers: nextSigners });
      await loadAll();
    } catch (e) {
      onNotify?.(String(e), true);
    } finally {
      setBusy(false);
    }
  };

  const handlePlaceFieldOnCanvas = async (ev: React.MouseEvent<HTMLDivElement>) => {
    if (!selectedEnv || !overlayRef.current) return;
    const rect = overlayRef.current.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const xRaw = (ev.clientX - rect.left) / rect.width;
    const yRaw = (ev.clientY - rect.top) / rect.height;
    const wNorm = activeToolFieldType === "checkbox" || activeToolFieldType === "radio" ? 0.05 : 0.24;
    const hNorm = activeToolFieldType === "signature" || activeToolFieldType === "company_stamp" ? 0.085 : 0.045;
    const box = normalizeFieldRect(xRaw - wNorm / 2, yRaw - hNorm / 2, wNorm, hNorm);
    const fldMeta = FIELD_TYPES.find((f) => f.id === activeToolFieldType);
    const newField: SignPassFieldDto = {
      id: `fld_${Date.now()}`,
      signer_id: activeToolSignerId || selectedEnv.signers[0]?.id || "sgn_1",
      field_type: activeToolFieldType,
      page_index: pdfPageIdx,
      ...box,
      label: tr(fldMeta?.hu || "Mező", fldMeta?.en || "Field"),
      required: true,
      value: "",
      regex_pattern: "",
      options: [],
      variable_key: activeToolFieldType === "variable_token" ? "ceg_nev" : "",
      locked_by_sign: true,
    };
    const nextFields = [...selectedEnv.fields, newField];
    setSelectedFieldId(newField.id);
    try {
      await api.signpassUpdateEnvelope(selectedEnv.id, { fields: nextFields });
      await loadAll();
    } catch (e) {
      onNotify?.(String(e), true);
    }
  };

  const handleExportPdfLibVisualPreview = async () => {
    if (!selectedEnv) return;
    setBusy(true);
    try {
      const pdfUrl = await api.signpassPdfUrl(selectedEnv.id);
      const raw = await fetch(pdfUrl).then((r) => r.arrayBuffer());
      const doc = await PDFDocument.load(raw);
      const font = await doc.embedFont(StandardFonts.Helvetica);
      const pages = doc.getPages();
      for (const f of selectedEnv.fields) {
        const p = pages[f.page_index] || pages[0];
        if (!p) continue;
        const pw = p.getWidth();
        const ph = p.getHeight();
        const x = f.x_norm * pw;
        const w = f.w_norm * pw;
        const h = f.h_norm * ph;
        const y = ph - (f.y_norm + f.h_norm) * ph;
        p.drawRectangle({
          x,
          y,
          width: w,
          height: h,
          borderColor: rgb(0.11, 0.43, 0.88),
          borderWidth: 1,
          color: rgb(0.95, 0.97, 1),
          opacity: 0.75,
        });
        p.drawText(f.value || f.label, {
          x: x + 4,
          y: y + h / 2 - 4,
          size: 9,
          font,
          color: rgb(0.08, 0.14, 0.25),
        });
      }
      const saved = await doc.save();
      const blob = new Blob([new Uint8Array(saved)], { type: "application/pdf" });
      const dlUrl = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = dlUrl;
      a.download = `${selectedEnv.source_file_name.replace(/\.pdf$/i, "")}_layout_preview.pdf`;
      a.click();
      URL.revokeObjectURL(dlUrl);
      onNotify?.(tr("Vizuális PDF előnézet exportálva (pdf-lib).", "Exported visual PDF preview (pdf-lib)."));
    } catch (e) {
      onNotify?.(String(e), true);
    } finally {
      setBusy(false);
    }
  };

  const handleSaveFreehandStamp = async () => {
    const allStrokes = sigPoints.length > 1 ? [...sigStrokes, sigPoints] : sigStrokes;
    if (allStrokes.length === 0) return;
    const paths = allStrokes
      .map((pts) => {
        const outline = getStroke(pts, { size: 6, thinning: 0.5, smoothing: 0.5, streamline: 0.5 });
        const d = getSvgPathFromStroke(outline);
        return d ? `<path d="${d}" fill="#0f172a" />` : "";
      })
      .join("");
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 360 120">${paths}</svg>`;
    setBusy(true);
    try {
      await api.signpassCreateStamp({
        label: sigLabel.trim() || tr("Kézírásos aláírás", "Handwritten Signature"),
        kind: "handwritten_svg",
        svg_data: svg,
        source_app: "SignPass",
      });
      setSigPadOpen(false);
      setSigPoints([]);
      setSigStrokes([]);
      setSigLabel("");
      onNotify?.(tr("Aláírás elmentve a bélyegző-tárba.", "Signature saved to stamp library."));
      await loadAll();
    } catch (e) {
      onNotify?.(String(e), true);
    } finally {
      setBusy(false);
    }
  };

  const handleImportCraftSvgOrPng = async (file: File | undefined) => {
    if (!file) return;
    setBusy(true);
    try {
      if (file.name.toLowerCase().endsWith(".svg")) {
        const svgText = await file.text();
        await api.signpassCreateStamp({
          label: file.name.replace(/\.svg$/i, ""),
          kind: "craft_import",
          svg_data: svgText,
          source_app: "VectorCraft",
        });
      } else {
        const buf = await file.arrayBuffer();
        const bytes = new Uint8Array(buf);
        let bin = "";
        for (let i = 0; i < bytes.length; i += 0x8000) {
          bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
        }
        const dataUrl = `data:${file.type || "image/png"};base64,${btoa(bin)}`;
        await api.signpassCreateStamp({
          label: file.name.replace(/\.(png|jpg|jpeg|webp)$/i, ""),
          kind: "craft_import",
          png_data_url: dataUrl,
          source_app: "PhotoCraft",
        });
      }
      onNotify?.(tr("Craft / vektoros aláírás importálva!", "Craft / vector signature imported!"));
      await loadAll();
    } catch (e) {
      onNotify?.(String(e), true);
    } finally {
      setBusy(false);
    }
  };

  const handleSignLocal = async (env: SignPassEnvelopeDto) => {
    setBusy(true);
    try {
      const res = await api.signpassSignLocal(env.id, {
        cert_id: certs[0]?.id,
      });
      onNotify?.(
        res.notes && res.notes.length > 0
          ? res.notes[0]
          : tr(
              "Dokumentum helyben aláírva (PAdES) + FilePass/ProjectPass/ContactsPass frissítve!",
              "Document signed locally (PAdES) + FilePass/ProjectPass/ContactsPass synced!"
            )
      );
      await loadAll();
    } catch (e) {
      onNotify?.(String(e), true);
    } finally {
      setBusy(false);
    }
  };

  const handleSendEnvelope = async (env: SignPassEnvelopeDto) => {
    setBusy(true);
    try {
      const res = await api.signpassSendEnvelope(env.id);
      onNotify?.(res.dispatch.message || tr("Boríték elküldve.", "Envelope sent."));
      await loadAll();
    } catch (e) {
      onNotify?.(String(e), true);
    } finally {
      setBusy(false);
    }
  };

  const handleVerifyUpload = async (file: File | undefined) => {
    if (!file) return;
    setBusy(true);
    try {
      const buf = await file.arrayBuffer();
      const bytes = new Uint8Array(buf);
      let bin = "";
      for (let i = 0; i < bytes.length; i += 0x8000) {
        bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
      }
      const rep = await api.signpassVerify({ pdf_base64: btoa(bin) });
      setVerifyReport(rep);
    } catch (e) {
      onNotify?.(String(e), true);
    } finally {
      setBusy(false);
    }
  };

  const handleGenerateDigitalId = async () => {
    if (!certCn.trim()) {
      onNotify?.(tr("Add meg az aláíró teljes nevét.", "Enter signer full name."), true);
      return;
    }
    setBusy(true);
    try {
      const res = await api.signpassGenerateDigitalId({
        label: certLabel.trim() || `SkillPass Digital ID (${certCn.trim()})`,
        common_name: certCn.trim(),
        organization: certOrg.trim(),
        email: certEmail.trim(),
        install_in_os_store: certInstallOs,
      });
      onNotify?.(
        res.os_note || tr("0 Ft SkillPass Digital ID létrehozva a PQ Vaultban!", "0 Ft SkillPass Digital ID created in PQ Vault!")
      );
      setCertCn("");
      setCertLabel("");
      await loadAll();
    } catch (e) {
      onNotify?.(String(e), true);
    } finally {
      setBusy(false);
    }
  };

  const dapConflict = selectedEnv
    ? hasDapCompanyConflict(selectedEnv.provider_kind, selectedEnv.signers)
    : false;

  const currentLevelMeta = useMemo(() => {
    const target = selectedEnv?.requested_level || newLevel;
    return data?.legal_levels.find((l) => l.level === target) || null;
  }, [data?.legal_levels, newLevel, selectedEnv?.requested_level]);

  if (loading && !data) {
    return (
      <div className="suite-page">
        <ModuleSkeleton variant="split" />
      </div>
    );
  }

  return (
    <div className="suite-page signpass-page">
      {/* Unified Module Header (Rule 1) */}
      <div className="sp-mod-header">
        <div className="sp-mod-title-group">
          <div className="sp-mod-icon-badge" style={{ background: "linear-gradient(135deg, #2563eb, #0f766e)" }}>
            <FileSignature size={18} color="#ffffff" />
          </div>
          <div>
            <h2>{tr("SignPass — E-Aláírás & Szerződés Stúdió", "SignPass — E-Signature & Contract Studio")}</h2>
            <p className="muted-sm">
              {tr(
                "0 Ft SkillPass Digital ID (PAdES) + Adobe Sign / QTSP központ + ProjectPass Kanban & FilePass hibrid tárolás",
                "Free SkillPass Digital ID (PAdES) + Adobe Sign / EU QTSP hub + ProjectPass Kanban & FilePass hybrid"
              )}
            </p>
          </div>
        </div>
        <div className="sp-mod-actions">
          <input
            type="text"
            className="text-input"
            value={searchQ}
            onChange={(e) => setSearchQ(e.target.value)}
            placeholder={tr("Keresés borítékban vagy aláíróban…", "Search envelopes or signers…")}
            aria-label={tr("Keresés a SignPass borítékokban", "Search SignPass envelopes")}
            style={{ maxWidth: 220 }}
          />
          {onOpenRolePass && (
            <button type="button" className="btn-secondary" onClick={onOpenRolePass}>
              <ShieldCheck size={14} /> RolePass
            </button>
          )}
          <button
            type="button"
            className="btn-secondary"
            onClick={() => void loadAll()}
            disabled={busy}
            title={tr("Adatok frissítése", "Refresh SignPass data")}
          >
            <RefreshCw size={14} /> {tr("Frissítés", "Refresh")}
          </button>
        </div>
      </div>

      {/* High-Contrast Pill Tabs (Rule 2) */}
      <div className="sp-pill-tabs" role="tablist" aria-label={tr("SignPass nézetek", "SignPass views")}>
        {(
          [
            ["envelopes", trf("Dokumentumok ({0})", "Documents ({0})", [envelopes.length])],
            ["editor", tr("Vizuális PDF Szerkesztő", "Visual PDF Editor")],
            ["templates", tr("Sablonok & Tömeges küldés", "Templates & Bulk Send")],
            ["review", tr("Prepared-for-Me", "Prepared-for-Me")],
            ["digital_id", tr("0 Ft Digital ID & Verify", "0 Ft Digital ID & Verify")],
            ["providers", tr("Szolgáltatók & Beállítások", "Providers & Settings")],
          ] as Array<[SignPassTab, string]>
        ).map(([tabId, label]) => (
          <button
            key={tabId}
            type="button"
            role="tab"
            aria-selected={activeTab === tabId}
            className={`sp-pill-tab ${activeTab === tabId ? "active" : ""}`}
            onClick={() => setActiveTab(tabId)}
          >
            {label}
          </button>
        ))}
      </div>

      {/* TAB 1: DOCUMENTS & PIPELINE */}
      {activeTab === "envelopes" && (
        <div className="signpass-split-grid">
          <div className="sp-surface-card">
            <div className="signpass-section-head">
              <h3>{tr("Új aláírási folyamat / Boríték", "New Signing Envelope")}</h3>
            </div>
            <div className="signpass-form-stack">
              <input
                type="text"
                className="text-input"
                value={newTitle}
                onChange={(e) => setNewTitle(e.target.value)}
                placeholder={tr("Szerződés / irat neve…", "Contract or document title…")}
                aria-label={tr("Szerződés címe", "Contract title")}
              />
              <textarea
                className="text-input"
                rows={2}
                value={newBody}
                onChange={(e) => setNewBody(e.target.value)}
                placeholder={tr("Rövid szöveg vagy megjegyzés (vagy tölts fel PDF-et lentebb)…", "Quick document text or upload a PDF below…")}
                aria-label={tr("Dokumentum szövege", "Document text")}
              />
              <div className="signpass-inline-row">
                <select
                  className="lang-select"
                  value={newTemplateId}
                  onChange={(e) => setNewTemplateId(e.target.value)}
                  aria-label={tr("Sablon kiválasztása", "Select template")}
                >
                  <option value="">{tr("Üres / saját PDF", "Blank / custom PDF")}</option>
                  {templates.map((tpl) => (
                    <option key={tpl.id} value={tpl.id}>
                      {tpl.name}
                    </option>
                  ))}
                </select>
                <select
                  className="lang-select"
                  value={newProjectId}
                  onChange={(e) => setNewProjectId(e.target.value)}
                  aria-label={tr("ProjectPass projekt hozzárendelés", "Assign ProjectPass project")}
                >
                  <option value="">{tr("Nincs ProjectPass link", "No ProjectPass link")}</option>
                  {projects.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </div>
              <div className="signpass-inline-row">
                <select
                  className="lang-select"
                  value={newProviderId}
                  onChange={(e) => setNewProviderId(e.target.value)}
                  aria-label={tr("Szolgáltató kiválasztása", "Select signing provider")}
                >
                  {providers.map((p) => (
                    <option key={p.id} value={p.id} disabled={!p.enabled}>
                      {p.display_name} {!p.enabled ? `(${tr("Inaktív", "Disabled")})` : ""}
                    </option>
                  ))}
                </select>
                <select
                  className="lang-select"
                  value={newLevel}
                  onChange={(e) => setNewLevel(e.target.value as SignPassLevel)}
                  aria-label={tr("Joghatási szint", "Signature legal level")}
                >
                  <option value="ses">{tr("Egyszerű (SES)", "Simple (SES)")}</option>
                  <option value="ades">{tr("Fokozott + Időbélyeg (AdES)", "Advanced + TSA (AdES)")}</option>
                  <option value="ades_qc">{tr("Fokozott + Minősített Tanúsítvány (AdES-QC)", "AdES-QC")}</option>
                  <option value="qes">{tr("Minősített aláírás (QES)", "Qualified (QES)")}</option>
                  <option value="qseal">{tr("Minősített céges bélyegző (QSeal)", "Org Seal (QSeal)")}</option>
                </select>
                <select
                  className="lang-select"
                  value={newDocMdp}
                  onChange={(e) => setNewDocMdp(e.target.value as SignPassDocMdpMode)}
                  aria-label={tr("Dokumentum lezárási mód", "DocMDP locking mode")}
                >
                  <option value="lock_on_final">{tr("Lánc végén lezárja (DocMDP)", "Lock on Final")}</option>
                  <option value="lock_strict">{tr("Azonnali teljes lezárás (P=1)", "Strict Lock (P=1)")}</option>
                  <option value="unlocked">{tr("Nyitott marad (Nem zárja le)", "Unlocked")}</option>
                </select>
              </div>
              {currentLevelMeta && (
                <div className="signpass-legal-banner">
                  <ShieldCheck size={14} />
                  <span>
                    <strong>{tr(currentLevelMeta.badge_hu, currentLevelMeta.badge_en)}:</strong>{" "}
                    {tr(currentLevelMeta.tooltip_hu, currentLevelMeta.tooltip_en)}
                  </span>
                </div>
              )}
              <button
                type="button"
                className="btn-primary"
                onClick={handleCreateEnvelope}
                disabled={busy || !newTitle.trim()}
              >
                <Plus size={14} /> {tr("Boríték létrehozása", "Create Envelope")}
              </button>
            </div>

            <div className="signpass-section-head" style={{ marginTop: 12 }}>
              <h3>{tr("Folyamatban lévő és lezárt iratok", "Active & Completed Envelopes")}</h3>
            </div>
            <div className="signpass-list">
              {filteredEnvelopes.length === 0 ? (
                <div className="muted-sm">{tr("Még nincs boríték. Hozz létre egyet fentebb!", "No envelopes yet. Create one above!")}</div>
              ) : (
                filteredEnvelopes.map((env) => {
                  const st = formatStatusLabel(env.status, tr);
                  return (
                    <button
                      key={env.id}
                      type="button"
                      className={`signpass-env-row ${selectedEnv?.id === env.id ? "active" : ""}`}
                      onClick={() => setSelectedId(env.id)}
                    >
                      <div className="signpass-env-row-top">
                        <strong>{env.title}</strong>
                        <span className={`signpass-status-pill tone-${st.tone}`}>{st.label}</span>
                      </div>
                      <div className="muted-sm signpass-env-meta">
                        <span>{env.provider_kind}</span>
                        <span>· {env.requested_level.toUpperCase()}</span>
                        <span>
                          · {env.signers.filter((s) => s.status === "signed").length}/{env.signers.length} {tr("aláíró", "signers")}
                        </span>
                      </div>
                    </button>
                  );
                })
              )}
            </div>
          </div>

          <div className="sp-surface-card">
            {!selectedEnv ? (
              <div className="muted-sm">{tr("Válassz ki egy borítékot a részletekhez.", "Select an envelope to view details.")}</div>
            ) : (
              <div className="signpass-detail-stack">
                <div className="signpass-detail-header">
                  <div>
                    <h3>{selectedEnv.title}</h3>
                    <div className="muted-sm">
                      {tr("Azonosító:", "ID:")} <code>{selectedEnv.id}</code> · {tr("Mód:", "Closing:")} <strong>{selectedEnv.doc_mdp_mode}</strong>
                    </div>
                  </div>
                  <div className="signpass-action-cluster">
                    <label className="btn-secondary signpass-upload-label">
                      <Upload size={14} /> {tr("PDF feltöltés", "Upload PDF")}
                      <input
                        type="file"
                        accept="application/pdf,.pdf"
                        style={{ display: "none" }}
                        onChange={(e) => void handlePdfFileInput(e.target.files?.[0])}
                      />
                    </label>
                    <button type="button" className="btn-secondary" onClick={() => setActiveTab("editor")}>
                      <PenTool size={14} /> {tr("Szerkesztő", "Editor")}
                    </button>
                    <button
                      type="button"
                      className="btn-primary"
                      onClick={() => void handleSignLocal(selectedEnv)}
                      disabled={busy || selectedEnv.status === "completed" || selectedEnv.status === "voided"}
                    >
                      <Award size={14} /> {tr("Helyi aláírás (0 Ft Digital ID)", "Sign Locally (0 Ft Digital ID)")}
                    </button>
                    <button
                      type="button"
                      className="btn-secondary"
                      onClick={() => void handleSendEnvelope(selectedEnv)}
                      disabled={busy || dapConflict || selectedEnv.signers.length === 0}
                    >
                      <Send size={14} /> {tr("Küldés", "Send")}
                    </button>
                  </div>
                </div>

                {/* Dáptv. B2C Guardrail Hard Block Banner (Rule from legal review Ch. 4.2) */}
                {dapConflict && (
                  <div className="signpass-danger-banner" role="alert">
                    <ShieldAlert size={18} />
                    <div>
                      <strong>{tr("A DÁP eAláírás céges és vállalkozói aláírásra nem használható", "DÁP e-Signature cannot be used for corporate/business signing")}</strong>
                      <p className="muted-sm">
                        {tr(
                          "A Digitális Állampolgárság Program (DÁP) eAláírása a Dáptv. alapján kizárólag magánszemélyként, magáncélú jognyilatkozatokhoz használható. Cégképviseleti vagy egyéni vállalkozói minőségben válassz üzleti bizalmi szolgáltatót (Netlock, Microsec e-Szignó vagy FlintSign) — a másik fél ettől függetlenül aláírhat magánszemélyként DÁP-pal.",
                          "Under the Hungarian Dáptv., DÁP e-Signature is strictly limited to private personal acts. For corporate signing, switch to a business QTSP (Netlock, Microsec, or FlintSign)."
                        )}
                      </p>
                      <button
                        type="button"
                        className="btn-secondary"
                        onClick={async () => {
                          await api.signpassUpdateEnvelope(selectedEnv.id, {
                            provider_id: "prov_netlock",
                            provider_kind: "netlock",
                          });
                          await loadAll();
                        }}
                      >
                        {tr("Üzleti QTSP választása (Netlock)", "Switch to Business QTSP (Netlock)")}
                      </button>
                    </div>
                  </div>
                )}

                {/* Shadow Attack Sanitizer Summary */}
                {selectedEnv.sanitize_report && (
                  <div className={`signpass-legal-banner ${selectedEnv.sanitize_report.is_clean ? "" : "is-warn"}`}>
                    <ShieldCheck size={14} />
                    <span>
                      {selectedEnv.sanitize_report.is_clean
                        ? trf(
                            "Shadow Attack védelem: Tiszta PDF ({0} revízió, SHA-256: {1}…)",
                            "Shadow Attack check: Clean PDF ({0} revision(s), SHA-256: {1}…)",
                            [selectedEnv.sanitize_report.revision_count, selectedEnv.sanitize_report.post_sha256.slice(0, 12)]
                          )
                        : trf(
                            "Shadow Attack figyelmeztetés: eltávolítva [{0}], kockázatok: {1}",
                            "Shadow Attack notice: stripped [{0}], risks: {1}",
                            [
                              selectedEnv.sanitize_report.stripped_tokens.join(", ") || "-",
                              selectedEnv.sanitize_report.shadow_risks.join(" | "),
                            ]
                          )}
                    </span>
                  </div>
                )}

                {/* Cross-module quick links: ProjectPass, FilePass, ContactsPass, PdfCraft */}
                <div className="signpass-action-cluster">
                  {selectedEnv.project_id && onOpenProjectTask && (
                    <button
                      type="button"
                      className="btn-xs"
                      onClick={() => onOpenProjectTask(selectedEnv.project_id, selectedEnv.project_task_id)}
                    >
                      <FolderKanban size={12} /> {tr("Megnyitás ProjectPass Kanbanban", "Open in ProjectPass Kanban")}
                    </button>
                  )}
                  {(selectedEnv.local_signed_pdf_path || selectedEnv.local_pdf_path) && onOpenUriInFilePass && (
                    <button
                      type="button"
                      className="btn-xs"
                      onClick={() => {
                        const target = selectedEnv.local_signed_pdf_path || selectedEnv.local_pdf_path;
                        const folder = target.replace(/[\\/][^\\/]+$/, "");
                        onOpenUriInFilePass(`local://${folder}`);
                      }}
                    >
                      <FolderOpen size={12} /> {tr("Mappa megnyitása FilePass-ban", "Open Folder in FilePass")}
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn-xs"
                    onClick={async () => {
                      try {
                        const r = await api.signpassCraftOpenPdf(selectedEnv.id);
                        onNotify?.(r.message);
                      } catch (e) {
                        onNotify?.(String(e), true);
                      }
                    }}
                  >
                    <ExternalLink size={12} /> {tr("Megnyitás PdfCraft / Olvasóban", "Open in PdfCraft / Reader")}
                  </button>
                  {selectedEnv.status !== "voided" && selectedEnv.status !== "completed" && (
                    <button
                      type="button"
                      className="btn-xs"
                      onClick={async () => {
                        await api.signpassEnvelopeAction(selectedEnv.id, "void");
                        await loadAll();
                      }}
                    >
                      {tr("Visszavonás", "Void")}
                    </button>
                  )}
                </div>

                {/* Signers & ContactsPass 1-click import */}
                <div className="signpass-subsection">
                  <div className="signpass-section-head">
                    <h4>{tr("Aláírók & Szereplők", "Signers & Roles")}</h4>
                    {onOpenContactsPass && (
                      <button type="button" className="btn-xs" onClick={onOpenContactsPass}>
                        <Users size={12} /> ContactsPass CRM
                      </button>
                    )}
                  </div>
                  <div className="signpass-signer-list">
                    {selectedEnv.signers.map((s) => (
                      <div key={s.id} className="signpass-signer-row">
                        <span
                          className="signpass-role-dot"
                          style={{ background: ROLE_COLORS[s.role] || "#2563eb" }}
                        />
                        <div style={{ flex: 1, minWidth: 0 }}>
                          <strong>{s.name}</strong>{" "}
                          <span className="muted-sm">({s.email})</span>
                          <div className="muted-sm">
                            {s.role} · {s.legal_capacity === "company" ? tr("Céges/EV", "Company") : tr("Magánszemély", "Personal")}
                            {s.company_name ? ` · ${s.company_name}` : ""}
                            {s.signing_mode === "joint" ? ` · ${tr("EGYÜTTES aláírás", "JOINT signing")}` : ""}
                          </div>
                        </div>
                        <span className={`signpass-status-pill tone-${s.status === "signed" ? "ok" : "muted"}`}>
                          {s.status === "signed" ? tr("Aláírva", "Signed") : tr("Várakozik", "Pending")}
                        </span>
                      </div>
                    ))}
                  </div>

                  {/* Add custom signer */}
                  <div className="signpass-inline-row" style={{ marginTop: 8 }}>
                    <input
                      type="text"
                      className="text-input"
                      value={signerName}
                      onChange={(e) => setSignerName(e.target.value)}
                      placeholder={tr("Név", "Name")}
                      aria-label={tr("Aláíró neve", "Signer name")}
                    />
                    <input
                      type="email"
                      className="text-input"
                      value={signerEmail}
                      onChange={(e) => setSignerEmail(e.target.value)}
                      placeholder={tr("E-mail", "Email")}
                      aria-label={tr("Aláíró e-mail címe", "Signer email")}
                    />
                    <select
                      className="lang-select"
                      value={signerRole}
                      onChange={(e) => setSignerRole(e.target.value as SignPassRole)}
                      aria-label={tr("Szerep", "Role")}
                    >
                      <option value="signer">{tr("Aláíró", "Signer")}</option>
                      <option value="approver">{tr("Jóváhagyó", "Approver")}</option>
                      <option value="witness">{tr("Tanú", "Witness")}</option>
                      <option value="preparer">{tr("Előkészítő", "Preparer")}</option>
                      <option value="observer">{tr("Megfigyelő", "Observer")}</option>
                    </select>
                    <select
                      className="lang-select"
                      value={signerCapacity}
                      onChange={(e) => setSignerCapacity(e.target.value as SignPassLegalCapacity)}
                      aria-label={tr("Jogállás", "Capacity")}
                    >
                      <option value="personal">{tr("Magánszemély", "Personal")}</option>
                      <option value="company">{tr("Céges / EV", "Company / Business")}</option>
                    </select>
                    <button type="button" className="btn-secondary" onClick={() => void handleAddSigner()}>
                      + {tr("Hozzáad", "Add")}
                    </button>
                  </div>

                  {/* ContactsPass 1-click CRM signatory & contact chips */}
                  {(companies.length > 0 || contacts.length > 0) && (
                    <div className="signpass-crm-quick-pick">
                      <span className="muted-sm">{tr("1-kattintásos ContactsPass behúzás:", "1-click ContactsPass import:")}</span>
                      <div className="signpass-chip-row">
                        {companies.slice(0, 4).flatMap((comp) =>
                          (comp.authorized_signatories?.length ?? 0) > 0
                            ? (comp.authorized_signatories || []).map((sig, idx) => (
                                <button
                                  key={`${comp.id}-${idx}`}
                                  type="button"
                                  className="btn-xs"
                                  onClick={() => void handleAddCompanySignatory(comp, idx)}
                                >
                                  + {sig.name} ({comp.name})
                                </button>
                              ))
                            : [
                                <button
                                  key={comp.id}
                                  type="button"
                                  className="btn-xs"
                                  onClick={() =>
                                    void api
                                      .signpassUpdateEnvelope(selectedEnv.id, {
                                        signers: [
                                          ...selectedEnv.signers,
                                          {
                                            id: `sgn_${Date.now()}`,
                                            name: comp.name,
                                            email: comp.billing_email || comp.email || "iroda@ceg.hu",
                                            phone: comp.phone || "",
                                            role: "signer",
                                            legal_capacity: "company",
                                            signing_order: selectedEnv.signers.length + 1,
                                            company_id: comp.id,
                                            company_name: comp.name,
                                            contact_id: "",
                                            skillpass_sub: "",
                                            signing_mode: "sole",
                                            status: "pending",
                                            token_hash_sha256: "",
                                          },
                                        ],
                                      })
                                      .then(loadAll)
                                  }
                                >
                                  + {comp.name}
                                </button>,
                              ]
                        )}
                        {contacts.slice(0, 4).map((c) => (
                          <button
                            key={c.id}
                            type="button"
                            className="btn-xs"
                            onClick={() => void handleAddContactSigner(c)}
                          >
                            + {c.name}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                </div>

                {/* Local BLAKE3 Audit Trail */}
                <div className="signpass-subsection">
                  <h4>{tr("BLAKE3 Ellenőrző Napló (Audit Chain)", "BLAKE3 Audit Chain")}</h4>
                  <div className="signpass-audit-mini">
                    {auditChain
                      .filter((a) => a.envelope_id === selectedEnv.id)
                      .slice(-5)
                      .map((a) => (
                        <div key={a.id} className="muted-sm">
                          <strong>{a.action}</strong> · {a.actor} · <code>{a.entry_hash.slice(0, 12)}</code>
                        </div>
                      ))}
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 2: VISUAL PDF EDITOR (pdfjs-dist + perfect-freehand + pdf-lib) */}
      {activeTab === "editor" && (
        <div className="signpass-editor-grid">
          <div className="sp-surface-card signpass-editor-tools">
            <h4>{tr("Mezők & Szereplők", "Fields & Roles")}</h4>
            <label className="muted-sm">{tr("Kijelölt aláíró:", "Target signer:")}</label>
            <select
              className="lang-select"
              value={activeToolSignerId}
              onChange={(e) => setActiveToolSignerId(e.target.value)}
              aria-label={tr("Aktív szereplő a mezőkhöz", "Active role for fields")}
            >
              {(selectedEnv?.signers || []).map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name} ({s.role})
                </option>
              ))}
              {(!selectedEnv || selectedEnv.signers.length === 0) && (
                <option value="sgn_1">{tr("Alapértelmezett aláíró", "Default Signer")}</option>
              )}
            </select>
            <div className="signpass-palette-grid">
              {FIELD_TYPES.map((ft) => (
                <button
                  key={ft.id}
                  type="button"
                  className={`btn-xs signpass-palette-btn ${activeToolFieldType === ft.id ? "active" : ""}`}
                  onClick={() => setActiveToolFieldType(ft.id)}
                >
                  {tr(ft.hu, ft.en)}
                </button>
              ))}
            </div>
            <p className="muted-sm">
              {tr(
                "Kattints a PDF oldalra a kijelölt mező elhelyezéséhez (normalizált 0..1 koordináták).",
                "Click anywhere on the PDF page to place the selected field (normalized 0..1 geometry)."
              )}
            </p>
            <button type="button" className="btn-secondary" onClick={() => setSigPadOpen((v) => !v)}>
              <PenTool size={14} /> {tr("Kézírásos aláírás rajzolása", "Draw Handwritten Signature")}
            </button>
            <label className="btn-secondary signpass-upload-label">
              <Sparkles size={14} /> {tr("VectorCraft / PhotoCraft import", "Import VectorCraft / PhotoCraft")}
              <input
                type="file"
                accept=".svg,.png,.jpg,.jpeg,.webp"
                style={{ display: "none" }}
                onChange={(e) => void handleImportCraftSvgOrPng(e.target.files?.[0])}
              />
            </label>
            <button type="button" className="btn-primary" onClick={() => void handleExportPdfLibVisualPreview()}>
              <FileCheck2 size={14} /> {tr("PDF előnézet mentése (pdf-lib)", "Export Visual Preview (pdf-lib)")}
            </button>

            {stamps.length > 0 && (
              <div className="signpass-stamps-box">
                <div className="muted-sm">{tr("Mentett aláírások & pecsétek:", "Saved stamps:")}</div>
                {stamps.map((st) => (
                  <div key={st.id} className="signpass-stamp-row">
                    <span>{st.label}</span>
                    <button
                      type="button"
                      className="btn-xs"
                      onClick={async () => {
                        await api.signpassDeleteStamp(st.id);
                        await loadAll();
                      }}
                    >
                      <Trash2 size={12} />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="sp-surface-card signpass-editor-canvas-card">
            <div className="signpass-section-head">
              <div>
                <strong>{selectedEnv?.title || tr("Nincs kiválasztott PDF", "No PDF selected")}</strong>
              </div>
              <div className="signpass-action-cluster">
                <button
                  type="button"
                  className="btn-xs"
                  disabled={pdfPageIdx <= 0}
                  onClick={() => setPdfPageIdx((p) => Math.max(0, p - 1))}
                >
                  ←
                </button>
                <span className="muted-sm">
                  {pdfPageIdx + 1} / {pdfPageCount}
                </span>
                <button
                  type="button"
                  className="btn-xs"
                  disabled={pdfPageIdx + 1 >= pdfPageCount}
                  onClick={() => setPdfPageIdx((p) => p + 1)}
                >
                  →
                </button>
              </div>
            </div>
            {pdfRenderErr && <div className="muted-sm">{pdfRenderErr}</div>}
            <div className="signpass-pdf-stage">
              <canvas ref={canvasRef} className="signpass-pdf-canvas" />
              <div
                ref={overlayRef}
                className="signpass-pdf-overlay"
                onClick={(e) => void handlePlaceFieldOnCanvas(e)}
                role="button"
                tabIndex={0}
                aria-label={tr("PDF aláírási mező réteg", "PDF signature field overlay")}
              >
                {(selectedEnv?.fields || [])
                  .filter((f) => f.page_index === pdfPageIdx)
                  .map((f) => {
                    const signer = selectedEnv?.signers.find((s) => s.id === f.signer_id);
                    const color = ROLE_COLORS[signer?.role || "signer"] || "#2563eb";
                    return (
                      <div
                        key={f.id}
                        className={`signpass-placed-field ${selectedFieldId === f.id ? "selected" : ""}`}
                        style={{
                          left: `${f.x_norm * 100}%`,
                          top: `${f.y_norm * 100}%`,
                          width: `${f.w_norm * 100}%`,
                          height: `${f.h_norm * 100}%`,
                          borderColor: color,
                        }}
                        onClick={(ev) => {
                          ev.stopPropagation();
                          setSelectedFieldId(f.id);
                        }}
                      >
                        <span style={{ color }}>{f.label}</span>
                      </div>
                    );
                  })}
              </div>
            </div>
            {sigPadOpen && (
              <div className="sp-surface-card" style={{ marginTop: 12 }}>
                <div className="signpass-section-head">
                  <h4>{tr("Szabadkézi aláírás (perfect-freehand)", "Handwritten Pad (perfect-freehand)")}</h4>
                  <input
                    type="text"
                    className="text-input"
                    value={sigLabel}
                    onChange={(e) => setSigLabel(e.target.value)}
                    placeholder={tr("Aláírás neve…", "Signature label…")}
                    aria-label={tr("Aláírás neve", "Signature label")}
                    style={{ maxWidth: 180 }}
                  />
                </div>
                <svg
                  className="signpass-freehand-svg"
                  viewBox="0 0 360 120"
                  onPointerDown={(e) => {
                    const r = e.currentTarget.getBoundingClientRect();
                    const pt: [number, number, number] = [
                      ((e.clientX - r.left) / r.width) * 360,
                      ((e.clientY - r.top) / r.height) * 120,
                      e.pressure || 0.5,
                    ];
                    setSigPoints([pt]);
                  }}
                  onPointerMove={(e) => {
                    if (e.buttons !== 1) return;
                    const r = e.currentTarget.getBoundingClientRect();
                    const pt: [number, number, number] = [
                      ((e.clientX - r.left) / r.width) * 360,
                      ((e.clientY - r.top) / r.height) * 120,
                      e.pressure || 0.5,
                    ];
                    setSigPoints((prev) => [...prev, pt]);
                  }}
                  onPointerUp={() => {
                    if (sigPoints.length > 0) {
                      setSigStrokes((s) => [...s, sigPoints]);
                      setSigPoints([]);
                    }
                  }}
                >
                  {[...sigStrokes, ...(sigPoints.length ? [sigPoints] : [])].map((pts, i) => (
                    <path
                      key={i}
                      d={getSvgPathFromStroke(getStroke(pts, { size: 6, thinning: 0.5 }))}
                      fill="#0f172a"
                    />
                  ))}
                </svg>
                <div className="signpass-action-cluster">
                  <button
                    type="button"
                    className="btn-xs"
                    onClick={() => {
                      setSigPoints([]);
                      setSigStrokes([]);
                    }}
                  >
                    {tr("Törlés", "Clear")}
                  </button>
                  <button type="button" className="btn-primary" onClick={() => void handleSaveFreehandStamp()}>
                    {tr("Mentés pecsétként", "Save as Stamp")}
                  </button>
                </div>
              </div>
            )}
          </div>

          <div className="sp-surface-card signpass-editor-inspector">
            <h4>{tr("Mező & DocMDP Inspector", "Field & DocMDP Inspector")}</h4>
            {selectedEnv && selectedFieldId ? (
              (() => {
                const fld = selectedEnv.fields.find((f) => f.id === selectedFieldId);
                if (!fld) return <div className="muted-sm">{tr("Válassz mezőt.", "Select a field.")}</div>;
                return (
                  <div className="signpass-form-stack">
                    <label className="muted-sm">{tr("Címke", "Label")}</label>
                    <input
                      type="text"
                      className="text-input"
                      value={fld.label}
                      onChange={async (e) => {
                        const updated = selectedEnv.fields.map((x) =>
                          x.id === fld.id ? { ...x, label: e.target.value } : x
                        );
                        await api.signpassUpdateEnvelope(selectedEnv.id, { fields: updated });
                        await loadAll();
                      }}
                    />
                    <label className="muted-sm">{tr("Változó kulcs ({{var}})", "Variable key ({{var}})")}</label>
                    <input
                      type="text"
                      className="text-input"
                      value={fld.variable_key}
                      onChange={async (e) => {
                        const updated = selectedEnv.fields.map((x) =>
                          x.id === fld.id ? { ...x, variable_key: e.target.value } : x
                        );
                        await api.signpassUpdateEnvelope(selectedEnv.id, { fields: updated });
                        await loadAll();
                      }}
                    />
                    <label className="signpass-check-row">
                      <input
                        type="checkbox"
                        checked={fld.locked_by_sign}
                        onChange={async (e) => {
                          const updated = selectedEnv.fields.map((x) =>
                            x.id === fld.id ? { ...x, locked_by_sign: e.target.checked } : x
                          );
                          await api.signpassUpdateEnvelope(selectedEnv.id, { fields: updated });
                          await loadAll();
                        }}
                      />
                      <span><Lock size={12} /> {tr("FieldLock aláíráskor", "FieldLock on sign")}</span>
                    </label>
                    <button
                      type="button"
                      className="btn-secondary"
                      onClick={async () => {
                        const updated = selectedEnv.fields.filter((x) => x.id !== fld.id);
                        setSelectedFieldId("");
                        await api.signpassUpdateEnvelope(selectedEnv.id, { fields: updated });
                        await loadAll();
                      }}
                    >
                      <Trash2 size={14} /> {tr("Mező törlése", "Delete Field")}
                    </button>
                  </div>
                );
              })()
            ) : (
              <div className="muted-sm">
                {tr(
                  "Kattints egy elhelyezett mezőre a PDF-en a tulajdonságok szerkesztéséhez.",
                  "Click a placed field on the PDF to edit its properties."
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 3: TEMPLATES & BULK SEND */}
      {activeTab === "templates" && (
        <div className="signpass-split-grid">
          <div className="sp-surface-card">
            <h3>{tr("Dinamikus változós sablonok (eszerzodes.hu szint)", "Dynamic Variable Templates")}</h3>
            <div className="signpass-form-stack">
              <input
                type="text"
                className="text-input"
                value={tplName}
                onChange={(e) => setTplName(e.target.value)}
                placeholder={tr("Új sablon neve…", "New template name…")}
                aria-label={tr("Sablon neve", "Template name")}
              />
              <textarea
                className="text-input"
                rows={4}
                value={tplBody}
                onChange={(e) => setTplBody(e.target.value)}
                placeholder={tr("Sablon szöveg {{ceg_nev}} és {{alairo_nev}} változókkal…", "Template text with {{company}} and {{signer_name}} tokens…")}
                aria-label={tr("Sablon törzse", "Template body")}
              />
              <div className="muted-sm">
                {trf("Észlelt változók: {0}", "Detected variables: {0}", [
                  extractTemplateVariables(tplBody).join(", ") || "-",
                ])}
              </div>
              <button
                type="button"
                className="btn-primary"
                onClick={async () => {
                  if (!tplName.trim()) return;
                  await api.signpassUpsertTemplate({
                    name: tplName.trim(),
                    body_markdown: tplBody,
                    variables: extractTemplateVariables(tplBody),
                  });
                  setTplName("");
                  setTplBody("");
                  await loadAll();
                }}
              >
                <Plus size={14} /> {tr("Sablon mentése", "Save Template")}
              </button>
            </div>
            <div className="signpass-list" style={{ marginTop: 12 }}>
              {templates.map((tpl) => (
                <div key={tpl.id} className="signpass-signer-row">
                  <div style={{ flex: 1 }}>
                    <strong>{tpl.name}</strong>
                    <div className="muted-sm">{tpl.description}</div>
                    <div className="muted-sm">
                      <code>{interpolateSignTemplate(tpl.body_markdown.slice(0, 72), { ceg_nev: "SuperSkiller ZRt." })}…</code>
                    </div>
                  </div>
                  <button
                    type="button"
                    className="btn-xs"
                    onClick={() => {
                      setBulkTplId(tpl.id);
                      setNewTemplateId(tpl.id);
                      setNewTitle(tpl.name);
                      setActiveTab("envelopes");
                    }}
                  >
                    {tr("Használat", "Use")}
                  </button>
                </div>
              ))}
            </div>
          </div>

          <div className="sp-surface-card">
            <h3>{tr("Tömeges küldés (CSV / Excel paszta)", "Bulk Send (CSV / Excel Paste)")}</h3>
            <select
              className="lang-select"
              value={bulkTplId}
              onChange={(e) => setBulkTplId(e.target.value)}
              aria-label={tr("Tömeges küldés sablon", "Bulk send template")}
            >
              {templates.map((tpl) => (
                <option key={tpl.id} value={tpl.id}>
                  {tpl.name}
                </option>
              ))}
            </select>
            <textarea
              className="text-input"
              rows={6}
              value={bulkCsvText}
              onChange={(e) => setBulkCsvText(e.target.value)}
              aria-label={tr("Tömeges címzett CSV", "Bulk recipient CSV")}
            />
            <div className="muted-sm">
              {trf("Észlelt sorok száma: {0}", "Parsed recipients: {0}", [
                parseBulkSignersCsv(bulkCsvText).length,
              ])}
            </div>
            <button
              type="button"
              className="btn-primary"
              disabled={busy || !bulkTplId}
              onClick={async () => {
                const rows = parseBulkSignersCsv(bulkCsvText);
                if (rows.length === 0) return;
                setBusy(true);
                try {
                  const res = await api.signpassBulkSend({ template_id: bulkTplId, rows });
                  onNotify?.(
                    trf("{0} személyre szabott boríték legenerálva.", "Generated {0} personalized envelopes.", [
                      res.created_count,
                    ])
                  );
                  await loadAll();
                } catch (e) {
                  onNotify?.(String(e), true);
                } finally {
                  setBusy(false);
                }
              }}
            >
              <Send size={14} /> {tr("Tömeges borítékok generálása", "Generate Bulk Envelopes")}
            </button>
          </div>
        </div>
      )}

      {/* TAB 4: PREPARED-FOR-ME */}
      {activeTab === "review" && (
        <div className="sp-surface-card">
          <h3>{tr("Prepared-for-Me — 1-Kattintásos Vezetői Áttekintés", "Prepared-for-Me — 1-Click Review")}</h3>
          {!selectedEnv ? (
            <div className="muted-sm">{tr("Válassz ki egy borítékot az első fülön.", "Select an envelope in the first tab.")}</div>
          ) : (
            <div className="signpass-form-stack">
              <div className="muted-sm">
                {trf("Kijelölt dokumentum: {0} ({1})", "Selected document: {0} ({1})", [
                  selectedEnv.title,
                  selectedEnv.status,
                ])}
              </div>
              <textarea
                className="text-input"
                rows={3}
                value={reviewPointsText}
                onChange={(e) => setReviewPointsText(e.target.value)}
                placeholder={tr("3 pontos vezetői összefoglaló (soronként 1 pont)…", "3-point executive summary (1 per line)…")}
                aria-label={tr("Vezetői összefoglaló pontok", "Executive summary points")}
              />
              <input
                type="text"
                className="text-input"
                value={reviewRiskText}
                onChange={(e) => setReviewRiskText(e.target.value)}
                placeholder={tr("Kockázati jelzések / kötbér figyelmeztetés…", "Risk flags / penalty alerts…")}
                aria-label={tr("Kockázati jelzések", "Risk flags")}
              />
              <label className="signpass-check-row">
                <input
                  type="checkbox"
                  checked={reviewAnonimChecked}
                  onChange={(e) => setReviewAnonimChecked(e.target.checked)}
                />
                <span>{tr("AnonimPass PII & üzleti titok ellenőrzés elvégezve AI előtt", "AnonimPass PII check verified")}</span>
              </label>
              <div className="signpass-action-cluster">
                <button
                  type="button"
                  className="btn-secondary"
                  disabled={busy}
                  onClick={async () => {
                    await api.signpassPrepareReview(selectedEnv.id, {
                      summary_points: reviewPointsText.split("\n").filter(Boolean),
                      risk_flags: reviewRiskText.split(";").filter(Boolean),
                      anonim_checked: reviewAnonimChecked,
                    });
                    onNotify?.(tr("Áttekintésre előkészítve.", "Marked Prepared for Review."));
                    await loadAll();
                  }}
                >
                  <CheckCircle2 size={14} /> {tr("Előkészítve státuszra állítás", "Mark Ready for Review")}
                </button>
                <button
                  type="button"
                  className="btn-primary"
                  disabled={busy}
                  onClick={() => void handleSignLocal(selectedEnv)}
                >
                  <Award size={14} /> {tr("Jóváhagyom és Aláírom helyben", "Approve & Sign Locally")}
                </button>
              </div>
              {selectedEnv.review_summary && (
                <div className="signpass-legal-banner">
                  <Sparkles size={14} />
                  <div>
                    <strong>{tr("Mentett Prepared-for-Me összefoglaló:", "Saved Prepared-for-Me summary:")}</strong>
                    <ul>
                      {selectedEnv.review_summary.summary_points.map((pt, i) => (
                        <li key={i}>{pt}</li>
                      ))}
                    </ul>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* TAB 5: 0 FT SKILLPASS DIGITAL ID, OS STORE, PKCS#11, CRAFT & VERIFY */}
      {activeTab === "digital_id" && (
        <div className="signpass-split-grid">
          <div className="sp-surface-card">
            <h3>{tr("SkillPass Digital ID (0 Ft — Beépített helyi tanúsítvány)", "SkillPass Digital ID (Free — Built-in Local Certificate)")}</h3>
            {/* Audited legal explanation from SIGNPASS_LEGAL_AND_DPA_PACKAGE.md Ch. 4.1 */}
            <div className="signpass-legal-banner">
              <KeyRound size={16} />
              <span>
                {tr(
                  "Ingyenes, azonnal használható helyi kriptográfiai aláírás (ECDSA/RSA), amely a készüléked biztonságos kulcstárában tárolt saját kulccsal hitelesíti a PDF-et és módosítás-érzékelést biztosít. Az így készült aláírás az egyszerű/fokozott biztonságú (SES/AdES) körben, szabad bizonyításként használható, de nem helyettesíti az államilag elismert minősített szolgáltató (Netlock, Microsec, FlintSign, DÁP) által kiadott AdES-QC vagy QES tanúsítványt (Pp. 325. § (1) f)). A „zöld pipa” külső PDF-olvasókban (pl. Adobe Acrobat) alapértelmezésben csak az AATL/EUTL megbízhatósági listán szereplő QTSP-k esetén jelenik meg automatikusan.",
                  "Free, instant local cryptographic PDF signing (ECDSA/RSA) backed by your device keychain to ensure document integrity and tamper detection. Signatures created with a local self-issued certificate qualify as SES/AdES evidence, and do not replace a qualified AdES-QC or QES certificate issued by an accredited EU Trust Service Provider (e.g. Netlock, Microsec, FlintSign, DÁP) for full statutory probative force. An automatic green checkmark in external PDF viewers (such as Adobe Acrobat) only appears automatically for AATL/EUTL-listed Trust Service Providers."
                )}
              </span>
            </div>

            <div className="signpass-form-stack">
              <div className="signpass-inline-row">
                <input
                  type="text"
                  className="text-input"
                  value={certCn}
                  onChange={(e) => setCertCn(e.target.value)}
                  placeholder={tr("Aláíró teljes neve (CN)…", "Signer full name (CN)…")}
                  aria-label={tr("Tanúsítvány tulajdonos neve", "Certificate common name")}
                />
                <input
                  type="text"
                  className="text-input"
                  value={certOrg}
                  onChange={(e) => setCertOrg(e.target.value)}
                  placeholder={tr("Cég / Szervezet (opcionális)", "Company / Org (optional)")}
                  aria-label={tr("Szervezet", "Organization")}
                />
              </div>
              <div className="signpass-inline-row">
                <input
                  type="email"
                  className="text-input"
                  value={certEmail}
                  onChange={(e) => setCertEmail(e.target.value)}
                  placeholder={tr("E-mail cím", "Email address")}
                  aria-label={tr("Tanúsítvány e-mail", "Certificate email")}
                />
                <input
                  type="text"
                  className="text-input"
                  value={certLabel}
                  onChange={(e) => setCertLabel(e.target.value)}
                  placeholder={tr("Becenév (opcionális)", "Label (optional)")}
                  aria-label={tr("Tanúsítvány neve", "Certificate label")}
                />
              </div>
              <label className="signpass-check-row">
                <input
                  type="checkbox"
                  checked={certInstallOs}
                  onChange={(e) => setCertInstallOs(e.target.checked)}
                />
                <span>{tr("Telepítés az OS kulcskarikára (macOS Keychain / Windows Store)", "Also install in OS Keystore (macOS Keychain / Windows Store)")}</span>
              </label>
              <button type="button" className="btn-primary" onClick={() => void handleGenerateDigitalId()} disabled={busy}>
                <KeyRound size={14} /> {tr("1-Kattintásos 0 Ft Digital ID létrehozása (PQ Vault)", "Generate Free Digital ID (PQ Vault)")}
              </button>
            </div>

            <div className="signpass-list" style={{ marginTop: 12 }}>
              {certs.map((c) => (
                <div key={c.id} className="signpass-signer-row">
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <strong>{c.label}</strong> ({c.algorithm})
                    <div className="muted-sm">
                      {c.common_name} · {tr("SHA-256:", "SHA-256:")} <code>{c.sha256_fingerprint.slice(0, 16)}…</code> · {c.storage_mode}
                    </div>
                  </div>
                  {!c.installed_in_os_store && (
                    <button
                      type="button"
                      className="btn-xs"
                      onClick={async () => {
                        const res = await api.signpassInstallCertOs(c.id);
                        onNotify?.(res.message);
                        await loadAll();
                      }}
                    >
                      {tr("OS tárba", "Add to OS Store")}
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn-xs"
                    onClick={async () => {
                      await api.signpassDeleteCert(c.id);
                      await loadAll();
                    }}
                  >
                    <Trash2 size={12} />
                  </button>
                </div>
              ))}
            </div>

            <h4 style={{ marginTop: 14 }}>{tr("OS Keychain / CNG & Hardver Tokenek (e-Személyi PKCS#11)", "OS Store & Hardware Tokens (PKCS#11)")}</h4>
            <div className="signpass-list">
              {(data?.os_certificates || []).map((oc, i) => (
                <div key={i} className="muted-sm">
                  • <strong>{oc.os_name}:</strong> {oc.subject} ({oc.store_name})
                </div>
              ))}
              {(data?.pkcs11_slots || [])
                .filter((s) => s.available)
                .map((slot, i) => (
                  <div key={i} className="muted-sm">
                    • <strong>{slot.label}:</strong> <code>{slot.module_path}</code>
                  </div>
                ))}
              {(data?.craft_ecosystem.apps || [])
                .filter((a) => a.installed)
                .map((app) => (
                  <div key={app.id} className="muted-sm">
                    • <strong>{app.name}:</strong> {app.signpass_role}
                  </div>
                ))}
            </div>
          </div>

          <div className="sp-surface-card">
            <h3>{tr("Offline PDF Aláírás-Ellenőrző (Verify)", "Offline PDF Signature Verifier")}</h3>
            <p className="muted-sm">
              {tr(
                "Ellenőrzi a ByteRange épségét, a CMS kriptográfiai aláírást, a DocMDP lezárást és a Shadow Attack kockázatokat külső szerver nélkül.",
                "Verifies ByteRange integrity, CMS cryptographic signatures, DocMDP locking, and Shadow Attack risks completely offline."
              )}
            </p>
            <div className="signpass-action-cluster">
              <label className="btn-primary signpass-upload-label">
                <FileCheck2 size={14} /> {tr("PDF kiválasztása ellenőrzéshez", "Choose PDF to Verify")}
                <input
                  type="file"
                  accept="application/pdf,.pdf"
                  style={{ display: "none" }}
                  onChange={(e) => void handleVerifyUpload(e.target.files?.[0])}
                />
              </label>
              {selectedEnv && (
                <button
                  type="button"
                  className="btn-secondary"
                  onClick={async () => {
                    const rep = await api.signpassVerify({ envelope_id: selectedEnv.id });
                    setVerifyReport(rep);
                  }}
                >
                  {tr("Kijelölt boríték ellenőrzése", "Verify Selected Envelope")}
                </button>
              )}
            </div>
            {verifyReport && (
              <div className="signpass-verify-card">
                <div className={`signpass-status-pill tone-${verifyReport.valid_all ? "ok" : "danger"}`}>
                  {verifyReport.valid_all
                    ? tr("ÉRVÉNYES KRIPTOGRÁFIAI ALÁÍRÁS", "VALID CRYPTOGRAPHIC SIGNATURE")
                    : tr("NINCS ÉRVÉNYES ALÁÍRÁS VAGY MÓDOSÍTOTT PDF", "NO VALID SIGNATURE OR MODIFIED PDF")}
                </div>
                <div className="muted-sm">
                  {tr("SHA-256:", "SHA-256:")} <code>{verifyReport.document_sha256.slice(0, 24)}…</code> · {tr("Utólagos bájtok:", "Post-sign bytes:")} {verifyReport.post_signature_bytes}
                </div>
                {verifyReport.signatures.map((s, idx) => (
                  <div key={idx} className="signpass-signer-row">
                    <div>
                      <strong>{s.signer_cn}</strong> ({s.field_name})
                      <div className="muted-sm">
                        {trf(
                          "Lenyomat: {0} · Aláírás: {1} · DocMDP P={2}",
                          "Digest: {0} · Sig: {1} · DocMDP P={2}",
                          [
                            s.digest_matches ? "OK" : "FAIL",
                            s.signature_valid ? "OK" : "FAIL",
                            s.doc_mdp_permission ?? "-",
                          ]
                        )}
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 6: PROVIDERS HUB & GDPR SETTINGS */}
      {activeTab === "providers" && (
        <div className="signpass-providers-layout">
          <div className="signpass-providers-grid">
            {providers.map((p) => {
              const isAdobe = p.kind === "adobe_sign";
              return (
                <div key={p.id} className={`sp-surface-card signpass-provider-card ${isAdobe ? "is-highlighted" : ""}`}>
                  <div className="signpass-section-head">
                    <div>
                      <strong>{p.display_name}</strong>
                      <div className="muted-sm">
                        {p.is_default ? tr("Alapértelmezett", "Default") : `#${p.priority_rank}`} ·{" "}
                        {p.has_secret ? tr("Titok PQ Vaultban ✓", "Secret in PQ Vault ✓") : tr("Nincs kulcs", "No key")}
                      </div>
                    </div>
                    <span className={`signpass-status-pill tone-${p.enabled ? "ok" : "muted"}`}>
                      {p.enabled ? tr("Aktív", "Enabled") : tr("Inaktív", "Disabled")}
                    </span>
                  </div>

                  {isAdobe && (
                    <div className="signpass-legal-banner is-warn">
                      <AlertTriangle size={16} />
                      <span>
                        <strong>{tr("GDPR 25(2) / Nem-EU anyavállalat:", "GDPR Art. 25(2) Opt-In:")}</strong>{" "}
                        {tr(
                          "Sandbox = Ingyenes teszt (‘Test’ vízjel) · Éles REST API v6 = Adobe Enterprise előfizetés szükséges · Ajánlott shard: eu1 / eu2.",
                          "Sandbox = Free test (‘Test’ watermark) · Production REST API v6 = Adobe Enterprise required · Recommended shard: eu1 / eu2."
                        )}
                      </span>
                    </div>
                  )}

                  <div className="signpass-action-cluster">
                    <button
                      type="button"
                      className="btn-secondary"
                      onClick={() => {
                        setEditProvider(p);
                        setProviderSecretInput("");
                      }}
                    >
                      {tr("Beállítás & Kulcsok", "Configure & Keys")}
                    </button>
                    <button
                      type="button"
                      className="btn-xs"
                      onClick={() => setOpenGuideId((cur) => (cur === p.id ? "" : p.id))}
                    >
                      {openGuideId === p.id ? <ChevronUp size={12} /> : <ChevronDown size={12} />}{" "}
                      {tr("Hogyan állítsd be?", "Setup Guide")}
                    </button>
                    {!p.is_default && p.enabled && (
                      <button
                        type="button"
                        className="btn-xs"
                        onClick={async () => {
                          await api.signpassUpsertProvider({
                            id: p.id,
                            kind: p.kind,
                            display_name: p.display_name,
                            enabled: true,
                            is_default: true,
                            priority_rank: 1,
                            base_url: p.base_url,
                            region_shard: p.region_shard,
                            environment: p.environment,
                            oauth_client_id: p.oauth_client_id,
                            database_name: p.database_name,
                            account_label: p.account_label,
                            tsa_url: p.tsa_url,
                            gdpr_external_opt_in: p.gdpr_external_opt_in,
                          });
                          await loadAll();
                        }}
                      >
                        {tr("Alapértelmezetté tétel", "Set Default")}
                      </button>
                    )}
                  </div>

                  {openGuideId === p.id && (
                    <div className="signpass-guide-box muted-sm">
                      {isAdobe && (
                        <>
                          <div>{tr("1. Adobe Developer Console (eu1/eu2) → CUSTOMER/PARTNER OAuth app", "1. Adobe Developer Console (eu1/eu2) → CUSTOMER/PARTNER OAuth app")}</div>
                          <div>{tr("2. Redirect URI:", "2. Redirect URI:")} <code>{"https://app.skillpass.space/api/v1/signpass/oauth/adobe_sign/callback"}</code></div>
                          <div>{tr("3. Jogosultságok (Scopes):", "3. Scopes:")} <code>{"agreement_read agreement_write agreement_send webhook_read webhook_write library_read"}</code></div>
                        </>
                      )}
                      {p.kind === "netlock" && (
                        <div>{tr("Regisztrálj a NETLOCK Sign felületén a 15 ingyenes QES kreditért, majd másold be az API kulcsot.", "Register at NETLOCK Sign for 15 free QES credits and paste your API key.")}</div>
                      )}
                      {p.kind === "microsec" && (
                        <div>{tr("Add meg a Microsec e-Szignó CSC v2 / REST végpontot + TSA URL-t, vagy használd USB tokennel.", "Enter Microsec e-Szignó CSC v2 / REST endpoint + TSA URL, or plug in your USB token.")}</div>
                      )}
                      {p.kind === "odoo_sign" && (
                        <div>{tr("Odoo Beállítások → API kulcs generálása + JSON-RPC szerver URL + Adatbázis + Automated Action webhook.", "Odoo Settings → Generate API key + JSON-RPC server URL + DB + webhook.")}</div>
                      )}
                      {p.kind === "skillpass_digital_id" && (
                        <div>{tr("Azonnal használható 0 Ft helyi RSA/ECDSA tanúsítvánnyal a PQ Vaultban.", "Ready immediately with 0 Ft local ECDSA certificate in PQ Vault.")}</div>
                      )}
                      {!isAdobe &&
                        p.kind !== "netlock" &&
                        p.kind !== "microsec" &&
                        p.kind !== "odoo_sign" &&
                        p.kind !== "skillpass_digital_id" && (
                          <div>{tr("Add meg a végpont URL-t és a PQ Vault API hitelesítő adatot a Beállítás gombbal.", "Configure endpoint URL and PQ Vault API credential via Configure.")}</div>
                        )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          {editProvider && (
            <div className="sp-surface-card" style={{ marginTop: 14 }}>
              <div className="signpass-section-head">
                <h4>{editProvider.display_name}</h4>
                <button type="button" className="btn-xs" onClick={() => setEditProvider(null)}>
                  ×
                </button>
              </div>
              <div className="signpass-form-stack">
                <input
                  type="text"
                  className="text-input"
                  value={editProvider.base_url}
                  onChange={(e) => setEditProvider({ ...editProvider, base_url: e.target.value })}
                  placeholder={tr("API Base URL (pl. https://api.eu1.adobesign.com/)", "API Base URL")}
                  aria-label={tr("Szolgáltató Base URL", "Provider base URL")}
                />
                <div className="signpass-inline-row">
                  <input
                    type="text"
                    className="text-input"
                    value={editProvider.region_shard}
                    onChange={(e) => setEditProvider({ ...editProvider, region_shard: e.target.value })}
                    placeholder={tr("Régió / shard (pl. eu1, eu2)", "Region shard (e.g. eu1, eu2)")}
                    aria-label={tr("Régió shard", "Region shard")}
                  />
                  <input
                    type="text"
                    className="text-input"
                    value={editProvider.oauth_client_id}
                    onChange={(e) => setEditProvider({ ...editProvider, oauth_client_id: e.target.value })}
                    placeholder={tr("OAuth Client ID / API User", "OAuth Client ID / API User")}
                    aria-label={tr("OAuth Client ID", "OAuth Client ID")}
                  />
                </div>
                {editProvider.kind === "odoo_sign" && (
                  <input
                    type="text"
                    className="text-input"
                    value={editProvider.database_name}
                    onChange={(e) => setEditProvider({ ...editProvider, database_name: e.target.value })}
                    placeholder={tr("Odoo Adatbázis neve", "Odoo Database name")}
                    aria-label={tr("Odoo adatbázis", "Odoo database")}
                  />
                )}
                <input
                  type="password"
                  className="text-input"
                  value={providerSecretInput}
                  onChange={(e) => setProviderSecretInput(e.target.value)}
                  placeholder={tr("Új API kulcs / OAuth Secret (PQ Vaultba titkosítva kerül)…", "New API Key / Client Secret (encrypted in PQ Vault)…")}
                  aria-label={tr("Titkosított API kulcs", "Encrypted API secret")}
                />
                {editProvider.kind === "adobe_sign" && (
                  <label className="signpass-check-row">
                    <input
                      type="checkbox"
                      checked={editProvider.gdpr_external_opt_in}
                      onChange={(e) =>
                        setEditProvider({ ...editProvider, gdpr_external_opt_in: e.target.checked })
                      }
                    />
                    <span>
                      {tr(
                        "Megértettem, hogy az Adobe Acrobat Sign külső szolgáltató használatával az aláírási adatok az Adobe rendszerén haladnak keresztül, és saját Adobe előfizetésem / DPA feltételeim alapján kérem az aktiválást.",
                        "I understand that enabling Adobe Acrobat Sign transmits signing data to Adobe under my own Adobe subscription/DPA terms."
                      )}
                    </span>
                  </label>
                )}
                <label className="signpass-check-row">
                  <input
                    type="checkbox"
                    checked={editProvider.enabled}
                    onChange={(e) => setEditProvider({ ...editProvider, enabled: e.target.checked })}
                  />
                  <span>{tr("Szolgáltató bekapcsolva", "Provider enabled")}</span>
                </label>
                <div className="signpass-action-cluster">
                  <button
                    type="button"
                    className="btn-primary"
                    onClick={async () => {
                      try {
                        await api.signpassUpsertProvider({
                          id: editProvider.id,
                          kind: editProvider.kind,
                          display_name: editProvider.display_name,
                          enabled: editProvider.enabled,
                          is_default: editProvider.is_default,
                          priority_rank: editProvider.priority_rank,
                          base_url: editProvider.base_url,
                          region_shard: editProvider.region_shard,
                          environment: editProvider.environment,
                          oauth_client_id: editProvider.oauth_client_id,
                          database_name: editProvider.database_name,
                          account_label: editProvider.account_label,
                          tsa_url: editProvider.tsa_url,
                          gdpr_external_opt_in: editProvider.gdpr_external_opt_in,
                          api_secret_plaintext: providerSecretInput || undefined,
                        });
                        setEditProvider(null);
                        onNotify?.(tr("Szolgáltató elmentve (titok a PQ Vaultban).", "Provider saved (secret in PQ Vault)."));
                        await loadAll();
                      } catch (e) {
                        onNotify?.(String(e), true);
                      }
                    }}
                  >
                    {tr("Mentés PQ Vaultba", "Save to PQ Vault")}
                  </button>
                  {editProvider.kind === "adobe_sign" && editProvider.oauth_client_id && (
                    <button
                      type="button"
                      className="btn-secondary"
                      onClick={async () => {
                        try {
                          const r = await api.signpassAdobeOauthStart(
                            editProvider.region_shard || "eu1",
                            editProvider.oauth_client_id
                          );
                          if (onOpenExternalUrl) onOpenExternalUrl(r.authorize_url);
                        } catch (e) {
                          onNotify?.(String(e), true);
                        }
                      }}
                    >
                      <ExternalLink size={14} /> {tr("1-Kattintásos Adobe OAuth indítása", "Start 1-Click Adobe OAuth")}
                    </button>
                  )}
                </div>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
