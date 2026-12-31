import React, { useCallback, useEffect, useRef, useState } from "react";
import { Check, GripHorizontal, Loader2, Mic, Minimize2, Pause, Play, Square, StickyNote, X } from "lucide-react";
import {
  api,
  broadcastRecordBgStatus,
  captureSelectedTextAnywhere,
  hideRecordOverlay,
  insertTextInMainWindow,
  pasteTextAnywhere,
  setRecordOverlayMinimized,
  takePendingRecordOverlayTrigger,
  type FocusedAppContextDto,
} from "../api/client";
import { useI18n } from "../i18n/I18nContext";
import {
  WhisperDictationController,
  playRecordCue,
  transcribePcmHybrid,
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
    is_skillpass_frontmost: false,
    in_app_editable_active: false,
    in_app_context_hint: "",
    ax_role_unknown: true,
  });
  const settingsRef = useRef({
    model_id: "onnx-community/whisper-base",
    language: "hungarian",
    restore_clipboard: true,
    sound_cues: true,
    auto_paste: true,
    vad_enabled: true,
    vad_silence_threshold: 0.004,
    idle_unload_sec: 300,
    ollama_model: "",
    local_only_formatting: true,
    asr_engine: "auto",
    native_whisper_model: "ggml-large-v3-turbo-q5_0.bin",
    has_whisper_cli: false,
    native_models_installed: [] as string[],
    dictionary_hints: [] as string[],
    preferred_mic: "",
    use_native_mac_audio: true,
    macos_speech_allow_server: false,
    cloud_asr_provider: "",
    cloud_asr_model: "",
    cloud_asr_configured: false,
    max_recording_minutes: 0,
    chunk_interval_sec: 60,
  });

  const [paused, setPaused] = useState(false);
  const pausedRef = useRef(false);
  useEffect(() => {
    pausedRef.current = paused;
  }, [paused]);
  const [chunkCount, setChunkCount] = useState(0);
  const accumulatedRef = useRef("");
  const [elapsedSec, setElapsedSec] = useState(0);
  const elapsedRef = useRef(0);
  const chunkCountRef = useRef(0);
  const chunkTimerRef = useRef<number | null>(null);
  const tickTimerRef = useRef<number | null>(null);
  const liveHistoryIdRef = useRef<string | null>(null);
  const minimizedRef = useRef(false);

  const [phase, setPhase] = useState<OverlayPhase>("idle");
  const phaseRef = useRef<OverlayPhase>("idle");
  useEffect(() => {
    phaseRef.current = phase;
  }, [phase]);

  const [targetApp, setTargetApp] = useState("");
  const [engineBadge, setEngineBadge] = useState("");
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
      const [st, dict] = await Promise.all([
        api.getRecordPassStatus(),
        api.listRecordPassDictionary("").catch(() => []),
      ]);
      settingsRef.current = {
        model_id: st.settings.model_id || "onnx-community/whisper-base",
        language: st.settings.language || "hungarian",
        restore_clipboard: st.settings.restore_clipboard,
        sound_cues: st.settings.sound_cues,
        auto_paste: st.settings.auto_paste,
        vad_enabled: st.settings.vad_enabled,
        vad_silence_threshold: st.settings.vad_silence_threshold || 0.004,
        idle_unload_sec: st.settings.idle_unload_sec || 300,
        ollama_model: st.settings.ollama_model || "",
        local_only_formatting: st.settings.local_only_formatting,
        asr_engine: st.settings.asr_engine || "auto",
        native_whisper_model:
          st.settings.native_whisper_model || "ggml-large-v3-turbo-q5_0.bin",
        has_whisper_cli: Boolean(st.has_whisper_cli),
        native_models_installed: st.native_models_installed || [],
        dictionary_hints: dict
          .filter((d) => !d.is_deleted && d.replacement.trim())
          .slice(0, 30)
          .map((d) => d.replacement.trim()),
        preferred_mic: st.settings.preferred_mic || "",
        use_native_mac_audio: st.settings.use_native_mac_audio !== false,
        macos_speech_allow_server: Boolean(st.settings.macos_speech_allow_server),
        cloud_asr_provider: st.cloud_asr_provider || st.settings.cloud_asr_provider || "",
        cloud_asr_model: st.settings.cloud_asr_model || "",
        cloud_asr_configured: Boolean(st.cloud_asr_configured),
        max_recording_minutes: st.settings.max_recording_minutes ?? 0,
        chunk_interval_sec: Math.max(20, st.settings.chunk_interval_sec ?? 60),
      };
      if (ctrlRef.current) {
        ctrlRef.current.setModel(settingsRef.current.model_id);
        ctrlRef.current.configurePowerSaving({
          idleUnloadSec: settingsRef.current.idle_unload_sec,
          vadEnabled: settingsRef.current.vad_enabled,
          vadThreshold: settingsRef.current.vad_silence_threshold,
        });
      }
      const hasCloud =
        settingsRef.current.cloud_asr_configured &&
        Boolean(settingsRef.current.cloud_asr_provider);
      const wantNative = settingsRef.current.asr_engine === "whisper_cli";
      const hasNative =
        settingsRef.current.has_whisper_cli &&
        settingsRef.current.native_models_installed.includes(
          settingsRef.current.native_whisper_model
        );
      if (hasCloud && (settingsRef.current.asr_engine === "auto" || settingsRef.current.asr_engine === "cloud_byok")) {
        const p = settingsRef.current.cloud_asr_provider;
        setEngineBadge(
          p === "groq" ? "Groq" : p === "openai" ? "OpenAI" : p === "gemini" ? "Gemini" : p === "elevenlabs" ? "ElevenLabs" : "Cloud Pro"
        );
      } else if (wantNative || (settingsRef.current.asr_engine === "auto" && hasNative)) {
        setEngineBadge("whisper.cpp");
      } else {
        setEngineBadge(
          `${settingsRef.current.model_id.split("/").pop() || "whisper-base"} (CPU)`
        );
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

  const clearBgTimers = useCallback(() => {
    if (chunkTimerRef.current !== null) {
      window.clearInterval(chunkTimerRef.current);
      chunkTimerRef.current = null;
    }
    if (tickTimerRef.current !== null) {
      window.clearInterval(tickTimerRef.current);
      tickTimerRef.current = null;
    }
  }, []);

  const publishBgStatus = useCallback(
    (active: boolean, engineLbl?: string) => {
      const words = accumulatedRef.current.trim()
        ? accumulatedRef.current.trim().split(/\s+/).length
        : 0;
      void broadcastRecordBgStatus({
        active,
        paused: pausedRef.current,
        elapsedSec: elapsedRef.current,
        maxMinutes: settingsRef.current.max_recording_minutes || 0,
        chunkCount: chunkCountRef.current,
        wordCount: words,
        engineLabel: engineLbl || engineBadge || "",
        source: "overlay",
        minimized: minimizedRef.current,
        target: "dictate",
      });
    },
    [engineBadge]
  );

  const transcribeOverlayChunk = useCallback(
    async (ctrl: WhisperDictationController, isFinal: boolean) => {
      try {
        const cap = isFinal ? await ctrl.stopAndCollectAudio() : await ctrl.drainChunkAudio();
        if (!cap.pcm || cap.pcm.length < 2400) return { text: "", hyb: null };
        const hyb = await transcribePcmHybrid({
          pcm: cap.pcm,
          wavBase64: cap.wavBase64,
          language: settingsRef.current.language,
          asrEngine: settingsRef.current.asr_engine,
          nativeWhisperModel: settingsRef.current.native_whisper_model,
          hasWhisperCli: settingsRef.current.has_whisper_cli,
          nativeModelsInstalled: settingsRef.current.native_models_installed,
          cloudAsrProvider: settingsRef.current.cloud_asr_provider,
          cloudAsrModel: settingsRef.current.cloud_asr_model,
          cloudAsrConfigured: settingsRef.current.cloud_asr_configured,
          macosSpeechAllowServer: settingsRef.current.macos_speech_allow_server,
          dictionaryHints: settingsRef.current.dictionary_hints,
          contextHint: accumulatedRef.current.slice(-120) || ctxRef.current.in_app_context_hint || "",
          controller: ctrl,
          vadEnabled: settingsRef.current.vad_enabled,
          vadThreshold: settingsRef.current.vad_silence_threshold,
        });
        if (hyb.engineUsed === "cloud_byok") {
          const p = settingsRef.current.cloud_asr_provider;
          setEngineBadge(
            p === "groq" ? "Groq" : p === "openai" ? "OpenAI" : p === "gemini" ? "Gemini" : p === "elevenlabs" ? "ElevenLabs" : "Cloud Pro"
          );
        } else if (hyb.engineUsed === "macos_speech") {
          setEngineBadge("Apple Speech");
        } else if (hyb.engineUsed === "whisper_cli") {
          setEngineBadge("whisper.cpp");
        } else if (hyb.engineUsed === "wasm") {
          setEngineBadge(`${settingsRef.current.model_id.split("/").pop() || "whisper-base"} (CPU)`);
        }
        return { text: hyb.text.trim(), hyb };
      } catch {
        return { text: "", hyb: null };
      }
    },
    []
  );

  const togglePause = useCallback(() => {
    const ctrl = ctrlRef.current;
    if (!ctrl || phaseRef.current !== "recording") return;
    const next = !pausedRef.current;
    ctrl.setPaused(next);
    pausedRef.current = next;
    setPaused(next);
    publishBgStatus(true);
  }, [publishBgStatus]);

  const minimizeOverlay = useCallback(() => {
    minimizedRef.current = true;
    publishBgStatus(phaseRef.current === "recording");
    void setRecordOverlayMinimized(true);
  }, [publishBgStatus]);

  const startDragOverlay = useCallback((e: React.MouseEvent) => {
    if ((e.target as HTMLElement)?.closest("button")) return;
    if (window.__TAURI_INTERNALS__) {
      import("@tauri-apps/api/window")
        .then(({ getCurrentWindow }) => getCurrentWindow().startDragging())
        .catch(() => {});
    }
  }, []);

  const startDictation = useCallback(
    async (context: FocusedAppContextDto) => {
      clearHideTimer();
      clearBgTimers();
      ctxRef.current = context;
      setTargetApp(context.app_name || trRef.current("Aktív alkalmazás", "Active app"));
      if (busyRef.current) return;
      busyRef.current = true;
      setLastSavedText("");
      setSavedToNotesPass(false);
      setPaused(false);
      pausedRef.current = false;
      setChunkCount(0);
      chunkCountRef.current = 0;
      accumulatedRef.current = "";
      setElapsedSec(0);
      elapsedRef.current = 0;
      liveHistoryIdRef.current = null;
      minimizedRef.current = false;
      await loadSettings();
      const ctrl = ctrlRef.current;
      if (!ctrl) {
        busyRef.current = false;
        return;
      }
      try {
        setPhase("recording");
        setStatusText(trRef.current("Figyelek…", "Listening…"));
        if (settingsRef.current.sound_cues) {
          playRecordCue("start");
          await new Promise((r) => window.setTimeout(r, 140));
        }
        await ctrl.startRecording({
          preferredDeviceId: settingsRef.current.preferred_mic || undefined,
          useNativeMacAudio: settingsRef.current.use_native_mac_audio,
        });
        publishBgStatus(true);
        tickTimerRef.current = window.setInterval(() => {
          if (phaseRef.current !== "recording" || pausedRef.current) return;
          elapsedRef.current += 1;
          setElapsedSec(elapsedRef.current);
          publishBgStatus(true);
          const maxMin = settingsRef.current.max_recording_minutes || 0;
          if (maxMin > 0 && elapsedRef.current >= maxMin * 60) {
            void stopAndFinalizeRef.current(true);
          }
        }, 1000);
        const chunkMs = Math.max(20, settingsRef.current.chunk_interval_sec || 60) * 1000;
        chunkTimerRef.current = window.setInterval(() => {
          if (phaseRef.current !== "recording" || pausedRef.current || !ctrlRef.current) return;
          void transcribeOverlayChunk(ctrlRef.current, false).then(({ text }) => {
            if (!text) return;
            chunkCountRef.current += 1;
            setChunkCount(chunkCountRef.current);
            const joined = accumulatedRef.current ? `${accumulatedRef.current} ${text}` : text;
            accumulatedRef.current = joined;
            publishBgStatus(true);
            if (!liveHistoryIdRef.current) {
              void api
                .createRecordPassHistory({
                  asr_text: joined,
                  app_name: ctxRef.current.app_name || "RecordPass",
                  language: settingsRef.current.language,
                  model_id: settingsRef.current.native_whisper_model || settingsRef.current.model_id,
                  apply_formatting: false,
                })
                .then((saved) => {
                  liveHistoryIdRef.current = saved.id;
                })
                .catch(() => {});
            } else {
              void api
                .updateRecordPassHistory(liveHistoryIdRef.current, { edited_text: joined })
                .catch(() => {});
            }
          });
        }, chunkMs);
      } catch (e) {
        clearBgTimers();
        publishBgStatus(false);
        if (settingsRef.current.sound_cues) playRecordCue("error");
        setPhase("error");
        setStatusText(e instanceof Error ? e.message : trRef.current("Mikrofon hiba", "Microphone error"));
        busyRef.current = false;
        hideSoon(2200);
      }
    },
    [clearBgTimers, clearHideTimer, hideSoon, loadSettings, publishBgStatus, transcribeOverlayChunk]
  );

  const stopAndFinalize = useCallback(
    async (forceNotesPass = false) => {
      const ctrl = ctrlRef.current;
      if (!ctrl || phaseRef.current !== "recording") return;
      clearHideTimer();
      clearBgTimers();
      if (settingsRef.current.sound_cues) playRecordCue("stop");
      setPhase("transcribing");
      setStatusText(trRef.current("Átírás…", "Transcribing…"));
      publishBgStatus(false);
      if (minimizedRef.current) {
        minimizedRef.current = false;
        void setRecordOverlayMinimized(false);
      }
      try {
        const { text: tailText, hyb } = await transcribeOverlayChunk(ctrl, true);
        const fullText = [accumulatedRef.current, tailText].filter((s) => s.trim()).join(" ").trim();
        const elapsedMs = hyb?.elapsedMs || 0;
        if (!fullText) {
          setPhase("done");
          setStatusText(
            hyb?.emptyReason === "mic_silent"
              ? trRef.current("Mikrofon néma", "Microphone silent")
              : trRef.current("Üres átírás", "Empty transcript")
          );
          busyRef.current = false;
          hideSoon(1300);
          return;
        }
        const text = fullText;
        const saved = liveHistoryIdRef.current
          ? await api.updateRecordPassHistory(liveHistoryIdRef.current, { edited_text: text })
          : await api.createRecordPassHistory({
              asr_text: text,
              app_name: ctxRef.current.app_name,
              bundle_id: ctxRef.current.bundle_id,
              window_title: ctxRef.current.window_title,
              url: ctxRef.current.browser_url,
              language: settingsRef.current.language,
              model_id: hyb?.modelUsed || settingsRef.current.model_id,
              asr_latency_ms: elapsedMs,
              apply_formatting: true,
            });
        liveHistoryIdRef.current = null;
        accumulatedRef.current = "";
        const outText = saved.edited_text || saved.tone_matched_text || saved.formatted_text || text;
        setLastSavedText(outText);

        // Priority 1: explicit save as new NotesPass note
        if (!forceNotesPass) {
          // Priority 2: direct DOM caret insertion inside SkillPass Space (fixes NotesPass textarea!)
          const tryInApp =
            Boolean(ctxRef.current.in_app_editable_active) &&
            (Boolean(ctxRef.current.is_skillpass_frontmost) || !ctxRef.current.app_name);
          if (tryInApp) {
            const inserted = await insertTextInMainWindow(outText);
            if (inserted) {
              await api.updateRecordPassHistory(saved.id, {
                pasted_text: outText,
                paste_status: "inapp_insert",
                paste_latency_ms: 0,
              });
              if (settingsRef.current.sound_cues) playRecordCue("success");
              setPhase("done");
              setStatusText(trRef.current("Beillesztve!", "Pasted!"));
              hideSoon(1600);
              return;
            }
          }

          // Priority 3: OS auto-paste into external app when editable OR AX role unavailable (Chromium/WKWebView)
          const lowApp = (ctxRef.current.app_name || "").toLowerCase();
          const isDesktopShell =
            lowApp === "finder" || lowApp === "dock" || lowApp === "loginwindow";
          const canAutoPaste =
            settingsRef.current.auto_paste &&
            !isDesktopShell &&
            (Boolean(ctxRef.current.has_focused_text_input) ||
              Boolean(ctxRef.current.ax_role_unknown));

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
              hideSoon(1800);
              return;
            }
          }
        }

        // Priority 4: Fallback or explicit save -> store directly into NotesPass + copy to clipboard
        const noteOk = await saveAsNotesPassNote(outText);
        await navigator.clipboard?.writeText(outText).catch(() => {});
        await api.updateRecordPassHistory(saved.id, {
          pasted_text: outText,
          paste_status: noteOk ? "notespass" : "clipboard_only",
          paste_latency_ms: 0,
        });
        if (settingsRef.current.sound_cues) playRecordCue(noteOk ? "success" : "stop");
        setPhase("done");
        if (forceNotesPass) {
          setStatusText(
            noteOk
              ? trRef.current("NotesPass-ba mentve!", "Saved to NotesPass!")
              : trRef.current("Vágólapra másolva", "Copied to clipboard")
          );
        } else if (!ctxRef.current.has_focused_text_input && !ctxRef.current.in_app_editable_active) {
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
    clearBgTimers();
    ctrlRef.current?.cancelRecording();
    busyRef.current = false;
    setPaused(false);
    pausedRef.current = false;
    publishBgStatus(false);
    setPhase("idle");
    setLastSavedText("");
    setSavedToNotesPass(false);
    void hideRecordOverlay();
  }, [clearBgTimers, clearHideTimer, publishBgStatus]);

  // Mount controller and Tauri overlay listener ONCE to prevent worker recreation/freezing
  useEffect(() => {
    const ctrl = new WhisperDictationController("onnx-community/whisper-base");
    ctrlRef.current = ctrl;
    const unsub = ctrl.subscribe((s) => setDictState(s));

    let unlisten: (() => void) | null = null;
    let unlistenBgCmd: (() => void) | null = null;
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

      import("@tauri-apps/api/event")
        .then(({ listen }) =>
          listen<string>("recordpass-bg-command", (ev) => {
            if (disposed) return;
            const cmd = ev.payload;
            if (cmd === "pause" && !pausedRef.current) {
              togglePause();
            } else if (cmd === "resume" && pausedRef.current) {
              togglePause();
            } else if (cmd === "stop") {
              void stopAndFinalizeRef.current(false);
            } else if (cmd === "show") {
              minimizedRef.current = false;
              void setRecordOverlayMinimized(false);
              publishBgStatus(phaseRef.current === "recording");
            }
          })
        )
        .then((fn) => {
          if (disposed) fn();
          else unlistenBgCmd = fn;
        })
        .catch(() => {});
    } else {
      triggerInitial();
    }

    return () => {
      disposed = true;
      unsub();
      unlisten?.();
      unlistenBgCmd?.();
      clearBgTimers();
      ctrl.dispose();
      ctrlRef.current = null;
    };
  }, []);

  const level = dictState?.audioLevel || 0;
  const dur = elapsedSec || dictState?.durationSec || 0;
  const isBusy = phase === "transcribing" || phase === "polishing";
  const modelShort = settingsRef.current.model_id.split("/").pop() || "whisper-base";

  return (
    <div className="rp-pill-stage">
      <div
        className="rp-pill"
        role="dialog"
        aria-label={tr("RecordPass diktálás", "RecordPass dictation")}
        onMouseDown={startDragOverlay}
      >
        <div
          data-tauri-drag-region=""
          style={{ display: "inline-flex", alignItems: "center", cursor: "grab", opacity: 0.65, paddingRight: 2 }}
          title={tr("Húzd el a lebegő rögzítőt", "Drag floating recorder")}
        >
          <GripHorizontal size={14} />
        </div>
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
              ? `${paused ? tr("Szünet", "Paused") : tr("Diktálás", "Dictating")} · ${formatDurationClock(dur)}${chunkCount > 0 ? ` · #${chunkCount}` : ""}`
              : statusText || tr("RecordPass kész", "RecordPass ready")}
          </div>
          <div className="rp-pill-sub">
            {`${targetApp || tr("Bárhová", "Anywhere")} · ${engineBadge || `${modelShort} (CPU)`}${
              (settingsRef.current.max_recording_minutes || 0) === 0
                ? ""
                : ` · max ${settingsRef.current.max_recording_minutes}m`
            }`}
          </div>
        </div>

        {phase === "recording" && (
          <>
            <button
              type="button"
              className="rp-pill-btn"
              onClick={togglePause}
              title={paused ? tr("Folytatás", "Resume") : tr("Szünet", "Pause")}
              aria-label={paused ? tr("Folytatás", "Resume") : tr("Szünet", "Pause")}
            >
              {paused ? <Play size={12} /> : <Pause size={12} />}
            </button>
            <button
              type="button"
              className="rp-pill-btn"
              onClick={minimizeOverlay}
              title={tr("Háttérbe küldés", "Minimize to background")}
              aria-label={tr("Háttérbe küldés", "Minimize to background")}
            >
              <Minimize2 size={12} />
            </button>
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
