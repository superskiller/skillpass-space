import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  Archive,
  ArrowRightLeft,
  Clipboard,
  ClipboardCopy,
  Copy,
  Edit3,
  Eye,
  EyeOff,
  FilePlus2,
  FileSignature,
  FileText,
  FolderKanban,
  FolderOpen,
  FolderPlus,
  GitCompare,
  Info,
  Layers,
  Lock,
  Pencil,
  Scissors,
  Send,
  Share2,
  Sparkles,
  Star,
  Trash2,
} from "lucide-react";
import { useI18n } from "../i18n/I18nContext";
import { fmtShortcut } from "../utils/platform";
import type { FileEntry } from "../types/api";

export interface FileContextMenuProps {
  x: number;
  y: number;
  entry: FileEntry | null;
  selectedCount: number;
  hasClipboard: boolean;
  clipboardMode: "copy" | "cut" | null;
  canSendToSync: boolean;
  isStarred: boolean;
  onClose: () => void;
  onNewMd: () => void;
  onNewFile: () => void;
  onNewFolder: () => void;
  onOpen: (entry: FileEntry) => void;
  onEdit: (entry: FileEntry) => void;
  onRename: (entry: FileEntry) => void;
  onMultiRename: (entry: FileEntry) => void;
  onClipboardCopy: () => void;
  onClipboardCut: () => void;
  onClipboardPaste: () => void;
  onCopyToOther: () => void;
  onMoveToOther: () => void;
  onSendToCopyPass?: () => void;
  onSendToSync: () => void;
  onSendToProject?: (entry: FileEntry) => void;
  onSendToAnonimPass?: (entry: FileEntry) => void;
  onSendToSignPass?: (entry: FileEntry) => void;
  onShareExternal?: (entry: FileEntry) => void;
  onReveal: (entry: FileEntry) => void;
  onCopyPath: (entry: FileEntry) => void;
  onCopyName: (entry: FileEntry) => void;
  onCopyNameAndSize: (entry: FileEntry) => void;
  onPackZip: () => void;
  onUnpack: (entry: FileEntry) => void;
  onInspect: (entry: FileEntry) => void;
  onCompare: () => void;
  onAddToShelf?: () => void;
  onConvertFile?: (entry: FileEntry) => void;
  onCheckLockers?: (entry: FileEntry) => void;
  onToggleStar: () => void;
  onDelete: () => void;
  isMobile?: boolean;
}

export const FileContextMenu: React.FC<FileContextMenuProps> = ({
  x,
  y,
  entry,
  selectedCount,
  hasClipboard,
  clipboardMode,
  canSendToSync,
  isStarred,
  onClose,
  onNewMd,
  onNewFile,
  onNewFolder,
  onOpen,
  onEdit,
  onRename,
  onMultiRename,
  onClipboardCopy,
  onClipboardCut,
  onClipboardPaste,
  onCopyToOther,
  onMoveToOther,
  onSendToCopyPass,
  onSendToSync,
  onSendToProject,
  onSendToAnonimPass,
  onSendToSignPass,
  onShareExternal,
  onReveal,
  onCopyPath,
  onCopyName,
  onCopyNameAndSize,
  onPackZip,
  onUnpack,
  onInspect,
  onCompare,
  onAddToShelf,
  onConvertFile,
  onCheckLockers,
  onToggleStar,
  onDelete,
  isMobile = false,
}) => {
  const { tr, trf } = useI18n();
  const ref = useRef<HTMLDivElement | null>(null);
  const [pos, setPos] = useState({ left: x, top: y });

  useLayoutEffect(() => {
    if (isMobile) return;
    const el = ref.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const maxLeft = Math.max(8, window.innerWidth - rect.width - 8);
    const maxTop = Math.max(8, window.innerHeight - rect.height - 8);
    setPos({
      left: Math.min(x, maxLeft),
      top: Math.min(y, maxTop),
    });
  }, [isMobile, x, y]);

  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) {
        onClose();
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    const onWin = () => {
      if (!isMobile) onClose();
    };
    window.addEventListener("mousedown", onDown, true);
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("resize", onWin);
    return () => {
      window.removeEventListener("mousedown", onDown, true);
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("resize", onWin);
    };
  }, [isMobile, onClose]);

  const run = (fn: () => void) => {
    onClose();
    fn();
  };

  const countSuffix = selectedCount > 1 ? ` (${selectedCount})` : "";
  const isArchiveEntry = Boolean(entry && !entry.is_dir && entry.is_archive);
  const isInsideArchive = Boolean(entry?.uri.startsWith("archive://"));

  const menuEl = (
    <div
      ref={ref}
      className={`ctx-menu ${isMobile ? "ctx-menu-mobile" : ""}`}
      style={isMobile ? undefined : { left: pos.left, top: pos.top }}
      onContextMenu={(e) => e.preventDefault()}
      onClick={(e) => e.stopPropagation()}
    >
      {isMobile && (
        <div className="ctx-mobile-head">
          <div className="ctx-mobile-pill" />
          <div className="ctx-mobile-title">
            {entry ? entry.name : tr("Aktuális mappa", "Current folder")}
          </div>
        </div>
      )}
      <div className="ctx-label">{tr("Létrehozás", "Create")}</div>
      <button className="ctx-item" onClick={() => run(onNewMd)}>
        <FileText size={14} />
        <span>{tr("Új Markdown (.md)", "New Markdown (.md)")}</span>
        <kbd className="ctx-kbd">F1</kbd>
      </button>
      <button className="ctx-item" onClick={() => run(onNewFile)}>
        <FilePlus2 size={14} />
        <span>{tr("Új fájl (választható típus)…", "New File (choose type)…")}</span>
        <kbd className="ctx-kbd">F2</kbd>
      </button>
      <button className="ctx-item" onClick={() => run(onNewFolder)}>
        <FolderPlus size={14} />
        <span>{tr("Új mappa", "New Folder")}</span>
        <kbd className="ctx-kbd">F7</kbd>
      </button>

      {hasClipboard && (
        <>
          <div className="ctx-sep" />
          <button className="ctx-item" onClick={() => run(onClipboardPaste)}>
            <Clipboard size={14} />
            <span>
              {clipboardMode === "cut"
                ? tr("Áthelyezés ide (vágólapról)", "Move Here (Clipboard)")
                : tr("Beillesztés ide", "Paste Here")}
            </span>
            <kbd className="ctx-kbd">{fmtShortcut("Ctrl+V")}</kbd>
          </button>
        </>
      )}

      {entry && (
        <>
          <div className="ctx-sep" />
          <button className="ctx-item" onClick={() => run(() => onOpen(entry))}>
            {entry.is_dir ? <FolderOpen size={14} /> : <Eye size={14} />}
            <span>
              {entry.is_dir
                ? tr("Mappa megnyitása", "Open Folder")
                : tr("Megnézés / Megnyitás", "View / Open")}
            </span>
            <kbd className="ctx-kbd">{entry.is_dir ? "Enter" : "F3"}</kbd>
          </button>
          {!entry.is_dir && !isInsideArchive && (
            <button className="ctx-item" onClick={() => run(() => onEdit(entry))}>
              <Edit3 size={14} />
              <span>{tr("Szerkesztés (EditPass)", "Edit in EditPass")}</span>
              <kbd className="ctx-kbd">F4</kbd>
            </button>
          )}
          {!isInsideArchive && (
            <>
              <button className="ctx-item" onClick={() => run(() => onRename(entry))}>
                <Pencil size={14} />
                <span>{tr("Átnevezés", "Rename")}</span>
                <kbd className="ctx-kbd">{fmtShortcut("Shift+F6")}</kbd>
              </button>
              <button className="ctx-item" onClick={() => run(() => onMultiRename(entry))}>
                <Sparkles size={14} />
                <span>{tr("Csoportos átnevezés", "Multi-Rename")}{countSuffix}</span>
                <kbd className="ctx-kbd">{fmtShortcut("Ctrl+M")}</kbd>
              </button>
            </>
          )}

          <div className="ctx-sep" />
          <button className="ctx-item" onClick={() => run(onClipboardCopy)}>
            <Copy size={14} />
            <span>{trf("Másolás vágólapra{0}", "Copy{0}", [countSuffix])}</span>
            <kbd className="ctx-kbd">{fmtShortcut("Ctrl+C")}</kbd>
          </button>
          {!isInsideArchive && (
            <button className="ctx-item" onClick={() => run(onClipboardCut)}>
              <Scissors size={14} />
              <span>{trf("Kivágás{0}", "Cut{0}", [countSuffix])}</span>
              <kbd className="ctx-kbd">{fmtShortcut("Ctrl+X")}</kbd>
            </button>
          )}
          <button className="ctx-item" onClick={() => run(onCopyToOther)}>
            <ArrowRightLeft size={14} />
            <span>
              {trf("Másolás másik panelre{0}", "Copy to Other Pane{0}", [countSuffix])}
            </span>
            <kbd className="ctx-kbd">F5</kbd>
          </button>
          {!isInsideArchive && (
            <button className="ctx-item" onClick={() => run(onMoveToOther)}>
              <ArrowRightLeft size={14} />
              <span>
                {trf("Áthelyezés másik panelre{0}", "Move to Other Pane{0}", [countSuffix])}
              </span>
              <kbd className="ctx-kbd">F6</kbd>
            </button>
          )}
          {onSendToCopyPass && (
            <button className="ctx-item" onClick={() => run(onSendToCopyPass)}>
              <Copy size={14} />
              <span>
                {trf("Küldés CopyPass-be (Tárhely-tervező){0}", "Send to CopyPass Studio{0}", [countSuffix])}
              </span>
            </button>
          )}

          <div className="ctx-sep" />
          <div className="ctx-label">{tr("Küldés és megosztás", "Send & Export")}</div>
          {onShareExternal && (
            <button className="ctx-item" onClick={() => run(() => onShareExternal(entry))}>
              <Share2 size={14} />
              <span>{tr("Megosztás (SharePass · shr.link)…", "Share (SharePass · shr.link)…")}</span>
            </button>
          )}
          {canSendToSync && (
            <button className="ctx-item" onClick={() => run(onSendToSync)}>
              <Send size={14} />
              <span>
                {trf("Küldés FilePass P2P Sync mappába{0}", "Send to FilePass P2P Sync{0}", [countSuffix])}
              </span>
            </button>
          )}
          {onSendToProject && (
            <button className="ctx-item" onClick={() => run(() => onSendToProject(entry))}>
              <FolderKanban size={14} />
              <span>{tr("Küldés ProjectPass projektbe…", "Send to ProjectPass…")}</span>
            </button>
          )}
          {onSendToAnonimPass && (
            <button className="ctx-item" onClick={() => run(() => onSendToAnonimPass(entry))}>
              <EyeOff size={14} />
              <span>{tr("Anonimizálás & MD átírás (AnonimPass)…", "Anonymize & .md Export (AnonimPass)…")}</span>
            </button>
          )}
          {onSendToSignPass && !entry.is_dir && /\.pdf$/i.test(entry.name) && (
            <button className="ctx-item" onClick={() => run(() => onSendToSignPass(entry))}>
              <FileSignature size={14} />
              <span>{tr("Küldés e-aláírásra (SignPass)…", "Send for E-Signature (SignPass)…")}</span>
            </button>
          )}
          {entry.uri.startsWith("local://") && (
            <button className="ctx-item" onClick={() => run(() => onReveal(entry))}>
              <FolderOpen size={14} />
              <span>{tr("Megjelenítés Finderben / Intézőben", "Reveal in File Manager")}</span>
            </button>
          )}
          <button className="ctx-item" onClick={() => run(() => onCopyPath(entry))}>
            <ClipboardCopy size={14} />
            <span>{tr("Teljes útvonal másolása", "Copy Full Path")}</span>
          </button>
          <button className="ctx-item" onClick={() => run(() => onCopyName(entry))}>
            <Copy size={14} />
            <span>{trf("Fájlnév másolása{0}", "Copy File Name{0}", [countSuffix])}</span>
          </button>
          <button className="ctx-item" onClick={() => run(() => onCopyNameAndSize(entry))}>
            <Copy size={14} />
            <span>{trf("Fájlnév + méret másolása{0}", "Copy Name & Size{0}", [countSuffix])}</span>
          </button>
          {!isInsideArchive && (
            <button className="ctx-item" onClick={() => run(onPackZip)}>
              <Archive size={14} />
              <span>{trf("Tömörítés ZIP-be{0}", "Compress ZIP{0}", [countSuffix])}</span>
              <kbd className="ctx-kbd">{fmtShortcut("Alt+F5")}</kbd>
            </button>
          )}
          {isArchiveEntry && (
            <button className="ctx-item" onClick={() => run(() => onUnpack(entry))}>
              <Archive size={14} />
              <span>{tr("Kicsomagolás másik panelre", "Extract to Other Pane")}</span>
              <kbd className="ctx-kbd">{fmtShortcut("Alt+F9")}</kbd>
            </button>
          )}

          <div className="ctx-sep" />
          <button className="ctx-item" onClick={() => run(() => onInspect(entry))}>
            <Info size={14} />
            <span>{tr("Fájlinformációk (BLAKE3, EXIF)", "File Info (BLAKE3, EXIF)")}</span>
          </button>
          {onAddToShelf && (
            <button className="ctx-item" onClick={() => run(onAddToShelf)}>
              <Layers size={14} />
              <span>{trf("Hozzáadás a Gyűjtőpolchoz{0}", "Add to Shelf{0}", [countSuffix])}</span>
            </button>
          )}
          {onConvertFile && !entry.is_dir && !isInsideArchive && entry.uri.startsWith("local://") && (
            <button className="ctx-item" onClick={() => run(() => onConvertFile(entry))}>
              <Sparkles size={14} />
              <span>{tr("Offline átalakítás…", "Convert Offline…")}</span>
            </button>
          )}
          {onCheckLockers && !isInsideArchive && entry.uri.startsWith("local://") && (
            <button className="ctx-item" onClick={() => run(() => onCheckLockers(entry))}>
              <Lock size={14} />
              <span>{tr("Ki zárolja ezt a fájlt?", "Check File Lockers…")}</span>
            </button>
          )}
          <button className="ctx-item" onClick={() => run(onCompare)}>
            <GitCompare size={14} />
            <span>{tr("Összehasonlítás & Diff", "Compare & Diff")}</span>
            <kbd className="ctx-kbd">{fmtShortcut("Ctrl+⇧+D")}</kbd>
          </button>
          <button className="ctx-item" onClick={() => run(onToggleStar)}>
            <Star size={14} fill={isStarred ? "currentColor" : "none"} />
            <span>
              {isStarred
                ? tr("Aktuális mappa eltávolítása a Hotlistből", "Remove Current Folder from Hotlist")
                : tr("Aktuális mappa felvétele a Hotlistbe", "Add Current Folder to Hotlist")}
            </span>
          </button>

          {!isInsideArchive && (
            <>
              <div className="ctx-sep" />
              <button className="ctx-item ctx-danger" onClick={() => run(onDelete)}>
                <Trash2 size={14} />
                <span>{trf("Törlés{0}", "Delete{0}", [countSuffix])}</span>
                <kbd className="ctx-kbd">F8</kbd>
              </button>
            </>
          )}
        </>
      )}
    </div>
  );

  if (isMobile) {
    return (
      <div className="ctx-mobile-backdrop" onClick={onClose}>
        {menuEl}
      </div>
    );
  }
  return menuEl;
};
