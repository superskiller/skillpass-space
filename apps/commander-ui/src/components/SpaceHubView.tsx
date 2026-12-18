import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Cloud,
  Copy,
  ExternalLink,
  FolderKanban,
  FolderOpen,
  LifeBuoy,
  Link2,
  Newspaper,
  Plus,
  RefreshCw,
  Share2,
  ShieldCheck,
  Sparkles,
  Trash2,
  Users,
} from "lucide-react";
import { api, getLocalShareUrl, openExternalBrowserUrl } from "../api/client";
import { FolderPickerModal } from "./FolderPickerModal";
import { ModuleSkeleton } from "./ModuleSkeleton";
import { AppIconBadge } from "../utils/appIcons";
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
          <form
            className="drive-detail-card"
            onSubmit={async (e) => {
              e.preventDefault();
              if (!shareUri.trim()) return;
              const created = await api.createShareLink({
                target_uri: shareUri.trim(),
                permission: sharePerm,
                max_downloads: shareMaxDl,
              });
              setShares((prev) => [created, ...prev]);
              setShareUri("");
              onShowToast(
                trf("Megosztási link létrehozva: {0}", "Share link created: {0}", [created.public_url])
              );
            }}
          >
            <h4>
              {tr(
                "Külső fájlmegosztás létrehozása (shr.skillpass.space + helyi LAN link)",
                "Create External File Share (shr.skillpass.space + local LAN link)"
              )}
            </h4>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 8 }}>
              <input
                required
                value={shareUri}
                onChange={(e) => setShareUri(e.target.value)}
                placeholder={tr("local:///útvonal/a/fájlhoz", "local:///path/to/file")}
                style={{ flex: 2, minWidth: 220 }}
              />
              <button
                type="button"
                className="btn-sm"
                onClick={() => setPickerTarget("share")}
              >
                <FolderOpen size={13} /> {t("picker.browse")}
              </button>
              <select
                value={sharePerm}
                onChange={(e) => setSharePerm(e.target.value as "download" | "view" | "edit")}
              >
                <option value="download">{tr("Letöltés", "Download")}</option>
                <option value="view">{tr("Csak megtekintés", "View only")}</option>
                <option value="edit">{tr("Szerkeszthető", "Editable")}</option>
              </select>
              <input
                type="number"
                min={0}
                value={shareMaxDl}
                onChange={(e) => setShareMaxDl(Number(e.target.value))}
                placeholder={tr("Max letöltés (0=korlátlan)", "Max downloads (0=unlimited)")}
                style={{ width: 150 }}
              />
              <button type="submit" className="btn-primary">
                <Link2 size={14} /> {tr("Link létrehozása", "Create Link")}
              </button>
            </div>
          </form>

          <div className="drive-detail-card">
            <h4>
              {tr("Aktív & korábbi megosztások", "Active & Past Shares")} ({shares.length})
            </h4>
            {shares.map((s) => (
              <div key={s.id} className="prj-list-row">
                <div style={{ flex: 1, minWidth: 0 }}>
                  <strong className="truncate">{s.target_name}</strong>
                  <div className="muted-sm truncate">
                    <code>{s.public_url}</code> · {s.permission} · {tr("Letöltések:", "Downloads:")}{" "}
                    <strong>{s.download_count}</strong>
                    {s.max_downloads > 0 ? `/${s.max_downloads}` : ""}
                  </div>
                </div>
                {s.revoked && <span className="pill-badge warn">{tr("Visszavonva", "Revoked")}</span>}
                <button
                  type="button"
                  className="btn-sm"
                  onClick={() => {
                    navigator.clipboard?.writeText(s.public_url);
                    onShowToast(
                      tr("shr.skillpass.space link másolva.", "shr.skillpass.space link copied.")
                    );
                  }}
                >
                  <Copy size={13} /> shr.link
                </button>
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
            ))}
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
