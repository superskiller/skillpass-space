import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import * as pdfjsLib from "pdfjs-dist";
import pdfWorkerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import { getStroke } from "perfect-freehand";
import { PDFDocument, StandardFonts, degrees, rgb } from "pdf-lib";
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Award,
  Bell,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Copy,
  ExternalLink,
  Eye,
  FileCheck2,
  FileSignature,
  FolderKanban,
  FolderOpen,
  Image as ImageIcon,
  KeyRound,
  Link2,
  Mail,
  MessageSquare,
  PenTool,
  Plus,
  RefreshCw,
  Search,
  Send,
  Settings2,
  Sparkles,
  Trash2,
  Type,
  Upload,
  UserCheck,
  Users,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { api } from "../api/client";
import { AiActArt50Banner } from "./AiActComplianceKit";
import { SignPassVoiceConsentCard } from "./SignPassVoiceConsentCard";
import { useI18n } from "../i18n/I18nContext";
import type {
  CompanyDto,
  ConnectChannelDto,
  ContactDto,
  ProjectDto,
  SignPassAuthPolicy,
  SignPassEnvelopeDto,
  SignPassFieldDto,
  SignPassFieldType,
  SignPassLegalCapacity,
  SignPassLevel,
  SignPassProviderConfigDto,
  SignPassReminderConfigDto,
  SignPassSignerDto,
  SignPassStampDto,
  SignPassStateResponseDto,
  SignPassVerifyReportDto,
  SkillPassSessionStatusDto,
  TalkChannelDto,
} from "../types/api";
import {
  extractTemplateVariables,
  hasDapCompanyConflict,
  interpolateSignTemplate,
  normalizeFieldRect,
  parseBulkSignersCsv,
} from "../utils/signpassHelpers";
import { readViewCache, writeViewCache } from "../utils/viewCache";
import { AppIconBadge } from "../utils/appIcons";
import { ModuleSkeleton } from "./ModuleSkeleton";
import { SaveActionButton, saveContentToDisk } from "./SaveActionButton";

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

type SignPassMode = "home" | "wizard" | "tools";
type WizardStep = 1 | 2 | 3 | 4;
type ToolsSubTab = "signatures" | "verify" | "digital_id" | "providers" | "templates" | "reminders";
type HomeFilterTab = "all" | "drafts" | "inbox" | "sent" | "completed" | "templates";
type SigningAudience = "self" | "me_and_others" | "others";
type SigPadTab = "draw" | "type" | "upload";
type ResizeHandle = "se" | "nw" | "e" | "s";

interface SignPassViewProps {
  authStatus?: SkillPassSessionStatusDto | null;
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

const INK_COLORS = [
  { id: "#0f172a", hu: "Fekete tinta", en: "Black Ink" },
  { id: "#1e3a8a", hu: "Éjkék tinta", en: "Navy Ink" },
  { id: "#2563eb", hu: "Királykék", en: "Royal Blue" },
];

const TYPED_SIG_STYLES = [
  { id: "cursive", name: "Script", font: "'Brush Script MT', 'Segoe Script', cursive", weight: "400", style: "italic" },
  { id: "classic", name: "Serif", font: "'Georgia', 'Times New Roman', serif", weight: "600", style: "italic" },
  { id: "modern", name: "Clean", font: "'Trebuchet MS', 'Helvetica Neue', sans-serif", weight: "600", style: "normal" },
  { id: "mono", name: "Monogram", font: "'Courier New', monospace", weight: "700", style: "normal" },
];

const SIGNPASS_CACHE_KEY = "signpass_v2";
const DEFAULT_STAMP_KEY = "skillpass_signpass_default_stamp_id";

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

function escapeXml(str: string): string {
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function toWinAnsiSafe(input: string): string {
  const map: Record<string, string> = {
    ő: "ö",
    Ő: "Ö",
    ű: "ü",
    Ű: "Ü",
    č: "c",
    Č: "C",
    š: "s",
    Š: "S",
    ž: "z",
    Ž: "Z",
    ć: "c",
    Ć: "C",
    đ: "d",
    Đ: "D",
    ă: "a",
    Ă: "A",
    â: "a",
    Â: "A",
    î: "i",
    Î: "I",
    ș: "s",
    Ș: "S",
    ţ: "t",
    Ţ: "T",
    ț: "t",
    Ț: "T",
    ğ: "g",
    Ğ: "G",
    ş: "s",
    Ş: "S",
    ı: "i",
    İ: "I",
    ľ: "l",
    Ľ: "L",
    ť: "t",
    Ť: "T",
    ň: "n",
    Ň: "N",
    ř: "r",
    Ř: "R",
  };
  return Array.from(input || "")
    .map((ch) => {
      if (map[ch]) return map[ch];
      const code = ch.charCodeAt(0);
      return code >= 32 && code <= 255 ? ch : " ";
    })
    .join("");
}

function stampPreviewSrc(stamp: SignPassStampDto | null | undefined): string {
  if (!stamp) return "";
  if (stamp.png_data_url && stamp.png_data_url.startsWith("data:")) {
    return stamp.png_data_url;
  }
  if (stamp.svg_data && stamp.svg_data.trim().startsWith("<svg")) {
    return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(stamp.svg_data)}`;
  }
  return "";
}

async function renderStampToPngBytes(
  stamp: SignPassStampDto,
  targetW = 420,
  targetH = 140
): Promise<Uint8Array | null> {
  const src = stampPreviewSrc(stamp);
  if (!src) return null;
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      try {
        const c = document.createElement("canvas");
        c.width = Math.max(320, Math.round(targetW));
        c.height = Math.max(100, Math.round(targetH));
        const ctx = c.getContext("2d");
        if (!ctx) {
          resolve(null);
          return;
        }
        ctx.clearRect(0, 0, c.width, c.height);
        const scale = Math.min(c.width / (img.width || c.width), c.height / (img.height || c.height));
        const drawW = (img.width || c.width) * scale;
        const drawH = (img.height || c.height) * scale;
        ctx.drawImage(img, (c.width - drawW) / 2, (c.height - drawH) / 2, drawW, drawH);
        c.toBlob((blob) => {
          if (!blob) {
            resolve(null);
            return;
          }
          blob
            .arrayBuffer()
            .then((ab) => resolve(new Uint8Array(ab)))
            .catch(() => resolve(null));
        }, "image/png");
      } catch {
        resolve(null);
      }
    };
    img.onerror = () => resolve(null);
    img.src = src;
  });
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
      return { label: tr("Kiküldve · Várakozik", "Sent · Awaiting"), tone: "info" };
    case "ready_for_review":
      return { label: tr("Áttekintésre kész", "Ready for Review"), tone: "warn" };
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
  authStatus,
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

  const [mode, setMode] = useState<SignPassMode>("home");
  const [wizStep, setWizStep] = useState<WizardStep>(1);
  const [toolsTab, setToolsTab] = useState<ToolsSubTab>("signatures");
  const [homeFilter, setHomeFilter] = useState<HomeFilterTab>("all");
  const [audience, setAudience] = useState<SigningAudience>("self");

  const [searchQ, setSearchQ] = useState("");
  const [selectedId, setSelectedId] = useState<string>(cached?.store.envelopes[0]?.id || "");
  const [projects, setProjects] = useState<ProjectDto[]>([]);
  const [contacts, setContacts] = useState<ContactDto[]>([]);
  const [companies, setCompanies] = useState<CompanyDto[]>([]);
  const [talkChannels, setTalkChannels] = useState<TalkChannelDto[]>([]);
  const [connectChannels, setConnectChannels] = useState<ConnectChannelDto[]>([]);

  // Step 1: Document
  const [draftTitle, setDraftTitle] = useState("");
  const [draftProjectId, setDraftProjectId] = useState("");
  const [draftTemplateId, setDraftTemplateId] = useState("");
  const [pendingPdfFile, setPendingPdfFile] = useState<File | null>(null);
  const [dragOver, setDragOver] = useState(false);

  // Step 2: Signers, Provider & Delivery Channels
  const [draftProviderId, setDraftProviderId] = useState("prov_skillpass_digital_id");
  const [draftLevel, setDraftLevel] = useState<SignPassLevel>("ades");
  const [draftAuthPolicy, setDraftAuthPolicy] = useState<SignPassAuthPolicy>("skillpass_preferred");
  const [signerName, setSignerName] = useState("");
  const [signerEmail, setSignerEmail] = useState("");
  const [signerCapacity, setSignerCapacity] = useState<SignPassLegalCapacity>("personal");
  const [showContactsDrawer, setShowContactsDrawer] = useState(false);
  const [deliveryMethods, setDeliveryMethods] = useState<string[]>(["link_file"]);
  const [deliveryTalkId, setDeliveryTalkId] = useState("");
  const [deliveryConnectId, setDeliveryConnectId] = useState("");
  const [deliveryMessage, setDeliveryMessage] = useState("");

  // Step 3: Interactive PDF Studio (Draggable + Resizable)
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const overlayRef = useRef<HTMLDivElement | null>(null);
  const step4CanvasRef = useRef<HTMLCanvasElement | null>(null);
  const pdfRenderStateRef = useRef<
    WeakMap<HTMLCanvasElement, { task: pdfjsLib.RenderTask | null; seq: number }>
  >(new WeakMap());
  const [pdfPageCount, setPdfPageCount] = useState(1);
  const [pdfPageIdx, setPdfPageIdx] = useState(0);
  const [pdfZoom, setPdfZoom] = useState(1);
  const [step4Zoom, setStep4Zoom] = useState(1);
  const [pdfRenderErr, setPdfRenderErr] = useState("");
  const [step4RenderErr, setStep4RenderErr] = useState("");
  const [activeToolFieldType, setActiveToolFieldType] = useState<SignPassFieldType>("signature");
  const [activeToolSignerId, setActiveToolSignerId] = useState("");
  const [selectedFieldId, setSelectedFieldId] = useState("");
  const [localFields, setLocalFields] = useState<SignPassFieldDto[]>([]);
  const [showCryptoCaption, setShowCryptoCaption] = useState(true);
  const [defaultStampId, setDefaultStampId] = useState<string>(
    () => localStorage.getItem(DEFAULT_STAMP_KEY) || ""
  );

  const dragOpRef = useRef<{
    kind: "move" | "resize";
    handle?: ResizeHandle;
    fieldId: string;
    startX: number;
    startY: number;
    origX: number;
    origY: number;
    origW: number;
    origH: number;
    moved: boolean;
  } | null>(null);
  const localFieldsRef = useRef<SignPassFieldDto[]>([]);
  const suppressNextCanvasClickRef = useRef(false);

  // Step 4: Completion & Delivery Receipt
  const [verifyReport, setVerifyReport] = useState<SignPassVerifyReportDto | null>(null);
  const [sendReceipt, setSendReceipt] = useState<{
    message: string;
    results: Array<{ method: string; target: string; ok: boolean; detail: string }>;
    mailtoUrl?: string | null;
    archivePath?: string;
    signPortalUrl?: string;
  } | null>(null);
  const [selfSealDone, setSelfSealDone] = useState(false);
  const [step4ForwardOpen, setStep4ForwardOpen] = useState(false);

  // Self-Signature Creator Modal (Draw / Type / Upload)
  const [sigPadOpen, setSigPadOpen] = useState(false);
  const [sigPadTab, setSigPadTab] = useState<SigPadTab>("draw");
  const [sigInkColor, setSigInkColor] = useState("#1e3a8a");
  const [sigPoints, setSigPoints] = useState<Array<[number, number, number]>>([]);
  const [sigStrokes, setSigStrokes] = useState<Array<Array<[number, number, number]>>>([]);
  const [sigLabel, setSigLabel] = useState("");
  const [typedSigName, setTypedSigName] = useState("");
  const [typedSigStyleIdx, setTypedSigStyleIdx] = useState(0);

  // Tools: Digital ID, Providers, Templates
  const [certCn, setCertCn] = useState("");
  const [certOrg, setCertOrg] = useState("");
  const [certEmail, setCertEmail] = useState("");
  const [certInstallOs, setCertInstallOs] = useState(false);
  const [tplName, setTplName] = useState("");
  const [tplBody, setTplBody] = useState("");
  const [bulkTplId, setBulkTplId] = useState("");
  const [bulkCsvText, setBulkCsvText] = useState(
    "name,email,legal_capacity,company_name\nNagy Eszter,eszter@pelda.hu,personal,\nKiss Gábor,gabor@ceg.hu,company,Példa Kft."
  );
  const [editProvider, setEditProvider] = useState<SignPassProviderConfigDto | null>(null);
  const [providerSecretInput, setProviderSecretInput] = useState("");
  const [openGuideId, setOpenGuideId] = useState<string>("");
  const [reminderCfg, setReminderCfg] = useState<SignPassReminderConfigDto>({
    enabled: false,
    remind_after_hours: 48,
    max_reminders: 3,
    connect_channel_id: "",
    custom_message: "",
  });
  const [savingReminders, setSavingReminders] = useState(false);

  const selfUserName = useMemo(
    () =>
      authStatus?.user?.name ||
      authStatus?.user?.preferred_username ||
      authStatus?.user?.email?.split("@")[0] ||
      tr("Saját aláírás", "My Signature"),
    [authStatus, tr]
  );
  const selfUserEmail = useMemo(
    () => authStatus?.user?.email || "user@skillpass.local",
    [authStatus]
  );

  const loadAll = useCallback(async () => {
    try {
      const [res, prj, cnt, cmp, tChs, cChs] = await Promise.all([
        api.signpassState(),
        api.listProjects().catch(() => [] as ProjectDto[]),
        api.listContacts().catch(() => [] as ContactDto[]),
        api.listCompanies().catch(() => [] as CompanyDto[]),
        api.listTalkChannels().catch(() => [] as TalkChannelDto[]),
        api.listConnectChannels().catch(() => [] as ConnectChannelDto[]),
      ]);
      setData(res);
      writeViewCache(SIGNPASS_CACHE_KEY, res);
      setProjects(prj);
      setContacts(cnt);
      setCompanies(cmp);
      setTalkChannels(tChs);
      setConnectChannels(cChs);
      if (tChs.length > 0 && !deliveryTalkId) setDeliveryTalkId(tChs[0].id);
      if (cChs.length > 0 && !deliveryConnectId) setDeliveryConnectId(cChs[0].id);
      if (res.store.templates.length > 0 && !bulkTplId) setBulkTplId(res.store.templates[0].id);
      if (res.store.reminder_config) {
        setReminderCfg(res.store.reminder_config);
      } else if (cChs.length > 0 && !reminderCfg.connect_channel_id) {
        setReminderCfg((prev) => ({ ...prev, connect_channel_id: cChs[0].id }));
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
  }, [bulkTplId, deliveryConnectId, deliveryTalkId, onNotify, trf]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  useEffect(() => {
    if (!typedSigName && selfUserName) setTypedSigName(selfUserName);
    if (!certCn && selfUserName) setCertCn(selfUserName);
    if (!certEmail && selfUserEmail) setCertEmail(selfUserEmail);
  }, [certCn, certEmail, selfUserEmail, selfUserName, typedSigName]);

  const envelopes = data?.store.envelopes ?? [];
  const providers = data?.store.providers ?? [];
  const templates = data?.store.templates ?? [];
  const certs = data?.store.local_certs ?? [];
  const stamps = data?.store.stamps ?? [];

  const activeStamp: SignPassStampDto | null = useMemo(() => {
    if (stamps.length === 0) return null;
    return stamps.find((s) => s.id === defaultStampId) || stamps[0];
  }, [defaultStampId, stamps]);

  const selectedEnv: SignPassEnvelopeDto | null = useMemo(
    () => envelopes.find((e) => e.id === selectedId) || null,
    [envelopes, selectedId]
  );

  // Sync localFields from envelope when not actively dragging
  useEffect(() => {
    if (!dragOpRef.current) {
      const flds = selectedEnv?.fields || [];
      setLocalFields(flds);
      localFieldsRef.current = flds;
    }
  }, [selectedEnv?.id, selectedEnv?.fields]);

  const isInboxForMe = useCallback(
    (env: SignPassEnvelopeDto) => {
      if (
        env.status === "completed" ||
        env.status === "voided" ||
        env.status === "declined" ||
        env.status === "expired" ||
        env.status === "failed"
      ) {
        return false;
      }
      const sub = (authStatus?.user?.sub || "").toLowerCase();
      const mail = selfUserEmail.toLowerCase();
      return env.signers.some(
        (s) =>
          s.status !== "signed" &&
          (s.email.toLowerCase() === mail || (Boolean(sub) && s.skillpass_sub.toLowerCase() === sub))
      );
    },
    [authStatus?.user?.sub, selfUserEmail]
  );

  const homeCounts = useMemo(() => {
    const drafts = envelopes.filter((e) => e.status === "draft" || e.status === "ready_for_review").length;
    const inbox = envelopes.filter((e) => isInboxForMe(e)).length;
    const sent = envelopes.filter(
      (e) => e.status === "sent" || e.status === "in_progress" || e.status === "partially_signed"
    ).length;
    const completed = envelopes.filter((e) => e.status === "completed").length;
    return {
      all: envelopes.length,
      drafts,
      inbox,
      sent,
      completed,
      templates: templates.length,
    };
  }, [envelopes, isInboxForMe, templates.length]);

  const filteredEnvelopes = useMemo(() => {
    const byTab = envelopes.filter((e) => {
      if (homeFilter === "drafts") return e.status === "draft" || e.status === "ready_for_review";
      if (homeFilter === "inbox") return isInboxForMe(e);
      if (homeFilter === "sent")
        return e.status === "sent" || e.status === "in_progress" || e.status === "partially_signed";
      if (homeFilter === "completed") return e.status === "completed";
      return true;
    });
    const q = searchQ.trim().toLowerCase();
    if (!q) return byTab;
    return byTab.filter(
      (e) =>
        e.title.toLowerCase().includes(q) ||
        e.provider_kind.toLowerCase().includes(q) ||
        e.signers.some((s) => s.name.toLowerCase().includes(q) || s.email.toLowerCase().includes(q))
    );
  }, [envelopes, homeFilter, isInboxForMe, searchQ]);

  const selectDefaultStamp = (stampId: string) => {
    setDefaultStampId(stampId);
    localStorage.setItem(DEFAULT_STAMP_KEY, stampId);
  };

  const startFreshWizard = (targetAudience: SigningAudience) => {
    setSelectedId("");
    setDraftTitle("");
    setDraftProjectId("");
    setDraftTemplateId("");
    setPendingPdfFile(null);
    setAudience(targetAudience);
    setDraftProviderId("prov_skillpass_digital_id");
    setDraftLevel("ades");
    setDraftAuthPolicy("skillpass_preferred");
    setDeliveryMethods(
      targetAudience === "self" ? ["link_file"] : ["link_file", "email_client"]
    );
    setSendReceipt(null);
    setSelfSealDone(false);
    setStep4ForwardOpen(targetAudience !== "self");
    setVerifyReport(null);
    setPdfPageIdx(0);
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
    setDraftAuthPolicy(env.auth_policy || "skillpass_preferred");
    const hasOthers =
      env.signers.length > 1 ||
      (env.signers.length === 1 && env.signers[0].email !== selfUserEmail);
    setAudience(hasOthers ? "me_and_others" : "self");
    setSendReceipt(null);
    setSelfSealDone(env.status === "completed");
    setStep4ForwardOpen(hasOthers);
    setVerifyReport(null);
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
      const cleanName = initialSourceUri.split(/[\\/]/).pop() || "Szerzodes.pdf";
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
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialEnvelopeId, initialSourceUri]);

  useEffect(() => {
    if (selectedEnv && selectedEnv.signers.length > 0 && !activeToolSignerId) {
      setActiveToolSignerId(selectedEnv.signers[0].id);
    }
  }, [activeToolSignerId, selectedEnv]);

  // Serialized PDF page renderer for Step 3 & Step 4 (cancels prior RenderTask cleanly & resets 2D CTM)
  const renderPdfPageToCanvas = useCallback(
    async (
      envId: string,
      pageZeroIdx: number,
      targetCanvas: HTMLCanvasElement | null,
      onErr: (msg: string) => void
    ) => {
      if (!targetCanvas) return;
      let state = pdfRenderStateRef.current.get(targetCanvas);
      if (!state) {
        state = { task: null, seq: 0 };
        pdfRenderStateRef.current.set(targetCanvas, state);
      }
      state.seq += 1;
      const mySeq = state.seq;

      if (state.task) {
        try {
          state.task.cancel();
        } catch {
          // ignore
        }
        await state.task.promise.catch(() => {});
        if (state.seq !== mySeq) return;
      }

      onErr("");
      try {
        const pdfUrl = `${await api.signpassPdfUrl(envId)}&t=${Date.now()}`;
        if (state.seq !== mySeq) return;
        const docTask = pdfjsLib.getDocument({ url: pdfUrl });
        const pdfDoc = await docTask.promise;
        if (state.seq !== mySeq) {
          void docTask.destroy().catch(() => {});
          return;
        }
        const count = pdfDoc.numPages || 1;
        setPdfPageCount(count);
        const safePage = Math.max(1, Math.min(count, pageZeroIdx + 1));
        const page = await pdfDoc.getPage(safePage);
        if (state.seq !== mySeq) {
          void pdfDoc.destroy().catch(() => {});
          return;
        }
        const viewport = page.getViewport({ scale: 1.5 });
        const ctx = targetCanvas.getContext("2d");
        if (!ctx) return;
        targetCanvas.width = viewport.width;
        targetCanvas.height = viewport.height;
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.clearRect(0, 0, targetCanvas.width, targetCanvas.height);

        const renderTask = page.render({ canvasContext: ctx, viewport });
        state.task = renderTask;
        await renderTask.promise;
        if (state.task === renderTask) {
          state.task = null;
        }
      } catch (e) {
        const errName = (e as { name?: string })?.name || "";
        if (errName === "RenderingCancelledException" || state.seq !== mySeq) {
          return;
        }
        onErr(
          trf(
            "PDF előnézet nem érhető el — tölts fel PDF-et az 1. lépésben ({0}).",
            "PDF preview unavailable — upload a PDF in Step 1 ({0}).",
            [String(e)]
          )
        );
      }
    },
    [trf]
  );

  useEffect(() => {
    if (mode !== "wizard" || !selectedEnv) return;
    if (wizStep === 3) {
      void renderPdfPageToCanvas(selectedEnv.id, pdfPageIdx, canvasRef.current, setPdfRenderErr);
    } else if (wizStep === 4) {
      void renderPdfPageToCanvas(selectedEnv.id, pdfPageIdx, step4CanvasRef.current, setStep4RenderErr);
    }
  }, [mode, wizStep, pdfPageIdx, selectedEnv?.id, selectedEnv?.updated_at_ms, renderPdfPageToCanvas]);

  // Global pointer drag/resize handlers for Step 3 fields
  useEffect(() => {
    const onPointerMove = (ev: PointerEvent) => {
      const drag = dragOpRef.current;
      const overlay = overlayRef.current;
      if (!drag || !overlay) return;
      const rect = overlay.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;

      const dx = (ev.clientX - drag.startX) / rect.width;
      const dy = (ev.clientY - drag.startY) / rect.height;
      if (Math.abs(ev.clientX - drag.startX) > 3 || Math.abs(ev.clientY - drag.startY) > 3) {
        drag.moved = true;
      }

      const next = localFieldsRef.current.map((f) => {
        if (f.id !== drag.fieldId) return f;
        if (drag.kind === "move") {
          const x = Math.max(0, Math.min(1 - f.w_norm, Number((drag.origX + dx).toFixed(4))));
          const y = Math.max(0, Math.min(1 - f.h_norm, Number((drag.origY + dy).toFixed(4))));
          return { ...f, x_norm: x, y_norm: y };
        }
        // resize
        let x = drag.origX;
        let y = drag.origY;
        let w = drag.origW;
        let h = drag.origH;
        const minW = 0.08;
        const minH = 0.035;
        if (drag.handle === "se") {
          w = Math.max(minW, Math.min(1 - x, Number((drag.origW + dx).toFixed(4))));
          h = Math.max(minH, Math.min(1 - y, Number((drag.origH + dy).toFixed(4))));
        } else if (drag.handle === "e") {
          w = Math.max(minW, Math.min(1 - x, Number((drag.origW + dx).toFixed(4))));
        } else if (drag.handle === "s") {
          h = Math.max(minH, Math.min(1 - y, Number((drag.origH + dy).toFixed(4))));
        } else if (drag.handle === "nw") {
          const newX = Math.max(0, Math.min(drag.origX + drag.origW - minW, drag.origX + dx));
          const newY = Math.max(0, Math.min(drag.origY + drag.origH - minH, drag.origY + dy));
          w = Number((drag.origW + (drag.origX - newX)).toFixed(4));
          h = Number((drag.origH + (drag.origY - newY)).toFixed(4));
          x = Number(newX.toFixed(4));
          y = Number(newY.toFixed(4));
        }
        return { ...f, x_norm: x, y_norm: y, w_norm: w, h_norm: h };
      });
      localFieldsRef.current = next;
      setLocalFields(next);
    };

    const onPointerUp = () => {
      const drag = dragOpRef.current;
      if (!drag) return;
      const didMove = drag.moved;
      dragOpRef.current = null;
      if (didMove) {
        suppressNextCanvasClickRef.current = true;
        window.setTimeout(() => {
          suppressNextCanvasClickRef.current = false;
        }, 80);
        if (selectedId) {
          void api
            .signpassUpdateEnvelope(selectedId, { fields: localFieldsRef.current })
            .then(() => loadAll())
            .catch((e) => onNotify?.(String(e), true));
        }
      }
    };

    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", onPointerUp);
    window.addEventListener("pointercancel", onPointerUp);
    return () => {
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", onPointerUp);
      window.removeEventListener("pointercancel", onPointerUp);
    };
  }, [loadAll, onNotify, selectedId]);

  const fileToBase64 = async (file: File): Promise<string> => {
    const buf = await file.arrayBuffer();
    const bytes = new Uint8Array(buf);
    let bin = "";
    for (let i = 0; i < bytes.length; i += 0x8000) {
      bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    }
    return btoa(bin);
  };

  const uint8ToBase64 = (bytes: Uint8Array): string => {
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

  const makeSelfSigner = (order = 1): SignPassSignerDto => ({
    id: `sgn_self_${Date.now()}`,
    name: selfUserName,
    email: selfUserEmail,
    phone: "",
    role: "signer",
    legal_capacity: "personal",
    signing_order: order,
    company_id: "",
    company_name: "",
    contact_id: "",
    skillpass_sub: authStatus?.user?.sub || "",
    signing_mode: "sole",
    status: "pending",
    token_hash_sha256: "",
  });

  const handleWizardNext = async () => {
    if (wizStep === 1) {
      const env = await ensureEnvelopeAndUpload();
      if (env) setWizStep(2);
      return;
    }
    if (wizStep === 2) {
      if (selectedEnv) {
        const prov = providers.find((p) => p.id === draftProviderId);
        let nextSigners = [...selectedEnv.signers];
        if (audience === "self") {
          if (nextSigners.length === 0) nextSigners = [makeSelfSigner(1)];
        } else if (audience === "me_and_others") {
          const alreadyHasMe = nextSigners.some(
            (s) => s.email.toLowerCase() === selfUserEmail.toLowerCase() || s.id.startsWith("sgn_self_")
          );
          if (!alreadyHasMe) {
            nextSigners = [makeSelfSigner(1), ...nextSigners.map((s, i) => ({ ...s, signing_order: i + 2 }))];
          }
        }
        await api.signpassUpdateEnvelope(selectedEnv.id, {
          provider_id: prov?.id || "prov_skillpass_digital_id",
          provider_kind: prov?.kind || "skillpass_digital_id",
          requested_level: draftLevel,
          auth_policy: draftAuthPolicy,
          signers: nextSigners,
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

  const addFieldAt = async (
    fType: SignPassFieldType,
    xRaw: number,
    yRaw: number
  ) => {
    if (!selectedEnv) return;
    const wNorm = fType === "signature" || fType === "company_stamp" ? 0.28 : 0.2;
    const hNorm = fType === "signature" || fType === "company_stamp" ? 0.095 : 0.048;
    const box = normalizeFieldRect(xRaw - wNorm / 2, yRaw - hNorm / 2, wNorm, hNorm);
    const fldMeta = WIZARD_FIELD_TOOLS.find((f) => f.id === fType);
    const defaultVal =
      fType === "date_signed"
        ? new Date().toISOString().slice(0, 10)
        : fType === "initials"
          ? selfUserName
              .split(/\s+/)
              .map((w) => w[0] || "")
              .join("")
              .toUpperCase()
              .slice(0, 3)
          : "";
    const newField: SignPassFieldDto = {
      id: `fld_${Date.now()}`,
      signer_id: activeToolSignerId || selectedEnv.signers[0]?.id || "self",
      field_type: fType,
      page_index: pdfPageIdx,
      ...box,
      label: tr(fldMeta?.hu || "Aláírás", fldMeta?.en || "Signature"),
      required: true,
      value: defaultVal,
      regex_pattern: "",
      options: [],
      variable_key: "",
      locked_by_sign: true,
    };
    const nextFields = [...localFieldsRef.current, newField];
    localFieldsRef.current = nextFields;
    setLocalFields(nextFields);
    setSelectedFieldId(newField.id);
    try {
      await api.signpassUpdateEnvelope(selectedEnv.id, { fields: nextFields });
      await loadAll();
    } catch (e) {
      onNotify?.(String(e), true);
    }
  };

  const handlePlaceFieldOnCanvas = async (ev: React.MouseEvent<HTMLDivElement>) => {
    if (suppressNextCanvasClickRef.current) return;
    if (!selectedEnv || !overlayRef.current) return;
    const rect = overlayRef.current.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const xRaw = (ev.clientX - rect.left) / rect.width;
    const yRaw = (ev.clientY - rect.top) / rect.height;
    await addFieldAt(activeToolFieldType, xRaw, yRaw);
  };

  const deleteFieldById = async (fid: string) => {
    if (!selectedEnv) return;
    const updated = localFieldsRef.current.filter((x) => x.id !== fid);
    localFieldsRef.current = updated;
    setLocalFields(updated);
    if (selectedFieldId === fid) setSelectedFieldId("");
    await api.signpassUpdateEnvelope(selectedEnv.id, { fields: updated });
    await loadAll();
  };

  const updateSelectedField = async (patch: Partial<SignPassFieldDto>) => {
    if (!selectedEnv || !selectedFieldId) return;
    const updated = localFieldsRef.current.map((f) =>
      f.id === selectedFieldId ? { ...f, ...patch } : f
    );
    localFieldsRef.current = updated;
    setLocalFields(updated);
    await api.signpassUpdateEnvelope(selectedEnv.id, { fields: updated });
    await loadAll();
  };

  const handleDuplicateField = useCallback(
    async (fid: string) => {
      if (!selectedEnv) return;
      const src = localFieldsRef.current.find((x) => x.id === fid);
      if (!src) return;
      const nextX = Math.max(0, Math.min(1 - src.w_norm, Number((src.x_norm + 0.03).toFixed(4))));
      const nextY = Math.max(0, Math.min(1 - src.h_norm, Number((src.y_norm + 0.03).toFixed(4))));
      const copy: SignPassFieldDto = {
        ...src,
        id: `fld_${Date.now()}_${Math.floor(Math.random() * 1000)}`,
        x_norm: nextX,
        y_norm: nextY,
      };
      const updated = [...localFieldsRef.current, copy];
      localFieldsRef.current = updated;
      setLocalFields(updated);
      setSelectedFieldId(copy.id);
      await api.signpassUpdateEnvelope(selectedEnv.id, { fields: updated });
      await loadAll();
    },
    [loadAll, selectedEnv]
  );

  // Keyboard shortcut: Ctrl/Cmd + D duplicates the currently selected box in Step 3 Studio
  useEffect(() => {
    const onKeyDown = (ev: KeyboardEvent) => {
      if (mode !== "wizard" || wizStep !== 3 || !selectedFieldId) return;
      const tag = (ev.target as HTMLElement | null)?.tagName || "";
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      if ((ev.metaKey || ev.ctrlKey) && ev.key.toLowerCase() === "d") {
        ev.preventDefault();
        void handleDuplicateField(selectedFieldId);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [handleDuplicateField, mode, selectedFieldId, wizStep]);

  // Burns placed signature stamp PNGs & captions onto PDF (rotation-aware) before PAdES seal
  const buildBakedPdfBytes = async (env: SignPassEnvelopeDto): Promise<Uint8Array | null> => {
    const pdfUrl = `${await api.signpassPdfUrl(env.id)}&t=${Date.now()}`;
    const raw = await fetch(pdfUrl).then((r) => r.arrayBuffer());
    const doc = await PDFDocument.load(raw);
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const pages = doc.getPages();
    let stampPngCache: Uint8Array | null = null;
    if (activeStamp) {
      stampPngCache = await renderStampToPngBytes(activeStamp, 420, 140);
    }
    const stampImg = stampPngCache ? await doc.embedPng(stampPngCache) : null;
    const todayIso = new Date().toISOString().slice(0, 10);

    for (const f of env.fields) {
      const p = pages[f.page_index] || pages[0];
      if (!p) continue;
      const pw = p.getWidth();
      const ph = p.getHeight();
      const rot = ((p.getRotation().angle % 360) + 360) % 360;
      const visW = rot === 90 || rot === 270 ? ph : pw;
      const visH = rot === 90 || rot === 270 ? pw : ph;
      const fw = f.w_norm * visW;
      const fh = f.h_norm * visH;
      const drawRot = rot === 270 ? -90 : rot;
      const drawAngle = degrees(drawRot);
      const toPagePt = (lx: number, ly: number): { x: number; y: number } => {
        if (rot === 180) {
          return {
            x: (1 - f.x_norm) * pw - lx,
            y: (f.y_norm + f.h_norm) * ph - ly,
          };
        }
        if (rot === 90) {
          return {
            x: (f.y_norm + f.h_norm) * pw - ly,
            y: f.x_norm * ph + lx,
          };
        }
        if (rot === 270) {
          return {
            x: (1 - f.y_norm - f.h_norm) * pw + ly,
            y: (1 - f.x_norm) * ph - lx,
          };
        }
        return {
          x: f.x_norm * pw + lx,
          y: ph - (f.y_norm + f.h_norm) * ph + ly,
        };
      };

      const signerObj = env.signers.find((s) => s.id === f.signer_id);
      const displayName = toWinAnsiSafe(signerObj?.name || selfUserName);

      if (f.field_type === "signature" || f.field_type === "company_stamp") {
        if (stampImg) {
          const captionReserve = showCryptoCaption ? Math.min(12, fh * 0.26) : 2;
          const imgAreaH = Math.max(10, fh - captionReserve);
          const aspect = stampImg.width / Math.max(1, stampImg.height);
          let dw = fw - 4;
          let dh = dw / aspect;
          if (dh > imgAreaH) {
            dh = imgAreaH;
            dw = dh * aspect;
          }
          const imgPt = toPagePt((fw - dw) / 2, captionReserve + (imgAreaH - dh) / 2);
          p.drawImage(stampImg, {
            x: imgPt.x,
            y: imgPt.y,
            width: dw,
            height: dh,
            rotate: drawAngle,
          });
        } else {
          const boxPt = toPagePt(0, 0);
          p.drawRectangle({
            x: boxPt.x,
            y: boxPt.y,
            width: fw,
            height: fh,
            rotate: drawAngle,
            borderColor: rgb(0.15, 0.39, 0.92),
            borderWidth: 0.9,
            color: rgb(0.95, 0.97, 1),
            opacity: 0.72,
          });
          const lblPt = toPagePt(6, fh / 2 - 2);
          p.drawText(toWinAnsiSafe(f.value || displayName), {
            x: lblPt.x,
            y: lblPt.y,
            size: Math.min(12, Math.max(8, fh * 0.32)),
            font,
            rotate: drawAngle,
            color: rgb(0.06, 0.09, 0.16),
          });
        }
        if (showCryptoCaption) {
          const capPt = toPagePt(3, 2);
          p.drawText(toWinAnsiSafe(`${displayName} | ${todayIso} | SkillPass PAdES`), {
            x: capPt.x,
            y: capPt.y,
            size: 6.5,
            font,
            rotate: drawAngle,
            color: rgb(0.28, 0.33, 0.41),
          });
        }
      } else {
        const textOut =
          f.field_type === "date_signed"
            ? f.value || todayIso
            : f.value || f.label || displayName;
        const txtPt = toPagePt(4, Math.max(3, fh / 2 - 4));
        p.drawText(toWinAnsiSafe(textOut), {
          x: txtPt.x,
          y: txtPt.y,
          size: Math.min(11, Math.max(8, fh * 0.42)),
          font,
          rotate: drawAngle,
          color: rgb(0.06, 0.09, 0.16),
        });
      }
    }
    return doc.save({ useObjectStreams: false });
  };

  const handleFinishSignLocal = async () => {
    if (!selectedEnv) return;
    setBusy(true);
    try {
      // Auto-bake placed visual signatures/fields onto the PDF cleanly
      if (selectedEnv.fields.length > 0) {
        const baked = await buildBakedPdfBytes(selectedEnv);
        if (baked) {
          await api.signpassUploadPdf(
            selectedEnv.id,
            selectedEnv.source_file_name || `${selectedEnv.title}.pdf`,
            uint8ToBase64(baked)
          );
        }
      }

      let certId = certs[0]?.id;
      if (!certId) {
        const genRes = await api.signpassGenerateDigitalId({
          label: tr("Saját 0 Ft SkillPass Digital ID", "My Free SkillPass Digital ID"),
          common_name: selfUserName,
          organization: "",
          email: selfUserEmail,
          install_in_os_store: false, // avoids unexpected OS Keychain password popups
        });
        certId = genRes.cert.id;
      }

      const selfTargetSigner =
        selectedEnv.signers.find(
          (s) => s.email.toLowerCase() === selfUserEmail.toLowerCase() || s.id.startsWith("sgn_self_")
        ) || selectedEnv.signers[0];

      await api.signpassSignLocal(selectedEnv.id, {
        cert_id: certId,
        signer_id: selfTargetSigner?.id,
        signer_name: selfTargetSigner?.name || selfUserName,
      });

      const ver = await api.signpassVerify({ envelope_id: selectedEnv.id }).catch(() => null);
      if (ver) setVerifyReport(ver);
      setSelfSealDone(true);
      await loadAll();
      onNotify?.(
        tr(
          "Dokumentum hitelesítve és aláírva (0 Ft PAdES)!",
          "Document cryptographically signed (Free PAdES)!"
        )
      );
    } catch (e) {
      onNotify?.(String(e), true);
    } finally {
      setBusy(false);
    }
  };

  const handleFinishSendEnvelope = async () => {
    if (!selectedEnv) return;
    const prov = providers.find((p) => p.id === selectedEnv.provider_id);
    const methods = Array.from(
      new Set([
        ...(deliveryMethods.length > 0 ? deliveryMethods : ["link_file"]),
        ...(prov && prov.kind !== "skillpass_digital_id" ? ["qtsp"] : []),
      ])
    );

    if (selectedEnv.signers.length === 0) {
      onNotify?.(
        tr(
          "Kiküldéshez adj hozzá legalább egy címzettet.",
          "Add at least one recipient before sending."
        ),
        true
      );
      return;
    }

    setBusy(true);
    try {
      const res = await api.signpassSendEnvelope(selectedEnv.id, {
        delivery_methods: methods,
        talk_channel_id: deliveryTalkId,
        connect_channel_id: deliveryConnectId,
        custom_message: deliveryMessage,
      });
      setSendReceipt({
        message: res.dispatch.message,
        results: res.delivery_results || [],
        mailtoUrl: res.mailto_url,
        archivePath: res.archive_pdf_path,
        signPortalUrl: res.sign_portal_url,
      });
      await loadAll();
      onNotify?.(
        tr("Aláírási kézbesítés végrehajtva!", "Signing request delivered!")
      );
    } catch (e) {
      onNotify?.(String(e), true);
    } finally {
      setBusy(false);
    }
  };

  const handleDownloadSignedOrActivePdf = async () => {
    if (!selectedEnv) return;
    try {
      const pdfUrl = `${await api.signpassPdfUrl(selectedEnv.id)}&t=${Date.now()}`;
      const blob = await fetch(pdfUrl).then((r) => r.blob());
      const dlUrl = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = dlUrl;
      a.download = `${(selectedEnv.source_file_name || selectedEnv.title).replace(/\.pdf$/i, "")}${
        selectedEnv.status === "completed" ? "_alairt.pdf" : "_signpass.pdf"
      }`;
      a.click();
      URL.revokeObjectURL(dlUrl);
    } catch (e) {
      onNotify?.(String(e), true);
    }
  };

  const handleExportPdfPreview = async () => {
    if (!selectedEnv) return;
    setBusy(true);
    try {
      const saved = await buildBakedPdfBytes(selectedEnv);
      if (!saved) return;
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

  const handleSaveFreehandStamp = async () => {
    const allStrokes = sigPoints.length > 1 ? [...sigStrokes, sigPoints] : sigStrokes;
    if (allStrokes.length === 0) {
      onNotify?.(tr("Rajzolj aláírást a keretbe.", "Draw a signature inside the box."), true);
      return;
    }
    const paths = allStrokes
      .map((pts) => {
        const outline = getStroke(pts, { size: 5.5, thinning: 0.55, smoothing: 0.5, streamline: 0.5 });
        const d = getSvgPathFromStroke(outline);
        return d ? `<path d="${d}" fill="${sigInkColor}" />` : "";
      })
      .join("");
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 360 120">${paths}</svg>`;
    setBusy(true);
    try {
      const created = await api.signpassCreateStamp({
        label: sigLabel.trim() || `${selfUserName} (${tr("Kézírás", "Drawn")})`,
        kind: "handwritten_svg",
        svg_data: svg,
        source_app: "SignPass",
      });
      selectDefaultStamp(created.id);
      setSigPadOpen(false);
      setSigPoints([]);
      setSigStrokes([]);
      setSigLabel("");
      onNotify?.(tr("Saját aláírás elmentve.", "Signature saved."));
      await loadAll();
    } catch (e) {
      onNotify?.(String(e), true);
    } finally {
      setBusy(false);
    }
  };

  const handleSaveTypedStamp = async () => {
    const nm = typedSigName.trim() || selfUserName;
    const styleObj = TYPED_SIG_STYLES[typedSigStyleIdx] || TYPED_SIG_STYLES[0];
    const safeName = escapeXml(nm);
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 360 110"><text x="180" y="68" text-anchor="middle" fill="${sigInkColor}" font-family="${escapeXml(styleObj.font)}" font-size="${styleObj.id === "mono" ? 30 : 38}" font-weight="${styleObj.weight}" font-style="${styleObj.style}">${safeName}</text></svg>`;
    setBusy(true);
    try {
      const created = await api.signpassCreateStamp({
        label: sigLabel.trim() || `${nm} (${styleObj.name})`,
        kind: "typed_svg",
        svg_data: svg,
        source_app: "SignPass",
      });
      selectDefaultStamp(created.id);
      setSigPadOpen(false);
      setSigLabel("");
      onNotify?.(tr("Gépelve elkészített aláírás elmentve.", "Typed signature saved."));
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
      let created: SignPassStampDto;
      if (file.name.toLowerCase().endsWith(".svg")) {
        created = await api.signpassCreateStamp({
          label: file.name.replace(/\.svg$/i, ""),
          kind: "craft_import",
          svg_data: await file.text(),
          source_app: "VectorCraft",
        });
      } else {
        const b64 = await fileToBase64(file);
        created = await api.signpassCreateStamp({
          label: file.name.replace(/\.(png|jpg|jpeg|webp)$/i, ""),
          kind: "craft_import",
          png_data_url: `data:${file.type || "image/png"};base64,${b64}`,
          source_app: "PhotoCraft",
        });
      }
      selectDefaultStamp(created.id);
      setSigPadOpen(false);
      onNotify?.(tr("Aláírás / bélyegző importálva!", "Signature / stamp imported!"));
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
      await loadAll();
    } catch (e) {
      onNotify?.(String(e), true);
    } finally {
      setBusy(false);
    }
  };

  const toggleDeliveryMethod = (m: string) => {
    setDeliveryMethods((prev) =>
      prev.includes(m) ? prev.filter((x) => x !== m) : [...prev, m]
    );
  };

  const selectedField = useMemo(
    () => localFields.find((f) => f.id === selectedFieldId) || null,
    [localFields, selectedFieldId]
  );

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
      {/* Unified Header (.sp-mod-header) */}
      <div className="sp-mod-header">
        <div className="sp-mod-title-group">
          <AppIconBadge appId="signpass" size="lg" />
          <div>
            <h2>{tr("SignPass — Aláírás & Hitelesítés", "SignPass — E-Signing Studio")}</h2>
            <p className="muted-sm">
              {tr(
                "Saját kézírásos aláírás, húzható-méretezhető mezők, helyi 0 Ft PAdES és többcsatornás kiküldés.",
                "Personal signature stamps, draggable & resizable fields, free PAdES sealing, and multi-channel delivery."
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
              {tr("Aláírás Stúdió", "Signing Studio")}
            </button>
            <button
              type="button"
              className={`sp-pill-tab ${mode === "tools" ? "active" : ""}`}
              onClick={() => setMode("tools")}
            >
              <Settings2 size={13} /> {tr("Aláírásaim & Eszközök", "Signatures & Tools")}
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
          <div className="sp-wiz-hero-grid-3">
            <button
              type="button"
              className="sp-wiz-action-card is-primary"
              onClick={() => startFreshWizard("self")}
            >
              <div className="sp-wiz-action-icon">
                <PenTool size={20} />
              </div>
              <div className="sp-wiz-action-text">
                <strong>{tr("Én írom alá (Saját aláírás)", "Sign Myself (Own Signature)")}</strong>
                <span>
                  {tr(
                    "Ráhúzod a saját aláírásodat a PDF-re, átméretezed és 1 kattintással hitelesíted (0 Ft PAdES).",
                    "Place & resize your own signature on the PDF and seal cryptographically in 1 click."
                  )}
                </span>
              </div>
              <ArrowRight size={17} />
            </button>

            <button
              type="button"
              className="sp-wiz-action-card"
              onClick={() => startFreshWizard("me_and_others")}
            >
              <div className="sp-wiz-action-icon is-teal">
                <Users size={20} />
              </div>
              <div className="sp-wiz-action-text">
                <strong>{tr("Én + partnerek is aláírják", "Sign + Request Counter-Sign")}</strong>
                <span>
                  {tr(
                    "Előbb te írod alá, majd kiválasztod hol kapja meg a partner (TalkPass, E-mail, ConnectPass).",
                    "Sign your part first, then pick exact delivery channels for co-signers."
                  )}
                </span>
              </div>
              <ArrowRight size={17} />
            </button>

            <button
              type="button"
              className="sp-wiz-action-card"
              onClick={() => startFreshWizard("others")}
            >
              <div className="sp-wiz-action-icon is-teal">
                <Send size={20} />
              </div>
              <div className="sp-wiz-action-text">
                <strong>{tr("Kiküldés másoknak aláírásra", "Send to Others to Sign")}</strong>
                <span>
                  {tr(
                    "Kijelölöd az aláírási mezőket és szabadon választasz kézbesítési csatornát vagy EU QTSP-t.",
                    "Place signature boxes and choose delivery channel or EU QTSP provider."
                  )}
                </span>
              </div>
              <ArrowRight size={17} />
            </button>
          </div>

          <div className="sp-wiz-stats-bar">
            <div className="sp-wiz-stat-pill">
              <span>{tr("Saját aláírásaim", "My Signatures")}</span>
              <strong>{stamps.length}</strong>
            </div>
            <div className="sp-wiz-stat-pill">
              <span>{tr("Folyamatban / Vázlat", "In Progress / Draft")}</span>
              <strong>{envelopes.filter((e) => e.status !== "completed").length}</strong>
            </div>
            <div className="sp-wiz-stat-pill is-ok">
              <span>{tr("Aláírva & Hitelesítve", "Signed & Sealed")}</span>
              <strong>{envelopes.filter((e) => e.status === "completed").length}</strong>
            </div>
            <button
              type="button"
              className="btn-secondary"
              onClick={() => {
                setSigPadTab("draw");
                setSigPadOpen(true);
              }}
            >
              <PenTool size={13} />{" "}
              {activeStamp
                ? tr("Új saját aláírás hozzáadása", "Add Another Signature")
                : tr("Saját aláírásom beállítása", "Create My Signature")}
            </button>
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
              <div>
                <h3>{tr("Dokumentumaid", "Your Documents")}</h3>
                <div className="sp-pill-tabs" style={{ marginTop: 8 }}>
                  {(
                    [
                      ["all", trf("Mind ({0})", "All ({0})", [homeCounts.all])],
                      ["drafts", trf("Tervezeteim ({0})", "My Drafts ({0})", [homeCounts.drafts])],
                      ["inbox", trf("Nekem aláírásra ({0})", "Needs My Signature ({0})", [homeCounts.inbox])],
                      ["sent", trf("Kiküldve · Folyamatban ({0})", "Sent · In Progress ({0})", [homeCounts.sent])],
                      ["completed", trf("Aláírva & Kész ({0})", "Signed & Done ({0})", [homeCounts.completed])],
                      ["templates", trf("Sablonok ({0})", "Templates ({0})", [homeCounts.templates])],
                    ] as Array<[HomeFilterTab, string]>
                  ).map(([fid, flabel]) => (
                    <button
                      key={fid}
                      type="button"
                      className={`sp-pill-tab ${homeFilter === fid ? "active" : ""}`}
                      onClick={() => setHomeFilter(fid)}
                    >
                      {flabel}
                    </button>
                  ))}
                </div>
              </div>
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

            {homeFilter === "templates" ? (
              templates.length === 0 ? (
                <div className="sp-wiz-empty">
                  <FileSignature size={26} color="#2563eb" />
                  <strong>{tr("Még nincs mentett aláírási sablon", "No saved signing templates yet")}</strong>
                </div>
              ) : (
                <div className="sp-wiz-doc-list" style={{ marginTop: 10 }}>
                  {templates.map((tpl) => (
                    <div key={tpl.id} className="sp-wiz-doc-row">
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <strong>{tpl.name}</strong>
                        <div className="muted-sm" style={{ marginTop: 4 }}>
                          {tpl.description || tpl.category} · {tpl.requested_level.toUpperCase()}
                        </div>
                      </div>
                      <button
                        type="button"
                        className="btn-primary"
                        onClick={() => {
                          startFreshWizard("others");
                          setDraftTemplateId(tpl.id);
                          setDraftTitle(tpl.name);
                        }}
                      >
                        <Plus size={13} /> {tr("Használat", "Use Template")}
                      </button>
                    </div>
                  ))}
                </div>
              )
            ) : filteredEnvelopes.length === 0 ? (
              <div className="sp-wiz-empty">
                <FileSignature size={28} color="#2563eb" />
                <strong>{tr("Nincs megjeleníthető dokumentum ebben a nézetben", "No documents in this view")}</strong>
                <span className="muted-sm">
                  {tr(
                    "Kattints fenn a három kártya egyikére az új aláírás indításához!",
                    "Click one of the cards above to launch the Signing Studio!"
                  )}
                </span>
              </div>
            ) : (
              <div className="sp-wiz-doc-list" style={{ marginTop: 10 }}>
                {filteredEnvelopes.map((env) => {
                  const st = formatStatusLabel(env.status, tr);
                  const isActiveSent =
                    env.status === "sent" ||
                    env.status === "in_progress" ||
                    env.status === "partially_signed";
                  return (
                    <div key={env.id} className="sp-wiz-doc-row">
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                          <strong>{env.title}</strong>
                          <span className={`signpass-status-pill tone-${st.tone}`}>{st.label}</span>
                          {env.source_file_name && <code className="dict-ref">{env.source_file_name}</code>}
                          {(env.reminder_count || 0) > 0 && (
                            <span className="signpass-status-pill tone-warn">
                              <Bell size={11} />{" "}
                              {trf("{0} emlékeztető", "{0} reminders", [env.reminder_count || 0])}
                            </span>
                          )}
                        </div>
                        {env.signers.length > 0 ? (
                          <div className="sp-signer-pills">
                            {env.signers.map((s) => (
                              <span
                                key={s.id}
                                className={`signpass-status-pill tone-${s.status === "signed" ? "ok" : "muted"}`}
                              >
                                {s.status === "signed" ? "✓ " : "⏳ "}
                                {s.name}
                              </span>
                            ))}
                          </div>
                        ) : (
                          <div className="muted-sm" style={{ marginTop: 4 }}>
                            {tr("Saját helyi aláírás", "Self-sign / Draft")}
                            {env.fields.length > 0
                              ? ` · ${trf("{0} mező", "{0} fields", [env.fields.length])}`
                              : ""}
                          </div>
                        )}
                      </div>
                      <div className="signpass-action-cluster">
                        <button
                          type="button"
                          className="btn-primary"
                          onClick={() => openEnvelopeInWizard(env, env.status === "completed" ? 4 : 3)}
                        >
                          {env.status === "completed" ? tr("Előnézet", "Preview") : tr("Folytatás", "Continue")}
                        </button>
                        {isActiveSent && (
                          <button
                            type="button"
                            className="btn-secondary"
                            onClick={async () => {
                              await api.signpassEnvelopeAction(env.id, "remind");
                              onNotify?.(tr("Emlékeztető elküldve.", "Reminder sent."));
                              await loadAll();
                            }}
                          >
                            <Bell size={13} /> {tr("Emlékeztető", "Remind")}
                          </button>
                        )}
                        {env.project_id && onOpenProjectTask && (
                          <button
                            type="button"
                            className="btn-xs"
                            onClick={() => onOpenProjectTask(env.project_id, env.project_task_id)}
                          >
                            <FolderKanban size={13} /> {tr("ProjectPass", "ProjectPass")}
                          </button>
                        )}
                        {env.local_signed_pdf_path && onOpenUriInFilePass && (
                          <button
                            type="button"
                            className="btn-secondary"
                            onClick={() => onOpenUriInFilePass(env.local_signed_pdf_path)}
                          >
                            <FolderOpen size={13} /> {tr("FilePass", "FilePass")}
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

      {/* MODE 2: 4-STEP SIGNING STUDIO */}
      {mode === "wizard" && (
        <div className="sp-wiz-container">
          <div className="sp-wiz-stepper" role="navigation" aria-label={tr("Varázsló lépések", "Wizard steps")}>
            {(
              [
                [1, tr("1. Dokumentum", "1. Document")],
                [2, tr("2. Aláírók & Kézbesítés", "2. Signers & Delivery")],
                [3, tr("3. Aláírás elhelyezése", "3. Place & Resize")],
                [4, tr("4. Előnézet & Aláírás", "4. Preview & Complete")],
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

          {/* Persistent Top Navigation Row so user never searches for Next/Back */}
          <div className="sp-wiz-footer">
            <button
              type="button"
              className="btn-secondary"
              onClick={() => {
                if (wizStep === 1) setMode("home");
                else setWizStep((s) => Math.max(1, s - 1) as WizardStep);
              }}
            >
              <ArrowLeft size={14} /> {wizStep === 1 ? tr("Kezdőlap", "Home") : tr("Előző lépés", "Back")}
            </button>
            <div className="muted-sm">
              {selectedEnv ? `${selectedEnv.title} · ${selectedEnv.source_file_name || ""}` : draftTitle || ""}
            </div>
            {wizStep < 4 ? (
              <button
                type="button"
                className="btn-primary"
                disabled={busy}
                onClick={() => void handleWizardNext()}
              >
                {tr("Következő lépés", "Next Step")} <ArrowRight size={14} />
              </button>
            ) : (
              <button type="button" className="btn-secondary" onClick={() => setMode("home")}>
                {tr("Kész · Kezdőlap", "Done · Home")}
              </button>
            )}
          </div>

          {/* STEP 1: DOCUMENT & SOURCE */}
          {wizStep === 1 && (
            <div className="sp-surface-card sp-wiz-step-card">
              <h3>{tr("1. Lépés — Válaszd ki az aláírandó PDF dokumentumot", "Step 1 — Choose the PDF document to sign")}</h3>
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
                      : tr("Kattints vagy húzd ide a PDF fájlt (max. 64 MB)", "Click or drop a PDF here (max 64 MB)")}
                </strong>
                <span className="muted-sm">
                  {selectedEnv?.source_sha256
                    ? trf("SHA-256 ellenőrizve ({0}…)", "SHA-256 verified ({0}…)", [selectedEnv.source_sha256.slice(0, 12)])
                    : tr("Zero-Knowledge helyi feldolgozás · Aktív fenyegetés-szűréssel", "Zero-Knowledge local processing & sanitization")}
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
                <label className="muted-sm">{tr("Dokumentum megnevezése", "Document title")}</label>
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
                    <label className="muted-sm">{tr("ProjectPass projekt (opcionális)", "ProjectPass project (optional)")}</label>
                    <select
                      className="lang-select"
                      value={draftProjectId}
                      onChange={(e) => setDraftProjectId(e.target.value)}
                      aria-label={tr("Kapcsolódó projekt", "Linked project")}
                    >
                      <option value="">{tr("Önálló dokumentum", "Standalone (no project)")}</option>
                      {projects.map((pr) => (
                        <option key={pr.id} value={pr.id}>
                          {pr.name}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div style={{ flex: 1 }}>
                    <label className="muted-sm">{tr("Sablon alkalmazása (opcionális)", "Template (optional)")}</label>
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
                      <option value="">{tr("Saját PDF fájl", "Custom PDF file")}</option>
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

          {/* STEP 2: SIGNERS & CONFIGURABLE DELIVERY */}
          {wizStep === 2 && (
            <div className="sp-surface-card sp-wiz-step-card">
              <h3>{tr("2. Lépés — Kik írják alá és hogyan kapják meg?", "Step 2 — Signers & Delivery Channels")}</h3>

              <div className="sp-wiz-choice-row">
                <button
                  type="button"
                  className={`sp-wiz-choice-btn ${audience === "self" ? "active" : ""}`}
                  onClick={() => {
                    setAudience("self");
                    setDeliveryMethods(["link_file"]);
                  }}
                >
                  <KeyRound size={18} />
                  <div>
                    <strong>{tr("Csak én írom alá", "Only Me (Self-Sign)")}</strong>
                    <span>{tr("Saját kézírásos aláírás + 0 Ft PAdES", "Own visual signature + Free PAdES")}</span>
                  </div>
                </button>
                <button
                  type="button"
                  className={`sp-wiz-choice-btn ${audience === "me_and_others" ? "active" : ""}`}
                  onClick={() => {
                    setAudience("me_and_others");
                    setDeliveryMethods((prev) =>
                      prev.length <= 1 ? ["link_file", "email_client"] : prev
                    );
                  }}
                >
                  <Users size={18} />
                  <div>
                    <strong>{tr("Én is + mások is", "Me + Others")}</strong>
                    <span>{tr("Saját aláírás elhelyezése + küldés partnernek", "Sign your part + deliver to others")}</span>
                  </div>
                </button>
                <button
                  type="button"
                  className={`sp-wiz-choice-btn ${audience === "others" ? "active" : ""}`}
                  onClick={() => {
                    setAudience("others");
                    setDeliveryMethods((prev) =>
                      prev.length <= 1 ? ["link_file", "email_client"] : prev
                    );
                  }}
                >
                  <Send size={18} />
                  <div>
                    <strong>{tr("Csak másoktól kérem", "Only Others")}</strong>
                    <span>{tr("Kiküldés választott csatornán", "Send via selected channels")}</span>
                  </div>
                </button>
              </div>

              {audience !== "self" && (
                <>
                  <div className="sp-wiz-subcard">
                    <div className="signpass-section-head">
                      <strong>{tr("Címzettek / Aláírók listája", "Recipients / Signers")}</strong>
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
                            {tr("Teljes ContactsPass megnyitása", "Open ContactsPass")}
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
                              aria-label={tr("Aláíró törlése", "Remove signer")}
                            >
                              <Trash2 size={12} />
                            </button>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  {/* Configurable Delivery Channel Matrix */}
                  <div className="sp-wiz-subcard">
                    <strong>{tr("Hogyan kapják meg a dokumentumot?", "How should recipients receive this document?")}</strong>
                    <div className="sp-delivery-grid">
                      <div className={`sp-delivery-card ${deliveryMethods.includes("email_client") ? "active" : ""}`}>
                        <label className="signpass-check-row">
                          <input
                            type="checkbox"
                            checked={deliveryMethods.includes("email_client")}
                            onChange={() => toggleDeliveryMethod("email_client")}
                          />
                          <span>
                            <Mail size={13} /> <strong>{tr("Alapértelmezett E-mail kliens", "Default Email Client")}</strong>
                          </span>
                        </label>
                        <span className="muted-sm">{tr("Előkészített meghívó levél megnyitása", "Opens pre-filled invitation email")}</span>
                      </div>

                      <div className={`sp-delivery-card ${deliveryMethods.includes("talkpass") ? "active" : ""}`}>
                        <label className="signpass-check-row">
                          <input
                            type="checkbox"
                            checked={deliveryMethods.includes("talkpass")}
                            onChange={() => toggleDeliveryMethod("talkpass")}
                          />
                          <span>
                            <MessageSquare size={13} /> <strong>{tr("TalkPass szoba / chat", "TalkPass Room / Chat")}</strong>
                          </span>
                        </label>
                        {deliveryMethods.includes("talkpass") && (
                          <select
                            className="lang-select"
                            value={deliveryTalkId}
                            onChange={(e) => setDeliveryTalkId(e.target.value)}
                            aria-label={tr("TalkPass szoba", "TalkPass Room")}
                          >
                            {talkChannels.map((ch) => (
                              <option key={ch.id} value={ch.id}>
                                {ch.name}
                              </option>
                            ))}
                          </select>
                        )}
                      </div>

                      <div className={`sp-delivery-card ${deliveryMethods.includes("connectpass") ? "active" : ""}`}>
                        <label className="signpass-check-row">
                          <input
                            type="checkbox"
                            checked={deliveryMethods.includes("connectpass")}
                            onChange={() => toggleDeliveryMethod("connectpass")}
                          />
                          <span>
                            <Send size={13} /> <strong>{tr("ConnectPass (SMTP / Telegram / Slack)", "ConnectPass Channel")}</strong>
                          </span>
                        </label>
                        {deliveryMethods.includes("connectpass") && (
                          <select
                            className="lang-select"
                            value={deliveryConnectId}
                            onChange={(e) => setDeliveryConnectId(e.target.value)}
                            aria-label={tr("ConnectPass csatorna", "ConnectPass Channel")}
                          >
                            {connectChannels.length === 0 ? (
                              <option value="">{tr("Nincs ConnectPass csatorna beállítva", "No ConnectPass channel yet")}</option>
                            ) : (
                              connectChannels.map((cc) => (
                                <option key={cc.id} value={cc.id}>
                                  {`${cc.name} (${cc.provider})`}
                                </option>
                              ))
                            )}
                          </select>
                        )}
                      </div>

                      <div className={`sp-delivery-card ${deliveryMethods.includes("link_file") ? "active" : ""}`}>
                        <label className="signpass-check-row">
                          <input
                            type="checkbox"
                            checked={deliveryMethods.includes("link_file")}
                            onChange={() => toggleDeliveryMethod("link_file")}
                          />
                          <span>
                            <FolderOpen size={13} /> <strong>{tr("FilePass Sync megosztás", "FilePass Sync Share")}</strong>
                          </span>
                        </label>
                        <span className="muted-sm">{tr("Azonnal megosztható PDF mentése", "Saves shareable PDF to FilePass Sync")}</span>
                      </div>
                    </div>

                    <div style={{ marginTop: 10 }}>
                      <label className="muted-sm">{tr("Kísérő üzenet az aláíróknak (opcionális)", "Custom note for recipients (optional)")}</label>
                      <textarea
                        className="text-input"
                        rows={2}
                        value={deliveryMessage}
                        onChange={(e) => setDeliveryMessage(e.target.value)}
                        placeholder={tr("Pl. Kérlek írd alá a mellékelt szerződést péntekig!", "e.g. Please review and sign this agreement.")}
                        aria-label={tr("Kísérő üzenet", "Custom delivery note")}
                      />
                    </div>

                    <div style={{ marginTop: 10 }}>
                      <label className="muted-sm">{tr("Aláírói hozzáférés a sign.skillpass.space portálon", "Signer access mode on sign.skillpass.space")}</label>
                      <select
                        className="lang-select"
                        style={{ marginTop: 4 }}
                        value={draftAuthPolicy}
                        onChange={(e) => setDraftAuthPolicy(e.target.value as SignPassAuthPolicy)}
                        aria-label={tr("Portál hozzáférési mód", "Portal access mode")}
                      >
                        <option value="skillpass_preferred">
                          {tr(
                            "SkillPass.ID ajánlott vagy e-mail OTP (rugalmas)",
                            "SkillPass.ID preferred or Email OTP"
                          )}
                        </option>
                        <option value="skillpass_required">
                          {tr(
                            "Csak SkillPass.ID fiók (menti a felhasználó aláírókulcsát)",
                            "SkillPass.ID login required (saves signing key to account)"
                          )}
                        </option>
                        <option value="guest_email_otp">
                          {tr(
                            "E-mail link + egyszeri OTP aláírókulcs (vendégként is)",
                            "Email link + one-time OTP key (no account required)"
                          )}
                        </option>
                      </select>
                    </div>
                  </div>
                </>
              )}

              <div className="sp-wiz-subcard" style={{ marginTop: 12 }}>
                <strong>{tr("Kriptográfiai szint & Szolgáltató", "Cryptographic Level & Provider")}</strong>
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
                        "Figyelem: A DÁP eAláírás kizárólag magánszemélyként használható, cég képviseletében TILOS.",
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
                        "Az Adobe Acrobat Sign használatához engedélyezd a GDPR külső hozzájárulást a Szolgáltatók fülön.",
                        "Enable GDPR external opt-in under Providers before dispatching via Adobe Acrobat Sign."
                      )}
                    </span>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* STEP 3: INTERACTIVE DRAGGABLE + RESIZABLE PDF STUDIO */}
          {wizStep === 3 && (
            <div className="sp-surface-card sp-wiz-step-card">
              <div className="signpass-section-head">
                <div>
                  <h3>{tr("3. Lépés — Helyezd el, húzd és méretezd az aláírást a PDF-en", "Step 3 — Place, drag & resize fields on the PDF")}</h3>
                  <span className="muted-sm">
                    {tr(
                      "Kattints a PDF-re új mező beszúrásához, majd húzd bárhová és méretezd át a sarki fogantyúkkal.",
                      "Click the PDF to insert a field, then drag to reposition or resize using the corner handles."
                    )}
                  </span>
                </div>
                <div className="signpass-action-cluster">
                  <button
                    type="button"
                    className="btn-primary"
                    onClick={() => void addFieldAt("signature", 0.5, 0.72)}
                  >
                    <Plus size={13} /> {tr("Saját aláírás beszúrása", "Insert My Signature")}
                  </button>
                  <button
                    type="button"
                    className="btn-secondary"
                    onClick={() => {
                      setSigPadTab("draw");
                      setSigPadOpen(true);
                    }}
                  >
                    <PenTool size={13} /> {tr("Aláírás rajzolása / írása", "Create Signature")}
                  </button>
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
                    aria-label={tr("Kijelölt aláíró", "Target signer")}
                  >
                    {selectedEnv?.signers.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name}
                      </option>
                    ))}
                  </select>
                )}
                <div style={{ marginLeft: "auto", display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                  <button
                    type="button"
                    className="btn-xs"
                    onClick={() => setPdfZoom((z) => Math.max(0.75, Number((z - 0.15).toFixed(2))))}
                    aria-label={tr("Kicsinyítés", "Zoom Out")}
                  >
                    <ZoomOut size={12} />
                  </button>
                  <span className="muted-sm">{`${Math.round(pdfZoom * 100)}%`}</span>
                  <button
                    type="button"
                    className="btn-xs"
                    onClick={() => setPdfZoom((z) => Math.min(1.6, Number((z + 0.15).toFixed(2))))}
                    aria-label={tr("Nagyítás", "Zoom In")}
                  >
                    <ZoomIn size={12} />
                  </button>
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

              <div className="sp-studio-grid">
                <div className="sp-studio-canvas-wrap">
                  <div
                    className="signpass-pdf-stage"
                    style={{ width: `${Math.round(pdfZoom * 100)}%`, maxWidth: `${Math.round(pdfZoom * 840)}px` }}
                  >
                    <canvas ref={canvasRef} className="signpass-pdf-canvas" />
                    <div
                      ref={overlayRef}
                      className="signpass-pdf-overlay"
                      onClick={(e) => void handlePlaceFieldOnCanvas(e)}
                      role="region"
                      aria-label={tr("PDF aláírási mező réteg", "PDF signature field overlay")}
                    >
                      {localFields
                        .filter((f) => f.page_index === pdfPageIdx)
                        .map((f) => {
                          const signer = selectedEnv?.signers.find((s) => s.id === f.signer_id);
                          const color = ROLE_COLORS[signer?.role || "signer"] || "#2563eb";
                          const isSelected = selectedFieldId === f.id;
                          const isSigVisual = f.field_type === "signature" || f.field_type === "company_stamp";
                          const stampSrc = isSigVisual ? stampPreviewSrc(activeStamp) : "";

                          return (
                            <div
                              key={f.id}
                              className={`signpass-placed-field ${isSelected ? "selected" : ""}`}
                              style={{
                                left: `${f.x_norm * 100}%`,
                                top: `${f.y_norm * 100}%`,
                                width: `${f.w_norm * 100}%`,
                                height: `${f.h_norm * 100}%`,
                                borderColor: color,
                              }}
                              onPointerDown={(ev) => {
                                ev.stopPropagation();
                                setSelectedFieldId(f.id);
                                dragOpRef.current = {
                                  kind: "move",
                                  fieldId: f.id,
                                  startX: ev.clientX,
                                  startY: ev.clientY,
                                  origX: f.x_norm,
                                  origY: f.y_norm,
                                  origW: f.w_norm,
                                  origH: f.h_norm,
                                  moved: false,
                                };
                              }}
                              onClick={(ev) => {
                                ev.stopPropagation();
                                setSelectedFieldId(f.id);
                              }}
                            >
                              <div className="sp-field-top">
                                <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                                  {`${f.label} · ${signer?.name || selfUserName}`}
                                </span>
                                {isSelected && (
                                  <div style={{ display: "inline-flex", gap: 4, alignItems: "center" }}>
                                    <button
                                      type="button"
                                      className="sp-field-dup"
                                      onPointerDown={(e) => e.stopPropagation()}
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        void handleDuplicateField(f.id);
                                      }}
                                      title={tr("Mező másolása (Ctrl/Cmd+D)", "Duplicate field (Ctrl/Cmd+D)")}
                                      aria-label={tr("Mező másolása", "Duplicate field")}
                                    >
                                      <Copy size={10} />
                                    </button>
                                    <button
                                      type="button"
                                      className="sp-field-delete"
                                      onPointerDown={(e) => e.stopPropagation()}
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        void deleteFieldById(f.id);
                                      }}
                                      aria-label={tr("Mező törlése", "Delete field")}
                                    >
                                      ×
                                    </button>
                                  </div>
                                )}
                              </div>
                              <div className="sp-field-visual">
                                {stampSrc ? (
                                  <img
                                    src={stampSrc}
                                    alt={activeStamp?.label || f.label}
                                    className="sp-field-sig-img"
                                    draggable={false}
                                  />
                                ) : (
                                  <span style={{ fontSize: 12, color: "#0f172a" }}>
                                    {f.value || (isSigVisual ? signer?.name || selfUserName : f.label)}
                                  </span>
                                )}
                              </div>
                              {isSigVisual && showCryptoCaption && (
                                <div className="sp-field-caption">
                                  {`${signer?.name || selfUserName} · SkillPass PAdES`}
                                </div>
                              )}
                              {isSelected && (
                                <>
                                  <span
                                    className="sp-field-handle nw"
                                    onPointerDown={(ev) => {
                                      ev.stopPropagation();
                                      dragOpRef.current = {
                                        kind: "resize",
                                        handle: "nw",
                                        fieldId: f.id,
                                        startX: ev.clientX,
                                        startY: ev.clientY,
                                        origX: f.x_norm,
                                        origY: f.y_norm,
                                        origW: f.w_norm,
                                        origH: f.h_norm,
                                        moved: false,
                                      };
                                    }}
                                  />
                                  <span
                                    className="sp-field-handle e"
                                    onPointerDown={(ev) => {
                                      ev.stopPropagation();
                                      dragOpRef.current = {
                                        kind: "resize",
                                        handle: "e",
                                        fieldId: f.id,
                                        startX: ev.clientX,
                                        startY: ev.clientY,
                                        origX: f.x_norm,
                                        origY: f.y_norm,
                                        origW: f.w_norm,
                                        origH: f.h_norm,
                                        moved: false,
                                      };
                                    }}
                                  />
                                  <span
                                    className="sp-field-handle s"
                                    onPointerDown={(ev) => {
                                      ev.stopPropagation();
                                      dragOpRef.current = {
                                        kind: "resize",
                                        handle: "s",
                                        fieldId: f.id,
                                        startX: ev.clientX,
                                        startY: ev.clientY,
                                        origX: f.x_norm,
                                        origY: f.y_norm,
                                        origW: f.w_norm,
                                        origH: f.h_norm,
                                        moved: false,
                                      };
                                    }}
                                  />
                                  <span
                                    className="sp-field-handle se"
                                    onPointerDown={(ev) => {
                                      ev.stopPropagation();
                                      dragOpRef.current = {
                                        kind: "resize",
                                        handle: "se",
                                        fieldId: f.id,
                                        startX: ev.clientX,
                                        startY: ev.clientY,
                                        origX: f.x_norm,
                                        origY: f.y_norm,
                                        origW: f.w_norm,
                                        origH: f.h_norm,
                                        moved: false,
                                      };
                                    }}
                                  />
                                </>
                              )}
                            </div>
                          );
                        })}
                    </div>
                  </div>
                </div>

                {/* Right Studio Inspector */}
                <div className="sp-studio-inspector">
                  <div>
                    <strong>{tr("Aktív vizuális aláírásod", "Active Visual Signature")}</strong>
                    {activeStamp ? (
                      <div className="sp-sig-preview-box" style={{ marginTop: 6 }}>
                        <img
                          src={stampPreviewSrc(activeStamp)}
                          alt={activeStamp.label}
                          style={{ maxWidth: "100%", maxHeight: "100%", objectFit: "contain" }}
                        />
                      </div>
                    ) : (
                      <div className="muted-sm" style={{ marginTop: 4 }}>
                        {tr(
                          "Még nincs saját grafikus aláírásod — rajzolj vagy gépelj egyet!",
                          "No visual signature saved yet — draw or type one below!"
                        )}
                      </div>
                    )}
                    <div className="signpass-action-cluster" style={{ marginTop: 6 }}>
                      <button
                        type="button"
                        className="btn-xs"
                        onClick={() => {
                          setSigPadTab("draw");
                          setSigPadOpen(true);
                        }}
                      >
                        <PenTool size={12} /> {tr("Új saját aláírás", "New Signature")}
                      </button>
                      {stamps.length > 1 && (
                        <select
                          className="lang-select"
                          style={{ flex: 1 }}
                          value={activeStamp?.id || ""}
                          onChange={(e) => selectDefaultStamp(e.target.value)}
                          aria-label={tr("Vizuális aláírás választása", "Pick visual signature")}
                        >
                          {stamps.map((st) => (
                            <option key={st.id} value={st.id}>
                              {st.label}
                            </option>
                          ))}
                        </select>
                      )}
                    </div>
                  </div>

                  <label className="signpass-check-row">
                    <input
                      type="checkbox"
                      checked={showCryptoCaption}
                      onChange={(e) => setShowCryptoCaption(e.target.checked)}
                    />
                    <span>{tr("Időbélyeg + PAdES felirat az aláírás alá", "Include date & PAdES caption")}</span>
                  </label>

                  {selectedField ? (
                    <div className="signpass-subsection">
                      <strong>{tr("Kijelölt mező beállításai", "Selected Field Settings")}</strong>
                      <label className="muted-sm">{tr("Szöveg / érték a mezőben", "Field value / label")}</label>
                      <input
                        type="text"
                        className="text-input"
                        value={selectedField.value}
                        onChange={(e) => {
                          const v = e.target.value;
                          const next = localFields.map((x) =>
                            x.id === selectedField.id ? { ...x, value: v } : x
                          );
                          localFieldsRef.current = next;
                          setLocalFields(next);
                        }}
                        onBlur={() => void updateSelectedField({ value: selectedField.value })}
                        placeholder={selectedField.label}
                        aria-label={tr("Mező értéke", "Field text value")}
                      />
                      <div className="muted-sm">
                        {`${Math.round(selectedField.w_norm * 100)}% × ${Math.round(selectedField.h_norm * 100)}%`}
                      </div>
                      <div className="signpass-action-cluster">
                        <button
                          type="button"
                          className="btn-xs"
                          onClick={() => void handleDuplicateField(selectedField.id)}
                        >
                          <Copy size={12} /> {tr("Mező másolása (Ctrl/Cmd+D)", "Duplicate Field (Ctrl/Cmd+D)")}
                        </button>
                        <button
                          type="button"
                          className="btn-xs"
                          onClick={() => void deleteFieldById(selectedField.id)}
                        >
                          <Trash2 size={12} /> {tr("Törlés", "Remove")}
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="muted-sm">
                      {tr(
                        "Tipp: Kattints egy elhelyezett mezőre a mozgatáshoz, átméretezéshez vagy törléshez.",
                        "Tip: Select any box on the PDF to drag, resize from corners, or edit."
                      )}
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}

          {/* STEP 4: LIVE PREVIEW, SELF-SIGN & REAL CONFIGURABLE SENDING */}
          {wizStep === 4 && selectedEnv && (
            <div className="sp-preview-step4-grid">
              {/* Left: Real Embedded Live PDF Preview */}
              <div className="sp-surface-card sp-wiz-step-card">
                <div className="signpass-section-head">
                  <h3>
                    <Eye size={16} /> {tr("Élő dokumentum előnézet", "Live Document Preview")}
                  </h3>
                  <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                    <button
                      type="button"
                      className="btn-xs"
                      onClick={() => setStep4Zoom((z) => Math.max(0.75, Number((z - 0.15).toFixed(2))))}
                      aria-label={tr("Előnézet kicsinyítése", "Zoom out preview")}
                    >
                      <ZoomOut size={12} />
                    </button>
                    <span className="muted-sm">{`${Math.round(step4Zoom * 100)}%`}</span>
                    <button
                      type="button"
                      className="btn-xs"
                      onClick={() => setStep4Zoom((z) => Math.min(2.0, Number((z + 0.15).toFixed(2))))}
                      aria-label={tr("Előnézet nagyítása", "Zoom in preview")}
                    >
                      <ZoomIn size={12} />
                    </button>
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
                    <SaveActionButton
                      fileName={`${(selectedEnv.source_file_name || selectedEnv.title).replace(/\.pdf$/i, "")}${
                        selectedEnv.status === "completed" ? "_alairt.pdf" : "_signpass.pdf"
                      }`}
                      label={tr("Mentés / Letöltés", "Save / Download")}
                      size="xs"
                      defaultSubdir="SkillPass-SignPass"
                      onSaveToDir={async (destDirUri, chosenName, overwrite) => {
                        const pdfUrl = `${await api.signpassPdfUrl(selectedEnv.id)}&t=${Date.now()}`;
                        const ab = await fetch(pdfUrl).then((r) => r.arrayBuffer());
                        return saveContentToDisk({
                          destDir: destDirUri,
                          filename: chosenName,
                          contentBase64: uint8ToBase64(new Uint8Array(ab)),
                          overwrite,
                          defaultSubdir: "SkillPass-SignPass",
                        });
                      }}
                      onOpenInFilePass={onOpenUriInFilePass}
                      onShowToast={(msg) => onNotify?.(msg)}
                      fallbackBrowserDownload={() => void handleDownloadSignedOrActivePdf()}
                    />
                  </div>
                </div>

                {step4RenderErr && <div className="muted-sm">{step4RenderErr}</div>}

                <div className="sp-studio-canvas-wrap" style={{ marginTop: 10 }}>
                  <div
                    className="signpass-pdf-stage"
                    style={{
                      width: `${Math.round(step4Zoom * 100)}%`,
                      maxWidth: `${Math.round(step4Zoom * 720)}px`,
                    }}
                  >
                    <canvas ref={step4CanvasRef} className="signpass-pdf-canvas" />
                    {/* Show live overlay preview before sealing so user sees exact signature placement */}
                    {!selectedEnv.local_signed_pdf_path && (
                      <div className="signpass-pdf-overlay" style={{ cursor: "default", pointerEvents: "none" }}>
                        {localFields
                          .filter((f) => f.page_index === pdfPageIdx)
                          .map((f) => {
                            const signer = selectedEnv.signers.find((s) => s.id === f.signer_id);
                            const isSigVisual = f.field_type === "signature" || f.field_type === "company_stamp";
                            const stampSrc = isSigVisual ? stampPreviewSrc(activeStamp) : "";
                            return (
                              <div
                                key={f.id}
                                className="signpass-placed-field"
                                style={{
                                  left: `${f.x_norm * 100}%`,
                                  top: `${f.y_norm * 100}%`,
                                  width: `${f.w_norm * 100}%`,
                                  height: `${f.h_norm * 100}%`,
                                  borderStyle: "solid",
                                  background: "rgba(255, 255, 255, 0.85)",
                                }}
                              >
                                <div className="sp-field-visual">
                                  {stampSrc ? (
                                    <img src={stampSrc} alt={f.label} className="sp-field-sig-img" />
                                  ) : (
                                    <span>{f.value || signer?.name || selfUserName}</span>
                                  )}
                                </div>
                                {isSigVisual && showCryptoCaption && (
                                  <div className="sp-field-caption">
                                    {`${signer?.name || selfUserName} · SkillPass PAdES`}
                                  </div>
                                )}
                              </div>
                            );
                          })}
                      </div>
                    )}
                  </div>
                </div>
              </div>

              {/* Right: Summary + Clear Guided Actions */}
              <div className="sp-surface-card sp-wiz-step-card">
                <h3>{tr("4. Lépés — Véglegesítés & Küldés", "Step 4 — Seal & Deliver")}</h3>

                <div className="sp-wiz-receipt">
                  <div>
                    <span className="muted-sm">{tr("Dokumentum", "Document")}</span>
                    <strong>{selectedEnv.title}</strong>
                  </div>
                  <div>
                    <span className="muted-sm">{tr("Állapot", "Status")}</span>
                    <strong>{formatStatusLabel(selectedEnv.status, tr).label}</strong>
                  </div>
                  <div>
                    <span className="muted-sm">{tr("Aláírók", "Signers")}</span>
                    <strong>
                      {selectedEnv.signers.length > 0
                        ? selectedEnv.signers.map((s) => s.name).join(", ")
                        : selfUserName}
                    </strong>
                  </div>
                  <div>
                    <span className="muted-sm">{tr("Elhelyezett mezők", "Placed fields")}</span>
                    <strong>{`${localFields.length} · ${selectedEnv.requested_level.toUpperCase()}`}</strong>
                  </div>
                </div>

                {dapConflict && (
                  <div className="signpass-legal-banner is-danger" style={{ marginTop: 12 }}>
                    <AlertTriangle size={16} />
                    <span>
                      {tr(
                        "A DÁP B2C céges tiltás miatt válts üzleti szolgáltatóra a 2. lépésben.",
                        "Blocked by DÁP company guardrail — change provider in Step 2."
                      )}
                    </span>
                  </div>
                )}

                <div className="signpass-form-stack" style={{ marginTop: 14 }}>
                  <button
                    type="button"
                    className="btn-primary"
                    style={{ padding: "12px 16px", fontSize: 14, justifyContent: "center" }}
                    disabled={busy || dapConflict}
                    onClick={() => void handleFinishSignLocal()}
                  >
                    <Award size={16} />{" "}
                    {selfSealDone || selectedEnv.status === "completed"
                      ? tr("Újraaláírás saját 0 Ft PAdES-sel", "Re-sign with Free PAdES")
                      : tr("Aláírás most sajáttal (0 Ft PAdES)", "Sign Now Yourself (Free PAdES)")}
                  </button>

                  <div className="signpass-action-cluster">
                    <SaveActionButton
                      fileName={`${(selectedEnv.source_file_name || selectedEnv.title).replace(/\.pdf$/i, "")}_elonezet.pdf`}
                      label={tr("Előnézet mentése PDF-ként", "Save Preview PDF")}
                      size="xs"
                      defaultSubdir="SkillPass-SignPass"
                      onSaveToDir={async (destDirUri, chosenName, overwrite) => {
                        const saved = await buildBakedPdfBytes(selectedEnv);
                        if (!saved) throw new Error(tr("Nincs PDF tartalom.", "No PDF bytes."));
                        return saveContentToDisk({
                          destDir: destDirUri,
                          filename: chosenName,
                          contentBase64: uint8ToBase64(saved),
                          overwrite,
                          defaultSubdir: "SkillPass-SignPass",
                        });
                      }}
                      onOpenInFilePass={onOpenUriInFilePass}
                      onShowToast={(msg) => onNotify?.(msg)}
                      fallbackBrowserDownload={() => void handleExportPdfPreview()}
                    />
                    <button
                      type="button"
                      className="btn-xs"
                      onClick={async () => {
                        await api.signpassCraftOpenPdf(selectedEnv.id);
                        onNotify?.(tr("PdfCraft elindítva.", "Launched PdfCraft."));
                      }}
                    >
                      <Sparkles size={12} /> {tr("PdfCraft", "PdfCraft")}
                    </button>
                  </div>

                  {/* Always-visible Send / Forward to Others card */}
                  <div className="sp-step4-send-card">
                    <div className="signpass-section-head">
                      <strong>
                        <Send size={13} />{" "}
                        {tr("Átküldés / Kiküldés másoknak aláírásra", "Send / Forward to Others")}
                      </strong>
                      <button
                        type="button"
                        className="btn-xs"
                        onClick={() => setStep4ForwardOpen((v) => !v)}
                      >
                        {step4ForwardOpen ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
                      </button>
                    </div>

                    {(step4ForwardOpen || audience !== "self") && (
                      <>
                        <div className="signpass-inline-row">
                          <input
                            type="text"
                            className="text-input"
                            value={signerName}
                            onChange={(e) => setSignerName(e.target.value)}
                            placeholder={tr("Címzett neve…", "Recipient name…")}
                            aria-label={tr("Új címzett neve", "New recipient name")}
                          />
                          <input
                            type="email"
                            className="text-input"
                            value={signerEmail}
                            onChange={(e) => setSignerEmail(e.target.value)}
                            placeholder={tr("E-mail címe…", "Email address…")}
                            aria-label={tr("Új címzett e-mail", "New recipient email")}
                          />
                          <button
                            type="button"
                            className="btn-xs"
                            disabled={busy}
                            onClick={() => void handleAddSigner()}
                          >
                            <Plus size={12} /> {tr("Hozzáad", "Add")}
                          </button>
                        </div>

                        <select
                          className="lang-select"
                          value={draftAuthPolicy}
                          onChange={async (e) => {
                            const nextPolicy = e.target.value as SignPassAuthPolicy;
                            setDraftAuthPolicy(nextPolicy);
                            await api.signpassUpdateEnvelope(selectedEnv.id, { auth_policy: nextPolicy });
                            await loadAll();
                          }}
                          aria-label={tr("Portál hozzáférés", "Portal auth policy")}
                        >
                          <option value="skillpass_preferred">
                            {tr("SkillPass.ID ajánlott vagy OTP", "SkillPass.ID preferred or OTP")}
                          </option>
                          <option value="skillpass_required">
                            {tr("Csak SkillPass.ID belépés (kulcs mentése)", "SkillPass.ID required")}
                          </option>
                          <option value="guest_email_otp">
                            {tr("E-mail link + egyszeri OTP kulcs", "Email link + OTP key")}
                          </option>
                        </select>

                        <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
                          <label className="signpass-check-row">
                            <input
                              type="checkbox"
                              checked={deliveryMethods.includes("connectpass")}
                              onChange={() => toggleDeliveryMethod("connectpass")}
                            />
                            <span>{tr("ConnectPass (Mailgun EU / E-mail / Telegram)", "ConnectPass")}</span>
                          </label>
                          <label className="signpass-check-row">
                            <input
                              type="checkbox"
                              checked={deliveryMethods.includes("email_client")}
                              onChange={() => toggleDeliveryMethod("email_client")}
                            />
                            <span>{tr("Levelező kliens (mailto)", "Email client")}</span>
                          </label>
                          <label className="signpass-check-row">
                            <input
                              type="checkbox"
                              checked={deliveryMethods.includes("talkpass")}
                              onChange={() => toggleDeliveryMethod("talkpass")}
                            />
                            <span>{tr("TalkPass", "TalkPass")}</span>
                          </label>
                          <label className="signpass-check-row">
                            <input
                              type="checkbox"
                              checked={deliveryMethods.includes("link_file")}
                              onChange={() => toggleDeliveryMethod("link_file")}
                            />
                            <span>{tr("FilePass Sync", "FilePass Sync")}</span>
                          </label>
                        </div>

                        {deliveryMethods.includes("connectpass") && (
                          <select
                            className="lang-select"
                            value={deliveryConnectId}
                            onChange={(e) => setDeliveryConnectId(e.target.value)}
                            aria-label={tr("ConnectPass csatorna", "ConnectPass Channel")}
                          >
                            {connectChannels.length === 0 ? (
                              <option value="">
                                {tr("Állíts be csatornát a ConnectPass-ban", "Configure a channel in ConnectPass")}
                              </option>
                            ) : (
                              connectChannels.map((cc) => (
                                <option key={cc.id} value={cc.id}>
                                  {`${cc.name} (${cc.provider})`}
                                </option>
                              ))
                            )}
                          </select>
                        )}

                        {deliveryMethods.includes("talkpass") && (
                          <select
                            className="lang-select"
                            value={deliveryTalkId}
                            onChange={(e) => setDeliveryTalkId(e.target.value)}
                            aria-label={tr("TalkPass szoba", "TalkPass Room")}
                          >
                            {talkChannels.map((ch) => (
                              <option key={ch.id} value={ch.id}>
                                {ch.name}
                              </option>
                            ))}
                          </select>
                        )}

                        <button
                          type="button"
                          className="btn-secondary"
                          style={{ padding: "10px 14px", fontSize: 13.5, justifyContent: "center" }}
                          disabled={busy || dapConflict}
                          onClick={() => void handleFinishSendEnvelope()}
                        >
                          <Send size={15} />{" "}
                          {tr("Kiküldés / Megosztás aláírásra", "Send / Share for Signature")}
                        </button>
                      </>
                    )}
                  </div>
                </div>

                {/* Cryptographic Verification Result */}
                {verifyReport && (
                  <div className="sp-receipt-card" style={{ marginTop: 14 }}>
                    <div className="sp-receipt-row">
                      <CheckCircle2 size={18} color="#16a34a" />
                      <strong>
                        {verifyReport.valid_all
                          ? tr("Hiteles kriptográfiai PAdES aláírás ✓", "Valid Cryptographic PAdES Seal ✓")
                          : tr("Aláírás rögzítve", "Signature Recorded")}
                      </strong>
                    </div>
                    <div className="muted-sm">
                      {`SHA-256: ${verifyReport.document_sha256.slice(0, 20)}…`}
                    </div>
                    <div className="signpass-action-cluster">
                      <SaveActionButton
                        fileName={`${(selectedEnv.source_file_name || selectedEnv.title).replace(/\.pdf$/i, "")}${
                          selectedEnv.status === "completed" ? "_alairt.pdf" : "_signpass.pdf"
                        }`}
                        label={tr("Aláírt PDF mentése", "Save Signed PDF")}
                        size="sm"
                        variant="primary"
                        defaultSubdir="SkillPass-SignPass"
                        onSaveToDir={async (destDirUri, chosenName, overwrite) => {
                          const pdfUrl = `${await api.signpassPdfUrl(selectedEnv.id)}&t=${Date.now()}`;
                          const ab = await fetch(pdfUrl).then((r) => r.arrayBuffer());
                          return saveContentToDisk({
                            destDir: destDirUri,
                            filename: chosenName,
                            contentBase64: uint8ToBase64(new Uint8Array(ab)),
                            overwrite,
                            defaultSubdir: "SkillPass-SignPass",
                          });
                        }}
                        onOpenInFilePass={onOpenUriInFilePass}
                        onShowToast={(msg) => onNotify?.(msg)}
                        fallbackBrowserDownload={() => void handleDownloadSignedOrActivePdf()}
                      />
                      {selectedEnv.local_signed_pdf_path && onOpenUriInFilePass && (
                        <button
                          type="button"
                          className="btn-secondary"
                          onClick={() => onOpenUriInFilePass(selectedEnv.local_signed_pdf_path)}
                        >
                          <FolderOpen size={13} /> {tr("Megnyitás FilePass-ban", "Open in FilePass")}
                        </button>
                      )}
                    </div>
                  </div>
                )}

                {/* Honest Per-Channel Delivery Receipt */}
                {sendReceipt && (
                  <div className="sp-receipt-card" style={{ marginTop: 14 }}>
                    <div className="sp-receipt-row">
                      <Send size={16} color="#2563eb" />
                      <strong>{tr("Kézbesítési jelentés", "Delivery Report")}</strong>
                    </div>
                    {sendReceipt.signPortalUrl && (
                      <div className="sp-receipt-row" style={{ flexWrap: "wrap" }}>
                        <Link2 size={13} />
                        <code className="dict-ref" style={{ flex: 1, overflow: "hidden", textOverflow: "ellipsis" }}>
                          {sendReceipt.signPortalUrl}
                        </code>
                        <button
                          type="button"
                          className="btn-xs"
                          onClick={() => {
                            void navigator.clipboard?.writeText(sendReceipt.signPortalUrl || "");
                            onNotify?.(tr("Aláírási portál link másolva.", "Signing portal URL copied."));
                          }}
                        >
                          <Copy size={12} /> {tr("Link másolása", "Copy Link")}
                        </button>
                      </div>
                    )}
                    {sendReceipt.results.map((r, i) => (
                      <div key={i} className="sp-receipt-row">
                        <span className={`signpass-status-pill tone-${r.ok ? "ok" : "danger"}`}>
                          {r.ok ? "OK" : tr("Hiba", "Err")}
                        </span>
                        <span>{r.detail}</span>
                      </div>
                    ))}
                    <div className="signpass-action-cluster" style={{ marginTop: 4 }}>
                      {sendReceipt.mailtoUrl && onOpenExternalUrl && (
                        <button
                          type="button"
                          className="btn-primary"
                          onClick={() => onOpenExternalUrl(sendReceipt.mailtoUrl || "")}
                        >
                          <Mail size={13} /> {tr("E-mail kliens megnyitása", "Open Email Client")}
                        </button>
                      )}
                      {sendReceipt.archivePath && (
                        <button
                          type="button"
                          className="btn-xs"
                          onClick={() => {
                            void navigator.clipboard?.writeText(sendReceipt.archivePath || "");
                            onNotify?.(tr("PDF elérési út vágólapra másolva.", "Copied PDF path."));
                          }}
                        >
                          <Copy size={12} /> {tr("Útvonal másolása", "Copy Path")}
                        </button>
                      )}
                      {selectedEnv.project_id && onOpenProjectTask && (
                        <button
                          type="button"
                          className="btn-xs"
                          onClick={() => onOpenProjectTask(selectedEnv.project_id, selectedEnv.project_task_id)}
                        >
                          <FolderKanban size={12} /> {tr("Projekt", "Project")}
                        </button>
                      )}
                    </div>
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      )}

      {/* MODE 3: SAVED SIGNATURES & TOOLS */}
      {mode === "tools" && (
        <div className="sp-wiz-tools">
          <div className="sp-pill-tabs" style={{ marginBottom: 12 }}>
            {(
              [
                ["signatures", tr("Saját aláírásaim", "My Signatures")],
                ["verify", tr("PDF Ellenőrző (Verify)", "Verify PDF")],
                ["digital_id", tr("0 Ft Digital ID", "Free Digital ID")],
                ["providers", tr("Szolgáltatók (11)", "Providers (11)")],
                ["templates", tr("Sablonok & Tömeges küldés", "Templates & Bulk")],
                ["reminders", tr("Automatikus emlékeztetők", "Auto Reminders")],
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

          {toolsTab === "signatures" && (
            <div className="sp-surface-card">
              <div className="signpass-section-head">
                <div>
                  <h3>{tr("Saját kézírásos és gépelt aláírások", "Your Personal Signatures & Stamps")}</h3>
                  <p className="muted-sm">
                    {tr(
                      "Rajzolj, gépelj vagy tölts fel aláírást/bélyegzőt — az alapértelmezett azonnal megjelenik a PDF-re helyezett mezőkben.",
                      "Draw, type, or upload a signature/stamp — your default one renders automatically inside PDF fields."
                    )}
                  </p>
                </div>
                <button
                  type="button"
                  className="btn-primary"
                  onClick={() => {
                    setSigPadTab("draw");
                    setSigPadOpen(true);
                  }}
                >
                  <Plus size={14} /> {tr("Új aláírás létrehozása", "Create Signature")}
                </button>
              </div>

              {stamps.length === 0 ? (
                <div className="sp-wiz-empty">
                  <PenTool size={26} color="#2563eb" />
                  <strong>{tr("Még nincs elmentett saját aláírásod", "No personal signatures yet")}</strong>
                  <button
                    type="button"
                    className="btn-primary"
                    onClick={() => {
                      setSigPadTab("draw");
                      setSigPadOpen(true);
                    }}
                  >
                    {tr("Saját aláírás létrehozása", "Create My Signature")}
                  </button>
                </div>
              ) : (
                <div className="sp-sig-gallery-grid">
                  {stamps.map((st) => {
                    const isDef = activeStamp?.id === st.id;
                    return (
                      <div key={st.id} className={`sp-sig-card ${isDef ? "is-default" : ""}`}>
                        <div className="sp-sig-preview-box">
                          <img
                            src={stampPreviewSrc(st)}
                            alt={st.label}
                            style={{ maxWidth: "100%", maxHeight: "100%", objectFit: "contain" }}
                          />
                        </div>
                        <div className="signpass-section-head">
                          <strong>{st.label}</strong>
                          {isDef && (
                            <span className="signpass-status-pill tone-ok">
                              {tr("Alapértelmezett", "Default")}
                            </span>
                          )}
                        </div>
                        <div className="signpass-action-cluster">
                          {!isDef && (
                            <button
                              type="button"
                              className="btn-xs"
                              onClick={() => selectDefaultStamp(st.id)}
                            >
                              {tr("Legyen alapértelmezett", "Set Default")}
                            </button>
                          )}
                          <button
                            type="button"
                            className="btn-xs"
                            onClick={async () => {
                              await api.signpassDeleteStamp(st.id);
                              await loadAll();
                            }}
                            aria-label={tr("Bélyegző törlése", "Delete stamp")}
                          >
                            <Trash2 size={12} />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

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
                    {tr("SHA-256:", "SHA-256:")} <code>{verifyReport.document_sha256.slice(0, 24)}…</code> ·{" "}
                    {tr("Utólagos bájtok:", "Post-sign bytes:")} {verifyReport.post_signature_bytes}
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
            <>
              <div style={{ marginBottom: 10 }}>
                <AiActArt50Banner variant="signpass_summary" />
              </div>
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
                  <span>{tr("Telepítés az OS kulcskarikára is (Touch ID / jelszó kérhet)", "Also install in OS Keystore")}</span>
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
            <SignPassVoiceConsentCard />
            </>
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

          {toolsTab === "reminders" && (
            <div className="sp-surface-card" style={{ maxWidth: 640 }}>
              <h3>
                <Bell size={16} /> {tr("Automatikus lejárt aláírási emlékeztetők", "Automated Overdue Signature Reminders")}
              </h3>
              <p className="muted-sm">
                {tr(
                  "Ha a kiküldött borítékot egy aláíró nem írja alá a megadott óraszámon belül, a rendszer automatikusan emlékeztető e-mailt küld a ConnectPass (Mailgun EU / SMTP) csatornán keresztül.",
                  "Automatically emails pending signers via ConnectPass (Mailgun EU / SMTP) when a document stays unsigned past your configured deadline."
                )}
              </p>
              <div className="signpass-form-stack" style={{ marginTop: 12 }}>
                <label className="signpass-check-row">
                  <input
                    type="checkbox"
                    checked={reminderCfg.enabled}
                    onChange={(e) => setReminderCfg((p) => ({ ...p, enabled: e.target.checked }))}
                  />
                  <strong>{tr("Automatikus e-mail emlékeztető engedélyezése", "Enable automated email reminders")}</strong>
                </label>

                <div className="signpass-inline-row">
                  <div style={{ flex: 1 }}>
                    <label className="muted-sm">{tr("Várakozási idő (óra)", "Remind after (hours)")}</label>
                    <input
                      type="number"
                      min={1}
                      max={720}
                      className="text-input"
                      value={reminderCfg.remind_after_hours}
                      onChange={(e) =>
                        setReminderCfg((p) => ({
                          ...p,
                          remind_after_hours: Math.max(1, Number(e.target.value) || 48),
                        }))
                      }
                      aria-label={tr("Emlékeztető várakozási idő órában", "Reminder wait hours")}
                    />
                  </div>
                  <div style={{ flex: 1 }}>
                    <label className="muted-sm">{tr("Max. emlékeztetők száma", "Max reminders per envelope")}</label>
                    <input
                      type="number"
                      min={1}
                      max={20}
                      className="text-input"
                      value={reminderCfg.max_reminders}
                      onChange={(e) =>
                        setReminderCfg((p) => ({
                          ...p,
                          max_reminders: Math.max(1, Number(e.target.value) || 3),
                        }))
                      }
                      aria-label={tr("Maximum emlékeztetők száma", "Max reminders")}
                    />
                  </div>
                </div>

                <div>
                  <label className="muted-sm">{tr("ConnectPass kézbesítési csatorna", "ConnectPass delivery channel")}</label>
                  <select
                    className="lang-select"
                    value={reminderCfg.connect_channel_id}
                    onChange={(e) => setReminderCfg((p) => ({ ...p, connect_channel_id: e.target.value }))}
                    aria-label={tr("Emlékeztető ConnectPass csatorna", "Reminder ConnectPass channel")}
                  >
                    <option value="">{tr("Válassz csatornát…", "Select channel…")}</option>
                    {connectChannels.map((cc) => (
                      <option key={cc.id} value={cc.id}>
                        {`${cc.name} (${cc.provider})`}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="muted-sm">{tr("Egyedi emlékeztető szöveg (opcionális)", "Custom reminder message (optional)")}</label>
                  <textarea
                    className="text-input"
                    rows={3}
                    value={reminderCfg.custom_message}
                    onChange={(e) => setReminderCfg((p) => ({ ...p, custom_message: e.target.value }))}
                    placeholder={tr("Pl. Kérjük, írd alá a dokumentumot mielőbb!", "e.g. Friendly reminder to complete your signature.")}
                    aria-label={tr("Egyedi emlékeztető üzenet", "Custom reminder message")}
                  />
                </div>

                <button
                  type="button"
                  className="btn-primary"
                  disabled={savingReminders}
                  onClick={async () => {
                    setSavingReminders(true);
                    try {
                      const saved = await api.signpassUpdateReminderSettings(reminderCfg);
                      setReminderCfg(saved);
                      onNotify?.(tr("Automatikus emlékeztető beállítások mentve!", "Auto-reminder settings saved!"));
                      await loadAll();
                    } catch (err) {
                      onNotify?.(String(err), true);
                    } finally {
                      setSavingReminders(false);
                    }
                  }}
                >
                  <Check size={14} /> {tr("Emlékeztető szabály mentése", "Save Reminder Rules")}
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Enhanced Personal Signature Creator Modal (Draw + Type + Upload) */}
      {sigPadOpen && (
        <div className="modal-backdrop" onClick={() => setSigPadOpen(false)}>
          <div className="modal-box" onClick={(e) => e.stopPropagation()} style={{ maxWidth: 520 }}>
            <div className="modal-head">
              <h3>{tr("Saját aláírás létrehozása", "Create Your Signature")}</h3>
              <button type="button" className="icon-btn" onClick={() => setSigPadOpen(false)}>×</button>
            </div>
            <div className="modal-body">
              <div className="sp-pill-tabs" style={{ marginBottom: 10 }}>
                <button
                  type="button"
                  className={`sp-pill-tab ${sigPadTab === "draw" ? "active" : ""}`}
                  onClick={() => setSigPadTab("draw")}
                >
                  <PenTool size={12} /> {tr("Rajzolás", "Draw")}
                </button>
                <button
                  type="button"
                  className={`sp-pill-tab ${sigPadTab === "type" ? "active" : ""}`}
                  onClick={() => setSigPadTab("type")}
                >
                  <Type size={12} /> {tr("Gépelés", "Type")}
                </button>
                <button
                  type="button"
                  className={`sp-pill-tab ${sigPadTab === "upload" ? "active" : ""}`}
                  onClick={() => setSigPadTab("upload")}
                >
                  <ImageIcon size={12} /> {tr("Kép / Bélyegző", "Upload Image")}
                </button>
              </div>

              <input
                type="text"
                className="text-input"
                value={sigLabel}
                onChange={(e) => setSigLabel(e.target.value)}
                placeholder={tr("Elnevezés (pl. Saját hivatalos aláírás)", "Label (e.g. Official Signature)")}
                aria-label={tr("Aláírás elnevezése", "Signature label")}
              />

              {sigPadTab !== "upload" && (
                <div className="signpass-action-cluster" style={{ marginTop: 10 }}>
                  {INK_COLORS.map((c) => (
                    <button
                      key={c.id}
                      type="button"
                      className={`mp-chip ${sigInkColor === c.id ? "active" : ""}`}
                      onClick={() => setSigInkColor(c.id)}
                    >
                      <span
                        className="signpass-role-dot"
                        style={{ backgroundColor: c.id, display: "inline-block" }}
                      />{" "}
                      {tr(c.hu, c.en)}
                    </button>
                  ))}
                </div>
              )}

              {sigPadTab === "draw" && (
                <svg
                  className="signpass-sig-pad"
                  viewBox="0 0 360 120"
                  style={{ marginTop: 10, width: "100%", height: 140, touchAction: "none" }}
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
                        getStroke(stPts, { size: 5.5, thinning: 0.55, smoothing: 0.5, streamline: 0.5 })
                      )}
                      fill={sigInkColor}
                    />
                  ))}
                </svg>
              )}

              {sigPadTab === "type" && (
                <div style={{ marginTop: 10 }}>
                  <input
                    type="text"
                    className="text-input"
                    value={typedSigName}
                    onChange={(e) => setTypedSigName(e.target.value)}
                    placeholder={tr("Add meg a neved…", "Type your name…")}
                    aria-label={tr("Gépelt aláírás szöveg", "Typed signature text")}
                  />
                  <div className="sp-sig-type-preview-grid">
                    {TYPED_SIG_STYLES.map((st, idx) => (
                      <button
                        key={st.id}
                        type="button"
                        className={`sp-sig-style-btn ${typedSigStyleIdx === idx ? "active" : ""}`}
                        onClick={() => setTypedSigStyleIdx(idx)}
                      >
                        <span
                          style={{
                            fontFamily: st.font,
                            fontSize: st.id === "mono" ? 19 : 24,
                            fontWeight: st.weight,
                            fontStyle: st.style,
                            color: sigInkColor,
                          }}
                        >
                          {typedSigName.trim() || selfUserName}
                        </span>
                        <small className="muted-sm">{st.name}</small>
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {sigPadTab === "upload" && (
                <label className="sp-wiz-dropzone" style={{ marginTop: 12 }}>
                  <Upload size={22} color="#2563eb" />
                  <strong>{tr("Válassz SVG vagy átlátszó PNG aláírást / bélyegzőt", "Choose SVG or PNG signature / stamp")}</strong>
                  <input
                    type="file"
                    accept=".svg,.png,.jpg,.jpeg,.webp"
                    style={{ display: "none" }}
                    onChange={(e) => void handleImportCraftSvgOrPng(e.target.files?.[0])}
                  />
                </label>
              )}
            </div>
            <div className="modal-actions">
              {sigPadTab === "draw" && (
                <>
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
                </>
              )}
              {sigPadTab === "type" && (
                <button type="button" className="btn-primary" onClick={() => void handleSaveTypedStamp()}>
                  {tr("Stílus mentése aláírásként", "Save Typed Signature")}
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
