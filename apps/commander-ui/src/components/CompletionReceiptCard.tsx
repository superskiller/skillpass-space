import React, { useState } from "react";
import {
  Bot,
  CheckCircle2,
  FileDiff,
  GitBranch,
  GitMerge,
  MessageSquarePlus,
  RefreshCw,
  ShieldCheck,
  Trash2,
  X,
} from "lucide-react";
import { api } from "../api/client";
import { useI18n } from "../i18n/I18nContext";
import type {
  AgentHarnessThreadDto,
  ProjectTaskVerificationDto,
  WorktreeDiffDto,
} from "../types/api";

interface CompletionReceiptCardProps {
  projectId: string;
  taskId: string;
  thread: AgentHarnessThreadDto;
  verifications: ProjectTaskVerificationDto[];
  onChanged: () => void;
  onOpenInEditPass?: (worktreePath: string) => void;
}

export const CompletionReceiptCard: React.FC<CompletionReceiptCardProps> = ({
  projectId,
  taskId,
  thread,
  verifications,
  onChanged,
  onOpenInEditPass,
}) => {
  const { tr } = useI18n();
  const [busy, setBusy] = useState(false);
  const [diff, setDiff] = useState<WorktreeDiffDto | null>(null);
  const [showDiff, setShowDiff] = useState(false);
  const [showChangesInput, setShowChangesInput] = useState(false);
  const [feedback, setFeedback] = useState("");
  const [humanEditorialOverride, setHumanEditorialOverride] = useState(false);
  const [errorMsg, setErrorMsg] = useState("");
  const [okMsg, setOkMsg] = useState("");

  const costUsd = ((thread.cost_usd_cents || 0) / 100).toFixed(2);
  const passedCount = verifications.filter((v) => v.passed).length;
  const awaitingTestApproval = verifications.some(
    (v) =>
      (v.summary_text || "").includes("tests_written_awaiting_approval") ||
      (v.profile_kind || "").includes("tests_written_awaiting_approval")
  );
  const failedVerification = verifications.find((v) => !v.passed);
  const isLocal =
    thread.driver_kind === "local_loop" ||
    thread.agent_id.includes("ollama") ||
    thread.agent_id.includes("mlx");

  const handleLoadDiff = async () => {
    setBusy(true);
    setErrorMsg("");
    try {
      const d = await api.getTaskWorktreeDiff(projectId, taskId);
      setDiff(d);
      setShowDiff(true);
    } catch (e) {
      setErrorMsg(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const handleMerge = async () => {
    setBusy(true);
    setErrorMsg("");
    setOkMsg("");
    try {
      const res = await api.mergeTaskWorktree(projectId, taskId, {
        human_editorial_override: humanEditorialOverride,
      });
      setOkMsg(
        res.commit_sha
          ? `${tr("Beolvasztva", "Merged")} (${res.commit_sha.slice(0, 8)})`
          : tr("Kimeneti csomag és eredetjelölés mentve.", "Output bundle & provenance saved.")
      );
      onChanged();
    } catch (e) {
      setErrorMsg(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const handleDiscard = async () => {
    if (!window.confirm(tr("Biztosan elveted ezt az izolált worktree-t?", "Discard this isolated worktree?"))) {
      return;
    }
    setBusy(true);
    setErrorMsg("");
    try {
      await api.discardTaskWorktree(projectId, taskId);
      setOkMsg(tr("Worktree elvetve.", "Worktree discarded."));
      onChanged();
    } catch (e) {
      setErrorMsg(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const handleRequestChanges = async () => {
    if (!feedback.trim()) return;
    setBusy(true);
    setErrorMsg("");
    try {
      await api.requestTaskChanges(projectId, taskId, feedback.trim());
      setFeedback("");
      setShowChangesInput(false);
      setOkMsg(tr("Módosítási kérés elküldve, munkamenet felébresztve.", "Change request sent, session resumed."));
      onChanged();
    } catch (e) {
      setErrorMsg(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="sp-surface-card"
      style={{
        padding: 12,
        display: "flex",
        flexDirection: "column",
        gap: 10,
        border: "1px solid var(--border-subtle, #e2e8f0)",
        borderRadius: 12,
      }}
    >
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
        <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
          <Bot size={14} />
          <strong style={{ fontSize: 13 }}>{tr("Elvégzési nyugta & Worktree", "Completion Receipt & Worktree")}</strong>
          <span className="pill-badge primary">
            {thread.driver_kind === "local_loop"
              ? tr("Local ReAct · 0-GPU Pause", "Local ReAct · 0-GPU Pause")
              : thread.driver_kind === "acp"
                ? tr("ACP Stdio", "ACP Stdio")
                : thread.driver_kind}
          </span>
          <span className="pill-badge" title={tr("EU AI Act 50. cikk", "EU AI Act Art. 50")}>
            <ShieldCheck size={11} /> {tr("AI-által generált (Art. 50)", "AI-generated (Art. 50)")}
          </span>
        </div>
        <span className={`pill-badge ${thread.run_state === "in_review" || thread.run_state === "completed" ? "ok" : thread.run_state === "failed" ? "danger" : ""}`}>
          {thread.run_state}
        </span>
      </div>

      {awaitingTestApproval && (
        <div
          className="pill-badge"
          style={{
            background: "rgba(245, 158, 11, 0.14)",
            color: "#b45309",
            borderColor: "rgba(245, 158, 11, 0.45)",
            alignSelf: "flex-start",
          }}
        >
          {tr(
            "Tesztek megírva — emberi jóváhagyásra vár",
            "Tests written — awaiting human approval"
          )}
        </div>
      )}

      <div style={{ display: "flex", gap: 10, flexWrap: "wrap", fontSize: 12, opacity: 0.85 }}>
        {thread.worktree_branch && (
          <span style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
            <GitBranch size={12} /> {thread.worktree_branch}
          </span>
        )}
        <span>
          {tr("Lépés:", "Step:")} {thread.step_index}/{Math.max(thread.step_total, thread.step_index || 1)}
        </span>
        <span>
          {tr("DoD:", "DoD:")} {passedCount}/{verifications.length}
        </span>
        <span>
          {tr("Strike:", "Strikes:")} {thread.strike_count}/3
        </span>
        <span>
          {isLocal
            ? tr("0 $ · Helyi GPU", "$0.00 · Local GPU")
            : `${thread.input_tokens + thread.output_tokens} tok · $${costUsd}`}
        </span>
      </div>

      {thread.status_text && (
        <div style={{ fontSize: 12, padding: "6px 8px", borderRadius: 8, background: "var(--surface-muted, rgba(148,163,184,0.12))" }}>
          {thread.status_text}
        </div>
      )}

      {errorMsg && (
        <div style={{ fontSize: 12, color: "var(--danger, #dc2626)" }}>{errorMsg}</div>
      )}
      {okMsg && (
        <div style={{ fontSize: 12, color: "var(--ok, #16a34a)", display: "flex", alignItems: "center", gap: 4 }}>
          <CheckCircle2 size={13} /> {okMsg}
        </div>
      )}

      <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 11, opacity: 0.85 }}>
        <input
          type="checkbox"
          checked={!humanEditorialOverride}
          onChange={(e) => setHumanEditorialOverride(!e.target.checked)}
        />
        {tr(
          "AI-Generated-By Git trailer megőrzése (EU AI Act Art. 50 alapértelmezett)",
          "Keep AI-Generated-By Git trailer (EU AI Act Art. 50 default)"
        )}
      </label>

      <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
        <button type="button" className="btn-sm" disabled={busy} onClick={handleLoadDiff}>
          <FileDiff size={13} /> {tr("Diff megnyitása EditPass-ban", "Open Diff in EditPass")}
        </button>
        <button type="button" className="btn-sm btn-primary" disabled={busy} onClick={handleMerge}>
          <GitMerge size={13} /> {tr("Elfogadás & Merge", "Accept & Merge")}
        </button>
        <button
          type="button"
          className="btn-sm"
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            setErrorMsg("");
            setOkMsg("");
            try {
              const res = await api.savePostTaskBrainMemory(projectId, taskId);
              setOkMsg(
                `${tr("Mentve a BrainPass memóriába", "Saved to BrainPass memory")} (${res.inherited_gov_tags.join(", ")})`
              );
            } catch (e) {
              setErrorMsg(e instanceof Error ? e.message : String(e));
            } finally {
              setBusy(false);
            }
          }}
        >
          <ShieldCheck size={13} /> {tr("Mentés BrainPass memóriába", "Save to BrainPass Memory")}
        </button>
        <button
          type="button"
          className="btn-sm"
          disabled={busy}
          onClick={() => setShowChangesInput((v) => !v)}
        >
          <MessageSquarePlus size={13} /> {tr("Módosítás kérése", "Request Changes")}
        </button>
        {failedVerification && (
          <button
            type="button"
            className="btn-sm"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              setErrorMsg("");
              setOkMsg("");
              try {
                await api.createTaskFromTalkMessage(thread.id || taskId, {
                  project_id: projectId,
                  title: tr("Hiba javítása — ellenőrzés sikertelen", "Fix verification failure"),
                  body: failedVerification.summary_text || failedVerification.command_or_rule || "",
                  priority: "high",
                });
                setOkMsg(tr("Új hiba-kártya létrehozva a táblán.", "New bug card created on board."));
                onChanged();
              } catch (e) {
                setErrorMsg(e instanceof Error ? e.message : String(e));
              } finally {
                setBusy(false);
              }
            }}
          >
            {tr("Hiba → Új kártya", "Failure → New Card")}
          </button>
        )}
        <button type="button" className="btn-sm danger" disabled={busy} onClick={handleDiscard}>
          <Trash2 size={13} /> {tr("Worktree elvetése", "Discard Worktree")}
        </button>
      </div>

      <div style={{ fontSize: 10.5, opacity: 0.72 }}>
        {tr(
          "E2EE XChaCha20-Poly1305 relé · EU adatközpontban (Amszterdam / AMS-1) futó, Big-Tech szolgáltatóktól függetlenített infrastruktúra",
          "E2EE XChaCha20-Poly1305 relay · EU data center (Amsterdam / AMS-1), decoupled from Big-Tech providers"
        )}
      </div>
      {showChangesInput && (
        <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
          <textarea
            rows={2}
            value={feedback}
            onChange={(e) => setFeedback(e.target.value)}
            placeholder={tr("Írd le, min módosítson az agent...", "Describe requested changes...")}
          />
          <div style={{ display: "flex", gap: 6, justifyContent: "flex-end" }}>
            <button type="button" className="btn-sm" onClick={() => setShowChangesInput(false)}>
              {tr("Mégse", "Cancel")}
            </button>
            <button type="button" className="btn-sm btn-primary" disabled={busy || !feedback.trim()} onClick={handleRequestChanges}>
              <RefreshCw size={12} /> {tr("Küldés & Folytatás", "Send & Resume")}
            </button>
          </div>
        </div>
      )}

      {showDiff && diff && (
        <div
          style={{
            border: "1px solid var(--border-subtle, #cbd5e1)",
            borderRadius: 8,
            padding: 8,
            maxHeight: 280,
            overflow: "auto",
            background: "var(--surface-code, #0f172a)",
            color: "#e2e8f0",
            fontSize: 11,
            fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
          }}
        >
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 6 }}>
            <span>
              {diff.files_changed} {tr("fájl", "files")} · +{diff.insertions} / -{diff.deletions}
            </span>
            <div style={{ display: "flex", gap: 6 }}>
              {onOpenInEditPass && diff.worktree_path && (
                <button type="button" className="btn-sm" onClick={() => onOpenInEditPass(diff.worktree_path)}>
                  {tr("EditPass", "EditPass")}
                </button>
              )}
              <button type="button" className="btn-sm" onClick={() => setShowDiff(false)} aria-label={tr("Bezárás", "Close")}>
                <X size={12} />
              </button>
            </div>
          </div>
          <pre style={{ margin: 0, whiteSpace: "pre-wrap", wordBreak: "break-word" }}>
            {diff.unified_diff || tr("Nincs szöveges diff (új vagy nem-kód fájlok).", "No text diff (new or non-code files).")}
          </pre>
        </div>
      )}
    </div>
  );
};
