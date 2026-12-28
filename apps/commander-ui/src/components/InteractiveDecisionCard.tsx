import React, { useMemo, useState } from "react";
import {
  AlertTriangle,
  Bot,
  CheckCircle2,
  Clock,
  FileDiff,
  ShieldAlert,
  Send,
  UserCheck,
} from "lucide-react";
import { api } from "../api/client";
import { useI18n } from "../i18n/I18nContext";
import type { ProjectTaskEscalationDto } from "../types/api";
import { AdvancedDisclosure } from "./AdvancedDisclosure";

interface InteractiveDecisionCardProps {
  escalation: ProjectTaskEscalationDto;
  resolvedChannel?: "projectpass" | "talkpass" | "web" | "mobile" | "sentinel";
  compact?: boolean;
  onResolved?: (updated: ProjectTaskEscalationDto) => void;
  onError?: (msg: string) => void;
}

export function notifyEscalationsChanged(): void {
  try {
    window.dispatchEvent(new CustomEvent("skillpass:escalations-changed"));
  } catch {
    // ignore in non-browser contexts
  }
}

export function formatSlaRemaining(slaDueMs: number, nowMs: number): string {
  const diff = slaDueMs - nowMs;
  if (diff <= 0) return "SLA!";
  const totalMin = Math.floor(diff / 60_000);
  if (totalMin < 60) return `${Math.max(1, totalMin)}m`;
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  return `${h}h ${String(m).padStart(2, "0")}m`;
}

export const InteractiveDecisionCard: React.FC<InteractiveDecisionCardProps> = ({
  escalation,
  resolvedChannel = "projectpass",
  compact = false,
  onResolved,
  onError,
}) => {
  const { tr, trf } = useI18n();
  const [freeText, setFreeText] = useState("");
  const [busy, setBusy] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const [pendingConfirmText, setPendingConfirmText] = useState<string | null>(null);
  const [showReassign, setShowReassign] = useState(false);
  const [reassignTarget, setReassignTarget] = useState("");

  const isResolved = escalation.status === "resolved";
  const isHighRisk = escalation.category === "HIGH_RISK_ACTION_APPROVAL";
  const isCritical = escalation.severity === "critical" || isHighRisk;
  const accent = isResolved ? "#16a34a" : isCritical ? "#dc2626" : "#d97706";

  const slaLabel = useMemo(
    () => formatSlaRemaining(escalation.sla_due_at_ms, Date.now()),
    [escalation.sla_due_at_ms]
  );

  const categoryLabel = (cat: string) => {
    switch (cat) {
      case "REQUIREMENT_AMBIGUITY":
        return tr("Követelmény tisztázás", "Requirement ambiguity");
      case "UX_PRODUCT_CHOICE":
        return tr("UX / Termék döntés", "UX / Product choice");
      case "ARCHITECTURE_OR_DEPENDENCY":
        return tr("Architektúra döntés", "Architecture decision");
      case "VERIFICATION_FAILED_3STRIKE":
        return tr("3x ellenőrzési hiba", "3-strike verification failed");
      case "HIGH_RISK_ACTION_APPROVAL":
        return tr("Magas kockázatú jóváhagyás", "High-risk approval");
      case "PRIVACY_LEGAL_COMPLIANCE":
        return tr("Adatvédelem / Jog", "Privacy / Legal");
      case "BUDGET_QUOTA_OR_RUNTIME":
        return tr("Költségkeret / Futtató", "Budget / Runtime");
      default:
        return cat;
    }
  };

  const resolve = async (optionId?: string, text?: string) => {
    setBusy(true);
    setLocalError(null);
    try {
      const updated = await api.resolveEscalation(escalation.id, {
        option_id: optionId,
        free_text: text,
        resolved_channel: resolvedChannel,
        expected_content_hash: escalation.content_hash_blake3 || undefined,
      });
      setFreeText("");
      setPendingConfirmText(null);
      notifyEscalationsChanged();
      onResolved?.(updated);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setLocalError(msg);
      onError?.(msg);
    } finally {
      setBusy(false);
    }
  };

  const handleTextSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = freeText.trim();
    if (!cleaned) return;
    // Legal L-2 guardrail: free-text/voice replies cannot resolve HIGH_RISK_ACTION_APPROVAL in 1 step
    if (isHighRisk && resolvedChannel === "talkpass" && pendingConfirmText !== cleaned) {
      setPendingConfirmText(cleaned);
      return;
    }
    void resolve(undefined, cleaned);
  };

  return (
    <div
      className={`sp-esc-card ${isResolved ? "resolved" : isCritical ? "critical" : "pending"} ${compact ? "compact" : ""}`}
      style={{ borderLeftColor: accent }}
      data-testid={`decision-card-${escalation.id}`}
    >
      <div className="sp-esc-head">
        <div className="sp-esc-badges">
          <span className="pill-badge" style={{ color: accent, borderColor: `${accent}44` }}>
            {isCritical ? <ShieldAlert size={11} /> : <AlertTriangle size={11} />}
            {categoryLabel(escalation.category)}
          </span>
          <span className="pill-badge sp-esc-ai-badge" title={tr("EU AI Act 50. cikk szerinti jelölés", "EU AI Act Art. 50 transparency badge")}>
            <Bot size={11} />
            {tr("AI-által generált", "AI-generated")}
          </span>
          {!isResolved && (
            <span className="pill-badge">
              <Clock size={11} /> {slaLabel}
            </span>
          )}
        </div>
        {isResolved && (
          <span className="pill-badge ok" data-testid="decision-resolved-badge">
            <CheckCircle2 size={11} />{" "}
            {trf("Megválaszolva · {0}", "Resolved · {0}", [
              escalation.resolved_by_user_id || tr("Operátor", "Operator"),
            ])}
          </span>
        )}
      </div>

      <div className="sp-esc-title">{escalation.question_title}</div>
      {(escalation.project_name || escalation.task_title) && (
        <div className="sp-esc-meta">
          <span className="truncate">
            {[escalation.project_name, escalation.task_title].filter(Boolean).join(" · #")}
          </span>
          <span className="sp-esc-owner">
            <UserCheck size={11} /> {trf("Felelős: {0}", "Owner: {0}", [escalation.routed_to_user_id])}
          </span>
        </div>
      )}

      {escalation.context_summary && (
        <p className="sp-esc-context">{escalation.context_summary}</p>
      )}

      {escalation.diff_preview_ref && (
        <AdvancedDisclosure
          title={tr("Diff / napló előnézet", "Diff / log preview")}
        >
          <div className="sp-esc-diff-ref">
            <FileDiff size={12} />
            <code>{escalation.diff_preview_ref}</code>
          </div>
        </AdvancedDisclosure>
      )}

      {localError && <div className="sp-esc-error">{localError}</div>}

      {!isResolved && (
        <>
          {escalation.options && escalation.options.length > 0 && (
            <div className="sp-esc-options">
              {escalation.options.map((opt, idx) => (
                <button
                  key={opt.id}
                  type="button"
                  disabled={busy}
                  className={`btn-sm ${opt.recommended ? "primary" : ""}`}
                  data-testid={`decision-option-${idx}`}
                  onClick={() => void resolve(opt.id)}
                >
                  {opt.label}
                  {opt.recommended ? ` (${tr("Ajánlott", "Recommended")})` : ""}
                </button>
              ))}
            </div>
          )}

          {pendingConfirmText && (
            <div className="sp-esc-confirm-guard">
              <div className="muted-sm">
                {tr(
                  "Magas kockázatú kapu: ellenőrizd az átírt szöveget és a hash-t, majd erősítsd meg gombbal.",
                  "High-risk gate: verify your reply and content hash, then confirm with the button."
                )}
              </div>
              {escalation.content_hash_blake3 && (
                <code className="sp-esc-hash">{escalation.content_hash_blake3.slice(0, 20)}…</code>
              )}
              <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginTop: 6 }}>
                <button
                  type="button"
                  disabled={busy}
                  className="btn-xs primary"
                  onClick={() => void resolve(undefined, pendingConfirmText)}
                >
                  {tr("Megerősítés & folytatás", "Confirm & resume")}
                </button>
                <button
                  type="button"
                  disabled={busy}
                  className="btn-xs"
                  onClick={() => setPendingConfirmText(null)}
                >
                  {tr("Mégsem", "Cancel")}
                </button>
              </div>
            </div>
          )}

          <form className="sp-esc-reply" onSubmit={handleTextSubmit}>
            <input
              value={freeText}
              onChange={(e) => {
                setFreeText(e.target.value);
                if (pendingConfirmText) setPendingConfirmText(null);
              }}
              placeholder={tr("Egyedi válasz vagy utasítás…", "Custom reply or instruction…")}
              disabled={busy}
            />
            <button type="submit" className="btn-sm primary" disabled={busy || !freeText.trim()}>
              <Send size={13} /> {tr("Küldés", "Send")}
            </button>
          </form>

          <div className="sp-esc-sla-note" style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
            <span>
              {tr(
                "Az SLA és helyettesítés kizárólag operatív ügymenet-folytonosságra szolgál (Mt. 11/A. §).",
                "SLA timers and substitutes exist strictly for operational continuity."
              )}
            </span>
            <button
              type="button"
              className="btn-xs"
              disabled={busy}
              onClick={() => setShowReassign((v) => !v)}
            >
              {tr("Átadás másik embernek", "Reassign to another person")}
            </button>
          </div>
          {showReassign && (
            <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center", marginTop: 6 }}>
              <input
                value={reassignTarget}
                onChange={(e) => setReassignTarget(e.target.value)}
                placeholder={tr("Cél felhasználó ID vagy e-mail…", "Target user ID or email…")}
                disabled={busy}
                style={{ flex: "1 1 180px", minWidth: 0 }}
              />
              <button
                type="button"
                className="btn-xs primary"
                disabled={busy || !reassignTarget.trim()}
                onClick={async () => {
                  setBusy(true);
                  setLocalError(null);
                  try {
                    const res = await api.reassignEscalationHuman(
                      escalation.id,
                      reassignTarget.trim()
                    );
                    setShowReassign(false);
                    setReassignTarget("");
                    notifyEscalationsChanged();
                    onResolved?.(res.escalation);
                  } catch (err) {
                    const msg = err instanceof Error ? err.message : String(err);
                    setLocalError(msg);
                    onError?.(msg);
                  } finally {
                    setBusy(false);
                  }
                }}
              >
                {tr("Átadás", "Reassign")}
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
};
