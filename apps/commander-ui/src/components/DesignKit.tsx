import React from "react";
import { Check } from "lucide-react";
import { MinimalToggleSwitch } from "./AdvancedDisclosure";

export interface KitCardProps extends React.HTMLAttributes<HTMLDivElement> {
  accentColor?: string;
  padding?: number | string;
  interactive?: boolean;
  children: React.ReactNode;
}

export const KitCard: React.FC<KitCardProps> = ({
  accentColor,
  padding = "14px 16px",
  interactive = false,
  className = "",
  style,
  children,
  ...rest
}) => {
  const mergedStyle: React.CSSProperties = {
    padding,
    ...(accentColor
      ? ({ "--sp-card-stripe": accentColor } as React.CSSProperties)
      : undefined),
    ...style,
  };
  return (
    <div
      className={`sp-card-accent${interactive ? " is-interactive" : ""}${className ? ` ${className}` : ""}`}
      style={mergedStyle}
      {...rest}
    >
      {children}
    </div>
  );
};

export interface KitTruncateProps {
  text: string;
  inline?: boolean;
  className?: string;
  style?: React.CSSProperties;
  as?: "span" | "div" | "strong" | "code";
}

export const KitTruncate: React.FC<KitTruncateProps> = ({
  text,
  inline = false,
  className = "",
  style,
  as = "span",
}) => {
  const Tag = as;
  const baseCls = inline ? "sp-ellipsis-inline" : "sp-ellipsis";
  return (
    <Tag
      className={`${baseCls}${className ? ` ${className}` : ""}`}
      title={text}
      style={style}
    >
      {text}
    </Tag>
  );
};

export interface KitOptionToggleCardProps {
  checked: boolean;
  onChange: (next: boolean) => void;
  icon: React.ReactNode;
  iconBg?: string;
  iconColor?: string;
  title: string;
  description?: string;
  disabled?: boolean;
}

export const KitOptionToggleCard: React.FC<KitOptionToggleCardProps> = ({
  checked,
  onChange,
  icon,
  iconBg = "rgba(37, 99, 235, 0.12)",
  iconColor = "#2563eb",
  title,
  description,
  disabled = false,
}) => (
  <div
    className={`sp-option-card${checked ? " is-active" : ""}`}
    role="button"
    tabIndex={disabled ? -1 : 0}
    aria-disabled={disabled || undefined}
    onClick={() => {
      if (!disabled) onChange(!checked);
    }}
    onKeyDown={(e) => {
      if (disabled) return;
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        onChange(!checked);
      }
    }}
  >
    <div className="sp-option-card-main">
      <span
        className="sp-kit-icon-badge"
        style={{ background: iconBg, color: iconColor }}
      >
        {icon}
      </span>
      <div style={{ minWidth: 0, flex: 1 }}>
        <div
          className="sp-ellipsis"
          title={title}
          style={{ fontSize: 13, fontWeight: 600, color: "var(--text)" }}
        >
          {title}
        </div>
        {description && (
          <div
            className="muted-sm"
            style={{ marginTop: 2, lineHeight: 1.35 }}
          >
            {description}
          </div>
        )}
      </div>
    </div>
    <MinimalToggleSwitch
      checked={checked}
      onChange={onChange}
      disabled={disabled}
      ariaLabel={title}
    />
  </div>
);

export interface KitFilterOption<T extends string> {
  id: T;
  label: string;
  count?: number;
  icon?: React.ReactNode;
}

export function KitCategoryFilterBar<T extends string>({
  options,
  value,
  onChange,
  className = "",
}: {
  options: Array<KitFilterOption<T>>;
  value: T;
  onChange: (next: T) => void;
  className?: string;
}) {
  return (
    <div className={`sp-filter-bar${className ? ` ${className}` : ""}`}>
      {options.map((opt) => (
        <button
          key={opt.id}
          type="button"
          className={`sp-filter-pill${value === opt.id ? " active" : ""}`}
          onClick={() => onChange(opt.id)}
        >
          {opt.icon}
          <span>{opt.label}</span>
          {typeof opt.count === "number" && (
            <span style={{ opacity: 0.72, fontWeight: 700 }}>{opt.count}</span>
          )}
        </button>
      ))}
    </div>
  );
}

export interface KitWizardStep {
  id: number;
  title: string;
  subtitle?: string;
}

export const KitWizardStepper: React.FC<{
  steps: KitWizardStep[];
  activeStep: number;
  onSelectStep?: (stepId: number) => void;
  className?: string;
}> = ({ steps, activeStep, onSelectStep, className = "" }) => (
  <div className={`sp-wizard-steps${className ? ` ${className}` : ""}`}>
    {steps.map((st) => {
      const isDone = st.id < activeStep;
      const isActive = st.id === activeStep;
      return (
        <button
          key={st.id}
          type="button"
          className={`sp-wizard-step${isActive ? " active" : ""}${isDone ? " done" : ""}`}
          onClick={() => onSelectStep?.(st.id)}
        >
          <span className="sp-wizard-num">
            {isDone ? <Check size={13} /> : st.id}
          </span>
          <span className="sp-wizard-label">
            <strong className="sp-ellipsis" title={st.title}>
              {st.title}
            </strong>
            {st.subtitle && (
              <span className="sp-ellipsis" title={st.subtitle}>
                {st.subtitle}
              </span>
            )}
          </span>
        </button>
      );
    })}
  </div>
);

export const KitEmptyState: React.FC<{
  icon: React.ReactNode;
  title: string;
  description?: string;
  action?: React.ReactNode;
  iconBg?: string;
  iconColor?: string;
}> = ({
  icon,
  title,
  description,
  action,
  iconBg = "rgba(37, 99, 235, 0.1)",
  iconColor = "#2563eb",
}) => (
  <div className="sp-empty-state">
    <span
      className="sp-kit-icon-badge lg"
      style={{ background: iconBg, color: iconColor }}
    >
      {icon}
    </span>
    <strong style={{ fontSize: 14, color: "var(--text)" }}>{title}</strong>
    {description && (
      <p className="muted-sm" style={{ maxWidth: 420, margin: 0 }}>
        {description}
      </p>
    )}
    {action && <div style={{ marginTop: 6 }}>{action}</div>}
  </div>
);
