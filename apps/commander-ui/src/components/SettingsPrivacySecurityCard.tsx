import React, { useCallback, useEffect, useState } from "react";
import { AlertTriangle, CheckCircle2, Database, Lock, ShieldAlert, Trash2, Unlock, X } from "lucide-react";
import { api, openExternalBrowserUrl } from "../api/client";
import { useI18n } from "../i18n/I18nContext";

export const SettingsPrivacySecurityCard: React.FC<{
  authAuthenticated?: boolean;
  onAccountCleared?: () => void;
}> = ({ authAuthenticated = false, onAccountCleared }) => {
  const { tr } = useI18n();
  const [encrypted, setEncrypted] = useState(true);
  const [modeLabel, setModeLabel] = useState("encrypted");
  const [cipher, setCipher] = useState("SQLCipher AES-256-CBC + HMAC-SHA512");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  // Red risk-acceptance modal when disabling SQLCipher
  const [disableModalOpen, setDisableModalOpen] = useState(false);
  const [riskAccepted, setRiskAccepted] = useState(false);

  // Native Account Deletion modal (Apple 5.1.1(v) + Google Play Data Deletion)
  const [deleteModalOpen, setDeleteModalOpen] = useState(false);
  const [deleteConfirmChecked, setDeleteConfirmChecked] = useState(false);

  const loadStatus = useCallback(async () => {
    try {
      const st = await api.vaultDbEncryptionStatus();
      setEncrypted(Boolean(st.encrypted));
      setModeLabel(st.mode);
      if (st.cipher) setCipher(st.cipher);
    } catch {
      // Keep safe default state if offline
    }
  }, []);

  useEffect(() => {
    void loadStatus();
  }, [loadStatus]);

  const applyEncryptionMode = async (targetEncrypted: boolean, confirmedRisk: boolean) => {
    setBusy(true);
    setErr(null);
    setMsg(null);
    try {
      const res = await api.vaultSetDbEncryption(targetEncrypted, confirmedRisk);
      setEncrypted(res.encrypted);
      setModeLabel(res.mode);
      setMsg(
        res.encrypted
          ? tr(
              "SQLCipher (AES-256) adatbázis-titkosítás aktív — catalog.db titkosítva.",
              "SQLCipher (AES-256) database encryption enabled — catalog.db encrypted."
            )
          : tr(
              "Figyelem: nyílt SQLite mód (plaintext_user_opted_out) bekapcsolva és naplózva.",
              "Warning: plaintext SQLite mode (plaintext_user_opted_out) enabled and audit-logged."
            )
      );
      setDisableModalOpen(false);
      setRiskAccepted(false);
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const handleToggleClick = () => {
    if (busy) return;
    if (encrypted) {
      setRiskAccepted(false);
      setDisableModalOpen(true);
    } else {
      void applyEncryptionMode(true, false);
    }
  };

  const handleDeleteAccount = async () => {
    setBusy(true);
    setErr(null);
    try {
      const res = await api.authDeleteAccount();
      onAccountCleared?.();
      setDeleteModalOpen(false);
      setDeleteConfirmChecked(false);
      setMsg(
        tr(
          "A helyi SkillPass.ID munkamenet törölve. A fiók végleges törléséhez megnyílt a hivatalos törlési portál.",
          "Local SkillPass.ID session cleared. Opening the official deletion portal to finish deleting your account."
        )
      );
      if (res.portal_url) {
        await openExternalBrowserUrl(res.portal_url);
      }
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="faq-card" style={{ marginTop: 12 }} data-testid="privacy-database-card">
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <Database size={16} color={encrypted ? "#059669" : "#DC2626"} />
          <strong style={{ fontSize: 13.5 }}>
            {tr("Adatvédelem & Adatbázis (SQLCipher)", "Privacy & Database (SQLCipher)")}
          </strong>
        </div>
        <span className={`pill-badge ${encrypted ? "ok" : "danger"}`}>
          {encrypted ? <Lock size={11} /> : <Unlock size={11} />} {modeLabel}
        </span>
      </div>

      <p className="muted-sm" style={{ margin: "6px 0 10px" }}>
        {tr(
          "A helyi adatbázis (catalog.db) alapértelmezés szerint SQLCipher (AES-256) titkosítással védve tárolódik az eszközön. Haladó beállításként a felhasználó szabadon kikapcsolhatja a titkosítást (nyílt SQLite módra).",
          "The local database (catalog.db) is encrypted with SQLCipher (AES-256) by default. As an advanced setting, users may freely disable encryption to switch to plaintext SQLite."
        )}
      </p>

      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 10,
          flexWrap: "wrap",
          padding: "8px 10px",
          borderRadius: 8,
          border: `1px solid ${encrypted ? "var(--border)" : "#dc2626"}`,
          background: encrypted ? "var(--bg-elev)" : "rgba(220,38,38,0.06)",
        }}
      >
        <div>
          <strong style={{ fontSize: 12.5 }}>
            {tr("Helyi SQLite adatbázis titkosítása (SQLCipher — Ajánlott)", "Encrypt local SQLite database (SQLCipher — Recommended)")}
          </strong>
          <div className="muted-sm" style={{ fontSize: 11 }}>{cipher}</div>
        </div>
        <button
          type="button"
          className={`btn-sm ${encrypted ? "primary" : "danger"}`}
          disabled={busy}
          onClick={handleToggleClick}
          data-testid="sqlcipher-toggle-btn"
        >
          {encrypted ? tr("BE · Kikapcsolás", "ON · Disable") : tr("KI · Bekapcsolás", "OFF · Enable")}
        </button>
      </div>

      {msg && (
        <div className="pill-badge ok" style={{ marginTop: 8, justifyContent: "flex-start" }}>
          <CheckCircle2 size={13} /> <span>{msg}</span>
        </div>
      )}
      {err && <div className="status-error" style={{ marginTop: 8 }}>{err}</div>}

      <div
        style={{
          marginTop: 12,
          paddingTop: 10,
          borderTop: "1px solid var(--border)",
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 10,
          flexWrap: "wrap",
        }}
      >
        <div style={{ flex: 1, minWidth: 200 }}>
          <strong style={{ fontSize: 12.5, color: "#b91c1c" }}>
            {tr("Fiók és adatok törlése (Apple / Google Play)", "Delete Account & Data (Apple / Google Play)")}
          </strong>
          <div className="muted-sm" style={{ fontSize: 11 }}>
            {authAuthenticated
              ? tr(
                  "Azonnal törli a helyi SkillPass.ID munkamenetet és megnyitja a végleges fióktörlési oldalt.",
                  "Immediately clears your local SkillPass.ID session and opens the permanent deletion portal."
                )
              : tr(
                  "Megnyitja a hivatalos SkillPass.ID fióktörlési kérelmet (bejelentkezés nélkül is elérhető).",
                  "Opens the official SkillPass.ID account deletion portal."
                )}
          </div>
        </div>
        <button
          type="button"
          className="btn-sm danger"
          disabled={busy}
          data-testid="delete-account-btn"
          onClick={() => {
            setDeleteConfirmChecked(false);
            setDeleteModalOpen(true);
          }}
        >
          <Trash2 size={13} /> {tr("Fiók törlése", "Delete Account")}
        </button>
      </div>

      {disableModalOpen && (
        <div className="modal-backdrop" role="dialog" aria-modal="true" data-testid="sqlcipher-optout-modal">
          <div className="modal-card" style={{ maxWidth: 500, width: "100%", border: "2px solid #dc2626" }}>
            <div className="modal-header" style={{ display: "flex", justifyContent: "space-between", alignItems: "center", background: "rgba(220,38,38,0.08)" }}>
              <strong style={{ color: "#b91c1c", display: "flex", alignItems: "center", gap: 6 }}>
                <ShieldAlert size={16} /> {tr("Biztonsági figyelmeztetés — SQLCipher kikapcsolása", "Security Warning — Disabling SQLCipher")}
              </strong>
              <button type="button" className="btn-xs" onClick={() => setDisableModalOpen(false)}>
                <X size={13} />
              </button>
            </div>
            <div style={{ padding: 14, display: "grid", gap: 12 }}>
              <p style={{ margin: 0, fontSize: 13, lineHeight: 1.5, color: "#991b1b" }}>
                {tr(
                  "Figyelem: a helyi adatbázis titkosításának kikapcsolásával a ContactsPass CRM, SignPass naplók, TalkPass üzenetek és fájlkatalógus nyílt szövegű SQLite fájlként tárolódnak a lemezen. Saját felelősségre használható; ebben az üzemmódban az eszköz fizikai és lemezszintű védelme (BitLocker / FileVault / LUKS) kizárólag a te felelősséged.",
                  "Warning: disabling local database encryption stores ContactsPass CRM, SignPass logs, TalkPass messages, and the file catalog as plaintext SQLite on disk. Use at your own risk; in this mode, physical device security and full-disk encryption (BitLocker / FileVault / LUKS) are strictly your responsibility."
                )}
              </p>
              <label style={{ display: "flex", gap: 8, alignItems: "flex-start", fontSize: 12.5 }}>
                <input
                  type="checkbox"
                  checked={riskAccepted}
                  onChange={(e) => setRiskAccepted(e.target.checked)}
                />
                <span>
                  {tr(
                    "Megértettem és elfogadom a kockázatot (naplózott esemény: plaintext_user_opted_out).",
                    "I understand and accept the risk (audit-logged as plaintext_user_opted_out)."
                  )}
                </span>
              </label>
              <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
                <button type="button" className="btn-sm" onClick={() => setDisableModalOpen(false)}>
                  {tr("Mégse (Titkosított marad)", "Cancel (Keep Encrypted)")}
                </button>
                <button
                  type="button"
                  className="btn-sm danger"
                  disabled={!riskAccepted || busy}
                  onClick={() => void applyEncryptionMode(false, true)}
                >
                  <AlertTriangle size={13} /> {tr("Kikapcsolás saját felelősségre", "Disable at Own Risk")}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {deleteModalOpen && (
        <div className="modal-backdrop" role="dialog" aria-modal="true" data-testid="delete-account-modal">
          <div className="modal-card" style={{ maxWidth: 460, width: "100%", border: "2px solid #dc2626" }}>
            <div className="modal-header" style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <strong style={{ color: "#b91c1c" }}>
                {tr("SkillPass.ID fiók törlése", "Delete SkillPass.ID Account")}
              </strong>
              <button type="button" className="btn-xs" onClick={() => setDeleteModalOpen(false)}>
                <X size={13} />
              </button>
            </div>
            <div style={{ padding: 14, display: "grid", gap: 10 }}>
              <p className="muted-sm" style={{ margin: 0 }}>
                {tr(
                  "A gomb azonnal megszünteti a helyi SkillPass.ID munkamenetet és tokeneket ezen az eszközön, majd megnyitja a https://skillpass.id/account/delete portált a szerveroldali fiók- és adattörlés befejezéséhez.",
                  "This immediately clears your local SkillPass.ID session and tokens on this device, then opens https://skillpass.id/account/delete to complete server-side deletion."
                )}
              </p>
              <label style={{ display: "flex", gap: 8, alignItems: "flex-start", fontSize: 12.5 }}>
                <input
                  type="checkbox"
                  checked={deleteConfirmChecked}
                  onChange={(e) => setDeleteConfirmChecked(e.target.checked)}
                />
                <span>
                  {tr(
                    "Megerősítem, hogy törölni szeretném a fiókomat és kijelentkezem erről az eszközről.",
                    "I confirm I want to delete my account and sign out from this device."
                  )}
                </span>
              </label>
              <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
                <button type="button" className="btn-sm" onClick={() => setDeleteModalOpen(false)}>
                  {tr("Mégse", "Cancel")}
                </button>
                <button
                  type="button"
                  className="btn-sm danger"
                  disabled={!deleteConfirmChecked || busy}
                  onClick={() => void handleDeleteAccount()}
                >
                  <Trash2 size={13} /> {tr("Fióktörlés indítása", "Proceed to Delete Account")}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
