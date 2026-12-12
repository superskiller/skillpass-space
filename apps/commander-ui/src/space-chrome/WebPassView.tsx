import React, { useEffect, useState } from "react";
import {
  ArrowLeft,
  ArrowRight,
  ExternalLink,
  Globe,
  Lock,
  Monitor,
  Plus,
  RefreshCw,
  ShieldCheck,
  X,
} from "lucide-react";
import { useI18n } from "../i18n/I18nContext";
import type { WebPassProbeResult } from "../types/api";
import { ECOSYSTEM_WEB_APPS, normalizeWebUrlInput } from "./ecosystemCatalog";
import type { SpaceChromeCapabilities, WebPassTab } from "./types";

interface WebPassViewProps {
  capabilities: SpaceChromeCapabilities;
  tabs: WebPassTab[];
  activeTabId: string;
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
}

export const WebPassView: React.FC<WebPassViewProps> = ({
  capabilities,
  tabs,
  activeTabId,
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
}) => {
  const { lang } = useI18n();
  const isHu = lang === "hu";
  const activeTab = tabs.find((t) => t.id === activeTabId) || tabs[0] || null;
  const [urlDraft, setUrlDraft] = useState(activeTab?.url || "");
  const [reloadNonceMap, setReloadNonceMap] = useState<Record<string, number>>({});

  useEffect(() => {
    if (activeTab) {
      setUrlDraft(activeTab.url);
    }
  }, [activeTab?.id, activeTab?.url]);

  // Sandboxed postMessage PassBridge handshake for embedded marketplace/web apps (zero secrets exposed)
  useEffect(() => {
    const onMessage = (ev: MessageEvent) => {
      if (!ev.data || ev.data.type !== "skillpass:hello") return;
      const src = ev.source as Window | null;
      if (!src || typeof src.postMessage !== "function") return;
      try {
        src.postMessage(
          {
            type: "skillpass:host_ready",
            version: "2.10.0",
            runtime: capabilities.runtime,
            lang,
            permissions: ["ui:read"],
          },
          ev.origin && ev.origin !== "null" ? ev.origin : "*"
        );
      } catch {
        // ignore cross-origin postMessage restrictions
      }
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [capabilities.runtime, lang]);

  // Run lightweight preflight probe when a tab enters "probing" state
  useEffect(() => {
    tabs.forEach((tab) => {
      if (tab.status !== "probing") return;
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
                (isHu
                  ? "A webhely nem engedélyezi a beágyazott megjelenítést."
                  : "Site blocks embedded frame rendering."),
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
  }, [tabs, onProbeUrl, onUpdateTabStatus, isHu]);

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

  return (
    <div className="sp-webpass-shell">
      {/* 1. Browser Tabs Strip */}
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
                  aria-label={isHu ? "Bezárás" : "Close"}
                >
                  <X size={11} />
                </button>
              </div>
            );
          })}
          <button
            type="button"
            className="sp-webpass-newtab"
            onClick={() => onOpenUrl("https://app.superskiller.com", "SuperSkiller")}
            title={isHu ? "Új ökoszisztéma lap" : "New ecosystem tab"}
          >
            <Plus size={13} />
          </button>
        </div>

        {/* Quick Ecosystem Bookmarks */}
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

      {/* 2. Mandatory Non-Hideable Trust & Address Bar */}
      {activeTab && (
        <form className="sp-webpass-trustbar" onSubmit={handleSubmitUrl}>
          <div className="sp-webpass-nav-btns">
            <button
              type="button"
              className="icon-btn"
              disabled={activeTab.historyIndex <= 0}
              onClick={() => onGoBackTab(activeTab.id)}
              title={isHu ? "Vissza" : "Back"}
            >
              <ArrowLeft size={14} />
            </button>
            <button
              type="button"
              className="icon-btn"
              disabled={activeTab.historyIndex >= activeTab.history.length - 1}
              onClick={() => onGoForwardTab(activeTab.id)}
              title={isHu ? "Előre" : "Forward"}
            >
              <ArrowRight size={14} />
            </button>
            <button
              type="button"
              className="icon-btn"
              onClick={() => handleTriggerReload(activeTab.id)}
              title={isHu ? "Frissítés" : "Reload"}
            >
              <RefreshCw size={13} className={activeTab.status === "probing" ? "spin" : ""} />
            </button>
          </div>

          <div className={`sp-webpass-omnibox ${activeTab.isFirstParty ? "verified" : ""}`}>
            <span
              className={`sp-webpass-lock ${activeTab.isFirstParty ? "verified" : ""}`}
              title={
                activeTab.isFirstParty
                  ? isHu
                    ? "Hitelesített SkillPass ökoszisztéma domain"
                    : "Verified ecosystem domain"
                  : isHu
                    ? "HTTPS külső webhely (0 natív jogosultság)"
                    : "External HTTPS site (zero native bridge access)"
              }
            >
              <Lock size={12} />
              <span>{activeTab.isFirstParty ? "SkillPass" : "HTTPS"}</span>
            </span>
            <input
              type="url"
              value={urlDraft}
              onChange={(e) => setUrlDraft(e.target.value)}
              placeholder="https://app.superskiller.com"
              aria-label="WebPass URL"
            />
          </div>

          <div className="sp-webpass-actions">
            {capabilities.nativeWebviewPopout && onOpenNativeWindow && (
              <button
                type="button"
                className="btn-xs"
                onClick={() => onOpenNativeWindow(activeTab.url, activeTab.title)}
                title={
                  isHu
                    ? "Megnyitás külön izolált natív WebKit/Chromium ablakban (0 IPC)"
                    : "Open in isolated native WebView window"
                }
              >
                <Monitor size={12} />
                <span>{isHu ? "Natív ablak" : "Native Window"}</span>
              </button>
            )}
            <button
              type="button"
              className="btn-xs"
              onClick={() => onOpenExternalUrl(activeTab.url)}
              title={isHu ? "Megnyitás rendszerböngészőben" : "Open in system browser"}
            >
              <ExternalLink size={12} />
              <span>{isHu ? "Böngésző" : "Browser"}</span>
            </button>
          </div>
        </form>
      )}

      {/* 3. Keep-Alive Embedded Frame Viewport */}
      <div className="sp-webpass-viewport">
        {tabs.length === 0 ? (
          <div className="sp-webpass-empty">
            <Globe size={36} />
            <h3>{isHu ? "WebPass Ökoszisztéma Böngésző" : "WebPass Ecosystem Browser"}</h3>
            <p className="muted-sm">
              {isHu
                ? "Nyisd meg a SuperSkiller, AI2Know, AIBOS Club vagy más HTTPS weboldalakat közvetlenül a munkateredben."
                : "Open SuperSkiller, AI2Know, AIBOS Club, or partner HTTPS sites inside your workspace."}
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
            return (
              <div
                key={tab.id}
                className="sp-webpass-pane"
                style={{ display: isActive ? "flex" : "none" }}
              >
                {tab.status === "blocked" ? (
                  <div className="sp-webpass-blocked">
                    <ShieldCheck size={32} className="sp-webpass-fp-ico" />
                    <h4>
                      {tab.isCheckout
                        ? isHu
                          ? "Fizetési / pénztár oldal védelmi módban"
                          : "Checkout routed cleanly for your security"
                        : isHu
                          ? "Az oldal külső vagy külön ablakot kér"
                          : "This site restricts embedded iframes"}
                    </h4>
                    <p className="muted-sm">
                      {tab.blockReason ||
                        (isHu
                          ? `${tab.url} letiltotta az iframe beágyazást (X-Frame-Options / CSP).`
                          : `${tab.url} sets X-Frame-Options / CSP frame-ancestors.`)}
                    </p>
                    <div style={{ display: "flex", gap: 8, flexWrap: "wrap", justifyContent: "center" }}>
                      {capabilities.nativeWebviewPopout && onOpenNativeWindow && !tab.isCheckout && (
                        <button
                          type="button"
                          className="btn-primary"
                          onClick={() => onOpenNativeWindow(tab.url, tab.title)}
                        >
                          <Monitor size={14} />
                          <span>
                            {isHu ? "Megnyitás natív WebPass ablakban" : "Open Native Window"}
                          </span>
                        </button>
                      )}
                      <button
                        type="button"
                        className={tab.isCheckout || !capabilities.nativeWebviewPopout ? "btn-primary" : "btn-sm"}
                        onClick={() => onOpenExternalUrl(tab.url)}
                      >
                        <ExternalLink size={14} />
                        <span>
                          {isHu ? "Megnyitás rendszerböngészőben" : "Open in System Browser"}
                        </span>
                      </button>
                    </div>
                  </div>
                ) : (
                  <iframe
                    key={`${tab.id}-${reloadNonce}`}
                    src={tab.url}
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
                )}
              </div>
            );
          })
        )}
      </div>
    </div>
  );
};
