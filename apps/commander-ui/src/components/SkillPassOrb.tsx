import React, { useEffect, useState } from "react";
import { Camera, Check, ExternalLink, WifiOff, X } from "lucide-react";
import { useI18n } from "../i18n/I18nContext";
import { SkillPassLogo } from "./SkillPassLogo";

export interface SkillPassOrbProps {
  mode: "idle" | "unread";
  senderName?: string;
  senderInitials?: string;
  senderAvatarUrl?: string;
  senderVerified?: boolean;
  senderColor?: string;
  unreadCount?: number;
  online?: boolean;
  tooltip?: string;
  closeTooltip?: string;
  openAppTooltip?: string;
  screenshotTooltip?: string;
  screenshotActive?: boolean;
  onOpen: () => void;
  onClose: () => void;
  onOpenApp?: () => void;
  onScreenshotClick?: () => void;
  onPointerDown?: React.PointerEventHandler<HTMLElement>;
  onPointerMove?: React.PointerEventHandler<HTMLElement>;
  onPointerUp?: React.PointerEventHandler<HTMLElement>;
}

function shortOrbLabel(name?: string): string {
  const clean = (name || "").trim();
  if (!clean) return "";
  const first = clean.split(/[\s@]+/).filter(Boolean)[0] || clean;
  return first.length > 8 ? `${first.slice(0, 7)}…` : first;
}

export const SkillPassOrb: React.FC<SkillPassOrbProps> = ({
  mode,
  senderName,
  senderInitials = "TP",
  senderAvatarUrl,
  senderVerified = false,
  senderColor = "#2563eb",
  unreadCount = 0,
  online = true,
  tooltip,
  closeTooltip,
  openAppTooltip,
  screenshotTooltip,
  screenshotActive = false,
  onOpen,
  onClose,
  onOpenApp,
  onScreenshotClick,
  onPointerDown,
  onPointerMove,
  onPointerUp,
}) => {
  const { tr } = useI18n();
  const [imgErr, setImgErr] = useState(false);

  useEffect(() => {
    setImgErr(false);
  }, [senderAvatarUrl]);

  const showPhoto = mode === "unread" && Boolean(senderAvatarUrl) && !imgErr;
  const showSenderMonogram = mode === "unread" && !showPhoto;
  const nameChip = shortOrbLabel(senderName);

  const badgeTitle = online
    ? senderVerified
      ? tr("Online · SkillPass.ID hitelesítve", "Online · SkillPass.ID verified")
      : tr("Online · Kapcsolódva", "Online · Connected")
    : tr("Offline mód / Nincs kapcsolat", "Offline / Disconnected");

  return (
    <div
      className={`sp-orb-stage${mode === "unread" ? " is-unread" : " is-idle"}`}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
    >
      <button
        type="button"
        className="sp-orb-main-btn"
        onClick={onOpen}
        title={tooltip || tr("SkillPass TalkPass megnyitása", "Open SkillPass TalkPass")}
        aria-label={tooltip || tr("SkillPass TalkPass megnyitása", "Open SkillPass TalkPass")}
      >
        <span className="sp-orb-ring" aria-hidden="true" />
        <span
          className={`sp-orb-core${mode === "unread" ? " unread-core" : " idle-core"}`}
          style={
            showSenderMonogram
              ? {
                  background: `radial-gradient(circle at 30% 25%, ${senderColor}, #0f172a 130%)`,
                }
              : undefined
          }
        >
          {showPhoto ? (
            <img
              src={senderAvatarUrl}
              alt={senderName || "SkillPass.ID"}
              className="sp-orb-photo"
              draggable={false}
              onError={() => setImgErr(true)}
            />
          ) : showSenderMonogram ? (
            <span className="sp-orb-monogram-wrap">
              <span className="sp-orb-initials">{senderInitials}</span>
              {nameChip && <span className="sp-orb-name-chip">{nameChip}</span>}
            </span>
          ) : (
            <span className="sp-orb-logo-breathe">
              <SkillPassLogo size={34} withBadge={false} />
            </span>
          )}
        </span>
      </button>

      {onScreenshotClick && (
        <button
          type="button"
          className={`sp-orb-shot${screenshotActive ? " is-active" : ""}`}
          title={screenshotTooltip || tr("Gyors képernyőkép & ticket", "Quick screenshot & ticket")}
          aria-label={screenshotTooltip || tr("Gyors képernyőkép & ticket", "Quick screenshot & ticket")}
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation();
            onScreenshotClick();
          }}
        >
          <Camera size={11} strokeWidth={2.4} />
        </button>
      )}

      <button
        type="button"
        className="sp-orb-close"
        title={closeTooltip || tr("Buborék elrejtése", "Hide bubble")}
        aria-label={closeTooltip || tr("Buborék elrejtése", "Hide bubble")}
        onPointerDown={(e) => e.stopPropagation()}
        onClick={(e) => {
          e.stopPropagation();
          onClose();
        }}
      >
        <X size={11} strokeWidth={2.6} />
      </button>

      {onOpenApp && (
        <button
          type="button"
          className="sp-orb-open-app"
          title={openAppTooltip || tr("SkillPass Space megnyitása", "Open SkillPass Space")}
          aria-label={openAppTooltip || tr("SkillPass Space megnyitása", "Open SkillPass Space")}
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation();
            onOpenApp();
          }}
        >
          <ExternalLink size={11} strokeWidth={2.4} />
        </button>
      )}

      {unreadCount > 0 ? (
        <span className="sp-orb-badge is-count" aria-label={tr("Olvasatlan üzenetek", "Unread messages")}>
          {unreadCount > 99 ? "99+" : unreadCount}
        </span>
      ) : online ? (
        <span className="sp-orb-badge is-verified" title={badgeTitle} aria-label={badgeTitle}>
          <Check size={11} strokeWidth={3} />
        </span>
      ) : (
        <span className="sp-orb-badge is-offline" title={badgeTitle} aria-label={badgeTitle}>
          <WifiOff size={10} strokeWidth={2.5} />
        </span>
      )}
    </div>
  );
};
