import React, { useCallback, useEffect, useState } from "react";
import { CheckCircle2, Lock, ShieldAlert, Trash2 } from "lucide-react";
import { api } from "../api/client";
import { useI18n } from "../i18n/I18nContext";

interface VoiceConsentRow {
  voice_consent_id: string;
  subject_full_name: string;
  subject_email: string;
  allow_personal_internal: boolean;
  allow_commercial_public: boolean;
  allow_team_sharing: boolean;
  local_only: boolean;
  status: string;
  created_at_ms: number;
  revoked_at_ms?: number | null;
}

export const SignPassVoiceConsentCard: React.FC = () => {
  const { tr, trf } = useI18n();
  const [consents, setConsents] = useState<VoiceConsentRow[]>([]);
  const [subjectName, setSubjectName] = useState("");
  const [subjectEmail, setSubjectEmail] = useState("");
  const [controllerName, setControllerName] = useState("");
  const [commercialScope, setCommercialScope] = useState("");
  const [validUntil, setValidUntil] = useState("");
  // Strictly unchecked by default (GDPR Art. 9(2)(a))
  const [allowPersonal, setAllowPersonal] = useState(false);
  const [allowCommercial, setAllowCommercial] = useState(false);
  const [allowTeam, setAllowTeam] = useState(false);
  const [signedConfirm, setSignedConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await api.aiVoiceConsentList();
      setConsents(res.consents ?? []);
    } catch {
      // ignore if offline
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const handleCreate = async () => {
    setBusy(true);
    setErr(null);
    setMsg(null);
    try {
      const res = await api.aiVoiceConsentCreate({
        subject_full_name: subjectName.trim(),
        subject_email: subjectEmail.trim(),
        controller_name: controllerName.trim(),
        allow_personal_internal: allowPersonal,
        allow_commercial_public: allowCommercial,
        commercial_scope_channels_and_territory: commercialScope.trim(),
        valid_until_date: validUntil.trim(),
        allow_team_sharing: allowTeam,
        signed_by_subject: signedConfirm,
      });
      setMsg(
        trf(
          "SignPass biometrikus hozzájárulás létrehozva: {0} (local-only)",
          "SignPass biometric consent created: {0} (local-only)",
          [res.consent.voice_consent_id]
        )
      );
      setAllowPersonal(false);
      setAllowCommercial(false);
      setAllowTeam(false);
      setSignedConfirm(false);
      await load();
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const handleRevoke = async (id: string) => {
    setBusy(true);
    setErr(null);
    setMsg(null);
    try {
      await api.aiVoiceConsentRevoke(id);
      setMsg(
        tr(
          "A hozzájárulás visszavonva. A voice_consent_id érvénytelenítve, a biometrikus minták és kapcsolódó indexek (CozoDB, Tantivy, Qdrant, cache) 1 tranzakcióban törölve.",
          "Consent withdrawn. voice_consent_id invalidated; biometric samples and linked indexes (CozoDB, Tantivy, Qdrant, cache) deleted in a single transaction."
        )
      );
      await load();
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="sp-surface-card" style={{ marginTop: 12 }} data-gdpr-art9="voice-consent">
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
        <h3 style={{ margin: 0 }}>
          {tr(
            "Biometrikus hozzájárulás — Hangklón & Arc-Avatar (GDPR 9. cikk)",
            "Biometric Consent — Voice Clone & Face Avatar (GDPR Art. 9)"
          )}
        </h3>
        <span className="pill-badge ok" style={{ fontSize: 11 }}>
          <Lock size={11} /> {tr("Nyers minta: local-only", "Raw samples: local-only")}
        </span>
      </div>
      <p className="muted-sm" style={{ marginTop: 6 }}>
        {tr(
          "Hangklón vagy arc-avatar létrehozásához érvényes, SignPass-szal aláírt biometrikus hozzájárulás (voice_consent_id) kötelező (GDPR 9. cikk). A nyers mintád alapból a saját eszközödön marad (local-only).",
          "A valid SignPass-signed biometric consent (voice_consent_id) is required for voice cloning or face avatars (GDPR Art. 9). Raw samples stay local-only on your device by default."
        )}
      </p>

      <div className="signpass-form-stack" style={{ marginTop: 8 }}>
        <div className="signpass-inline-row">
          <input
            type="text"
            className="text-input"
            value={subjectName}
            onChange={(e) => setSubjectName(e.target.value)}
            placeholder={tr("Érintett teljes neve*", "Data subject full name*")}
          />
          <input
            type="email"
            className="text-input"
            value={subjectEmail}
            onChange={(e) => setSubjectEmail(e.target.value)}
            placeholder={tr("Érintett e-mail címe*", "Data subject email*")}
          />
          <input
            type="text"
            className="text-input"
            value={controllerName}
            onChange={(e) => setControllerName(e.target.value)}
            placeholder={tr("Adatkezelő neve / cég", "Data controller / company")}
          />
        </div>

        <label className="signpass-check-row">
          <input type="checkbox" checked={allowPersonal} onChange={(e) => setAllowPersonal(e.target.checked)} />
          <span>{tr("Személyes / belső munkahelyi használat", "Personal / internal work use")}</span>
        </label>
        <label className="signpass-check-row">
          <input type="checkbox" checked={allowCommercial} onChange={(e) => setAllowCommercial(e.target.checked)} />
          <span>
            {tr(
              "Kereskedelmi és nyilvános felhasználás (AudioSeal / C2PA kötelező, EU AI Act 50. cikk)",
              "Commercial & public use (mandatory AudioSeal / C2PA, EU AI Act Art. 50)"
            )}
          </span>
        </label>
        {allowCommercial && (
          <div className="signpass-inline-row">
            <input
              type="text"
              className="text-input"
              value={commercialScope}
              onChange={(e) => setCommercialScope(e.target.value)}
              placeholder={tr("Engedélyezett csatornák / terület", "Authorized channels / territory")}
            />
            <input
              type="text"
              className="text-input"
              value={validUntil}
              onChange={(e) => setValidUntil(e.target.value)}
              placeholder={tr("Érvényesség (pl. 2027-12-31)", "Valid until (e.g. 2027-12-31)")}
            />
          </div>
        )}
        <label className="signpass-check-row">
          <input type="checkbox" checked={allowTeam} onChange={(e) => setAllowTeam(e.target.checked)} />
          <span>
            {tr(
              "Csapat-megosztás / harmadik félnek való átadás (ha üres, szigorúan tiltott)",
              "Team sharing / third-party transfer (strictly prohibited unless checked)"
            )}
          </span>
        </label>
        <label className="signpass-check-row">
          <input type="checkbox" checked={signedConfirm} onChange={(e) => setSignedConfirm(e.target.checked)} />
          <span>
            <strong>
              {tr(
                "SignPass elektronikus aláírással megerősítem a kifejezett GDPR 9. cikk hozzájárulást (bármikor visszavonható).",
                "I confirm explicit GDPR Art. 9 consent with SignPass seal (withdrawable anytime)."
              )}
            </strong>
          </span>
        </label>

        <button
          type="button"
          className="btn-primary"
          disabled={busy || !signedConfirm || (!allowPersonal && !allowCommercial && !allowTeam)}
          onClick={() => void handleCreate()}
        >
          <ShieldAlert size={14} /> {tr("voice_consent_id aláírása és rögzítése", "Sign & issue voice_consent_id")}
        </button>

        {msg && (
          <div className="pill-badge ok" style={{ justifyContent: "flex-start" }}>
            <CheckCircle2 size={13} /> <span>{msg}</span>
          </div>
        )}
        {err && <div className="status-error">{err}</div>}
      </div>

      {consents.length > 0 && (
        <div className="signpass-list" style={{ marginTop: 12 }}>
          {consents.map((c) => (
            <div key={c.voice_consent_id} className="signpass-signer-row">
              <div style={{ flex: 1, minWidth: 0 }}>
                <strong>{c.subject_full_name}</strong> ({c.subject_email}) ·{" "}
                <code>{c.voice_consent_id}</code>{" "}
                <span className={`pill-badge ${c.status === "active" ? "ok" : "danger"}`}>
                  {c.status}
                </span>
              </div>
              {c.status === "active" && (
                <button
                  type="button"
                  className="btn-xs danger"
                  disabled={busy}
                  onClick={() => void handleRevoke(c.voice_consent_id)}
                >
                  <Trash2 size={12} /> {tr("Hozzájárulás visszavonása és törlés", "Withdraw Consent & Delete")}
                </button>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
