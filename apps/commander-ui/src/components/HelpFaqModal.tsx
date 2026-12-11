import React, { useMemo, useState } from "react";
import { HelpCircle, Keyboard, LifeBuoy, MessageSquarePlus, X } from "lucide-react";
import { openExternalBrowserUrl } from "../api/client";
import { useI18n } from "../i18n/I18nContext";
import { fmtShortcut } from "../utils/platform";

interface HelpFaqModalProps {
  authAuthenticated?: boolean;
  onOpenSupport: () => void;
  onClose: () => void;
}

const SHORTCUTS = [
  { key: "F2", hu: "Fájl / mappa gyors átnevezése", en: "Rename selected file / folder" },
  { key: "F3", hu: "Fájl megtekintése (MD, PDF, kép, videó, kód)", en: "View file (MD, PDF, image, video, code)" },
  { key: "F4", hu: "DocPass Pro szerkesztő / IDE megnyitása", en: "Open DocPass Pro editor / IDE" },
  { key: "F5", hu: "Másolás az átellenes panelbe (átnevezéssel is)", en: "Copy to opposite pane (with optional rename)" },
  { key: "F6", hu: "Áthelyezés az átellenes panelbe (átnevezéssel is)", en: "Move to opposite pane (with optional rename)" },
  { key: "F7", hu: "Új mappa létrehozása az aktív panelben", en: "Create new folder in active pane" },
  { key: "F8", hu: "Kijelölt fájlok / mappák törlése", en: "Delete selected files / folders" },
  { key: "Alt+F5", hu: "Becsomagolás ZIP archívumba", en: "Pack selection into ZIP archive" },
  { key: "Alt+F9", hu: "ZIP / TAR.GZ archívum kicsomagolása", en: "Unpack ZIP / TAR.GZ archive" },
  { key: "Ctrl+S", hu: "Fájl mentése a szerkesztőben", en: "Save active document in editor" },
  { key: "Ctrl+F", hu: "Keresés a megnyitott dokumentumban", en: "Find inside open document" },
  { key: "Ctrl+D", hu: "Kedvenc mappák (Hotlist) megnyitása", en: "Open folder Hotlist" },
  { key: "Ctrl+M", hu: "Két mappa összehasonlítása & szinkron", en: "Compare & sync two folders" },
  { key: "Ctrl+Shift+D", hu: "DrivePass meghajtókezelő & leltár", en: "Open DrivePass drive manager" },
  { key: "Ctrl+R", hu: "Aktív panel frissítése", en: "Refresh active pane" },
  { key: "Tab", hu: "Váltás a bal és jobb panel között", en: "Switch between left and right pane" },
  { key: "Space", hu: "Fájl / mappa kijelölése és lépés lefelé", en: "Select / toggle item and advance cursor" },
  { key: "Enter", hu: "Belépés mappába/archívumba vagy megnyitás", en: "Open directory / archive or preview file" },
  { key: "Backspace", hu: "Visszalépés a szülő mappába", en: "Go to parent directory" },
  { key: "Esc", hu: "Aktív párbeszédablak / néző bezárása", en: "Close active modal or viewer" },
];

const FAQ_ITEMS = [
  {
    qHu: "Mi az az „Utólagos BLAKE3 visszaolvasásos ellenőrzés” és miért lassabb vele a másolás?",
    aHu: "Normál (gyors) másoláskor a FilePass egy lépésben számolja a BLAKE3 ellenőrzőösszeget olvasás közben. Ha bekapcsolod a visszaolvasásos ellenőrzést, írás után újra beolvassa a célfájlt a teljes lemezfelületről — ez dupla I/O időbe telik, ezért csak külső USB/hálózati adathordozónál érdemes bekapcsolni.",
    qEn: "What is Post-Copy BLAKE3 Read-Back Verification?",
    aEn: "During normal fast copy, FilePass computes BLAKE3 hashes on-the-fly while reading. Enabling read-back re-reads the entire written file from the destination volume afterwards to verify byte-level storage integrity (2x disk I/O; recommended mainly for external USB drives).",
  },
  {
    qHu: "Hogyan tudok frissíteni vagy egy korábbi verzióra visszaállni (Rollback)?",
    aHu: "Nyisd meg a Beállítások → Frissítések fület. Minden kiadás szekvenciális verziószámmal (pl. v2.0.0-alpha.1, v2.0.0-alpha.2) marad elérhető. Az újabb kiadásnál kattints a „Frissítés letöltése”, egy korábbinál pedig a „Visszaállás erre a verzióra” gombra — a helyi beállításaid és adataid megmaradnak.",
    qEn: "How do I update or roll back to an earlier release?",
    aEn: "Open Settings → Updates. Every release remains available sequentially (v2.0.0-alpha.1, v2.0.0-alpha.2, ...). Click 'Download Update' for newer releases or 'Roll back to this version' for any previous version — your local settings and files remain intact.",
  },
  {
    qHu: "Hogyan tudok becsomagolni vagy kicsomagolni egy ZIP fájlt?",
    aHu: "Jelöld ki a fájlokat (vagy állj rá a kurzorral), majd nyomd meg az Alt+F5 gombot (vagy kattints lent a Becsomagol gombra) ZIP létrehozásához. Kicsomagoláshoz válassz ki egy .zip / .tar.gz / .tgz fájlt és nyomd meg az Alt+F9 (Kicsomagol) gombot!",
    qEn: "How do I pack or extract a ZIP archive?",
    aEn: "Select files/folders and press Alt+F5 (or click Pack ZIP) to compress into the opposite pane. Select any .zip / .tar.gz / .tgz file and press Alt+F9 (or click Unpack) to extract safely.",
  },
  {
    qHu: "Hogyan működik a Mappa-összehasonlítás, a szünetmentes másolás és a DrivePass?",
    aHu: "Két mappa kijelölése után a „Mappa összehasonlítás” (Ctrl/Cmd+M) megmutatja a különbségeket, és egy- vagy kétirányú szinkronizálást is indíthatsz. A SafeCopy félbehagyott nagy másolásnál megjegyzi a 4 MiB ellenőrzőpontokat és később folytatható. A DrivePass nyilvántartja a csatlakoztatott külső/belső meghajtók hardveres azonosítóját, méretét és változásait.",
    qEn: "How do Folder Compare, Resumable SafeCopy and DrivePass work?",
    aEn: "Folder Compare highlights missing or modified files between panes and supports 1-way or 2-way sync. SafeCopy persists 4 MiB checkpoints in SQLite so interrupted copies resume reliably. DrivePass inventories internal and external drives with hardware IDs, size breakdowns, and change history.",
  },
  {
    qHu: "Hol találom a rejtett fájlokat (.git, .env, .DS_Store)?",
    aHu: "Nyisd meg a Beállítások → Általános fület, és kapcsold be a „Rejtett fájlok (.dotfiles) megjelenítése” kapcsolót. Munkaterületenként automatikusan elmentődik.",
    qEn: "How do I toggle hidden dotfiles (.git, .env)?",
    aEn: "Open Settings → General and toggle 'Show hidden files (.dotfiles)'. The setting persists automatically per workspace.",
  },
  {
    qHu: "Mire jók a Munkaterületek (Workspaces), a Store és a SkillPass.ID fiókszinkron?",
    aHu: "Minden feladathoz külön munkaterületet hozhatsz létre (saját nyitott mappákkal, témával, nyelvvel és Store appokkal). SkillPass.ID bejelentkezéssel egy gépen több profilt is kezelhetsz, és opcionálisan szinkronizálhatod a konfigurációt több eszközöd között.",
    qEn: "How do Workspaces, the Store and SkillPass.ID sync work?",
    aEn: "Each workspace saves its own left/right folders, theme, language, and pinned Store widgets. Signing in with SkillPass.ID supports multiple profiles per machine and optional cloud config synchronization across your devices.",
  },
  {
    qHu: "Van központi szerver, ami tárolja a fájljaimat?",
    aHu: "Alapértelmezés szerint nem: a FilePass a saját gépeden futó helyi daemonnal kommunikál 127.0.0.1-en (egyszeri munkamenet-tokennel). A P2P Sync végponttól végpontig titkosított, és felhős leltármentést csak külön engedélyeddel végez.",
    qEn: "Is any central server storing my files?",
    aEn: "No by default. FilePass communicates with its local daemon on 127.0.0.1 using a per-session token. P2P Sync is end-to-end encrypted, and cloud inventory sync runs only if explicitly opted in.",
  },
];

export const HelpFaqModal: React.FC<HelpFaqModalProps> = ({
  authAuthenticated = false,
  onOpenSupport,
  onClose,
}) => {
  const { lang, t } = useI18n();
  const isHu = lang === "hu";
  const locale = isHu ? "hu" : "en";
  const [activeTab, setActiveTab] = useState<"faq" | "shortcuts">("faq");
  const [query, setQuery] = useState("");

  const q = query.trim().toLowerCase();

  const filteredFaq = useMemo(() => {
    if (!q) return FAQ_ITEMS;
    return FAQ_ITEMS.filter((it) => {
      const title = (isHu ? it.qHu : it.qEn).toLowerCase();
      const body = (isHu ? it.aHu : it.aEn).toLowerCase();
      return title.includes(q) || body.includes(q);
    });
  }, [isHu, q]);

  const filteredShortcuts = useMemo(() => {
    if (!q) return SHORTCUTS;
    return SHORTCUTS.filter((s) => {
      const label = fmtShortcut(s.key).toLowerCase();
      const desc = (isHu ? s.hu : s.en).toLowerCase();
      return s.key.toLowerCase().includes(q) || label.includes(q) || desc.includes(q);
    });
  }, [isHu, q]);

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal-box modal-wide help-modal"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-head">
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <HelpCircle size={18} />
            <h3>{t("help.title")}</h3>
          </div>
          <button className="icon-btn" onClick={onClose} aria-label={t("about.close")}>
            <X size={16} />
          </button>
        </div>

        <div className="settings-tabs" style={{ marginBottom: 10 }}>
          <button
            className={`btn-sm ${activeTab === "faq" ? "primary" : ""}`}
            onClick={() => setActiveTab("faq")}
          >
            <HelpCircle size={13} />{" "}
            {isHu ? `Gyakori kérdések (${filteredFaq.length})` : `FAQ (${filteredFaq.length})`}
          </button>
          <button
            className={`btn-sm ${activeTab === "shortcuts" ? "primary" : ""}`}
            onClick={() => setActiveTab("shortcuts")}
          >
            <Keyboard size={13} />{" "}
            {isHu
              ? `Gyorsbillentyűk (${filteredShortcuts.length})`
              : `Keyboard Shortcuts (${filteredShortcuts.length})`}
          </button>
        </div>

        <div style={{ marginBottom: 10, flexShrink: 0 }}>
          <input
            type="search"
            className="filter-input"
            style={{ width: "100%" }}
            placeholder={t("help.search_ph")}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>

        <div className="settings-body">
          {activeTab === "faq" ? (
            <div className="faq-list">
              {filteredFaq.length === 0 ? (
                <div className="faq-card">
                  <strong>{isHu ? "Nincs találat a keresésre" : "No matching FAQ entries"}</strong>
                  <p>
                    {isHu
                      ? "Próbálj más kulcsszót, vagy válts a Gyorsbillentyűk fülre."
                      : "Try another keyword or switch to the Keyboard Shortcuts tab."}
                  </p>
                </div>
              ) : (
                filteredFaq.map((it, idx) => (
                  <div key={idx} className="faq-card">
                    <strong>{isHu ? it.qHu : it.qEn}</strong>
                    <p>{isHu ? it.aHu : it.aEn}</p>
                  </div>
                ))
              )}
            </div>
          ) : (
            <div className="shortcut-grid-2col">
              {filteredShortcuts.map((s) => (
                <div key={s.key} className="shortcut-row">
                  <kbd>{fmtShortcut(s.key)}</kbd>
                  <span>{isHu ? s.hu : s.en}</span>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="modal-footer">
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
            <button className="btn-sm" onClick={onOpenSupport}>
              <LifeBuoy size={13} /> {t("help.need_more")}
            </button>
            <button
              className="btn-sm"
              onClick={() =>
                openExternalBrowserUrl(
                  authAuthenticated
                    ? `https://skillpass.id/${locale}/account/tickets/add`
                    : "https://github.com/superskiller/skillpass-space/issues/new"
                )
              }
            >
              <MessageSquarePlus size={13} />{" "}
              {authAuthenticated
                ? isHu
                  ? "Hibajegy (SkillPass.ID)"
                  : "Open Ticket (SkillPass.ID)"
                : isHu
                  ? "Visszajelzés (GitHub)"
                  : "Feedback (GitHub)"}
            </button>
          </div>
          <button className="btn-sm primary" onClick={onClose}>
            {t("about.close")}
          </button>
        </div>
      </div>
    </div>
  );
};
