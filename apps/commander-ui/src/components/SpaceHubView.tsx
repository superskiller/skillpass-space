import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Cloud,
  Copy,
  Download,
  Edit3,
  ExternalLink,
  Eye,
  FolderKanban,
  FolderOpen,
  LifeBuoy,
  Link2,
  Newspaper,
  Plus,
  QrCode,
  RefreshCw,
  Share2,
  ShieldCheck,
  Sparkles,
  Trash2,
  Users,
  X,
} from "lucide-react";
import { api, getLocalShareUrl, openExternalBrowserUrl } from "../api/client";
import { FolderPickerModal } from "./FolderPickerModal";
import { ModuleSkeleton } from "./ModuleSkeleton";
import { AdvancedDisclosure } from "./AdvancedDisclosure";
import { KitCard, KitEmptyState, KitOptionToggleCard, KitTruncate } from "./DesignKit";
import { AppIconBadge } from "../utils/appIcons";
import { renderQrPngDataUrl } from "../utils/qrCode";
import { readViewCache, writeViewCache } from "../utils/viewCache";
import { useI18n } from "../i18n/I18nContext";
import type {
  ContactDto,
  HubTabId,
  NewsFeedResponseDto,
  SecurityScanDto,
  ShareLinkDto,
  TicketDto,
} from "../types/api";

interface SpaceHubViewProps {
  activeTab: HubTabId;
  onChangeTab: (tab: HubTabId) => void;
  isAuthenticated: boolean;
  onStartLogin: () => void;
  pendingShareUri?: string | null;
  activeLocalUri?: string;
  onSendArticleToProject?: (title: string, url: string) => void;
  onStartTalkWithContact?: (name: string) => void;
  onOpenContactsPass?: () => void;
  onShowToast: (msg: string) => void;
}

export const SpaceHubView: React.FC<SpaceHubViewProps> = ({
  activeTab,
  onChangeTab,
  isAuthenticated,
  onStartLogin,
  pendingShareUri,
  activeLocalUri,
  onSendArticleToProject,
  onStartTalkWithContact,
  onOpenContactsPass,
  onShowToast,
}) => {
  const { t, tr, trf } = useI18n();
  const [pickerTarget, setPickerTarget] = useState<"share" | "scan" | null>(null);

  const hubCache = useMemo(
    () =>
      readViewCache<{
        shares: ShareLinkDto[];
        contacts: ContactDto[];
        tickets: TicketDto[];
        news: NewsFeedResponseDto | null;
      }>("spacehub_v1"),
    []
  );
  // SharePass
  const [shares, setShares] = useState<ShareLinkDto[]>(() => hubCache?.shares ?? []);
  const [shareUri, setShareUri] = useState(pendingShareUri || "");
  const [sharePerm, setSharePerm] = useState<"download" | "view" | "edit">("download");
  const [shareMaxDl, setShareMaxDl] = useState(0);
  const [sharePublishCloud, setSharePublishCloud] = useState(true);
  const [shareRequireLogin, setShareRequireLogin] = useState(false);
  const [shareExpiresHours, setShareExpiresHours] = useState(168);
  const [creatingShare, setCreatingShare] = useState(false);
  const [qrPreview, setQrPreview] = useState<{ name: string; url: string; dataUrl: string } | null>(null);

  useEffect(() => {
    if (pendingShareUri) {
      setShareUri(pendingShareUri);
    }
  }, [pendingShareUri]);

  // ContactsPass
  const [contacts, setContacts] = useState<ContactDto[]>(() => hubCache?.contacts ?? []);
  const [contactFilter, setContactFilter] = useState("all");
  const [cntName, setCntName] = useState("");
  const [cntEmail, setCntEmail] = useState("");
  const [cntPhone, setCntPhone] = useState("");
  const [cntRole, setCntRole] = useState("colleague");

  // TicketsPass
  const [tickets, setTickets] = useState<TicketDto[]>(() => hubCache?.tickets ?? []);
  const [tktTitle, setTktTitle] = useState("");
  const [tktBody, setTktBody] = useState("");
  const [tktPriority, setTktPriority] = useState<"low" | "medium" | "high">("medium");

  // NewsPass
  const [news, setNews] = useState<NewsFeedResponseDto | null>(() => hubCache?.news ?? null);
  const [newsLoading, setNewsLoading] = useState(false);
  const [hubLoading, setHubLoading] = useState(!hubCache);
  const hasHubCacheRef = useRef<boolean>(Boolean(hubCache));

  // Cloud / Security scanner
  const [scanUri, setScanUri] = useState(activeLocalUri || "");
  const [scanResult, setScanResult] = useState<SecurityScanDto | null>(null);

  useEffect(() => {
    if (pendingShareUri) setShareUri(pendingShareUri);
  }, [pendingShareUri]);

  const refreshTab = useCallback(async () => {
    if (!hasHubCacheRef.current) setHubLoading(true);
    try {
      const prev = readViewCache<{
        shares: ShareLinkDto[];
        contacts: ContactDto[];
        tickets: TicketDto[];
        news: NewsFeedResponseDto | null;
      }>("spacehub_v1") ?? { shares: [], contacts: [], tickets: [], news: null };
      if (activeTab === "sharepass") {
        const res = await api.listShareLinks();
        setShares(res);
        writeViewCache("spacehub_v1", { ...prev, shares: res });
      } else if (activeTab === "contactspass") {
        const res = await api.listContacts();
        setContacts(res);
        writeViewCache("spacehub_v1", { ...prev, contacts: res });
      } else if (activeTab === "ticketspass") {
        const res = await api.listTickets();
        setTickets(res);
        writeViewCache("spacehub_v1", { ...prev, tickets: res });
      } else if (activeTab === "newspass") {
        if (!prev.news) setNewsLoading(true);
        const res = await api.fetchAiBootcampNews();
        setNews(res);
        setNewsLoading(false);
        writeViewCache("spacehub_v1", { ...prev, news: res });
      }
      hasHubCacheRef.current = true;
    } catch (e) {
      setNewsLoading(false);
      onShowToast(String(e));
    } finally {
      setHubLoading(false);
    }
  }, [activeTab, onShowToast]);

  useEffect(() => {
    refreshTab();
  }, [refreshTab]);

  return (
    <div className="superapp-page">
      <div className="superapp-header">
        <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
          <AppIconBadge appId="hub" size="lg" />
          <div>
            <h2>SkillPass Space Hub</h2>
            <div className="muted-sm">
              SharePass · ContactsPass · TicketsPass · NewsPass (aibootcamp.hu) · SkillPass.space
            </div>
          </div>
        </div>
        <div className="sp-pill-tabs">
          <button
            type="button"
            className={`seg-btn ${activeTab === "sharepass" ? "active" : ""}`}
            onClick={() => onChangeTab("sharepass")}
          >
            <Share2 size={13} /> SharePass
          </button>
          <button
            type="button"
            className={`seg-btn ${activeTab === "contactspass" ? "active" : ""}`}
            onClick={() => {
              if (onOpenContactsPass) {
                onOpenContactsPass();
              } else {
                onChangeTab("contactspass");
              }
            }}
          >
            <Users size={13} /> ContactsPass ↗
          </button>
          <button
            type="button"
            className={`seg-btn ${activeTab === "ticketspass" ? "active" : ""}`}
            onClick={() => onChangeTab("ticketspass")}
          >
            <LifeBuoy size={13} /> TicketsPass
          </button>
          <button
            type="button"
            className={`seg-btn ${activeTab === "newspass" ? "active" : ""}`}
            onClick={() => onChangeTab("newspass")}
          >
            <Newspaper size={13} /> NewsPass
          </button>
          <button
            type="button"
            className={`seg-btn ${activeTab === "cloud" ? "active" : ""}`}
            onClick={() => onChangeTab("cloud")}
          >
            <Cloud size={13} /> {tr("Space & Védelem", "Space & Security")}
          </button>
        </div>
      </div>

      {hubLoading && activeTab === "sharepass" && shares.length === 0 ? (
        <ModuleSkeleton variant="dashboard" />
      ) : activeTab === "sharepass" && (
        <div className="hub-stack">
          {/* Summary KPI Cards */}
          <div className="sp-wiz-hero-grid-3">
            <KitCard accentColor="#10b981" padding="12px 14px">
              <div className="muted-sm">{tr("Aktív megosztások", "Active Shares")}</div>
              <strong style={{ fontSize: 22 }}>
                {shares.filter((s) => !s.revoked).length}
              </strong>
            </KitCard>
            <KitCard accentColor="#2563eb" padding="12px 14px">
              <div className="muted-sm">{tr("Összes letöltés", "Total Downloads")}</div>
              <strong style={{ fontSize: 22 }}>
                {shares.reduce((sum, s) => sum + (s.download_count || 0), 0)}
              </strong>
            </KitCard>
            <KitCard accentColor="#7c3aed" padding="12px 14px">
              <div className="muted-sm">{tr("Biztonságos csatornák", "Secure Channels")}</div>
              <strong style={{ fontSize: 13.5, display: "flex", alignItems: "center", gap: 6, marginTop: 4 }}>
                <ShieldCheck size={15} color="#7c3aed" />
                <span>{"shr.skillpass.space + LAN P2P"}</span>
              </strong>
            </KitCard>
          </div>

          {/* Guided 3-Step Share Studio */}
          <form
            className="sp-surface-card"
            style={{ borderLeft: "3px solid #2563eb", gap: 14 }}
            onSubmit={async (e) => {
              e.preventDefault();
              if (!shareUri.trim() || creatingShare) return;
              setCreatingShare(true);
              try {
                const created = await api.createShareLink({
                  target_uri: shareUri.trim(),
                  permission: sharePerm,
                  max_downloads: shareMaxDl,
                  expires_in_hours: shareExpiresHours,
                  publish_cloud: sharePublishCloud,
                  require_skillpass_login: sharePublishCloud ? shareRequireLogin : false,
                });
                setShares((prev) => [created, ...prev]);
                setShareUri("");
                if (created.cloud_published && created.public_url) {
                  onShowToast(
                    trf("Publikus shr.skillpass.space link kész: {0}", "Public shr.skillpass.space link ready: {0}", [
                      created.public_url,
                    ])
                  );
                } else if (created.cloud_error) {
                  onShowToast(
                    trf("Helyi LAN link kész (felhős megjegyzés: {0})", "Local LAN link ready (cloud note: {0})", [
                      created.cloud_error,
                    ])
                  );
                } else {
                  onShowToast(tr("Helyi LAN megosztási link létrehozva.", "Local LAN share link created."));
                }
              } catch (err) {
                onShowToast(String(err));
              } finally {
                setCreatingShare(false);
              }
            }}
          >
            <div>
              <h4 style={{ margin: 0, fontSize: 15 }}>
                {tr(
                  "Új biztonságos fájlmegosztás — 3 egyszerű lépésben",
                  "Create a Secure File Share — in 3 Simple Steps"
                )}
              </h4>
              <div className="muted-sm" style={{ marginTop: 2 }}>
                {tr(
                  "Válassz fájlt, állítsd be mit tehet a fogadó, és másolhatod is a linket vagy a QR kódot.",
                  "Pick a file, choose recipient permissions, and copy the link or QR code."
                )}
              </div>
            </div>

            {/* Step 1: Pick file */}
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              <span className="sp-field-label">
                {tr("1. Melyik fájlt vagy mappát osztod meg?", "1. Which file or folder are you sharing?")}
              </span>
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
                <input
                  required
                  value={shareUri}
                  onChange={(e) => setShareUri(e.target.value)}
                  placeholder={tr("Válassz fájlt a Tallózás gombbal...", "Select a file using Browse...")}
                  style={{ flex: "1 1 240px", minWidth: 0 }}
                />
                <button
                  type="button"
                  className="btn-sm"
                  onClick={() => setPickerTarget("share")}
                >
                  <FolderOpen size={14} /> {t("picker.browse")}
                </button>
              </div>
            </div>

            {/* Step 2: Visual Permission Cards */}
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              <span className="sp-field-label">
                {tr("2. Mit tehet az, aki megnyitja a linket?", "2. What can recipients do?")}
              </span>
              <div className="sp-perm-grid">
                {(
                  [
                    {
                      id: "view" as const,
                      icon: <Eye size={16} color="#0ea5e9" />,
                      title: tr("Csak megtekintés", "View Only"),
                      desc: tr("Böngészőben megnézhető, módosítás nélkül.", "Preview in browser without editing."),
                    },
                    {
                      id: "download" as const,
                      icon: <Download size={16} color="#10b981" />,
                      title: tr("Letöltés engedélyezve", "Allow Download"),
                      desc: tr("A fájl biztonságosan lementhető.", "Recipient can save a copy safely."),
                    },
                    {
                      id: "edit" as const,
                      icon: <Edit3 size={16} color="#7c3aed" />,
                      title: tr("Szerkeszthető", "Editable"),
                      desc: tr("Közös munkához, módosításokkal.", "Collaborative editing allowed."),
                    },
                  ]
                ).map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    className={`sp-perm-card${sharePerm === opt.id ? " active" : ""}`}
                    onClick={() => setSharePerm(opt.id)}
                  >
                    <span className="sp-kit-icon-badge sm" style={{ background: "var(--panel-alt)" }}>
                      {opt.icon}
                    </span>
                    <strong style={{ fontSize: 13 }}>{opt.title}</strong>
                    <span className="muted-sm" style={{ lineHeight: 1.35 }}>{opt.desc}</span>
                  </button>
                ))}
              </div>
            </div>

            {/* Step 3: Delivery, Security & Limits */}
            <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
              <span className="sp-field-label">
                {tr("3. Megosztás módja, biztonság & limitek", "3. Delivery Mode, Security & Limits")}
              </span>
              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(260px, 1fr))", gap: 10 }}>
                <KitOptionToggleCard
                  checked={sharePublishCloud}
                  onChange={setSharePublishCloud}
                  icon={<Cloud size={15} />}
                  iconBg="rgba(37,99,235,0.12)"
                  iconColor="#2563eb"
                  title={tr("Publikus shr.skillpass.space (+ LAN)", "Public shr.skillpass.space (+ LAN)")}
                  description={tr(
                    "Feltölti az EU S3 tárba (max. 50 MB, mappából ZIP), így bárhonnan megnyitható. A fogadónak ajánlja a SkillPass.ID belépést.",
                    "Uploads to EU S3 (max 50 MB, folders zipped) for access anywhere. Recommends SkillPass.ID login to recipients."
                  )}
                />
                {sharePublishCloud && (
                  <KitOptionToggleCard
                    checked={shareRequireLogin}
                    onChange={setShareRequireLogin}
                    icon={<ShieldCheck size={15} />}
                    iconBg="rgba(16,185,129,0.12)"
                    iconColor="#10b981"
                    title={tr("Kötelező SkillPass.ID belépés", "Require SkillPass.ID Login")}
                    description={tr(
                      "Bekapcsolva csak belépett SkillPass.ID felhasználó töltheti le, és automatikusan a fiókjához társítjuk.",
                      "When ON, only signed-in SkillPass.ID users can download and save it to their account."
                    )}
                  />
                )}
              </div>
              <div className="sp-toolbar-wrap" style={{ justifyContent: "space-between" }}>
                <div className="sp-toolbar-wrap">
                  <div className="sp-filter-bar">
                    {[
                      { val: 0, lbl: tr("Korlátlan", "Unlimited") },
                      { val: 1, lbl: tr("1× egyszeri", "1× Once") },
                      { val: 5, lbl: "5×" },
                      { val: 25, lbl: "25×" },
                    ].map((p) => (
                      <button
                        key={p.val}
                        type="button"
                        className={`sp-filter-pill${shareMaxDl === p.val ? " active" : ""}`}
                        onClick={() => setShareMaxDl(p.val)}
                      >
                        {p.lbl}
                      </button>
                    ))}
                  </div>
                  <div className="sp-filter-bar">
                    {[
                      { val: 24, lbl: tr("24 óra", "24h") },
                      { val: 168, lbl: tr("7 nap", "7d") },
                      { val: 720, lbl: tr("30 nap", "30d") },
                    ].map((ex) => (
                      <button
                        key={ex.val}
                        type="button"
                        className={`sp-filter-pill${shareExpiresHours === ex.val ? " active" : ""}`}
                        onClick={() => setShareExpiresHours(ex.val)}
                      >
                        {ex.lbl}
                      </button>
                    ))}
                  </div>
                </div>
                <button
                  type="submit"
                  className="btn-primary"
                  disabled={creatingShare}
                  style={{ height: 38, padding: "0 18px" }}
                >
                  {creatingShare ? <RefreshCw size={14} className="spin" /> : <Link2 size={14} />}{" "}
                  {creatingShare
                    ? tr("Feltöltés & link készítés…", "Uploading & creating link…")
                    : tr("Biztonságos link létrehozása", "Create Secure Link")}
                </button>
              </div>
              <AdvancedDisclosure
                title={tr("Bővebben / Egyedi letöltési szám", "More / Custom Download Limit")}
              >
                <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
                  <label className="muted-sm" style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
                    <span>{tr("Max. letöltések (0 = korlátlan):", "Max downloads (0 = unlimited):")}</span>
                    <input
                      type="number"
                      min={0}
                      value={shareMaxDl}
                      onChange={(e) => setShareMaxDl(Math.max(0, Number(e.target.value) || 0))}
                      style={{ width: 110 }}
                    />
                  </label>
                </div>
              </AdvancedDisclosure>
            </div>
          </form>

          {/* QR Code Preview Drawer */}
          {qrPreview && (
            <KitCard accentColor="#7c3aed" padding="14px 16px">
              <div style={{ display: "flex", alignItems: "center", gap: 16, flexWrap: "wrap" }}>
                <img
                  src={qrPreview.dataUrl}
                  alt={qrPreview.name}
                  style={{ width: 112, height: 112, borderRadius: 8, border: "1px solid var(--border)", background: "#fff", padding: 4 }}
                />
                <div style={{ flex: 1, minWidth: 180 }}>
                  <strong className="sp-ellipsis" title={qrPreview.name}>{qrPreview.name}</strong>
                  <div className="muted-sm" style={{ marginTop: 4, wordBreak: "break-all" }}>
                    <code>{qrPreview.url}</code>
                  </div>
                  <div style={{ display: "flex", gap: 8, marginTop: 10, flexWrap: "wrap" }}>
                    <button
                      type="button"
                      className="btn-sm"
                      onClick={() => {
                        navigator.clipboard?.writeText(qrPreview.url);
                        onShowToast(tr("Link másolva.", "Link copied."));
                      }}
                    >
                      <Copy size={13} /> {tr("Link másolása", "Copy Link")}
                    </button>
                    <button
                      type="button"
                      className="btn-sm"
                      onClick={() => setQrPreview(null)}
                    >
                      <X size={13} /> {tr("Bezárás", "Close")}
                    </button>
                  </div>
                </div>
              </div>
            </KitCard>
          )}

          {/* Active & Past Shares List */}
          <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            <strong style={{ fontSize: 14 }}>
              {tr("Aktív & korábbi megosztások", "Active & Past Shares")} ({shares.length})
            </strong>
            {shares.length === 0 ? (
              <KitEmptyState
                icon={<Share2 size={18} />}
                title={tr("Még nincs aktív megosztás", "No shares yet")}
                description={tr(
                  "Válassz ki egy fájlt fent a Tallózás gombbal, és generálj egy biztonságos linket vagy QR kódot.",
                  "Pick a file above using Browse to generate your first secure link or QR code."
                )}
              />
            ) : (
              shares.map((s) => {
                const isLiveCloud = Boolean(s.cloud_published && s.public_url);
                return (
                <KitCard
                  key={s.id}
                  accentColor={s.revoked ? "#64748b" : isLiveCloud ? "#10b981" : "#f59e0b"}
                  padding="12px 14px"
                >
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
                    <div style={{ flex: "1 1 240px", minWidth: 0 }}>
                      <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                        <KitTruncate text={s.target_name} as="strong" style={{ fontSize: 13.5 }} />
                        <span className={`pill-badge ${s.revoked ? "warn" : "ok"}`}>
                          {s.revoked ? tr("Visszavonva", "Revoked") : tr("Aktív", "Active")}
                        </span>
                        {isLiveCloud ? (
                          <span className="pill-badge ok">
                            {tr("✓ shr.skillpass.space élő", "✓ shr.skillpass.space live")}
                          </span>
                        ) : (
                          <span className="pill-badge warn">
                            {tr("Helyi LAN", "Local LAN")}
                          </span>
                        )}
                        {s.require_skillpass_login && (
                          <span className="pill-badge">
                            {tr("SkillPass.ID védett", "SkillPass.ID gated")}
                          </span>
                        )}
                        <span className="pill-badge">{s.permission}</span>
                        <span className="muted-sm">
                          {tr("Letöltések:", "Downloads:")} <strong>{s.download_count}</strong>
                          {s.max_downloads > 0 ? `/${s.max_downloads}` : ""}
                        </span>
                      </div>
                      {isLiveCloud ? (
                        <div className="muted-sm sp-ellipsis" title={s.public_url} style={{ marginTop: 3 }}>
                          <code>{s.public_url}</code>
                        </div>
                      ) : s.cloud_error ? (
                        <div className="muted-sm" style={{ marginTop: 4, color: "#b45309", lineHeight: 1.35 }}>
                          {s.cloud_error}
                        </div>
                      ) : (
                        <div className="muted-sm" style={{ marginTop: 3 }}>
                          <code>/s/{s.slug}</code>
                        </div>
                      )}
                    </div>
                    <div className="sp-toolbar-wrap">
                      {isLiveCloud && (
                        <button
                          type="button"
                          className="btn-sm primary"
                          onClick={() => {
                            navigator.clipboard?.writeText(s.public_url);
                            onShowToast(
                              tr("shr.skillpass.space link másolva.", "shr.skillpass.space link copied.")
                            );
                          }}
                        >
                          <Copy size={13} /> shr.link
                        </button>
                      )}
                      <button
                        type="button"
                        className="btn-sm"
                        onClick={async () => {
                          const localUrl = await getLocalShareUrl(s.slug);
                          navigator.clipboard?.writeText(localUrl);
                          onShowToast(
                            tr(
                              "Közvetlen helyi letöltő link másolva.",
                              "Direct local download link copied."
                            )
                          );
                        }}
                      >
                        LAN /s/{s.slug}
                      </button>
                      <button
                        type="button"
                        className="btn-sm"
                        onClick={async () => {
                          try {
                            const url = isLiveCloud ? s.public_url : await getLocalShareUrl(s.slug);
                            const dataUrl = renderQrPngDataUrl(url, 260, 4);
                            setQrPreview({ name: s.target_name, url, dataUrl });
                          } catch (err) {
                            onShowToast(String(err));
                          }
                        }}
                      >
                        <QrCode size={13} /> {"QR"}
                      </button>
                      {!s.revoked && (
                        <button
                          type="button"
                          className="btn-sm danger"
                          onClick={async () => {
                            await api.revokeShareLink(s.id);
                            setShares((prev) =>
                              prev.map((x) => (x.id === s.id ? { ...x, revoked: true } : x))
                            );
                          }}
                        >
                          {tr("Visszavonás", "Revoke")}
                        </button>
                      )}
                    </div>
                  </div>
                </KitCard>
                );
              })
            )}
          </div>
        </div>
      )}

      {activeTab === "contactspass" && (
        <div className="hub-stack">
          <form
            className="drive-detail-card"
            onSubmit={async (e) => {
              e.preventDefault();
              if (!cntName.trim()) return;
              const c = await api.upsertContact({
                name: cntName.trim(),
                email: cntEmail.trim(),
                phone: cntPhone.trim(),
                role_tag: cntRole,
              });
              setContacts((prev) => [c, ...prev]);
              setCntName("");
              setCntEmail("");
              setCntPhone("");
            }}
          >
            <h4>
              {tr(
                "Új kapcsolat felvétele (munkatárs, ügyfél, beszállító, ismerős)",
                "Add Contact (colleague, client, supplier, friend)"
              )}
            </h4>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 8 }}>
              <input
                required
                value={cntName}
                onChange={(e) => setCntName(e.target.value)}
                placeholder={tr("Név*", "Name*")}
              />
              <input
                value={cntEmail}
                onChange={(e) => setCntEmail(e.target.value)}
                placeholder="Email"
              />
              <input
                value={cntPhone}
                onChange={(e) => setCntPhone(e.target.value)}
                placeholder={tr("Telefon", "Phone")}
              />
              <select value={cntRole} onChange={(e) => setCntRole(e.target.value)}>
                <option value="colleague">{tr("Munkatárs", "Colleague")}</option>
                <option value="client">{tr("Ügyfél", "Client")}</option>
                <option value="supplier">{tr("Beszállító", "Supplier")}</option>
                <option value="friend">{tr("Ismerős", "Friend")}</option>
              </select>
              <button type="submit" className="btn-primary">
                <Plus size={14} /> {tr("Hozzáadás", "Add")}
              </button>
            </div>
          </form>

          <div className="drive-detail-card">
            <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginBottom: 10 }}>
              {[
                { id: "all", label: tr("Mind", "All") },
                { id: "colleague", label: tr("Munkatársak", "Colleagues") },
                { id: "client", label: tr("Ügyfelek", "Clients") },
                { id: "supplier", label: tr("Beszállítók", "Suppliers") },
                { id: "device_peer", label: tr("Gépek / Meghajtók", "Machines / Drives") },
              ].map((f) => (
                <button
                  key={f.id}
                  type="button"
                  className={`seg-btn ${contactFilter === f.id ? "active" : ""}`}
                  onClick={() => setContactFilter(f.id)}
                >
                  {f.label}
                </button>
              ))}
            </div>
            {contacts
              .filter((c) => contactFilter === "all" || c.role_tag === contactFilter)
              .map((c) => (
                <div key={c.id} className="prj-list-row">
                  <div style={{ flex: 1 }}>
                    <strong>{c.name}</strong>{" "}
                    <span className="pill-badge">{c.role_tag}</span>{" "}
                    <span className="pill-badge">{c.source}</span>
                    <div className="muted-sm">
                      {[c.email, c.phone, c.company, c.notes].filter(Boolean).join(" · ")}
                    </div>
                  </div>
                  {onStartTalkWithContact && (
                    <button
                      type="button"
                      className="btn-sm"
                      onClick={() => onStartTalkWithContact(c.name)}
                    >
                      {tr("Beszélgetés indítása", "Start Chat")}
                    </button>
                  )}
                  {c.source === "manual" && (
                    <button
                      type="button"
                      className="icon-btn"
                      onClick={async () => {
                        await api.deleteContact(c.id);
                        setContacts((prev) => prev.filter((x) => x.id !== c.id));
                      }}
                    >
                      <Trash2 size={14} />
                    </button>
                  )}
                </div>
              ))}
          </div>
        </div>
      )}

      {activeTab === "ticketspass" && (
        <div className="hub-stack">
          <div className="drive-detail-card" style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 10 }}>
            <div>
              <h4>{tr("SkillPass.ID Hibajegyek & Visszajelzés", "SkillPass.ID Tickets & Feedback")}</h4>
              <div className="muted-sm">
                {isAuthenticated
                  ? tr(
                      "Bejelentkezve: a jegyek közvetlenül a SkillPass.ID fiókodban is megnyithatók.",
                      "Signed in: tickets can also be opened directly inside your SkillPass.ID account."
                    )
                  : tr(
                      "Nincs SkillPass.ID belépés — a visszajelzés GitHub Issue-ként is elküldhető.",
                      "Not signed in to SkillPass.ID — feedback can also be submitted as a GitHub Issue."
                    )}
              </div>
            </div>
            <div style={{ display: "flex", gap: 8 }}>
              <button
                type="button"
                className="btn-primary"
                onClick={() =>
                  openExternalBrowserUrl(
                    isAuthenticated
                      ? `https://skillpass.id/${tr("hu", "en")}/account/tickets/add`
                      : "https://github.com/superskiller/skillpass-space/issues/new"
                  )
                }
              >
                <ExternalLink size={14} />
                <span>
                  {isAuthenticated
                    ? tr("Új Ticket a SkillPass.ID-n", "New Ticket on SkillPass.ID")
                    : tr("Visszajelzés GitHubon", "Feedback on GitHub")}
                </span>
              </button>
              {isAuthenticated && (
                <button
                  type="button"
                  className="btn-sm"
                  onClick={() =>
                    openExternalBrowserUrl(
                      `https://skillpass.id/${tr("hu", "en")}/account/tickets`
                    )
                  }
                >
                  {tr("Saját jegyeim megtekintése", "View My Tickets")}
                </button>
              )}
            </div>
          </div>

          <form
            className="drive-detail-card"
            onSubmit={async (e) => {
              e.preventDefault();
              if (!tktTitle.trim()) return;
              const t = await api.createTicket({
                title: tktTitle.trim(),
                body: tktBody.trim(),
                priority: tktPriority,
              });
              setTickets((prev) => [t, ...prev]);
              setTktTitle("");
              setTktBody("");
            }}
          >
            <h4>{tr("Helyi Ticket piszkozat & nyomon követés", "Local Ticket Draft & Tracking")}</h4>
            <div style={{ display: "flex", gap: 8, marginTop: 8, flexWrap: "wrap" }}>
              <input
                required
                value={tktTitle}
                onChange={(e) => setTktTitle(e.target.value)}
                placeholder={tr("Hibajegy vagy ötlet tárgya...", "Ticket or idea subject...")}
                style={{ flex: 2 }}
              />
              <select
                value={tktPriority}
                onChange={(e) => setTktPriority(e.target.value as "low" | "medium" | "high")}
              >
                <option value="low">{tr("Alacsony", "Low")}</option>
                <option value="medium">{tr("Közepes", "Medium")}</option>
                <option value="high">{tr("Magas", "High")}</option>
              </select>
              <button type="submit" className="btn-primary">
                {tr("Rögzítés", "Submit")}
              </button>
            </div>
            <textarea
              rows={2}
              value={tktBody}
              onChange={(e) => setTktBody(e.target.value)}
              placeholder={tr("Részletek, lépések...", "Details, steps...")}
              style={{ width: "100%", marginTop: 8 }}
            />
          </form>

          <div className="drive-detail-card">
            {tickets.map((t) => (
              <div key={t.id} className="prj-list-row">
                <div style={{ flex: 1 }}>
                  <strong>{t.title}</strong> <span className="pill-badge">{t.status}</span>{" "}
                  <span className="pill-badge">{t.priority}</span>
                  {t.body && <div className="muted-sm">{t.body}</div>}
                </div>
                <button
                  type="button"
                  className="btn-sm"
                  onClick={() => openExternalBrowserUrl(t.external_url)}
                >
                  <ExternalLink size={12} /> {tr("Megnyitás", "Open")}
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      {activeTab === "newspass" && (
        <div className="hub-stack">
          <div className="drive-detail-card" style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
            <div>
              <h4>
                {tr(
                  "NewsPass — AIBootcamp.hu Legfrissebb Cikkek",
                  "NewsPass — Latest Articles from AIBootcamp.hu"
                )}
              </h4>
              <div className="muted-sm">
                {news?.note ||
                  tr(
                    "Élő hírfolyam a https://aibootcamp.hu/cikkek/ oldalról",
                    "Live feed from https://aibootcamp.hu/cikkek/"
                  )}
              </div>
            </div>
            <button type="button" className="btn-sm" onClick={refreshTab} disabled={newsLoading}>
              <RefreshCw size={13} /> {tr("Frissítés", "Refresh")}
            </button>
          </div>
          <div className="news-grid">
            {(news?.articles || []).map((a) => (
              <div key={a.slug} className="drive-detail-card news-card">
                <span className="pill-badge">{a.source}</span>
                <h4 style={{ marginTop: 6 }}>{a.title}</h4>
                <p className="muted-sm">{a.excerpt}</p>
                <div style={{ display: "flex", gap: 6, marginTop: "auto" }}>
                  <button
                    type="button"
                    className="btn-sm primary"
                    onClick={() => openExternalBrowserUrl(a.url)}
                  >
                    <ExternalLink size={13} /> {tr("Elolvasom", "Read Article")}
                  </button>
                  {onSendArticleToProject && (
                    <button
                      type="button"
                      className="btn-sm"
                      onClick={() => onSendArticleToProject(a.title, a.url)}
                    >
                      <FolderKanban size={13} /> {tr("ProjectPass-ba", "To ProjectPass")}
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {activeTab === "cloud" && (
        <div className="hub-stack">
          {!isAuthenticated && (
            <div className="wizard-auth-promo">
              <div>
                <strong>
                  {tr(
                    "Kösd össze a SkillPass.ID fiókodat a Space ökoszisztémához!",
                    "Connect your SkillPass.ID account to the Space ecosystem!"
                  )}
                </strong>
                <div className="muted-sm">
                  {tr(
                    "Kollaboratív szerkesztés, beállítások mentése, token alapú számítási & tárhely megosztás és támogatási jegyek.",
                    "Collaborative editing, synced settings, token-based compute & storage sharing, and support tickets."
                  )}
                </div>
              </div>
              <button type="button" className="btn-primary" onClick={onStartLogin}>
                <Sparkles size={14} /> {tr("Belépés SkillPass.ID-vel", "Sign in with SkillPass.ID")}
              </button>
            </div>
          )}

          <div className="drive-detail-card">
            <h4>
              <ShieldCheck size={16} />{" "}
              {tr(
                "Helyi Vírus-, Szignatúra- & 3-2-1 Katalógus Ellenőrző",
                "Local Malware, Signature & 3-2-1 Catalog Scanner"
              )}
            </h4>
            <div style={{ display: "flex", gap: 8, marginTop: 8 }}>
              <input
                value={scanUri}
                onChange={(e) => setScanUri(e.target.value)}
                placeholder={tr("local:///útvonal/ellenőrzendő_fájl", "local:///path/to/file")}
                style={{ flex: 1 }}
              />
              <button
                type="button"
                className="btn-sm"
                onClick={() => setPickerTarget("scan")}
              >
                <FolderOpen size={13} /> {t("picker.browse")}
              </button>
              <button
                type="button"
                className="btn-primary"
                onClick={async () => {
                  if (!scanUri.trim()) return;
                  setScanResult(await api.securityScan(scanUri.trim()));
                }}
              >
                {tr("Fájl vizsgálata", "Scan File")}
              </button>
            </div>
            {scanResult && (
              <div style={{ marginTop: 10 }}>
                <strong>
                  {scanResult.name} — {scanResult.status.toUpperCase()} ({scanResult.copy_count}{" "}
                  {tr("példány", "copies")})
                </strong>
                {scanResult.checks.map((c) => (
                  <div key={c.key} className="muted-sm">
                    [{c.status}] {c.label}: {c.detail}
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="drive-detail-card">
            <h4>
              {tr(
                "SkillPass.space Felhő, S3 Bucket & Token Ökoszisztéma (Előfizetéses felhő réteg)",
                "SkillPass.space Cloud, S3 Bucket & Token Ecosystem (Subscription Cloud Tier)"
              )}
            </h4>
            <p className="muted-sm">
              {tr(
                "A SkillPass Space Web Drive, megosztott Space Kredit tárhely/számítási kapacitás és kvantumbiztos elosztott hálózat a skillpass.space és S3 Vault kulcsokon keresztül kapcsolódik.",
                "SkillPass.space Web Drive, storage/compute token exchange and S3 Vault keys connect via your SkillPass.ID."
              )}
            </p>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 8 }}>
              <button
                type="button"
                className="btn-sm primary"
                onClick={() => openExternalBrowserUrl("https://app.skillpass.space")}
              >
                <ExternalLink size={13} /> SkillPass.space Web Drive
              </button>
              <button
                type="button"
                className="btn-sm"
                onClick={() =>
                  openExternalBrowserUrl(`https://skillpass.id/${tr("hu", "en")}/dashboard`)
                }
              >
                <ExternalLink size={13} /> {tr("Kredit & Token Áttekintés", "Credits & Tokens Overview")}
              </button>
            </div>
          </div>
        </div>
      )}
      {pickerTarget && (
        <FolderPickerModal
          allowFiles
          initialUri={
            (pickerTarget === "share" ? shareUri : scanUri) || activeLocalUri || "local:///"
          }
          onSelect={(uri) => {
            if (pickerTarget === "share") setShareUri(uri);
            else setScanUri(uri);
          }}
          onClose={() => setPickerTarget(null)}
        />
      )}
    </div>
  );
};
