import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  Bell,
  Bot,
  CheckCircle2,
  Cpu,
  Edit3,
  Eye,
  EyeOff,
  Globe,
  HardDrive,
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
  Webhook,
  Workflow,
  X,
} from "lucide-react";
import { api } from "../api/client";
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
  label: string;
  color: string;
  authDefault: string;
  hu: string;
  en: string;
}> = [
  { id: "slack", label: "Slack", color: "#4A154B", authDefault: "api_key", hu: "Csapat csatornák & Bot API", en: "Team channels & Bot API" },
  { id: "telegram", label: "Telegram", color: "#0088CC", authDefault: "api_key", hu: "Bot Token, kétirányú üzenet & AutoPass", en: "Bot Token, 2-way messaging & AutoPass" },
  { id: "email", label: "E-mail (IMAP/SMTP)", color: "#2563EB", authDefault: "oauth_login", hu: "Ügyfél & cég levelezés", en: "IMAP / SMTP inbox" },
  { id: "whatsapp", label: "WhatsApp", color: "#16A34A", authDefault: "api_key", hu: "Üzleti üzenetküldés", en: "Business messaging" },
  { id: "sms", label: "SMS Átjáró", color: "#D97706", authDefault: "api_key", hu: "Kritikus SMS riasztások", en: "Critical SMS alerts" },
  { id: "call", label: "Hanghívás / SIP", color: "#DC2626", authDefault: "oauth_login", hu: "Automatizált vagy SIP hívás", en: "Voice & SIP calls" },
  { id: "messenger", label: "Messenger", color: "#0284C7", authDefault: "oauth_login", hu: "Közösségi csatorna", en: "Social messaging" },
  { id: "mobile_push", label: "Mobil Push (iOS / Android)", color: "#059669", authDefault: "local_push", hu: "Közvetlen telefonos értesítés", en: "Direct mobile device alerts" },
  { id: "talkpass", label: "TalkPass (P2P)", color: "#7C3AED", authDefault: "local_push", hu: "Belső Iroh titkosított csevegés", en: "Encrypted P2P internal chat" },
  { id: "mcp", label: "MCP Szerver", color: "#9333EA", authDefault: "mcp_http", hu: "Model Context Protocol eszközök", en: "Model Context Protocol tools" },
  { id: "api", label: "Egyedi REST API", color: "#475569", authDefault: "api_key", hu: "Bearer / API kulcsos integráció", en: "Bearer / API key endpoint" },
  { id: "webhook", label: "Webhook", color: "#EA580C", authDefault: "webhook_url", hu: "Eseményvezérelt HTTP POST", en: "Event HTTP POST hook" },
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

function providerIcon(provider: string, color: string) {
  switch (provider) {
    case "email":
      return <Mail size={18} color={color} />;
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
        ? { mcp_transport: "stdio", mcp_args: "" }
        : providerId === "api" || providerId === "webhook"
        ? { http_method: "POST", http_headers: "{}" }
        : providerId === "email"
        ? { smtp_port: "587" }
        : {};
    setCfgMap(defaultCfg);
    setDraft({
      name: p.label,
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

  return (
    <div className={`vault-view mp-view ${isMobile ? "is-mobile" : ""}`}>
      {/* NotesPass-grade Header */}
      <div className="vault-header mp-header-notes-style">
        <div className="vault-title">
          <span className="mp-title-badge" style={{ background: "rgba(5, 150, 105, 0.14)", color: "#059669" }}>
            <Plug size={20} />
          </span>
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
                        <strong>{p.label}</strong>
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
                            <span className={`pill-badge ${statusClass}`}>{ch.status}</span>
                            {ch.provider === "telegram" && tgChats.length > 0 && (
                              <span className="pill-badge primary">
                                {trf("{0} chat", "{0} chat(s)", [tgChats.length])}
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
                        {ch.provider === "telegram" && (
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
                        {ch.provider === "telegram" && (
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
                {selectedChannel?.provider === "telegram" && (
                  <button
                    type="button"
                    className="btn-sm primary"
                    disabled={syncingInbox}
                    onClick={() => selectedChannel && void handleSyncChannel(selectedChannel.id)}
                  >
                    {syncingInbox ? <Loader2 size={13} className="spin" /> : <RefreshCw size={13} />}
                    <span>{tr("Telegram szinkronizálás", "Sync Telegram")}</span>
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
                          !editingId && PROVIDERS.some((x) => x.label === draft.name)
                            ? pMeta?.label ?? draft.name
                            : draft.name,
                      });
                    }}
                  >
                    {PROVIDERS.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.label}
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
              ) : draft.provider === "slack" ? (
                <div className="sp-surface-card" style={{ gap: 8, padding: 12 }}>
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
                      <span>{tr("Csatorna (#név vagy ID)", "Channel (#name or ID)")}</span>
                      <input
                        className="path-input"
                        value={getStr(cfgMap, "slack_channel")}
                        onChange={(e) => patchCfg({ slack_channel: e.target.value })}
                        placeholder={"#alerts"}
                      />
                    </label>
                  </div>
                  <label className="modal-field" style={{ margin: 0 }}>
                    <span>{tr("Incoming Webhook URL", "Incoming Webhook URL")}</span>
                    <input
                      className="path-input"
                      value={draft.endpoint_url ?? ""}
                      onChange={(e) => setDraft({ ...draft, endpoint_url: e.target.value })}
                      placeholder="https://hooks.slack.com/services/..."
                    />
                  </label>
                  <label className="modal-field" style={{ margin: 0 }}>
                    <span><KeyRound size={12} /> {tr("Slack Bot OAuth Token (xoxb-...)", "Slack Bot OAuth Token (xoxb-...)")}</span>
                    <input
                      type="password"
                      className="path-input"
                      value={draft.secret_value ?? ""}
                      onChange={(e) => setDraft({ ...draft, secret_value: e.target.value })}
                      placeholder={editingId ? tr("Hagyd üresen a meglévő megtartásához", "Leave blank to keep existing") : "xoxb-..."}
                    />
                  </label>
                </div>
              ) : draft.provider === "email" ? (
                <div className="sp-surface-card" style={{ gap: 8, padding: 12 }}>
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
                      <span>{tr("SMTP szerver & port", "SMTP Host & Port")}</span>
                      <div style={{ display: "flex", gap: 6 }}>
                        <input
                          className="path-input"
                          value={draft.endpoint_url ?? ""}
                          onChange={(e) => setDraft({ ...draft, endpoint_url: e.target.value })}
                          placeholder="smtp.ceg.hu"
                        />
                        <input
                          className="path-input"
                          style={{ width: 78 }}
                          value={getStr(cfgMap, "smtp_port", "587")}
                          onChange={(e) => patchCfg({ smtp_port: e.target.value })}
                          placeholder="587"
                        />
                      </div>
                    </label>
                  </div>
                  <div className="mp-modal-2col">
                    <label className="modal-field" style={{ margin: 0 }}>
                      <span>{tr("IMAP szerver (bejövő)", "IMAP Host (Inbound)")}</span>
                      <input
                        className="path-input"
                        value={getStr(cfgMap, "imap_host")}
                        onChange={(e) => patchCfg({ imap_host: e.target.value })}
                        placeholder="imap.ceg.hu"
                      />
                    </label>
                    <label className="modal-field" style={{ margin: 0 }}>
                      <span>{tr("Felhasználónév", "Username")}</span>
                      <input
                        className="path-input"
                        value={getStr(cfgMap, "email_user")}
                        onChange={(e) => patchCfg({ email_user: e.target.value })}
                        placeholder={"bot@ceg.hu"}
                      />
                    </label>
                  </div>
                  <label className="modal-field" style={{ margin: 0 }}>
                    <span><KeyRound size={12} /> {tr("Alkalmazás jelszó / SMTP Secret", "App Password / SMTP Secret")}</span>
                    <input
                      type="password"
                      className="path-input"
                      value={draft.secret_value ?? ""}
                      onChange={(e) => setDraft({ ...draft, secret_value: e.target.value })}
                      placeholder={editingId ? tr("Hagyd üresen a meglévő megtartásához", "Leave blank to keep existing") : "••••••••"}
                    />
                  </label>
                </div>
              ) : draft.provider === "whatsapp" ? (
                <div className="sp-surface-card" style={{ gap: 8, padding: 12 }}>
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
                      <span>{tr("WhatsApp Business ID (WABA)", "WhatsApp Business ID (WABA)")}</span>
                      <input
                        className="path-input"
                        value={getStr(cfgMap, "wa_waba_id")}
                        onChange={(e) => patchCfg({ wa_waba_id: e.target.value })}
                        placeholder="20918472610"
                      />
                    </label>
                  </div>
                  <label className="modal-field" style={{ margin: 0 }}>
                    <span>{tr("Cloud API / Webhook Végpont", "Cloud API / Webhook URL")}</span>
                    <input
                      className="path-input"
                      value={draft.endpoint_url ?? ""}
                      onChange={(e) => setDraft({ ...draft, endpoint_url: e.target.value })}
                      placeholder="https://graph.facebook.com/v20.0/..."
                    />
                  </label>
                  <label className="modal-field" style={{ margin: 0 }}>
                    <span><KeyRound size={12} /> {tr("Permanent Access Token", "Permanent Access Token")}</span>
                    <input
                      type="password"
                      className="path-input"
                      value={draft.secret_value ?? ""}
                      onChange={(e) => setDraft({ ...draft, secret_value: e.target.value })}
                      placeholder={editingId ? tr("Hagyd üresen a meglévő megtartásához", "Leave blank to keep existing") : "EAAG..."}
                    />
                  </label>
                </div>
              ) : draft.provider === "sms" || draft.provider === "call" ? (
                <div className="sp-surface-card" style={{ gap: 8, padding: 12 }}>
                  <div className="mp-modal-2col">
                    <label className="modal-field" style={{ margin: 0 }}>
                      <span>{draft.provider === "call" ? tr("SIP / Hanghívás Szerver", "SIP / Voice Server") : tr("SMS Gateway URL", "SMS Gateway URL")}</span>
                      <input
                        className="path-input"
                        value={draft.endpoint_url ?? ""}
                        onChange={(e) => setDraft({ ...draft, endpoint_url: e.target.value })}
                        placeholder={draft.provider === "call" ? "sip.ceg.hu" : "https://api.sms-gateway.eu/..."}
                      />
                    </label>
                    <label className="modal-field" style={{ margin: 0 }}>
                      <span>{tr("Feladó szám / Account SID", "Sender Number / Account SID")}</span>
                      <input
                        className="path-input"
                        value={getStr(cfgMap, "provider_account_id")}
                        onChange={(e) => patchCfg({ provider_account_id: e.target.value })}
                        placeholder="+36301234567"
                      />
                    </label>
                  </div>
                  <label className="modal-field" style={{ margin: 0 }}>
                    <span><KeyRound size={12} /> {tr("Auth Token / SIP Jelszó", "Auth Token / SIP Password")}</span>
                    <input
                      type="password"
                      className="path-input"
                      value={draft.secret_value ?? ""}
                      onChange={(e) => setDraft({ ...draft, secret_value: e.target.value })}
                      placeholder={editingId ? tr("Hagyd üresen a meglévő megtartásához", "Leave blank to keep existing") : "••••••••"}
                    />
                  </label>
                </div>
              ) : draft.provider === "messenger" ? (
                <div className="sp-surface-card" style={{ gap: 8, padding: 12 }}>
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
                      <span>{tr("Webhook Végpont", "Webhook Endpoint")}</span>
                      <input
                        className="path-input"
                        value={draft.endpoint_url ?? ""}
                        onChange={(e) => setDraft({ ...draft, endpoint_url: e.target.value })}
                        placeholder="https://graph.facebook.com/..."
                      />
                    </label>
                  </div>
                  <label className="modal-field" style={{ margin: 0 }}>
                    <span><KeyRound size={12} /> {tr("Page Access Token", "Page Access Token")}</span>
                    <input
                      type="password"
                      className="path-input"
                      value={draft.secret_value ?? ""}
                      onChange={(e) => setDraft({ ...draft, secret_value: e.target.value })}
                      placeholder={editingId ? tr("Hagyd üresen a meglévő megtartásához", "Leave blank to keep existing") : "••••••••"}
                    />
                  </label>
                </div>
              ) : draft.provider === "mobile_push" ? (
                <div className="sp-surface-card" style={{ gap: 8, padding: 12 }}>
                  <div className="mp-modal-2col">
                    <label className="modal-field" style={{ margin: 0 }}>
                      <span>{tr("Push Topic / Eszköz ID", "Push Topic / Device ID")}</span>
                      <input
                        className="path-input"
                        value={getStr(cfgMap, "push_topic")}
                        onChange={(e) => patchCfg({ push_topic: e.target.value })}
                        placeholder="skillpass-ops-alerts"
                      />
                    </label>
                    <label className="modal-field" style={{ margin: 0 }}>
                      <span>{tr("Push Gateway URL (pl. ntfy / saját)", "Push Gateway URL (e.g. ntfy / self-hosted)")}</span>
                      <input
                        className="path-input"
                        value={draft.endpoint_url ?? ""}
                        onChange={(e) => setDraft({ ...draft, endpoint_url: e.target.value })}
                        placeholder="https://ntfy.ceg.hu/topic"
                      />
                    </label>
                  </div>
                  <label className="modal-field" style={{ margin: 0 }}>
                    <span><KeyRound size={12} /> {tr("Szerver / Push Token (opcionális)", "Server / Push Token (optional)")}</span>
                    <input
                      type="password"
                      className="path-input"
                      value={draft.secret_value ?? ""}
                      onChange={(e) => setDraft({ ...draft, secret_value: e.target.value })}
                      placeholder={editingId ? tr("Hagyd üresen a meglévő megtartásához", "Leave blank to keep existing") : "tk_..."}
                    />
                  </label>
                </div>
              ) : draft.provider === "mcp" ? (
                <div className="sp-surface-card" style={{ gap: 8, padding: 12 }}>
                  <div className="mp-modal-2col">
                    <label className="modal-field" style={{ margin: 0 }}>
                      <span>{tr("MCP Transzport", "MCP Transport")}</span>
                      <select
                        className="path-input"
                        value={getStr(cfgMap, "mcp_transport", "stdio")}
                        onChange={(e) => patchCfg({ mcp_transport: e.target.value })}
                      >
                        <option value="stdio">{tr("Stdio (lokális parancs)", "Stdio (local command)")}</option>
                        <option value="sse">{"SSE (HTTP EventStream)"}</option>
                        <option value="http">{"Streamable HTTP"}</option>
                      </select>
                    </label>
                    <label className="modal-field" style={{ margin: 0 }}>
                      <span>{tr("Parancs vagy MCP URL", "Command or MCP URL")}</span>
                      <input
                        className="path-input"
                        value={draft.endpoint_url ?? ""}
                        onChange={(e) => setDraft({ ...draft, endpoint_url: e.target.value })}
                        placeholder={"npx -y @modelcontextprotocol/server-..."}
                      />
                    </label>
                  </div>
                  <label className="modal-field" style={{ margin: 0 }}>
                    <span>{tr("Argumentumok / Környezet", "Arguments / Args")}</span>
                    <input
                      className="path-input"
                      value={getStr(cfgMap, "mcp_args")}
                      onChange={(e) => patchCfg({ mcp_args: e.target.value })}
                      placeholder={"--workspace /path/to/dir"}
                    />
                  </label>
                  <label className="modal-field" style={{ margin: 0 }}>
                    <span><KeyRound size={12} /> {tr("Bearer Token / Kulcs (opcionális)", "Bearer Token / Key (optional)")}</span>
                    <input
                      type="password"
                      className="path-input"
                      value={draft.secret_value ?? ""}
                      onChange={(e) => setDraft({ ...draft, secret_value: e.target.value })}
                      placeholder={editingId ? tr("Hagyd üresen a meglévő megtartásához", "Leave blank to keep existing") : "••••••••"}
                    />
                  </label>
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
                        <option value="GET">{"GET"}</option>
                      </select>
                    </label>
                    <label className="modal-field" style={{ margin: 0 }}>
                      <span>{tr("Végpont URL", "Endpoint URL")}</span>
                      <input
                        className="path-input"
                        value={draft.endpoint_url ?? ""}
                        onChange={(e) => setDraft({ ...draft, endpoint_url: e.target.value })}
                        placeholder="https://api.ceg.hu/webhook"
                      />
                    </label>
                  </div>
                  <label className="modal-field" style={{ margin: 0 }}>
                    <span><KeyRound size={12} /> {tr("Bearer / Webhook Aláíró Titok", "Bearer / Signing Secret")}</span>
                    <input
                      type="password"
                      className="path-input"
                      value={draft.secret_value ?? ""}
                      onChange={(e) => setDraft({ ...draft, secret_value: e.target.value })}
                      placeholder={editingId ? tr("Hagyd üresen a meglévő megtartásához", "Leave blank to keep existing") : "••••••••"}
                    />
                  </label>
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
