import React, { useState } from "react";
import { AlertTriangle, CheckCircle2, Info, Mic, ShieldAlert, Sparkles, X } from "lucide-react";
import { useI18n } from "../i18n/I18nContext";
import { bcp47ForLang, BUILTIN_LOCALES, isBuiltinLocale } from "../i18n/locales";
import { api } from "../api/client";

export interface AiProvenanceMetadata {
  ai_generated: boolean;
  standard: "EU-AI-Act-Art50";
  watermark: "AudioSeal" | "C2PA";
  model_id: string;
  commercial_ok: boolean;
  voice_consent_id: string | null;
  generated_at_utc: string;
}

export function buildAiProvenanceMetadata(opts: {
  watermark: "AudioSeal" | "C2PA";
  modelId: string;
  commercialOk?: boolean;
  voiceConsentId?: string | null;
}): AiProvenanceMetadata {
  return {
    ai_generated: true,
    standard: "EU-AI-Act-Art50",
    watermark: opts.watermark,
    model_id: opts.modelId,
    commercial_ok: Boolean(opts.commercialOk),
    voice_consent_id: opts.voiceConsentId ?? null,
    generated_at_utc: new Date().toISOString().replace(/\.\d{3}Z$/, "Z"),
  };
}

/**
 * EU AI Act Art. 50 mandatory opening spoken disclosure (<4s) when an AI voice assistant starts.
 */
export function speakAiVoiceGreeting(lang: string): string {
  const dict = isBuiltinLocale(lang) ? BUILTIN_LOCALES[lang] : BUILTIN_LOCALES.en;
  const text = dict["ai_act.art50.voice_greeting"] || BUILTIN_LOCALES.en["ai_act.art50.voice_greeting"];
  try {
    if (typeof window !== "undefined" && "speechSynthesis" in window) {
      const utter = new SpeechSynthesisUtterance(text);
      utter.lang = bcp47ForLang(lang);
      window.speechSynthesis.cancel();
      window.speechSynthesis.speak(utter);
    }
  } catch {
    // Non-fatal in headless / restricted WebViews
  }
  return text;
}

export const AiActArt50Badge: React.FC<{
  variant: "voice" | "chat" | "generated" | "synthetic_media";
  compact?: boolean;
}> = ({ variant, compact = false }) => {
  const { tr } = useI18n();
  const label =
    variant === "voice"
      ? tr("AI hangasszisztens", "AI Voice Assistant")
      : variant === "chat"
        ? tr("AI asszisztens", "AI Assistant")
        : variant === "generated"
          ? tr("AI által generált", "AI-Generated")
          : tr("AI-generált média · AudioSeal / C2PA jelölt", "AI-Generated Media · AudioSeal / C2PA Marked");
  const tooltip =
    variant === "voice"
      ? tr(
          "EU AI Act 50. cikk szerinti tájékoztatás: mesterséges intelligencia alapú hangrendszerrel kommunikálsz. A kimenetek pontosságát emberi ellenőrzéssel erősítsd meg.",
          "EU AI Act Art. 50 disclosure: You are interacting with an AI voice system. Verify critical outputs with human review."
        )
      : variant === "synthetic_media"
        ? tr(
            "Ez a tartalom mesterséges intelligenciával készült. Az EU AI Act 50. cikke alapján géppel olvasható eredet- és vízjel-metaadatot tartalmaz (hang esetén AudioSeal, kép/videó/PDF esetén C2PA). A jelölés eltávolítása vagy megtévesztő felhasználása tilos.",
            "This content was generated or manipulated using AI. Pursuant to EU AI Act Art. 50, it embeds machine-readable provenance metadata (AudioSeal for audio; C2PA for images, video, and PDFs). Stripping or misrepresenting provenance markers is prohibited."
          )
        : tr(
            "Mesterséges intelligencia alapú asszisztenssel beszélgetsz (EU AI Act 50. cikk). A válaszok hibát vagy pontatlanságot tartalmazhatnak — jogi, pénzügyi vagy üzleti döntés előtt emberi ellenőrzés szükséges.",
            "You are interacting with an AI assistant (EU AI Act Art. 50). Responses may contain inaccuracies — human review is required before legal, financial, or business decisions."
          );

  return (
    <span
      className="pill-badge"
      title={tooltip}
      data-ai-act-art50={variant}
      style={{
        display: "inline-flex",
        alignItems: "center",
        gap: 4,
        fontSize: compact ? 10 : 11,
        borderColor: "#6366f1",
        color: "#4338ca",
        background: "rgba(99, 102, 241, 0.08)",
      }}
    >
      {variant === "voice" ? <Mic size={11} /> : <Sparkles size={11} />}
      <span>{label}</span>
    </span>
  );
};

export const AiActArt50Banner: React.FC<{
  variant: "chat" | "signpass_summary" | "synthetic_media";
}> = ({ variant }) => {
  const { tr } = useI18n();
  const text =
    variant === "signpass_summary"
      ? tr(
          "AI összefoglaló (nem jogi tanácsadás): aláírás előtt mindig olvasd el a teljes eredeti dokumentumot! AI agent nem írhat alá helyetted.",
          "AI summary (not legal advice): always review the full original document before signing. AI agents cannot sign on your behalf."
        )
      : variant === "synthetic_media"
        ? tr(
            "Ez a tartalom mesterséges intelligenciával készült. Az EU AI Act 50. cikke alapján géppel olvasható eredet- és vízjel-metaadatot tartalmaz (hang esetén AudioSeal, kép/videó/PDF esetén C2PA). A jelölés eltávolítása vagy megtévesztő felhasználása tilos.",
            "This content was generated or manipulated using AI. Pursuant to EU AI Act Art. 50, it embeds machine-readable provenance metadata (AudioSeal for audio; C2PA for images, video, and PDFs). Stripping or misrepresenting provenance markers is prohibited."
          )
        : tr(
            "Mesterséges intelligencia alapú asszisztenssel beszélgetsz (EU AI Act 50. cikk). A válaszok hibát vagy pontatlanságot tartalmazhatnak — jogi, pénzügyi vagy üzleti döntés előtt emberi ellenőrzés szükséges.",
            "You are interacting with an AI assistant (EU AI Act Art. 50). Responses may contain inaccuracies — human review is required before legal, financial, or business decisions."
          );

  return (
    <div
      role="note"
      data-ai-act-banner={variant}
      style={{
        display: "flex",
        alignItems: "flex-start",
        gap: 8,
        padding: "8px 12px",
        borderRadius: 10,
        border: "1px solid rgba(99, 102, 241, 0.28)",
        background: "rgba(99, 102, 241, 0.06)",
        fontSize: 12,
        lineHeight: 1.45,
      }}
    >
      <Info size={14} style={{ flexShrink: 0, marginTop: 2, color: "#4f46e5" }} />
      <span>{text}</span>
    </div>
  );
};

export const AiActAnnexIiiHitlBar: React.FC<{
  agentName: string;
  approvalId?: string;
  decisionSummary?: string;
  onEscalated?: (reviewId: string, taskId: string | null) => void;
}> = ({ agentName, approvalId, decisionSummary, onEscalated }) => {
  const { tr } = useI18n();
  const [modalOpen, setModalOpen] = useState(false);
  const [comment, setComment] = useState("");
  const [busy, setBusy] = useState(false);
  const [doneMsg, setDoneMsg] = useState<string | null>(null);
  const [errMsg, setErrMsg] = useState<string | null>(null);

  const submitReview = async () => {
    setBusy(true);
    setErrMsg(null);
    try {
      const res = await api.aiAnnexIiiRequestReview({
        agent_name: agentName,
        approval_id: approvalId,
        decision_summary: decisionSummary,
        requester_comment: comment.trim(),
      });
      setDoneMsg(
        tr(
          "Emberi felülvizsgálat rögzítve (5 éves audit-napló + ProjectPass eszkaláció).",
          "Human review logged (5-year audit retention + ProjectPass escalation)."
        )
      );
      onEscalated?.(res.review_id, res.projectpass_task_id ?? null);
      setModalOpen(false);
      setComment("");
    } catch (e) {
      setErrMsg(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <div
        role="alert"
        data-ai-act="high_annex_iii"
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 10,
          flexWrap: "wrap",
          padding: "8px 12px",
          borderRadius: 10,
          border: "1px solid rgba(217, 119, 6, 0.45)",
          background: "rgba(245, 158, 11, 0.08)",
          fontSize: 12,
        }}
      >
        <div style={{ display: "flex", alignItems: "flex-start", gap: 8, flex: 1, minWidth: 200 }}>
          <ShieldAlert size={15} style={{ flexShrink: 0, marginTop: 2, color: "#b45309" }} />
          <span>
            {tr(
              "Magas kockázatú terület (AI Act Annex III / GDPR 22. cikk): Ez az ágens HR, pénzügyi vagy megfelelőségi javaslatot készít. Az eredmény kizárólag előkészítő jellegű — joghatással járó döntés előtt kötelező az emberi jóváhagyás. A jóváhagyási napló 5 évig megőrzésre kerül.",
              "High-risk domain (EU AI Act Annex III / GDPR Art. 22): This agent produces HR, financial, or compliance recommendations. Outputs are strictly advisory — mandatory human approval is required before any decision with legal or significant effect. Audit records are retained for 5 years."
            )}
          </span>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          {doneMsg && (
            <span className="pill-badge ok" style={{ fontSize: 11 }}>
              <CheckCircle2 size={11} /> {doneMsg}
            </span>
          )}
          <button
            type="button"
            className="btn-xs"
            style={{ borderColor: "#d97706", color: "#92400e", fontWeight: 600 }}
            onClick={() => setModalOpen(true)}
          >
            <AlertTriangle size={12} /> {tr("Felülvizsgálat kérése", "Request Human Review")}
          </button>
        </div>
      </div>

      {modalOpen && (
        <div className="modal-backdrop" role="dialog" aria-modal="true">
          <div className="modal-card" style={{ maxWidth: 480, width: "100%" }}>
            <div className="modal-header" style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <strong>{tr("Felülvizsgálat kérése", "Request Human Review")}</strong>
              <button type="button" className="btn-xs" onClick={() => setModalOpen(false)}>
                <X size={13} />
              </button>
            </div>
            <div style={{ padding: 14, display: "grid", gap: 10 }}>
              <p className="muted-sm" style={{ margin: 0 }}>
                {tr(
                  "A GDPR 22. cikk (3) bekezdése alapján jogod van emberi beavatkozást kérni, álláspontodat kifejteni és az automatizált javaslatot vitatni. A kérelem azonnal bekerül a ProjectPass „Emberi Döntésre Vár” oszlopába egy felelős munkatárshoz rendelve.",
                  "Under GDPR Art. 22(3), you have the right to request human intervention, express your point of view, and contest an automated recommendation. This request immediately escalates to the ProjectPass \"Awaiting Human Decision\" column."
                )}
              </p>
              <div className="task-modal-field">
                <label>{tr("Indoklás / Megjegyzés", "Reason / Comment")}</label>
                <textarea
                  rows={3}
                  value={comment}
                  onChange={(e) => setComment(e.target.value)}
                  placeholder={tr("Fejtsd ki álláspontodat az emberi döntéshozó számára…", "Explain your point of view for the human reviewer…")}
                />
              </div>
              {errMsg && <div className="status-error">{errMsg}</div>}
              <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
                <button type="button" className="btn-sm" onClick={() => setModalOpen(false)}>
                  {tr("Mégse", "Cancel")}
                </button>
                <button
                  type="button"
                  className="btn-sm primary"
                  disabled={busy}
                  onClick={() => void submitReview()}
                >
                  {busy ? tr("Küldés…", "Sending…") : tr("Eszkaláció a ProjectPass-ba", "Escalate to ProjectPass")}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </>
  );
};
