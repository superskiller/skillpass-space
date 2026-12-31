import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  BookOpen,
  Calendar,
  Check,
  Copy,
  Cpu,
  Download,
  ExternalLink,
  FileText,
  History,
  Link2,
  Loader2,
  Mic,
  Minimize2,
  Pause,
  Pin,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Send,
  Settings,
  ShieldCheck,
  Sparkles,
  Square,
  Star,
  StickyNote,
  ThumbsDown,
  ThumbsUp,
  Trash2,
  Users,
  Volume2,
  Wand2,
} from "lucide-react";
import {
  api,
  getMacosSpeechStatus,
  getRecordPassNativePermissions,
  openAccessibilitySettings,
  openDictationSettings,
  pasteTextAnywhere,
  toggleRecordOverlay,
  type MacosSpeechStatusDto,
  type NativeModelDownloadProgressDto,
  type RecordPassCalendarEventDto,
  type RecordPassCpuStatusDto,
  type RecordPassDictionaryDto,
  type RecordPassHistoryDto,
  type RecordPassLinkDto,
  type RecordPassMeetingDto,
  type RecordPassMeetingVersionDto,
  type RecordPassNoteDto,
  type RecordPassNoteVersionDto,
  type RecordPassPermissionsDto,
  type RecordPassPolishDto,
  type RecordPassSettingsDto,
} from "../api/client";
import { useI18n } from "../i18n/I18nContext";
import { AppIconBadge } from "../utils/appIcons";
import { readViewCache, writeViewCache } from "../utils/viewCache";
import {
  ChunkedPcm16kRecorder,
  WHISPER_LANGUAGES,
  WHISPER_MODELS,
  WhisperDictationController,
  emitBgRecordStatus,
  getBgRecordStatus,
  getSharedRecordPassController,
  listAudioInputDevices,
  playRecordCue,
  registerBgRecordActionHandler,
  transcribePcmHybrid,
  type AudioInputDeviceOption,
  type DictationState,
} from "../utils/whisperDictation";
import { formatDurationClock, makeNotesPassTitle, whisperLangToBcp47 } from "../utils/recordpassHelpers";
import { AdvancedDisclosure, MinimalToggleSwitch } from "./AdvancedDisclosure";
import {
  KitEmptyState,
  KitOptionToggleCard,
  KitTruncate,
  KitWizardStepper,
} from "./DesignKit";
import { ModuleSkeleton } from "./ModuleSkeleton";

type RecordPassTab =
  | "dictate"
  | "polish"
  | "dictionary"
  | "scratchpad"
  | "meetings"
  | "links_calendar"
  | "settings";

interface RecordPassViewProps {
  isMobile?: boolean;
  onOpenNotesPass?: () => void;
  onOpenProjectPass?: () => void;
  onOpenTalkPass?: () => void;
  onShowToast?: (msg: string) => void;
}

const CACHE_KEY_STATUS = "recordpass_status_v1";
const CACHE_KEY_HISTORY = "recordpass_history_v1";

const DEFAULT_SETTINGS: RecordPassSettingsDto = {
  model_id: "onnx-community/whisper-base",
  language: "hungarian",
  vad_enabled: true,
  vad_silence_threshold: 0.004,
  idle_unload_sec: 300,
  auto_paste: true,
  restore_clipboard: true,
  sound_cues: true,
  capture_app_context: true,
  capture_browser_url: false,
  default_style: "natural",
  app_style_rules: [],
  retention_days: 90,
  local_only_formatting: true,
  ollama_model: "",
  hotkey_dictate: "Option+Shift+D",
  hotkey_polish: "Option+Shift+P",
  preferred_mic: "",
  wizard_completed: false,
  asr_engine: "auto",
  native_whisper_model: "ggml-large-v3-turbo-q5_0.bin",
  whisper_cli_path: "",
  auto_qa_polish: true,
  qa_ollama_model: "",
  macos_speech_allow_server: false,
  cloud_asr_provider: "",
  cloud_asr_model: "",
  cloud_asr_api_key: "",
  use_native_mac_audio: true,
  max_recording_minutes: 0,
  chunk_interval_sec: 60,
};

const NATIVE_GGML_MODELS = [
  {
    file: "ggml-large-v3-turbo-q5_0.bin",
    labelHu: "Large v3 Turbo Q5 (Ajánlott magyarhoz · Metal/AVX2)",
    labelEn: "Large v3 Turbo Q5 (Best for Hungarian · Metal/AVX2)",
    sizeMb: 574,
    tier: "recommended" as const,
  },
  {
    file: "ggml-small-q5_1.bin",
    labelHu: "Small Q5 (Kiegyensúlyozott · gyors CPU)",
    labelEn: "Small Q5 (Balanced · fast CPU)",
    sizeMb: 190,
    tier: "balanced" as const,
  },
  {
    file: "ggml-base-q5_1.bin",
    labelHu: "Base Q5 (Ultra könnyű · régebbi gépekre)",
    labelEn: "Base Q5 (Ultra-light · older machines)",
    sizeMb: 60,
    tier: "balanced" as const,
  },
];

function fmtTime(ms: number, bcp47: string): string {
  if (!ms) return "—";
  try {
    return new Date(ms).toLocaleString(bcp47);
  } catch {
    return String(ms);
  }
}

export const RecordPassView: React.FC<RecordPassViewProps> = ({
  isMobile = false,
  onOpenNotesPass,
  onOpenProjectPass,
  onOpenTalkPass,
  onShowToast,
}) => {
  const { tr, trf, bcp47 } = useI18n();
  const [tab, setTab] = useState<RecordPassTab>("dictate");
  const [loading, setLoading] = useState<boolean>(() => !readViewCache(CACHE_KEY_STATUS));
  const [status, setStatus] = useState<RecordPassCpuStatusDto | null>(() =>
    readViewCache<RecordPassCpuStatusDto>(CACHE_KEY_STATUS)
  );
  const [perms, setPerms] = useState<RecordPassPermissionsDto | null>(null);
  const [speechStatus, setSpeechStatus] = useState<MacosSpeechStatusDto | null>(null);
  const [modelDownloads, setModelDownloads] = useState<Record<string, NativeModelDownloadProgressDto>>({});
  const [cliPathDraft, setCliPathDraft] = useState("");
  const [installingEngine, setInstallingEngine] = useState(false);
  const [oneClickInstalling, setOneClickInstalling] = useState(false);
  const [lastEngineUsed, setLastEngineUsed] = useState("");
  const [audioDevices, setAudioDevices] = useState<AudioInputDeviceOption[]>([]);
  const [activeCaptureSource, setActiveCaptureSource] = useState<"native_coreaudio" | "webview" | "">("");
  const [cloudKeyDraft, setCloudKeyDraft] = useState("");
  const [cloudModelDraft, setCloudModelDraft] = useState("");
  const [settings, setSettings] = useState<RecordPassSettingsDto>(() =>
    readViewCache<RecordPassCpuStatusDto>(CACHE_KEY_STATUS)?.settings || DEFAULT_SETTINGS
  );
  const [history, setHistory] = useState<RecordPassHistoryDto[]>(
    () => readViewCache<RecordPassHistoryDto[]>(CACHE_KEY_HISTORY) || []
  );
  const [historySearch, setHistorySearch] = useState("");
  const [showRawById, setShowRawById] = useState<Record<string, boolean>>({});
  const [editingHistId, setEditingHistId] = useState<string | null>(null);
  const [editingHistText, setEditingHistText] = useState("");

  // Dictate state
  const ctrlRef = useRef<WhisperDictationController | null>(null);
  const [dictState, setDictState] = useState<DictationState>({
    phase: "idle",
    modelId: "onnx-community/whisper-base",
    readyModelId: "",
    progressPct: 0,
    progressFile: "",
    audioLevel: 0,
    durationSec: 0,
    lastElapsedMs: null,
    errorMsg: "",
  });
  const [quickStyle, setQuickStyle] = useState("auto");
  const [lastDictOutput, setLastDictOutput] = useState("");
  const [recordTarget, setRecordTarget] = useState<"dictate" | "polish" | "note">("dictate");
  const [recPaused, setRecPaused] = useState(false);
  const [recElapsedSec, setRecElapsedSec] = useState(0);
  const [recChunkCount, setRecChunkCount] = useState(0);
  const recPausedRef = useRef(false);
  const recElapsedRef = useRef(0);
  const recChunkCountRef = useRef(0);
  const recChunkTimerRef = useRef<number | null>(null);
  const recTickTimerRef = useRef<number | null>(null);
  const liveOutputRef = useRef("");
  const liveHistIdRef = useRef<string | null>(null);
  const recTargetRef = useRef<"dictate" | "polish" | "note">("dictate");
  useEffect(() => {
    liveOutputRef.current = lastDictOutput;
  }, [lastDictOutput]);
  useEffect(() => {
    recTargetRef.current = recordTarget;
  }, [recordTarget]);

  // Polish state
  const [polishInput, setPolishInput] = useState("");
  const [polishOutput, setPolishOutput] = useState("");
  const [polishPreset, setPolishPreset] = useState("cleanup");
  const [polishCustom, setPolishCustom] = useState("");
  const [polishUseOllama, setPolishUseOllama] = useState(false);
  const [polishHistory, setPolishHistory] = useState<RecordPassPolishDto[]>([]);
  const [polishing, setPolishing] = useState(false);

  // Dictionary state
  const [dictionary, setDictionary] = useState<RecordPassDictionaryDto[]>([]);
  const [dictQuery, setDictQuery] = useState("");
  const [newPhrase, setNewPhrase] = useState("");
  const [newReplacement, setNewReplacement] = useState("");
  const [newIsSnippet, setNewIsSnippet] = useState(false);
  const [newTeamId, setNewTeamId] = useState("");

  // Scratchpad state
  const [notes, setNotes] = useState<RecordPassNoteDto[]>([]);
  const [noteSearch, setNoteSearch] = useState("");
  const [activeNoteId, setActiveNoteId] = useState<string | null>(null);
  const [noteTitle, setNoteTitle] = useState("");
  const [noteContent, setNoteContent] = useState("");
  const [noteVersions, setNoteVersions] = useState<RecordPassNoteVersionDto[]>([]);

  // Meetings state
  const [meetings, setMeetings] = useState<RecordPassMeetingDto[]>([]);
  const [activeMeetingId, setActiveMeetingId] = useState<string | null>(null);
  const [meetingTitle, setMeetingTitle] = useState("");
  const [meetingContent, setMeetingContent] = useState("");
  const [meetingTranscript, setMeetingTranscript] = useState("");
  const [meetingIncludeSys, setMeetingIncludeSys] = useState(false);
  const [meetingRecording, setMeetingRecording] = useState(false);
  const [meetingLevel, setMeetingLevel] = useState(0);
  const [meetingElapsedSec, setMeetingElapsedSec] = useState(0);
  const [meetingVersions, setMeetingVersions] = useState<RecordPassMeetingVersionDto[]>([]);
  const meetingRecRef = useRef<ChunkedPcm16kRecorder | null>(null);
  const meetingIdRef = useRef<string | null>(null);

  // Links & Calendar state
  const [links, setLinks] = useState<RecordPassLinkDto[]>([]);
  const [newLinkUrl, setNewLinkUrl] = useState("");
  const [newLinkTitle, setNewLinkTitle] = useState("");
  const [calEvents, setCalEvents] = useState<RecordPassCalendarEventDto[]>([]);
  const [icsText, setIcsText] = useState("");
  const [newEvtTitle, setNewEvtTitle] = useState("");
  const [newEvtUrl, setNewEvtUrl] = useState("");
  const [wizardStep, setWizardStep] = useState(1);

  const toast = useCallback(
    (msg: string) => {
      onShowToast?.(msg);
    },
    [onShowToast]
  );

  const refreshAll = useCallback(async () => {
    try {
      const [st, pr, hist, pol, dict, nts, mtgs, lnks, cals] = await Promise.all([
        api.getRecordPassStatus(),
        getRecordPassNativePermissions(),
        api.listRecordPassHistory("", 100),
        api.listRecordPassPolish(50),
        api.listRecordPassDictionary(""),
        api.listRecordPassNotes(""),
        api.listRecordPassMeetings(""),
        api.listRecordPassLinks(),
        api.listRecordPassCalendar(),
      ]);
      setStatus(st);
      setSettings(st.settings);
      setCliPathDraft(st.settings.whisper_cli_path || "");
      setCloudModelDraft(st.settings.cloud_asr_model || "");
      setPerms(pr);
      void getMacosSpeechStatus(whisperLangToBcp47(st.settings.language)).then(setSpeechStatus);
      void listAudioInputDevices().then(setAudioDevices);
      setHistory(hist);
      setPolishHistory(pol);
      setDictionary(dict);
      setNotes(nts);
      setMeetings(mtgs);
      setLinks(lnks);
      setCalEvents(cals);
      writeViewCache(CACHE_KEY_STATUS, st);
      writeViewCache(CACHE_KEY_HISTORY, hist);
      if (ctrlRef.current) {
        ctrlRef.current.setModel(st.settings.model_id);
        ctrlRef.current.configurePowerSaving({
          idleUnloadSec: st.settings.idle_unload_sec,
          vadEnabled: st.settings.vad_enabled,
          vadThreshold: st.settings.vad_silence_threshold,
        });
      }
    } catch (e) {
      toast(e instanceof Error ? e.message : tr("Nem sikerült betölteni a RecordPass adatokat.", "Failed to load RecordPass data."));
    } finally {
      setLoading(false);
    }
  }, [toast, tr]);

  useEffect(() => {
    // Shared singleton controller so recording continues when user navigates to other modules
    const ctrl = getSharedRecordPassController(settings.model_id);
    ctrlRef.current = ctrl;
    const unsub = ctrl.subscribe((s) => setDictState(s));
    const existingBg = getBgRecordStatus();
    if (existingBg.active && existingBg.source === "view") {
      setRecPaused(existingBg.paused);
      recPausedRef.current = existingBg.paused;
      setRecElapsedSec(existingBg.elapsedSec);
      recElapsedRef.current = existingBg.elapsedSec;
      setRecChunkCount(existingBg.chunkCount);
      recChunkCountRef.current = existingBg.chunkCount;
    }
    void refreshAll();
    return () => {
      unsub();
      if (recChunkTimerRef.current !== null) {
        window.clearInterval(recChunkTimerRef.current);
        recChunkTimerRef.current = null;
      }
      if (recTickTimerRef.current !== null) {
        window.clearInterval(recTickTimerRef.current);
        recTickTimerRef.current = null;
      }
      // Do NOT dispose shared controller while recording so background capture keeps running!
      if (ctrl.getState().phase !== "recording") {
        meetingRecRef.current?.stop();
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const persistSettings = useCallback(
    async (patch: Partial<RecordPassSettingsDto>) => {
      const next = { ...settings, ...patch };
      setSettings(next);
      try {
        const saved = await api.saveRecordPassSettings(next);
        setSettings(saved);
        ctrlRef.current?.setModel(saved.model_id);
        ctrlRef.current?.configurePowerSaving({
          idleUnloadSec: saved.idle_unload_sec,
          vadEnabled: saved.vad_enabled,
          vadThreshold: saved.vad_silence_threshold,
        });
        toast(tr("Beállítások mentve.", "Settings saved."));
      } catch (e) {
        toast(e instanceof Error ? e.message : tr("Mentési hiba.", "Save failed."));
      }
    },
    [settings, toast, tr]
  );

  const formatCloudLabel = useCallback((provider?: string) => {
    const p = (provider || "").toLowerCase();
    if (p === "groq") return "Groq Pro";
    if (p === "openai") return "OpenAI Pro";
    if (p === "gemini") return "Gemini Pro";
    if (p === "elevenlabs") return "ElevenLabs Pro";
    return "Cloud Pro";
  }, []);

  const resolvedEngineInfo = useMemo(() => {
    const req = (settings.asr_engine || "auto").toLowerCase();
    const nativeFile = settings.native_whisper_model || "ggml-large-v3-turbo-q5_0.bin";
    const hasNative = Boolean(
      status?.has_whisper_cli && (status.native_models_installed || []).includes(nativeFile)
    );
    const hasCloud = Boolean(
      status?.cloud_asr_configured && (status.cloud_asr_provider || settings.cloud_asr_provider)
    );
    const speechReady = Boolean(
      speechStatus?.on_device || (settings.macos_speech_allow_server && speechStatus?.available)
    );
    if (hasCloud && (req === "auto" || req === "cloud_byok")) {
      const lbl = formatCloudLabel(status?.cloud_asr_provider || settings.cloud_asr_provider);
      return {
        label: lbl,
        sub: settings.cloud_asr_model || tr("BYOK felhős HD", "BYOK Cloud HD"),
        isFallbackWasm: false,
      };
    }
    if (hasNative && (req === "auto" || req === "whisper_cli")) {
      return {
        label: nativeFile.replace("ggml-", "").replace(".bin", ""),
        sub: "whisper.cpp · Metal / AVX2",
        isFallbackWasm: false,
      };
    }
    if (speechReady && (req === "auto" || req === "macos_speech")) {
      return {
        label: "Apple Speech",
        sub: speechStatus?.on_device
          ? trf("Offline ({0})", "On-device ({0})", [speechStatus?.locale || ""])
          : trf("Rendszer-diktálás ({0})", "System dictation ({0})", [speechStatus?.locale || ""]),
        isFallbackWasm: false,
      };
    }
    return {
      label: settings.model_id.split("/").pop() || "whisper-base",
      sub: tr("WASM CPU fallback (alacsony magyar pontosság)", "WASM CPU fallback (low accuracy)"),
      isFallbackWasm: true,
    };
  }, [formatCloudLabel, settings, speechStatus, status, tr, trf]);

  const startNativeModelDownload = useCallback(
    async (modelFile: string, sizeMb: number) => {
      try {
        await api.downloadRecordPassNativeModel({
          model_file: modelFile,
          allow_hf_fallback: true,
        });
        setModelDownloads((prev) => ({
          ...prev,
          [modelFile]: {
            model_file: modelFile,
            status: "downloading",
            bytes_downloaded: 0,
            total_bytes: sizeMb * 1024 * 1024,
            pct: 0,
            source: "eu_cosmos",
          },
        }));
        const poll = window.setInterval(() => {
          void api
            .getRecordPassNativeModelProgress()
            .then((res) => {
              const hit = res.downloads.find((d) => d.model_file === modelFile);
              if (!hit) return;
              setModelDownloads((p) => ({ ...p, [modelFile]: hit }));
              if (hit.status === "done" || hit.status === "error") {
                window.clearInterval(poll);
                if (hit.status === "done") {
                  toast(tr("Natív modell letöltve!", "Native model downloaded!"));
                  void refreshAll();
                } else {
                  toast(hit.error || tr("Letöltési hiba.", "Download failed."));
                }
              }
            })
            .catch(() => window.clearInterval(poll));
        }, 1200);
      } catch (err) {
        toast(err instanceof Error ? err.message : tr("Letöltési hiba.", "Download failed."));
      }
    },
    [refreshAll, toast, tr]
  );

  const handleOneClickHdSetup = useCallback(async () => {
    setOneClickInstalling(true);
    try {
      if (!status?.has_whisper_cli && !isMobile) {
        const res = await api.installRecordPassNativeEngine();
        toast(res.detail);
      }
      const targetModel = "ggml-large-v3-turbo-q5_0.bin";
      if (!(status?.native_models_installed || []).includes(targetModel)) {
        await startNativeModelDownload(targetModel, 574);
      }
      await persistSettings({ native_whisper_model: targetModel, asr_engine: "auto" });
      await refreshAll();
    } catch (e) {
      toast(e instanceof Error ? e.message : tr("Telepítési hiba.", "Install failed."));
    } finally {
      setOneClickInstalling(false);
    }
  }, [isMobile, persistSettings, refreshAll, startNativeModelDownload, status, toast, tr]);

  const clearLongRecTimers = useCallback(() => {
    if (recChunkTimerRef.current !== null) {
      window.clearInterval(recChunkTimerRef.current);
      recChunkTimerRef.current = null;
    }
    if (recTickTimerRef.current !== null) {
      window.clearInterval(recTickTimerRef.current);
      recTickTimerRef.current = null;
    }
  }, []);

  const syncBgBar = useCallback(
    (active: boolean) => {
      const words = liveOutputRef.current.trim()
        ? liveOutputRef.current.trim().split(/\s+/).length
        : 0;
      emitBgRecordStatus({
        active,
        paused: recPausedRef.current,
        elapsedSec: recElapsedRef.current,
        maxMinutes: settings.max_recording_minutes || 0,
        chunkCount: recChunkCountRef.current,
        wordCount: words,
        engineLabel: resolvedEngineInfo.label,
        source: "view",
        minimized: false,
        target: recTargetRef.current,
      });
    },
    [resolvedEngineInfo.label, settings.max_recording_minutes]
  );

  const transcribeViewChunk = useCallback(
    async (ctrl: WhisperDictationController, isFinal: boolean) => {
      const cap = isFinal ? await ctrl.stopAndCollectAudio() : await ctrl.drainChunkAudio();
      if (!cap.pcm || cap.pcm.length < 2400) {
        return { text: "", hyb: null };
      }
      const hyb = await transcribePcmHybrid({
        pcm: cap.pcm,
        wavBase64: cap.wavBase64,
        language: settings.language,
        asrEngine: settings.asr_engine || "auto",
        nativeWhisperModel: settings.native_whisper_model || "ggml-large-v3-turbo-q5_0.bin",
        hasWhisperCli: Boolean(status?.has_whisper_cli),
        nativeModelsInstalled: status?.native_models_installed || [],
        cloudAsrProvider: status?.cloud_asr_provider || settings.cloud_asr_provider || "",
        cloudAsrModel: settings.cloud_asr_model || "",
        cloudAsrConfigured: Boolean(status?.cloud_asr_configured),
        macosSpeechAllowServer: Boolean(settings.macos_speech_allow_server),
        dictionaryHints: dictionary
          .filter((d) => !d.is_deleted && d.replacement.trim())
          .slice(0, 30)
          .map((d) => d.replacement.trim()),
        contextHint: liveOutputRef.current.slice(-120),
        controller: ctrl,
        vadEnabled: settings.vad_enabled,
        vadThreshold: settings.vad_silence_threshold,
      });
      if (hyb.engineUsed !== "none") {
        setLastEngineUsed(
          hyb.engineUsed === "cloud_byok"
            ? formatCloudLabel(status?.cloud_asr_provider || settings.cloud_asr_provider)
            : hyb.engineUsed === "macos_speech"
              ? "Apple Speech"
              : hyb.engineUsed === "whisper_cli"
                ? "whisper.cpp"
                : "WASM CPU"
        );
      }
      return { text: hyb.text.trim(), hyb };
    },
    [dictionary, formatCloudLabel, settings, status]
  );

  const handleTogglePauseDictation = useCallback(() => {
    const ctrl = ctrlRef.current;
    if (!ctrl || dictState.phase !== "recording") return;
    const next = !recPausedRef.current;
    ctrl.setPaused(next);
    recPausedRef.current = next;
    setRecPaused(next);
    syncBgBar(true);
  }, [dictState.phase, syncBgBar]);

  const stopDictationRef = useRef<(target: "dictate" | "polish" | "note") => Promise<void>>(async () => {});

  const handleDictateToggle = async (target: "dictate" | "polish" | "note") => {
    const ctrl = ctrlRef.current;
    if (!ctrl) return;
    if (dictState.phase === "recording") {
      clearLongRecTimers();
      if (settings.sound_cues) playRecordCue("stop");
      try {
        const { text: tailText, hyb } = await transcribeViewChunk(ctrl, true);
        setActiveCaptureSource("");
        setRecPaused(false);
        recPausedRef.current = false;
        syncBgBar(false);
        if (!tailText && recChunkCountRef.current === 0) {
          if (hyb?.emptyReason === "mic_silent") {
            toast(
              tr(
                "A mikrofon nem adott hangjelet — ellenőrizd a mikrofonválasztást és a rendszerengedélyt.",
                "Microphone signal was silent — check selected microphone and OS permissions."
              )
            );
          } else {
            toast(
              tr(
                "A felismerő üres szöveget adott vissza — próbáld újra vagy válts HD motorra.",
                "The recognizer returned empty text — try again or switch to an HD engine."
              )
            );
          }
          return;
        }
        const text = tailText;
        if (target === "polish") {
          if (text) setPolishInput((prev) => (prev ? `${prev} ${text}` : text));
          if (settings.sound_cues) playRecordCue("success");
          return;
        }
        if (target === "note") {
          if (text) setNoteContent((prev) => (prev ? `${prev}\n${text}` : text));
          if (settings.sound_cues) playRecordCue("success");
          return;
        }
        const finalText = recChunkCountRef.current > 0
          ? [liveOutputRef.current, text].filter((s) => s.trim()).join(" ").trim()
          : text;
        if (!finalText) return;
        const saved = liveHistIdRef.current
          ? await api.updateRecordPassHistory(liveHistIdRef.current, { edited_text: finalText })
          : await api.createRecordPassHistory({
              asr_text: finalText,
              app_name: "RecordPass",
              language: settings.language,
              model_id: hyb?.modelUsed || settings.model_id,
              style_preset: quickStyle,
              asr_latency_ms: hyb?.elapsedMs || 0,
              apply_formatting: true,
            });
        liveHistIdRef.current = null;
        const formatted = saved.edited_text || saved.tone_matched_text || saved.formatted_text || finalText;
        setLastDictOutput(formatted);
        liveOutputRef.current = formatted;
        setHistory((prev) => [saved, ...prev.filter((x) => x.id !== saved.id)]);
        await navigator.clipboard?.writeText(formatted).catch(() => {});
        if (settings.sound_cues) playRecordCue("success");
        toast(tr("Szöveg átírva és vágólapra másolva!", "Transcribed and copied to clipboard!"));
      } catch (e) {
        setActiveCaptureSource("");
        syncBgBar(false);
        if (settings.sound_cues) playRecordCue("error");
        toast(e instanceof Error ? e.message : tr("Átírási hiba.", "Transcription error."));
      }
      return;
    }
    setRecordTarget(target);
    recTargetRef.current = target;
    setRecPaused(false);
    recPausedRef.current = false;
    setRecElapsedSec(0);
    recElapsedRef.current = 0;
    setRecChunkCount(0);
    recChunkCountRef.current = 0;
    liveHistIdRef.current = null;
    clearLongRecTimers();
    try {
      if (settings.sound_cues) {
        playRecordCue("start");
        await new Promise((r) => window.setTimeout(r, 140));
      }
      const src = await ctrl.startRecording({
        preferredDeviceId: settings.preferred_mic || undefined,
        useNativeMacAudio: settings.use_native_mac_audio !== false,
      });
      setActiveCaptureSource(src);
      void listAudioInputDevices().then(setAudioDevices);
      syncBgBar(true);
      recTickTimerRef.current = window.setInterval(() => {
        if (recPausedRef.current) return;
        recElapsedRef.current += 1;
        setRecElapsedSec(recElapsedRef.current);
        syncBgBar(true);
        const maxMin = settings.max_recording_minutes || 0;
        if (maxMin > 0 && recElapsedRef.current >= maxMin * 60) {
          toast(tr("Elérted a beállított időkorlátot — felvétel mentése…", "Configured recording limit reached — saving…"));
          void stopDictationRef.current(recTargetRef.current);
        }
      }, 1000);
      const chunkMs = Math.max(20, settings.chunk_interval_sec || 60) * 1000;
      recChunkTimerRef.current = window.setInterval(() => {
        if (recPausedRef.current || !ctrlRef.current) return;
        void transcribeViewChunk(ctrlRef.current, false).then(({ text }) => {
          if (!text) return;
          recChunkCountRef.current += 1;
          setRecChunkCount(recChunkCountRef.current);
          if (recTargetRef.current === "polish") {
            setPolishInput((prev) => (prev ? `${prev} ${text}` : text));
          } else if (recTargetRef.current === "note") {
            setNoteContent((prev) => (prev ? `${prev}\n${text}` : text));
          } else {
            const joined = liveOutputRef.current ? `${liveOutputRef.current} ${text}` : text;
            liveOutputRef.current = joined;
            setLastDictOutput(joined);
            if (!liveHistIdRef.current) {
              void api
                .createRecordPassHistory({
                  asr_text: joined,
                  app_name: "RecordPass",
                  language: settings.language,
                  model_id: settings.native_whisper_model || settings.model_id,
                  style_preset: quickStyle,
                  apply_formatting: false,
                })
                .then((saved) => {
                  liveHistIdRef.current = saved.id;
                  setHistory((prev) => [saved, ...prev]);
                })
                .catch(() => {});
            } else {
              void api
                .updateRecordPassHistory(liveHistIdRef.current, { edited_text: joined })
                .then((upd) => {
                  setHistory((prev) => prev.map((x) => (x.id === upd.id ? upd : x)));
                })
                .catch(() => {});
            }
          }
          syncBgBar(true);
        });
      }, chunkMs);
    } catch (e) {
      clearLongRecTimers();
      syncBgBar(false);
      setActiveCaptureSource("");
      if (settings.sound_cues) playRecordCue("error");
      toast(e instanceof Error ? e.message : tr("Mikrofon engedély szükséges.", "Microphone permission required."));
    }
  };

  useEffect(() => {
    stopDictationRef.current = (t) => handleDictateToggle(t);
    registerBgRecordActionHandler((cmd) => {
      if (cmd === "pause" && !recPausedRef.current) handleTogglePauseDictation();
      else if (cmd === "resume" && recPausedRef.current) handleTogglePauseDictation();
      else if (cmd === "stop") void stopDictationRef.current(recTargetRef.current);
    });
    return () => {
      if (!ctrlRef.current || ctrlRef.current.getState().phase !== "recording") {
        registerBgRecordActionHandler(null);
      }
    };
  });

  const handleRunPolish = async () => {
    if (!polishInput.trim()) return;
    setPolishing(true);
    try {
      const res = await api.createRecordPassPolish({
        initial_text: polishInput,
        app_name: "RecordPass",
        prompt_name: polishPreset,
        instruction: polishCustom,
        use_ollama: polishUseOllama && Boolean(settings.ollama_model),
        ollama_model: settings.ollama_model,
      });
      setPolishOutput(res.polished_text);
      setPolishHistory((prev) => [res, ...prev]);
      toast(tr("Szöveg javítva!", "Text polished!"));
    } catch (e) {
      toast(e instanceof Error ? e.message : tr("Polish hiba.", "Polish error."));
    } finally {
      setPolishing(false);
    }
  };

  const handleAddDict = async () => {
    if (!newPhrase.trim() || !newReplacement.trim()) return;
    try {
      const item = await api.upsertRecordPassDictionary({
        phrase: newPhrase.trim(),
        replacement: newReplacement.trim(),
        is_snippet: newIsSnippet,
        team_dictionary_id: newTeamId.trim(),
      });
      setDictionary((prev) => [item, ...prev.filter((d) => d.id !== item.id)]);
      setNewPhrase("");
      setNewReplacement("");
      toast(tr("Szótár bejegyzés mentve.", "Dictionary entry saved."));
    } catch (e) {
      toast(e instanceof Error ? e.message : tr("Hiba a mentéskor.", "Failed to save."));
    }
  };

  const activeNote = useMemo(
    () => notes.find((n) => n.id === activeNoteId) || null,
    [notes, activeNoteId]
  );

  const selectNote = async (n: RecordPassNoteDto) => {
    setActiveNoteId(n.id);
    setNoteTitle(n.title);
    setNoteContent(n.content);
    try {
      setNoteVersions(await api.listRecordPassNoteVersions(n.id));
    } catch {
      setNoteVersions([]);
    }
  };

  const handleSaveNote = async (finalize = false) => {
    if (!noteTitle.trim() && !noteContent.trim()) return;
    try {
      if (activeNoteId) {
        const updated = await api.updateRecordPassNote(activeNoteId, {
          title: noteTitle,
          content: noteContent,
          finalized: finalize ? true : undefined,
        });
        setNotes((prev) => prev.map((x) => (x.id === updated.id ? updated : x)));
        setNoteVersions(await api.listRecordPassNoteVersions(updated.id));
        toast(tr("Jegyzet frissítve.", "Note updated."));
      } else {
        const created = await api.createRecordPassNote({
          title: noteTitle,
          content: noteContent,
        });
        setNotes((prev) => [created, ...prev]);
        setActiveNoteId(created.id);
        setNoteVersions(await api.listRecordPassNoteVersions(created.id));
        toast(tr("Scratchpad jegyzet létrehozva.", "Scratchpad note created."));
      }
    } catch (e) {
      toast(e instanceof Error ? e.message : tr("Jegyzet mentési hiba.", "Note save failed."));
    }
  };

  const activeMeeting = useMemo(
    () => meetings.find((m) => m.id === activeMeetingId) || null,
    [meetings, activeMeetingId]
  );

  const selectMeeting = async (m: RecordPassMeetingDto) => {
    setActiveMeetingId(m.id);
    setMeetingTitle(m.title);
    setMeetingContent(m.content);
    setMeetingTranscript(m.refined_transcript || m.live_transcript);
    try {
      setMeetingVersions(await api.listRecordPassMeetingVersions(m.id));
    } catch {
      setMeetingVersions([]);
    }
  };

  const handleToggleMeetingRecord = async () => {
    const runChunk = async (pcm: Float32Array) => {
      if (!ctrlRef.current) return "";
      const hyb = await transcribePcmHybrid({
        pcm,
        language: settings.language,
        asrEngine: settings.asr_engine || "auto",
        nativeWhisperModel: settings.native_whisper_model || "ggml-large-v3-turbo-q5_0.bin",
        hasWhisperCli: Boolean(status?.has_whisper_cli),
        nativeModelsInstalled: status?.native_models_installed || [],
        cloudAsrProvider: status?.cloud_asr_provider || settings.cloud_asr_provider || "",
        cloudAsrModel: settings.cloud_asr_model || "",
        cloudAsrConfigured: Boolean(status?.cloud_asr_configured),
        macosSpeechAllowServer: Boolean(settings.macos_speech_allow_server),
        dictionaryHints: dictionary
          .filter((d) => !d.is_deleted && d.replacement.trim())
          .slice(0, 30)
          .map((d) => d.replacement.trim()),
        controller: ctrlRef.current,
        vadEnabled: settings.vad_enabled,
        vadThreshold: settings.vad_silence_threshold,
      });
      return hyb.text;
    };

    if (meetingRecording) {
      const rem = meetingRecRef.current?.flushAndStop();
      setMeetingRecording(false);
      setMeetingLevel(0);
      if (rem && rem.length > 3200 && ctrlRef.current && meetingIdRef.current) {
        try {
          const text = await runChunk(rem);
          if (text.trim()) {
            const stamp = formatDurationClock(meetingElapsedSec);
            setMeetingTranscript((prev) => {
              const next = `${prev}${prev ? "\n" : ""}[${stamp}] ${text.trim()}`;
              if (meetingIdRef.current) {
                void api.updateRecordPassMeeting(meetingIdRef.current, { live_transcript: next });
              }
              return next;
            });
          }
        } catch {
          // ignore trailing chunk error
        }
      }
      toast(tr("Meeting felvétel leállítva.", "Meeting recording stopped."));
      return;
    }

    try {
      let targetId = activeMeetingId;
      if (!targetId) {
        const created = await api.createRecordPassMeeting({
          title: meetingTitle.trim() || tr("Új meeting", "New meeting"),
          content: meetingContent,
          source_mode: meetingIncludeSys ? "mic_and_system" : "mic_only",
        });
        setMeetings((prev) => [created, ...prev]);
        setActiveMeetingId(created.id);
        setMeetingTitle(created.title);
        targetId = created.id;
      }
      meetingIdRef.current = targetId;
      const rec = new ChunkedPcm16kRecorder();
      meetingRecRef.current = rec;
      const { gotSystemAudio } = await rec.start({
        includeSystemAudio: meetingIncludeSys,
        chunkSeconds: 15,
        onMeter: (lv, sec) => {
          setMeetingLevel(lv);
          setMeetingElapsedSec(sec);
        },
        onChunk: (pcm, sec) => {
          void runChunk(pcm).then((text) => {
            if (!text.trim()) return;
            const stamp = formatDurationClock(sec);
            setMeetingTranscript((prev) => {
              const next = `${prev}${prev ? "\n" : ""}[${stamp}] ${text.trim()}`;
              if (meetingIdRef.current) {
                void api
                  .updateRecordPassMeeting(meetingIdRef.current, {
                    live_transcript: next,
                    duration_ms: sec * 1000,
                  })
                  .then((updated) => {
                    setMeetings((ms) => ms.map((x) => (x.id === updated.id ? updated : x)));
                  })
                  .catch(() => {});
              }
              return next;
            });
          });
        },
      });
      setMeetingRecording(true);
      toast(
        gotSystemAudio
          ? tr("Rögzítés aktív (Mikrofon + Rendszerhang).", "Recording active (Mic + System audio).")
          : tr("Rögzítés aktív (Csak mikrofon, 15 mp chunk).", "Recording active (Mic only, 15 s chunks).")
      );
    } catch (e) {
      toast(e instanceof Error ? e.message : tr("Nem sikerült indítani a felvételt.", "Could not start recording."));
    }
  };

  const handleDownloadMeetingMd = (m: RecordPassMeetingDto) => {
    const md = [
      `# ${m.title}`,
      "",
      m.summary ? `## Összefoglaló\n${m.summary}\n` : "",
      m.action_items.length
        ? `## Teendők\n${m.action_items.map((a) => `- [${a.done ? "x" : " "}] ${a.text}`).join("\n")}\n`
        : "",
      m.content ? `## Jegyzetek\n${m.content}\n` : "",
      `## Transzkript\n${m.refined_transcript || m.live_transcript || ""}`,
    ].join("\n");
    const blob = new Blob([md], { type: "text/markdown;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${m.title.replace(/[^a-zA-Z0-9_-]+/g, "_") || "meeting"}.md`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleExportJson = async () => {
    try {
      const data = await api.exportRecordPassAll();
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `recordpass-export-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      URL.revokeObjectURL(url);
      toast(tr("Export letöltve (JSON).", "Export downloaded (JSON)."));
    } catch (e) {
      toast(e instanceof Error ? e.message : tr("Export hiba.", "Export failed."));
    }
  };

  const mcpSnippet = useMemo(
    () =>
      JSON.stringify(
        {
          mcpServers: {
            "skillpass-recordpass": {
              url: status?.mcp_http_url || "http://127.0.0.1:47832/mcp",
              transport: "http-jsonrpc",
            },
          },
        },
        null,
        2
      ),
    [status?.mcp_http_url]
  );

  const filteredHistory = useMemo(() => {
    const q = historySearch.trim().toLowerCase();
    if (!q) return history;
    return history.filter(
      (h) =>
        h.asr_text.toLowerCase().includes(q) ||
        h.formatted_text.toLowerCase().includes(q) ||
        h.app_name.toLowerCase().includes(q)
    );
  }, [history, historySearch]);

  const filteredDict = useMemo(() => {
    const q = dictQuery.trim().toLowerCase();
    if (!q) return dictionary;
    return dictionary.filter(
      (d) => d.phrase.toLowerCase().includes(q) || d.replacement.toLowerCase().includes(q)
    );
  }, [dictionary, dictQuery]);

  const filteredNotes = useMemo(() => {
    const q = noteSearch.trim().toLowerCase();
    if (!q) return notes;
    return notes.filter((n) => n.searchable_content.includes(q));
  }, [notes, noteSearch]);

  const tabs: Array<{ id: RecordPassTab; label: string; icon: React.ReactNode }> = [
    { id: "dictate", label: tr("Diktálás", "Dictate"), icon: <Mic size={14} /> },
    { id: "polish", label: tr("Polish", "Polish"), icon: <Wand2 size={14} /> },
    { id: "dictionary", label: tr("Szótár", "Dictionary"), icon: <BookOpen size={14} /> },
    { id: "scratchpad", label: tr("Scratchpad", "Scratchpad"), icon: <FileText size={14} /> },
    { id: "meetings", label: tr("Meetingek", "Meetings"), icon: <Users size={14} /> },
    { id: "links_calendar", label: tr("Linkek & MCP", "Links & MCP"), icon: <Link2 size={14} /> },
    { id: "settings", label: tr("Beállítások", "Settings"), icon: <Settings size={14} /> },
  ];

  const polishPresets = [
    { id: "cleanup", label: tr("Tisztítás", "Clean up") },
    { id: "concise", label: tr("Rövidítés", "Concise") },
    { id: "email", label: tr("E-mail stílus", "Formal email") },
    { id: "bullets", label: tr("Pontokba szedés", "Bullets") },
    { id: "slack", label: tr("Chat stílus", "Chat tone") },
    { id: "grammar", label: tr("Helyesírás", "Grammar") },
    { id: "custom", label: tr("Egyedi prompt", "Custom") },
  ];

  if (loading && !status) {
    return (
      <div className="superapp-view rp-shell">
        <div className="rp-scroll">
          <ModuleSkeleton />
        </div>
      </div>
    );
  }

  return (
    <div className="superapp-view rp-shell">
      <div className="rp-scroll">
        <div className="sp-mod-header" style={{ marginBottom: 14 }}>
          <div className="sp-mod-title-group">
            <AppIconBadge appId="recordpass" size="lg" />
            <div style={{ minWidth: 0 }}>
              <h2 style={{ margin: 0, fontSize: 20 }}>{"RecordPass"}</h2>
              <div style={{ fontSize: 12.5, color: "var(--muted)" }}>
                {tr(
                  "CPU-első helyi diktálás bárhol, szöveg Polish, szótár, meeting rögzítő és privát MCP",
                  "CPU-first local dictation anywhere, text Polish, dictionary, meeting recorder & private MCP"
                )}
              </div>
            </div>
          </div>

          <div className="sp-toolbar-wrap">
            {!isMobile && (
              <button
                type="button"
                className="btn-sm primary"
                onClick={() => void toggleRecordOverlay("dictate")}
              >
                <Mic size={14} />
                <span>{trf("Diktálás bárhol ({0})", "Dictate anywhere ({0})", [settings.hotkey_dictate])}</span>
              </button>
            )}
            <button type="button" className="btn-sm" onClick={() => void refreshAll()}>
              <RefreshCw size={13} />
              <span>{tr("Frissítés", "Refresh")}</span>
            </button>
          </div>
        </div>

        <div className="sp-pill-tabs" style={{ marginBottom: 14, flexWrap: "wrap" }}>
          {tabs.map((t) => (
            <button
              key={t.id}
              type="button"
              className={`sp-pill-tab${tab === t.id ? " active" : ""}`}
              onClick={() => setTab(t.id)}
            >
              {t.icon}
              <span>{t.label}</span>
            </button>
          ))}
        </div>

        {/* Summary KPI row */}
        <div className="rp-header-stats">
          <div className="rp-stat-card accent-emerald">
            <div className="rp-stat-label">{tr("Aktív ASR motor", "Active ASR engine")}</div>
            <div className="rp-stat-value" style={{ fontSize: 14 }}>
              <KitTruncate text={resolvedEngineInfo.label} />
            </div>
            <div className="rp-stat-sub">
              {lastEngineUsed ? `${lastEngineUsed} · ${resolvedEngineInfo.sub}` : resolvedEngineInfo.sub}
            </div>
          </div>
          <div className="rp-stat-card">
            <div className="rp-stat-label">{tr("Diktálások", "Dictations")}</div>
            <div className="rp-stat-value">{status?.metrics.total_dictations ?? history.length}</div>
            <div className="rp-stat-sub">{trf("{0} szó", "{0} words", [status?.metrics.total_words ?? 0])}</div>
          </div>
          <div className="rp-stat-card accent-blue">
            <div className="rp-stat-label">{tr("Szótár & Snippet", "Dictionary & Snippets")}</div>
            <div className="rp-stat-value">{status?.metrics.total_dictionary_entries ?? dictionary.length}</div>
            <div className="rp-stat-sub">{trf("{0} Polish művelet", "{0} Polish runs", [status?.metrics.total_polish ?? polishHistory.length])}</div>
          </div>
          <div className="rp-stat-card accent-violet">
            <div className="rp-stat-label">{tr("Meeting & Jegyzet", "Meetings & Notes")}</div>
            <div className="rp-stat-value">{(status?.metrics.total_meetings ?? meetings.length) + (status?.metrics.total_notes ?? notes.length)}</div>
            <div className="rp-stat-sub">
              {perms?.accessibility_granted
                ? tr("Auto-beillesztés kész", "Auto-paste ready")
                : tr("Vágólap mód", "Clipboard mode")}
            </div>
          </div>
        </div>

        {/* TAB 1: DICTATE & HISTORY */}
        {tab === "dictate" && (
          <>
            <div className="rp-card accent-rose">
              <div className="rp-card-head">
                <div className="rp-card-title">
                  <Mic size={16} color="#e11d48" />
                  <span>{tr("Gyors diktálás (helyi CPU Whisper)", "Quick dictation (local CPU Whisper)")}</span>
                </div>
                <div className="sp-toolbar-wrap">
                  {audioDevices.length > 0 && (
                    <select
                      className="rp-select"
                      style={{ maxWidth: 190 }}
                      value={settings.preferred_mic || ""}
                      onChange={(e) => void persistSettings({ preferred_mic: e.target.value })}
                      aria-label={tr("Mikrofon", "Microphone")}
                    >
                      <option value="">
                        {speechStatus?.supported_platform && settings.use_native_mac_audio !== false
                          ? tr("Rendszer (CoreAudio)", "System (CoreAudio)")
                          : tr("Alapértelmezett mikrofon", "Default microphone")}
                      </option>
                      {audioDevices.map((d) => (
                        <option key={d.deviceId} value={d.deviceId}>
                          {d.label}
                        </option>
                      ))}
                    </select>
                  )}
                  <select
                    className="rp-select"
                    value={settings.language}
                    onChange={(e) => void persistSettings({ language: e.target.value })}
                    aria-label={tr("Nyelv", "Language")}
                  >
                    {WHISPER_LANGUAGES.map((l) => (
                      <option key={l.code} value={l.code}>
                        {l.label}
                      </option>
                    ))}
                  </select>
                  <select
                    className="rp-select"
                    value={quickStyle}
                    onChange={(e) => setQuickStyle(e.target.value)}
                    aria-label={tr("Stílus", "Style")}
                  >
                    <option value="auto">{tr("Auto (app alapján)", "Auto (per app)")}</option>
                    <option value="natural">{tr("Természetes", "Natural")}</option>
                    <option value="formal_email">{tr("Hivatalos e-mail", "Formal email")}</option>
                    <option value="developer">{tr("Fejlesztői", "Developer")}</option>
                    <option value="bullet_list">{tr("Felsorolás", "Bullet list")}</option>
                    <option value="meeting_notes">{tr("Meeting jegyzet", "Meeting notes")}</option>
                  </select>
                  <button
                    type="button"
                    className={`btn-sm${dictState.phase === "recording" && recordTarget === "dictate" ? " danger" : " primary"}`}
                    disabled={dictState.phase === "transcribing"}
                    onClick={() => void handleDictateToggle("dictate")}
                  >
                    {dictState.phase === "recording" && recordTarget === "dictate" ? (
                      <>
                        <Square size={12} fill="currentColor" />
                        <span>{`${tr("Leállítás", "Stop")} · ${formatDurationClock(dictState.durationSec)}`}</span>
                      </>
                    ) : dictState.phase === "transcribing" ? (
                      <>
                        <Loader2 size={13} className="spin" />
                        <span>{tr("Átírás…", "Transcribing…")}</span>
                      </>
                    ) : (
                      <>
                        <Mic size={14} />
                        <span>{tr("Diktálás indítása", "Start dictation")}</span>
                      </>
                    )}
                  </button>
                </div>
              </div>

              {resolvedEngineInfo.isFallbackWasm && (
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    flexWrap: "wrap",
                    gap: 10,
                    padding: "10px 12px",
                    marginBottom: 10,
                    borderRadius: 10,
                    border: "1px solid rgba(245, 158, 11, 0.35)",
                    background: "rgba(245, 158, 11, 0.08)",
                  }}
                >
                  <div style={{ fontSize: 12.5, lineHeight: 1.45, maxWidth: 560, color: "var(--text)" }}>
                    <strong>{tr("Alacsony pontosságú tartalék mód (whisper-base WASM)", "Low-accuracy fallback mode (whisper-base WASM)")}</strong>
                    <div style={{ color: "var(--muted)", fontSize: 12 }}>
                      {tr(
                        "Pontos magyar felismeréshez válts natív Metal/AVX2 motorra (large-v3-turbo), Apple Diktálásra vagy saját kulcsos Felhős Pro motorra.",
                        "For accurate Hungarian transcription, switch to native Metal/AVX2 (large-v3-turbo), Apple Dictation, or your own Cloud Pro key."
                      )}
                    </div>
                  </div>
                  <div className="sp-toolbar-wrap">
                    {!isMobile && (
                      <button
                        type="button"
                        className="btn-xs primary"
                        disabled={oneClickInstalling || modelDownloads["ggml-large-v3-turbo-q5_0.bin"]?.status === "downloading"}
                        onClick={() => void handleOneClickHdSetup()}
                      >
                        <Download size={12} />
                        <span>
                          {modelDownloads["ggml-large-v3-turbo-q5_0.bin"]?.status === "downloading"
                            ? `${modelDownloads["ggml-large-v3-turbo-q5_0.bin"]?.pct || 0}%`
                            : tr("Magyar HD motor telepítése", "Install Hungarian HD engine")}
                        </span>
                      </button>
                    )}
                    {speechStatus?.supported_platform && speechStatus.available && !settings.macos_speech_allow_server && (
                      <button
                        type="button"
                        className="btn-xs"
                        onClick={() => void persistSettings({ macos_speech_allow_server: true, asr_engine: "auto" })}
                      >
                        <span>{tr("Apple Diktálás bekapcsolása", "Enable Apple Dictation")}</span>
                      </button>
                    )}
                    <button
                      type="button"
                      className="btn-xs"
                      onClick={() => setTab("settings")}
                    >
                      <span>{tr("Felhős Pro (BYOK)", "Cloud Pro (BYOK)")}</span>
                    </button>
                  </div>
                </div>
              )}

              {dictState.phase === "loading" && (
                <div style={{ fontSize: 12.5, color: "var(--muted)", marginBottom: 8 }}>
                  {trf("CPU modell betöltése: {0}% ({1})", "Loading CPU model: {0}% ({1})", [
                    dictState.progressPct,
                    dictState.progressFile,
                  ])}
                </div>
              )}

              {dictState.phase === "recording" && (
                <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 8, flexWrap: "wrap" }}>
                  <div className="rp-vu-wrap" aria-hidden="true">
                    {[0.3, 0.55, 0.85, 1.0, 0.7, 0.9, 0.5, 0.8, 0.95, 0.6, 0.75, 0.45, 0.65, 0.35].map((w, i) => {
                      const active = dictState.audioLevel * 1.15 >= (i % 7) * 0.1 + 0.05;
                      const barColor =
                        dictState.audioLevel > 0.82
                          ? "#ef4444"
                          : dictState.audioLevel > 0.25
                            ? "#10b981"
                            : "#f59e0b";
                      return (
                        <span
                          key={i}
                          className="rp-vu-bar"
                          style={{
                            height: `${Math.max(4, Math.round(dictState.audioLevel * 22 * w + 4))}px`,
                            background: active ? barColor : "var(--border)",
                          }}
                        />
                      );
                    })}
                  </div>
                  <span className={`rp-badge ${dictState.audioLevel > 0.08 ? "ok" : "warn"}`}>
                    {activeCaptureSource === "native_coreaudio" ? "CoreAudio · 16 kHz" : "WebView · 16 kHz"}
                  </span>
                  <span className="rp-badge blue">
                    {formatDurationClock(recElapsedSec || dictState.durationSec)}
                    {(settings.max_recording_minutes || 0) === 0
                      ? ` · ${tr("Végtelen", "Unlimited")}`
                      : ` / ${settings.max_recording_minutes}m`}
                  </span>
                  {recChunkCount > 0 && (
                    <span className="rp-badge ok">
                      {trf("{0} szakasz", "{0} chunks", [recChunkCount])}
                    </span>
                  )}
                  <button
                    type="button"
                    className="btn-xs"
                    onClick={handleTogglePauseDictation}
                  >
                    {recPaused ? <Play size={11} /> : <Pause size={11} />}
                    <span>{recPaused ? tr("Folytatás", "Resume") : tr("Szünet", "Pause")}</span>
                  </button>
                  <button
                    type="button"
                    className="btn-xs"
                    onClick={() => {
                      syncBgBar(true);
                      toast(tr("A felvétel a háttérben tovább fut — fent a REC jelzőn látod.", "Recording continues in background — track it on the top REC badge."));
                    }}
                  >
                    <Minimize2 size={11} />
                    <span>{tr("Háttérbe", "Background")}</span>
                  </button>
                </div>
              )}

              <textarea
                className="rp-textarea"
                value={lastDictOutput}
                onChange={(e) => setLastDictOutput(e.target.value)}
                placeholder={tr(
                  "A lediktált szöveg itt jelenik meg (mondhatod: 'új sor', 'új bekezdés', 'kérdőjel')…",
                  "Transcribed text appears here (spoken cues: 'new line', 'new paragraph', 'question mark')…"
                )}
              />

              <div className="rp-card-actions">
                <button
                  type="button"
                  className="btn-xs"
                  disabled={!lastDictOutput.trim()}
                  onClick={() => {
                    void navigator.clipboard?.writeText(lastDictOutput);
                    toast(tr("Másolva.", "Copied."));
                  }}
                >
                  <Copy size={12} /> <span>{tr("Másolás", "Copy")}</span>
                </button>
                <button
                  type="button"
                  className="btn-xs"
                  disabled={!lastDictOutput.trim()}
                  onClick={async () => {
                    const r = await pasteTextAnywhere(lastDictOutput, undefined, settings.restore_clipboard);
                    toast(r.pasted ? tr("Beillesztve!", "Pasted!") : tr("Vágólapra másolva.", "Copied to clipboard."));
                  }}
                >
                  <Send size={12} /> <span>{tr("Beillesztés bárhová", "Paste anywhere")}</span>
                </button>
                <button
                  type="button"
                  className="btn-xs"
                  disabled={!lastDictOutput.trim()}
                  onClick={async () => {
                    try {
                      await api.createNote({
                        title: makeNotesPassTitle(lastDictOutput),
                        body: lastDictOutput,
                        labels: ["recordpass"],
                      });
                      toast(tr("Mentve új NotesPass jegyzetként!", "Saved as a new NotesPass note!"));
                    } catch (e) {
                      toast(e instanceof Error ? e.message : tr("NotesPass mentési hiba.", "NotesPass save failed."));
                    }
                  }}
                >
                  <StickyNote size={12} /> <span>{tr("Új NotesPass jegyzet", "New NotesPass note")}</span>
                </button>
                <button
                  type="button"
                  className="btn-xs"
                  disabled={!lastDictOutput.trim()}
                  onClick={async () => {
                    await api.createRecordPassNote({ title: "", content: lastDictOutput });
                    setNotes(await api.listRecordPassNotes(""));
                    setTab("scratchpad");
                    toast(tr("Mentve a Scratchpadba.", "Saved to Scratchpad."));
                  }}
                >
                  <FileText size={12} /> <span>{tr("Scratchpad", "Scratchpad")}</span>
                </button>
                {onOpenNotesPass && (
                  <button type="button" className="btn-xs" onClick={onOpenNotesPass}>
                    <ExternalLink size={12} /> <span>{"NotesPass"}</span>
                  </button>
                )}
                {onOpenTalkPass && (
                  <button type="button" className="btn-xs" onClick={onOpenTalkPass}>
                    <ExternalLink size={12} /> <span>{"TalkPass"}</span>
                  </button>
                )}
              </div>
            </div>

            <div className="rp-toolbar">
              <input
                className="rp-input"
                style={{ flex: "1 1 220px" }}
                value={historySearch}
                onChange={(e) => setHistorySearch(e.target.value)}
                placeholder={tr("Keresés a diktálási előzményekben…", "Search dictation history…")}
              />
              <span className="rp-badge">{trf("{0} elem", "{0} items", [filteredHistory.length])}</span>
            </div>

            {filteredHistory.length === 0 ? (
              <KitEmptyState
                icon={<History size={22} />}
                title={tr("Még nincs diktálási előzmény", "No dictation history yet")}
                description={tr(
                  "Indíts gyors diktálást itt, vagy használd a globális gyorsbillentyűt bármely alkalmazásban.",
                  "Start a quick dictation here or press the global hotkey in any app."
                )}
              />
            ) : (
              filteredHistory.map((h) => {
                const showRaw = Boolean(showRawById[h.id]);
                const body = showRaw ? h.asr_text : h.edited_text || h.tone_matched_text || h.formatted_text;
                return (
                  <div key={h.id} className="rp-card accent-emerald">
                    <div className="rp-card-head">
                      <div className="sp-toolbar-wrap">
                        <span className="rp-badge blue">
                          <KitTruncate text={h.app_name || "RecordPass"} />
                        </span>
                        <span className="rp-badge">{h.style_preset}</span>
                        {h.dictionary_replacements > 0 && (
                          <span className="rp-badge ok">
                            {trf("{0} szótár csere", "{0} dict edits", [h.dictionary_replacements])}
                          </span>
                        )}
                        <span style={{ fontSize: 11.5, color: "var(--muted)" }}>{fmtTime(h.created_at_ms, bcp47)}</span>
                      </div>
                      <span className="rp-badge">
                        {`${h.asr_latency_ms} ms · ${h.word_count} w`}
                      </span>
                    </div>

                    {editingHistId === h.id ? (
                      <div>
                        <textarea
                          className="rp-textarea"
                          value={editingHistText}
                          onChange={(e) => setEditingHistText(e.target.value)}
                        />
                        <div className="rp-card-actions">
                          <button
                            type="button"
                            className="btn-xs primary"
                            onClick={async () => {
                              const upd = await api.updateRecordPassHistory(h.id, { edited_text: editingHistText });
                              setHistory((prev) => prev.map((x) => (x.id === upd.id ? upd : x)));
                              setEditingHistId(null);
                              toast(tr("Javítás mentve.", "Edit saved."));
                            }}
                          >
                            <Check size={12} /> <span>{tr("Mentés", "Save")}</span>
                          </button>
                          <button type="button" className="btn-xs" onClick={() => setEditingHistId(null)}>
                            <span>{tr("Mégse", "Cancel")}</span>
                          </button>
                        </div>
                      </div>
                    ) : (
                      <div style={{ fontSize: 13.5, lineHeight: 1.5, whiteSpace: "pre-wrap", color: "var(--text)" }}>
                        {body}
                      </div>
                    )}

                    <div className="rp-card-actions">
                      <button
                        type="button"
                        className="btn-xs"
                        onClick={() => setShowRawById((p) => ({ ...p, [h.id]: !p[h.id] }))}
                      >
                        <span>{showRaw ? tr("Formázott nézet", "Formatted") : tr("Nyers ASR", "Raw ASR")}</span>
                      </button>
                      <button
                        type="button"
                        className="btn-xs"
                        onClick={() => {
                          setEditingHistId(h.id);
                          setEditingHistText(body);
                        }}
                      >
                        <span>{tr("Szerkesztés", "Edit")}</span>
                      </button>
                      <button
                        type="button"
                        className="btn-xs"
                        onClick={async () => {
                          try {
                            await api.createNote({
                              title: makeNotesPassTitle(body),
                              body,
                              labels: ["recordpass"],
                            });
                            toast(tr("Mentve új NotesPass jegyzetként!", "Saved as a new NotesPass note!"));
                          } catch (e) {
                            toast(e instanceof Error ? e.message : tr("NotesPass mentési hiba.", "NotesPass save failed."));
                          }
                        }}
                      >
                        <StickyNote size={12} /> <span>{tr("Új NotesPass jegyzet", "New NotesPass note")}</span>
                      </button>
                      <button
                        type="button"
                        className="btn-xs"
                        onClick={() => {
                          void navigator.clipboard?.writeText(body);
                          toast(tr("Másolva.", "Copied."));
                        }}
                      >
                        <Copy size={12} /> <span>{tr("Másolás", "Copy")}</span>
                      </button>
                      <button
                        type="button"
                        className="btn-xs"
                        onClick={async () => {
                          await api.deleteRecordPassHistory(h.id);
                          setHistory((prev) => prev.filter((x) => x.id !== h.id));
                        }}
                      >
                        <Trash2 size={12} /> <span>{tr("Törlés", "Delete")}</span>
                      </button>
                    </div>
                  </div>
                );
              })
            )}
          </>
        )}

        {/* TAB 2: POLISH */}
        {tab === "polish" && (
          <div className="rp-grid-2">
            <div className="rp-card accent-violet">
              <div className="rp-card-head">
                <div className="rp-card-title">
                  <Wand2 size={16} color="#7c3aed" />
                  <span>{tr("Szöveg újrafogalmazása (Polish)", "Rewrite & Polish")}</span>
                </div>
                <button
                  type="button"
                  className="btn-xs"
                  onClick={() => void handleDictateToggle("polish")}
                >
                  <Mic size={12} /> <span>{dictState.phase === "recording" && recordTarget === "polish" ? tr("Leállítás", "Stop") : tr("Bediktálás", "Dictate")}</span>
                </button>
              </div>
              <div className="rp-preset-chips">
                {polishPresets.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    className={`rp-preset-chip${polishPreset === p.id ? " is-active" : ""}`}
                    onClick={() => setPolishPreset(p.id)}
                  >
                    {p.label}
                  </button>
                ))}
              </div>
              {polishPreset === "custom" && (
                <input
                  className="rp-input"
                  style={{ width: "100%", marginBottom: 8 }}
                  value={polishCustom}
                  onChange={(e) => setPolishCustom(e.target.value)}
                  placeholder={tr("Pl. legyen barátságos és max 3 mondat…", "E.g. keep friendly and max 3 sentences…")}
                />
              )}
              <textarea
                className="rp-textarea"
                style={{ minHeight: 150 }}
                value={polishInput}
                onChange={(e) => setPolishInput(e.target.value)}
                placeholder={tr("Illeszd be vagy diktáld ide a javítandó szöveget…", "Paste or dictate text to polish…")}
              />
              <div className="rp-card-actions">
                <button
                  type="button"
                  className="btn-sm primary"
                  disabled={polishing || !polishInput.trim()}
                  onClick={() => void handleRunPolish()}
                >
                  {polishing ? <Loader2 size={13} className="spin" /> : <Sparkles size={13} />}
                  <span>{tr("Polish futtatása", "Run Polish")}</span>
                </button>
                {status?.has_ollama && (
                  <div style={{ display: "inline-flex", alignItems: "center", gap: 8, fontSize: 12 }}>
                    <MinimalToggleSwitch
                      checked={polishUseOllama}
                      onChange={setPolishUseOllama}
                      ariaLabel={tr("Helyi Ollama", "Local Ollama")}
                    />
                    <span>{tr("Helyi Ollama", "Local Ollama")}</span>
                  </div>
                )}
              </div>
            </div>

            <div className="rp-card accent-emerald">
              <div className="rp-card-head">
                <div className="rp-card-title">
                  <Sparkles size={16} color="#10b981" />
                  <span>{tr("Eredmény & audit előzmények", "Result & audit log")}</span>
                </div>
              </div>
              <textarea
                className="rp-textarea"
                style={{ minHeight: 150 }}
                value={polishOutput}
                onChange={(e) => setPolishOutput(e.target.value)}
                placeholder={tr("A javított szöveg itt jelenik meg…", "Polished result appears here…")}
              />
              <div className="rp-card-actions">
                <button
                  type="button"
                  className="btn-xs"
                  disabled={!polishOutput.trim()}
                  onClick={() => {
                    void navigator.clipboard?.writeText(polishOutput);
                    toast(tr("Másolva.", "Copied."));
                  }}
                >
                  <Copy size={12} /> <span>{tr("Másolás", "Copy")}</span>
                </button>
                <button
                  type="button"
                  className="btn-xs"
                  disabled={!polishOutput.trim()}
                  onClick={() => void pasteTextAnywhere(polishOutput, undefined, settings.restore_clipboard)}
                >
                  <Send size={12} /> <span>{tr("Beillesztés", "Paste")}</span>
                </button>
              </div>
              <div style={{ marginTop: 12 }}>
                {polishHistory.slice(0, 6).map((p) => (
                  <div key={p.id} className="rp-list-item">
                    <div style={{ display: "flex", justifyContent: "space-between", gap: 8 }}>
                      <span className="rp-badge">{`${p.prompt_name} · ${p.diff_count} diff · ${p.processing_ms} ms`}</span>
                      <div style={{ display: "inline-flex", gap: 4 }}>
                        <button
                          type="button"
                          className="btn-xs"
                          onClick={async () => {
                            await api.updateRecordPassPolish(p.id, { feedback: "up" });
                            toast(tr("Köszönjük a visszajelzést!", "Feedback saved!"));
                          }}
                          aria-label={tr("Tetszik", "Thumbs up")}
                        >
                          <ThumbsUp size={11} />
                        </button>
                        <button
                          type="button"
                          className="btn-xs"
                          onClick={async () => {
                            await api.updateRecordPassPolish(p.id, { feedback: "down" });
                            toast(tr("Visszajelzés rögzítve.", "Feedback saved."));
                          }}
                          aria-label={tr("Nem tetszik", "Thumbs down")}
                        >
                          <ThumbsDown size={11} />
                        </button>
                        <button
                          type="button"
                          className="btn-xs"
                          onClick={async () => {
                            await api.updateRecordPassPolish(p.id, { undone: !p.undone });
                            setPolishOutput(p.initial_text);
                            setPolishHistory((prev) =>
                              prev.map((x) => (x.id === p.id ? { ...x, undone: !p.undone } : x))
                            );
                          }}
                          aria-label={tr("Visszavonás", "Undo")}
                        >
                          <RotateCcw size={11} />
                        </button>
                      </div>
                    </div>
                    <div style={{ fontSize: 12, color: "var(--text)" }}>
                      <KitTruncate text={p.polished_text} />
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}

        {/* TAB 3: DICTIONARY & SNIPPETS */}
        {tab === "dictionary" && (
          <>
            <div className="rp-card accent-blue">
              <div className="rp-card-head">
                <div className="rp-card-title">
                  <BookOpen size={16} color="#2563eb" />
                  <span>{tr("Új szótár kifejezés vagy hang-snippet", "New dictionary phrase or voice snippet")}</span>
                </div>
              </div>
              <div className="rp-grid-3">
                <input
                  className="rp-input"
                  value={newPhrase}
                  onChange={(e) => setNewPhrase(e.target.value)}
                  placeholder={tr("Hallott kifejezés (pl. szkillpassz)", "Spoken phrase")}
                />
                <input
                  className="rp-input"
                  value={newReplacement}
                  onChange={(e) => setNewReplacement(e.target.value)}
                  placeholder={tr("Csere szöveg (pl. SkillPass)", "Replacement text")}
                />
                <input
                  className="rp-input"
                  value={newTeamId}
                  onChange={(e) => setNewTeamId(e.target.value)}
                  placeholder={tr("Csapat ID (opcionális)", "Team ID (optional)")}
                />
              </div>
              <div className="rp-card-actions">
                <div style={{ display: "inline-flex", alignItems: "center", gap: 8, fontSize: 12.5 }}>
                  <MinimalToggleSwitch
                    checked={newIsSnippet}
                    onChange={setNewIsSnippet}
                    ariaLabel={tr("Hosszú sablon (Snippet)", "Expandable snippet")}
                  />
                  <span>{tr("Hosszú sablon (Snippet)", "Expandable snippet")}</span>
                </div>
                <button type="button" className="btn-sm primary" onClick={() => void handleAddDict()}>
                  <Plus size={14} /> <span>{tr("Hozzáadás", "Add entry")}</span>
                </button>
              </div>
            </div>

            <div className="rp-toolbar">
              <input
                className="rp-input"
                style={{ flex: "1 1 220px" }}
                value={dictQuery}
                onChange={(e) => setDictQuery(e.target.value)}
                placeholder={tr("Szűrés a szótárban…", "Filter dictionary…")}
              />
            </div>

            {filteredDict.length === 0 ? (
              <KitEmptyState
                icon={<BookOpen size={22} />}
                title={tr("A szótár még üres", "Dictionary is empty")}
                description={tr("Adj hozzá szakkifejezéseket, márkaneveket vagy rövid parancs-snippeteket.", "Add jargon, brand names, or voice snippets.")}
              />
            ) : (
              filteredDict.map((d) => (
                <div key={d.id} className="rp-card accent-blue" style={{ padding: "10px 14px" }}>
                  <div style={{ display: "flex", justifyContent: "space-between", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
                    <div style={{ minWidth: 0 }}>
                      <strong>{d.phrase}</strong>
                      <span style={{ color: "var(--muted)", margin: "0 8px" }}>→</span>
                      <span>{d.replacement}</span>
                    </div>
                    <div className="sp-toolbar-wrap">
                      {d.is_snippet && <span className="rp-badge blue">{tr("Snippet", "Snippet")}</span>}
                      {d.team_dictionary_id && <span className="rp-badge">{d.team_dictionary_id}</span>}
                      <span className="rp-badge">{trf("{0}×", "{0}×", [d.frequency_used])}</span>
                      <button
                        type="button"
                        className="btn-xs"
                        onClick={async () => {
                          await api.updateRecordPassDictionary(d.id, { starred: !d.starred });
                          setDictionary((prev) =>
                            prev.map((x) => (x.id === d.id ? { ...x, starred: !d.starred } : x))
                          );
                        }}
                        aria-label={tr("Csillagozás", "Star")}
                      >
                        <Star size={12} fill={d.starred ? "#f59e0b" : "none"} color={d.starred ? "#f59e0b" : "currentColor"} />
                      </button>
                      <button
                        type="button"
                        className="btn-xs"
                        onClick={async () => {
                          await api.deleteRecordPassDictionary(d.id);
                          setDictionary((prev) => prev.filter((x) => x.id !== d.id));
                        }}
                        aria-label={tr("Törlés", "Delete")}
                      >
                        <Trash2 size={12} />
                      </button>
                    </div>
                  </div>
                </div>
              ))
            )}
          </>
        )}

        {/* TAB 4: SCRATCHPAD */}
        {tab === "scratchpad" && (
          <div className="rp-split">
            <div>
              <div className="rp-toolbar">
                <input
                  className="rp-input"
                  style={{ flex: 1 }}
                  value={noteSearch}
                  onChange={(e) => setNoteSearch(e.target.value)}
                  placeholder={tr("Keresés…", "Search…")}
                />
                <button
                  type="button"
                  className="btn-sm primary"
                  onClick={() => {
                    setActiveNoteId(null);
                    setNoteTitle("");
                    setNoteContent("");
                    setNoteVersions([]);
                  }}
                >
                  <Plus size={14} />
                </button>
              </div>
              {filteredNotes.map((n) => (
                <button
                  key={n.id}
                  type="button"
                  className={`rp-list-item${activeNoteId === n.id ? " is-active" : ""}`}
                  onClick={() => void selectNote(n)}
                >
                  <strong style={{ fontSize: 13 }}>
                    <KitTruncate text={n.title || tr("Névtelen jegyzet", "Untitled note")} />
                  </strong>
                  <span style={{ fontSize: 11.5, color: "var(--muted)" }}>
                    <KitTruncate text={n.content_preview} />
                  </span>
                </button>
              ))}
            </div>

            <div className="rp-card accent-rose">
              <div className="rp-card-head">
                <input
                  className="rp-input"
                  style={{ flex: "1 1 200px", fontWeight: 600 }}
                  value={noteTitle}
                  onChange={(e) => setNoteTitle(e.target.value)}
                  placeholder={tr("Jegyzet címe…", "Note title…")}
                />
                <button type="button" className="btn-sm" onClick={() => void handleDictateToggle("note")}>
                  <Mic size={13} /> <span>{dictState.phase === "recording" && recordTarget === "note" ? tr("Leállítás", "Stop") : tr("Bediktálás", "Dictate")}</span>
                </button>
              </div>
              <textarea
                className="rp-textarea"
                style={{ minHeight: 220 }}
                value={noteContent}
                onChange={(e) => setNoteContent(e.target.value)}
                placeholder={tr("Gondolatok, vázlatok, hangjegyzet…", "Thoughts, drafts, voice notes…")}
              />
              <div className="rp-card-actions">
                <button type="button" className="btn-sm primary" onClick={() => void handleSaveNote(false)}>
                  <Check size={13} /> <span>{tr("Mentés", "Save")}</span>
                </button>
                {activeNote && (
                  <>
                    <button
                      type="button"
                      className="btn-xs"
                      onClick={async () => {
                        const created = await api.exportRecordPassNoteToNotesPass(activeNote.id);
                        toast(trf("Átküldve a NotesPass-ba: {0}", "Sent to NotesPass: {0}", [created.title]));
                        onOpenNotesPass?.();
                      }}
                    >
                      <Send size={12} /> <span>{tr("Export → NotesPass", "Export → NotesPass")}</span>
                    </button>
                    <button
                      type="button"
                      className="btn-xs"
                      onClick={async () => {
                        await api.deleteRecordPassNote(activeNote.id);
                        setNotes((prev) => prev.filter((x) => x.id !== activeNote.id));
                        setActiveNoteId(null);
                        setNoteTitle("");
                        setNoteContent("");
                        setNoteVersions([]);
                      }}
                    >
                      <Trash2 size={12} /> <span>{tr("Törlés", "Delete")}</span>
                    </button>
                  </>
                )}
              </div>
              {noteVersions.length > 0 && (
                <div style={{ marginTop: 12 }}>
                  <AdvancedDisclosure title={trf("Verziótörténet ({0})", "Version history ({0})", [noteVersions.length])}>
                    {noteVersions.map((v) => (
                      <div key={v.id} className="rp-list-item">
                        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                          <span className="rp-badge">{`v${v.version_num} · ${v.change_reason}`}</span>
                          <button
                            type="button"
                            className="btn-xs"
                            onClick={async () => {
                              if (!activeNoteId) return;
                              const restored = await api.restoreRecordPassNoteVersion(activeNoteId, v.id);
                              setNoteTitle(restored.title);
                              setNoteContent(restored.content);
                              setNoteVersions(await api.listRecordPassNoteVersions(activeNoteId));
                              toast(tr("Verzió visszaállítva.", "Version restored."));
                            }}
                          >
                            <RotateCcw size={11} /> <span>{tr("Visszaállít", "Restore")}</span>
                          </button>
                        </div>
                        <span style={{ fontSize: 11.5, color: "var(--muted)" }}>{fmtTime(v.created_at_ms, bcp47)}</span>
                      </div>
                    ))}
                  </AdvancedDisclosure>
                </div>
              )}
            </div>
          </div>
        )}

        {/* TAB 5: MEETINGS */}
        {tab === "meetings" && (
          <div className="rp-split">
            <div>
              <button
                type="button"
                className="btn-sm primary"
                style={{ width: "100%", marginBottom: 10 }}
                onClick={() => {
                  setActiveMeetingId(null);
                  setMeetingTitle("");
                  setMeetingContent("");
                  setMeetingTranscript("");
                  setMeetingVersions([]);
                }}
              >
                <Plus size={14} /> <span>{tr("Új meeting", "New meeting")}</span>
              </button>
              {meetings.map((m) => (
                <button
                  key={m.id}
                  type="button"
                  className={`rp-list-item${activeMeetingId === m.id ? " is-active" : ""}`}
                  onClick={() => void selectMeeting(m)}
                >
                  <strong style={{ fontSize: 13 }}>
                    <KitTruncate text={m.title} />
                  </strong>
                  <span style={{ fontSize: 11.5, color: "var(--muted)" }}>{fmtTime(m.updated_at_ms, bcp47)}</span>
                </button>
              ))}
            </div>

            <div className="rp-card accent-violet">
              <div className="rp-card-head">
                <input
                  className="rp-input"
                  style={{ flex: "1 1 200px", fontWeight: 600 }}
                  value={meetingTitle}
                  onChange={(e) => setMeetingTitle(e.target.value)}
                  placeholder={tr("Meeting címe…", "Meeting title…")}
                />
                <button
                  type="button"
                  className={`btn-sm${meetingRecording ? " danger" : " primary"}`}
                  onClick={() => void handleToggleMeetingRecord()}
                >
                  {meetingRecording ? (
                    <>
                      <Square size={12} fill="currentColor" />
                      <span>{`${tr("Stop", "Stop")} · ${formatDurationClock(meetingElapsedSec)}`}</span>
                    </>
                  ) : (
                    <>
                      <Mic size={13} />
                      <span>{tr("Felvétel (15 mp chunk)", "Record (15 s chunks)")}</span>
                    </>
                  )}
                </button>
              </div>
              <div style={{ display: "inline-flex", alignItems: "center", gap: 8, fontSize: 12, marginBottom: 8 }}>
                <MinimalToggleSwitch
                  checked={meetingIncludeSys}
                  disabled={meetingRecording}
                  onChange={setMeetingIncludeSys}
                  ariaLabel={tr("Rendszerhang hozzáadása (opcionális, ha támogatott)", "Include system audio (optional, if supported)")}
                />
                <span>{tr("Rendszerhang hozzáadása (opcionális, ha támogatott)", "Include system audio (optional, if supported)")}</span>
              </div>
              {meetingRecording && (
                <div className="rp-vu-wrap" style={{ marginLeft: 10 }}>
                  {[0.4, 0.9, 0.65, 1.0, 0.55].map((w, i) => (
                    <span
                      key={i}
                      className="rp-vu-bar"
                      style={{ height: `${Math.max(4, Math.round(meetingLevel * 18 * w + 4))}px` }}
                    />
                  ))}
                </div>
              )}

              <div className="rp-grid-2" style={{ marginTop: 6 }}>
                <div>
                  <div style={{ fontSize: 11.5, color: "var(--muted)", marginBottom: 4 }}>{tr("Saját jegyzetek", "Meeting notes")}</div>
                  <textarea
                    className="rp-textarea"
                    style={{ minHeight: 160 }}
                    value={meetingContent}
                    onChange={(e) => setMeetingContent(e.target.value)}
                  />
                </div>
                <div>
                  <div style={{ fontSize: 11.5, color: "var(--muted)", marginBottom: 4 }}>{tr("Élő transzkript (CPU)", "Live transcript (CPU)")}</div>
                  <textarea
                    className="rp-textarea"
                    style={{ minHeight: 160 }}
                    value={meetingTranscript}
                    onChange={(e) => setMeetingTranscript(e.target.value)}
                  />
                </div>
              </div>

              <div className="rp-card-actions">
                <button
                  type="button"
                  className="btn-sm primary"
                  onClick={async () => {
                    if (activeMeetingId) {
                      const upd = await api.updateRecordPassMeeting(activeMeetingId, {
                        title: meetingTitle,
                        content: meetingContent,
                        refined_transcript: meetingTranscript,
                      });
                      setMeetings((prev) => prev.map((x) => (x.id === upd.id ? upd : x)));
                      setMeetingVersions(await api.listRecordPassMeetingVersions(upd.id));
                    } else {
                      const cr = await api.createRecordPassMeeting({
                        title: meetingTitle || tr("Új meeting", "New meeting"),
                        content: meetingContent,
                        live_transcript: meetingTranscript,
                      });
                      setMeetings((prev) => [cr, ...prev]);
                      setActiveMeetingId(cr.id);
                    }
                    toast(tr("Meeting mentve.", "Meeting saved."));
                  }}
                >
                  <Check size={13} /> <span>{tr("Mentés", "Save")}</span>
                </button>
                {activeMeeting && (
                  <>
                    <button
                      type="button"
                      className="btn-xs"
                      onClick={async () => {
                        const upd = await api.extractRecordPassMeetingSummary(activeMeeting.id);
                        setMeetings((prev) => prev.map((x) => (x.id === upd.id ? upd : x)));
                        toast(tr("Helyi összefoglaló elkészült.", "Local summary generated."));
                      }}
                    >
                      <Sparkles size={12} /> <span>{tr("Összefoglaló", "Summarize")}</span>
                    </button>
                    <button
                      type="button"
                      className="btn-xs"
                      onClick={() => handleDownloadMeetingMd(activeMeeting)}
                    >
                      <Download size={12} /> <span>{tr("Markdown", "Markdown")}</span>
                    </button>
                    <button
                      type="button"
                      className="btn-xs"
                      onClick={async () => {
                        await api.deleteRecordPassMeeting(activeMeeting.id);
                        setMeetings((prev) => prev.filter((x) => x.id !== activeMeeting.id));
                        setActiveMeetingId(null);
                      }}
                    >
                      <Trash2 size={12} /> <span>{tr("Törlés", "Delete")}</span>
                    </button>
                  </>
                )}
              </div>

              {activeMeeting && (activeMeeting.summary || activeMeeting.action_items.length > 0) && (
                <div className="rp-card accent-emerald" style={{ marginTop: 12, marginBottom: 0 }}>
                  {activeMeeting.summary && (
                    <div style={{ fontSize: 13, whiteSpace: "pre-wrap", marginBottom: 8 }}>{activeMeeting.summary}</div>
                  )}
                  {activeMeeting.action_items.map((ai, i) => (
                    <div key={i} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, padding: "4px 0" }}>
                      <span style={{ fontSize: 12.5 }}>{`• ${ai.text}`}</span>
                      {onOpenProjectPass && (
                        <button type="button" className="btn-xs" onClick={onOpenProjectPass}>
                          <span>{tr("ProjectPass", "ProjectPass")}</span>
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              )}

              {meetingVersions.length > 0 && (
                <div style={{ marginTop: 10 }}>
                  <AdvancedDisclosure title={trf("Verziók ({0})", "Versions ({0})", [meetingVersions.length])}>
                    {meetingVersions.map((v) => (
                      <div key={v.id} className="rp-badge" style={{ marginRight: 6, marginBottom: 6 }}>
                        {`v${v.version_num} · ${fmtTime(v.created_at_ms, bcp47)}`}
                      </div>
                    ))}
                  </AdvancedDisclosure>
                </div>
              )}
            </div>
          </div>
        )}

        {/* TAB 6: LINKS, CALENDAR & LOCAL MCP */}
        {tab === "links_calendar" && (
          <div className="rp-grid-2">
            <div>
              <div className="rp-card accent-blue">
                <div className="rp-card-head">
                  <div className="rp-card-title">
                    <Link2 size={16} color="#2563eb" />
                    <span>{tr("Mentett linkek", "Saved links")}</span>
                  </div>
                </div>
                <div className="rp-toolbar">
                  <input
                    className="rp-input"
                    style={{ flex: "1 1 180px" }}
                    value={newLinkUrl}
                    onChange={(e) => setNewLinkUrl(e.target.value)}
                    placeholder="https://..."
                  />
                  <input
                    className="rp-input"
                    style={{ flex: "1 1 120px" }}
                    value={newLinkTitle}
                    onChange={(e) => setNewLinkTitle(e.target.value)}
                    placeholder={tr("Cím", "Title")}
                  />
                  <button
                    type="button"
                    className="btn-sm primary"
                    onClick={async () => {
                      if (!newLinkUrl.trim()) return;
                      try {
                        const item = await api.upsertRecordPassLink({ url: newLinkUrl.trim(), title: newLinkTitle.trim() });
                        setLinks((prev) => [item, ...prev.filter((l) => l.id !== item.id)]);
                        setNewLinkUrl("");
                        setNewLinkTitle("");
                      } catch (e) {
                        toast(e instanceof Error ? e.message : tr("Érvénytelen URL.", "Invalid URL."));
                      }
                    }}
                  >
                    <Plus size={14} />
                  </button>
                </div>
                {links.map((l) => (
                  <div key={l.id} className="rp-list-item">
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                      <strong style={{ fontSize: 12.5 }}>
                        <KitTruncate text={l.title || l.domain || l.url} />
                      </strong>
                      <div style={{ display: "inline-flex", gap: 4 }}>
                        <span className="rp-badge">{`${l.copy_count}×`}</span>
                        <button
                          type="button"
                          className="btn-xs"
                          onClick={async () => {
                            await api.updateRecordPassLink(l.id, { pinned: !l.pinned });
                            setLinks((prev) => prev.map((x) => (x.id === l.id ? { ...x, pinned: !l.pinned } : x)));
                          }}
                          aria-label={tr("Kitűzés", "Pin")}
                        >
                          <Pin size={11} />
                        </button>
                        <button
                          type="button"
                          className="btn-xs"
                          onClick={async () => {
                            await api.deleteRecordPassLink(l.id);
                            setLinks((prev) => prev.filter((x) => x.id !== l.id));
                          }}
                          aria-label={tr("Törlés", "Delete")}
                        >
                          <Trash2 size={11} />
                        </button>
                      </div>
                    </div>
                    <span style={{ fontSize: 11, color: "var(--muted)" }}>
                      <KitTruncate text={l.url} />
                    </span>
                  </div>
                ))}
              </div>

              <div className="rp-card accent-amber">
                <div className="rp-card-head">
                  <div className="rp-card-title">
                    <Calendar size={16} color="#d97706" />
                    <span>{tr("Naptár & .ics import", "Calendar & .ics import")}</span>
                  </div>
                </div>
                <div className="rp-toolbar">
                  <input
                    className="rp-input"
                    style={{ flex: "1 1 160px" }}
                    value={newEvtTitle}
                    onChange={(e) => setNewEvtTitle(e.target.value)}
                    placeholder={tr("Meeting neve", "Event title")}
                  />
                  <input
                    className="rp-input"
                    style={{ flex: "1 1 160px" }}
                    value={newEvtUrl}
                    onChange={(e) => setNewEvtUrl(e.target.value)}
                    placeholder={tr("Meeting URL", "Meeting URL")}
                  />
                  <button
                    type="button"
                    className="btn-sm primary"
                    onClick={async () => {
                      if (!newEvtTitle.trim()) return;
                      const ev = await api.createRecordPassCalendarEvent({
                        title: newEvtTitle.trim(),
                        conference_url: newEvtUrl.trim(),
                        start_at_ms: Date.now(),
                      });
                      setCalEvents((prev) => [...prev, ev]);
                      setNewEvtTitle("");
                      setNewEvtUrl("");
                    }}
                  >
                    <Plus size={14} />
                  </button>
                </div>
                <AdvancedDisclosure title={tr("Import .ics fájlból / szövegből", "Import from .ics text")}>
                  <textarea
                    className="rp-textarea"
                    style={{ minHeight: 90, marginBottom: 8 }}
                    value={icsText}
                    onChange={(e) => setIcsText(e.target.value)}
                    placeholder={"BEGIN:VCALENDAR..."}
                  />
                  <button
                    type="button"
                    className="btn-sm"
                    onClick={async () => {
                      if (!icsText.trim()) return;
                      const res = await api.importRecordPassIcs(icsText);
                      setCalEvents(await api.listRecordPassCalendar());
                      setIcsText("");
                      toast(trf("{0} esemény importálva.", "{0} events imported.", [res.imported]));
                    }}
                  >
                    <span>{tr("Importálás", "Import")}</span>
                  </button>
                </AdvancedDisclosure>
                <div style={{ marginTop: 10 }}>
                  {calEvents.map((ev) => (
                    <div key={ev.id} className="rp-list-item">
                      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                        <strong style={{ fontSize: 12.5 }}>{ev.title}</strong>
                        <div style={{ display: "inline-flex", gap: 4 }}>
                          <button
                            type="button"
                            className="btn-xs primary"
                            onClick={() => {
                              setMeetingTitle(ev.title);
                              setTab("meetings");
                            }}
                          >
                            <span>{tr("Meeting indítása", "Start meeting")}</span>
                          </button>
                          <button
                            type="button"
                            className="btn-xs"
                            onClick={async () => {
                              await api.deleteRecordPassCalendarEvent(ev.id);
                              setCalEvents((prev) => prev.filter((x) => x.id !== ev.id));
                            }}
                            aria-label={tr("Törlés", "Delete")}
                          >
                            <Trash2 size={11} />
                          </button>
                        </div>
                      </div>
                      <span style={{ fontSize: 11, color: "var(--muted)" }}>{fmtTime(ev.start_at_ms, bcp47)}</span>
                    </div>
                  ))}
                </div>
              </div>
            </div>

            <div className="rp-card accent-emerald">
              <div className="rp-card-head">
                <div className="rp-card-title">
                  <ShieldCheck size={16} color="#10b981" />
                  <span>{tr("Helyi SQLCipher MCP integráció", "Local SQLCipher MCP integration")}</span>
                </div>
                <span className="rp-badge ok">{tr("0 felhőhívás", "0 network calls")}</span>
              </div>
              <p style={{ fontSize: 12.5, color: "var(--muted)", marginTop: 0 }}>
                {tr(
                  "Claude Desktop, Cursor és más helyi MCP kliensek közvetlenül olvashatják és kereshetik a Scratchpad jegyzeteket és meetingeket (mikrofon-rögzítés AI által tiltva).",
                  "Claude Desktop, Cursor, and other local MCP clients can search Scratchpad notes and meetings directly (AI-triggered mic recording is hard-blocked)."
                )}
              </p>
              <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginBottom: 10 }}>
                {(status?.mcp_tools || []).map((tool) => (
                  <span key={tool} className="rp-badge blue">{tool}</span>
                ))}
              </div>
              <div style={{ fontSize: 11.5, color: "var(--muted)", marginBottom: 6 }}>
                {"URI: recordpass://note/<id> · recordpass://meeting/<id>"}
              </div>
              <div className="rp-code-block">{mcpSnippet}</div>
              <div className="rp-card-actions">
                <button
                  type="button"
                  className="btn-sm"
                  onClick={() => {
                    void navigator.clipboard?.writeText(mcpSnippet);
                    toast(tr("MCP JSON másolva.", "MCP JSON copied."));
                  }}
                >
                  <Copy size={13} /> <span>{tr("JSON másolása", "Copy JSON")}</span>
                </button>
              </div>
            </div>
          </div>
        )}

        {/* TAB 7: SETTINGS & WIZARD */}
        {tab === "settings" && (
          <>
            <div className="rp-card accent-emerald">
              <KitWizardStepper
                activeStep={wizardStep}
                onSelectStep={setWizardStep}
                steps={[
                  { id: 1, title: tr("1. CPU modell", "1. CPU model"), subtitle: tr("Alacsony RAM", "Low RAM") },
                  { id: 2, title: tr("2. Jogosultságok", "2. Permissions"), subtitle: tr("Mikrofon & AX", "Mic & AX") },
                  { id: 3, title: tr("3. Gyorsbillentyű", "3. Hotkeys"), subtitle: settings.hotkey_dictate },
                ]}
              />

              {wizardStep === 1 && (
                <div style={{ marginTop: 14 }}>
                  <div className="rp-grid-3">
                    {WHISPER_MODELS.map((m) => (
                      <button
                        key={m.id}
                        type="button"
                        className={`rp-model-card tier-${m.cpuTier}${settings.model_id === m.id ? " is-selected" : ""}`}
                        onClick={() => void persistSettings({ model_id: m.id })}
                      >
                        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 6 }}>
                          <strong style={{ fontSize: 13 }}>{m.id.split("/").pop()}</strong>
                          <span className={`rp-badge ${m.cpuTier === "recommended" ? "ok" : m.cpuTier === "balanced" ? "warn" : "rose"}`}>
                            {m.cpuTier === "recommended"
                              ? tr("Ajánlott", "Recommended")
                              : m.cpuTier === "balanced"
                                ? tr("Kiegyensúlyozott", "Balanced")
                                : tr("Nagyobb CPU", "Heavier CPU")}
                          </span>
                        </div>
                        <span style={{ fontSize: 11.5, color: "var(--muted)" }}>
                          {tr(m.labelHu, m.labelEn)}
                        </span>
                        <span style={{ fontSize: 11, color: "var(--muted)" }}>
                          {trf("~{0} MB tárhely · ~{1} MB RAM · q8 WASM", "~{0} MB disk · ~{1} MB RAM · q8 WASM", [
                            m.diskMb,
                            m.ramMb,
                          ])}
                        </span>
                      </button>
                    ))}
                  </div>
                  <div className="rp-card-actions">
                    <button
                      type="button"
                      className="btn-sm primary"
                      disabled={dictState.phase === "loading"}
                      onClick={async () => {
                        try {
                          await ctrlRef.current?.preload(settings.model_id);
                          toast(tr("CPU modell előtöltve!", "CPU model preloaded!"));
                        } catch (e) {
                          toast(e instanceof Error ? e.message : tr("Letöltési hiba.", "Preload failed."));
                        }
                      }}
                    >
                      <Cpu size={13} /> <span>{tr("Modell előtöltése most", "Preload model now")}</span>
                    </button>
                    <button type="button" className="btn-sm" onClick={() => ctrlRef.current?.unloadModel()}>
                      <span>{tr("RAM felszabadítása", "Unload RAM")}</span>
                    </button>
                  </div>
                </div>
              )}

              {wizardStep === 2 && (
                <div style={{ marginTop: 14 }}>
                  <p style={{ fontSize: 13, color: "var(--text)", marginTop: 0 }}>{perms?.detail}</p>
                  <div className="sp-toolbar-wrap">
                    <button
                      type="button"
                      className="btn-sm primary"
                      onClick={() => void openAccessibilitySettings("accessibility")}
                    >
                      <ShieldCheck size={13} /> <span>{tr("Accessibility beállítások", "Accessibility settings")}</span>
                    </button>
                    <button
                      type="button"
                      className="btn-sm"
                      onClick={() => void openAccessibilitySettings("microphone")}
                    >
                      <Mic size={13} /> <span>{tr("Mikrofon beállítások", "Microphone settings")}</span>
                    </button>
                    <button type="button" className="btn-sm" onClick={() => void refreshAll()}>
                      <RefreshCw size={13} /> <span>{tr("Újraellenőrzés", "Re-check")}</span>
                    </button>
                  </div>
                </div>
              )}

              {wizardStep === 3 && (
                <div style={{ marginTop: 14 }}>
                  <div className="rp-grid-2">
                    <div className="rp-card accent-rose" style={{ marginBottom: 0 }}>
                      <strong>{tr("Diktálás bárhol", "Dictate anywhere")}</strong>
                      <div style={{ fontSize: 18, fontWeight: 700, margin: "6px 0" }}>{settings.hotkey_dictate}</div>
                      <button
                        type="button"
                        className="btn-sm primary"
                        onClick={() => void toggleRecordOverlay("dictate")}
                      >
                        <Mic size={13} /> <span>{tr("Kapszula tesztelése", "Test floating pill")}</span>
                      </button>
                    </div>
                    <div className="rp-card accent-violet" style={{ marginBottom: 0 }}>
                      <strong>{tr("Globális Polish", "Global Polish")}</strong>
                      <div style={{ fontSize: 18, fontWeight: 700, margin: "6px 0" }}>{settings.hotkey_polish}</div>
                      <button
                        type="button"
                        className="btn-sm"
                        onClick={() => void persistSettings({ wizard_completed: true })}
                      >
                        <Check size={13} /> <span>{tr("Varázsló befejezése", "Complete setup")}</span>
                      </button>
                    </div>
                  </div>
                </div>
              )}
            </div>

            <div className="rp-card accent-blue">
              <div className="rp-card-head">
                <div className="rp-card-title">
                  <Sparkles size={15} color="#2563eb" />
                  <span>{tr("Hibrid ASR motor & Magyar QA", "Hybrid ASR Engine & Hungarian QA")}</span>
                </div>
                <div className="sp-toolbar-wrap">
                  <select
                    className="rp-select"
                    value={settings.asr_engine || "auto"}
                    onChange={(e) => void persistSettings({ asr_engine: e.target.value })}
                    aria-label={tr("ASR motor", "ASR engine")}
                  >
                    <option value="auto">{tr("Automatikus (Ajánlott)", "Auto (Recommended)")}</option>
                    <option value="cloud_byok">{tr("Felhős Pro (BYOK)", "Cloud Pro (BYOK)")}</option>
                    <option value="macos_speech">{tr("Apple Speech (macOS)", "Apple Speech (macOS)")}</option>
                    <option value="whisper_cli">{tr("Natív whisper.cpp (Metal / AVX2)", "Native whisper.cpp (Metal / AVX2)")}</option>
                    <option value="wasm">{tr("WASM CPU (Fallback)", "WASM CPU (Fallback)")}</option>
                  </select>
                </div>
              </div>

              {speechStatus?.supported_platform && (
                <div style={{ display: "flex", flexDirection: "column", gap: 8, padding: "10px 12px", borderRadius: 8, background: "var(--panel-alt)", marginBottom: 10 }}>
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 8 }}>
                    <div style={{ fontSize: 12.5, color: "var(--text)", display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                      <strong>{"Apple Speech: "}</strong>
                      <span className={`rp-badge ${speechStatus.on_device ? "ok" : speechStatus.available ? "blue" : "warn"}`}>
                        {speechStatus.on_device
                          ? trf("Offline kész ({0})", "On-device ready ({0})", [speechStatus.locale])
                          : speechStatus.available
                            ? trf("Rendszer elérhető · offline csomag nincs ({0})", "System ready · offline pack missing ({0})", [speechStatus.locale])
                            : trf("Nem elérhető ({0})", "Unavailable ({0})", [speechStatus.locale])}
                      </span>
                    </div>
                    <button
                      type="button"
                      className="btn-xs"
                      onClick={() => void openDictationSettings()}
                    >
                      <span>{tr("macOS diktálás beállítások", "macOS dictation settings")}</span>
                    </button>
                  </div>
                  <div style={{ display: "flex", alignItems: "center", gap: 16, flexWrap: "wrap" }}>
                    <label style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 12 }}>
                      <MinimalToggleSwitch
                        checked={Boolean(settings.macos_speech_allow_server)}
                        onChange={(v) => void persistSettings({ macos_speech_allow_server: v })}
                        ariaLabel={tr("Apple rendszer-diktálás (online fallback)", "Apple system dictation (online fallback)")}
                      />
                      <span>{tr("Apple rendszer-diktálás (online fallback)", "Apple system dictation (online fallback)")}</span>
                    </label>
                    <label style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 12 }}>
                      <MinimalToggleSwitch
                        checked={settings.use_native_mac_audio !== false}
                        onChange={(v) => void persistSettings({ use_native_mac_audio: v })}
                        ariaLabel={tr("Natív macOS CoreAudio rögzítés", "Native macOS CoreAudio capture")}
                      />
                      <span>{tr("Natív macOS CoreAudio rögzítés", "Native macOS CoreAudio capture")}</span>
                    </label>
                  </div>
                </div>
              )}

              <div style={{ fontSize: 12.5, marginBottom: 8, display: "flex", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
                <strong>{"whisper.cpp: "}</strong>
                {status?.has_whisper_cli ? (
                  <span className="rp-badge ok">
                    {status.whisper_cli_path || tr("Telepítve", "Installed")}
                  </span>
                ) : (
                  <>
                    <span className="rp-badge warn">{tr("Nincs telepítve", "Not installed")}</span>
                    {!isMobile && (
                      <button
                        type="button"
                        className="btn-xs primary"
                        disabled={installingEngine}
                        onClick={async () => {
                          setInstallingEngine(true);
                          try {
                            const r = await api.installRecordPassNativeEngine();
                            toast(r.detail);
                            if (r.cli_path) await refreshAll();
                          } catch (e) {
                            toast(e instanceof Error ? e.message : tr("Telepítési hiba.", "Install failed."));
                          } finally {
                            setInstallingEngine(false);
                          }
                        }}
                      >
                        <Download size={12} /> <span>{tr("whisper-cpp telepítése (Homebrew)", "Install whisper-cpp (Homebrew)")}</span>
                      </button>
                    )}
                  </>
                )}
              </div>

              <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", marginBottom: 12 }}>
                <input
                  className="rp-input"
                  style={{ flex: "1 1 240px" }}
                  value={cliPathDraft}
                  onChange={(e) => setCliPathDraft(e.target.value)}
                  placeholder={tr("Opcionális whisper-cli elérési út…", "Optional custom whisper-cli path…")}
                />
                <button
                  type="button"
                  className="btn-xs"
                  onClick={() => void persistSettings({ whisper_cli_path: cliPathDraft.trim() })}
                >
                  <span>{tr("Útvonal mentése", "Save path")}</span>
                </button>
              </div>

              <div className="rp-grid-3" style={{ marginBottom: 12 }}>
                {NATIVE_GGML_MODELS.map((gm) => {
                  const installed = (status?.native_models_installed || []).includes(gm.file);
                  const dl = modelDownloads[gm.file];
                  const isDl = dl?.status === "downloading";
                  const selected = (settings.native_whisper_model || "ggml-large-v3-turbo-q5_0.bin") === gm.file;
                  return (
                    <div
                      key={gm.file}
                      className={`rp-model-card tier-${gm.tier}${selected ? " is-selected" : ""}`}
                      onClick={() => void persistSettings({ native_whisper_model: gm.file })}
                      role="button"
                      tabIndex={0}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          void persistSettings({ native_whisper_model: gm.file });
                        }
                      }}
                    >
                      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 6 }}>
                        <strong style={{ fontSize: 12 }}>{gm.file.replace("ggml-", "").replace(".bin", "")}</strong>
                        <span className={`rp-badge ${installed ? "ok" : gm.tier === "recommended" ? "blue" : "warn"}`}>
                          {installed ? tr("Telepítve", "Installed") : `${gm.sizeMb} MB`}
                        </span>
                      </div>
                      <span style={{ fontSize: 11.5, color: "var(--muted)" }}>{tr(gm.labelHu, gm.labelEn)}</span>
                      {!installed && (
                        <div style={{ marginTop: 4 }}>
                          <button
                            type="button"
                            className="btn-xs primary"
                            disabled={isDl}
                            onClick={async (e) => {
                              e.stopPropagation();
                              await startNativeModelDownload(gm.file, gm.sizeMb);
                            }}
                          >
                            <Download size={11} />
                            <span>
                              {isDl ? `${dl?.pct || 0}%` : tr("Letöltés", "Download")}
                            </span>
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>

              <div style={{ borderTop: "1px solid var(--border)", paddingTop: 10, marginBottom: 10 }}>
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 8 }}>
                  <strong style={{ fontSize: 13 }}>
                    {tr("Folyamatos (végtelen) darabolt felvétel", "Unlimited chunked long recording")}
                  </strong>
                  <div className="sp-toolbar-wrap">
                    <label style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 12 }}>
                      <span style={{ color: "var(--muted)" }}>{tr("Max hossz:", "Max length:")}</span>
                      <select
                        className="rp-select"
                        value={settings.max_recording_minutes ?? 0}
                        onChange={(e) => void persistSettings({ max_recording_minutes: Number(e.target.value) })}
                      >
                        <option value={0}>{tr("Végtelen (ajánlott)", "Unlimited (recommended)")}</option>
                        <option value={15}>{"15 min"}</option>
                        <option value={30}>{"30 min"}</option>
                        <option value={60}>{"60 min"}</option>
                        <option value={120}>{"120 min"}</option>
                        <option value={240}>{"240 min"}</option>
                      </select>
                    </label>
                    <label style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 12 }}>
                      <span style={{ color: "var(--muted)" }}>{tr("Darabolás:", "Chunk every:")}</span>
                      <select
                        className="rp-select"
                        value={settings.chunk_interval_sec ?? 60}
                        onChange={(e) => void persistSettings({ chunk_interval_sec: Number(e.target.value) })}
                      >
                        <option value={20}>{"20 s"}</option>
                        <option value={30}>{"30 s"}</option>
                        <option value={60}>{"60 s"}</option>
                        <option value={120}>{"120 s"}</option>
                        <option value={300}>{"300 s"}</option>
                      </select>
                    </label>
                  </div>
                </div>
              </div>

              <div style={{ borderTop: "1px solid var(--border)", paddingTop: 10, marginBottom: 10 }}>
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 8, marginBottom: 8 }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                    <strong style={{ fontSize: 13 }}>
                      {tr("Felhős Pro ASR (BYOK — Opt-in)", "Cloud Pro ASR (BYOK — Opt-in)")}
                    </strong>
                    <span className={`rp-badge ${status?.cloud_asr_configured ? "ok" : "warn"}`}>
                      {status?.cloud_asr_configured
                        ? formatCloudLabel(status.cloud_asr_provider)
                        : tr("Kikapcsolva", "Disabled")}
                    </span>
                  </div>
                  <span style={{ fontSize: 11.5, color: "var(--muted)" }}>
                    {tr("Alapból kikapcsolva · Csak saját API kulccsal küld hangot", "Off by default · Sends audio only with your own API key")}
                  </span>
                </div>
                <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
                  <select
                    className="rp-select"
                    value={settings.cloud_asr_provider || ""}
                    onChange={(e) => void persistSettings({ cloud_asr_provider: e.target.value })}
                    aria-label={tr("Felhős szolgáltató", "Cloud provider")}
                  >
                    <option value="">{tr("Kikapcsolva (100% helyi)", "Disabled (100% local)")}</option>
                    <option value="groq">{"Groq (whisper-large-v3-turbo)"}</option>
                    <option value="openai">{"OpenAI (gpt-4o-transcribe)"}</option>
                    <option value="gemini">{"Gemini (gemini-2.5-flash)"}</option>
                    <option value="elevenlabs">{"ElevenLabs (scribe_v1)"}</option>
                  </select>
                  <input
                    className="rp-input"
                    style={{ flex: "1 1 160px" }}
                    value={cloudModelDraft}
                    onChange={(e) => setCloudModelDraft(e.target.value)}
                    placeholder={tr("Modell (opcionális)", "Model (optional)")}
                  />
                  <input
                    className="rp-input"
                    style={{ flex: "1 1 190px" }}
                    type="password"
                    value={cloudKeyDraft}
                    onChange={(e) => setCloudKeyDraft(e.target.value)}
                    placeholder={
                      status?.cloud_asr_configured
                        ? tr("API kulcs elmentve (új kulcs beírása)", "API key saved (enter new key)")
                        : tr("Saját API kulcs…", "Your API key…")
                    }
                  />
                  <button
                    type="button"
                    className="btn-xs primary"
                    onClick={async () => {
                      const patch: Partial<RecordPassSettingsDto> = {
                        cloud_asr_model: cloudModelDraft.trim(),
                      };
                      if (cloudKeyDraft.trim()) {
                        patch.cloud_asr_api_key = cloudKeyDraft.trim();
                      }
                      await persistSettings(patch);
                      setCloudKeyDraft("");
                      await refreshAll();
                    }}
                  >
                    <span>{tr("Kulcs mentése", "Save key")}</span>
                  </button>
                  {status?.cloud_asr_configured && (
                    <button
                      type="button"
                      className="btn-xs danger"
                      onClick={async () => {
                        await persistSettings({ cloud_asr_api_key: "", cloud_asr_provider: "" });
                        setCloudKeyDraft("");
                        await refreshAll();
                      }}
                    >
                      <span>{tr("Kulcs törlése", "Clear key")}</span>
                    </button>
                  )}
                </div>
              </div>

              <div style={{ borderTop: "1px solid var(--border)", paddingTop: 10 }}>
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 8 }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                    <MinimalToggleSwitch
                      checked={settings.auto_qa_polish !== false}
                      onChange={(v) => void persistSettings({ auto_qa_polish: v })}
                      ariaLabel={tr("Automatikus magyar QA utófeldolgozás", "Automatic QA post-processing")}
                    />
                    <strong style={{ fontSize: 13 }}>
                      {tr("Magyar QA utófeldolgozás (helyi Ollama)", "QA post-processing (local Ollama)")}
                    </strong>
                    <span className={`rp-badge ${status?.ollama_running ? "ok" : "warn"}`}>
                      {status?.ollama_running
                        ? tr("Ollama aktív", "Ollama running")
                        : tr("Ollama nem fut", "Ollama offline")}
                    </span>
                    <span className="rp-badge blue">
                      {tr("Anti-drift védelem", "Anti-drift guard")}
                    </span>
                  </div>
                  {(status?.ollama_models || []).length > 0 && (
                    <select
                      className="rp-select"
                      value={settings.qa_ollama_model || status?.recommended_qa_model || ""}
                      onChange={(e) => void persistSettings({ qa_ollama_model: e.target.value })}
                      aria-label={tr("QA modell", "QA model")}
                    >
                      <option value="">{tr("Automatikus", "Auto")}</option>
                      {(status?.ollama_models || []).map((om) => (
                        <option key={om} value={om}>
                          {om}
                        </option>
                      ))}
                    </select>
                  )}
                </div>
              </div>
            </div>

            <div className="rp-grid-2">
              <KitOptionToggleCard
                checked={settings.auto_paste}
                onChange={(v) => void persistSettings({ auto_paste: v })}
                icon={<Send size={15} />}
                title={tr("Automatikus beillesztés", "Auto-paste into active app")}
                description={tr("Beilleszti a szöveget közvetlenül a fókuszált mezőbe.", "Pastes directly into the focused text field.")}
              />
              <KitOptionToggleCard
                checked={settings.restore_clipboard}
                onChange={(v) => void persistSettings({ restore_clipboard: v })}
                icon={<Copy size={15} />}
                title={tr("Vágólap visszaállítása", "Restore clipboard")}
                description={tr("160 ms után visszaállítja a korábbi vágólap tartalmat.", "Restores previous clipboard content after 160 ms.")}
              />
              <KitOptionToggleCard
                checked={settings.vad_enabled}
                onChange={(v) => void persistSettings({ vad_enabled: v })}
                icon={<Cpu size={15} />}
                title={tr("VAD csendvágás (CPU-takarékos)", "VAD silence trim (CPU saver)")}
                description={tr("Átugorja a néma részeket, gyorsabb átírás és kevesebb terhelés.", "Skips silence for faster CPU inference.")}
              />
              <KitOptionToggleCard
                checked={settings.sound_cues}
                onChange={(v) => void persistSettings({ sound_cues: v })}
                icon={<Volume2 size={15} />}
                title={tr("Hangjelzések", "Sound cues")}
                description={tr("Finom csipogás indításkor, leállításkor és sikernél.", "Subtle chimes on start, stop, and success.")}
              />
            </div>

            <div style={{ marginTop: 12 }}>
              <AdvancedDisclosure title={tr("Bővebben (Adatvédelem, GDPR, Export & Ollama)", "Advanced (Privacy, GDPR, Export & Ollama)")}>
                <div className="rp-grid-2" style={{ marginTop: 8 }}>
                  <KitOptionToggleCard
                    checked={settings.capture_browser_url}
                    onChange={(v) => void persistSettings({ capture_browser_url: v })}
                    icon={<ExternalLink size={15} />}
                    title={tr("Böngésző URL mentése", "Capture browser URL")}
                    description={tr("Alapértelmezetten KI a magánszféra védelméért.", "OFF by default for privacy.")}
                  />
                  <KitOptionToggleCard
                    checked={settings.local_only_formatting}
                    onChange={(v) => void persistSettings({ local_only_formatting: v })}
                    icon={<ShieldCheck size={15} />}
                    title={tr("100% helyi formázás", "100% local formatting")}
                    description={tr("Nincs külső AI/felhő hívás.", "No external AI or cloud calls.")}
                  />
                </div>
                <div className="rp-toolbar" style={{ marginTop: 12 }}>
                  <button type="button" className="btn-sm" onClick={() => void handleExportJson()}>
                    <Download size={13} /> <span>{tr("Összes adat exportálása (JSON)", "Export all data (JSON)")}</span>
                  </button>
                  <button
                    type="button"
                    className="btn-sm danger"
                    onClick={async () => {
                      const res = await api.purgeRecordPassHistory();
                      setHistory([]);
                      toast(trf("{0} előzmény törölve.", "{0} history items purged.", [res.removed]));
                    }}
                  >
                    <Trash2 size={13} /> <span>{tr("Összes előzmény törlése (GDPR)", "Purge all history (GDPR)")}</span>
                  </button>
                </div>
              </AdvancedDisclosure>
            </div>
          </>
        )}
      </div>
    </div>
  );
};
