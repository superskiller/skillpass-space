# ADR 0003 — Defense-in-Depth Security, Tauri CSP & Versioned SQLite Migrations

- **Status:** Accepted
- **Date:** 2026-12-12

## Security & Resilience Rules

1. **Strict Tauri Content Security Policy (CSP):** `src-tauri/tauri.conf.json` MUST define an explicit CSP (`object-src 'none'`, `base-uri 'self'`, `script-src 'self' 'wasm-unsafe-eval'`, scoped `connect-src` allowlist). Setting `"csp": null` is forbidden and fails CI (`npm run verify:store` and `npm run test:unit`).
2. **Scoped Frame Bridge (`PassBridge`):** Embedded web frames and Marketplace views receive only `{ version, permissions: ["ui:read"] }` via `postMessage` — never tokens, vault secrets, or arbitrary host paths.
3. **Structured Secret Redaction (`filepass-daemon::diagnostics`):** Any diagnostic dump or telemetry export MUST scrub keys containing `token`, `secret`, `password`, `api_key`, `authorization`, or `credential` before serialization.
4. **Versioned SQLite Migrations (`filepass-vault::migrations`):** Schema upgrades in `catalog.db` MUST increment `CURRENT_SCHEMA_VERSION` using `PRAGMA user_version` and create a `.pre-v{N}.bak` safety copy whenever migrating an existing non-zero schema version.
5. **Installer Diet Roadmap (26 MB ONNX WASM):** Keep local Whisper dictation worker (`ort-wasm-*.wasm`) isolated from initial UI startup; move to on-demand cached download / OS speech integration when trimming base store installer footprints.
