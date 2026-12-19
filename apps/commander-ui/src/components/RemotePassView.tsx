import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Check,
  Clipboard,
  Copy,
  ExternalLink,
  Globe,
  KeyRound,
  Keyboard,
  Laptop,
  LayoutGrid,
  Maximize2,
  Monitor,
  Pause,
  Play,
  Plus,
  RefreshCw,
  Send,
  ShieldAlert,
  SlidersHorizontal,
  Smartphone,
  Wifi,
  X,
} from "lucide-react";
import { api } from "../api/client";
import { useI18n } from "../i18n/I18nContext";
import { ModuleSkeleton } from "./ModuleSkeleton";
import { readViewCache, writeViewCache } from "../utils/viewCache";
import type {
  RemoteDeviceDto,
  RemoteDevicesResponseDto,
  RemoteDisplayInfoDto,
  RemoteShareSessionDto,
  RemoteWallFrameDto,
} from "../types/api";

interface RemotePassViewProps {
  isMobile?: boolean;
  onShowToast: (msg: string) => void;
  currentUserLabel?: string;
}

interface ActiveRemoteTarget {
  peerId: string; // "self_host" or Iroh EndpointId
  name: string;
  os: string;
  transport: string;
  shareCode?: string;
  allowControl: boolean;
}

function format12Digits(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.toLowerCase().startsWith("sp-rem:")) {
    return trimmed;
  }
  const d = raw.replace(/\D/g, "").slice(0, 12);
  const parts: string[] = [];
  for (let i = 0; i < d.length; i += 4) {
    parts.push(d.slice(i, i + 4));
  }
  return parts.join("-");
}

export const RemotePassView: React.FC<RemotePassViewProps> = ({
  isMobile = false,
  onShowToast,
  currentUserLabel,
}) => {
  const { tr, trf } = useI18n();
  const isMobileController =
    isMobile ||
    (typeof navigator !== "undefined" && /android|iphone|ipad|ipod/i.test(navigator.userAgent));
  const [mobileStageToolsOpen, setMobileStageToolsOpen] = useState(false);
  const resolvedUserLabel = currentUserLabel || tr("Operátor", "Operator");
  const initialCache = useMemo(
    () =>
      readViewCache<{
        devicesResp: RemoteDevicesResponseDto | null;
        activeShares: RemoteShareSessionDto[];
      }>("remotepass_v1"),
    []
  );
  const [tab, setTab] = useState<"devices" | "share">("devices");
  const [devicesResp, setDevicesResp] = useState<RemoteDevicesResponseDto | null>(
    () => initialCache?.devicesResp ?? null
  );
  const [activeShares, setActiveShares] = useState<RemoteShareSessionDto[]>(
    () => initialCache?.activeShares ?? []
  );
  const [loadingDevices, setLoadingDevices] = useState(!initialCache);
  const hasCacheRef = useRef<boolean>(Boolean(initialCache));
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  // Connected session + Multi-monitor state
  const [target, setTarget] = useState<ActiveRemoteTarget | null>(null);
  const [displays, setDisplays] = useState<RemoteDisplayInfoDto[]>([]);
  const [selectedDisplay, setSelectedDisplay] = useState<"all" | number>("all");
  const [wallLayout, setWallLayout] = useState<"grid" | "spatial">("grid");
  const [wallFrames, setWallFrames] = useState<RemoteWallFrameDto[]>([]);
  const [wallLatencyMs, setWallLatencyMs] = useState<number>(0);
  const [wallError, setWallError] = useState<string>("");

  // Single monitor stream state
  const [singleFrameUrl, setSingleFrameUrl] = useState<string>("");
  const [singleError, setSingleError] = useState<string>("");
  const [fps, setFps] = useState<1 | 2 | 4>(2);
  const [maxWidth, setMaxWidth] = useState<1280 | 1920>(1280);
  const [paused, setPaused] = useState(false);

  // Input & Clipboard state
  const [captureKeyboard, setCaptureKeyboard] = useState(false);
  const [remoteText, setRemoteText] = useState("");
  const [clipboardText, setClipboardText] = useState("");
  const [lastInputNote, setLastInputNote] = useState("");
  const [showPermGuide, setShowPermGuide] = useState(false);
  const [permBusy, setPermBusy] = useState(false);
  const [remotePerms, setRemotePerms] = useState<{
    screen_recording: boolean;
    accessibility: boolean;
  } | null>(null);
  const [remoteActiveDisplays, setRemoteActiveDisplays] = useState<number | null>(null);
  const [remoteDisplayAsleep, setRemoteDisplayAsleep] = useState(false);
  const [wakingRemote, setWakingRemote] = useState(false);

  // 12-digit share / join state
  const [allowControlNew, setAllowControlNew] = useState(true);
  const [joinInput, setJoinInput] = useState("");
  const [joining, setJoining] = useState(false);

  // Manual saved host creation
  const [showAddHost, setShowAddHost] = useState(false);
  const [newHostName, setNewHostName] = useState("");
  const [newHostPeerId, setNewHostPeerId] = useState("");

  const stageRef = useRef<HTMLDivElement | null>(null);
  const screenImgRef = useRef<HTMLImageElement | null>(null);
  const wallBusyRef = useRef(false);
  const scrollThrottleRef = useRef(0);
  const moveThrottleRef = useRef(0);
  const moveInFlightRef = useRef(false);
  const singleObjectUrlRef = useRef<string | null>(null);

  const loadAll = useCallback(async () => {
    if (!hasCacheRef.current) setLoadingDevices(true);
    try {
      const [devs, shares] = await Promise.all([
        api.listRemoteDevices(),
        api.listActiveRemoteShares(),
      ]);
      setDevicesResp(devs);
      setActiveShares(shares);
      hasCacheRef.current = true;
      writeViewCache("remotepass_v1", { devicesResp: devs, activeShares: shares });
    } catch (e) {
      onShowToast(
        trf("RemotePass betöltési hiba: {0}", "RemotePass load error: {0}", [String(e)])
      );
    } finally {
      setLoadingDevices(false);
    }
  }, [onShowToast, trf]);

  useEffect(() => {
    void loadAll();
    const timer = window.setInterval(() => {
      void api.listActiveRemoteShares().then(setActiveShares).catch(() => {});
      void api.listRemoteDevices().then(setDevicesResp).catch(() => {});
    }, 6000);
    return () => window.clearInterval(timer);
  }, [loadAll]);

  const copyValue = async (val: string, label: string, keyId: string) => {
    if (!val) return;
    try {
      await navigator.clipboard?.writeText(val);
      setCopiedKey(keyId);
      window.setTimeout(() => setCopiedKey(null), 1400);
      onShowToast(trf("{0} vágólapra másolva!", "{0} copied to clipboard!", [label]));
    } catch {
      onShowToast(trf("Nem sikerült másolni: {0}", "Failed to copy: {0}", [label]));
    }
  };

  const connectTarget = useCallback(
    async (nextTarget: ActiveRemoteTarget, initialDisplays?: RemoteDisplayInfoDto[]) => {
      setTarget(nextTarget);
      setPaused(false);
      setWallError("");
      setSingleError("");
      setWallFrames([]);
      setSingleFrameUrl("");
      setRemotePerms(null);
      setRemoteActiveDisplays(null);
      setRemoteDisplayAsleep(false);

      try {
        let list = initialDisplays;
        let resolvedTarget = nextTarget;
        if (!list || list.length === 0) {
          const resp = await api.listRemoteDisplays(nextTarget.peerId, nextTarget.shareCode);
          list = resp.displays || [];
          if (typeof resp.allow_control === "boolean") {
            resolvedTarget = { ...nextTarget, allowControl: resp.allow_control };
            setTarget(resolvedTarget);
          }
          if (resp.host_permissions) setRemotePerms(resp.host_permissions);
          if (typeof resp.active_display_count === "number") {
            setRemoteActiveDisplays(resp.active_display_count);
          }
          setRemoteDisplayAsleep(Boolean(resp.display_asleep));
        }
        setDisplays(list);
        if (list.length > 1) {
          setSelectedDisplay("all");
        } else if (list.length === 1) {
          setSelectedDisplay(list[0].index);
        } else {
          setSelectedDisplay(1);
        }
        const dispCount = Math.max(1, list.length);
        onShowToast(
          dispCount === 1
            ? trf("Csatlakozva: {0} ({1} monitor)", "Connected: {0} ({1} display)", [
                resolvedTarget.name,
                dispCount,
              ])
            : trf("Csatlakozva: {0} ({1} monitor)", "Connected: {0} ({1} displays)", [
                resolvedTarget.name,
                dispCount,
              ])
        );
      } catch (e) {
        setDisplays([]);
        setSelectedDisplay("all");
        setWallError(String(e));
        onShowToast(
          trf("Kapcsolódási hiba ({0}): {1}", "Connection error ({0}): {1}", [nextTarget.name, String(e)])
        );
      }
    },
    [onShowToast, tr]
  );

  const handleOneClickDevice = async (dev: RemoteDeviceDto) => {
    const peerId = dev.kind === "self" ? "self_host" : dev.node_id || dev.id;
    if (!peerId || dev.transport === "sync_only") {
      onShowToast(
        tr(
          "Ez a gép még régebbi verzión fut, vagy nincs RemotePass Node ID-ja. Frissítsd a SkillPass Space-t a másik gépen, vagy csatlakozz sp-rem:... meghívóval!",
          "This machine is running an older version or has no RemotePass Node ID. Update SkillPass Space on the other machine, or join using an sp-rem:... invite!"
        )
      );
      return;
    }
    await connectTarget({
      peerId,
      name: dev.name,
      os: dev.os,
      transport: dev.transport || dev.kind,
      allowControl: true,
    });
  };

  // Live Multi-Monitor Overview Wall polling (when selectedDisplay === "all")
  useEffect(() => {
    if (!target || selectedDisplay !== "all" || paused) {
      return;
    }
    let cancelled = false;

    const tick = async () => {
      if (cancelled || wallBusyRef.current) return;
      wallBusyRef.current = true;
      try {
        const res = await api.getRemoteScreenWall(target.peerId, 520, target.shareCode);
        if (!cancelled) {
          setWallFrames(res.frames || []);
          setWallLatencyMs(res.total_ms || 0);
          if (res.frames && res.frames.length > 0) {
            setDisplays(res.frames.map((f) => f.display));
          }
          setWallError("");
        }
      } catch (e) {
        if (!cancelled) {
          setWallError(String(e));
        }
      } finally {
        wallBusyRef.current = false;
      }
    };

    void tick();
    const intervalMs = Math.max(450, Math.round(1000 / Math.min(fps, 2)));
    const id = window.setInterval(() => void tick(), intervalMs);
    return () => {
      cancelled = true;
      window.clearInterval(id);
    };
  }, [target, selectedDisplay, paused, fps]);

  // Single-Monitor Sequential High-Res Frame Loader
  useEffect(() => {
    if (!target || typeof selectedDisplay !== "number" || paused) {
      return;
    }
    let cancelled = false;
    let timerId: number | null = null;
    const intervalMs = Math.round(1000 / fps);

    const fetchNextFrame = async () => {
      if (cancelled) return;
      const started = performance.now();
      try {
        const url = await api.getRemoteScreenFrameUrl(
          target.peerId,
          selectedDisplay,
          maxWidth,
          target.shareCode
        );
        if (cancelled) return;

        const resp = await fetch(url);
        if (cancelled) return;

        if (!resp.ok) {
          let detail = `HTTP ${resp.status}`;
          try {
            const payload = (await resp.json()) as { error?: string; detail?: string };
            detail = payload.error || payload.detail || detail;
          } catch {
            try {
              const txt = (await resp.text()).trim();
              if (txt) detail = txt;
            } catch {
              // ignore body read error
            }
          }
          if (!cancelled) {
            setSingleError(detail);
          }
        } else {
          const blob = await resp.blob();
          if (cancelled) return;
          const objUrl = URL.createObjectURL(blob);
          const prevUrl = singleObjectUrlRef.current;
          singleObjectUrlRef.current = objUrl;
          setSingleFrameUrl(objUrl);
          setSingleError("");
          if (prevUrl) {
            URL.revokeObjectURL(prevUrl);
          }
        }
      } catch (e) {
        if (!cancelled) {
          setSingleError(
            e instanceof Error
              ? e.message
              : tr(
                  "A monitor képkocka betöltése sikertelen (ellenőrizd a P2P kapcsolatot).",
                  "Failed to load display frame (check P2P connection)."
                )
          );
        }
      }
      if (!cancelled) {
        const elapsed = performance.now() - started;
        const wait = Math.max(60, intervalMs - elapsed);
        timerId = window.setTimeout(() => void fetchNextFrame(), wait);
      }
    };

    void fetchNextFrame();
    return () => {
      cancelled = true;
      if (timerId !== null) window.clearTimeout(timerId);
    };
  }, [target, selectedDisplay, paused, fps, maxWidth, tr]);

  useEffect(() => {
    return () => {
      if (singleObjectUrlRef.current) {
        URL.revokeObjectURL(singleObjectUrlRef.current);
        singleObjectUrlRef.current = null;
      }
    };
  }, []);

  // Spatial bounding box calculation for multi-monitor desk map
  const spatialBounds = useMemo(() => {
    const src = displays.length > 0 ? displays : wallFrames.map((f) => f.display);
    if (src.length === 0) return null;
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const d of src) {
      minX = Math.min(minX, d.x);
      minY = Math.min(minY, d.y);
      maxX = Math.max(maxX, d.x + Math.max(1, d.width));
      maxY = Math.max(maxY, d.y + Math.max(1, d.height));
    }
    const spanW = Math.max(1, maxX - minX);
    const spanH = Math.max(1, maxY - minY);
    return { minX, minY, spanW, spanH, ratio: spanW / spanH };
  }, [displays, wallFrames]);

  const computeImagePct = (
    e: React.MouseEvent<HTMLImageElement>
  ): { x: number; y: number } | null => {
    const img = screenImgRef.current;
    if (!img) return null;
    const rect = img.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;

    // Account for `object-fit: contain` letterboxing inside the <img> element box
    let drawLeft = rect.left;
    let drawTop = rect.top;
    let drawWidth = rect.width;
    let drawHeight = rect.height;
    if (img.naturalWidth > 0 && img.naturalHeight > 0) {
      const elemAspect = rect.width / rect.height;
      const natAspect = img.naturalWidth / img.naturalHeight;
      if (natAspect > elemAspect) {
        drawHeight = rect.width / natAspect;
        drawTop = rect.top + (rect.height - drawHeight) / 2;
      } else if (natAspect < elemAspect) {
        drawWidth = rect.height * natAspect;
        drawLeft = rect.left + (rect.width - drawWidth) / 2;
      }
    }

    const x = Math.max(0, Math.min(100, ((e.clientX - drawLeft) / drawWidth) * 100));
    const y = Math.max(0, Math.min(100, ((e.clientY - drawTop) / drawHeight) * 100));
    return { x, y };
  };

  const sendPointerAction = async (
    action: "move" | "click" | "dblclick" | "rightclick" | "scroll",
    pct: { x: number; y: number },
    deltaY = 0
  ) => {
    if (!target || typeof selectedDisplay !== "number") return;
    if (!target.allowControl) {
      if (action !== "move") {
        onShowToast(
          tr("Ez a munkamenet csak megtekintési módban van.", "This session is in view-only mode.")
        );
      }
      return;
    }
    try {
      const res = await api.sendRemoteScreenInput({
        peer: target.peerId,
        code: target.shareCode,
        display_index: selectedDisplay,
        action,
        x_pct: pct.x,
        y_pct: pct.y,
        delta_y: deltaY,
      });
      if (res.detail && action !== "move") setLastInputNote(res.detail);
      if (res.needs_accessibility && action !== "move") {
        onShowToast(
          tr(
            "A távoli gépen engedélyezni kell a Kisegítő lehetőségek (Accessibility) jogosultságot a vezérléshez.",
            "Accessibility permission must be enabled on the remote machine for remote control."
          )
        );
      }
    } catch (e) {
      if (action !== "move") {
        setLastInputNote(trf("Input hiba: {0}", "Input error: {0}", [String(e)]));
      }
    }
  };

  const handleScreenMouseMove = (e: React.MouseEvent<HTMLImageElement>) => {
    if (!target || typeof selectedDisplay !== "number" || !target.allowControl || paused) {
      return;
    }
    const now = Date.now();
    if (moveInFlightRef.current || now - moveThrottleRef.current < 75) return;
    const pct = computeImagePct(e);
    if (!pct) return;
    moveThrottleRef.current = now;
    moveInFlightRef.current = true;
    void sendPointerAction("move", pct).finally(() => {
      moveInFlightRef.current = false;
    });
  };

  const handleScreenClick = (e: React.MouseEvent<HTMLImageElement>) => {
    const pct = computeImagePct(e);
    if (!pct) return;
    void sendPointerAction("click", pct);
  };

  const handleScreenDoubleClick = (e: React.MouseEvent<HTMLImageElement>) => {
    const pct = computeImagePct(e);
    if (!pct) return;
    void sendPointerAction("dblclick", pct);
  };

  const handleScreenRightClick = (e: React.MouseEvent<HTMLImageElement>) => {
    e.preventDefault();
    const pct = computeImagePct(e);
    if (!pct) return;
    void sendPointerAction("rightclick", pct);
  };

  const handleScreenWheel = (e: React.WheelEvent<HTMLImageElement>) => {
    const now = Date.now();
    if (now - scrollThrottleRef.current < 90) return;
    scrollThrottleRef.current = now;
    const pct = computeImagePct(e);
    if (!pct) return;
    const dy = Math.max(-12, Math.min(12, Math.round(-e.deltaY / 25)));
    if (dy !== 0) {
      void sendPointerAction("scroll", pct, dy);
    }
  };

  const sendSpecialKey = async (key: string, modifiers: string[] = []) => {
    if (!target) return;
    const disp = typeof selectedDisplay === "number" ? selectedDisplay : 1;
    try {
      const res = await api.sendRemoteScreenInput({
        peer: target.peerId,
        code: target.shareCode,
        display_index: disp,
        action: "key",
        key,
        modifiers,
      });
      setLastInputNote(res.detail || trf("Billentyű elküldve: {0}", "Key sent: {0}", [key]));
      if (res.needs_accessibility) {
        onShowToast(
          tr(
            "Accessibility jogosultság kell a billentyűzet vezérléshez!",
            "Accessibility permission is required for keyboard control!"
          )
        );
      }
    } catch (e) {
      onShowToast(String(e));
    }
  };

  const handleStageKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (!captureKeyboard || !target || !target.allowControl) return;
    const tag = (e.target as HTMLElement)?.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA") return;
    e.preventDefault();

    const modifiers: string[] = [];
    if (e.metaKey) modifiers.push("cmd");
    if (e.ctrlKey) modifiers.push("ctrl");
    if (e.altKey) modifiers.push("alt");
    if (e.shiftKey) modifiers.push("shift");

    if (e.key.length === 1 && modifiers.length === 0) {
      const disp = typeof selectedDisplay === "number" ? selectedDisplay : 1;
      void api.sendRemoteScreenInput({
        peer: target.peerId,
        code: target.shareCode,
        display_index: disp,
        action: "text",
        text: e.key,
      });
      return;
    }
    const specialMap: Record<string, string> = {
      Enter: "Enter",
      Escape: "Escape",
      Tab: "Tab",
      " ": "Space",
      Backspace: "Backspace",
      Delete: "Delete",
      ArrowUp: "ArrowUp",
      ArrowDown: "ArrowDown",
      ArrowLeft: "ArrowLeft",
      ArrowRight: "ArrowRight",
    };
    const mapped = specialMap[e.key] || (e.key.length === 1 ? e.key.toLowerCase() : e.key);
    void sendSpecialKey(mapped, modifiers);
  };

  const handleSendText = async () => {
    if (!target || !remoteText.trim()) return;
    const disp = typeof selectedDisplay === "number" ? selectedDisplay : 1;
    try {
      const res = await api.sendRemoteScreenInput({
        peer: target.peerId,
        code: target.shareCode,
        display_index: disp,
        action: "text",
        text: remoteText,
      });
      setLastInputNote(res.detail || tr("Szöveg elküldve", "Text sent"));
      setRemoteText("");
      if (res.needs_accessibility) {
        onShowToast(
          tr(
            "Accessibility jogosultság szükséges a vezérléshez.",
            "Accessibility permission is required for remote control."
          )
        );
      }
    } catch (e) {
      onShowToast(String(e));
    }
  };

  const handleCreateShareCode = async () => {
    try {
      const sess = await api.createRemoteShareCode(allowControlNew);
      setActiveShares((prev) => [sess, ...prev.filter((s) => s.code !== sess.code)]);
      if (navigator.clipboard) {
        await navigator.clipboard.writeText(sess.invite_token || sess.code).catch(() => {});
      }
      onShowToast(
        trf("12 számjegyű megosztási kód kész: {0}", "12-digit share code ready: {0}", [sess.code])
      );
    } catch (e) {
      onShowToast(trf("Kód generálási hiba: {0}", "Code generation error: {0}", [String(e)]));
    }
  };

  const handleJoinCode = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!joinInput.trim()) return;
    setJoining(true);
    try {
      const res = await api.joinRemoteShareCode(joinInput.trim(), resolvedUserLabel);
      onShowToast(
        trf("Csatlakozva a partner gépéhez: {0}", "Connected to partner machine: {0}", [res.session.host_name])
      );
      await connectTarget(
        {
          peerId: res.peer_node_id || res.session.node_id || "self_host",
          name: res.session.host_name,
          os: res.session.host_os,
          transport: res.mode,
          shareCode: res.session.code,
          allowControl: res.session.allow_control,
        },
        res.displays
      );
    } catch (err) {
      onShowToast(trf("Csatlakozási hiba: {0}", "Connection error: {0}", [String(err)]));
    } finally {
      setJoining(false);
    }
  };

  const handleSaveManualHost = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newHostName.trim() || !newHostPeerId.trim()) return;
    try {
      await api.upsertRemoteHost({
        name: newHostName.trim(),
        peer_id: newHostPeerId.trim(),
        unattended_enabled: true,
        host_os: "macOS / SkillPass Space",
      });
      setNewHostName("");
      setNewHostPeerId("");
      setShowAddHost(false);
      await loadAll();
      onShowToast(tr("Távoli gép elmentve!", "Remote host saved!"));
    } catch (err) {
      onShowToast(trf("Mentési hiba: {0}", "Save error: {0}", [String(err)]));
    }
  };

  const toggleFullscreen = async () => {
    try {
      if (document.fullscreenElement) {
        await document.exitFullscreen();
      } else if (stageRef.current) {
        await stageRef.current.requestFullscreen();
      }
    } catch {
      // ignore if fullscreen denied
    }
  };

  const frameByIndex = useMemo(() => {
    const map = new Map<number, RemoteWallFrameDto>();
    for (const f of wallFrames) {
      map.set(f.display.index, f);
    }
    return map;
  }, [wallFrames]);

  const handleWakeRemote = useCallback(async () => {
    if (!target) return;
    setWakingRemote(true);
    try {
      const res = await api.wakeRemoteDisplay(target.peerId, target.shareCode);
      if (res.host_permissions) setRemotePerms(res.host_permissions);
      if (typeof res.active_display_count === "number") {
        setRemoteActiveDisplays(res.active_display_count);
      }
      setRemoteDisplayAsleep(Boolean(res.display_asleep));
      if (res.displays && res.displays.length > 0) setDisplays(res.displays);
      setSingleError("");
      setWallError("");
      onShowToast(
        trf("Ébresztőjel elküldve: {0}. Újrapróbálkozás…", "Wake signal sent to {0}. Retrying…", [
          target.name,
        ])
      );
    } catch (err) {
      onShowToast(trf("Ébresztési hiba: {0}", "Wake error: {0}", [String(err)]));
    } finally {
      setWakingRemote(false);
    }
  }, [onShowToast, target, trf]);

  const handleRequestRemoteHostPerm = useCallback(
    async (kind: "screen_recording" | "accessibility") => {
      if (!target) return;
      setPermBusy(true);
      try {
        const res = await api.requestRemotePermission(kind, target.peerId, target.shareCode);
        setRemotePerms({
          screen_recording: res.screen_recording,
          accessibility: res.accessibility,
        });
        onShowToast(
          trf(
            "Beállítások megnyitva ezen a gépen: {0}",
            "Opened System Settings on {0}",
            [target.name]
          )
        );
      } catch (err) {
        onShowToast(trf("Engedélykérés hiba: {0}", "Permission request error: {0}", [String(err)]));
      } finally {
        setPermBusy(false);
      }
    },
    [onShowToast, target, trf]
  );

  const ownCount = devicesResp?.own_devices.length ?? 0;

  return (
    <div className="suite-page">
      {/* Proper Suite Header */}
      <div className="suite-header">
        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
          <div className="rem-brand-icon">
            <Monitor size={20} color="#fff" />
          </div>
          <div>
            <h2 style={{ margin: 0 }}>
              RemotePass — {tr("Távoli elérés & Többmonitoros fal", "Remote Access & Multi-Display Wall")}
            </h2>
            <div className="muted-sm">
              {tr(
                "Valódi gépközi Iroh P2P kapcsolat (LAN + Internet), 1 kattintásos gépelérés és",
                "True peer-to-peer Iroh connection (LAN + Internet), 1-click machine access and"
              )}{" "}
              <strong>{tr("6+ monitoros élő áttekintő nézet", "6+ display live overview wall")}</strong>
            </div>
          </div>
        </div>

        <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
          <div className="seg-group">
            <button
              type="button"
              className={`seg-btn ${tab === "devices" ? "active" : ""}`}
              onClick={() => setTab("devices")}
            >
              <Laptop size={13} /> {tr("Saját gépek", "My Devices")} ({ownCount})
            </button>
            <button
              type="button"
              className={`seg-btn ${tab === "share" ? "active" : ""}`}
              onClick={() => setTab("share")}
            >
              <KeyRound size={13} /> {tr("12 számjegyű kód", "12-Digit Code")}
            </button>
          </div>
          <button
            type="button"
            className="icon-btn"
            onClick={() => void loadAll()}
            disabled={loadingDevices}
            title={tr("Frissítés", "Refresh")}
          >
            <RefreshCw size={15} className={loadingDevices ? "spin" : ""} />
          </button>
        </div>
      </div>

      {/* Mobile / Android Controller Banner vs Desktop Host Permissions Strip */}
      {isMobileController ? (
        <div className="rem-controller-banner">
          <Smartphone size={18} style={{ color: "var(--brand)", flexShrink: 0 }} />
          <div style={{ minWidth: 0, flex: 1 }}>
            <strong>{tr("Mobil vezérlő mód", "Mobile Controller Mode")}</strong>
            <div className="muted-sm">
              {tr(
                "Telefonról közvetlenül vezérelheted a saját Mac / Windows gépeidet. Mobil kijelzőre bejövő asztali vezérlés nem szükséges.",
                "Control your desktop Mac / Windows machines from mobile. Incoming desktop screen-hosting is disabled on mobile."
              )}
            </div>
          </div>
        </div>
      ) : (
        devicesResp && (
          <div className="rem-status-bar">
          <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
            <span style={{ fontSize: 13 }}>
              <strong>{tr("Ez a gép (vezérlő):", "This machine (controller):")}</strong>{" "}
              {devicesResp.self_device.name} (
              {devicesResp.self_display_count ?? 1}{" "}
              {(devicesResp.self_display_count ?? 1) === 1
                ? tr("monitor", "display")
                : tr("monitor", "displays")}
              )
            </span>
            {devicesResp.self_node_id && (
              <button
                type="button"
                className="btn-xs"
                title={tr(
                  "Kattints a gép RemotePass P2P Node ID másolásához",
                  "Click to copy this machine's RemotePass P2P Node ID"
                )}
                onClick={() =>
                  void copyValue(
                    devicesResp.self_node_id || "",
                    "RemotePass Node ID",
                    "self-node"
                  )
                }
              >
                {copiedKey === "self-node" ? <Check size={11} /> : <Copy size={11} />}
                <code>{devicesResp.self_node_id.slice(0, 14)}…</code>
              </button>
            )}
          </div>

          <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
            <button
              type="button"
              className={`pill-badge clickable ${devicesResp.has_screen_permission ? "ok" : "warn"}`}
              disabled={permBusy}
              title={tr(
                "Kattints a macOS Képernyőfelvétel engedélyezési ablak megnyitásához",
                "Click to open macOS Screen Recording permission settings"
              )}
              onClick={async () => {
                setShowPermGuide(true);
                setPermBusy(true);
                try {
                  const res = await api.requestRemotePermission("screen_recording");
                  onShowToast(
                    res.screen_recording
                      ? tr("✓ Képernyőfelvétel engedély aktív!", "✓ Screen Recording permission active!")
                      : tr(
                          "Megnyitottuk a macOS Képernyőfelvétel beállításait — kapcsold be a SkillPass Space-t!",
                          "Opened macOS Screen Recording settings — enable SkillPass Space!"
                        )
                  );
                  await loadAll();
                } catch (err) {
                  onShowToast(
                    trf("Engedélykérés hiba: {0}", "Permission request error: {0}", [String(err)])
                  );
                } finally {
                  setPermBusy(false);
                }
              }}
            >
              {devicesResp.has_screen_permission
                ? tr("✓ Képernyőfelvétel OK", "✓ Screen Recording OK")
                : tr("⚠ Képernyőfelvétel engedély kell — Kattints ide", "⚠ Screen Recording required — Click here")}
            </button>
            <button
              type="button"
              className={`pill-badge clickable ${devicesResp.has_accessibility_permission ? "ok" : "warn"}`}
              disabled={permBusy}
              title={tr(
                "Kattints a macOS Kisegítő lehetőségek (Accessibility) engedélyezési ablak megnyitásához",
                "Click to open macOS Accessibility permission settings"
              )}
              onClick={async () => {
                setShowPermGuide(true);
                setPermBusy(true);
                try {
                  const res = await api.requestRemotePermission("accessibility");
                  onShowToast(
                    res.accessibility
                      ? tr("✓ Accessibility vezérlés engedély aktív!", "✓ Accessibility control permission active!")
                      : tr(
                          "Megnyitottuk a macOS Accessibility beállításait — engedélyezd a SkillPass Space-t!",
                          "Opened macOS Accessibility settings — enable SkillPass Space!"
                        )
                  );
                  await loadAll();
                } catch (err) {
                  onShowToast(
                    trf("Engedélykérés hiba: {0}", "Permission request error: {0}", [String(err)])
                  );
                } finally {
                  setPermBusy(false);
                }
              }}
            >
              {devicesResp.has_accessibility_permission
                ? tr("✓ Vezérlés (Accessibility) OK", "✓ Control (Accessibility) OK")
                : tr("⚠ Accessibility kell a vezérléshez — Kattints ide", "⚠ Accessibility required for control — Click here")}
            </button>
            {(!devicesResp.has_screen_permission || !devicesResp.has_accessibility_permission) && (
              <button
                type="button"
                className="btn-xs"
                onClick={() => setShowPermGuide((v) => !v)}
              >
                <ShieldAlert size={12} />{" "}
                {showPermGuide
                  ? tr("Útmutató elrejtése", "Hide Guide")
                  : tr("Beállítási útmutató", "Setup Guide")}
              </button>
              )}
            </div>
          </div>
        )
      )}

      {/* Guided macOS Permission Setup Box */}
      {!isMobileController &&
        devicesResp &&
        (!devicesResp.has_screen_permission ||
          !devicesResp.has_accessibility_permission) &&
        showPermGuide && (
          <div className="rem-perm-guide">
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
              <strong style={{ fontSize: 13.5, display: "flex", alignItems: "center", gap: 6 }}>
                <ShieldAlert size={15} color="#f59e0b" />
                {tr(
                  "macOS Jogosultságok Beállítása (Képernyőfelvétel & Accessibility)",
                  "macOS Permissions Setup (Screen Recording & Accessibility)"
                )}
              </strong>
              <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                <button
                  type="button"
                  className="btn-xs primary"
                  disabled={permBusy}
                  onClick={async () => {
                    setPermBusy(true);
                    try {
                      await api.requestRemotePermission("screen_recording");
                      await loadAll();
                    } finally {
                      setPermBusy(false);
                    }
                  }}
                >
                  <ExternalLink size={12} />{" "}
                  {tr("Képernyőfelvétel megnyitása", "Open Screen Recording")}
                </button>
                <button
                  type="button"
                  className="btn-xs primary"
                  disabled={permBusy}
                  onClick={async () => {
                    setPermBusy(true);
                    try {
                      await api.requestRemotePermission("accessibility");
                      await loadAll();
                    } finally {
                      setPermBusy(false);
                    }
                  }}
                >
                  <ExternalLink size={12} />{" "}
                  {tr("Accessibility megnyitása", "Open Accessibility")}
                </button>
                <button
                  type="button"
                  className="btn-xs"
                  onClick={() => void loadAll()}
                >
                  <RefreshCw size={12} /> {tr("Állapot frissítése", "Refresh Status")}
                </button>
              </div>
            </div>
            <ol className="rem-perm-steps">
              <li>
                {tr("Kattints fenti gombok valamelyikére (vagy nyisd meg:", "Click one of the buttons above (or open:")}{" "}
                <strong>
                  {tr(
                    "Rendszerbeállítások → Adatvédelem és biztonság",
                    "System Settings → Privacy & Security"
                  )}
                </strong>
                ).
              </li>
              <li>
                {tr("A", "In the")}{" "}
                <strong>
                  {tr(
                    "Képernyőfelvétel és rendszerhang-rögzítés",
                    "Screen & System Audio Recording"
                  )}
                </strong>{" "}
                {tr("listában kapcsold", "list, toggle")} <strong>{tr("BE", "ON")}</strong>{" "}
                {tr("a", "for")} <code>SkillPass Space</code>{" "}
                {tr(
                  "alkalmazást. (Ha már szerepel a listában egy régebbi frissítésből, kapcsold",
                  "(if an older build is already listed, toggle it"
                )}{" "}
                <em>{tr("KI majd vissza BE", "OFF then back ON")}</em>
                {tr(", vagy a", ", or use")} <code>−</code> {tr("és", "and")} <code>+</code>{" "}
                {tr("gombbal add hozzá újra a", "to re-add")}{" "}
                <code>/Applications/SkillPass Space.app</code>{" "}
                {tr("fájlt.)", "app bundle.)")}
              </li>
              <li>
                {tr("A", "In the")}{" "}
                <strong>
                  {tr("Kisegítő lehetőségek (Accessibility)", "Accessibility")}
                </strong>{" "}
                {tr("listában szintén kapcsold", "list, also toggle")} <strong>{tr("BE", "ON")}</strong>{" "}
                {tr("a", "for")} <code>SkillPass Space</code>{" "}
                {tr(
                  "appot (ez szükséges ahhoz, hogy távolról kattintani és gépelni lehessen ezen a Mac-en).",
                  "(required to allow remote clicking and typing on this Mac)."
                )}
              </li>
              <li>
                {tr("Végül indítsd újra egyszer a", "Finally, restart")} <strong>SkillPass Space</strong>{" "}
                {tr(
                  "appot — a macOS csak újraindítás után érvényesíti az új képernyőfelvételi engedélyt.",
                  "once — macOS applies new screen recording permissions only after a restart."
                )}
              </li>
            </ol>
            <div className="muted-sm">
              {tr(
                "Megjegyzés: Ha egy másik (pl. Windows) gépre csatlakozol, annak a gépnek az",
                "Note: When connecting to another machine (e.g., Windows), that machine's"
              )}{" "}
              <em>{tr("engedélye", "permissions")}</em>{" "}
              {tr("számít — a Windows gép képernyőmegosztásához a frissített", "apply — screen sharing on Windows requires running the updated")}{" "}
              <code>SkillPass Space</code> / <code>filepass-node</code>{" "}
              {tr("futtatása szükséges.", "build.")}
            </div>
          </div>
        )}

      {/* Active Connected Remote Desktop & Multi-Monitor Stage */}
      {target && (
        <div
          ref={stageRef}
          className="remote-viewport-stage"
          tabIndex={0}
          onKeyDown={handleStageKeyDown}
        >
          <div className="rem-stage-toolbar">
            <div className="rem-stage-left">
              <span className="pill-badge online">{tr("● Élő P2P", "● Live P2P")}</span>
              <strong style={{ fontSize: 14 }}>{target.name}</strong>
              <span className="muted-sm">
                {target.os} ·{" "}
                {target.transport === "lan"
                  ? tr("Helyi hálózat (LAN)", "Local Network (LAN)")
                  : target.transport === "iroh_p2p"
                    ? "Iroh QUIC P2P"
                    : target.transport}{" "}
                ·{" "}
                {target.allowControl
                  ? tr("Vezérlés aktív", "Control active")
                  : tr("Csak nézet", "View only")}
              </span>
              {selectedDisplay === "all" && wallLatencyMs > 0 && (
                <span className="pill-badge">{wallLatencyMs} ms</span>
              )}
              {remotePerms && !remotePerms.screen_recording && (
                <button
                  type="button"
                  className="pill-badge warn clickable"
                  disabled={permBusy}
                  onClick={() => void handleRequestRemoteHostPerm("screen_recording")}
                >
                  {trf("⚠ {0}: Képernyőfelvétel kell", "⚠ {0}: Screen Recording needed", [target.name])}
                </button>
              )}
              {remotePerms && !remotePerms.accessibility && (
                <button
                  type="button"
                  className="pill-badge warn clickable"
                  disabled={permBusy}
                  onClick={() => void handleRequestRemoteHostPerm("accessibility")}
                >
                  {trf("⚠ {0}: Accessibility kell", "⚠ {0}: Accessibility needed", [target.name])}
                </button>
              )}
              {(remoteDisplayAsleep || remoteActiveDisplays === 0) && (
                <span className="pill-badge warn">
                  {tr("Kijelző alszik / Headless", "Display asleep / Headless")}
                </span>
              )}
            </div>

            <div className="rem-stage-controls">
              <button
                type="button"
                className="btn-xs"
                disabled={wakingRemote || !target.allowControl}
                onClick={() => void handleWakeRemote()}
                title={tr("Alvó kijelző ébresztése a távoli gépen", "Wake asleep display on remote machine")}
              >
                <RefreshCw size={12} className={wakingRemote ? "spin" : ""} />{" "}
                {tr("Ébresztés", "Wake")}
              </button>
              {isMobileController && (
                <button
                  type="button"
                  className={`btn-xs ${mobileStageToolsOpen ? "primary" : ""}`}
                  onClick={() => setMobileStageToolsOpen((v) => !v)}
                >
                  <SlidersHorizontal size={12} /> {tr("Vezérlőpult", "Controls")}
                </button>
              )}
              {(!isMobileController || mobileStageToolsOpen) && (
                <>
                  {selectedDisplay === "all" ? (
                    <div className="seg-group">
                      <button
                        type="button"
                        className={`seg-btn ${wallLayout === "grid" ? "active" : ""}`}
                        onClick={() => setWallLayout("grid")}
                      >
                        <LayoutGrid size={12} /> {tr("Rács", "Grid")} ({displays.length || wallFrames.length})
                      </button>
                      <button
                        type="button"
                        className={`seg-btn ${wallLayout === "spatial" ? "active" : ""}`}
                        onClick={() => setWallLayout("spatial")}
                      >
                        {tr("🗺️ Valós elrendezés", "🗺️ Spatial Layout")}
                      </button>
                    </div>
                  ) : (
                    <select
                      className="lang-select"
                      value={maxWidth}
                      onChange={(e) => setMaxWidth(Number(e.target.value) as 1280 | 1920)}
                      title={tr("Képfelbontás", "Resolution")}
                    >
                      <option value={1280}>HD (1280px)</option>
                      <option value={1920}>Full HD (1920px)</option>
                    </select>
                  )}

                  <select
                    className="lang-select"
                    value={fps}
                    onChange={(e) => setFps(Number(e.target.value) as 1 | 2 | 4)}
                    title={tr("Frissítési sebesség", "Frame rate")}
                  >
                    <option value={1}>1 FPS</option>
                    <option value={2}>2 FPS</option>
                    <option value={4}>4 FPS</option>
                  </select>

                  <button
                    type="button"
                    className={`btn-xs ${captureKeyboard ? "primary" : ""}`}
                    onClick={() => setCaptureKeyboard((v) => !v)}
                  >
                    <Keyboard size={12} />{" "}
                    {captureKeyboard
                      ? tr("Billentyűzet AKTÍV", "Keyboard ACTIVE")
                      : tr("Billentyűzet", "Keyboard")}
                  </button>

                  <button type="button" className="btn-xs" onClick={() => setPaused((p) => !p)}>
                    {paused ? <Play size={12} /> : <Pause size={12} />}{" "}
                    {paused ? tr("Folytatás", "Resume") : tr("Szünet", "Pause")}
                  </button>

                  <button type="button" className="btn-xs" onClick={toggleFullscreen}>
                    <Maximize2 size={12} /> {tr("Teljes", "Fullscreen")}
                  </button>
                </>
              )}

              <button
                type="button"
                className="btn-xs danger"
                onClick={() => {
                  setTarget(null);
                  setDisplays([]);
                  setWallFrames([]);
                }}
              >
                <X size={12} /> {tr("Bontás", "Disconnect")}
              </button>
            </div>
          </div>

          {/* Monitor Switcher Bar: All Monitors + 1..N */}
          <div className="remote-monitor-bar">
            <button
              type="button"
              className={`remote-monitor-pill ${selectedDisplay === "all" ? "active" : ""}`}
              onClick={() => setSelectedDisplay("all")}
            >
              {tr("⊞ Összes monitor", "⊞ All Displays")} ({displays.length || wallFrames.length || 1})
            </button>
            {(displays.length > 0 ? displays : wallFrames.map((f) => f.display)).map((d) => (
              <button
                key={d.index}
                type="button"
                className={`remote-monitor-pill ${selectedDisplay === d.index ? "active" : ""}`}
                onClick={() => setSelectedDisplay(d.index)}
              >
                🖥️ #{d.index}
                {d.is_main ? tr(" (Fő)", " (Main)") : ""} · {d.width}×{d.height}
              </button>
            ))}
          </div>

          {/* Multi-Monitor Wall View */}
          {selectedDisplay === "all" ? (
            <>
              {wallError && (
                <div className="remote-error-banner">
                  ⚠️ {tr("Monitorfal hiba:", "Display wall error:")} {wallError}
                </div>
              )}

              {wallLayout === "grid" || !spatialBounds ? (
                <div className="remote-wall-grid">
                  {(displays.length > 0 ? displays : wallFrames.map((f) => f.display)).map((d) => {
                    const frame = frameByIndex.get(d.index);
                    return (
                      <button
                        key={d.index}
                        type="button"
                        className="remote-wall-tile"
                        onClick={() => setSelectedDisplay(d.index)}
                        title={trf("Kattints a(z) {0}. monitor nagyításához és vezérléséhez", "Click to zoom in and control display #{0}", [d.index])}
                      >
                        <div className="remote-wall-tile-head">
                          <span>
                            <strong>{trf("Monitor #{0}", "Display #{0}", [d.index])}</strong>
                            {d.is_main ? tr(" ★ Fő", " ★ Main") : ""}
                          </span>
                          <span className="muted-sm">
                            {d.width}×{d.height}
                            {frame?.capture_ms ? ` · ${frame.capture_ms}ms` : ""}
                          </span>
                        </div>
                        <div className="remote-wall-thumb-wrap">
                          {frame?.data_url ? (
                            <img src={frame.data_url} alt={`Monitor ${d.index}`} />
                          ) : (
                            <div className="remote-wall-placeholder">
                              {frame?.error || tr("Képkocka betöltése…", "Loading frame…")}
                            </div>
                          )}
                        </div>
                        <div className="remote-wall-tile-foot">
                          {tr(
                            "Kattints a részletes nézethez és vezérléshez →",
                            "Click for full view & control →"
                          )}
                        </div>
                      </button>
                    );
                  })}
                </div>
              ) : (
                <div className="remote-spatial-outer">
                  <div
                    className="remote-spatial-stage"
                    style={{
                      aspectRatio: `${Math.max(1.2, Math.min(4.8, spatialBounds.ratio))}`,
                    }}
                  >
                    {(displays.length > 0 ? displays : wallFrames.map((f) => f.display)).map(
                      (d) => {
                        const frame = frameByIndex.get(d.index);
                        const leftPct =
                          ((d.x - spatialBounds.minX) / spatialBounds.spanW) * 100;
                        const topPct =
                          ((d.y - spatialBounds.minY) / spatialBounds.spanH) * 100;
                        const widthPct = (Math.max(1, d.width) / spatialBounds.spanW) * 100;
                        const heightPct = (Math.max(1, d.height) / spatialBounds.spanH) * 100;
                        return (
                          <button
                            key={d.index}
                            type="button"
                            className="remote-spatial-tile"
                            style={{
                              left: `${leftPct}%`,
                              top: `${topPct}%`,
                              width: `${widthPct}%`,
                              height: `${heightPct}%`,
                            }}
                            onClick={() => setSelectedDisplay(d.index)}
                            title={`Monitor #${d.index} (${d.width}×${d.height})`}
                          >
                            <span className="remote-spatial-badge">
                              #{d.index} {d.is_main ? "★" : ""}
                            </span>
                            {frame?.data_url ? (
                              <img src={frame.data_url} alt={`Monitor ${d.index}`} />
                            ) : (
                              <div className="remote-wall-placeholder">#{d.index}</div>
                            )}
                          </button>
                        );
                      }
                    )}
                  </div>
                </div>
              )}
            </>
          ) : (
            /* Single-Monitor Detailed View & Interactive Input Bar */
            <>
              <div className="remote-screen-canvas">
                {singleFrameUrl ? (
                  <img
                    ref={screenImgRef}
                    src={singleFrameUrl}
                    alt={`${target.name} Monitor #${selectedDisplay}`}
                    onMouseMove={handleScreenMouseMove}
                    onClick={handleScreenClick}
                    onDoubleClick={handleScreenDoubleClick}
                    onContextMenu={handleScreenRightClick}
                    onWheel={handleScreenWheel}
                    draggable={false}
                    style={{
                      width: "100%",
                      maxHeight: "64vh",
                      objectFit: "contain",
                      cursor: target.allowControl ? "crosshair" : "default",
                      userSelect: "none",
                    }}
                  />
                ) : (
                  <div
                    style={{
                      color: "#cbd5e1",
                      padding: "28px 24px",
                      textAlign: "center",
                      maxWidth: 680,
                      margin: "0 auto",
                      display: "flex",
                      flexDirection: "column",
                      alignItems: "center",
                      gap: 12,
                    }}
                  >
                    <div style={{ fontSize: 13.5, lineHeight: 1.5 }}>
                      {singleError ||
                        trf(
                          "Monitor #{0} élő képkocka betöltése…",
                          "Loading live frame for display #{0}…",
                          [selectedDisplay]
                        )}
                    </div>
                    {singleError && (
                      <>
                        <div style={{ fontSize: 12, color: "#94a3b8", lineHeight: 1.45 }}>
                          {trf(
                            "Fontos: a fenti zöld jelvények csak EZT a vezérlő gépet mutatják. A képernyőmegosztási engedélyt a távoli „{0}” gépen kell ellenőrizni (KI → BE, majd ⌘Q újraindítás).",
                            "Note: the green badges above reflect THIS controller only. Verify Screen Recording on the remote \"{0}\" machine (toggle OFF → ON, then Quit & Reopen).",
                            [target.name]
                          )}
                        </div>
                        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", justifyContent: "center" }}>
                          <button
                            type="button"
                            className="btn-sm primary"
                            disabled={wakingRemote || !target.allowControl}
                            onClick={() => void handleWakeRemote()}
                          >
                            <RefreshCw size={13} className={wakingRemote ? "spin" : ""} />{" "}
                            {tr("Képernyő ébresztése", "Wake Display")}
                          </button>
                          <button
                            type="button"
                            className="btn-sm"
                            disabled={permBusy || !target.allowControl}
                            onClick={() => void handleRequestRemoteHostPerm("screen_recording")}
                          >
                            <ExternalLink size={13} />{" "}
                            {trf("Engedély megnyitása ({0})", "Open Settings ({0})", [target.name])}
                          </button>
                          <button
                            type="button"
                            className="btn-sm"
                            onClick={() => {
                              setSingleError("");
                              setPaused(false);
                            }}
                          >
                            <RefreshCw size={13} /> {tr("Újrapróbálás", "Retry")}
                          </button>
                        </div>
                      </>
                    )}
                  </div>
                )}
              </div>

              {singleError && singleFrameUrl && (
                <div className="remote-error-banner">⚠️ {singleError}</div>
              )}

              <div className="rem-control-bar">
                {displays.length > 1 && (
                  <button
                    type="button"
                    className="btn-xs primary"
                    onClick={() => setSelectedDisplay("all")}
                  >
                    {tr("⊞ Összes monitor", "⊞ All Displays")} ({displays.length})
                  </button>
                )}

                <div className="rem-control-group" style={{ flex: 1, minWidth: 220 }}>
                  <input
                    style={{ flex: 1, minWidth: 140 }}
                    placeholder={tr(
                      "Gépelés küldése a távoli gépre...",
                      "Type text to send to remote machine..."
                    )}
                    value={remoteText}
                    onChange={(e) => setRemoteText(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                      if (e.key === "Enter") void handleSendText();
                    }}
                  />
                  <button
                    type="button"
                    className="btn-sm primary"
                    onClick={() => void handleSendText()}
                  >
                    <Send size={12} /> {tr("Küldés", "Send")}
                  </button>
                </div>

                <div className="rem-control-group">
                  <button
                    type="button"
                    className="btn-xs"
                    onClick={() => void sendSpecialKey("Return")}
                  >
                    ↵ Enter
                  </button>
                  <button
                    type="button"
                    className="btn-xs"
                    onClick={() => void sendSpecialKey("Escape")}
                  >
                    Esc
                  </button>
                  <button
                    type="button"
                    className="btn-xs"
                    onClick={() => void sendSpecialKey("Tab")}
                  >
                    Tab
                  </button>
                  <button
                    type="button"
                    className="btn-xs"
                    onClick={() => void sendSpecialKey("c", ["cmd"])}
                  >
                    ⌘C
                  </button>
                  <button
                    type="button"
                    className="btn-xs"
                    onClick={() => void sendSpecialKey("v", ["cmd"])}
                  >
                    ⌘V
                  </button>
                </div>

                <div className="rem-control-group">
                  <input
                    style={{ width: 145 }}
                    placeholder={tr("Vágólap küldése...", "Send clipboard...")}
                    value={clipboardText}
                    onChange={(e) => setClipboardText(e.target.value)}
                  />
                  <button
                    type="button"
                    className="btn-xs"
                    onClick={async () => {
                      if (!clipboardText) return;
                      await api.pushRemoteClipboard(
                        target.peerId,
                        clipboardText,
                        target.shareCode
                      );
                      onShowToast(
                        tr(
                          "Vágólap elküldve a távoli gépnek!",
                          "Clipboard sent to remote machine!"
                        )
                      );
                    }}
                  >
                    <Clipboard size={12} /> {tr("Küldés", "Send")}
                  </button>
                </div>

                {lastInputNote && <span className="muted-sm">{lastInputNote}</span>}
              </div>
            </>
          )}
        </div>
      )}

      {/* TAB 1: Own Machines (1-Click P2P) OR TAB 2: 12-Digit Share Codes */}
      {tab === "devices" ? (
        <section className="drive-detail-card" style={{ gap: 12 }}>
          <div
            style={{
              display: "flex",
              justifyContent: "space-between",
              alignItems: "center",
              gap: 10,
              flexWrap: "wrap",
            }}
          >
            <div>
              <h3 style={{ margin: 0 }}>{tr("Saját gépeim (1 kattintás)", "My Devices (1-Click)")}</h3>
              <div className="muted-sm" style={{ marginTop: 2 }}>
                {tr(
                  "Automatikus felderítés helyi hálózaton (UDP Beacon + mDNS) és szinkronizált SkillPass Space mappán keresztül (Iroh QUIC P2P).",
                  "Automatic discovery over local network (UDP Beacon + mDNS) and synced SkillPass Space folder (Iroh QUIC P2P)."
                )}
              </div>
            </div>
            <button
              type="button"
              className="btn-sm"
              onClick={() => setShowAddHost((v) => !v)}
            >
              <Plus size={13} />{" "}
              {showAddHost
                ? tr("Bezárás", "Close")
                : tr("Gép felvétele Node ID-val", "Add Host by Node ID")}
            </button>
          </div>

          {showAddHost && (
            <form onSubmit={handleSaveManualHost} className="rem-add-host-form">
              <input
                style={{ minWidth: 180 }}
                placeholder={tr("Gép neve (pl. Irodai Mac Studio)", "Device name (e.g. Office Mac Studio)")}
                value={newHostName}
                onChange={(e) => setNewHostName(e.target.value)}
                required
              />
              <input
                style={{ flex: 1, minWidth: 240 }}
                placeholder={tr(
                  "Távoli gép RemotePass Node ID (lásd felül: Másolás gomb)",
                  "Remote machine RemotePass Node ID (see Copy button above)"
                )}
                value={newHostPeerId}
                onChange={(e) => setNewHostPeerId(e.target.value)}
                required
              />
              <button type="submit" className="btn-primary btn-sm">
                {tr("Mentés", "Save")}
              </button>
            </form>
          )}

          {loadingDevices && !devicesResp ? (
            <ModuleSkeleton variant="cards" />
          ) : (
            <div className="rem-device-grid">
              {[...(devicesResp?.own_devices || [])]
                .sort((a, b) => {
                  if (!isMobileController) return 0;
                  const aSelf = a.kind === "self" ? 1 : 0;
                  const bSelf = b.kind === "self" ? 1 : 0;
                  return aSelf - bSelf;
                })
                .map((dev) => {
                  const isSelfMobile =
                    isMobileController &&
                    (dev.kind === "self" || /android|iphone|ipad/i.test(dev.os || ""));
                  const targetId = dev.kind === "self" ? "self_host" : dev.node_id || dev.id;
                  const isActive = target?.peerId === targetId;
                  return (
                    <article
                      key={dev.id}
                      className={`rem-device-card ${isActive ? "active" : ""} ${
                        isSelfMobile ? "is-self-android" : ""
                      }`}
                    >
                      <div className="rem-device-head">
                        <div style={{ display: "flex", alignItems: "center", gap: 10, minWidth: 0 }}>
                          <div className="rem-device-ico">
                            {isSelfMobile ? (
                              <Smartphone size={17} color="#64748b" />
                            ) : dev.kind === "self" ? (
                              <Monitor size={17} color="#2563eb" />
                            ) : (
                              <Wifi size={17} color="#10b981" />
                            )}
                          </div>
                          <div style={{ minWidth: 0 }}>
                            <div className="rem-device-name truncate">{dev.name}</div>
                            <div className="muted-sm truncate">
                              {dev.os} · {dev.account_label}
                            </div>
                          </div>
                        </div>
                        <span className={`pill-badge ${dev.online ? "online" : "muted"}`}>
                          {isSelfMobile
                            ? tr("Vezérlő", "Controller")
                            : dev.online
                              ? "Online"
                              : "Offline"}
                        </span>
                      </div>

                      <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
                        <span className="pill-badge">
                          🖥️ {dev.display_count ?? 1}{" "}
                          {(dev.display_count ?? 1) === 1 ? tr("monitor", "display") : tr("monitor", "displays")}
                        </span>
                        <span className="pill-badge">
                          {dev.transport === "lan"
                            ? "📡 LAN P2P"
                            : dev.transport === "iroh_p2p"
                              ? "🌐 Iroh P2P"
                              : dev.transport === "local"
                                ? tr("🏠 Ez a gép", "🏠 This machine")
                                : dev.kind}
                        </span>
                      </div>

                      <div className="rem-device-foot">
                        <span className="muted-sm truncate">{dev.endpoint || dev.room_id}</span>
                        <button
                          type="button"
                          className={`btn-sm ${!isSelfMobile && (isActive || dev.can_one_click) ? "primary" : ""}`}
                          disabled={isSelfMobile || (!dev.can_one_click && dev.kind !== "self")}
                          onClick={() => void handleOneClickDevice(dev)}
                        >
                          {isSelfMobile
                            ? tr("Ez a telefon (vezérlő)", "This phone (controller)")
                            : dev.can_one_click
                              ? isActive
                                ? tr("● Aktív", "● Active")
                                : tr("⚡ Csatlakozás", "⚡ Connect")
                              : tr("Kód szükséges", "Code required")}
                        </button>
                      </div>
                    </article>
                  );
                })}
            </div>
          )}
        </section>
      ) : (
        <div className="rem-share-grid">
          {!isMobileController && (
            <section className="drive-detail-card" style={{ gap: 12 }}>
            <div>
              <h3 style={{ margin: "0 0 4px" }}>
                {tr("Képernyő megosztása — 12 számjegyű kód", "Share Screen — 12-Digit Code")}
              </h3>
              <div className="muted-sm">
                {tr(
                  "Helyi hálózaton elég a 12 számjegyű kód; külön hálózat / Internet esetén használd az",
                  "On a local network, the 12-digit code is enough; across separate networks / Internet, use the"
                )}{" "}
                <code>sp-rem:...</code> {tr("meghívót.", "invite token.")}
              </div>
            </div>

            <label style={{ display: "flex", alignItems: "center", gap: 8, cursor: "pointer", fontSize: 13 }}>
              <input
                type="checkbox"
                checked={allowControlNew}
                onChange={(e) => setAllowControlNew(e.target.checked)}
              />
              <span>
                {tr(
                  "Egér és billentyűzet vezérlés engedélyezése a partnernek",
                  "Allow partner to control mouse and keyboard"
                )}
              </span>
            </label>

            <div>
              <button
                type="button"
                className="btn-primary"
                onClick={() => void handleCreateShareCode()}
              >
                <KeyRound size={14} />{" "}
                {tr("Új 12 számjegyű kód létrehozása", "Generate New 12-Digit Code")}
              </button>
            </div>

            {activeShares.length > 0 && (
              <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                {activeShares.map((s) => (
                  <div key={s.code} className="remote-code-box">
                    <div className="remote-code-digits">{s.code}</div>
                    <div className="muted-sm">
                      {tr("Állapot:", "Status:")} <strong>{s.status}</strong> ·{" "}
                      {s.allow_control
                        ? tr("Teljes vezérlés", "Full control")
                        : tr("Csak nézet", "View only")}{" "}
                      · {s.display_count ?? 1}{" "}
                      {(s.display_count ?? 1) === 1 ? tr("monitor", "display") : tr("monitor", "displays")}
                      {s.viewer_name ? ` · ${tr("Partner", "Viewer")}: ${s.viewer_name}` : ""}
                    </div>
                    <div style={{ display: "flex", gap: 6, justifyContent: "center", flexWrap: "wrap" }}>
                      <button
                        type="button"
                        className="btn-xs"
                        onClick={() =>
                          void copyValue(
                            s.code,
                            tr("12 számjegyű kód", "12-digit code"),
                            `c-${s.code}`
                          )
                        }
                      >
                        <Copy size={11} /> {tr("Kód másolása", "Copy Code")}
                      </button>
                      {s.invite_token && (
                        <button
                          type="button"
                          className="btn-xs primary"
                          onClick={() =>
                            void copyValue(
                              s.invite_token || "",
                              tr("Internetes meghívó", "Internet invite"),
                              `inv-${s.code}`
                            )
                          }
                        >
                          <Globe size={11} />{" "}
                          {tr("Internetes meghívó (sp-rem)", "Internet Invite (sp-rem)")}
                        </button>
                      )}
                      {s.status !== "active" && (
                        <button
                          type="button"
                          className="btn-xs"
                          onClick={() =>
                            void api.approveRemoteShareCode(s.code, true).then(loadAll)
                          }
                        >
                          <Check size={11} /> {tr("Jóváhagyás", "Approve")}
                        </button>
                      )}
                      <button
                        type="button"
                        className="btn-xs danger"
                        onClick={() => void api.endRemoteShareCode(s.code).then(loadAll)}
                      >
                        {tr("Leállítás", "Stop")}
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
            </section>
          )}

          <section className="drive-detail-card" style={{ gap: 12 }}>
            <div>
              <h3 style={{ margin: "0 0 4px" }}>
                {tr("Csatlakozás másik géphez", "Connect to Another Machine")}
              </h3>
              <div className="muted-sm">
                {tr("Add meg a másik gép 12 számjegyű kódját (pl.", "Enter the other machine's 12-digit code (e.g.")}{" "}
                <code>4829-1034-9912</code>){" "}
                {tr("vagy az", "or its")} <code>sp-rem:...</code>{" "}
                {tr("internetes meghívóját.", "internet invite token.")}
              </div>
            </div>

            <form
              onSubmit={handleJoinCode}
              style={{ display: "flex", flexDirection: "column", gap: 10 }}
            >
              <input
                style={{ fontSize: 15, fontWeight: 600, letterSpacing: "0.04em" }}
                placeholder={tr("XXXX-XXXX-XXXX vagy sp-rem:...", "XXXX-XXXX-XXXX or sp-rem:...")}
                value={joinInput}
                onChange={(e) => setJoinInput(format12Digits(e.target.value))}
              />
              <button type="submit" className="btn-primary" disabled={joining}>
                {joining
                  ? tr("Kapcsolódás P2P-n...", "Connecting over P2P...")
                  : tr("🚀 Csatlakozás a géphez", "🚀 Connect to Machine")}
              </button>
            </form>

            <div className="rem-tip-box">
              <strong>
                {tr("Tipp két Mac Studio összekötéséhez:", "Tip for linking two Mac Studios:")}
              </strong>
              <div className="muted-sm" style={{ marginTop: 4 }}>
                {tr(
                  "Ha mindkét gépen be vagy jelentkezve SkillPass.id-vel vagy ugyanazzal a Sync kulccsal, a „Saját gépeim” fülön azonnal megjelenik a másik gép és 1 kattintással látható mind a 6 monitora!",
                  "If both machines are signed in with SkillPass.id or share the same Sync key, the other machine appears automatically under \"My Devices\" and all 6 displays open in 1 click!"
                )}
              </div>
            </div>
          </section>
        </div>
      )}
    </div>
  );
};
