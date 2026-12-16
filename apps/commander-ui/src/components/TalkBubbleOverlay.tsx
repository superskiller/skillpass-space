import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Clipboard,
  GripHorizontal,
  Maximize2,
  MessageCircle,
  MessageSquare,
  Plus,
  Video,
  X,
} from "lucide-react";
import {
  api,
  clearPendingTalkBubble,
  getDaemonConnection,
  getGlobalShortcuts,
  getPendingTalkBubbles,
  hideTalkBubble,
  moveTalkBubbleBy,
  openPassAppInMain,
  openTalkChannelInMain,
  openTalkQuickHub,
  snapTalkBubbleToEdge,
  toggleTalkPopover,
} from "../api/client";
import { useI18n } from "../i18n/I18nContext";
import type { TalkChannelDto, TalkMessageDto } from "../types/api";
import { buildBubbleHeads, useSyncedOverlayTheme } from "../utils/talkNotifications";

export const TalkBubbleOverlay: React.FC = () => {
  const { tr, trf } = useI18n();
  useSyncedOverlayTheme();

  const [channels, setChannels] = useState<TalkChannelDto[]>([]);
  const [unreadMap, setUnreadMap] = useState<Record<string, number>>({});
  const [latestByChannel, setLatestByChannel] = useState<
    Record<string, TalkMessageDto | undefined>
  >({});
  const [shortcutHint, setShortcutHint] = useState<string>("⌥⇧Space");
  const localNodeIdRef = useRef<string>("");
  const seenIdsRef = useRef<Set<string>>(new Set());
  const dragStateRef = useRef<{
    active: boolean;
    lastX: number;
    lastY: number;
    moved: boolean;
  }>({ active: false, lastX: 0, lastY: 0, moved: false });

  useEffect(() => {
    void getGlobalShortcuts()
      .then((sc) => setShortcutHint(sc.talk_hub))
      .catch(() => {});
  }, []);

  const loadSummaryAndPending = useCallback(async () => {
    try {
      const [sum, pending] = await Promise.all([
        api.talkUnreadSummary(Date.now() - 48 * 3600 * 1000),
        getPendingTalkBubbles(),
      ]);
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

    let unlistenRead: (() => void) | undefined;
    let unlistenIncoming: (() => void) | undefined;
    if (window.__TAURI_INTERNALS__) {
      import("@tauri-apps/api/event")
        .then(async ({ listen }) => {
          unlistenRead = await listen<{ channelId?: string }>("talk-popover-channel", (ev) => {
            const ch = ev.payload?.channelId;
            if (ch) {
              void clearPendingTalkBubble(ch);
              setUnreadMap((prev) => {
                if (!prev[ch]) return prev;
                const copy = { ...prev };
                delete copy[ch];
                return copy;
              });
            }
          });
          unlistenIncoming = await listen<TalkMessageDto>("talk-incoming-message", (ev) => {
            if (ev.payload) {
              handleIncomingMessage(ev.payload, true);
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
      unlistenIncoming?.();
    };
  }, [loadSummaryAndPending]);

  const heads = useMemo(
    () => buildBubbleHeads(unreadMap, channels, latestByChannel, 4),
    [unreadMap, channels, latestByChannel]
  );

  const onPointerDownHandle = (e: React.PointerEvent<HTMLElement>) => {
    dragStateRef.current = {
      active: true,
      lastX: e.screenX,
      lastY: e.screenY,
      moved: false,
    };
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const onPointerMoveHandle = (e: React.PointerEvent<HTMLElement>) => {
    const st = dragStateRef.current;
    if (!st.active) return;
    const dx = e.screenX - st.lastX;
    const dy = e.screenY - st.lastY;
    if (Math.abs(dx) >= 3 || Math.abs(dy) >= 3) {
      st.moved = true;
      st.lastX = e.screenX;
      st.lastY = e.screenY;
      void moveTalkBubbleBy(dx, dy);
    }
  };

  const onPointerUpHandle = (e: React.PointerEvent<HTMLElement>) => {
    if (!dragStateRef.current.active) return;
    const wasMoved = dragStateRef.current.moved;
    dragStateRef.current.active = false;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // ignore
    }
    if (wasMoved) {
      void snapTalkBubbleToEdge();
    }
  };

  const handleOpenHead = (channelId: string) => {
    if (dragStateRef.current.moved) {
      dragStateRef.current.moved = false;
      return;
    }
    void clearPendingTalkBubble(channelId);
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
          title={tr("Húzd át a képernyő bármely szélére", "Drag to snap to screen edge")}
          onPointerDown={onPointerDownHandle}
          onPointerMove={onPointerMoveHandle}
          onPointerUp={onPointerUpHandle}
        >
          <GripHorizontal size={13} />
        </div>

        <div className="talk-bubble-heads-col">
          {heads.length === 0 ? (
            <button
              type="button"
              className={`talk-bubble-head-btn${totalUnread > 0 ? " has-unread" : ""}`}
              style={{ background: "#2563eb" }}
              title={trf("TalkPass Mini-Chat megnyitása ({0})", "Open TalkPass Mini-Chat ({0})", [
                shortcutHint,
              ])}
              aria-label={tr("TalkPass Mini-Chat megnyitása", "Open TalkPass Mini-Chat")}
              onPointerDown={onPointerDownHandle}
              onPointerMove={onPointerMoveHandle}
              onPointerUp={onPointerUpHandle}
              onClick={() => {
                if (!dragStateRef.current.moved) {
                  void openTalkQuickHub("chat");
                }
                dragStateRef.current.moved = false;
              }}
            >
              <MessageCircle size={19} />
              <span className="talk-bubble-online-dot" aria-hidden="true" />
              {totalUnread > 0 && (
                <span className="talk-bubble-head-badge">{totalUnread > 99 ? "99+" : totalUnread}</span>
              )}
            </button>
          ) : (
            heads.map((h) => (
              <button
                key={h.channelId}
                type="button"
                className={`talk-bubble-head-btn${h.unreadCount > 0 ? " has-unread" : ""}`}
                style={{ background: h.avatarColor }}
                title={`${h.isDirect ? h.senderName : `#${h.channelName}`}${
                  h.latestBody ? ` — ${h.latestBody}` : ""
                }`}
                aria-label={h.channelName}
                onPointerDown={onPointerDownHandle}
                onPointerMove={onPointerMoveHandle}
                onPointerUp={onPointerUpHandle}
                onClick={() => handleOpenHead(h.channelId)}
              >
                <span>{h.initials}</span>
                <span className="talk-bubble-online-dot" aria-hidden="true" />
                {h.unreadCount > 0 && (
                  <span className="talk-bubble-head-badge">
                    {h.unreadCount > 99 ? "99+" : h.unreadCount}
                  </span>
                )}
              </button>
            ))
          )}
          <button
            type="button"
            className="talk-bubble-head-btn is-add"
            title={tr("Szobák, emberek és gépek böngészése", "Browse rooms, people & machines")}
            aria-label={tr("Szobák & Emberek", "Rooms & People")}
            onClick={() => void openTalkQuickHub("rooms")}
          >
            <Plus size={15} />
          </button>
        </div>

        <div className="talk-bubble-divider" />

        <div className="talk-bubble-quick-col">
          <button
            type="button"
            className="talk-bubble-tool-btn"
            title={tr("Szobák & Gépek", "Rooms & Machines")}
            aria-label={tr("Szobák & Gépek", "Rooms & Machines")}
            onClick={() => void openTalkQuickHub("rooms")}
          >
            <MessageSquare size={14} />
          </button>
          <button
            type="button"
            className="talk-bubble-tool-btn"
            title={tr("ClipPass Gyors Vágólap", "ClipPass Quick Clipboard")}
            aria-label={tr("ClipPass Gyors Vágólap", "ClipPass Quick Clipboard")}
            onClick={() => void openTalkQuickHub("clippass")}
          >
            <Clipboard size={14} />
          </button>
          <button
            type="button"
            className="talk-bubble-tool-btn rec"
            title={tr("ScreenPass — Képernyőfelvétel / Fotó", "ScreenPass — Screen Recording / Capture")}
            aria-label={tr("ScreenPass — Képernyőfelvétel / Fotó", "ScreenPass — Screen Recording / Capture")}
            onClick={() => void openPassAppInMain("screenpass", "record")}
          >
            <Video size={14} />
          </button>
        </div>

        <div className="talk-bubble-actions-row">
          <button
            type="button"
            className="talk-bubble-mini-icon-btn"
            title={tr("Megnyitás nagy ablakban", "Open in main window")}
            aria-label={tr("Megnyitás nagy ablakban", "Open in main window")}
            onClick={() => void openTalkChannelInMain(heads[0]?.channelId ?? null)}
          >
            <Maximize2 size={11} />
          </button>
          <button
            type="button"
            className="talk-bubble-mini-icon-btn"
            title={trf("Dock elrejtése (visszahívás: {0} vagy Tálca)", "Hide dock (restore: {0} or Tray)", [
              shortcutHint,
            ])}
            aria-label={tr("Dock elrejtése", "Hide dock")}
            onClick={() => void hideTalkBubble()}
          >
            <X size={11} />
          </button>
        </div>
      </div>
    </div>
  );
};
