import React, { useCallback, useEffect, useRef, useState } from "react";
import { Check, Loader2, Mic, Square, X } from "lucide-react";
import {
  api,
  captureSelectedTextAnywhere,
  hideRecordOverlay,
  pasteTextAnywhere,
  type FocusedAppContextDto,
} from "../api/client";
import { useI18n } from "../i18n/I18nContext";
import {
  WhisperDictationController,
  playRecordCue,
  type DictationState,
} from "../utils/whisperDictation";
import { formatDurationClock } from "../utils/recordpassHelpers";

type OverlayPhase = "idle" | "recording" | "transcribing" | "polishing" | "done" | "error";

export const RecordOverlayPill: React.FC = () => {
  const { tr } = useI18n();
  const ctrlRef = useRef<WhisperDictationController | null>(null);
  const ctxRef = useRef<FocusedAppContextDto>({
    app_name: "",
    bundle_id: "",
    window_title: "",
    browser_url: "",
  });
  const settingsRef = useRef({
    model_id: "Xenova/whisper-tiny",
    language: "hungarian",
    restore_clipboard: true,
    sound_cues: true,
    auto_paste: true,
    vad_enabled: true,
    vad_silence_threshold: 0.012,
    idle_unload_sec: 300,
    ollama_model: "",
    local_only_formatting: true,
  });

  const [phase, setPhase] = useState<OverlayPhase>("idle");
  const phaseRef = useRef<OverlayPhase>("idle");
  const stopAndPasteRef = useRef<() => Promise<void>>(async () => {});
  useEffect(() => {
    phaseRef.current = phase;
  }, [phase]);
  const [targetApp, setTargetApp] = useState("");
  const [statusText, setStatusText] = useState("");
  const [dictState, setDictState] = useState<DictationState | null>(null);
  const busyRef = useRef(false);

  useEffect(() => {
    document.documentElement.classList.add("sp-transparent-overlay");
    return () => {
      document.documentElement.classList.remove("sp-transparent-overlay");
    };
  }, []);

  const hideSoon = useCallback((ms = 1100) => {
    window.setTimeout(() => {
      setPhase("idle");
      setStatusText("");
      busyRef.current = false;
      void hideRecordOverlay();
    }, ms);
  }, []);

  const loadSettings = useCallback(async () => {
    try {
      const st = await api.getRecordPassStatus();
      settingsRef.current = {
        model_id: st.settings.model_id || "Xenova/whisper-tiny",
        language: st.settings.language || "hungarian",
        restore_clipboard: st.settings.restore_clipboard,
        sound_cues: st.settings.sound_cues,
        auto_paste: st.settings.auto_paste,
        vad_enabled: st.settings.vad_enabled,
        vad_silence_threshold: st.settings.vad_silence_threshold || 0.012,
        idle_unload_sec: st.settings.idle_unload_sec || 300,
        ollama_model: st.settings.ollama_model || "",
        local_only_formatting: st.settings.local_only_formatting,
      };
      if (ctrlRef.current) {
        ctrlRef.current.setModel(settingsRef.current.model_id);
        ctrlRef.current.configurePowerSaving({
          idleUnloadSec: settingsRef.current.idle_unload_sec,
          vadEnabled: settingsRef.current.vad_enabled,
          vadThreshold: settingsRef.current.vad_silence_threshold,
        });
      }
    } catch {
      // use safe CPU defaults
    }
  }, []);

  const startDictation = useCallback(async (context: FocusedAppContextDto) => {
    if (busyRef.current) return;
    busyRef.current = true;
    ctxRef.current = context;
    setTargetApp(context.app_name || tr("Aktív alkalmazás", "Active app"));
    await loadSettings();
    const ctrl = ctrlRef.current;
    if (!ctrl) {
      busyRef.current = false;
      return;
    }
    try {
      setPhase("recording");
      setStatusText(tr("Figyelek…", "Listening…"));
      if (settingsRef.current.sound_cues) playRecordCue("start");
      await ctrl.startRecording();
    } catch (e) {
      if (settingsRef.current.sound_cues) playRecordCue("error");
      setPhase("error");
      setStatusText(e instanceof Error ? e.message : tr("Mikrofon hiba", "Microphone error"));
      hideSoon(2200);
    }
  }, [hideSoon, loadSettings, tr]);

  const stopAndPaste = useCallback(async () => {
    const ctrl = ctrlRef.current;
    if (!ctrl || phase !== "recording") return;
    if (settingsRef.current.sound_cues) playRecordCue("stop");
    setPhase("transcribing");
    setStatusText(tr("Átírás CPU-val…", "Transcribing on CPU…"));
    try {
      const { text, elapsedMs } = await ctrl.stopAndTranscribe(settingsRef.current.language);
      if (!text.trim()) {
        setPhase("done");
        setStatusText(tr("Nem hallottam beszédet", "No speech detected"));
        hideSoon(1100);
        return;
      }
      const saved = await api.createRecordPassHistory({
        asr_text: text,
        app_name: ctxRef.current.app_name,
        bundle_id: ctxRef.current.bundle_id,
        window_title: ctxRef.current.window_title,
        url: ctxRef.current.browser_url,
        language: settingsRef.current.language,
        model_id: settingsRef.current.model_id,
        asr_latency_ms: elapsedMs,
        apply_formatting: true,
      });
      const outText = saved.tone_matched_text || saved.formatted_text || text;
      if (settingsRef.current.auto_paste) {
        const pasted = await pasteTextAnywhere(
          outText,
          ctxRef.current.app_name,
          settingsRef.current.restore_clipboard
        );
        await api.updateRecordPassHistory(saved.id, {
          pasted_text: outText,
          paste_status: pasted.pasted ? "pasted" : pasted.method,
          paste_latency_ms: pasted.latency_ms,
        });
        if (settingsRef.current.sound_cues) playRecordCue(pasted.pasted ? "success" : "stop");
        setPhase("done");
        setStatusText(
          pasted.pasted
            ? tr("Beillesztve!", "Pasted!")
            : tr("Vágólapra másolva (⌘V)", "Copied to clipboard (⌘V)")
        );
        hideSoon(pasted.pasted ? 900 : 1800);
      } else {
        await navigator.clipboard?.writeText(outText).catch(() => {});
        setPhase("done");
        setStatusText(tr("Vágólapra másolva", "Copied to clipboard"));
        hideSoon(1200);
      }
    } catch (e) {
      if (settingsRef.current.sound_cues) playRecordCue("error");
      setPhase("error");
      setStatusText(e instanceof Error ? e.message : tr("Átírási hiba", "Transcription error"));
      hideSoon(2200);
    }
  }, [hideSoon, phase, tr]);
  useEffect(() => {
    stopAndPasteRef.current = stopAndPaste;
  }, [stopAndPaste]);

  const runQuickPolish = useCallback(async (context: FocusedAppContextDto) => {
    if (busyRef.current) return;
    busyRef.current = true;
    ctxRef.current = context;
    setTargetApp(context.app_name || tr("Aktív alkalmazás", "Active app"));
    await loadSettings();
    setPhase("polishing");
    setStatusText(tr("Kijelölt szöveg javítása…", "Polishing selection…"));
    try {
      const selected = await captureSelectedTextAnywhere();
      if (!selected.trim()) {
        setPhase("error");
        setStatusText(tr("Nincs kijelölt szöveg", "No text selected"));
        hideSoon(1600);
        return;
      }
      const res = await api.createRecordPassPolish({
        initial_text: selected,
        app_name: context.app_name,
        prompt_name: "cleanup",
        shortcut_key: "hotkey",
        use_ollama: !settingsRef.current.local_only_formatting && Boolean(settingsRef.current.ollama_model),
        ollama_model: settingsRef.current.ollama_model,
      });
      const pasted = await pasteTextAnywhere(
        res.polished_text,
        context.app_name,
        settingsRef.current.restore_clipboard
      );
      if (settingsRef.current.sound_cues) playRecordCue("success");
      setPhase("done");
      setStatusText(pasted.pasted ? tr("Polish kész!", "Polished!") : tr("Vágólapra másolva", "Copied!"));
      hideSoon(1000);
    } catch (e) {
      setPhase("error");
      setStatusText(e instanceof Error ? e.message : tr("Polish hiba", "Polish failed"));
      hideSoon(1800);
    }
  }, [hideSoon, loadSettings, tr]);

  const cancel = useCallback(() => {
    ctrlRef.current?.cancelRecording();
    busyRef.current = false;
    setPhase("idle");
    void hideRecordOverlay();
  }, []);

  useEffect(() => {
    const ctrl = new WhisperDictationController("Xenova/whisper-tiny");
    ctrlRef.current = ctrl;
    const unsub = ctrl.subscribe((s) => setDictState(s));

    let unlisten: (() => void) | null = null;
    if (window.__TAURI_INTERNALS__) {
      import("@tauri-apps/api/event").then(({ listen }) => {
        listen<{ mode: string; context: FocusedAppContextDto }>(
          "recordpass-overlay-trigger",
          (ev) => {
            const payload = ev.payload;
            if (payload?.mode === "polish") {
              void runQuickPolish(payload.context || ctxRef.current);
            } else if (phaseRef.current === "recording") {
              void stopAndPasteRef.current();
            } else {
              void startDictation(payload?.context || ctxRef.current);
            }
          }
        ).then((fn) => {
          unlisten = fn;
        });
      });
    }

    const params = new URLSearchParams(window.location.search);
    const initialAction = params.get("action");
    if (initialAction === "polish") {
      void runQuickPolish(ctxRef.current);
    } else if (initialAction === "dictate") {
      void startDictation(ctxRef.current);
    }

    return () => {
      unsub();
      unlisten?.();
      ctrl.dispose();
    };
  }, [runQuickPolish, startDictation]);

  const level = dictState?.audioLevel || 0;
  const dur = dictState?.durationSec || 0;
  const isBusy = phase === "transcribing" || phase === "polishing";
  const modelShort = settingsRef.current.model_id.split("/").pop() || "whisper-tiny";

  return (
    <div className="rp-pill-stage">
      <div className="rp-pill" role="dialog" aria-label={tr("RecordPass diktálás", "RecordPass dictation")}>
        <span className={`rp-pill-dot${isBusy ? " is-busy" : phase === "done" ? " is-ok" : ""}`}>
          {isBusy ? (
            <Loader2 size={14} className="spin" />
          ) : phase === "done" ? (
            <Check size={14} />
          ) : (
            <Mic size={14} />
          )}
        </span>

        {phase === "recording" && (
          <div className="rp-vu-wrap" aria-hidden="true">
            {[0.45, 0.85, 1.0, 0.72, 0.9, 0.6, 0.4].map((w, idx) => (
              <span
                key={idx}
                className="rp-vu-bar"
                style={{ height: `${Math.max(4, Math.round((level * 18 * w) + 4))}px` }}
              />
            ))}
          </div>
        )}

        <div className="rp-pill-meta">
          <div className="rp-pill-title">
            {phase === "recording"
              ? `${tr("Diktálás", "Dictating")} · ${formatDurationClock(dur)}`
              : statusText || tr("RecordPass kész", "RecordPass ready")}
          </div>
          <div className="rp-pill-sub">
            {`${targetApp || tr("Bárhová", "Anywhere")} · ${modelShort} (CPU)`}
          </div>
        </div>

        {phase === "recording" && (
          <button
            type="button"
            className="rp-pill-btn is-stop"
            onClick={() => void stopAndPaste()}
            title={tr("Leállítás és beillesztés", "Stop & paste")}
            aria-label={tr("Leállítás és beillesztés", "Stop & paste")}
          >
            <Square size={11} fill="currentColor" />
          </button>
        )}

        <button
          type="button"
          className="rp-pill-btn"
          onClick={cancel}
          title={tr("Mégse", "Cancel")}
          aria-label={tr("Mégse", "Cancel")}
        >
          <X size={13} />
        </button>
      </div>
    </div>
  );
};
