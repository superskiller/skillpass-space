import React, { useCallback, useEffect, useRef, useState } from "react";
import { Check, Loader2, Mic, Square, StickyNote, X } from "lucide-react";
import {
  api,
  captureSelectedTextAnywhere,
  hideRecordOverlay,
  pasteTextAnywhere,
  takePendingRecordOverlayTrigger,
  type FocusedAppContextDto,
} from "../api/client";
import { useI18n } from "../i18n/I18nContext";
import {
  WhisperDictationController,
  playRecordCue,
  type DictationState,
} from "../utils/whisperDictation";
import { formatDurationClock, makeNotesPassTitle } from "../utils/recordpassHelpers";

type OverlayPhase = "idle" | "recording" | "transcribing" | "polishing" | "done" | "error";

export const RecordOverlayPill: React.FC = () => {
  const { tr } = useI18n();
  const trRef = useRef(tr);
  useEffect(() => {
    trRef.current = tr;
  }, [tr]);

  const ctrlRef = useRef<WhisperDictationController | null>(null);
  const ctxRef = useRef<FocusedAppContextDto>({
    app_name: "",
    bundle_id: "",
    window_title: "",
    browser_url: "",
    has_focused_text_input: false,
    focused_role: "",
  });
  const settingsRef = useRef({
    model_id: "onnx-community/whisper-base",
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
  useEffect(() => {
    phaseRef.current = phase;
  }, [phase]);

  const [targetApp, setTargetApp] = useState("");
  const [statusText, setStatusText] = useState("");
  const [dictState, setDictState] = useState<DictationState | null>(null);
  const [lastSavedText, setLastSavedText] = useState("");
  const [savedToNotesPass, setSavedToNotesPass] = useState(false);

  const busyRef = useRef(false);
  const hideTimerRef = useRef<number | null>(null);
  const startDictationRef = useRef<(context: FocusedAppContextDto) => Promise<void>>(async () => {});
  const stopAndFinalizeRef = useRef<(forceNotesPass?: boolean) => Promise<void>>(async () => {});
  const runQuickPolishRef = useRef<(context: FocusedAppContextDto) => Promise<void>>(async () => {});

  const clearHideTimer = useCallback(() => {
    if (hideTimerRef.current !== null) {
      window.clearTimeout(hideTimerRef.current);
      hideTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    document.documentElement.classList.add("sp-transparent-overlay");
    return () => {
      document.documentElement.classList.remove("sp-transparent-overlay");
      clearHideTimer();
    };
  }, [clearHideTimer]);

  const hideSoon = useCallback(
    (ms = 1200) => {
      clearHideTimer();
      hideTimerRef.current = window.setTimeout(() => {
        hideTimerRef.current = null;
        setPhase("idle");
        setStatusText("");
        setLastSavedText("");
        setSavedToNotesPass(false);
        busyRef.current = false;
        void hideRecordOverlay();
      }, ms);
    },
    [clearHideTimer]
  );

  const loadSettings = useCallback(async () => {
    try {
      const st = await api.getRecordPassStatus();
      settingsRef.current = {
        model_id: st.settings.model_id || "onnx-community/whisper-base",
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

  const saveAsNotesPassNote = useCallback(async (text: string): Promise<boolean> => {
    const clean = text.trim();
    if (!clean) return false;
    try {
      await api.createNote({
        title: makeNotesPassTitle(clean),
        body: clean,
        labels: ["recordpass"],
      });
      setSavedToNotesPass(true);
      return true;
    } catch {
      return false;
    }
  }, []);

  const startDictation = useCallback(
    async (context: FocusedAppContextDto) => {
      clearHideTimer();
      ctxRef.current = context;
      setTargetApp(context.app_name || trRef.current("Aktív alkalmazás", "Active app"));
      if (busyRef.current) return;
      busyRef.current = true;
      setLastSavedText("");
      setSavedToNotesPass(false);
      await loadSettings();
      const ctrl = ctrlRef.current;
      if (!ctrl) {
        busyRef.current = false;
        return;
      }
      try {
        setPhase("recording");
        setStatusText(trRef.current("Figyelek…", "Listening…"));
        if (settingsRef.current.sound_cues) playRecordCue("start");
        await ctrl.startRecording();
      } catch (e) {
        if (settingsRef.current.sound_cues) playRecordCue("error");
        setPhase("error");
        setStatusText(e instanceof Error ? e.message : trRef.current("Mikrofon hiba", "Microphone error"));
        busyRef.current = false;
        hideSoon(2200);
      }
    },
    [clearHideTimer, hideSoon, loadSettings]
  );

  const stopAndFinalize = useCallback(
    async (forceNotesPass = false) => {
      const ctrl = ctrlRef.current;
      if (!ctrl || phaseRef.current !== "recording") return;
      clearHideTimer();
      if (settingsRef.current.sound_cues) playRecordCue("stop");
      setPhase("transcribing");
      setStatusText(trRef.current("Átírás CPU-val…", "Transcribing on CPU…"));
      try {
        const { text, elapsedMs } = await ctrl.stopAndTranscribe(settingsRef.current.language);
        if (!text.trim()) {
          setPhase("done");
          setStatusText(trRef.current("Nem hallottam beszédet", "No speech detected"));
          busyRef.current = false;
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
        setLastSavedText(outText);

        const canAutoPaste =
          !forceNotesPass &&
          settingsRef.current.auto_paste &&
          Boolean(ctxRef.current.has_focused_text_input);

        if (canAutoPaste) {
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
          if (pasted.pasted) {
            if (settingsRef.current.sound_cues) playRecordCue("success");
            setPhase("done");
            setStatusText(trRef.current("Beillesztve!", "Pasted!"));
            hideSoon(2200);
            return;
          }
        }

        // Fallback or explicit save: store directly into NotesPass + copy to clipboard
        const noteOk = await saveAsNotesPassNote(outText);
        await navigator.clipboard?.writeText(outText).catch(() => {});
        if (!canAutoPaste) {
          await api.updateRecordPassHistory(saved.id, {
            pasted_text: outText,
            paste_status: noteOk ? "notespass" : "clipboard_only",
            paste_latency_ms: 0,
          });
        }
        if (settingsRef.current.sound_cues) playRecordCue(noteOk ? "success" : "stop");
        setPhase("done");
        if (forceNotesPass) {
          setStatusText(
            noteOk
              ? trRef.current("NotesPass-ba mentve!", "Saved to NotesPass!")
              : trRef.current("Vágólapra másolva", "Copied to clipboard")
          );
        } else if (!ctxRef.current.has_focused_text_input) {
          setStatusText(
            noteOk
              ? trRef.current("Nincs input — NotesPass-ba mentve!", "No input — saved to NotesPass!")
              : trRef.current("Vágólapra másolva (⌘V)", "Copied to clipboard (⌘V)")
          );
        } else {
          setStatusText(
            noteOk
              ? trRef.current("NotesPass-ba mentve (⌘V)", "Saved to NotesPass (⌘V)")
              : trRef.current("Vágólapra másolva (⌘V)", "Copied to clipboard (⌘V)")
          );
        }
        hideSoon(2000);
      } catch (e) {
        if (settingsRef.current.sound_cues) playRecordCue("error");
        setPhase("error");
        setStatusText(e instanceof Error ? e.message : trRef.current("Átírási hiba", "Transcription error"));
        hideSoon(2400);
      } finally {
        busyRef.current = false;
      }
    },
    [clearHideTimer, hideSoon, saveAsNotesPassNote]
  );

  const runQuickPolish = useCallback(
    async (context: FocusedAppContextDto) => {
      clearHideTimer();
      if (busyRef.current) return;
      busyRef.current = true;
      ctxRef.current = context;
      setTargetApp(context.app_name || trRef.current("Aktív alkalmazás", "Active app"));
      setLastSavedText("");
      setSavedToNotesPass(false);
      await loadSettings();
      setPhase("polishing");
      setStatusText(trRef.current("Kijelölt szöveg javítása…", "Polishing selection…"));
      try {
        const selected = await captureSelectedTextAnywhere();
        if (!selected.trim()) {
          setPhase("error");
          setStatusText(trRef.current("Nincs kijelölt szöveg", "No text selected"));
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
        setLastSavedText(res.polished_text);
        const pasted = await pasteTextAnywhere(
          res.polished_text,
          context.app_name,
          settingsRef.current.restore_clipboard
        );
        if (settingsRef.current.sound_cues) playRecordCue("success");
        setPhase("done");
        setStatusText(
          pasted.pasted
            ? trRef.current("Polish kész!", "Polished!")
            : trRef.current("Vágólapra másolva", "Copied!")
        );
        hideSoon(1400);
      } catch (e) {
        setPhase("error");
        setStatusText(e instanceof Error ? e.message : trRef.current("Polish hiba", "Polish failed"));
        hideSoon(1800);
      } finally {
        busyRef.current = false;
      }
    },
    [clearHideTimer, hideSoon, loadSettings]
  );

  useEffect(() => {
    startDictationRef.current = startDictation;
    stopAndFinalizeRef.current = stopAndFinalize;
    runQuickPolishRef.current = runQuickPolish;
  }, [runQuickPolish, startDictation, stopAndFinalize]);

  const handleSaveDoneToNotesPass = useCallback(async () => {
    if (!lastSavedText.trim() || savedToNotesPass) return;
    clearHideTimer();
    const ok = await saveAsNotesPassNote(lastSavedText);
    if (settingsRef.current.sound_cues) playRecordCue(ok ? "success" : "error");
    setStatusText(
      ok
        ? trRef.current("NotesPass-ba mentve!", "Saved to NotesPass!")
        : trRef.current("NotesPass mentési hiba", "NotesPass save failed")
    );
    hideSoon(1400);
  }, [clearHideTimer, hideSoon, lastSavedText, saveAsNotesPassNote, savedToNotesPass]);

  const cancel = useCallback(() => {
    clearHideTimer();
    ctrlRef.current?.cancelRecording();
    busyRef.current = false;
    setPhase("idle");
    setLastSavedText("");
    setSavedToNotesPass(false);
    void hideRecordOverlay();
  }, [clearHideTimer]);

  // Mount controller and Tauri overlay listener ONCE to prevent worker recreation/freezing
  useEffect(() => {
    const ctrl = new WhisperDictationController("onnx-community/whisper-base");
    ctrlRef.current = ctrl;
    const unsub = ctrl.subscribe((s) => setDictState(s));

    let unlisten: (() => void) | null = null;
    let disposed = false;

    const triggerInitial = () => {
      if (disposed) return;
      const params = new URLSearchParams(window.location.search);
      const initialAction = params.get("action");
      if (initialAction === "polish") {
        void runQuickPolishRef.current(ctxRef.current);
      } else if (initialAction === "dictate") {
        void startDictationRef.current(ctxRef.current);
      }
    };

    if (window.__TAURI_INTERNALS__) {
      import("@tauri-apps/api/event")
        .then(({ listen }) =>
          listen<{ mode: string; context: FocusedAppContextDto }>(
            "recordpass-overlay-trigger",
            (ev) => {
              if (disposed) return;
              const payload = ev.payload;
              if (payload?.mode === "polish") {
                void runQuickPolishRef.current(payload.context || ctxRef.current);
              } else if (phaseRef.current === "recording") {
                void stopAndFinalizeRef.current(false);
              } else {
                void startDictationRef.current(payload?.context || ctxRef.current);
              }
            }
          )
        )
        .then((fn) => {
          if (disposed) {
            fn();
            return;
          }
          unlisten = fn;
        })
        .catch(() => {
          // listener unavailable — fall back to pending trigger / URL param
        })
        .finally(() => {
          if (disposed) return;
          void takePendingRecordOverlayTrigger().then((pending) => {
            if (disposed) return;
            if (pending) {
              if (pending.mode === "polish") {
                void runQuickPolishRef.current(pending.context || ctxRef.current);
              } else {
                void startDictationRef.current(pending.context || ctxRef.current);
              }
            } else {
              triggerInitial();
            }
          });
        });
    } else {
      triggerInitial();
    }

    return () => {
      disposed = true;
      unsub();
      unlisten?.();
      ctrl.dispose();
      ctrlRef.current = null;
    };
  }, []);

  const level = dictState?.audioLevel || 0;
  const dur = dictState?.durationSec || 0;
  const isBusy = phase === "transcribing" || phase === "polishing";
  const modelShort = settingsRef.current.model_id.split("/").pop() || "whisper-base";

  return (
    <div className="rp-pill-stage">
      <div className="rp-pill" role="dialog" aria-label={tr("RecordPass diktálás", "RecordPass dictation")}>
        <button
          type="button"
          className={`rp-pill-dot${isBusy ? " is-busy" : phase === "done" ? " is-ok" : ""}`}
          disabled={isBusy}
          onClick={() => {
            if (phase === "recording") {
              void stopAndFinalize(false);
            } else if (!isBusy) {
              void startDictation(ctxRef.current);
            }
          }}
          title={
            phase === "recording"
              ? tr("Leállítás és beillesztés", "Stop & paste")
              : tr("Diktálás indítása", "Start dictation")
          }
          aria-label={
            phase === "recording"
              ? tr("Leállítás és beillesztés", "Stop & paste")
              : tr("Diktálás indítása", "Start dictation")
          }
        >
          {isBusy ? (
            <Loader2 size={14} className="spin" />
          ) : phase === "done" ? (
            <Check size={14} />
          ) : (
            <Mic size={14} />
          )}
        </button>

        {phase === "recording" && (
          <div className="rp-vu-wrap" aria-hidden="true">
            {[0.45, 0.85, 1.0, 0.72, 0.9, 0.6, 0.4].map((w, idx) => (
              <span
                key={idx}
                className="rp-vu-bar"
                style={{ height: `${Math.max(4, Math.round(level * 18 * w + 4))}px` }}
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
          <>
            <button
              type="button"
              className="rp-pill-btn is-note"
              onClick={() => void stopAndFinalize(true)}
              title={tr("Mentés NotesPass jegyzetként", "Save as NotesPass note")}
              aria-label={tr("Mentés NotesPass jegyzetként", "Save as NotesPass note")}
            >
              <StickyNote size={13} />
            </button>
            <button
              type="button"
              className="rp-pill-btn is-stop"
              onClick={() => void stopAndFinalize(false)}
              title={tr("Leállítás és beillesztés", "Stop & paste")}
              aria-label={tr("Leállítás és beillesztés", "Stop & paste")}
            >
              <Square size={11} fill="currentColor" />
            </button>
          </>
        )}

        {phase === "done" && lastSavedText.trim() && !savedToNotesPass && (
          <button
            type="button"
            className="rp-pill-btn is-note"
            onClick={() => void handleSaveDoneToNotesPass()}
            title={tr("Új NotesPass jegyzet", "New NotesPass note")}
            aria-label={tr("Új NotesPass jegyzet", "New NotesPass note")}
          >
            <StickyNote size={13} />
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
