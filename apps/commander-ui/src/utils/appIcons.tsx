import React from "react";
import {
  Activity,
  Bot,
  Brain,
  Camera,
  Clipboard,
  ClipboardCheck,
  Cloud,
  Copy,
  Database,
  Disc3,
  Edit3,
  EyeOff,
  FileCode2,
  FileSignature,
  Fingerprint,
  FolderKanban,
  Globe,
  HardDrive,
  LayoutGrid,
  MessageSquare,
  Mic,
  Monitor,
  Plug,
  RefreshCw,
  Scale,
  Shield,
  ShieldAlert,
  ShieldCheck,
  StickyNote,
  Users,
  Video,
  Network,
  Sparkles,
  Zap,
  Cpu,
  type LucideIcon,
} from "lucide-react";
import type { SpaceAppId } from "../types/api";

export interface AppIconMeta {
  icon: LucideIcon;
  color: string;
  bg: string;
  darkBg: string;
  category: "core" | "work" | "data" | "ai" | "system";
}

export const APP_ICON_META: Record<SpaceAppId, AppIconMeta> = {
  dashboard: {
    icon: LayoutGrid,
    color: "#2563EB",
    bg: "#EFF6FF",
    darkBg: "rgba(37, 99, 235, 0.2)",
    category: "core",
  },
  hub: {
    icon: LayoutGrid,
    color: "#2563EB",
    bg: "#EFF6FF",
    darkBg: "rgba(37, 99, 235, 0.2)",
    category: "core",
  },
  filepass: {
    icon: HardDrive,
    color: "#2563EB",
    bg: "#EFF6FF",
    darkBg: "rgba(37, 99, 235, 0.2)",
    category: "data",
  },
  copypass: {
    icon: Copy,
    color: "#0284C7",
    bg: "#F0F9FF",
    darkBg: "rgba(2, 132, 199, 0.2)",
    category: "data",
  },
  drives: {
    icon: Disc3,
    color: "#0891B2",
    bg: "#ECFEFF",
    darkBg: "rgba(8, 145, 178, 0.2)",
    category: "data",
  },
  sync: {
    icon: RefreshCw,
    color: "#059669",
    bg: "#ECFDF5",
    darkBg: "rgba(5, 150, 105, 0.2)",
    category: "data",
  },
  vault: {
    icon: Database,
    color: "#0D9488",
    bg: "#F0FDFA",
    darkBg: "rgba(13, 148, 136, 0.2)",
    category: "data",
  },
  cloudpass: {
    icon: Cloud,
    color: "#0284C7",
    bg: "#F0F9FF",
    darkBg: "rgba(2, 132, 199, 0.2)",
    category: "data",
  },
  recordpass: {
    icon: Mic,
    color: "#E11D48",
    bg: "#FFF1F2",
    darkBg: "rgba(225, 29, 72, 0.2)",
    category: "work",
  },
  livepass: {
    icon: Video,
    color: "#0EA5E9",
    bg: "#F0F9FF",
    darkBg: "rgba(14, 165, 233, 0.2)",
    category: "work",
  },
  projectpass: {
    icon: FolderKanban,
    color: "#4F46E5",
    bg: "#EEF2FF",
    darkBg: "rgba(79, 70, 229, 0.2)",
    category: "work",
  },
  notespass: {
    icon: StickyNote,
    color: "#D97706",
    bg: "#FFFBEB",
    darkBg: "rgba(217, 119, 6, 0.2)",
    category: "work",
  },
  signpass: {
    icon: FileSignature,
    color: "#7C3AED",
    bg: "#F5F3FF",
    darkBg: "rgba(124, 58, 237, 0.2)",
    category: "work",
  },
  talkpass: {
    icon: MessageSquare,
    color: "#059669",
    bg: "#ECFDF5",
    darkBg: "rgba(5, 150, 105, 0.2)",
    category: "work",
  },
  editpass: {
    icon: Edit3,
    color: "#EA580C",
    bg: "#FFF7ED",
    darkBg: "rgba(234, 88, 12, 0.2)",
    category: "work",
  },
  screenpass: {
    icon: Camera,
    color: "#E11D48",
    bg: "#FFF1F2",
    darkBg: "rgba(225, 29, 72, 0.2)",
    category: "work",
  },
  clippass: {
    icon: Clipboard,
    color: "#6366F1",
    bg: "#EEF2FF",
    darkBg: "rgba(99, 102, 241, 0.2)",
    category: "work",
  },
  autopass: {
    icon: Zap,
    color: "#D97706",
    bg: "#FFFBEB",
    darkBg: "rgba(217, 119, 6, 0.2)",
    category: "ai",
  },
  agentpass: {
    icon: Bot,
    color: "#7C3AED",
    bg: "#F5F3FF",
    darkBg: "rgba(124, 58, 237, 0.2)",
    category: "ai",
  },
  brainpass: {
    icon: Brain,
    color: "#9333EA",
    bg: "#FAF5FF",
    darkBg: "rgba(147, 51, 234, 0.2)",
    category: "ai",
  },
  modelpass: {
    icon: Cpu,
    color: "#6D28D9",
    bg: "#F5F3FF",
    darkBg: "rgba(109, 40, 217, 0.2)",
    category: "ai",
  },
  queuepass: {
    icon: Sparkles,
    color: "#0284C7",
    bg: "#F0F9FF",
    darkBg: "rgba(2, 132, 199, 0.2)",
    category: "ai",
  },
  anonimpass: {
    icon: EyeOff,
    color: "#DB2777",
    bg: "#FDF2F8",
    darkBg: "rgba(219, 39, 119, 0.2)",
    category: "ai",
  },
  mdpass: {
    icon: FileCode2,
    color: "#059669",
    bg: "#ECFDF5",
    darkBg: "rgba(5, 150, 105, 0.2)",
    category: "ai",
  },
  cleanpass: {
    icon: Sparkles,
    color: "#0D9488",
    bg: "#F0FDFA",
    darkBg: "rgba(13, 148, 136, 0.2)",
    category: "system",
  },
  govpass: {
    icon: Shield,
    color: "#2563EB",
    bg: "#EFF6FF",
    darkBg: "rgba(37, 99, 235, 0.2)",
    category: "system",
  },
  legalpass: {
    icon: Scale,
    color: "#4F46E5",
    bg: "#EEF2FF",
    darkBg: "rgba(79, 70, 229, 0.2)",
    category: "system",
  },
  isopass: {
    icon: ClipboardCheck,
    color: "#0F766E",
    bg: "#F0FDFA",
    darkBg: "rgba(15, 118, 110, 0.2)",
    category: "system",
  },
  nispass: {
    icon: ShieldAlert,
    color: "#DC2626",
    bg: "#FEF2F2",
    darkBg: "rgba(220, 38, 38, 0.2)",
    category: "system",
  },
  privacypass: {
    icon: Fingerprint,
    color: "#7C3AED",
    bg: "#F5F3FF",
    darkBg: "rgba(124, 58, 237, 0.2)",
    category: "system",
  },
  contactspass: {
    icon: Users,
    color: "#0D9488",
    bg: "#F0FDFA",
    darkBg: "rgba(13, 148, 136, 0.2)",
    category: "core",
  },
  organigrampass: {
    icon: Network,
    color: "#475569",
    bg: "#F1F5F9",
    darkBg: "rgba(71, 85, 105, 0.28)",
    category: "core",
  },
  monitorpass: {
    icon: Activity,
    color: "#059669",
    bg: "#ECFDF5",
    darkBg: "rgba(5, 150, 105, 0.2)",
    category: "system",
  },
  remotepass: {
    icon: Monitor,
    color: "#2563EB",
    bg: "#EFF6FF",
    darkBg: "rgba(37, 99, 235, 0.2)",
    category: "system",
  },
  rolepass: {
    icon: ShieldCheck,
    color: "#16A34A",
    bg: "#F0FDF4",
    darkBg: "rgba(22, 163, 74, 0.2)",
    category: "system",
  },
  connectpass: {
    icon: Plug,
    color: "#0891B2",
    bg: "#ECFEFF",
    darkBg: "rgba(8, 145, 178, 0.2)",
    category: "system",
  },
  webpass: {
    icon: Globe,
    color: "#2563EB",
    bg: "#EFF6FF",
    darkBg: "rgba(37, 99, 235, 0.2)",
    category: "core",
  },
};

const FALLBACK_META: AppIconMeta = APP_ICON_META.hub;

export function getAppIconMeta(appId: string): AppIconMeta {
  return (APP_ICON_META as Record<string, AppIconMeta>)[appId] || FALLBACK_META;
}

export type AppIconSize = "xs" | "sm" | "md" | "lg";

const SIZE_MAP: Record<AppIconSize, { box: number; icon: number; radius: number }> = {
  xs: { box: 20, icon: 12, radius: 6 },
  sm: { box: 26, icon: 15, radius: 8 },
  md: { box: 32, icon: 17, radius: 9 },
  lg: { box: 38, icon: 20, radius: 11 },
};

export interface AppIconBadgeProps {
  appId: SpaceAppId | string;
  size?: AppIconSize;
  active?: boolean;
  className?: string;
}

export const AppIconBadge: React.FC<AppIconBadgeProps> = ({
  appId,
  size = "sm",
  active = false,
  className = "",
}) => {
  const meta = getAppIconMeta(appId);
  const Icon = meta.icon;
  const dims = SIZE_MAP[size];
  return (
    <span
      className={`sp-app-icon-badge size-${size}${active ? " is-active" : ""}${className ? ` ${className}` : ""}`}
      style={
        {
          width: dims.box,
          height: dims.box,
          borderRadius: dims.radius,
          "--sp-ico-fg": meta.color,
          "--sp-ico-bg": meta.bg,
          "--sp-ico-dark-bg": meta.darkBg,
        } as React.CSSProperties
      }
      aria-hidden="true"
    >
      <Icon size={dims.icon} strokeWidth={2.05} />
    </span>
  );
};
