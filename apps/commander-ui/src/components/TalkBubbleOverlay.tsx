import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Monitor, Scissors, Video, X } from "lucide-react";
import {
  api,
  getDaemonConnection,
  getGlobalShortcuts,
  getPendingTalkBubbles,
  getTalkOverlayState,
  hideTalkBubble,
  markTalkChannelRead,
  moveTalkBubbleBy,
  openPassAppInMain,
  openOrbitSpaceDeck,
  openTalkChannelInMain,
  openTalkQuickHub,
  setTalkBubbleExpanded,
  snapTalkBubbleToEdge,
  toggleRecordOverlay,
  toggleTalkPopover,
  type TalkOverlayVisibilityDto,
} from "../api/client";
import { useI18n } from "../i18n/I18nContext";
import type { TalkChannelDto, TalkDirectoryDto, TalkMessageDto } from "../types/api";
import {
  buildBubbleHeads,
  buildOnlineOrbHeads,
  useSyncedOverlayTheme,
  type OnlineOrbHead,
} from "../utils/talkNotifications";
import { SkillPassOrb } from "./SkillPassOrb";

const StackedOnlineHead: React.FC<{
  head: OnlineOrbHead;
  onSelect: (h: OnlineOrbHead) => void;
  onDismiss: (h: OnlineOrbHead) => void;
  dismissLabel: string;
}> = ({ head, onSelect, onDismiss, dismissLabel }) => {
  const [imgErr, setImgErr] = useState(false);
  useEffect(() => {
    setImgErr(false);
  }, [head.avatarUrl]);

  const showImg = Boolean(head.avatarUrl) && !imgErr;
  const label = head.subtitle ? `${head.name} · ${head.subtitle}` : head.name;

  return (
    <div className="sp-orb-stack-item">
      <button
        type="button"
        className="sp-orb-stack-head"
        title={label}
        aria-label={label}
        onPointerDown={(e) => e.stopPropagation()}
        onClick={(e) => {
          e.stopPropagation();
          onSelect(head);
        }}
      >
        <span className="sp-orb-stack-ring" aria-hidden="true" />
        <span
          className="sp-orb-stack-core"
          style={
            !showImg
              ? { background: `radial-gradient(circle at 30% 25%, ${head.avatarColor}, #0f172a 130%)` }
              : undefined
          }
        >
          {showImg ? (
            <img
              src={head.avatarUrl}
              alt={head.name}
              className="sp-orb-stack-photo"
              draggable={false}
              onError={() => setImgErr(true)}
            />
          ) : (
            <span className="sp-orb-stack-initials">{head.initials}</span>
          )}
        </span>
        {head.unreadCount > 0 ? (
          <span className="sp-orb-stack-count">
            {head.unreadCount > 99 ? "99+" : head.unreadCount}
          </span>
        ) : (
          <span className="sp-orb-stack-dot" aria-hidden="true" />
        )}
      </button>
      <button
        type="button"
        className="sp-orb-stack-dismiss"
        title={dismissLabel}
        aria-label={dismissLabel}
        onPointerDown={(e) => e.stopPropagation()}
        onClick={(e) => {
          e.stopPropagation();
          onDismiss(head);
        }}
      >
        <X size={9} strokeWidth={2.8} />
      </button>
    </div>
  );
};

export const TalkBubbleOverlay: React.FC = () => {
  const { tr, trf } = useI18n();
  useSyncedOverlayTheme();

  useEffect(() => {
    document.documentElement.classList.add("sp-transparent-overlay");
    return () => {
      document.documentElement.classList.remove("sp-transparent-overlay");
    };
  }, []);

  const [channels, setChannels] = useState<TalkChannelDto[]>([]);
  const [directory, setDirectory] = useState<TalkDirectoryDto | null>(null);
  const [unreadMap, setUnreadMap] = useState<Record<string, number>>({});
  const [latestByChannel, setLatestByChannel] = useState<
    Record<string, TalkMessageDto | undefined>
  >({});
  const [dismissedHeadIds, setDismissedHeadIds] = useState<Set<string>>(() => new Set());
  const [shortcutHint, setShortcutHint] = useState<string>("⌥⇧Space");
  const [popoverOpen, setPopoverOpen] = useState<boolean>(false);
  const [screenshotMenuOpen, setScreenshotMenuOpen] = useState<boolean>(false);
  const [capturingQuick, setCapturingQuick] = useState<boolean>(false);
  const localNodeIdRef = useRef<string>("");
  const seenIdsRef = useRef<Set<string>>(new Set());
  const dragStateRef = useRef<{
    active: boolean;
    startX: number;
    startY: number;
    lastX: number;
    lastY: number;
    moved: boolean;
  }>({ active: false, startX: 0, startY: 0, lastX: 0, lastY: 0, moved: false });
  const suppressClickRef = useRef(false);
  const dragCleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    return () => {
      dragCleanupRef.current?.();
    };
  }, []);

  useEffect(() => {
    void getGlobalShortcuts()
      .then((sc) => setShortcutHint(sc.talk_hub))
      .catch(() => {});
  }, []);

  const markChannelClearedLocally = useCallback((ch?: string | null) => {
    if (!ch) return;
    setUnreadMap((prev) => {
      if (!prev[ch]) return prev;
      const copy = { ...prev };
      delete copy[ch];
      return copy;
    });
  }, []);

  const loadSummaryAndPending = useCallback(async () => {
    try {
      const [sum, pending, dir] = await Promise.all([
        api.talkUnreadSummary(Date.now() - 48 * 3600 * 1000),
        getPendingTalkBubbles(),
        api.getTalkDirectory().catch(() => null),
      ]);
      localNodeIdRef.current = sum.local_node_id || "";
      setChannels(sum.channels || []);
      if (dir) setDirectory(dir);
      const latestMap: Record<string, TalkMessageDto | undefined> = {};
      for (const m of sum.recent_messages || []) {
        seenIdsRef.current.add(m.id);
        const prev = latestMap[m.channel_id];
        if (!prev || m.created_at_ms >= prev.created_at_ms) {
          latestMap[m.channel_id] = m;
        }
      }
      if (pending.length > 0) {
        const unreadAdd: Record<string, number> = {};
        for (const p of pending) {
          if (p.id && !seenIdsRef.current.has(p.id)) {
            seenIdsRef.current.add(p.id);
          }
          unreadAdd[p.channel_id] = (unreadAdd[p.channel_id] || 0) + 1;
          latestMap[p.channel_id] = {
            id: p.id || `pend_${p.channel_id}`,
            channel_id: p.channel_id,
            sender: p.sender,
            kind: "text",
            body: p.body,
            translated_body: "",
            lang: "hu",
            attachment_uri: "",
            attachment_name: "",
            created_at_ms: p.created_at_ms || Date.now(),
          };
        }
        setUnreadMap((prev) => {
          const next = { ...prev };
          for (const [cid, count] of Object.entries(unreadAdd)) {
            next[cid] = Math.max(next[cid] || 0, count);
          }
          return next;
        });
      }
      setLatestByChannel((prev) => ({ ...prev, ...latestMap }));
    } catch {
      // keep existing state when daemon is temporarily busy
    }
  }, []);

  useEffect(() => {
    void loadSummaryAndPending();
    void getTalkOverlayState()
      .then((st) => setPopoverOpen(Boolean(st.popover_visible)))
      .catch(() => {});
    let closed = false;
    let ws: WebSocket | null = null;
    let retryTimer: number | undefined;

    const handleIncomingMessage = (m: TalkMessageDto, incomingFlag?: boolean) => {
      if (!m?.id || !m?.channel_id) return;
      setLatestByChannel((prev) => ({ ...prev, [m.channel_id]: m }));
      const isFromRemote =
        (incomingFlag ?? true) &&
        (!localNodeIdRef.current || m.sender_device_id !== localNodeIdRef.current);
      if (isFromRemote && !seenIdsRef.current.has(m.id)) {
        seenIdsRef.current.add(m.id);
        setDismissedHeadIds((prev) => {
          if (!prev.has(`c:${m.channel_id}`) && !prev.has(m.channel_id)) return prev;
          const next = new Set(prev);
          next.delete(`c:${m.channel_id}`);
          next.delete(m.channel_id);
          return next;
        });
        setUnreadMap((prev) => ({
          ...prev,
          [m.channel_id]: (prev[m.channel_id] || 0) + 1,
        }));
      }
    };

    const connectWs = async () => {
      try {
        const conn = await getDaemonConnection();
        if (closed) return;
        const wsBase = conn.url.replace(/^http/, "ws");
        ws = new WebSocket(
          `${wsBase}/ws/signal?room=${encodeURIComponent("talk:__all__")}&token=${encodeURIComponent(
            conn.token
          )}`
        );
        ws.onmessage = (evt) => {
          try {
            const parsed = JSON.parse(evt.data) as {
              type?: string;
              incoming?: boolean;
              payload?: TalkMessageDto & TalkChannelDto;
            };
            if (parsed.type === "talk_message" && parsed.payload?.id && parsed.payload?.channel_id) {
              handleIncomingMessage(parsed.payload as TalkMessageDto, Boolean(parsed.incoming));
            } else if (parsed.type === "talk_channel_updated" && parsed.payload?.id) {
              void loadSummaryAndPending();
            }
          } catch {
            // ignore non-json frames
          }
        };
        ws.onclose = () => {
          if (!closed) {
            retryTimer = window.setTimeout(() => void connectWs(), 2000);
          }
        };
      } catch {
        if (!closed) {
          retryTimer = window.setTimeout(() => void connectWs(), 2500);
        }
      }
    };
    void connectWs();

    let unlistenPopoverCh: (() => void) | undefined;
    let unlistenRead: (() => void) | undefined;
    let unlistenIncoming: (() => void) | undefined;
    let unlistenState: (() => void) | undefined;
    if (window.__TAURI_INTERNALS__) {
      import("@tauri-apps/api/event")
        .then(async ({ listen }) => {
          unlistenPopoverCh = await listen<{ channelId?: string }>("talk-popover-channel", (ev) => {
            const ch = ev.payload?.channelId;
            if (ch) {
              markChannelClearedLocally(ch);
              void markTalkChannelRead(ch);
            }
          });
          unlistenRead = await listen<{ channelId?: string }>("talk-channel-read", (ev) => {
            markChannelClearedLocally(ev.payload?.channelId);
          });
          unlistenIncoming = await listen<TalkMessageDto>("talk-incoming-message", (ev) => {
            if (ev.payload) {
              handleIncomingMessage(ev.payload, true);
            }
          });
          unlistenState = await listen<TalkOverlayVisibilityDto>("talk-overlay-state", (ev) => {
            setPopoverOpen(Boolean(ev.payload?.popover_visible));
          });
        })
        .catch(() => {});
    }

    return () => {
      closed = true;
      if (retryTimer) window.clearTimeout(retryTimer);
      ws?.close();
      unlistenPopoverCh?.();
      unlistenRead?.();
      unlistenIncoming?.();
      unlistenState?.();
    };
  }, [loadSummaryAndPending, markChannelClearedLocally]);

  useEffect(() => {
    if (popoverOpen) {
      void loadSummaryAndPending();
    }
  }, [popoverOpen, loadSummaryAndPending]);

  useEffect(() => {
    if (!screenshotMenuOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setScreenshotMenuOpen(false);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [screenshotMenuOpen]);

  const unreadBubbleHeads = useMemo(
    () => buildBubbleHeads(unreadMap, channels, latestByChannel, 6, directory),
    [unreadMap, channels, latestByChannel, directory]
  );

  const onlineDirectoryHeads = useMemo(
    () => buildOnlineOrbHeads(directory, unreadMap, channels, latestByChannel, 6),
    [directory, unreadMap, channels, latestByChannel]
  );

  // Separate Chat Heads float UPWARD above the Orb automatically on unread messages,
  // and fan out with online peers whenever the Mini-Chat popover is open.
  const visibleHeads = useMemo<OnlineOrbHead[]>(() => {
    const out: OnlineOrbHead[] = [];
    const seen = new Set<string>();
    for (const uh of unreadBubbleHeads) {
      if (uh.unreadCount <= 0) continue;
      const headKey = `c:${uh.channelId}`;
      if (dismissedHeadIds.has(headKey) || dismissedHeadIds.has(uh.channelId)) continue;
      seen.add(uh.channelId);
      out.push({
        id: headKey,
        kind: "channel",
        targetId: uh.channelId,
        channelId: uh.channelId,
        name: uh.isDirect ? uh.senderName : uh.channelName,
        initials: uh.initials,
        avatarUrl: uh.avatarUrl,
        avatarColor: uh.avatarColor,
        verified: Boolean(uh.senderVerified),
        online: true,
        unreadCount: uh.unreadCount,
        subtitle: uh.latestBody || (uh.isDirect ? undefined : `#${uh.channelName}`),
      });
    }
    if (popoverOpen) {
      for (const oh of onlineDirectoryHeads) {
        if (dismissedHeadIds.has(oh.id)) continue;
        if (oh.channelId && seen.has(oh.channelId)) continue;
        if (oh.channelId) seen.add(oh.channelId);
        out.push(oh);
      }
    }
    return out.slice(0, 6);
  }, [unreadBubbleHeads, onlineDirectoryHeads, popoverOpen, dismissedHeadIds]);

  useEffect(() => {
    if (screenshotMenuOpen) {
      void setTalkBubbleExpanded(136, 0, true);
    } else if (visibleHeads.length > 0) {
      void setTalkBubbleExpanded(visibleHeads.length * 58 + 12, visibleHeads.length, false);
    } else {
      void setTalkBubbleExpanded(0, 0, false);
    }
  }, [screenshotMenuOpen, visibleHeads.length]);

  const totalUnread = useMemo(
    () => Object.values(unreadMap).reduce((sum, n) => sum + (n || 0), 0),
    [unreadMap]
  );

  const onPointerDownOrb = (e: React.PointerEvent<HTMLElement>) => {
    if (e.button !== 0) return;
    dragCleanupRef.current?.();
    dragStateRef.current = {
      active: true,
      startX: e.screenX,
      startY: e.screenY,
      lastX: e.screenX,
      lastY: e.screenY,
      moved: false,
    };

    const onMove = (ev: PointerEvent) => {
      const st = dragStateRef.current;
      if (!st.active) return;
      if (!st.moved && Math.hypot(ev.screenX - st.startX, ev.screenY - st.startY) < 5) {
        return;
      }
      st.moved = true;
      suppressClickRef.current = true;
      const dx = ev.screenX - st.lastX;
      const dy = ev.screenY - st.lastY;
      st.lastX = ev.screenX;
      st.lastY = ev.screenY;
      if (Math.abs(dx) >= 1 || Math.abs(dy) >= 1) {
        void moveTalkBubbleBy(dx, dy);
      }
    };

    const cleanup = () => {
      window.removeEventListener("pointermove", onMove, true);
      window.removeEventListener("pointerup", onUp, true);
      window.removeEventListener("pointercancel", onUp, true);
      dragCleanupRef.current = null;
    };

    const onUp = () => {
      cleanup();
      const st = dragStateRef.current;
      const wasMoved = st.moved;
      st.active = false;
      st.moved = false;
      if (wasMoved) {
        void snapTalkBubbleToEdge();
        window.setTimeout(() => {
          suppressClickRef.current = false;
        }, 60);
      } else {
        suppressClickRef.current = false;
      }
    };

    dragCleanupRef.current = cleanup;
    window.addEventListener("pointermove", onMove, true);
    window.addEventListener("pointerup", onUp, true);
    window.addEventListener("pointercancel", onUp, true);
  };

  const handleOpenOrb = () => {
    if (suppressClickRef.current || dragStateRef.current.moved) {
      dragStateRef.current.moved = false;
      return;
    }
    setScreenshotMenuOpen(false);
    void openPassAppInMain("dashboard");
  };

  const handleSelectHead = async (head: OnlineOrbHead) => {
    try {
      setScreenshotMenuOpen(false);
      if (head.channelId) {
        markChannelClearedLocally(head.channelId);
        void markTalkChannelRead(head.channelId);
        await toggleTalkPopover(head.channelId);
        return;
      }
      if (head.kind === "dm_user" || head.kind === "dm_device") {
        const ch = await api.openDirectTalk({
          target_type: head.kind,
          target_id: head.targetId,
          target_label: head.name,
        });
        await loadSummaryAndPending();
        void markTalkChannelRead(ch.id);
        await toggleTalkPopover(ch.id);
      }
    } catch {
      void openTalkQuickHub("chat");
    }
  };

  const handleDismissHead = (head: OnlineOrbHead) => {
    setDismissedHeadIds((prev) => {
      const next = new Set(prev);
      next.add(head.id);
      if (head.channelId) next.add(head.channelId);
      return next;
    });
    if (head.channelId) {
      markChannelClearedLocally(head.channelId);
      void markTalkChannelRead(head.channelId);
    }
  };

  const handleQuickScreenshot = async (mode: "region" | "display" | "record") => {
    if (capturingQuick) return;
    setScreenshotMenuOpen(false);
    await setTalkBubbleExpanded(0, 0, false);
    if (mode === "record") {
      void openPassAppInMain("screenpass", "record");
      return;
    }
    setCapturingQuick(true);
    try {
      await new Promise((resolve) => window.setTimeout(resolve, 180));
      const res = await api.screenPassCapture({
        mode,
        display_index: 1,
      });
      if (res?.captures && res.captures.length > 0) {
        await openPassAppInMain("screenpass", "open_latest");
      }
    } catch {
      void openPassAppInMain("screenpass", "capture");
    } finally {
      setCapturingQuick(false);
    }
  };

  const tooltipText = tr("Áttekintés (Dashboard) megnyitása", "Open Dashboard overview");

  return (
    <div className="talk-bubble-root">
      {screenshotMenuOpen && (
        <div
          className="sp-orb-shot-menu"
          role="menu"
          aria-label={tr("Gyors képernyőkép menü", "Quick screenshot menu")}
          onPointerDown={(e) => e.stopPropagation()}
        >
          <button
            type="button"
            className="sp-orb-shot-item"
            disabled={capturingQuick}
            onClick={() => void handleQuickScreenshot("region")}
            title={tr("Kijelölt terület fotózása és szerkesztése", "Capture selected region & annotate")}
          >
            <Scissors size={13} />
            <span>{tr("Terület", "Region")}</span>
          </button>
          <button
            type="button"
            className="sp-orb-shot-item"
            disabled={capturingQuick}
            onClick={() => void handleQuickScreenshot("display")}
            title={tr("Teljes képernyő fotózása és megnyitása ScreenPass-ban", "Capture full screen & open ScreenPass")}
          >
            <Monitor size={13} />
            <span>{tr("Képernyő", "Screen")}</span>
          </button>
          <button
            type="button"
            className="sp-orb-shot-item"
            disabled={capturingQuick}
            onClick={() => void handleQuickScreenshot("record")}
            title={tr("Videó felvétel indítása ScreenPass-ban", "Start screen recording in ScreenPass")}
          >
            <Video size={13} color="#ef4444" />
            <span>{tr("Videó", "Video")}</span>
          </button>
        </div>
      )}

      {!screenshotMenuOpen && visibleHeads.length > 0 && (
        <div
          className="sp-orb-heads-stack"
          aria-label={tr("TalkPass Chat Fejek", "TalkPass Chat Heads")}
          onPointerDown={(e) => e.stopPropagation()}
        >
          {visibleHeads.map((head) => (
            <StackedOnlineHead
              key={head.id}
              head={head}
              dismissLabel={tr("Fej bezárása", "Dismiss head")}
              onSelect={(h) => void handleSelectHead(h)}
              onDismiss={handleDismissHead}
            />
          ))}
        </div>
      )}

      <SkillPassOrb
        mode={totalUnread > 0 ? "unread" : "idle"}
        senderVerified={Boolean(directory?.self_identity?.verified)}
        unreadCount={totalUnread}
        headsVisible={visibleHeads.length > 0}
        online={directory?.sync_status?.p2p_active ?? true}
        tooltip={tooltipText}
        closeTooltip={trf(
          "Buborék elrejtése (visszahívás: {0} vagy Tálca)",
          "Hide bubble (restore: {0} or Tray)",
          [shortcutHint]
        )}
        openAppTooltip={tr("SkillPass TalkPass megnyitása a főablakban", "Open TalkPass in main window")}
        screenshotTooltip={tr("Gyors képernyőkép & ticket", "Quick screenshot & ticket")}
        clipPassTooltip={tr("ClipPass megnyitása", "Open ClipPass")}
        screenshotActive={screenshotMenuOpen}
        onOpen={handleOpenOrb}
        onClose={() => void hideTalkBubble()}
        onOpenApp={() => void openTalkChannelInMain(null)}
        onOpenSpaceDeck={() => {
          setScreenshotMenuOpen(false);
          void openOrbitSpaceDeck();
        }}
        onClipPassClick={() => {
          setScreenshotMenuOpen(false);
          void openTalkQuickHub("clippass");
        }}
        onScreenshotClick={() => setScreenshotMenuOpen((v) => !v)}
        onDictateClick={() => {
          setScreenshotMenuOpen(false);
          void toggleRecordOverlay("dictate");
        }}
        onPointerDown={onPointerDownOrb}
      />
    </div>
  );
};
