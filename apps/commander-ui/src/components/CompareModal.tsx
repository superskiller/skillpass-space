import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  ArrowLeftRight,
  Copy,
  FileDiff,
  FolderGit2,
  GitCompare,
  Layers,
  ShieldCheck,
  Trash2,
  X,
} from "lucide-react";
import { api } from "../api/client";
import { useI18n } from "../i18n/I18nContext";
import type {
  CompareMode,
  DirCompareItem,
  DirCompareResponse,
  DuplicateScanResponse,
  FileDiffResponse,
  SyncActionDirection,
} from "../types/api";
import { fmtBytes } from "./FilePane";

interface CompareModalProps {
  leftUri: string;
  rightUri: string;
  leftSelected: string[];
  rightSelected: string[];
  showHidden: boolean;
  onClose: () => void;
  onRefreshBoth: () => void;
}

type CompareTab = "dirs" | "files" | "duplicates";
type RowAction = SyncActionDirection | "skip";
type SyncPreset = "bidirectional" | "mirror_lr" | "only_lr" | "only_rl";
type DirFilter = "all" | "diff" | "equal" | "lr" | "rl";

function extractRelFromUri(rootUri: string, itemUri: string): string | null {
  const cleanRoot = rootUri.replace(/\/+$/, "");
  if (itemUri.startsWith(cleanRoot + "/")) {
    return itemUri.slice(cleanRoot.length + 1);
  }
  return null;
}

function defaultActionForItem(it: DirCompareItem, preset: SyncPreset): RowAction {
  if (it.is_dir || it.status === "equal") return "skip";
  switch (preset) {
    case "bidirectional":
      if (it.status === "only_left" || it.status === "newer_left") return "left_to_right";
      if (it.status === "only_right" || it.status === "newer_right") return "right_to_left";
      return "left_to_right";
    case "mirror_lr":
      if (it.status === "only_right") return "delete_right";
      return "left_to_right";
    case "only_lr":
      if (it.status === "only_left" || it.status === "newer_left" || it.status === "different") {
        return "left_to_right";
      }
      return "skip";
    case "only_rl":
      if (it.status === "only_right" || it.status === "newer_right" || it.status === "different") {
        return "right_to_left";
      }
      return "skip";
  }
}

export const CompareModal: React.FC<CompareModalProps> = ({
  leftUri,
  rightUri,
  leftSelected,
  rightSelected,
  showHidden,
  onClose,
  onRefreshBoth,
}) => {
  const { lang, tr } = useI18n();
  const isHu = lang === "hu";
  const defaultTab: CompareTab =
    leftSelected.length === 1 && rightSelected.length === 1 ? "files" : "dirs";
  const [tab, setTab] = useState<CompareTab>(defaultTab);

  // Dir Compare & Synchronize state
  const [mode, setMode] = useState<CompareMode>("metadata");
  const [recursive, setRecursive] = useState(true);
  const [ignoreDate, setIgnoreDate] = useState(false);
  const [onlySelected, setOnlySelected] = useState(false);
  const [pattern, setPattern] = useState("*");
  const [dirFilter, setDirFilter] = useState<DirFilter>("diff");
  const [preset, setPreset] = useState<SyncPreset>("bidirectional");
  const [verifyBlake3, setVerifyBlake3] = useState(true);
  const [dirRes, setDirRes] = useState<DirCompareResponse | null>(null);
  const [rowActions, setRowActions] = useState<Record<string, RowAction>>({});

  // File Diff state
  const [leftFileUri, setLeftFileUri] = useState(leftSelected[0] || "");
  const [rightFileUri, setRightFileUri] = useState(rightSelected[0] || "");
  const [forceHex, setForceHex] = useState(false);
  const [fileDiff, setFileDiff] = useState<FileDiffResponse | null>(null);

  // Duplicates state
  const [dupRes, setDupRes] = useState<DuplicateScanResponse | null>(null);

  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);

  const selectedRelPaths = useMemo(() => {
    const out: string[] = [];
    for (const u of leftSelected) {
      const r = extractRelFromUri(leftUri, u);
      if (r) out.push(r);
    }
    for (const u of rightSelected) {
      const r = extractRelFromUri(rightUri, u);
      if (r && !out.includes(r)) out.push(r);
    }
    return out;
  }, [leftSelected, rightSelected, leftUri, rightUri]);

  const applyPresetToItems = useCallback(
    (items: DirCompareItem[], targetPreset: SyncPreset) => {
      const next: Record<string, RowAction> = {};
      for (const it of items) {
        const act = defaultActionForItem(it, targetPreset);
        if (act !== "skip") {
          next[it.rel_path] = act;
        }
      }
      setRowActions(next);
    },
    []
  );

  const runDirCompare = useCallback(async () => {
    setBusy(true);
    setErr(null);
    setMsg(null);
    try {
      const res = await api.opsCompareDirs({
        left_uri: leftUri,
        right_uri: rightUri,
        mode,
        recursive,
        show_hidden: showHidden,
        pattern: pattern.trim() || undefined,
        ignore_date: ignoreDate,
        selected_rel_paths: onlySelected && selectedRelPaths.length > 0 ? selectedRelPaths : undefined,
      });
      setDirRes(res);
      applyPresetToItems(res.items, preset);
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }, [
    leftUri,
    rightUri,
    mode,
    recursive,
    showHidden,
    pattern,
    ignoreDate,
    onlySelected,
    selectedRelPaths,
    preset,
    applyPresetToItems,
  ]);

  const runFileDiff = useCallback(async () => {
    if (!leftFileUri || !rightFileUri) return;
    setBusy(true);
    setErr(null);
    try {
      setFileDiff(
        await api.opsCompareFiles({
          left_uri: leftFileUri,
          right_uri: rightFileUri,
          force_hex: forceHex,
        })
      );
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }, [leftFileUri, rightFileUri, forceHex]);

  const runDupScan = async () => {
    setBusy(true);
    setErr(null);
    try {
      setDupRes(
        await api.opsCompareDuplicates({
          root_uri: leftUri,
          min_size: 1,
          show_hidden: showHidden,
        })
      );
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    if (tab === "dirs" && !dirRes) runDirCompare();
    if (tab === "files" && leftFileUri && rightFileUri) runFileDiff();
  }, [tab, dirRes, runDirCompare, leftFileUri, rightFileUri, runFileDiff]);

  const cycleRowAction = (it: DirCompareItem) => {
    if (it.is_dir || it.status === "equal") return;
    setRowActions((prev) => {
      const cur: RowAction = prev[it.rel_path] ?? "skip";
      const order: RowAction[] =
        it.status === "only_left"
          ? ["left_to_right", "delete_left", "skip"]
          : it.status === "only_right"
            ? ["right_to_left", "delete_right", "skip"]
            : ["left_to_right", "right_to_left", "skip"];
      const idx = order.indexOf(cur);
      const nextAct = order[(idx + 1) % order.length];
      const next = { ...prev };
      if (nextAct === "skip") delete next[it.rel_path];
      else next[it.rel_path] = nextAct;
      return next;
    });
  };

  const syncStats = useMemo(() => {
    let lr = 0;
    let rl = 0;
    let del = 0;
    let bytes = 0;
    for (const it of dirRes?.items ?? []) {
      const act = rowActions[it.rel_path];
      if (!act || act === "skip") continue;
      if (act === "left_to_right") {
        lr += 1;
        bytes += it.left_size ?? 0;
      } else if (act === "right_to_left") {
        rl += 1;
        bytes += it.right_size ?? 0;
      } else {
        del += 1;
      }
    }
    return { lr, rl, del, bytes, total: lr + rl + del };
  }, [dirRes, rowActions]);

  const handleExecuteSync = async () => {
    if (syncStats.total === 0) return;
    setBusy(true);
    setErr(null);
    try {
      const actions = Object.entries(rowActions)
        .filter(([, dir]) => dir !== "skip")
        .map(([rel_path, direction]) => ({
          rel_path,
          direction: direction as SyncActionDirection,
        }));
      const res = await api.opsSyncExecute({
        left_uri: leftUri,
        right_uri: rightUri,
        verify_after_copy: verifyBlake3,
        actions,
      });
      setMsg(
        isHu
          ? `Szinkron elindítva (${res.jobs.length} feladat, ${res.deleted_count} törlés) a folytatható SafeCopy motorral.`
          : `Synchronization started (${res.jobs.length} jobs, ${res.deleted_count} deletes) with SafeCopy.`
      );
      onRefreshBoth();
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const visibleDirItems: DirCompareItem[] = (dirRes?.items ?? []).filter((it) => {
    if (dirFilter === "diff") return it.status !== "equal";
    if (dirFilter === "equal") return it.status === "equal";
    if (dirFilter === "lr") return rowActions[it.rel_path] === "left_to_right";
    if (dirFilter === "rl") return rowActions[it.rel_path] === "right_to_left";
    return true;
  });

  const actionBadge = (act: RowAction) => {
    if (act === "left_to_right") return { text: "→", cls: "pill-badge ok", title: isHu ? "Másolás Bal → Jobb" : "Copy Left → Right" };
    if (act === "right_to_left") return { text: "←", cls: "pill-badge", title: isHu ? "Másolás Jobb → Bal" : "Copy Right → Left" };
    if (act === "delete_left" || act === "delete_right")
      return {
        text: "🗑",
        cls: "pill-badge danger",
        title: act === "delete_left" ? (isHu ? "Bal törlése" : "Delete Left") : isHu ? "Jobb törlése" : "Delete Right",
      };
    return { text: "⊘", cls: "pill-badge muted", title: isHu ? "Kihagyás" : "Skip" };
  };

  return (
    <div className="modal-backdrop" onClick={() => !busy && onClose()}>
      <div className="modal-box modal-xl" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <GitCompare size={18} />
            <h3 style={{ margin: 0 }}>
              {isHu
                ? "Mappa-összehasonlítás, Szinkronizálás & Duplikátumok"
                : "Directory Compare, Synchronize & Duplicates"}
            </h3>
          </div>
          <button className="icon-btn" onClick={onClose}>
            <X size={16} />
          </button>
        </div>

        <div className="settings-tabs" style={{ marginTop: 10 }}>
          <button className={tab === "dirs" ? "active" : ""} onClick={() => setTab("dirs")}>
            <FolderGit2 size={13} /> {isHu ? "Összehasonlítás & Szinkron" : "Compare & Sync"}
          </button>
          <button className={tab === "files" ? "active" : ""} onClick={() => setTab("files")}>
            <FileDiff size={13} /> {isHu ? "Fájl Diff / Hex" : "File Diff / Hex"}
          </button>
          <button className={tab === "duplicates" ? "active" : ""} onClick={() => setTab("duplicates")}>
            <Layers size={13} /> {isHu ? "Duplikátumok (BLAKE3)" : "Duplicates (BLAKE3)"}
          </button>
        </div>

        {err && <div className="viewer-warn" style={{ marginBottom: 8 }}>{err}</div>}
        {msg && <div className="dict-status" style={{ marginBottom: 8 }}>{msg}</div>}

        {tab === "dirs" && (
          <div style={{ display: "flex", flexDirection: "column", gap: 8, minHeight: 0 }}>
            <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center", fontSize: 12 }}>
              <span className="pill-badge" title={leftUri}>A: {leftUri.replace("local://", "")}</span>
              <ArrowLeftRight size={13} />
              <span className="pill-badge" title={rightUri}>B: {rightUri.replace("local://", "")}</span>
            </div>

            <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
              <select
                className="lang-select"
                value={mode}
                onChange={(e) => setMode(e.target.value as CompareMode)}
              >
                <option value="metadata">{isHu ? "Gyors (Méret + Dátum)" : "Fast (Size + Date)"}</option>
                <option value="blake3">{isHu ? "Tartalom szerint (BLAKE3)" : "By Content (BLAKE3)"}</option>
                <option value="byte_exact">{isHu ? "Byte-pontos" : "Byte-Exact"}</option>
              </select>
              <input
                className="path-input"
                style={{ width: 130 }}
                value={pattern}
                onChange={(e) => setPattern(e.target.value)}
                placeholder="*.jpg;*.md"
                title={isHu ? "Fájlszűrő minta (pl. *.jpg;*.raw)" : "Wildcard filter (e.g. *.jpg;*.raw)"}
              />
              <label className="modal-check" style={{ margin: 0 }}>
                <input
                  type="checkbox"
                  checked={recursive}
                  onChange={(e) => setRecursive(e.target.checked)}
                />
                <span>{isHu ? "Alkönyvtárak" : "Subdirs"}</span>
              </label>
              <label className="modal-check" style={{ margin: 0 }}>
                <input
                  type="checkbox"
                  checked={ignoreDate}
                  onChange={(e) => setIgnoreDate(e.target.checked)}
                />
                <span>{isHu ? "Dátum mellőzése" : "Ignore date"}</span>
              </label>
              {selectedRelPaths.length > 0 && (
                <label className="modal-check" style={{ margin: 0 }}>
                  <input
                    type="checkbox"
                    checked={onlySelected}
                    onChange={(e) => setOnlySelected(e.target.checked)}
                  />
                  <span>{isHu ? `Csak kijelöltek (${selectedRelPaths.length})` : `Selected (${selectedRelPaths.length})`}</span>
                </label>
              )}
              <button className="btn-sm primary" disabled={busy} onClick={runDirCompare}>
                {isHu ? "Összehasonlítás" : "Compare"}
              </button>
            </div>

            <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
              <span style={{ fontSize: 11.5, color: "var(--muted)", fontWeight: 600 }}>
                {isHu ? "Szinkron mód:" : "Sync preset:"}
              </span>
              {(
                [
                  ["bidirectional", isHu ? "Kétirányú (A ⇄ B)" : "Two-way (A ⇄ B)"],
                  ["mirror_lr", isHu ? "Aszimmetrikus Tükör (A → B)" : "Asymmetric Mirror (A → B)"],
                  ["only_lr", isHu ? "Csak A → B (új/friss)" : "Only A → B"],
                  ["only_rl", isHu ? "Csak B → A (új/friss)" : "Only B → A"],
                ] as [SyncPreset, string][]
              ).map(([pKey, pLabel]) => (
                <button
                  key={pKey}
                  type="button"
                  className={`btn-sm ${preset === pKey ? "primary" : ""}`}
                  onClick={() => {
                    setPreset(pKey);
                    if (dirRes) applyPresetToItems(dirRes.items, pKey);
                  }}
                >
                  {pLabel}
                </button>
              ))}
              <div style={{ flex: 1 }} />
              {dirRes && (
                <>
                  <button className={`btn-sm ${dirFilter === "lr" ? "primary" : ""}`} onClick={() => setDirFilter("lr")}>
                    → ({syncStats.lr})
                  </button>
                  <button className={`btn-sm ${dirFilter === "rl" ? "primary" : ""}`} onClick={() => setDirFilter("rl")}>
                    ← ({syncStats.rl})
                  </button>
                  <button className={`btn-sm ${dirFilter === "diff" ? "primary" : ""}`} onClick={() => setDirFilter("diff")}>
                    ≠ ({dirRes.summary.only_left + dirRes.summary.only_right + dirRes.summary.different})
                  </button>
                  <button className={`btn-sm ${dirFilter === "equal" ? "primary" : ""}`} onClick={() => setDirFilter("equal")}>
                    = ({dirRes.summary.equal})
                  </button>
                  <button className={`btn-sm ${dirFilter === "all" ? "primary" : ""}`} onClick={() => setDirFilter("all")}>
                    {isHu ? "Mind" : "All"} ({dirRes.items.length})
                  </button>
                </>
              )}
            </div>

            <div className="sync-table-wrap" style={{ maxHeight: 300, overflowY: "auto" }}>
              <table className="sync-table">
                <thead>
                  <tr>
                    <th style={{ width: 52 }}>{isHu ? "Művelet" : "Action"}</th>
                    <th>{isHu ? "Relatív útvonal" : "Relative Path"}</th>
                    <th>{isHu ? "Bal (A)" : "Left (A)"}</th>
                    <th>{isHu ? "Állapot" : "Status"}</th>
                    <th>{isHu ? "Jobb (B)" : "Right (B)"}</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {visibleDirItems.slice(0, 400).map((it) => {
                    const act: RowAction = rowActions[it.rel_path] ?? "skip";
                    const badge = actionBadge(act);
                    return (
                      <tr key={it.rel_path}>
                        <td>
                          {!it.is_dir && it.status !== "equal" ? (
                            <button
                              type="button"
                              className={badge.cls}
                              style={{ cursor: "pointer", border: "none", minWidth: 32 }}
                              title={`${badge.title} (${isHu ? "kattints a váltáshoz" : "click to cycle"})`}
                              onClick={() => cycleRowAction(it)}
                            >
                              {badge.text}
                            </button>
                          ) : (
                            <span className="muted">—</span>
                          )}
                        </td>
                        <td>
                          <code>{it.rel_path}</code>
                        </td>
                        <td className="mono-num">
                          {it.left_size !== null && it.left_size !== undefined
                            ? fmtBytes(it.left_size)
                            : "—"}
                        </td>
                        <td>
                          <span className={`pill-badge ${it.status === "equal" ? "" : "warn"}`}>
                            {it.status}
                          </span>
                        </td>
                        <td className="mono-num">
                          {it.right_size !== null && it.right_size !== undefined
                            ? fmtBytes(it.right_size)
                            : "—"}
                        </td>
                        <td>
                          {!it.is_dir &&
                            it.left_uri &&
                            it.right_uri &&
                            it.status !== "only_left" &&
                            it.status !== "only_right" && (
                              <button
                                className="btn-sm"
                                onClick={() => {
                                  setLeftFileUri(it.left_uri!);
                                  setRightFileUri(it.right_uri!);
                                  setTab("files");
                                }}
                              >
                                Diff
                              </button>
                            )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            <div className="modal-actions" style={{ flexWrap: "wrap", gap: 8 }}>
              <label className="modal-check" style={{ margin: 0 }}>
                <input
                  type="checkbox"
                  checked={verifyBlake3}
                  onChange={(e) => setVerifyBlake3(e.target.checked)}
                />
                <ShieldCheck size={13} />
                <span>{isHu ? "BLAKE3 ellenőrzés másolás után" : "Verify BLAKE3 after copy"}</span>
              </label>
              <span className="dict-ref" style={{ flex: 1 }}>
                {syncStats.total > 0
                  ? isHu
                    ? `Terv: ${syncStats.lr} A→B, ${syncStats.rl} B→A, ${syncStats.del} törlés · ${fmtBytes(syncStats.bytes)}`
                    : `Plan: ${syncStats.lr} A→B, ${syncStats.rl} B→A, ${syncStats.del} delete · ${fmtBytes(syncStats.bytes)}`
                  : isHu
                    ? "Nincs kijelölt szinkronművelet"
                    : "No sync actions queued"}
              </span>
              <button className="btn-sm" onClick={onClose}>
                {isHu ? "Bezárás" : "Close"}
              </button>
              <button
                className="btn-sm primary"
                disabled={busy || syncStats.total === 0}
                onClick={handleExecuteSync}
              >
                <Copy size={13} />
                <span>
                  {isHu
                    ? `Szinkronizálás indítása (${syncStats.total})`
                    : `Synchronize Now (${syncStats.total})`}
                </span>
              </button>
            </div>
          </div>
        )}

        {tab === "files" && (
          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
              <input
                className="path-input"
                placeholder={tr("Bal fájl URI (local://...)", "Left file URI (local://...)")}
                value={leftFileUri}
                onChange={(e) => setLeftFileUri(e.target.value)}
              />
              <input
                className="path-input"
                placeholder={tr("Jobb fájl URI (local://...)", "Right file URI (local://...)")}
                value={rightFileUri}
                onChange={(e) => setRightFileUri(e.target.value)}
              />
              <label className="modal-check" style={{ margin: 0 }}>
                <input
                  type="checkbox"
                  checked={forceHex}
                  onChange={(e) => setForceHex(e.target.checked)}
                />
                <span>Hex Diff</span>
              </label>
              <button className="btn-sm primary" disabled={busy} onClick={runFileDiff}>
                Diff
              </button>
            </div>

            {fileDiff && (
              <>
                <div className="dict-ref">
                  {fileDiff.left_name} ({fmtBytes(fileDiff.left_size)}) vs {fileDiff.right_name} (
                  {fmtBytes(fileDiff.right_size)}) ·{" "}
                  <strong>
                    {fileDiff.identical
                      ? tr("✅ Azonos BLAKE3", "✅ Identical BLAKE3")
                      : tr("⚠️ Eltérő tartalom", "⚠️ Different content")}
                  </strong>
                </div>

                {fileDiff.is_binary ? (
                  <div className="sync-table-wrap" style={{ maxHeight: 340, overflowY: "auto" }}>
                    <table className="sync-table">
                      <thead>
                        <tr>
                          <th>Offset</th>
                          <th>{fileDiff.left_name}</th>
                          <th>{fileDiff.right_name}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {fileDiff.hex_rows.map((r) => (
                          <tr key={r.offset} className={r.differs ? "diff-row-del" : ""}>
                            <td className="mono-num">0x{r.offset.toString(16).padStart(4, "0")}</td>
                            <td><code>{r.left_hex}</code></td>
                            <td><code>{r.right_hex}</code></td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : (
                  <div className="diff-code-box">
                    {fileDiff.text_lines.map((ln, idx) => (
                      <div key={idx} className={`diff-line diff-${ln.kind}`}>
                        <span className="diff-ln">{ln.left_line ?? ""}</span>
                        <span className="diff-ln">{ln.right_line ?? ""}</span>
                        <span className="diff-sign">
                          {ln.kind === "add" ? "+" : ln.kind === "del" ? "-" : " "}
                        </span>
                        <span className="diff-txt">{ln.text}</span>
                      </div>
                    ))}
                  </div>
                )}
              </>
            )}
          </div>
        )}

        {tab === "duplicates" && (
          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
              <span className="dict-ref" style={{ flex: 1 }}>
                {isHu ? "Célmappa:" : "Target:"} <code>{leftUri}</code>
              </span>
              <button className="btn-sm primary" disabled={busy} onClick={runDupScan}>
                {isHu ? "Duplikátumok keresése" : "Scan Duplicates"}
              </button>
            </div>

            {dupRes && (
              <>
                <div className="dict-ref">
                  {dupRes.scanned_files} {tr("fájl átvizsgálva", "files scanned")} · {dupRes.total_groups}{" "}
                  {tr("ismétlődő csoport", "duplicate groups")} ·{" "}
                  {tr("Visszanyerhető hely:", "Recoverable space:")}{" "}
                  <strong>{fmtBytes(dupRes.total_wasted_bytes)}</strong>
                </div>
                <div className="vault-list" style={{ maxHeight: 330, overflowY: "auto" }}>
                  {dupRes.groups.map((g) => (
                    <div key={g.blake3} className="ws-card">
                      <div style={{ display: "flex", justifyContent: "space-between", marginBottom: 4 }}>
                        <code>{g.blake3.slice(0, 16)}…</code>
                        <span className="pill-badge warn">
                          {g.files.length}× · {fmtBytes(g.size)} ({tr("pazarlás:", "wasted:")}{" "}
                          {fmtBytes(g.wasted_bytes)})
                        </span>
                      </div>
                      {g.files.map((f, idx) => (
                        <div
                          key={f.uri}
                          style={{
                            display: "flex",
                            justifyContent: "space-between",
                            alignItems: "center",
                            fontSize: 12,
                            padding: "2px 0",
                          }}
                        >
                          <code>{f.path}</code>
                          {idx > 0 && (
                            <button
                              className="btn-sm danger"
                              onClick={async () => {
                                await api.deleteUris([f.uri]);
                                await runDupScan();
                                onRefreshBoth();
                              }}
                            >
                              <Trash2 size={11} />
                            </button>
                          )}
                        </div>
                      ))}
                    </div>
                  ))}
                </div>
              </>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
