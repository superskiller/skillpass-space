import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import * as pdfjsLib from "pdfjs-dist";
import pdfWorkerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import { getStroke } from "perfect-freehand";
import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Award,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  ExternalLink,
  FileCheck2,
  FileSignature,
  FolderKanban,
  FolderOpen,
  KeyRound,
  PenTool,
  Plus,
  RefreshCw,
  Search,
  Send,
  Settings2,
  ShieldCheck,
  Sparkles,
  Trash2,
  Upload,
  UserCheck,
  Users,
} from "lucide-react";
import { api } from "../api/client";
import { useI18n } from "../i18n/I18nContext";
import type {
  CompanyDto,
  ContactDto,
  ProjectDto,
  SignPassEnvelopeDto,
  SignPassFieldDto,
  SignPassFieldType,
  SignPassLegalCapacity,
  SignPassLevel,
  SignPassProviderConfigDto,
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

type SignPassMode = "home" | "wizard" | "tools";
type WizardStep = 1 | 2 | 3 | 4;
type ToolsSubTab = "verify" | "digital_id" | "providers" | "templates";
type SigningAudience = "self" | "others";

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

const ROLE_COLORS: Record<string, string> = {
  preparer: "#64748b",
  approver: "#d97706",
  signer: "#2563eb",
  witness: "#7c3aed",
  observer: "#059669",
};

const WIZARD_FIELD_TOOLS: Array<{ id: SignPassFieldType; hu: string; en: string }> = [
  { id: "signature", hu: "Aláírás", en: "Signature" },
  { id: "initials", hu: "Monogram", en: "Initials" },
  { id: "date_signed", hu: "Dátum", en: "Date" },
  { id: "company_stamp", hu: "Bélyegző", en: "Stamp" },
  { id: "text", hu: "Szöveg", en: "Text" },
];

const SIGNPASS_CACHE_KEY = "signpass_v2";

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
      return { label: tr("Visszavonva / Sikertelen", "Voided / Failed"), tone: "danger" };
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

  // Calm 3-mode UX state
  const [mode, setMode] = useState<SignPassMode>("home");
  const [wizStep, setWizStep] = useState<WizardStep>(1);
  const [toolsTab, setToolsTab] = useState<ToolsSubTab>("verify");
  const [audience, setAudience] = useState<SigningAudience>("self");
  const [completedBanner, setCompletedBanner] = useState<string | null>(null);

  const [searchQ, setSearchQ] = useState("");
  const [selectedId, setSelectedId] = useState<string>(cached?.store.envelopes[0]?.id || "");
  const [projects, setProjects] = useState<ProjectDto[]>([]);
  const [contacts, setContacts] = useState<ContactDto[]>([]);
  const [companies, setCompanies] = useState<CompanyDto[]>([]);

  // Step 1: Document fields
  const [draftTitle, setDraftTitle] = useState("");
  const [draftProjectId, setDraftProjectId] = useState("");
  const [draftTemplateId, setDraftTemplateId] = useState("");
  const [pendingPdfFile, setPendingPdfFile] = useState<File | null>(null);
  const [dragOver, setDragOver] = useState(false);

  // Step 2: Signers & Provider
  const [draftProviderId, setDraftProviderId] = useState("prov_skillpass_digital_id");
  const [draftLevel, setDraftLevel] = useState<SignPassLevel>("ades");
  const [signerName, setSignerName] = useState("");
  const [signerEmail, setSignerEmail] = useState("");
  const [signerCapacity, setSignerCapacity] = useState<SignPassLegalCapacity>("personal");
  const [showContactsDrawer, setShowContactsDrawer] = useState(false);

  // Step 3: Visual PDF canvas
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const overlayRef = useRef<HTMLDivElement | null>(null);
  const [pdfPageCount, setPdfPageCount] = useState(1);
  const [pdfPageIdx, setPdfPageIdx] = useState(0);
  const [pdfRenderErr, setPdfRenderErr] = useState("");
  const [activeToolFieldType, setActiveToolFieldType] = useState<SignPassFieldType>("signature");
  const [activeToolSignerId, setActiveToolSignerId] = useState("");
  const [selectedFieldId, setSelectedFieldId] = useState("");

  // Freehand signature pad modal
  const [sigPadOpen, setSigPadOpen] = useState(false);
  const [sigPoints, setSigPoints] = useState<Array<[number, number, number]>>([]);
  const [sigStrokes, setSigStrokes] = useState<Array<Array<[number, number, number]>>>([]);
  const [sigLabel, setSigLabel] = useState("");

  // Tools: Verify, Digital ID, Providers, Templates
  const [certCn, setCertCn] = useState("");
  const [certOrg, setCertOrg] = useState("");
  const [certEmail, setCertEmail] = useState("");
  const [certInstallOs, setCertInstallOs] = useState(true);
  const [verifyReport, setVerifyReport] = useState<SignPassVerifyReportDto | null>(null);

  const [tplName, setTplName] = useState("");
  const [tplBody, setTplBody] = useState("");
  const [bulkTplId, setBulkTplId] = useState("");
  const [bulkCsvText, setBulkCsvText] = useState(
    "name,email,legal_capacity,company_name\nNagy Eszter,eszter@pelda.hu,personal,\nKiss Gábor,gabor@ceg.hu,company,Példa Kft."
  );

  const [editProvider, setEditProvider] = useState<SignPassProviderConfigDto | null>(null);
  const [providerSecretInput, setProviderSecretInput] = useState("");
  const [openGuideId, setOpenGuideId] = useState<string>("");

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
      if (res.store.templates.length > 0 && !bulkTplId) {
        setBulkTplId(res.store.templates[0].id);
      }
      return res;
    } catch (e) {
      onNotify?.(
        trf("SignPass betöltési hiba: {0}", "Failed to load SignPass: {0}", [String(e)]),
        true
      );
      return null;
    } finally {
      setLoading(false);
    }
  }, [bulkTplId, onNotify, trf]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const envelopes = data?.store.envelopes ?? [];
  const providers = data?.store.providers ?? [];
  const templates = data?.store.templates ?? [];
  const certs = data?.store.local_certs ?? [];
  const stamps = data?.store.stamps ?? [];

  const selectedEnv: SignPassEnvelopeDto | null = useMemo(
    () => envelopes.find((e) => e.id === selectedId) || null,
    [envelopes, selectedId]
  );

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

  const startFreshWizard = (targetAudience: SigningAudience) => {
    setSelectedId("");
    setDraftTitle("");
    setDraftProjectId("");
    setDraftTemplateId("");
    setPendingPdfFile(null);
    setAudience(targetAudience);
    setDraftProviderId("prov_skillpass_digital_id");
    setDraftLevel(targetAudience === "self" ? "ades" : "ades");
    setCompletedBanner(null);
    setWizStep(1);
    setMode("wizard");
  };

  const openEnvelopeInWizard = (env: SignPassEnvelopeDto, targetStep?: WizardStep) => {
    setSelectedId(env.id);
    setDraftTitle(env.title);
    setDraftProjectId(env.project_id || "");
    setDraftTemplateId(env.template_id || "");
    setDraftProviderId(env.provider_id || "prov_skillpass_digital_id");
    setDraftLevel(env.requested_level);
    setAudience(env.signers.length > 1 || env.provider_kind !== "skillpass_digital_id" ? "others" : "self");
    setCompletedBanner(null);
    setPdfPageIdx(0);
    setWizStep(targetStep ?? (env.source_file_name ? 3 : 1));
    setMode("wizard");
  };

  // Deep links from FilePass or ProjectPass
  useEffect(() => {
    if (initialEnvelopeId) {
      const hit = envelopes.find((e) => e.id === initialEnvelopeId);
      if (hit) openEnvelopeInWizard(hit, 3);
      else {
        setSelectedId(initialEnvelopeId);
        setWizStep(3);
        setMode("wizard");
      }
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
          setDraftTitle(env.title);
          setAudience("self");
          setWizStep(2);
          setMode("wizard");
          onNotify?.(trf("PDF betöltve a SignPass-ba: {0}", "Loaded PDF into SignPass: {0}", [cleanName]));
          void loadAll();
        })
        .catch((e) => onNotify?.(String(e), true))
        .finally(() => {
          setBusy(false);
          onConsumeInitialContext?.();
        });
    }
  }, [envelopes, initialEnvelopeId, initialSourceUri, loadAll, onConsumeInitialContext, onNotify, trf]);

  useEffect(() => {
    if (selectedEnv && selectedEnv.signers.length > 0 && !activeToolSignerId) {
      setActiveToolSignerId(selectedEnv.signers[0].id);
    }
  }, [activeToolSignerId, selectedEnv]);

  // Render PDF page via local bundled pdfjs-dist worker in Wizard Step 3
  useEffect(() => {
    if (mode !== "wizard" || wizStep !== 3 || !selectedEnv) return;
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
            trf("PDF előnézet még nem elérhető — tölts fel PDF-et az 1. lépésben ({0}).", "PDF preview unavailable — upload a PDF in Step 1 ({0}).", [String(e)])
          );
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [mode, wizStep, pdfPageIdx, selectedEnv, selectedEnv?.updated_at_ms, trf]);

  const fileToBase64 = async (file: File): Promise<string> => {
    const buf = await file.arrayBuffer();
    const bytes = new Uint8Array(buf);
    let bin = "";
    for (let i = 0; i < bytes.length; i += 0x8000) {
      bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    }
    return btoa(bin);
  };

  const ensureEnvelopeAndUpload = async (fileOverride?: File): Promise<SignPassEnvelopeDto | null> => {
    const titleToUse =
      draftTitle.trim() ||
      fileOverride?.name.replace(/\.pdf$/i, "") ||
      pendingPdfFile?.name.replace(/\.pdf$/i, "") ||
      tr("Új aláírandó dokumentum", "New Document to Sign");
    const prov = providers.find((p) => p.id === draftProviderId);

    setBusy(true);
    try {
      let env = selectedEnv;
      if (!env) {
        env = await api.signpassCreateEnvelope({
          title: titleToUse,
          project_id: draftProjectId,
          template_id: draftTemplateId,
          provider_id: prov?.id || "prov_skillpass_digital_id",
          provider_kind: prov?.kind || "skillpass_digital_id",
          requested_level: draftLevel,
          doc_mdp_mode: "lock_on_final",
        });
        setSelectedId(env.id);
      } else {
        env = await api.signpassUpdateEnvelope(env.id, {
          title: titleToUse,
          project_id: draftProjectId,
          provider_id: prov?.id,
          provider_kind: prov?.kind,
          requested_level: draftLevel,
        });
      }

      const fileToUpload = fileOverride || pendingPdfFile;
      if (fileToUpload && env) {
        if (fileToUpload.size > 64 * 1024 * 1024) {
          onNotify?.(tr("A PDF mérete meghaladja a 64 MB korlátot.", "PDF exceeds 64 MB limit."), true);
        } else {
          const b64 = await fileToBase64(fileToUpload);
          env = await api.signpassUploadPdf(env.id, fileToUpload.name, b64);
          setPendingPdfFile(null);
          onNotify?.(trf("PDF előkészítve: {0}", "PDF prepared: {0}", [fileToUpload.name]));
        }
      }
      await loadAll();
      return env;
    } catch (e) {
      onNotify?.(String(e), true);
      return null;
    } finally {
      setBusy(false);
    }
  };

  const handleWizardNext = async () => {
    if (wizStep === 1) {
      const env = await ensureEnvelopeAndUpload();
      if (env) setWizStep(2);
      return;
    }
    if (wizStep === 2) {
      if (selectedEnv) {
        const prov = providers.find((p) => p.id === draftProviderId);
        await api.signpassUpdateEnvelope(selectedEnv.id, {
          provider_id: prov?.id || "prov_skillpass_digital_id",
          provider_kind: prov?.kind || "skillpass_digital_id",
          requested_level: draftLevel,
        });
        await loadAll();
      }
      setWizStep(3);
      return;
    }
    if (wizStep === 3) {
      setWizStep(4);
    }
  };

  const handleAddSigner = async () => {
    if (!signerName.trim() || !signerEmail.trim()) return;
    const env = selectedEnv || (await ensureEnvelopeAndUpload());
    if (!env) return;
    const nextSigners: SignPassSignerDto[] = [
      ...env.signers,
      {
        id: `sgn_${Date.now()}`,
        name: signerName.trim(),
        email: signerEmail.trim(),
        phone: "",
        role: "signer",
        legal_capacity: signerCapacity,
        signing_order: env.signers.length + 1,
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
      await api.signpassUpdateEnvelope(env.id, { signers: nextSigners });
      setSignerName("");
      setSignerEmail("");
      await loadAll();
    } catch (e) {
      onNotify?.(String(e), true);
    } finally {
      setBusy(false);
    }
  };

  const handleAddContactSigner = async (c: ContactDto) => {
    const env = selectedEnv || (await ensureEnvelopeAndUpload());
    if (!env) return;
    const nextSigners: SignPassSignerDto[] = [
      ...env.signers,
      {
        id: `sgn_${Date.now()}`,
        name: c.name,
        email: c.email || "partner@example.hu",
        phone: c.phone || "",
        role: "signer",
        legal_capacity: "personal",
        signing_order: env.signers.length + 1,
        company_id: "",
        company_name: c.company || "",
        contact_id: c.id,
        skillpass_sub: c.skillpass_id || "",
        signing_mode: "sole",
        status: "pending",
        token_hash_sha256: "",
      },
    ];
    await api.signpassUpdateEnvelope(env.id, { signers: nextSigners });
    await loadAll();
  };

  const handleAddCompanySignatory = async (comp: CompanyDto, sigIdx: number) => {
    const env = selectedEnv || (await ensureEnvelopeAndUpload());
    if (!env) return;
    const sig = (comp.authorized_signatories || [])[sigIdx];
    if (!sig) return;
    const nextSigners: SignPassSignerDto[] = [
      ...env.signers,
      {
        id: `sgn_${Date.now()}`,
        name: sig.name,
        email: sig.email || comp.billing_email || comp.email || "alairo@ceg.hu",
        phone: sig.phone || comp.phone || "",
        role: "signer",
        legal_capacity: "company",
        signing_order: env.signers.length + 1,
        company_id: comp.id,
        company_name: comp.name,
        contact_id: "",
        skillpass_sub: "",
        signing_mode: sig.signing_mode || "sole",
        status: "pending",
        token_hash_sha256: "",
      },
    ];
    await api.signpassUpdateEnvelope(env.id, { signers: nextSigners });
    onNotify?.(trf("{0} ({1}) hozzáadva.", "Added {0} ({1}).", [sig.name, comp.name]));
    await loadAll();
  };

  const handlePlaceFieldOnCanvas = async (ev: React.MouseEvent<HTMLDivElement>) => {
    if (!selectedEnv || !overlayRef.current) return;
    const rect = overlayRef.current.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const xRaw = (ev.clientX - rect.left) / rect.width;
    const yRaw = (ev.clientY - rect.top) / rect.height;
    const wNorm = 0.24;
    const hNorm = activeToolFieldType === "signature" || activeToolFieldType === "company_stamp" ? 0.085 : 0.045;
    const box = normalizeFieldRect(xRaw - wNorm / 2, yRaw - hNorm / 2, wNorm, hNorm);
    const fldMeta = WIZARD_FIELD_TOOLS.find((f) => f.id === activeToolFieldType);
    const newField: SignPassFieldDto = {
      id: `fld_${Date.now()}`,
      signer_id: activeToolSignerId || selectedEnv.signers[0]?.id || "sgn_1",
      field_type: activeToolFieldType,
      page_index: pdfPageIdx,
      ...box,
      label: tr(fldMeta?.hu || "Aláírás", fldMeta?.en || "Signature"),
      required: true,
      value: "",
      regex_pattern: "",
      options: [],
      variable_key: "",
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

  const handleFinishSignLocal = async () => {
    if (!selectedEnv) return;
    setBusy(true);
    try {
      let certId = certs[0]?.id;
      if (!certId) {
        const genRes = await api.signpassGenerateDigitalId({
          label: tr("Saját 0 Ft SkillPass Digital ID", "My Free SkillPass Digital ID"),
          common_name: selectedEnv.signers[0]?.name || tr("SkillPass Felhasználó", "SkillPass User"),
          organization: "",
          email: selectedEnv.signers[0]?.email || "",
          install_in_os_store: true,
        });
        certId = genRes.cert.id;
      }
      const res = await api.signpassSignLocal(selectedEnv.id, { cert_id: certId });
      setCompletedBanner(
        res.notes?.[0] ||
          tr(
            "Dokumentum sikeresen aláírva (0 Ft PAdES) és elmentve a FilePass Sync mappádba!",
            "Document signed successfully (Free PAdES) and saved to your FilePass Sync folder!"
          )
      );
      await loadAll();
    } catch (e) {
      onNotify?.(String(e), true);
    } finally {
      setBusy(false);
    }
  };

  const handleFinishSendEnvelope = async () => {
    if (!selectedEnv) return;
    setBusy(true);
    try {
      const res = await api.signpassSendEnvelope(selectedEnv.id);
      setCompletedBanner(
        res.dispatch.message || tr("Aláírási meghívó sikeresen elküldve!", "Signing request sent!")
      );
      await loadAll();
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
      onNotify?.(tr("Aláírás elmentve.", "Signature saved."));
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
        await api.signpassCreateStamp({
          label: file.name.replace(/\.svg$/i, ""),
          kind: "craft_import",
          svg_data: await file.text(),
          source_app: "VectorCraft",
        });
      } else {
        const b64 = await fileToBase64(file);
        await api.signpassCreateStamp({
          label: file.name.replace(/\.(png|jpg|jpeg|webp)$/i, ""),
          kind: "craft_import",
          png_data_url: `data:${file.type || "image/png"};base64,${b64}`,
          source_app: "PhotoCraft",
        });
      }
      onNotify?.(tr("Craft aláírás importálva!", "Craft signature imported!"));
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
      const b64 = await fileToBase64(file);
      const rep = await api.signpassVerify({ pdf_base64: b64 });
      setVerifyReport(rep);
    } catch (e) {
      onNotify?.(String(e), true);
    } finally {
      setBusy(false);
    }
  };

  const handleExportPdfPreview = async () => {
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
        p.drawRectangle({
          x: f.x_norm * pw,
          y: ph - (f.y_norm + f.h_norm) * ph,
          width: f.w_norm * pw,
          height: f.h_norm * ph,
          borderColor: rgb(0.11, 0.43, 0.88),
          borderWidth: 1,
          color: rgb(0.95, 0.97, 1),
          opacity: 0.75,
        });
        p.drawText(f.value || f.label, {
          x: f.x_norm * pw + 4,
          y: ph - (f.y_norm + f.h_norm) * ph + (f.h_norm * ph) / 2 - 4,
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
      a.download = `${(selectedEnv.source_file_name || selectedEnv.title).replace(/\.pdf$/i, "")}_elonezet.pdf`;
      a.click();
      URL.revokeObjectURL(dlUrl);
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
        label: `SkillPass Digital ID (${certCn.trim()})`,
        common_name: certCn.trim(),
        organization: certOrg.trim(),
        email: certEmail.trim(),
        install_in_os_store: certInstallOs,
      });
      onNotify?.(res.os_note || tr("0 Ft Digital ID létrehozva!", "Free Digital ID created!"));
      setCertCn("");
      await loadAll();
    } catch (e) {
      onNotify?.(String(e), true);
    } finally {
      setBusy(false);
    }
  };

  const selectedProv = providers.find((p) => p.id === (selectedEnv?.provider_id || draftProviderId));
  const dapConflict = selectedEnv
    ? hasDapCompanyConflict(selectedEnv.provider_kind, selectedEnv.signers)
    : false;

  if (loading && !data) {
    return (
      <div className="suite-page">
        <ModuleSkeleton variant="split" />
      </div>
    );
  }

  return (
    <div className="suite-page signpass-page">
      {/* Clean Minimal Top Header */}
      <div className="sp-mod-header">
        <div className="sp-mod-title-group">
          <div className="sp-mod-icon-badge" style={{ background: "linear-gradient(135deg, #2563eb, #0f766e)" }}>
            <FileSignature size={18} color="#ffffff" />
          </div>
          <div>
            <h2>{tr("SignPass — Dokumentum Aláírás", "SignPass — Simple E-Signing")}</h2>
            <p className="muted-sm">
              {tr(
                "4 egyszerű lépésben aláírhatod vagy kiküldheted a PDF-eket — 0 Ft beépített PAdES vagy EU QTSP.",
                "Sign or request PDF signatures in 4 easy steps — Free built-in PAdES or EU QTSP."
              )}
            </p>
          </div>
        </div>
        <div className="sp-mod-header-actions">
          <div className="sp-wiz-mode-switch">
            <button
              type="button"
              className={`sp-pill-tab ${mode === "home" ? "active" : ""}`}
              onClick={() => setMode("home")}
            >
              {tr("Kezdőlap", "Home")}
            </button>
            <button
              type="button"
              className={`sp-pill-tab ${mode === "wizard" ? "active" : ""}`}
              onClick={() => setMode("wizard")}
            >
              {tr("Aláírás Varázsló", "Signing Wizard")}
            </button>
            <button
              type="button"
              className={`sp-pill-tab ${mode === "tools" ? "active" : ""}`}
              onClick={() => setMode("tools")}
            >
              <Settings2 size={13} /> {tr("Eszközök", "Tools")}
            </button>
          </div>
          <button
            type="button"
            className="btn-xs"
            onClick={() => void loadAll()}
            aria-label={tr("Frissítés", "Refresh")}
          >
            <RefreshCw size={13} className={busy ? "spin" : ""} />
          </button>
        </div>
      </div>

      {/* MODE 1: CALM HOME */}
      {mode === "home" && (
        <div className="sp-wiz-home">
          <div className="sp-wiz-hero-grid">
            <button
              type="button"
              className="sp-wiz-action-card is-primary"
              onClick={() => startFreshWizard("self")}
            >
              <div className="sp-wiz-action-icon">
                <KeyRound size={22} />
              </div>
              <div className="sp-wiz-action-text">
                <strong>{tr("Saját dokumentum aláírása (0 Ft)", "Sign My Own Document (Free)")}</strong>
                <span>
                  {tr(
                    "Tölts fel egy PDF-et, tedd rá a szignód és hitelesítsd 10 másodperc alatt helyi PAdES tanúsítvánnyal.",
                    "Drop a PDF, place your signature and seal it cryptographically in seconds."
                  )}
                </span>
              </div>
              <ArrowRight size={18} />
            </button>

            <button
              type="button"
              className="sp-wiz-action-card"
              onClick={() => startFreshWizard("others")}
            >
              <div className="sp-wiz-action-icon is-teal">
                <Send size={22} />
              </div>
              <div className="sp-wiz-action-text">
                <strong>{tr("Aláírás kérése másoktól", "Request Signatures from Others")}</strong>
                <span>
                  {tr(
                    "Válassz partnert a ContactsPass-ból, jelöld ki a helyet a PDF-en, és küldd el linkkel vagy QTSP-vel.",
                    "Pick recipients from ContactsPass, mark fields on the PDF, and send."
                  )}
                </span>
              </div>
              <ArrowRight size={18} />
            </button>
          </div>

          <div className="sp-wiz-stats-bar">
            <div className="sp-wiz-stat-pill">
              <span>{tr("Folyamatban / Vázlat", "In Progress / Draft")}</span>
              <strong>{envelopes.filter((e) => e.status !== "completed").length}</strong>
            </div>
            <div className="sp-wiz-stat-pill is-ok">
              <span>{tr("Kész & Hitelesítve", "Signed & Sealed")}</span>
              <strong>{envelopes.filter((e) => e.status === "completed").length}</strong>
            </div>
            <div className="sp-wiz-stat-pill">
              <span>{tr("0 Ft Digital ID", "Free Digital IDs")}</span>
              <strong>{certs.length}</strong>
            </div>
            <button
              type="button"
              className="btn-xs"
              onClick={() => {
                setToolsTab("verify");
                setMode("tools");
              }}
            >
              <FileCheck2 size={13} /> {tr("PDF Hitelesítés ellenőrzése", "Verify a PDF")}
            </button>
          </div>

          <div className="sp-surface-card">
            <div className="signpass-section-head">
              <h3>{tr("Dokumentumaid", "Your Documents")}</h3>
              <div className="mp-search-box" style={{ maxWidth: 260 }}>
                <Search size={13} />
                <input
                  type="text"
                  value={searchQ}
                  onChange={(e) => setSearchQ(e.target.value)}
                  placeholder={tr("Keresés névre vagy partnerre…", "Search documents or signers…")}
                  aria-label={tr("Dokumentum kereső", "Search documents")}
                />
              </div>
            </div>

            {filteredEnvelopes.length === 0 ? (
              <div className="sp-wiz-empty">
                <FileSignature size={28} color="#2563eb" />
                <strong>{tr("Még nincs aláírandó dokumentumod", "No documents yet")}</strong>
                <span className="muted-sm">
                  {tr(
                    "Válassz fent egy műveletet a Varázsló elindításához!",
                    "Choose one of the cards above to launch the 4-step Signing Wizard!"
                  )}
                </span>
              </div>
            ) : (
              <div className="sp-wiz-doc-list">
                {filteredEnvelopes.map((env) => {
                  const st = formatStatusLabel(env.status, tr);
                  return (
                    <div key={env.id} className="sp-wiz-doc-row">
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                          <strong>{env.title}</strong>
                          <span className={`signpass-status-pill tone-${st.tone}`}>{st.label}</span>
                          {env.source_file_name && <code className="dict-ref">{env.source_file_name}</code>}
                        </div>
                        <div className="muted-sm" style={{ marginTop: 4 }}>
                          {env.signers.length > 0
                            ? env.signers.map((s) => `${s.name} (${s.email})`).join(", ")
                            : tr("Csak helyi saját aláírás", "Self-sign / Draft")}
                          {env.fields.length > 0
                            ? ` · ${trf("{0} mező", "{0} fields", [env.fields.length])}`
                            : ""}
                        </div>
                      </div>
                      <div className="signpass-action-cluster">
                        <button
                          type="button"
                          className="btn-primary"
                          onClick={() => openEnvelopeInWizard(env, env.status === "completed" ? 4 : 3)}
                        >
                          {env.status === "completed" ? tr("Részletek", "Details") : tr("Megnyitás", "Continue")}
                        </button>
                        {env.local_signed_pdf_path && onOpenUriInFilePass && (
                          <button
                            type="button"
                            className="btn-secondary"
                            onClick={() => onOpenUriInFilePass(env.local_signed_pdf_path)}
                          >
                            <FolderOpen size={13} /> {tr("Megnyitás", "FilePass")}
                          </button>
                        )}
                        <button
                          type="button"
                          className="btn-xs"
                          onClick={async () => {
                            await api.signpassDeleteEnvelope(env.id);
                            if (selectedId === env.id) setSelectedId("");
                            await loadAll();
                          }}
                          aria-label={tr("Törlés", "Delete")}
                        >
                          <Trash2 size={13} />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}

      {/* MODE 2: 4-STEP GUIDED WIZARD */}
      {mode === "wizard" && (
        <div className="sp-wiz-container">
          {/* Numbered Horizontal Stepper */}
          <div className="sp-wiz-stepper" role="navigation" aria-label={tr("Varázsló lépések", "Wizard steps")}>
            {(
              [
                [1, tr("1. Dokumentum", "1. Document")],
                [2, tr("2. Aláírók & Szint", "2. Signers & Level")],
                [3, tr("3. Aláírás helye", "3. Place Signature")],
                [4, tr("4. Aláírás / Küldés", "4. Review & Sign")],
              ] as Array<[WizardStep, string]>
            ).map(([stepNum, stepLabel]) => {
              const isDone = wizStep > stepNum;
              const isCur = wizStep === stepNum;
              return (
                <button
                  key={stepNum}
                  type="button"
                  className={`sp-wiz-step-btn ${isCur ? "active" : ""} ${isDone ? "done" : ""}`}
                  onClick={() => {
                    if (stepNum === 1 || selectedEnv || pendingPdfFile || draftTitle.trim()) {
                      setWizStep(stepNum);
                    }
                  }}
                >
                  <span className="sp-wiz-step-num">{isDone ? <Check size={12} /> : stepNum}</span>
                  <span>{stepLabel}</span>
                </button>
              );
            })}
          </div>

          {/* STEP 1: DOCUMENT & SOURCE */}
          {wizStep === 1 && (
            <div className="sp-surface-card sp-wiz-step-card">
              <h3>{tr("1. Lépés — Melyik PDF dokumentumot szeretnéd aláírni?", "Step 1 — Which PDF document do you want to sign?")}</h3>
              <p className="muted-sm">
                {tr(
                  "Húzd be a PDF fájlt vagy válaszd ki a számítógépről. A rendszer automatikusan ellenőrzi és biztonságossá teszi.",
                  "Drop a PDF below or browse your device. SignPass automatically sanitizes active PDF threats."
                )}
              </p>

              <label
                className={`sp-wiz-dropzone ${dragOver ? "is-drag" : ""}`}
                onDragOver={(e) => {
                  e.preventDefault();
                  setDragOver(true);
                }}
                onDragLeave={() => setDragOver(false)}
                onDrop={(e) => {
                  e.preventDefault();
                  setDragOver(false);
                  const f = e.dataTransfer.files?.[0];
                  if (f) {
                    setPendingPdfFile(f);
                    if (!draftTitle.trim()) setDraftTitle(f.name.replace(/\.pdf$/i, ""));
                    if (selectedEnv) void ensureEnvelopeAndUpload(f);
                  }
                }}
              >
                <Upload size={26} color="#2563eb" />
                <strong>
                  {pendingPdfFile
                    ? trf("Kiválasztva: {0}", "Selected: {0}", [pendingPdfFile.name])
                    : selectedEnv?.source_file_name
                      ? trf("Feltöltött PDF: {0}", "Uploaded PDF: {0}", [selectedEnv.source_file_name])
                      : tr("Kattints vagy húzd ide a PDF dokumentumot (max. 64 MB)", "Click or drag-and-drop a PDF here (max 64 MB)")}
                </strong>
                <span className="muted-sm">
                  {selectedEnv?.source_sha256
                    ? trf("SHA-256 ellenőrizve ({0}…)", "SHA-256 verified ({0}…)", [selectedEnv.source_sha256.slice(0, 12)])
                    : tr("Teljes helyi tárolás — Zero-Knowledge titkosítással", "Local & Zero-Knowledge Vault protected")}
                </span>
                <input
                  type="file"
                  accept="application/pdf,.pdf"
                  style={{ display: "none" }}
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (!f) return;
                    setPendingPdfFile(f);
                    if (!draftTitle.trim()) setDraftTitle(f.name.replace(/\.pdf$/i, ""));
                    if (selectedEnv) void ensureEnvelopeAndUpload(f);
                  }}
                />
              </label>

              <div className="signpass-form-stack" style={{ marginTop: 14 }}>
                <label className="muted-sm">{tr("Dokumentum neve", "Document title")}</label>
                <input
                  type="text"
                  className="text-input"
                  value={draftTitle}
                  onChange={(e) => setDraftTitle(e.target.value)}
                  placeholder={tr("Pl. Megbízási szerződés — Minta Kft.", "e.g. Service Agreement — Acme Ltd.")}
                  aria-label={tr("Dokumentum neve", "Document title")}
                />

                <div className="signpass-inline-row">
                  <div style={{ flex: 1 }}>
                    <label className="muted-sm">{tr("Kapcsolódó ProjectPass projekt (opcionális)", "ProjectPass project (optional)")}</label>
                    <select
                      className="lang-select"
                      value={draftProjectId}
                      onChange={(e) => setDraftProjectId(e.target.value)}
                      aria-label={tr("Kapcsolódó projekt", "Linked project")}
                    >
                      <option value="">{tr("Nincs projekthez kötve", "Standalone (no project)")}</option>
                      {projects.map((pr) => (
                        <option key={pr.id} value={pr.id}>
                          {pr.name}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div style={{ flex: 1 }}>
                    <label className="muted-sm">{tr("Sablon alkalmazása (opcionális)", "Apply template (optional)")}</label>
                    <select
                      className="lang-select"
                      value={draftTemplateId}
                      onChange={(e) => {
                        setDraftTemplateId(e.target.value);
                        const t = templates.find((x) => x.id === e.target.value);
                        if (t && !draftTitle.trim()) setDraftTitle(t.name);
                      }}
                      aria-label={tr("Sablon választása", "Template")}
                    >
                      <option value="">{tr("Egyedi dokumentum", "Custom document")}</option>
                      {templates.map((tpl) => (
                        <option key={tpl.id} value={tpl.id}>
                          {tpl.name}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* STEP 2: SIGNERS & PROVIDER LEVEL */}
          {wizStep === 2 && (
            <div className="sp-surface-card sp-wiz-step-card">
              <h3>{tr("2. Lépés — Kik írják alá és milyen jogi erővel?", "Step 2 — Who signs and at what legal level?")}</h3>

              <div className="sp-wiz-choice-row">
                <button
                  type="button"
                  className={`sp-wiz-choice-btn ${audience === "self" ? "active" : ""}`}
                  onClick={() => setAudience("self")}
                >
                  <KeyRound size={18} />
                  <div>
                    <strong>{tr("Csak én írom alá (0 Ft PAdES)", "Only me (Free PAdES)")}</strong>
                    <span>{tr("Azonnali helyi kulcstáras PDF aláírás", "Instant local keychain cryptographic seal")}</span>
                  </div>
                </button>
                <button
                  type="button"
                  className={`sp-wiz-choice-btn ${audience === "others" ? "active" : ""}`}
                  onClick={() => setAudience("others")}
                >
                  <Users size={18} />
                  <div>
                    <strong>{tr("Másoktól is kérek aláírást", "Invite other signers")}</strong>
                    <span>{tr("Partnerek, kollégák vagy céges aláírók meghívása", "Invite partners, team members, or company signatories")}</span>
                  </div>
                </button>
              </div>

              {audience === "others" && (
                <div className="sp-wiz-subcard">
                  <div className="signpass-section-head">
                    <strong>{tr("Aláírók hozzáadása", "Add Signers")}</strong>
                    <button
                      type="button"
                      className="btn-xs"
                      onClick={() => setShowContactsDrawer((v) => !v)}
                    >
                      <Users size={12} /> {tr("ContactsPass / Cégjegyzék", "ContactsPass Picker")}
                    </button>
                  </div>

                  <div className="signpass-inline-row" style={{ marginTop: 8 }}>
                    <input
                      type="text"
                      className="text-input"
                      value={signerName}
                      onChange={(e) => setSignerName(e.target.value)}
                      placeholder={tr("Partner teljes neve…", "Full name…")}
                      aria-label={tr("Aláíró neve", "Signer name")}
                    />
                    <input
                      type="email"
                      className="text-input"
                      value={signerEmail}
                      onChange={(e) => setSignerEmail(e.target.value)}
                      placeholder={tr("E-mail címe…", "Email address…")}
                      aria-label={tr("Aláíró e-mail", "Signer email")}
                    />
                    <select
                      className="lang-select"
                      value={signerCapacity}
                      onChange={(e) => setSignerCapacity(e.target.value as SignPassLegalCapacity)}
                      aria-label={tr("Jogállás", "Capacity")}
                    >
                      <option value="personal">{tr("Magánszemély", "Personal")}</option>
                      <option value="company">{tr("Cég képviseletében", "Company Rep")}</option>
                    </select>
                    <button type="button" className="btn-primary" onClick={() => void handleAddSigner()} disabled={busy}>
                      <Plus size={14} /> {tr("Hozzáad", "Add")}
                    </button>
                  </div>

                  {showContactsDrawer && (
                    <div className="sp-wiz-contacts-drawer">
                      {companies.flatMap((comp) =>
                        (comp.authorized_signatories || []).map((sig, idx) => (
                          <button
                            key={`${comp.id}-${idx}`}
                            type="button"
                            className="btn-xs"
                            onClick={() => void handleAddCompanySignatory(comp, idx)}
                          >
                            <UserCheck size={12} /> {sig.name} · {comp.name}
                          </button>
                        ))
                      )}
                      {contacts.slice(0, 8).map((c) => (
                        <button
                          key={c.id}
                          type="button"
                          className="btn-xs"
                          onClick={() => void handleAddContactSigner(c)}
                        >
                          <Plus size={12} /> {c.name}
                        </button>
                      ))}
                      {onOpenContactsPass && (
                        <button type="button" className="btn-xs" onClick={onOpenContactsPass}>
                          {tr("Teljes ContactsPass megnyitása", "Open Full ContactsPass")}
                        </button>
                      )}
                    </div>
                  )}

                  {(selectedEnv?.signers || []).length > 0 && (
                    <div className="signpass-list" style={{ marginTop: 10 }}>
                      {selectedEnv?.signers.map((s, idx) => (
                        <div key={s.id} className="signpass-signer-row">
                          <div style={{ flex: 1 }}>
                            <strong>{`${idx + 1}. ${s.name}`}</strong> · {s.email}
                            {s.company_name ? ` (${s.company_name})` : ""}
                          </div>
                          <button
                            type="button"
                            className="btn-xs"
                            onClick={async () => {
                              const next = selectedEnv.signers.filter((x) => x.id !== s.id);
                              await api.signpassUpdateEnvelope(selectedEnv.id, { signers: next });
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
              )}

              <div className="sp-wiz-subcard" style={{ marginTop: 12 }}>
                <strong>{tr("Aláírási mód & Szolgáltató", "Signing Method & Provider")}</strong>
                <div className="signpass-inline-row" style={{ marginTop: 8 }}>
                  <select
                    className="lang-select"
                    value={draftProviderId}
                    onChange={(e) => setDraftProviderId(e.target.value)}
                    aria-label={tr("Aláíró szolgáltató", "Signing provider")}
                  >
                    {providers.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.display_name} {!p.enabled && p.id !== "prov_skillpass_digital_id" ? tr("(Beállítandó)", "(Needs setup)") : ""}
                      </option>
                    ))}
                  </select>
                  <select
                    className="lang-select"
                    value={draftLevel}
                    onChange={(e) => setDraftLevel(e.target.value as SignPassLevel)}
                    aria-label={tr("eIDAS jogi szint", "eIDAS Legal Level")}
                  >
                    <option value="ses">{tr("Egyszerű (SES) — Belső jóváhagyás", "Simple (SES)")}</option>
                    <option value="ades">{tr("Fokozott (AdES / PAdES 0 Ft)", "Advanced (AdES / Free PAdES)")}</option>
                    <option value="qes">{tr("Minősített (QES — Teljes bizonyító erő)", "Qualified (QES)")}</option>
                  </select>
                </div>

                {selectedProv?.kind === "dap_b2c" && (
                  <div className="signpass-legal-banner is-danger" style={{ marginTop: 8 }}>
                    <AlertTriangle size={16} />
                    <span>
                      {tr(
                        "Figyelem: A DÁP eAláírás kizárólag magánszemélyként használható, cég képviseletében TILOS (a rendszer blokkolja céges aláírónál).",
                        "Warning: Hungarian DÁP eSign is strictly for personal capacity; company representatives are blocked."
                      )}
                    </span>
                  </div>
                )}

                {selectedProv?.kind === "adobe_sign" && !selectedProv.gdpr_external_opt_in && (
                  <div className="signpass-legal-banner is-warn" style={{ marginTop: 8 }}>
                    <AlertTriangle size={16} />
                    <span>
                      {tr(
                        "Az Adobe Acrobat Sign használatához előbb engedélyezd a GDPR külső hozzájárulást az Eszközök → Szolgáltatók fülön.",
                        "Enable GDPR external opt-in under Tools → Providers before dispatching via Adobe Acrobat Sign."
                      )}
                    </span>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* STEP 3: VISUAL PDF FIELD PLACEMENT */}
          {wizStep === 3 && (
            <div className="sp-surface-card sp-wiz-step-card">
              <div className="signpass-section-head">
                <div>
                  <h3>{tr("3. Lépés — Kattints a PDF-re, ahova az aláírás kerüljön", "Step 3 — Click on the PDF where the signature goes")}</h3>
                  <span className="muted-sm">
                    {tr("Válassz egy mezőt alább, majd kattints a dokumentum kívánt pontjára.", "Pick a field button below, then click on the document.")}
                  </span>
                </div>
                <div className="signpass-action-cluster">
                  <button type="button" className="btn-secondary" onClick={() => setSigPadOpen(true)}>
                    <PenTool size={13} /> {tr("Kézírás rajzolása", "Draw Signature")}
                  </button>
                  <label className="btn-secondary signpass-upload-label">
                    <Sparkles size={13} /> {tr("Craft import", "Import Craft")}
                    <input
                      type="file"
                      accept=".svg,.png,.jpg,.jpeg,.webp"
                      style={{ display: "none" }}
                      onChange={(e) => void handleImportCraftSvgOrPng(e.target.files?.[0])}
                    />
                  </label>
                </div>
              </div>

              <div className="sp-wiz-editor-toolbar">
                {WIZARD_FIELD_TOOLS.map((ft) => (
                  <button
                    key={ft.id}
                    type="button"
                    className={`mp-chip ${activeToolFieldType === ft.id ? "active" : ""}`}
                    onClick={() => setActiveToolFieldType(ft.id)}
                  >
                    {tr(ft.hu, ft.en)}
                  </button>
                ))}
                {(selectedEnv?.signers || []).length > 1 && (
                  <select
                    className="lang-select"
                    style={{ width: "auto" }}
                    value={activeToolSignerId}
                    onChange={(e) => setActiveToolSignerId(e.target.value)}
                    aria-label={tr("Melyik aláíróhoz tartozzon", "Target signer")}
                  >
                    {selectedEnv?.signers.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name}
                      </option>
                    ))}
                  </select>
                )}
                <div style={{ marginLeft: "auto", display: "flex", alignItems: "center", gap: 6 }}>
                  <button
                    type="button"
                    className="btn-xs"
                    disabled={pdfPageIdx <= 0}
                    onClick={() => setPdfPageIdx((p) => Math.max(0, p - 1))}
                  >
                    ←
                  </button>
                  <span className="muted-sm">{`${pdfPageIdx + 1} / ${pdfPageCount}`}</span>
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

              {pdfRenderErr && <div className="muted-sm" style={{ marginBottom: 8 }}>{pdfRenderErr}</div>}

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
                          <span>{f.label}</span>
                          <small>{signer?.name || tr("Aláíró", "Signer")}</small>
                        </div>
                      );
                    })}
                </div>
              </div>

              {(selectedEnv?.fields || []).length > 0 && (
                <div className="signpass-action-cluster" style={{ marginTop: 10 }}>
                  <span className="muted-sm">
                    {trf("{0} aláírási mező elhelyezve.", "{0} field(s) placed.", [selectedEnv?.fields.length || 0])}
                  </span>
                  {selectedFieldId && (
                    <button
                      type="button"
                      className="btn-xs"
                      onClick={async () => {
                        if (!selectedEnv) return;
                        const updated = selectedEnv.fields.filter((x) => x.id !== selectedFieldId);
                        setSelectedFieldId("");
                        await api.signpassUpdateEnvelope(selectedEnv.id, { fields: updated });
                        await loadAll();
                      }}
                    >
                      <Trash2 size={12} /> {tr("Kijelölt mező törlése", "Remove Selected Field")}
                    </button>
                  )}
                  <button type="button" className="btn-xs" onClick={() => void handleExportPdfPreview()}>
                    <FileCheck2 size={12} /> {tr("Előnézet letöltése", "Download Layout Preview")}
                  </button>
                </div>
              )}

              {stamps.length > 0 && (
                <div className="signpass-action-cluster" style={{ marginTop: 8 }}>
                  <span className="muted-sm">{tr("Mentett aláírásaid:", "Your saved stamps:")}</span>
                  {stamps.map((st) => (
                    <span key={st.id} className="pill-badge">
                      {st.label}
                      <button
                        type="button"
                        className="icon-btn"
                        style={{ padding: 2 }}
                        onClick={async () => {
                          await api.signpassDeleteStamp(st.id);
                          await loadAll();
                        }}
                        aria-label={tr("Bélyegző törlése", "Delete stamp")}
                      >
                        <Trash2 size={11} />
                      </button>
                    </span>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* STEP 4: SUMMARY & SIGN / SEND */}
          {wizStep === 4 && selectedEnv && (
            <div className="sp-surface-card sp-wiz-step-card">
              {completedBanner ? (
                <div className="sp-wiz-success-box">
                  <CheckCircle2 size={36} color="#16a34a" />
                  <h3>{tr("Kész! A művelet sikeres.", "All Done!")}</h3>
                  <p>{completedBanner}</p>
                  <div className="signpass-action-cluster" style={{ justifyContent: "center" }}>
                    {selectedEnv.local_signed_pdf_path && onOpenUriInFilePass && (
                      <button
                        type="button"
                        className="btn-primary"
                        onClick={() => onOpenUriInFilePass(selectedEnv.local_signed_pdf_path)}
                      >
                        <FolderOpen size={14} /> {tr("Megnyitás FilePass-ban", "Open in FilePass")}
                      </button>
                    )}
                    <button
                      type="button"
                      className="btn-secondary"
                      onClick={async () => {
                        const rep = await api.signpassVerify({ envelope_id: selectedEnv.id });
                        setVerifyReport(rep);
                        setToolsTab("verify");
                        setMode("tools");
                      }}
                    >
                      <ShieldCheck size={14} /> {tr("Aláírás ellenőrzése (Verify)", "Verify Signature")}
                    </button>
                    {selectedEnv.project_id && onOpenProjectTask && (
                      <button
                        type="button"
                        className="btn-secondary"
                        onClick={() => onOpenProjectTask(selectedEnv.project_id, selectedEnv.project_task_id)}
                      >
                        <FolderKanban size={14} /> {tr("Projekt megnyitása", "Open Project")}
                      </button>
                    )}
                    <button type="button" className="btn-secondary" onClick={() => setMode("home")}>
                      {tr("Vissza a kezdőlapra", "Back to Home")}
                    </button>
                  </div>
                </div>
              ) : (
                <>
                  <h3>{tr("4. Lépés — Ellenőrizd az adatokat és véglegesítsd", "Step 4 — Review and Complete")}</h3>
                  <div className="sp-wiz-receipt">
                    <div>
                      <span className="muted-sm">{tr("Dokumentum", "Document")}</span>
                      <strong>{selectedEnv.title}</strong>
                    </div>
                    <div>
                      <span className="muted-sm">{tr("PDF fájl", "PDF file")}</span>
                      <strong>{selectedEnv.source_file_name || tr("Csak adatlap", "Metadata only")}</strong>
                    </div>
                    <div>
                      <span className="muted-sm">{tr("Aláírók", "Signers")}</span>
                      <strong>
                        {selectedEnv.signers.length > 0
                          ? selectedEnv.signers.map((s) => s.name).join(", ")
                          : tr("Saját Digital ID aláírás", "Self Digital ID Signature")}
                      </strong>
                    </div>
                    <div>
                      <span className="muted-sm">{tr("Mezők / Szint", "Fields / Level")}</span>
                      <strong>{`${selectedEnv.fields.length} · ${selectedEnv.requested_level.toUpperCase()}`}</strong>
                    </div>
                  </div>

                  {dapConflict && (
                    <div className="signpass-legal-banner is-danger" style={{ marginTop: 12 }}>
                      <AlertTriangle size={16} />
                      <span>
                        {tr(
                          "A DÁP B2C céges tiltás miatt válts más szolgáltatóra a 2. lépésben.",
                          "Blocked by DÁP company guardrail — change provider in Step 2."
                        )}
                      </span>
                    </div>
                  )}

                  <div className="signpass-legal-banner" style={{ marginTop: 12 }}>
                    <KeyRound size={16} />
                    <span>
                      {tr(
                        "A 0 Ft-os SkillPass Digital ID azonnali helyi ECDSA-P256 kriptográfiai PAdES aláírást helyez el a PDF-be (SES/AdES), és automatikusan szinkronizálja a FilePass Sync mappába.",
                        "Free SkillPass Digital ID embeds an instant ECDSA-P256 cryptographic PAdES seal directly into the PDF (SES/AdES) and syncs to FilePass Sync."
                      )}
                    </span>
                  </div>

                  <div className="sp-wiz-final-cta">
                    <button
                      type="button"
                      className="btn-primary"
                      style={{ padding: "12px 20px", fontSize: 14 }}
                      disabled={busy || dapConflict}
                      onClick={() => void handleFinishSignLocal()}
                    >
                      <Award size={16} />{" "}
                      {tr("Aláírás most (0 Ft PAdES)", "Sign Now (Free PAdES)")}
                    </button>

                    {(audience === "others" || selectedEnv.signers.length > 0) && (
                      <button
                        type="button"
                        className="btn-secondary"
                        style={{ padding: "12px 18px", fontSize: 14 }}
                        disabled={busy || dapConflict}
                        onClick={() => void handleFinishSendEnvelope()}
                      >
                        <Send size={16} />{" "}
                        {tr("Küldés az aláíróknak", "Send to Signers")}
                      </button>
                    )}

                    <button
                      type="button"
                      className="btn-xs"
                      onClick={async () => {
                        await api.signpassCraftOpenPdf(selectedEnv.id);
                        onNotify?.(tr("PdfCraft elindítva.", "Launched PdfCraft."));
                      }}
                    >
                      <Sparkles size={13} /> {tr("PdfCraft előnézet", "Open in PdfCraft")}
                    </button>
                  </div>
                </>
              )}
            </div>
          )}

          {/* Wizard Footer Nav */}
          <div className="sp-wiz-footer">
            <button
              type="button"
              className="btn-secondary"
              onClick={() => {
                if (wizStep === 1) setMode("home");
                else setWizStep((s) => Math.max(1, s - 1) as WizardStep);
              }}
            >
              <ArrowLeft size={14} /> {wizStep === 1 ? tr("Mégse", "Cancel") : tr("Előző lépés", "Back")}
            </button>
            {wizStep < 4 && (
              <button
                type="button"
                className="btn-primary"
                disabled={busy}
                onClick={() => void handleWizardNext()}
              >
                {tr("Következő lépés", "Next Step")} <ArrowRight size={14} />
              </button>
            )}
          </div>
        </div>
      )}

      {/* MODE 3: CLEAN ORGANIZED TOOLS & SETTINGS */}
      {mode === "tools" && (
        <div className="sp-wiz-tools">
          <div className="sp-pill-tabs" style={{ marginBottom: 12 }}>
            {(
              [
                ["verify", tr("PDF Ellenőrző (Verify)", "Verify PDF")],
                ["digital_id", tr("0 Ft Digital ID", "Free Digital ID")],
                ["providers", tr("Szolgáltatók (11)", "Providers (11)")],
                ["templates", tr("Sablonok & Tömeges küldés", "Templates & Bulk")],
              ] as Array<[ToolsSubTab, string]>
            ).map(([tid, tlabel]) => (
              <button
                key={tid}
                type="button"
                className={`sp-pill-tab ${toolsTab === tid ? "active" : ""}`}
                onClick={() => setToolsTab(tid)}
              >
                {tlabel}
              </button>
            ))}
            {onOpenRolePass && (
              <button type="button" className="sp-pill-tab" onClick={onOpenRolePass}>
                {tr("RolePass jogosultságok", "RolePass Rules")}
              </button>
            )}
          </div>

          {toolsTab === "verify" && (
            <div className="sp-surface-card">
              <h3>{tr("Offline PDF Aláírás-Ellenőrző (Verify)", "Offline PDF Signature Verifier")}</h3>
              <p className="muted-sm">
                {tr(
                  "Ellenőrzi a ByteRange épségét, a CMS kriptográfiai aláírást, a DocMDP lezárást és a Shadow Attack kockázatokat.",
                  "Verifies ByteRange integrity, CMS cryptographic signatures, DocMDP lock, and Shadow Attack risks offline."
                )}
              </p>
              <div className="signpass-action-cluster">
                <label className="btn-primary signpass-upload-label">
                  <FileCheck2 size={14} /> {tr("PDF feltöltése ellenőrzéshez", "Choose PDF to Verify")}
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
                    {trf("Kijelölt ellenőrzése: {0}", "Verify: {0}", [selectedEnv.title])}
                  </button>
                )}
              </div>
              {verifyReport && (
                <div className="signpass-verify-card" style={{ marginTop: 12 }}>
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
                            [s.digest_matches ? "OK" : "FAIL", s.signature_valid ? "OK" : "FAIL", s.doc_mdp_permission ?? "-"]
                          )}
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {toolsTab === "digital_id" && (
            <div className="sp-surface-card">
              <h3>{tr("SkillPass Digital ID (0 Ft helyi ECDSA-P256)", "SkillPass Digital ID (Free local ECDSA-P256)")}</h3>
              <div className="signpass-form-stack">
                <div className="signpass-inline-row">
                  <input
                    type="text"
                    className="text-input"
                    value={certCn}
                    onChange={(e) => setCertCn(e.target.value)}
                    placeholder={tr("Aláíró teljes neve (CN)…", "Signer full name (CN)…")}
                    aria-label={tr("Tanúsítvány neve", "Certificate common name")}
                  />
                  <input
                    type="text"
                    className="text-input"
                    value={certOrg}
                    onChange={(e) => setCertOrg(e.target.value)}
                    placeholder={tr("Cég / Szervezet (opcionális)", "Organization (optional)")}
                    aria-label={tr("Szervezet", "Organization")}
                  />
                  <input
                    type="email"
                    className="text-input"
                    value={certEmail}
                    onChange={(e) => setCertEmail(e.target.value)}
                    placeholder={tr("E-mail cím", "Email")}
                    aria-label={tr("E-mail", "Email")}
                  />
                </div>
                <label className="signpass-check-row">
                  <input type="checkbox" checked={certInstallOs} onChange={(e) => setCertInstallOs(e.target.checked)} />
                  <span>{tr("Telepítés az OS kulcskarikára is", "Also install in OS Keystore")}</span>
                </label>
                <button type="button" className="btn-primary" onClick={() => void handleGenerateDigitalId()} disabled={busy}>
                  <KeyRound size={14} /> {tr("Új 0 Ft Digital ID generálása", "Generate Free Digital ID")}
                </button>
              </div>
              <div className="signpass-list" style={{ marginTop: 12 }}>
                {certs.map((c) => (
                  <div key={c.id} className="signpass-signer-row">
                    <div style={{ flex: 1 }}>
                      <strong>{c.label}</strong> ({c.algorithm}) · <code>{c.sha256_fingerprint.slice(0, 14)}…</code>
                    </div>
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
            </div>
          )}

          {toolsTab === "providers" && (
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
                            {p.has_secret ? tr("PQ Vaultban tárolva ✓", "In PQ Vault ✓") : tr("Nincs kulcs", "No key")}
                          </div>
                        </div>
                        <span className={`signpass-status-pill tone-${p.enabled ? "ok" : "muted"}`}>
                          {p.enabled ? tr("Aktív", "Enabled") : tr("Inaktív", "Disabled")}
                        </span>
                      </div>
                      <div className="signpass-action-cluster">
                        <button
                          type="button"
                          className="btn-secondary"
                          onClick={() => {
                            setEditProvider(p);
                            setProviderSecretInput("");
                          }}
                        >
                          {tr("Beállítás", "Configure")}
                        </button>
                        <button
                          type="button"
                          className="btn-xs"
                          onClick={() => setOpenGuideId((cur) => (cur === p.id ? "" : p.id))}
                        >
                          {openGuideId === p.id ? <ChevronUp size={12} /> : <ChevronDown size={12} />} {tr("Útmutató", "Guide")}
                        </button>
                      </div>
                      {openGuideId === p.id && (
                        <div className="signpass-guide-box muted-sm">
                          {isAdobe
                            ? tr("Adobe Developer Console (eu1/eu2) OAuth · Callback: https://app.skillpass.space/api/v1/signpass/oauth/adobe_sign/callback", "Adobe Developer Console (eu1/eu2) OAuth")
                            : tr("Add meg az API végpontot és a PQ Vaultba mentett kulcsot.", "Enter API base URL and PQ Vault secret.")}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>

              {editProvider && (
                <div className="sp-surface-card" style={{ marginTop: 12 }}>
                  <div className="signpass-section-head">
                    <h4>{editProvider.display_name}</h4>
                    <button type="button" className="btn-xs" onClick={() => setEditProvider(null)}>×</button>
                  </div>
                  <div className="signpass-form-stack">
                    <input
                      type="text"
                      className="text-input"
                      value={editProvider.base_url}
                      onChange={(e) => setEditProvider({ ...editProvider, base_url: e.target.value })}
                      placeholder={tr("API Base URL", "API Base URL")}
                      aria-label={tr("Szolgáltató URL", "Provider URL")}
                    />
                    <div className="signpass-inline-row">
                      <input
                        type="text"
                        className="text-input"
                        value={editProvider.region_shard}
                        onChange={(e) => setEditProvider({ ...editProvider, region_shard: e.target.value })}
                        placeholder={tr("Régió (pl. eu1)", "Region (e.g. eu1)")}
                        aria-label={tr("Régió", "Region")}
                      />
                      <input
                        type="text"
                        className="text-input"
                        value={editProvider.oauth_client_id}
                        onChange={(e) => setEditProvider({ ...editProvider, oauth_client_id: e.target.value })}
                        placeholder={tr("Client ID / Felhasználó", "Client ID")}
                        aria-label={tr("Client ID", "Client ID")}
                      />
                    </div>
                    <input
                      type="password"
                      className="text-input"
                      value={providerSecretInput}
                      onChange={(e) => setProviderSecretInput(e.target.value)}
                      placeholder={tr("API kulcs / OAuth Secret (PQ Vaultba titkosítva)…", "API Key / Secret (PQ Vault encrypted)…")}
                      aria-label={tr("API kulcs", "API Key")}
                    />
                    {editProvider.kind === "adobe_sign" && (
                      <label className="signpass-check-row">
                        <input
                          type="checkbox"
                          checked={editProvider.gdpr_external_opt_in}
                          onChange={(e) => setEditProvider({ ...editProvider, gdpr_external_opt_in: e.target.checked })}
                        />
                        <span>
                          {tr(
                            "Elfogadom a GDPR 25(2) külső adattovábbítást az Adobe Acrobat Sign felé.",
                            "I accept external GDPR Art. 25(2) transfer to Adobe Acrobat Sign."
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
                      <span>{tr("Szolgáltató aktív", "Provider enabled")}</span>
                    </label>
                    <div className="signpass-action-cluster">
                      <button
                        type="button"
                        className="btn-primary"
                        onClick={async () => {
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
                          await loadAll();
                        }}
                      >
                        {tr("Mentés PQ Vaultba", "Save to PQ Vault")}
                      </button>
                      {editProvider.kind === "adobe_sign" && editProvider.oauth_client_id && (
                        <button
                          type="button"
                          className="btn-secondary"
                          onClick={async () => {
                            const r = await api.signpassAdobeOauthStart(
                              editProvider.region_shard || "eu1",
                              editProvider.oauth_client_id
                            );
                            if (onOpenExternalUrl) onOpenExternalUrl(r.authorize_url);
                          }}
                        >
                          <ExternalLink size={13} /> {tr("Adobe OAuth indítása", "Start Adobe OAuth")}
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}

          {toolsTab === "templates" && (
            <div className="signpass-split-grid">
              <div className="sp-surface-card">
                <h3>{tr("Szerződés sablonok", "Contract Templates")}</h3>
                <div className="signpass-form-stack">
                  <input
                    type="text"
                    className="text-input"
                    value={tplName}
                    onChange={(e) => setTplName(e.target.value)}
                    placeholder={tr("Sablon neve…", "Template name…")}
                    aria-label={tr("Sablon neve", "Template name")}
                  />
                  <textarea
                    className="text-input"
                    rows={3}
                    value={tplBody}
                    onChange={(e) => setTplBody(e.target.value)}
                    placeholder={tr("Szöveg {{ceg_nev}} változóval…", "Text with {{company}} variable…")}
                    aria-label={tr("Sablon szöveg", "Template body")}
                  />
                  <div className="muted-sm">
                    {trf("Észlelt változók: {0}", "Variables: {0}", [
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
                <div className="signpass-list" style={{ marginTop: 10 }}>
                  {templates.map((tpl) => (
                    <div key={tpl.id} className="signpass-signer-row">
                      <div style={{ flex: 1 }}>
                        <strong>{tpl.name}</strong>
                        <div className="muted-sm">
                          <code>{interpolateSignTemplate(tpl.body_markdown.slice(0, 60), { ceg_nev: "SuperSkiller ZRt." })}…</code>
                        </div>
                      </div>
                      <button
                        type="button"
                        className="btn-xs"
                        onClick={() => {
                          startFreshWizard("others");
                          setDraftTemplateId(tpl.id);
                          setDraftTitle(tpl.name);
                        }}
                      >
                        {tr("Használat", "Use")}
                      </button>
                    </div>
                  ))}
                </div>
              </div>

              <div className="sp-surface-card">
                <h3>{tr("Tömeges küldés (CSV)", "Bulk Send (CSV)")}</h3>
                <div className="signpass-form-stack">
                  <select
                    className="lang-select"
                    value={bulkTplId}
                    onChange={(e) => setBulkTplId(e.target.value)}
                    aria-label={tr("Tömeges küldés sablon", "Bulk template")}
                  >
                    {templates.map((tpl) => (
                      <option key={tpl.id} value={tpl.id}>
                        {tpl.name}
                      </option>
                    ))}
                  </select>
                  <textarea
                    className="text-input"
                    rows={4}
                    value={bulkCsvText}
                    onChange={(e) => setBulkCsvText(e.target.value)}
                    aria-label={tr("Tömeges CSV lista", "Bulk CSV")}
                  />
                  <button
                    type="button"
                    className="btn-primary"
                    onClick={async () => {
                      const rows = parseBulkSignersCsv(bulkCsvText);
                      if (!bulkTplId || rows.length === 0) return;
                      const res = await api.signpassBulkSend({ template_id: bulkTplId, rows });
                      onNotify?.(
                        trf("{0} boríték előkészítve, {1} kihagyva/blokkolva.", "Created {0}, skipped {1}.", [
                          res.created_count,
                          res.failed_rows.length,
                        ])
                      );
                      await loadAll();
                    }}
                  >
                    <Send size={14} /> {tr("Tömeges előkészítés", "Bulk Prepare")}
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Hand-drawn Signature Pad Modal (`perfect-freehand`) */}
      {sigPadOpen && (
        <div className="modal-backdrop" onClick={() => setSigPadOpen(false)}>
          <div className="modal-box" onClick={(e) => e.stopPropagation()} style={{ maxWidth: 460 }}>
            <div className="modal-head">
              <h3>{tr("Kézírásos aláírás rajzolása", "Draw Signature")}</h3>
              <button type="button" className="icon-btn" onClick={() => setSigPadOpen(false)}>×</button>
            </div>
            <div className="modal-body">
              <input
                type="text"
                className="text-input"
                value={sigLabel}
                onChange={(e) => setSigLabel(e.target.value)}
                placeholder={tr("Név (pl. Saját aláírás)", "Label")}
                aria-label={tr("Aláírás neve", "Signature label")}
              />
              <svg
                className="signpass-sig-pad"
                viewBox="0 0 360 120"
                style={{ marginTop: 10, width: "100%", height: 130 }}
                onPointerDown={(e) => {
                  const box = e.currentTarget.getBoundingClientRect();
                  const pt: [number, number, number] = [
                    ((e.clientX - box.left) / box.width) * 360,
                    ((e.clientY - box.top) / box.height) * 120,
                    e.pressure || 0.5,
                  ];
                  setSigPoints([pt]);
                }}
                onPointerMove={(e) => {
                  if (e.buttons !== 1) return;
                  const box = e.currentTarget.getBoundingClientRect();
                  const pt: [number, number, number] = [
                    ((e.clientX - box.left) / box.width) * 360,
                    ((e.clientY - box.top) / box.height) * 120,
                    e.pressure || 0.5,
                  ];
                  setSigPoints((prev) => [...prev, pt]);
                }}
                onPointerUp={() => {
                  if (sigPoints.length > 0) {
                    setSigStrokes((prev) => [...prev, sigPoints]);
                    setSigPoints([]);
                  }
                }}
              >
                {[...sigStrokes, ...(sigPoints.length > 0 ? [sigPoints] : [])].map((stPts, idx) => (
                  <path
                    key={idx}
                    d={getSvgPathFromStroke(
                      getStroke(stPts, { size: 6, thinning: 0.5, smoothing: 0.5, streamline: 0.5 })
                    )}
                    fill="#0f172a"
                  />
                ))}
              </svg>
            </div>
            <div className="modal-actions">
              <button
                type="button"
                className="btn-secondary"
                onClick={() => {
                  setSigPoints([]);
                  setSigStrokes([]);
                }}
              >
                {tr("Törlés", "Clear")}
              </button>
              <button type="button" className="btn-primary" onClick={() => void handleSaveFreehandStamp()}>
                {tr("Mentés", "Save")}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
