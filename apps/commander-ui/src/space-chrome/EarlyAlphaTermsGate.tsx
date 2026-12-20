import React, { useState } from "react";
import {
  CheckCircle2,
  ExternalLink,
  HardDrive,
  Printer,
  ShieldAlert,
  ShieldCheck,
} from "lucide-react";
import { LanguageSwitcher } from "../components/LanguageSwitcher";
import { SkillPassLogo } from "../components/SkillPassLogo";
import { useI18n } from "../i18n/I18nContext";

export const CURRENT_ALPHA_TERMS_VERSION = "2026.05-alpha";
export const TERMS_LOCAL_STORAGE_KEY = "skillpass-alpha-terms-acceptance-v1";

interface EarlyAlphaTermsGateProps {
  lang: string;
  onAccept: (opts?: { startOffline?: boolean }) => Promise<void> | void;
  onOpenExternalUrl: (url: string) => void;
  onQuit?: () => void;
}

export const EarlyAlphaTermsGate: React.FC<EarlyAlphaTermsGateProps> = ({
  lang,
  onAccept,
  onOpenExternalUrl,
  onQuit,
}) => {
  const { setLang, tr, trf } = useI18n();
  const [checked, setChecked] = useState(false);
  const [startOffline, setStartOffline] = useState(false);
  const [busy, setBusy] = useState(false);

  const handleContinue = async () => {
    if (!checked || busy) return;
    setBusy(true);
    try {
      await onAccept({ startOffline });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="sp-terms-backdrop" role="dialog" aria-modal="true" aria-labelledby="sp-terms-title">
      <div className="sp-terms-card">
        <div className="sp-terms-spectrum" aria-hidden="true" />
        <div className="sp-terms-top-bar">
          <div className="sp-terms-lang-pills" role="group" aria-label={tr("Gyors nyelvváltás", "Quick language")}>
            <button
              type="button"
              className={`sp-terms-lang-btn ${tr("active", "")}`}
              onClick={() => setLang("hu")}
            >
              Magyar (HU)
            </button>
            <button
              type="button"
              className={`sp-terms-lang-btn ${lang === "en" ? "active" : ""}`}
              onClick={() => setLang("en")}
            >
              English (EN)
            </button>
          </div>
          <LanguageSwitcher variant="popover" compact />
        </div>
        <div className="sp-terms-head">
          <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
            <SkillPassLogo size={28} />
            <div>
              <h2 id="sp-terms-title" style={{ margin: 0, fontSize: 17 }}>
                {tr("SkillPass Space — Early Alpha ÁSZF", "SkillPass Space — Early Alpha Terms of Use")}
              </h2>
              <div className="muted-sm">
                {tr("Verzió", "Version")}: <code>{CURRENT_ALPHA_TERMS_VERSION}</code>
              </div>
            </div>
          </div>
          <span className="sp-terms-badge">
            <ShieldAlert size={12} /> EARLY ALPHA
          </span>
        </div>

        <div className="sp-terms-body">
          <div className="sp-terms-point">
            <HardDrive size={16} className="sp-terms-point-ico ok" />
            <div>
              <strong>
                {tr("1. Helyi adataid a gépeden maradnak", "1. Local files remain private on your device")}
              </strong>
              <p>
                {tr("A fájlkezelő és a másolás (BLAKE3 ellenőrzéssel) lokálisan működik; felhőbe kizárólag a te külön beállításoddal és engedélyeddel kerül bármi.", "File browsing and BLAKE3 verified transfers run locally; nothing is synced to the cloud unless you explicitly enable it.")}
              </p>
            </div>
          </div>

          <div className="sp-terms-point">
            <ShieldAlert size={16} className="sp-terms-point-ico warn" />
            <div>
              <strong>
                {tr("2. Early Alpha — Saját felelősségre használható", "2. Early Alpha — Use strictly at your own risk")}
              </strong>
              <p>
                {tr("Ez egy korai, aktív fejlesztés alatt álló verzió. Előfordulhatnak hibák vagy változások — kritikus adataidról mindig tarts független biztonsági mentést.", "This is early-stage software under active development. Bugs or breaking changes may occur — always keep independent backups.")}
              </p>
            </div>
          </div>

          <div className="sp-terms-point">
            <ShieldCheck size={16} className="sp-terms-point-ico brand" />
            <div>
              <strong>
                {tr("3. Általános Szerződési Feltételek (ÁSZF)", "3. Terms of Use (ÁSZF)")}
              </strong>
              <p>
                {tr("A használattal elfogadod a SkillPass Space felhasználási szabályzatát és megismered az Adatvédelmi tájékoztatót. ", "By continuing, you accept the SkillPass Space Terms of Use and acknowledge the Privacy Policy. ")}
                <button
                  type="button"
                  className="sp-link-inline"
                  onClick={() => onOpenExternalUrl("https://skillpass.space/aszf")}
                >
                  {tr("ÁSZF", "Terms")}{" "}
                  <ExternalLink size={11} />
                </button>
                {" · "}
                <button
                  type="button"
                  className="sp-link-inline"
                  onClick={() => onOpenExternalUrl("https://skillpass.space/adatvedelem")}
                >
                  {tr("Adatvédelmi tájékoztató", "Privacy Policy")}{" "}
                  <ExternalLink size={11} />
                </button>
                {" · "}
                <button
                  type="button"
                  className="sp-link-inline"
                  onClick={() => onOpenExternalUrl("https://superskiller.com/privacy")}
                >
                  {tr("SuperSkiller Privacy", "SuperSkiller Privacy")}{" "}
                  <ExternalLink size={11} />
                </button>
              </p>
            </div>
          </div>

          <div className="sp-terms-privacy-note">
            <CheckCircle2 size={13} />
            <span>
              {tr(
                "Online módban (ha az Offline mód nincs bepipálva) a kliens az EU adatközpontban (Iron Mountain AMS-1, Haarlem, Hollandia) futó Cosmos végpontokhoz csatlakozik (üzemeltető: SSD Nodes / Strasmore, Inc., al-adatfeldolgozó: Hivelocity, LLC — GDPR DPA + EU SCC + kötelező kliensoldali SPZK1 titkosítás).",
                "In online mode (unless Offline mode is checked), the client connects to EU-datacenter Cosmos endpoints (Iron Mountain AMS-1, Haarlem, Netherlands; SSD Nodes / Strasmore, Inc., subprocessor Hivelocity, LLC — GDPR DPA + EU SCCs + mandatory client-side SPZK1 encryption)."
              )}
            </span>
          </div>

          <label className="sp-terms-check">
            <input
              type="checkbox"
              data-testid="terms-offline-checkbox"
              checked={startOffline}
              onChange={(e) => setStartOffline(e.target.checked)}
            />
            <span>
              {tr(
                "Indítás 100% Teljes Offline / Air-Gapped módban (0 internetes forgalom — csak helyi gép, LAN és saját VPN)",
                "Start in 100% Offline / Air-Gapped mode (zero internet traffic — local machine, LAN and own VPN only)"
              )}
            </span>
          </label>

          <label className="sp-terms-check">
            <input
              type="checkbox"
              data-testid="terms-accept-checkbox"
              checked={checked}
              onChange={(e) => setChecked(e.target.checked)}
            />
            <span>
              {trf("Megértettem, hogy ez egy Early Alpha rendszer, saját felelősségre használom, és elfogadom az ÁSZF-et ({0}).", "I understand this is Early Alpha software, use it at my own risk, and accept the Terms ({0}).", [CURRENT_ALPHA_TERMS_VERSION])}
            </span>
          </label>
        </div>

        <div className="sp-terms-foot">
          <div style={{ display: "flex", gap: 8 }}>
            <button
              type="button"
              className="btn-sm"
              onClick={() => window.print()}
              title={tr("Összefoglaló nyomtatása / PDF", "Print summary")}
            >
              <Printer size={13} />
            </button>
            {onQuit && (
              <button type="button" className="btn-sm" onClick={onQuit}>
                {tr("Kilépés", "Quit")}
              </button>
            )}
          </div>
          <button
            type="button"
            className="btn-primary"
            disabled={!checked || busy}
            onClick={() => void handleContinue()}
          >
            <ShieldCheck size={15} />
            <span>
              {busy
                ? tr("Mentés…", "Saving…")
                : tr("Elfogadom és belépek", "Accept & Continue")}
            </span>
          </button>
        </div>
      </div>
    </div>
  );
};
