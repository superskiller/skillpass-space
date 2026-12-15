import React, { useEffect, useRef, useState } from "react";
import {
  Copy,
  ExternalLink,
  Languages,
  Link2,
  Mic,
  MicOff,
  MonitorUp,
  Phone,
  PhoneOff,
  Radio,
  Settings2,
  Share2,
  Square,
  UserPlus,
  Video,
  VideoOff,
  X,
} from "lucide-react";
import type { TalkSyncStatusDto } from "../types/api";
import { getPublicCallGuestUrl, openExternalBrowserUrl } from "../api/client";
import { useI18n } from "../i18n/I18nContext";
import {
  listCallMediaDevices,
  TalkCallEngine,
  type MediaDeviceLists,
  type TalkCallState,
} from "../utils/webrtcCall";

interface TalkCallStageProps {
  channelId: string;
  channelName: string;
  currentUserLabel: string;
  syncStatus?: TalkSyncStatusDto | null;
  transcribing: boolean;
  recording: boolean;
  subtitleLang: string;
  onChangeSubtitleLang: (lang: string) => void;
  onToggleTranscript: () => void;
  onToggleRecord: () => void;
  engine: TalkCallEngine;
  onShowToast: (msg: string) => void;
}

const StreamVideo: React.FC<{
  stream: MediaStream | null;
  muted?: boolean;
  mirrored?: boolean;
}> = ({ stream, muted, mirrored }) => {
  const ref = useRef<HTMLVideoElement | null>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.srcObject = stream;
    if (stream) {
      el.play().catch(() => {});
    }
  }, [stream]);
  return (
    <video
      ref={ref}
      autoPlay
      playsInline
      muted={muted}
      className={mirrored ? "mirrored" : ""}
    />
  );
};

const StreamAudio: React.FC<{ stream: MediaStream | null }> = ({ stream }) => {
  const ref = useRef<HTMLAudioElement | null>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.srcObject = stream;
    if (stream) {
      el.play().catch(() => {});
    }
  }, [stream]);
  return <audio ref={ref} autoPlay playsInline style={{ display: "none" }} />;
};

function formatElapsed(startedAtMs: number | null, nowMs: number): string {
  if (!startedAtMs) return "00:00";
  const sec = Math.max(0, Math.floor((nowMs - startedAtMs) / 1000));
  const mm = String(Math.floor(sec / 60)).padStart(2, "0");
  const ss = String(sec % 60).padStart(2, "0");
  return `${mm}:${ss}`;
}

export const TalkCallStage: React.FC<TalkCallStageProps> = ({
  channelId,
  channelName,
  currentUserLabel,
  syncStatus,
  transcribing,
  recording,
  subtitleLang,
  onChangeSubtitleLang,
  onToggleTranscript,
  onToggleRecord,
  engine,
  onShowToast,
}) => {
  const { tr, trf } = useI18n();
  const [callState, setCallState] = useState<TalkCallState>(() => engine.getState());
  const [devices, setDevices] = useState<MediaDeviceLists>({ audioInputs: [], videoInputs: [] });
  const [selectedAudioId, setSelectedAudioId] = useState("");
  const [selectedVideoId, setSelectedVideoId] = useState("");
  const [showDevices, setShowDevices] = useState(false);
  const [showInviteModal, setShowInviteModal] = useState(false);
  const [guestUrl, setGuestUrl] = useState("");
  const [nowMs, setNowMs] = useState(Date.now());

  // Manual P2P fallback state
  const [inviteTab, setInviteTab] = useState<"guest" | "manual">("guest");
  const [manualOfferOut, setManualOfferOut] = useState("");
  const [manualRemoteOfferIn, setManualRemoteOfferIn] = useState("");
  const [manualAnswerOut, setManualAnswerOut] = useState("");
  const [manualRemoteAnswerIn, setManualRemoteAnswerIn] = useState("");

  useEffect(() => {
    const unsub = engine.subscribe(setCallState);
    return unsub;
  }, [engine]);

  useEffect(() => {
    if (callState.status !== "connected") return;
    const t = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(t);
  }, [callState.status]);

  useEffect(() => {
    getPublicCallGuestUrl(channelId).then(setGuestUrl).catch(() => {});
  }, [channelId]);

  const refreshDevices = async () => {
    const list = await listCallMediaDevices();
    setDevices(list);
  };

  const inCall = callState.status === "connected" || callState.status === "joining";
  const inThisRoom = inCall && callState.roomId === channelId;

  const startCall = async (wantVideo: boolean) => {
    await engine.join({
      roomId: channelId,
      displayName: currentUserLabel,
      wantAudio: true,
      wantVideo,
      audioDeviceId: selectedAudioId || undefined,
      videoDeviceId: selectedVideoId || undefined,
    });
    await refreshDevices();
  };

  const copyGuestLink = async () => {
    const url = guestUrl || (await getPublicCallGuestUrl(channelId));
    await navigator.clipboard.writeText(url);
    onShowToast(tr("Vendég híváslink vágólapra másolva.", "Guest call link copied to clipboard."));
  };

  const openGuestWindow = async () => {
    const url = guestUrl || (await getPublicCallGuestUrl(channelId));
    await openExternalBrowserUrl(url);
  };

  return (
    <div className="talk-call-shell">
      <div className="talk-call-toolbar">
        <div className="talk-call-status-left">
          {inThisRoom ? (
            <span className="pill-badge ok">
              <Radio size={11} /> {tr("Élő hívás", "Live call")} · {formatElapsed(callState.startedAtMs, nowMs)} ·{" "}
              {callState.peers.length + 1} {tr("fő", "participants")}
            </span>
          ) : (
            <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
              <span className="muted-sm">
                {trf("TalkPass WebRTC Szoba · #{0}", "TalkPass WebRTC Room · #{0}", [channelName])}
              </span>
              <span
                className={`pill-badge ${syncStatus?.p2p_active && (syncStatus?.authorized_peers ?? 0) > 0 ? "ok" : ""}`}
                title={tr(
                  "Iroh P2P WebRTC jelzéshíd Windows / Mac gépek között",
                  "Iroh P2P WebRTC signaling bridge between Windows / Mac"
                )}
              >
                {syncStatus?.p2p_active
                  ? (syncStatus?.authorized_peers ?? 0) > 0
                    ? trf("P2P jelzés aktív ({0} gép)", "P2P signaling active ({0} peers)", [syncStatus?.authorized_peers])
                    : tr("P2P jelzés kész", "P2P signaling ready")
                  : tr("Helyi hívás", "Local call")}
              </span>
            </div>
          )}
          {callState.warning && <span className="talk-warn-pill">{callState.warning}</span>}
        </div>

        <div className="talk-call-actions-right">
          {!inThisRoom ? (
            <>
              <button
                type="button"
                className="btn-sm primary"
                onClick={() => void startCall(true)}
              >
                <Video size={14} /> {tr("Videóhívás indítása", "Start Video Call")}
              </button>
              <button type="button" className="btn-sm" onClick={() => void startCall(false)}>
                <Phone size={14} /> {tr("Hanghívás", "Audio Call")}
              </button>
            </>
          ) : (
            <button type="button" className="btn-sm danger" onClick={() => void engine.leave()}>
              <PhoneOff size={14} /> {tr("Kilépés", "Leave")}
            </button>
          )}
          <button
            type="button"
            className="btn-sm"
            onClick={() => setShowInviteModal(true)}
            title={tr("Résztvevő vagy böngészős vendég meghívása", "Invite participant or browser guest")}
          >
            <UserPlus size={14} /> {tr("Meghívás / P2P", "Invite / P2P")}
          </button>
          <button
            type="button"
            className="btn-sm"
            onClick={() => void openGuestWindow()}
            title={tr(
              "Második hívó fél megnyitása böngészőben teszthez",
              "Open second caller in browser for testing"
            )}
          >
            <ExternalLink size={13} /> {tr("Vendég teszt", "Guest Test")}
          </button>
          <button
            type="button"
            className={`btn-sm ${showDevices ? "primary" : ""}`}
            onClick={() => {
              setShowDevices((v) => !v);
              void refreshDevices();
            }}
            title={tr("Kamera és mikrofon választása", "Select camera and microphone")}
          >
            <Settings2 size={14} />
          </button>
        </div>
      </div>

      {showDevices && (
        <div className="talk-device-bar">
          <label>
            <span>{tr("Mikrofon:", "Microphone:")}</span>
            <select
              value={selectedAudioId}
              onChange={(e) => {
                setSelectedAudioId(e.target.value);
                if (inThisRoom) void engine.switchInputDevice("audio", e.target.value);
              }}
            >
              <option value="">{tr("Alapértelmezett", "Default")}</option>
              {devices.audioInputs.map((d) => (
                <option key={d.deviceId} value={d.deviceId}>
                  {d.label ||
                    trf("Mikrofon ({0})", "Microphone ({0})", [d.deviceId.slice(0, 6)])}
                </option>
              ))}
            </select>
          </label>
          <label>
            <span>{tr("Kamera:", "Camera:")}</span>
            <select
              value={selectedVideoId}
              onChange={(e) => {
                setSelectedVideoId(e.target.value);
                if (inThisRoom) void engine.switchInputDevice("video", e.target.value);
              }}
            >
              <option value="">{tr("Alapértelmezett", "Default")}</option>
              {devices.videoInputs.map((d) => (
                <option key={d.deviceId} value={d.deviceId}>
                  {d.label ||
                    trf("Kamera ({0})", "Camera ({0})", [d.deviceId.slice(0, 6)])}
                </option>
              ))}
            </select>
          </label>
        </div>
      )}

      {inThisRoom && (
        <div className="talk-video-stage">
          <div className="talk-video-grid">
            <div
              className={`talk-video-tile ${callState.speakingLevel > 0.08 ? "speaking" : ""}`}
            >
              {callState.camOn && callState.localStream ? (
                <StreamVideo stream={callState.localStream} muted mirrored />
              ) : (
                <div className="talk-avatar-badge">
                  {(currentUserLabel || tr("ÉN", "ME")).slice(0, 2).toUpperCase()}
                </div>
              )}
              <div className="talk-tile-footer">
                <span>
                  {currentUserLabel} ({tr("Te", "You")}) {!callState.micOn ? `· ${tr("Némítva", "Muted")}` : ""}
                </span>
                {callState.micOn && (
                  <span
                    className="talk-vu-dot"
                    style={{ opacity: Math.max(0.25, callState.speakingLevel) }}
                  />
                )}
              </div>
            </div>

            {callState.screenOn && callState.screenStream && (
              <div className="talk-video-tile screen">
                <StreamVideo stream={callState.screenStream} muted />
                <div className="talk-tile-footer">
                  <span>{tr("Megosztott képernyőd", "Your shared screen")}</span>
                </div>
              </div>
            )}

            {callState.peers.map((p) => (
              <div key={p.peerId} className="talk-video-tile">
                {p.stream && p.stream.getVideoTracks().length > 0 ? (
                  <StreamVideo stream={p.stream} />
                ) : (
                  <div className="talk-avatar-badge">{p.label.slice(0, 2).toUpperCase()}</div>
                )}
                {p.stream && p.stream.getVideoTracks().length === 0 && (
                  <StreamAudio stream={p.stream} />
                )}
                <div className="talk-tile-footer">
                  <span>
                    {p.label} {p.micMuted ? "· 🔇" : ""} · {p.connectionState}
                  </span>
                </div>
              </div>
            ))}
          </div>

          <div className="talk-floating-dock">
            <button
              type="button"
              className={`dock-btn ${callState.micOn ? "on" : ""}`}
              onClick={() => void engine.toggleMic()}
            >
              {callState.micOn ? <Mic size={16} /> : <MicOff size={16} />}
              <span>{callState.micOn ? tr("Mikrofon", "Mic") : tr("Némítva", "Muted")}</span>
            </button>
            <button
              type="button"
              className={`dock-btn ${callState.camOn ? "on" : ""}`}
              onClick={() => void engine.toggleCamera(selectedVideoId || undefined)}
            >
              {callState.camOn ? <Video size={16} /> : <VideoOff size={16} />}
              <span>{tr("Kamera", "Camera")}</span>
            </button>
            <button
              type="button"
              className={`dock-btn ${callState.screenOn ? "on" : ""}`}
              onClick={() => void engine.toggleScreenShare()}
            >
              <MonitorUp size={16} />
              <span>{tr("Képernyő", "Screen")}</span>
            </button>
            <button
              type="button"
              className={`dock-btn ${transcribing ? "on" : ""}`}
              onClick={onToggleTranscript}
            >
              <Mic size={16} />
              <span>{transcribing ? tr("Átírás BE", "Transcript ON") : tr("Átirat", "Transcript")}</span>
            </button>
            <button
              type="button"
              className={`dock-btn ${recording ? "danger" : ""}`}
              onClick={onToggleRecord}
            >
              <Square size={14} />
              <span>{recording ? "STOP" : tr("Felvétel", "Record")}</span>
            </button>
            <label className="talk-sub-select dock-sub">
              <Languages size={13} />
              <select
                className="lang-select"
                value={subtitleLang}
                onChange={(e) => onChangeSubtitleLang(e.target.value)}
              >
                <option value="en">EN</option>
                <option value="hu">HU</option>
                <option value="de">DE</option>
                <option value="es">ES</option>
                <option value="tr">TR</option>
                <option value="ro">RO</option>
                <option value="sk">SK</option>
                <option value="sr">SR</option>
                <option value="off">{tr("Ki", "Off")}</option>
              </select>
            </label>
            <button
              type="button"
              className="dock-btn danger"
              onClick={() => void engine.leave()}
            >
              <PhoneOff size={16} />
              <span>{tr("Befejezés", "End Call")}</span>
            </button>
          </div>
        </div>
      )}

      {showInviteModal && (
        <div className="modal-backdrop" onClick={() => setShowInviteModal(false)}>
          <div className="modal-box" style={{ maxWidth: 560 }} onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <Share2 size={18} color="#2563eb" />
                <strong>{tr("Hívás megosztása & P2P kapcsolat", "Share Call & P2P Connection")}</strong>
              </div>
              <button
                type="button"
                className="icon-btn"
                onClick={() => setShowInviteModal(false)}
              >
                <X size={16} />
              </button>
            </div>
            <div className="modal-body">
              <div className="seg-group" style={{ marginBottom: 12 }}>
                <button
                  type="button"
                  className={`seg-btn ${inviteTab === "guest" ? "active" : ""}`}
                  onClick={() => setInviteTab("guest")}
                >
                  <Link2 size={13} /> {tr("Böngészős Vendég Link", "Browser Guest Link")}
                </button>
                <button
                  type="button"
                  className={`seg-btn ${inviteTab === "manual" ? "active" : ""}`}
                  onClick={() => setInviteTab("manual")}
                >
                  {tr("Szerver nélküli Kézi P2P (SDP)", "Serverless Manual P2P (SDP)")}
                </button>
              </div>

              {inviteTab === "guest" ? (
                <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                  <p className="muted-sm" style={{ margin: 0 }}>
                    <strong>
                      {tr(
                        "Másik SkillPass Space gépről (Windows / Mac):",
                        "From another SkillPass Space machine (Windows / Mac):"
                      )}
                    </strong>{" "}
                    {tr(
                      "egyszerűen nyisd meg ugyanezt a szobát a TalkPass-ban és kattints a Videó/Hanghívásra — az Iroh P2P híd automatikusan összeköti a hívást! Az alábbi link ugyanazon a gépen futó böngészős vendéghez szól:",
                      "simply open this same room in TalkPass and click Video/Audio Call — the Iroh P2P bridge connects automatically! The link below is for a browser guest on this same machine:"
                    )}
                  </p>
                  <div style={{ display: "flex", gap: 8 }}>
                    <input readOnly value={guestUrl} style={{ flex: 1 }} />
                    <button
                      type="button"
                      className="btn-sm primary"
                      onClick={() => void copyGuestLink()}
                    >
                      <Copy size={13} /> {tr("Másolás", "Copy")}
                    </button>
                    <button
                      type="button"
                      className="btn-sm"
                      onClick={() => void openGuestWindow()}
                    >
                      <ExternalLink size={13} /> {tr("Megnyitás", "Open")}
                    </button>
                  </div>
                </div>
              ) : (
                <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                  <p className="muted-sm" style={{ margin: 0 }}>
                    {tr(
                      "Közvetlen SDP Offer/Answer csere jelzőszerver nélkül:",
                      "Direct SDP Offer/Answer exchange without signaling server:"
                    )}
                  </p>
                  <button
                    type="button"
                    className="btn-sm primary"
                    onClick={async () => {
                      try {
                        setManualOfferOut(await engine.createManualOfferCode());
                      } catch (e) {
                        onShowToast(String(e));
                      }
                    }}
                  >
                    {tr("1. Kézi Offer kód generálása", "1. Generate Manual Offer Code")}
                  </button>
                  {manualOfferOut && (
                    <textarea
                      rows={3}
                      readOnly
                      value={manualOfferOut}
                      onClick={(e) => (e.target as HTMLTextAreaElement).select()}
                    />
                  )}
                  <input
                    value={manualRemoteAnswerIn}
                    onChange={(e) => setManualRemoteAnswerIn(e.target.value)}
                    placeholder={tr(
                      "2. Illeszd be a másik fél Answer kódját...",
                      "2. Paste partner's Answer code..."
                    )}
                  />
                  {manualRemoteAnswerIn && (
                    <button
                      type="button"
                      className="btn-sm"
                      onClick={() =>
                        engine
                          .acceptManualAnswerCode(manualRemoteAnswerIn)
                          .then(() =>
                            onShowToast(
                              tr("Kézi P2P kapcsolat felépült!", "Manual P2P connection established!")
                            )
                          )
                          .catch((e) => onShowToast(String(e)))
                      }
                    >
                      {tr("Answer elfogadása", "Accept Answer")}
                    </button>
                  )}
                  <hr style={{ border: "none", borderTop: "1px solid var(--border)", width: "100%" }} />
                  <input
                    value={manualRemoteOfferIn}
                    onChange={(e) => setManualRemoteOfferIn(e.target.value)}
                    placeholder={tr(
                      "Vagy: Partner Offer kód beillesztése válaszhoz...",
                      "Or: Paste partner's Offer code to answer..."
                    )}
                  />
                  {manualRemoteOfferIn && (
                    <button
                      type="button"
                      className="btn-sm primary"
                      onClick={async () => {
                        try {
                          setManualAnswerOut(await engine.acceptManualOfferCode(manualRemoteOfferIn));
                        } catch (e) {
                          onShowToast(String(e));
                        }
                      }}
                    >
                      {tr("Answer kód generálása", "Generate Answer Code")}
                    </button>
                  )}
                  {manualAnswerOut && <textarea rows={3} readOnly value={manualAnswerOut} />}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
