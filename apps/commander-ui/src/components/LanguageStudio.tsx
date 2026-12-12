import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import {
  AlertTriangle,
  Bot,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  Download,
  Eye,
  FileSpreadsheet,
  Languages,
  Plus,
  RotateCcw,
  Save,
  Search,
  Sparkles,
  Trash2,
  Upload,
} from "lucide-react";
import {
  BUILTIN_LANGUAGE_META,
  BUILTIN_LOCALES,
  EXTRA_PHRASES,
  ensureExtraPhrasesLoaded,
  isBuiltinLocale,
  isExtraPhraseLocale,
  isRtlLocale,
  type ExtraPhraseLocale,
  type TranslationKey,
} from "../i18n/core";
import { useI18n } from "../i18n/I18nContext";
import {
  LANGUAGE_PRESETS,
  buildAiTranslationPrompt,
  compactLocaleStrings,
  computeStudioStats,
  exportLocaleCsv,
  exportLocalePackJson,
  exportMissingOnlyJson,
  extractPlaceholders,
  mergeImportedStrings,
  parseImportedLocaleFile,
  validateStudioValue,
  type StudioEntry,
} from "../i18n/studioUtils";
import { LanguageFlag, LanguageSwitcher } from "./LanguageSwitcher";

type StatusFilter = "all" | "missing" | "placeholder_error" | "hu_leak" | "modified";
type KindFilter = "all" | "core" | "phrase";
type SeedTemplate = "empty" | "en" | "hu" | ExtraPhraseLocale;

interface LanguageStudioProps {
  onStatusToast?: (msg: string) => void;
}

function downloadTextFile(filename: string, content: string, mime: string) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

export const LanguageStudio: React.FC<LanguageStudioProps> = () => {
  const { lang, setLang, customLocales, t, tr, trf, saveCustomLocale, deleteCustomLocale } =
    useI18n();

  const [catalogRaw, setCatalogRaw] = useState<Record<string, [string, string]> | null>(null);
  const [catalogLoading, setCatalogLoading] = useState(true);
  const [extraRev, setExtraRev] = useState(0);

  const [editingCode, setEditingCode] = useState<string>(
    () => customLocales[0]?.code || lang || "hu"
  );
  const [dictName, setDictName] = useState("");
  const [dictDraft, setDictDraft] = useState<Record<string, string>>({});
  const [baselineDraft, setBaselineDraft] = useState<Record<string, string>>({});

  // Filters & References
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");
  const [kindFilter, setKindFilter] = useState<KindFilter>("all");
  const [groupFilter, setGroupFilter] = useState<string>("all");
  const [refLang, setRefLang] = useState<string>("none");

  // Add Language Wizard
  const [showAddWizard, setShowAddWizard] = useState(false);
  const [newCode, setNewCode] = useState("");
  const [newName, setNewName] = useState("");
  const [newSeed, setNewSeed] = useState<SeedTemplate>("empty");
  const [creating, setCreating] = useState(false);

  // Import / AI / Save / Delete state
  const [importMode, setImportMode] = useState<"merge" | "overwrite">("merge");
  const [showAiPanel, setShowAiPanel] = useState(false);
  const [aiBatchSize, setAiBatchSize] = useState<number>(50);
  const [aiJsonText, setAiJsonText] = useState("");
  const [saving, setSaving] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [statusBanner, setStatusBanner] = useState<{ kind: "ok" | "warn" | "err"; text: string } | null>(
    null
  );

  const scrollParentRef = useRef<HTMLDivElement>(null);

  // Lazily load full-app AST phrase catalog (3,125+ phrases grouped by module)
  useEffect(() => {
    let active = true;
    import("../i18n/phrases/catalog.json")
      .then((mod) => {
        if (!active) return;
        const data = (mod.default ?? mod) as unknown as Record<string, [string, string]>;
        setCatalogRaw(data);
        setCatalogLoading(false);
      })
      .catch(() => {
        if (active) {
          setCatalogRaw({});
          setCatalogLoading(false);
        }
      });
    return () => {
      active = false;
    };
  }, []);

  // Ensure extra phrase bundle is loaded whenever inspecting or referencing de/es/tr/ro/sk/sr
  useEffect(() => {
    const needed = [editingCode, refLang].filter((c) => isExtraPhraseLocale(c));
    if (needed.length === 0) return;
    let active = true;
    void Promise.all(needed.map((c) => ensureExtraPhrasesLoaded(c))).then((results) => {
      if (active && results.some(Boolean)) {
        setExtraRev((v) => v + 1);
      }
    });
    return () => {
      active = false;
    };
  }, [editingCode, refLang]);

  const entries: StudioEntry[] = useMemo(() => {
    const coreEntries: StudioEntry[] = (Object.keys(BUILTIN_LOCALES.hu) as TranslationKey[]).map(
      (key) => {
        const hu = BUILTIN_LOCALES.hu[key];
        const en = BUILTIN_LOCALES.en[key];
        return {
          id: key,
          kind: "core",
          group: "Core UI",
          hu,
          en,
          placeholders: extractPlaceholders(en),
        };
      }
    );

    if (!catalogRaw) return coreEntries;

    const phraseEntries: StudioEntry[] = Object.entries(catalogRaw).map(([enKey, pair]) => {
      const [huVal, groupName] = Array.isArray(pair) ? pair : ["", "Core UI"];
      return {
        id: enKey,
        kind: "phrase",
        group: groupName || "Core UI",
        hu: huVal || enKey,
        en: enKey,
        placeholders: extractPlaceholders(enKey),
      };
    });

    return [...coreEntries, ...phraseEntries];
  }, [catalogRaw]);

  const validKeysSet = useMemo(() => new Set(entries.map((e) => e.id)), [entries]);

  const moduleGroups = useMemo(() => {
    const counts = new Map<string, number>();
    for (const e of entries) {
      counts.set(e.group, (counts.get(e.group) || 0) + 1);
    }
    return [...counts.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  }, [entries]);

  const customOverride = useMemo(
    () => customLocales.find((l) => l.code === editingCode) || null,
    [customLocales, editingCode]
  );
  const builtinSelected = isBuiltinLocale(editingCode);
  const isEditable = !builtinSelected || Boolean(customOverride);

  // Hydrate draft + baseline whenever target language or loaded extra phrases change
  useEffect(() => {
    void extraRev;
    setConfirmDelete(false);
    if (builtinSelected) {
      const meta = BUILTIN_LANGUAGE_META.find((m) => m.code === editingCode);
      const baseMap: Record<string, string> = {};
      for (const k of Object.keys(BUILTIN_LOCALES[editingCode]) as TranslationKey[]) {
        baseMap[k] = BUILTIN_LOCALES[editingCode][k];
      }
      if (editingCode === "hu" || editingCode === "en") {
        for (const e of entries) {
          if (e.kind === "phrase") {
            baseMap[e.id] = editingCode === "hu" ? e.hu : e.en;
          }
        }
      } else if (isExtraPhraseLocale(editingCode)) {
        const extraMap = EXTRA_PHRASES[editingCode];
        for (const e of entries) {
          if (e.kind === "phrase" && extraMap[e.id]) {
            baseMap[e.id] = extraMap[e.id];
          }
        }
      }
      const combined = customOverride ? { ...baseMap, ...customOverride.strings } : baseMap;
      setDictName(customOverride?.name || meta?.name || editingCode.toUpperCase());
      setBaselineDraft(combined);
      setDictDraft(combined);
    } else if (customOverride) {
      setDictName(customOverride.name);
      setBaselineDraft({ ...customOverride.strings });
      setDictDraft({ ...customOverride.strings });
    } else {
      setDictName(editingCode.toUpperCase());
      setBaselineDraft({});
      setDictDraft({});
    }
  }, [builtinSelected, customOverride, editingCode, entries, extraRev]);

  const stats = useMemo(
    () => computeStudioStats(entries, dictDraft, baselineDraft, editingCode),
    [entries, dictDraft, baselineDraft, editingCode]
  );

  const refLookup = useMemo(() => {
    void extraRev;
    if (refLang === "none") return null;
    if (!isBuiltinLocale(refLang)) return null;
    return {
      core: BUILTIN_LOCALES[refLang] as Record<string, string>,
      extra: isExtraPhraseLocale(refLang) ? EXTRA_PHRASES[refLang] : null,
    };
  }, [extraRev, refLang]);

  const filteredEntries = useMemo(() => {
    const q = search.trim().toLowerCase();
    return entries.filter((entry) => {
      if (kindFilter !== "all" && entry.kind !== kindFilter) return false;
      if (groupFilter !== "all" && entry.group !== groupFilter) return false;

      const curVal = dictDraft[entry.id] ?? "";
      if (statusFilter === "modified") {
        if (curVal.trim() === (baselineDraft[entry.id] ?? "").trim()) return false;
      } else if (statusFilter !== "all") {
        const check = validateStudioValue(entry, curVal, editingCode);
        if (check.status !== statusFilter) return false;
      }

      if (!q) return true;
      const refVal =
        refLookup?.core[entry.id] || refLookup?.extra?.[entry.id] || "";
      return (
        entry.id.toLowerCase().includes(q) ||
        entry.hu.toLowerCase().includes(q) ||
        entry.en.toLowerCase().includes(q) ||
        curVal.toLowerCase().includes(q) ||
        refVal.toLowerCase().includes(q)
      );
    });
  }, [
    baselineDraft,
    dictDraft,
    editingCode,
    entries,
    groupFilter,
    kindFilter,
    refLookup,
    search,
    statusFilter,
  ]);

  const rowVirtualizer = useVirtualizer({
    count: filteredEntries.length,
    getScrollElement: () => scrollParentRef.current,
    estimateSize: () => 126,
    overscan: 8,
  });

  const handleSaveDictionary = useCallback(async () => {
    if (!isEditable) return;
    setSaving(true);
    try {
      const compact = compactLocaleStrings(dictDraft);
      await saveCustomLocale(editingCode, dictName.trim() || editingCode.toUpperCase(), compact);
      setBaselineDraft(compact);
      setStatusBanner({
        kind: "ok",
        text: trf(
          "Elmentve ({0} lefordított kulcs · {1}%).",
          "Saved ({0} translated keys · {1}%).",
          [stats.translated, stats.pct]
        ),
      });
    } catch (e) {
      setStatusBanner({
        kind: "err",
        text: e instanceof Error ? e.message : String(e),
      });
    } finally {
      setSaving(false);
    }
  }, [dictDraft, dictName, editingCode, isEditable, saveCustomLocale, stats.pct, stats.translated, trf]);

  // Keyboard shortcut Ctrl/Cmd+S inside Language Studio
  useEffect(() => {
    const onKeyDown = (ev: KeyboardEvent) => {
      if ((ev.metaKey || ev.ctrlKey) && ev.key.toLowerCase() === "s") {
        if (!isEditable || stats.modified === 0) return;
        ev.preventDefault();
        void handleSaveDictionary();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [handleSaveDictionary, isEditable, stats.modified]);

  const handleCreateLanguage = async () => {
    const clean = newCode.trim().toLowerCase().replace(/[^a-z0-9_-]/g, "");
    if (clean.length < 2 || clean.length > 16) {
      setStatusBanner({
        kind: "warn",
        text: tr(
          "Adj meg 2–16 karakteres ISO nyelvi kódot (pl. fr, it, pl, uk, ja)!",
          "Enter a 2–16 char ISO language code (e.g., fr, it, pl, uk, ja)!"
        ),
      });
      return;
    }
    setCreating(true);
    try {
      const name = newName.trim() || clean.toUpperCase();
      let seedStrings: Record<string, string> = {};
      if (newSeed === "en") {
        for (const e of entries) seedStrings[e.id] = e.en;
      } else if (newSeed === "hu") {
        for (const e of entries) seedStrings[e.id] = e.hu;
      } else if (isExtraPhraseLocale(newSeed)) {
        await ensureExtraPhrasesLoaded(newSeed);
        seedStrings = {
          ...BUILTIN_LOCALES[newSeed],
          ...EXTRA_PHRASES[newSeed],
        };
      }
      await saveCustomLocale(clean, name, seedStrings);
      setEditingCode(clean);
      setLang(clean);
      setNewCode("");
      setNewName("");
      setShowAddWizard(false);
      setStatusBanner({
        kind: "ok",
        text: trf(
          "Új nyelv létrehozva: {0} ({1}).",
          "Created language: {0} ({1}).",
          [name, clean]
        ),
      });
    } catch (e) {
      setStatusBanner({
        kind: "err",
        text: e instanceof Error ? e.message : String(e),
      });
    } finally {
      setCreating(false);
    }
  };

  const handleEnableBuiltinOverride = async () => {
    if (!builtinSelected || customOverride) return;
    setSaving(true);
    try {
      const meta = BUILTIN_LANGUAGE_META.find((m) => m.code === editingCode);
      await saveCustomLocale(editingCode, meta?.name || dictName || editingCode.toUpperCase(), {});
      setStatusBanner({
        kind: "ok",
        text: tr(
          "Testreszabási réteg létrehozva. Most bármelyik sort módosíthatod és mentheted.",
          "Custom override layer enabled. You can now edit and save any line."
        ),
      });
    } catch (e) {
      setStatusBanner({
        kind: "err",
        text: e instanceof Error ? e.message : String(e),
      });
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteOrReset = async () => {
    if (!confirmDelete) {
      setConfirmDelete(true);
      return;
    }
    setConfirmDelete(false);
    await deleteCustomLocale(editingCode);
    if (!builtinSelected) {
      setEditingCode("hu");
    }
    setStatusBanner({
      kind: "ok",
      text: builtinSelected
        ? tr("Gyári alapértékek visszaállítva.", "Restored built-in defaults.")
        : tr("Egyéni nyelv törölve.", "Custom language removed."),
    });
  };

  const handleImportFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const raw = await file.text();
      const parsed = parseImportedLocaleFile(raw, file.name);
      const result = mergeImportedStrings(dictDraft, parsed.strings, validKeysSet, importMode);
      if (isEditable && (!parsed.code || parsed.code === editingCode)) {
        setDictDraft(result.nextDraft);
        setStatusBanner({
          kind: "ok",
          text: trf(
            "Beolvasva ({0}): {1} frissítve, {2} változatlan.",
            "Imported ({0}): {1} updated, {2} unchanged.",
            [parsed.format, result.appliedCount, result.skippedCount]
          ),
        });
      } else {
        const targetCode = parsed.code || editingCode;
        const targetName = parsed.name || dictName || targetCode.toUpperCase();
        await saveCustomLocale(targetCode, targetName, parsed.strings);
        setEditingCode(targetCode);
        setLang(targetCode);
        setStatusBanner({
          kind: "ok",
          text: trf(
            "Nyelvi csomag importálva és mentve: {0} ({1} kulcs).",
            "Locale pack imported and saved: {0} ({1} keys).",
            [targetCode, Object.keys(parsed.strings).length]
          ),
        });
      }
    } catch {
      setStatusBanner({
        kind: "err",
        text: tr(
          "Nem sikerült beolvasni a fájlt (JSON vagy CSV szükséges).",
          "Failed to parse file (expected valid JSON or CSV)."
        ),
      });
    }
    e.target.value = "";
  };

  const handleCopyAiPrompt = async () => {
    const batch = buildAiTranslationPrompt(
      entries,
      dictDraft,
      editingCode,
      dictName || editingCode.toUpperCase(),
      aiBatchSize
    );
    if (batch.batchCount === 0) {
      setStatusBanner({
        kind: "ok",
        text: tr(
          "Nincs több hiányzó kulcs ehhez a nyelvhez!",
          "No remaining missing keys for this language!"
        ),
      });
      return;
    }
    try {
      await navigator.clipboard.writeText(batch.promptText);
      setStatusBanner({
        kind: "ok",
        text: trf(
          "AI fordítási prompt vágólapra másolva ({0} hiányzó kifejezés).",
          "AI translation prompt copied to clipboard ({0} missing items).",
          [batch.batchCount]
        ),
      });
    } catch {
      setAiJsonText(batch.promptText);
      setStatusBanner({
        kind: "warn",
        text: tr(
          "A prompt a szövegmezőbe került — másold ki manuálisan.",
          "Prompt placed in box below — copy manually."
        ),
      });
    }
  };

  const handleApplyAiJson = () => {
    if (!isEditable) return;
    try {
      const parsed = parseImportedLocaleFile(aiJsonText, `${editingCode}.json`);
      const res = mergeImportedStrings(dictDraft, parsed.strings, validKeysSet, importMode);
      setDictDraft(res.nextDraft);
      setAiJsonText("");
      setStatusBanner({
        kind: res.appliedCount > 0 ? "ok" : "warn",
        text: trf(
          "AI JSON alkalmazva: {0} új fordítás beillesztve ({1} kihagyva). Ne felejts el Menteni!",
          "AI JSON applied: {0} translations merged ({1} skipped). Remember to Save!",
          [res.appliedCount, res.skippedCount]
        ),
      });
    } catch {
      setStatusBanner({
        kind: "err",
        text: tr(
          "Érvénytelen JSON válasz. Illeszd be pontosan a { \"kulcs\": \"fordítás\" } JSON objektumot.",
          "Invalid JSON response. Paste a valid { \"key\": \"translation\" } JSON object."
        ),
      });
    }
  };

  return (
    <div className="ls-studio" data-testid="language-studio">
      {/* Header + Add New Language Trigger */}
      <div className="ls-header-card">
        <div className="ls-header-top">
          <div style={{ display: "flex", alignItems: "center", gap: 10, minWidth: 0 }}>
            <Languages size={18} />
            <div style={{ minWidth: 0 }}>
              <div style={{ fontWeight: 700, fontSize: 14 }}>
                {tr("Nyelvi Stúdió · Teljes Alkalmazás Szótár", "Language Studio · Full App Dictionary")}
              </div>
              <div className="muted-sm">
                {trf(
                  "{0} alap UI kulcs + {1} kifejezés · RTL támogatás · JSON & CSV import/export · AI kötegelt fordítás",
                  "{0} core UI keys + {1} phrases · RTL support · JSON & CSV import/export · AI batch assistant",
                  [stats.coreTotal, stats.phraseTotal]
                )}
              </div>
            </div>
          </div>

          <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
            <button
              type="button"
              className="btn-sm primary"
              onClick={() => setShowAddWizard((v) => !v)}
              data-testid="ls-toggle-add-wizard"
            >
              <Plus size={13} />
              <span>{tr("Új nyelv hozzáadása", "Add new language")}</span>
            </button>
            <button
              type="button"
              className="btn-sm"
              onClick={() => setShowAiPanel((v) => !v)}
              data-testid="ls-toggle-ai-panel"
            >
              <Bot size={13} />
              <span>{tr("AI Fordító", "AI Assistant")}</span>
              {showAiPanel ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
            </button>
          </div>
        </div>

        {/* Add New Language Wizard */}
        {showAddWizard && (
          <div className="ls-wizard" data-testid="ls-add-wizard">
            <div className="muted-sm" style={{ fontWeight: 600 }}>
              {tr("Gyors nyelv-előbeállítások (1 kattintás):", "Quick language presets (1 click):")}
            </div>
            <div className="ls-preset-row">
              {LANGUAGE_PRESETS.map((preset) => (
                <button
                  key={preset.code}
                  type="button"
                  className={`ls-preset-chip ${newCode.toLowerCase() === preset.code ? "active" : ""}`}
                  onClick={() => {
                    setNewCode(preset.code);
                    setNewName(preset.name);
                  }}
                >
                  <LanguageFlag code={preset.code} size="sm" />
                  <span>{preset.name}</span>
                  <code>{preset.code}</code>
                </button>
              ))}
            </div>

            <div className="ls-wizard-inputs">
              <input
                className="filter-input"
                placeholder={t("settings.i18n.code_ph")}
                value={newCode}
                onChange={(e) => setNewCode(e.target.value)}
                aria-label={t("settings.i18n.code_ph")}
              />
              <input
                className="filter-input"
                placeholder={t("settings.i18n.name_ph")}
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                aria-label={t("settings.i18n.name_ph")}
              />
              <select
                className="filter-input"
                value={newSeed}
                onChange={(e) => setNewSeed(e.target.value as SeedTemplate)}
                aria-label={tr("Kezdő sablon", "Seed template")}
              >
                <option value="empty">
                  {tr("Üres indítás (0% · pontos haladáskövetés)", "Empty start (0% · accurate tracking)")}
                </option>
                <option value="en">{tr("English sablon", "Seed from English")}</option>
                <option value="hu">{tr("Magyar sablon", "Seed from Hungarian")}</option>
                <option value="de">{tr("Deutsch klónozása", "Clone from Deutsch")}</option>
                <option value="es">{tr("Español klónozása", "Clone from Español")}</option>
                <option value="tr">{tr("Türkçe klónozása", "Clone from Türkçe")}</option>
                <option value="ro">{tr("Română klónozása", "Clone from Română")}</option>
                <option value="sk">{tr("Slovenčina klónozása", "Clone from Slovenčina")}</option>
                <option value="sr">{tr("Srpski klónozása", "Clone from Srpski")}</option>
              </select>
              <button
                type="button"
                className="btn-sm primary"
                disabled={creating}
                onClick={() => void handleCreateLanguage()}
              >
                <Plus size={13} />
                <span>{creating ? tr("Létrehozás…", "Creating…") : t("settings.i18n.add_btn")}</span>
              </button>
            </div>
          </div>
        )}

        {/* Language Pills Switcher */}
        <LanguageSwitcher
          variant="pills"
          value={editingCode}
          onChange={(code) => {
            setEditingCode(code);
            setStatusBanner(null);
          }}
        />
      </div>

      {/* Selected Language Controls + Progress */}
      <div className="ls-stats-card">
        <div className="ls-stats-top">
          <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", minWidth: 0 }}>
            <LanguageFlag code={editingCode} size="md" />
            {isEditable ? (
              <input
                className="filter-input"
                style={{ width: 170, fontWeight: 600 }}
                value={dictName}
                onChange={(e) => setDictName(e.target.value)}
                aria-label={tr("Nyelv megjelenített neve", "Language display name")}
              />
            ) : (
              <strong>{dictName}</strong>
            )}
            <code>{editingCode}</code>
            {isRtlLocale(editingCode) && <span className="pill-badge ok">{"RTL"}</span>}
            {builtinSelected && !customOverride && (
              <span className="pill-badge">{tr("Beépített (olvasható)", "Built-in (read-only)")}</span>
            )}
            {builtinSelected && customOverride && (
              <span className="pill-badge ok">{tr("Testreszabott felülírás", "Custom override active")}</span>
            )}
          </div>

          <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
            <button
              type="button"
              className="btn-sm"
              onClick={() => setLang(editingCode)}
              title={tr("Nyelv aktiválása az egész felületen", "Preview this language live across UI")}
            >
              <Eye size={13} />
              <span>
                {lang === editingCode
                  ? tr("Aktív nyelv ✓", "Active now ✓")
                  : tr("Élő előnézet", "Preview live")}
              </span>
            </button>

            {builtinSelected && !customOverride && (
              <button
                type="button"
                className="btn-sm primary"
                disabled={saving}
                onClick={() => void handleEnableBuiltinOverride()}
              >
                <Sparkles size={13} />
                <span>{tr("Testreszabás / Felülírás", "Customize / Override")}</span>
              </button>
            )}

            {isEditable && (
              <>
                <button
                  type="button"
                  className="btn-sm primary"
                  disabled={saving}
                  onClick={() => void handleSaveDictionary()}
                  data-testid="ls-save-btn"
                >
                  <Save size={13} />
                  <span>
                    {saving
                      ? tr("Mentés…", "Saving…")
                      : stats.modified > 0
                      ? trf("Mentés ({0})", "Save ({0})", [stats.modified])
                      : t("settings.i18n.save_btn")}
                  </span>
                </button>
                <button
                  type="button"
                  className="btn-sm danger"
                  onClick={() => void handleDeleteOrReset()}
                >
                  {builtinSelected ? <RotateCcw size={13} /> : <Trash2 size={13} />}
                  <span>
                    {confirmDelete
                      ? tr("Biztos? Kattints újra", "Confirm? Click again")
                      : builtinSelected
                      ? tr("Gyári visszaállítás", "Reset override")
                      : t("settings.i18n.delete_btn")}
                  </span>
                </button>
              </>
            )}
          </div>
        </div>

        {/* Progress Bar */}
        <div className="ls-progress-wrap">
          <div className="ls-progress-bar">
            <div className="ls-progress-fill" style={{ width: `${Math.min(100, stats.pct)}%` }} />
          </div>
          <div className="ls-progress-meta muted-sm">
            <span>
              {trf("Lefordítva: {0} / {1} ({2}%)", "Translated: {0} / {1} ({2}%)", [
                stats.translated,
                stats.total,
                stats.pct,
              ])}
            </span>
            <span>
              {trf("Hiányzó: {0}", "Missing: {0}", [stats.missing])}
              {stats.placeholderErrors > 0
                ? ` · ${trf("Helyőrző hiba: {0}", "Placeholder errors: {0}", [stats.placeholderErrors])}`
                : ""}
              {stats.huLeaks > 0
                ? ` · ${trf("Magyar szivárgás: {0}", "HU leaks: {0}", [stats.huLeaks])}`
                : ""}
            </span>
          </div>
        </div>

        {/* Export & Import Bar */}
        <div className="ls-io-bar">
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
            <button
              type="button"
              className="btn-sm"
              onClick={() =>
                downloadTextFile(
                  `skillpass-${editingCode}.json`,
                  exportLocalePackJson(editingCode, dictName, dictDraft),
                  "application/json"
                )
              }
            >
              <Download size={13} />
              <span>{tr("Teljes JSON", "Full JSON")}</span>
            </button>
            <button
              type="button"
              className="btn-sm"
              onClick={() =>
                downloadTextFile(
                  `skillpass-${editingCode}-missing.json`,
                  exportMissingOnlyJson(entries, dictDraft, editingCode),
                  "application/json"
                )
              }
            >
              <Download size={13} />
              <span>{tr("Csak hiányzók JSON", "Missing-only JSON")}</span>
            </button>
            <button
              type="button"
              className="btn-sm"
              onClick={() =>
                downloadTextFile(
                  `skillpass-${editingCode}.csv`,
                  exportLocaleCsv(entries, dictDraft),
                  "text/csv;charset=utf-8"
                )
              }
            >
              <FileSpreadsheet size={13} />
              <span>{tr("CSV (Excel)", "CSV (Excel)")}</span>
            </button>
          </div>

          <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
            <select
              className="filter-input"
              style={{ width: "auto" }}
              value={importMode}
              onChange={(e) => setImportMode(e.target.value as "merge" | "overwrite")}
              aria-label={tr("Importálási mód", "Import mode")}
            >
              <option value="merge">{tr("Import: Csak hiányzók pótlása", "Import: Fill missing only")}</option>
              <option value="overwrite">{tr("Import: Meglévők felülírása", "Import: Overwrite existing")}</option>
            </select>
            <label className="btn-sm" style={{ cursor: "pointer" }}>
              <Upload size={13} />
              <span>{tr("JSON / CSV Import", "Import JSON / CSV")}</span>
              <input
                type="file"
                accept=".json,.csv,application/json,text/csv"
                style={{ display: "none" }}
                onChange={(e) => void handleImportFile(e)}
              />
            </label>
          </div>
        </div>
      </div>

      {/* AI Batch Translation Assistant */}
      {showAiPanel && (
        <div className="ls-ai-card" data-testid="ls-ai-panel">
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
            <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
              <Bot size={15} />
              <strong>{tr("AI Fordítási Asszisztens (Kötegelt JSON)", "AI Translation Assistant (Batch JSON)")}</strong>
            </div>
            <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
              <select
                className="filter-input"
                style={{ width: "auto" }}
                value={aiBatchSize}
                onChange={(e) => setAiBatchSize(Number(e.target.value) || 50)}
                aria-label={tr("Kötegméret", "Batch size")}
              >
                <option value={25}>{tr("25 kulcs / kör", "25 keys / batch")}</option>
                <option value={50}>{tr("50 kulcs / kör", "50 keys / batch")}</option>
                <option value={100}>{tr("100 kulcs / kör", "100 keys / batch")}</option>
              </select>
              <button
                type="button"
                className="btn-sm primary"
                onClick={() => void handleCopyAiPrompt()}
              >
                <Copy size={13} />
                <span>{tr("AI Prompt másolása", "Copy AI Prompt")}</span>
              </button>
            </div>
          </div>

          <div className="muted-sm">
            {tr(
              "1) Másold ki a következő hiányzó kulcsokat tartalmazó promptot. 2) Futtasd le bármelyik AI-val (Claude, Gemini, Ollama, stb.). 3) Illeszd be ide a visszakapott JSON objektumot:",
              "1) Copy the prompt with missing keys. 2) Run it in any AI (Claude, Gemini, Ollama, etc.). 3) Paste the returned JSON object below:"
            )}
          </div>

          <textarea
            className="ls-ai-textarea"
            rows={4}
            placeholder={tr(
              '{"Settings": "Paramètres", "Copy": "Copier", ...}',
              '{"Settings": "Paramètres", "Copy": "Copier", ...}'
            )}
            value={aiJsonText}
            onChange={(e) => setAiJsonText(e.target.value)}
          />
          <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
            <button
              type="button"
              className="btn-sm primary"
              disabled={!isEditable || !aiJsonText.trim()}
              onClick={handleApplyAiJson}
            >
              <Check size={13} />
              <span>{tr("AI JSON beillesztése", "Apply AI JSON")}</span>
            </button>
          </div>
        </div>
      )}

      {statusBanner && (
        <div className={`ls-banner ${statusBanner.kind}`}>{statusBanner.text}</div>
      )}

      {/* Search & Filters */}
      <div className="ls-filter-bar">
        <div className="ls-search-wrap">
          <Search size={14} className="ls-search-icon" />
          <input
            type="search"
            className="filter-input"
            style={{ paddingLeft: 30, width: "100%" }}
            placeholder={tr(
              "Keresés kulcs, magyar, angol, referencia vagy fordítás alapján…",
              "Search by key, Hungarian, English, reference or translation…"
            )}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>

        <select
          className="filter-input"
          value={kindFilter}
          onChange={(e) => setKindFilter(e.target.value as KindFilter)}
          aria-label={tr("Típus szűrő", "Kind filter")}
        >
          <option value="all">{trf("Minden típus ({0})", "All types ({0})", [stats.total])}</option>
          <option value="core">{trf("Core UI ({0})", "Core UI ({0})", [stats.coreTotal])}</option>
          <option value="phrase">{trf("Kifejezések ({0})", "Phrases ({0})", [stats.phraseTotal])}</option>
        </select>

        <select
          className="filter-input"
          value={groupFilter}
          onChange={(e) => setGroupFilter(e.target.value)}
          aria-label={tr("Modul szűrő", "Module filter")}
        >
          <option value="all">{tr("Minden modul", "All modules")}</option>
          {moduleGroups.map(([grp, count]) => (
            <option key={grp} value={grp}>
              {`${grp} (${count})`}
            </option>
          ))}
        </select>

        <select
          className="filter-input"
          value={refLang}
          onChange={(e) => setRefLang(e.target.value)}
          aria-label={tr("3. referencia nyelv", "3rd reference language")}
        >
          <option value="none">{tr("3. referencia: Nincs", "3rd ref: None")}</option>
          {BUILTIN_LANGUAGE_META.filter((m) => m.code !== "hu" && m.code !== "en").map((m) => (
            <option key={m.code} value={m.code}>
              {`${tr("Referencia", "Ref")}: ${m.name}`}
            </option>
          ))}
        </select>
      </div>

      {/* Status Chips */}
      <div className="ls-status-chips">
        {(
          [
            { id: "all", label: trf("Összes ({0})", "All ({0})", [stats.total]) },
            { id: "missing", label: trf("Hiányzó ({0})", "Missing ({0})", [stats.missing]) },
            {
              id: "placeholder_error",
              label: trf("Helyőrző hiba ({0})", "Placeholder errors ({0})", [stats.placeholderErrors]),
            },
            { id: "hu_leak", label: trf("Magyar szivárgás ({0})", "HU leaks ({0})", [stats.huLeaks]) },
            { id: "modified", label: trf("Módosított ({0})", "Modified ({0})", [stats.modified]) },
          ] as Array<{ id: StatusFilter; label: string }>
        ).map((chip) => (
          <button
            key={chip.id}
            type="button"
            className={`ls-status-chip ${statusFilter === chip.id ? "active" : ""}`}
            onClick={() => setStatusFilter(chip.id)}
          >
            {chip.label}
          </button>
        ))}
        <span className="muted-sm" style={{ marginLeft: "auto" }}>
          {trf("Találatok: {0}", "Showing: {0}", [filteredEntries.length])}
        </span>
      </div>

      {/* Virtualized Entries Viewport */}
      {catalogLoading ? (
        <div className="muted-sm" style={{ padding: 20, textAlign: "center" }}>
          {tr("Teljes alkalmazás-kifejezéskatalógus betöltése…", "Loading full application phrase catalog…")}
        </div>
      ) : filteredEntries.length === 0 ? (
        <div className="muted-sm" style={{ padding: 24, textAlign: "center" }}>
          {tr("Nincs a szűrésnek megfelelő kifejezés.", "No matching entries for current filters.")}
        </div>
      ) : (
        <div ref={scrollParentRef} className="ls-virtual-viewport" data-testid="ls-virtual-list">
          <div
            style={{
              height: `${rowVirtualizer.getTotalSize()}px`,
              width: "100%",
              position: "relative",
            }}
          >
            {rowVirtualizer.getVirtualItems().map((vRow) => {
              const entry = filteredEntries[vRow.index];
              const curVal = dictDraft[entry.id] ?? "";
              const baseVal = baselineDraft[entry.id] ?? "";
              const isDirty = curVal.trim() !== baseVal.trim();
              const check = validateStudioValue(entry, curVal, editingCode);
              const refText = refLookup?.core[entry.id] || refLookup?.extra?.[entry.id] || "";

              return (
                <div
                  key={entry.id}
                  data-index={vRow.index}
                  ref={rowVirtualizer.measureElement}
                  className="ls-row-wrap"
                  style={{
                    position: "absolute",
                    top: 0,
                    left: 0,
                    width: "100%",
                    transform: `translateY(${vRow.start}px)`,
                  }}
                >
                  <div className={`ls-row-card ${check.status !== "ok" ? `is-${check.status}` : ""}`}>
                    <div className="ls-row-meta">
                      <span className={`pill-badge ${entry.kind === "core" ? "ok" : ""}`}>
                        {entry.group}
                      </span>
                      <code className="ls-row-key" title={entry.id}>
                        {entry.id}
                      </code>
                      <div style={{ marginLeft: "auto", display: "flex", gap: 4, flexWrap: "wrap", alignItems: "center" }}>
                        {isDirty && (
                          <span className="pill-badge ok">{tr("Módosított", "Modified")}</span>
                        )}
                        {check.status === "missing" && (
                          <span className="pill-badge">{tr("Hiányzó", "Missing")}</span>
                        )}
                        {check.status === "placeholder_error" && (
                          <span className="pill-badge warn">
                            <AlertTriangle size={11} /> {tr("Helyőrző!", "Placeholder!")}
                          </span>
                        )}
                        {check.status === "hu_leak" && (
                          <span className="pill-badge warn">
                            <AlertTriangle size={11} /> {tr("Magyar szöveg", "HU leak")}
                          </span>
                        )}
                      </div>
                    </div>

                    <div className="ls-row-refs">
                      <div>
                        <strong>{"HU:"}</strong> <span>{entry.hu}</span>
                      </div>
                      {entry.en !== entry.id && (
                        <div>
                          <strong>{"EN:"}</strong> <span>{entry.en}</span>
                        </div>
                      )}
                      {refText && (
                        <div>
                          <strong>{`${refLang.toUpperCase()}:`}</strong> <span>{refText}</span>
                        </div>
                      )}
                    </div>

                    <div className="ls-row-input-wrap">
                      {entry.en.length > 70 || curVal.length > 70 ? (
                        <textarea
                          className="path-input ls-row-input"
                          rows={2}
                          dir={isRtlLocale(editingCode) ? "rtl" : "ltr"}
                          readOnly={!isEditable}
                          value={curVal}
                          placeholder={entry.en}
                          onChange={(e) =>
                            setDictDraft((prev) => ({ ...prev, [entry.id]: e.target.value }))
                          }
                        />
                      ) : (
                        <input
                          className="path-input ls-row-input"
                          dir={isRtlLocale(editingCode) ? "rtl" : "ltr"}
                          readOnly={!isEditable}
                          value={curVal}
                          placeholder={entry.en}
                          onChange={(e) =>
                            setDictDraft((prev) => ({ ...prev, [entry.id]: e.target.value }))
                          }
                        />
                      )}

                      {isEditable && (
                        <div className="ls-row-actions">
                          <button
                            type="button"
                            className="btn-inline"
                            onClick={() =>
                              setDictDraft((prev) => ({ ...prev, [entry.id]: entry.en }))
                            }
                            title={tr("Angol forrás másolása", "Copy English source")}
                          >
                            {"EN"}
                          </button>
                          <button
                            type="button"
                            className="btn-inline"
                            onClick={() =>
                              setDictDraft((prev) => ({ ...prev, [entry.id]: entry.hu }))
                            }
                            title={tr("Magyar forrás másolása", "Copy Hungarian source")}
                          >
                            {"HU"}
                          </button>
                          {isDirty && (
                            <button
                              type="button"
                              className="btn-inline"
                              onClick={() =>
                                setDictDraft((prev) => ({ ...prev, [entry.id]: baseVal }))
                              }
                              title={tr("Sor visszaállítása", "Revert row")}
                            >
                              <RotateCcw size={12} />
                            </button>
                          )}
                        </div>
                      )}
                    </div>

                    {entry.placeholders.length > 0 && (
                      <div className="ls-ph-row">
                        <span className="muted-sm">{tr("Helyőrzők:", "Placeholders:")}</span>
                        {entry.placeholders.map((ph) => {
                          const token = `{${ph}}`;
                          const present = curVal.includes(token);
                          return (
                            <button
                              key={ph}
                              type="button"
                              disabled={!isEditable}
                              className={`ls-ph-chip ${present ? "ok" : "missing"}`}
                              onClick={() => {
                                if (!isEditable || present) return;
                                const sep = curVal && !curVal.endsWith(" ") ? " " : "";
                                setDictDraft((prev) => ({
                                  ...prev,
                                  [entry.id]: `${curVal}${sep}${token}`,
                                }));
                              }}
                              title={
                                present
                                  ? tr("Helyőrző szerepel a fordításban", "Placeholder present")
                                  : tr("Kattints a beszúráshoz", "Click to append placeholder")
                              }
                            >
                              {token}
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
};
