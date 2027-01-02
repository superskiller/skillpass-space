import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  BarChart3,
  Check,
  CheckCircle2,
  Copy,
  ExternalLink,
  FolderKanban,
  Globe,
  Hand,
  HelpCircle,
  Lock,
  MessageSquare,
  Mic,
  MicOff,
  MonitorUp,
  Plus,
  Radio,
  RefreshCw,
  Server,
  ShieldCheck,
  StickyNote,
  ThumbsUp,
  Trash2,
  UserCheck,
  Users,
  Video,
  VideoOff,
  X,
} from "lucide-react";
import {
  api,
  openExternalBrowserUrl,
  type LivePassRoomDto,
} from "../api/client";
import { useI18n } from "../i18n/I18nContext";
import { AppIconBadge } from "../utils/appIcons";
import {
  buildLivePassGuestUrl,
  formatLiveMeetingSummaryMarkdown,
  selectLivePassTransport,
  slugifyLivePassRoom,
  sortLiveQaItems,
  tallyLivePoll,
  type LivePassPoll,
  type LivePassQaItem,
  type LivePassRoomMode,
  type LivePassTransportMode,
} from "../utils/livepassHelpers";
import { TalkCallEngine, type TalkCallState } from "../utils/webrtcCall";
import { TalkWhiteboard } from "./TalkWhiteboard";
import { AiActArt50Badge } from "./AiActComplianceKit";
import type { TalkWhiteboardStroke } from "../types/api";
import { ModuleSkeleton } from "./ModuleSkeleton";
import { readViewCache, writeViewCache } from "../utils/viewCache";

interface LivePassViewProps {
  isMobile?: boolean;
  initialRoomId?: string;
  onOpenTalkPass?: (channelId?: string) => void;
  onOpenNotesPass?: () => void;
  onOpenProjectPass?: (projectId?: string) => void;
  onShowToast: (msg: string) => void;
}

type LivePassTab = "stage" | "rooms" | "interact" | "server";

const LIVE_STREAM_REACTIONS = ["👍", "👏", "❤️", "🎉", "💡"] as const;

const StreamPreview: React.FC<{
  stream: MediaStream | null;
  muted?: boolean;
  mirrored?: boolean;
  placeholder?: string;
}> = ({ stream, muted, mirrored, placeholder }) => {
  const ref = useRef<HTMLVideoElement | null>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.srcObject = stream;
    if (stream) {
      el.play().catch(() => {});
    }
  }, [stream]);
  if (!stream) {
    return (
      <div
        style={{
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          justifyContent: "center",
          gap: 8,
          width: "100%",
          height: "100%",
          minHeight: 220,
          color: "#94A3B8",
          fontSize: 13,
        }}
      >
        <Video size={28} />
        <span>{placeholder || "—"}</span>
      </div>
    );
  }
  return (
    <video
      ref={ref}
      autoPlay
      playsInline
      muted={muted}
      style={{
        width: "100%",
        height: "100%",
        objectFit: "cover",
        borderRadius: 10,
        transform: mirrored ? "scaleX(-1)" : undefined,
      }}
    />
  );
};

export const LivePassView: React.FC<LivePassViewProps> = ({
  isMobile = false,
  initialRoomId,
  onOpenTalkPass,
  onOpenNotesPass,
  onOpenProjectPass,
  onShowToast,
}) => {
  const { tr, trf, bcp47 } = useI18n();

  const cached = useMemo(
    () => readViewCache<LivePassRoomDto[]>("livepass_rooms_v1"),
    []
  );
  const [rooms, setRooms] = useState<LivePassRoomDto[]>(() => cached ?? []);
  const [loading, setLoading] = useState(!cached);
  const [tab, setTab] = useState<LivePassTab>("stage");
  const [selectedRoomId, setSelectedRoomId] = useState<string>(initialRoomId || "");
  const [guestLinkMap, setGuestLinkMap] = useState<Record<string, string>>({});

  // Create room form state
  const [newTitle, setNewTitle] = useState("");
  const [newMode, setNewMode] = useState<LivePassRoomMode>("webinar");
  const [newTransport, setNewTransport] = useState<LivePassTransportMode>("hybrid");
  const [newE2ee, setNewE2ee] = useState(true);
  const [newLobby, setNewLobby] = useState(true);
  const [creating, setCreating] = useState(false);

  // Stage / WebRTC hybrid engine
  const callEngineRef = useRef<TalkCallEngine | null>(null);
  if (!callEngineRef.current) {
    callEngineRef.current = new TalkCallEngine();
  }
  const [callState, setCallState] = useState<TalkCallState>(() =>
    callEngineRef.current!.getState()
  );
  const [handRaised, setHandRaised] = useState(false);
  const [lobbyGuests, setLobbyGuests] = useState<Array<{ id: string; name: string }>>([]);
  const [stageSpeakers, setStageSpeakers] = useState<string[]>([]);
  const [reactionFlash, setReactionFlash] = useState("");
  const [sfuHealth, setSfuHealth] = useState<"unknown" | "online" | "offline">("unknown");
  const [recording, setRecording] = useState(false);
  const mediaRecRef = useRef<MediaRecorder | null>(null);
  const recChunksRef = useRef<Blob[]>([]);
  const [transcriptLines, setTranscriptLines] = useState<string[]>([]);

  // Q&A + Live Polls
  const [qaItems, setQaItems] = useState<LivePassQaItem[]>([]);
  const [wbStrokes, setWbStrokes] = useState<TalkWhiteboardStroke[]>([]);
  const [qaDraft, setQaDraft] = useState("");
  const [qaAuthor, setQaAuthor] = useState("");
  const [polls, setPolls] = useState<LivePassPoll[]>([
    {
      id: "poll_demo_1",
      question: tr(
        "Melyik funkciót próbáljuk ki először?",
        "Which feature should we demo first?"
      ),
      closed: false,
      options: [
        { id: "opt_1", label: tr("Képernyőmegosztás", "Screen Share"), votes: 3 },
        { id: "opt_2", label: tr("Live Q&A & Szavazás", "Live Q&A & Polls"), votes: 2 },
        { id: "opt_3", label: tr("Közös Rajztábla", "Shared Whiteboard"), votes: 1 },
      ],
    },
  ]);
  const [pollDraftQ, setPollDraftQ] = useState("");
  const [pollDraftOpts, setPollDraftOpts] = useState("");

  useEffect(() => {
    const engine = callEngineRef.current!;
    const unsub = engine.subscribe((st) => setCallState(st));
    return () => {
      unsub();
    };
  }, []);

  const loadRooms = useCallback(async () => {
    try {
      const res = await api.listLivePassRooms();
      const items = Array.isArray(res?.items) ? res.items : [];
      setRooms(items);
      writeViewCache("livepass_rooms_v1", items);
      if (initialRoomId && items.some((r) => r.id === initialRoomId)) {
        setSelectedRoomId(initialRoomId);
      } else if (!selectedRoomId && items.length > 0) {
        setSelectedRoomId(items[0].id);
      }
    } catch {
      // Keep cached list
    } finally {
      setLoading(false);
    }
  }, [initialRoomId, selectedRoomId]);

  useEffect(() => {
    void loadRooms();
  }, [loadRooms]);

  const activeRoom = useMemo(
    () => rooms.find((r) => r.id === selectedRoomId) || rooms[0] || null,
    [rooms, selectedRoomId]
  );

  const activeGuestUrl = useMemo(() => {
    if (!activeRoom) return "https://live.skillpass.space";
    return guestLinkMap[activeRoom.id] || buildLivePassGuestUrl(activeRoom.slug);
  }, [activeRoom, guestLinkMap]);

  const activeTransport = useMemo(() => {
    const count = 1 + callState.peers.length;
    return selectLivePassTransport({
      configuredMode: (activeRoom?.transport_mode as LivePassTransportMode) || "hybrid",
      roomMode: (activeRoom?.mode as LivePassRoomMode) || "meeting",
      participantCount: count,
      sfuAvailable: sfuHealth === "online",
    });
  }, [activeRoom?.mode, activeRoom?.transport_mode, callState.peers.length, sfuHealth]);

  const checkSfuHealth = useCallback(async () => {
    try {
      const r = await fetch("https://live.skillpass.space/api/livepass/health", {
        method: "GET",
      });
      setSfuHealth(r.ok ? "online" : "offline");
    } catch {
      setSfuHealth("offline");
    }
  }, []);

  const handleCreateRoom = async (e: React.FormEvent) => {
    e.preventDefault();
    const title = newTitle.trim();
    if (!title || creating) return;
    setCreating(true);
    try {
      const created = await api.createLivePassRoom({
        title,
        slug: slugifyLivePassRoom(title),
        mode: newMode,
        transport_mode: newTransport,
        e2ee_enabled: newE2ee,
        lobby_enabled: newLobby,
      });
      setRooms((prev) => [created, ...prev]);
      setSelectedRoomId(created.id);
      setNewTitle("");
      setTab("stage");
      onShowToast(
        trf("LivePass szoba létrehozva: {0}", "LivePass room created: {0}", [
          created.title,
        ])
      );
    } catch (err) {
      onShowToast(err instanceof Error ? err.message : String(err));
    } finally {
      setCreating(false);
    }
  };

  const handleGenerateAndCopyInvite = async (room: LivePassRoomDto) => {
    try {
      const res = await api.createLivePassInviteToken(room.id);
      setGuestLinkMap((prev) => ({ ...prev, [room.id]: res.guest_url }));
      setRooms((prev) =>
        prev.map((r) => (r.id === room.id ? { ...r, has_invite_token: true } : r))
      );
      await navigator.clipboard?.writeText(res.guest_url).catch(() => {});
      onShowToast(
        tr(
          "256-bites vendéglink vágólapra másolva (app nélkül nézhető).",
          "256-bit guest link copied (watch in browser without app)."
        )
      );
    } catch (err) {
      onShowToast(err instanceof Error ? err.message : String(err));
    }
  };

  const handleDeleteRoom = async (room: LivePassRoomDto) => {
    try {
      await api.deleteLivePassRoom(room.id);
      setRooms((prev) => prev.filter((r) => r.id !== room.id));
      if (selectedRoomId === room.id) setSelectedRoomId("");
      onShowToast(tr("LivePass szoba törölve.", "LivePass room deleted."));
    } catch (err) {
      onShowToast(err instanceof Error ? err.message : String(err));
    }
  };

  const handleToggleCall = async (wantVideo: boolean) => {
    const engine = callEngineRef.current!;
    if (callState.status === "connected" || callState.status === "joining") {
      await engine.leave();
      if (activeRoom) {
        void api.updateLivePassRoom(activeRoom.id, { status: "ended" }).catch(() => {});
      }
      return;
    }
    let room = activeRoom;
    if (!room) {
      try {
        room = await api.createLivePassRoom({
          title: tr("Gyors LivePass Előadás", "Quick LivePass Session"),
          mode: "webinar",
          transport_mode: "hybrid",
          e2ee_enabled: true,
          lobby_enabled: true,
        });
        setRooms((prev) => [room!, ...prev]);
        setSelectedRoomId(room.id);
      } catch (err) {
        onShowToast(err instanceof Error ? err.message : String(err));
        return;
      }
    }
    void api
      .updateLivePassRoom(room.id, { status: "live" })
      .then((upd) => setRooms((prev) => prev.map((r) => (r.id === upd.id ? upd : r))))
      .catch(() => {});
    await engine.join({
      roomId: `live-${room.slug}`,
      displayName: room.host_name || tr("Előadó", "Host"),
      wantAudio: true,
      wantVideo,
    });
  };

  const handleToggleRecording = () => {
    if (recording) {
      mediaRecRef.current?.stop();
      setRecording(false);
      return;
    }
    const stream = callState.screenStream || callState.localStream;
    if (!stream || typeof MediaRecorder === "undefined") {
      onShowToast(
        tr(
          "Indíts kamerát vagy képernyőmegosztást a felvételhez.",
          "Start camera or screen share before recording."
        )
      );
      return;
    }
    try {
      recChunksRef.current = [];
      const rec = new MediaRecorder(stream);
      rec.ondataavailable = (ev) => {
        if (ev.data.size > 0) recChunksRef.current.push(ev.data);
      };
      rec.onstop = () => {
        const blob = new Blob(recChunksRef.current, { type: "video/webm" });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = `livepass-${activeRoom?.slug || "session"}.webm`;
        a.click();
        window.setTimeout(() => URL.revokeObjectURL(url), 1000);
        onShowToast(
          tr("LivePass felvétel letöltve (.webm).", "LivePass recording downloaded (.webm).")
        );
      };
      rec.start(1000);
      mediaRecRef.current = rec;
      setRecording(true);
    } catch (err) {
      onShowToast(err instanceof Error ? err.message : String(err));
    }
  };

  const handleSaveSummaryToNotesPass = async () => {
    if (!activeRoom) return;
    const md = formatLiveMeetingSummaryMarkdown({
      title: activeRoom.title,
      mode: (activeRoom.mode as LivePassRoomMode) || "meeting",
      guestUrl: activeGuestUrl,
      transcriptLines,
      qaItems,
      polls,
    });
    try {
      await api.createNote({
        title: `LivePass · ${activeRoom.title}`,
        body: md,
        labels: ["livepass", activeRoom.mode],
      });
      onShowToast(
        tr("Összefoglaló elmentve a NotesPass-ba!", "Summary saved to NotesPass!")
      );
      onOpenNotesPass?.();
    } catch (err) {
      onShowToast(err instanceof Error ? err.message : String(err));
    }
  };

  const sortedQa = useMemo(() => sortLiveQaItems(qaItems), [qaItems]);

  const handleAddQa = (e: React.FormEvent) => {
    e.preventDefault();
    const q = qaDraft.trim();
    if (!q) return;
    setQaItems((prev) => [
      {
        id: `qa_${Date.now()}`,
        author: qaAuthor.trim() || tr("Néző", "Viewer"),
        question: q,
        votes: 1,
        answered: false,
        createdAtMs: Date.now(),
      },
      ...prev,
    ]);
    setQaDraft("");
  };

  const handleCreatePoll = (e: React.FormEvent) => {
    e.preventDefault();
    const question = pollDraftQ.trim();
    const opts = pollDraftOpts
      .split("\n")
      .map((s) => s.trim())
      .filter(Boolean);
    if (!question || opts.length < 2) {
      onShowToast(
        tr("Adj meg kérdést és legalább 2 válaszlehetőséget.", "Provide a question and at least 2 options.")
      );
      return;
    }
    setPolls((prev) => [
      {
        id: `poll_${Date.now()}`,
        question,
        closed: false,
        options: opts.map((label, idx) => ({ id: `o_${idx}_${Date.now()}`, label, votes: 0 })),
      },
      ...prev,
    ]);
    setPollDraftQ("");
    setPollDraftOpts("");
  };

  const triggerReaction = (emoji: string) => {
    setReactionFlash(emoji);
    window.setTimeout(() => setReactionFlash(""), 1800);
  };

  if (loading && rooms.length === 0) {
    return (
      <div className="superapp-view" style={{ padding: isMobile ? 12 : 24 }}>
        <ModuleSkeleton variant="cards" />
      </div>
    );
  }

  return (
    <div
      className="superapp-view"
      style={{ display: "flex", flexDirection: "column", height: "100%", overflow: "hidden" }}
    >
      <div
        className="agp-scroll"
        style={{
          flex: "1 1 0%",
          minHeight: 0,
          overflowY: "auto",
          padding: isMobile ? "12px 12px 24px" : "20px 24px 32px",
          display: "flex",
          flexDirection: "column",
          gap: 16,
        }}
      >
        {/* Header */}
        <div
          className="sp-mod-header"
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 12,
            flexWrap: "wrap",
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 12, minWidth: 0 }}>
            <AppIconBadge appId="livepass" size="lg" />
            <div style={{ minWidth: 0 }}>
              <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                <h2 style={{ margin: 0, fontSize: 19 }}>{"LivePass"}</h2>
                <span className="pill-badge">{"live.skillpass.space"}</span>
                <span
                  className="pill-badge"
                  style={{
                    color: activeTransport === "sfu" ? "#0284C7" : "#059669",
                  }}
                >
                  {activeTransport === "sfu" ? "SFU (LiveKit)" : "P2P WebRTC"}
                </span>
                {activeRoom?.e2ee_enabled !== false && (
                  <span className="pill-badge" style={{ color: "#059669" }}>
                    <Lock size={11} /> {"E2EE"}
                  </span>
                )}
                <AiActArt50Badge variant="voice" compact />
              </div>
              <div className="muted-sm">
                {tr(
                  "Előadások, webináriumok és videómeetingek — böngészőből app nélkül nézhető",
                  "Presentations, webinars & video meetings — watch in browser without installing an app"
                )}
              </div>
            </div>
          </div>

          <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
            {activeRoom && (
              <button
                type="button"
                className="btn-sm"
                onClick={() => void handleGenerateAndCopyInvite(activeRoom)}
              >
                <Copy size={13} /> {tr("Vendéglink", "Guest link")}
              </button>
            )}
            <button
              type="button"
              className="btn-sm"
              onClick={() => onOpenTalkPass?.(activeRoom?.linked_talk_channel_id || undefined)}
            >
              <MessageSquare size={13} /> TalkPass
            </button>
            <button
              type="button"
              className={callState.status === "connected" ? "btn-sm danger" : "btn-primary"}
              onClick={() => void handleToggleCall(true)}
            >
              {callState.status === "connected" ? (
                <>
                  <VideoOff size={13} /> {tr("Előadás vége", "End live")}
                </>
              ) : (
                <>
                  <Radio size={13} /> {tr("Élő indítása", "Go Live")}
                </>
              )}
            </button>
          </div>
        </div>

        {/* Segmented Tabs */}
        <div className="seg-group" role="tablist" style={{ alignSelf: "flex-start", flexWrap: "wrap" }}>
          {(
            [
              ["stage", tr("Élő Színpad", "Live Stage"), <Video key="i" size={13} />],
              ["rooms", trf("Szobák ({0})", "Rooms ({0})", [rooms.length]), <Users key="i" size={13} />],
              ["interact", tr("Q&A, Szavazás & Tábla", "Q&A, Polls & Board"), <BarChart3 key="i" size={13} />],
              ["server", tr("Szerver & Biztonság", "Server & Security"), <Server key="i" size={13} />],
            ] as const
          ).map(([id, label, icon]) => (
            <button
              key={id}
              type="button"
              className={`seg-btn ${tab === id ? "active" : ""}`}
              onClick={() => setTab(id)}
            >
              {icon} {label}
            </button>
          ))}
        </div>

        {/* TAB 1: LIVE STAGE */}
        {tab === "stage" && (
          <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
            {/* Active room selector bar */}
            <div
              style={{
                display: "flex",
                alignItems: "center",
                gap: 8,
                flexWrap: "wrap",
                padding: "10px 12px",
                borderRadius: 10,
                border: "1px solid var(--border)",
                borderLeft: "3px solid #0EA5E9",
                background: "var(--panel)",
              }}
            >
              <strong style={{ fontSize: 13 }}>
                {activeRoom ? activeRoom.title : tr("Nincs kiválasztott szoba", "No room selected")}
              </strong>
              {activeRoom && (
                <span className="pill-badge">
                  {activeRoom.mode === "webinar"
                    ? tr("Előadás / Webinárium", "Webinar / Presentation")
                    : tr("Meeting", "Meeting")}
                </span>
              )}
              <span
                className="muted-sm"
                style={{ overflow: "hidden", textOverflow: "ellipsis", maxWidth: "100%" }}
              >
                {activeGuestUrl}
              </span>
              <div style={{ marginLeft: "auto", display: "flex", gap: 6, flexWrap: "wrap" }}>
                <button
                  type="button"
                  className="btn-xs"
                  onClick={() => void openExternalBrowserUrl(activeGuestUrl)}
                >
                  <ExternalLink size={11} /> {tr("Megnyitás böngészőben", "Open in browser")}
                </button>
                <button
                  type="button"
                  className="btn-xs"
                  onClick={() => void handleSaveSummaryToNotesPass()}
                  disabled={!activeRoom}
                >
                  <StickyNote size={11} /> NotesPass
                </button>
              </div>
            </div>

            {/* Stage Video Canvas */}
            <div
              style={{
                position: "relative",
                background: "#0F172A",
                borderRadius: 14,
                border: "1px solid var(--border)",
                minHeight: isMobile ? 240 : 340,
                overflow: "hidden",
                display: "grid",
                gridTemplateColumns:
                  callState.screenStream && !isMobile ? "minmax(0, 1fr) 260px" : "1fr",
                gap: 8,
                padding: 10,
              }}
            >
              {reactionFlash && (
                <div
                  style={{
                    position: "absolute",
                    top: 16,
                    right: 20,
                    fontSize: 36,
                    zIndex: 5,
                    pointerEvents: "none",
                  }}
                >
                  {reactionFlash}
                </div>
              )}

              <div style={{ minWidth: 0, minHeight: 220, display: "flex" }}>
                <StreamPreview
                  stream={callState.screenStream || callState.localStream}
                  muted
                  mirrored={!callState.screenStream}
                  placeholder={tr(
                    "Kattints az „Élő indítása” vagy a „Képernyőmegosztás” gombra a közvetítéshez.",
                    "Click Go Live or Share Screen to start presenting."
                  )}
                />
              </div>

              {callState.screenStream && !isMobile && (
                <div style={{ minWidth: 0, display: "flex", flexDirection: "column", gap: 8 }}>
                  <div style={{ height: 150, borderRadius: 10, overflow: "hidden", background: "#1E293B" }}>
                    <StreamPreview
                      stream={callState.localStream}
                      muted
                      mirrored
                      placeholder={tr("Előadó kamera", "Presenter camera")}
                    />
                  </div>
                  <div style={{ fontSize: 11.5, color: "#CBD5E1", padding: "0 4px" }}>
                    {tr("Előadó kép-a-képben (PiP)", "Presenter picture-in-picture")}
                  </div>
                </div>
              )}
            </div>

            {/* Control Bar */}
            <div
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 8,
                flexWrap: "wrap",
                padding: "10px 12px",
                borderRadius: 10,
                border: "1px solid var(--border)",
                background: "var(--panel)",
              }}
            >
              <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                <button
                  type="button"
                  className={callState.micOn ? "btn-sm" : "btn-sm danger"}
                  onClick={() => callEngineRef.current?.toggleMic()}
                >
                  {callState.micOn ? <Mic size={14} /> : <MicOff size={14} />}{" "}
                  {callState.micOn ? tr("Mikrofon", "Mic") : tr("Némítva", "Muted")}
                </button>
                <button
                  type="button"
                  className={callState.camOn ? "btn-sm" : "btn-sm"}
                  onClick={() => void callEngineRef.current?.toggleCamera()}
                >
                  {callState.camOn ? <Video size={14} /> : <VideoOff size={14} />}{" "}
                  {tr("Kamera", "Camera")}
                </button>
                <button
                  type="button"
                  className={callState.screenOn ? "btn-sm primary" : "btn-sm"}
                  onClick={() => void callEngineRef.current?.toggleScreenShare()}
                >
                  <MonitorUp size={14} /> {tr("Képernyő", "Screen")}
                </button>
                <button
                  type="button"
                  className={recording ? "btn-sm danger" : "btn-sm"}
                  onClick={handleToggleRecording}
                >
                  <Radio size={14} /> {recording ? tr("Felvétel állj", "Stop Rec") : tr("Rögzítés", "Record")}
                </button>
                <button
                  type="button"
                  className={handRaised ? "btn-sm primary" : "btn-sm"}
                  onClick={() => setHandRaised((v) => !v)}
                >
                  <Hand size={14} /> {handRaised ? tr("Kéz fent", "Hand up") : tr("Kézfeltevés", "Raise hand")}
                </button>
              </div>

              <div style={{ display: "flex", gap: 4, flexWrap: "wrap", alignItems: "center" }}>
                {LIVE_STREAM_REACTIONS.map((emoji) => (
                  <button
                    key={emoji}
                    type="button"
                    className="btn-xs"
                    onClick={() => triggerReaction(emoji)}
                    title={tr("Reakció", "Reaction")}
                  >
                    {emoji}
                  </button>
                ))}
              </div>
            </div>

            {/* Lobby & Stage Speakers card */}
            <div
              style={{
                display: "grid",
                gridTemplateColumns: isMobile ? "1fr" : "repeat(auto-fit, minmax(260px, 1fr))",
                gap: 12,
              }}
            >
              <div
                style={{
                  padding: 14,
                  borderRadius: 10,
                  border: "1px solid var(--border)",
                  borderLeft: "3px solid #F59E0B",
                  background: "var(--panel)",
                }}
              >
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 8 }}>
                  <strong style={{ fontSize: 13 }}>
                    <UserCheck size={14} style={{ verticalAlign: "middle" }} />{" "}
                    {trf("Váróterem ({0})", "Lobby ({0})", [lobbyGuests.length])}
                  </strong>
                  <button
                    type="button"
                    className="btn-xs"
                    onClick={() =>
                      setLobbyGuests((prev) => [
                        ...prev,
                        { id: `g_${Date.now()}`, name: `${tr("Vendég", "Guest")} #${prev.length + 1}` },
                      ])
                    }
                  >
                    <Plus size={11} /> {tr("Teszt vendég", "Demo guest")}
                  </button>
                </div>
                {lobbyGuests.length === 0 ? (
                  <div className="muted-sm">
                    {tr("Nincs várakozó vendég.", "No guests waiting in lobby.")}
                  </div>
                ) : (
                  <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                    {lobbyGuests.map((g) => (
                      <div key={g.id} style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                        <span style={{ fontSize: 12.5 }}>{g.name}</span>
                        <div style={{ display: "flex", gap: 4 }}>
                          <button
                            type="button"
                            className="btn-xs primary"
                            onClick={() => {
                              setLobbyGuests((p) => p.filter((x) => x.id !== g.id));
                              setStageSpeakers((p) => [...p, g.name]);
                              onShowToast(trf("Beengedve: {0}", "Admitted: {0}", [g.name]));
                            }}
                          >
                            <Check size={11} /> {tr("Beenged", "Admit")}
                          </button>
                          <button
                            type="button"
                            className="btn-xs"
                            onClick={() => setLobbyGuests((p) => p.filter((x) => x.id !== g.id))}
                          >
                            <X size={11} />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div
                style={{
                  padding: 14,
                  borderRadius: 10,
                  border: "1px solid var(--border)",
                  borderLeft: "3px solid #10B981",
                  background: "var(--panel)",
                }}
              >
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 8 }}>
                  <strong style={{ fontSize: 13 }}>
                    <Users size={14} style={{ verticalAlign: "middle" }} />{" "}
                    {trf("Színpad & Résztvevők ({0})", "Stage & Speakers ({0})", [
                      1 + callState.peers.length + stageSpeakers.length,
                    ])}
                  </strong>
                </div>
                <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                  <span className="pill-badge">{tr("Te (Előadó)", "You (Host)")}</span>
                  {callState.peers.map((p) => (
                    <span key={p.peerId} className="pill-badge">
                      {p.label}
                    </span>
                  ))}
                  {stageSpeakers.map((name) => (
                    <span key={name} className="pill-badge">
                      {name}
                    </span>
                  ))}
                </div>
              </div>
            </div>
          </div>
        )}

        {/* TAB 2: ROOMS & SCHEDULING */}
        {tab === "rooms" && (
          <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
            <form
              onSubmit={handleCreateRoom}
              style={{
                padding: 16,
                borderRadius: 12,
                border: "1px solid var(--border)",
                borderLeft: "3px solid #0EA5E9",
                background: "var(--panel)",
                display: "flex",
                flexDirection: "column",
                gap: 10,
              }}
            >
              <strong style={{ fontSize: 13.5 }}>
                {tr("Új LivePass szoba vagy webinárium", "Create LivePass room or webinar")}
              </strong>
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
                <input
                  value={newTitle}
                  onChange={(e) => setNewTitle(e.target.value)}
                  placeholder={tr("Előadás / meeting címe...", "Session title...")}
                  style={{ flex: "1 1 220px" }}
                />
                <select value={newMode} onChange={(e) => setNewMode(e.target.value as LivePassRoomMode)}>
                  <option value="webinar">{tr("Előadás / Webinárium", "Webinar / Presentation")}</option>
                  <option value="meeting">{tr("Csapat meeting", "Team meeting")}</option>
                </select>
                <select
                  value={newTransport}
                  onChange={(e) => setNewTransport(e.target.value as LivePassTransportMode)}
                >
                  <option value="hybrid">{tr("Hibrid (P2P + SFU)", "Hybrid (P2P + SFU)")}</option>
                  <option value="sfu">{tr("Mindig SFU (live.skillpass.space)", "Always SFU")}</option>
                  <option value="p2p">{tr("Csak P2P (1–4 fő)", "P2P only (1–4)")}</option>
                </select>
                <button type="submit" className="btn-primary" disabled={creating || !newTitle.trim()}>
                  <Plus size={14} /> {tr("Létrehozás", "Create")}
                </button>
              </div>
              <div style={{ display: "flex", gap: 14, flexWrap: "wrap", fontSize: 12.5 }}>
                <label style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                  <input type="checkbox" checked={newE2ee} onChange={(e) => setNewE2ee(e.target.checked)} />
                  {tr("E2EE titkosítás (Zero-Knowledge média)", "E2EE encryption (Zero-Knowledge media)")}
                </label>
                <label style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                  <input type="checkbox" checked={newLobby} onChange={(e) => setNewLobby(e.target.checked)} />
                  {tr("Váróterem (Lobby) vendégeknek", "Lobby approval for guests")}
                </label>
              </div>
            </form>

            {rooms.length === 0 ? (
              <div className="superapp-empty">
                {tr(
                  "Még nincs LivePass szobád. Hozz létre egyet felül, és oszd meg a live.skillpass.space linket!",
                  "No LivePass rooms yet. Create one above and share your live.skillpass.space link!"
                )}
              </div>
            ) : (
              <div style={{ display: "grid", gridTemplateColumns: isMobile ? "1fr" : "repeat(auto-fill, minmax(300px, 1fr))", gap: 12 }}>
                {rooms.map((room) => (
                  <div
                    key={room.id}
                    style={{
                      padding: 14,
                      borderRadius: 10,
                      border: "1px solid var(--border)",
                      borderLeft: `3px solid ${room.status === "live" ? "#DC2626" : room.mode === "webinar" ? "#0EA5E9" : "#10B981"}`,
                      background: "var(--panel)",
                      display: "flex",
                      flexDirection: "column",
                      gap: 8,
                    }}
                  >
                    <div style={{ display: "flex", justifyContent: "space-between", gap: 6 }}>
                      <strong style={{ fontSize: 13.5, overflow: "hidden", textOverflow: "ellipsis" }}>
                        {room.title}
                      </strong>
                      <span className="pill-badge">{room.status}</span>
                    </div>
                    <div className="muted-sm" style={{ fontSize: 11.5, overflow: "hidden", textOverflow: "ellipsis" }}>
                      {guestLinkMap[room.id] || buildLivePassGuestUrl(room.slug)}
                    </div>
                    <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                      <span className="pill-badge">
                        {room.mode === "webinar" ? tr("Webinárium", "Webinar") : tr("Meeting", "Meeting")}
                      </span>
                      <span className="pill-badge">{room.transport_mode.toUpperCase()}</span>
                      {room.e2ee_enabled && <span className="pill-badge">{"E2EE"}</span>}
                    </div>
                    <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginTop: 4 }}>
                      <button
                        type="button"
                        className="btn-xs primary"
                        onClick={() => {
                          setSelectedRoomId(room.id);
                          setTab("stage");
                        }}
                      >
                        <Video size={11} /> {tr("Megnyitás", "Open")}
                      </button>
                      <button
                        type="button"
                        className="btn-xs"
                        onClick={() => void handleGenerateAndCopyInvite(room)}
                      >
                        <Copy size={11} /> {tr("Vendéglink", "Invite link")}
                      </button>
                      {room.linked_project_id && (
                        <button
                          type="button"
                          className="btn-xs"
                          onClick={() => onOpenProjectPass?.(room.linked_project_id)}
                        >
                          <FolderKanban size={11} /> {tr("Projekt", "Project")}
                        </button>
                      )}
                      <button
                        type="button"
                        className="btn-xs danger"
                        style={{ marginLeft: "auto" }}
                        onClick={() => void handleDeleteRoom(room)}
                      >
                        <Trash2 size={11} />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* TAB 3: Q&A, POLLS & WHITEBOARD */}
        {tab === "interact" && (
          <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
            <div style={{ display: "grid", gridTemplateColumns: isMobile ? "1fr" : "1fr 1fr", gap: 14 }}>
              {/* Q&A */}
              <div
                style={{
                  padding: 14,
                  borderRadius: 10,
                  border: "1px solid var(--border)",
                  borderLeft: "3px solid #6366F1",
                  background: "var(--panel)",
                  display: "flex",
                  flexDirection: "column",
                  gap: 10,
                }}
              >
                <strong>
                  <HelpCircle size={14} style={{ verticalAlign: "middle" }} />{" "}
                  {tr("Közönség Q&A", "Audience Q&A")}
                </strong>
                <form onSubmit={handleAddQa} style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                  <input
                    value={qaAuthor}
                    onChange={(e) => setQaAuthor(e.target.value)}
                    placeholder={tr("Név", "Name")}
                    style={{ width: 110 }}
                  />
                  <input
                    value={qaDraft}
                    onChange={(e) => setQaDraft(e.target.value)}
                    placeholder={tr("Kérdés az előadóhoz...", "Ask a question...")}
                    style={{ flex: 1, minWidth: 140 }}
                  />
                  <button type="submit" className="btn-sm primary">
                    <Plus size={13} />
                  </button>
                </form>
                <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                  {sortedQa.length === 0 ? (
                    <div className="muted-sm">{tr("Még nincs kérdés.", "No questions yet.")}</div>
                  ) : (
                    sortedQa.map((q) => (
                      <div
                        key={q.id}
                        style={{
                          padding: "8px 10px",
                          borderRadius: 8,
                          border: "1px solid var(--border)",
                          opacity: q.answered ? 0.6 : 1,
                          display: "flex",
                          alignItems: "center",
                          gap: 8,
                        }}
                      >
                        <div style={{ flex: 1, minWidth: 0 }}>
                          <div style={{ fontSize: 12.5, fontWeight: 600 }}>{q.question}</div>
                          <div className="muted-sm" style={{ fontSize: 11 }}>
                            {q.author} · {new Date(q.createdAtMs).toLocaleTimeString(bcp47, { hour: "2-digit", minute: "2-digit" })}
                          </div>
                        </div>
                        <button
                          type="button"
                          className="btn-xs"
                          onClick={() =>
                            setQaItems((p) =>
                              p.map((x) => (x.id === q.id ? { ...x, votes: x.votes + 1 } : x))
                            )
                          }
                        >
                          <ThumbsUp size={11} /> {q.votes}
                        </button>
                        <button
                          type="button"
                          className={`btn-xs ${q.answered ? "primary" : ""}`}
                          onClick={() =>
                            setQaItems((p) =>
                              p.map((x) => (x.id === q.id ? { ...x, answered: !x.answered } : x))
                            )
                          }
                        >
                          <CheckCircle2 size={11} />
                        </button>
                      </div>
                    ))
                  )}
                </div>
              </div>

              {/* Polls */}
              <div
                style={{
                  padding: 14,
                  borderRadius: 10,
                  border: "1px solid var(--border)",
                  borderLeft: "3px solid #10B981",
                  background: "var(--panel)",
                  display: "flex",
                  flexDirection: "column",
                  gap: 10,
                }}
              >
                <strong>
                  <BarChart3 size={14} style={{ verticalAlign: "middle" }} />{" "}
                  {tr("Élő Szavazás (Poll)", "Live Polls")}
                </strong>
                <form onSubmit={handleCreatePoll} style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                  <input
                    value={pollDraftQ}
                    onChange={(e) => setPollDraftQ(e.target.value)}
                    placeholder={tr("Szavazás kérdése...", "Poll question...")}
                  />
                  <textarea
                    value={pollDraftOpts}
                    onChange={(e) => setPollDraftOpts(e.target.value)}
                    rows={2}
                    placeholder={tr("Opciók (soronként egy)...", "Options (one per line)...")}
                  />
                  <button type="submit" className="btn-sm primary" style={{ alignSelf: "flex-start" }}>
                    <Plus size={13} /> {tr("Új szavazás", "Create poll")}
                  </button>
                </form>

                {polls.map((poll) => {
                  const tallied = tallyLivePoll(poll);
                  return (
                    <div key={poll.id} style={{ display: "flex", flexDirection: "column", gap: 6, borderTop: "1px solid var(--border)", paddingTop: 8 }}>
                      <strong style={{ fontSize: 12.5 }}>
                        {poll.question}{" "}
                        <span className="muted-sm">({tallied.totalVotes})</span>
                      </strong>
                      {tallied.rows.map((r) => (
                        <button
                          key={r.id}
                          type="button"
                          onClick={() =>
                            setPolls((p) =>
                              p.map((pl) =>
                                pl.id === poll.id
                                  ? {
                                      ...pl,
                                      options: pl.options.map((o) =>
                                        o.id === r.id ? { ...o, votes: o.votes + 1 } : o
                                      ),
                                    }
                                  : pl
                              )
                            )
                          }
                          style={{
                            position: "relative",
                            overflow: "hidden",
                            border: "1px solid var(--border)",
                            borderRadius: 7,
                            padding: "6px 10px",
                            background: "var(--panel-alt)",
                            color: "var(--text)",
                            display: "flex",
                            justifyContent: "space-between",
                            cursor: "pointer",
                            fontSize: 12,
                          }}
                        >
                          <span
                            style={{
                              position: "absolute",
                              left: 0,
                              top: 0,
                              bottom: 0,
                              width: `${r.pct}%`,
                              background: "rgba(14, 165, 233, 0.22)",
                              pointerEvents: "none",
                            }}
                          />
                          <span style={{ position: "relative" }}>{r.label}</span>
                          <strong style={{ position: "relative" }}>{r.pct}%</strong>
                        </button>
                      ))}
                    </div>
                  );
                })}
              </div>
            </div>

            <div
              style={{
                padding: 12,
                borderRadius: 10,
                border: "1px solid var(--border)",
                background: "var(--panel)",
              }}
            >
              <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 8 }}>
                {tr("Közös Rajztábla", "Shared Whiteboard")}
              </div>
              <TalkWhiteboard
                channelName={activeRoom?.title || "LivePass Stage"}
                currentUserLabel={activeRoom?.host_name || tr("Te (Előadó)", "You (Host)")}
                strokes={wbStrokes}
                onSaveStrokes={(next) => {
                  setWbStrokes(next);
                  setTranscriptLines((p) => [
                    ...p,
                    tr("Rajztábla pillanatkép mentve.", "Whiteboard snapshot saved."),
                  ]);
                }}
                onBroadcastStroke={(stroke) => {
                  setWbStrokes((prev) => [...prev, stroke]);
                }}
                onBroadcastClear={() => {
                  setWbStrokes([]);
                  onShowToast(tr("Törölve", "Deleted"));
                }}
              />
            </div>
          </div>
        )}

        {/* TAB 4: SERVER & SECURITY */}
        {tab === "server" && (
          <div style={{ display: "grid", gridTemplateColumns: isMobile ? "1fr" : "repeat(auto-fit, minmax(290px, 1fr))", gap: 14 }}>
            <div
              style={{
                padding: 16,
                borderRadius: 12,
                border: "1px solid var(--border)",
                borderLeft: "3px solid #0EA5E9",
                background: "var(--panel)",
                display: "flex",
                flexDirection: "column",
                gap: 8,
              }}
            >
              <strong>
                <Globe size={14} style={{ verticalAlign: "middle" }} />{" "}
                {tr("EU Cosmos SFU Szerver", "EU Cosmos SFU Server")}
              </strong>
              <div className="muted-sm">https://live.skillpass.space · wss://live.skillpass.space/rtc</div>
              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <span className="pill-badge">
                  {sfuHealth === "online"
                    ? tr("SFU Online", "SFU Online")
                    : sfuHealth === "offline"
                      ? tr("P2P fallback (SFU előkészítés alatt)", "P2P fallback (SFU pending M3 deploy)")
                      : tr("Ellenőrizetlen", "Not checked")}
                </span>
                <button type="button" className="btn-xs" onClick={() => void checkSfuHealth()}>
                  <RefreshCw size={11} /> {tr("Ellenőrzés", "Check")}
                </button>
              </div>
            </div>

            <div
              style={{
                padding: 16,
                borderRadius: 12,
                border: "1px solid var(--border)",
                borderLeft: "3px solid #10B981",
                background: "var(--panel)",
                display: "flex",
                flexDirection: "column",
                gap: 6,
              }}
            >
              <strong>
                <ShieldCheck size={14} style={{ verticalAlign: "middle" }} />{" "}
                {tr("Hibrid & Zero-Knowledge védelem", "Hybrid & Zero-Knowledge Security")}
              </strong>
              <div className="muted-sm">
                {tr(
                  "• 1–4 fő: P2P WebRTC (turn.skillpass.space)\n• 5–500+ fő / előadás: LiveKit SFU (Apache-2.0)\n• 256-bites CSPRNG vendéglink (csak SHA-256 hash tárolva)\n• Cloudflare DNS Only (szürke felhő) + Caddy TLS 1.3",
                  "• 1–4 peers: P2P WebRTC (turn.skillpass.space)\n• 5–500+ / webinar: LiveKit SFU (Apache-2.0)\n• 256-bit CSPRNG guest link (SHA-256 hash stored)\n• Cloudflare DNS Only + Caddy TLS 1.3"
                )}
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
