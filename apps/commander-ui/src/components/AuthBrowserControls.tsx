import React, { useEffect, useState } from "react";
import { Check, Copy, ExternalLink, Globe, RefreshCw } from "lucide-react";
import { api, openAuthBrowserUrl } from "../api/client";
import { useI18n } from "../i18n/I18nContext";
import type { DetectedBrowserDto } from "../types/api";

const STORAGE_KEY = "skillpass_auth_browser";

function readSavedBrowserId(): string {
  try {
    return window.localStorage.getItem(STORAGE_KEY) || "default";
  } catch {
    return "default";
  }
}

export function useAuthBrowserSelection() {
  const [browsers, setBrowsers] = useState<DetectedBrowserDto[]>([
    { id: "default", name: "System Default", available: true, is_default: true },
    { id: "copy_only", name: "Copy Link Only (Manual)", available: true, is_default: false },
  ]);
  const [selectedBrowser, setSelectedBrowserState] = useState<string>(readSavedBrowserId);

  useEffect(() => {
    let mounted = true;
    api
      .authListBrowsers()
      .then((list) => {
        if (!mounted || !Array.isArray(list) || list.length === 0) return;
        setBrowsers(list);
        setSelectedBrowserState((cur) =>
          list.some((b) => b.id === cur) ? cur : "default"
        );
      })
      .catch(() => {
        // Offline/early startup fallback keeps default + copy_only
      });
    return () => {
      mounted = false;
    };
  }, []);

  const setSelectedBrowser = (nextId: string) => {
    setSelectedBrowserState(nextId);
    try {
      window.localStorage.setItem(STORAGE_KEY, nextId);
    } catch {
      // ignore storage quota
    }
  };

  return { browsers, selectedBrowser, setSelectedBrowser };
}

export const AuthBrowserSelect: React.FC<{
  browsers: DetectedBrowserDto[];
  value: string;
  onChange: (browserId: string) => void;
  compact?: boolean;
}> = ({ browsers, value, onChange, compact = false }) => {
  const { tr } = useI18n();
  const labelFor = (b: DetectedBrowserDto) => {
    if (b.id === "default") return tr("Rendszer alapértelmezett böngésző", "System Default Browser");
    if (b.id === "copy_only") return tr("Csak link másolása (kézi megnyitás)", "Copy Link Only (Manual)");
    return b.name;
  };
  return (
    <label
      style={{
        display: "flex",
        alignItems: "center",
        gap: 6,
        fontSize: 12,
        width: compact ? "100%" : "auto",
      }}
    >
      <Globe size={13} style={{ flexShrink: 0, opacity: 0.72 }} />
      <select
        aria-label={tr("Belépési böngésző kiválasztása", "Select sign-in browser")}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        style={{
          flex: compact ? 1 : undefined,
          minWidth: compact ? 0 : 190,
          fontSize: 12,
          padding: "5px 8px",
          borderRadius: 7,
          border: "1px solid var(--border)",
          background: "var(--panel)",
          color: "var(--text)",
        }}
      >
        {browsers.map((b) => (
          <option key={b.id} value={b.id}>
            {labelFor(b)}
          </option>
        ))}
      </select>
    </label>
  );
};

export const AuthPendingUrlActions: React.FC<{
  pendingUrl: string;
  selectedBrowser: string;
  onNotify?: (msg: string) => void;
}> = ({ pendingUrl, selectedBrowser, onNotify }) => {
  const { tr } = useI18n();
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(pendingUrl);
      setCopied(true);
      onNotify?.(
        tr(
          "Eredeti belépési link kimásolva — illeszd be a kívánt böngészőbe!",
          "Original login URL copied — paste into your chosen browser!"
        )
      );
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // ignore clipboard errors
    }
  };

  const handleReopen = async () => {
    if (selectedBrowser === "copy_only") {
      await handleCopy();
      return;
    }
    if (typeof window !== "undefined" && window.SkillPassAndroid) {
      openAuthBrowserUrl(pendingUrl);
      return;
    }
    try {
      await api.authOpenPendingInBrowser(selectedBrowser);
    } catch {
      openAuthBrowserUrl(pendingUrl);
    }
  };

  return (
    <div style={{ display: "flex", flexWrap: "wrap", gap: 6, width: "100%" }}>
      {selectedBrowser !== "copy_only" && (
        <button
          type="button"
          className="btn-sm primary"
          onClick={() => void handleReopen()}
        >
          <ExternalLink size={13} />{" "}
          {tr("Megnyitás választott böngészőben", "Open in Selected Browser")}
        </button>
      )}
      <button
        type="button"
        className={selectedBrowser === "copy_only" ? "btn-sm primary" : "btn-sm"}
        onClick={() => void handleCopy()}
        title={tr(
          "Az eredeti OIDC kezdő URL másolása (új CSRF munkamenettel nyílik meg bármelyik böngészőben)",
          "Copy the original OIDC start URL (creates a fresh CSRF cookie in any browser)"
        )}
      >
        {copied ? <Check size={13} /> : <Copy size={13} />}{" "}
        {copied
          ? tr("Link kimásolva!", "Link Copied!")
          : tr("Eredeti belépési link másolása", "Copy Original Login Link")}
      </button>
    </div>
  );
};

export const AuthCsrfHint: React.FC<{
  errorText?: string | null;
  onRetryFresh?: () => void;
}> = ({ errorText, onRetryFresh }) => {
  const { tr } = useI18n();
  const raw = (errorText || "").toLowerCase();
  if (!raw.includes("request_forbidden") && !raw.includes("csrf")) {
    return null;
  }
  return (
    <div
      className="sp-auth-hint"
      style={{
        marginTop: 6,
        padding: "8px 10px",
        borderRadius: 8,
        border: "1px solid rgba(245, 158, 11, 0.45)",
        background: "rgba(245, 158, 11, 0.12)",
        fontSize: 12,
        display: "flex",
        flexDirection: "column",
        gap: 6,
      }}
    >
      <span>
        {tr(
          "Tipp: A CSRF süti hiányzik ebből a böngészőből (pl. ha egy már átirányított URL-t vittél át másik böngészőbe). Válaszd ki feljebb a célböngészőt — vagy használd a „Csak link másolása” módot — és indíts új belépést!",
          "Tip: The browser is missing the CSRF session cookie (e.g., copying an already-redirected URL to another browser). Choose your target browser above — or 'Copy Link Only' — and start a fresh login."
        )}
      </span>
      {onRetryFresh && (
        <button
          type="button"
          className="btn-xs primary"
          style={{ alignSelf: "flex-start" }}
          onClick={onRetryFresh}
        >
          <RefreshCw size={12} />{" "}
          {tr("Új belépés indítása választott böngészővel", "Start Fresh Login in Selected Browser")}
        </button>
      )}
    </div>
  );
};
