import { api, getPublicCallWsUrl, getPublicCallFallbackWsUrl } from "../api/client";
import { getActiveUiLang, translatePair, translateTemplate } from "../i18n/I18nContext";
import { readCachedSovereignty, resolveEffectiveEndpoints } from "./sovereignty";

export interface CallPeerMedia {
  peerId: string;
  label: string;
  stream: MediaStream | null;
  micMuted: boolean;
  camOn: boolean;
  screenOn: boolean;
  connectionState: string;
}

export interface TalkCallState {
  status: "idle" | "joining" | "connected" | "error";
  roomId: string;
  selfPeer: string;
  displayName: string;
  localStream: MediaStream | null;
  screenStream: MediaStream | null;
  micOn: boolean;
  camOn: boolean;
  screenOn: boolean;
  speakingLevel: number;
  peers: CallPeerMedia[];
  warning: string;
  startedAtMs: number | null;
}

export interface MediaDeviceLists {
  audioInputs: MediaDeviceInfo[];
  videoInputs: MediaDeviceInfo[];
}

async function resolveIceConfig(): Promise<RTCConfiguration> {
  const cached = readCachedSovereignty();
  const eff = resolveEffectiveEndpoints(cached);
  if (eff.mode === "local_only") {
    return { iceServers: [] };
  }
  try {
    const customTurn = (window.localStorage.getItem("skillpass-turn-url") || "").trim();
    if (customTurn) {
      return { iceServers: [{ urls: customTurn }] };
    }
  } catch {
    // Ignore storage access errors in sandboxed contexts
  }
  try {
    const res = await api.getTalkIceServers();
    if (res && Array.isArray(res.iceServers)) {
      return { iceServers: res.iceServers };
    }
  } catch {
    // Fall back deterministically per mode below
  }
  if (eff.mode === "standard") {
    return {
      iceServers: [
        { urls: "stun:stun.l.google.com:19302" },
        { urls: "stun:stun1.l.google.com:19302" },
      ],
    };
  }
  const servers: RTCIceServer[] = [];
  if (eff.stun_url) servers.push({ urls: eff.stun_url });
  if (eff.turn_url) servers.push({ urls: eff.turn_url });
  return { iceServers: servers };
}

function sanitizePeerLabel(name: string): string {
  const clean = name
    .trim()
    .replace(/[^a-zA-Z0-9\u00e1\u00e9\u00ed\u00f3\u00f6\u0151\u00fa\u00fc\u0171\u00c1\u00c9\u00cd\u00d3\u00d6\u0150\u00da\u00dc\u0170_ -]/g, "")
    .replace(/\s+/g, "_")
    .slice(0, 20);
  return clean || translatePair(getActiveUiLang(), "Tag", "Member");
}

function peerDisplayLabel(peerId: string): string {
  const idx = peerId.lastIndexOf(":");
  const base = idx > 0 ? peerId.slice(0, idx) : peerId;
  return base.replace(/_/g, " ");
}

function encodeSdpPayload(obj: unknown): string {
  const json = JSON.stringify(obj);
  const bytes = new TextEncoder().encode(json);
  let bin = "";
  bytes.forEach((b) => {
    bin += String.fromCharCode(b);
  });
  return btoa(bin);
}

function decodeSdpPayload<T>(code: string): T {
  const bin = atob(code.trim());
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  const json = new TextDecoder().decode(bytes);
  return JSON.parse(json) as T;
}

function waitIceGatheringComplete(pc: RTCPeerConnection, timeoutMs = 2500): Promise<void> {
  if (pc.iceGatheringState === "complete") return Promise.resolve();
  return new Promise((resolve) => {
    const timer = window.setTimeout(() => {
      pc.removeEventListener("icegatheringstatechange", onChange);
      resolve();
    }, timeoutMs);
    const onChange = () => {
      if (pc.iceGatheringState === "complete") {
        window.clearTimeout(timer);
        pc.removeEventListener("icegatheringstatechange", onChange);
        resolve();
      }
    };
    pc.addEventListener("icegatheringstatechange", onChange);
  });
}

export async function listCallMediaDevices(): Promise<MediaDeviceLists> {
  if (!navigator.mediaDevices?.enumerateDevices) {
    return { audioInputs: [], videoInputs: [] };
  }
  const all = await navigator.mediaDevices.enumerateDevices().catch(() => []);
  return {
    audioInputs: all.filter((d) => d.kind === "audioinput"),
    videoInputs: all.filter((d) => d.kind === "videoinput"),
  };
}

export class TalkCallEngine {
  private state: TalkCallState = {
    status: "idle",
    roomId: "",
    selfPeer: "",
    displayName: "",
    localStream: null,
    screenStream: null,
    micOn: false,
    camOn: false,
    screenOn: false,
    speakingLevel: 0,
    peers: [],
    warning: "",
    startedAtMs: null,
  };

  private listeners = new Set<(s: TalkCallState) => void>();
  private ws: WebSocket | null = null;
  private secondaryWs: WebSocket | null = null;
  private pcs = new Map<string, RTCPeerConnection>();
  private peerStates = new Map<string, CallPeerMedia>();
  private peerStreams = new Map<string, MediaStream>();
  private pendingIce = new Map<string, RTCIceCandidateInit[]>();
  private makingOffer = new Map<string, boolean>();
  private seenSignals = new Map<string, number>();
  private manualPc: RTCPeerConnection | null = null;
  private audioCtx: AudioContext | null = null;
  private levelTimer: number | null = null;
  private syncTimer: number | null = null;
  private resolvedIceConfig: RTCConfiguration | null = null;
  private closedIntentional = false;

  subscribe(fn: (s: TalkCallState) => void): () => void {
    this.listeners.add(fn);
    fn(this.state);
    return () => {
      this.listeners.delete(fn);
    };
  }

  getState(): TalkCallState {
    return this.state;
  }

  private emit(partial?: Partial<TalkCallState>) {
    this.state = {
      ...this.state,
      ...partial,
      peers: Array.from(this.peerStates.values()),
    };
    for (const fn of this.listeners) {
      fn(this.state);
    }
  }

  private sendSignal(type: string, extra: Record<string, unknown> = {}) {
    const payload = JSON.stringify({
      room: `call:${this.state.roomId}`,
      peer: this.state.selfPeer,
      type,
      ...extra,
    });
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      try {
        this.ws.send(payload);
      } catch {
        // ignore send errors
      }
    }
    if (this.secondaryWs && this.secondaryWs.readyState === WebSocket.OPEN) {
      try {
        this.secondaryWs.send(payload);
      } catch {
        // ignore secondary send errors
      }
    }
  }

  private setupAudioMeter(stream: MediaStream | null) {
    this.stopAudioMeter();
    if (!stream || stream.getAudioTracks().length === 0) return;
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;

    try {
      const ctx = new AudioCtx();
      const src = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 256;
      src.connect(analyser);
      const data = new Uint8Array(analyser.frequencyBinCount);
      this.audioCtx = ctx;

      this.levelTimer = window.setInterval(() => {
        if (!this.state.micOn) {
          if (this.state.speakingLevel !== 0) {
            this.emit({ speakingLevel: 0 });
          }
          return;
        }
        analyser.getByteFrequencyData(data);
        let sum = 0;
        for (let i = 0; i < data.length; i++) sum += data[i];
        const avg = sum / data.length / 255;
        const normalized = Math.min(1, avg * 3.2);
        this.emit({ speakingLevel: normalized });
      }, 140);
    } catch {
      // ignore AudioContext restriction if headless
    }
  }

  private stopAudioMeter() {
    if (this.levelTimer !== null) {
      window.clearInterval(this.levelTimer);
      this.levelTimer = null;
    }
    if (this.audioCtx) {
      this.audioCtx.close().catch(() => {});
      this.audioCtx = null;
    }
  }

  async join(opts: {
    roomId: string;
    displayName: string;
    wantAudio: boolean;
    wantVideo: boolean;
    audioDeviceId?: string;
    videoDeviceId?: string;
  }): Promise<void> {
    await this.leave();
    this.closedIntentional = false;
    this.resolvedIceConfig = await resolveIceConfig();
    const suffix = Math.random().toString(36).slice(2, 6);
    const selfPeer = `${sanitizePeerLabel(opts.displayName)}:${suffix}`;

    this.emit({
      status: "joining",
      roomId: opts.roomId,
      selfPeer,
      displayName: opts.displayName,
      warning: "",
    });

    let stream: MediaStream | null = null;
    let micOn = false;
    let camOn = false;
    let warning = "";

    if ((opts.wantAudio || opts.wantVideo) && navigator.mediaDevices?.getUserMedia) {
      const audioConstraint: boolean | MediaTrackConstraints = opts.wantAudio
        ? opts.audioDeviceId
          ? { deviceId: { exact: opts.audioDeviceId } }
          : true
        : false;
      const videoConstraint: boolean | MediaTrackConstraints = opts.wantVideo
        ? opts.videoDeviceId
          ? { deviceId: { exact: opts.videoDeviceId }, width: { ideal: 1280 }, height: { ideal: 720 } }
          : { width: { ideal: 1280 }, height: { ideal: 720 } }
        : false;

      try {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: audioConstraint,
          video: videoConstraint,
        });
        micOn = stream.getAudioTracks().length > 0 && opts.wantAudio;
        camOn = stream.getVideoTracks().length > 0 && opts.wantVideo;
      } catch (err) {
        if (opts.wantAudio && opts.wantVideo) {
          try {
            stream = await navigator.mediaDevices.getUserMedia({
              audio: audioConstraint,
              video: false,
            });
            micOn = stream.getAudioTracks().length > 0;
            camOn = false;
            warning = translatePair(
              getActiveUiLang(),
              "Kamera nem elérhető — a hívás csak hang módban indult el.",
              "Camera unavailable — call started in audio-only mode."
            );
          } catch (err2) {
            warning = translateTemplate(getActiveUiLang(), "Mikrofon/kamera nem elérhető ({0}) — hallgatói módban csatlakoztál.", "Microphone/camera unavailable ({0}) — joined in listener mode.", [String(err2)]);
          }
        } else {
          warning = translateTemplate(getActiveUiLang(), "Médiaeszköz hiba ({0}) — hallgatói módban csatlakoztál.", "Media device error ({0}) — joined in listener mode.", [String(err)]);
        }
      }
    } else if (opts.wantAudio || opts.wantVideo) {
      warning = translatePair(
        getActiveUiLang(),
        "WebView médiaeszköz nem elérhető — hallgatói módban csatlakoztál.",
        "WebView media device unavailable — joined in listener mode."
      );
    }

    this.emit({
      localStream: stream,
      micOn,
      camOn,
      warning,
      startedAtMs: Date.now(),
    });
    this.setupAudioMeter(stream);

    const localWsUrl = await getPublicCallFallbackWsUrl(opts.roomId, selfPeer);
    const relayWsUrl = await getPublicCallWsUrl(opts.roomId, selfPeer);
    await this.connectWebSocket(localWsUrl, relayWsUrl !== localWsUrl ? relayWsUrl : undefined);
  }

  private async handleIncomingSignal(rawData: string) {
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(rawData) as Record<string, unknown>;
    } catch {
      return;
    }
    const remotePeer = typeof msg.peer === "string" ? msg.peer : "";
    if (!remotePeer || remotePeer === this.state.selfPeer) return;
    if (typeof msg.to === "string" && msg.to !== this.state.selfPeer) return;

    const kind = String(msg.type || "");
    const now = Date.now();
    // Deduplicate identical messages arriving over both local bridge & remote relay
    if (kind === "webrtc_offer" || kind === "webrtc_answer" || kind === "webrtc_ice") {
      const fp =
        kind === "webrtc_ice"
          ? `${remotePeer}:${kind}:${JSON.stringify(msg.candidate || "")}`
          : `${remotePeer}:${kind}:${String((msg.sdp as { sdp?: string } | undefined)?.sdp || "").slice(0, 64)}`;
      const prevTs = this.seenSignals.get(fp);
      if (prevTs && now - prevTs < 3000) return;
      this.seenSignals.set(fp, now);
      if (this.seenSignals.size > 200) {
        const firstKey = this.seenSignals.keys().next().value;
        if (firstKey) this.seenSignals.delete(firstKey);
      }
    }

    if (kind === "presence_join" || kind === "presence_hello") {
      const existing = this.peerStates.get(remotePeer);
      const isNewPeer = !existing;
      this.peerStates.set(remotePeer, {
        peerId: remotePeer,
        label: peerDisplayLabel(remotePeer),
        stream: existing?.stream || this.peerStreams.get(remotePeer) || null,
        micMuted: typeof msg.micMuted === "boolean" ? msg.micMuted : (existing?.micMuted ?? false),
        camOn: typeof msg.camOn === "boolean" ? msg.camOn : (existing?.camOn ?? false),
        screenOn: typeof msg.screenOn === "boolean" ? msg.screenOn : (existing?.screenOn ?? false),
        connectionState: existing?.connectionState || "connecting",
      });
      this.emit();

      if (kind === "presence_join" || isNewPeer) {
        this.sendSignal("presence_hello", {
          to: remotePeer,
          micMuted: !this.state.micOn,
          camOn: this.state.camOn,
          screenOn: this.state.screenOn,
        });
      }

      const pc = this.getOrCreatePc(remotePeer);
      if (this.state.selfPeer < remotePeer && pc.signalingState === "stable" && !pc.remoteDescription) {
        await this.makeOffer(remotePeer, pc);
      }
    } else if (kind === "peer_media_state") {
      const cur = this.peerStates.get(remotePeer);
      if (cur) {
        this.peerStates.set(remotePeer, {
          ...cur,
          micMuted: typeof msg.micMuted === "boolean" ? msg.micMuted : cur.micMuted,
          camOn: typeof msg.camOn === "boolean" ? msg.camOn : cur.camOn,
          screenOn: typeof msg.screenOn === "boolean" ? msg.screenOn : cur.screenOn,
        });
        this.emit();
      }
    } else if (kind === "presence_leave") {
      this.removePeer(remotePeer);
    } else if (kind === "webrtc_offer" && msg.sdp) {
      const pc = this.getOrCreatePc(remotePeer);
      const polite = this.state.selfPeer < remotePeer;
      const collision =
        Boolean(this.makingOffer.get(remotePeer)) || pc.signalingState !== "stable";
      if (collision && !polite) return;
      try {
        await pc.setRemoteDescription(
          new RTCSessionDescription(msg.sdp as RTCSessionDescriptionInit)
        );
        await this.flushPendingIce(remotePeer, pc);
        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);
        this.sendSignal("webrtc_answer", { to: remotePeer, sdp: pc.localDescription });
      } catch (e) {
        this.emit({
          warning: translateTemplate(
            getActiveUiLang(),
            "WebRTC offer hiba: {0}",
            "WebRTC offer error: {0}",
            [String(e)]
          ),
        });
      }
    } else if (kind === "webrtc_answer" && msg.sdp) {
      const pc = this.getOrCreatePc(remotePeer);
      try {
        if (pc.signalingState === "have-local-offer") {
          await pc.setRemoteDescription(
            new RTCSessionDescription(msg.sdp as RTCSessionDescriptionInit)
          );
          await this.flushPendingIce(remotePeer, pc);
        }
      } catch {
        // ignore stale answer
      }
    } else if (kind === "webrtc_ice" && msg.candidate) {
      const pc = this.getOrCreatePc(remotePeer);
      const cand = msg.candidate as RTCIceCandidateInit;
      if (!pc.remoteDescription || !pc.remoteDescription.type) {
        const list = this.pendingIce.get(remotePeer) || [];
        list.push(cand);
        this.pendingIce.set(remotePeer, list);
        return;
      }
      try {
        await pc.addIceCandidate(new RTCIceCandidate(cand));
      } catch {
        // ignore pre-SDP ICE race
      }
    }
  }

  private async flushPendingIce(remotePeer: string, pc: RTCPeerConnection) {
    const queued = this.pendingIce.get(remotePeer);
    if (!queued || queued.length === 0) return;
    this.pendingIce.delete(remotePeer);
    for (const cand of queued) {
      try {
        await pc.addIceCandidate(new RTCIceCandidate(cand));
      } catch {
        // ignore invalid/stale ICE candidate
      }
    }
  }

  private connectWebSocket(primaryLocalUrl: string, secondaryRelayUrl?: string): Promise<void> {
    if (secondaryRelayUrl && secondaryRelayUrl !== primaryLocalUrl) {
      try {
        const sec = new WebSocket(secondaryRelayUrl);
        this.secondaryWs = sec;
        sec.onopen = () => {
          this.sendSignal("presence_join", {
            micMuted: !this.state.micOn,
            camOn: this.state.camOn,
            screenOn: this.state.screenOn,
          });
        };
        sec.onmessage = (ev) => {
          void this.handleIncomingSignal(String(ev.data));
        };
        sec.onerror = () => {
          try {
            sec.close();
          } catch {
            // ignore 404/blocked secondary relay cleanly
          }
          if (this.secondaryWs === sec) this.secondaryWs = null;
        };
        sec.onclose = () => {
          if (this.secondaryWs === sec) this.secondaryWs = null;
        };
      } catch {
        this.secondaryWs = null;
      }
    }

    return new Promise((resolve) => {
      const ws = new WebSocket(primaryLocalUrl);
      this.ws = ws;
      let resolved = false;

      ws.onopen = () => {
        this.emit({ status: "connected" });
        const announce = () => {
          this.sendSignal("presence_join", {
            micMuted: !this.state.micOn,
            camOn: this.state.camOn,
            screenOn: this.state.screenOn,
          });
        };
        announce();
        if (this.syncTimer !== null) window.clearTimeout(this.syncTimer);
        this.syncTimer = window.setTimeout(() => {
          if (!this.closedIntentional && this.peerStates.size === 0) {
            announce();
          }
        }, 1200);
        if (!resolved) {
          resolved = true;
          resolve();
        }
      };

      ws.onmessage = (ev) => {
        void this.handleIncomingSignal(String(ev.data));
      };

      ws.onerror = () => {
        if (!resolved) {
          resolved = true;
          this.emit({
            status: this.secondaryWs?.readyState === WebSocket.OPEN ? "connected" : "error",
            warning:
              this.secondaryWs?.readyState === WebSocket.OPEN
                ? ""
                : translatePair(
                    getActiveUiLang(),
                    "Nem sikerült csatlakozni a hívás-jelző szerverhez (/ws/call).",
                    "Failed to connect to call signaling server (/ws/call)."
                  ),
          });
          resolve();
        }
      };

      ws.onclose = () => {
        if (!this.closedIntentional && this.state.status === "connected" && !this.secondaryWs) {
          this.emit({
            warning: translatePair(
              getActiveUiLang(),
              "WebSocket híváskapcsolat bontva.",
              "WebSocket call connection closed."
            ),
          });
        }
      };
    });
  }

  private async makeOffer(remotePeer: string, pc: RTCPeerConnection) {
    try {
      this.makingOffer.set(remotePeer, true);
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      this.sendSignal("webrtc_offer", { to: remotePeer, sdp: pc.localDescription });
    } catch (e) {
      this.emit({
        warning: translateTemplate(
          getActiveUiLang(),
          "Offer küldési hiba: {0}",
          "Offer send error: {0}",
          [String(e)]
        ),
      });
    } finally {
      this.makingOffer.set(remotePeer, false);
    }
  }

  private getOrCreatePc(remotePeer: string): RTCPeerConnection {
    const existing = this.pcs.get(remotePeer);
    if (existing) return existing;

    const eff = resolveEffectiveEndpoints(readCachedSovereignty());
    const fallbackIce: RTCConfiguration =
      eff.mode === "local_only"
        ? { iceServers: [] }
        : eff.mode === "standard"
          ? { iceServers: [{ urls: "stun:stun.l.google.com:19302" }] }
          : { iceServers: eff.stun_url ? [{ urls: eff.stun_url }] : [] };
    const pc = new RTCPeerConnection(this.resolvedIceConfig || fallbackIce);
    this.pcs.set(remotePeer, pc);

    if (!this.peerStates.has(remotePeer)) {
      this.peerStates.set(remotePeer, {
        peerId: remotePeer,
        label: peerDisplayLabel(remotePeer),
        stream: null,
        micMuted: false,
        camOn: false,
        screenOn: false,
        connectionState: pc.connectionState,
      });
    }

    const activeVideoTrack =
      this.state.screenStream?.getVideoTracks()[0] ||
      this.state.localStream?.getVideoTracks()[0] ||
      null;
    const activeAudioTrack = this.state.localStream?.getAudioTracks()[0] || null;

    if (activeAudioTrack && this.state.localStream) {
      pc.addTrack(activeAudioTrack, this.state.localStream);
    } else {
      try {
        pc.addTransceiver("audio", { direction: "recvonly" });
      } catch {
        // ignore if unsupported
      }
    }
    if (activeVideoTrack) {
      const ownerStream = this.state.screenStream || this.state.localStream!;
      pc.addTrack(activeVideoTrack, ownerStream);
    } else {
      try {
        pc.addTransceiver("video", { direction: "recvonly" });
      } catch {
        // ignore if unsupported
      }
    }

    pc.onicecandidate = (ev) => {
      if (ev.candidate) {
        this.sendSignal("webrtc_ice", { to: remotePeer, candidate: ev.candidate });
      }
    };

    pc.ontrack = (ev) => {
      let stream = this.peerStreams.get(remotePeer);
      if (!stream) {
        stream = new MediaStream();
        this.peerStreams.set(remotePeer, stream);
      }
      if (!stream.getTracks().some((t) => t.id === ev.track.id)) {
        stream.addTrack(ev.track);
      }
      const prev = this.peerStates.get(remotePeer);
      this.peerStates.set(remotePeer, {
        peerId: remotePeer,
        label: prev?.label || peerDisplayLabel(remotePeer),
        stream,
        micMuted: prev?.micMuted ?? false,
        camOn: stream.getVideoTracks().length > 0,
        screenOn: prev?.screenOn ?? false,
        connectionState: pc.connectionState,
      });
      this.emit();
    };

    pc.onnegotiationneeded = async () => {
      if (this.state.selfPeer < remotePeer && pc.signalingState === "stable") {
        await this.makeOffer(remotePeer, pc);
      }
    };

    pc.onconnectionstatechange = () => {
      const cur = this.peerStates.get(remotePeer);
      if (cur) {
        this.peerStates.set(remotePeer, { ...cur, connectionState: pc.connectionState });
        this.emit();
      }
      if (pc.connectionState === "failed") {
        try {
          pc.restartIce();
        } catch {
          // ignore
        }
      } else if (pc.connectionState === "closed") {
        this.removePeer(remotePeer);
      }
    };

    return pc;
  }

  private removePeer(remotePeer: string) {
    const pc = this.pcs.get(remotePeer);
    if (pc) {
      try {
        pc.close();
      } catch {
        // ignore
      }
      this.pcs.delete(remotePeer);
    }
    this.pcs.delete(remotePeer);
    this.peerStates.delete(remotePeer);
    this.peerStreams.delete(remotePeer);
    this.pendingIce.delete(remotePeer);
    this.makingOffer.delete(remotePeer);
    this.emit();
  }

  private broadcastMediaState() {
    this.sendSignal("peer_media_state", {
      micMuted: !this.state.micOn,
      camOn: this.state.camOn,
      screenOn: this.state.screenOn,
    });
  }

  async toggleMic(): Promise<void> {
    if (!this.state.localStream && !this.state.micOn && navigator.mediaDevices?.getUserMedia) {
      try {
        const audioOnly = await navigator.mediaDevices.getUserMedia({ audio: true });
        const track = audioOnly.getAudioTracks()[0];
        if (track) {
          const nextStream = new MediaStream([track]);
          this.pcs.forEach((pc) => pc.addTrack(track, nextStream));
          this.emit({ localStream: nextStream, micOn: true });
          this.setupAudioMeter(nextStream);
          this.broadcastMediaState();
        }
      } catch (e) {
        this.emit({
          warning: translateTemplate(getActiveUiLang(), "Mikrofon hiba: {0}", "Microphone error: {0}", [String(e)]),
        });
      }
      return;
    }

    const next = !this.state.micOn;
    this.state.localStream?.getAudioTracks().forEach((t) => {
      t.enabled = next;
    });
    this.emit({ micOn: next, speakingLevel: next ? this.state.speakingLevel : 0 });
    this.broadcastMediaState();
  }

  async toggleCamera(videoDeviceId?: string): Promise<void> {
    if (!this.state.localStream) {
      if (!navigator.mediaDevices?.getUserMedia) return;
      try {
        const cam = await navigator.mediaDevices.getUserMedia({
          video: videoDeviceId ? { deviceId: { exact: videoDeviceId } } : true,
        });
        const vTrack = cam.getVideoTracks()[0];
        if (vTrack) {
          this.pcs.forEach((pc) => pc.addTrack(vTrack, cam));
          this.emit({ localStream: cam, camOn: true });
          this.broadcastMediaState();
        }
      } catch (e) {
        this.emit({
          warning: translateTemplate(getActiveUiLang(), "Kamera hiba: {0}", "Camera error: {0}", [String(e)]),
        });
      }
      return;
    }

    const existing = this.state.localStream.getVideoTracks();
    if (existing.length === 0) {
      try {
        const cam = await navigator.mediaDevices.getUserMedia({
          video: videoDeviceId ? { deviceId: { exact: videoDeviceId } } : true,
        });
        const vTrack = cam.getVideoTracks()[0];
        if (vTrack) {
          this.state.localStream.addTrack(vTrack);
          this.pcs.forEach((pc) => {
            const sender = pc.getSenders().find((s) => s.track?.kind === "video");
            if (sender && !this.state.screenOn) {
              sender.replaceTrack(vTrack).catch(() => {});
            } else if (!sender) {
              pc.addTrack(vTrack, this.state.localStream!);
            }
          });
          this.emit({ camOn: true });
          this.broadcastMediaState();
        }
      } catch (e) {
        this.emit({
          warning: translateTemplate(getActiveUiLang(), "Kamera hiba: {0}", "Camera error: {0}", [String(e)]),
        });
      }
      return;
    }

    const next = !this.state.camOn;
    existing.forEach((t) => {
      t.enabled = next;
    });
    this.emit({ camOn: next });
    this.broadcastMediaState();
  }

  async toggleScreenShare(): Promise<void> {
    if (this.state.screenOn && this.state.screenStream) {
      this.state.screenStream.getTracks().forEach((t) => t.stop());
      const camTrack = this.state.localStream?.getVideoTracks()[0] || null;
      this.pcs.forEach((pc) => {
        const sender = pc.getSenders().find((s) => s.track?.kind === "video");
        if (sender) sender.replaceTrack(camTrack).catch(() => {});
      });
      this.emit({ screenStream: null, screenOn: false });
      this.broadcastMediaState();
      return;
    }

    if (!navigator.mediaDevices?.getDisplayMedia) {
      this.emit({
        warning: translatePair(
          getActiveUiLang(),
          "Képernyőmegosztás ezen az eszközön nem elérhető.",
          "Screen sharing is not available on this device."
        ),
      });
      return;
    }

    try {
      const scr = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false });
      const sTrack = scr.getVideoTracks()[0];
      if (!sTrack) return;

      this.pcs.forEach((pc) => {
        const sender = pc.getSenders().find((s) => s.track?.kind === "video");
        if (sender) {
          sender.replaceTrack(sTrack).catch(() => {});
        } else {
          pc.addTrack(sTrack, scr);
        }
      });

      sTrack.addEventListener("ended", () => {
        if (this.state.screenOn) {
          void this.toggleScreenShare();
        }
      });

      this.emit({ screenStream: scr, screenOn: true });
      this.broadcastMediaState();
    } catch (e) {
      this.emit({
        warning: translateTemplate(getActiveUiLang(), "Képernyőmegosztás megszakítva: {0}", "Screen sharing interrupted: {0}", [String(e)]),
      });
    }
  }

  async switchInputDevice(kind: "audio" | "video", deviceId: string): Promise<void> {
    if (!navigator.mediaDevices?.getUserMedia || !deviceId) return;
    try {
      const fresh = await navigator.mediaDevices.getUserMedia(
        kind === "audio"
          ? { audio: { deviceId: { exact: deviceId } } }
          : { video: { deviceId: { exact: deviceId } } }
      );
      const nextTrack =
        kind === "audio" ? fresh.getAudioTracks()[0] : fresh.getVideoTracks()[0];
      if (!nextTrack) return;

      const cur = this.state.localStream || new MediaStream();
      const oldTracks =
        kind === "audio" ? cur.getAudioTracks() : cur.getVideoTracks();
      oldTracks.forEach((t) => {
        cur.removeTrack(t);
        t.stop();
      });
      cur.addTrack(nextTrack);

      this.pcs.forEach((pc) => {
        const sender = pc.getSenders().find((s) => s.track?.kind === kind);
        if (sender && !(kind === "video" && this.state.screenOn)) {
          sender.replaceTrack(nextTrack).catch(() => {});
        } else if (!sender) {
          pc.addTrack(nextTrack, cur);
        }
      });

      if (kind === "audio") {
        this.setupAudioMeter(cur);
        this.emit({ localStream: cur, micOn: true });
      } else {
        this.emit({ localStream: cur, camOn: true });
      }
      this.broadcastMediaState();
    } catch (e) {
      this.emit({
        warning: translateTemplate(getActiveUiLang(), "Eszközváltás sikertelen: {0}", "Failed to switch device: {0}", [String(e)]),
      });
    }
  }

  getActiveRecordableStream(): MediaStream | null {
    return this.state.screenStream || this.state.localStream;
  }

  // Zero-server manual SDP offer/answer helpers for direct P2P fallback
  async createManualOfferCode(): Promise<string> {
    if (this.manualPc) {
      try {
        this.manualPc.close();
      } catch {
        // ignore
      }
    }
    const iceCfg = await resolveIceConfig();
    const pc = new RTCPeerConnection(iceCfg);
    this.manualPc = pc;
    this.setupManualPeerCallbacks(pc, translatePair(getActiveUiLang(), "Kézi P2P Partner", "Manual P2P Peer"));
    if (this.state.localStream) {
      this.state.localStream.getTracks().forEach((t) => pc.addTrack(t, this.state.localStream!));
    } else {
      pc.addTransceiver("audio", { direction: "recvonly" });
      pc.addTransceiver("video", { direction: "recvonly" });
    }
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    await waitIceGatheringComplete(pc);
    return encodeSdpPayload({ kind: "offer", sdp: pc.localDescription });
  }

  async acceptManualOfferCode(code: string): Promise<string> {
    const parsed = decodeSdpPayload<{ kind: string; sdp: RTCSessionDescriptionInit }>(code);
    if (this.manualPc) {
      try {
        this.manualPc.close();
      } catch {
        // ignore
      }
    }
    const iceCfg = await resolveIceConfig();
    const pc = new RTCPeerConnection(iceCfg);
    this.manualPc = pc;
    this.setupManualPeerCallbacks(pc, translatePair(getActiveUiLang(), "Kézi P2P Partner", "Manual P2P Peer"));
    if (this.state.localStream) {
      this.state.localStream.getTracks().forEach((t) => pc.addTrack(t, this.state.localStream!));
    }
    await pc.setRemoteDescription(new RTCSessionDescription(parsed.sdp));
    const answer = await pc.createAnswer();
    await pc.setLocalDescription(answer);
    await waitIceGatheringComplete(pc);
    return encodeSdpPayload({ kind: "answer", sdp: pc.localDescription });
  }

  async acceptManualAnswerCode(code: string): Promise<void> {
    if (!this.manualPc) {
      throw new Error(
        translatePair(
          getActiveUiLang(),
          "Előbb generálj kézi Offer kódot.",
          "Generate a manual Offer code first."
        )
      );
    }
    const parsed = decodeSdpPayload<{ kind: string; sdp: RTCSessionDescriptionInit }>(code);
    await this.manualPc.setRemoteDescription(new RTCSessionDescription(parsed.sdp));
  }

  private setupManualPeerCallbacks(pc: RTCPeerConnection, label: string) {
    const manualId = "manual:p2p";
    pc.ontrack = (ev) => {
      const stream = ev.streams?.[0] || new MediaStream([ev.track]);
      this.peerStates.set(manualId, {
        peerId: manualId,
        label,
        stream,
        micMuted: false,
        camOn: stream.getVideoTracks().length > 0,
        screenOn: false,
        connectionState: pc.connectionState,
      });
      this.emit();
    };
    pc.onconnectionstatechange = () => {
      const prev = this.peerStates.get(manualId);
      if (prev) {
        this.peerStates.set(manualId, { ...prev, connectionState: pc.connectionState });
        this.emit();
      }
    };
  }

  async leave(): Promise<void> {
    this.closedIntentional = true;
    this.stopAudioMeter();
    if (this.syncTimer !== null) {
      window.clearTimeout(this.syncTimer);
      this.syncTimer = null;
    }
    this.sendSignal("presence_leave");
    if (this.ws) {
      try {
        this.ws.close();
      } catch {
        // ignore
      }
      this.ws = null;
    }
    if (this.secondaryWs) {
      try {
        this.secondaryWs.close();
      } catch {
        // ignore
      }
      this.secondaryWs = null;
    }
    this.pcs.forEach((pc) => {
      try {
        pc.close();
      } catch {
        // ignore
      }
    });
    this.pcs.clear();
    this.peerStates.clear();
    this.peerStreams.clear();
    this.pendingIce.clear();
    this.makingOffer.clear();
    this.seenSignals.clear();

    if (this.manualPc) {
      try {
        this.manualPc.close();
      } catch {
        // ignore
      }
      this.manualPc = null;
    }

    this.state.localStream?.getTracks().forEach((t) => t.stop());
    this.state.screenStream?.getTracks().forEach((t) => t.stop());

    this.emit({
      status: "idle",
      localStream: null,
      screenStream: null,
      micOn: false,
      camOn: false,
      screenOn: false,
      speakingLevel: 0,
      startedAtMs: null,
    });
  }
}
