import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Maximize2, MessageSquare, Send, X } from "lucide-react";
import {
  api,
  clearPendingTalkBubble,
  getDaemonConnection,
  openTalkChannelInMain,
  toggleTalkPopover,
} from "../api/client";
import { useI18n } from "../i18n/I18nContext";
import type { TalkChannelDto, TalkMessageDto } from "../types/api";
import { isEnterSubmit } from "../utils/keyboard";
import { avatarColorForKey, initialsForLabel } from "../utils/talkNotifications";

export const TalkMiniPopover: React.FC = () => {
  const { tr } = useI18n();
  const initialChannel = useMemo(() => {
    const raw = new URLSearchParams(window.location.search).get("channel");
    return raw && raw.trim() ? raw.trim() : null;
  }, []);

  const [channels, setChannels] = useState<TalkChannelDto[]>([]);
  const [selectedChannelId, setSelectedChannelId] = useState<string>(initialChannel || "");
  const [messages, setMessages] = useState<TalkMessageDto[]>([]);
  const [unreadMap, setUnreadMap] = useState<Record<string, number>>({});
  const [draft, setDraft] = useState<string>("");
  const [selfName, setSelfName] = useState<string>("Én");
  const [localNodeId, setLocalNodeId] = useState<string>("");
  const sendingRef = useRef(false);
  const selectedRef = useRef(selectedChannelId);
  selectedRef.current = selectedChannelId;
  const scrollRef = useRef<HTMLDivElement | null>(null);

  const loadChannels = useCallback(async () => {
    try {
      const sum = await api.talkUnreadSummary(0);
      setChannels(sum.channels || []);
      setSelfName(sum.self_display_name || "Én");
      setLocalNodeId(sum.local_node_id || "");
      setSelectedChannelId((cur) => {
        if (cur && sum.channels.some((c) => c.id === cur)) return cur;
        return sum.channels[0]?.id || "";
      });
    } catch {
      // ignore temporary daemon error
    }
  }, []);

  const loadMessages = useCallback(async (chId: string) => {
    if (!chId) {
      setMessages([]);
      return;
    }
    void clearPendingTalkBubble(chId);
    try {
      const list = await api.listTalkMessages(chId);
      setMessages(list || []);
      setUnreadMap((prev) => {
        if (!prev[chId]) return prev;
        const copy = { ...prev };
        delete copy[chId];
        return copy;
      });
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    void loadChannels();
  }, [loadChannels]);

  useEffect(() => {
    if (selectedChannelId) {
      void loadMessages(selectedChannelId);
    }
  }, [selectedChannelId, loadMessages]);

  useEffect(() => {
    const el = scrollRef.current;
    if (el) {
      el.scrollTop = el.scrollHeight;
    }
  }, [messages.length, selectedChannelId]);

  useEffect(() => {
    let closed = false;
    let ws: WebSocket | null = null;
    let timer: number | undefined;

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
              payload?: TalkMessageDto;
            };
            if (parsed.type === "talk_message" && parsed.payload?.id) {
              const m = parsed.payload;
              if (m.channel_id === selectedRef.current) {
                setMessages((prev) => {
                  if (prev.some((x) => x.id === m.id)) return prev;
                  return [...prev, m];
                });
              } else if (parsed.incoming) {
                setUnreadMap((prev) => ({
                  ...prev,
                  [m.channel_id]: (prev[m.channel_id] || 0) + 1,
                }));
              }
            } else if (parsed.type === "talk_channel_updated") {
              void loadChannels();
            }
          } catch {
            // ignore
          }
        };
        ws.onclose = () => {
          if (!closed) {
            timer = window.setTimeout(() => void connectWs(), 2000);
          }
        };
      } catch {
        if (!closed) {
          timer = window.setTimeout(() => void connectWs(), 2500);
        }
      }
    };
    void connectWs();

    let unlistenChannel: (() => void) | undefined;
    if (window.__TAURI_INTERNALS__) {
      import("@tauri-apps/api/event")
        .then(async ({ listen }) => {
          unlistenChannel = await listen<{ channelId?: string }>(
            "talk-popover-channel",
            (ev) => {
              const ch = ev.payload?.channelId;
              if (ch) {
                setSelectedChannelId(ch);
              }
            }
          );
        })
        .catch(() => {});
    }

    return () => {
      closed = true;
      if (timer) window.clearTimeout(timer);
      ws?.close();
      unlistenChannel?.();
    };
  }, [loadChannels]);

  const activeChannel = useMemo(
    () => channels.find((c) => c.id === selectedChannelId) || channels[0] || null,
    [channels, selectedChannelId]
  );

  const handleSend = useCallback(() => {
    const chId = selectedRef.current;
    const text = draft.trim();
    if (!chId || !text || sendingRef.current) return;
    sendingRef.current = true;
    setDraft("");

    const tempId = `opt_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const optimistic: TalkMessageDto = {
      id: tempId,
      channel_id: chId,
      sender: selfName,
      kind: "text",
      body: text,
      translated_body: "",
      lang: "hu",
      attachment_uri: "",
      attachment_name: "",
      sender_device_id: localNodeId,
      delivery_status: "local",
      created_at_ms: Date.now(),
    };
    setMessages((prev) => [...prev, optimistic]);

    void api
      .createTalkMessage(chId, {
        sender: selfName,
        kind: "text",
        body: text,
      })
      .then((saved) => {
        setMessages((prev) => {
          const withoutOpt = prev.filter((x) => x.id !== tempId);
          if (withoutOpt.some((x) => x.id === saved.id)) return withoutOpt;
          return [...withoutOpt, saved];
        });
      })
      .catch(() => {
        setDraft(text);
        setMessages((prev) => prev.filter((x) => x.id !== tempId));
      })
      .finally(() => {
        sendingRef.current = false;
      });
  }, [draft, localNodeId, selfName]);

  return (
    <div className="talk-popover-root">
      <div className="talk-popover-header">
        <div className="talk-popover-title">
          <span
            style={{
              width: 24,
              height: 24,
              borderRadius: "50%",
              background: avatarColorForKey(activeChannel?.id || "talkpass"),
              color: "#fff",
              fontSize: 11,
              fontWeight: 700,
              display: "inline-flex",
              alignItems: "center",
              justifyContent: "center",
              flexShrink: 0,
            }}
          >
            {activeChannel ? initialsForLabel(activeChannel.name) : <MessageSquare size={12} />}
          </span>
          <span className="talk-popover-title-text">
            {activeChannel ? `#${activeChannel.name}` : "TalkPass Mini-Chat"}
          </span>
        </div>

        <div className="talk-popover-header-actions">
          <button
            type="button"
            className="talk-popover-icon-btn"
            title={tr("Megnyitás a főablakban", "Open in main window")}
            aria-label={tr("Megnyitás a főablakban", "Open in main window")}
            onClick={() => void openTalkChannelInMain(selectedChannelId || null)}
          >
            <Maximize2 size={14} />
          </button>
          <button
            type="button"
            className="talk-popover-icon-btn"
            title={tr("Mini-Chat bezárása", "Close Mini-Chat")}
            aria-label={tr("Mini-Chat bezárása", "Close Mini-Chat")}
            onClick={() => void toggleTalkPopover(null)}
          >
            <X size={14} />
          </button>
        </div>
      </div>

      {channels.length > 0 && (
        <div className="talk-popover-rooms-strip">
          {channels.slice(0, 12).map((ch) => {
            const count = unreadMap[ch.id] || 0;
            return (
              <button
                key={ch.id}
                type="button"
                className={`talk-popover-room-pill${ch.id === selectedChannelId ? " active" : ""}`}
                onClick={() => setSelectedChannelId(ch.id)}
              >
                <span>{ch.name}</span>
                {count > 0 && <span className="talk-popover-room-count">{count}</span>}
              </button>
            );
          })}
        </div>
      )}

      <div className="talk-popover-messages" ref={scrollRef}>
        {messages.length === 0 ? (
          <div className="talk-popover-empty">
            {tr(
              "Még nincs üzenet ebben a szobában. Írj egy üzenetet lent!",
              "No messages in this room yet. Send a message below!"
            )}
          </div>
        ) : (
          messages.slice(-60).map((m) => {
            const isMine =
              Boolean(localNodeId && m.sender_device_id === localNodeId) ||
              m.delivery_status === "local";
            const ts = new Date(m.created_at_ms || Date.now()).toLocaleTimeString([], {
              hour: "2-digit",
              minute: "2-digit",
            });
            return (
              <div key={m.id} className={`talk-popover-msg${isMine ? " mine" : ""}`}>
                <div className="talk-popover-msg-meta">
                  <span className="talk-popover-msg-sender">{m.sender}</span>
                  <span>{ts}</span>
                </div>
                <div className="talk-popover-msg-body">
                  {m.translated_body || m.body || (m.attachment_name ? `📎 ${m.attachment_name}` : "")}
                </div>
              </div>
            );
          })
        )}
      </div>

      <div className="talk-popover-composer">
        <textarea
          className="talk-popover-input"
          rows={1}
          value={draft}
          placeholder={tr("Üzenet írása (Enter küldi)…", "Write a message (Enter sends)…")}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (isEnterSubmit(e)) {
              e.preventDefault();
              handleSend();
            }
          }}
        />
        <button
          type="button"
          className="talk-popover-send-btn"
          disabled={!draft.trim() || !selectedChannelId}
          title={tr("Küldés", "Send")}
          aria-label={tr("Küldés", "Send")}
          onClick={handleSend}
        >
          <Send size={15} />
        </button>
      </div>
    </div>
  );
};
