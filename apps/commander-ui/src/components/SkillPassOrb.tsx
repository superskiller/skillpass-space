import React, { useEffect, useState } from "react";
import { Check, X } from "lucide-react";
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
  onOpen: () => void;
  onClose: () => void;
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
  onOpen,
  onClose,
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

  return (
    <div
      className={`sp-orb-stage${mode === "unread" ? " is-unread" : " is-idle"}`}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
    >
      <div className="sp-orb-halo" aria-hidden="true" />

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
              <SkillPassLogo size={31} withBadge={false} />
            </span>
          )}
        </span>
      </button>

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

      {unreadCount > 0 ? (
        <span className="sp-orb-badge is-count" aria-label={tr("Olvasatlan üzenetek", "Unread messages")}>
          {unreadCount > 99 ? "99+" : unreadCount}
        </span>
      ) : senderVerified || online ? (
        <span
          className="sp-orb-badge is-verified"
          title={senderVerified ? "SkillPass.ID ✓" : tr("Online", "Online")}
          aria-hidden="true"
        >
          <Check size={11} strokeWidth={3} />
        </span>
      ) : null}
    </div>
  );
};
