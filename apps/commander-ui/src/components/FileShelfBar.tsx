import React from "react";
import { ArrowRightLeft, Layers, RotateCcw, Trash2, X } from "lucide-react";
import { useI18n } from "../i18n/I18nContext";
import type { FileUndoEntryDto, ShelfItemDto } from "../types/api";

interface FileShelfBarProps {
  items: ShelfItemDto[];
  latestUndo: FileUndoEntryDto | null;
  onRemoveItem: (uri: string) => void;
  onClear: () => void;
  onCopyHere: () => void;
  onMoveHere: () => void;
  onTrashAll: () => void;
  onUndo: () => void;
}

export const FileShelfBar: React.FC<FileShelfBarProps> = ({
  items,
  latestUndo,
  onRemoveItem,
  onClear,
  onCopyHere,
  onMoveHere,
  onTrashAll,
  onUndo,
}) => {
  const { tr, trf } = useI18n();
  if (items.length === 0 && !latestUndo) return null;

  return (
    <div
      className="sp-surface-card"
      style={{
        margin: "6px 10px 4px",
        padding: "8px 12px",
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "space-between",
        flexWrap: "wrap",
        gap: 8,
        borderLeft: "3px solid #2563EB",
      }}
    >
      {items.length > 0 ? (
        <>
          <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", minWidth: 0, flex: 1 }}>
            <span className="pill-badge ok" style={{ flexShrink: 0 }}>
              <Layers size={12} /> {trf("Gyűjtőpolc ({0})", "Shelf ({0})", [items.length])}
            </span>
            {items.slice(0, 5).map((it) => (
              <span
                key={it.uri}
                className="pill-badge"
                title={it.uri}
                style={{ maxWidth: 160, display: "inline-flex", alignItems: "center", gap: 4 }}
              >
                <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                  {it.name}
                </span>
                <button
                  type="button"
                  aria-label={tr("Eltávolítás", "Remove")}
                  onClick={() => onRemoveItem(it.uri)}
                  style={{
                    background: "none",
                    border: "none",
                    padding: 0,
                    cursor: "pointer",
                    display: "inline-flex",
                    color: "inherit",
                  }}
                >
                  <X size={11} />
                </button>
              </span>
            ))}
            {items.length > 5 && (
              <span className="muted-sm">{`+${items.length - 5}`}</span>
            )}
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
            <button type="button" className="btn-xs primary" onClick={onCopyHere}>
              <ArrowRightLeft size={12} /> {tr("Másolás ide", "Copy Here")}
            </button>
            <button type="button" className="btn-xs" onClick={onMoveHere}>
              <ArrowRightLeft size={12} /> {tr("Áthelyezés ide", "Move Here")}
            </button>
            <button type="button" className="btn-xs danger" onClick={onTrashAll}>
              <Trash2 size={12} /> {tr("Lomtárba", "Move to Trash")}
            </button>
            <button type="button" className="btn-xs" onClick={onClear}>
              <X size={12} /> {tr("Ürítés", "Clear")}
            </button>
          </div>
        </>
      ) : (
        <span className="muted-sm">
          {tr("Visszavonható fájlművelet érhető el.", "An undoable file operation is available.")}
        </span>
      )}
      {latestUndo && (
        <button
          type="button"
          className="btn-xs"
          onClick={onUndo}
          title={latestUndo.detail}
        >
          <RotateCcw size={12} /> {tr("Visszavonás", "Undo")}
        </button>
      )}
    </div>
  );
};
