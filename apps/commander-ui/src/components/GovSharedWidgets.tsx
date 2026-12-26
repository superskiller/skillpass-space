import { AlertTriangle, Info, Shield, ShieldAlert, ShieldCheck } from "lucide-react";
import { useI18n } from "../i18n/I18nContext";

/**
 * Honesty badge: UNKNOWN / UNVERIFIED / NO_DATA / OBSERVE_ONLY / DEGRADED
 * MUST NEVER render in green!
 */
export function GovStatusBadge({ status }: { status: string }) {
  const s = (status || "UNVERIFIED").toUpperCase();
  let bg = "#f1f5f9";
  let fg = "#475569";
  let border = "#cbd5e1";

  if (s === "PASS" || s === "ACTIVE" || s === "VERIFIED") {
    bg = "#ecfdf5";
    fg = "#047857";
    border = "#a7f3d0";
  } else if (s === "DEGRADED" || s === "CONDITIONAL" || s === "OBSERVE_ONLY" || s === "WARN_APPROVAL" || s === "PENDING_RULING") {
    bg = "#fffbeb";
    fg = "#b45309";
    border = "#fcd34d";
  } else if (s === "FAIL" || s === "STOP" || s === "HARD_BLOCK_INDEX" || s === "TAMPERED" || s === "PROHIBITED") {
    bg = "#fef2f2";
    fg = "#b91c1c";
    border = "#fca5a5";
  }

  return (
    <span
      style={{
        display: "inline-flex",
        alignItems: "center",
        gap: 4,
        fontSize: 11,
        fontWeight: 600,
        padding: "2px 8px",
        borderRadius: 6,
        background: bg,
        color: fg,
        border: `1px solid ${border}`,
        whiteSpace: "nowrap",
      }}
    >
      {s}
    </span>
  );
}

/**
 * Visual separation enforced by Spec v2.1:
 * - Circular dot = Practical 3-color traffic light (`gate:*`)
 * - Rectangular shield = Legal Band (`legal_band` / EU AI Act / GDPR)
 */
export function GovTagBar({
  gateTag,
  legalCategory,
  dEff,
  pEff,
  aLevel,
}: {
  gateTag?: string;
  legalCategory?: string;
  dEff?: string;
  pEff?: string;
  aLevel?: string;
}) {
  const { tr } = useI18n();
  const dotColor =
    gateTag === "gate:green_try"
      ? "#10b981"
      : gateTag === "gate:red_stop"
        ? "#ef4444"
        : "#f59e0b";
  const gateLabel =
    gateTag === "gate:green_try"
      ? tr("Zöld lámpa (próba)", "Green Light (try)")
      : gateTag === "gate:red_stop"
        ? tr("Piros lámpa (STOP)", "Red Light (STOP)")
        : tr("Sárga lámpa (egyeztetés)", "Yellow Light (consult)");

  return (
    <div style={{ display: "flex", flexWrap: "wrap", gap: 6, alignItems: "center" }}>
      {gateTag && (
        <span
          style={{
            display: "inline-flex",
            alignItems: "center",
            gap: 6,
            fontSize: 11.5,
            fontWeight: 600,
            padding: "2px 9px",
            borderRadius: 999,
            background: "var(--panel-alt)",
            border: "1px solid var(--border)",
            color: "var(--text)",
          }}
        >
          <span style={{ width: 9, height: 9, borderRadius: "50%", background: dotColor, display: "inline-block" }} />
          {gateLabel}
        </span>
      )}
      {legalCategory && (
        <span
          style={{
            display: "inline-flex",
            alignItems: "center",
            gap: 4,
            fontSize: 11.5,
            fontWeight: 600,
            padding: "2px 8px",
            borderRadius: 6,
            background: legalCategory === "prohibited" ? "#fef2f2" : "#eff6ff",
            border: `1px solid ${legalCategory === "prohibited" ? "#fca5a5" : "#bfdbfe"}`,
            color: legalCategory === "prohibited" ? "#b91c1c" : "#1d4ed8",
          }}
        >
          {legalCategory === "prohibited" ? <ShieldAlert size={12} /> : <Shield size={12} />}
          {legalCategory}
        </span>
      )}
      {dEff && (
        <span style={{ fontSize: 11, padding: "2px 7px", borderRadius: 6, background: "var(--panel-alt)", border: "1px solid var(--border)", fontWeight: 600 }}>
          {dEff}
        </span>
      )}
      {pEff && (
        <span style={{ fontSize: 11, padding: "2px 7px", borderRadius: 6, background: pEff === "P4" ? "#fef2f2" : "var(--panel-alt)", border: `1px solid ${pEff === "P4" ? "#fca5a5" : "var(--border)"}`, color: pEff === "P4" ? "#b91c1c" : "var(--text)", fontWeight: 600 }}>
          {pEff}
        </span>
      )}
      {aLevel && (
        <span style={{ fontSize: 11, padding: "2px 7px", borderRadius: 6, background: aLevel === "A5" ? "#fef2f2" : "var(--panel-alt)", border: `1px solid ${aLevel === "A5" ? "#fca5a5" : "var(--border)"}`, color: aLevel === "A5" ? "#b91c1c" : "var(--text)", fontWeight: 600 }}>
          {aLevel}
        </span>
      )}
    </div>
  );
}

export function GovLegalDisclaimerBanner({ warning }: { warning?: string }) {
  const { tr } = useI18n();
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 8, marginBottom: 14 }}>
      {warning && (
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: 8,
            padding: "10px 14px",
            borderRadius: 8,
            background: "#fffbeb",
            border: "1px solid #fcd34d",
            borderLeft: "3px solid #d97706",
            color: "#92400e",
            fontSize: 12.5,
            fontWeight: 500,
          }}
        >
          <AlertTriangle size={16} style={{ flexShrink: 0 }} />
          <span>{warning}</span>
        </div>
      )}
      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: 8,
          padding: "8px 12px",
          borderRadius: 8,
          background: "var(--panel)",
          border: "1px solid var(--border)",
          borderLeft: "3px solid #2563eb",
          color: "var(--muted)",
          fontSize: 11.5,
        }}
      >
        <Info size={14} style={{ flexShrink: 0, color: "#2563eb" }} />
        <span>
          {tr(
            "Irányítási, nyilvántartási és bizonyítékkezelő szoftver; nem minősül ügyvédi tanácsnak vagy bejelentett szervezet (notified body) általi tanúsításnak.",
            "Governance, registry, and evidence software; does not constitute legal advice or notified body certification."
          )}
        </span>
        <ShieldCheck size={14} style={{ marginLeft: "auto", flexShrink: 0, color: "#2563eb" }} />
      </div>
    </div>
  );
}
