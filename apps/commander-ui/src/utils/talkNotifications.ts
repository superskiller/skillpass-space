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

export interface OnlineOrbHead {
  id: string;
  kind: "dm_user" | "dm_device" | "channel";
  targetId: string;
  channelId?: string;
  name: string;
  initials: string;
  avatarUrl?: string;
  avatarColor: string;
  verified: boolean;
  online: boolean;
  unreadCount: number;
  subtitle?: string;
}

/**
 * Builds ordered online user/device/unread-channel heads to fan out above the SkillPass Orb.
 */
export function buildOnlineOrbHeads(
  directory: TalkDirectoryDto | null | undefined,
  unreadByChannel: Record<string, number>,
  channels: TalkChannelDto[],
  latestByChannel: Record<string, TalkMessageDto | undefined>,
  maxHeads = 5
): OnlineOrbHead[] {
  const result: OnlineOrbHead[] = [];
  const seenChannelIds = new Set<string>();
  const seenUserKeys = new Set<string>();

  const users = directory?.users || [];
  const machines = directory?.machines || [];

  const findChannelForUser = (
    skillpassId: string,
    email: string,
    id: string
  ): TalkChannelDto | undefined => {
    const keys = [skillpassId, email, id]
      .map((s) => String(s || "").trim().toLowerCase())
      .filter(Boolean);
    if (keys.length === 0) return undefined;
    return channels.find((ch) => {
      const tt = String(ch.target_type || "").toLowerCase();
      if (tt !== "dm_user" && tt !== "direct") return false;
      const tid = String(ch.target_id || "").trim().toLowerCase();
      return tid.length > 0 && keys.includes(tid);
    });
  };

  const findChannelForDevice = (nodeId: string, id: string): TalkChannelDto | undefined => {
    const keys = [nodeId, id]
      .map((s) => String(s || "").trim().toLowerCase())
      .filter(Boolean);
    if (keys.length === 0) return undefined;
    return channels.find((ch) => {
      const tt = String(ch.target_type || "").toLowerCase();
      if (tt !== "dm_device") return false;
      const tid = String(ch.target_id || "").trim().toLowerCase();
      return tid.length > 0 && keys.includes(tid);
    });
  };

  for (const u of users) {
    if (!u.online || u.is_self) continue;
    const subLow = String(u.skillpass_id || "").trim().toLowerCase();
    const mailLow = String(u.email || "").trim().toLowerCase();
    const idLow = String(u.id || "").trim().toLowerCase();
    if (subLow && seenUserKeys.has(`s:${subLow}`)) continue;
    if (mailLow && seenUserKeys.has(`e:${mailLow}`)) continue;
    if (subLow) seenUserKeys.add(`s:${subLow}`);
    if (mailLow) seenUserKeys.add(`e:${mailLow}`);
    if (idLow) seenUserKeys.add(`i:${idLow}`);

    const ch = findChannelForUser(u.skillpass_id, u.email, u.id);
    if (ch) seenChannelIds.add(ch.id);
    const name = (u.display_name || u.email || u.skillpass_id || u.id).trim();
    const targetId = (u.skillpass_id || u.email || u.id).trim();
    result.push({
      id: `u:${targetId}`,
      kind: "dm_user",
      targetId,
      channelId: ch?.id,
      name,
      initials: initialsForLabel(name),
      avatarUrl: (u.avatar_url || "").trim() || undefined,
      avatarColor: avatarColorForKey(targetId || name),
      verified: Boolean(u.verified),
      online: true,
      unreadCount: ch ? unreadByChannel[ch.id] || 0 : 0,
      subtitle: u.email || u.active_devices?.[0] || undefined,
    });
  }

  for (const m of machines) {
    if (!m.online || m.is_self) continue;
    const mSub = String(m.logged_in_skillpass_id || "").trim().toLowerCase();
    const mMail = String(m.logged_in_email || "").trim().toLowerCase();
    if ((mSub && seenUserKeys.has(`s:${mSub}`)) || (mMail && seenUserKeys.has(`e:${mMail}`))) {
      continue;
    }
    const matchedUser = users.find(
      (u) =>
        (mSub && u.skillpass_id.toLowerCase() === mSub) ||
        (mMail && u.email.toLowerCase() === mMail)
    );
    const ch = findChannelForDevice(m.node_id, m.id);
    if (ch) seenChannelIds.add(ch.id);
    const name = (m.logged_in_user_name || m.name || m.node_id || m.id).trim();
    const targetId = (m.node_id || m.id).trim();
    result.push({
      id: `m:${targetId}`,
      kind: "dm_device",
      targetId,
      channelId: ch?.id,
      name,
      initials: initialsForLabel(name),
      avatarUrl: (matchedUser?.avatar_url || "").trim() || undefined,
      avatarColor: avatarColorForKey(targetId || name),
      verified: Boolean(m.logged_in_verified || matchedUser?.verified),
      online: true,
      unreadCount: ch ? unreadByChannel[ch.id] || 0 : 0,
      subtitle: m.name || m.os || undefined,
    });
  }

  for (const ch of channels) {
    const unread = unreadByChannel[ch.id] || 0;
    if (unread <= 0 || seenChannelIds.has(ch.id)) continue;
    seenChannelIds.add(ch.id);
    const latest = latestByChannel[ch.id];
    const name = (latest?.sender || ch.name || ch.target_label || ch.id).trim();
    let avatarUrl = (latest?.sender_avatar_url || "").trim();
    if (!avatarUrl && users.length > 0) {
      const sSub = String(latest?.sender_skillpass_id || "").trim().toLowerCase();
      const sMail = String(latest?.sender_email || "").trim().toLowerCase();
      const hit = users.find(
        (u) =>
          (sSub && u.skillpass_id.toLowerCase() === sSub) ||
          (sMail && u.email.toLowerCase() === sMail)
      );
      if (hit?.avatar_url) avatarUrl = hit.avatar_url;
    }
    result.push({
      id: `c:${ch.id}`,
      kind: "channel",
      targetId: ch.id,
      channelId: ch.id,
      name,
      initials: initialsForLabel(name),
      avatarUrl: avatarUrl || undefined,
      avatarColor: avatarColorForKey(ch.id || name),
      verified: Boolean(latest?.sender_verified),
      online: true,
      unreadCount: unread,
      subtitle: ch.name ? `#${ch.name}` : undefined,
    });
  }

  const rank = (h: OnlineOrbHead) =>
    (h.unreadCount > 0 ? 100 : 0) + (h.kind === "dm_user" ? 20 : h.kind === "dm_device" ? 10 : 5);
  result.sort((a, b) => rank(b) - rank(a) || b.unreadCount - a.unreadCount);
  return result.slice(0, Math.max(1, maxHeads));
}
