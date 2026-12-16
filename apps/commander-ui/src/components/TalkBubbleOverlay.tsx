import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  api,
  clearPendingTalkBubble,
  getDaemonConnection,
  getGlobalShortcuts,
  getPendingTalkBubbles,
  hideTalkBubble,
  moveTalkBubbleBy,
  openTalkQuickHub,
  snapTalkBubbleToEdge,
  toggleTalkPopover,
} from "../api/client";
import { useI18n } from "../i18n/I18nContext";
import type { TalkChannelDto, TalkDirectoryDto, TalkMessageDto } from "../types/api";
import { buildBubbleHeads, useSyncedOverlayTheme } from "../utils/talkNotifications";
import { SkillPassOrb } from "./SkillPassOrb";

export const TalkBubbleOverlay: React.FC = () => {
  const { trf } = useI18n();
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
    () => buildBubbleHeads(unreadMap, channels, latestByChannel, 4, directory),
    [unreadMap, channels, latestByChannel, directory]
  );

  const primaryUnread = useMemo(
    () => heads.find((h) => h.unreadCount > 0) || null,
    [heads]
  );

  const totalUnread = useMemo(
    () => Object.values(unreadMap).reduce((sum, n) => sum + (n || 0), 0),
    [unreadMap]
  );

  const onPointerDownOrb = (e: React.PointerEvent<HTMLElement>) => {
    dragStateRef.current = {
      active: true,
      lastX: e.screenX,
      lastY: e.screenY,
      moved: false,
    };
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const onPointerMoveOrb = (e: React.PointerEvent<HTMLElement>) => {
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

  const onPointerUpOrb = (e: React.PointerEvent<HTMLElement>) => {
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

  const handleOpenOrb = () => {
    if (dragStateRef.current.moved) {
      dragStateRef.current.moved = false;
      return;
    }
    if (primaryUnread) {
      const cid = primaryUnread.channelId;
      void clearPendingTalkBubble(cid);
      setUnreadMap((prev) => {
        if (!prev[cid]) return prev;
        const copy = { ...prev };
        delete copy[cid];
        return copy;
      });
      void toggleTalkPopover(cid);
    } else {
      void openTalkQuickHub("chat");
    }
  };

  const tooltipText = primaryUnread
    ? `${primaryUnread.isDirect ? primaryUnread.senderName : `#${primaryUnread.channelName}`}${
        primaryUnread.latestBody ? ` — ${primaryUnread.latestBody}` : ""
      }`
    : trf("TalkPass Mini-Chat & Quick Hub ({0})", "TalkPass Mini-Chat & Quick Hub ({0})", [
        shortcutHint,
      ]);

  return (
    <div className="talk-bubble-root">
      <SkillPassOrb
        mode={primaryUnread ? "unread" : "idle"}
        senderName={primaryUnread?.senderName}
        senderInitials={primaryUnread?.initials}
        senderAvatarUrl={primaryUnread?.avatarUrl}
        senderVerified={primaryUnread?.senderVerified ?? Boolean(directory?.self_identity?.verified)}
        senderColor={primaryUnread?.avatarColor}
        unreadCount={totalUnread}
        online={directory?.sync_status?.p2p_active ?? true}
        tooltip={tooltipText}
        closeTooltip={trf(
          "Buborék elrejtése (visszahívás: {0} vagy Tálca)",
          "Hide bubble (restore: {0} or Tray)",
          [shortcutHint]
        )}
        onOpen={handleOpenOrb}
        onClose={() => void hideTalkBubble()}
        onPointerDown={onPointerDownOrb}
        onPointerMove={onPointerMoveOrb}
        onPointerUp={onPointerUpOrb}
      />
    </div>
  );
};
