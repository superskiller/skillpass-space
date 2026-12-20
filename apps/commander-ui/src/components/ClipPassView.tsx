import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Bot,
  Check,
  Clipboard,
  ClipboardCopy,
  Code2,
  FileCheck2,
  FileText,
  FolderKanban,
  Globe,
  Image as ImageIcon,
  Layers,
  Lock,
  Monitor,
  Pin,
  PinOff,
  Plus,
  RefreshCw,
  Search,
  Shield,
  Sparkles,
  Star,
  StickyNote,
  Store,
  Trash2,
  Users,
  X,
} from "lucide-react";
import { api } from "../api/client";
import { useI18n } from "../i18n/I18nContext";
import { ModuleSkeleton } from "./ModuleSkeleton";
import { readViewCache, writeViewCache } from "../utils/viewCache";
import type { ClipboardItemDto, SpaceAppId, WorkspaceDto } from "../types/api";

export interface ClipPassViewProps {
  activeWorkspace?: WorkspaceDto | null;
  pinnedWidgets?: string[];
  installedApps?: string[];
  onLaunchApp?: (app: SpaceAppId) => void;
  onCreateNoteFromClip?: (item: ClipboardItemDto) => Promise<void>;
  onCreateTaskFromClip?: (item: ClipboardItemDto) => Promise<void>;
  onSendToAgent?: (prompt: string) => void;
  onOpenStore?: () => void;
  compact?: boolean;
  onClose?: () => void;
}

type ClipKind =
  | "all"
  | "text"
  | "code"
  | "image"
  | "prompt"
  | "skill"
  | "guardrail"
  | "eval"
  | "agent";

const KIND_META: Record<
  Exclude<ClipKind, "all">,
  { labelHu: string; labelEn: string; color: string; hintHu: string; hintEn: string }
> = {
  text: { labelHu: "Szöveg", labelEn: "Text", color: "#64748B", hintHu: "Vágólap szöveges kivágás", hintEn: "Plain text clipboard snippet" },
  code: { labelHu: "Kód", labelEn: "Code", color: "#0EA5E9", hintHu: "Forráskód / parancs", hintEn: "Source code / command" },
  image: { labelHu: "Kép / Screenshot", labelEn: "Image / Screenshot", color: "#EC4899", hintHu: "Képernyőkép vagy kép", hintEn: "Screenshot or image" },
  prompt: { labelHu: "Prompt", labelEn: "Prompt", color: "#8B5CF6", hintHu: "Újrafelhasználható AI prompt", hintEn: "Reusable AI prompt" },
  skill: { labelHu: "Skill (SKILL.md)", labelEn: "Skill (SKILL.md)", color: "#10B981", hintHu: "Ügynök képesség definíció", hintEn: "Agent capability definition" },
  guardrail: { labelHu: "Guardrail", labelEn: "Guardrail", color: "#F59E0B", hintHu: "Biztonsági szabály és policy", hintEn: "Safety rule & policy" },
  eval: { labelHu: "Eval", labelEn: "Eval", color: "#06B6D4", hintHu: "Minőségi teszt / benchmark", hintEn: "Quality test / benchmark" },
  agent: { labelHu: "Agent Preset", labelEn: "Agent Preset", color: "#2563EB", hintHu: "Ügynök konfiguráció", hintEn: "Agent configuration" },
};

const QUICK_APPS: Array<{ id: SpaceAppId; label: string; icon: React.ReactNode }> = [
  { id: "filepass", label: "FilePass", icon: <Layers size={13} /> },
  { id: "screenpass", label: "ScreenPass", icon: <Monitor size={13} /> },
  { id: "notespass", label: "NotesPass", icon: <StickyNote size={13} /> },
  { id: "projectpass", label: "ProjectPass", icon: <FolderKanban size={13} /> },
  { id: "agentpass", label: "AgentPass", icon: <Bot size={13} /> },
  { id: "editpass", label: "EditPass", icon: <FileText size={13} /> },
];

function KindIcon({ kind }: { kind: string }) {
  switch (kind) {
    case "code":
      return <Code2 size={14} />;
    case "image":
      return <ImageIcon size={14} />;
    case "prompt":
      return <Sparkles size={14} />;
    case "skill":
      return <Layers size={14} />;
    case "guardrail":
      return <Shield size={14} />;
    case "eval":
      return <FileCheck2 size={14} />;
    case "agent":
      return <Bot size={14} />;
    default:
      return <Clipboard size={14} />;
  }
}

export const ClipPassView: React.FC<ClipPassViewProps> = ({
  activeWorkspace,
  pinnedWidgets = [],
  installedApps = [],
  onLaunchApp,
  onCreateNoteFromClip,
  onCreateTaskFromClip,
  onSendToAgent,
  onOpenStore,
  compact = false,
  onClose,
}) => {
  const { tr, trf } = useI18n();
  const initialItems = useMemo(() => readViewCache<ClipboardItemDto[]>("clippass_v1"), []);
  const [items, setItems] = useState<ClipboardItemDto[]>(() => initialItems ?? []);
  const [loading, setLoading] = useState(!initialItems);
  const hasCacheRef = useRef<boolean>(Boolean(initialItems));
  const [busy, setBusy] = useState(false);
  const [statusMsg, setStatusMsg] = useState("");
  const [kindFilter, setKindFilter] = useState<ClipKind>("all");
  const [query, setQuery] = useState("");
  const [onlyPinned, setOnlyPinned] = useState(false);
  const [onlyWorkspace, setOnlyWorkspace] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(() => initialItems?.[0]?.id ?? null);
  const selectedIdRef = useRef(selectedId);
  selectedIdRef.current = selectedId;
  const [copiedId, setCopiedId] = useState<string | null>(null);

  // New item composer
  const [showComposer, setShowComposer] = useState(false);
  const [newKind, setNewKind] = useState<Exclude<ClipKind, "all">>("prompt");
  const [newTitle, setNewTitle] = useState("");
  const [newContent, setNewContent] = useState("");
  const [newTags, setNewTags] = useState("");
  const [newSyncScope, setNewSyncScope] = useState("default");
  const [newShareScope, setNewShareScope] = useState("private");

  // Detail editable buffer
  const [editTitle, setEditTitle] = useState("");
  const [editContent, setEditContent] = useState("");
  const [editTags, setEditTags] = useState("");

  const flash = useCallback((msg: string) => {
    setStatusMsg(msg);
    window.setTimeout(() => {
      setStatusMsg((prev) => (prev === msg ? "" : prev));
    }, 3200);
  }, []);

  const loadItems = useCallback(async () => {
    if (!hasCacheRef.current) setLoading(true);
    try {
      const list = await api.listClipPassItems();
      setItems(list);
      hasCacheRef.current = true;
      writeViewCache("clippass_v1", list);
      if (list.length > 0 && !list.some((x) => x.id === selectedIdRef.current)) {
        setSelectedId(list[0].id);
      }
    } catch (err) {
      flash(trf("Betöltési hiba: {0}", "Load error: {0}", [String(err)]));
    } finally {
      setLoading(false);
    }
  }, [flash, trf]);

  useEffect(() => {
    void loadItems();
  }, [loadItems]);

  const selected = useMemo(
    () => items.find((i) => i.id === selectedId) ?? null,
    [items, selectedId]
  );

  useEffect(() => {
    if (selected) {
      setEditTitle(selected.title);
      setEditContent(selected.content);
      setEditTags(selected.tags.join(", "));
    }
  }, [selected?.id, selected?.updated_at_ms]);

  const counts = useMemo(() => {
    const map: Record<string, number> = { all: items.length };
    for (const it of items) {
      map[it.kind] = (map[it.kind] || 0) + 1;
    }
    return map;
  }, [items]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return items.filter((it) => {
      if (kindFilter !== "all" && it.kind !== kindFilter) return false;
      if (onlyPinned && !it.pinned) return false;
      if (onlyWorkspace && activeWorkspace && it.workspace_id !== activeWorkspace.id) {
        return false;
      }
      if (!q) return true;
      return (
        it.title.toLowerCase().includes(q) ||
        it.content.toLowerCase().includes(q) ||
        it.tags.some((t) => t.toLowerCase().includes(q)) ||
        it.source_app.toLowerCase().includes(q)
      );
    });
  }, [items, kindFilter, onlyPinned, onlyWorkspace, activeWorkspace, query]);

  const handleCaptureOs = async () => {
    setBusy(true);
    try {
      const res = await api.captureOsClipboard();
      if (res.captured && res.item) {
        await loadItems();
        setSelectedId(res.item.id);
        flash(
          res.deduplicated
            ? tr(
                "Ez a vágólap-elem már szerepel a ClipPass listában.",
                "This clipboard item is already in your ClipPass list."
              )
            : tr("OS vágólap rögzítve a ClipPass-ba!", "OS clipboard captured to ClipPass!")
        );
        return;
      }
      // Browser fallback
      if (navigator.clipboard?.readText) {
        const txt = await navigator.clipboard.readText();
        if (txt.trim()) {
          const created = await api.createClipPassItem({
            kind: txt.includes("{") || txt.includes("fn ") ? "code" : "text",
            title: txt.trim().split("\n")[0].slice(0, 48) || tr("Vágólap elem", "Clipboard item"),
            content: txt,
            source_app: "Browser Clipboard",
            workspace_id: activeWorkspace?.id || "default",
            sync_scope: "default",
            share_scope: "private",
          });
          await loadItems();
          setSelectedId(created.id);
          flash(tr("Böngésző vágólap mentve!", "Browser clipboard saved!"));
          return;
        }
      }
      flash(tr("A rendszer vágólapja jelenleg üres.", "System clipboard is currently empty."));
    } catch (err) {
      flash(trf("Vágólap olvasási hiba: {0}", "Clipboard read error: {0}", [String(err)]));
    } finally {
      setBusy(false);
    }
  };

  const handleCopyItem = async (item: ClipboardItemDto) => {
    try {
      await api.copyToOsClipboard(item.id);
      if (item.content && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(item.content).catch(() => {});
      }
      setCopiedId(item.id);
      flash(
        trf("Vágólapra másolva: {0}", "Copied to clipboard: {0}", [item.title || item.kind])
      );
      window.setTimeout(() => setCopiedId((prev) => (prev === item.id ? null : prev)), 1800);
    } catch (err) {
      flash(trf("Másolási hiba: {0}", "Copy error: {0}", [String(err)]));
    }
  };

  const handleTogglePin = async (item: ClipboardItemDto) => {
    const updated = await api.updateClipPassItem(item.id, { pinned: !item.pinned });
    setItems((prev) => prev.map((x) => (x.id === updated.id ? updated : x)));
  };

  const handleToggleFav = async (item: ClipboardItemDto) => {
    const updated = await api.updateClipPassItem(item.id, { favorite: !item.favorite });
    setItems((prev) => prev.map((x) => (x.id === updated.id ? updated : x)));
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newTitle.trim() && !newContent.trim()) return;
    setBusy(true);
    try {
      const created = await api.createClipPassItem({
        kind: newKind,
        title: newTitle.trim() || newContent.trim().slice(0, 48),
        content: newContent,
        source_app: "ClipPass Studio",
        tags: newTags
          .split(",")
          .map((t) => t.trim())
          .filter(Boolean),
        workspace_id: activeWorkspace?.id || "default",
        sync_scope: newSyncScope,
        share_scope: newShareScope,
      });
      setItems((prev) => [created, ...prev]);
      setSelectedId(created.id);
      setNewTitle("");
      setNewContent("");
      setNewTags("");
      setShowComposer(false);
      flash(tr("Új ClipPass elem létrehozva.", "New ClipPass item created."));
    } catch (err) {
      flash(trf("Mentési hiba: {0}", "Save error: {0}", [String(err)]));
    } finally {
      setBusy(false);
    }
  };

  const handleSaveSelected = async () => {
    if (!selected) return;
    setBusy(true);
    try {
      const updated = await api.updateClipPassItem(selected.id, {
        title: editTitle.trim() || selected.title,
        content: editContent,
        tags: editTags
          .split(",")
          .map((t) => t.trim())
          .filter(Boolean),
      });
      setItems((prev) => prev.map((x) => (x.id === updated.id ? updated : x)));
      flash(tr("Változások mentve.", "Changes saved."));
    } catch (err) {
      flash(trf("Mentési hiba: {0}", "Save error: {0}", [String(err)]));
    } finally {
      setBusy(false);
    }
  };

  const handleUpdateScope = async (
    item: ClipboardItemDto,
    patch: Partial<Pick<ClipboardItemDto, "sync_scope" | "share_scope" | "kind">>
  ) => {
    try {
      const updated = await api.updateClipPassItem(item.id, patch);
      setItems((prev) => prev.map((x) => (x.id === updated.id ? updated : x)));
      flash(
        tr(
          "Adatvédelmi / szinkron beállítás frissítve.",
          "Privacy / sync setting updated."
        )
      );
    } catch (err) {
      flash(trf("Frissítési hiba: {0}", "Update error: {0}", [String(err)]));
    }
  };

  const handleDelete = async (id: string) => {
    await api.deleteClipPassItem(id);
    setItems((prev) => prev.filter((x) => x.id !== id));
    if (selectedId === id) setSelectedId(null);
    flash(tr("Elem törölve.", "Item deleted."));
  };

  return (
    <div className={`clippass-shell ${compact ? "is-compact" : ""}`}>
      {/* Header & Quick Controller Strip */}
      <div className="clippass-header">
        <div className="clippass-title-row">
          <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
            <div className="clippass-brand-badge">
              <Clipboard size={18} />
            </div>
            <div>
              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <strong style={{ fontSize: 15 }}>
                  ClipPass · {tr("Okos Vágólap & AI Hub", "Smart Clipboard & AI Hub")}
                </strong>
                {activeWorkspace && (
                  <span
                    className="pill-badge muted"
                    style={{ borderColor: activeWorkspace.color || "#2563EB" }}
                  >
                    {activeWorkspace.name}
                  </span>
                )}
                <span className="pill-badge muted">
                  ⌘⇧V {tr("Gyorsvezérlő", "Quick Launcher")}
                </span>
              </div>
              <div className="muted-sm">
                {tr(
                  "Print screenek, vágólap-előzmények, promptok, SKILL.md, guardrail, eval és agent parancsok minden alkalmazás fölött.",
                  "Screenshots, clipboard history, prompts, SKILL.md, guardrails, evals, and agent commands across every app."
                )}
              </div>
            </div>
          </div>

          <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
            <button className="btn-sm primary" disabled={busy} onClick={handleCaptureOs}>
              <RefreshCw size={13} /> {tr("OS Vágólap beolvasása", "Capture OS Clipboard")}
            </button>
            <button
              className={`btn-sm ${showComposer ? "primary" : ""}`}
              onClick={() => setShowComposer((v) => !v)}
            >
              <Plus size={13} /> {tr("Új elem / Prompt", "New Item / Prompt")}
            </button>
            {onOpenStore && (
              <button className="btn-sm" onClick={onOpenStore}>
                <Store size={13} /> {tr("Piactér", "Marketplace")}
              </button>
            )}
            {onClose && (
              <button className="icon-btn" onClick={onClose} title={tr("Bezárás", "Close")}>
                <X size={16} />
              </button>
            )}
          </div>
        </div>

        {/* Universal SkillPass Quick Controller Bar */}
        <div className="clippass-quick-controller">
          <div className="clippass-qc-group">
            <span className="clippass-qc-label">{tr("Gyors indító:", "Quick Launch:")}</span>
            {QUICK_APPS.filter(
              (a) =>
                a.id === "filepass" ||
                a.id === "screenpass" ||
                a.id === "notespass" ||
                installedApps.includes(a.id)
            ).map((a) => (
              <button
                key={a.id}
                className="clippass-qc-pill"
                onClick={() => {
                  onLaunchApp?.(a.id);
                  if (compact) onClose?.();
                }}
              >
                {a.icon}
                <span>{a.label}</span>
              </button>
            ))}
          </div>

          {pinnedWidgets.length > 0 && (
            <div className="clippass-qc-group">
              <span className="clippass-qc-label">{tr("Widgetek:", "Widgets:")}</span>
              {pinnedWidgets.map((w) => (
                <span key={w} className="pill-badge ok" style={{ fontSize: 11 }}>
                  <Sparkles size={10} /> {w}
                </span>
              ))}
            </div>
          )}
        </div>

        {statusMsg && <div className="clippass-status-banner">{statusMsg}</div>}
      </div>

      {/* Inline New Item Composer */}
      {showComposer && (
        <form className="clippass-composer" onSubmit={handleCreate}>
          <div className="clippass-composer-row">
            <select
              className="filter-input"
              value={newKind}
              onChange={(e) => setNewKind(e.target.value as Exclude<ClipKind, "all">)}
            >
              {(Object.keys(KIND_META) as Array<Exclude<ClipKind, "all">>).map((k) => (
                <option key={k} value={k}>
                  {tr(KIND_META[k].labelHu, KIND_META[k].labelEn)}
                </option>
              ))}
            </select>
            <input
              className="filter-input"
              style={{ flex: 1 }}
              placeholder={tr(
                "Cím (pl. React Audit SKILL.md vagy Production Guardrail)…",
                "Title (e.g., React Audit SKILL.md or Production Guardrail)…"
              )}
              value={newTitle}
              onChange={(e) => setNewTitle(e.target.value)}
            />
            <input
              className="filter-input"
              style={{ width: 180 }}
              placeholder={tr("Címkék (vesszővel)…", "Tags (comma-separated)…")}
              value={newTags}
              onChange={(e) => setNewTags(e.target.value)}
            />
          </div>
          <textarea
            className="filter-input"
            rows={4}
            placeholder={tr(
              "Tartalom, prompt sablon, guardrail szabály vagy kód…",
              "Content, prompt template, guardrail rule, or code…"
            )}
            value={newContent}
            onChange={(e) => setNewContent(e.target.value)}
          />
          <div className="clippass-composer-row" style={{ justifyContent: "space-between" }}>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              <label className="clippass-mini-select">
                <span>{tr("Szinkron:", "Sync:")}</span>
                <select value={newSyncScope} onChange={(e) => setNewSyncScope(e.target.value)}>
                  <option value="default">{tr("Alapértelmezett", "Default")}</option>
                  <option value="local_only">{tr("Csak helyi gép", "Local device only")}</option>
                  <option value="p2p">{tr("P2P gépek", "P2P devices")}</option>
                  <option value="cloud">{tr("Felhő + P2P", "Cloud + P2P")}</option>
                </select>
              </label>
              <label className="clippass-mini-select">
                <span>{tr("Láthatóság:", "Visibility:")}</span>
                <select value={newShareScope} onChange={(e) => setNewShareScope(e.target.value)}>
                  <option value="private">{tr("Privát", "Private")}</option>
                  <option value="workspace">{tr("Munkatér", "Workspace")}</option>
                  <option value="shared">{tr("Megosztott csapat", "Shared team")}</option>
                </select>
              </label>
            </div>
            <div style={{ display: "flex", gap: 6 }}>
              <button type="button" className="btn-sm" onClick={() => setShowComposer(false)}>
                {tr("Mégse", "Cancel")}
              </button>
              <button type="submit" className="btn-sm primary" disabled={busy}>
                <Check size={13} /> {tr("Mentés ClipPass-ba", "Save to ClipPass")}
              </button>
            </div>
          </div>
        </form>
      )}

      {/* Filter & Category Tabs */}
      <div className="clippass-toolbar">
        <div className="clippass-kind-tabs">
          <button
            className={`clippass-kind-tab ${kindFilter === "all" ? "active" : ""}`}
            onClick={() => setKindFilter("all")}
          >
            {tr("Összes", "All")} ({counts.all || 0})
          </button>
          {(Object.keys(KIND_META) as Array<Exclude<ClipKind, "all">>).map((k) => (
            <button
              key={k}
              className={`clippass-kind-tab ${kindFilter === k ? "active" : ""}`}
              onClick={() => setKindFilter(k)}
            >
              <span
                className="clippass-kind-dot"
                style={{ background: KIND_META[k].color }}
              />
              {tr(KIND_META[k].labelHu, KIND_META[k].labelEn)} ({counts[k] || 0})
            </button>
          ))}
        </div>

        <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
          <div className="clippass-search-wrap">
            <Search size={13} />
            <input
              placeholder={tr("Keresés címre, promptra, címkére…", "Search title, prompt, tag…")}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>
          <button
            className={`btn-sm ${onlyPinned ? "primary" : ""}`}
            onClick={() => setOnlyPinned((v) => !v)}
          >
            <Pin size={12} /> {tr("Kitűzött", "Pinned")}
          </button>
          {activeWorkspace && (
            <button
              className={`btn-sm ${onlyWorkspace ? "primary" : ""}`}
              onClick={() => setOnlyWorkspace((v) => !v)}
            >
              {tr("Csak ez a munkatér", "This workspace only")}
            </button>
          )}
        </div>
      </div>

      {/* Main Split Workspace */}
      <div className="clippass-split">
        <div className="clippass-list">
          {loading && items.length === 0 ? (
            <ModuleSkeleton variant="list" />
          ) : filtered.length === 0 ? (
            <div className="muted-sm" style={{ padding: 20 }}>
              {tr(
                "Nincs találat a szűrőknek megfelelően. Kattints az „OS Vágólap beolvasása” vagy az „Új elem” gombra!",
                "No items match your filters. Click \"Capture OS Clipboard\" or \"New Item\"!"
              )}
            </div>
          ) : (
            filtered.map((it) => {
              const meta = KIND_META[it.kind as Exclude<ClipKind, "all">] || KIND_META.text;
              const isSelected = it.id === selectedId;
              return (
                <div
                  key={it.id}
                  className={`clippass-card ${isSelected ? "active" : ""}`}
                  style={{ "--sp-card-stripe": meta.color } as React.CSSProperties}
                  onClick={() => setSelectedId(it.id)}
                >
                  <div className="clippass-card-top">
                    <div style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0 }}>
                      <span
                        className="clippass-kind-pill"
                        style={{ borderColor: meta.color, color: meta.color }}
                      >
                        <KindIcon kind={it.kind} /> {tr(meta.labelHu, meta.labelEn)}
                      </span>
                      <strong className="clippass-card-title">
                        {it.title || it.content.slice(0, 42) || tr("Névtelen kivágás", "Untitled clip")}
                      </strong>
                    </div>

                    <div
                      style={{ display: "flex", alignItems: "center", gap: 4 }}
                      onClick={(e) => e.stopPropagation()}
                    >
                      <button
                        className="icon-btn"
                        title={tr("Vágólapra másolás", "Copy to clipboard")}
                        onClick={() => handleCopyItem(it)}
                      >
                        {copiedId === it.id ? (
                          <Check size={13} color="#10B981" />
                        ) : (
                          <ClipboardCopy size={13} />
                        )}
                      </button>
                      <button
                        className="icon-btn"
                        title={it.pinned ? tr("Kitűzés levétele", "Unpin") : tr("Kitűzés", "Pin")}
                        onClick={() => handleTogglePin(it)}
                      >
                        {it.pinned ? <Pin size={13} color="#2563EB" /> : <PinOff size={13} />}
                      </button>
                      <button
                        className="icon-btn"
                        title={tr("Kedvenc", "Favorite")}
                        onClick={() => handleToggleFav(it)}
                      >
                        <Star
                          size={13}
                          fill={it.favorite ? "#F59E0B" : "none"}
                          color={it.favorite ? "#F59E0B" : "currentColor"}
                        />
                      </button>
                    </div>
                  </div>

                  {it.image_data ? (
                    <div className="clippass-card-thumb">
                      <img src={it.image_data} alt={it.title} />
                    </div>
                  ) : (
                    <div className="clippass-card-preview">{it.content}</div>
                  )}

                  <div className="clippass-card-meta">
                    <span>{it.source_app || "ClipPass"}</span>
                    <span className="clippass-scope-chip">
                      {it.share_scope === "private" ? (
                        <Lock size={10} />
                      ) : it.share_scope === "workspace" ? (
                        <Users size={10} />
                      ) : (
                        <Globe size={10} />
                      )}
                      {it.share_scope === "private"
                        ? tr("Privát", "Private")
                        : it.share_scope === "workspace"
                        ? tr("Munkatér", "Workspace")
                        : tr("Megosztott", "Shared")}
                    </span>
                    {it.tags.slice(0, 3).map((tag) => (
                      <code key={tag} className="perm-pill">
                        #{tag}
                      </code>
                    ))}
                  </div>
                </div>
              );
            })
          )}
        </div>

        {/* Right Detail Inspector */}
        <div className="clippass-detail">
          {!selected ? (
            <div className="muted-sm" style={{ padding: 24 }}>
              {tr(
                "Válassz ki egy elemet bal oldalon a szerkesztéshez, megosztási szabályok beállításához vagy azonnali továbbításhoz.",
                "Select an item on the left to edit, configure sharing rules, or send it to another app."
              )}
            </div>
          ) : (
            <div className="clippass-detail-inner">
              <div className="clippass-detail-head">
                <input
                  className="filter-input"
                  style={{ fontWeight: 700, fontSize: 14, flex: 1 }}
                  value={editTitle}
                  onChange={(e) => setEditTitle(e.target.value)}
                />
                <button className="btn-sm primary" onClick={() => handleCopyItem(selected)}>
                  <ClipboardCopy size={13} /> {tr("Másolás", "Copy")}
                </button>
                <button className="btn-sm danger" onClick={() => handleDelete(selected.id)}>
                  <Trash2 size={13} />
                </button>
              </div>

              {selected.image_data && (
                <div className="clippass-detail-image">
                  <img src={selected.image_data} alt={selected.title} />
                </div>
              )}

              <textarea
                className="filter-input clippass-detail-editor"
                rows={selected.image_data ? 4 : 10}
                value={editContent}
                onChange={(e) => setEditContent(e.target.value)}
              />

              <div className="clippass-composer-row">
                <label className="clippass-mini-select">
                  <span>{tr("Típus:", "Type:")}</span>
                  <select
                    value={selected.kind}
                    onChange={(e) => handleUpdateScope(selected, { kind: e.target.value })}
                  >
                    {(Object.keys(KIND_META) as Array<Exclude<ClipKind, "all">>).map((k) => (
                      <option key={k} value={k}>
                        {tr(KIND_META[k].labelHu, KIND_META[k].labelEn)}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="clippass-mini-select">
                  <span>{tr("Szinkron:", "Sync:")}</span>
                  <select
                    value={selected.sync_scope || "default"}
                    onChange={(e) => handleUpdateScope(selected, { sync_scope: e.target.value })}
                  >
                    <option value="default">{tr("Alapértelmezett", "Default")}</option>
                    <option value="local_only">{tr("Csak helyi gép", "Local device only")}</option>
                    <option value="p2p">{tr("P2P gépek", "P2P devices")}</option>
                    <option value="cloud">{tr("Felhő + P2P", "Cloud + P2P")}</option>
                  </select>
                </label>

                <label className="clippass-mini-select">
                  <span>{tr("Láthatóság:", "Visibility:")}</span>
                  <select
                    value={selected.share_scope || "private"}
                    onChange={(e) => handleUpdateScope(selected, { share_scope: e.target.value })}
                  >
                    <option value="private">{tr("Privát (csak én)", "Private (only me)")}</option>
                    <option value="workspace">{tr("Munkatér tagjai", "Workspace members")}</option>
                    <option value="shared">{tr("Külső megosztás", "External share")}</option>
                  </select>
                </label>
              </div>

              <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
                <input
                  className="filter-input"
                  style={{ flex: 1 }}
                  value={editTags}
                  onChange={(e) => setEditTags(e.target.value)}
                  placeholder={tr("Címkék vesszővel elválasztva…", "Tags separated by commas…")}
                />
                <button className="btn-sm primary" disabled={busy} onClick={handleSaveSelected}>
                  <Check size={13} /> {tr("Módosítások mentése", "Save Changes")}
                </button>
              </div>

              <div className="clippass-handoff-bar">
                <span className="muted-sm" style={{ fontWeight: 600 }}>
                  {tr("Továbbadás az ökoszisztémába:", "Send to ecosystem:")}
                </span>
                {onCreateNoteFromClip && (
                  <button className="btn-sm" onClick={() => onCreateNoteFromClip(selected)}>
                    <StickyNote size={13} /> {tr("NotesPass jegyzetbe", "Save to NotesPass")}
                  </button>
                )}
                {onCreateTaskFromClip && (
                  <button className="btn-sm" onClick={() => onCreateTaskFromClip(selected)}>
                    <FolderKanban size={13} /> {tr("ProjectPass feladatba", "Create ProjectPass Task")}
                  </button>
                )}
                {onSendToAgent && selected.content.trim() && (
                  <button
                    className="btn-sm"
                    onClick={() => {
                      onSendToAgent(selected.content);
                      if (compact) onClose?.();
                    }}
                  >
                    <Bot size={13} /> {tr("AgentPass futtatás", "Run in AgentPass")}
                  </button>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
