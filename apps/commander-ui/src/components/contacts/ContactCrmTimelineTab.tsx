import React, { useState } from "react";
import { Calendar, MessageSquare, PhoneCall, Plus, Trash2, Users } from "lucide-react";
import { api } from "../../api/client";
import { useI18n } from "../../i18n/I18nContext";
import type { ContactInteractionDto } from "../../types/api";

interface ContactCrmTimelineTabProps {
  entityKind: "person" | "company";
  entityId: string;
  crmStage?: string;
  dealValue?: number;
  dealCurrency?: string;
  nextFollowupMs?: number;
  interactions: ContactInteractionDto[];
  onRefresh: () => void;
  onUpdateStage: (nextStage: string) => Promise<void>;
  onShowToast: (msg: string) => void;
}

export const ContactCrmTimelineTab: React.FC<ContactCrmTimelineTabProps> = ({
  entityKind,
  entityId,
  crmStage = "active",
  dealValue = 0,
  dealCurrency = "HUF",
  nextFollowupMs = 0,
  interactions,
  onRefresh,
  onUpdateStage,
  onShowToast,
}) => {
  const { tr, bcp47 } = useI18n();
  const formatDateTime = (ms: number) =>
    ms > 0 ? new Date(ms).toLocaleString(bcp47, { dateStyle: "short", timeStyle: "short" }) : "—";
  const [kind, setKind] = useState("call");
  const [direction, setDirection] = useState("outbound");
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  const [followupDate, setFollowupDate] = useState("");
  const [busy, setBusy] = useState(false);

  const isOverdue = nextFollowupMs > 0 && nextFollowupMs < Date.now();

  const handleAddInteraction = async (e: React.FormEvent) => {
    e.preventDefault();
    if ((!subject.trim() && !body.trim()) || busy) return;
    setBusy(true);
    try {
      await api.createContactInteraction({
        entity_kind: entityKind,
        entity_id: entityId,
        kind,
        direction,
        subject: subject.trim(),
        body: body.trim(),
        next_followup_ms: followupDate ? new Date(followupDate).getTime() || 0 : 0,
      });
      setSubject("");
      setBody("");
      setFollowupDate("");
      onRefresh();
      onShowToast(tr("CRM esemény rögzítve.", "CRM interaction logged."));
    } catch (err) {
      onShowToast(String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div style={{ display: "grid", gap: 12 }}>
      <div
        style={{
          display: "flex",
          flexWrap: "wrap",
          gap: 10,
          alignItems: "center",
          padding: 10,
          border: "1px solid var(--border)",
          borderRadius: 10,
          background: "var(--panel-alt)",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
          <span className="muted-sm">{tr("Pipeline státusz:", "Pipeline stage:")}</span>
          <select
            value={crmStage || "active"}
            onChange={(e) => void onUpdateStage(e.target.value)}
            style={{ fontWeight: 600 }}
          >
            <option value="lead">{tr("Érdeklődő (Lead)", "Lead")}</option>
            <option value="proposal">{tr("Ajánlat fázis", "Proposal")}</option>
            <option value="active">{tr("Aktív partner", "Active")}</option>
            <option value="vip">{tr("VIP kiemelt", "VIP")}</option>
            <option value="inactive">{tr("Inaktív", "Inactive")}</option>
          </select>
        </div>

        {dealValue > 0 && (
          <span className="pill-badge">
            {dealValue.toLocaleString(bcp47)} {dealCurrency || "HUF"}
          </span>
        )}

        {nextFollowupMs > 0 && (
          <span
            className="pill-badge"
            style={{
              background: isOverdue ? "rgba(220,38,38,0.14)" : undefined,
              color: isOverdue ? "#dc2626" : undefined,
            }}
          >
            <Calendar size={11} />{" "}
            {isOverdue ? tr("Lejárt teendő:", "Overdue follow-up:") : tr("Követés:", "Follow-up:")}{" "}
            {formatDateTime(nextFollowupMs)}
          </span>
        )}
      </div>

      <form
        onSubmit={handleAddInteraction}
        style={{
          display: "grid",
          gap: 8,
          padding: 10,
          border: "1px solid var(--border)",
          borderRadius: 10,
        }}
      >
        <strong>{tr("Új interakció / tárgyalás rögzítése", "Log New Interaction")}</strong>
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
          <select value={kind} onChange={(e) => setKind(e.target.value)}>
            <option value="call">{tr("Telefonhívás", "Call")}</option>
            <option value="meeting">{tr("Találkozó", "Meeting")}</option>
            <option value="email">{tr("E-mail", "Email")}</option>
            <option value="contract">{tr("Szerződés", "Contract")}</option>
            <option value="task">{tr("Feladat", "Task")}</option>
            <option value="note">{tr("Feljegyzés", "Note")}</option>
          </select>
          <select value={direction} onChange={(e) => setDirection(e.target.value)}>
            <option value="outbound">{tr("Kimenő", "Outbound")}</option>
            <option value="inbound">{tr("Bejövő", "Inbound")}</option>
            <option value="internal">{tr("Belső", "Internal")}</option>
          </select>
          <input
            value={subject}
            onChange={(e) => setSubject(e.target.value)}
            placeholder={tr("Tárgy / Összefoglaló...", "Subject / Summary...")}
            style={{ flex: 1, minWidth: 160 }}
          />
          <input
            type="date"
            value={followupDate}
            onChange={(e) => setFollowupDate(e.target.value)}
            title={tr("Új követési határidő (opcionális)", "Next follow-up date (optional)")}
          />
        </div>
        <textarea
          rows={2}
          value={body}
          onChange={(e) => setBody(e.target.value)}
          placeholder={tr("Részletek, megállapodások, következő lépések...", "Details, agreements, next steps...")}
        />
        <div style={{ display: "flex", justifyContent: "flex-end" }}>
          <button type="submit" className="btn-xs primary" disabled={busy || (!subject.trim() && !body.trim())}>
            <Plus size={12} /> {tr("Rögzítés az idővonalra", "Log Interaction")}
          </button>
        </div>
      </form>

      <div style={{ display: "grid", gap: 8 }}>
        {interactions.length === 0 ? (
          <div className="muted-sm" style={{ padding: 12 }}>
            {tr("Még nincs rögzített CRM interakció ennél a kontaktnál.", "No CRM interactions logged yet.")}
          </div>
        ) : (
          interactions.map((item) => (
            <div
              key={item.id}
              style={{
                padding: 10,
                border: "1px solid var(--border)",
                borderRadius: 9,
                display: "grid",
                gap: 4,
              }}
            >
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                  {item.kind === "call" ? (
                    <PhoneCall size={13} />
                  ) : item.kind === "meeting" ? (
                    <Users size={13} />
                  ) : (
                    <MessageSquare size={13} />
                  )}
                  <span className="pill-badge">{item.kind}</span>
                  <span className="pill-badge">{item.direction}</span>
                  <strong>{item.subject || tr("Bejegyzés", "Entry")}</strong>
                </div>
                <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                  <span className="muted-sm">{formatDateTime(item.occurred_at_ms)}</span>
                  <button
                    type="button"
                    className="icon-btn"
                    title={tr("Törlés", "Delete")}
                    onClick={async () => {
                      await api.deleteContactInteraction(item.id);
                      onRefresh();
                    }}
                  >
                    <Trash2 size={12} />
                  </button>
                </div>
              </div>
              {item.body && <div style={{ fontSize: 12.5, whiteSpace: "pre-wrap" }}>{item.body}</div>}
              {item.next_followup_ms > 0 && (
                <div className="muted-sm">
                  <Calendar size={11} /> {tr("Következő teendő:", "Next follow-up:")} {formatDateTime(item.next_followup_ms)}
                </div>
              )}
            </div>
          ))
        )}
      </div>
    </div>
  );
};
