import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  Bell,
  Bot,
  CheckCircle2,
  Cpu,
  Edit3,
  Globe,
  HardDrive,
  Inbox,
  KeyRound,
  LayoutGrid,
  List,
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
  X,
} from "lucide-react";
import { api } from "../api/client";
import { useI18n } from "../i18n/I18nContext";
import type {
  ConnectChannelDto,
  ConnectMessageDto,
  RoleChannelPermsDto,
  RoleDefinitionDto,
  UpsertConnectChannelReq,
} from "../types/api";

interface ConnectPassViewProps {
  isMobile?: boolean;
  onShowToast?: (msg: string) => void;
  onOpenRolePass?: () => void;
}

type ConnectTab = "channels" | "inbox" | "permissions";
type ViewMode = "grid" | "list";

const CACHE_KEY = "sp_connectpass_cache_v1";

const PROVIDERS: Array<{
  id: string;
  label: string;
  color: string;
  authDefault: string;
  hu: string;
  en: string;
}> = [
  { id: "slack", label: "Slack", color: "#4A154B", authDefault: "api_key", hu: "Csapat csatornák & Bot API", en: "Team channels & Bot API" },
  { id: "telegram", label: "Telegram", color: "#0088CC", authDefault: "api_key", hu: "Bot Token & riasztás küldés", en: "Bot Token & instant alerts" },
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
}) => {
  const { tr, trf, bcp47 } = useI18n();
  const [tab, setTab] = useState<ConnectTab>("channels");
  const [viewMode, setViewMode] = useState<ViewMode>("grid");
  const [channels, setChannels] = useState<ConnectChannelDto[]>(() => {
    try {
      const raw = sessionStorage.getItem(CACHE_KEY);
      return raw ? (JSON.parse(raw) as ConnectChannelDto[]) : [];
    } catch {
      return [];
    }
  });
  const [roles, setRoles] = useState<RoleDefinitionDto[]>([]);
  const [loading, setLoading] = useState(channels.length === 0);
  const [errMsg, setErrMsg] = useState<string | null>(null);

  // Add / Edit channel modal
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draft, setDraft] = useState<UpsertConnectChannelReq | null>(null);
  const [savingCh, setSavingCh] = useState(false);

  // Interactive Inbox state
  const [selectedChannelId, setSelectedChannelId] = useState<string>("");
  const [messages, setMessages] = useState<ConnectMessageDto[]>([]);
  const [loadingMsgs, setLoadingMsgs] = useState(false);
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
      if (!selectedChannelId && chs[0]) setSelectedChannelId(chs[0].id);
      try {
        sessionStorage.setItem(CACHE_KEY, JSON.stringify(chs));
      } catch {
        // ignore quota
      }
      setErrMsg(null);
    } catch (e) {
      setErrMsg(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, [selectedChannelId]);

  useEffect(() => {
    void loadChannels();
  }, [loadChannels]);

  const loadMessages = useCallback(
    async (chId: string) => {
      if (!chId) {
        setMessages([]);
        return;
      }
      setLoadingMsgs(true);
      try {
        const list = await api.listConnectMessages(chId, actorRoleId || undefined);
        setMessages(list);
      } catch (e) {
        onShowToast?.(e instanceof Error ? e.message : String(e));
        setMessages([]);
      } finally {
        setLoadingMsgs(false);
      }
    },
    [actorRoleId, onShowToast]
  );

  useEffect(() => {
    if (tab === "inbox" && selectedChannelId) {
      void loadMessages(selectedChannelId);
    }
  }, [tab, selectedChannelId, loadMessages]);

  const openNewProvider = (providerId: string) => {
    const p = PROVIDERS.find((x) => x.id === providerId) ?? PROVIDERS[0];
    setEditingId(null);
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
      config_json: "{}",
    });
  };

  const openEditChannel = (ch: ConnectChannelDto) => {
    setEditingId(ch.id);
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

  const handleSaveChannel = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!draft) return;
    setSavingCh(true);
    try {
      const res = await api.saveConnectChannel(draft, editingId ?? undefined);
      setDraft(null);
      if (res.warning) {
        onShowToast?.(res.warning);
      } else {
        onShowToast?.(tr("Csatorna elmentve a Vaultba", "Channel saved cleanly"));
      }
      await loadChannels();
    } catch (err) {
      onShowToast?.(err instanceof Error ? err.message : String(err));
    } finally {
      setSavingCh(false);
    }
  };

  const handleCompose = async (asStatus: "sent" | "draft") => {
    if (!selectedChannelId || !composeBody.trim()) return;
    try {
      await api.createConnectMessage(selectedChannelId, {
        direction: asStatus === "draft" ? "draft" : "outbound",
        sender_kind: "human",
        sender_label: tr("Kezelő", "Operator"),
        subject: composeSubject.trim(),
        body: composeBody.trim(),
        status: asStatus,
        reply_to_id: replyToId,
        actor_role_id: actorRoleId || undefined,
      });
      setComposeSubject("");
      setComposeBody("");
      setReplyToId("");
      onShowToast?.(
        asStatus === "draft"
          ? tr("Piszkozat elmentve", "Draft saved")
          : tr("Üzenet rögzítve / elküldve", "Message dispatched")
      );
      await loadMessages(selectedChannelId);
    } catch (err) {
      onShowToast?.(err instanceof Error ? err.message : String(err));
    }
  };

  const selectedChannel = useMemo(
    () => channels.find((c) => c.id === selectedChannelId) ?? null,
    [channels, selectedChannelId]
  );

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
                "Kommunikációs csatornák, MCP szerverek, API-k & Webhookok · Vault titkosítás · Helyi vagy felhő szinkron",
                "Channels, MCP servers, APIs & Webhooks · PQ Vault secrets · Local-only or Space Cloud"
              )}
            </p>
          </div>
        </div>
        <div className="vault-actions">
          <button type="button" className="btn-sm primary" onClick={() => openNewProvider("slack")}>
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
                  return (
                    <div key={ch.id} className="mp-sw-row">
                      <div style={{ display: "flex", alignItems: "center", gap: 10, minWidth: 0, flex: 1 }}>
                        {providerIcon(ch.provider, pMeta?.color || "#2563EB")}
                        <div>
                          <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                            <strong>{ch.name}</strong>
                            <span className={`pill-badge ${ch.status === "connected" ? "ok" : "primary"}`}>
                              {ch.status}
                            </span>
                            <span className="pill-badge muted">
                              {ch.sync_scope === "skillpass_space"
                                ? tr("SkillPass.space mentés", "SkillPass Cloud Sync")
                                : tr("Csak lokális (Vault)", "Local Only (Vault)")}
                            </span>
                          </div>
                          <div className="muted-sm">{ch.endpoint_url || ch.provider}</div>
                        </div>
                      </div>
                      <div style={{ display: "flex", gap: 6 }}>
                        <button
                          type="button"
                          className="btn-xs"
                          onClick={async () => {
                            const r = await api.testConnectChannel(ch.id);
                            onShowToast?.(r.detail);
                            await loadChannels();
                          }}
                        >
                          <CheckCircle2 size={12} /> <span>{tr("Teszt", "Test")}</span>
                        </button>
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
                  return (
                    <div
                      key={ch.id}
                      className="sp-surface-card"
                      style={{ borderLeft: `4px solid ${pMeta?.color || "#2563EB"}` }}
                    >
                      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                          {providerIcon(ch.provider, pMeta?.color || "#2563EB")}
                          <strong>{ch.name}</strong>
                        </div>
                        <span className={`pill-badge ${ch.status === "connected" ? "ok" : "primary"}`}>
                          {ch.status}
                        </span>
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
                            <KeyRound size={11} /> {tr("Vault titkosítva", "Vault Encrypted")}
                          </span>
                        )}
                      </div>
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
                          onClick={async () => {
                            const r = await api.testConnectChannel(ch.id);
                            onShowToast?.(r.detail);
                            await loadChannels();
                          }}
                        >
                          <CheckCircle2 size={12} /> <span>{tr("Teszt", "Test")}</span>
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
            )}
          </div>
        ) : tab === "inbox" ? (
          <div className="vault-list">
            <div className="sp-surface-card" style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap" }}>
              <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                <select
                  className="path-input"
                  style={{ width: "auto", minWidth: 190 }}
                  value={selectedChannelId}
                  onChange={(e) => setSelectedChannelId(e.target.value)}
                >
                  <option value="">{tr("— Válassz csatornát —", "— Select channel —")}</option>
                  {channels.map((ch) => (
                    <option key={ch.id} value={ch.id}>
                      {`${ch.name} (${ch.provider})`}
                    </option>
                  ))}
                </select>
                <select
                  className="path-input"
                  style={{ width: "auto", minWidth: 180 }}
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
              <button
                type="button"
                className="btn-xs"
                onClick={() => selectedChannelId && void loadMessages(selectedChannelId)}
              >
                <RefreshCw size={12} />
              </button>
            </div>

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
                <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                  <button
                    type="button"
                    className="btn-sm primary"
                    onClick={() => void handleCompose("sent")}
                  >
                    <Send size={13} /> <span>{tr("Küldés", "Send")}</span>
                  </button>
                  <button
                    type="button"
                    className="btn-sm"
                    onClick={() => void handleCompose("draft")}
                  >
                    <Save size={13} /> <span>{tr("Mentés piszkozatként", "Save Draft")}</span>
                  </button>
                </div>
              </div>
            )}

            {loadingMsgs ? (
              <div className="sp-skeleton" style={{ height: 120 }} />
            ) : messages.length === 0 ? (
              <div className="sp-surface-card muted-sm">
                {tr("Nincs még üzenet ezen a csatornán.", "No messages in this channel yet.")}
              </div>
            ) : (
              messages.map((m) => (
                <div key={m.id} className="sp-surface-card" style={{ gap: 6 }}>
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                    <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                      {m.sender_kind === "agent" ? <Bot size={14} /> : m.direction === "system_alert" ? <Bell size={14} color="#DC2626" /> : <MessageSquare size={14} />}
                      <strong>{m.sender_label || m.sender_kind}</strong>
                      <span className={`pill-badge ${m.status === "draft" ? "danger" : "ok"}`}>{m.status}</span>
                      {m.subject && <strong>· {m.subject}</strong>}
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
                                actor_role_id: actorRoleId || undefined,
                              });
                              onShowToast?.(tr("Piszkozat jóváhagyva és elküldve.", "Draft approved & sent."));
                              await loadMessages(selectedChannelId);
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
                        onClick={() => setReplyToId(m.id)}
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
                            await loadMessages(selectedChannelId);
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
              ))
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

      {/* Add/Edit Channel Modal */}
      {draft && (
        <div className="modal-backdrop" onClick={() => setDraft(null)}>
          <div className="modal-box" style={{ maxWidth: 540 }} onClick={(e) => e.stopPropagation()}>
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
                  <span>{tr("Csatorna neve", "Channel Name")}</span>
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
                    onChange={(e) => setDraft({ ...draft, provider: e.target.value })}
                  >
                    {PROVIDERS.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.label}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              <label className="modal-field">
                <span>{tr("Végpont URL / MCP Parancs / Cím", "Endpoint URL / MCP / Address")}</span>
                <input
                  className="path-input"
                  value={draft.endpoint_url ?? ""}
                  onChange={(e) => setDraft({ ...draft, endpoint_url: e.target.value })}
                  placeholder="https://... vagy smtp.ceg.hu"
                />
              </label>
              <label className="modal-field">
                <span>
                  <KeyRound size={12} /> {tr("API Kulcs / Token / Jelszó (Kvantum Vaultba titkosítva)", "API Key / Token (Encrypted in PQ Vault)")}
                </span>
                <input
                  type="password"
                  className="path-input"
                  value={draft.secret_value ?? ""}
                  onChange={(e) => setDraft({ ...draft, secret_value: e.target.value })}
                  placeholder={editingId ? tr("Hagyd üresen a meglévő megtartásához", "Leave blank to keep existing secret") : "••••••••"}
                />
              </label>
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
                      await loadMessages(selectedChannelId);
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
