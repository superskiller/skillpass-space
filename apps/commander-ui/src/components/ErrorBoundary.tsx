import React from "react";
import { getActiveUiLang, translatePair, translateTemplate, type TemplateParams } from "../i18n/I18nContext";

interface ErrorBoundaryProps {
  scope?: "app" | "module";
  moduleName?: string;
  onReturnHome?: () => void;
  children: React.ReactNode;
}

interface ErrorBoundaryState {
  hasError: boolean;
  error: Error | null;
  copied: boolean;
}

export class ErrorBoundary extends React.Component<
  ErrorBoundaryProps,
  ErrorBoundaryState
> {
  state: ErrorBoundaryState = {
    hasError: false,
    error: null,
    copied: false,
  };

  static getDerivedStateFromError(error: Error): Partial<ErrorBoundaryState> {
    return { hasError: true, error, copied: false };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo): void {
    console.error(
      `[SkillPass ErrorBoundary:${this.props.scope || "app"}]`,
      this.props.moduleName || "",
      error,
      info.componentStack
    );
  }

  private handleReset = () => {
    this.setState({ hasError: false, error: null, copied: false });
  };

  private handleCopyDetails = async () => {
    const { moduleName, scope } = this.props;
    const err = this.state.error;
    const text = [
      `SkillPass Space Error (${scope || "app"}${moduleName ? `:${moduleName}` : ""})`,
      err?.message || "Unknown render error",
      err?.stack || "",
    ].join("\n\n");
    try {
      if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        this.setState({ copied: true });
      }
    } catch {
      // ignore clipboard errors
    }
  };

  render(): React.ReactNode {
    if (!this.state.hasError) {
      return this.props.children;
    }

    const lang = getActiveUiLang();
    const tr = (hu: string, en: string) => translatePair(lang, hu, en);
    const trf = (huTpl: string, enTpl: string, params: TemplateParams) =>
      translateTemplate(lang, huTpl, enTpl, params);
    const { scope = "app", moduleName, onReturnHome } = this.props;
    const message =
      this.state.error?.message ||
      tr("Váratlan megjelenítési hiba történt.", "An unexpected rendering error occurred.");

    return (
      <div
        role="alert"
        style={{
          margin: "24px auto",
          maxWidth: 540,
          padding: 20,
          borderRadius: 12,
          border: "1px solid var(--border, #cbd5e1)",
          background: "var(--surface, #ffffff)",
          color: "var(--text, #0f172a)",
          boxShadow: "0 10px 28px rgba(15, 23, 42, 0.08)",
          display: "flex",
          flexDirection: "column",
          gap: 12,
        }}
      >
        <strong style={{ fontSize: 15 }}>
          {scope === "module"
            ? trf("A modul hibába ütközött{0}", "Module encountered an error{0}", [moduleName ? ` (${moduleName})` : ""])
            : tr(
                "A SkillPass Space felület váratlan hibába ütközött",
                "SkillPass Space encountered an unexpected error"
              )}
        </strong>

        <div
          style={{
            fontSize: 12.5,
            padding: "8px 10px",
            borderRadius: 8,
            background: "rgba(239, 68, 68, 0.08)",
            border: "1px solid rgba(239, 68, 68, 0.25)",
            wordBreak: "break-word",
            fontFamily: "monospace",
          }}
        >
          {message}
        </div>

        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <button type="button" className="btn-sm primary" onClick={this.handleReset}>
            {tr("Újrapróbálás", "Retry")}
          </button>

          {onReturnHome && (
            <button
              type="button"
              className="btn-sm"
              onClick={() => {
                this.handleReset();
                onReturnHome();
              }}
            >
              {tr("Vissza a FilePass-ba", "Return to FilePass")}
            </button>
          )}

          {scope === "app" && typeof window !== "undefined" && (
            <button
              type="button"
              className="btn-sm"
              onClick={() => window.location.reload()}
            >
              {tr("Újratöltés", "Reload")}
            </button>
          )}

          <button type="button" className="btn-sm" onClick={() => void this.handleCopyDetails()}>
            {this.state.copied
              ? tr("✓ Másolva", "✓ Copied")
              : tr("Hiba másolása", "Copy error details")}
          </button>
        </div>
      </div>
    );
  }
}
