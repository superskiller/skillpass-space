import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { GripHorizontal, Maximize2, MessageCircle, X } from "lucide-react";
import {
  api,
  getDaemonConnection,
  hideTalkBubble,
  moveTalkBubbleBy,
  openTalkChannelInMain,
  snapTalkBubbleToEdge,
  toggleTalkPopover,
} from "../api/client";
import { useI18n } from "../i18n/I18nContext";
import type { TalkChannelDto, TalkMessageDto } from "../types/api";
import { buildBubbleHeads } from "../utils/talkNotifications";

export const TalkBubbleOverlay: React.FC = () => {
  const { tr } = useI18n();
  const [channels, setChannels] = useState<TalkChannelDto[]>([]);
  const [unreadMap, setUnreadMap] = useState<Record<string, number>>({});
  const [latestByChannel, setLatestByChannel] = useState<
    Record<string, TalkMessageDto | undefined>
  >({});
  const localNodeIdRef = useRef<string>("");
  const seenIdsRef = useRef<Set<string>>(new Set());
  const dragStateRef = useRef<{
    active: boolean;
    lastX: number;
    lastY: number;
    moved: boolean;
  }>({ active: false, lastX: 0, lastY: 0, moved: false });

  const loadSummary = useCallback(async () => {
    try {
      const sum = await api.talkUnreadSummary(Date.now() - 48 * 3600 * 1000);
      localNodeIdRef.current = sum.local_node_id || "";
      setChannels(sum.channels || []);
      const latestMap: Record<string, TalkMessageDto | undefined> = {};
      for (const m of sum.recent_messages || []) {
        seenIdsRef.current.add(m.id);
        const prev = latestMap[m.channel_id];
        if (!prev || m.created_at_ms >= prev.created_at_ms) {
          latestMap[m.channel_id] = m;
        }
      }
      setLatestByChannel((prev) => ({ ...prev, ...latestMap }));
    } catch {
      // keep existing state when daemon is temporarily busy
    }
  }, []);

  useEffect(() => {
    void loadSummary();
    let closed = false;
    let ws: WebSocket | null = null;
    let retryTimer: number | undefined;

    const connectWs = async () => {
      try {
        const conn = await getDaemonConnection();
        if (closed) return;
        const wsBase = conn.url.replace(/^http/, "ws");
        ws = new WebSocket(`${wsBase}/ws/call?room=${encodeURIComponent("talk:__all__")}`);
        ws.onmessage = (evt) => {
          try {
            const parsed = JSON.parse(evt.data) as {
              type?: string;
              incoming?: boolean;
              payload?: TalkMessageDto & TalkChannelDto;
            };
            if (parsed.type === "talk_message" && parsed.payload?.id && parsed.payload?.channel_id) {
              const m = parsed.payload as TalkMessageDto;
              setLatestByChannel((prev) => ({ ...prev, [m.channel_id]: m }));
              const isFromRemote =
                Boolean(parsed.incoming) &&
                (!localNodeIdRef.current || m.sender_device_id !== localNodeIdRef.current);
              if (isFromRemote && !seenIdsRef.current.has(m.id)) {
                seenIdsRef.current.add(m.id);
                setUnreadMap((prev) => ({
                  ...prev,
                  [m.channel_id]: (prev[m.channel_id] || 0) + 1,
                }));
              }
            } else if (parsed.type === "talk_channel_updated" && parsed.payload?.id) {
              void loadSummary();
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

    let unlistenRead: (() => void) | undefined;
    if (window.__TAURI_INTERNALS__) {
      import("@tauri-apps/api/event")
        .then(async ({ listen }) => {
          unlistenRead = await listen<{ channelId?: string }>("talk-popover-channel", (ev) => {
            const ch = ev.payload?.channelId;
            if (ch) {
              setUnreadMap((prev) => {
                if (!prev[ch]) return prev;
                const copy = { ...prev };
                delete copy[ch];
                return copy;
              });
            }
          });
        })
        .catch(() => {});
    }

    return () => {
      closed = true;
      if (retryTimer) window.clearTimeout(retryTimer);
      ws?.close();
      unlistenRead?.();
    };
  }, [loadSummary]);

  const heads = useMemo(
    () => buildBubbleHeads(unreadMap, channels, latestByChannel, 4),
    [unreadMap, channels, latestByChannel]
  );

  const onPointerDownHandle = (e: React.PointerEvent<HTMLDivElement>) => {
    dragStateRef.current = {
      active: true,
      lastX: e.screenX,
      lastY: e.screenY,
      moved: false,
    };
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const onPointerMoveHandle = (e: React.PointerEvent<HTMLDivElement>) => {
    const st = dragStateRef.current;
    if (!st.active) return;
    const dx = e.screenX - st.lastX;
    const dy = e.screenY - st.lastY;
    if (Math.abs(dx) >= 1 || Math.abs(dy) >= 1) {
      st.moved = true;
      st.lastX = e.screenX;
      st.lastY = e.screenY;
      void moveTalkBubbleBy(dx, dy);
    }
  };

  const onPointerUpHandle = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragStateRef.current.active) return;
    dragStateRef.current.active = false;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // ignore
    }
    void snapTalkBubbleToEdge();
  };

  const handleOpenHead = (channelId: string) => {
    setUnreadMap((prev) => {
      if (!prev[channelId]) return prev;
      const copy = { ...prev };
      delete copy[channelId];
      return copy;
    });
    void toggleTalkPopover(channelId);
  };

  const totalUnread = useMemo(
    () => Object.values(unreadMap).reduce((sum, n) => sum + (n || 0), 0),
    [unreadMap]
  );

  return (
    <div className="talk-bubble-root">
      <div className="talk-bubble-dock">
        <div
          className="talk-bubble-handle"
          title={tr("Húzd át a kívánt szélre", "Drag to snap to screen edge")}
          onPointerDown={onPointerDownHandle}
          onPointerMove={onPointerMoveHandle}
          onPointerUp={onPointerUpHandle}
        >
          <GripHorizontal size={13} />
        </div>

        {heads.length === 0 ? (
          <button
            type="button"
            className="talk-bubble-head-btn"
            style={{ background: "#2563eb" }}
            title={tr("TalkPass Mini-Chat megnyitása", "Open TalkPass Mini-Chat")}
            aria-label={tr("TalkPass Mini-Chat megnyitása", "Open TalkPass Mini-Chat")}
            onClick={() => void toggleTalkPopover(null)}
          >
            <MessageCircle size={22} />
            {totalUnread > 0 && (
              <span className="talk-bubble-head-badge">{totalUnread > 99 ? "99+" : totalUnread}</span>
            )}
          </button>
        ) : (
          heads.map((h) => (
            <button
              key={h.channelId}
              type="button"
              className="talk-bubble-head-btn"
              style={{ background: h.avatarColor }}
              title={`${h.isDirect ? h.senderName : `#${h.channelName}`}${
                h.latestBody ? ` — ${h.latestBody}` : ""
              }`}
              aria-label={h.channelName}
              onClick={() => handleOpenHead(h.channelId)}
            >
              <span>{h.initials}</span>
              {h.unreadCount > 0 && (
                <span className="talk-bubble-head-badge">
                  {h.unreadCount > 99 ? "99+" : h.unreadCount}
                </span>
              )}
            </button>
          ))
        )}

        <div className="talk-bubble-actions-row">
          <button
            type="button"
            className="talk-bubble-mini-icon-btn"
            title={tr("Megnyitás nagy ablakban", "Open in main window")}
            aria-label={tr("Megnyitás nagy ablakban", "Open in main window")}
            onClick={() => void openTalkChannelInMain(heads[0]?.channelId ?? null)}
          >
            <Maximize2 size={12} />
          </button>
          <button
            type="button"
            className="talk-bubble-mini-icon-btn"
            title={tr("Buborék elrejtése", "Hide floating bubble")}
            aria-label={tr("Buborék elrejtése", "Hide floating bubble")}
            onClick={() => void hideTalkBubble()}
          >
            <X size={12} />
          </button>
        </div>
      </div>
    </div>
  );
};
