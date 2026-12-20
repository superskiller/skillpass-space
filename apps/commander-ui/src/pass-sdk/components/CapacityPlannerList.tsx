import React from "react";
import {
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  File,
  Folder,
  Plus,
  RefreshCw,
  Sparkles,
  X,
} from "lucide-react";
import { fmtBytes } from "../../components/FilePane";
import { useI18n } from "../../i18n/I18nContext";
import type { CopyPassPlanItem, CopyPassPlanResponse } from "../../types/api";

export type AutoFitStrategy = "order" | "most_files" | "largest_first";

export interface PlannerRowFitInfo {
  fitStatus: "fit" | "overflow" | "can_fit" | "too_big";
  cumulativeAfter: number;
}

export interface CapacityPlannerListProps {
  isHu?: boolean;
  plan: CopyPassPlanResponse | null;
  planLoading: boolean;
  displayRows: Array<{ item: CopyPassPlanItem; depth: number; parentUri?: string }>;
  selectedUris: Set<string>;
  expandedDirs: Record<string, CopyPassPlanItem[]>;
  expandingPath: string | null;
  fitStrategy: AutoFitStrategy;
  onChangeFitStrategy: (strategy: AutoFitStrategy) => void;
  hasOverflow: boolean;
  uncheckedCount: number;
  perRowFit: Map<string, PlannerRowFitInfo>;
  batchLaunchedLeftoverNotice: boolean;
  onAutoFitGreen: () => void;
  onKeepOnlyGreen: () => void;
  onSelectAll: () => void;
  onSelectNone: () => void;
  onSelectRemainingForNextDrive: () => void;
  onAddSourcesClick: () => void;
  onRefreshPlan: () => void;
  onToggleItem: (item: CopyPassPlanItem, parentUri?: string) => void;
  onToggleExpandDir: (item: CopyPassPlanItem) => void;
  onRemoveRootSource: (uri: string) => void;
}

export const CapacityPlannerList: React.FC<CapacityPlannerListProps> = ({
  isHu: _isHu,
  plan,
  planLoading,
  displayRows,
  selectedUris,
  expandedDirs,
  expandingPath,
  fitStrategy,
  onChangeFitStrategy,
  hasOverflow,
  uncheckedCount,
  perRowFit,
  batchLaunchedLeftoverNotice,
  onAutoFitGreen,
  onKeepOnlyGreen,
  onSelectAll,
  onSelectNone,
  onSelectRemainingForNextDrive,
  onAddSourcesClick,
  onRefreshPlan,
  onToggleItem,
  onToggleExpandDir,
  onRemoveRootSource,
}) => {
  const { tr, trf, bcp47 } = useI18n();
  return (
  <>
    <div className="copypass-fit-toolbar">
      <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
        <button
          type="button"
          className="btn-sm copypass-btn-green"
          onClick={onAutoFitGreen}
          disabled={!plan || plan.items.length === 0}
        >
          <Sparkles size={13} />{" "}
          {tr("Automatikus kitöltés (ami belefér)", "Auto-Fill What Fits")}
        </button>
        <select
          className="copypass-strategy-select"
          value={fitStrategy}
          onChange={(e) => onChangeFitStrategy(e.target.value as AutoFitStrategy)}
          title={tr("Kitöltési stratégia", "Fit strategy")}
        >
          <option value="order">{tr("Sorrendben", "In Order")}</option>
          <option value="most_files">
            {tr("Legtöbb fájl (kisebbek előre)", "Most Items (Smallest First)")}
          </option>
          <option value="largest_first">
            {tr("Legnagyobbak előre", "Largest First")}
          </option>
        </select>

        {hasOverflow && (
          <button type="button" className="btn-sm" onClick={onKeepOnlyGreen}>
            <Check size={13} />{" "}
            {tr("Csak a beleférők (zöldek)", "Keep Green Only")}
          </button>
        )}

        <button
          type="button"
          className="btn-sm"
          onClick={onSelectAll}
          disabled={!plan || plan.items.length === 0}
        >
          {tr("Mind", "All")}
        </button>
        <button
          type="button"
          className="btn-sm"
          onClick={onSelectNone}
          disabled={selectedUris.size === 0}
        >
          {tr("Egyik sem", "None")}
        </button>
      </div>

      <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
        {uncheckedCount > 0 && (
          <button
            type="button"
            className="btn-sm"
            onClick={onSelectRemainingForNextDrive}
            title={
              tr("Átkapcsolja a kijelölést a ki nem jelölt elemekre, hogy a következő meghajtóra tudd folytatni!", "Flip selection to remaining unchecked items for next destination drive")
            }
          >
            {trf("Maradék ({0}) kijelölése új célhoz", "Select Remaining ({0})", [uncheckedCount])}
          </button>
        )}
        <button type="button" className="btn-sm" onClick={onAddSourcesClick}>
          <Plus size={13} /> {tr("Forrás hozzáadása", "Add Sources")}
        </button>
        <button
          type="button"
          className="btn-sm"
          onClick={onRefreshPlan}
          disabled={planLoading}
          title={tr("Felmérés frissítése", "Rescan sizes")}
        >
          <RefreshCw size={12} className={planLoading ? "spin" : ""} />
        </button>
      </div>
    </div>

    {batchLaunchedLeftoverNotice && (
      <div className="copypass-nextbatch-hint">
        <CheckCircle2 size={14} className="ok-ico" />
        <span>
          {tr("Az első kör elindult! Ha a maradék elemeket másik meghajtóra szeretnéd másolni, kattints a „Maradék kijelölése új célhoz” gombra és válassz új célt felül.", "Batch started! Click 'Select Remaining' to send leftover items to another destination.")}
        </span>
      </div>
    )}

    <div className="copypass-plan-list">
      {planLoading && (!plan || plan.items.length === 0) ? (
        <div className="pane-empty">
          {tr("Fájlok és mappák méretének felmérése...", "Scanning source sizes...")}
        </div>
      ) : displayRows.length === 0 ? (
        <div className="pane-empty">
          {tr("Nincs kiválasztott forrás — kattints a „+ Forrás hozzáadása” gombra, vagy küldj ide fájlokat jobbklikkel!", "No sources selected yet — click '+ Add Sources' or right-click files from your OS.")}
        </div>
      ) : (
        displayRows.map(({ item, depth, parentUri }) => {
          const isChecked = selectedUris.has(item.uri);
          const fitInfo = perRowFit.get(item.uri);
          const fitStatus = fitInfo?.fitStatus ?? "fit";
          const isExpanded = Boolean(expandedDirs[item.uri]);
          const rowClass = `copypass-item-row ${
            isChecked
              ? fitStatus === "fit"
                ? "is-green"
                : "is-overflow"
              : fitStatus === "can_fit"
                ? "is-can-fit"
                : "is-too-big"
          }`;
          return (
            <div
              key={`${depth}-${item.uri}`}
              className={rowClass}
              style={{ paddingLeft: depth > 0 ? 28 : 10 }}
            >
              <input
                type="checkbox"
                checked={isChecked}
                onChange={() => onToggleItem(item, parentUri)}
              />
              {item.is_dir ? (
                <button
                  type="button"
                  className="copypass-expand-btn"
                  onClick={() => onToggleExpandDir(item)}
                  disabled={!item.has_children || expandingPath === item.uri}
                  title={tr("Almappák és fájlok megnyitása", "Expand folder")}
                >
                  {isExpanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                </button>
              ) : (
                <span style={{ width: 18, display: "inline-block" }} />
              )}
              {item.is_dir ? (
                <Folder size={15} style={{ flexShrink: 0, color: "var(--brand)" }} />
              ) : (
                <File size={15} style={{ flexShrink: 0, color: "var(--muted)" }} />
              )}
              <div className="copypass-item-name" title={item.path}>
                <span>{item.name}</span>
                {item.scan_truncated && (
                  <span className="pill-badge warn" style={{ marginLeft: 6 }}>
                    ~
                  </span>
                )}
              </div>
              <span className="copypass-item-files mono-num">
                {item.file_count.toLocaleString(bcp47)} {tr("fájl", "f")}
              </span>
              <span className="copypass-item-size mono-num">
                {fmtBytes(item.size_bytes)}
              </span>
              <button
                type="button"
                className={`copypass-fit-pill ${fitStatus}`}
                onClick={() => onToggleItem(item, parentUri)}
                title={
                  isChecked
                    ? tr("Kattints a kivételhez", "Click to unselect")
                    : fitStatus === "can_fit"
                      ? tr("Kattints a zöldítéshez (még belefér!)", "Click to add (fits!)")
                      : tr("Túllépi a szabad helyet, de kattintással hozzáadható", "Exceeds remaining free space")
                }
              >
                {isChecked ? (
                  fitStatus === "fit" ? (
                    tr("✓ Belefér", "✓ Fits")
                  ) : (
                    tr("⚠ Túllép", "⚠ Overflow")
                  )
                ) : fitStatus === "can_fit" ? (
                  tr("+ Zöldíthető", "+ Fits Free")
                ) : (
                  tr("Túl nagy", "Too Big")
                )}
              </button>
              {depth === 0 && (
                <button
                  type="button"
                  className="btn-xs"
                  title={tr("Eltávolítás a listából", "Remove source")}
                  onClick={() => onRemoveRootSource(item.uri)}
                >
                  <X size={11} />
                </button>
              )}
            </div>
          );
        })
      )}
    </div>
  </>
  );
};
