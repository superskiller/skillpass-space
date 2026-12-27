import React, { useEffect, useRef, useState } from "react";
import {
  ArrowLeft,
  ArrowRight,
  Download,
  ExternalLink,
  Globe,
  Lock,
  Monitor,
  Plus,
  RefreshCw,
  ShieldCheck,
  X,
} from "lucide-react";
import {
  api,
  hideEmbeddedWebPass,
  isMobileStoreBuild,
  mountEmbeddedWebPass,
  reloadEmbeddedWebPass,
  syncEmbeddedWebPassBounds,
  syncEmbeddedWebPassContext,
  triggerEmbeddedWebPassSsoLogin,
  type WebPassShellContextPayload,
} from "../api/client";
import { useI18n } from "../i18n/I18nContext";
import type { WebPassProbeResult } from "../types/api";
import { appendEmbedParam, ECOSYSTEM_WEB_APPS, isFirstPartySkillPassHost, normalizeWebUrlInput } from "./ecosystemCatalog";
import type { SpaceChromeCapabilities, WebPassTab } from "./types";

interface WebPassViewProps {
  capabilities: SpaceChromeCapabilities;
  tabs: WebPassTab[];
  activeTabId: string;
  overlayBlocked?: boolean;
  authContext?: WebPassShellContextPayload;
  onSelectTab: (tabId: string) => void;
  onCloseTab: (tabId: string) => void;
  onOpenUrl: (url: string, title?: string) => void;
  onNavigateTab: (tabId: string, url: string) => void;
  onReloadTab: (tabId: string) => void;
  onGoBackTab: (tabId: string) => void;
  onGoForwardTab: (tabId: string) => void;
  onUpdateTabStatus: (
    tabId: string,
    patch: Partial<Pick<WebPassTab, "status" | "blockReason" | "isFirstParty" | "isCheckout">>
  ) => void;
  onProbeUrl?: (url: string) => Promise<WebPassProbeResult>;
  onOpenNativeWindow?: (url: string, title: string) => void;
  onOpenExternalUrl: (url: string) => void;
  onSaveAsWorkspace?: (tab: WebPassTab) => void;
  onToast?: (msg: string) => void;
}

interface PendingImportAsset {
  source_domain: string;
  kind: "skill" | "agent" | "mcp";
  name: string;
  description: string;
  content_md: string;
  system_prompt: string;
  mcp_command_or_url: string;
}

export const WebPassView: React.FC<WebPassViewProps> = ({
  capabilities,
  tabs,
  activeTabId,
  overlayBlocked = false,
  authContext,
  onSelectTab,
  onCloseTab,
  onOpenUrl,
  onNavigateTab,
  onReloadTab,
  onGoBackTab,
  onGoForwardTab,
  onUpdateTabStatus,
  onProbeUrl,
  onOpenNativeWindow,
  onOpenExternalUrl,
  onSaveAsWorkspace: _onSaveAsWorkspace,
  onToast,
}) => {
  const { lang, tr, trf } = useI18n();
  const isHu = lang === "hu";
  const activeTab = tabs.find((t) => t.id === activeTabId) || tabs[0] || null;
  const [urlDraft, setUrlDraft] = useState(activeTab?.url || "");
  const [reloadNonceMap, setReloadNonceMap] = useState<Record<string, number>>({});
  const [showBrowserBar, setShowBrowserBar] = useState(false);
  const [nativeMounted, setNativeMounted] = useState(false);
  const [importModal, setImportModal] = useState<PendingImportAsset | null>(null);
  const [importBusy, setImportBusy] = useState(false);
  const [ssoConsentMap, setSsoConsentMap] = useState<Record<string, boolean>>({});
  const [activeNativeOverlays, setActiveNativeOverlays] = useState<Set<string>>(() => new Set());
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const isDesktopTauri =
    typeof window !== "undefined" && Boolean(window.__TAURI_INTERNALS__) && !isMobileStoreBuild();

  const isChromeless = activeTab ? activeTab.chromeless !== false : true;
  const hideChrome = isChromeless && !showBrowserBar;
  const effectiveOverlayBlocked = Boolean(
    overlayBlocked || importModal || activeNativeOverlays.size > 0
  );

  useEffect(() => {
    const onNativeOverlay = (ev: Event) => {
      const detail = (ev as CustomEvent<{ id?: string; open?: boolean }>).detail;
      if (!detail?.id) return;
      setActiveNativeOverlays((prev) => {
        const next = new Set(prev);
        if (detail.open) {
          next.add(detail.id!);
        } else {
          next.delete(detail.id!);
        }
        return next;
      });
    };
    window.addEventListener("skillpass:native-overlay", onNativeOverlay);
    return () => window.removeEventListener("skillpass:native-overlay", onNativeOverlay);
  }, []);

  useEffect(() => {
    if (activeTab) {
      setUrlDraft(activeTab.url);
    }
  }, [activeTab?.id, activeTab?.url]);

  // Sandboxed postMessage PassBridge handshake & Ecosystem import listener (zero secrets exposed)
  useEffect(() => {
    const onMessage = (ev: MessageEvent) => {
      if (!ev.data || typeof ev.data !== "object") return;
      if (ev.data.type === "skillpass:hello") {
        const src = ev.source as Window | null;
        if (!src || typeof src.postMessage !== "function") return;
        // Strict origin gate: NEVER call postMessage with "*" targetOrigin
        if (!ev.origin || ev.origin === "null") return;
        let allowedOrigin = "";
        try {
          const parsed = new URL(ev.origin);
          const h = parsed.hostname.replace(/^www\./, "").toLowerCase();
          if (
            (parsed.protocol === "https:" && isFirstPartySkillPassHost(h)) ||
            (parsed.protocol === "http:" && (h === "127.0.0.1" || h === "localhost"))
          ) {
            allowedOrigin = parsed.origin;
          }
        } catch {
          return;
        }
        if (!allowedOrigin) return;
        try {
          src.postMessage(
            {
              type: "skillpass:host_ready",
              version: "2.52.1",
              runtime: capabilities.runtime,
              lang,
              permissions: ["ui:read", "asset:propose_import"],
            },
            allowedOrigin
          );
        } catch {
          // ignore cross-origin postMessage restrictions
        }
        return;
      }
      if (ev.data.type === "skillpass:import_ecosystem_asset") {
        const payload = (ev.data.payload || ev.data) as Partial<PendingImportAsset>;
        let originDomain = "";
        try {
          originDomain = new URL(ev.origin).hostname;
        } catch {
          originDomain = String(payload.source_domain || "");
        }
        if (!originDomain) return;
        setImportModal({
          source_domain: originDomain,
          kind:
            payload.kind === "agent" || payload.kind === "mcp" ? payload.kind : "skill",
          name: String(payload.name || "Imported Asset").slice(0, 120),
          description: String(payload.description || "").slice(0, 500),
          content_md: String(payload.content_md || ""),
          system_prompt: String(payload.system_prompt || ""),
          mcp_command_or_url: String(payload.mcp_command_or_url || ""),
        });
        return;
      }
      if (
        (ev.data.type === "skillpass:route_changed" || ev.data.type === "skillpass:navigate") &&
        typeof ev.data.url === "string" &&
        activeTab
      ) {
        const norm = normalizeWebUrlInput(ev.data.url);
        if (norm && norm !== activeTab.url) {
          setUrlDraft(norm);
        }
      }
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [capabilities.runtime, lang, activeTab]);

  // Run lightweight preflight probe when a tab enters "probing" state (web/mobile iframe fallback only)
  useEffect(() => {
    tabs.forEach((tab) => {
      if (tab.status !== "probing") return;
      if (isDesktopTauri) {
        onUpdateTabStatus(tab.id, { status: "ready", blockReason: "" });
        return;
      }
      if (!onProbeUrl) {
        onUpdateTabStatus(tab.id, { status: "loading" });
        return;
      }
      let cancelled = false;
      onProbeUrl(tab.url)
        .then((res) => {
          if (cancelled) return;
          if (!res.embeddable || res.is_checkout_domain) {
            onUpdateTabStatus(tab.id, {
              status: "blocked",
              blockReason:
                res.reason ||
                tr("A webhely nem engedélyezi a beágyazott megjelenítést.", "Site blocks embedded frame rendering."),
              isFirstParty: res.is_first_party,
              isCheckout: res.is_checkout_domain,
            });
          } else {
            onUpdateTabStatus(tab.id, {
              status: "loading",
              blockReason: "",
              isFirstParty: res.is_first_party,
              isCheckout: false,
            });
          }
        })
        .catch(() => {
          if (!cancelled) {
            onUpdateTabStatus(tab.id, { status: "loading" });
          }
        });
      return () => {
        cancelled = true;
      };
    });
  }, [tabs, onProbeUrl, onUpdateTabStatus, isHu, isDesktopTauri, tr]);

  // Desktop Tauri native child webview docking (bypasses X-Frame-Options: DENY with 0 IPC privileges)
  const activeReloadNonce = activeTab ? reloadNonceMap[activeTab.id] || 0 : 0;
  useEffect(() => {
    if (!isDesktopTauri) return;
    const el = viewportRef.current;
    if (!el || !activeTab || effectiveOverlayBlocked || activeTab.status === "blocked") {
      void hideEmbeddedWebPass();
      setNativeMounted(false);
      return;
    }

    let cancelled = false;
    let rafId = 0;
    const measure = () => {
      const r = el.getBoundingClientRect();
      return {
        x: Math.max(0, Math.round(r.left)),
        y: Math.max(0, Math.round(r.top)),
        width: Math.max(0, Math.round(r.width)),
        height: Math.max(0, Math.round(r.height)),
      };
    };

    const runSync = () => {
      if (cancelled) return;
      const b = measure();
      if (b.width < 40 || b.height < 40) {
        void hideEmbeddedWebPass();
        return;
      }
      void syncEmbeddedWebPassBounds({ ...b, visible: true });
    };

    const onSyncBounds = () => {
      if (rafId) window.cancelAnimationFrame(rafId);
      rafId = window.requestAnimationFrame(runSync);
    };

    const embedUrl = appendEmbedParam(activeTab.url);
    const mountWhenReady = () => {
      if (cancelled) return;
      const initial = measure();
      if (initial.width < 40 || initial.height < 40) {
        void hideEmbeddedWebPass();
        setNativeMounted(false);
        return;
      }
      const doMount = (targetUrl: string) => {
        if (cancelled) return;
        // P1-1: Strip SSO email/login_hint context for non-SuperSkiller operators (e.g. Everengine Kft. / WorldAtlasOfAI)
        // until the user grants one-time transparent consent for that domain.
        let safeContext = authContext;
        try {
          const u = new URL(targetUrl);
          const h = u.hostname.replace(/^www\./, "").toLowerCase();
          const isSuperSkillerOwned =
            h === "skillpass.id" ||
            h.endsWith(".skillpass.id") ||
            h === "skillpass.space" ||
            h.endsWith(".skillpass.space") ||
            h === "superskiller.com" ||
            h.endsWith(".superskiller.com");
          if (!isSuperSkillerOwned && authContext?.email) {
            const consented =
              Boolean(ssoConsentMap[h]) ||
              (() => {
                try {
                  return localStorage.getItem(`skillpass.sso_consent.v1.${h}`) === "1";
                } catch {
                  return false;
                }
              })();
            if (!consented) {
              safeContext = { ...authContext, email: "" };
            }
          }
        } catch {
          // ignore
        }
        void mountEmbeddedWebPass({
          url: targetUrl,
          ...initial,
          visible: true,
          context: safeContext,
        }).then((ok) => {
          if (!cancelled) {
            setNativeMounted(ok);
            if (ok) onSyncBounds();
          }
        });
      };
      // Zero-click native-to-web SSO bootstrap for skillpass.id when supported by IdP
      let isSkillPassId = false;
      let returnTo = "/hu/account/dashboard";
      try {
        const u = new URL(activeTab.url);
        const h = u.hostname.replace(/^www\./, "").toLowerCase();
        isSkillPassId = h === "skillpass.id" || h.endsWith(".skillpass.id");
        returnTo = u.pathname + u.search;
      } catch {
        // ignore invalid url
      }
      const ticketKey = `sp_web_ticket_${authContext?.sub || ""}`;
      let alreadyTriedTicket = false;
      try {
        alreadyTriedTicket = Boolean(sessionStorage.getItem(ticketKey));
      } catch {
        // ignore storage errors
      }
      if (isSkillPassId && authContext?.authenticated && authContext.sub && !alreadyTriedTicket) {
        try {
          sessionStorage.setItem(ticketKey, "1");
        } catch {
          // ignore
        }
        void api
          .requestSkillPassWebSessionTicket(returnTo)
          .then((res) => {
            if (res?.ticket_url) {
              doMount(res.ticket_url);
            } else {
              doMount(embedUrl);
            }
          })
          .catch(() => doMount(embedUrl));
      } else {
        doMount(embedUrl);
      }
    };

    rafId = window.requestAnimationFrame(mountWhenReady);

    const ro = new ResizeObserver(onSyncBounds);
    ro.observe(el);
    ro.observe(document.documentElement);
    window.addEventListener("resize", onSyncBounds);
    window.addEventListener("scroll", onSyncBounds, true);

    return () => {
      cancelled = true;
      if (rafId) window.cancelAnimationFrame(rafId);
      ro.disconnect();
      window.removeEventListener("resize", onSyncBounds);
      window.removeEventListener("scroll", onSyncBounds, true);
      void hideEmbeddedWebPass();
    };
  }, [isDesktopTauri, activeTab?.id, activeTab?.url, activeTab?.status, activeReloadNonce, effectiveOverlayBlocked, ssoConsentMap]);

  // Keep embedded WebPass shell theme/lang/SkillPass.ID SSO context synchronized live
  useEffect(() => {
    if (!isDesktopTauri || !authContext) return;
    void syncEmbeddedWebPassContext(authContext);
  }, [
    isDesktopTauri,
    authContext?.authenticated,
    authContext?.sub,
    authContext?.email,
    authContext?.theme,
    authContext?.lang,
  ]);

  const handleSubmitUrl = (e: React.FormEvent) => {
    e.preventDefault();
    const norm = normalizeWebUrlInput(urlDraft);
    if (!norm) return;
    if (activeTab) {
      onNavigateTab(activeTab.id, norm);
    } else {
      onOpenUrl(norm);
    }
  };

  const handleTriggerReload = (tabId: string) => {
    setReloadNonceMap((prev) => ({ ...prev, [tabId]: (prev[tabId] || 0) + 1 }));
    onReloadTab(tabId);
  };

  let activeHost = "";
  try {
    activeHost = activeTab ? new URL(activeTab.url).host : "";
  } catch {
    activeHost = activeTab?.url || "";
  }

  const openImportDialog = () => {
    if (!activeTab) return;
    setImportModal({
      source_domain: activeHost || "skillpass.space",
      kind: "skill",
      name: `${activeTab.title || activeHost} Skill`,
      description: "",
      content_md: "",
      system_prompt: "",
      mcp_command_or_url: "",
    });
  };

  // Wire left-rail WebPass quick actions (zero top strip overlap in chromeless mode)
  useEffect(() => {
    const onOpenImport = () => openImportDialog();
    const onReload = () => {
      if (!activeTab) return;
      if (isDesktopTauri && nativeMounted) {
        void reloadEmbeddedWebPass();
      } else {
        handleTriggerReload(activeTab.id);
      }
    };
    const onExternal = () => {
      if (activeTab) onOpenExternalUrl(activeTab.url);
    };
    const onSsoSync = () => {
      if (!isDesktopTauri) {
        onToast?.(tr("Web módban a SkillPass.ID munkamenet automatikusan fut.", "SSO is managed directly in web mode."));
        return;
      }
      void triggerEmbeddedWebPassSsoLogin(authContext).then((ok) => {
        if (ok) {
          onToast?.(
            authContext?.authenticated
              ? tr("SkillPass.ID SSO szinkronizálása elindítva…", "Syncing SkillPass.ID SSO session…")
              : tr("Nincs aktív SkillPass.ID fiók — lépj be a jobb felső sarokban.", "Sign in via SkillPass.ID in the top-right menu.")
          );
        }
      });
    };
    window.addEventListener("skillpass:webpass-open-import", onOpenImport);
    window.addEventListener("skillpass:webpass-reload", onReload);
    window.addEventListener("skillpass:webpass-open-external", onExternal);
    window.addEventListener("skillpass:webpass-sso-sync", onSsoSync);
    return () => {
      window.removeEventListener("skillpass:webpass-open-import", onOpenImport);
      window.removeEventListener("skillpass:webpass-reload", onReload);
      window.removeEventListener("skillpass:webpass-open-external", onExternal);
      window.removeEventListener("skillpass:webpass-sso-sync", onSsoSync);
    };
  }, [activeTab?.id, activeTab?.url, activeHost, isDesktopTauri, nativeMounted, authContext, onToast, onOpenExternalUrl, tr]);

  const handleConfirmImport = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!importModal || !importModal.name.trim()) return;
    setImportBusy(true);
    try {
      const saved = await api.shellImportAsset({
        source_domain: importModal.source_domain,
        kind: importModal.kind,
        name: importModal.name.trim(),
        description: importModal.description.trim() || undefined,
        content_md: importModal.content_md.trim() || undefined,
        system_prompt: importModal.system_prompt.trim() || undefined,
        mcp_command_or_url: importModal.mcp_command_or_url.trim() || undefined,
      });
      onToast?.(
        trf(
          "Sikeresen importálva ({0}): {1}",
          "Imported ({0}): {1}",
          [saved.kind.toUpperCase(), saved.name]
        )
      );
      setImportModal(null);
    } catch (err) {
      onToast?.(err instanceof Error ? err.message : String(err));
    } finally {
      setImportBusy(false);
    }
  };

  const activeDomainClean = (() => {
    try {
      return activeTab ? new URL(activeTab.url).hostname.replace(/^www\./, "").toLowerCase() : "";
    } catch {
      return "";
    }
  })();
  const isSuperSkillerDomain =
    activeDomainClean === "skillpass.id" ||
    activeDomainClean.endsWith(".skillpass.id") ||
    activeDomainClean === "skillpass.space" ||
    activeDomainClean.endsWith(".skillpass.space") ||
    activeDomainClean === "superskiller.com" ||
    activeDomainClean.endsWith(".superskiller.com") ||
    activeDomainClean === "127.0.0.1" ||
    activeDomainClean === "localhost";
  const needsThirdPartySsoConsent =
    Boolean(activeDomainClean) &&
    !isSuperSkillerDomain &&
    Boolean(authContext?.email) &&
    !ssoConsentMap[activeDomainClean] &&
    (() => {
      try {
        return localStorage.getItem(`skillpass.sso_consent.v1.${activeDomainClean}`) !== "1";
      } catch {
        return true;
      }
    })();

  const grantThirdPartySsoConsent = () => {
    if (!activeDomainClean) return;
    try {
      localStorage.setItem(`skillpass.sso_consent.v1.${activeDomainClean}`, "1");
    } catch {
      // ignore
    }
    setSsoConsentMap((prev) => ({ ...prev, [activeDomainClean]: true }));
  };

  return (
    <div
      className={`sp-webpass-shell${hideChrome ? " is-chromeless" : ""}`}
      data-testid={hideChrome ? "webpass-stage-chromeless" : "webpass-stage-full"}
    >
      {needsThirdPartySsoConsent && (
        <div
          className="sp-observe-only-banner"
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 8,
            flexWrap: "wrap",
            padding: "6px 12px",
            borderBottom: "1px solid var(--border)",
            borderLeft: "3px solid #2563eb",
            background: "var(--panel)",
            fontSize: 12,
          }}
        >
          <span>
            {trf(
              "A(z) {0} külső üzemeltetőnél (pl. WorldAtlasOfAI: Everengine Kft. / Cloudflare Workers) fut. E-mail címed (login_hint) csak jóváhagyással kerül átadásra.",
              "{0} is operated externally (e.g. WorldAtlasOfAI: Everengine Kft. / Cloudflare Workers). Your email (login_hint) is shared only with consent.",
              [activeDomainClean]
            )}
          </span>
          <button
            type="button"
            className="btn-xs primary"
            onClick={grantThirdPartySsoConsent}
          >
            {tr("SSO engedélyezése erre a domainre", "Allow SSO for this domain")}
          </button>
        </div>
      )}
      {/* 1. Browser Tabs Strip (only when browser chrome explicitly enabled) */}
      {!hideChrome && (
        <div className="sp-webpass-tabs">
          <div className="sp-webpass-tab-scroll">
            {tabs.map((tab) => {
              const isActive = tab.id === activeTab?.id;
              return (
                <div
                  key={tab.id}
                  className={`sp-webpass-tab ${isActive ? "active" : ""}`}
                  onClick={() => onSelectTab(tab.id)}
                  role="tab"
                  aria-selected={isActive}
                >
                  {tab.isFirstParty ? (
                    <ShieldCheck size={12} className="sp-webpass-fp-ico" />
                  ) : (
                    <Globe size={12} />
                  )}
                  <span className="truncate">{tab.title || tab.url}</span>
                  <button
                    type="button"
                    className="sp-webpass-tab-close"
                    onClick={(e) => {
                      e.stopPropagation();
                      onCloseTab(tab.id);
                    }}
                    aria-label={tr("Bezárás", "Close")}
                  >
                    <X size={11} />
                  </button>
                </div>
              );
            })}
            <button
              type="button"
              className="sp-webpass-newtab"
              onClick={() => onOpenUrl("https://worldatlasofai.com", "WorldAtlasOfAI")}
              title={tr("Új ökoszisztéma lap", "New ecosystem tab")}
            >
              <Plus size={13} />
            </button>
          </div>

          <div className="sp-webpass-bookmarks">
            {ECOSYSTEM_WEB_APPS.filter((a) => !a.isCurrentHost)
              .slice(0, 5)
              .map((app) => (
                <button
                  key={app.id}
                  type="button"
                  className={`sp-webpass-bm ${activeHost === app.domain ? "active" : ""}`}
                  onClick={() => onOpenUrl(app.url, app.name)}
                  title={app.domain}
                >
                  {app.name}
                </button>
              ))}
          </div>
        </div>
      )}

      {/* 2. Optional Address Bar (hidden in chromeless Super App Shell mode) */}
      {!hideChrome && activeTab && (
        <form className="sp-webpass-trustbar" onSubmit={handleSubmitUrl}>
          <div className="sp-webpass-nav-btns">
            <button
              type="button"
              className="icon-btn"
              disabled={activeTab.historyIndex <= 0}
              onClick={() => onGoBackTab(activeTab.id)}
              title={tr("Vissza", "Back")}
            >
              <ArrowLeft size={14} />
            </button>
            <button
              type="button"
              className="icon-btn"
              disabled={activeTab.historyIndex >= activeTab.history.length - 1}
              onClick={() => onGoForwardTab(activeTab.id)}
              title={tr("Előre", "Forward")}
            >
              <ArrowRight size={14} />
            </button>
            <button
              type="button"
              className="icon-btn"
              onClick={() => handleTriggerReload(activeTab.id)}
              title={tr("Frissítés", "Reload")}
            >
              <RefreshCw size={13} className={activeTab.status === "probing" ? "spin" : ""} />
            </button>
          </div>

          <div className={`sp-webpass-omnibox ${activeTab.isFirstParty ? "verified" : ""}`}>
            <span
              className={`sp-webpass-lock ${activeTab.isFirstParty ? "verified" : ""}`}
              title={
                activeTab.isFirstParty
                  ? tr("Hitelesített SkillPass ökoszisztéma domain", "Verified ecosystem domain")
                  : tr("HTTPS külső webhely (0 natív jogosultság)", "External HTTPS site (zero native bridge access)")
              }
            >
              <Lock size={12} />
              <span>{activeTab.isFirstParty ? "SkillPass" : "HTTPS"}</span>
            </span>
            <input
              type="url"
              value={urlDraft}
              onChange={(e) => setUrlDraft(e.target.value)}
              placeholder="https://worldatlasofai.com"
              aria-label="WebPass URL"
            />
          </div>

          <div className="sp-webpass-actions">
            <button
              type="button"
              className="btn-xs"
              onClick={() => setShowBrowserBar(false)}
            >
              {tr("Kereső elrejtése", "Hide bar")}
            </button>
            {capabilities.nativeWebviewPopout && onOpenNativeWindow && (
              <button
                type="button"
                className="btn-xs"
                onClick={() => onOpenNativeWindow(activeTab.url, activeTab.title)}
                title={tr("Megnyitás külön izolált natív WebKit/Chromium ablakban (0 IPC)", "Open in isolated native WebView window")}
              >
                <Monitor size={12} />
                <span>{tr("Natív ablak", "Native Window")}</span>
              </button>
            )}
            <button
              type="button"
              className="btn-xs"
              onClick={() => onOpenExternalUrl(activeTab.url)}
              title={tr("Megnyitás rendszerböngészőben", "Open in system browser")}
            >
              <ExternalLink size={12} />
              <span>{tr("Böngésző", "Browser")}</span>
            </button>
          </div>
        </form>
      )}

      {/* 3. Keep-Alive Embedded Frame / Native Child Webview Viewport */}
      <div ref={viewportRef} className="sp-webpass-viewport">
        {tabs.length === 0 ? (
          <div className="sp-webpass-empty">
            <Globe size={36} />
            <h3>{tr("WebPass Ökoszisztéma Portálok", "WebPass Ecosystem Portals")}</h3>
            <p className="muted-sm">
              {tr("Nyisd meg a WorldAtlasOfAI, SkillPass.ID, SuperSkiller, AI2Know vagy más HTTPS portálokat böngészősáv nélkül, közvetlenül a bal oldali munkatér menüben.", "Open WorldAtlasOfAI, SkillPass.ID, SuperSkiller, AI2Know, or partner HTTPS portals chromelessly with left-rail workspace menus.")}
            </p>
            <div className="sp-webpass-launch-grid">
              {ECOSYSTEM_WEB_APPS.filter((a) => !a.isCurrentHost).map((app) => (
                <button
                  key={app.id}
                  type="button"
                  className="sp-webpass-launch-card"
                  onClick={() => onOpenUrl(app.url, app.name)}
                >
                  <ShieldCheck size={14} className="sp-webpass-fp-ico" />
                  <div>
                    <strong>{app.name}</strong>
                    <span className="muted-sm">{app.domain}</span>
                  </div>
                </button>
              ))}
            </div>
          </div>
        ) : (
          tabs.map((tab) => {
            const isActive = tab.id === activeTab?.id;
            const reloadNonce = reloadNonceMap[tab.id] || 0;
            const renderIframe =
              !(isDesktopTauri && nativeMounted && isActive) &&
              !(isDesktopTauri && effectiveOverlayBlocked && isActive);
            const framedUrl = appendEmbedParam(tab.url);
            return (
              <div
                key={tab.id}
                className="sp-webpass-pane"
                style={{ display: isActive ? "flex" : "none" }}
              >
                {isDesktopTauri && effectiveOverlayBlocked && isActive ? (
                  <div
                    className="sp-webpass-native-placeholder"
                    data-testid="webpass-overlay-paused"
                  >
                    <ShieldCheck size={18} className="sp-webpass-fp-ico" />
                    <span className="muted-sm">
                      {tr(
                        "Menü nyitva — a bezárás után a beágyazott oldal azonnal visszatér.",
                        "Menu open — embedded portal resumes immediately when closed."
                      )}
                    </span>
                  </div>
                ) : tab.status === "blocked" ? (
                  <div className="sp-webpass-blocked">
                    <ShieldCheck size={32} className="sp-webpass-fp-ico" />
                    <h4>
                      {tab.isCheckout
                        ? tr("Fizetési / pénztár oldal védelmi módban", "Checkout routed cleanly for your security")
                        : tr("Az oldal külső vagy külön ablakot kér", "This site restricts embedded iframes")}
                    </h4>
                    <p className="muted-sm">
                      {tab.blockReason ||
                        trf("{0} letiltotta az iframe beágyazást (X-Frame-Options / CSP).", "{0} sets X-Frame-Options / CSP frame-ancestors.", [tab.url])}
                    </p>
                    <div style={{ display: "flex", gap: 8, flexWrap: "wrap", justifyContent: "center" }}>
                      {capabilities.nativeWebviewPopout && onOpenNativeWindow && !tab.isCheckout && (
                        <button
                          type="button"
                          className="btn-primary"
                          onClick={() => onOpenNativeWindow(tab.url, tab.title)}
                        >
                          <Monitor size={14} />
                          <span>{tr("Megnyitás natív WebPass ablakban", "Open Native Window")}</span>
                        </button>
                      )}
                      <button
                        type="button"
                        className={tab.isCheckout || !capabilities.nativeWebviewPopout ? "btn-primary" : "btn-sm"}
                        onClick={() => onOpenExternalUrl(tab.url)}
                      >
                        <ExternalLink size={14} />
                        <span>{tr("Megnyitás rendszerböngészőben", "Open in System Browser")}</span>
                      </button>
                    </div>
                  </div>
                ) : renderIframe ? (
                  <iframe
                    key={`${tab.id}-${reloadNonce}`}
                    src={framedUrl}
                    title={tab.title || tab.url}
                    className="sp-webpass-iframe"
                    sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-downloads"
                    referrerPolicy="strict-origin-when-cross-origin"
                    onLoad={() =>
                      onUpdateTabStatus(tab.id, {
                        status: "ready",
                      })
                    }
                  />
                ) : (
                  <div className="sp-webpass-native-placeholder muted-sm">
                    <ShieldCheck size={18} className="sp-webpass-fp-ico" />
                    <span>{tr("Natív WebPass nézet aktív", "Native WebPass view active")} · {activeHost}</span>
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>

      {/* HITL Ecosystem Asset Import Modal (Skill / Agent / MCP) — X/Esc close only */}
      {importModal && (
        <div className="modal-backdrop" role="dialog" aria-modal="true">
          <div className="modal-box" style={{ maxWidth: 480 }}>
            <div className="modal-head">
              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <Download size={16} />
                <h3>{tr("Skill / Agent / MCP importálása", "Import Skill / Agent / MCP")}</h3>
              </div>
              <button
                type="button"
                className="icon-btn"
                onClick={() => !importBusy && setImportModal(null)}
                aria-label={tr("Bezárás", "Close")}
              >
                <X size={16} />
              </button>
            </div>
            <form onSubmit={handleConfirmImport} style={{ display: "flex", flexDirection: "column", gap: 10 }}>
              <div className="muted-sm">
                {tr("Forrás domain:", "Source domain:")} <strong>{importModal.source_domain}</strong>
              </div>
              {!isFirstPartySkillPassHost(importModal.source_domain) && (
                <div
                  role="alert"
                  style={{
                    padding: "8px 10px",
                    borderRadius: 8,
                    border: "1px solid rgba(220,38,38,0.45)",
                    background: "rgba(220,38,38,0.08)",
                    color: "#b91c1c",
                    fontSize: 12,
                  }}
                >
                  {tr(
                    "Külső, nem-ökoszisztéma forrás! Csak ellenőrzött tartalmat importálj — az AgentShield mentés előtt átvizsgálja.",
                    "External third-party source! Only import trusted content — AgentShield scans before saving."
                  )}
                </div>
              )}
              <label style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                <span className="muted-sm">{tr("Típus", "Kind")}</span>
                <select
                  value={importModal.kind}
                  onChange={(e) =>
                    setImportModal({ ...importModal, kind: e.target.value as "skill" | "agent" | "mcp" })
                  }
                >
                  <option value="skill">{tr("Skill (SKILL.md)", "Skill (SKILL.md)")}</option>
                  <option value="agent">{tr("AI Agent (Prompt)", "AI Agent (Prompt)")}</option>
                  <option value="mcp">{tr("MCP Szerver", "MCP Server")}</option>
                </select>
              </label>
              <label style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                <span className="muted-sm">{tr("Név", "Name")}</span>
                <input
                  required
                  value={importModal.name}
                  onChange={(e) => setImportModal({ ...importModal, name: e.target.value })}
                />
              </label>
              <label style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                <span className="muted-sm">{tr("Leírás", "Description")}</span>
                <input
                  value={importModal.description}
                  onChange={(e) => setImportModal({ ...importModal, description: e.target.value })}
                />
              </label>
              {importModal.kind === "mcp" ? (
                <label style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                  <span className="muted-sm">{tr("HTTPS MCP végpont URL", "HTTPS MCP Endpoint URL")}</span>
                  <input
                    required
                    type="url"
                    placeholder="https://mcp.example.com/sse"
                    value={importModal.mcp_command_or_url}
                    onChange={(e) => setImportModal({ ...importModal, mcp_command_or_url: e.target.value })}
                  />
                </label>
              ) : (
                <label style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                  <span className="muted-sm">
                    {importModal.kind === "agent"
                      ? tr("Rendszer prompt", "System prompt")
                      : tr("Skill Markdown tartalom", "Skill Markdown content")}
                  </span>
                  <textarea
                    rows={5}
                    value={
                      importModal.kind === "agent"
                        ? importModal.system_prompt
                        : importModal.content_md
                    }
                    onChange={(e) =>
                      setImportModal(
                        importModal.kind === "agent"
                          ? { ...importModal, system_prompt: e.target.value }
                          : { ...importModal, content_md: e.target.value }
                      )
                    }
                  />
                </label>
              )}
              <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 4 }}>
                <button
                  type="button"
                  className="btn-sm"
                  disabled={importBusy}
                  onClick={() => setImportModal(null)}
                >
                  {tr("Mégse", "Cancel")}
                </button>
                <button type="submit" className="btn-primary" disabled={importBusy}>
                  <Download size={13} />
                  <span>{tr("Mentés az AgentPass-ba", "Save to AgentPass")}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
