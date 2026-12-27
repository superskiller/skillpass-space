import React, { useEffect, useState } from "react";
import {
  Check,
  ChevronDown,
  ChevronUp,
  Columns3,
  Plus,
  Save,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import { translatePair, useI18n } from "../i18n/I18nContext";
import type { KanbanBoardDto, KanbanColumnDto } from "../types/api";

export const BOARD_COLORS = [
  "#2563eb",
  "#7c3aed",
  "#059669",
  "#d97706",
  "#dc2626",
  "#0891b2",
  "#db2777",
  "#64748b",
];

export function makeSlugId(prefix: string, seed = ""): string {
  const clean = seed
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 20);
  const rand = Math.random().toString(36).slice(2, 7);
  return `${prefix}_${clean ? `${clean}_` : ""}${rand}`;
}

export function defaultBoardsForLang(lang: string): KanbanBoardDto[] {
  return [
    {
      id: "default",
      name: translatePair(lang, "Fő tábla", "Main Board"),
      description: "",
      color: "#2563eb",
      columns: [
        { id: "todo", name: translatePair(lang, "Teendő", "To Do"), color: "#64748b", is_done: false },
        {
          id: "in_progress",
          name: translatePair(lang, "Folyamatban", "In Progress"),
          color: "#2563eb",
          is_done: false,
        },
        {
          id: "awaiting_human_decision",
          name: translatePair(lang, "Emberi Döntésre Vár", "Awaiting Human Decision"),
          color: "#d97706",
          is_done: false,
        },
        { id: "review", name: translatePair(lang, "Ellenőrzés", "Review"), color: "#7c3aed", is_done: false },
        { id: "done", name: translatePair(lang, "Kész", "Done"), color: "#16a34a", is_done: true },
      ],
    },
  ];
}

export function normalizeProjectBoards(
  boards: KanbanBoardDto[] | undefined | null,
  lang: string
): KanbanBoardDto[] {
  if (!boards || boards.length === 0) return defaultBoardsForLang(lang);
  const valid = boards.filter((b) => b.name.trim() && b.columns && b.columns.length > 0);
  return valid.length > 0 ? valid : defaultBoardsForLang(lang);
}

export interface BoardTemplate {
  id: string;
  labelHu: string;
  labelEn: string;
  color: string;
  descriptionHu: string;
  descriptionEn: string;
  columns: Array<{ nameHu: string; nameEn: string; color: string; is_done: boolean }>;
}

export const BOARD_TEMPLATES: BoardTemplate[] = [
  {
    id: "standard",
    labelHu: "Általános Kanban",
    labelEn: "Standard Kanban",
    color: "#2563eb",
    descriptionHu: "5 oszlopos munkafolyamat emberi döntési kapuval",
    descriptionEn: "5-column workflow with human decision gate",
    columns: [
      { nameHu: "Teendő", nameEn: "To Do", color: "#64748b", is_done: false },
      { nameHu: "Folyamatban", nameEn: "In Progress", color: "#2563eb", is_done: false },
      { nameHu: "Emberi Döntésre Vár", nameEn: "Awaiting Human Decision", color: "#d97706", is_done: false },
      { nameHu: "Ellenőrzés", nameEn: "Review", color: "#7c3aed", is_done: false },
      { nameHu: "Kész", nameEn: "Done", color: "#16a34a", is_done: true },
    ],
  },
  {
    id: "finance",
    labelHu: "Pénzügy / Számlázás",
    labelEn: "Finance / Billing",
    color: "#059669",
    descriptionHu: "Költségvetés, jóváhagyás, utalás, könyvelés",
    descriptionEn: "Budgeting, approval, payment, accounting",
    columns: [
      { nameHu: "Tervezett tétel", nameEn: "Planned", color: "#64748b", is_done: false },
      { nameHu: "Jóváhagyásra vár", nameEn: "Pending Approval", color: "#d97706", is_done: false },
      { nameHu: "Utalás / Számlázás", nameEn: "Invoicing / Payout", color: "#2563eb", is_done: false },
      { nameHu: "Könyvelve", nameEn: "Reconciled", color: "#16a34a", is_done: true },
    ],
  },
  {
    id: "marketing",
    labelHu: "Marketing & Kampány",
    labelEn: "Marketing Campaign",
    color: "#db2777",
    descriptionHu: "Ötlet, kreatív gyártás, ütemezés, élő, riport",
    descriptionEn: "Ideation, creative, scheduled, live, report",
    columns: [
      { nameHu: "Ötlet / Brief", nameEn: "Brief / Ideas", color: "#64748b", is_done: false },
      { nameHu: "Kreatív & Szöveg", nameEn: "Creative & Copy", color: "#7c3aed", is_done: false },
      { nameHu: "Ütemezve", nameEn: "Scheduled", color: "#d97706", is_done: false },
      { nameHu: "Futó kampány", nameEn: "Live", color: "#2563eb", is_done: false },
      { nameHu: "Kiértékelve", nameEn: "Reported", color: "#16a34a", is_done: true },
    ],
  },
  {
    id: "sales",
    labelHu: "Sales Pipeline",
    labelEn: "Sales Pipeline",
    color: "#0891b2",
    descriptionHu: "Lead, kapcsolatfelvétel, ajánlat, tárgyalás, lezárt",
    descriptionEn: "Lead, outreach, proposal, negotiation, closed",
    columns: [
      { nameHu: "Lead", nameEn: "Lead", color: "#64748b", is_done: false },
      { nameHu: "Kapcsolatfelvétel", nameEn: "Contacted", color: "#0891b2", is_done: false },
      { nameHu: "Ajánlat küldve", nameEn: "Proposal Sent", color: "#2563eb", is_done: false },
      { nameHu: "Tárgyalás", nameEn: "Negotiation", color: "#d97706", is_done: false },
      { nameHu: "Megnyert", nameEn: "Closed Won", color: "#16a34a", is_done: true },
    ],
  },
  {
    id: "manufacturing",
    labelHu: "Gyártás / Üzem",
    labelEn: "Manufacturing / Plant",
    color: "#d97706",
    descriptionHu: "Alapanyag, előkészítés, gyártósor, minőségellenőrzés, kész",
    descriptionEn: "Materials, prep, assembly, QC, finished",
    columns: [
      { nameHu: "Ütemezve", nameEn: "Queued", color: "#64748b", is_done: false },
      { nameHu: "Anyag-előkészítés", nameEn: "Material Prep", color: "#0891b2", is_done: false },
      { nameHu: "Gyártás alatt", nameEn: "In Production", color: "#2563eb", is_done: false },
      { nameHu: "Minőségellenőrzés", nameEn: "Quality Check", color: "#d97706", is_done: false },
      { nameHu: "Késztermék", nameEn: "Finished Goods", color: "#16a34a", is_done: true },
    ],
  },
  {
    id: "logistics",
    labelHu: "Logisztika & Szállítás",
    labelEn: "Logistics & Shipping",
    color: "#7c3aed",
    descriptionHu: "Rendelés, komissiózás, csomagolás, úton, kézbesítve",
    descriptionEn: "Order, picking, packing, in transit, delivered",
    columns: [
      { nameHu: "Beérkezett igény", nameEn: "Incoming", color: "#64748b", is_done: false },
      { nameHu: "Összekészítés", nameEn: "Picking & Packing", color: "#7c3aed", is_done: false },
      { nameHu: "Feladva / Úton", nameEn: "In Transit", color: "#2563eb", is_done: false },
      { nameHu: "Vám / Átvétel", nameEn: "Customs / Dock", color: "#d97706", is_done: false },
      { nameHu: "Kézbesítve", nameEn: "Delivered", color: "#16a34a", is_done: true },
    ],
  },
  {
    id: "support",
    labelHu: "Support / Hibajegyek",
    labelEn: "Support / Bugs",
    color: "#dc2626",
    descriptionHu: "Bejelentve, kivizsgálás, javítás, visszaigazolva",
    descriptionEn: "Reported, triaged, fixing, resolved",
    columns: [
      { nameHu: "Új bejelentés", nameEn: "Reported", color: "#dc2626", is_done: false },
      { nameHu: "Triázs / Elemzés", nameEn: "Triaging", color: "#d97706", is_done: false },
      { nameHu: "Javítás folyamatban", nameEn: "Fixing", color: "#2563eb", is_done: false },
      { nameHu: "Megoldva", nameEn: "Resolved", color: "#16a34a", is_done: true },
    ],
  },
  {
    id: "signpass",
    labelHu: "Szerződések & E-aláírás (SignPass)",
    labelEn: "Contracts & E-Signature (SignPass)",
    color: "#0f766e",
    descriptionHu: "Tervezet, jóváhagyás, kiküldve, részben aláírva, aláírva & lezárva",
    descriptionEn: "Draft, review, sent, partially signed, signed & sealed",
    columns: [
      { nameHu: "Tervezet / AI előkészítés", nameEn: "Draft", color: "#64748b", is_done: false },
      { nameHu: "Jóváhagyás / Ellenőrzés", nameEn: "Review", color: "#d97706", is_done: false },
      { nameHu: "Aláírásra kiküldve", nameEn: "Sent", color: "#2563eb", is_done: false },
      { nameHu: "Részben aláírva", nameEn: "Partial", color: "#7c3aed", is_done: false },
      { nameHu: "Aláírva & Archiválva", nameEn: "Signed", color: "#16a34a", is_done: true },
      { nameHu: "Elutasítva / Visszavonva", nameEn: "Declined / Void", color: "#dc2626", is_done: false },
    ],
  },
];

export interface DepartmentPreset {
  id: string;
  labelHu: string;
  labelEn: string;
  defaultNameHu: string;
  defaultNameEn: string;
  color: string;
  templateId: string;
}

export const DEPARTMENT_PRESETS: DepartmentPreset[] = [
  {
    id: "finance",
    labelHu: "Pénzügy",
    labelEn: "Finance",
    defaultNameHu: "Pénzügyi alprojekt",
    defaultNameEn: "Finance Subproject",
    color: "#059669",
    templateId: "finance",
  },
  {
    id: "marketing",
    labelHu: "Marketing",
    labelEn: "Marketing",
    defaultNameHu: "Marketing alprojekt",
    defaultNameEn: "Marketing Subproject",
    color: "#db2777",
    templateId: "marketing",
  },
  {
    id: "sales",
    labelHu: "Sales",
    labelEn: "Sales",
    defaultNameHu: "Sales alprojekt",
    defaultNameEn: "Sales Subproject",
    color: "#0891b2",
    templateId: "sales",
  },
  {
    id: "manufacturing",
    labelHu: "Gyártás",
    labelEn: "Manufacturing",
    defaultNameHu: "Gyártási alprojekt",
    defaultNameEn: "Manufacturing Subproject",
    color: "#d97706",
    templateId: "manufacturing",
  },
  {
    id: "logistics",
    labelHu: "Logisztika",
    labelEn: "Logistics",
    defaultNameHu: "Logisztikai alprojekt",
    defaultNameEn: "Logistics Subproject",
    color: "#7c3aed",
    templateId: "logistics",
  },
  {
    id: "engineering",
    labelHu: "IT / Fejlesztés",
    labelEn: "Engineering",
    defaultNameHu: "Fejlesztési alprojekt",
    defaultNameEn: "Engineering Subproject",
    color: "#2563eb",
    templateId: "standard",
  },
  {
    id: "hr",
    labelHu: "HR / Csapat",
    labelEn: "HR & People",
    defaultNameHu: "HR alprojekt",
    defaultNameEn: "HR Subproject",
    color: "#0891b2",
    templateId: "standard",
  },
  {
    id: "legal",
    labelHu: "Jogi",
    labelEn: "Legal",
    defaultNameHu: "Jogi alprojekt",
    defaultNameEn: "Legal Subproject",
    color: "#64748b",
    templateId: "standard",
  },
  {
    id: "operations",
    labelHu: "Operáció",
    labelEn: "Operations",
    defaultNameHu: "Operációs alprojekt",
    defaultNameEn: "Operations Subproject",
    color: "#059669",
    templateId: "standard",
  },
];

export function instantiateBoardFromTemplate(
  tpl: BoardTemplate,
  lang: string,
  boardId?: string,
  customName?: string
): KanbanBoardDto {
  return {
    id: boardId || makeSlugId("brd", tpl.id),
    name: customName || translatePair(lang, tpl.labelHu, tpl.labelEn),
    description: translatePair(lang, tpl.descriptionHu, tpl.descriptionEn),
    color: tpl.color,
    columns: tpl.columns.map((c, idx) => ({
      id: idx === 0 && !boardId ? "todo" : makeSlugId("col", c.nameEn),
      name: translatePair(lang, c.nameHu, c.nameEn),
      color: c.color,
      is_done: c.is_done,
    })),
  };
}

export function departmentLabel(dept: string, lang: string): string {
  if (!dept) return "";
  const found = DEPARTMENT_PRESETS.find((d) => d.id === dept);
  if (found) return translatePair(lang, found.labelHu, found.labelEn);
  return dept;
}

interface KanbanBoardEditorModalProps {
  board: KanbanBoardDto | null;
  canDelete: boolean;
  onSave: (board: KanbanBoardDto, deletedColumnIds: string[]) => Promise<void>;
  onDelete?: (boardId: string) => Promise<void>;
  onClose: () => void;
}

export const KanbanBoardEditorModal: React.FC<KanbanBoardEditorModalProps> = ({
  board,
  canDelete,
  onSave,
  onDelete,
  onClose,
}) => {
  const { lang, tr, trf } = useI18n();

  const [name, setName] = useState(board?.name || "");
  const [description, setDescription] = useState(board?.description || "");
  const [color, setColor] = useState(board?.color || BOARD_COLORS[0]);
  const [columns, setColumns] = useState<KanbanColumnDto[]>(
    board?.columns.length
      ? board.columns.map((c) => ({ ...c }))
      : instantiateBoardFromTemplate(BOARD_TEMPLATES[0], lang).columns
  );
  const [newColName, setNewColName] = useState("");
  const [busy, setBusy] = useState(false);

  const originalColIds = React.useMemo(
    () => (board ? board.columns.map((c) => c.id) : []),
    [board]
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const applyTemplate = (tpl: BoardTemplate) => {
    const inst = instantiateBoardFromTemplate(tpl, lang, board?.id);
    if (!name.trim() || !board) {
      setName(inst.name);
      setDescription(inst.description);
    }
    setColor(inst.color);
    setColumns(inst.columns);
  };

  const moveCol = (idx: number, dir: -1 | 1) => {
    const nextIdx = idx + dir;
    if (nextIdx < 0 || nextIdx >= columns.length) return;
    setColumns((prev) => {
      const copy = [...prev];
      const [item] = copy.splice(idx, 1);
      copy.splice(nextIdx, 0, item);
      return copy;
    });
  };

  const handleAddColumn = () => {
    const clean = newColName.trim();
    if (!clean) return;
    setColumns((prev) => [
      ...prev,
      {
        id: makeSlugId("col", clean),
        name: clean,
        color: BOARD_COLORS[prev.length % BOARD_COLORS.length],
        is_done: false,
      },
    ]);
    setNewColName("");
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanName = name.trim();
    const validCols = columns
      .map((c) => ({ ...c, name: c.name.trim() }))
      .filter((c) => c.name.length > 0);
    if (!cleanName || validCols.length === 0 || busy) return;

    setBusy(true);
    try {
      const remaining = new Set(validCols.map((c) => c.id));
      const deletedIds = originalColIds.filter((id) => !remaining.has(id));
      await onSave(
        {
          id: board?.id || makeSlugId("brd", cleanName),
          name: cleanName,
          description: description.trim(),
          color,
          columns: validCols,
        },
        deletedIds
      );
      onClose();
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="modal-backdrop">
      <div className="modal-box board-editor-modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <Columns3 size={18} color={color} />
            <h3>
              {board
                ? tr("Kanban board testreszabása", "Customize Kanban Board")
                : tr("Új Kanban board létrehozása", "Create New Kanban Board")}
            </h3>
          </div>
          <button type="button" className="icon-btn" onClick={onClose}>
            <X size={16} />
          </button>
        </div>

        <form className="task-modal-form" onSubmit={handleSubmit}>
          <div>
            <div className="muted-sm" style={{ marginBottom: 6, display: "flex", alignItems: "center", gap: 5 }}>
              <Sparkles size={12} />
              <span>
                {tr("Sablon betöltése (opcionális):", "Load starter template (optional):")}
              </span>
            </div>
            <div className="board-template-row">
              {BOARD_TEMPLATES.map((tpl) => (
                <button
                  key={tpl.id}
                  type="button"
                  className="prj-preset-chip"
                  onClick={() => applyTemplate(tpl)}
                  title={tr(tpl.descriptionHu, tpl.descriptionEn)}
                >
                  <span className="prj-dot" style={{ background: tpl.color }} />
                  <span>{tr(tpl.labelHu, tpl.labelEn)}</span>
                </button>
              ))}
            </div>
          </div>

          <div className="task-meta-grid">
            <div className="task-modal-field">
              <label>{tr("Board neve*", "Board Name*")}</label>
              <input
                required
                autoFocus
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder={
                  tr("Pl. Sprint #3, Pénzügy, Sales Pipeline...", "e.g. Sprint #3, Sales...")
                }
              />
            </div>
            <div className="task-modal-field">
              <label>{tr("Rövid leírás", "Description")}</label>
              <input
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder={tr("Mire szolgál ez a board?", "What is this board for?")}
              />
            </div>
          </div>

          <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
            <span className="muted-sm">{tr("Board színe:", "Board color:")}</span>
            {BOARD_COLORS.map((c) => (
              <button
                key={c}
                type="button"
                onClick={() => setColor(c)}
                aria-label={c}
                style={{
                  width: 20,
                  height: 20,
                  borderRadius: "50%",
                  background: c,
                  border: color === c ? "2px solid var(--text)" : "2px solid transparent",
                  cursor: "pointer",
                  display: "inline-flex",
                  alignItems: "center",
                  justifyContent: "center",
                  color: "#fff",
                }}
              >
                {color === c && <Check size={11} />}
              </button>
            ))}
          </div>

          <div className="task-modal-field">
            <label>
              {trf("Oszlopok ({0})", "Columns ({0})", [columns.length])}
            </label>
            <div className="board-cols-editor">
              {columns.map((col, idx) => (
                <div key={col.id} className="board-col-row">
                  <div className="board-col-reorder">
                    <button
                      type="button"
                      className="icon-btn"
                      disabled={idx === 0}
                      onClick={() => moveCol(idx, -1)}
                      title={tr("Feljebb", "Move up")}
                    >
                      <ChevronUp size={13} />
                    </button>
                    <button
                      type="button"
                      className="icon-btn"
                      disabled={idx === columns.length - 1}
                      onClick={() => moveCol(idx, 1)}
                      title={tr("Lejjebb", "Move down")}
                    >
                      <ChevronDown size={13} />
                    </button>
                  </div>

                  <input
                    type="color"
                    value={col.color || "#64748b"}
                    onChange={(e) =>
                      setColumns((prev) =>
                        prev.map((x, i) => (i === idx ? { ...x, color: e.target.value } : x))
                      )
                    }
                    className="board-col-color-input"
                    title={tr("Oszlop színe", "Column color")}
                  />

                  <input
                    required
                    value={col.name}
                    onChange={(e) =>
                      setColumns((prev) =>
                        prev.map((x, i) => (i === idx ? { ...x, name: e.target.value } : x))
                      )
                    }
                    placeholder={tr("Oszlop neve...", "Column name...")}
                    style={{ flex: 1, minWidth: 120 }}
                  />

                  <label
                    className="board-col-done-toggle"
                    title={
                      tr("Az itt lévő feladatok 100% késznek számítanak", "Tasks here count as Done")
                    }
                  >
                    <input
                      type="checkbox"
                      checked={col.is_done}
                      onChange={(e) =>
                        setColumns((prev) =>
                          prev.map((x, i) => (i === idx ? { ...x, is_done: e.target.checked } : x))
                        )
                      }
                    />
                    <span>{tr("Kész", "Done")}</span>
                  </label>

                  <button
                    type="button"
                    className="icon-btn"
                    disabled={columns.length <= 1}
                    onClick={() =>
                      setColumns((prev) => prev.filter((_, i) => i !== idx))
                    }
                    title={
                      columns.length <= 1
                        ? tr("Legalább 1 oszlop szükséges", "At least 1 column is required")
                        : tr("Oszlop törlése", "Delete column")
                    }
                  >
                    <Trash2 size={13} />
                  </button>
                </div>
              ))}
            </div>

            <div style={{ display: "flex", gap: 6, marginTop: 6 }}>
              <input
                value={newColName}
                onChange={(e) => setNewColName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                  if (e.key === "Enter") {
                    e.preventDefault();
                    handleAddColumn();
                  }
                }}
                placeholder={tr("+ Új oszlop neve (pl. QA, Jóváhagyva)...", "+ New column name...")}
                style={{ flex: 1 }}
              />
              <button type="button" className="btn-sm" onClick={handleAddColumn}>
                <Plus size={13} /> {tr("Oszlop", "Add column")}
              </button>
            </div>
          </div>

          <div className="modal-actions" style={{ justifyContent: "space-between", marginTop: 4 }}>
            <div>
              {board && canDelete && onDelete && (
                <button
                  type="button"
                  className="btn-sm danger"
                  onClick={async () => {
                    if (
                      window.confirm(
                        trf("Törlöd a(z) \"{0}\" boardot? A benne lévő feladatok átkerülnek az első megmaradó boardra.", "Delete board \"{0}\"? Its tasks will move to the first remaining board.", [board.name])
                      )
                    ) {
                      setBusy(true);
                      try {
                        await onDelete(board.id);
                        onClose();
                      } finally {
                        setBusy(false);
                      }
                    }
                  }}
                >
                  <Trash2 size={13} /> {tr("Board törlése", "Delete Board")}
                </button>
              )}
            </div>
            <div style={{ display: "flex", gap: 8 }}>
              <button type="button" className="btn-sm" onClick={onClose}>
                {tr("Mégse", "Cancel")}
              </button>
              <button type="submit" className="btn-primary" disabled={busy}>
                <Save size={14} /> {tr("Mentés", "Save Board")}
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
};
