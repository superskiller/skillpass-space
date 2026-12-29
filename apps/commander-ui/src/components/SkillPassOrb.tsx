import React from "react";
import { Camera, Check, Clipboard, ExternalLink, LayoutGrid, Mic, WifiOff, X } from "lucide-react";
import { useI18n } from "../i18n/I18nContext";
import { SkillPassLogo } from "./SkillPassLogo";

export interface SkillPassOrbProps {
  mode?: "idle" | "unread";
  senderVerified?: boolean;
  unreadCount?: number;
  headsVisible?: boolean;
  online?: boolean;
  tooltip?: string;
  closeTooltip?: string;
  openAppTooltip?: string;
  openSpaceDeckTooltip?: string;
  screenshotTooltip?: string;
  clipPassTooltip?: string;
  dictateTooltip?: string;
  screenshotActive?: boolean;
  onOpen: () => void;
  onClose: () => void;
  onOpenApp?: () => void;
  onOpenSpaceDeck?: () => void;
  onScreenshotClick?: () => void;
  onClipPassClick?: () => void;
  onDictateClick?: () => void;
  onPointerDown?: React.PointerEventHandler<HTMLElement>;
  onPointerMove?: React.PointerEventHandler<HTMLElement>;
  onPointerUp?: React.PointerEventHandler<HTMLElement>;
}

export const SkillPassOrb: React.FC<SkillPassOrbProps> = ({
  mode = "idle",
  senderVerified = false,
  unreadCount = 0,
  headsVisible = false,
  online = true,
  tooltip,
  closeTooltip,
  openAppTooltip,
  openSpaceDeckTooltip,
  screenshotTooltip,
  clipPassTooltip,
  dictateTooltip,
  screenshotActive = false,
  onOpen,
  onClose,
  onOpenApp,
  onOpenSpaceDeck,
  onScreenshotClick,
  onClipPassClick,
  onDictateClick,
  onPointerDown,
  onPointerMove,
  onPointerUp,
}) => {
  const { tr } = useI18n();

  const badgeTitle = online
    ? senderVerified
      ? tr("Online · SkillPass.ID hitelesítve", "Online · SkillPass.ID verified")
      : tr("Online · Kapcsolódva", "Online · Connected")
    : tr("Offline mód / Nincs kapcsolat", "Offline / Disconnected");

  const showUnreadCountOnOrb = unreadCount > 0 && !headsVisible;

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
        title={tooltip || tr("Áttekintés (Dashboard) megnyitása", "Open Dashboard overview")}
        aria-label={tooltip || tr("Áttekintés (Dashboard) megnyitása", "Open Dashboard overview")}
      >
        <span className="sp-orb-ring" aria-hidden="true" />
        <span className="sp-orb-core idle-core">
          <span className="sp-orb-logo-breathe">
            <SkillPassLogo size={34} withBadge={false} />
          </span>
        </span>
      </button>

      {onScreenshotClick && (
        <button
          type="button"
          className={`sp-orb-moon sp-orb-shot${screenshotActive ? " is-active" : ""}`}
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

      {onClipPassClick && (
        <button
          type="button"
          className="sp-orb-moon sp-orb-clip"
          title={clipPassTooltip || tr("ClipPass gyors megnyitása", "Quick open ClipPass")}
          aria-label={clipPassTooltip || tr("ClipPass gyors megnyitása", "Quick open ClipPass")}
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation();
            onClipPassClick();
          }}
        >
          <Clipboard size={11} strokeWidth={2.3} />
        </button>
      )}

      {onDictateClick && (
        <button
          type="button"
          className="sp-orb-moon sp-orb-mic"
          title={dictateTooltip || tr("RecordPass — Diktálás bárhol", "RecordPass — Dictate anywhere")}
          aria-label={dictateTooltip || tr("RecordPass — Diktálás bárhol", "RecordPass — Dictate anywhere")}
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation();
            onDictateClick();
          }}
        >
          <Mic size={11} strokeWidth={2.4} />
        </button>
      )}

      {onOpenSpaceDeck && (
        <button
          type="button"
          className="sp-orb-moon sp-orb-deck"
          title={openSpaceDeckTooltip || tr("App & Space Deck menü megnyitása", "Open app & Space Deck menu")}
          aria-label={openSpaceDeckTooltip || tr("App & Space Deck menü megnyitása", "Open app & Space Deck menu")}
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation();
            onOpenSpaceDeck();
          }}
        >
          <LayoutGrid size={11} strokeWidth={2.3} />
        </button>
      )}

      <button
        type="button"
        className="sp-orb-moon sp-orb-close"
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
          className="sp-orb-moon sp-orb-open-app"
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

      {showUnreadCountOnOrb ? (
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
