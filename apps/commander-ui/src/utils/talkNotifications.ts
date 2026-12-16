import { useEffect, useState } from "react";
import type {
  TalkChannelDto,
  TalkDirectoryDto,
  TalkMessageDto,
  TalkNotificationPrefsDto,
  TalkNotifyPreview,
  TalkNotifyScope,
} from "../types/api";

export function readStoredOverlayTheme(): "dark" | "light" {
  try {
    return window.localStorage.getItem("fp_theme") === "dark" ? "dark" : "light";
  } catch {
    return "light";
  }
}

export function useSyncedOverlayTheme(): "dark" | "light" {
  const [theme, setTheme] = useState<"dark" | "light">(() => {
    const initial = readStoredOverlayTheme();
    if (typeof document !== "undefined") {
      document.documentElement.setAttribute("data-theme", initial);
    }
    return initial;
  });

  useEffect(() => {
    document.documentElement.setAttribute("data-theme", theme);
  }, [theme]);

  useEffect(() => {
    const apply = (nextRaw?: string | null) => {
      const next: "dark" | "light" = nextRaw === "dark" ? "dark" : "light";
      document.documentElement.setAttribute("data-theme", next);
      setTheme(next);
    };
    const onStorage = (e: StorageEvent) => {
      if (e.key === "fp_theme") {
        apply(e.newValue);
      }
    };
    window.addEventListener("storage", onStorage);

    let unlisten: (() => void) | undefined;
    if (typeof window !== "undefined" && window.__TAURI_INTERNALS__) {
      import("@tauri-apps/api/event")
        .then(async ({ listen }) => {
          unlisten = await listen<{ theme?: string }>("theme-changed", (ev) => {
            if (ev.payload?.theme) {
              apply(ev.payload.theme);
            }
          });
        })
        .catch(() => {});
    }
    return () => {
      window.removeEventListener("storage", onStorage);
      unlisten?.();
    };
  }, []);

  return theme;
}

export const DEFAULT_TALK_NOTIFICATION_PREFS: TalkNotificationPrefsDto = {
  notify_enabled: true,
  bubble_enabled: true,
  notify_scope: "all",
  notify_preview: "sender_and_body",
  notify_sound: true,
  notify_dnd: false,
  android_bg_service: true,
};

export interface TalkNotifyDecisionContext {
  localDeviceId?: string;
  selfIdentityName?: string;
  selfSkillPassId?: string;
  seenMessageIds?: Set<string>;
  mainWindowFocused?: boolean;
  activeApp?: string;
  activeChannelId?: string;
  channelsById?: Map<string, TalkChannelDto>;
}

export interface TalkBubbleHead {
  channelId: string;
  channelName: string;
  senderName: string;
  initials: string;
  avatarColor: string;
  avatarUrl?: string;
  senderVerified?: boolean;
  unreadCount: number;
  latestBody: string;
  latestTimestampMs: number;
  isDirect: boolean;
}

const AVATAR_PALETTE = [
  "#2563eb",
  "#0f766e",
  "#7c3aed",
  "#db2777",
  "#ea580c",
  "#059669",
  "#4f46e5",
  "#0284c7",
];

/**
 * Normalizes partial or untyped TalkPass notification preferences to strict defaults.
 */
export function normalizeTalkNotificationPrefs(
  raw?: Partial<TalkNotificationPrefsDto> | null
): TalkNotificationPrefsDto {
  const scopeRaw = String(raw?.notify_scope || "").trim().toLowerCase();
  const notify_scope: TalkNotifyScope =
    scopeRaw === "direct_mentions" || scopeRaw === "mentions" || scopeRaw === "dm"
      ? "direct_mentions"
      : scopeRaw === "none" || scopeRaw === "off"
        ? "none"
        : "all";

  const previewRaw = String(raw?.notify_preview || "").trim().toLowerCase();
  const notify_preview: TalkNotifyPreview =
    previewRaw === "sender_only" || previewRaw === "sender"
      ? "sender_only"
      : previewRaw === "hidden" || previewRaw === "private" || previewRaw === "zk"
        ? "hidden"
        : "sender_and_body";

  return {
    notify_enabled:
      typeof raw?.notify_enabled === "boolean"
        ? raw.notify_enabled
        : DEFAULT_TALK_NOTIFICATION_PREFS.notify_enabled,
    bubble_enabled:
      typeof raw?.bubble_enabled === "boolean"
        ? raw.bubble_enabled
        : DEFAULT_TALK_NOTIFICATION_PREFS.bubble_enabled,
    notify_scope,
    notify_preview,
    notify_sound:
      typeof raw?.notify_sound === "boolean"
        ? raw.notify_sound
        : DEFAULT_TALK_NOTIFICATION_PREFS.notify_sound,
    notify_dnd:
      typeof raw?.notify_dnd === "boolean"
        ? raw.notify_dnd
        : DEFAULT_TALK_NOTIFICATION_PREFS.notify_dnd,
    android_bg_service:
      typeof raw?.android_bg_service === "boolean"
        ? raw.android_bg_service
        : DEFAULT_TALK_NOTIFICATION_PREFS.android_bg_service,
  };
}

function isDirectOrMention(msg: TalkMessageDto, ctx: TalkNotifyDecisionContext): boolean {
  const ch = ctx.channelsById?.get(msg.channel_id);
  const targetType = String(ch?.target_type || ch?.kind || "").toLowerCase();
  if (
    targetType === "direct" ||
    targetType === "dm_device" ||
    targetType === "dm_user" ||
    targetType === "dm_agent"
  ) {
    return true;
  }
  const bodyLow = String(msg.body || "").toLowerCase();
  if (bodyLow.includes("@all") || bodyLow.includes("@here")) {
    return true;
  }
  const tokens = [ctx.selfIdentityName, ctx.selfSkillPassId]
    .map((s) => String(s || "").trim().toLowerCase())
    .filter((s) => s.length >= 2);
  return tokens.some((tok) => bodyLow.includes(`@${tok}`));
}

/**
 * Decides whether an incoming TalkPass message should trigger an OS notification/bubble.
 */
export function shouldNotifyIncomingTalkMessage(
  msg: TalkMessageDto,
  prefsInput: Partial<TalkNotificationPrefsDto> | null | undefined,
  ctx: TalkNotifyDecisionContext = {}
): boolean {
  const prefs = normalizeTalkNotificationPrefs(prefsInput);
  if (!prefs.notify_enabled || prefs.notify_dnd || prefs.notify_scope === "none") {
    return false;
  }
  if (!msg || !msg.id || !msg.channel_id) {
    return false;
  }
  if (ctx.seenMessageIds?.has(msg.id)) {
    return false;
  }
  const msgDev = String(msg.sender_device_id || "").trim();
  const localDev = String(ctx.localDeviceId || "").trim();
  if (localDev && msgDev && msgDev === localDev) {
    return false;
  }
  const delivery = String(msg.delivery_status || "").trim().toLowerCase();
  if (delivery === "local" && msg.sender_type !== "agent") {
    return false;
  }
  if (
    ctx.mainWindowFocused &&
    ctx.activeApp === "talkpass" &&
    ctx.activeChannelId === msg.channel_id
  ) {
    return false;
  }
  if (prefs.notify_scope === "direct_mentions") {
    return isDirectOrMention(msg, ctx);
  }
  return true;
}

function clampText(text: string, maxLen: number): string {
  const clean = text.replace(/\s+/g, " ").trim();
  if (clean.length <= maxLen) return clean;
  return `${clean.slice(0, maxLen - 1).trimEnd()}…`;
}

/**
 * Formats notification title and body respecting Zero-Knowledge privacy preview rules.
 */
export function formatTalkNotificationContent(
  msg: TalkMessageDto,
  channelName: string,
  preview: TalkNotifyPreview | string,
  tr: (hu: string, en: string) => string
): { title: string; body: string } {
  const sender = String(msg.sender || "TalkPass").trim() || "TalkPass";
  const room = String(channelName || "").trim();
  if (preview === "hidden") {
    return {
      title: "SkillPass TalkPass",
      body: tr("Új titkosított üzenet érkezett", "New encrypted message received"),
    };
  }
  const title = room ? `${sender} · #${room}` : sender;
  if (preview === "sender_only") {
    return {
      title,
      body: tr("Új üzenet a szobában", "New message in room"),
    };
  }
  const rawBody = String(msg.translated_body || msg.body || "").trim();
  const body =
    rawBody.length > 0
      ? clampText(rawBody, 140)
      : msg.attachment_name
        ? clampText(`📎 ${msg.attachment_name}`, 140)
        : tr("Új üzenet", "New message");
  return { title: clampText(title, 80), body };
}

export function avatarColorForKey(key: string): string {
  let h = 0;
  for (let i = 0; i < key.length; i += 1) {
    h = (h * 31 + key.charCodeAt(i)) >>> 0;
  }
  return AVATAR_PALETTE[h % AVATAR_PALETTE.length];
}

export function initialsForLabel(label: string): string {
  const clean = label.replace(/^[#@]+/, "").trim();
  if (!clean) return "TP";
  const parts = clean.split(/[\s._-]+/).filter(Boolean);
  if (parts.length >= 2) {
    return (parts[0][0] + parts[1][0]).toUpperCase();
  }
  return clean.slice(0, 2).toUpperCase();
}

/**
 * Builds ordered floating Messenger-style Chat Head models from unread counts and latest messages.
 */
export function buildBubbleHeads(
  unreadByChannel: Record<string, number>,
  channels: TalkChannelDto[],
  latestByChannel: Record<string, TalkMessageDto | undefined>,
  maxHeads = 4,
  directory?: TalkDirectoryDto | null
): TalkBubbleHead[] {
  const byId = new Map<string, TalkChannelDto>();
  for (const ch of channels) {
    byId.set(ch.id, ch);
  }
  const dirUsers = directory?.users || [];
  const candidateIds = new Set<string>([
    ...Object.keys(unreadByChannel).filter((id) => (unreadByChannel[id] || 0) > 0),
    ...channels.slice(0, maxHeads).map((c) => c.id),
  ]);

  const list: TalkBubbleHead[] = [];
  for (const channelId of candidateIds) {
    const ch = byId.get(channelId);
    const latest = latestByChannel[channelId];
    if (!ch && !latest) continue;
    const channelName = ch?.name || ch?.target_label || channelId;
    const senderName = latest?.sender || channelName;
    const targetType = String(ch?.target_type || ch?.kind || "").toLowerCase();
    const isDirect =
      targetType === "direct" ||
      targetType === "dm_device" ||
      targetType === "dm_user" ||
      targetType === "dm_agent";
    const labelForAvatar = isDirect ? senderName : channelName;

    let avatarUrl = (latest?.sender_avatar_url || "").trim();
    let senderVerified = Boolean(latest?.sender_verified);
    if (!avatarUrl && dirUsers.length > 0) {
      const subLow = (latest?.sender_skillpass_id || "").trim().toLowerCase();
      const mailLow = (latest?.sender_email || "").trim().toLowerCase();
      const nameLow = senderName.trim().toLowerCase();
      const hit = dirUsers.find(
        (u) =>
          (subLow && u.skillpass_id.toLowerCase() === subLow) ||
          (mailLow && u.email.toLowerCase() === mailLow) ||
          (nameLow && u.display_name.toLowerCase() === nameLow)
      );
      if (hit) {
        if (hit.avatar_url) avatarUrl = hit.avatar_url;
        if (hit.verified) senderVerified = true;
      }
    }

    list.push({
      channelId,
      channelName,
      senderName,
      initials: initialsForLabel(labelForAvatar),
      avatarColor: avatarColorForKey(channelId || labelForAvatar),
      avatarUrl: avatarUrl || undefined,
      senderVerified,
      unreadCount: unreadByChannel[channelId] || 0,
      latestBody: clampText(latest?.translated_body || latest?.body || ch?.topic || "", 80),
      latestTimestampMs: latest?.created_at_ms || ch?.updated_at_ms || 0,
      isDirect,
    });
  }

  list.sort((a, b) => {
    const aHas = a.unreadCount > 0 ? 1 : 0;
    const bHas = b.unreadCount > 0 ? 1 : 0;
    if (aHas !== bHas) return bHas - aHas;
    return b.latestTimestampMs - a.latestTimestampMs;
  });
  return list.slice(0, Math.max(1, maxHeads));
}
