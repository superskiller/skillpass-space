import React from "react";
import { Cpu, Download, Loader2, Mic, Square, X } from "lucide-react";
import { useI18n } from "../i18n/I18nContext";
import {
  WHISPER_LANGUAGES,
  WHISPER_MODELS,
  type DictationState,
} from "../utils/whisperDictation";

interface TalkDictationPanelProps {
  isHu?: boolean;
  expanded: boolean;
  state: DictationState;
  language: string;
  autoSend: boolean;
  onChangeModel: (modelId: string) => void;
  onChangeLanguage: (langCode: string) => void;
  onToggleAutoSend: (val: boolean) => void;
  onPreload: () => void;
  onToggleRecord: () => void;
  onCancelRecord: () => void;
  onClosePanel?: () => void;
}

function fmtSec(sec: number): string {
  const m = String(Math.floor(sec / 60)).padStart(2, "0");
  const s = String(sec % 60).padStart(2, "0");
  return `${m}:${s}`;
}

export const TalkDictationPanel: React.FC<TalkDictationPanelProps> = ({
  isHu: _isHu,
  expanded,
  state,
  language,
  autoSend,
  onChangeModel,
  onChangeLanguage,
  onToggleAutoSend,
  onPreload,
  onToggleRecord,
  onCancelRecord,
  onClosePanel,
}) => {
  const { tr } = useI18n();
  const modelReady = state.readyModelId === state.modelId && state.phase !== "loading";
  const isActive =
    state.phase === "loading" ||
    state.phase === "recording" ||
    state.phase === "transcribing" ||
    state.phase === "error";

  if (!expanded && !isActive) return null;

  return (
    <div className="talk-dictation-bar">
      <div className="talk-dictation-head">
        <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
          <Cpu size={14} color="#10b981" />
          <strong>
            {tr("Helyi Whisper CPU diktálás (ingyenes, privát)", "Local CPU Whisper Dictation")}
          </strong>
          {modelReady && (
            <span className="pill-badge ok">
              {tr("Modell betöltve", "Model ready")}
              {state.lastElapsedMs !== null ? ` · ${state.lastElapsedMs} ms` : ""}
            </span>
          )}
        </div>
        {expanded && onClosePanel && state.phase === "idle" && (
          <button type="button" className="icon-btn" onClick={onClosePanel}>
            <X size={13} />
          </button>
        )}
      </div>

      {expanded && (
        <div className="talk-dictation-controls">
          <select
            className="lang-select"
            value={state.modelId}
            disabled={state.phase === "recording" || state.phase === "transcribing"}
            onChange={(e) => onChangeModel(e.target.value)}
            title={tr("Lokális CPU modell", "Local CPU Model")}
          >
            {WHISPER_MODELS.map((m) => (
              <option key={m.id} value={m.id}>
                {tr(m.labelHu, m.labelEn)}
              </option>
            ))}
          </select>

          <select
            className="lang-select"
            value={language}
            disabled={state.phase === "recording" || state.phase === "transcribing"}
            onChange={(e) => onChangeLanguage(e.target.value)}
            title={tr("Beszélt nyelv", "Spoken language")}
          >
            {WHISPER_LANGUAGES.map((l) => (
              <option key={l.code} value={l.code}>
                {l.label}
              </option>
            ))}
          </select>

          <label className="dictation-check">
            <input
              type="checkbox"
              checked={autoSend}
              onChange={(e) => onToggleAutoSend(e.target.checked)}
            />
            <span>{tr("Azonnali küldés", "Auto-send")}</span>
          </label>

          {!modelReady && state.phase !== "loading" && (
            <button type="button" className="btn-xs" onClick={onPreload}>
              <Download size={12} /> {tr("Előtöltés", "Preload")}
            </button>
          )}
        </div>
      )}

      {state.phase === "loading" && (
        <div className="talk-dictation-status">
          <Loader2 size={13} className="spin" />
          <span>
            {tr("CPU modell letöltése / betöltése:", "Loading CPU model:")}{" "}
            {state.progressPct}% {state.progressFile ? `(${state.progressFile})` : ""}
          </span>
          <div className="dictation-progress-track">
            <div
              className="dictation-progress-fill"
              style={{ width: `${Math.max(4, state.progressPct)}%` }}
            />
          </div>
        </div>
      )}

      {state.phase === "recording" && (
        <div className="talk-dictation-status recording">
          <Mic size={13} color="#ef4444" />
          <strong>
            {tr("Diktálás aktív", "Listening")} · {fmtSec(state.durationSec)}
          </strong>
          <div className="dictation-vu-track">
            <div
              className="dictation-vu-bar"
              style={{ width: `${Math.max(6, Math.round(state.audioLevel * 100))}%` }}
            />
          </div>
          <button type="button" className="btn-xs primary" onClick={onToggleRecord}>
            <Square size={11} /> {tr("Kész & Átírás", "Finish")}
          </button>
          <button type="button" className="btn-xs" onClick={onCancelRecord}>
            {tr("Mégse", "Cancel")}
          </button>
        </div>
      )}

      {state.phase === "transcribing" && (
        <div className="talk-dictation-status">
          <Loader2 size={13} className="spin" />
          <span>
            {tr("Beszéd feldolgozása helyben CPU-n (Whisper ONNX)…", "Transcribing locally on CPU…")}
          </span>
        </div>
      )}

      {state.phase === "error" && state.errorMsg && (
        <div className="talk-dictation-status err">
          <span>
            {tr("Diktálási hiba:", "Dictation error:")} {state.errorMsg}
          </span>
        </div>
      )}
    </div>
  );
};
