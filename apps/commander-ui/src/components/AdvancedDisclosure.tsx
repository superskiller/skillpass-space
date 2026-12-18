import React, { useState } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";
import { useI18n } from "../i18n/I18nContext";

export interface AdvancedDisclosureProps {
  title?: string;
  badge?: string;
  defaultOpen?: boolean;
  className?: string;
  children: React.ReactNode;
}

export const AdvancedDisclosure: React.FC<AdvancedDisclosureProps> = ({
  title,
  badge,
  defaultOpen = false,
  className = "",
  children,
}) => {
  const { tr } = useI18n();
  const [open, setOpen] = useState(defaultOpen);
  const label = title || tr("Bővebben / További beállítások", "More / Advanced Settings");

  return (
    <div className={`sp-disclosure${open ? " is-open" : ""}${className ? ` ${className}` : ""}`}>
      <button
        type="button"
        className="sp-disclosure-trigger"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        <span className="sp-disclosure-title">
          {open ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
          <span>{label}</span>
          {badge && <span className="sp-disclosure-badge">{badge}</span>}
        </span>
        <span className="sp-disclosure-hint">
          {open ? tr("Elrejtés", "Hide") : tr("Megnyitás", "Show")}
        </span>
      </button>
      {open && <div className="sp-disclosure-body">{children}</div>}
    </div>
  );
};

export interface MinimalToggleSwitchProps {
  checked: boolean;
  onChange: (next: boolean) => void;
  disabled?: boolean;
  label?: string;
  ariaLabel?: string;
  className?: string;
}

export const MinimalToggleSwitch: React.FC<MinimalToggleSwitchProps> = ({
  checked,
  onChange,
  disabled = false,
  label,
  ariaLabel,
  className = "",
}) => {
  const btn = (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={ariaLabel || label}
      disabled={disabled}
      className={`sp-switch${checked ? " is-on" : ""}${disabled ? " is-disabled" : ""}${className ? ` ${className}` : ""}`}
      onClick={(e) => {
        e.stopPropagation();
        if (!disabled) onChange(!checked);
      }}
    >
      <span className="sp-switch-thumb" />
    </button>
  );

  if (!label) return btn;
  return (
    <span className="sp-switch-row">
      {btn}
      <span
        className="sp-switch-label"
        onClick={() => {
          if (!disabled) onChange(!checked);
        }}
      >
        {label}
      </span>
    </span>
  );
};
