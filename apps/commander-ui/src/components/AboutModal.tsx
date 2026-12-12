import React from "react";
import { X } from "lucide-react";
import { useI18n } from "../i18n/I18nContext";
import { SkillPassLogo } from "./SkillPassLogo";

interface AboutModalProps {
  onClose: () => void;
}

export const AboutModal: React.FC<AboutModalProps> = ({ onClose }) => {
  const { t } = useI18n();

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-box modal-wide" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
            <SkillPassLogo size={26} />
            <div>
              <h3 style={{ margin: 0 }}>{t("about.title")}</h3>
              <span className="pill-badge">v2.10.1 · MIT OR Apache-2.0</span>
            </div>
          </div>
          <button className="icon-btn" onClick={onClose}>
            <X size={16} />
          </button>
        </div>

        <div className="about-section">
          <p>{t("about.desc_filepass")}</p>
          <p>{t("about.desc_skillpass")}</p>
        </div>

        <div className="about-grid">
          <div className="about-card">
            <span>{t("about.manufacturer")}</span>
            <strong>SuperSkiller.com ZRt.</strong>
          </div>
          <div className="about-card">
            <span>{t("about.representative")}</span>
            <strong>Kerek István</strong>
          </div>
          <div className="about-card">
            <span>{t("about.tax_id")}</span>
            <strong>25561942-2-41</strong>
          </div>
          <div className="about-card">
            <span>{t("about.address")}</span>
            <strong>1054 Budapest, Szabadság tér 7.</strong>
          </div>
          <div className="about-card">
            <span>{t("about.support_email")}</span>
            <a href="mailto:support@skillpass.id">support@skillpass.id</a>
          </div>
          <div className="about-card">
            <span>{t("about.website_space")}</span>
            <a href="https://skillpass.space/" target="_blank" rel="noreferrer">
              skillpass.space
            </a>
          </div>
          <div className="about-card">
            <span>{t("about.data_id")} &amp; GitHub</span>
            <div>
              <a href="https://skillpass.id/" target="_blank" rel="noreferrer">
                skillpass.id
              </a>{" "}
              ·{" "}
              <a
                href="https://github.com/superskiller/skillpass-space"
                target="_blank"
                rel="noreferrer"
              >
                GitHub
              </a>
            </div>
          </div>
        </div>

        <div className="modal-actions" style={{ marginTop: 14 }}>
          <button className="btn-sm primary" onClick={onClose}>
            {t("about.close")}
          </button>
        </div>
      </div>
    </div>
  );
};
