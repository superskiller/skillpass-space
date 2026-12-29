import React from "react";
import ReactDOM from "react-dom/client";
import { App } from "./App";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { ensureExtraPhrasesLoaded } from "./i18n/core";
import { getActiveUiLang, I18nProvider } from "./i18n/I18nContext";
import "./styles.css";
import "./styles/superapp.css";
import "./styles/talkpass-v2.css";
import "./styles/talk-bubble.css";
import "./styles/browse-pass.css";
import "./styles/space-deck.css";
import "./styles/modern-web.css";
import "./styles/dashboard.css";
import "./styles/recordpass.css";
import "./styles/design-kit.css";

async function bootstrap() {
  await ensureExtraPhrasesLoaded(getActiveUiLang());
  ReactDOM.createRoot(document.getElementById("root")!).render(
    <React.StrictMode>
      <ErrorBoundary scope="app">
        <I18nProvider>
          <App />
        </I18nProvider>
      </ErrorBoundary>
    </React.StrictMode>
  );
}

void bootstrap();
