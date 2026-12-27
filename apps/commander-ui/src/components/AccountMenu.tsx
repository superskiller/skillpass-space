import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowLeftRight,
  Bell,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  ExternalLink,
  FileText,
  Globe,
  HardDrive,
  HelpCircle,
  Info,
  KeyRound,
  LifeBuoy,
  LogIn,
  LogOut,
  Plus,
  RefreshCw,
  Settings,
  ShieldCheck,
  Trash2,
  User,
  UserCheck,
  X,
} from "lucide-react";
import {
  api,
  isMobileStoreBuild,
  notifyWebPassOverlay,
  openExternalBrowserUrl,
  openSkillPassIdAuthWindow,
  startSkillPassLogin,
} from "../api/client";
import { useI18n } from "../i18n/I18nContext";
import type {
  ProfileRegistryDto,
  ProjectTaskEscalationDto,
  SkillPassSessionStatusDto,
  SpaceProfileConfig,
  UpdateStatusDto,
} from "../types/api";
import {
  AuthBrowserSelect,
  AuthCsrfHint,
  AuthPendingUrlActions,
  useAuthBrowserSelection,
} from "./AuthBrowserControls";
import { SkillPassLogo } from "./SkillPassLogo";

interface AccountMenuProps {
  isMobile?: boolean;
  authStatus: SkillPassSessionStatusDto | null;
  profileRegistry: ProfileRegistryDto | null;
  updateStatus?: UpdateStatusDto | null;
  onOpenUpdates?: () => void;
  onAuthChanged: (st: SkillPassSessionStatusDto) => void;
  onRegistryChanged: (reg: ProfileRegistryDto) => void;
  onProfileLoaded: (cfg: SpaceProfileConfig) => Promise<void>;
  onOpenHelp: () => void;
  onOpenProjectPass?: () => void;
  onOpenAccountSettings: () => void;
  onOpenFullAuthView: () => void;
  onOpenInWebPass?: (url: string, title: string, webAppId?: string) => void;
  onShowToast: (msg: string) => void;
}

function getInitials(name?: string | null, email?: string | null): string {
  const src = (name || email || "SP").trim();
  const parts = src.split(/[\s.@_-]+/).filter(Boolean);
  if (parts.length >= 2) {
    return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
  }
  return src.slice(0, 2).toUpperCase();
}

export const AccountMenu: React.FC<AccountMenuProps> = ({
  isMobile = false,
  authStatus,
  profileRegistry,
  updateStatus = null,
  onOpenUpdates,
  onAuthChanged,
  onRegistryChanged,
  onProfileLoaded,
  onOpenHelp,
  onOpenProjectPass,
  onOpenAccountSettings,
  onOpenFullAuthView,
  onOpenInWebPass,
  onShowToast,
}) => {
  const { tr, bcp47, trf } = useI18n();
  const locale = tr("hu", "en");

  const [accountOpen, setAccountOpen] = useState(false);
  const [notifOpen, setNotifOpen] = useState(false);
  const [switcherOpen, setSwitcherOpen] = useState(false);
  const [loginHint, setLoginHint] = useState("");
  const [manualCbUrl, setManualCbUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [seenNotifCount, setSeenNotifCount] = useState(0);
  const [brokenAvatars, setBrokenAvatars] = useState<Record<string, boolean>>({});
  const [pendingEscalations, setPendingEscalations] = useState<ProjectTaskEscalationDto[]>([]);
  const { browsers, selectedBrowser, setSelectedBrowser } = useAuthBrowserSelection();

  useEffect(() => {
    let active = true;
    const loadEsc = () => {
      void api
        .listMyEscalations({ status: "pending" })
        .then((rows) => {
          if (active) setPendingEscalations(Array.isArray(rows) ? rows : []);
        })
        .catch(() => {
          // ignore offline
        });
    };
    loadEsc();
    const timer = window.setInterval(loadEsc, 30_000);
    window.addEventListener("skillpass:escalations-changed", loadEsc);
    return () => {
      active = false;
      window.clearInterval(timer);
      window.removeEventListener("skillpass:escalations-changed", loadEsc);
    };
  }, []);

  const rootRef = useRef<HTMLDivElement | null>(null);

  const openSkillPassPage = (url: string, title: string) => {
    setAccountOpen(false);
    setNotifOpen(false);
    if (onOpenInWebPass) {
      onOpenInWebPass(url, title, "eco-skillpass-id");
    } else {
      openExternalBrowserUrl(url);
    }
  };

  useEffect(() => {
    // Only Escape closes popups; clicking outside will NOT accidentally dismiss layer popups.
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setAccountOpen(false);
        setNotifOpen(false);
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("keydown", onKey, true);
    };
  }, []);

  useEffect(() => {
    notifyWebPassOverlay("account-menu", accountOpen || notifOpen || switcherOpen);
    return () => {
      notifyWebPassOverlay("account-menu", false);
    };
  }, [accountOpen, notifOpen, switcherOpen]);

  const user = authStatus?.user ?? null;
  const displayName =
    user?.name ||
    user?.preferred_username ||
    user?.email ||
    tr("Bejelentkezés", "Sign In");
  const handleText = user?.preferred_username
    ? `@${user.preferred_username.replace(/^@/, "")}`
    : user?.email
      ? `@${user.email.split("@")[0]}`
      : "";
  const initials = getInitials(user?.name, user?.email);

  const driveEvents = useMemo(
    () => profileRegistry?.drive_access_log ?? [],
    [profileRegistry]
  );
  const updateAvailable = Boolean(updateStatus?.update_available && updateStatus?.latest_version);
  const totalNotifCount = driveEvents.length + pendingEscalations.length + (updateAvailable ? 1 : 0);
  const unreadNotifs = Math.max(0, totalNotifCount - seenNotifCount);

  const isDesktopTauri =
    typeof window !== "undefined" && Boolean(window.__TAURI_INTERNALS__) && !isMobileStoreBuild();

  const startLogin = async (hint?: string, inAppWebPass = false) => {
    setBusy(true);
    setError(null);
    try {
      const useInApp = inAppWebPass || (selectedBrowser === "in_app" && isDesktopTauri);
      const effectiveBrowser = useInApp ? "copy_only" : selectedBrowser;
      const { start, status, opened } = await startSkillPassLogin(hint, effectiveBrowser);
      if (useInApp && start.auth_url) {
        const ok = await openSkillPassIdAuthWindow(
          start.auth_url,
          tr("SkillPass.ID — Alkalmazáson belüli SSO", "SkillPass.ID — In-App SSO")
        );
        if (!ok) {
          openExternalBrowserUrl(start.auth_url);
        }
      } else if (selectedBrowser === "copy_only" && start.auth_url) {
        try {
          await navigator.clipboard.writeText(start.auth_url);
          onShowToast(
            tr(
              "Eredeti belépési link kimásolva — illeszd be a kívánt böngészőbe!",
              "Original login URL copied — paste into your chosen browser!"
            )
          );
        } catch {
          // ignore
        }
      } else if (!opened && start.browser_warning) {
        setError(start.browser_warning);
      }
      await onAuthChanged(status);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const handleLogout = async (browserLogout = false) => {
    setBusy(true);
    setError(null);
    try {
      const st = await api.authLogout({
        revoke: true,
        browser_logout: browserLogout,
        sub: authStatus?.user?.sub || undefined,
      });
      onAuthChanged(st);
      const reg = await api.listProfiles();
      onRegistryChanged(reg);
      setAccountOpen(false);
      onShowToast(tr("Kijelentkezve", "Signed out"));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const handleSwitchProfile = async (sub: string | null) => {
    setBusy(true);
    setError(null);
    try {
      const res = await api.switchProfile(sub);
      onRegistryChanged(res.registry);
      if (res.auth_status) {
        onAuthChanged(res.auth_status);
      }
      await onProfileLoaded(res.profile);
      setSwitcherOpen(false);
      const target = res.registry.profiles.find((p) => p.sub === sub);
      onShowToast(
        trf("Aktív profil: {0}", "Active profile: {0}", [
          target?.name || target?.email || tr("Helyi mód", "Local Mode"),
        ])
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const renderAvatar = (
    pic?: string | null,
    init?: string,
    verified?: boolean | null,
    large = false
  ) => {
    const cleanPic = pic && !brokenAvatars[pic] ? pic : "";
    return (
      <span className={`sp-avatar-ring ${large ? "lg" : ""}`}>
        <span className="sp-avatar-inner">
          {cleanPic ? (
            <img
              src={cleanPic}
              alt=""
              className="sp-avatar-img"
              referrerPolicy="no-referrer"
              onError={() =>
                setBrokenAvatars((prev) => ({ ...prev, [cleanPic]: true }))
              }
            />
          ) : init ? (
            <span className="sp-avatar-initials">{init}</span>
          ) : (
            <User size={large ? 22 : 14} />
          )}
        </span>
        {verified && (
          <span className="sp-avatar-verified" title={tr("SkillPass.ID Hitelesítve", "SkillPass.ID Verified")}>
            <Check size={large ? 10 : 8} strokeWidth={3} />
          </span>
        )}
      </span>
    );
  };

  return (
    <div className="sp-header-account-wrap" ref={rootRef}>
      <button
        type="button"
        className="icon-btn sp-header-icon-btn"
        onClick={() => {
          setAccountOpen(false);
          setNotifOpen((o) => {
            const next = !o;
            if (next) setSeenNotifCount(totalNotifCount);
            return next;
          });
        }}
        title={tr("Értesítések", "Notifications")}
        aria-label={tr("Értesítések", "Notifications")}
      >
        <Bell size={16} />
        {unreadNotifs > 0 && (
          <span className="sp-notif-badge">
            {unreadNotifs > 9 ? "9+" : unreadNotifs}
          </span>
        )}
      </button>

      {!isMobile && (
        <button
          type="button"
          className="icon-btn sp-header-icon-btn"
          onClick={onOpenHelp}
          title={tr("Támogatás és Súgó", "Support & Help")}
          aria-label={tr("Támogatás és Súgó", "Support & Help")}
        >
          <HelpCircle size={16} />
        </button>
      )}

      {!isMobile && <span className="sp-header-sep" />}

      <button
        type="button"
        className={`sp-account-trigger ${isMobile ? "mobile" : ""} ${
          !authStatus?.authenticated ? "sp-cta-glow" : ""
        }`}
        onClick={() => {
          setNotifOpen(false);
          setAccountOpen((o) => !o);
        }}
        title={
          user?.email ||
          tr("SkillPass.ID — Fiók & Felhő összekötése", "Connect SkillPass.ID")
        }
      >
        {renderAvatar(
          user?.picture,
          authStatus?.authenticated ? initials : undefined,
          authStatus?.authenticated
        )}
        {!isMobile && (
          <>
            <span className="sp-account-name">{displayName}</span>
            <ChevronDown size={14} className="muted-ico" />
          </>
        )}
      </button>

      {notifOpen && (
        <div className={`sp-popup ${isMobile ? "mobile-sheet" : ""}`}>
          <div className="sp-popup-head">
            <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <Bell size={16} />
              <strong>{tr("Értesítések és Meghajtó-napló", "Notifications & Drive Log")}</strong>
            </div>
            <button className="icon-btn" onClick={() => setNotifOpen(false)}>
              <X size={16} />
            </button>
          </div>

          <div className="sp-notif-list">
            {updateAvailable && updateStatus?.latest_version && (
              <button
                type="button"
                className="sp-notif-row sp-notif-update-row"
                onClick={() => {
                  setNotifOpen(false);
                  onOpenUpdates?.();
                }}
              >
                <RefreshCw size={14} color="#2563EB" />
                <div style={{ flex: 1, minWidth: 0, textAlign: "left" }}>
                  <div className="sp-notif-title">
                    <strong>
                      {trf("Új SkillPass Space verzió: v{0}", "New SkillPass Space Update: v{0}", [
                        updateStatus.latest_version,
                      ])}
                    </strong>
                  </div>
                  <div className="sp-notif-sub">
                    {tr("Kattints a Frissítések & telepítés megnyitásához", "Click to open Updates & Install")}
                  </div>
                </div>
                <ChevronRight size={14} className="muted-ico" />
              </button>
            )}
            {pendingEscalations.slice(0, 6).map((esc) => (
              <button
                key={esc.id}
                type="button"
                className="sp-notif-row"
                data-testid={`notif-esc-${esc.id}`}
                onClick={() => {
                  setNotifOpen(false);
                  onOpenProjectPass?.();
                }}
              >
                <AlertTriangle size={14} color={esc.severity === "critical" ? "#dc2626" : "#d97706"} />
                <div style={{ flex: 1, minWidth: 0, textAlign: "left" }}>
                  <div className="sp-notif-title">
                    <strong className="truncate">{esc.question_title}</strong>
                  </div>
                  <div className="sp-notif-sub">
                    {esc.project_name || tr("ProjectPass", "ProjectPass")} ·{" "}
                    {tr("Döntésre vár", "Awaiting decision")}
                  </div>
                </div>
                <ChevronRight size={14} className="muted-ico" />
              </button>
            ))}
            {driveEvents.length === 0 && pendingEscalations.length === 0 && !updateAvailable ? (
              <div className="dict-ref" style={{ padding: 12, textAlign: "center" }}>
                {tr(
                  "Nincs új értesítés. A meghajtó-csatlakozások és profilváltások itt jelennek meg.",
                  "No notifications yet. Drive mounts and profile switches appear here."
                )}
              </div>
            ) : (
              driveEvents.slice(0, 12).map((ev, idx) => (
                <div key={`${ev.timestamp_ms}-${idx}`} className="sp-notif-row">
                  <HardDrive size={14} className="muted-ico" />
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div className="sp-notif-title">
                      <strong>{ev.user_label}</strong> · {ev.drive_label}
                    </div>
                    <div className="sp-notif-sub">
                      {ev.device_name} ({ev.action}) ·{" "}
                      {new Date(ev.timestamp_ms).toLocaleTimeString(bcp47)}
                    </div>
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      )}

      {accountOpen && (
        <div className={`sp-popup sp-account-popup ${isMobile ? "mobile-sheet" : ""}`}>
          {/* Header */}
          <div className="sp-popup-head">
            <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <SkillPassLogo size={18} />
              <strong>SkillPass.ID</strong>
              <span className="sp-beta-pill">{tr("Béta", "Beta")}</span>
            </div>
            <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
              <span className="sp-popup-subtitle">
                {tr("Adatok és alkalmazások", "Data & Apps")}
              </span>
              <button className="icon-btn" onClick={() => setAccountOpen(false)}>
                <X size={16} />
              </button>
            </div>
          </div>

          {/* Active User Card */}
          {authStatus?.authenticated && user ? (
            <>
              <div className="sp-identity-hero">
                {renderAvatar(user.picture, initials, true, true)}
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div className="sp-hero-name">{displayName}</div>
                  {user.email && <div className="sp-hero-email">{user.email}</div>}
                  <div className="sp-hero-badges">
                    <span className="sp-protected-pill">
                      <Check size={11} /> {tr("Fiók védett", "Account Protected")}
                    </span>
                    {handleText && (
                      <button
                        type="button"
                        className="sp-handle-btn"
                        onClick={async () => {
                          try {
                            await navigator.clipboard.writeText(handleText);
                            onShowToast(handleText);
                          } catch {
                            // ignore
                          }
                        }}
                        title={tr("Másolás", "Copy")}
                      >
                        <span>{handleText}</span>
                        <Copy size={11} />
                      </button>
                    )}
                  </div>
                </div>
              </div>

              {/* Confirmed SkillPass.ID links — open directly inside chromeless WebPass */}
              <div className="sp-menu-links">
                <button
                  onClick={() =>
                    openSkillPassPage(
                      `https://skillpass.id/${locale}/account/profile`,
                      tr("Személyes adatok", "Personal Info")
                    )
                  }
                >
                  <User size={15} />
                  <span>{tr("Személyes adatok", "Personal Info")}</span>
                  <ChevronRight size={14} className="muted-ico" />
                </button>
                <button
                  onClick={() =>
                    openSkillPassPage(
                      `https://skillpass.id/${locale}/account/consent/apps`,
                      tr("Hozzáféréseim", "Connected Apps")
                    )
                  }
                >
                  <KeyRound size={15} />
                  <span>{tr("Hozzáféréseim", "Connected Apps")}</span>
                  <ChevronRight size={14} className="muted-ico" />
                </button>
                <button
                  onClick={() =>
                    openSkillPassPage(
                      `https://skillpass.id/${locale}/account/documents`,
                      tr("Dokumentumok", "Documents")
                    )
                  }
                >
                  <FileText size={15} />
                  <span>{tr("Dokumentumok", "Documents")}</span>
                  <ChevronRight size={14} className="muted-ico" />
                </button>
                <button
                  onClick={() =>
                    openSkillPassPage(
                      `https://skillpass.id/${locale}/account/security/overview`,
                      tr("Biztonság és bejelentkezés", "Security & Sign-in")
                    )
                  }
                >
                  <ShieldCheck size={15} />
                  <span>
                    {tr("Biztonság és bejelentkezés", "Security & Sign-in")}
                  </span>
                  <ChevronRight size={14} className="muted-ico" />
                </button>
                <button
                  onClick={() =>
                    openSkillPassPage(
                      `https://skillpass.id/${locale}/account/tickets/add`,
                      tr("Hibajegy nyitása / Támogatás", "Open Ticket / Support")
                    )
                  }
                >
                  <LifeBuoy size={15} />
                  <span>
                    {tr("Hibajegy nyitása / Támogatás", "Open Ticket / Support")}
                  </span>
                  <ChevronRight size={14} className="muted-ico" />
                </button>
                <button
                  onClick={() => {
                    setAccountOpen(false);
                    setNotifOpen(true);
                  }}
                >
                  <Bell size={15} />
                  <span>
                    {tr("Értesítések", "Notifications")}
                    {unreadNotifs > 0 ? ` (${unreadNotifs})` : ""}
                  </span>
                  <ChevronRight size={14} className="muted-ico" />
                </button>
                <button
                  data-policy-url="https://superskiller.com/privacy"
                  onClick={() =>
                    openSkillPassPage(
                      `https://skillpass.id/${locale}/account/privacy`,
                      tr("Adatvédelmi tájékoztató", "Privacy Policy")
                    )
                  }
                >
                  <ShieldCheck size={15} />
                  <span>{tr("Adatvédelmi tájékoztató", "Privacy Policy")}</span>
                  <ChevronRight size={14} className="muted-ico" />
                </button>
                <button
                  data-policy-url="https://superskiller.com/privacy#account-deletion"
                  onClick={() =>
                    openSkillPassPage(
                      `https://skillpass.id/${locale}/account/privacy`,
                      tr("Fiók és adatok törlése", "Delete Account & Data")
                    )
                  }
                >
                  <Trash2 size={15} color="#dc2626" />
                  <span>{tr("Fiók és adatok törlése", "Delete Account & Data")}</span>
                  <ChevronRight size={14} className="muted-ico" />
                </button>
              </div>

              <button
                type="button"
                className="sp-manage-btn"
                onClick={() =>
                  openSkillPassPage(
                    `https://skillpass.id/${locale}/account/dashboard`,
                    "SkillPass.ID"
                  )
                }
              >
                <Settings size={15} />
                <span>{tr("SkillPass.ID kezelése", "Manage SkillPass.ID")}</span>
              </button>
            </>
          ) : (
            <div className="sp-signedout-hero">
              <div className="sp-hero-name">
                {tr("Nincs aktív SkillPass.ID fiók", "Not signed in")}
              </div>
              <p className="dict-ref" style={{ margin: "4px 0 10px" }}>
                {tr(
                  "Lépj be a profilbeállításaid, tárolód (100 MB ingyenes) és gépeid közötti azonosítás szinkronizálásához.",
                  "Sign in to sync preferences, access 100 MB free cloud quota, and bind devices."
                )}
              </p>
              {authStatus?.login_in_progress ? (
                <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                  <span className="pill-badge" style={{ alignSelf: "flex-start" }}>
                    <RefreshCw size={12} className="spin" />{" "}
                    {tr("Belépés folyamatban a böngészőben…", "Waiting for browser…")}
                  </span>
                  <AuthBrowserSelect
                    browsers={browsers}
                    value={selectedBrowser}
                    onChange={setSelectedBrowser}
                    compact
                  />
                  {authStatus.pending_auth_url && (
                    <AuthPendingUrlActions
                      pendingUrl={authStatus.pending_auth_url}
                      selectedBrowser={selectedBrowser}
                      onNotify={onShowToast}
                    />
                  )}
                  <div style={{ display: "flex", gap: 4 }}>
                    <input
                      value={manualCbUrl}
                      onChange={(e) => setManualCbUrl(e.target.value)}
                      placeholder={tr(
                        "127.0.0.1/?code=... (ha böngésző nem ért el ide)",
                        "Paste callback URL if blocked…"
                      )}
                      style={{ flex: 1, minWidth: 0, fontSize: 11.5 }}
                    />
                    <button
                      type="button"
                      className="btn-xs primary"
                      disabled={busy || !manualCbUrl.trim()}
                      onClick={async () => {
                        setBusy(true);
                        setError(null);
                        try {
                          const st = await api.authCompleteCallback(manualCbUrl.trim());
                          setManualCbUrl("");
                          await onAuthChanged(st);
                        } catch (e) {
                          setError(e instanceof Error ? e.message : String(e));
                        } finally {
                          setBusy(false);
                        }
                      }}
                    >
                      {tr("Kész", "Finish")}
                    </button>
                  </div>
                  <button
                    type="button"
                    className="btn-xs"
                    style={{ alignSelf: "flex-start" }}
                    onClick={async () => {
                      const st = await api.authCancelLogin();
                      await onAuthChanged(st);
                    }}
                  >
                    {tr("Mégse / Újrapróbálás", "Cancel / Reset")}
                  </button>
                </div>
              ) : (
                <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                  <AuthBrowserSelect
                    browsers={browsers}
                    value={selectedBrowser}
                    onChange={setSelectedBrowser}
                    compact
                  />
                  <button
                    type="button"
                    className="sp-manage-btn"
                    disabled={busy}
                    onClick={() => startLogin()}
                  >
                    <LogIn size={15} />
                    <span>{tr("Belépés SkillPass.ID-vel", "Sign in with SkillPass.ID")}</span>
                  </button>
                  {isDesktopTauri && (
                    <button
                      type="button"
                      className="btn-xs"
                      style={{ justifyContent: "center" }}
                      disabled={busy}
                      onClick={() => startLogin(undefined, true)}
                      title={tr(
                        "Bejelentkezés beépített WebPass ablakban, hogy a WorldAtlasOfAI és minden portál automatikusan belépve nyíljon meg",
                        "Sign in inside WebPass so WorldAtlasOfAI and all ecosystem portals share your SkillPass.ID session"
                      )}
                    >
                      <ShieldCheck size={12} />
                      <span>{tr("Belépés alkalmazáson belül (SSO)", "In-app Sign-In (WebPass SSO)")}</span>
                    </button>
                  )}
                </div>
              )}
            </div>
          )}

          {(error || authStatus?.last_error) && (
            <>
              <div className="sp-auth-err">{error || authStatus?.last_error}</div>
              <AuthCsrfHint
                errorText={error || authStatus?.last_error}
                onRetryFresh={async () => {
                  try {
                    await api.authCancelLogin();
                  } catch {
                    // ignore
                  }
                  await startLogin();
                }}
              />
            </>
          )}

          {/* Data Location Section */}
          <div className="sp-data-section">
            <div className="sp-data-label">{tr("Adatok helye", "Data Location")}</div>
            <div
              className="sp-data-card"
              onClick={() => {
                if (authStatus?.authenticated) {
                  openSkillPassPage(
                    `https://skillpass.id/${locale}/account/dashboard`,
                    "SkillPass.ID"
                  );
                } else {
                  setAccountOpen(false);
                  onOpenFullAuthView();
                }
              }}
            >
              <span className="sp-data-ico">
                <Globe size={16} />
              </span>
              <div>
                <strong>{tr("SkillPass.ID fiók", "SkillPass.ID Account")}</strong>
                <div className="dict-ref">
                  {tr(
                    "Profil, elérhetőség, hozzájárulások, jogosultságok",
                    "Profile, contacts, consents, permissions"
                  )}
                </div>
              </div>
            </div>
            <div
              className="sp-data-card"
              onClick={() => {
                setAccountOpen(false);
                onOpenAccountSettings();
              }}
            >
              <span className="sp-data-ico">
                <SkillPassLogo size={16} withBadge={false} />
              </span>
              <div>
                <strong>{tr("SkillPass Space · 100 MB / Lokális", "SkillPass Space · 100 MB / Local")}</strong>
                <div className="dict-ref">
                  {tr(
                    "Beállítások, munkaterületek és szinkron-maszk",
                    "App settings, workspaces & sync mask"
                  )}
                </div>
              </div>
              {authStatus?.authenticated && (
                <button
                  type="button"
                  className="sp-data-action-link"
                  onClick={(e) => {
                    e.stopPropagation();
                    openSkillPassPage(
                      `https://skillpass.id/${locale}/account/privacy`,
                      tr("Fiók kezelése & törlése", "Manage & Delete Account")
                    );
                  }}
                >
                  <span>
                    {tr(
                      "Fiók kezelése & törlése (SkillPass.ID)",
                      "Manage & Delete Account (SkillPass.ID)"
                    )}
                  </span>
                  <ExternalLink size={12} />
                </button>
              )}
            </div>
            <div className="sp-data-hint">
              <Info size={13} />
              <span>
                {tr(
                  "A munkaterek és gépek csak a jóváhagyott adataidhoz férnek hozzá.",
                  "Devices and workspaces only access data you explicitly enable."
                )}
              </span>
            </div>
          </div>

          {/* Chrome-style Profile Switcher Panel */}
          {switcherOpen && (
            <div className="sp-switcher-panel">
              <div className="sp-data-label">
                {tr("Profilok ezen az eszközön", "Profiles on this device")}
              </div>
              <div className="sp-switcher-list">
                {(profileRegistry?.profiles ?? []).map((p) => {
                  const isActive = profileRegistry?.active_sub === p.sub;
                  return (
                    <div
                      key={p.sub}
                      className={`sp-switcher-item ${isActive ? "active" : ""}`}
                    >
                      <button
                        type="button"
                        className="sp-switcher-pick"
                        disabled={busy}
                        onClick={() => handleSwitchProfile(p.sub)}
                      >
                        {renderAvatar(
                          p.picture,
                          getInitials(p.name, p.email),
                          isActive
                        )}
                        <div style={{ flex: 1, minWidth: 0, textAlign: "left" }}>
                          <div className="sp-switcher-name">
                            {p.name || p.preferred_username || p.email || p.sub}
                          </div>
                          <div className="dict-ref">
                            {p.email || p.device_name}
                            {p.known_contact_note ? ` · ${p.known_contact_note}` : ""}
                          </div>
                        </div>
                        {isActive && <UserCheck size={14} className="ico-dir" />}
                      </button>
                      <button
                        type="button"
                        className="icon-btn"
                        title={tr("Profil eltávolítása innen", "Remove profile")}
                        onClick={async () => {
                          const reg = await api.removeProfile(p.sub);
                          onRegistryChanged(reg);
                        }}
                      >
                        <Trash2 size={13} />
                      </button>
                    </div>
                  );
                })}
                <button
                  type="button"
                  className={`sp-switcher-pick ${!profileRegistry?.active_sub ? "active" : ""}`}
                  onClick={() => handleSwitchProfile(null)}
                >
                  <HardDrive size={15} />
                  <span>{tr("Helyi / Vendég profil", "Local / Guest Profile")}</span>
                </button>
              </div>

              <form
                className="sp-add-account-row"
                onSubmit={(e) => {
                  e.preventDefault();
                  startLogin(loginHint.trim() || "__add_account__");
                }}
              >
                <input
                  type="email"
                  className="path-input"
                  placeholder={tr("Másik fiók e-mailje…", "Another account email…")}
                  value={loginHint}
                  onChange={(e) => setLoginHint(e.target.value)}
                />
                <button type="submit" className="btn-sm primary" disabled={busy}>
                  <Plus size={13} /> {tr("Fiók hozzáadása", "Add Account")}
                </button>
              </form>
            </div>
          )}

          {/* Bottom Switch / Sign Out Row */}
          <div className="sp-popup-footer">
            <button
              type="button"
              className="sp-footer-btn"
              onClick={() => setSwitcherOpen((s) => !s)}
            >
              <ArrowLeftRight size={14} />
              <span>{tr("Fiókváltás", "Switch Account")}</span>
            </button>
            <button
              type="button"
              className="sp-footer-btn"
              disabled={!authStatus?.authenticated || busy}
              onClick={() => handleLogout(false)}
            >
              <LogOut size={14} />
              <span>{tr("Kijelentkezés", "Sign Out")}</span>
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
