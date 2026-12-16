import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  ChevronDown,
  Download,
  FolderOpen,
  Home,
  Loader2,
  Save,
  Star,
} from "lucide-react";
import { api } from "../api/client";
import { useI18n } from "../i18n/I18nContext";
import {
  folderLabelFromUri,
  loadBrowseFavorites,
  loadDefaultSaveDir,
  uriToOsPath,
} from "../utils/browseUtils";
import { BrowsePassModal } from "./BrowsePassModal";

export interface SaveActionResult {
  savedPath?: string;
  localUri?: string;
  parentUri?: string;
}

export interface SaveActionButtonProps {
  fileName: string;
  label?: string;
  size?: "xs" | "sm";
  variant?: "default" | "primary";
  className?: string;
  defaultSubdir?: string;
  allowRemotePeers?: boolean;
  disabled?: boolean;
  title?: string;
  onSaveToDir: (
    destDirUri: string | undefined,
    chosenFileName: string,
    overwrite: boolean
  ) => Promise<SaveActionResult | void> | SaveActionResult | void;
  onOpenInFilePass?: (uri: string) => void;
  onShowToast?: (msg: string) => void;
  fallbackBrowserDownload?: () => void;
}

export function triggerBrowserBlobDownload(
  filename: string,
  content: BlobPart,
  mime = "application/octet-stream"
): void {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export async function saveContentToDisk(opts: {
  destDir?: string;
  filename: string;
  contentText?: string;
  contentBase64?: string;
  overwrite?: boolean;
  defaultSubdir?: string;
  fallbackBlobMime?: string;
}): Promise<SaveActionResult> {
  try {
    const res = await api.browseSaveFile({
      dest_dir: opts.destDir && opts.destDir !== "default" ? opts.destDir : undefined,
      filename: opts.filename,
      content_text: opts.contentText,
      content_base64: opts.contentBase64,
      overwrite: opts.overwrite,
      default_subdir: opts.defaultSubdir,
    });
    return {
      savedPath: res.saved_path,
      localUri: res.local_uri,
      parentUri: res.parent_uri,
    };
  } catch (err) {
    if (opts.fallbackBlobMime && typeof opts.contentText === "string" && (!opts.destDir || opts.destDir === "default")) {
      triggerBrowserBlobDownload(opts.filename, opts.contentText, opts.fallbackBlobMime);
      return { savedPath: opts.filename };
    }
    throw err;
  }
}

export const SaveActionButton: React.FC<SaveActionButtonProps> = ({
  fileName,
  label,
  size = "xs",
  variant = "default",
  className = "",
  allowRemotePeers = true,
  disabled = false,
  title,
  onSaveToDir,
  onShowToast,
  fallbackBrowserDownload,
}) => {
  const { tr, trf } = useI18n();
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);

  const [menuOpen, setMenuOpen] = useState(false);
  const [menuCoords, setMenuCoords] = useState<{ top: number; left: number }>({ top: 0, left: 0 });
  const [browseSaveOpen, setBrowseSaveOpen] = useState(false);
  const [busy, setBusy] = useState(false);

  const favorites = useMemo(
    () => (menuOpen ? loadBrowseFavorites().slice(0, 4) : []),
    [menuOpen]
  );
  const pinnedDefaultDir = useMemo(
    () => (menuOpen || browseSaveOpen ? loadDefaultSaveDir() : null),
    [menuOpen, browseSaveOpen]
  );

  const sizeClass = size === "sm" ? "btn-sm" : "btn-xs";
  const variantClass = variant === "primary" ? " primary" : "";
  const effectiveLabel = label || tr("Mentés másként", "Save As");

  const updateMenuPosition = useCallback(() => {
    const el = wrapRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const menuWidth = 264;
    const estimatedHeight = 220;
    const left = Math.max(
      8,
      Math.min(rect.right - menuWidth, window.innerWidth - menuWidth - 8)
    );
    const fitsBelow = rect.bottom + estimatedHeight < window.innerHeight - 10;
    const top = fitsBelow
      ? rect.bottom + 4
      : Math.max(8, rect.top - estimatedHeight - 4);
    setMenuCoords({ top, left });
  }, []);

  useEffect(() => {
    if (!menuOpen) return;
    updateMenuPosition();
    const onDocMouseDown = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (wrapRef.current?.contains(target) || menuRef.current?.contains(target)) {
        return;
      }
      setMenuOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMenuOpen(false);
    };
    window.addEventListener("mousedown", onDocMouseDown);
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("resize", updateMenuPosition);
    return () => {
      window.removeEventListener("mousedown", onDocMouseDown);
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("resize", updateMenuPosition);
    };
  }, [menuOpen, updateMenuPosition]);

  const runDirectSave = async (destDir: string | undefined, chosenName: string, overwrite: boolean) => {
    setBusy(true);
    try {
      const res = await onSaveToDir(destDir, chosenName, overwrite);
      if (onShowToast) {
        const destText = res?.savedPath || chosenName;
        onShowToast(trf("Elmentve ide: {0}", "Saved to {0}", [destText]));
      }
    } catch (err) {
      if (onShowToast) {
        onShowToast(err instanceof Error ? err.message : String(err));
      }
      throw err;
    } finally {
      setBusy(false);
    }
  };

  const defaultFolderSubtitle = pinnedDefaultDir
    ? folderLabelFromUri(pinnedDefaultDir)
    : tr("Letöltések / Saját mappa", "Downloads / My Folder");

  return (
    <>
      <div
        ref={wrapRef}
        className={`sp-split-save${className ? ` ${className}` : ""}`}
        onClick={(e) => e.stopPropagation()}
      >
        <button
          type="button"
          className={`${sizeClass}${variantClass} sp-split-main`}
          disabled={disabled || busy}
          onClick={() => {
            setMenuOpen(false);
            setBrowseSaveOpen(true);
          }}
          title={
            title ||
            tr(
              "Mentés másként (BrowsePass mappaválasztóval)",
              "Save As (opens BrowsePass folder picker)"
            )
          }
        >
          {busy ? <Loader2 size={12} className="spin" /> : <Save size={12} />}
          <span>{effectiveLabel}</span>
        </button>
        <button
          type="button"
          className={`${sizeClass}${variantClass} sp-split-caret`}
          disabled={disabled || busy}
          aria-expanded={menuOpen}
          aria-haspopup="menu"
          aria-label={tr("További mentési opciók (saját mappa)", "More save options (my folder)")}
          title={tr("Gyors mentés a saját mappámba vagy kedvencekbe", "Quick save to my folder or favorites")}
          onClick={() => {
            if (!menuOpen) updateMenuPosition();
            setMenuOpen((v) => !v);
          }}
        >
          <ChevronDown size={12} />
        </button>
      </div>

      {menuOpen &&
        typeof document !== "undefined" &&
        createPortal(
          <div
            ref={menuRef}
            className="sp-split-menu"
            role="menu"
            style={{ top: menuCoords.top, left: menuCoords.left }}
            onClick={(e) => e.stopPropagation()}
          >
            <button
              type="button"
              className="sp-split-menu-item"
              role="menuitem"
              onClick={() => {
                setMenuOpen(false);
                void runDirectSave(pinnedDefaultDir || undefined, fileName, false).catch(() => {});
              }}
            >
              <Home size={14} color="#2563eb" style={{ marginTop: 2, flexShrink: 0 }} />
              <div style={{ minWidth: 0 }}>
                <div style={{ fontWeight: 600 }}>{tr("Mentés a saját mappámba", "Save to My Folder")}</div>
                <div className="sp-split-menu-sub">{defaultFolderSubtitle}</div>
              </div>
            </button>

            <button
              type="button"
              className="sp-split-menu-item"
              role="menuitem"
              onClick={() => {
                setMenuOpen(false);
                setBrowseSaveOpen(true);
              }}
            >
              <FolderOpen size={14} color="#0284c7" style={{ marginTop: 2, flexShrink: 0 }} />
              <div style={{ minWidth: 0 }}>
                <div>{tr("Mentés másként… (BrowsePass)", "Save As… (BrowsePass)")}</div>
                <div className="sp-split-menu-sub">
                  {tr("Célmappa, gép és fájlnév kiválasztása", "Pick destination folder, machine & filename")}
                </div>
              </div>
            </button>

            {favorites.length > 0 && (
              <>
                <div className="sp-split-menu-sep" />
                <div className="sp-split-menu-heading">{tr("Kedvenc mappák", "Favorite Folders")}</div>
                {favorites.map((fav) => (
                  <button
                    key={fav.uri}
                    type="button"
                    className="sp-split-menu-item"
                    role="menuitem"
                    onClick={() => {
                      setMenuOpen(false);
                      void runDirectSave(fav.uri, fileName, false).catch(() => {});
                    }}
                  >
                    <Star size={13} color="#d97706" fill="#f59e0b" style={{ marginTop: 2, flexShrink: 0 }} />
                    <div style={{ minWidth: 0 }}>
                      <div style={{ fontWeight: 500 }}>{fav.label}</div>
                      <div className="sp-split-menu-sub">{uriToOsPath(fav.uri)}</div>
                    </div>
                  </button>
                ))}
              </>
            )}

            {fallbackBrowserDownload && (
              <>
                <div className="sp-split-menu-sep" />
                <button
                  type="button"
                  className="sp-split-menu-item"
                  role="menuitem"
                  onClick={() => {
                    setMenuOpen(false);
                    fallbackBrowserDownload();
                  }}
                >
                  <Download size={14} style={{ marginTop: 2, flexShrink: 0 }} />
                  <div>{tr("Letöltés a böngészőn keresztül", "Download via Browser")}</div>
                </button>
              </>
            )}
          </div>,
          document.body
        )}

      {browseSaveOpen &&
        typeof document !== "undefined" &&
        createPortal(
          <BrowsePassModal
            mode="save"
            title={tr("Mentés másként — célmappa választása", "Save As — Choose Destination")}
            initialUri={pinnedDefaultDir || undefined}
            defaultFileName={fileName}
            allowRemotePeers={allowRemotePeers}
            showInspectorDefault={false}
            onSaveDestination={async (destDirUri, chosenName, overwrite) => {
              await runDirectSave(destDirUri, chosenName, overwrite);
            }}
            onSelect={() => {}}
            onClose={() => setBrowseSaveOpen(false)}
          />,
          document.body
        )}
    </>
  );
};
