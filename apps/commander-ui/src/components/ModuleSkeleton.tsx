import React from "react";
import { useI18n } from "../i18n/I18nContext";

export type SkeletonVariant = "masonry" | "dashboard" | "split" | "cards" | "list";

interface ModuleSkeletonProps {
  variant?: SkeletonVariant;
}

export function skeletonVariantForApp(appId: string): SkeletonVariant {
  switch (appId) {
    case "dashboard":
      return "dashboard";
    case "notespass":
      return "masonry";
    case "projectpass":
    case "signpass":
    case "talkpass":
    case "filepass":
    case "editpass":
      return "split";
    case "drives":
    case "cloudpass":
    case "agentpass":
    case "modelpass":
    case "remotepass":
    case "organigrampass":
      return "cards";
    case "autopass":
    case "contactspass":
    case "clippass":
    case "copypass":
      return "list";
    default:
      return "dashboard";
  }
}

export const ModuleSkeleton: React.FC<ModuleSkeletonProps> = ({ variant = "dashboard" }) => {
  const { tr } = useI18n();
  const label = tr("Tartalom betöltése…", "Loading content…");

  if (variant === "masonry") {
    return (
      <div className="sp-mod-skel" aria-busy="true" aria-label={label}>
        <div className="sp-mod-skel-masonry">
          <div className="sp-skeleton" style={{ height: 150 }} />
          <div className="sp-skeleton" style={{ height: 112 }} />
          <div className="sp-skeleton" style={{ height: 176 }} />
          <div className="sp-skeleton" style={{ height: 124 }} />
          <div className="sp-skeleton" style={{ height: 158 }} />
          <div className="sp-skeleton" style={{ height: 108 }} />
        </div>
      </div>
    );
  }

  if (variant === "split") {
    return (
      <div className="sp-mod-skel sp-mod-skel-split" aria-busy="true" aria-label={label}>
        <div className="sp-surface-card sp-mod-skel-side">
          <div className="sp-skeleton" style={{ height: 28, width: "68%" }} />
          <div className="sp-skeleton" style={{ height: 42 }} />
          <div className="sp-skeleton" style={{ height: 42 }} />
          <div className="sp-skeleton" style={{ height: 42 }} />
          <div className="sp-skeleton" style={{ height: 42 }} />
        </div>
        <div className="sp-surface-card sp-mod-skel-main">
          <div className="sp-skeleton" style={{ height: 32, width: "44%" }} />
          <div className="sp-skeleton" style={{ height: 16, width: "72%" }} />
          <div className="sp-skeleton" style={{ height: 180 }} />
          <div className="sp-skeleton" style={{ height: 96 }} />
        </div>
      </div>
    );
  }

  if (variant === "cards") {
    return (
      <div className="sp-mod-skel" aria-busy="true" aria-label={label}>
        <div className="sp-mod-skel-row">
          <div className="sp-skeleton" style={{ height: 32, width: 110, borderRadius: 999 }} />
          <div className="sp-skeleton" style={{ height: 32, width: 110, borderRadius: 999 }} />
          <div className="sp-skeleton" style={{ height: 32, width: 110, borderRadius: 999 }} />
        </div>
        <div className="sp-mod-skel-cards">
          <div className="sp-skeleton" style={{ height: 132 }} />
          <div className="sp-skeleton" style={{ height: 132 }} />
          <div className="sp-skeleton" style={{ height: 132 }} />
          <div className="sp-skeleton" style={{ height: 132 }} />
          <div className="sp-skeleton" style={{ height: 132 }} />
          <div className="sp-skeleton" style={{ height: 132 }} />
        </div>
      </div>
    );
  }

  if (variant === "list") {
    return (
      <div className="sp-mod-skel" aria-busy="true" aria-label={label}>
        <div className="sp-skeleton" style={{ height: 38, width: "52%" }} />
        <div className="sp-skeleton" style={{ height: 68 }} />
        <div className="sp-skeleton" style={{ height: 68 }} />
        <div className="sp-skeleton" style={{ height: 68 }} />
        <div className="sp-skeleton" style={{ height: 68 }} />
      </div>
    );
  }

  return (
    <div className="sp-mod-skel" aria-busy="true" aria-label={label}>
      <div className="sp-surface-card">
        <div className="sp-skeleton" style={{ height: 28, width: "42%" }} />
        <div className="sp-skeleton" style={{ height: 16, width: "66%" }} />
        <div className="mp-spec-grid">
          <div className="sp-skeleton" style={{ height: 84 }} />
          <div className="sp-skeleton" style={{ height: 84 }} />
          <div className="sp-skeleton" style={{ height: 84 }} />
        </div>
      </div>
      <div className="sp-surface-card">
        <div className="sp-skeleton" style={{ height: 24, width: "36%" }} />
        <div className="mp-fleet-grid">
          <div className="sp-skeleton" style={{ height: 96 }} />
          <div className="sp-skeleton" style={{ height: 96 }} />
        </div>
      </div>
    </div>
  );
};
