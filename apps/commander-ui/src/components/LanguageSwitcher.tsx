import React, { useEffect, useId, useMemo, useRef, useState } from "react";
import { Check, ChevronDown, Globe, Languages, Search } from "lucide-react";
import { useI18n, type LanguageOption } from "../i18n/I18nContext";

export type FlagSize = "sm" | "md" | "lg";

const FLAG_DIMS: Record<FlagSize, { w: number; h: number }> = {
  sm: { w: 18, h: 13 },
  md: { w: 22, h: 16 },
  lg: { w: 30, h: 22 },
};

type TricolorSpec =
  | { dir: "h"; colors: [string, string, string] }
  | { dir: "v"; colors: [string, string, string] };

const TRICOLORS: Record<string, TricolorSpec> = {
  hu: { dir: "h", colors: ["#CD2A3E", "#FFFFFF", "#436F4D"] },
  de: { dir: "h", colors: ["#111827", "#DD0000", "#FFCE00"] },
  ro: { dir: "v", colors: ["#002B7F", "#FCD116", "#CE1126"] },
  fr: { dir: "v", colors: ["#002395", "#FFFFFF", "#ED2939"] },
  it: { dir: "v", colors: ["#009246", "#FFFFFF", "#CE2B37"] },
  nl: { dir: "h", colors: ["#AE1C28", "#FFFFFF", "#21468B"] },
  ru: { dir: "h", colors: ["#FFFFFF", "#0039A6", "#D52B1E"] },
  at: { dir: "h", colors: ["#ED2939", "#FFFFFF", "#ED2939"] },
  hr: { dir: "h", colors: ["#FF0000", "#FFFFFF", "#171796"] },
};

/**
 * Crisp inline vector country/language flag rendered identically across desktop & mobile OSes.
 */
export const LanguageFlag: React.FC<{
  code: string;
  size?: FlagSize;
  className?: string;
}> = ({ code, size = "md", className = "" }) => {
  const clipId = useId();
  const norm = code.trim().toLowerCase().split(/[-_]/)[0];
  const { w, h } = FLAG_DIMS[size];

  const renderSvg = (children: React.ReactNode) => (
    <svg
      className={`lang-flag-svg lang-flag-${size} ${className}`.trim()}
      width={w}
      height={h}
      viewBox="0 0 24 18"
      aria-hidden="true"
    >
      <defs>
        <clipPath id={clipId}>
          <rect x="0" y="0" width="24" height="18" rx="2.5" ry="2.5" />
        </clipPath>
      </defs>
      <g clipPath={`url(#${clipId})`}>{children}</g>
    </svg>
  );

  const tri = TRICOLORS[norm];
  if (tri) {
    if (tri.dir === "h") {
      return renderSvg(
        <>
          <rect x="0" y="0" width="24" height="6" fill={tri.colors[0]} />
          <rect x="0" y="6" width="24" height="6" fill={tri.colors[1]} />
          <rect x="0" y="12" width="24" height="6" fill={tri.colors[2]} />
        </>
      );
    }
    return renderSvg(
      <>
        <rect x="0" y="0" width="8" height="18" fill={tri.colors[0]} />
        <rect x="8" y="0" width="8" height="18" fill={tri.colors[1]} />
        <rect x="16" y="0" width="8" height="18" fill={tri.colors[2]} />
      </>
    );
  }

  switch (norm) {
    case "en":
    case "gb":
      return renderSvg(
        <>
          <rect x="0" y="0" width="24" height="18" fill="#012169" />
          <path d="M0 0 L24 18 M24 0 L0 18" stroke="#FFFFFF" strokeWidth="3.4" />
          <path d="M0 0 L24 18 M24 0 L0 18" stroke="#C8102E" strokeWidth="1.5" />
          <rect x="9.5" y="0" width="5" height="18" fill="#FFFFFF" />
          <rect x="0" y="6.5" width="24" height="5" fill="#FFFFFF" />
          <rect x="10.5" y="0" width="3" height="18" fill="#C8102E" />
          <rect x="0" y="7.5" width="24" height="3" fill="#C8102E" />
        </>
      );
    case "us":
      return renderSvg(
        <>
          <rect x="0" y="0" width="24" height="18" fill="#FFFFFF" />
          {[0, 4, 8, 12, 16].map((y) => (
            <rect key={y} x="0" y={y} width="24" height="2" fill="#B22234" />
          ))}
          <rect x="0" y="0" width="11" height="10" fill="#3C3B6E" />
          <circle cx="3" cy="3" r="0.8" fill="#FFFFFF" />
          <circle cx="7.5" cy="3" r="0.8" fill="#FFFFFF" />
          <circle cx="5.2" cy="5.2" r="0.8" fill="#FFFFFF" />
          <circle cx="3" cy="7.4" r="0.8" fill="#FFFFFF" />
          <circle cx="7.5" cy="7.4" r="0.8" fill="#FFFFFF" />
        </>
      );
    case "es":
      return renderSvg(
        <>
          <rect x="0" y="0" width="24" height="4.5" fill="#AA151B" />
          <rect x="0" y="4.5" width="24" height="9" fill="#F1BF00" />
          <rect x="0" y="13.5" width="24" height="4.5" fill="#AA151B" />
          <rect x="5.4" y="6.8" width="2.8" height="4.4" rx="0.8" fill="#AA151B" />
          <rect x="6.1" y="7.5" width="1.4" height="2.4" rx="0.4" fill="#F1BF00" />
        </>
      );
    case "tr":
      return renderSvg(
        <>
          <rect x="0" y="0" width="24" height="18" fill="#E30A17" />
          <circle cx="9.6" cy="9" r="4.3" fill="#FFFFFF" />
          <circle cx="10.8" cy="9" r="3.45" fill="#E30A17" />
          <polygon
            points="15.8,9 14.3,9.5 14.7,11 13.7,9.8 12.2,10.2 13.1,9 12.2,7.8 13.7,8.2 14.7,7 14.3,8.5"
            fill="#FFFFFF"
          />
        </>
      );
    case "sk":
      return renderSvg(
        <>
          <rect x="0" y="0" width="24" height="6" fill="#FFFFFF" />
          <rect x="0" y="6" width="24" height="6" fill="#0B4EA2" />
          <rect x="0" y="12" width="24" height="6" fill="#EE1C25" />
          <path
            d="M4.6 4.5 H9.8 V9.2 C9.8 11.4 7.2 13.2 7.2 13.2 C7.2 13.2 4.6 11.4 4.6 9.2 Z"
            fill="#EE1C25"
            stroke="#FFFFFF"
            strokeWidth="0.6"
          />
          <path
            d="M7.2 5.7 V11.4 M5.9 7.2 H8.5 M5.5 8.9 H8.9"
            stroke="#FFFFFF"
            strokeWidth="0.9"
            strokeLinecap="round"
          />
        </>
      );
    case "sr":
    case "rs":
      return renderSvg(
        <>
          <rect x="0" y="0" width="24" height="6" fill="#C6363C" />
          <rect x="0" y="6" width="24" height="6" fill="#0C4076" />
          <rect x="0" y="12" width="24" height="6" fill="#FFFFFF" />
          <path
            d="M5.2 4.8 H9.4 V9.5 C9.4 11.3 7.3 12.8 7.3 12.8 C7.3 12.8 5.2 11.3 5.2 9.5 Z"
            fill="#C6363C"
            stroke="#F4C430"
            strokeWidth="0.6"
          />
          <rect x="6.1" y="6.6" width="2.4" height="3.2" rx="0.6" fill="#FFFFFF" />
        </>
      );
    case "pl":
      return renderSvg(
        <>
          <rect x="0" y="0" width="24" height="9" fill="#FFFFFF" />
          <rect x="0" y="9" width="24" height="9" fill="#DC143C" />
        </>
      );
    case "cz":
    case "cs":
      return renderSvg(
        <>
          <rect x="0" y="0" width="24" height="9" fill="#FFFFFF" />
          <rect x="0" y="9" width="24" height="9" fill="#D7141A" />
          <polygon points="0,0 11,9 0,18" fill="#11457E" />
        </>
      );
    case "ua":
    case "uk":
      return renderSvg(
        <>
          <rect x="0" y="0" width="24" height="9" fill="#0057B7" />
          <rect x="0" y="9" width="24" height="9" fill="#FFD700" />
        </>
      );
    case "ja":
    case "jp":
      return renderSvg(
        <>
          <rect x="0" y="0" width="24" height="18" fill="#FFFFFF" />
          <circle cx="12" cy="9" r="4.8" fill="#BC002D" />
        </>
      );
    case "zh":
    case "cn":
      return renderSvg(
        <>
          <rect x="0" y="0" width="24" height="18" fill="#DE2910" />
          <polygon points="4.5,2.5 5.2,4.5 7.2,4.5 5.6,5.7 6.2,7.6 4.5,6.4 2.8,7.6 3.4,5.7 1.8,4.5 3.8,4.5" fill="#FFDE00" />
          <circle cx="8.8" cy="2.6" r="0.7" fill="#FFDE00" />
          <circle cx="9.8" cy="4.2" r="0.7" fill="#FFDE00" />
          <circle cx="9.8" cy="6.1" r="0.7" fill="#FFDE00" />
          <circle cx="8.6" cy="7.6" r="0.7" fill="#FFDE00" />
        </>
      );
    case "ko":
    case "kr":
      return renderSvg(
        <>
          <rect x="0" y="0" width="24" height="18" fill="#FFFFFF" />
          <path d="M12 4.5 A4.5 4.5 0 0 1 12 13.5 A2.25 2.25 0 0 1 12 9 A2.25 2.25 0 0 0 12 4.5 Z" fill="#C60C30" />
          <path d="M12 13.5 A4.5 4.5 0 0 1 12 4.5 A2.25 2.25 0 0 1 12 9 A2.25 2.25 0 0 0 12 13.5 Z" fill="#003478" />
        </>
      );
    case "sv":
    case "se":
      return renderSvg(
        <>
          <rect x="0" y="0" width="24" height="18" fill="#006AA7" />
          <rect x="7" y="0" width="3.5" height="18" fill="#FECC00" />
          <rect x="0" y="7.2" width="24" height="3.6" fill="#FECC00" />
        </>
      );
    case "fi":
      return renderSvg(
        <>
          <rect x="0" y="0" width="24" height="18" fill="#FFFFFF" />
          <rect x="6.5" y="0" width="4" height="18" fill="#003580" />
          <rect x="0" y="7" width="24" height="4" fill="#003580" />
        </>
      );
    case "da":
    case "dk":
      return renderSvg(
        <>
          <rect x="0" y="0" width="24" height="18" fill="#C8102E" />
          <rect x="7" y="0" width="3" height="18" fill="#FFFFFF" />
          <rect x="0" y="7.5" width="24" height="3" fill="#FFFFFF" />
        </>
      );
    case "no":
    case "nb":
      return renderSvg(
        <>
          <rect x="0" y="0" width="24" height="18" fill="#BA0C2F" />
          <rect x="6.5" y="0" width="4.5" height="18" fill="#FFFFFF" />
          <rect x="0" y="6.8" width="24" height="4.4" fill="#FFFFFF" />
          <rect x="7.5" y="0" width="2.5" height="18" fill="#00205B" />
          <rect x="0" y="7.8" width="24" height="2.4" fill="#00205B" />
        </>
      );
    case "el":
    case "gr":
      return renderSvg(
        <>
          <rect x="0" y="0" width="24" height="18" fill="#0D5EAF" />
          <rect x="0" y="2" width="24" height="2" fill="#FFFFFF" />
          <rect x="0" y="6" width="24" height="2" fill="#FFFFFF" />
          <rect x="0" y="10" width="24" height="2" fill="#FFFFFF" />
          <rect x="0" y="14" width="24" height="2" fill="#FFFFFF" />
          <rect x="0" y="0" width="10" height="10" fill="#0D5EAF" />
          <rect x="4" y="0" width="2" height="10" fill="#FFFFFF" />
          <rect x="0" y="4" width="10" height="2" fill="#FFFFFF" />
        </>
      );
    case "bg":
      return renderSvg(
        <>
          <rect x="0" y="0" width="24" height="6" fill="#FFFFFF" />
          <rect x="0" y="6" width="24" height="6" fill="#00966E" />
          <rect x="0" y="12" width="24" height="6" fill="#D62612" />
        </>
      );
    case "sl":
    case "si":
      return renderSvg(
        <>
          <rect x="0" y="0" width="24" height="6" fill="#FFFFFF" />
          <rect x="0" y="6" width="24" height="6" fill="#005DA4" />
          <rect x="0" y="12" width="24" height="6" fill="#ED1C24" />
        </>
      );
    case "pt":
      return renderSvg(
        <>
          <rect x="0" y="0" width="9.5" height="18" fill="#006600" />
          <rect x="9.5" y="0" width="14.5" height="18" fill="#FF0000" />
          <circle cx="9.5" cy="9" r="3" fill="#FFCC00" />
        </>
      );
    case "he":
    case "il":
      return renderSvg(
        <>
          <rect x="0" y="0" width="24" height="18" fill="#FFFFFF" />
          <rect x="0" y="2.2" width="24" height="2.4" fill="#0038B8" />
          <rect x="0" y="13.4" width="24" height="2.4" fill="#0038B8" />
          <polygon
            points="12,5.6 14.9,10.6 9.1,10.6"
            fill="none"
            stroke="#0038B8"
            strokeWidth="0.9"
          />
          <polygon
            points="12,12.4 14.9,7.4 9.1,7.4"
            fill="none"
            stroke="#0038B8"
            strokeWidth="0.9"
          />
        </>
      );
    case "ar":
    case "sa":
      return renderSvg(
        <>
          <rect x="0" y="0" width="24" height="18" fill="#006C35" />
          <path
            d="M6 7.2 H18 M8.5 5.4 Q12 8.2 15.5 5.4 M7 9.5 H17"
            fill="none"
            stroke="#FFFFFF"
            strokeWidth="1.1"
            strokeLinecap="round"
          />
          <rect x="6.5" y="12.2" width="11" height="1.2" rx="0.6" fill="#FFFFFF" />
          <rect x="15.2" y="11.4" width="1.1" height="2.8" rx="0.4" fill="#FFFFFF" />
        </>
      );
    case "hi":
    case "in":
      return renderSvg(
        <>
          <rect x="0" y="0" width="24" height="6" fill="#FF9933" />
          <rect x="0" y="6" width="24" height="6" fill="#FFFFFF" />
          <rect x="0" y="12" width="24" height="6" fill="#138808" />
          <circle cx="12" cy="9" r="2.1" fill="none" stroke="#000080" strokeWidth="0.8" />
          <circle cx="12" cy="9" r="0.55" fill="#000080" />
        </>
      );
    case "bn":
    case "bd":
      return renderSvg(
        <>
          <rect x="0" y="0" width="24" height="18" fill="#006A4E" />
          <circle cx="10.8" cy="9" r="4.6" fill="#F42A41" />
        </>
      );
    case "vi":
    case "vn":
      return renderSvg(
        <>
          <rect x="0" y="0" width="24" height="18" fill="#DA251D" />
          <polygon
            points="12,4.2 13.3,8.1 17.4,8.1 14.1,10.5 15.4,14.4 12,12 8.6,14.4 9.9,10.5 6.6,8.1 10.7,8.1"
            fill="#FFFF00"
          />
        </>
      );
    case "ch":
      return renderSvg(
        <>
          <rect x="0" y="0" width="24" height="18" fill="#D52B1E" />
          <rect x="10.2" y="3.5" width="3.6" height="11" fill="#FFFFFF" />
          <rect x="6.5" y="7.2" width="11" height="3.6" fill="#FFFFFF" />
        </>
      );
    default:
      return (
        <span
          className={`lang-flag-fallback lang-flag-${size} ${className}`.trim()}
          style={{ width: w, height: h }}
          aria-hidden="true"
        >
          <Globe size={size === "lg" ? 13 : 10} />
        </span>
      );
  }
};

function langSubtitle(item: LanguageOption): string {
  const parts: string[] = [];
  if (item.englishName && item.englishName.toLowerCase() !== item.name.toLowerCase()) {
    parts.push(item.englishName);
  } else if (!item.builtin) {
    parts.push("Custom");
  }
  parts.push(item.code.toUpperCase());
  return parts.join(" · ");
}

export interface LanguageSwitcherProps {
  variant?: "popover" | "cards" | "pills";
  value?: string;
  onChange?: (code: string) => void;
  compact?: boolean;
  onManageLanguages?: () => void;
  className?: string;
}

export const LanguageSwitcher: React.FC<LanguageSwitcherProps> = ({
  variant = "popover",
  value,
  onChange,
  compact = false,
  onManageLanguages,
  className = "",
}) => {
  const { lang, setLang, languages, t } = useI18n();
  const activeCode = value ?? lang;
  const selectLang = (code: string) => {
    if (onChange) {
      onChange(code);
    } else {
      setLang(code);
    }
  };

  const activeItem = useMemo(
    () =>
      languages.find((l) => l.code === activeCode) ||
      languages[0] || { code: activeCode, name: activeCode.toUpperCase(), builtin: true },
    [languages, activeCode]
  );

  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const wrapRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open || variant !== "popover") return;
    const onDown = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open, variant]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return languages;
    return languages.filter(
      (l) =>
        l.name.toLowerCase().includes(q) ||
        l.code.toLowerCase().includes(q) ||
        (l.englishName || "").toLowerCase().includes(q)
    );
  }, [languages, query]);

  if (variant === "cards") {
    return (
      <div className={`lang-cards-section ${className}`.trim()}>
        <div className="lang-cards-head">
          <div className="lang-cards-title">
            <Globe size={15} />
            <span>{t("settings.lang_label")}</span>
          </div>
          <div className="lang-cards-head-actions">
            <span className="lang-active-badge">
              <LanguageFlag code={activeItem.code} size="sm" />
              <span>{activeItem.name}</span>
            </span>
            {onManageLanguages && (
              <button
                type="button"
                className="btn-sm"
                onClick={onManageLanguages}
                title={t("settings.tab.i18n")}
              >
                <Languages size={13} />
                <span>{t("settings.tab.i18n")}</span>
              </button>
            )}
          </div>
        </div>

        {languages.length > 10 && (
          <div className="lang-popover-search-wrap" style={{ marginBottom: 8 }}>
            <Search size={13} className="lang-popover-search-icon" />
            <input
              type="search"
              className="lang-popover-search"
              placeholder={`${activeItem.name} / ${activeItem.code.toUpperCase()}...`}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>
        )}

        <div className="lang-cards-grid" role="radiogroup" aria-label={t("settings.lang_label")}>
          {filtered.map((l) => {
            const active = l.code === activeCode;
            return (
              <button
                key={l.code}
                type="button"
                role="radio"
                aria-checked={active}
                className={`lang-card ${active ? "active" : ""}`}
                onClick={() => selectLang(l.code)}
              >
                <LanguageFlag code={l.code} size="lg" />
                <div className="lang-card-meta">
                  <span className="lang-card-name">{l.name}</span>
                  <span className="lang-card-sub">{langSubtitle(l)}</span>
                </div>
                {active && (
                  <span className="lang-card-check" aria-hidden="true">
                    <Check size={12} />
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </div>
    );
  }

  if (variant === "pills") {
    return (
      <div className={`lang-pills-row ${className}`.trim()} role="radiogroup" aria-label={t("settings.lang_label")}>
        {languages.map((l) => {
          const active = l.code === activeCode;
          return (
            <button
              key={l.code}
              type="button"
              role="radio"
              aria-checked={active}
              className={`lang-pill ${active ? "active" : ""}`}
              onClick={() => selectLang(l.code)}
              title={`${l.name} (${l.code.toUpperCase()})`}
            >
              <LanguageFlag code={l.code} size="sm" />
              <span className="lang-pill-name">{compact ? l.code.toUpperCase() : l.name}</span>
              {!compact && <span className="lang-pill-code">{l.code.toUpperCase()}</span>}
            </button>
          );
        })}
      </div>
    );
  }

  return (
    <div ref={wrapRef} className={`lang-switcher-wrap ${className}`.trim()}>
      <button
        type="button"
        className={`${compact ? "icon-btn" : "btn-sm"} lang-trigger ${compact ? "compact" : ""} ${open ? "open" : ""}`}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={`${t("settings.lang_label")}: ${activeItem.name}`}
        title={`${activeItem.name} (${activeItem.code.toUpperCase()})`}
        onClick={() => {
          setOpen((v) => !v);
          setQuery("");
        }}
      >
        <LanguageFlag code={activeItem.code} size="sm" />
        {!compact && <span className="lang-trigger-code">{activeItem.code.toUpperCase()}</span>}
        <ChevronDown size={12} className="lang-trigger-chev" />
      </button>

      {open && (
        <div className="lang-popover" role="dialog" aria-label={t("settings.lang_label")}>
          <div className="lang-popover-head">
            <span className="lang-popover-title">
              <Globe size={14} />
              <span>{t("settings.lang_label")}</span>
            </span>
            <span className="pill-badge muted">{languages.length}</span>
          </div>

          <div className="lang-popover-search-wrap">
            <Search size={13} className="lang-popover-search-icon" />
            <input
              type="search"
              className="lang-popover-search"
              placeholder={`${activeItem.name} / ${activeItem.code.toUpperCase()}...`}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>

          <div className="lang-popover-grid">
            {filtered.map((l) => {
              const active = l.code === activeCode;
              return (
                <button
                  key={l.code}
                  type="button"
                  className={`lang-popover-item ${active ? "active" : ""}`}
                  onClick={() => {
                    selectLang(l.code);
                    setOpen(false);
                  }}
                >
                  <LanguageFlag code={l.code} size="md" />
                  <div className="lang-popover-item-text">
                    <span className="lang-popover-item-name">{l.name}</span>
                    <span className="lang-popover-item-sub">{langSubtitle(l)}</span>
                  </div>
                  {active && <Check size={14} className="lang-popover-check" />}
                </button>
              );
            })}
            {filtered.length === 0 && (
              <div className="lang-popover-empty">{query}</div>
            )}
          </div>

          {onManageLanguages && (
            <button
              type="button"
              className="lang-popover-foot"
              onClick={() => {
                setOpen(false);
                onManageLanguages();
              }}
            >
              <Languages size={13} />
              <span>{t("settings.tab.i18n")}</span>
            </button>
          )}
        </div>
      )}
    </div>
  );
};
