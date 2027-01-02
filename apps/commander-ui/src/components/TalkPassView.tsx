import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AiActArt50Badge, speakAiVoiceGreeting } from "./AiActComplianceKit";
import {
  ArrowLeft,
  AtSign,
  Bell,
  BellOff,
  Bot,
  Brain,
  Check,
  CheckCheck,
  CheckSquare,
  Clock,
  Cpu,
  FileText,
  FolderKanban,
  FolderOpen,
  Globe,
  Hash,
  Laptop,
  Languages,
  Loader2,
  Lock,
  MessageCircle,
  MessageSquare,
  Mic,
  Monitor,
  Paperclip,
  Phone,
  Plus,
  RefreshCw,
  Search,
  Send,
  ShieldAlert,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Square,
  User,
  UserPlus,
  Users,
  Video,
  Wifi,
  WifiOff,
  X,
} from "lucide-react";
import {
  api,
  clearPendingTalkBubble,
  connectSignalSocket,
  getTalkAttachmentUrl,
  getTalkOverlayState,
  hideTalkBubble,
  markTalkChannelRead,
  openTalkQuickHub,
  saveTalkAttachment,
  setTalkActiveView,
  showTalkBubble,
} from "../api/client";
import { normalizeTalkNotificationPrefs } from "../utils/talkNotifications";
import type { TalkAttachmentDto, TalkNotificationPrefsDto } from "../types/api";
import { isEnterSubmit, isImeComposing } from "../utils/keyboard";
import { formatBytesShort } from "../utils/browseUtils";
import { getActiveUiLang, translatePair, useI18n } from "../i18n/I18nContext";
import type {
  ContactDto,
  ProjectDto,
  ProjectTaskEscalationDto,
  TalkAgentEntryDto,
  TalkChannelDto,
  TalkDirectoryDto,
  TalkMachineEntryDto,
  TalkMessageDto,
  TalkUserEntryDto,
  TalkWhiteboardStroke,
} from "../types/api";
import {
  analyzeTalkIntent,
  detectActiveTrigger,
  extractDueDate,
  extractPrioritySlot,
  extractStatusSlot,
  extractTalkTokens,
  formatSymmetricTalkToken,
  initTalkIntentModel,
  normalizeSmartQuotes,
  parseTalkSlashCommand,
  rankEntitiesWithTf,
  type TalkIntentPrediction,
  type TalkTaskActionMode,
} from "../utils/talkIntentTf";
import { TalkCallEngine } from "../utils/webrtcCall";
import {
  type DictationState,
  WHISPER_MODELS,
  WhisperDictationController,
} from "../utils/whisperDictation";
import { FolderPickerModal } from "./FolderPickerModal";
import { BrowsePassModal, type BrowsePassSelectedItem } from "./BrowsePassModal";
import { SaveActionButton, saveContentToDisk } from "./SaveActionButton";
import { InteractiveDecisionCard, notifyEscalationsChanged } from "./InteractiveDecisionCard";
import { TalkCallStage } from "./TalkCallStage";
import { TalkDictationPanel } from "./TalkDictationPanel";
import { TalkWhiteboard } from "./TalkWhiteboard";
import { ModuleSkeleton } from "./ModuleSkeleton";
import { readViewCache, writeViewCache } from "../utils/viewCache";

interface TalkPassViewProps {
  isMobile?: boolean;
  onOpenProjectPass?: (projectId?: string) => void;
  onOpenContactsPass?: () => void;
  onOpenLivePass?: () => void;
  onOpenUriInFilePass: (uri: string) => void;
  onShowToast: (msg: string) => void;
  currentUserLabel?: string;
  activeLocalUri?: string;
  initialChannelId?: string | null;
  onConsumeInitialChannel?: () => void;
  onActiveChannelChange?: (channelId: string | null) => void;
}

function simpleTranslateSubtitle(text: string, targetLang: string): string {
  if (!text.trim() || targetLang === "off") return "";
  const uiLang = getActiveUiLang();
  const prefix: Record<string, string> = {
    en: translatePair(uiLang, "[EN felirat]", "[EN subtitle]"),
    de: "[DE Untertitel]",
    hu: translatePair(uiLang, "[HU felirat]", "[HU subtitle]"),
    es: translatePair(uiLang, "[ES felirat]", "[ES subtítulo]"),
    fr: "[FR sous-titre]",
  };
  return `${prefix[targetLang] || `[${targetLang.toUpperCase()}]`} ${text}`;
}

interface TriggerSuggestion {
  id: string;
  label: string;
  sublabel: string;
  isCreate?: boolean;
  value: string;
}

function readTalkFileAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const res = String(reader.result || "");
      const idx = res.indexOf(",");
      resolve(idx >= 0 ? res.slice(idx + 1) : res);
    };
    reader.onerror = () => reject(reader.error || new Error("File read failed"));
    reader.readAsDataURL(file);
  });
}

function renderMessageWithChips(
  text: string,
  onChipClick?: (sigil: "@" | "+" | "#", value: string) => void
): React.ReactNode {
  const normalized = normalizeSmartQuotes(text);
  const parts = normalized.split(/([@+#](?:"[^"\n]{1,80}"|[\p{L}\p{N}._-]{2,48}))/gu);
  return parts.map((part, i) => {
    const quoted = part.length > 3 && part[1] === '"' && part.endsWith('"');
    const displayPart = quoted ? part[0] + part.slice(2, -1) : part;
    const cleanValue = quoted ? part.slice(2, -1) : part.slice(1);
    if (part.startsWith("@")) {
      return (
        <button
          key={i}
          type="button"
          className="talk-chip chip-mention is-clickable"
          onClick={() => onChipClick?.("@", cleanValue)}
        >
          {displayPart}
        </button>
      );
    }
    if (part.startsWith("+")) {
      return (
        <button
          key={i}
          type="button"
          className="talk-chip chip-project is-clickable"
          onClick={() => onChipClick?.("+", cleanValue)}
        >
          {displayPart}
        </button>
      );
    }
    if (part.startsWith("#")) {
      return (
        <button
          key={i}
          type="button"
          className="talk-chip chip-task is-clickable"
          onClick={() => onChipClick?.("#", cleanValue)}
        >
          {displayPart}
        </button>
      );
    }
    return <React.Fragment key={i}>{part}</React.Fragment>;
  });
}

function formatShortOs(raw?: string): string {
  const s = (raw || "").toLowerCase();
  if (!s) return "";
  if (s.includes("win")) return "Windows";
  if (s.includes("mac") || s.includes("darwin")) return "macOS";
  if (s.includes("android")) return "Android";
  if (s.includes("ios") || s.includes("iphone") || s.includes("ipad")) return "iOS";
  if (s.includes("linux")) return "Linux";
  return raw || "";
}

function formatTransportBadge(transport?: string, online?: boolean): string {
  if (!online || transport === "offline") return "Offline";
  switch (transport) {
    case "lan":
      return "LAN P2P";
    case "iroh_p2p":
      return "Iroh P2P";
    case "sync_mesh":
      return translatePair(getActiveUiLang(), "Sync Háló", "Sync Mesh");
    case "local":
      return translatePair(getActiveUiLang(), "Ez a gép", "This machine");
    default:
      return "P2P";
  }
}

interface ClassifiedIdentity {
  role: "agent" | "device" | "system" | "user";
  verified: boolean;
  initials: string;
  agentBadge: string;
  deviceLabel: string;
  osLabel: string;
}

function classifyMessageIdentity(m: TalkMessageDto): ClassifiedIdentity {
  const sender = m.sender || translatePair(getActiveUiLang(), "Ismeretlen", "Unknown");
  const kind = m.kind || "text";
  const isAgent =
    m.sender_type === "agent" ||
    kind === "agent_response" ||
    kind === "agent_tasks_ingested" ||
    kind === "escalation_card" ||
    sender.startsWith("🤖") ||
    sender.startsWith("⏱") ||
    sender.startsWith("⚙️") ||
    sender.startsWith("📥") ||
    sender === "TensorFlow.js AI";

  const isSystem = m.sender_type === "system" || kind === "system" || kind === "agent_dispatch";
  const isDevice = m.sender_type === "device";

  const role: ClassifiedIdentity["role"] = isAgent
    ? "agent"
    : isDevice
      ? "device"
      : isSystem
        ? "system"
        : "user";

  const cleanName = sender.replace(/^[🤖⏱⚙️📥📤]\s*/u, "").trim();
  const initials =
    cleanName
      .split(/\s+/)
      .slice(0, 2)
      .map((w) => w[0] || "")
      .join("")
      .toUpperCase() || "SP";

  const provider = m.sender_agent_provider ? m.sender_agent_provider.toUpperCase() : "";
  const model = m.sender_agent_model ? m.sender_agent_model : "";
  const agentBadge = provider && model ? `${provider} · ${model}` : provider || model || "AI Agent";

  return {
    role,
    verified: Boolean(m.sender_verified),
    initials,
    agentBadge,
    deviceLabel: m.sender_device_name || "",
    osLabel: formatShortOs(m.sender_device_os),
  };
}

export const TalkPassView: React.FC<TalkPassViewProps> = ({
  isMobile = false,
  onOpenProjectPass,
  onOpenContactsPass,
  onOpenLivePass,
  onOpenUriInFilePass,
  onShowToast,
  currentUserLabel,
  activeLocalUri,
  initialChannelId,
  onConsumeInitialChannel,
  onActiveChannelChange,
}) => {
  const { lang, tr, bcp47, t, trf } = useI18n();
  const isHu = lang === "hu";
  const [folderPickerOpen, setFolderPickerOpen] = useState(false);
  const [escalationsById, setEscalationsById] = useState<Record<string, ProjectTaskEscalationDto>>({});

  useEffect(() => {
    let active = true;
    const loadEsc = () => {
      void api
        .listMyEscalations({ include_all: true })
        .then((rows) => {
          if (!active || !Array.isArray(rows)) return;
          const map: Record<string, ProjectTaskEscalationDto> = {};
          for (const r of rows) {
            map[r.id] = r;
          }
          setEscalationsById(map);
        })
        .catch(() => {
          // ignore offline
        });
    };
    loadEsc();
    window.addEventListener("skillpass:escalations-changed", loadEsc);
    return () => {
      active = false;
      window.removeEventListener("skillpass:escalations-changed", loadEsc);
    };
  }, []);

  const initialCache = useMemo(
    () =>
      readViewCache<{
        channels: TalkChannelDto[];
        directory: TalkDirectoryDto | null;
        projects: ProjectDto[];
        contacts: ContactDto[];
      }>("talkpass_v1"),
    []
  );
  const [channels, setChannels] = useState<TalkChannelDto[]>(() => initialCache?.channels ?? []);
  const [directory, setDirectory] = useState<TalkDirectoryDto | null>(
    () => initialCache?.directory ?? null
  );
  const [channelsLoading, setChannelsLoading] = useState(!initialCache);
  const hasTalkCacheRef = useRef<boolean>(Boolean(initialCache));
  const [selectedId, setSelectedId] = useState(
    () => initialChannelId || initialCache?.channels?.[0]?.id || ""
  );
  const selectedIdRef = useRef("");
  selectedIdRef.current = selectedId;

  const [unreadMap, setUnreadMap] = useState<Record<string, number>>({});
  const seenWsMsgIdsRef = useRef<Set<string>>(new Set());
  const selfDeviceIdRef = useRef<string>("");
  selfDeviceIdRef.current = directory?.self_identity?.device_id || "";
  const [messages, setMessages] = useState<TalkMessageDto[]>([]);
  const [projects, setProjects] = useState<ProjectDto[]>(() => initialCache?.projects ?? []);
  const [contacts, setContacts] = useState<ContactDto[]>(() => initialCache?.contacts ?? []);
  const [tab, setTab] = useState<"chat" | "notes" | "whiteboard" | "files">("chat");

  // Sidebar filtering & navigation
  const [dirFilter, setDirFilter] = useState<"all" | "rooms" | "machines" | "users" | "agents">(
    "all"
  );
  const [dirSearch, setDirSearch] = useState("");
  const [msgFilter, setMsgFilter] = useState<"all" | "humans" | "agents" | "files" | "decisions">("all");
  const [syncingNow, setSyncingNow] = useState(false);
  const [notifyPrefs, setNotifyPrefs] = useState<TalkNotificationPrefsDto>(() =>
    normalizeTalkNotificationPrefs(null)
  );
  const [mobileView, setMobileView] = useState<"list" | "chat">(
    initialChannelId ? "chat" : "list"
  );
  const [mobileShowChatExtras, setMobileShowChatExtras] = useState(false);

  // Composer & AI Agent invocation
  const [showNewChannel, setShowNewChannel] = useState(false);
  const [newChnName, setNewChnName] = useState("");
  const [newChnTopic, setNewChnTopic] = useState("");
  const [newChnVisibility, setNewChnVisibility] = useState<"public" | "private">("public");
  const [newChnInvites, setNewChnInvites] = useState<string[]>([]);
  const [newChnMemberIds, setNewChnMemberIds] = useState<string[]>([]);
  const [showMembersModal, setShowMembersModal] = useState(false);
  const [editRoomVis, setEditRoomVis] = useState<"public" | "private">("public");
  const [editRoomParticipants, setEditRoomParticipants] = useState<string[]>([]);
  const [editRoomMemberIds, setEditRoomMemberIds] = useState<string[]>([]);
  const [savingMembers, setSavingMembers] = useState(false);
  const [incomingCallBanner, setIncomingCallBanner] = useState<{ roomId: string; peer: string } | null>(null);
  const [msgInput, setMsgInput] = useState("");
  const [selectedAgentId, setSelectedAgentId] = useState<string>("");
  const [sendingMsg, setSendingMsg] = useState(false);
  const sendingRef = useRef(false);
  const [attachUri, setAttachUri] = useState("");
  const [attachName, setAttachName] = useState("");
  const [pendingAttachments, setPendingAttachments] = useState<BrowsePassSelectedItem[]>([]);
  const [attachBrowseOpen, setAttachBrowseOpen] = useState(false);
  const [attUrlCache, setAttUrlCache] = useState<Record<string, string>>({});
  const [attErrorMap, setAttErrorMap] = useState<Record<string, boolean>>({});
  const [overlayVisible, setOverlayVisible] = useState(false);
  const [dragOverComposer, setDragOverComposer] = useState(false);
  const [subtitleLang, setSubtitleLang] = useState("en");
  const [liveSubtitle, setLiveSubtitle] = useState("");
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const messagesScrollRef = useRef<HTMLDivElement | null>(null);
  const messagesEndRef = useRef<HTMLDivElement | null>(null);
  const [taskTokenMode, setTaskTokenMode] = useState<TalkTaskActionMode>("append");
  const [stagedTaskRef, setStagedTaskRef] = useState<{
    projectId: string;
    taskId: string;
    taskTitle: string;
  } | null>(null);
  const [stagedProjectRef, setStagedProjectRef] = useState<{
    id: string;
    name: string;
    isNew: boolean;
  } | null>(null);
  const [agentApproved, setAgentApproved] = useState(false);
  const [chipTaskModal, setChipTaskModal] = useState<{
    projectId: string;
    projectName: string;
    taskId?: string;
    taskTitle: string;
    status?: string;
    description?: string;
    noteDraft: string;
    busy: boolean;
  } | null>(null);

  // @ / + / # Trigger Autocomplete
  const [triggerMatch, setTriggerMatch] = useState<{
    sigil: "@" | "+" | "#";
    query: string;
    startIdx: number;
    endIdx: number;
  } | null>(null);
  const [triggerHighlight, setTriggerHighlight] = useState(0);

  // TensorFlow.js Intent Engine state
  const [tfReady, setTfReady] = useState(false);
  const [tfPrediction, setTfPrediction] = useState<TalkIntentPrediction | null>(null);
  const [tfDraftProject, setTfDraftProject] = useState("");
  const [tfDraftTask, setTfDraftTask] = useState("");
  const [tfDraftAssignee, setTfDraftAssignee] = useState("");
  const [tfDraftDue, setTfDraftDue] = useState("");
  const [tfBusy, setTfBusy] = useState(false);

  // Notes & Whiteboard
  const [notesDraft, setNotesDraft] = useState("");
  const [notesDirty, setNotesDirty] = useState(false);
  const [strokes, setStrokes] = useState<TalkWhiteboardStroke[]>([]);

  // Speech / Recording / WebRTC engine
  const [transcribing, setTranscribing] = useState(false);
  const [recording, setRecording] = useState(false);
  const callEngineRef = useRef<TalkCallEngine | null>(null);
  if (!callEngineRef.current) {
    callEngineRef.current = new TalkCallEngine();
  }
  const recorderRef = useRef<MediaRecorder | null>(null);
  const recordedChunksRef = useRef<Blob[]>([]);
  const speechRecRef = useRef<{ stop: () => void } | null>(null);
  const wbSignalRef = useRef<{ send: (p: Record<string, unknown>) => void; close: () => void } | null>(
    null
  );

  // Local CPU Whisper Dictation state
  const [dictationModel, setDictationModel] = useState<string>(() => {
    try {
      return window.localStorage.getItem("talkpass-whisper-model") || WHISPER_MODELS[0].id;
    } catch {
      return WHISPER_MODELS[0].id;
    }
  });
  const [dictationLang, setDictationLang] = useState<string>(() => {
    try {
      return (
        window.localStorage.getItem("talkpass-whisper-lang") ||
        (tr("hungarian", "english"))
      );
    } catch {
      return tr("hungarian", "english");
    }
  });
  const [dictationAutoSend, setDictationAutoSend] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem("talkpass-whisper-autosend") === "true";
    } catch {
      return false;
    }
  });
  const [showDictationPanel, setShowDictationPanel] = useState(false);
  const [dictationTarget, setDictationTarget] = useState<"chat" | "notes">("chat");
  const dictationRef = useRef<WhisperDictationController | null>(null);
  if (!dictationRef.current) {
    dictationRef.current = new WhisperDictationController(dictationModel);
  }
  const [dictationState, setDictationState] = useState<DictationState>(() =>
    dictationRef.current!.getState()
  );

  const activeChannel = useMemo(
    () => channels.find((c) => c.id === selectedId) || null,
    [channels, selectedId]
  );

  const linkedProject = useMemo(
    () => projects.find((p) => p.id === activeChannel?.project_id) || null,
    [projects, activeChannel?.project_id]
  );

  const selfId = directory?.self_identity;
  const effectiveSenderLabel = selfId?.display_name || currentUserLabel || tr("Felhasználó", "User");

  const loadDirectory = useCallback(async () => {
    try {
      const dir = await api.getTalkDirectory();
      setDirectory(dir);
      const cur = readViewCache<{
        channels: TalkChannelDto[];
        directory: TalkDirectoryDto | null;
        projects: ProjectDto[];
        contacts: ContactDto[];
      }>("talkpass_v1");
      if (cur) {
        writeViewCache("talkpass_v1", { ...cur, directory: dir });
      }
    } catch {
      // non-fatal on initial load
    }
  }, []);

  const loadChannels = useCallback(async () => {
    if (!hasTalkCacheRef.current) setChannelsLoading(true);
    try {
      const [chns, prjs, cnts] = await Promise.all([
        api.listTalkChannels(),
        api.listProjects().catch(() => [] as ProjectDto[]),
        api.listContacts().catch(() => [] as ContactDto[]),
      ]);
      setChannels(chns);
      setProjects(prjs);
      setContacts(cnts);
      hasTalkCacheRef.current = true;
      const cur = readViewCache<{ directory: TalkDirectoryDto | null }>("talkpass_v1");
      writeViewCache("talkpass_v1", {
        channels: chns,
        directory: cur?.directory ?? null,
        projects: prjs,
        contacts: cnts,
      });
      if (initialChannelId && chns.some((c) => c.id === initialChannelId)) {
        setSelectedId(initialChannelId);
      } else if (
        chns.length > 0 &&
        (!selectedIdRef.current || !chns.some((c) => c.id === selectedIdRef.current))
      ) {
        setSelectedId(chns[0].id);
      }
    } catch (e) {
      onShowToast(String(e));
    } finally {
      setChannelsLoading(false);
    }
  }, [initialChannelId, onShowToast]);

  useEffect(() => {
    initTalkIntentModel().then((ok) => setTfReady(ok));
    const unsubDict = dictationRef.current?.subscribe(setDictationState);
    void loadChannels();
    void loadDirectory();

    const refreshTimer = window.setInterval(() => {
      void loadDirectory();
    }, 12000);

    return () => {
      window.clearInterval(refreshTimer);
      unsubDict?.();
      dictationRef.current?.dispose();
      void callEngineRef.current?.leave();
    };
  }, [loadChannels, loadDirectory]);

  // Global cross-machine live WebSocket listener (`talk:__all__`)
  useEffect(() => {
    let active = true;
    let sockRef: { send: (p: Record<string, unknown>) => void; close: () => void } | null = null;
    connectSignalSocket("talk:__all__", effectiveSenderLabel, (env) => {
      if (!active) return;
      if (env.type === "talk_message" && env.payload) {
        const incoming = env.payload as TalkMessageDto;
        if (incoming.id) {
          const isNewWsId = !seenWsMsgIdsRef.current.has(incoming.id);
          if (isNewWsId) {
            seenWsMsgIdsRef.current.add(incoming.id);
            if (seenWsMsgIdsRef.current.size > 2000) {
              seenWsMsgIdsRef.current.clear();
            }
          }
          if (incoming.channel_id === selectedIdRef.current) {
            void markTalkChannelRead(incoming.channel_id);
            setMessages((prev) => {
              if (prev.some((m) => m.id === incoming.id)) return prev;
              const optIdx = prev.findIndex(
                (m) =>
                  (m.id.startsWith("temp-") || m.id.startsWith("opt_")) &&
                  m.body === incoming.body &&
                  m.sender === incoming.sender
              );
              if (optIdx >= 0) {
                const next = [...prev];
                next[optIdx] = incoming;
                return next;
              }
              return [...prev, incoming];
            });
          } else if (isNewWsId) {
            const isOwnOutgoing =
              Boolean(
                selfDeviceIdRef.current &&
                  incoming.sender_device_id &&
                  incoming.sender_device_id === selfDeviceIdRef.current
              ) || incoming.delivery_status === "local";
            if (!isOwnOutgoing) {
              setUnreadMap((prev) => ({
                ...prev,
                [incoming.channel_id]: (prev[incoming.channel_id] || 0) + 1,
              }));
            }
          }
        }
        setChannels((prev) =>
          prev
            .map((c) =>
              c.id === incoming.channel_id
                ? { ...c, updated_at_ms: Math.max(c.updated_at_ms, incoming.created_at_ms) }
                : c
            )
            .sort((a, b) => b.updated_at_ms - a.updated_at_ms)
        );
      } else if (env.type === "talk_delivery_update" && env.payload) {
        const upd = env.payload as {
          id: string;
          channel_id: string;
          delivery_status: string;
          delivered_peers: string[];
        };
        if (upd.channel_id === selectedIdRef.current) {
          setMessages((prev) =>
            prev.map((m) =>
              m.id === upd.id
                ? {
                    ...m,
                    delivery_status: upd.delivery_status,
                    delivered_peers: upd.delivered_peers,
                  }
                : m
            )
          );
        }
      } else if (env.type === "talk_attachment_ready" && env.payload) {
        const ready = env.payload as { att_id?: string };
        const attId = ready.att_id;
        if (attId) {
          setAttErrorMap((prev) => {
            if (!prev[attId]) return prev;
            const copy = { ...prev };
            delete copy[attId];
            return copy;
          });
          void getTalkAttachmentUrl(attId)
            .then((u) =>
              setAttUrlCache((prev) => ({
                ...prev,
                [attId]: `${u}${u.includes("?") ? "&" : "?"}t=${Date.now()}`,
              }))
            )
            .catch(() => {});
        }
      } else if (env.type === "talk_signal" && env.payload) {
        const sig = env.payload as { room?: string; peer?: string; type?: string };
        if (sig.type === "presence_join" && sig.room && sig.room.startsWith("call:")) {
          const cid = sig.room.slice("call:".length);
          const peerName = String(sig.peer || "").split(":")[0].replace(/_/g, " ") || tr("Partner", "Peer");
          if (cid === selectedIdRef.current && callEngineRef.current?.getState().status === "idle") {
            setIncomingCallBanner({ roomId: cid, peer: peerName });
          }
        }
      } else if (env.type === "talk_channel_updated" && env.payload) {
        const ch = env.payload as TalkChannelDto;
        setChannels((prev) => {
          const exists = prev.some((x) => x.id === ch.id);
          const next = exists ? prev.map((x) => (x.id === ch.id ? ch : x)) : [ch, ...prev];
          return next.sort((a, b) => b.updated_at_ms - a.updated_at_ms);
        });
      }
    }).then((sock) => {
      if (!active) {
        sock.close();
        return;
      }
      sockRef = sock;
    });
    return () => {
      active = false;
      sockRef?.close();
    };
  }, [effectiveSenderLabel]);

  // Active channel messages + whiteboard collaboration socket
  useEffect(() => {
    if (!activeChannel) {
      onActiveChannelChange?.(null);
      return;
    }
    onActiveChannelChange?.(activeChannel.id);
    void setTalkActiveView(true, activeChannel.id);
    void clearPendingTalkBubble(activeChannel.id);
    void markTalkChannelRead(activeChannel.id);
    setUnreadMap((prev) => {
      if (!prev[activeChannel.id]) return prev;
      const next = { ...prev };
      delete next[activeChannel.id];
      return next;
    });
    setNotesDraft(activeChannel.meeting_notes || "");
    setNotesDirty(false);
    setStrokes(activeChannel.whiteboard_strokes || []);
    if (activeChannel.target_type === "dm_agent" && activeChannel.target_id) {
      setSelectedAgentId(activeChannel.target_id);
    } else if (activeChannel.target_type && activeChannel.target_type !== "dm_agent") {
      setSelectedAgentId("");
    }
    api
      .listTalkMessages(activeChannel.id)
      .then(setMessages)
      .catch(() => setMessages([]));

    let active = true;
    connectSignalSocket(`talk:${activeChannel.id}`, effectiveSenderLabel, (env) => {
      if (!active) return;
      if (env.type === "wb_stroke" && env.stroke && env.peer !== effectiveSenderLabel) {
        setStrokes((prev) => [...prev, env.stroke as TalkWhiteboardStroke]);
      } else if (env.type === "wb_clear" && env.peer !== effectiveSenderLabel) {
        setStrokes([]);
      }
    }).then((sock) => {
      if (!active) {
        sock.close();
        return;
      }
      wbSignalRef.current = sock;
    });

    return () => {
      active = false;
      wbSignalRef.current?.close();
      wbSignalRef.current = null;
    };
  }, [activeChannel?.id, effectiveSenderLabel]);

  const scrollMessagesToBottom = useCallback(() => {
    const el = messagesScrollRef.current;
    if (!el) return;
    window.requestAnimationFrame(() => {
      el.scrollTop = el.scrollHeight;
      messagesEndRef.current?.scrollIntoView({ block: "end" });
    });
  }, []);

  const lastMsgKey = messages[messages.length - 1]?.id || "";
  const lastMsgTrLen = messages[messages.length - 1]?.translated_body?.length || 0;
  // Auto scroll to newest message when messages, translations, or channel change
  useEffect(() => {
    scrollMessagesToBottom();
  }, [messages.length, lastMsgKey, lastMsgTrLen, activeChannel?.id, scrollMessagesToBottom]);

  // Debounced TensorFlow.js intent detection as user types
  useEffect(() => {
    const trimmed = msgInput.trim();
    if (trimmed.length < 6) return;
    const tmr = window.setTimeout(async () => {
      const pred = await analyzeTalkIntent(trimmed, {
        currentProjectName: linkedProject?.name,
      });
      if (pred) {
        setTfPrediction(pred);
        setTfDraftProject(pred.projectName);
        setTfDraftTask(pred.taskTitle);
        setTfDraftAssignee(pred.people[0] || activeChannel?.participants[0] || "");
        setTfDraftDue(pred.dueDate);
      }
    }, 260);
    return () => window.clearTimeout(tmr);
  }, [msgInput, linkedProject?.name, activeChannel?.participants]);

  useEffect(() => {
    if (!initialChannelId) return;
    setSelectedId(initialChannelId);
    if (isMobile) setMobileView("chat");
    onConsumeInitialChannel?.();
  }, [initialChannelId, isMobile, onConsumeInitialChannel]);

  useEffect(() => {
    return () => {
      void setTalkActiveView(false, null);
    };
  }, []);

  useEffect(() => {
    api
      .talkNotificationPrefsGet()
      .then((p) => setNotifyPrefs(normalizeTalkNotificationPrefs(p)))
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (window.SkillPassAndroid) return;
    let active = true;
    let unlisten: (() => void) | null = null;
    void getTalkOverlayState()
      .then((s) => {
        if (active) setOverlayVisible(Boolean(s.bubble_visible || s.popover_visible));
      })
      .catch(() => {});
    import("@tauri-apps/api/event")
      .then(({ listen }) =>
        listen<{ bubble_visible?: boolean; popover_visible?: boolean }>("talk-overlay-state", (ev) => {
          if (active && ev.payload) {
            setOverlayVisible(Boolean(ev.payload.bubble_visible || ev.payload.popover_visible));
          }
        })
      )
      .then((fn) => {
        if (!active) fn();
        else unlisten = fn;
      })
      .catch(() => {});
    return () => {
      active = false;
      unlisten?.();
    };
  }, []);

  useEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(Math.max(el.scrollHeight, 36), 112)}px`;
  }, [msgInput]);

  const stageUploadedFilesToComposer = async (fileList: FileList | File[]) => {
    const arr = Array.from(fileList);
    if (arr.length === 0) return;
    const queued: BrowsePassSelectedItem[] = [];
    for (const file of arr.slice(0, 12)) {
      if (file.size > 32 * 1024 * 1024) {
        onShowToast(
          trf("{0} túl nagy (>32 MB); használd a BrowsePass ablakot.", "{0} exceeds 32 MB; use BrowsePass.", [
            file.name,
          ])
        );
        continue;
      }
      const b64 = await readTalkFileAsBase64(file);
      queued.push({
        uri: `upload://${Date.now()}_${file.name}`,
        name: file.name,
        isDir: false,
        sizeBytes: file.size,
        uploadedFile: {
          name: file.name,
          mime: file.type || "application/octet-stream",
          data_base64: b64,
        },
      });
    }
    if (queued.length > 0) {
      setPendingAttachments((prev) => [...prev, ...queued].slice(0, 12));
      onShowToast(trf("{0} fájl csatolva", "{0} file(s) attached", [queued.length]));
    }
  };

  const handleToggleBubbleQuick = async () => {
    if (window.SkillPassAndroid) {
      const next = normalizeTalkNotificationPrefs({
        ...notifyPrefs,
        bubble_enabled: !notifyPrefs.bubble_enabled,
      });
      setNotifyPrefs(next);
      try {
        window.localStorage.setItem("sp_mobile_orb_hidden", next.bubble_enabled ? "0" : "1");
        window.dispatchEvent(
          new CustomEvent("sp-mobile-orb-visibility", { detail: { visible: next.bubble_enabled } })
        );
      } catch {
        // ignore
      }
      try {
        const saved = await api.talkNotificationPrefsSet(next);
        setNotifyPrefs(saved);
        onShowToast(
          saved.bubble_enabled
            ? tr(
                "Android Chat Buborékok bekapcsolva. Szükség esetén engedélyezd a rendszerbeállításokban.",
                "Android Chat Bubbles enabled. Allow bubbles in system settings if prompted."
              )
            : tr("Chat Head buborék kikapcsolva.", "Floating Chat Head disabled.")
        );
      } catch {
        // ignore
      }
      return;
    }

    const wantShow = !overlayVisible;
    try {
      if (wantShow) {
        if (!notifyPrefs.bubble_enabled || notifyPrefs.notify_dnd) {
          const next = normalizeTalkNotificationPrefs({
            ...notifyPrefs,
            bubble_enabled: true,
            notify_dnd: false,
          });
          setNotifyPrefs(next);
          await api.talkNotificationPrefsSet(next).catch(() => {});
        }
        try {
          window.localStorage.removeItem("sp_mobile_orb_hidden");
          window.dispatchEvent(new CustomEvent("sp-mobile-orb-visibility", { detail: { visible: true } }));
        } catch {
          // ignore
        }
        await openTalkQuickHub("chat");
        setOverlayVisible(true);
        onShowToast(tr("Lebegő Chat Heads megnyitva.", "Floating Chat Heads opened."));
      } else {
        try {
          window.localStorage.setItem("sp_mobile_orb_hidden", "1");
          window.dispatchEvent(new CustomEvent("sp-mobile-orb-visibility", { detail: { visible: false } }));
        } catch {
          // ignore
        }
        await hideTalkBubble();
        setOverlayVisible(false);
        onShowToast(tr("Lebegő Chat Heads elrejtve.", "Floating Chat Heads hidden."));
      }
    } catch {
      await showTalkBubble().catch(() => {});
    }
  };

  const handleToggleDndQuick = async () => {
    const next = normalizeTalkNotificationPrefs({
      ...notifyPrefs,
      notify_dnd: !notifyPrefs.notify_dnd,
    });
    setNotifyPrefs(next);
    try {
      const saved = await api.talkNotificationPrefsSet(next);
      setNotifyPrefs(saved);
      if (!window.SkillPassAndroid && saved.notify_dnd) {
        await hideTalkBubble();
      } else if (!window.SkillPassAndroid && saved.bubble_enabled && !saved.notify_dnd) {
        await showTalkBubble();
      }
      onShowToast(
        saved.notify_dnd
          ? tr("TalkPass Ne zavarj (DND) mód aktív.", "TalkPass Do Not Disturb enabled.")
          : tr("TalkPass értesítések újra aktívak.", "TalkPass notifications re-enabled.")
      );
    } catch {
      // ignore
    }
  };

  const handleSyncNow = async () => {
    if (syncingNow) return;
    setSyncingNow(true);
    try {
      const res = await api.syncTalkNow();
      await Promise.all([loadChannels(), loadDirectory()]);
      onShowToast(
        trf("Szinkron kész ({0} gép elérve, {1} új üzenet).", "Sync done ({0} peers, {1} new messages).", [res.peers_contacted, res.pulled_messages])
      );
    } catch (e) {
      onShowToast(String(e));
    } finally {
      setSyncingNow(false);
    }
  };

  const handleOpenMachineDm = async (m: TalkMachineEntryDto) => {
    if (m.is_self) {
      onShowToast(trf("{0} ez a jelenlegi géped.", "{0} is this machine.", [m.name]));
      return;
    }
    try {
      const ch = await api.openDirectTalk({
        target_type: "dm_device",
        target_id: m.node_id || m.id,
        target_label: m.name,
        topic: trf("Közvetlen P2P gép kapcsolat · {0} ({1})", "Direct P2P machine connection · {0} ({1})", [m.name, formatShortOs(m.os)]),
        target_meta: {
          os: m.os,
          logged_in_user_name: m.logged_in_user_name,
          logged_in_skillpass_id: m.logged_in_skillpass_id,
          logged_in_verified: m.logged_in_verified,
        },
      });
      setChannels((prev) => (prev.some((x) => x.id === ch.id) ? prev : [ch, ...prev]));
      setSelectedId(ch.id);
      setTab("chat");
      if (isMobile) setMobileView("chat");
    } catch (e) {
      onShowToast(String(e));
    }
  };

  const handleOpenUserDm = async (u: TalkUserEntryDto) => {
    try {
      const ch = await api.openDirectTalk({
        target_type: "dm_user",
        target_id: u.skillpass_id || u.email || u.id,
        target_label: u.display_name,
        topic: u.verified
          ? trf("Hitelesített SkillPass.ID beszélgetés · {0}", "Verified SkillPass.ID chat · {0}", [u.email || u.display_name])
          : trf("Helyi névjegy beszélgetés · {0}", "Local contact chat · {0}", [u.display_name]),
        target_meta: {
          verified: u.verified,
          email: u.email,
          skillpass_id: u.skillpass_id,
        },
      });
      setChannels((prev) => (prev.some((x) => x.id === ch.id) ? prev : [ch, ...prev]));
      setSelectedId(ch.id);
      setTab("chat");
      if (isMobile) setMobileView("chat");
    } catch (e) {
      onShowToast(String(e));
    }
  };

  const handleOpenAgentDm = async (a: TalkAgentEntryDto) => {
    try {
      const ch = await api.openDirectTalk({
        target_type: "dm_agent",
        target_id: a.id,
        target_label: a.name,
        topic: trf("AI Agent csatorna · {0}{1} · {2}", "AI Agent channel · {0}{1} · {2}", [a.provider.toUpperCase(), a.model_name ? ` (${a.model_name})` : "", a.machine_name]),
        target_meta: {
          provider: a.provider,
          model_name: a.model_name,
          machine_name: a.machine_name,
        },
      });
      setChannels((prev) => (prev.some((x) => x.id === ch.id) ? prev : [ch, ...prev]));
      setSelectedId(ch.id);
      setSelectedAgentId(a.id);
      setTab("chat");
      if (isMobile) setMobileView("chat");
      inputRef.current?.focus();
    } catch (e) {
      onShowToast(String(e));
    }
  };

  const detectTrigger = (val: string, caretPos: number | null) => {
    const match = detectActiveTrigger(val, caretPos);
    if (!match) {
      setTriggerMatch(null);
      return;
    }
    setTriggerMatch({
      sigil: match.sigil,
      query: match.query,
      startIdx: match.startIdx,
      endIdx: match.endIdx,
    });
    setTriggerHighlight(0);
  };

  const triggerSuggestions: TriggerSuggestion[] = useMemo(() => {
    if (!triggerMatch) return [];
    const q = triggerMatch.query.toLowerCase();

    if (triggerMatch.sigil === "@") {
      const userPool = directory?.users || [];
      const existing: TriggerSuggestion[] = [
        ...userPool
          .filter(
            (u) =>
              u.display_name.toLowerCase().includes(q) || u.email.toLowerCase().includes(q)
          )
          .slice(0, 5)
          .map((u) => ({
            id: `usr_${u.id}`,
            label: `@${u.display_name}`,
            sublabel: u.verified
              ? `SkillPass.ID ✓ · ${u.email || u.active_devices.join(", ")}`
              : u.email || tr("Névjegy", "Contact"),
            value: u.display_name,
          })),
        ...(directory?.agents || [])
          .filter((a) => a.name.toLowerCase().includes(q))
          .slice(0, 3)
          .map((a) => ({
            id: `agt_${a.id}`,
            label: `@${a.name}`,
            sublabel: `AI Agent · ${a.provider.toUpperCase()}`,
            value: a.name,
          })),
      ].slice(0, 7);

      if (triggerMatch.query.trim().length >= 2) {
        const clean = triggerMatch.query.trim();
        if (!existing.some((e) => e.value.toLowerCase() === clean.toLowerCase())) {
          existing.push({
            id: "create_person",
            label: trf("+ Új ember felvétele és meghívása: \"{0}\"", "+ Add and invite person: \"{0}\"", [clean]),
            sublabel: tr("Hozzáadás a ContactsPass-hoz és a szobához", "Add to ContactsPass and room"),
            isCreate: true,
            value: clean,
          });
        }
      }
      return existing;
    }

    if (triggerMatch.sigil === "+") {
      const ranked = rankEntitiesWithTf(
        q,
        projects.map((p) => ({ id: p.id, label: p.name, meta: p })),
        6
      );
      const existing: TriggerSuggestion[] = ranked.map((r) => ({
        id: `prj_${r.id}`,
        label: `+${r.label}`,
        sublabel: trf(
          "{0} feladat · {1}% egyezés",
          "{0} tasks · {1}% match",
          [r.meta?.tasks.length ?? 0, Math.round(r.score * 100)]
        ),
        value: r.label,
      }));
      if (triggerMatch.query.trim().length >= 2) {
        const clean = triggerMatch.query.trim();
        if (!existing.some((e) => e.value.toLowerCase() === clean.toLowerCase())) {
          existing.push({
            id: "create_project",
            label: trf("+ Új projekt létrehozása: \"{0}\"", "+ Create project: \"{0}\"", [clean]),
            sublabel: tr("Mentés üzenet küldésekor", "Saved when sending message"),
            isCreate: true,
            value: clean,
          });
        }
      }
      return existing;
    }

    const taskPool = (linkedProject ? [linkedProject, ...projects.filter((p) => p.id !== linkedProject.id)] : projects).flatMap((p) =>
      p.tasks.map((tsk) => ({ project: p, task: tsk }))
    );
    const rankedTasks = rankEntitiesWithTf(
      q,
      taskPool.map((x) => ({
        id: `${x.project.id}::${x.task.id}`,
        label: x.task.title,
        meta: x,
      })),
      6
    );
    const existing: TriggerSuggestion[] = rankedTasks.map((r) => ({
      id: `tsk_${r.id}`,
      label: `#${r.label}`,
      sublabel: trf(
        "Meglévő · {0} · {1}% ({2})",
        "Existing · {0} · {1}% ({2})",
        [r.meta?.task.status || "todo", Math.round(r.score * 100), r.meta?.project.name || ""]
      ),
      value: r.label,
    }));
    if (triggerMatch.query.trim().length >= 2) {
      const clean = triggerMatch.query.trim();
      existing.push({
        id: "create_task",
        label: trf("+ Új feladat létrehozása: \"{0}\"", "+ Create new task: \"{0}\"", [clean]),
        sublabel: linkedProject
          ? trf("Projektbe: {0} (küldéskor)", "In project: {0} (on send)", [linkedProject.name])
          : tr("Új / aktuális projektbe (küldéskor)", "In new / current project (on send)"),
        isCreate: true,
        value: clean,
      });
    }
    return existing;
  }, [triggerMatch, directory?.users, directory?.agents, projects, linkedProject, tr]);

  const invitePersonByName = async (name: string) => {
    if (!activeChannel) return;
    const clean = name.trim();
    if (!clean) return;
    if (!contacts.some((c) => c.name.toLowerCase() === clean.toLowerCase())) {
      const createdCnt = await api.upsertContact({
        name: clean,
        role_tag: "colleague",
        notes: trf("Meghívva TalkPass-ból ({0})", "Invited from TalkPass ({0})", [activeChannel.name]),
      });
      setContacts((prev) => [createdCnt, ...prev]);
    }
    if (!activeChannel.participants.includes(clean)) {
      const upd = await api.updateTalkChannel(activeChannel.id, {
        participants: [...activeChannel.participants, clean],
      });
      setChannels((prev) => prev.map((x) => (x.id === upd.id ? upd : x)));
    }
    onShowToast(trf("Meghívva: @{0}", "Invited @{0}", [clean]));
  };

  const ensureAndLinkProject = async (
    projectNameOrId: string,
    byId = false
  ): Promise<ProjectDto | null> => {
    if (!activeChannel) return null;
    let prj = byId
      ? projects.find((p) => p.id === projectNameOrId) || null
      : projects.find((p) => p.name.toLowerCase() === projectNameOrId.trim().toLowerCase()) || null;

    if (!prj && !byId && projectNameOrId.trim()) {
      prj = await api.createProject({
        name: projectNameOrId.trim(),
        description: trf("TalkPass szobából létrehozva: {0}", "Created from TalkPass room: {0}", [activeChannel.name]),
        tags: ["talkpass"],
        members: activeChannel.participants,
      });
      setProjects((prev) => [prj!, ...prev]);
      onShowToast(trf("Új projekt létrehozva: {0}", "Created project {0}", [prj.name]));
    }
    if (prj && activeChannel.project_id !== prj.id) {
      const upd = await api.updateTalkChannel(activeChannel.id, { project_id: prj.id });
      setChannels((prev) => prev.map((x) => (x.id === upd.id ? upd : x)));
    }
    return prj;
  };

  const createTaskQuick = async (
    taskTitle: string,
    targetProject: ProjectDto | null,
    assigneeName?: string,
    dueDate?: string
  ) => {
    if (!activeChannel || !taskTitle.trim()) return null;
    let prj = targetProject;
    if (!prj) {
      prj = linkedProject || (await ensureAndLinkProject(`TalkPass · ${activeChannel.name}`, false));
    }
    if (!prj) return null;
    const tsk = await api.createProjectTask(prj.id, {
      title: taskTitle.trim(),
      assignee: assigneeName || "",
      due_date: dueDate || "",
      folder_uri: activeChannel.linked_folder_uri || "",
      source_ref: `talkpass:${activeChannel.id}`,
    });
    setProjects((prev) =>
      prev.map((p) => (p.id === prj!.id ? { ...p, tasks: [tsk, ...p.tasks] } : p))
    );
    onShowToast(trf("Feladat létrehozva (#{0})", "Created task #{0}", [tsk.title]));
    return { project: prj, task: tsk };
  };

  const handleSelectSuggestion = async (item: TriggerSuggestion) => {
    if (!triggerMatch) return;
    const rawRest = msgInput.slice(triggerMatch.endIdx);
    const trailing = /^["\u201D\u201E\u00BB]/.test(rawRest) ? rawRest.slice(1) : rawRest;
    const tokenText = formatSymmetricTalkToken(triggerMatch.sigil, item.value);

    // Stage selections cleanly in the Unified Composer Action Bar — NEVER mutate DB prematurely!
    if (triggerMatch.sigil === "@") {
      const matchedAgent = directory?.agents.find(
        (a) => a.name.toLowerCase() === item.value.toLowerCase()
      );
      if (matchedAgent) {
        setSelectedAgentId(matchedAgent.id);
        setAgentApproved(false); // require explicit HITL approval before running
      }
    } else if (triggerMatch.sigil === "+") {
      if (item.isCreate) {
        setStagedProjectRef({ id: "", name: item.value, isNew: true });
      } else {
        const prj = projects.find((p) => p.name.toLowerCase() === item.value.toLowerCase());
        setStagedProjectRef(prj ? { id: prj.id, name: prj.name, isNew: false } : null);
      }
    } else if (triggerMatch.sigil === "#") {
      if (item.isCreate) {
        setStagedTaskRef(null);
        setTaskTokenMode("create");
      } else if (item.id.startsWith("tsk_") && item.id.includes("::")) {
        const [pid, tid] = item.id.slice(4).split("::");
        setStagedTaskRef({ projectId: pid, taskId: tid, taskTitle: item.value });
        setTaskTokenMode("append");
      }
    }

    const next =
      msgInput.slice(0, triggerMatch.startIdx) +
      tokenText +
      " " +
      trailing.replace(/^\s+/, "");
    setMsgInput(next);
    setTriggerMatch(null);
    inputRef.current?.focus();
  };

  const sendTalkMessage = async (
    bodyText: string,
    kind: "text" | "transcript" | "file" = "text"
  ) => {
    if (!activeChannel || sendingRef.current) return;
    const trimmed = bodyText.trim();
    const pendingAttachUri = attachUri.trim();
    const pendingAttachName = attachName.trim();
    const queuedItems = [...pendingAttachments];
    if (!trimmed && !pendingAttachUri && queuedItems.length === 0) return;

    sendingRef.current = true;
    setSendingMsg(true);

    // Immediately clear input & attachment bar before awaiting network/vault I/O
    setMsgInput("");
    setAttachUri("");
    setAttachName("");
    setPendingAttachments([]);
    setTriggerMatch(null);

    const effKind =
      queuedItems.length > 0 || pendingAttachUri
        ? kind === "text"
          ? "file"
          : kind
        : kind;
    const fallbackSummary =
      queuedItems.length > 0
        ? queuedItems.map((q) => q.name).join(", ")
        : pendingAttachName || pendingAttachUri;

    const tempId = `temp-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const optimisticMsg: TalkMessageDto = {
      id: tempId,
      channel_id: activeChannel.id,
      sender: effectiveSenderLabel,
      kind: effKind,
      body: trimmed || fallbackSummary,
      translated_body: "",
      lang: tr("hu", "en"),
      attachment_uri: pendingAttachUri || queuedItems[0]?.uri || "",
      attachment_name: pendingAttachName || fallbackSummary,
      attachments: queuedItems.map((q) => ({
        id: q.uri,
        name: q.name,
        size_bytes: q.sizeBytes,
        mime: q.uploadedFile?.mime || "application/octet-stream",
        sha256: "",
        is_dir: q.isDir,
        file_count: q.isDir ? 1 : 1,
        kind: q.isDir ? "p2p_package" : "inline_file",
        source_uri: q.uploadedFile ? "" : q.uri,
        download_url: "",
      })),
      sender_type: "user",
      sender_verified: Boolean(directory?.self_identity?.verified),
      sender_device_name: directory?.self_identity?.device_name || "",
      sender_device_os: directory?.self_identity?.device_os || "",
      delivery_status: "local",
      delivered_peers: [],
      created_at_ms: Date.now(),
    };
    setMessages((prev) => [...prev, optimisticMsg]);

    let resolvedProject = linkedProject;
    try {
      let stagedAttachments: TalkAttachmentDto[] = [];
      if (queuedItems.length > 0) {
        const localUris = queuedItems.filter((q) => !q.uploadedFile).map((q) => q.uri);
        const uploadedFiles = queuedItems
          .filter((q) => Boolean(q.uploadedFile))
          .map((q) => q.uploadedFile!);
        stagedAttachments = await api.uploadTalkAttachments(activeChannel.id, {
          uris: localUris,
          uploaded_files: uploadedFiles,
        });
      }

      const slashCmd = parseTalkSlashCommand(trimmed);
      if (slashCmd) {
        const targetProj = linkedProject || projects[0];
        if (!targetProj) {
          onShowToast(tr("Nincs kiválasztott projekt a parancshoz.", "No project available for slash command."));
        } else if (slashCmd.kind === "task") {
          const created = await api
            .createTaskFromTalkMessage(`slash-${Date.now()}`, {
              project_id: targetProj.id,
              title: slashCmd.title,
              body: trimmed,
              assignee_id: slashCmd.assignee,
              assignee_name: slashCmd.assignee,
            })
            .catch((e) => {
              onShowToast(String(e));
              return null;
            });
          if (created) {
            onShowToast(trf("Feladat létrehozva: #{0}", "Task created: #{0}", [created.task.title]));
          }
        } else if (slashCmd.kind === "edit") {
          const hit = targetProj.tasks.find(
            (t) => t.id === slashCmd.taskId || t.id.startsWith(slashCmd.taskId)
          );
          if (hit) {
            await api
              .amendTaskFromTalkMessage(`slash-${Date.now()}`, hit.id, {
                project_id: targetProj.id,
                amendment_text: slashCmd.text,
              })
              .then(() =>
                onShowToast(trf("Feladat módosítva: #{0}", "Task amended: #{0}", [hit.title]))
              )
              .catch((e) => onShowToast(String(e)));
          } else {
            onShowToast(tr("Nem található ilyen feladat ID.", "Task ID not found."));
          }
        } else if (slashCmd.kind === "assign") {
          const hit = targetProj.tasks.find(
            (t) => t.id === slashCmd.taskId || t.id.startsWith(slashCmd.taskId)
          );
          if (hit) {
            await api
              .updateProjectTask(targetProj.id, hit.id, {
                assignee: slashCmd.agent,
              })
              .then(() =>
                onShowToast(
                  trf("Kiosztva @{0} részére: #{1}", "Assigned to @{0}: #{1}", [
                    slashCmd.agent,
                    hit.title,
                  ])
                )
              )
              .catch((e) => onShowToast(String(e)));
          }
        } else if (slashCmd.kind === "handoff") {
          const escMatch = Object.values(escalationsById).find(
            (e) => e.task_id === slashCmd.taskId || e.id === slashCmd.taskId || e.id.startsWith(slashCmd.taskId)
          );
          if (escMatch) {
            await api
              .reassignEscalationHuman(escMatch.id, slashCmd.person)
              .then((r) => {
                setEscalationsById((prev) => ({ ...prev, [r.escalation.id]: r.escalation }));
                notifyEscalationsChanged();
                onShowToast(
                  trf("Átadva @{0} részére.", "Handed off to @{0}.", [slashCmd.person])
                );
              })
              .catch((e) => onShowToast(String(e)));
          } else {
            onShowToast(tr("Nem található ilyen eszkaláció/feladat.", "No matching escalation/task found."));
          }
        }
      }

      const parsedTokens = extractTalkTokens(trimmed);
      const inferredDue = extractDueDate(trimmed);
      const inferredPriority = extractPrioritySlot(trimmed);
      const inferredStatus = extractStatusSlot(trimmed);
      const humanMentions = parsedTokens.mentions.filter(
        (person) =>
          !directory?.agents.some((a) => a.name.toLowerCase() === person.toLowerCase())
      );

      for (const person of humanMentions) {
        await invitePersonByName(person).catch(() => {});
      }
      if (stagedProjectRef?.id) {
        resolvedProject = await ensureAndLinkProject(stagedProjectRef.id, true).catch(
          () => resolvedProject
        );
      } else {
        for (const prjTok of parsedTokens.projects) {
          const fuzzyPrj = rankEntitiesWithTf(
            prjTok,
            projects.map((p) => ({ id: p.id, label: p.name, meta: p })),
            1
          ).find((x) => x.score >= 0.78);
          resolvedProject = await ensureAndLinkProject(
            fuzzyPrj ? fuzzyPrj.id : prjTok,
            Boolean(fuzzyPrj)
          ).catch(() => resolvedProject);
        }
      }

      if (taskTokenMode !== "mention_only") {
        const taskTokensToProcess =
          parsedTokens.tasks.length > 0
            ? parsedTokens.tasks
            : stagedTaskRef?.taskTitle
              ? [stagedTaskRef.taskTitle]
              : [];
        for (const tskTok of taskTokensToProcess) {
          const cleanTsk = tskTok.trim();
          const candidateProjects = resolvedProject
            ? [resolvedProject, ...projects.filter((p) => p.id !== resolvedProject?.id)]
            : projects;
          let existingHit: { proj: ProjectDto; task: ProjectDto["tasks"][number] } | null = null;
          if (taskTokenMode !== "create") {
            if (stagedTaskRef?.taskId && stagedTaskRef?.projectId) {
              const sp = candidateProjects.find((p) => p.id === stagedTaskRef.projectId);
              const st = sp?.tasks.find((t) => t.id === stagedTaskRef.taskId);
              if (sp && st) existingHit = { proj: sp, task: st };
            }
            if (!existingHit) {
              const allTaskCandidates = candidateProjects.flatMap((p) =>
                p.tasks.map((t) => ({ id: `${p.id}::${t.id}`, label: t.title, meta: { proj: p, task: t } }))
              );
              const fuzzyHit = rankEntitiesWithTf(cleanTsk, allTaskCandidates, 1).find(
                (r) => r.score >= 0.62
              );
              if (fuzzyHit?.meta) {
                existingHit = fuzzyHit.meta;
              }
            }
          }
          if (existingHit) {
            const stamp = new Date().toLocaleString(bcp47);
            const noteLine = `[TalkPass · #${activeChannel.name} · ${stamp}] ${effectiveSenderLabel}: ${trimmed}`;
            const nextDesc = existingHit.task.description?.trim()
              ? `${existingHit.task.description.trim()}\n\n${noteLine}`
              : noteLine;
            const updTask = await api
              .updateProjectTask(existingHit.proj.id, existingHit.task.id, {
                description: nextDesc,
                assignee:
                  taskTokenMode === "edit" && humanMentions[0]
                    ? humanMentions[0]
                    : existingHit.task.assignee || humanMentions[0] || undefined,
                due_date: inferredDue || undefined,
                priority: inferredPriority || undefined,
                status: inferredStatus || undefined,
              })
              .catch(() => null);
            if (updTask) {
              setProjects((prev) =>
                prev.map((p) =>
                  p.id === existingHit!.proj.id
                    ? {
                        ...p,
                        tasks: p.tasks.map((t) => (t.id === updTask.id ? updTask : t)),
                      }
                    : p
                )
              );
              onShowToast(
                taskTokenMode === "edit"
                  ? trf("Feladat szerkesztve (#{0})", "Task updated (#{0})", [existingHit.task.title])
                  : trf("Hozzáírva a feladathoz (#{0})", "Appended note to task (#{0})", [
                      existingHit.task.title,
                    ])
              );
            }
          } else {
            await createTaskQuick(
              cleanTsk,
              resolvedProject,
              humanMentions[0] || "",
              inferredDue
            ).catch(() => {});
          }
        }
      }
      setStagedTaskRef(null);
      setStagedProjectRef(null);

      // Send a direct TalkPass notification/Chat-Head ping to mentioned non-self SkillPass.ID users
      for (const person of parsedTokens.mentions) {
        const lowP = person.trim().toLowerCase();
        const dirUser = directory?.users.find(
          (u) =>
            !u.is_self &&
            (u.display_name.toLowerCase() === lowP ||
              u.email.toLowerCase() === lowP ||
              u.skillpass_id.toLowerCase() === lowP)
        );
        if (dirUser) {
          const alreadyInDm =
            activeChannel.target_type === "dm_user" &&
            (activeChannel.target_id || "").toLowerCase() ===
              (dirUser.skillpass_id || dirUser.email || dirUser.id).toLowerCase();
          if (!alreadyInDm) {
            void api
              .openDirectTalk({
                target_type: "dm_user",
                target_id: dirUser.skillpass_id || dirUser.email || dirUser.id,
                target_label: dirUser.display_name,
              })
              .then((dmCh) =>
                api.createTalkMessage(dmCh.id, {
                  sender: effectiveSenderLabel,
                  kind: "text",
                  body: `🔔 #${activeChannel.name}: ${trimmed}`,
                  translated_body: "",
                  lang: tr("hu", "en"),
                  attachment_uri: "",
                  attachment_name: "",
                  sender_type: "user",
                })
              )
              .catch(() => {});
          }
        }
      }

      const translated = simpleTranslateSubtitle(trimmed, subtitleLang);
      if (translated) setLiveSubtitle(`${effectiveSenderLabel}: ${translated}`);

      const msg = await api.createTalkMessage(activeChannel.id, {
        sender: effectiveSenderLabel,
        kind: effKind,
        body: trimmed || fallbackSummary,
        translated_body: translated,
        lang: tr("hu", "en"),
        attachment_uri:
          pendingAttachUri ||
          stagedAttachments[0]?.source_uri ||
          stagedAttachments[0]?.download_url ||
          "",
        attachment_name:
          pendingAttachName ||
          (stagedAttachments.length > 0
            ? stagedAttachments.map((a) => a.name).join(", ")
            : ""),
        attachments: stagedAttachments,
        sender_type: "user",
      });
      setMessages((prev) => {
        const replaced = prev.map((m) => (m.id === tempId ? msg : m));
        // Deduplicate if SSE event arrived simultaneously
        const seen = new Set<string>();
        return replaced.filter((m) => {
          if (seen.has(m.id)) return false;
          seen.add(m.id);
          return true;
        });
      });
      scrollMessagesToBottom();

      const targetAgent =
        selectedAgentId ||
        (activeChannel.target_type === "dm_agent" ? activeChannel.target_id || "" : "");

      const canInvokeAgent =
        Boolean(targetAgent && trimmed) &&
        (activeChannel.target_type === "dm_agent" || agentApproved);

      if (canInvokeAgent) {
        setAgentApproved(false);
        api
          .sendTalkAgentReply(activeChannel.id, {
            agent_id: targetAgent,
            prompt: trimmed,
            execute_live: true,
          })
          .then(() => api.listTalkMessages(activeChannel.id))
          .then(setMessages)
          .catch((e) => onShowToast(String(e)));
      }

      // Non-blocking TF.js 2.0 intent prediction with fuzzy project/task/agent matching
      void analyzeTalkIntent(trimmed, {
        currentProjectName: resolvedProject?.name || linkedProject?.name,
        projects: projects.map((p) => ({ id: p.id, name: p.name })),
        tasks: projects.flatMap((p) =>
          p.tasks.map((t) => ({ id: t.id, title: t.title, projectId: p.id }))
        ),
        agents: (directory?.agents || []).map((a) => ({ id: a.id, name: a.name })),
      }).then((pred) => {
        if (pred) {
          setTfPrediction(pred);
          setTfDraftProject(pred.projectName);
          setTfDraftTask(pred.taskTitle);
          setTfDraftAssignee(pred.people[0] || activeChannel.participants[0] || "");
          setTfDraftDue(pred.dueDate);
        }
      });
    } catch (e) {
      setMessages((prev) => prev.filter((m) => m.id !== tempId));
      setMsgInput(trimmed);
      if (pendingAttachUri) {
        setAttachUri(pendingAttachUri);
        setAttachName(pendingAttachName);
      }
      onShowToast(String(e));
    } finally {
      sendingRef.current = false;
      setSendingMsg(false);
    }
  };

  const handleExecuteTfSuggestion = async () => {
    if (!tfPrediction || !activeChannel || tfBusy) return;
    setTfBusy(true);
    try {
      let createdPrj: ProjectDto | null = linkedProject;
      if (
        tfPrediction.intent === "create_project_and_task" ||
        tfPrediction.intent === "create_project"
      ) {
        createdPrj = await ensureAndLinkProject(
          tfDraftProject || tr("Új Projekt", "New Project"),
          false
        );
      }
      if (tfDraftAssignee.trim()) {
        await invitePersonByName(tfDraftAssignee.trim());
      }
      if (
        tfPrediction.intent === "create_project_and_task" ||
        tfPrediction.intent === "create_task"
      ) {
        await createTaskQuick(
          tfDraftTask || tr("Új feladat", "New task"),
          createdPrj,
          tfDraftAssignee.trim(),
          tfDraftDue
        );
      }

      const confirmText = `${tr("TensorFlow.js művelet végrehajtva:", "TensorFlow.js action executed:")} +${createdPrj?.name || tfDraftProject}${
        tfPrediction.intent !== "create_project"
          ? ` · #${tfDraftTask}`
          : ""
      }${tfDraftAssignee ? ` · @${tfDraftAssignee}` : ""}`;

      const sysMsg = await api.createTalkMessage(activeChannel.id, {
        sender: "TensorFlow.js AI",
        kind: "system",
        body: confirmText,
        lang: tr("hu", "en"),
        sender_type: "agent",
      });
      setMessages((prev) => (prev.some((m) => m.id === sysMsg.id) ? prev : [...prev, sysMsg]));
      setTfPrediction(null);
    } catch (e) {
      onShowToast(String(e));
    } finally {
      setTfBusy(false);
    }
  };

  const handleToggleTranscript = () => {
    if (transcribing) {
      speechRecRef.current?.stop();
      speechRecRef.current = null;
      setTranscribing(false);
      return;
    }
    const win = window as unknown as {
      SpeechRecognition?: new () => {
        lang: string;
        continuous: boolean;
        interimResults: boolean;
        onresult:
          | ((ev: { results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }> }) => void)
          | null;
        onerror: (() => void) | null;
        onend: (() => void) | null;
        start: () => void;
        stop: () => void;
      };
      webkitSpeechRecognition?: new () => {
        lang: string;
        continuous: boolean;
        interimResults: boolean;
        onresult:
          | ((ev: { results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }> }) => void)
          | null;
        onerror: (() => void) | null;
        onend: (() => void) | null;
        start: () => void;
        stop: () => void;
      };
    };
    const Rec = win.SpeechRecognition || win.webkitSpeechRecognition;
    if (!Rec) {
      void handleToggleDictation("chat");
      return;
    }
    const rec = new Rec();
    rec.lang = bcp47;
    rec.continuous = true;
    rec.interimResults = true;
    rec.onresult = (ev) => {
      const idx = ev.results.length - 1;
      if (idx < 0) return;
      const item = ev.results[idx];
      const text = item[0]?.transcript?.trim() || "";
      if (item.isFinal && text) {
        void sendTalkMessage(text, "transcript");
      } else if (text) {
        setLiveSubtitle(`${effectiveSenderLabel}: ${text}`);
      }
    };
    rec.onerror = () => setTranscribing(false);
    rec.onend = () => setTranscribing(false);
    rec.start();
    speechRecRef.current = rec;
    setTranscribing(true);
  };

  const handleToggleRecord = () => {
    if (recording && recorderRef.current) {
      recorderRef.current.stop();
      setRecording(false);
      return;
    }
    const activeStream = callEngineRef.current?.getActiveRecordableStream();
    if (!activeStream || typeof MediaRecorder === "undefined") {
      onShowToast(
        tr(
          "Felvételhez előbb indíts videó/hanghívást vagy képernyőmegosztást.",
          "Start a call or screen share before recording."
        )
      );
      return;
    }
    recordedChunksRef.current = [];
    const rec = new MediaRecorder(activeStream);
    rec.ondataavailable = (ev) => {
      if (ev.data.size > 0) recordedChunksRef.current.push(ev.data);
    };
    rec.onstop = () => {
      const blob = new Blob(recordedChunksRef.current, { type: "video/webm" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `talkpass-${activeChannel?.name || "meeting"}-${Date.now()}.webm`;
      a.click();
      URL.revokeObjectURL(url);
      onShowToast(tr("Beszélgetés felvétele letöltve (.webm).", "Recording saved (.webm)."));
    };
    rec.start();
    recorderRef.current = rec;
    setRecording(true);
  };

  const handleToggleDictation = async (target: "chat" | "notes") => {
    const ctrl = dictationRef.current;
    if (!ctrl) return;
    if (dictationState.phase === "transcribing" || dictationState.phase === "loading") {
      return;
    }
    if (dictationState.phase === "recording") {
      try {
        const res = await ctrl.stopAndTranscribe(dictationLang);
        const text = res.text.trim();
        if (!text) {
          onShowToast(tr("Nem volt felismerhető beszéd a felvételben.", "No speech detected."));
          return;
        }
        if (target === "notes") {
          setNotesDraft((prev) => (prev ? `${prev}\n${text}` : text));
          setNotesDirty(true);
          onShowToast(
            trf("Diktálás hozzáfűzve a jegyzethez ({0} ms)", "Dictation added to notes ({0} ms)", [res.elapsedMs])
          );
        } else if (dictationAutoSend && activeChannel) {
          await sendTalkMessage(text, "transcript");
        } else {
          const next = msgInput.trim() ? `${msgInput.trimEnd()} ${text}` : text;
          setMsgInput(next);
          detectTrigger(next, next.length);
          inputRef.current?.focus();
          onShowToast(
            trf("Diktált szöveg beillesztve ({0} ms CPU)", "Transcribed in {0} ms (CPU)", [res.elapsedMs])
          );
        }
      } catch (err) {
        onShowToast(String(err));
      }
      return;
    }

    setDictationTarget(target);
    try {
      await ctrl.startRecording();
    } catch (err) {
      onShowToast(String(err));
    }
  };

  const handleConvert = async (target: "project" | "task") => {
    if (!activeChannel) return;
    try {
      const res = await api.convertTalkChannel(activeChannel.id, {
        target,
        project_id: activeChannel.project_id || projects[0]?.id,
      });
      onShowToast(
        target === "project"
          ? trf("Új projekt létrehozva: {0}", "Project created: {0}", [res.project?.name || ""])
          : trf("Feladat létrehozva: {0}", "Task created: {0}", [res.task?.title || ""])
      );
      onOpenProjectPass?.(res.project?.id || res.task?.project_id);
    } catch (err) {
      onShowToast(String(err));
    }
  };

  const handleExportNotes = () => {
    if (!activeChannel) return;
    const transcriptMd = messages
      .map((m) => `- **${m.sender}** [${m.kind}${m.sender_device_name ? ` · ${m.sender_device_name}` : ""}]: ${m.body}`)
      .join("\n");
    const full = `# ${activeChannel.name}\n\n${notesDraft}\n\n## ${tr("Átirat & Üzenetek", "Transcript & Messages")}\n${transcriptMd}\n`;
    const blob = new Blob([full], { type: "text/markdown;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${activeChannel.name.replace(/\s+/g, "_")}.md`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const saveWhiteboard = async (nextStrokes: TalkWhiteboardStroke[]) => {
    if (!activeChannel) return;
    setStrokes(nextStrokes);
    try {
      await api.updateTalkChannel(activeChannel.id, { whiteboard_strokes: nextStrokes });
    } catch {
      // non-fatal
    }
  };

  const insertSigil = (sigil: "@" | "+" | "#") => {
    const sep = msgInput && !msgInput.endsWith(" ") ? " " : "";
    const next = `${msgInput}${sep}${sigil}"`;
    setMsgInput(next);
    detectTrigger(next, next.length);
    inputRef.current?.focus();
  };

  const composerTokens = useMemo(() => extractTalkTokens(msgInput), [msgInput]);

  const handleChipClick = async (sigil: "@" | "+" | "#", value: string) => {
    const clean = value.trim();
    const low = clean.toLowerCase();
    if (!clean) return;
    if (sigil === "+") {
      try {
        const prj = await ensureAndLinkProject(clean, false);
        if (prj) {
          onOpenProjectPass?.(prj.id);
        }
      } catch (e) {
        onShowToast(String(e));
      }
      return;
    }
    if (sigil === "#") {
      const searchOrder = linkedProject
        ? [linkedProject, ...projects.filter((p) => p.id !== linkedProject.id)]
        : projects;
      for (const p of searchOrder) {
        const t = p.tasks.find((x) => x.title.trim().toLowerCase() === low);
        if (t) {
          setChipTaskModal({
            projectId: p.id,
            projectName: p.name,
            taskId: t.id,
            taskTitle: t.title,
            status: t.status,
            description: t.description,
            noteDraft: "",
            busy: false,
          });
          return;
        }
      }
      const fallbackProj = linkedProject || projects[0] || null;
      setChipTaskModal({
        projectId: fallbackProj?.id || "",
        projectName: fallbackProj?.name || tr("TalkPass Projekt", "TalkPass Project"),
        taskTitle: clean,
        status: "todo",
        description: "",
        noteDraft: "",
        busy: false,
      });
      return;
    }
    const dirUser = directory?.users.find(
      (u) =>
        !u.is_self &&
        (u.display_name.toLowerCase() === low ||
          u.email.toLowerCase() === low ||
          u.skillpass_id.toLowerCase() === low)
    );
    if (dirUser) {
      try {
        const ch = await api.openDirectTalk({
          target_type: "dm_user",
          target_id: dirUser.skillpass_id || dirUser.email || dirUser.id,
          target_label: dirUser.display_name,
        });
        setChannels((prev) => (prev.some((x) => x.id === ch.id) ? prev : [ch, ...prev]));
        setSelectedId(ch.id);
        return;
      } catch (e) {
        onShowToast(String(e));
      }
    }
    const ag = directory?.agents.find((a) => a.name.toLowerCase() === low);
    if (ag) {
      setSelectedAgentId(ag.id);
      inputRef.current?.focus();
      onShowToast(trf("AI Agent kiválasztva: {0}", "Selected AI Agent: {0}", [ag.name]));
      return;
    }
    if (onOpenContactsPass) {
      onOpenContactsPass();
    } else {
      onShowToast(`@${clean}`);
    }
  };

  const qLower = dirSearch.trim().toLowerCase();
  const roomChannels = useMemo(
    () =>
      channels.filter(
        (c) =>
          (!c.target_type || c.target_type === "room") &&
          (!qLower ||
            c.name.toLowerCase().includes(qLower) ||
            c.topic.toLowerCase().includes(qLower))
      ),
    [channels, qLower]
  );

  const filteredMachines = useMemo(
    () =>
      (directory?.machines || []).filter(
        (m) =>
          !qLower ||
          (m.name || "").toLowerCase().includes(qLower) ||
          (m.os || "").toLowerCase().includes(qLower) ||
          (m.logged_in_user_name || "").toLowerCase().includes(qLower)
      ),
    [directory?.machines, qLower]
  );

  const filteredUsers = useMemo(
    () =>
      (directory?.users || []).filter(
        (u) =>
          !qLower ||
          u.display_name.toLowerCase().includes(qLower) ||
          u.email.toLowerCase().includes(qLower)
      ),
    [directory?.users, qLower]
  );

  const filteredAgents = useMemo(
    () =>
      (directory?.agents || []).filter(
        (a) =>
          !qLower ||
          a.name.toLowerCase().includes(qLower) ||
          a.provider.toLowerCase().includes(qLower) ||
          a.model_name.toLowerCase().includes(qLower)
      ),
    [directory?.agents, qLower]
  );

  const visibleMessages = useMemo(() => {
    if (msgFilter === "all") return messages;
    return messages.filter((m) => {
      const cls = classifyMessageIdentity(m);
      if (msgFilter === "agents") return cls.role === "agent" || cls.role === "system";
      if (msgFilter === "humans") return cls.role === "user" || cls.role === "device";
      if (msgFilter === "files") {
        return Boolean(m.attachment_uri) || Boolean(m.attachments && m.attachments.length > 0);
      }
      if (msgFilter === "decisions") {
        return m.kind === "escalation_card";
      }
      return true;
    });
  }, [messages, msgFilter]);

  const sharedFiles = messages.filter(
    (m) => Boolean(m.attachment_uri) || Boolean(m.attachments && m.attachments.length > 0)
  );
  const syncStatus = directory?.sync_status;
  const activeAgentObj = useMemo(
    () => (directory?.agents || []).find((a) => a.id === selectedAgentId) || null,
    [directory?.agents, selectedAgentId]
  );

  const activeChannelBadge = useMemo(() => {
    if (!activeChannel) return null;
    if (activeChannel.target_type === "dm_device") {
      return { cls: "device", label: tr("Közvetlen gép kapcsolat", "Direct device link") };
    }
    if (activeChannel.target_type === "dm_user") {
      const verified = Boolean((activeChannel.target_meta as Record<string, unknown> | undefined)?.verified);
      return {
        cls: verified ? "verified" : "user",
        label: verified ? "SkillPass.ID DM" : tr("Privát beszélgetés", "Private chat"),
      };
    }
    if (activeChannel.target_type === "dm_agent") {
      return { cls: "agent", label: tr("AI Agent csatorna", "AI Agent channel") };
    }
    const isPriv =
      activeChannel.visibility === "private" ||
      String((activeChannel.target_meta as Record<string, unknown> | undefined)?.visibility || "") === "private";
    return {
      cls: isPriv ? "private" : "room",
      label: isPriv ? tr("Zárt szoba", "Private room") : tr("Nyílt szoba", "Public room"),
    };
  }, [activeChannel, tr]);

  const activeChannelTokens = useMemo(() => {
    const set = new Set<string>();
    if (!activeChannel) return set;
    for (const p of activeChannel.participants || []) {
      const c = p.trim().toLowerCase();
      if (c) set.add(c);
    }
    const metaIds = (activeChannel.target_meta as Record<string, unknown> | undefined)?.member_ids;
    if (Array.isArray(metaIds)) {
      for (const m of metaIds) {
        if (typeof m === "string" && m.trim()) set.add(m.trim().toLowerCase());
      }
    }
    if (activeChannel.target_label) set.add(activeChannel.target_label.trim().toLowerCase());
    if (activeChannel.target_id) set.add(activeChannel.target_id.trim().toLowerCase());
    return set;
  }, [activeChannel]);

  const isMemberInActiveRoom = useCallback(
    (tokens: Array<string | undefined | null>) => {
      if (!activeChannel) return false;
      const isPublicRoom =
        (!activeChannel.target_type || activeChannel.target_type === "room") &&
        activeChannel.visibility !== "private" &&
        String((activeChannel.target_meta as Record<string, unknown> | undefined)?.visibility || "") !== "private";
      for (const t of tokens) {
        const clean = (t || "").trim().toLowerCase();
        if (clean && activeChannelTokens.has(clean)) return true;
      }
      return isPublicRoom && activeChannel.participants.length === 0;
    },
    [activeChannel, activeChannelTokens]
  );

  const openRoomMembersEditor = () => {
    if (!activeChannel) return;
    const isPriv =
      activeChannel.visibility === "private" ||
      String((activeChannel.target_meta as Record<string, unknown> | undefined)?.visibility || "") === "private";
    setEditRoomVis(isPriv ? "private" : "public");
    setEditRoomParticipants([...(activeChannel.participants || [])]);
    const mIds = (activeChannel.target_meta as Record<string, unknown> | undefined)?.member_ids;
    setEditRoomMemberIds(Array.isArray(mIds) ? mIds.filter((x): x is string => typeof x === "string") : []);
    setShowMembersModal(true);
  };

  return (
    <div
      className={`superapp-split talk-v2-shell ${isMobile ? `is-mobile talk-mobile-${mobileView}` : ""}`}
    >
      <aside className="superapp-sidebar talk-v2-sidebar">
        <div className="superapp-side-head">
          <div style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0 }}>
            <MessageSquare size={18} color="#7c3aed" style={{ flexShrink: 0 }} />
            <strong className="truncate">TalkPass</strong>
            {syncStatus && (
              <span
                className={`talk-v2-mesh-dot ${
                  syncStatus.authorized_peers > 0 || syncStatus.cloud_synced ? "online" : "idle"
                }`}
                style={{ flexShrink: 0 }}
                title={
                  syncStatus.authorized_peers > 0 && syncStatus.cloud_synced
                    ? trf("{0} gép online P2P + Felhő szinkron aktív", "{0} peers online P2P + Cloud sync active", [syncStatus.authorized_peers])
                    : syncStatus.authorized_peers > 0
                      ? trf("{0} gép online P2P hálózaton", "{0} peers online on P2P mesh", [syncStatus.authorized_peers])
                      : syncStatus.cloud_synced
                        ? tr("SkillPass.space titkosított felhőszinkron aktív", "SkillPass.space encrypted cloud sync active")
                        : tr("Várakozás más gépekre P2P-n", "Waiting for other peers on P2P")
                }
              />
            )}
          </div>
          <div style={{ display: "flex", gap: 4, flexShrink: 0 }}>
            <button
              type="button"
              className={`btn-xs${notifyPrefs.bubble_enabled ? " primary" : ""}`}
              onClick={() => void handleToggleBubbleQuick()}
              title={
                notifyPrefs.bubble_enabled
                  ? tr("Chat Head buborék BE — kattints a kikapcsoláshoz", "Floating Chat Head ON — click to hide")
                  : tr("Chat Head buborék KI — kattints a bekapcsoláshoz", "Floating Chat Head OFF — click to enable")
              }
              aria-label={tr("Lebegő Chat Head buborék", "Floating Chat Head bubble")}
            >
              <MessageCircle size={12} />
            </button>
            <button
              type="button"
              className="btn-xs"
              onClick={() => void handleToggleDndQuick()}
              title={
                notifyPrefs.notify_dnd
                  ? tr("Ne zavarj (DND) aktív — kattints a feloldáshoz", "Do Not Disturb ON — click to unmute")
                  : tr("Értesítések némítása (Ne zavarj)", "Mute notifications (Do Not Disturb)")
              }
              aria-label={tr("Ne zavarj (DND)", "Do Not Disturb")}
            >
              {notifyPrefs.notify_dnd ? <BellOff size={12} /> : <Bell size={12} />}
            </button>
            <button
              type="button"
              className="btn-xs"
              onClick={() => void handleSyncNow()}
              disabled={syncingNow}
              title={tr(
                "P2P és szinkronmappa azonnali frissítése (Windows / Mac)",
                "Sync P2P & sync folder now (Windows / Mac)"
              )}
            >
              <RefreshCw size={12} className={syncingNow ? "spin" : ""} />
            </button>
            <button
              type="button"
              className="btn-xs primary"
              style={{ whiteSpace: "nowrap" }}
              onClick={() => setShowNewChannel((v) => !v)}
            >
              <Plus size={12} /> {tr("Szoba", "Room")}
            </button>
          </div>
        </div>

        {/* Self Identity & Cross-Machine Mesh Card */}
        <div className="talk-v2-self-card">
          <div className="talk-v2-self-row">
            {selfId?.verified ? (
              <span className="talk-v2-id-pill verified" title={`SkillPass.ID: ${selfId.skillpass_id}`}>
                <ShieldCheck size={12} /> SkillPass.ID ✓
              </span>
            ) : (
              <span
                className="talk-v2-id-pill local"
                title={tr("Nincs aktív SkillPass.ID munkamenet", "No active SkillPass.ID session")}
              >
                <ShieldAlert size={12} /> {tr("Helyi profil", "Local profile")}
              </span>
            )}
            <span
              className={`talk-v2-net-pill ${(syncStatus?.authorized_peers ?? 0) > 0 || syncStatus?.cloud_synced ? "online" : ""}`}
            >
              {(syncStatus?.authorized_peers ?? 0) > 0 && syncStatus?.cloud_synced ? (
                <>
                  <Wifi size={11} /> {syncStatus?.authorized_peers} {tr("P2P + Felhő", "P2P + Cloud")}
                </>
              ) : (syncStatus?.authorized_peers ?? 0) > 0 ? (
                <>
                  <Wifi size={11} /> {syncStatus?.authorized_peers} {tr("gép P2P", "peers P2P")}
                </>
              ) : syncStatus?.cloud_synced ? (
                <>
                  <Wifi size={11} /> {tr("Felhő szinkron", "Cloud sync")}
                </>
              ) : (
                <>
                  <WifiOff size={11} /> {tr("P2P kész", "P2P ready")}
                </>
              )}
            </span>
          </div>
          <div className="talk-v2-self-meta">
            <strong className="truncate">{effectiveSenderLabel}</strong>
            <span className="muted-sm truncate">
              <Laptop size={11} /> {selfId?.device_name || tr("Ez a gép", "This machine")}
              {selfId?.device_os ? ` · ${formatShortOs(selfId.device_os)}` : ""}
            </span>
          </div>
        </div>

        {showNewChannel && (
          <div className="modal-backdrop">
            <div className="modal-box" style={{ maxWidth: 540 }} onClick={(e) => e.stopPropagation()}>
              <div className="modal-header">
                <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                  <Plus size={17} />
                  <strong>{tr("Új TalkPass szoba létrehozása", "Create New TalkPass Room")}</strong>
                </div>
                <button type="button" className="icon-btn" onClick={() => setShowNewChannel(false)}>
                  <X size={16} />
                </button>
              </div>
              <form
                className="modal-body"
                style={{ display: "flex", flexDirection: "column", gap: 10 }}
                onSubmit={async (e) => {
                  e.preventDefault();
                  if (!newChnName.trim()) return;
                  const parts = Array.from(new Set([effectiveSenderLabel, ...newChnInvites].filter(Boolean)));
                  const ch = await api.createTalkChannel({
                    name: newChnName.trim(),
                    topic: newChnTopic.trim(),
                    visibility: newChnVisibility,
                    participants: parts,
                    target_meta: {
                      visibility: newChnVisibility,
                      member_ids: newChnMemberIds,
                    },
                  });
                  setChannels((prev) => [ch, ...prev]);
                  setSelectedId(ch.id);
                  setNewChnName("");
                  setNewChnTopic("");
                  setNewChnVisibility("public");
                  setNewChnInvites([]);
                  setNewChnMemberIds([]);
                  setShowNewChannel(false);
                  if (isMobile) setMobileView("chat");
                }}
              >
                <input
                  required
                  value={newChnName}
                  onChange={(e) => setNewChnName(e.target.value)}
                  placeholder={tr("Szoba / meeting neve...", "Room / meeting name...")}
                />
                <input
                  value={newChnTopic}
                  onChange={(e) => setNewChnTopic(e.target.value)}
                  placeholder={tr("Téma (opcionális)...", "Topic (optional)...")}
                />
                <div className="talk-v2-vis-grid" role="radiogroup" aria-label={tr("Szoba láthatósága", "Room visibility")}>
                  <button
                    type="button"
                    role="radio"
                    aria-checked={newChnVisibility === "public"}
                    className={`talk-v2-vis-card ${newChnVisibility === "public" ? "active" : ""}`}
                    onClick={() => setNewChnVisibility("public")}
                  >
                    <div style={{ display: "flex", alignItems: "center", gap: 6, fontWeight: 700, fontSize: 12.5 }}>
                      <Globe size={14} color="#10b981" />
                      <span>{tr("Nyílt szoba", "Public Room")}</span>
                    </div>
                    <span className="muted-sm">
                      {tr("Minden csatlakoztatott gép és csapattárs látja és beléphet.", "Visible to all connected devices and team members.")}
                    </span>
                  </button>
                  <button
                    type="button"
                    role="radio"
                    aria-checked={newChnVisibility === "private"}
                    className={`talk-v2-vis-card ${newChnVisibility === "private" ? "active" : ""}`}
                    onClick={() => setNewChnVisibility("private")}
                  >
                    <div style={{ display: "flex", alignItems: "center", gap: 6, fontWeight: 700, fontSize: 12.5 }}>
                      <Lock size={14} color="#f59e0b" />
                      <span>{tr("Zárt szoba", "Private Room")}</span>
                    </div>
                    <span className="muted-sm">
                      {tr("Csak a lent kijelölt meghívott felhasználók és gépek látják.", "Visible only to invited people and devices below.")}
                    </span>
                  </button>
                </div>
                <div>
                  <strong style={{ fontSize: 12 }}>
                    {tr("Résztvevők / Gépek meghívása", "Invite People / Devices")}
                  </strong>
                  <div className="talk-v2-invite-grid">
                    {(directory?.users || []).filter((u) => !u.is_self).map((u) => {
                      const tok = u.skillpass_id || u.email || u.display_name;
                      const sel = newChnInvites.includes(u.display_name);
                      return (
                        <button
                          key={`inv-u-${u.id}`}
                          type="button"
                          className={`talk-v2-invite-chip ${sel ? "selected" : ""}`}
                          onClick={() => {
                            setNewChnInvites((prev) =>
                              sel ? prev.filter((x) => x !== u.display_name) : [...prev, u.display_name]
                            );
                            if (tok) {
                              setNewChnMemberIds((prev) =>
                                sel ? prev.filter((x) => x !== tok) : [...prev, tok]
                              );
                            }
                          }}
                        >
                          <User size={11} />
                          <span>{u.display_name}</span>
                          {sel && <Check size={11} />}
                        </button>
                      );
                    })}
                    {(directory?.machines || []).filter((m) => !m.is_self).map((m) => {
                      const sel = newChnInvites.includes(m.name);
                      return (
                        <button
                          key={`inv-m-${m.id}`}
                          type="button"
                          className={`talk-v2-invite-chip ${sel ? "selected" : ""}`}
                          onClick={() => {
                            setNewChnInvites((prev) =>
                              sel ? prev.filter((x) => x !== m.name) : [...prev, m.name]
                            );
                            const mid = m.node_id || m.id;
                            if (mid) {
                              setNewChnMemberIds((prev) =>
                                sel ? prev.filter((x) => x !== mid) : [...prev, mid]
                              );
                            }
                          }}
                        >
                          <Monitor size={11} />
                          <span>{m.name}</span>
                          {sel && <Check size={11} />}
                        </button>
                      );
                    })}
                    {(directory?.agents || []).map((a) => {
                      const sel = newChnInvites.includes(a.name);
                      return (
                        <button
                          key={`inv-a-${a.id}`}
                          type="button"
                          className={`talk-v2-invite-chip ${sel ? "selected" : ""}`}
                          onClick={() => {
                            setNewChnInvites((prev) =>
                              sel ? prev.filter((x) => x !== a.name) : [...prev, a.name]
                            );
                          }}
                        >
                          <Bot size={11} />
                          <span>{a.name}</span>
                          {sel && <Check size={11} />}
                        </button>
                      );
                    })}
                  </div>
                </div>
                <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
                  <button type="button" className="btn-sm" onClick={() => setShowNewChannel(false)}>
                    {tr("Mégse", "Cancel")}
                  </button>
                  <button type="submit" className="btn-sm primary">
                    {tr("Szoba létrehozása", "Create Room")}
                  </button>
                </div>
              </form>
            </div>
          </div>
        )}

        {/* Search & Category Tabs */}
        <div className="talk-v2-search-box">
          <Search size={13} />
          <input
            value={dirSearch}
            onChange={(e) => setDirSearch(e.target.value)}
            placeholder={tr("Keresés szobák, gépek, emberek...", "Search rooms, machines, people...")}
          />
          {dirSearch && (
            <button
              type="button"
              className="icon-btn"
              onClick={() => setDirSearch("")}
              aria-label={tr("Törlés", "Clear")}
            >
              <X size={12} />
            </button>
          )}
        </div>

        <div className="talk-v2-cat-pills">
          {(
            [
              ["all", tr("Mind", "All")],
              ["rooms", tr("Szobák", "Rooms")],
              ["machines", `${tr("Gépek", "Devices")} (${directory?.machines.length ?? 0})`],
              ["users", `${tr("Emberek", "People")} (${directory?.users.length ?? 0})`],
              ["agents", `${tr("Aktív AI", "Active AI")} (${directory?.agents.length ?? 0})`],
            ] as const
          ).map(([key, lbl]) => (
            <button
              key={key}
              type="button"
              className={`talk-v2-cat-btn ${dirFilter === key ? "active" : ""}`}
              onClick={() => setDirFilter(key)}
            >
              {lbl}
            </button>
          ))}
        </div>

        <div className="talk-v2-dir-scroll">
          {/* 1. ROOMS */}
          {(dirFilter === "all" || dirFilter === "rooms") && (
            <div className="talk-v2-section">
              <div className="talk-v2-section-title">
                <Hash size={12} />
                <span>{tr("Szobák & Csatornák", "Rooms & Channels")}</span>
                <span className="talk-v2-count">{roomChannels.length}</span>
              </div>
              {channelsLoading && roomChannels.length === 0 ? (
                <ModuleSkeleton variant="list" />
              ) : (
                roomChannels.map((ch) => {
                const unread = unreadMap[ch.id] || 0;
                const isPriv =
                  ch.visibility === "private" ||
                  String((ch.target_meta as Record<string, unknown> | undefined)?.visibility || "") === "private";
                return (
                  <button
                    key={ch.id}
                    type="button"
                    className={`talk-v2-item ${ch.id === selectedId ? "active" : ""}`}
                    onClick={() => {
                      setSelectedId(ch.id);
                      if (isMobile) setMobileView("chat");
                    }}
                  >
                    <div className="talk-v2-item-icon room">
                      {isPriv ? <Lock size={13} color="#f59e0b" /> : <Hash size={13} />}
                    </div>
                    <div className="talk-v2-item-body">
                      <div className="talk-v2-item-top">
                        <strong className="truncate">{ch.name}</strong>
                        <span className="talk-v2-mini-tag">
                          {isPriv ? tr("Zárt", "Private") : tr("Nyílt", "Public")}
                          {(ch.participants?.length ?? 0) > 0 ? ` · ${ch.participants.length}` : ""}
                        </span>
                        {unread > 0 && <span className="talk-v2-unread">{unread}</span>}
                      </div>
                      {ch.topic && <span className="muted-sm truncate">{ch.topic}</span>}
                    </div>
                  </button>
                );
              })
              )}
            </div>
          )}

          {/* 2. DEVICES (Machines) */}
          {(dirFilter === "all" || dirFilter === "machines") && (
            <div className="talk-v2-section">
              <div className="talk-v2-section-title">
                <Monitor size={12} />
                <span>{tr("Gépek (Windows / Mac / Mobil)", "Devices (Windows / Mac / Mobile)")}</span>
                <span className="talk-v2-count">{filteredMachines.length}</span>
              </div>
              {filteredMachines.length === 0 ? (
                <div className="muted-sm talk-v2-empty-hint">
                  {tr("Nincs megjeleníthető gép.", "No devices to show.")}
                </div>
              ) : (
                filteredMachines.map((m) => {
                  const isActiveDm =
                    activeChannel?.target_type === "dm_device" &&
                    activeChannel?.target_label?.toLowerCase() === m.name.toLowerCase();
                  const inCurrentRoom = isMemberInActiveRoom([m.name, m.node_id, m.id]);
                  const osShort = formatShortOs(m.os);
                  return (
                    <button
                      key={`${m.id}-${m.name}`}
                      type="button"
                      className={`talk-v2-item ${isActiveDm ? "active" : ""}`}
                      onClick={() => void handleOpenMachineDm(m)}
                    >
                      <div className={`talk-v2-item-icon machine ${m.online ? "online" : ""}`}>
                        <Monitor size={13} />
                        <span className={`talk-v2-status-dot ${m.online ? "online" : "offline"}`} />
                      </div>
                      <div className="talk-v2-item-body">
                        <div className="talk-v2-item-top">
                          <strong className="truncate">
                            {m.name} {m.is_self ? `(${tr("Ez a gép", "This machine")})` : ""}
                          </strong>
                          <div style={{ display: "flex", gap: 4, alignItems: "center", flexShrink: 0 }}>
                            {inCurrentRoom && (
                              <span className="talk-v2-in-room-tag">{tr("Szobában", "In room")}</span>
                            )}
                            <span className={`talk-v2-mini-tag ${m.online ? "ok" : ""}`}>
                              {formatTransportBadge(m.transport, m.online)}
                            </span>
                          </div>
                        </div>
                        <div className="talk-v2-item-sub">
                          {osShort && <span className="talk-v2-os-chip">{osShort}</span>}
                          {m.logged_in_user_name ? (
                            <span className="truncate">
                              {m.logged_in_verified ? "✓ " : ""}
                              {m.logged_in_user_name}
                            </span>
                          ) : (
                            <span className="muted-sm">{tr("Nincs bejelentkezve", "Not signed in")}</span>
                          )}
                        </div>
                      </div>
                    </button>
                  );
                })
              )}
            </div>
          )}

          {/* 3. USERS (SkillPass.ID & People) */}
          {(dirFilter === "all" || dirFilter === "users") && (
            <div className="talk-v2-section">
              <div className="talk-v2-section-title">
                <Users size={12} />
                <span>{tr("Felhasználók & SkillPass.ID", "Users & SkillPass.ID")}</span>
                <span className="talk-v2-count">{filteredUsers.length}</span>
              </div>
              {filteredUsers.map((u) => {
                const isActiveDm =
                  activeChannel?.target_type === "dm_user" &&
                  activeChannel?.target_label?.toLowerCase() === u.display_name.toLowerCase();
                const inCurrentRoom = isMemberInActiveRoom([u.display_name, u.email, u.skillpass_id, u.id]);
                return (
                  <button
                    key={u.id}
                    type="button"
                    className={`talk-v2-item ${isActiveDm ? "active" : ""}`}
                    onClick={() => void handleOpenUserDm(u)}
                  >
                    <div className={`talk-v2-item-icon ${u.verified ? "verified" : "user"}`}>
                      {u.verified ? <ShieldCheck size={13} /> : <User size={13} />}
                      {u.online && <span className="talk-v2-status-dot online" />}
                    </div>
                    <div className="talk-v2-item-body">
                      <div className="talk-v2-item-top">
                        <strong className="truncate">
                          {u.display_name} {u.is_self ? `(${tr("Te", "You")})` : ""}
                        </strong>
                        <div style={{ display: "flex", gap: 4, alignItems: "center", flexShrink: 0 }}>
                          {inCurrentRoom && (
                            <span className="talk-v2-in-room-tag">{tr("Szobában", "In room")}</span>
                          )}
                          {u.verified ? (
                            <span className="talk-v2-mini-tag verified">SkillPass.ID</span>
                          ) : (
                            <span className="talk-v2-mini-tag">{tr("Helyi", "Local")}</span>
                          )}
                        </div>
                      </div>
                      <div className="talk-v2-item-sub truncate">
                        {u.active_devices.length > 0
                          ? `🖥️ ${u.active_devices.join(", ")}`
                          : u.email || u.role_tag}
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>
          )}

          {/* 4. AI AGENTEK */}
          {(dirFilter === "all" || dirFilter === "agents") && (
            <div className="talk-v2-section">
              <div className="talk-v2-section-title">
                <Bot size={12} />
                <span>{tr("Aktív AI Agentek", "Active AI Agents")}</span>
                <span className="talk-v2-count">{filteredAgents.length}</span>
              </div>
              {filteredAgents.length === 0 ? (
                <div className="muted-sm talk-v2-empty-hint">
                  {tr(
                    "Nincs aktív, válaszra kész AI agent ezen a gépen. Indítsd el az Ollama / MLX szervert vagy engedélyezz egy online API agentet az AgentPass-ban.",
                    "No active callable AI agent running on this machine. Start Ollama / MLX or enable an online API agent in AgentPass."
                  )}
                </div>
              ) : (
                filteredAgents.map((a) => {
                  const isActiveDm =
                    activeChannel?.target_type === "dm_agent" && activeChannel?.target_id === a.id;
                  return (
                    <button
                      key={a.id}
                      type="button"
                      className={`talk-v2-item ${isActiveDm ? "active" : ""}`}
                      onClick={() => void handleOpenAgentDm(a)}
                    >
                      <div className="talk-v2-item-icon agent">
                        <Bot size={13} />
                      </div>
                      <div className="talk-v2-item-body">
                        <div className="talk-v2-item-top">
                          <strong className="truncate">{a.name}</strong>
                          <span className="talk-v2-mini-tag agent">
                            {a.provider.toUpperCase()}
                          </span>
                        </div>
                        <div className="talk-v2-item-sub truncate">
                          {a.model_name || a.kind} · {a.machine_name}
                        </div>
                      </div>
                    </button>
                  );
                })
              )}
            </div>
          )}
        </div>
      </aside>

      <section className="superapp-main">
        {!activeChannel ? (
          <div className="superapp-empty">
            <MessageSquare size={36} />
            <p>
              {tr(
                "Válassz egy szobát, gépet, SkillPass.ID felhasználót vagy AI agentet.",
                "Select a room, machine, SkillPass.ID user, or AI agent."
              )}
            </p>
          </div>
        ) : (
          <>
            {isMobile && (
              <div className="talk-mobile-chat-head">
                <button
                  type="button"
                  className="btn-sm"
                  data-mobile-back
                  onClick={() => setMobileView("list")}
                >
                  <ArrowLeft size={14} />
                  <span>{tr("Szobák", "Rooms")}</span>
                </button>
                <div style={{ minWidth: 0, flex: 1 }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0 }}>
                    <strong className="truncate" style={{ fontSize: 13.5 }}>
                      {activeChannel.name}
                    </strong>
                    {activeChannelBadge && (
                      <span className={`talk-v2-header-badge ${activeChannelBadge.cls}`}>
                        {activeChannelBadge.label}
                      </span>
                    )}
                  </div>
                </div>
                <button
                  type="button"
                  className={`btn-sm ${mobileShowChatExtras ? "primary" : ""}`}
                  onClick={() => setMobileShowChatExtras((v) => !v)}
                >
                  <SlidersHorizontal size={13} />
                  <span>{tr("Bővebb", "More")}</span>
                </button>
              </div>
            )}

            {(!isMobile || mobileShowChatExtras) && (
              <div className="superapp-header">
                <div>
                  <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                    {!isMobile && <h2>{activeChannel.name}</h2>}
                    {!isMobile && activeChannelBadge && (
                      <span className={`talk-v2-header-badge ${activeChannelBadge.cls}`}>
                        {activeChannelBadge.label}
                      </span>
                    )}
                    <span
                      className="pill-badge"
                      title={tr("Helyi TensorFlow.js szándékfelismerő motor", "Local TensorFlow.js intent engine")}
                    >
                      <Brain size={11} />{" "}
                      {tfReady ? tr("TF.js AI Aktív", "TF.js AI Active") : tr("TF.js Indul…", "TF.js Starting…")}
                    </span>
                    {activeChannel.target_type === "dm_agent" && (
                      <>
                        <AiActArt50Badge variant="voice" compact />
                        <button
                          type="button"
                          className="btn-xs"
                          onClick={() => {
                            const line = speakAiVoiceGreeting(lang);
                            onShowToast(line);
                          }}
                          title={tr("AI hangasszisztens csatlakozott a beszélgetéshez.", "An AI voice assistant has joined this call.")}
                        >
                          <Mic size={11} /> {tr("EU AI Act 50. cikk köszöntő", "EU AI Act Art. 50 Greeting")}
                        </button>
                      </>
                    )}
                    {linkedProject && (
                      <button
                        type="button"
                        className="btn-xs"
                        onClick={() => onOpenProjectPass?.(linkedProject.id)}
                      >
                        <FolderKanban size={11} /> +{linkedProject.name}
                      </button>
                    )}
                  </div>
                  <div className="muted-sm">
                    {(() => {
                      const rawTopic = activeChannel.topic || "";
                      if (
                        activeChannel.target_type === "dm_agent" &&
                        (rawTopic.startsWith("AI Agent csatorna · ") ||
                          rawTopic.startsWith("AI Agent channel · "))
                      ) {
                        const rest = rawTopic.replace(/^AI Agent (?:csatorna|channel) · /, "");
                        return `${tr("AI Agent csatorna", "AI Agent channel")} · ${rest}`;
                      }
                      return rawTopic || tr("TalkPass P2P Csapatmunka", "TalkPass P2P Collaboration");
                    })()}
                  </div>
                  {(!activeChannel.target_type || activeChannel.target_type === "room") && (
                    <div className="talk-v2-members-strip">
                      <span
                        className={`talk-v2-vis-pill ${
                          activeChannel.visibility === "private" ? "private" : "public"
                        }`}
                      >
                        {activeChannel.visibility === "private" ? <Lock size={11} /> : <Globe size={11} />}
                        {activeChannel.visibility === "private"
                          ? tr("Zárt", "Private")
                          : tr("Nyílt", "Public")}
                      </span>
                      {(activeChannel.participants || []).slice(0, 6).map((p) => {
                        const matchedUser = directory?.users.find(
                          (u) => u.display_name.toLowerCase() === p.toLowerCase()
                        );
                        const matchedMachine = directory?.machines.find(
                          (m) => m.name.toLowerCase() === p.toLowerCase()
                        );
                        const isOnline = Boolean(matchedUser?.online || matchedMachine?.online);
                        return (
                          <span key={`mem-${p}`} className="talk-v2-member-chip">
                            <span className={`talk-v2-member-dot ${isOnline ? "online" : ""}`} />
                            <span>{p}</span>
                          </span>
                        );
                      })}
                      {(activeChannel.participants?.length ?? 0) > 6 && (
                        <span className="muted-sm">+{(activeChannel.participants?.length ?? 0) - 6}</span>
                      )}
                      <button
                        type="button"
                        className="btn-xs"
                        onClick={openRoomMembersEditor}
                        title={tr("Tagok meghívása és szoba láthatósága", "Invite members & room privacy")}
                      >
                        <UserPlus size={11} /> {tr("Tagok / Meghívás", "Members / Invite")}
                      </button>
                    </div>
                  )}
                </div>
                <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
                  <button
                    type="button"
                    className={`btn-sm${overlayVisible || (window.SkillPassAndroid && notifyPrefs.bubble_enabled) ? " primary" : ""}`}
                    onClick={() => void handleToggleBubbleQuick()}
                    title={
                      overlayVisible
                        ? tr("Lebegő Chat Heads nyitva — kattints az elrejtéshez", "Floating Chat Heads open — click to hide")
                        : tr("Lebegő Chat Heads megnyitása (gyors felugró chat)", "Open Floating Chat Heads (quick hub)")
                    }
                  >
                    <MessageCircle size={13} />{" "}
                    {window.SkillPassAndroid
                      ? notifyPrefs.bubble_enabled
                        ? tr("Buborék BE", "Bubble ON")
                        : tr("Buborék KI", "Bubble OFF")
                      : overlayVisible
                        ? tr("Lebegő fejek elrejtése", "Hide Floating Heads")
                        : tr("Lebegő fejek megnyitása", "Open Floating Heads")}
                  </button>
                  {onOpenLivePass && (
                    <button
                      type="button"
                      className="btn-sm"
                      onClick={onOpenLivePass}
                      title={tr(
                        "LivePass előadás / webinárium indítása (live.skillpass.space)",
                        "Start LivePass presentation / webinar (live.skillpass.space)"
                      )}
                    >
                      <Video size={13} /> {tr("LivePass Előadás", "LivePass")}
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn-sm"
                    onClick={() => handleConvert("project")}
                  >
                    <FolderKanban size={13} /> → {tr("Projekt", "Project")}
                  </button>
                  <button type="button" className="btn-sm" onClick={() => handleConvert("task")}>
                    <CheckSquare size={13} /> → {tr("Feladat", "Task")}
                  </button>
                  <div className="seg-group">
                    <button
                      type="button"
                      className={`seg-btn ${tab === "chat" ? "active" : ""}`}
                      onClick={() => setTab("chat")}
                    >
                      {tr("Hívás & Chat", "Call & Chat")}
                    </button>
                    <button
                      type="button"
                      className={`seg-btn ${tab === "notes" ? "active" : ""}`}
                      onClick={() => setTab("notes")}
                    >
                      {tr("Jegyzet & Átirat", "Notes & Transcript")}
                    </button>
                    <button
                      type="button"
                      className={`seg-btn ${tab === "whiteboard" ? "active" : ""}`}
                      onClick={() => setTab("whiteboard")}
                    >
                      {tr("Rajztábla", "Whiteboard")}
                    </button>
                    <button
                      type="button"
                      className={`seg-btn ${tab === "files" ? "active" : ""}`}
                      onClick={() => setTab("files")}
                    >
                      {tr("Projekt & Fájlok", "Project & Files")} ({sharedFiles.length})
                    </button>
                  </div>
                </div>
              </div>
            )}

            {tab === "chat" && (
              <div className="talk-chat-layout">
                {incomingCallBanner && incomingCallBanner.roomId === activeChannel.id && (
                  <div className="talk-v2-incoming-call">
                    <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                      <Video size={16} color="#10b981" />
                      <strong>
                        {trf(
                          "{0} élő hívást indított ebben a szobában",
                          "{0} started a live call in this room",
                          [incomingCallBanner.peer]
                        )}
                      </strong>
                    </div>
                    <div style={{ display: "flex", gap: 6 }}>
                      <button
                        type="button"
                        className="btn-sm primary"
                        onClick={() => {
                          setIncomingCallBanner(null);
                          void callEngineRef.current?.join({
                            roomId: activeChannel.id,
                            displayName: effectiveSenderLabel,
                            wantAudio: true,
                            wantVideo: true,
                          });
                        }}
                      >
                        <Video size={13} /> {tr("Videóhívás", "Video")}
                      </button>
                      <button
                        type="button"
                        className="btn-sm"
                        onClick={() => {
                          setIncomingCallBanner(null);
                          void callEngineRef.current?.join({
                            roomId: activeChannel.id,
                            displayName: effectiveSenderLabel,
                            wantAudio: true,
                            wantVideo: false,
                          });
                        }}
                      >
                        <Phone size={13} /> {tr("Hang", "Audio")}
                      </button>
                    </div>
                  </div>
                )}
                {(!isMobile || mobileShowChatExtras) && (
                  <TalkCallStage
                    channelId={activeChannel.id}
                    channelName={activeChannel.name}
                    currentUserLabel={effectiveSenderLabel}
                    syncStatus={syncStatus}
                    transcribing={transcribing}
                    recording={recording}
                    subtitleLang={subtitleLang}
                    onChangeSubtitleLang={setSubtitleLang}
                    onToggleTranscript={handleToggleTranscript}
                    onToggleRecord={handleToggleRecord}
                    engine={callEngineRef.current}
                    onShowToast={onShowToast}
                  />
                )}

                {liveSubtitle && (
                  <div className="talk-subtitle-bar">
                    <Languages size={14} />
                    <span>{liveSubtitle}</span>
                  </div>
                )}

                {(!isMobile || mobileShowChatExtras) && (
                  <div className="talk-v2-feed-toolbar">
                    <div className="talk-v2-feed-filters">
                      {(
                        [
                          ["all", tr("Összes üzenet", "All messages")],
                          ["decisions", tr("Csak emberi döntések", "Human decisions only")],
                          ["humans", tr("Emberek & Gépek", "People & Devices")],
                          ["agents", tr("AI Agentek", "AI Agents")],
                          ["files", tr("Fájlok", "Files")],
                        ] as const
                      ).map(([k, lbl]) => (
                        <button
                          key={k}
                          type="button"
                          className={`talk-v2-cat-btn ${msgFilter === k ? "active" : ""}`}
                          onClick={() => setMsgFilter(k)}
                        >
                          {lbl}
                        </button>
                      ))}
                    </div>
                    <span className="muted-sm">
                      {visibleMessages.length} {tr("üzenet", "messages")}
                    </span>
                  </div>
                )}

                <div
                  className={`talk-messages-scroll${dragOverComposer ? " talk-chat-pane-drop" : ""}`}
                  ref={messagesScrollRef}
                  onDragOver={(e) => {
                    if (e.dataTransfer?.types?.includes("Files")) {
                      e.preventDefault();
                      if (!dragOverComposer) setDragOverComposer(true);
                    }
                  }}
                  onDragLeave={() => {
                    if (dragOverComposer) setDragOverComposer(false);
                  }}
                  onDrop={(e) => {
                    if (dragOverComposer) setDragOverComposer(false);
                    if (e.dataTransfer?.files && e.dataTransfer.files.length > 0) {
                      e.preventDefault();
                      void stageUploadedFilesToComposer(e.dataTransfer.files);
                    }
                  }}
                >
                  {visibleMessages.length === 0 ? (
                    <div className="muted-sm" style={{ padding: 16 }}>
                      {tr(
                        "Próbáld ki: írj @-ot ember/agent meghívásához, +-t projekthez, #-ot feladathoz — vagy küldj üzenetet közvetlenül a másik Windows / Mac gépre!",
                        "Try typing @ to mention a person/agent, + for a project, # for a task — or message another Windows / Mac machine directly!"
                      )}
                    </div>
                  ) : (
                    visibleMessages.map((m) => {
                      const cls = classifyMessageIdentity(m);
                      const status = m.delivery_status || "local";
                      const deliveredCount = m.delivered_peers?.length || 0;
                      return (
                        <div
                          key={m.id}
                          className={`talk-v2-msg role-${cls.role} ${
                            m.kind === "transcript" ? "transcript" : ""
                          }`}
                        >
                          <div className={`talk-v2-avatar role-${cls.role} ${cls.verified ? "verified" : ""}`}>
                            {cls.role === "agent" ? (
                              <Bot size={15} />
                            ) : cls.role === "device" ? (
                              <Monitor size={15} />
                            ) : (
                              <span>{cls.initials}</span>
                            )}
                          </div>
                          <div className="talk-v2-msg-content">
                            <div className="talk-v2-msg-head">
                              <strong>{m.sender}</strong>

                              {cls.role === "agent" && (
                                <span className="talk-v2-id-pill agent">
                                  <Bot size={11} /> {cls.agentBadge}
                                </span>
                              )}
                              {cls.role === "user" && cls.verified && (
                                <span
                                  className="talk-v2-id-pill verified"
                                  title={m.sender_email || m.sender_skillpass_id}
                                >
                                  <ShieldCheck size={11} /> SkillPass.ID ✓
                                </span>
                              )}
                              {cls.role === "user" && !cls.verified && (
                                <span className="talk-v2-id-pill local">{tr("Helyi", "Local")}</span>
                              )}
                              {cls.role === "device" && (
                                <span className="talk-v2-id-pill device">{tr("Gép", "Device")}</span>
                              )}

                              {cls.deviceLabel && (
                                <span className="talk-v2-machine-chip">
                                  <Laptop size={10} /> {cls.deviceLabel}
                                  {cls.osLabel ? ` · ${cls.osLabel}` : ""}
                                </span>
                              )}

                              {m.kind !== "text" && (
                                <span className="pill-badge">{m.kind}</span>
                              )}

                              <span className="talk-v2-msg-time muted-sm">
                                {new Date(m.created_at_ms).toLocaleTimeString(bcp47)}
                              </span>

                              {status === "p2p_delivered" && (
                                <span
                                  className="talk-v2-delivery ok"
                                  title={trf("Kézbesítve: {0}", "Delivered to: {0}", [m.delivered_peers?.join(", ")])}
                                >
                                  <CheckCheck size={11} /> P2P ({deliveredCount})
                                </span>
                              )}
                              {status === "received_p2p" && (
                                <span className="talk-v2-delivery recv">
                                  <Check size={11} /> {tr("P2P érkezett", "Received P2P")}
                                </span>
                              )}
                              {status === "mesh_synced" && (
                                <span className="talk-v2-delivery mesh">
                                  <Clock size={11} /> {tr("Szinkron", "Sync")}
                                </span>
                              )}

                              {m.kind === "text" && m.body.trim().length > 0 && (linkedProject || projects[0]) && (
                                <span style={{ marginLeft: "auto", display: "inline-flex", gap: 4 }}>
                                  <button
                                    type="button"
                                    className="btn-xs"
                                    style={{ padding: "1px 6px", fontSize: 10.5 }}
                                    onClick={async () => {
                                      const tp = linkedProject || projects[0];
                                      if (!tp) return;
                                      try {
                                        const res = await api.createTaskFromTalkMessage(m.id, {
                                          project_id: tp.id,
                                          title: m.body.trim().slice(0, 72),
                                          body: m.body.trim(),
                                        });
                                        onShowToast(
                                          trf("Feladat létrehozva: #{0}", "Task created: #{0}", [
                                            res.task.title,
                                          ])
                                        );
                                      } catch (e) {
                                        onShowToast(String(e));
                                      }
                                    }}
                                  >
                                    {tr("+ Feladat", "+ Task")}
                                  </button>
                                  {(linkedProject || projects[0])?.tasks?.[0] && (
                                    <button
                                      type="button"
                                      className="btn-xs"
                                      style={{ padding: "1px 6px", fontSize: 10.5 }}
                                      onClick={async () => {
                                        const tp = linkedProject || projects[0];
                                        const targetTask = tp?.tasks?.[0];
                                        if (!tp || !targetTask) return;
                                        try {
                                          await api.amendTaskFromTalkMessage(m.id, targetTask.id, {
                                            project_id: tp.id,
                                            amendment_text: m.body.trim(),
                                          });
                                          onShowToast(
                                            trf("Hozzáírva: #{0}", "Amended: #{0}", [
                                              targetTask.title,
                                            ])
                                          );
                                        } catch (e) {
                                          onShowToast(String(e));
                                        }
                                      }}
                                    >
                                      {tr("Módosítás", "Amend")}
                                    </button>
                                  )}
                                </span>
                              )}
                            </div>

                            <div className="talk-msg-body">
                              {m.kind === "escalation_card" ? (() => {
                                try {
                                  const raw = JSON.parse(m.body) as Record<string, unknown>;
                                  const escId = String(raw.escalation_id || raw.id || "");
                                  const live = escId ? escalationsById[escId] : undefined;
                                  const merged: ProjectTaskEscalationDto = live ?? {
                                    id: escId,
                                    project_id: String(raw.project_id || ""),
                                    task_id: String(raw.task_id || ""),
                                    session_id: String(raw.session_id || ""),
                                    agent_id: String(raw.agent_id || m.sender_agent_id || ""),
                                    category: String(raw.category || "REQUIREMENT_AMBIGUITY"),
                                    severity: String(raw.severity || "normal"),
                                    question_title: String(raw.question_title || tr("Agent kérdés", "Agent question")),
                                    context_summary: String(raw.context_summary || ""),
                                    options: Array.isArray(raw.options) ? (raw.options as ProjectTaskEscalationDto["options"]) : [],
                                    diff_preview_ref: raw.diff_preview_ref ? String(raw.diff_preview_ref) : null,
                                    blocking: Boolean(raw.blocking ?? true),
                                    routed_to_user_id: String(raw.routed_to_user_id || ""),
                                    substitute_user_id: raw.substitute_user_id ? String(raw.substitute_user_id) : null,
                                    content_hash_blake3: raw.content_hash_blake3 ? String(raw.content_hash_blake3) : null,
                                    status: String(raw.status || "pending"),
                                    sla_due_at_ms: Number(raw.sla_due_at_ms || Date.now() + 3_600_000),
                                    created_at_ms: m.created_at_ms,
                                  };
                                  return (
                                    <InteractiveDecisionCard
                                      escalation={merged}
                                      resolvedChannel="talkpass"
                                      compact
                                      onResolved={(upd) => {
                                        setEscalationsById((prev) => ({ ...prev, [upd.id]: upd }));
                                        notifyEscalationsChanged();
                                      }}
                                      onError={onShowToast}
                                    />
                                  );
                                } catch {
                                  return renderMessageWithChips(m.body, (sigil, val) => {
                                    void handleChipClick(sigil, val);
                                  });
                                }
                              })() : (
                                renderMessageWithChips(m.body, (sigil, val) => {
                                  void handleChipClick(sigil, val);
                                })
                              )}
                            </div>
                            {m.translated_body && (
                              <div className="talk-msg-tr">{m.translated_body}</div>
                            )}
                            {m.attachments && m.attachments.length > 0 ? (
                              <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginTop: 6 }}>
                                {m.attachments.map((att) => {
                                  const isRasterImg =
                                    ["image/png", "image/jpeg", "image/webp", "image/gif"].includes(
                                      (att.mime || "").toLowerCase()
                                    ) || /\.(png|jpe?g|webp|gif)$/i.test(att.name || "");
                                  const resolvedUrl = attUrlCache[att.id];
                                  const inlineUrl = att.inline_preview_b64
                                    ? `data:${att.mime || "image/jpeg"};base64,${att.inline_preview_b64}`
                                    : "";
                                  if (isRasterImg && att.download_url && !resolvedUrl && !attErrorMap[att.id]) {
                                    void getTalkAttachmentUrl(att.id)
                                      .then((u) => setAttUrlCache((prev) => ({ ...prev, [att.id]: u })))
                                      .catch(() =>
                                        setAttErrorMap((prev) => ({ ...prev, [att.id]: true }))
                                      );
                                  }
                                  const previewSrc = (!attErrorMap[att.id] && resolvedUrl) || inlineUrl;
                                  return (
                                    <div
                                      key={att.id}
                                      style={{
                                        border: "1px solid var(--border)",
                                        borderRadius: 9,
                                        padding: "6px 8px",
                                        background: "var(--panel-alt)",
                                        display: "flex",
                                        flexDirection: "column",
                                        gap: 4,
                                        maxWidth: 270,
                                      }}
                                    >
                                      {isRasterImg && previewSrc && (
                                        <img
                                          src={previewSrc}
                                          alt={att.name}
                                          onError={() =>
                                            setAttErrorMap((prev) => ({ ...prev, [att.id]: true }))
                                          }
                                          style={{
                                            maxWidth: 230,
                                            maxHeight: 150,
                                            borderRadius: 6,
                                            objectFit: "cover",
                                          }}
                                        />
                                      )}
                                      <div style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 11.5 }}>
                                        <Paperclip size={11} />
                                        <strong style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                                          {att.name}
                                        </strong>
                                        {att.size_bytes > 0 && (
                                          <span className="muted-sm">{formatBytesShort(att.size_bytes)}</span>
                                        )}
                                      </div>
                                      <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
                                        {att.download_url && (
                                          <SaveActionButton
                                            fileName={att.name}
                                            size="xs"
                                            defaultSubdir="SkillPass-TalkPass"
                                            onSaveToDir={async (destDir, chosenName, overwrite) => {
                                              const saved = await saveTalkAttachment(
                                                att.id,
                                                destDir,
                                                chosenName,
                                                overwrite
                                              );
                                              return {
                                                savedPath: saved.saved_path,
                                                localUri: saved.local_uri,
                                                parentUri: saved.parent_uri,
                                              };
                                            }}
                                            onShowToast={onShowToast}
                                            fallbackBrowserDownload={() => {
                                              void getTalkAttachmentUrl(att.id, true)
                                                .then((u) => window.open(u, "_blank", "noopener,noreferrer"))
                                                .catch((err) => onShowToast(String(err)));
                                            }}
                                          />
                                        )}
                                        {att.source_uri && (
                                          <button
                                            type="button"
                                            className="btn-xs"
                                            onClick={() => onOpenUriInFilePass(att.source_uri)}
                                          >
                                            <FolderOpen size={11} /> FilePass
                                          </button>
                                        )}
                                      </div>
                                    </div>
                                  );
                                })}
                              </div>
                            ) : (
                              m.attachment_uri && (
                                <button
                                  type="button"
                                  className="btn-xs"
                                  style={{ marginTop: 4 }}
                                  onClick={() => onOpenUriInFilePass(m.attachment_uri)}
                                >
                                  <Paperclip size={11} /> {m.attachment_name || m.attachment_uri}
                                </button>
                              )
                            )}
                          </div>
                        </div>
                      );
                    })
                  )}
                  <div ref={messagesEndRef} style={{ height: 2, flexShrink: 0 }} />
                </div>

                {tfPrediction && !(triggerMatch && triggerSuggestions.length > 0) && (
                  <div className="tf-intent-card">
                    <div className="tf-intent-head">
                      <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                        <Brain size={16} color="#7c3aed" />
                        <strong>
                          {tr("TensorFlow.js AI Javaslat:", "TensorFlow.js AI Suggestion:")}{" "}
                          {tfPrediction.summaryHu}
                        </strong>
                        <span className="pill-badge">
                          {Math.round(tfPrediction.confidence * 100)}%
                          {tfPrediction.usedTfModel ? " · NN" : ""}
                        </span>
                      </div>
                      <button
                        type="button"
                        className="icon-btn"
                        onClick={() => setTfPrediction(null)}
                      >
                        <X size={14} />
                      </button>
                    </div>
                    <div className="tf-intent-fields">
                      {(tfPrediction.intent === "create_project_and_task" ||
                        tfPrediction.intent === "create_project") && (
                        <input
                          value={tfDraftProject}
                          onChange={(e) => setTfDraftProject(e.target.value)}
                          placeholder={tr("Projekt neve...", "Project name...")}
                        />
                      )}
                      {(tfPrediction.intent === "create_project_and_task" ||
                        tfPrediction.intent === "create_task") && (
                        <input
                          value={tfDraftTask}
                          onChange={(e) => setTfDraftTask(e.target.value)}
                          placeholder={tr("Feladat címe...", "Task title...")}
                        />
                      )}
                      <input
                        value={tfDraftAssignee}
                        onChange={(e) => setTfDraftAssignee(e.target.value)}
                        placeholder={tr("Felelős (@)", "Assignee (@)")}
                        style={{ width: 130 }}
                      />
                      <input
                        type="date"
                        value={tfDraftDue}
                        onChange={(e) => setTfDraftDue(e.target.value)}
                      />
                      <button
                        type="button"
                        className="btn-primary"
                        disabled={tfBusy}
                        onClick={handleExecuteTfSuggestion}
                      >
                        <Sparkles size={13} />
                        <span>
                          {tfBusy ? tr("Folyamatban…", "Working…") : tr("Létrehozás 1 kattintással", "Create in 1 Click")}
                        </span>
                      </button>
                    </div>
                  </div>
                )}

                <div className="talk-composer-wrap talk-v2-composer-box">
                  {triggerMatch && triggerSuggestions.length > 0 && (
                    <div className="talk-trigger-popover">
                      <div className="eco-section-title">
                        {triggerMatch.sigil === "@"
                          ? tr("Ember vagy AI Agent meghívása (@)", "Invite Person or AI Agent (@)")
                          : triggerMatch.sigil === "+"
                            ? tr("Projekt csatolása vagy létrehozása (+)", "Link or Create Project (+)")
                            : tr("Feladat kiválasztása vagy létrehozása (#)", "Select or Create Task (#)")}
                      </div>
                      {triggerSuggestions.map((item, idx) => (
                        <button
                          key={item.id}
                          type="button"
                          className={`talk-trigger-item ${idx === triggerHighlight ? "active" : ""}`}
                          onMouseDown={(e) => {
                            e.preventDefault();
                            void handleSelectSuggestion(item);
                          }}
                        >
                          <strong>{item.label}</strong>
                          <span className="muted-sm">{item.sublabel}</span>
                        </button>
                      ))}
                    </div>
                  )}

                  <TalkDictationPanel
                    isHu={isHu}
                    expanded={showDictationPanel}
                    state={dictationState}
                    language={dictationLang}
                    autoSend={dictationAutoSend}
                    onChangeModel={(id) => {
                      setDictationModel(id);
                      dictationRef.current?.setModel(id);
                      try {
                        window.localStorage.setItem("talkpass-whisper-model", id);
                      } catch {
                        // ignore
                      }
                    }}
                    onChangeLanguage={(code) => {
                      setDictationLang(code);
                      try {
                        window.localStorage.setItem("talkpass-whisper-lang", code);
                      } catch {
                        // ignore
                      }
                    }}
                    onToggleAutoSend={(val) => {
                      setDictationAutoSend(val);
                      try {
                        window.localStorage.setItem("talkpass-whisper-autosend", String(val));
                      } catch {
                        // ignore
                      }
                    }}
                    onPreload={() => {
                      dictationRef.current?.preload().catch((e) => onShowToast(String(e)));
                    }}
                    onToggleRecord={() => void handleToggleDictation(dictationTarget)}
                    onCancelRecord={() => dictationRef.current?.cancelRecording()}
                    onClosePanel={() => setShowDictationPanel(false)}
                  />

                  {(!isMobile || mobileShowChatExtras) && (
                    <div className="talk-v2-composer-identity">
                      <div className="talk-v2-identity-strip">
                        <span className="muted-sm">{tr("Küldő:", "Sender:")}</span>
                        <strong>{effectiveSenderLabel}</strong>
                        {selfId?.verified ? (
                          <span className="talk-v2-id-pill verified">
                            <ShieldCheck size={10} /> SkillPass.ID
                          </span>
                        ) : (
                          <span className="talk-v2-id-pill local">{tr("Helyi", "Local")}</span>
                        )}
                        {selfId?.device_name && (
                          <span className="talk-v2-machine-chip">
                            <Laptop size={10} /> {selfId.device_name}
                          </span>
                        )}
                      </div>

                      <div className="talk-helper-bar">
                        {(directory?.agents.length || 0) > 0 && (
                          <label className="talk-v2-agent-picker">
                            <Bot size={12} />
                            <select
                              value={selectedAgentId}
                              onChange={(e) => setSelectedAgentId(e.target.value)}
                              title={tr("AI Agent válasz kérése az üzenetre", "Ask AI Agent to reply")}
                            >
                              <option value="">{tr("Normál üzenet (Emberek / Gépek)", "Normal message (People / Devices)")}</option>
                              {directory?.agents.map((ag) => (
                                <option key={ag.id} value={ag.id}>
                                  {tr("AI Ügynök", "AI Agent")}: {ag.name} ({ag.provider})
                                </option>
                              ))}
                            </select>
                          </label>
                        )}
                        <button type="button" className="btn-xs" onClick={() => insertSigil("@")}>
                          <AtSign size={11} /> {tr("Említés", "Mention")}
                        </button>
                        <button type="button" className="btn-xs" onClick={() => insertSigil("+")}>
                          <FolderKanban size={11} /> + {tr("Projekt", "Project")}
                        </button>
                        <button type="button" className="btn-xs" onClick={() => insertSigil("#")}>
                          <Hash size={11} /> # {tr("Feladat", "Task")}
                        </button>
                        <button
                          type="button"
                          className={`btn-xs ${showDictationPanel ? "primary" : ""}`}
                          onClick={() => setShowDictationPanel((v) => !v)}
                          title={tr("Lokális CPU Whisper diktálási beállítások", "Local CPU Whisper dictation settings")}
                        >
                          <Cpu size={11} /> {tr("Diktálás", "Dictation")}
                        </button>
                      </div>
                    </div>
                  )}

                  {(composerTokens.mentions.length > 0 ||
                    composerTokens.projects.length > 0 ||
                    composerTokens.tasks.length > 0 ||
                    Boolean(stagedTaskRef || stagedProjectRef || selectedAgentId)) && (
                    <div className="talk-composer-intent-bar">
                      <Sparkles size={12} color="#2563eb" />
                      <span>
                        {(composerTokens.projects.length > 0 || stagedProjectRef) &&
                          `${tr("Projekt", "Project")}: +${stagedProjectRef?.name || composerTokens.projects.join(", +")} `}
                        {(composerTokens.tasks.length > 0 || stagedTaskRef) &&
                          `${tr("Feladat", "Task")}: #${stagedTaskRef?.taskTitle || composerTokens.tasks.join(", #")} `}
                        {composerTokens.mentions.length > 0 &&
                          `${tr("Értesítés", "Notify")}: @${composerTokens.mentions.join(", @")}`}
                      </span>
                      <div style={{ display: "inline-flex", gap: 4, marginLeft: "auto", flexWrap: "wrap", alignItems: "center" }}>
                        {(composerTokens.tasks.length > 0 || stagedTaskRef) && (
                          <>
                            <button
                              type="button"
                              className={`btn-xs ${taskTokenMode === "append" ? "primary" : ""}`}
                              onClick={() => setTaskTokenMode("append")}
                            >
                              {tr("Hozzáírás", "Append")}
                            </button>
                            <button
                              type="button"
                              className={`btn-xs ${taskTokenMode === "edit" ? "primary" : ""}`}
                              onClick={() => setTaskTokenMode("edit")}
                            >
                              {tr("Szerkesztés", "Edit")}
                            </button>
                            <button
                              type="button"
                              className={`btn-xs ${taskTokenMode === "create" ? "primary" : ""}`}
                              onClick={() => {
                                setStagedTaskRef(null);
                                setTaskTokenMode("create");
                              }}
                            >
                              {tr("Új feladat", "New task")}
                            </button>
                            <button
                              type="button"
                              className={`btn-xs ${taskTokenMode === "mention_only" ? "primary" : ""}`}
                              onClick={() => setTaskTokenMode("mention_only")}
                            >
                              {tr("Csak említés", "Mention only")}
                            </button>
                          </>
                        )}
                        {selectedAgentId && activeChannel.target_type !== "dm_agent" && (
                          <button
                            type="button"
                            className={`btn-xs ${agentApproved ? "primary" : ""}`}
                            onClick={() => setAgentApproved((v) => !v)}
                            title={tr(
                              "Emberi jóváhagyás az AI Agent futtatásához ezen az üzeneten",
                              "Human approval to run AI Agent on this message"
                            )}
                          >
                            <Bot size={11} />{" "}
                            {agentApproved
                              ? tr("Agent jóváhagyva", "Agent approved")
                              : tr("Agent jóváhagyása", "Approve agent")}
                          </button>
                        )}
                      </div>
                    </div>
                  )}

                  <form
                    className={`talk-composer${dragOverComposer ? " talk-chat-pane-drop" : ""}`}
                    onDragOver={(e) => {
                      if (e.dataTransfer?.types?.includes("Files")) {
                        e.preventDefault();
                        if (!dragOverComposer) setDragOverComposer(true);
                      }
                    }}
                    onDragLeave={() => {
                      if (dragOverComposer) setDragOverComposer(false);
                    }}
                    onDrop={(e) => {
                      if (dragOverComposer) setDragOverComposer(false);
                      if (e.dataTransfer?.files && e.dataTransfer.files.length > 0) {
                        e.preventDefault();
                        void stageUploadedFilesToComposer(e.dataTransfer.files);
                      }
                    }}
                    onSubmit={(e) => {
                      e.preventDefault();
                      void sendTalkMessage(
                        msgInput,
                        attachUri || pendingAttachments.length > 0 ? "file" : "text"
                      );
                    }}
                  >
                    <textarea
                      ref={inputRef}
                      rows={1}
                      value={msgInput}
                      onChange={(e) => {
                        setMsgInput(e.target.value);
                        detectTrigger(e.target.value, e.target.selectionStart);
                      }}
                      onPaste={(e) => {
                        if (e.clipboardData?.files && e.clipboardData.files.length > 0) {
                          e.preventDefault();
                          void stageUploadedFilesToComposer(e.clipboardData.files);
                        }
                      }}
                      onKeyDown={(e) => {
                        if (isImeComposing(e)) return;
                        if (triggerMatch && triggerSuggestions.length > 0) {
                          if (e.key === "ArrowDown") {
                            e.preventDefault();
                            setTriggerHighlight((i) => (i + 1) % triggerSuggestions.length);
                            return;
                          }
                          if (e.key === "ArrowUp") {
                            e.preventDefault();
                            setTriggerHighlight(
                              (i) =>
                                (i - 1 + triggerSuggestions.length) % triggerSuggestions.length
                            );
                            return;
                          }
                          if (e.key === "Tab" || e.key === "Enter") {
                            e.preventDefault();
                            void handleSelectSuggestion(triggerSuggestions[triggerHighlight]);
                            return;
                          }
                          if (e.key === "Escape") {
                            setTriggerMatch(null);
                            return;
                          }
                        }
                        if (isEnterSubmit(e)) {
                          e.preventDefault();
                          void sendTalkMessage(
                            msgInput,
                            attachUri || pendingAttachments.length > 0 ? "file" : "text"
                          );
                        }
                      }}
                      placeholder={
                        activeAgentObj
                          ? trf("Kérdezd {0} AI agentet...", "Ask {0} AI agent...", [activeAgentObj.name])
                          : tr(
                              "Üzenet (@\"Teljes Név\", +\"Projekt neve\", #\"Feladat\") · Enter küld, Shift+Enter új sor, Ctrl+V kép/fájl...",
                              "Message (@\"Full Name\", +\"Project name\", #\"Task\") · Enter sends, Shift+Enter newline, Ctrl+V file..."
                            )
                      }
                    />
                    <button
                      type="button"
                      className="btn-sm"
                      onClick={() => setAttachBrowseOpen(true)}
                      title={tr("Fájlok / mappák csatolása (BrowsePass)", "Attach files / folders (BrowsePass)")}
                    >
                      <Paperclip size={14} />
                      {pendingAttachments.length > 0 && (
                        <span style={{ marginLeft: 4, fontSize: 11, fontWeight: 700 }}>
                          {pendingAttachments.length}
                        </span>
                      )}
                    </button>
                    <button
                      type="button"
                      className={`btn-sm dictation-rec-btn ${
                        dictationState.phase === "recording" && dictationTarget === "chat"
                          ? "recording"
                          : ""
                      }`}
                      disabled={dictationState.phase === "transcribing" || dictationState.phase === "loading"}
                      onClick={() => void handleToggleDictation("chat")}
                      title={
                        dictationState.phase === "recording"
                          ? tr("Diktálás befejezése és átírás (Whisper CPU)", "Stop dictation & transcribe (Whisper CPU)")
                          : tr("Hangdiktálás helyi ingyenes CPU modellel (Whisper ONNX)", "Voice dictation via local free CPU model (Whisper ONNX)")
                      }
                    >
                      {dictationState.phase === "transcribing" || dictationState.phase === "loading" ? (
                        <Loader2 size={14} className="spin" />
                      ) : dictationState.phase === "recording" && dictationTarget === "chat" ? (
                        <Square size={14} />
                      ) : (
                        <Mic size={14} />
                      )}
                      {!isMobile && (
                        <span>
                          {dictationState.phase === "recording" && dictationTarget === "chat"
                            ? "Stop"
                            : tr("Diktál", "Dictate")}
                        </span>
                      )}
                    </button>
                    {(!isMobile || mobileShowChatExtras) && (
                      <button
                        type="button"
                        className="btn-sm"
                        disabled={sendingMsg}
                        onClick={() => void sendTalkMessage(msgInput, "transcript")}
                        title={tr("Küldés hangátiratként", "Send as voice transcript")}
                      >
                        <Sparkles size={14} />
                      </button>
                    )}
                    <button type="submit" className="btn-sm primary" disabled={sendingMsg}>
                      {sendingMsg ? <Loader2 size={14} className="spin" /> : <Send size={14} />}
                    </button>
                  </form>
                </div>

                {(attachUri || pendingAttachments.length > 0) && (
                  <div style={{ display: "flex", flexWrap: "wrap", gap: 6, padding: "4px 4px 0" }}>
                    {pendingAttachments.map((item) => (
                      <span
                        key={item.uri}
                        className="pill-badge"
                        style={{ display: "inline-flex", alignItems: "center", gap: 6 }}
                      >
                        <Paperclip size={11} />
                        <span>{item.name}</span>
                        {item.sizeBytes > 0 && (
                          <span className="muted-sm">{formatBytesShort(item.sizeBytes)}</span>
                        )}
                        <button
                          type="button"
                          onClick={() =>
                            setPendingAttachments((prev) =>
                              prev.filter((x) => x.uri !== item.uri)
                            )
                          }
                          style={{ border: "none", background: "transparent", cursor: "pointer", padding: 0, display: "flex" }}
                          aria-label={tr("Eltávolítás", "Remove")}
                        >
                          <X size={11} />
                        </button>
                      </span>
                    ))}
                    {attachUri && (
                      <span className="pill-badge" style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                        <Paperclip size={11} /> <code>{attachName || attachUri}</code>
                        <button
                          type="button"
                          onClick={() => {
                            setAttachUri("");
                            setAttachName("");
                          }}
                          style={{ border: "none", background: "transparent", cursor: "pointer", padding: 0, display: "flex" }}
                        >
                          <X size={11} />
                        </button>
                      </span>
                    )}
                  </div>
                )}
              </div>
            )}

            {tab === "notes" && (
              <div className="talk-notes-panel">
                <div className="talk-notes-toolbar">
                  <strong>{tr("Közös megbeszélés-jegyzet (Markdown)", "Shared Meeting Notes (Markdown)")}</strong>
                  <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                    <button
                      type="button"
                      className={`btn-sm dictation-rec-btn ${
                        dictationState.phase === "recording" && dictationTarget === "notes"
                          ? "recording"
                          : ""
                      }`}
                      disabled={dictationState.phase === "transcribing" || dictationState.phase === "loading"}
                      onClick={() => void handleToggleDictation("notes")}
                    >
                      {dictationState.phase === "transcribing" || dictationState.phase === "loading" ? (
                        <Loader2 size={14} className="spin" />
                      ) : dictationState.phase === "recording" && dictationTarget === "notes" ? (
                        <Square size={14} />
                      ) : (
                        <Mic size={14} />
                      )}
                      <span>
                        {dictationState.phase === "recording" && dictationTarget === "notes"
                          ? tr("Stop & Átírás", "Stop & Transcribe")
                          : tr("Diktálás jegyzetbe (CPU)", "Dictate to Notes (CPU)")}
                      </span>
                    </button>
                    <SaveActionButton
                      fileName={`${(activeChannel?.name || "talkpass").replace(/\s+/g, "_")}.md`}
                      label={tr("Mentés másként (.md)", "Save As (.md)")}
                      size="sm"
                      defaultSubdir="SkillPass-TalkPass"
                      onSaveToDir={async (destDir, chosenName, overwrite) => {
                        const transcriptMd = messages
                          .map(
                            (m) =>
                              `- **${m.sender}** [${m.kind}${m.sender_device_name ? ` · ${m.sender_device_name}` : ""}]: ${m.body}`
                          )
                          .join("\n");
                        const full = `# ${activeChannel.name}\n\n${notesDraft}\n\n## ${tr("Átirat & Üzenetek", "Transcript & Messages")}\n${transcriptMd}\n`;
                        return saveContentToDisk({
                          destDir,
                          filename: chosenName,
                          contentText: full,
                          overwrite,
                          defaultSubdir: "SkillPass-TalkPass",
                          fallbackBlobMime: "text/markdown;charset=utf-8",
                        });
                      }}
                      onShowToast={onShowToast}
                      fallbackBrowserDownload={handleExportNotes}
                    />
                    <button
                      type="button"
                      className="btn-sm primary"
                      disabled={!notesDirty}
                      onClick={async () => {
                        const upd = await api.updateTalkChannel(activeChannel.id, {
                          meeting_notes: notesDraft,
                        });
                        setChannels((prev) => prev.map((x) => (x.id === upd.id ? upd : x)));
                        setNotesDirty(false);
                        onShowToast(tr("Jegyzet mentve.", "Notes saved."));
                      }}
                    >
                      {tr("Mentés", "Save")}
                    </button>
                  </div>
                </div>
                {dictationTarget === "notes" && (
                  <TalkDictationPanel
                    isHu={isHu}
                    expanded={showDictationPanel}
                    state={dictationState}
                    language={dictationLang}
                    autoSend={dictationAutoSend}
                    onChangeModel={(id) => {
                      setDictationModel(id);
                      dictationRef.current?.setModel(id);
                      try {
                        window.localStorage.setItem("talkpass-whisper-model", id);
                      } catch {
                        // ignore
                      }
                    }}
                    onChangeLanguage={(code) => {
                      setDictationLang(code);
                      try {
                        window.localStorage.setItem("talkpass-whisper-lang", code);
                      } catch {
                        // ignore
                      }
                    }}
                    onToggleAutoSend={(val) => {
                      setDictationAutoSend(val);
                      try {
                        window.localStorage.setItem("talkpass-whisper-autosend", String(val));
                      } catch {
                        // ignore
                      }
                    }}
                    onPreload={() => {
                      dictationRef.current?.preload().catch((e) => onShowToast(String(e)));
                    }}
                    onToggleRecord={() => void handleToggleDictation("notes")}
                    onCancelRecord={() => dictationRef.current?.cancelRecording()}
                  />
                )}
                <textarea
                  rows={10}
                  value={notesDraft}
                  onChange={(e) => {
                    setNotesDraft(e.target.value);
                    setNotesDirty(true);
                  }}
                />
                <strong style={{ marginTop: 8 }}>
                  {tr("Beszélőkhöz kötött átirat & elhangzottak", "Speaker-attributed Transcript & Log")}
                </strong>
                <div className="talk-transcript-box">
                  {messages.map((m) => (
                    <div key={m.id} className="talk-transcript-row">
                      <strong>
                        {m.sender}
                        {m.sender_device_name ? ` (${m.sender_device_name})` : ""}:
                      </strong>{" "}
                      <span>{m.body}</span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {tab === "whiteboard" && (
              <TalkWhiteboard
                channelName={activeChannel.name}
                currentUserLabel={effectiveSenderLabel}
                strokes={strokes}
                onSaveStrokes={(next) => void saveWhiteboard(next)}
                onBroadcastStroke={(stroke) =>
                  wbSignalRef.current?.send({ type: "wb_stroke", stroke })
                }
                onBroadcastClear={() => wbSignalRef.current?.send({ type: "wb_clear" })}
              />
            )}

            {tab === "files" && (
              <div className="talk-files-panel">
                <div className="drive-detail-card">
                  <h4>{tr("Meghívott Projekt & Mappa", "Linked Project & Folder")}</h4>
                  <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
                    <select
                      value={activeChannel.project_id}
                      onChange={async (e) => {
                        const upd = await api.updateTalkChannel(activeChannel.id, {
                          project_id: e.target.value,
                        });
                        setChannels((prev) => prev.map((x) => (x.id === upd.id ? upd : x)));
                      }}
                    >
                      <option value="">{tr("Nincs projekt társítva", "No project linked")}</option>
                      {projects.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name}
                        </option>
                      ))}
                    </select>
                    {linkedProject && (
                      <button
                        type="button"
                        className="btn-sm primary"
                        onClick={() => onOpenProjectPass?.(linkedProject.id)}
                      >
                        <FolderKanban size={13} /> {tr("Megnyitás ProjectPass-ban", "Open in ProjectPass")}
                      </button>
                    )}
                    {activeLocalUri && (
                      <button
                        type="button"
                        className="btn-sm"
                        onClick={async () => {
                          const upd = await api.updateTalkChannel(activeChannel.id, {
                            linked_folder_uri: activeLocalUri,
                          });
                          setChannels((prev) => prev.map((x) => (x.id === upd.id ? upd : x)));
                          onShowToast(tr("Aktív mappa csatolva a beszélgetéshez.", "Active folder attached to conversation."));
                        }}
                      >
                        {tr("+ Aktív FilePass mappa csatolása", "+ Attach Active FilePass Folder")}
                      </button>
                    )}
                    <button
                      type="button"
                      className="btn-sm"
                      onClick={() => setFolderPickerOpen(true)}
                    >
                      <FolderOpen size={13} /> {t("picker.browse")}
                    </button>
                  </div>
                  {activeChannel.linked_folder_uri && (
                    <div style={{ marginTop: 8, display: "flex", gap: 8, alignItems: "center" }}>
                      <code>{activeChannel.linked_folder_uri}</code>
                      <button
                        type="button"
                        className="btn-xs"
                        onClick={() => onOpenUriInFilePass(activeChannel.linked_folder_uri)}
                      >
                        <FolderOpen size={12} /> {tr("Megnyitás", "Open")}
                      </button>
                    </div>
                  )}
                </div>

                <div className="drive-detail-card" style={{ marginTop: 12 }}>
                  <h4>{tr("Megosztott fájlok a beszélgetésben", "Shared Files in Chat")}</h4>
                  {sharedFiles.length === 0 ? (
                    <div className="muted-sm">{tr("Még nincs megosztott fájl.", "No shared files yet.")}</div>
                  ) : (
                    sharedFiles.map((m) => (
                      <div key={m.id} className="prj-list-row">
                        <FileText size={15} />
                        <div style={{ flex: 1 }}>
                          <strong>{m.attachment_name || m.attachment_uri}</strong>
                          <div className="muted-sm">
                            {m.sender} · {m.attachment_uri}
                          </div>
                        </div>
                        <button
                          type="button"
                          className="btn-sm"
                          onClick={() => onOpenUriInFilePass(m.attachment_uri)}
                        >
                          {tr("Megnyitás", "Open")}
                        </button>
                      </div>
                    ))
                  )}
                </div>
              </div>
            )}
          </>
        )}
      </section>
      {showMembersModal && activeChannel && (
        <div className="modal-backdrop">
          <div className="modal-box" style={{ maxWidth: 540 }} onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <UserPlus size={17} />
                <strong>
                  {trf("Szoba tagjai & hozzáférés · {0}", "Room Members & Access · {0}", [activeChannel.name])}
                </strong>
              </div>
              <button type="button" className="icon-btn" onClick={() => setShowMembersModal(false)}>
                <X size={16} />
              </button>
            </div>
            <div className="modal-body" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
              <div className="talk-v2-vis-grid">
                <button
                  type="button"
                  className={`talk-v2-vis-card ${editRoomVis === "public" ? "active" : ""}`}
                  onClick={() => setEditRoomVis("public")}
                >
                  <div style={{ display: "flex", alignItems: "center", gap: 6, fontWeight: 700, fontSize: 12.5 }}>
                    <Globe size={14} color="#10b981" />
                    <span>{tr("Nyílt szoba", "Public Room")}</span>
                  </div>
                  <span className="muted-sm">
                    {tr("Minden csatlakozott gép és felhasználó láthatja.", "Visible to all connected devices and users.")}
                  </span>
                </button>
                <button
                  type="button"
                  className={`talk-v2-vis-card ${editRoomVis === "private" ? "active" : ""}`}
                  onClick={() => setEditRoomVis("private")}
                >
                  <div style={{ display: "flex", alignItems: "center", gap: 6, fontWeight: 700, fontSize: 12.5 }}>
                    <Lock size={14} color="#f59e0b" />
                    <span>{tr("Zárt szoba", "Private Room")}</span>
                  </div>
                  <span className="muted-sm">
                    {tr("Csak a meghívott résztvevők láthatják.", "Restricted to invited participants only.")}
                  </span>
                </button>
              </div>
              <div>
                <strong style={{ fontSize: 12 }}>
                  {tr("Meghívott emberek, gépek és aktív AI agentek", "Invited People, Devices & Active AI Agents")}
                </strong>
                <div className="talk-v2-invite-grid">
                  {(directory?.users || []).map((u) => {
                    const tok = u.skillpass_id || u.email || u.display_name;
                    const sel = editRoomParticipants.some((p) => p.toLowerCase() === u.display_name.toLowerCase());
                    return (
                      <button
                        key={`edit-u-${u.id}`}
                        type="button"
                        className={`talk-v2-invite-chip ${sel ? "selected" : ""}`}
                        onClick={() => {
                          setEditRoomParticipants((prev) =>
                            sel ? prev.filter((x) => x.toLowerCase() !== u.display_name.toLowerCase()) : [...prev, u.display_name]
                          );
                          if (tok) {
                            setEditRoomMemberIds((prev) =>
                              sel ? prev.filter((x) => x !== tok) : [...prev, tok]
                            );
                          }
                        }}
                      >
                        <User size={11} />
                        <span>{u.display_name}</span>
                        {sel && <Check size={11} />}
                      </button>
                    );
                  })}
                  {(directory?.machines || []).map((m) => {
                    const sel = editRoomParticipants.some((p) => p.toLowerCase() === m.name.toLowerCase());
                    const mid = m.node_id || m.id;
                    return (
                      <button
                        key={`edit-m-${m.id}`}
                        type="button"
                        className={`talk-v2-invite-chip ${sel ? "selected" : ""}`}
                        onClick={() => {
                          setEditRoomParticipants((prev) =>
                            sel ? prev.filter((x) => x.toLowerCase() !== m.name.toLowerCase()) : [...prev, m.name]
                          );
                          if (mid) {
                            setEditRoomMemberIds((prev) =>
                              sel ? prev.filter((x) => x !== mid) : [...prev, mid]
                            );
                          }
                        }}
                      >
                        <Monitor size={11} />
                        <span>{m.name}</span>
                        {sel && <Check size={11} />}
                      </button>
                    );
                  })}
                  {(directory?.agents || []).map((a) => {
                    const sel = editRoomParticipants.some((p) => p.toLowerCase() === a.name.toLowerCase());
                    return (
                      <button
                        key={`edit-a-${a.id}`}
                        type="button"
                        className={`talk-v2-invite-chip ${sel ? "selected" : ""}`}
                        onClick={() => {
                          setEditRoomParticipants((prev) =>
                            sel ? prev.filter((x) => x.toLowerCase() !== a.name.toLowerCase()) : [...prev, a.name]
                          );
                        }}
                      >
                        <Bot size={11} />
                        <span>{a.name}</span>
                        {sel && <Check size={11} />}
                      </button>
                    );
                  })}
                </div>
              </div>
              <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
                <button type="button" className="btn-sm" onClick={() => setShowMembersModal(false)}>
                  {tr("Mégse", "Cancel")}
                </button>
                <button
                  type="button"
                  className="btn-sm primary"
                  disabled={savingMembers}
                  onClick={async () => {
                    setSavingMembers(true);
                    try {
                      const nextMeta = {
                        ...(activeChannel.target_meta || {}),
                        visibility: editRoomVis,
                        member_ids: Array.from(new Set(editRoomMemberIds)),
                      };
                      const upd = await api.updateTalkChannel(activeChannel.id, {
                        visibility: editRoomVis,
                        participants: Array.from(new Set([effectiveSenderLabel, ...editRoomParticipants].filter(Boolean))),
                        target_meta: nextMeta,
                      });
                      setChannels((prev) => prev.map((x) => (x.id === upd.id ? upd : x)));
                      setShowMembersModal(false);
                      onShowToast(tr("Szoba jogosultságai és meghívásai mentve.", "Room permissions & invites saved."));
                    } catch (e) {
                      onShowToast(String(e));
                    } finally {
                      setSavingMembers(false);
                    }
                  }}
                >
                  {tr("Mentés", "Save")}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
      {attachBrowseOpen && activeChannel && (
        <BrowsePassModal
          title={tr("TalkPass — Fájlok & Mappák csatolása", "TalkPass — Attach Files & Folders")}
          initialUri={activeChannel.linked_folder_uri || activeLocalUri || "local:///"}
          mode="both"
          multiple
          allowRemotePeers
          transferTarget="talkpass"
          onSelect={() => {
            // Handled via onSelectDetailed for size + metadata fidelity
          }}
          onSelectDetailed={(items) => {
            setPendingAttachments((prev) => {
              const next = [...prev];
              for (const it of items) {
                if (!next.some((x) => x.uri === it.uri)) next.push(it);
              }
              return next;
            });
          }}
          onClose={() => setAttachBrowseOpen(false)}
        />
      )}
      {folderPickerOpen && activeChannel && (
        <FolderPickerModal
          initialUri={activeChannel.linked_folder_uri || activeLocalUri || "local:///"}
          onSelect={async (uri) => {
            const upd = await api.updateTalkChannel(activeChannel.id, {
              linked_folder_uri: uri,
            });
            setChannels((prev) => prev.map((x) => (x.id === upd.id ? upd : x)));
            onShowToast(`${uri} — ${tr("csatolva.", "attached.")}`);
          }}
          onClose={() => setFolderPickerOpen(false)}
        />
      )}
      {chipTaskModal && (
        <div className="modal-backdrop">
          <div className="modal-box" style={{ maxWidth: 460 }} onClick={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <h3>
                <Hash size={15} style={{ verticalAlign: "middle" }} /> {chipTaskModal.taskTitle}
              </h3>
              <button type="button" className="icon-btn" onClick={() => setChipTaskModal(null)}>
                <X size={16} />
              </button>
            </div>
            <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
              <div className="muted-sm">
                {tr("Projekt:", "Project:")} <strong>{chipTaskModal.projectName}</strong>
              </div>
              {chipTaskModal.description && (
                <div
                  style={{
                    maxHeight: 150,
                    overflowY: "auto",
                    padding: "8px 10px",
                    borderRadius: 8,
                    border: "1px solid var(--border)",
                    background: "var(--panel-alt)",
                    fontSize: 12.5,
                    whiteSpace: "pre-wrap",
                  }}
                >
                  {chipTaskModal.description}
                </div>
              )}
              {chipTaskModal.taskId && (
                <label className="task-modal-field">
                  <span>{tr("Állapot", "Status")}</span>
                  <select
                    value={chipTaskModal.status || "todo"}
                    disabled={chipTaskModal.busy}
                    onChange={async (e) => {
                      const nextSt = e.target.value;
                      setChipTaskModal((m) => (m ? { ...m, status: nextSt, busy: true } : m));
                      try {
                        const upd = await api.updateProjectTask(
                          chipTaskModal.projectId,
                          chipTaskModal.taskId!,
                          { status: nextSt }
                        );
                        setProjects((prev) =>
                          prev.map((p) =>
                            p.id === chipTaskModal.projectId
                              ? { ...p, tasks: p.tasks.map((t) => (t.id === upd.id ? upd : t)) }
                              : p
                          )
                        );
                        onShowToast(tr("Feladat állapota frissítve!", "Task status updated!"));
                      } catch (err) {
                        onShowToast(String(err));
                      } finally {
                        setChipTaskModal((m) => (m ? { ...m, busy: false } : m));
                      }
                    }}
                  >
                    <option value="todo">{tr("Teendő", "To Do")}</option>
                    <option value="in_progress">{tr("Folyamatban", "In Progress")}</option>
                    <option value="done">{tr("Kész", "Done")}</option>
                  </select>
                </label>
              )}
              <label className="task-modal-field">
                <span>
                  {chipTaskModal.taskId
                    ? tr("Hozzáírás a feladathoz", "Append note to task")
                    : tr("Létrehozás leírással", "Create task with note")}
                </span>
                <textarea
                  rows={3}
                  value={chipTaskModal.noteDraft}
                  onChange={(e) =>
                    setChipTaskModal((m) => (m ? { ...m, noteDraft: e.target.value } : m))
                  }
                  placeholder={tr("Írd ide a megjegyzést vagy teendőt...", "Write note or action item...")}
                />
              </label>
              <div className="modal-actions">
                {chipTaskModal.projectId && onOpenProjectPass && (
                  <button
                    type="button"
                    className="btn-sm"
                    onClick={() => {
                      const pid = chipTaskModal.projectId;
                      setChipTaskModal(null);
                      onOpenProjectPass(pid);
                    }}
                  >
                    <FolderKanban size={13} /> {tr("Megnyitás ProjectPass-ban", "Open in ProjectPass")}
                  </button>
                )}
                <button
                  type="button"
                  className="btn-primary"
                  disabled={chipTaskModal.busy}
                  onClick={async () => {
                    setChipTaskModal((m) => (m ? { ...m, busy: true } : m));
                    try {
                      if (chipTaskModal.taskId) {
                        const stamp = new Date().toLocaleString(bcp47);
                        const addTxt = chipTaskModal.noteDraft.trim();
                        if (addTxt) {
                          const line = `[TalkPass · ${stamp}] ${effectiveSenderLabel}: ${addTxt}`;
                          const nextDesc = chipTaskModal.description?.trim()
                            ? `${chipTaskModal.description.trim()}\n\n${line}`
                            : line;
                          const upd = await api.updateProjectTask(
                            chipTaskModal.projectId,
                            chipTaskModal.taskId,
                            { description: nextDesc }
                          );
                          setProjects((prev) =>
                            prev.map((p) =>
                              p.id === chipTaskModal.projectId
                                ? { ...p, tasks: p.tasks.map((t) => (t.id === upd.id ? upd : t)) }
                                : p
                            )
                          );
                          onShowToast(
                            trf("Hozzáírva a feladathoz (#{0})", "Appended note to task (#{0})", [
                              upd.title,
                            ])
                          );
                        }
                      } else {
                        const targetPrj =
                          projects.find((p) => p.id === chipTaskModal.projectId) || null;
                        const created = await createTaskQuick(
                          chipTaskModal.taskTitle,
                          targetPrj,
                          activeChannel?.participants[0] || "",
                          ""
                        );
                        if (created && chipTaskModal.noteDraft.trim()) {
                          await api.updateProjectTask(created.project.id, created.task.id, {
                            description: chipTaskModal.noteDraft.trim(),
                          });
                        }
                      }
                      setChipTaskModal(null);
                    } catch (err) {
                      onShowToast(String(err));
                      setChipTaskModal((m) => (m ? { ...m, busy: false } : m));
                    }
                  }}
                >
                  <Check size={13} />{" "}
                  {chipTaskModal.taskId
                    ? tr("Hozzáírás mentése", "Save Note")
                    : tr("Feladat létrehozása", "Create Task")}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
