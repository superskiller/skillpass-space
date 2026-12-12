import React from "react";
import { Bookmark, Save, Trash2 } from "lucide-react";
import { useI18n } from "../../i18n/I18nContext";
import type { CopyPassPreset } from "../../types/api";

export interface TransferPresetBarProps {
  isHu?: boolean;
  presets: CopyPassPreset[];
  presetNameDraft: string;
  onChangePresetNameDraft: (name: string) => void;
  onSavePreset: () => void;
  onApplyPreset: (preset: CopyPassPreset) => void;
  onDeletePreset: (id: string) => void;
}

export const TransferPresetBar: React.FC<TransferPresetBarProps> = ({
  isHu: _isHu,
  presets,
  presetNameDraft,
  onChangePresetNameDraft,
  onSavePreset,
  onApplyPreset,
  onDeletePreset,
}) => {
  const { tr } = useI18n();
  return (
  <div className="copypass-subpanel">
    <strong style={{ fontSize: 12 }}>
      <Bookmark size={12} style={{ verticalAlign: "-1px" }} />{" "}
      {tr("Újrahasznosítható másolási sablonok (Presets)", "Reusable Presets")}
    </strong>
    <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginTop: 6 }}>
      <input
        style={{ flex: "1 1 180px" }}
        value={presetNameDraft}
        onChange={(e) => onChangePresetNameDraft(e.target.value)}
        placeholder={tr("Új sablon neve (pl. S22 -> Fotó SSD)...", "New preset name...")}
      />
      <button
        type="button"
        className="btn-sm"
        disabled={!presetNameDraft.trim()}
        onClick={onSavePreset}
      >
        <Save size={12} /> {tr("Jelenlegi mentése sablonként", "Save Preset")}
      </button>
    </div>
    {presets.length > 0 && (
      <div className="transfer-vol-chips" style={{ marginTop: 6 }}>
        {presets.map((p) => (
          <span key={p.id} className="copypass-preset-chip">
            <button type="button" className="btn-xs" onClick={() => onApplyPreset(p)}>
              {p.name} ({p.mode === "move" ? "F6" : "F5"})
            </button>
            <button type="button" className="btn-xs" onClick={() => onDeletePreset(p.id)}>
              <Trash2 size={10} />
            </button>
          </span>
        ))}
      </div>
    )}
  </div>
  );
};
