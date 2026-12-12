# ADR 0002 — Chrome Modern Web Guidance & Browser Support Policy

- **Status:** Accepted
- **Date:** 2026-12-12

## Browser Support Policy

`SkillPass Space` targets:
- **Desktop/Mobile Runtimes:** Tauri WebViews (macOS WKWebView 11+, iOS WKWebView, Windows Edge WebView2 Chromium, Android System WebView) and Evergreen Chromium/Firefox/Safari browsers for `app.skillpass.space`.
- **ECMAScript Target:** `ES2023` (`tsconfig.json` and Vite `build.target`), enabling native `.toSorted()`, `.toReversed()`, `AbortSignal.timeout()`, `scrollbar-gutter`, `overscroll-behavior`, CSS `@container` queries, and `content-visibility: auto` without polyfills.

## Mandatory Modern Web Guidance Rules

1. **Run `npx -y modern-web-guidance@latest` before implementing/modifying HTML/CSS/UI behaviors** (`search` + `retrieve`, or `legacy-scan` during audits).
2. **IME-Safe Enter Handling:** Every custom `onKeyDown` handler listening for `Enter` on `<input>` or `<textarea>` MUST check `e.nativeEvent.isComposing || e.keyCode === 229` (the `229` check prevents premature submission on WKWebView/Safari bug #165004).
3. **Native Dialogs & Top-Layer Popovers:** Prefer `<dialog>`, `popover`, CSS Anchor Positioning, and `@starting-style` for new modals/menus over custom `z-index` stacks.
4. **Layout & Scroll Stability:** Apply `overscroll-behavior: contain` on overlays/scroll containers, `scrollbar-gutter: stable` on primary panes, `container-type: inline-size` only on fixed/grid-bounded containers (`.superapp-main`, `.sp-deck-panel`), and `content-visibility: auto` on card feeds.
5. **Origin Trial Policy (WebMCP):** Experimental Origin Trial features such as Chrome `webmcp` (`declarative-webmcp` / `document-modelcontext`) require explicit project opt-in before implementation (`npx modern-web-guidance@latest set-allow-origin-trials`).
