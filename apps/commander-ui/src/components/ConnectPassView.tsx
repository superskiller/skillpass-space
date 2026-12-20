import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  Bell,
  Bot,
  Check,
  CheckCircle2,
  Copy,
  Cpu,
  Edit3,
  Eye,
  EyeOff,
  Globe,
  HardDrive,
  HelpCircle,
  Inbox,
  KeyRound,
  LayoutGrid,
  List,
  Loader2,
  Mail,
  MessageCircle,
  MessageSquare,
  Phone,
  Plug,
  Plus,
  RefreshCw,
  Reply,
  Save,
  Send,
  ShieldCheck,
  Smartphone,
  Trash2,
  Users,
  Webhook,
  Workflow,
  X,
} from "lucide-react";
import { api } from "../api/client";
import { AppIconBadge } from "../utils/appIcons";
import { useI18n } from "../i18n/I18nContext";
import { readViewCache, writeViewCache } from "../utils/viewCache";
import type {
  ConnectChannelDto,
  ConnectMessageDto,
  RoleChannelPermsDto,
  RoleDefinitionDto,
  TelegramDiscoveredChatDto,
  UpsertConnectChannelReq,
} from "../types/api";

interface ConnectPassViewProps {
  isMobile?: boolean;
  onShowToast?: (msg: string) => void;
  onOpenRolePass?: () => void;
  onOpenAutoPass?: () => void;
}

type ConnectTab = "channels" | "inbox" | "permissions";
type ViewMode = "grid" | "list";

const PROVIDERS: Array<{
  id: string;
  labelHu: string;
  labelEn: string;
  color: string;
  authDefault: string;
  hu: string;
  en: string;
}> = [
  { id: "slack", labelHu: "Slack", labelEn: "Slack", color: "#4A154B", authDefault: "webhook", hu: "Csapat csatornák & Bot API", en: "Team channels & Bot API" },
  { id: "telegram", labelHu: "Telegram", labelEn: "Telegram", color: "#0088CC", authDefault: "bot_token", hu: "Bot Token, kétirányú üzenet & AutoPass", en: "Bot Token, 2-way messaging & AutoPass" },
  { id: "teams", labelHu: "Microsoft Teams", labelEn: "Microsoft Teams", color: "#6264A7", authDefault: "webhook", hu: "Workflow Webhook & Graph API", en: "Workflow Webhook & Graph API" },
  { id: "email", labelHu: "E-mail (Mailgun / SMTP)", labelEn: "Email (Mailgun / SMTP)", color: "#2563EB", authDefault: "mailgun_api", hu: "Mailgun EU/US proxy, SMTP & IMAP", en: "Mailgun EU/US, SMTP & IMAP" },
  { id: "whatsapp", labelHu: "WhatsApp", labelEn: "WhatsApp", color: "#16A34A", authDefault: "meta_cloud", hu: "Üzleti üzenetküldés", en: "Business messaging" },
  { id: "sms", labelHu: "SMS Átjáró", labelEn: "SMS Gateway", color: "#D97706", authDefault: "twilio", hu: "Kritikus SMS riasztások", en: "Critical SMS alerts" },
  { id: "call", labelHu: "Hanghívás / SIP", labelEn: "Voice Call / SIP", color: "#DC2626", authDefault: "sip_auth", hu: "Automatizált vagy SIP hívás", en: "Voice & SIP calls" },
  { id: "messenger", labelHu: "Messenger", labelEn: "Messenger", color: "#0284C7", authDefault: "meta_page_token", hu: "Közösségi csatorna", en: "Social messaging" },
  { id: "mobile_push", labelHu: "Mobil Push (iOS / Android)", labelEn: "Mobile Push (iOS / Android)", color: "#059669", authDefault: "ntfy_none", hu: "Közvetlen telefonos értesítés", en: "Direct mobile device alerts" },
  { id: "talkpass", labelHu: "TalkPass (P2P)", labelEn: "TalkPass (P2P)", color: "#7C3AED", authDefault: "talkpass", hu: "Belső Iroh titkosított csevegés", en: "Encrypted P2P internal chat" },
  { id: "mcp", labelHu: "MCP Szerver", labelEn: "MCP Server", color: "#9333EA", authDefault: "none", hu: "Model Context Protocol eszközök", en: "Model Context Protocol tools" },
  { id: "api", labelHu: "Egyedi REST API", labelEn: "Custom REST API", color: "#475569", authDefault: "bearer", hu: "REST végpont rugalmas hitelesítéssel", en: "REST endpoint with flexible auth" },
  { id: "webhook", labelHu: "Webhook", labelEn: "Webhook", color: "#EA580C", authDefault: "none", hu: "Eseményvezérelt HTTP POST / HMAC", en: "Event HTTP POST / HMAC hook" },
];

function parseConfigJson(raw?: string): Record<string, unknown> {
  if (!raw || !raw.trim()) return {};
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // ignore malformed json
  }
  return {};
}

function getStr(obj: Record<string, unknown>, key: string, fallback = ""): string {
  const v = obj[key];
  return typeof v === "string" ? v : fallback;
}

function getBool(obj: Record<string, unknown>, key: string, fallback: boolean): boolean {
  const v = obj[key];
  return typeof v === "boolean" ? v : fallback;
}

function getDiscoveredChats(obj: Record<string, unknown>): TelegramDiscoveredChatDto[] {
  const arr = obj["discovered_chats"];
  if (!Array.isArray(arr)) return [];
  return arr.filter(
    (c): c is TelegramDiscoveredChatDto =>
      Boolean(c && typeof c === "object" && typeof (c as TelegramDiscoveredChatDto).chat_id === "string")
  );
}

function getStrArray(obj: Record<string, unknown>, key: string): string[] {
  const arr = obj[key];
  if (!Array.isArray(arr)) return [];
  return arr.filter((x): x is string => typeof x === "string");
}

function authModeBadge(
  authMode: string,
  tr: (hu: string, en: string) => string
): string {
  switch (authMode) {
    case "none":
    case "smtp_none":
    case "sip_none":
    case "ntfy_none":
    case "talkpass":
    case "skillpass_mobile":
    case "custom_webhook":
      return tr("Auth nélkül", "No Auth");
    case "bearer":
    case "ntfy_token":
    case "resend_api":
      return "Bearer";
    case "mailgun_api":
      return "Mailgun";
    case "api_key_header":
      return "API Key";
    case "basic":
    case "ntfy_basic":
    case "sip_auth":
      return "Basic Auth";
    case "oauth2":
    case "graph_oauth":
      return "OAuth 2.0";
    case "hmac_sha256":
      return "HMAC-SHA256";
    case "custom_headers":
      return tr("Egyedi fejléc", "Headers");
    case "bot_token":
      return "Bot Token";
    case "webhook":
      return "Webhook";
    case "twilio":
    case "twilio_voice":
      return "Twilio";
    case "meta_cloud":
    case "meta_page_token":
      return "Meta Graph";
    case "smtp_password":
      return "SMTP Auth";
    default:
      return authMode || "Config";
  }
}

function providerIcon(provider: string, color: string) {
  switch (provider) {
    case "email":
      return <Mail size={18} color={color} />;
    case "teams":
      return <Users size={18} color={color} />;
    case "telegram":
    case "whatsapp":
    case "messenger":
      return <MessageCircle size={18} color={color} />;
    case "sms":
    case "slack":
    case "talkpass":
      return <MessageSquare size={18} color={color} />;
    case "call":
      return <Phone size={18} color={color} />;
    case "mobile_push":
      return <Smartphone size={18} color={color} />;
    case "mcp":
      return <Cpu size={18} color={color} />;
    case "webhook":
      return <Webhook size={18} color={color} />;
    case "api":
      return <Globe size={18} color={color} />;
    default:
      return <Plug size={18} color={color} />;
  }
}

export const ConnectPassView: React.FC<ConnectPassViewProps> = ({
  isMobile = false,
  onShowToast,
  onOpenRolePass,
  onOpenAutoPass,
}) => {
  const { tr, trf, bcp47 } = useI18n();
  const [tab, setTab] = useState<ConnectTab>("channels");
  const [viewMode, setViewMode] = useState<ViewMode>("grid");
  const initialChannels = useMemo(
    () => readViewCache<ConnectChannelDto[]>("connectpass_v1") ?? [],
    []
  );
  const [channels, setChannels] = useState<ConnectChannelDto[]>(initialChannels);
  const [roles, setRoles] = useState<RoleDefinitionDto[]>([]);
  const [loading, setLoading] = useState(channels.length === 0);
  const [errMsg, setErrMsg] = useState<string | null>(null);

  // Add / Edit channel modal state
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingHasSecret, setEditingHasSecret] = useState(false);
  const [draft, setDraft] = useState<UpsertConnectChannelReq | null>(null);
  const [cfgMap, setCfgMap] = useState<Record<string, unknown>>({});
  const [showSecret, setShowSecret] = useState(false);
  const [showAdvancedTgUrl, setShowAdvancedTgUrl] = useState(false);
  const [showMailgunHelp, setShowMailgunHelp] = useState(false);
  const [copiedMailgunIp, setCopiedMailgunIp] = useState(false);
  const [probingTg, setProbingTg] = useState(false);
  const [probeMsg, setProbeMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [savingCh, setSavingCh] = useState(false);

  // Per-channel action busy state
  const [busyChannelId, setBusyChannelId] = useState<string | null>(null);

  // Interactive Inbox state
  const [selectedChannelId, setSelectedChannelId] = useState<string>("");
  const [targetChatId, setTargetChatId] = useState<string>("");
  const [chatFilterId, setChatFilterId] = useState<string>("all");
  const [messages, setMessages] = useState<ConnectMessageDto[]>([]);
  const [loadingMsgs, setLoadingMsgs] = useState(false);
  const [syncingInbox, setSyncingInbox] = useState(false);
  const [sendingMsg, setSendingMsg] = useState(false);
  const [composeErr, setComposeErr] = useState<string | null>(null);
  const [composeSubject, setComposeSubject] = useState("");
  const [composeBody, setComposeBody] = useState("");
  const [replyToId, setReplyToId] = useState<string>("");
  const [editingMsg, setEditingMsg] = useState<ConnectMessageDto | null>(null);
  const [actorRoleId, setActorRoleId] = useState<string>("");

  const loadChannels = useCallback(async () => {
    try {
      const [chs, rls] = await Promise.all([
        api.listConnectChannels(),
        api.listRoles().catch(() => [] as RoleDefinitionDto[]),
      ]);
      setChannels(chs);
      setRoles(rls);
      setSelectedChannelId((prev) => (prev || (chs[0] ? chs[0].id : "")));
      writeViewCache("connectpass_v1", chs);
      setErrMsg(null);
    } catch (e) {
      setErrMsg(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadChannels();
  }, [loadChannels]);

  const selectedChannel = useMemo(
    () => channels.find((c) => c.id === selectedChannelId) ?? null,
    [channels, selectedChannelId]
  );

  const selectedCfg = useMemo(
    () => parseConfigJson(selectedChannel?.config_json),
    [selectedChannel]
  );

  const selectedDiscoveredChats = useMemo(
    () => getDiscoveredChats(selectedCfg),
    [selectedCfg]
  );

  // Keep targetChatId synced when switching channel or discovering chats
  useEffect(() => {
    if (!selectedChannel || selectedChannel.provider !== "telegram") {
      setTargetChatId("");
      setChatFilterId("all");
      return;
    }
    const defChat = getStr(selectedCfg, "default_chat_id");
    const firstChat = selectedDiscoveredChats[0]?.chat_id ?? "";
    setTargetChatId((prev) => prev || defChat || firstChat);
  }, [selectedChannel, selectedCfg, selectedDiscoveredChats]);

  const loadMessages = useCallback(
    async (chId: string, silent = false) => {
      if (!chId) {
        setMessages([]);
        return;
      }
      if (!silent) setLoadingMsgs(true);
      try {
        const list = await api.listConnectMessages(chId, actorRoleId || undefined);
        setMessages(list);
      } catch (e) {
        if (!silent) {
          onShowToast?.(e instanceof Error ? e.message : String(e));
          setMessages([]);
        }
      } finally {
        if (!silent) setLoadingMsgs(false);
      }
    },
    [actorRoleId, onShowToast]
  );

  useEffect(() => {
    if (tab === "inbox" && selectedChannelId) {
      void loadMessages(selectedChannelId);
    }
  }, [tab, selectedChannelId, loadMessages]);

  // Live poll inbox while viewing a Telegram channel so incoming messages & bot replies appear immediately
  useEffect(() => {
    if (tab !== "inbox" || !selectedChannel || selectedChannel.provider !== "telegram") return;
    const t = window.setInterval(() => {
      void loadMessages(selectedChannel.id, true);
    }, 6000);
    return () => window.clearInterval(t);
  }, [tab, selectedChannel, loadMessages]);

  const patchCfg = (updates: Record<string, unknown>) => {
    setCfgMap((prev) => ({ ...prev, ...updates }));
  };

  const openNewProvider = (providerId: string) => {
    const p = PROVIDERS.find((x) => x.id === providerId) ?? PROVIDERS[0];
    setEditingId(null);
    setEditingHasSecret(false);
    setShowSecret(false);
    setShowAdvancedTgUrl(false);
    setProbeMsg(null);
    const defaultCfg: Record<string, unknown> =
      providerId === "telegram"
        ? {
            bot_name: "",
            bot_username: "",
            default_chat_id: "",
            parse_mode: "HTML",
            poll_enabled: true,
            discovered_chats: [],
          }
        : providerId === "mcp"
        ? { mcp_transport: "stdio", mcp_args: "", mcp_secret_env_name: "MCP_API_KEY" }
        : providerId === "teams"
        ? { sub_auth_mode: "none" }
        : providerId === "api" || providerId === "webhook"
        ? { http_method: "POST", payload_format: "skillpass_json", api_key_header: "X-API-Key", hmac_header: "X-Signature-256" }
        : providerId === "email"
        ? { mailgun_region: "eu", mailgun_domain: "mg.skillpass.space", smtp_port: "587", smtp_tls: "starttls", imap_port: "993" }
        : providerId === "call"
        ? { sip_port: "5060", sip_transport: "TLS" }
        : providerId === "whatsapp"
        ? { wa_api_version: "v21.0", sub_auth_mode: "none" }
        : providerId === "sms"
        ? { sub_auth_mode: "none" }
        : providerId === "mobile_push"
        ? { push_priority: "default" }
        : {};
    setCfgMap(defaultCfg);
    setDraft({
      name: tr(p.labelHu, p.labelEn),
      provider: p.id,
      auth_mode: p.authDefault,
      secret_value: "",
      endpoint_url: "",
      sync_scope: "local_only",
      enabled: true,
      default_role_perms: {
        read: true,
        draft: true,
        reply: true,
        edit: false,
        delete: false,
      },
      allowed_agent_ids: [],
      config_json: JSON.stringify(defaultCfg),
    });
  };

  const openEditChannel = (ch: ConnectChannelDto) => {
    setEditingId(ch.id);
    setEditingHasSecret(ch.has_secret);
    setShowSecret(false);
    setShowAdvancedTgUrl(Boolean(ch.endpoint_url && ch.endpoint_url.trim().length > 0));
    setProbeMsg(null);
    const parsed = parseConfigJson(ch.config_json);
    setCfgMap(parsed);
    setDraft({
      name: ch.name,
      provider: ch.provider,
      auth_mode: ch.auth_mode,
      secret_value: "",
      endpoint_url: ch.endpoint_url,
      sync_scope: ch.sync_scope === "skillpass_space" ? "skillpass_space" : "local_only",
      enabled: ch.enabled,
      default_role_perms: ch.default_role_perms,
      allowed_agent_ids: ch.allowed_agent_ids,
      config_json: ch.config_json,
    });
  };

  const handleProbeTelegram = async () => {
    if (!draft) return;
    setProbingTg(true);
    setProbeMsg(null);
    try {
      const res = await api.probeTelegramBot({
        channel_id: editingId ?? undefined,
        secret_value: draft.secret_value?.trim() || undefined,
        endpoint_url: draft.endpoint_url?.trim() || undefined,
      });
      const botName = res.bot.first_name || getStr(cfgMap, "bot_name");
      const botUsername = res.bot.username
        ? res.bot.username.startsWith("@")
          ? res.bot.username
          : `@${res.bot.username}`
        : getStr(cfgMap, "bot_username");
      const curDefaultChat = getStr(cfgMap, "default_chat_id");
      const nextDefaultChat = curDefaultChat || res.discovered_chats[0]?.chat_id || "";
      patchCfg({
        bot_id: res.bot.id,
        bot_name: botName,
        bot_username: botUsername,
        discovered_chats: res.discovered_chats,
        default_chat_id: nextDefaultChat,
      });
      if ((!draft.name || draft.name === "Telegram") && botName) {
        setDraft((prev) => (prev ? { ...prev, name: botName } : prev));
      }
      setProbeMsg({
        ok: true,
        text: trf(
          "Bot hitelesítve: {0} ({1}) · {2} felderített chat.",
          "Bot verified: {0} ({1}) · {2} chat(s) discovered.",
          [botName || "Bot", botUsername || `#${res.bot.id}`, res.discovered_chats.length]
        ),
      });
    } catch (e) {
      setProbeMsg({
        ok: false,
        text: e instanceof Error ? e.message : String(e),
      });
    } finally {
      setProbingTg(false);
    }
  };

  const handleSaveChannel = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!draft) return;
    setSavingCh(true);
    try {
      const payload: UpsertConnectChannelReq = {
        ...draft,
        config_json: JSON.stringify(cfgMap),
      };
      const res = await api.saveConnectChannel(payload, editingId ?? undefined);
      setDraft(null);
      if (res.warning) {
        onShowToast?.(res.warning);
      } else {
        onShowToast?.(tr("Csatorna elmentve a Vaultba", "Channel saved cleanly"));
      }
      await loadChannels();
      if (res.channel?.id) {
        setSelectedChannelId(res.channel.id);
      }
    } catch (err) {
      onShowToast?.(err instanceof Error ? err.message : String(err));
    } finally {
      setSavingCh(false);
    }
  };

  const handleTestChannel = async (chId: string) => {
    setBusyChannelId(chId);
    try {
      const r = await api.testConnectChannel(chId);
      onShowToast?.(r.detail);
      await loadChannels();
    } catch (e) {
      onShowToast?.(e instanceof Error ? e.message : String(e));
    } finally {
      setBusyChannelId(null);
    }
  };

  const handleSyncChannel = async (chId: string) => {
    setSyncingInbox(true);
    setBusyChannelId(chId);
    try {
      const r = await api.syncConnectChannel(chId);
      onShowToast?.(
        trf(
          "Telegram szinkron kész: {0} új üzenet, {1} chat.",
          "Telegram sync complete: {0} new message(s), {1} chat(s).",
          [r.imported_count, r.discovered_chats.length]
        )
      );
      await Promise.all([loadChannels(), loadMessages(chId, true)]);
    } catch (e) {
      onShowToast?.(e instanceof Error ? e.message : String(e));
    } finally {
      setSyncingInbox(false);
      setBusyChannelId(null);
    }
  };

  const handleCompose = async (asStatus: "sent" | "draft") => {
    if (!selectedChannelId || !composeBody.trim()) return;
    setSendingMsg(true);
    setComposeErr(null);
    try {
      const isTg = selectedChannel?.provider === "telegram";
      const replyOrig = replyToId ? messages.find((m) => m.id === replyToId) : undefined;
      const origMeta = parseConfigJson(replyOrig?.metadata_json);
      const effectiveChatId =
        targetChatId.trim() ||
        getStr(origMeta, "chat_id") ||
        getStr(selectedCfg, "default_chat_id");
      const replyTgMsgId = origMeta["telegram_message_id"];
      const metadataObj: Record<string, unknown> = {};
      if (isTg && effectiveChatId) metadataObj["chat_id"] = effectiveChatId;
      if (isTg && typeof replyTgMsgId === "number" && replyTgMsgId > 0) {
        metadataObj["reply_to_telegram_message_id"] = replyTgMsgId;
      }

      await api.createConnectMessage(selectedChannelId, {
        direction: asStatus === "draft" ? "draft" : "outbound",
        sender_kind: "human",
        sender_label: tr("Kezelő", "Operator"),
        subject: composeSubject.trim(),
        body: composeBody.trim(),
        status: asStatus,
        reply_to_id: replyToId,
        metadata_json: Object.keys(metadataObj).length > 0 ? JSON.stringify(metadataObj) : undefined,
        actor_role_id: actorRoleId || undefined,
      });
      setComposeSubject("");
      setComposeBody("");
      setReplyToId("");
      onShowToast?.(
        asStatus === "draft"
          ? tr("Piszkozat elmentve", "Draft saved")
          : isTg
          ? tr("Üzenet elküldve Telegramra!", "Message sent to Telegram!")
          : tr("Üzenet rögzítve / elküldve", "Message dispatched")
      );
      await loadMessages(selectedChannelId, true);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setComposeErr(msg);
      onShowToast?.(msg);
    } finally {
      setSendingMsg(false);
    }
  };

  const filteredMessages = useMemo(() => {
    if (!selectedChannel || selectedChannel.provider !== "telegram" || chatFilterId === "all") {
      return messages;
    }
    return messages.filter((m) => {
      const meta = parseConfigJson(m.metadata_json);
      return getStr(meta, "chat_id") === chatFilterId;
    });
  }, [messages, selectedChannel, chatFilterId]);

  const discoveredInDraft = getDiscoveredChats(cfgMap);

  const renderSecretInput = (
    label: string,
    placeholder: string,
    required = false
  ) => (
    <label className="modal-field" style={{ margin: 0 }}>
      <span style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
        <span>
          <KeyRound size={12} /> {label}
        </span>
        {editingId && (
          <span className={`pill-badge ${editingHasSecret ? "ok" : "danger"}`}>
            {editingHasSecret
              ? tr("Kulcs tárolva", "Secret Stored")
              : tr("Nincs kulcs mentve", "No Secret Saved")}
          </span>
        )}
      </span>
      <div style={{ display: "flex", gap: 6 }}>
        <input
          type={showSecret ? "text" : "password"}
          className="path-input"
          value={draft?.secret_value ?? ""}
          required={required && !editingHasSecret}
          onChange={(e) => setDraft((prev) => (prev ? { ...prev, secret_value: e.target.value } : prev))}
          placeholder={
            editingId && editingHasSecret
              ? tr("Hagyd üresen a meglévő megtartásához", "Leave blank to keep stored secret")
              : placeholder
          }
        />
        <button
          type="button"
          className="btn-xs"
          onClick={() => setShowSecret((s) => !s)}
          aria-label={tr("Mutat/Rejt", "Toggle visibility")}
        >
          {showSecret ? <EyeOff size={14} /> : <Eye size={14} />}
        </button>
      </div>
    </label>
  );

  const renderHttpAuthDetails = (authMode: string) => {
    if (
      authMode === "none" ||
      authMode === "" ||
      authMode === "ntfy_none" ||
      authMode === "smtp_none" ||
      authMode === "sip_none" ||
      authMode === "skillpass_mobile"
    ) {
      return null;
    }
    return (
      <>
        {(authMode === "api_key_header") && (
          <label className="modal-field" style={{ margin: 0 }}>
            <span>{tr("API Kulcs Fejléc neve", "API Key Header Name")}</span>
            <input
              className="path-input"
              value={getStr(cfgMap, "api_key_header", "X-API-Key")}
              onChange={(e) => patchCfg({ api_key_header: e.target.value })}
              placeholder={"X-API-Key"}
            />
          </label>
        )}
        {(authMode === "hmac_sha256") && (
          <label className="modal-field" style={{ margin: 0 }}>
            <span>{tr("HMAC Aláírás Fejléc neve", "HMAC Signature Header Name")}</span>
            <input
              className="path-input"
              value={getStr(cfgMap, "hmac_header", "X-Signature-256")}
              onChange={(e) => patchCfg({ hmac_header: e.target.value })}
              placeholder={"X-Signature-256"}
            />
          </label>
        )}
        {(authMode === "basic" || authMode === "ntfy_basic") && (
          <label className="modal-field" style={{ margin: 0 }}>
            <span>{tr("Felhasználónév (Basic Auth)", "Username (Basic Auth)")}</span>
            <input
              className="path-input"
              value={getStr(cfgMap, "auth_username")}
              onChange={(e) => patchCfg({ auth_username: e.target.value })}
              placeholder={"service-account"}
            />
          </label>
        )}
        {authMode === "oauth2" && (
          <div className="mp-modal-2col">
            <label className="modal-field" style={{ margin: 0 }}>
              <span>{tr("OAuth2 Token URL", "OAuth2 Token URL")}</span>
              <input
                className="path-input"
                value={getStr(cfgMap, "oauth_token_url")}
                onChange={(e) => patchCfg({ oauth_token_url: e.target.value })}
                placeholder="https://auth.example.com/oauth/token"
              />
            </label>
            <label className="modal-field" style={{ margin: 0 }}>
              <span>{tr("Client ID & Scope (opcionális)", "Client ID & Scope (optional)")}</span>
              <div style={{ display: "flex", gap: 6 }}>
                <input
                  className="path-input"
                  value={getStr(cfgMap, "oauth_client_id")}
                  onChange={(e) => patchCfg({ oauth_client_id: e.target.value })}
                  placeholder={"client_id"}
                />
                <input
                  className="path-input"
                  value={getStr(cfgMap, "oauth_scope")}
                  onChange={(e) => patchCfg({ oauth_scope: e.target.value })}
                  placeholder={"mcp:tools"}
                />
              </div>
            </label>
          </div>
        )}
        {authMode === "custom_headers" && (
          <label className="modal-field" style={{ margin: 0 }}>
            <span>{tr("Egyedi HTTP Fejlécek (JSON, {{SECRET}} behelyettesítéssel)", "Custom HTTP Headers (JSON, supports {{SECRET}})")}</span>
            <input
              className="path-input"
              value={getStr(cfgMap, "custom_headers_json", '{"X-Auth-Token":"{{SECRET}}"}')}
              onChange={(e) => patchCfg({ custom_headers_json: e.target.value })}
              placeholder={'{"Authorization":"Token {{SECRET}}"}'}
            />
          </label>
        )}
        {renderSecretInput(
          authMode === "oauth2"
            ? tr("OAuth2 Client Secret", "OAuth2 Client Secret")
            : authMode === "basic" || authMode === "ntfy_basic"
            ? tr("Jelszó (Basic Auth)", "Password (Basic Auth)")
            : authMode === "hmac_sha256"
            ? tr("Webhook Aláíró Kulcs (HMAC Secret)", "Webhook Signing Secret (HMAC)")
            : authMode === "api_key_header"
            ? tr("API Kulcs értéke", "API Key Value")
            : authMode === "custom_headers"
            ? tr("{{SECRET}} Titok (opcionális, ha a JSON hivatkozik rá)", "{{SECRET}} Value (optional if referenced in JSON)")
            : tr("Bearer Token / Kulcs", "Bearer Token / Key"),
          "••••••••"
        )}
      </>
    );
  };

  return (
    <div className={`vault-view mp-view ${isMobile ? "is-mobile" : ""}`}>
      {/* NotesPass-grade Header */}
      <div className="vault-header mp-header-notes-style">
        <div className="vault-title">
          <AppIconBadge appId="connectpass" size="lg" />
          <div style={{ minWidth: 0 }}>
            <h2>{"ConnectPass"}</h2>
            <p className="muted-sm">
              {tr(
                "Kommunikációs csatornák, Telegram Bot, MCP szerverek, API-k & Webhookok · Vault titkosítás",
                "Channels, Telegram Bot, MCP servers, APIs & Webhooks · Vault encrypted"
              )}
            </p>
          </div>
        </div>
        <div className="vault-actions">
          {onOpenAutoPass && (
            <button type="button" className="btn-sm" onClick={onOpenAutoPass}>
              <Workflow size={13} />
              <span>{tr("AutoPass Botok", "AutoPass Bots")}</span>
            </button>
          )}
          <button type="button" className="btn-sm primary" onClick={() => openNewProvider("telegram")}>
            <Plus size={13} />
            <span>{tr("Új csatorna / MCP", "Add Connector")}</span>
          </button>
          <button
            type="button"
            className="btn-sm"
            onClick={() => void loadChannels()}
            aria-label={tr("Frissítés", "Refresh")}
          >
            <RefreshCw size={13} />
          </button>
        </div>
      </div>

      {errMsg && <div className="viewer-warn">{errMsg}</div>}

      {/* Prominent Pill Tabs */}
      <div className="sp-pill-tabs" role="tablist">
        {(
          [
            ["channels", trf("Csatornák & MCP ({0})", "Channels & MCP ({0})", [channels.length])],
            ["inbox", tr("Üzenetek & Piszkozatok", "Inbox & Drafts")],
            ["permissions", tr("RolePass jogosultságok", "RolePass Permissions")],
          ] as [ConnectTab, string][]
        ).map(([id, lbl]) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={tab === id}
            className={`sp-pill-tab ${tab === id ? "active" : ""}`}
            onClick={() => setTab(id)}
          >
            {lbl}
          </button>
        ))}
      </div>

      <div className="vault-body">
        {loading && channels.length === 0 ? (
          <div className="vault-list">
            <div className="sp-skeleton" style={{ height: 100 }} />
            <div className="sp-skeleton" style={{ height: 140 }} />
          </div>
        ) : tab === "channels" ? (
          <div className="vault-list">
            {/* Quick Provider Catalog */}
            <div className="sp-surface-card">
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                <strong>{tr("Támogatott csatorna, MCP, API & Webhook sablonok", "Supported Connectors, MCP & Webhooks")}</strong>
                <div className="mp-filter-pills">
                  <button
                    type="button"
                    className={`mp-chip ${viewMode === "grid" ? "active" : ""}`}
                    onClick={() => setViewMode("grid")}
                  >
                    <LayoutGrid size={12} />
                  </button>
                  <button
                    type="button"
                    className={`mp-chip ${viewMode === "list" ? "active" : ""}`}
                    onClick={() => setViewMode("list")}
                  >
                    <List size={12} />
                  </button>
                </div>
              </div>
              <div className="mp-software-grid">
                {PROVIDERS.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    className="mp-sw-card"
                    style={{ textAlign: "left", cursor: "pointer" }}
                    onClick={() => openNewProvider(p.id)}
                  >
                    <div className="mp-sw-top">
                      <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                        {providerIcon(p.id, p.color)}
                        <strong>{tr(p.labelHu, p.labelEn)}</strong>
                      </div>
                      <Plus size={13} className="muted-ico" />
                    </div>
                    <span className="muted-sm">{tr(p.hu, p.en)}</span>
                  </button>
                ))}
              </div>
            </div>

            {/* Active Configured Channels */}
            {channels.length === 0 ? (
              <div className="sp-surface-card muted-sm">
                {tr(
                  "Még nincs bekötött csatorna. Kattints fent egy szolgáltatásra a Vault-védett csatlakoztatáshoz.",
                  "No configured channels yet. Pick a connector above to link credentials inside PQ Vault."
                )}
              </div>
            ) : viewMode === "list" ? (
              <div className="mp-sw-list">
                {channels.map((ch) => {
                  const pMeta = PROVIDERS.find((p) => p.id === ch.provider);
                  const cMap = parseConfigJson(ch.config_json);
                  const tgUser = getStr(cMap, "bot_username");
                  const tgChats = getDiscoveredChats(cMap);
                  const statusClass =
                    ch.status === "connected" ? "ok" : ch.status === "error" ? "danger" : "primary";
                  return (
                    <div key={ch.id} className="mp-sw-row">
                      <div style={{ display: "flex", alignItems: "center", gap: 10, minWidth: 0, flex: 1 }}>
                        {providerIcon(ch.provider, pMeta?.color || "#2563EB")}
                        <div style={{ minWidth: 0 }}>
                          <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                            <strong>{ch.name}</strong>
                            {tgUser && <span className="pill-badge muted">{tgUser}</span>}
                            <span className="pill-badge muted">{authModeBadge(ch.auth_mode, tr)}</span>
                            <span className={`pill-badge ${statusClass}`}>{ch.status}</span>
                            {ch.provider === "telegram" && tgChats.length > 0 && (
                              <span className="pill-badge primary">
                                {trf("{0} chat", "{0} chat(s)", [tgChats.length])}
                              </span>
                            )}
                            {ch.provider === "mcp" && getStrArray(cMap, "mcp_tools").length > 0 && (
                              <span className="pill-badge primary">
                                {trf("{0} MCP eszköz", "{0} MCP tool(s)", [getStrArray(cMap, "mcp_tools").length])}
                              </span>
                            )}
                            <span className="pill-badge muted">
                              {ch.sync_scope === "skillpass_space"
                                ? tr("SkillPass.space mentés", "SkillPass Cloud Sync")
                                : tr("Csak lokális (Vault)", "Local Only (Vault)")}
                            </span>
                          </div>
                          <div className="muted-sm">
                            {ch.endpoint_url || tgUser || ch.provider}
                          </div>
                        </div>
                      </div>
                      <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                        <button
                          type="button"
                          className="btn-xs"
                          disabled={busyChannelId === ch.id}
                          onClick={() => void handleTestChannel(ch.id)}
                        >
                          {busyChannelId === ch.id ? <Loader2 size={12} className="spin" /> : <CheckCircle2 size={12} />}{" "}
                          <span>{tr("Teszt", "Test")}</span>
                        </button>
                        {(ch.provider === "telegram" ||
                          (ch.provider === "slack" && ch.auth_mode === "bot_token") ||
                          (ch.provider === "teams" && ch.auth_mode === "graph_oauth")) && (
                          <button
                            type="button"
                            className="btn-xs"
                            disabled={busyChannelId === ch.id}
                            onClick={() => void handleSyncChannel(ch.id)}
                          >
                            <RefreshCw size={12} /> <span>{tr("Szinkron", "Sync")}</span>
                          </button>
                        )}
                        <button
                          type="button"
                          className="btn-xs"
                          onClick={() => {
                            setSelectedChannelId(ch.id);
                            setTab("inbox");
                          }}
                        >
                          <Inbox size={12} /> <span>{tr("Olvasás", "Open")}</span>
                        </button>
                        <button type="button" className="btn-xs" onClick={() => openEditChannel(ch)}>
                          <Edit3 size={12} />
                        </button>
                        <button
                          type="button"
                          className="btn-xs"
                          onClick={async () => {
                            await api.deleteConnectChannel(ch.id);
                            await loadChannels();
                          }}
                        >
                          <Trash2 size={12} />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : (
              <div className="mp-fleet-grid">
                {channels.map((ch) => {
                  const pMeta = PROVIDERS.find((p) => p.id === ch.provider);
                  const cMap = parseConfigJson(ch.config_json);
                  const tgUser = getStr(cMap, "bot_username");
                  const tgChats = getDiscoveredChats(cMap);
                  const tgPoll = getBool(cMap, "poll_enabled", true);
                  const statusClass =
                    ch.status === "connected" ? "ok" : ch.status === "error" ? "danger" : "primary";
                  return (
                    <div
                      key={ch.id}
                      className="sp-surface-card"
                      style={{ borderLeft: `4px solid ${pMeta?.color || "#2563EB"}` }}
                    >
                      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                        <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
                          {providerIcon(ch.provider, pMeta?.color || "#2563EB")}
                          <div style={{ minWidth: 0 }}>
                            <strong style={{ display: "block", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                              {ch.name}
                            </strong>
                            {tgUser && <span className="muted-sm">{tgUser}</span>}
                          </div>
                        </div>
                        <span className={`pill-badge ${statusClass}`}>{ch.status}</span>
                      </div>
                      <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                        <span className="pill-badge muted">{authModeBadge(ch.auth_mode, tr)}</span>
                        <span className="pill-badge muted">
                          <HardDrive size={11} />{" "}
                          {ch.sync_scope === "skillpass_space"
                            ? tr("SkillPass.space mentés", "Cloud Synced")
                            : tr("Csak lokális", "Local Only")}
                        </span>
                        {ch.has_secret && (
                          <span className="pill-badge ok">
                            <KeyRound size={11} />{" "}
                            {getStr(cMap, "secret_storage") === "device_sealed"
                              ? tr("Eszközkulcs (titkosítva)", "Device-Sealed")
                              : tr("Vault titkosítva", "Vault Encrypted")}
                          </span>
                        )}
                        {ch.provider === "telegram" && (
                          <>
                            <span className="pill-badge primary">
                              {trf("{0} chat", "{0} chat(s)", [tgChats.length])}
                            </span>
                            {tgPoll && (
                              <span className="pill-badge ok">
                                {tr("Élő figyelés", "Live Polling")}
                              </span>
                            )}
                          </>
                        )}
                        {ch.provider === "mcp" && getStrArray(cMap, "mcp_tools").length > 0 && (
                          <span className="pill-badge primary">
                            {trf("{0} MCP eszköz", "{0} MCP tool(s)", [getStrArray(cMap, "mcp_tools").length])}
                          </span>
                        )}
                      </div>
                      {ch.provider === "telegram" && !ch.has_secret && (
                        <div className="muted-sm" style={{ color: "#D97706" }}>
                          {tr(
                            "Hiányzik a Bot Token — kattints a ceruza ikonra a beállításhoz.",
                            "Bot Token missing — click Edit to add your @BotFather token."
                          )}
                        </div>
                      )}
                      <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginTop: "auto" }}>
                        <button
                          type="button"
                          className="btn-xs primary"
                          onClick={() => {
                            setSelectedChannelId(ch.id);
                            setTab("inbox");
                          }}
                        >
                          <Inbox size={12} /> <span>{tr("Üzenetek / Válasz", "Inbox & Reply")}</span>
                        </button>
                        <button
                          type="button"
                          className="btn-xs"
                          disabled={busyChannelId === ch.id}
                          onClick={() => void handleTestChannel(ch.id)}
                        >
                          {busyChannelId === ch.id ? <Loader2 size={12} className="spin" /> : <CheckCircle2 size={12} />}{" "}
                          <span>{tr("Teszt", "Test")}</span>
                        </button>
                        {(ch.provider === "telegram" ||
                          (ch.provider === "slack" && ch.auth_mode === "bot_token") ||
                          (ch.provider === "teams" && ch.auth_mode === "graph_oauth")) && (
                          <button
                            type="button"
                            className="btn-xs"
                            disabled={busyChannelId === ch.id}
                            onClick={() => void handleSyncChannel(ch.id)}
                          >
                            <RefreshCw size={12} /> <span>{tr("Szinkron", "Sync")}</span>
                          </button>
                        )}
                        {ch.provider === "telegram" && onOpenAutoPass && (
                          <button
                            type="button"
                            className="btn-xs"
                            onClick={onOpenAutoPass}
                            title={tr("Telegram Bot automatizmus készítése", "Create Telegram Bot automation")}
                          >
                            <Bot size={12} /> <span>{"AutoPass"}</span>
                          </button>
                        )}
                        <button type="button" className="btn-xs" onClick={() => openEditChannel(ch)}>
                          <Edit3 size={12} />
                        </button>
                        <button
                          type="button"
                          className="btn-xs"
                          onClick={async () => {
                            await api.deleteConnectChannel(ch.id);
                            await loadChannels();
                          }}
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
        ) : tab === "inbox" ? (
          <div className="vault-list">
            <div className="sp-surface-card" style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap" }}>
              <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                <select
                  className="path-input"
                  style={{ width: "auto", minWidth: 185 }}
                  value={selectedChannelId}
                  onChange={(e) => {
                    setSelectedChannelId(e.target.value);
                    setComposeErr(null);
                  }}
                >
                  <option value="">{tr("— Válassz csatornát —", "— Select channel —")}</option>
                  {channels.map((ch) => (
                    <option key={ch.id} value={ch.id}>
                      {`${ch.name} (${ch.provider})`}
                    </option>
                  ))}
                </select>
                {selectedChannel?.provider === "telegram" && (
                  <select
                    className="path-input"
                    style={{ width: "auto", minWidth: 185 }}
                    value={chatFilterId}
                    onChange={(e) => {
                      const val = e.target.value;
                      setChatFilterId(val);
                      if (val !== "all") setTargetChatId(val);
                    }}
                  >
                    <option value="all">{tr("Minden Telegram chat", "All Telegram chats")}</option>
                    {selectedDiscoveredChats.map((dc) => (
                      <option key={dc.chat_id} value={dc.chat_id}>
                        {`${dc.title} (${dc.chat_type} · ${dc.chat_id})`}
                      </option>
                    ))}
                  </select>
                )}
                <select
                  className="path-input"
                  style={{ width: "auto", minWidth: 170 }}
                  value={actorRoleId}
                  onChange={(e) => setActorRoleId(e.target.value)}
                >
                  <option value="">{tr("Szerepkör: Teljes (Admin)", "Actor Role: Unrestricted")}</option>
                  {roles.map((r) => (
                    <option key={r.id} value={r.id}>
                      {trf("Szerepkör teszt: {0}", "Act as Role: {0}", [r.name])}
                    </option>
                  ))}
                </select>
              </div>
              <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                {(selectedChannel?.provider === "telegram" ||
                  (selectedChannel?.provider === "slack" && selectedChannel?.auth_mode === "bot_token") ||
                  (selectedChannel?.provider === "teams" && selectedChannel?.auth_mode === "graph_oauth")) && (
                  <button
                    type="button"
                    className="btn-sm primary"
                    disabled={syncingInbox}
                    onClick={() => selectedChannel && void handleSyncChannel(selectedChannel.id)}
                  >
                    {syncingInbox ? <Loader2 size={13} className="spin" /> : <RefreshCw size={13} />}
                    <span>
                      {selectedChannel.provider === "telegram"
                        ? tr("Telegram szinkronizálás", "Sync Telegram")
                        : selectedChannel.provider === "teams"
                        ? tr("Teams szinkronizálás", "Sync Teams")
                        : tr("Slack szinkronizálás", "Sync Slack")}
                    </span>
                  </button>
                )}
                <button
                  type="button"
                  className="btn-xs"
                  onClick={() => selectedChannelId && void loadMessages(selectedChannelId)}
                >
                  <RefreshCw size={12} />
                </button>
              </div>
            </div>

            {selectedChannel?.provider === "telegram" && (
              <div className="sp-surface-card" style={{ gap: 6, padding: "10px 14px", background: "rgba(0,136,204,0.06)", borderColor: "rgba(0,136,204,0.22)" }}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                    <MessageCircle size={15} color="#0088CC" />
                    <strong>
                      {getStr(selectedCfg, "bot_username") || selectedChannel.name}
                    </strong>
                    <span className="muted-sm">
                      {selectedDiscoveredChats.length > 0
                        ? trf("{0} felderített chat/csoport", "{0} discovered chat(s)", [selectedDiscoveredChats.length])
                        : tr("Nincs még felderített chat", "No chats discovered yet")}
                    </span>
                  </div>
                  {onOpenAutoPass && (
                    <button type="button" className="btn-xs" onClick={onOpenAutoPass}>
                      <Bot size={12} /> <span>{tr("AutoPass bot szabály hozzáadása", "Create AutoPass Bot Rule")}</span>
                    </button>
                  )}
                </div>
                <div className="muted-sm">
                  {tr(
                    "Telegram Bot API tudnivaló: a bot csak azokat az üzeneteket látja, amiket a bekötés után kapott (/start, privát üzenet vagy csoportos üzenet). Ezeket a SkillPass véglegesen megőrzi a helyi előzményekben.",
                    "Telegram Bot API note: bots receive messages sent after linking (/start, DMs, or group messages). SkillPass archives all synced messages permanently in local history."
                  )}
                </div>
              </div>
            )}

            {selectedChannel && (
              <div className="sp-surface-card">
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                  <strong>{tr("Új üzenet / piszkozat írása", "Compose Message / Draft")}</strong>
                  {replyToId && (
                    <span className="pill-badge primary">
                      {trf("Válasz erre: {0}", "Replying to: {0}", [replyToId])}{" "}
                      <button type="button" className="btn-inline" onClick={() => setReplyToId("")}>
                        ×
                      </button>
                    </span>
                  )}
                </div>

                {selectedChannel.provider === "telegram" && (
                  <div className="mp-modal-2col">
                    <label className="modal-field" style={{ margin: 0 }}>
                      <span>{tr("Cél Telegram Chat / Csoport", "Target Telegram Chat / Group")}</span>
                      <select
                        className="path-input"
                        value={targetChatId}
                        onChange={(e) => setTargetChatId(e.target.value)}
                      >
                        <option value="">{tr("— Válassz vagy írj be Chat ID-t —", "— Pick or enter Chat ID —")}</option>
                        {selectedDiscoveredChats.map((dc) => (
                          <option key={dc.chat_id} value={dc.chat_id}>
                            {`${dc.title} (${dc.chat_type} · ${dc.chat_id})`}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="modal-field" style={{ margin: 0 }}>
                      <span>{tr("Vagy kézi Chat ID / @csatorna", "Or manual Chat ID / @channel")}</span>
                      <input
                        className="path-input"
                        value={targetChatId}
                        onChange={(e) => setTargetChatId(e.target.value)}
                        placeholder={tr("pl. 8994506984 vagy -100...", "e.g. 8994506984 or -100...")}
                      />
                    </label>
                  </div>
                )}

                <input
                  className="path-input"
                  value={composeSubject}
                  onChange={(e) => setComposeSubject(e.target.value)}
                  placeholder={tr("Tárgy (opcionális)", "Subject (optional)")}
                />
                <textarea
                  className="path-input"
                  rows={2}
                  value={composeBody}
                  onChange={(e) => setComposeBody(e.target.value)}
                  placeholder={tr("Írj üzenetet vagy AI agent piszkozatot…", "Write a reply or agent draft…")}
                />
                {composeErr && (
                  <div className="viewer-warn" style={{ display: "flex", alignItems: "center", gap: 6 }}>
                    <AlertTriangle size={14} />
                    <span>{composeErr}</span>
                  </div>
                )}
                <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                  <button
                    type="button"
                    className="btn-sm primary"
                    disabled={sendingMsg}
                    onClick={() => void handleCompose("sent")}
                  >
                    {sendingMsg ? <Loader2 size={13} className="spin" /> : <Send size={13} />}
                    <span>{selectedChannel.provider === "telegram" ? tr("Küldés Telegramra", "Send to Telegram") : tr("Küldés", "Send")}</span>
                  </button>
                  <button
                    type="button"
                    className="btn-sm"
                    disabled={sendingMsg}
                    onClick={() => void handleCompose("draft")}
                  >
                    <Save size={13} /> <span>{tr("Mentés piszkozatként", "Save Draft")}</span>
                  </button>
                </div>
              </div>
            )}

            {loadingMsgs ? (
              <div className="sp-skeleton" style={{ height: 120 }} />
            ) : filteredMessages.length === 0 ? (
              <div className="sp-surface-card muted-sm">
                {selectedChannel?.provider === "telegram"
                  ? tr(
                      "Még nincs szinkronizált üzenet. Küldj egy /start üzenetet a botnak Telegramon, majd kattints a „Telegram szinkronizálás” gombra!",
                      "No synced messages yet. Send /start to your bot on Telegram, then click 'Sync Telegram'!"
                    )
                  : tr("Nincs még üzenet ezen a csatornán.", "No messages in this channel yet.")}
              </div>
            ) : (
              filteredMessages.map((m) => {
                const meta = parseConfigJson(m.metadata_json);
                const msgChatId = getStr(meta, "chat_id");
                const tgMsgId = meta["telegram_message_id"];
                const isInbound = m.direction === "inbound";
                const statusBadgeClass =
                  m.status === "failed" || m.status === "draft"
                    ? "danger"
                    : m.status === "received"
                    ? "primary"
                    : "ok";
                return (
                  <div
                    key={m.id}
                    className="sp-surface-card"
                    style={{
                      gap: 6,
                      borderLeft: isInbound
                        ? "3px solid #0088CC"
                        : m.status === "failed"
                        ? "3px solid #DC2626"
                        : undefined,
                    }}
                  >
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                      <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                        {m.sender_kind === "agent" ? (
                          <Bot size={14} />
                        ) : m.direction === "system_alert" ? (
                          <Bell size={14} color="#DC2626" />
                        ) : (
                          <MessageSquare size={14} />
                        )}
                        <strong>{m.sender_label || m.sender_kind}</strong>
                        <span className={`pill-badge ${statusBadgeClass}`}>{m.status}</span>
                        {isInbound && (
                          <span className="pill-badge muted">{tr("Bejövő", "Inbound")}</span>
                        )}
                        {m.subject && <strong>· {m.subject}</strong>}
                        {msgChatId && <span className="muted-sm">{`chat:${msgChatId}`}</span>}
                        {typeof tgMsgId === "number" && tgMsgId > 0 && (
                          <span className="muted-sm">{`#${tgMsgId}`}</span>
                        )}
                      </div>
                      <div style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
                        <span className="muted-sm">{new Date(m.created_at_ms).toLocaleString(bcp47)}</span>
                        {m.status === "draft" && (
                          <button
                            type="button"
                            className="btn-xs primary"
                            onClick={async () => {
                              try {
                                await api.updateConnectMessage(m.id, {
                                  status: "sent",
                                  metadata_json:
                                    selectedChannel?.provider === "telegram" && targetChatId && !msgChatId
                                      ? JSON.stringify({ ...meta, chat_id: targetChatId })
                                      : undefined,
                                  actor_role_id: actorRoleId || undefined,
                                });
                                onShowToast?.(tr("Piszkozat jóváhagyva és elküldve.", "Draft approved & sent."));
                                await loadMessages(selectedChannelId, true);
                              } catch (err) {
                                onShowToast?.(err instanceof Error ? err.message : String(err));
                              }
                            }}
                            title={tr("Jóváhagyás & Küldés", "Approve & Send")}
                          >
                            <Send size={12} /> <span>{tr("Jóváhagyás & Küldés", "Approve & Send")}</span>
                          </button>
                        )}
                        <button
                          type="button"
                          className="btn-xs"
                          onClick={() => {
                            setReplyToId(m.id);
                            if (msgChatId) setTargetChatId(msgChatId);
                          }}
                          title={tr("Válasz", "Reply")}
                        >
                          <Reply size={12} />
                        </button>
                        <button
                          type="button"
                          className="btn-xs"
                          onClick={() => setEditingMsg(m)}
                          title={tr("Szerkesztés", "Edit")}
                        >
                          <Edit3 size={12} />
                        </button>
                        <button
                          type="button"
                          className="btn-xs"
                          onClick={async () => {
                            try {
                              await api.deleteConnectMessage(m.id, actorRoleId || undefined);
                              await loadMessages(selectedChannelId, true);
                            } catch (err) {
                              onShowToast?.(err instanceof Error ? err.message : String(err));
                            }
                          }}
                          title={tr("Törlés", "Delete")}
                        >
                          <Trash2 size={12} />
                        </button>
                      </div>
                    </div>
                    <div style={{ fontSize: 13.5, whiteSpace: "pre-wrap" }}>{m.body}</div>
                  </div>
                );
              })
            )}
          </div>
        ) : (
          <div className="vault-list">
            <div className="sp-surface-card" style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap" }}>
              <div>
                <strong>{tr("RolePass <-> ConnectPass Csatorna Jogosultságok", "RolePass <-> ConnectPass Channel Permissions")}</strong>
                <div className="muted-sm">
                  {tr(
                    "Emberek és AI agentek szerepkörönként olvashatnak, készíthetnek piszkozatot, válaszolhatnak, szerkeszthetnek vagy törölhetnek.",
                    "Control Read, Draft, Reply, Edit, and Delete rights per role across channels & agents."
                  )}
                </div>
              </div>
              {onOpenRolePass && (
                <button type="button" className="btn-sm primary" onClick={onOpenRolePass}>
                  <ShieldCheck size={13} /> <span>{tr("RolePass megnyitása", "Open RolePass")}</span>
                </button>
              )}
            </div>
            {channels.map((ch) => (
              <div key={ch.id} className="sp-surface-card" style={{ gap: 6 }}>
                <strong>{ch.name}</strong>
                <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                  {(
                    [
                      ["read", tr("Olvas", "Read")],
                      ["draft", tr("Piszkozat", "Draft")],
                      ["reply", tr("Válaszol", "Reply")],
                      ["edit", tr("Szerkeszt", "Edit")],
                      ["delete", tr("Töröl", "Delete")],
                    ] as Array<[keyof RoleChannelPermsDto, string]>
                  ).map(([k, lbl]) => (
                    <span
                      key={k}
                      className={`pill-badge ${ch.default_role_perms[k] ? "ok" : "muted"}`}
                    >
                      {`${lbl}: ${ch.default_role_perms[k] ? tr("Igen", "Yes") : tr("Nem", "No")}`}
                    </span>
                  ))}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Add/Edit Channel Modal with Provider-Specific Forms */}
      {draft && (
        <div className="modal-backdrop" onClick={() => setDraft(null)}>
          <div
            className="modal-box"
            style={{ maxWidth: "min(620px, calc(100vw - 24px))", maxHeight: "90vh", overflowY: "auto" }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="modal-head">
              <h3>
                <Plug size={16} style={{ verticalAlign: "middle" }} />{" "}
                {editingId
                  ? tr("Csatorna / MCP szerkesztése", "Edit Connector")
                  : tr("Új csatorna / MCP / Webhook bekötése", "Add Connector / MCP / Webhook")}
              </h3>
              <button type="button" className="icon-btn" onClick={() => setDraft(null)}>
                <X size={16} />
              </button>
            </div>
            <form className="task-modal-form" onSubmit={handleSaveChannel}>
              <div className="mp-modal-2col">
                <label className="modal-field">
                  <span>{tr("Csatorna megjelenő neve", "Channel Display Name")}</span>
                  <input
                    className="path-input"
                    value={draft.name}
                    onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                    required
                  />
                </label>
                <label className="modal-field">
                  <span>{tr("Szolgáltató", "Provider")}</span>
                  <select
                    className="path-input"
                    value={draft.provider}
                    onChange={(e) => {
                      const nextP = e.target.value;
                      const pMeta = PROVIDERS.find((x) => x.id === nextP);
                      setProbeMsg(null);
                      setDraft({
                        ...draft,
                        provider: nextP,
                        auth_mode: pMeta?.authDefault ?? draft.auth_mode,
                        name:
                          !editingId && PROVIDERS.some((x) => tr(x.labelHu, x.labelEn) === draft.name || x.labelHu === draft.name || x.labelEn === draft.name)
                            ? pMeta ? tr(pMeta.labelHu, pMeta.labelEn) : draft.name
                            : draft.name,
                      });
                    }}
                  >
                    {PROVIDERS.map((p) => (
                      <option key={p.id} value={p.id}>
                        {tr(p.labelHu, p.labelEn)}
                      </option>
                    ))}
                  </select>
                </label>
              </div>

              {/* Provider-Specific Configuration Form */}
              {draft.provider === "telegram" ? (
                <div className="sp-surface-card" style={{ gap: 10, padding: 12, background: "rgba(0,136,204,0.05)", borderColor: "rgba(0,136,204,0.22)" }}>
                  <div className="mp-modal-2col">
                    <label className="modal-field" style={{ margin: 0 }}>
                      <span>{tr("Bot neve (Bot Name)", "Bot Name")}</span>
                      <input
                        className="path-input"
                        value={getStr(cfgMap, "bot_name")}
                        onChange={(e) => patchCfg({ bot_name: e.target.value })}
                        placeholder="AIBootcamp.hu"
                      />
                    </label>
                    <label className="modal-field" style={{ margin: 0 }}>
                      <span>{tr("Bot felhasználónév (@username)", "Bot Username (@username)")}</span>
                      <input
                        className="path-input"
                        value={getStr(cfgMap, "bot_username")}
                        onChange={(e) => patchCfg({ bot_username: e.target.value })}
                        placeholder={"@AIBootcampHuBot"}
                      />
                    </label>
                  </div>

                  <label className="modal-field" style={{ margin: 0 }}>
                    <span style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                      <span>
                        <KeyRound size={12} /> {tr("Bot Token / Secret (@BotFather)", "Bot Token / Secret (@BotFather)")}
                      </span>
                      {editingId && (
                        <span className={`pill-badge ${editingHasSecret ? "ok" : "danger"}`}>
                          {editingHasSecret
                            ? tr("Token tárolva", "Token Stored")
                            : tr("Hiányzik a token", "Token Missing")}
                        </span>
                      )}
                    </span>
                    <div style={{ display: "flex", gap: 6 }}>
                      <input
                        type={showSecret ? "text" : "password"}
                        className="path-input"
                        value={draft.secret_value ?? ""}
                        onChange={(e) => setDraft({ ...draft, secret_value: e.target.value })}
                        placeholder={
                          editingId && editingHasSecret
                            ? tr("Hagyd üresen a meglévő token megtartásához", "Leave blank to keep stored Bot Token")
                            : "123456789:ABCdefGHIjklMNOpqrsTUVwxyz"
                        }
                      />
                      <button
                        type="button"
                        className="btn-xs"
                        onClick={() => setShowSecret((s) => !s)}
                        aria-label={tr("Mutat/Rejt", "Toggle visibility")}
                      >
                        {showSecret ? <EyeOff size={14} /> : <Eye size={14} />}
                      </button>
                    </div>
                  </label>

                  <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                    <button
                      type="button"
                      className="btn-sm primary"
                      disabled={probingTg}
                      onClick={() => void handleProbeTelegram()}
                    >
                      {probingTg ? <Loader2 size={13} className="spin" /> : <CheckCircle2 size={13} />}
                      <span>{tr("Bot ellenőrzése & Chatek felderítése", "Verify Bot & Discover Chats")}</span>
                    </button>
                    <span className="muted-sm">
                      {tr(
                        "1. @BotFather /newbot → 2. Küldj /start-ot a botodnak → 3. Kattints az ellenőrzésre",
                        "1. @BotFather /newbot → 2. Send /start to your bot → 3. Click Verify"
                      )}
                    </span>
                  </div>

                  {probeMsg && (
                    <div
                      className={probeMsg.ok ? "sp-surface-card" : "viewer-warn"}
                      style={probeMsg.ok ? { padding: "8px 10px", background: "rgba(22,163,74,0.1)", borderColor: "rgba(22,163,74,0.3)", fontSize: 12.5 } : undefined}
                    >
                      {probeMsg.text}
                    </div>
                  )}

                  <div className="mp-modal-2col">
                    <label className="modal-field" style={{ margin: 0 }}>
                      <span>{tr("Alapértelmezett Chat / Csoport ID", "Default Chat / Group ID")}</span>
                      {discoveredInDraft.length > 0 && (
                        <select
                          className="path-input"
                          style={{ marginBottom: 4 }}
                          value={getStr(cfgMap, "default_chat_id")}
                          onChange={(e) => patchCfg({ default_chat_id: e.target.value })}
                        >
                          <option value="">{tr("— Válassz a felderítettekből —", "— Pick discovered chat —")}</option>
                          {discoveredInDraft.map((dc) => (
                            <option key={dc.chat_id} value={dc.chat_id}>
                              {`${dc.title} (${dc.chat_type} · ${dc.chat_id})`}
                            </option>
                          ))}
                        </select>
                      )}
                      <input
                        className="path-input"
                        value={getStr(cfgMap, "default_chat_id")}
                        onChange={(e) => patchCfg({ default_chat_id: e.target.value })}
                        placeholder={tr("pl. 8994506984 vagy -100123456789", "e.g. 8994506984 or -100123456789")}
                      />
                    </label>

                    <label className="modal-field" style={{ margin: 0 }}>
                      <span>{tr("Üzenet formázás (Parse Mode)", "Message Parse Mode")}</span>
                      <select
                        className="path-input"
                        value={getStr(cfgMap, "parse_mode", "HTML")}
                        onChange={(e) => patchCfg({ parse_mode: e.target.value })}
                      >
                        <option value="HTML">HTML</option>
                        <option value="Markdown">Markdown</option>
                        <option value="Plain">{tr("Egyszerű szöveg", "Plain text")}</option>
                      </select>
                    </label>
                  </div>

                  <label className="mp-check-item">
                    <input
                      type="checkbox"
                      checked={getBool(cfgMap, "poll_enabled", true)}
                      onChange={(e) => patchCfg({ poll_enabled: e.target.checked })}
                    />
                    <span>{tr("Élő bejövő üzenetek & AutoPass bot figyelés (5 mp)", "Live incoming polling & AutoPass bot triggers (5s)")}</span>
                  </label>

                  <div>
                    <button
                      type="button"
                      className="btn-inline muted-sm"
                      onClick={() => setShowAdvancedTgUrl((v) => !v)}
                    >
                      {showAdvancedTgUrl
                        ? tr("Haladó API szerver elrejtése", "Hide advanced API server URL")
                        : tr("Haladó: Saját Telegram Bot API szerver URL", "Advanced: Custom Telegram Bot API URL")}
                    </button>
                    {showAdvancedTgUrl && (
                      <input
                        className="path-input"
                        style={{ marginTop: 4 }}
                        value={draft.endpoint_url ?? ""}
                        onChange={(e) => setDraft({ ...draft, endpoint_url: e.target.value })}
                        placeholder="https://api.telegram.org"
                      />
                    )}
                  </div>
                </div>
              ) : draft.provider === "teams" ? (
                <div className="sp-surface-card" style={{ gap: 10, padding: 12, background: "rgba(98,100,167,0.06)", borderColor: "rgba(98,100,167,0.25)" }}>
                  <label className="modal-field" style={{ margin: 0 }}>
                    <span>{tr("Microsoft Teams csatlakozási mód", "Microsoft Teams Mode")}</span>
                    <select
                      className="path-input"
                      value={draft.auth_mode || "webhook"}
                      onChange={(e) => setDraft({ ...draft, auth_mode: e.target.value })}
                    >
                      <option value="webhook">{tr("Power Automate Workflow / Incoming Webhook (Ajánlott)", "Power Automate Workflow / Incoming Webhook (Recommended)")}</option>
                      <option value="graph_oauth">{tr("Microsoft Graph API (Entra ID OAuth2 — olvasás & küldés)", "Microsoft Graph API (Entra ID OAuth2 — 2-way)")}</option>
                    </select>
                  </label>
                  {draft.auth_mode === "graph_oauth" ? (
                    <>
                      <div className="mp-modal-2col">
                        <label className="modal-field" style={{ margin: 0 }}>
                          <span>{tr("Entra Tenant ID", "Entra Tenant ID")}</span>
                          <input
                            className="path-input"
                            value={getStr(cfgMap, "tenant_id")}
                            onChange={(e) => patchCfg({ tenant_id: e.target.value })}
                            placeholder={"00000000-0000-0000-0000-000000000000"}
                          />
                        </label>
                        <label className="modal-field" style={{ margin: 0 }}>
                          <span>{tr("App Client ID", "App Client ID")}</span>
                          <input
                            className="path-input"
                            value={getStr(cfgMap, "client_id")}
                            onChange={(e) => patchCfg({ client_id: e.target.value })}
                            placeholder={"00000000-0000-0000-0000-000000000000"}
                          />
                        </label>
                      </div>
                      <div className="mp-modal-2col">
                        <label className="modal-field" style={{ margin: 0 }}>
                          <span>{tr("Team ID", "Team ID")}</span>
                          <input
                            className="path-input"
                            value={getStr(cfgMap, "team_id")}
                            onChange={(e) => patchCfg({ team_id: e.target.value })}
                            placeholder={"team-guid"}
                          />
                        </label>
                        <label className="modal-field" style={{ margin: 0 }}>
                          <span>{tr("Channel ID", "Channel ID")}</span>
                          <input
                            className="path-input"
                            value={getStr(cfgMap, "channel_id")}
                            onChange={(e) => patchCfg({ channel_id: e.target.value })}
                            placeholder={"19:...@thread.tacv2"}
                          />
                        </label>
                      </div>
                      {renderSecretInput(tr("Entra ID Client Secret", "Entra ID Client Secret"), "••••••••")}
                    </>
                  ) : (
                    <>
                      <label className="modal-field" style={{ margin: 0 }}>
                        <span>{tr("Teams Workflow / Webhook URL", "Teams Workflow / Webhook URL")}</span>
                        <input
                          className="path-input"
                          value={draft.endpoint_url ?? ""}
                          onChange={(e) => setDraft({ ...draft, endpoint_url: e.target.value })}
                          placeholder="https://prod-xx.westeurope.logic.azure.com:443/workflows/..."
                        />
                      </label>
                      <label className="modal-field" style={{ margin: 0 }}>
                        <span>{tr("Opcionális Webhook hitelesítés", "Optional Webhook Authentication")}</span>
                        <select
                          className="path-input"
                          value={getStr(cfgMap, "sub_auth_mode", "none")}
                          onChange={(e) => patchCfg({ sub_auth_mode: e.target.value })}
                        >
                          <option value="none">{tr("Hitelesítés nélkül (Aláírt Workflow URL)", "No Extra Auth (Signed Workflow URL)")}</option>
                          <option value="bearer">{tr("Bearer Token", "Bearer Token")}</option>
                          <option value="api_key_header">{tr("API Kulcs Fejléc", "API Key Header")}</option>
                        </select>
                      </label>
                      {renderHttpAuthDetails(getStr(cfgMap, "sub_auth_mode", "none"))}
                      <div className="muted-sm">
                        {tr(
                          "Teams csatorna ⋯ → Workflows → „Post to a channel when a webhook request is received” → URL bemásolása (Adaptive Card v1.4 formátumban küldünk).",
                          "In Teams channel ⋯ → Workflows → 'Post to a channel when a webhook request is received' → paste URL (dispatches Adaptive Card v1.4)."
                        )}
                      </div>
                    </>
                  )}
                </div>
              ) : draft.provider === "slack" ? (
                <div className="sp-surface-card" style={{ gap: 8, padding: 12 }}>
                  <label className="modal-field" style={{ margin: 0 }}>
                    <span>{tr("Slack csatlakozási mód", "Slack Connection Mode")}</span>
                    <select
                      className="path-input"
                      value={draft.auth_mode || "webhook"}
                      onChange={(e) => setDraft({ ...draft, auth_mode: e.target.value })}
                    >
                      <option value="webhook">{tr("Incoming Webhook (Csak küldés, Token nélkül)", "Incoming Webhook (Outbound, no token)")}</option>
                      <option value="bot_token">{tr("Slack Bot OAuth Token (xoxb-... · kétirányú)", "Slack Bot OAuth Token (xoxb-... · 2-way)")}</option>
                    </select>
                  </label>
                  <div className="mp-modal-2col">
                    <label className="modal-field" style={{ margin: 0 }}>
                      <span>{tr("Slack Workspace", "Slack Workspace")}</span>
                      <input
                        className="path-input"
                        value={getStr(cfgMap, "slack_workspace")}
                        onChange={(e) => patchCfg({ slack_workspace: e.target.value })}
                        placeholder="superskiller-team"
                      />
                    </label>
                    <label className="modal-field" style={{ margin: 0 }}>
                      <span>{tr("Csatorna (#név vagy C-ID)", "Channel (#name or C-ID)")}</span>
                      <input
                        className="path-input"
                        value={getStr(cfgMap, "slack_channel")}
                        onChange={(e) => patchCfg({ slack_channel: e.target.value })}
                        placeholder={"#alerts"}
                      />
                    </label>
                  </div>
                  {draft.auth_mode === "bot_token" ? (
                    renderSecretInput(tr("Slack Bot OAuth Token (xoxb-...)", "Slack Bot OAuth Token (xoxb-...)"), "xoxb-...")
                  ) : (
                    <label className="modal-field" style={{ margin: 0 }}>
                      <span>{tr("Incoming Webhook URL", "Incoming Webhook URL")}</span>
                      <input
                        className="path-input"
                        value={draft.endpoint_url ?? ""}
                        onChange={(e) => setDraft({ ...draft, endpoint_url: e.target.value })}
                        placeholder="https://hooks.slack.com/services/..."
                      />
                    </label>
                  )}
                </div>
              ) : draft.provider === "email" ? (
                <div className="sp-surface-card" style={{ gap: 8, padding: 12 }}>
                  <label className="modal-field" style={{ margin: 0 }}>
                    <span>{tr("Levelezési protokoll & hitelesítés", "Mail Protocol & Auth Mode")}</span>
                    <select
                      className="path-input"
                      value={draft.auth_mode || "smtp_password"}
                      onChange={(e) => setDraft({ ...draft, auth_mode: e.target.value })}
                    >
                      <option value="mailgun_api">{tr("Mailgun API (EU / Globális · mgeu.skillpass.space)", "Mailgun API (EU / Global · mgeu.skillpass.space)")}</option>
                      <option value="smtp_password">{tr("SMTP / IMAP (Felhasználónév + Jelszó)", "SMTP / IMAP (Username & App Password)")}</option>
                      <option value="smtp_none">{tr("Helyi SMTP Relay (Hitelesítés nélkül)", "Local SMTP Relay (No Auth)")}</option>
                      <option value="resend_api">{tr("HTTP Email API (Resend / Brevo Bearer Token)", "HTTP Email API (Resend / Brevo Bearer)")}</option>
                    </select>
                  </label>
                  <div className="mp-modal-2col">
                    <label className="modal-field" style={{ margin: 0 }}>
                      <span>{tr("Feladó e-mail cím", "Sender Email Address")}</span>
                      <input
                        className="path-input"
                        value={getStr(cfgMap, "email_from")}
                        onChange={(e) => patchCfg({ email_from: e.target.value })}
                        placeholder={"alerts@ceg.hu"}
                      />
                    </label>
                    <label className="modal-field" style={{ margin: 0 }}>
                      <span>{tr("Alapértelmezett címzett", "Default Recipient")}</span>
                      <input
                        className="path-input"
                        value={getStr(cfgMap, "default_recipient")}
                        onChange={(e) => patchCfg({ default_recipient: e.target.value })}
                        placeholder={"ops@ceg.hu"}
                      />
                    </label>
                  </div>
                  {draft.auth_mode === "mailgun_api" ? (() => {
                    const mgRegion = getStr(cfgMap, "mailgun_region", "eu");
                    const mgMode: "proxy" | "direct" | "custom" =
                      mgRegion === "custom"
                        ? "custom"
                        : mgRegion === "direct_eu" || mgRegion === "direct_us"
                          ? "direct"
                          : "proxy";
                    const mgIsUs = mgRegion === "us" || mgRegion === "direct_us";
                    const mgCustomUrl = (draft.endpoint_url ?? "").trim();
                    const mgCustomInvalidHttp =
                      mgMode === "custom" &&
                      mgCustomUrl.length > 0 &&
                      mgCustomUrl.toLowerCase().startsWith("http://");
                    const setMgMode = (next: "proxy" | "direct" | "custom") => {
                      if (next === "proxy") {
                        patchCfg({ mailgun_region: mgIsUs ? "us" : "eu" });
                        setDraft({ ...draft, endpoint_url: "" });
                      } else if (next === "direct") {
                        patchCfg({ mailgun_region: mgIsUs ? "direct_us" : "direct_eu" });
                        setDraft({ ...draft, endpoint_url: "" });
                      } else {
                        patchCfg({ mailgun_region: "custom" });
                      }
                    };
                    const copyProxyIp = async () => {
                      try {
                        await navigator.clipboard.writeText("195.242.153.253");
                        setCopiedMailgunIp(true);
                        onShowToast?.(tr("Fix proxy IP kimásolva: 195.242.153.253", "Fixed proxy IP copied: 195.242.153.253"));
                        window.setTimeout(() => setCopiedMailgunIp(false), 1800);
                      } catch {
                        onShowToast?.(tr("Másolás sikertelen — másold kézzel: 195.242.153.253", "Copy failed — copy manually: 195.242.153.253"));
                      }
                    };
                    return (
                      <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                        <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                            <span style={{ fontSize: 12, fontWeight: 600 }}>
                              {tr("Mailgun kapcsolat módja", "Mailgun Connection Mode")}
                            </span>
                            <button
                              type="button"
                              className="sp-btn sp-btn-ghost"
                              style={{ height: 24, padding: "0 7px", gap: 4, fontSize: 11.5 }}
                              aria-label={tr("Mailgun kapcsolat módok súgója", "Mailgun connection mode help")}
                              aria-expanded={showMailgunHelp}
                              onClick={() => setShowMailgunHelp((v) => !v)}
                            >
                              <HelpCircle size={13} />
                              <span>{tr("Súgó", "Help")}</span>
                            </button>
                          </div>
                          <div
                            role="radiogroup"
                            aria-label={tr("Mailgun kapcsolat módja", "Mailgun Connection Mode")}
                            style={{
                              display: "grid",
                              gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))",
                              gap: 6,
                            }}
                          >
                            {([
                              {
                                id: "proxy" as const,
                                title: tr("SkillPass Fix IP Proxy", "SkillPass Fixed IP Proxy"),
                                sub: tr("Dinamikus IP-hez · ajánlott", "Dynamic IP · recommended"),
                              },
                              {
                                id: "direct" as const,
                                title: tr("Közvetlen Mailgun API", "Direct Mailgun API"),
                                sub: tr("Saját fix IP-hez", "For your own static IP"),
                              },
                              {
                                id: "custom" as const,
                                title: tr("Saját egyéni proxy / host", "Custom Proxy / Host"),
                                sub: tr("Céges HTTPS gateway", "Company HTTPS gateway"),
                              },
                            ]).map((opt) => {
                              const active = mgMode === opt.id;
                              return (
                                <button
                                  key={opt.id}
                                  type="button"
                                  role="radio"
                                  aria-checked={active}
                                  onClick={() => setMgMode(opt.id)}
                                  style={{
                                    textAlign: "left",
                                    padding: "8px 10px",
                                    borderRadius: 8,
                                    border: active ? "1px solid #2563EB" : "1px solid var(--border, rgba(148,163,184,0.35))",
                                    borderLeft: active ? "3px solid #2563EB" : "1px solid var(--border, rgba(148,163,184,0.35))",
                                    background: active ? "rgba(37,99,235,0.08)" : "var(--bg-surface, transparent)",
                                    color: "inherit",
                                    cursor: "pointer",
                                    minWidth: 0,
                                  }}
                                >
                                  <div style={{ fontSize: 12, fontWeight: 600, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                                    {opt.title}
                                  </div>
                                  <div className="muted-sm" style={{ fontSize: 10.5, marginTop: 2 }}>
                                    {opt.sub}
                                  </div>
                                </button>
                              );
                            })}
                          </div>
                          {showMailgunHelp && (
                            <div
                              role="region"
                              aria-label={tr("Mailgun kapcsolat módok magyarázata", "Mailgun connection modes explained")}
                              style={{
                                padding: "10px 12px",
                                borderRadius: 8,
                                border: "1px solid var(--border, rgba(148,163,184,0.35))",
                                borderLeft: "3px solid #2563EB",
                                background: "rgba(37,99,235,0.04)",
                                fontSize: 11.5,
                                lineHeight: 1.5,
                                display: "flex",
                                flexDirection: "column",
                                gap: 6,
                              }}
                            >
                              <div>
                                <strong>{tr("1. SkillPass Fix IP Proxy:", "1. SkillPass Fixed IP Proxy:")}</strong>{" "}
                                {tr(
                                  "Ha a gépednek nincs fix IP-címe (Wi-Fi, mobilnet, laptop, több gép), a Mailgun kérések a SkillPass fix EU szerver IP-címén keresztül mennek át — így a Mailgun IP Allowlistbe elég egyetlen IP-t felvenni. Aktív SkillPass.ID bejelentkezés szükséges; a Mailgun API kulcsod soha nem tárolódik a SkillPass szerverein.",
                                  "If your device has no static IP (Wi-Fi, mobile hotspot, laptop, multiple machines), Mailgun requests route securely through SkillPass's fixed EU server IP — so you only need to allowlist one IP in Mailgun. Requires an active SkillPass.ID sign-in; your Mailgun API key is never stored on SkillPass servers."
                                )}
                              </div>
                              <div>
                                <strong>{tr("2. Közvetlen Mailgun API:", "2. Direct Mailgun API:")}</strong>{" "}
                                {tr(
                                  "Akkor ajánlott, ha fix IP-címed van (vagy nem használsz Mailgun IP Allowlistet). Bekapcsolt IP Allowlist esetén a saját fix IP-címedet kell engedélyezni a Mailgun felületén.",
                                  "Recommended when you have a static IP (or do not use Mailgun IP Allowlist). If IP Allowlist is enabled, allowlist your own static IP in Mailgun."
                                )}
                              </div>
                              <div>
                                <strong>{tr("3. Saját egyéni proxy / host:", "3. Custom Proxy / Host:")}</strong>{" "}
                                {tr(
                                  "Saját HTTPS reverse proxy vagy céges Mailgun gateway cím megadása (pl. https://mailgun-proxy.cegem.hu). HTTP nem engedélyezett.",
                                  "Specify your own HTTPS reverse proxy or company Mailgun gateway (e.g. https://mailgun-proxy.company.com). Plain HTTP is blocked."
                                )}
                              </div>
                            </div>
                          )}
                        </div>

                        <div className="mp-modal-2col">
                          {mgMode === "proxy" ? (
                            <label className="modal-field" style={{ margin: 0 }}>
                              <span>{tr("Proxy régió", "Proxy Region")}</span>
                              <select
                                className="path-input"
                                value={mgIsUs ? "us" : "eu"}
                                onChange={(e) => patchCfg({ mailgun_region: e.target.value })}
                              >
                                <option value="eu">{tr("EU (Alapértelmezett · mgeu.skillpass.space → api.eu.mailgun.net)", "EU (Default · mgeu.skillpass.space → api.eu.mailgun.net)")}</option>
                                <option value="us">{tr("US / Globális (mg.skillpass.space → api.mailgun.net)", "US / Global (mg.skillpass.space → api.mailgun.net)")}</option>
                              </select>
                            </label>
                          ) : mgMode === "direct" ? (
                            <label className="modal-field" style={{ margin: 0 }}>
                              <span>{tr("Mailgun régió", "Mailgun Region")}</span>
                              <select
                                className="path-input"
                                value={mgIsUs ? "direct_us" : "direct_eu"}
                                onChange={(e) => patchCfg({ mailgun_region: e.target.value })}
                              >
                                <option value="direct_eu">{tr("Közvetlen EU (api.eu.mailgun.net)", "Direct EU (api.eu.mailgun.net)")}</option>
                                <option value="direct_us">{tr("Közvetlen US / Globális (api.mailgun.net)", "Direct US / Global (api.mailgun.net)")}</option>
                              </select>
                            </label>
                          ) : (
                            <label className="modal-field" style={{ margin: 0 }}>
                              <span>{tr("Egyéni HTTPS proxy URL", "Custom HTTPS Proxy URL")}</span>
                              <input
                                className="path-input"
                                value={draft.endpoint_url ?? ""}
                                onChange={(e) => setDraft({ ...draft, endpoint_url: e.target.value })}
                                placeholder="https://mailgun-proxy.cegem.hu"
                              />
                            </label>
                          )}
                          <label className="modal-field" style={{ margin: 0 }}>
                            <span>{tr("Mailgun Domain", "Mailgun Domain")}</span>
                            <input
                              className="path-input"
                              value={getStr(cfgMap, "mailgun_domain")}
                              onChange={(e) => patchCfg({ mailgun_domain: e.target.value })}
                              placeholder="mg.skillpass.space"
                            />
                          </label>
                        </div>

                        {mgMode === "proxy" && (
                          <div
                            style={{
                              display: "flex",
                              alignItems: "center",
                              justifyContent: "space-between",
                              flexWrap: "wrap",
                              gap: 8,
                              padding: "7px 10px",
                              borderRadius: 8,
                              border: "1px solid rgba(37,99,235,0.28)",
                              background: "rgba(37,99,235,0.05)",
                              fontSize: 11.5,
                            }}
                          >
                            <div style={{ minWidth: 0 }}>
                              <div style={{ fontWeight: 600 }}>
                                {tr("Mailgun IP Allowlist cím:", "Mailgun IP Allowlist address:")}{" "}
                                <code style={{ fontWeight: 700 }}>195.242.153.253</code>
                              </div>
                              <div className="muted-sm" style={{ fontSize: 10.5, marginTop: 2 }}>
                                {tr(
                                  "Aktív SkillPass.ID belépés szükséges. A Mailgun API kulcsod soha nem tárolódik a SkillPass szerverein.",
                                  "Requires active SkillPass.ID sign-in. Your Mailgun API key is never stored on SkillPass servers."
                                )}
                              </div>
                            </div>
                            <button
                              type="button"
                              className="sp-btn sp-btn-secondary"
                              style={{ height: 28, padding: "0 9px", gap: 5, fontSize: 11.5, flexShrink: 0 }}
                              onClick={copyProxyIp}
                              title={tr("Fix IP cím másolása", "Copy fixed IP address")}
                            >
                              {copiedMailgunIp ? <Check size={13} /> : <Copy size={13} />}
                              <span>{copiedMailgunIp ? tr("Másolva", "Copied") : tr("IP másolása", "Copy IP")}</span>
                            </button>
                          </div>
                        )}

                        {mgMode === "direct" && (
                          <div className="muted-sm" style={{ fontSize: 11 }}>
                            {tr(
                              "Közvetlen hívás a Mailgun felé — IP Allowlist esetén a saját fix IP-címedet engedélyezd a Mailgun fiókodban.",
                              "Direct request to Mailgun — if IP Allowlist is enabled, allowlist your own static IP in your Mailgun account."
                            )}
                          </div>
                        )}

                        {mgCustomInvalidHttp && (
                          <div
                            role="alert"
                            style={{
                              padding: "6px 8px",
                              borderRadius: 6,
                              border: "1px solid rgba(220,38,38,0.45)",
                              background: "rgba(239,68,68,0.08)",
                              fontSize: 11.5,
                            }}
                          >
                            {tr(
                              "Biztonsági okokból a saját proxy címének https:// előtaggal kell kezdődnie (a sima HTTP tiltott).",
                              "For security, your custom proxy URL must start with https:// (plain HTTP is blocked)."
                            )}
                          </div>
                        )}

                        {renderSecretInput(tr("Mailgun API Kulcs", "Mailgun API Key"), "key-...")}

                        {mgIsUs && mgMode !== "custom" && (
                          <div
                            role="alert"
                            style={{
                              padding: "6px 8px",
                              borderRadius: 6,
                              border: "1px solid rgba(217,119,6,0.45)",
                              background: "rgba(245,158,11,0.08)",
                              fontSize: 11.5,
                            }}
                          >
                            {tr(
                              "Schrems II figyelmeztetés: US Mailgun régiót választottál — a továbbított e-mail adatok az USA joghatósága alá kerülnek. Személyes/EU üzleti levelezéshez az EU régió ajánlott.",
                              "Schrems II notice: US Mailgun region selected — email metadata/content leaves the EEA under US jurisdiction. EU region is recommended for EU data."
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })() : draft.auth_mode === "resend_api" ? (
                    <>
                      <label className="modal-field" style={{ margin: 0 }}>
                        <span>{tr("API Végpont URL", "API Endpoint URL")}</span>
                        <input
                          className="path-input"
                          value={draft.endpoint_url ?? ""}
                          onChange={(e) => setDraft({ ...draft, endpoint_url: e.target.value })}
                          placeholder="https://api.resend.com/emails"
                        />
                      </label>
                      {renderSecretInput(tr("Email API Kulcs", "Email API Key"), "re_...")}
                    </>
                  ) : (
                    <>
                      <div className="mp-modal-2col">
                        <label className="modal-field" style={{ margin: 0 }}>
                          <span>{tr("SMTP szerver, port & TLS", "SMTP Host, Port & TLS")}</span>
                          <div style={{ display: "flex", gap: 6 }}>
                            <input
                              className="path-input"
                              value={draft.endpoint_url ?? ""}
                              onChange={(e) => setDraft({ ...draft, endpoint_url: e.target.value })}
                              placeholder="smtp.ceg.hu"
                            />
                            <input
                              className="path-input"
                              style={{ width: 68 }}
                              value={getStr(cfgMap, "smtp_port", "587")}
                              onChange={(e) => patchCfg({ smtp_port: e.target.value })}
                              placeholder="587"
                            />
                            <select
                              className="path-input"
                              style={{ width: 96 }}
                              value={getStr(cfgMap, "smtp_tls", "starttls")}
                              onChange={(e) => patchCfg({ smtp_tls: e.target.value })}
                            >
                              <option value="starttls">{"STARTTLS"}</option>
                              <option value="tls">{"SSL/TLS"}</option>
                              <option value="none">{tr("Nincs", "None")}</option>
                            </select>
                          </div>
                        </label>
                        <label className="modal-field" style={{ margin: 0 }}>
                          <span>{tr("IMAP szerver (opcionális)", "IMAP Host (optional)")}</span>
                          <input
                            className="path-input"
                            value={getStr(cfgMap, "imap_host")}
                            onChange={(e) => patchCfg({ imap_host: e.target.value })}
                            placeholder="imap.ceg.hu"
                          />
                        </label>
                      </div>
                      {draft.auth_mode !== "smtp_none" && (
                        <>
                          <label className="modal-field" style={{ margin: 0 }}>
                            <span>{tr("SMTP Felhasználónév", "SMTP Username")}</span>
                            <input
                              className="path-input"
                              value={getStr(cfgMap, "email_user")}
                              onChange={(e) => patchCfg({ email_user: e.target.value })}
                              placeholder={"bot@ceg.hu"}
                            />
                          </label>
                          {renderSecretInput(tr("Alkalmazás jelszó / SMTP Secret", "App Password / SMTP Secret"), "••••••••")}
                        </>
                      )}
                    </>
                  )}
                </div>
              ) : draft.provider === "whatsapp" ? (
                <div className="sp-surface-card" style={{ gap: 8, padding: 12 }}>
                  <label className="modal-field" style={{ margin: 0 }}>
                    <span>{tr("WhatsApp átjáró mód", "WhatsApp Gateway Mode")}</span>
                    <select
                      className="path-input"
                      value={draft.auth_mode || "meta_cloud"}
                      onChange={(e) => setDraft({ ...draft, auth_mode: e.target.value })}
                    >
                      <option value="meta_cloud">{tr("Meta WhatsApp Cloud API (Hivatalos)", "Meta WhatsApp Cloud API (Official)")}</option>
                      <option value="self_hosted">{tr("Saját Gateway (Evolution API / WAHA)", "Self-Hosted Gateway (Evolution / WAHA)")}</option>
                    </select>
                  </label>
                  {draft.auth_mode === "self_hosted" ? (
                    <>
                      <div className="mp-modal-2col">
                        <label className="modal-field" style={{ margin: 0 }}>
                          <span>{tr("Gateway Webhook / Send URL", "Gateway Send URL")}</span>
                          <input
                            className="path-input"
                            value={draft.endpoint_url ?? ""}
                            onChange={(e) => setDraft({ ...draft, endpoint_url: e.target.value })}
                            placeholder="http://127.0.0.1:3000/api/sendText"
                          />
                        </label>
                        <label className="modal-field" style={{ margin: 0 }}>
                          <span>{tr("Alapértelmezett címzett szám", "Default Recipient Number")}</span>
                          <input
                            className="path-input"
                            value={getStr(cfgMap, "default_recipient")}
                            onChange={(e) => patchCfg({ default_recipient: e.target.value })}
                            placeholder="+36301234567"
                          />
                        </label>
                      </div>
                      <label className="modal-field" style={{ margin: 0 }}>
                        <span>{tr("Hitelesítés típusa", "Auth Method")}</span>
                        <select
                          className="path-input"
                          value={getStr(cfgMap, "sub_auth_mode", "none")}
                          onChange={(e) => patchCfg({ sub_auth_mode: e.target.value })}
                        >
                          <option value="none">{tr("Hitelesítés nélkül (Helyi LAN)", "No Auth (Local LAN)")}</option>
                          <option value="bearer">{tr("Bearer Token", "Bearer Token")}</option>
                          <option value="api_key_header">{tr("API Kulcs Fejléc", "API Key Header")}</option>
                        </select>
                      </label>
                      {renderHttpAuthDetails(getStr(cfgMap, "sub_auth_mode", "none"))}
                    </>
                  ) : (
                    <>
                      <div className="mp-modal-2col">
                        <label className="modal-field" style={{ margin: 0 }}>
                          <span>{tr("Phone Number ID", "Phone Number ID")}</span>
                          <input
                            className="path-input"
                            value={getStr(cfgMap, "wa_phone_id")}
                            onChange={(e) => patchCfg({ wa_phone_id: e.target.value })}
                            placeholder="10492837461"
                          />
                        </label>
                        <label className="modal-field" style={{ margin: 0 }}>
                          <span>{tr("Alapértelmezett címzett (E.164)", "Default Recipient (E.164)")}</span>
                          <input
                            className="path-input"
                            value={getStr(cfgMap, "default_recipient")}
                            onChange={(e) => patchCfg({ default_recipient: e.target.value })}
                            placeholder="36301234567"
                          />
                        </label>
                      </div>
                      {renderSecretInput(tr("Permanent Access Token", "Permanent Access Token"), "EAAG...")}
                    </>
                  )}
                </div>
              ) : draft.provider === "sms" ? (
                <div className="sp-surface-card" style={{ gap: 8, padding: 12 }}>
                  <label className="modal-field" style={{ margin: 0 }}>
                    <span>{tr("SMS Szolgáltató mód", "SMS Provider Mode")}</span>
                    <select
                      className="path-input"
                      value={draft.auth_mode || "twilio"}
                      onChange={(e) => setDraft({ ...draft, auth_mode: e.target.value })}
                    >
                      <option value="twilio">{tr("Twilio REST API", "Twilio REST API")}</option>
                      <option value="custom_http">{tr("Egyedi / Helyi SMS HTTP Gateway", "Custom / Local SMS HTTP Gateway")}</option>
                    </select>
                  </label>
                  <div className="mp-modal-2col">
                    <label className="modal-field" style={{ margin: 0 }}>
                      <span>{tr("Feladó szám / Sender ID", "Sender Number / ID")}</span>
                      <input
                        className="path-input"
                        value={getStr(cfgMap, "sender_number")}
                        onChange={(e) => patchCfg({ sender_number: e.target.value })}
                        placeholder="+36301234567"
                      />
                    </label>
                    <label className="modal-field" style={{ margin: 0 }}>
                      <span>{tr("Alapértelmezett címzett szám", "Default Recipient Number")}</span>
                      <input
                        className="path-input"
                        value={getStr(cfgMap, "default_recipient")}
                        onChange={(e) => patchCfg({ default_recipient: e.target.value })}
                        placeholder="+36309876543"
                      />
                    </label>
                  </div>
                  {draft.auth_mode === "twilio" ? (
                    <>
                      <label className="modal-field" style={{ margin: 0 }}>
                        <span>{tr("Twilio Account SID", "Twilio Account SID")}</span>
                        <input
                          className="path-input"
                          value={getStr(cfgMap, "provider_account_id")}
                          onChange={(e) => patchCfg({ provider_account_id: e.target.value })}
                          placeholder="ACxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx"
                        />
                      </label>
                      {renderSecretInput(tr("Twilio Auth Token", "Twilio Auth Token"), "••••••••")}
                    </>
                  ) : (
                    <>
                      <label className="modal-field" style={{ margin: 0 }}>
                        <span>{tr("SMS Gateway HTTP URL", "SMS Gateway HTTP URL")}</span>
                        <input
                          className="path-input"
                          value={draft.endpoint_url ?? ""}
                          onChange={(e) => setDraft({ ...draft, endpoint_url: e.target.value })}
                          placeholder="http://127.0.0.1:8080/sms/send"
                        />
                      </label>
                      <label className="modal-field" style={{ margin: 0 }}>
                        <span>{tr("Hitelesítés típusa", "Auth Method")}</span>
                        <select
                          className="path-input"
                          value={getStr(cfgMap, "sub_auth_mode", "none")}
                          onChange={(e) => patchCfg({ sub_auth_mode: e.target.value })}
                        >
                          <option value="none">{tr("Hitelesítés nélkül", "No Auth")}</option>
                          <option value="bearer">{tr("Bearer Token", "Bearer Token")}</option>
                          <option value="api_key_header">{tr("API Kulcs Fejléc", "API Key Header")}</option>
                          <option value="basic">{tr("Basic Auth", "Basic Auth")}</option>
                        </select>
                      </label>
                      {renderHttpAuthDetails(getStr(cfgMap, "sub_auth_mode", "none"))}
                    </>
                  )}
                </div>
              ) : draft.provider === "call" ? (
                <div className="sp-surface-card" style={{ gap: 8, padding: 12 }}>
                  <label className="modal-field" style={{ margin: 0 }}>
                    <span>{tr("Hanghívás mód", "Voice / SIP Mode")}</span>
                    <select
                      className="path-input"
                      value={draft.auth_mode || "sip_auth"}
                      onChange={(e) => setDraft({ ...draft, auth_mode: e.target.value })}
                    >
                      <option value="sip_auth">{tr("SIP Trunk (Hitelesítéssel)", "SIP Trunk (With Auth)")}</option>
                      <option value="sip_none">{tr("Helyi LAN SIP (Hitelesítés nélkül)", "Local LAN SIP (No Auth)")}</option>
                      <option value="twilio_voice">{tr("Twilio Voice API", "Twilio Voice API")}</option>
                    </select>
                  </label>
                  {draft.auth_mode === "twilio_voice" ? (
                    <>
                      <label className="modal-field" style={{ margin: 0 }}>
                        <span>{tr("Twilio Account SID", "Twilio Account SID")}</span>
                        <input
                          className="path-input"
                          value={getStr(cfgMap, "provider_account_id")}
                          onChange={(e) => patchCfg({ provider_account_id: e.target.value })}
                          placeholder="ACxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx"
                        />
                      </label>
                      {renderSecretInput(tr("Twilio Auth Token", "Twilio Auth Token"), "••••••••")}
                    </>
                  ) : (
                    <>
                      <div className="mp-modal-2col">
                        <label className="modal-field" style={{ margin: 0 }}>
                          <span>{tr("SIP Szerver & Port", "SIP Host & Port")}</span>
                          <div style={{ display: "flex", gap: 6 }}>
                            <input
                              className="path-input"
                              value={draft.endpoint_url ?? ""}
                              onChange={(e) => setDraft({ ...draft, endpoint_url: e.target.value })}
                              placeholder="sip.ceg.hu"
                            />
                            <input
                              className="path-input"
                              style={{ width: 68 }}
                              value={getStr(cfgMap, "sip_port", "5060")}
                              onChange={(e) => patchCfg({ sip_port: e.target.value })}
                              placeholder="5060"
                            />
                          </div>
                        </label>
                        <label className="modal-field" style={{ margin: 0 }}>
                          <span>{tr("SIP Mellék / Extension", "SIP Extension")}</span>
                          <input
                            className="path-input"
                            value={getStr(cfgMap, "provider_account_id")}
                            onChange={(e) => patchCfg({ provider_account_id: e.target.value })}
                            placeholder="100"
                          />
                        </label>
                      </div>
                      {draft.auth_mode !== "sip_none" && renderSecretInput(tr("SIP Jelszó", "SIP Password"), "••••••••")}
                    </>
                  )}
                </div>
              ) : draft.provider === "messenger" ? (
                <div className="sp-surface-card" style={{ gap: 8, padding: 12 }}>
                  <label className="modal-field" style={{ margin: 0 }}>
                    <span>{tr("Messenger mód", "Messenger Mode")}</span>
                    <select
                      className="path-input"
                      value={draft.auth_mode || "meta_page_token"}
                      onChange={(e) => setDraft({ ...draft, auth_mode: e.target.value })}
                    >
                      <option value="meta_page_token">{tr("Facebook Page Access Token", "Facebook Page Access Token")}</option>
                      <option value="custom_webhook">{tr("Egyedi Messenger Webhook", "Custom Messenger Webhook")}</option>
                    </select>
                  </label>
                  <div className="mp-modal-2col">
                    <label className="modal-field" style={{ margin: 0 }}>
                      <span>{tr("Oldal (Page) ID", "Facebook Page ID")}</span>
                      <input
                        className="path-input"
                        value={getStr(cfgMap, "fb_page_id")}
                        onChange={(e) => patchCfg({ fb_page_id: e.target.value })}
                        placeholder="1092837465"
                      />
                    </label>
                    <label className="modal-field" style={{ margin: 0 }}>
                      <span>{tr("Webhook Végpont (opcionális)", "Webhook Endpoint (optional)")}</span>
                      <input
                        className="path-input"
                        value={draft.endpoint_url ?? ""}
                        onChange={(e) => setDraft({ ...draft, endpoint_url: e.target.value })}
                        placeholder="https://graph.facebook.com/..."
                      />
                    </label>
                  </div>
                  {draft.auth_mode === "meta_page_token" && renderSecretInput(tr("Page Access Token", "Page Access Token"), "EAA...")}
                </div>
              ) : draft.provider === "mobile_push" ? (
                <div className="sp-surface-card" style={{ gap: 8, padding: 12 }}>
                  <label className="modal-field" style={{ margin: 0 }}>
                    <span>{tr("Mobil Push hitelesítés & szolgáltató", "Mobile Push Auth & Mode")}</span>
                    <select
                      className="path-input"
                      value={draft.auth_mode || "ntfy_none"}
                      onChange={(e) => setDraft({ ...draft, auth_mode: e.target.value })}
                    >
                      <option value="ntfy_none">{tr("ntfy / Saját Gateway (Hitelesítés nélkül)", "ntfy / Self-Hosted (No Auth)")}</option>
                      <option value="ntfy_token">{tr("ntfy / Gotify (Bearer Tokennel)", "ntfy / Gotify (Bearer Token)")}</option>
                      <option value="ntfy_basic">{tr("ntfy (Felhasználónév + Jelszó)", "ntfy (Basic Auth)")}</option>
                      <option value="skillpass_mobile">{tr("SkillPass Mobil App P2P Push (Belső)", "SkillPass Mobile P2P Push (Internal)")}</option>
                    </select>
                  </label>
                  {draft.auth_mode !== "skillpass_mobile" && (
                    <>
                      <div className="mp-modal-2col">
                        <label className="modal-field" style={{ margin: 0 }}>
                          <span>{tr("Push Gateway URL", "Push Gateway URL")}</span>
                          <input
                            className="path-input"
                            value={draft.endpoint_url ?? ""}
                            onChange={(e) => setDraft({ ...draft, endpoint_url: e.target.value })}
                            placeholder="https://ntfy.sh"
                          />
                        </label>
                        <label className="modal-field" style={{ margin: 0 }}>
                          <span>{tr("Topic & Prioritás", "Topic & Priority")}</span>
                          <div style={{ display: "flex", gap: 6 }}>
                            <input
                              className="path-input"
                              value={getStr(cfgMap, "push_topic")}
                              onChange={(e) => patchCfg({ push_topic: e.target.value })}
                              placeholder="skillpass-ops"
                            />
                            <select
                              className="path-input"
                              style={{ width: 100 }}
                              value={getStr(cfgMap, "push_priority", "default")}
                              onChange={(e) => patchCfg({ push_priority: e.target.value })}
                            >
                              <option value="default">{tr("Normál", "Default")}</option>
                              <option value="high">{tr("Magas", "High")}</option>
                              <option value="urgent">{tr("Kritikus", "Urgent")}</option>
                            </select>
                          </div>
                        </label>
                      </div>
                      {renderHttpAuthDetails(draft.auth_mode || "ntfy_none")}
                    </>
                  )}
                </div>
              ) : draft.provider === "mcp" ? (
                <div className="sp-surface-card" style={{ gap: 10, padding: 12, background: "rgba(147,51,234,0.05)", borderColor: "rgba(147,51,234,0.22)" }}>
                  <div className="mp-modal-2col">
                    <label className="modal-field" style={{ margin: 0 }}>
                      <span>{tr("MCP Transzport", "MCP Transport")}</span>
                      <select
                        className="path-input"
                        value={getStr(cfgMap, "mcp_transport", "stdio")}
                        onChange={(e) => {
                          const nextTr = e.target.value;
                          patchCfg({ mcp_transport: nextTr });
                          if (nextTr === "stdio") {
                            setDraft({ ...draft, auth_mode: draft.auth_mode === "none" ? "none" : "custom_headers" });
                          }
                        }}
                      >
                        <option value="stdio">{tr("Stdio (lokális parancs)", "Stdio (local command)")}</option>
                        <option value="http">{"Streamable HTTP (MCP)"}</option>
                        <option value="sse">{"SSE (HTTP EventStream)"}</option>
                      </select>
                    </label>
                    <label className="modal-field" style={{ margin: 0 }}>
                      <span>{tr("Hitelesítés típusa", "Authentication Mode")}</span>
                      <select
                        className="path-input"
                        value={draft.auth_mode || "none"}
                        onChange={(e) => setDraft({ ...draft, auth_mode: e.target.value })}
                      >
                        <option value="none">{tr("Hitelesítés nélkül (Nyitott / Helyi)", "No Auth (Open / Local)")}</option>
                        <option value="bearer">{tr("Bearer Token", "Bearer Token")}</option>
                        <option value="api_key_header">{tr("API Kulcs egyedi fejlécben / ENV-ben", "API Key Header / ENV")}</option>
                        <option value="basic">{tr("Basic Auth (Felhasználó + Jelszó)", "Basic Auth (User + Password)")}</option>
                        <option value="oauth2">{tr("OAuth 2.1 Client Credentials", "OAuth 2.1 Client Credentials")}</option>
                        <option value="custom_headers">{tr("Egyedi HTTP Fejlécek (JSON)", "Custom HTTP Headers (JSON)")}</option>
                      </select>
                    </label>
                  </div>

                  {getStr(cfgMap, "mcp_transport", "stdio") === "stdio" ? (
                    <>
                      <div className="mp-modal-2col">
                        <label className="modal-field" style={{ margin: 0 }}>
                          <span>{tr("Parancs (Command)", "Command")}</span>
                          <input
                            className="path-input"
                            value={draft.endpoint_url ?? ""}
                            onChange={(e) => setDraft({ ...draft, endpoint_url: e.target.value })}
                            placeholder={"npx"}
                          />
                        </label>
                        <label className="modal-field" style={{ margin: 0 }}>
                          <span>{tr("Argumentumok (Args)", "Arguments")}</span>
                          <input
                            className="path-input"
                            value={getStr(cfgMap, "mcp_args")}
                            onChange={(e) => patchCfg({ mcp_args: e.target.value })}
                            placeholder={"-y @modelcontextprotocol/server-filesystem /tmp"}
                          />
                        </label>
                      </div>
                      <div className="mp-modal-2col">
                        <label className="modal-field" style={{ margin: 0 }}>
                          <span>{tr("Munkakönyvtár (opcionális)", "Working Directory (optional)")}</span>
                          <input
                            className="path-input"
                            value={getStr(cfgMap, "mcp_cwd")}
                            onChange={(e) => patchCfg({ mcp_cwd: e.target.value })}
                            placeholder={"/Users/user/project"}
                          />
                        </label>
                        <label className="modal-field" style={{ margin: 0 }}>
                          <span>{tr("Extra ENV változók (JSON, opcionális)", "Extra Env Vars (JSON, optional)")}</span>
                          <input
                            className="path-input"
                            value={getStr(cfgMap, "mcp_env_json")}
                            onChange={(e) => patchCfg({ mcp_env_json: e.target.value })}
                            placeholder={'{"NODE_ENV":"production"}'}
                          />
                        </label>
                      </div>
                      {draft.auth_mode !== "none" && (
                        <div className="mp-modal-2col">
                          <label className="modal-field" style={{ margin: 0 }}>
                            <span>{tr("Titkos ENV változó neve", "Secret Env Variable Name")}</span>
                            <input
                              className="path-input"
                              value={getStr(cfgMap, "mcp_secret_env_name", "MCP_API_KEY")}
                              onChange={(e) => patchCfg({ mcp_secret_env_name: e.target.value })}
                              placeholder={"GITHUB_PERSONAL_ACCESS_TOKEN"}
                            />
                          </label>
                          {renderSecretInput(tr("ENV Titkos Érték (Vaultból injektálva)", "ENV Secret Value (Injected from Vault)"), "ghp_...")}
                        </div>
                      )}
                    </>
                  ) : (
                    <>
                      <label className="modal-field" style={{ margin: 0 }}>
                        <span>{tr("MCP Szerver URL", "MCP Server URL")}</span>
                        <input
                          className="path-input"
                          value={draft.endpoint_url ?? ""}
                          onChange={(e) => setDraft({ ...draft, endpoint_url: e.target.value })}
                          placeholder="http://127.0.0.1:3000/mcp"
                        />
                      </label>
                      {renderHttpAuthDetails(draft.auth_mode || "none")}
                    </>
                  )}
                  {getStrArray(cfgMap, "mcp_tools").length > 0 && (
                    <div className="muted-sm">
                      {trf("Felderített MCP eszközök: {0}", "Discovered MCP tools: {0}", [getStrArray(cfgMap, "mcp_tools").join(", ")])}
                    </div>
                  )}
                </div>
              ) : draft.provider === "talkpass" ? (
                <div className="sp-surface-card" style={{ gap: 6, padding: 12 }}>
                  <div className="muted-sm">
                    {tr(
                      "A TalkPass (P2P) belső Iroh csatorna alapból kvantumtitkosított és hálózatfüggetlen, nem igényel külső API kulcsot.",
                      "TalkPass (P2P) internal Iroh channels are end-to-end encrypted by default and need no external API key."
                    )}
                  </div>
                  <label className="modal-field" style={{ margin: 0 }}>
                    <span>{tr("TalkPass szoba / csatorna név", "TalkPass Room / Channel Name")}</span>
                    <input
                      className="path-input"
                      value={getStr(cfgMap, "talk_channel_hint")}
                      onChange={(e) => patchCfg({ talk_channel_hint: e.target.value })}
                      placeholder={"#ops-team"}
                    />
                  </label>
                </div>
              ) : (
                <div className="sp-surface-card" style={{ gap: 8, padding: 12 }}>
                  <div className="mp-modal-2col">
                    <label className="modal-field" style={{ margin: 0 }}>
                      <span>{tr("HTTP Metódus", "HTTP Method")}</span>
                      <select
                        className="path-input"
                        value={getStr(cfgMap, "http_method", "POST")}
                        onChange={(e) => patchCfg({ http_method: e.target.value })}
                      >
                        <option value="POST">{"POST"}</option>
                        <option value="PUT">{"PUT"}</option>
                        <option value="PATCH">{"PATCH"}</option>
                        <option value="GET">{"GET"}</option>
                      </select>
                    </label>
                    <label className="modal-field" style={{ margin: 0 }}>
                      <span>{tr("Hitelesítés típusa", "Authentication Mode")}</span>
                      <select
                        className="path-input"
                        value={draft.auth_mode || "none"}
                        onChange={(e) => setDraft({ ...draft, auth_mode: e.target.value })}
                      >
                        <option value="none">{tr("Hitelesítés nélkül", "No Auth")}</option>
                        <option value="bearer">{tr("Bearer Token", "Bearer Token")}</option>
                        <option value="api_key_header">{tr("API Kulcs Fejléc", "API Key Header")}</option>
                        <option value="basic">{tr("Basic Auth", "Basic Auth")}</option>
                        <option value="hmac_sha256">{tr("Webhook HMAC-SHA256 Aláírás", "Webhook HMAC-SHA256 Signature")}</option>
                        <option value="oauth2">{tr("OAuth 2.0 Client Credentials", "OAuth 2.0 Client Credentials")}</option>
                        <option value="custom_headers">{tr("Egyedi Fejlécek (JSON)", "Custom Headers (JSON)")}</option>
                      </select>
                    </label>
                  </div>
                  <div className="mp-modal-2col">
                    <label className="modal-field" style={{ margin: 0 }}>
                      <span>{tr("Végpont URL", "Endpoint URL")}</span>
                      <input
                        className="path-input"
                        value={draft.endpoint_url ?? ""}
                        onChange={(e) => setDraft({ ...draft, endpoint_url: e.target.value })}
                        placeholder="https://api.ceg.hu/webhook"
                      />
                    </label>
                    {draft.provider === "webhook" && (
                      <label className="modal-field" style={{ margin: 0 }}>
                        <span>{tr("Payload formátum", "Payload Format")}</span>
                        <select
                          className="path-input"
                          value={getStr(cfgMap, "payload_format", "skillpass_json")}
                          onChange={(e) => patchCfg({ payload_format: e.target.value })}
                        >
                          <option value="skillpass_json">{"SkillPass JSON"}</option>
                          <option value="slack_compat">{"Slack Compatible"}</option>
                          <option value="discord_compat">{"Discord Compatible"}</option>
                          <option value="teams_card">{"Teams Adaptive Card"}</option>
                        </select>
                      </label>
                    )}
                  </div>
                  {renderHttpAuthDetails(draft.auth_mode || "none")}
                </div>
              )}

              <label className="modal-field">
                <span>{tr("Adattárolás helye", "Credential & History Storage")}</span>
                <select
                  className="path-input"
                  value={draft.sync_scope}
                  onChange={(e) =>
                    setDraft({
                      ...draft,
                      sync_scope: e.target.value as "local_only" | "skillpass_space",
                    })
                  }
                >
                  <option value="local_only">{tr("Csak lokálisan ezen a gépen (Zero-Cloud)", "Local-Only on this Machine")}</option>
                  <option value="skillpass_space">{tr("Titkosított szinkron a SkillPass.space felhőbe", "Encrypted Sync to SkillPass.space Cloud")}</option>
                </select>
              </label>

              <div className="modal-field">
                <span>{tr("Alapértelmezett műveleti jogok (emberek & agentek)", "Default Channel Rights")}</span>
                <div style={{ display: "flex", gap: 12, flexWrap: "wrap", marginTop: 4 }}>
                  {(
                    [
                      ["read", tr("Olvas", "Read")],
                      ["draft", tr("Piszkozat", "Draft")],
                      ["reply", tr("Válaszol", "Reply")],
                      ["edit", tr("Szerkeszt", "Edit")],
                      ["delete", tr("Töröl", "Delete")],
                    ] as Array<[keyof RoleChannelPermsDto, string]>
                  ).map(([k, lbl]) => (
                    <label key={k} className="mp-check-item">
                      <input
                        type="checkbox"
                        checked={Boolean(draft.default_role_perms[k])}
                        onChange={(e) =>
                          setDraft({
                            ...draft,
                            default_role_perms: {
                              ...draft.default_role_perms,
                              [k]: e.target.checked,
                            },
                          })
                        }
                      />
                      <span>{lbl}</span>
                    </label>
                  ))}
                </div>
              </div>
              <div className="wizard-foot">
                <button type="button" className="btn-sm" onClick={() => setDraft(null)}>
                  {tr("Mégse", "Cancel")}
                </button>
                <button type="submit" className="btn-sm primary" disabled={savingCh}>
                  <Save size={13} />
                  <span>{savingCh ? tr("Mentés…", "Saving…") : tr("Mentés", "Save Channel")}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Edit Message/Draft Modal */}
      {editingMsg && (
        <div className="modal-backdrop" onClick={() => setEditingMsg(null)}>
          <div className="modal-box" style={{ maxWidth: 460 }} onClick={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <h3>{tr("Üzenet / Piszkozat szerkesztése", "Edit Message / Draft")}</h3>
              <button type="button" className="icon-btn" onClick={() => setEditingMsg(null)}>
                <X size={16} />
              </button>
            </div>
            <div className="task-modal-form">
              <textarea
                className="path-input"
                rows={4}
                value={editingMsg.body}
                onChange={(e) => setEditingMsg({ ...editingMsg, body: e.target.value })}
              />
              <div className="wizard-foot">
                <button type="button" className="btn-sm" onClick={() => setEditingMsg(null)}>
                  {tr("Mégse", "Cancel")}
                </button>
                <button
                  type="button"
                  className="btn-sm primary"
                  onClick={async () => {
                    try {
                      await api.updateConnectMessage(editingMsg.id, {
                        body: editingMsg.body,
                        status: "edited",
                        actor_role_id: actorRoleId || undefined,
                      });
                      setEditingMsg(null);
                      await loadMessages(selectedChannelId, true);
                    } catch (err) {
                      onShowToast?.(err instanceof Error ? err.message : String(err));
                    }
                  }}
                >
                  <Save size={13} /> <span>{tr("Mentés", "Save")}</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
