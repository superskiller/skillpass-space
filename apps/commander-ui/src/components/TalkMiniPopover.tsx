import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Check,
  Clipboard,
  Copy,
  FileText,
  FolderOpen,
  FolderPlus,
  Laptop,
  Maximize2,
  MessageSquare,
  Paperclip,
  Plus,
  Send,
  Upload,
  Users,
  Video,
  X,
} from "lucide-react";
import {
  api,
  getDaemonConnection,
  markTalkChannelRead,
  openPassAppInMain,
  openTalkChannelInMain,
  saveTalkAttachment,
  toggleTalkPopover,
} from "../api/client";
import { useI18n } from "../i18n/I18nContext";
import type {
  ClipboardItemDto,
  TalkAttachmentDto,
  TalkChannelDto,
  TalkDirectoryDto,
  TalkMessageDto,
} from "../types/api";
import { isEnterSubmit } from "../utils/keyboard";
import {
  avatarColorForKey,
  buildOnlineOrbHeads,
  initialsForLabel,
  useSyncedOverlayTheme,
} from "../utils/talkNotifications";
import { BrowsePassModal, type BrowsePassSelectedItem } from "./BrowsePassModal";
import { SaveActionButton } from "./SaveActionButton";

type PopoverTab = "chat" | "rooms" | "clippass";
type RoomsSubFilter = "rooms" | "machines" | "people";

function readFileAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const res = String(reader.result || "");
      const idx = res.indexOf(",");
      resolve(idx >= 0 ? res.slice(idx + 1) : res);
    };
    reader.onerror = () => reject(reader.error || new Error("File read failed"));
    reader.readAsDataURL(file);
  });
}

function isRasterImageMime(mime: string, name: string): boolean {
  const m = (mime || "").toLowerCase();
  if (m === "image/png" || m === "image/jpeg" || m === "image/webp" || m === "image/gif") {
    return true;
  }
  return /\.(png|jpe?g|webp|gif)$/i.test(name || "");
}

export interface TalkMiniPopoverProps {
  embeddedMobile?: boolean;
  initialChannelId?: string | null;
  initialTab?: PopoverTab;
  onCloseEmbedded?: () => void;
  onOpenMainChannel?: (channelId: string | null) => void;
  onOpenMainApp?: (appId: string, action?: string) => void;
}

export const TalkMiniPopover: React.FC<TalkMiniPopoverProps> = ({
  embeddedMobile = false,
  initialChannelId,
  initialTab,
  onCloseEmbedded,
  onOpenMainChannel,
  onOpenMainApp,
}) => {
  const { tr, trf } = useI18n();
  useSyncedOverlayTheme();

  const initialParams = useMemo(() => {
    if (embeddedMobile) {
      return { ch: initialChannelId || null, tb: initialTab || ("chat" as PopoverTab) };
    }
    const sp = new URLSearchParams(window.location.search);
    const ch = sp.get("channel")?.trim() || null;
    const tbRaw = sp.get("tab")?.trim() || "chat";
    const tb: PopoverTab =
      tbRaw === "rooms" || tbRaw === "clippass" || tbRaw === "chat" ? tbRaw : "chat";
    return { ch, tb };
  }, [embeddedMobile, initialChannelId, initialTab]);

  const [activeTab, setActiveTab] = useState<PopoverTab>(initialParams.tb);
  const [channels, setChannels] = useState<TalkChannelDto[]>([]);
  const [selectedChannelId, setSelectedChannelId] = useState<string>(initialParams.ch || "");
  const [messages, setMessages] = useState<TalkMessageDto[]>([]);
  const [unreadMap, setUnreadMap] = useState<Record<string, number>>({});
  const [draft, setDraft] = useState<string>("");
  const [selfName, setSelfName] = useState<string>("Én");
  const [localNodeId, setLocalNodeId] = useState<string>("");
  const [daemonConn, setDaemonConn] = useState<{ url: string; token: string } | null>(null);
  const [pendingAttachments, setPendingAttachments] = useState<BrowsePassSelectedItem[]>([]);
  const [browseOpen, setBrowseOpen] = useState(false);
  const [dragActive, setDragActive] = useState(false);
  const [statusNote, setStatusNote] = useState<string | null>(null);

  // Rooms & Directory tab state
  const [directory, setDirectory] = useState<TalkDirectoryDto | null>(null);
  const [roomsSub, setRoomsSub] = useState<RoomsSubFilter>("rooms");
  const [roomsSearch, setRoomsSearch] = useState<string>("");
  const [newRoomOpen, setNewRoomOpen] = useState(false);
  const [newRoomName, setNewRoomName] = useState("");
  const [newRoomPrivate, setNewRoomPrivate] = useState(false);

  // ClipPass tab state
  const [clipItems, setClipItems] = useState<ClipboardItemDto[]>([]);
  const [clipSearch, setClipSearch] = useState<string>("");
  const [copiedClipId, setCopiedClipId] = useState<string | null>(null);
  const [attRefreshNonce, setAttRefreshNonce] = useState<number>(0);

  const sendingRef = useRef(false);
  const selectedRef = useRef(selectedChannelId);
  selectedRef.current = selectedChannelId;
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const statusTimerRef = useRef<number | undefined>(undefined);

  const flashNote = useCallback((msg: string) => {
    setStatusNote(msg);
    if (statusTimerRef.current) window.clearTimeout(statusTimerRef.current);
    statusTimerRef.current = window.setTimeout(() => setStatusNote(null), 2600);
  }, []);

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

  const loadDirectory = useCallback(async () => {
    try {
      const dir = await api.getTalkDirectory();
      setDirectory(dir);
    } catch {
      // ignore
    }
  }, []);

  const loadClips = useCallback(async () => {
    try {
      const list = await api.listClipPassItems();
      setClipItems(list || []);
    } catch {
      // ignore
    }
  }, []);

  const loadMessages = useCallback(async (chId: string) => {
    if (!chId) {
      setMessages([]);
      return;
    }
    void markTalkChannelRead(chId);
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
    void getDaemonConnection()
      .then(setDaemonConn)
      .catch(() => {});
    void loadChannels();
    void loadDirectory();
  }, [loadChannels, loadDirectory]);

  const mobileOnlineHeads = useMemo(
    () =>
      embeddedMobile
        ? buildOnlineOrbHeads(directory, unreadMap, channels, {}, 8)
        : [],
    [embeddedMobile, directory, unreadMap, channels]
  );

  useEffect(() => {
    if (activeTab === "rooms") {
      void loadDirectory();
      void loadChannels();
    } else if (activeTab === "clippass") {
      void loadClips();
    }
  }, [activeTab, loadChannels, loadClips, loadDirectory]);

  useEffect(() => {
    if (selectedChannelId) {
      void loadMessages(selectedChannelId);
    }
  }, [selectedChannelId, loadMessages]);

  const lastPopoverMsgId = messages[messages.length - 1]?.id || "";
  useEffect(() => {
    const el = scrollRef.current;
    if (!el || activeTab !== "chat") return;
    const raf = window.requestAnimationFrame(() => {
      el.scrollTop = el.scrollHeight;
    });
    return () => window.cancelAnimationFrame(raf);
  }, [messages.length, lastPopoverMsgId, selectedChannelId, activeTab]);

  useEffect(() => {
    let closed = false;
    let ws: WebSocket | null = null;
    let timer: number | undefined;

    const connectWs = async () => {
      try {
        const conn = await getDaemonConnection();
        if (closed) return;
        setDaemonConn(conn);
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
            } else if (parsed.type === "talk_attachment_ready") {
              setAttRefreshNonce((n) => n + 1);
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
    let unlistenTab: (() => void) | undefined;
    if (window.__TAURI_INTERNALS__) {
      import("@tauri-apps/api/event")
        .then(async ({ listen }) => {
          unlistenChannel = await listen<{ channelId?: string }>(
            "talk-popover-channel",
            (ev) => {
              const ch = ev.payload?.channelId;
              if (ch) {
                setSelectedChannelId(ch);
                setActiveTab("chat");
              }
            }
          );
          unlistenTab = await listen<{ tab?: string }>("talk-popover-tab", (ev) => {
            const tb = ev.payload?.tab;
            if (tb === "chat" || tb === "rooms" || tb === "clippass") {
              setActiveTab(tb);
            }
          });
        })
        .catch(() => {});
    }

    return () => {
      closed = true;
      if (timer) window.clearTimeout(timer);
      ws?.close();
      unlistenChannel?.();
      unlistenTab?.();
    };
  }, [loadChannels]);

  const activeChannel = useMemo(
    () => channels.find((c) => c.id === selectedChannelId) || channels[0] || null,
    [channels, selectedChannelId]
  );

  const enqueueUploadedFiles = useCallback(async (fileList: FileList | File[]) => {
    const arr = Array.from(fileList);
    if (arr.length === 0) return;
    const queued: BrowsePassSelectedItem[] = [];
    for (const file of arr.slice(0, 12)) {
      if (file.size > 32 * 1024 * 1024) {
        flashNote(
          trf("{0} túl nagy (>32 MB); használd a BrowsePass linket.", "{0} exceeds 32 MB; use BrowsePass.", [
            file.name,
          ])
        );
        continue;
      }
      const b64 = await readFileAsBase64(file);
      queued.push({
        uri: `upload://${Date.now()}_${file.name}`,
        name: file.name,
        isDir: false,
        sizeBytes: file.size,
        uploadedFile: {
          name: file.name,
          mime: file.type || "application/octet-stream",
          data_base64: b64,
        },
      });
    }
    if (queued.length > 0) {
      setPendingAttachments((prev) => [...prev, ...queued].slice(0, 12));
      setActiveTab("chat");
    }
  }, [flashNote, trf]);

  const handleSend = useCallback(async () => {
    const chId = selectedRef.current;
    const text = draft.trim();
    const queuedItems = [...pendingAttachments];
    if (!chId || (!text && queuedItems.length === 0) || sendingRef.current) return;

    sendingRef.current = true;
    setDraft("");
    setPendingAttachments([]);

    const summaryNames = queuedItems.map((q) => q.name).join(", ");
    const tempId = `opt_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const optimistic: TalkMessageDto = {
      id: tempId,
      channel_id: chId,
      sender: selfName,
      kind: queuedItems.length > 0 ? "file" : "text",
      body: text || summaryNames,
      translated_body: "",
      lang: "hu",
      attachment_uri: queuedItems[0]?.uri || "",
      attachment_name: summaryNames,
      attachments: queuedItems.map((q) => ({
        id: q.uri,
        name: q.name,
        size_bytes: q.sizeBytes,
        mime: q.uploadedFile?.mime || "application/octet-stream",
        sha256: "",
        is_dir: q.isDir,
        file_count: 1,
        kind: q.isDir ? "p2p_package" : "inline_file",
        source_uri: q.uploadedFile ? "" : q.uri,
        download_url: "",
      })),
      sender_device_id: localNodeId,
      delivery_status: "local",
      created_at_ms: Date.now(),
    };
    setMessages((prev) => [...prev, optimistic]);

    try {
      let stagedAttachments: TalkAttachmentDto[] = [];
      if (queuedItems.length > 0) {
        const localUris = queuedItems.filter((q) => !q.uploadedFile).map((q) => q.uri);
        const uploadedFiles = queuedItems
          .filter((q) => Boolean(q.uploadedFile))
          .map((q) => q.uploadedFile!);
        stagedAttachments = await api.uploadTalkAttachments(chId, {
          uris: localUris,
          uploaded_files: uploadedFiles,
        });
      }
      const saved = await api.createTalkMessage(chId, {
        sender: selfName,
        kind: stagedAttachments.length > 0 ? "file" : "text",
        body: text || summaryNames,
        attachments: stagedAttachments.length > 0 ? stagedAttachments : undefined,
        attachment_uri: stagedAttachments[0]?.source_uri || stagedAttachments[0]?.download_url || "",
        attachment_name: stagedAttachments[0]?.name || "",
      });
      setMessages((prev) => {
        const withoutOpt = prev.filter((x) => x.id !== tempId);
        if (withoutOpt.some((x) => x.id === saved.id)) return withoutOpt;
        return [...withoutOpt, saved];
      });
    } catch (err) {
      setDraft(text);
      setPendingAttachments(queuedItems);
      setMessages((prev) => prev.filter((x) => x.id !== tempId));
      flashNote(err instanceof Error ? err.message : tr("Küldési hiba", "Send error"));
    } finally {
      sendingRef.current = false;
    }
  }, [draft, flashNote, localNodeId, pendingAttachments, selfName, tr]);

  const buildAttHref = useCallback(
    (att: TalkAttachmentDto, forceDownload = false): string => {
      if (!daemonConn || !att.download_url) return "#";
      const sep = att.download_url.includes("?") ? "&" : "?";
      const dl = forceDownload ? "&download=1" : "";
      const v = attRefreshNonce > 0 ? `&v=${attRefreshNonce}` : "";
      return `${daemonConn.url}${att.download_url}${sep}token=${encodeURIComponent(
        daemonConn.token
      )}${dl}${v}`;
    },
    [attRefreshNonce, daemonConn]
  );

  const filteredRooms = useMemo(() => {
    const q = roomsSearch.trim().toLowerCase();
    if (!q) return channels;
    return channels.filter(
      (c) =>
        (c.name || "").toLowerCase().includes(q) ||
        (c.topic || "").toLowerCase().includes(q) ||
        (c.target_label || "").toLowerCase().includes(q)
    );
  }, [channels, roomsSearch]);

  const filteredMachines = useMemo(() => {
    const q = roomsSearch.trim().toLowerCase();
    const list = directory?.machines || [];
    if (!q) return list;
    return list.filter(
      (m) =>
        m.name.toLowerCase().includes(q) ||
        m.os.toLowerCase().includes(q) ||
        m.logged_in_user_name.toLowerCase().includes(q)
    );
  }, [directory?.machines, roomsSearch]);

  const filteredUsers = useMemo(() => {
    const q = roomsSearch.trim().toLowerCase();
    const list = directory?.users || [];
    if (!q) return list;
    return list.filter(
      (u) =>
        u.display_name.toLowerCase().includes(q) ||
        u.email.toLowerCase().includes(q) ||
        u.skillpass_id.toLowerCase().includes(q)
    );
  }, [directory?.users, roomsSearch]);

  const filteredClips = useMemo(() => {
    const q = clipSearch.trim().toLowerCase();
    if (!q) return clipItems.slice(0, 40);
    return clipItems
      .filter(
        (c) =>
          (c.title || "").toLowerCase().includes(q) ||
          (c.content || "").toLowerCase().includes(q)
      )
      .slice(0, 40);
  }, [clipItems, clipSearch]);

  return (
    <div
      className={`talk-popover-root${dragActive ? " drag-active" : ""}${embeddedMobile ? " is-embedded-mobile" : ""}`}
      onDragOver={(e) => {
        if (activeTab !== "chat") return;
        e.preventDefault();
        setDragActive(true);
      }}
      onDragLeave={() => setDragActive(false)}
      onDrop={(e) => {
        if (activeTab !== "chat") return;
        e.preventDefault();
        setDragActive(false);
        if (e.dataTransfer?.files?.length) {
          void enqueueUploadedFiles(e.dataTransfer.files);
        }
      }}
    >
      <div className="talk-popover-header">
        <div className="talk-popover-title">
          <span
            style={{
              width: 28,
              height: 28,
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
            {activeChannel ? initialsForLabel(activeChannel.name) : <MessageSquare size={13} />}
          </span>
          <div className="talk-popover-title-meta">
            <span className="talk-popover-title-text">
              {activeChannel ? `#${activeChannel.name}` : "TalkPass Space Hub"}
            </span>
            <span className="talk-popover-subtitle">
              {statusNote ||
                activeChannel?.topic ||
                tr("Titkosított P2P gyorskommunikáció", "Encrypted P2P quick chat")}
            </span>
          </div>
        </div>

        <div className="talk-popover-header-actions">
          <button
            type="button"
            className="talk-popover-icon-btn"
            title={tr("ScreenPass — Képernyőfelvétel / Fotó", "ScreenPass — Screen Recording / Capture")}
            aria-label={tr("ScreenPass — Képernyőfelvétel / Fotó", "ScreenPass — Screen Recording / Capture")}
            onClick={() => {
              if (embeddedMobile && onOpenMainApp) {
                onCloseEmbedded?.();
                onOpenMainApp("screenpass", "record");
              } else {
                void openPassAppInMain("screenpass", "record");
              }
            }}
          >
            <Video size={14} color="#ef4444" />
          </button>
          <button
            type="button"
            className="talk-popover-icon-btn"
            title={tr("Megnyitás a főablakban", "Open in main window")}
            aria-label={tr("Megnyitás a főablakban", "Open in main window")}
            onClick={() => {
              if (embeddedMobile && onOpenMainChannel) {
                onCloseEmbedded?.();
                onOpenMainChannel(selectedChannelId || null);
              } else {
                void openTalkChannelInMain(selectedChannelId || null);
              }
            }}
          >
            <Maximize2 size={14} />
          </button>
          <button
            type="button"
            className="talk-popover-icon-btn"
            title={tr("Mini-Chat bezárása", "Close Mini-Chat")}
            aria-label={tr("Mini-Chat bezárása", "Close Mini-Chat")}
            onClick={() => {
              if (embeddedMobile && onCloseEmbedded) {
                onCloseEmbedded();
              } else {
                void toggleTalkPopover(null);
              }
            }}
          >
            <X size={14} />
          </button>
        </div>
      </div>

      <div className="talk-popover-nav-tabs" role="tablist">
        <button
          type="button"
          className={`talk-popover-nav-tab${activeTab === "chat" ? " active" : ""}`}
          onClick={() => setActiveTab("chat")}
        >
          <MessageSquare size={13} />
          <span>{tr("Chat", "Chat")}</span>
        </button>
        <button
          type="button"
          className={`talk-popover-nav-tab${activeTab === "rooms" ? " active" : ""}`}
          onClick={() => setActiveTab("rooms")}
        >
          <Users size={13} />
          <span>{tr("Szobák & Gépek", "Rooms & Devices")}</span>
        </button>
        <button
          type="button"
          className={`talk-popover-nav-tab${activeTab === "clippass" ? " active" : ""}`}
          onClick={() => setActiveTab("clippass")}
        >
          <Clipboard size={13} />
          <span>{tr("ClipPass", "ClipPass")}</span>
        </button>
      </div>

      {activeTab === "chat" && (
        <>
          {embeddedMobile && mobileOnlineHeads.length > 0 && (
            <div
              className="sp-mobile-online-strip"
              aria-label={tr("Online felhasználók és gépek", "Online users & devices")}
            >
              {mobileOnlineHeads.map((h) => (
                <button
                  key={h.id}
                  type="button"
                  className="sp-mobile-online-head"
                  title={h.subtitle ? `${h.name} · ${h.subtitle}` : h.name}
                  onClick={async () => {
                    if (h.channelId) {
                      setSelectedChannelId(h.channelId);
                      return;
                    }
                    if (h.kind === "dm_user" || h.kind === "dm_device") {
                      const ch = await api.openDirectTalk({
                        target_type: h.kind,
                        target_id: h.targetId,
                        target_label: h.name,
                      });
                      await loadChannels();
                      setSelectedChannelId(ch.id);
                    }
                  }}
                >
                  <span className="sp-mobile-online-ring">
                    <span
                      className="sp-mobile-online-core"
                      style={
                        !h.avatarUrl
                          ? { background: h.avatarColor }
                          : undefined
                      }
                    >
                      {h.avatarUrl ? (
                        <img src={h.avatarUrl} alt={h.name} className="sp-orb-stack-photo" />
                      ) : (
                        <span>{h.initials}</span>
                      )}
                    </span>
                    <span className="sp-mobile-online-dot" />
                  </span>
                  <span className="sp-mobile-online-name">{h.name}</span>
                </button>
              ))}
            </div>
          )}

          {channels.length > 0 && (
            <div className="talk-popover-rooms-strip">
              {channels.slice(0, 12).map((ch) => {
                const count = unreadMap[ch.id] || 0;
                const isAct = ch.id === selectedChannelId;
                return (
                  <button
                    key={ch.id}
                    type="button"
                    className={`talk-popover-head-pill${isAct ? " active" : ""}`}
                    onClick={() => setSelectedChannelId(ch.id)}
                    title={ch.name}
                  >
                    <span
                      className="talk-popover-head-circle"
                      style={{ background: avatarColorForKey(ch.id || ch.name) }}
                    >
                      {initialsForLabel(ch.name)}
                      {count > 0 && (
                        <span className="talk-popover-room-count">{count > 99 ? "99+" : count}</span>
                      )}
                    </span>
                    <span className="talk-popover-head-label">{ch.name}</span>
                  </button>
                );
              })}
              <button
                type="button"
                className="talk-popover-head-pill"
                title={tr("Új szoba létrehozása", "Create new room")}
                onClick={() => {
                  setActiveTab("rooms");
                  setNewRoomOpen(true);
                }}
              >
                <span className="talk-popover-head-circle is-add">
                  <Plus size={14} />
                </span>
                <span className="talk-popover-head-label">{tr("Új", "New")}</span>
              </button>
            </div>
          )}

          <div className="talk-popover-messages" ref={scrollRef}>
            {messages.length === 0 ? (
              <div className="talk-popover-empty">
                {tr(
                  "Még nincs üzenet ebben a szobában. Írj vagy húzz ide fájlokat lent!",
                  "No messages here yet. Write or drag & drop files below!"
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
                const atts = m.attachments || [];
                return (
                  <div key={m.id} className={`talk-popover-msg-row${isMine ? " mine" : ""}`}>
                    {!isMine && (
                      m.sender_avatar_url ? (
                        <img
                          src={m.sender_avatar_url}
                          alt={m.sender}
                          className="talk-popover-msg-avatar"
                          style={{ objectFit: "cover" }}
                        />
                      ) : (
                        <span
                          className="talk-popover-msg-avatar"
                          style={{ background: avatarColorForKey(m.sender || m.id) }}
                        >
                          {initialsForLabel(m.sender || "TP")}
                        </span>
                      )
                    )}
                    <div className="talk-popover-msg">
                      <div className="talk-popover-msg-meta">
                        <span className="talk-popover-msg-sender">{m.sender}</span>
                        <span>{ts}</span>
                      </div>
                      {(m.translated_body || m.body) && (
                        <div className="talk-popover-msg-body">
                          {m.translated_body || m.body}
                        </div>
                      )}
                      {atts.length > 0 ? (
                        <div className="talk-popover-att-list">
                          {atts.map((att) => {
                            const href = buildAttHref(att, false);
                            const dlHref = buildAttHref(att, true);
                            const previewSrc =
                              href !== "#"
                                ? href
                                : att.inline_preview_b64
                                  ? `data:${att.mime || "image/png"};base64,${att.inline_preview_b64}`
                                  : "";
                            const isImg = isRasterImageMime(att.mime, att.name) && Boolean(previewSrc);
                            return (
                              <div key={att.id}>
                                {isImg ? (
                                  <img
                                    src={previewSrc}
                                    alt={att.name}
                                    className="talk-popover-att-img"
                                    onError={(ev) => {
                                      if (att.inline_preview_b64) {
                                        (ev.currentTarget as HTMLImageElement).src = `data:${att.mime || "image/png"};base64,${att.inline_preview_b64}`;
                                      }
                                    }}
                                  />
                                ) : (
                                  <span className="talk-popover-att-file">
                                    <FileText size={13} />
                                    <span>{att.name}</span>
                                  </span>
                                )}
                                <div className="talk-popover-att-actions">
                                  {dlHref !== "#" && (
                                    <SaveActionButton
                                      fileName={att.name}
                                      size="xs"
                                      defaultSubdir="SkillPass-TalkPass"
                                      onSaveToDir={async (destDir, chosenName, overwrite) => {
                                        const res = await saveTalkAttachment(
                                          att.id,
                                          destDir,
                                          chosenName,
                                          overwrite
                                        );
                                        flashNote(
                                          trf("Mentve ide: {0}", "Saved to {0}", [res.saved_path])
                                        );
                                        return {
                                          savedPath: res.saved_path,
                                          localUri: res.local_uri,
                                          parentUri: res.parent_uri,
                                        };
                                      }}
                                    />
                                  )}
                                  <button
                                    type="button"
                                    className="talk-popover-att-btn"
                                    onClick={() => void openPassAppInMain("filepass", null)}
                                  >
                                    <FolderOpen size={11} />
                                    <span>{"FilePass"}</span>
                                  </button>
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      ) : (
                        m.attachment_name && (
                          <div className="talk-popover-att-list">
                            <span className="talk-popover-att-file">
                              <FileText size={13} />
                              <span>{m.attachment_name}</span>
                            </span>
                          </div>
                        )
                      )}
                    </div>
                  </div>
                );
              })
            )}
          </div>

          {pendingAttachments.length > 0 && (
            <div className="talk-popover-pending-bar">
              {pendingAttachments.map((item) => (
                <span key={item.uri} className="talk-popover-pending-chip">
                  <span>{item.name}</span>
                  <button
                    type="button"
                    aria-label={tr("Eltávolítás", "Remove")}
                    onClick={() =>
                      setPendingAttachments((prev) => prev.filter((x) => x.uri !== item.uri))
                    }
                  >
                    <X size={11} />
                  </button>
                </span>
              ))}
            </div>
          )}

          <div className="talk-popover-composer-wrap">
            <div className="talk-popover-composer-tools">
              <button
                type="button"
                className="talk-popover-tool-chip"
                onClick={() => setBrowseOpen(true)}
                title={tr("Fájl vagy mappa csatolása (BrowsePass)", "Attach file or folder (BrowsePass)")}
              >
                <Paperclip size={12} />
                <span>{tr("BrowsePass", "BrowsePass")}</span>
              </button>
              <button
                type="button"
                className="talk-popover-tool-chip"
                onClick={() => fileInputRef.current?.click()}
                title={tr("Fájl tallózása eszközről", "Upload files from device")}
              >
                <Upload size={12} />
                <span>{tr("Fájl", "File")}</span>
              </button>
              <button
                type="button"
                className="talk-popover-tool-chip"
                onClick={() => setActiveTab("clippass")}
                title={tr("Szöveg / kód beillesztése ClipPass-ből", "Insert from ClipPass")}
              >
                <Clipboard size={12} />
                <span>{tr("ClipPass", "ClipPass")}</span>
              </button>
              <button
                type="button"
                className="talk-popover-tool-chip"
                onClick={() => void openPassAppInMain("screenpass", "record")}
                title={tr("Képernyőfelvétel vagy fotó indítása (ScreenPass)", "Start ScreenPass recording or capture")}
              >
                <Video size={12} color="#ef4444" />
                <span>{tr("Felvétel", "Record")}</span>
              </button>
            </div>

            <div className="talk-popover-composer">
              <textarea
                className="talk-popover-input"
                rows={1}
                value={draft}
                placeholder={tr("Üzenet írása (Enter küldi)…", "Write a message (Enter sends)…")}
                onPaste={(e) => {
                  const files = e.clipboardData?.files;
                  if (files && files.length > 0) {
                    e.preventDefault();
                    void enqueueUploadedFiles(files);
                  }
                }}
                onChange={(e) => setDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (isEnterSubmit(e)) {
                    e.preventDefault();
                    void handleSend();
                  }
                }}
              />
              <button
                type="button"
                className="talk-popover-send-btn"
                disabled={(!draft.trim() && pendingAttachments.length === 0) || !selectedChannelId}
                title={tr("Küldés", "Send")}
                aria-label={tr("Küldés", "Send")}
                onClick={() => void handleSend()}
              >
                <Send size={15} />
              </button>
            </div>
          </div>

          <input
            ref={fileInputRef}
            type="file"
            multiple
            style={{ display: "none" }}
            onChange={(e) => {
              if (e.target.files?.length) {
                void enqueueUploadedFiles(e.target.files);
              }
              e.target.value = "";
            }}
          />
        </>
      )}

      {activeTab === "rooms" && (
        <div className="talk-popover-subpanel">
          <div className="talk-popover-subpanel-top">
            <div className="talk-popover-search-row">
              <input
                type="text"
                className="talk-popover-search-input"
                value={roomsSearch}
                onChange={(e) => setRoomsSearch(e.target.value)}
                placeholder={tr("Szobák, gépek vagy kollégák keresése…", "Search rooms, machines, people…")}
              />
              <button
                type="button"
                className="talk-popover-icon-btn"
                title={tr("Új szoba", "New Room")}
                onClick={() => setNewRoomOpen((v) => !v)}
              >
                <FolderPlus size={14} />
              </button>
            </div>

            {newRoomOpen && (
              <div style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
                <input
                  type="text"
                  className="talk-popover-search-input"
                  value={newRoomName}
                  onChange={(e) => setNewRoomName(e.target.value)}
                  placeholder={tr("Szoba neve…", "Room name…")}
                />
                <label style={{ fontSize: 11.5, display: "inline-flex", alignItems: "center", gap: 4 }}>
                  <input
                    type="checkbox"
                    checked={newRoomPrivate}
                    onChange={(e) => setNewRoomPrivate(e.target.checked)}
                  />
                  {tr("Zárt", "Private")}
                </label>
                <button
                  type="button"
                  className="talk-popover-room-pill active"
                  onClick={async () => {
                    const nm = newRoomName.trim();
                    if (!nm) return;
                    const created = await api.createTalkChannel({
                      name: nm,
                      visibility: newRoomPrivate ? "private" : "public",
                    });
                    setNewRoomName("");
                    setNewRoomOpen(false);
                    await loadChannels();
                    setSelectedChannelId(created.id);
                    setActiveTab("chat");
                  }}
                >
                  {tr("Létrehoz", "Create")}
                </button>
              </div>
            )}

            <div style={{ display: "flex", gap: 5 }}>
              <button
                type="button"
                className={`talk-popover-room-pill${roomsSub === "rooms" ? " active" : ""}`}
                onClick={() => setRoomsSub("rooms")}
              >
                {trf("Szobák ({0})", "Rooms ({0})", [filteredRooms.length])}
              </button>
              <button
                type="button"
                className={`talk-popover-room-pill${roomsSub === "machines" ? " active" : ""}`}
                onClick={() => setRoomsSub("machines")}
              >
                {trf("Gépek ({0})", "Machines ({0})", [filteredMachines.length])}
              </button>
              <button
                type="button"
                className={`talk-popover-room-pill${roomsSub === "people" ? " active" : ""}`}
                onClick={() => setRoomsSub("people")}
              >
                {trf("Emberek ({0})", "People ({0})", [filteredUsers.length])}
              </button>
            </div>
          </div>

          <div className="talk-popover-sublist">
            {roomsSub === "rooms" &&
              filteredRooms.map((c) => (
                <button
                  key={c.id}
                  type="button"
                  className="talk-popover-list-card"
                  onClick={() => {
                    setSelectedChannelId(c.id);
                    setActiveTab("chat");
                  }}
                >
                  <div className="talk-popover-list-meta">
                    <span className="talk-popover-list-title">#{c.name}</span>
                    <span className="talk-popover-list-sub">
                      {c.topic || (c.visibility === "private" ? tr("Zárt szoba", "Private room") : tr("Nyílt szoba", "Open room"))}
                    </span>
                  </div>
                  {(unreadMap[c.id] || 0) > 0 && (
                    <span className="talk-popover-room-count">{unreadMap[c.id]}</span>
                  )}
                </button>
              ))}

            {roomsSub === "machines" &&
              filteredMachines.map((m) => (
                <button
                  key={m.id}
                  type="button"
                  className="talk-popover-list-card"
                  onClick={async () => {
                    const ch = await api.openDirectTalk({
                      target_type: "dm_device",
                      target_id: m.node_id || m.id,
                      target_label: m.name,
                    });
                    await loadChannels();
                    setSelectedChannelId(ch.id);
                    setActiveTab("chat");
                  }}
                >
                  <Laptop size={15} />
                  <div className="talk-popover-list-meta">
                    <span className="talk-popover-list-title">{m.name}</span>
                    <span className="talk-popover-list-sub">
                      {m.os} · {m.online ? tr("Online", "Online") : tr("Offline", "Offline")}
                    </span>
                  </div>
                </button>
              ))}

            {roomsSub === "people" &&
              filteredUsers.map((u) => (
                <button
                  key={u.id}
                  type="button"
                  className="talk-popover-list-card"
                  onClick={async () => {
                    const ch = await api.openDirectTalk({
                      target_type: "dm_user",
                      target_id: u.skillpass_id || u.email || u.id,
                      target_label: u.display_name,
                    });
                    await loadChannels();
                    setSelectedChannelId(ch.id);
                    setActiveTab("chat");
                  }}
                >
                  <div className="talk-popover-list-meta">
                    <span className="talk-popover-list-title">{u.display_name}</span>
                    <span className="talk-popover-list-sub">{u.email || u.skillpass_id}</span>
                  </div>
                </button>
              ))}
          </div>
        </div>
      )}

      {activeTab === "clippass" && (
        <div className="talk-popover-subpanel">
          <div className="talk-popover-subpanel-top">
            <div className="talk-popover-search-row">
              <input
                type="text"
                className="talk-popover-search-input"
                value={clipSearch}
                onChange={(e) => setClipSearch(e.target.value)}
                placeholder={tr("ClipPass előzmények keresése…", "Search ClipPass history…")}
              />
              <button
                type="button"
                className="talk-popover-room-pill active"
                onClick={async () => {
                  await api.captureOsClipboard();
                  await loadClips();
                  flashNote(tr("Vágólap elmentve", "Clipboard captured"));
                }}
              >
                {tr("+ Vágólap", "+ Capture")}
              </button>
            </div>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <span style={{ fontSize: 11, color: "var(--tb-muted)" }}>
                {tr("Kattints a Chatbe küldéshez vagy másoláshoz", "Insert into Chat or copy to OS clipboard")}
              </span>
              <button
                type="button"
                className="talk-popover-tool-chip"
                onClick={() => void openPassAppInMain("clippass")}
              >
                {tr("Teljes ClipPass", "Open ClipPass")}
              </button>
            </div>
          </div>

          <div className="talk-popover-sublist">
            {filteredClips.length === 0 ? (
              <div className="talk-popover-empty">
                {tr("Még nincs mentett ClipPass elem.", "No saved ClipPass items yet.")}
              </div>
            ) : (
              filteredClips.map((c) => (
                <div key={c.id} className="talk-popover-list-card" style={{ cursor: "default" }}>
                  <div className="talk-popover-list-meta">
                    <span className="talk-popover-list-title">{c.title || c.kind}</span>
                    <span className="talk-popover-list-sub">
                      {(c.content || "").replace(/\s+/g, " ").slice(0, 100)}
                    </span>
                  </div>
                  <div style={{ display: "flex", gap: 4, flexShrink: 0 }}>
                    <button
                      type="button"
                      className="talk-popover-icon-btn"
                      title={tr("Másolás vágólapra", "Copy to clipboard")}
                      onClick={async () => {
                        await api.copyToOsClipboard(c.id);
                        setCopiedClipId(c.id);
                        window.setTimeout(() => setCopiedClipId(null), 1400);
                      }}
                    >
                      {copiedClipId === c.id ? <Check size={13} /> : <Copy size={13} />}
                    </button>
                    <button
                      type="button"
                      className="talk-popover-icon-btn"
                      title={tr("Beillesztés chat üzenetbe", "Insert into chat")}
                      onClick={() => {
                        setDraft((prev) => (prev ? `${prev}\n${c.content}` : c.content));
                        setActiveTab("chat");
                      }}
                    >
                      <Send size={13} />
                    </button>
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      )}

      {browseOpen && (
        <BrowsePassModal
          title={tr("TalkPass — Fájl & Mappa csatolása", "TalkPass — Attach Files & Folders")}
          initialUri={activeChannel?.linked_folder_uri || "local:///"}
          mode="both"
          multiple
          allowRemotePeers
          transferTarget="talkpass"
          onSelect={() => {}}
          onSelectDetailed={(items) => {
            setPendingAttachments((prev) => [...prev, ...items].slice(0, 12));
            setBrowseOpen(false);
          }}
          onClose={() => setBrowseOpen(false)}
        />
      )}
    </div>
  );
};
