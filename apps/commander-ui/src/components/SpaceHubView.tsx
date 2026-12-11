import React, { useCallback, useEffect, useState } from "react";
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
  const { lang, t } = useI18n();
  const isHu = lang === "hu";
  const [pickerTarget, setPickerTarget] = useState<"share" | "scan" | null>(null);

  // SharePass
  const [shares, setShares] = useState<ShareLinkDto[]>([]);
  const [shareUri, setShareUri] = useState(pendingShareUri || "");
  const [sharePerm, setSharePerm] = useState<"download" | "view" | "edit">("download");
  const [shareMaxDl, setShareMaxDl] = useState(0);

  // ContactsPass
  const [contacts, setContacts] = useState<ContactDto[]>([]);
  const [contactFilter, setContactFilter] = useState("all");
  const [cntName, setCntName] = useState("");
  const [cntEmail, setCntEmail] = useState("");
  const [cntPhone, setCntPhone] = useState("");
  const [cntRole, setCntRole] = useState("colleague");

  // TicketsPass
  const [tickets, setTickets] = useState<TicketDto[]>([]);
  const [tktTitle, setTktTitle] = useState("");
  const [tktBody, setTktBody] = useState("");
  const [tktPriority, setTktPriority] = useState<"low" | "medium" | "high">("medium");

  // NewsPass
  const [news, setNews] = useState<NewsFeedResponseDto | null>(null);
  const [newsLoading, setNewsLoading] = useState(false);

  // Cloud / Security scanner
  const [scanUri, setScanUri] = useState(activeLocalUri || "");
  const [scanResult, setScanResult] = useState<SecurityScanDto | null>(null);

  useEffect(() => {
    if (pendingShareUri) setShareUri(pendingShareUri);
  }, [pendingShareUri]);

  const refreshTab = useCallback(async () => {
    try {
      if (activeTab === "sharepass") setShares(await api.listShareLinks());
      else if (activeTab === "contactspass") setContacts(await api.listContacts());
      else if (activeTab === "ticketspass") setTickets(await api.listTickets());
      else if (activeTab === "newspass") {
        setNewsLoading(true);
        setNews(await api.fetchAiBootcampNews());
        setNewsLoading(false);
      }
    } catch (e) {
      setNewsLoading(false);
      onShowToast(String(e));
    }
  }, [activeTab, onShowToast]);

  useEffect(() => {
    refreshTab();
  }, [refreshTab]);

  return (
    <div className="superapp-page">
      <div className="superapp-header">
        <div>
          <h2>SkillPass Space Hub</h2>
          <div className="muted-sm">
            SharePass · ContactsPass · TicketsPass · NewsPass (aibootcamp.hu) · SkillPass.space
          </div>
        </div>
        <div className="seg-group">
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
            <Cloud size={13} /> Space & Védelem
          </button>
        </div>
      </div>

      {activeTab === "sharepass" && (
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
              onShowToast(`Megosztási link létrehozva: ${created.public_url}`);
            }}
          >
            <h4>Külső fájlmegosztás létrehozása (shr.skillpass.space + helyi LAN link)</h4>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 8 }}>
              <input
                required
                value={shareUri}
                onChange={(e) => setShareUri(e.target.value)}
                placeholder="local:///útvonal/a/fájlhoz"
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
                <option value="download">Letöltés</option>
                <option value="view">Csak megtekintés</option>
                <option value="edit">Szerkeszthető</option>
              </select>
              <input
                type="number"
                min={0}
                value={shareMaxDl}
                onChange={(e) => setShareMaxDl(Number(e.target.value))}
                placeholder="Max letöltés (0=korlátlan)"
                style={{ width: 150 }}
              />
              <button type="submit" className="btn-primary">
                <Link2 size={14} /> Link létrehozása
              </button>
            </div>
          </form>

          <div className="drive-detail-card">
            <h4>Aktív & korábbi megosztások ({shares.length})</h4>
            {shares.map((s) => (
              <div key={s.id} className="prj-list-row">
                <div style={{ flex: 1, minWidth: 0 }}>
                  <strong className="truncate">{s.target_name}</strong>
                  <div className="muted-sm truncate">
                    <code>{s.public_url}</code> · {s.permission} · Letöltések:{" "}
                    <strong>{s.download_count}</strong>
                    {s.max_downloads > 0 ? `/${s.max_downloads}` : ""}
                  </div>
                </div>
                {s.revoked && <span className="pill-badge warn">Visszavonva</span>}
                <button
                  type="button"
                  className="btn-sm"
                  onClick={() => {
                    navigator.clipboard?.writeText(s.public_url);
                    onShowToast("shr.skillpass.space link másolva.");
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
                    onShowToast("Közvetlen helyi letöltő link másolva.");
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
                    Visszavonás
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
            <h4>Új kapcsolat felvétele (munkatárs, ügyfél, beszállító, ismerős)</h4>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 8 }}>
              <input
                required
                value={cntName}
                onChange={(e) => setCntName(e.target.value)}
                placeholder="Név*"
              />
              <input
                value={cntEmail}
                onChange={(e) => setCntEmail(e.target.value)}
                placeholder="Email"
              />
              <input
                value={cntPhone}
                onChange={(e) => setCntPhone(e.target.value)}
                placeholder="Telefon"
              />
              <select value={cntRole} onChange={(e) => setCntRole(e.target.value)}>
                <option value="colleague">Munkatárs</option>
                <option value="client">Ügyfél</option>
                <option value="supplier">Beszállító</option>
                <option value="friend">Ismerős</option>
              </select>
              <button type="submit" className="btn-primary">
                <Plus size={14} /> Hozzáadás
              </button>
            </div>
          </form>

          <div className="drive-detail-card">
            <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginBottom: 10 }}>
              {[
                { id: "all", label: "Mind" },
                { id: "colleague", label: "Munkatársak" },
                { id: "client", label: "Ügyfelek" },
                { id: "supplier", label: "Beszállítók" },
                { id: "device_peer", label: "Gépek / Meghajtók" },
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
                      Beszélgetés indítása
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
              <h4>SkillPass.ID Hibajegyek & Visszajelzés</h4>
              <div className="muted-sm">
                {isAuthenticated
                  ? "Bejelentkezve: a jegyek közvetlenül a SkillPass.ID fiókodban is megnyithatók."
                  : "Nincs SkillPass.ID belépés — a visszajelzés GitHub Issue-ként is elküldhető."}
              </div>
            </div>
            <div style={{ display: "flex", gap: 8 }}>
              <button
                type="button"
                className="btn-primary"
                onClick={() =>
                  openExternalBrowserUrl(
                    isAuthenticated
                      ? "https://skillpass.id/hu/account/tickets/add"
                      : "https://github.com/superskiller/skillpass-space/issues/new"
                  )
                }
              >
                <ExternalLink size={14} />
                <span>
                  {isAuthenticated ? "Új Ticket a SkillPass.ID-n" : "Visszajelzés GitHubon"}
                </span>
              </button>
              {isAuthenticated && (
                <button
                  type="button"
                  className="btn-sm"
                  onClick={() => openExternalBrowserUrl("https://skillpass.id/hu/account/tickets")}
                >
                  Saját jegyeim megtekintése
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
            <h4>Helyi Ticket piszkozat & nyomon követés</h4>
            <div style={{ display: "flex", gap: 8, marginTop: 8, flexWrap: "wrap" }}>
              <input
                required
                value={tktTitle}
                onChange={(e) => setTktTitle(e.target.value)}
                placeholder="Hibajegy vagy ötlet tárgya..."
                style={{ flex: 2 }}
              />
              <select
                value={tktPriority}
                onChange={(e) => setTktPriority(e.target.value as "low" | "medium" | "high")}
              >
                <option value="low">Alacsony</option>
                <option value="medium">Közepes</option>
                <option value="high">Magas</option>
              </select>
              <button type="submit" className="btn-primary">
                Rögzítés
              </button>
            </div>
            <textarea
              rows={2}
              value={tktBody}
              onChange={(e) => setTktBody(e.target.value)}
              placeholder="Részletek, lépések..."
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
                  <ExternalLink size={12} /> Megnyitás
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
              <h4>NewsPass — AIBootcamp.hu Legfrissebb Cikkek</h4>
              <div className="muted-sm">
                {news?.note || "Élő hírfolyam a https://aibootcamp.hu/cikkek/ oldalról"}
              </div>
            </div>
            <button type="button" className="btn-sm" onClick={refreshTab} disabled={newsLoading}>
              <RefreshCw size={13} /> Frissítés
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
                    <ExternalLink size={13} /> Elolvasom
                  </button>
                  {onSendArticleToProject && (
                    <button
                      type="button"
                      className="btn-sm"
                      onClick={() => onSendArticleToProject(a.title, a.url)}
                    >
                      <FolderKanban size={13} /> ProjectPass-ba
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
                <strong>Kösd össze a SkillPass.ID fiókodat a Space ökoszisztémához!</strong>
                <div className="muted-sm">
                  Kollaboratív szerkesztés, beállítások mentése, token alapú számítási & tárhely megosztás és támogatási jegyek.
                </div>
              </div>
              <button type="button" className="btn-primary" onClick={onStartLogin}>
                <Sparkles size={14} /> Belépés SkillPass.ID-vel
              </button>
            </div>
          )}

          <div className="drive-detail-card">
            <h4>
              <ShieldCheck size={16} /> Helyi Vírus-, Szignatúra- & 3-2-1 Katalógus Ellenőrző
            </h4>
            <div style={{ display: "flex", gap: 8, marginTop: 8 }}>
              <input
                value={scanUri}
                onChange={(e) => setScanUri(e.target.value)}
                placeholder="local:///útvonal/ellenőrzendő_fájl"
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
                Fájl vizsgálata
              </button>
            </div>
            {scanResult && (
              <div style={{ marginTop: 10 }}>
                <strong>
                  {scanResult.name} — {scanResult.status.toUpperCase()} ({scanResult.copy_count} példány)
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
            <h4>SkillPass.space Felhő, S3 Bucket & Token Ökoszisztéma (Előfizetéses felhő réteg)</h4>
            <p className="muted-sm">
              {isHu
                ? "A SkillPass Space Web Drive, megosztott Space Kredit tárhely/számítási kapacitás és kvantumbiztos elosztott hálózat a skillpass.space és S3 Vault kulcsokon keresztül kapcsolódik."
                : "SkillPass.space Web Drive, storage/compute token exchange and S3 Vault keys connect via your SkillPass.ID."}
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
                onClick={() => openExternalBrowserUrl("https://skillpass.id/hu/dashboard")}
              >
                <ExternalLink size={13} /> Kredit & Token Áttekintés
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
