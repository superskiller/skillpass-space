# ADR 0001 — Modular Workspace Architecture, Feature Slices & Typed Contracts

- **Status:** Accepted (Incremental Rollout)
- **Date:** 2026-12-12

## Context

`SkillPass Space` exceeds 135k LOC across TypeScript/React (`apps/commander-ui`) and Rust (`crates/*`). Several files (`App.tsx`, `superapp.css`, `filepass-daemon/src/lib.rs`, `types/api.ts`) concentrate too many domains in single translation units, slowing down navigation, increasing regression risk, and bloating initial JS bundles.

## Decision

1. **Feature-Slice Module Boundaries:** New `*Pass` modules and refactored views live under feature slices (`ui`, `hooks`, `api`, `styles`, `tests`) rather than adding state into `App.tsx` or global selectors into `superapp.css`.
2. **Shareable Packages for Web (`app.skillpass.space`) & Desktop/Mobile:** Keep `@skillpass/space-chrome` (chrome shell) and `@skillpass/pass-sdk` (capability & PassBridge contract) free of direct Tauri API imports so identical UI shells run inside browsers, iframes, and Tauri WebViews.
3. **Incremental Daemon Split (`crates/filepass-daemon`):** Carve domain modules out of `src/lib.rs` cleanly (`diagnostics`, `agents`, `mcp`, then `routes/*`) using `axum::Router::merge`.
4. **Target Typed Bridge:** Gradually generate Rust IPC/HTTP DTOs for TypeScript (`ts-rs` or `specta`) to eliminate drift against `src/types/api.ts`, and introduce `Zustand` + `TanStack Query` incrementally when extracting state out of `App.tsx`.
5. **Bundle Hygiene:** Keep non-default locale dictionaries (`de`, `es`, `tr`, `ro`, `sk`, `sr`) lazy-loaded via dynamic `import()` and split vendor runtimes cleanly in Vite (`index-*.js < 1.2 MB`).
