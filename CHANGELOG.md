# SkillPass Space — Változásnapló / Changelog

Minden új verzió külön kiadásként jelenik meg szekvenciális verziószámmal (`v2.0.1`, `v2.0.2`, `v2.0.3`, ...), így a *Beállítások → Frissítések* fülön bármikor áttekinthető a fejlesztési történet és egy kattintással visszaállhatsz egy korábbi verzióra.

---

## [2.63.0] - 2027-01-02

### TalkPass TF.js 2.0 Smart Composer & Agents (M1) + LivePass Webinar/Meeting Module (M2)
- **TalkPass smart-quote-safe parser & TF.js 2.0 (`talkIntentTf.ts`, `TalkPassView.tsx`):**
  - Fixed macOS typographic quotes (`“”„«»`) so `+"SkillPass Space APP” #TalkPass` cleanly parses two separate tokens (`+` project and `#` task) without bleeding across sigils.
  - Upgraded on-device TensorFlow.js classifier from 5 to **8 intent classes** (`append_to_task`, `edit_task`, `create_task`, `create_project`, `create_project_and_task`, `assign_task`, `invoke_agent`, `general_chat`) plus `rankEntitiesWithTf` cosine similarity matching (`tf.matMul`) and HU/EN due-date / priority / status slot extraction.
  - Eliminated premature DB mutation on autocomplete click and eliminated overlapping popover/TF.js cards; introduced a unified 4-mode action bar (**Append / Edit / New task / Mention only**) with explicit HITL agent approval toggle.
  - Added 1-click **LivePass** launch button directly inside the TalkPass header.
- **LivePass standalone module (`LivePassView.tsx`, `livepassHelpers.ts`, `filepass-vault`, `filepass-daemon`):**
  - Added `livepass_rooms` table, CRUD methods, and `rotate_livepass_invite_hash` (256-bit CSPRNG token; SHA-256 hash stored only).
  - Added 5 non-overlapping daemon routes under `/api/livepass/rooms*` (verified by `daemon_router_builds_without_overlapping_routes` and static Axum collision check).
  - Full Design Kit v4 module with Live Stage (Hybrid P2P + `live.skillpass.space` LiveKit SFU adapter, Screen Share + Presenter PiP, Lobby, Raise Hand, Reactions, Recording), Rooms & Scheduling (guest link with no app install required), Audience Q&A / Polls / Shared Whiteboard, and Server/Security tab.
- **M3 (`live.skillpass.space` server & browser portal):** Complete specification written to `specification/LIVEPASS_MASTER_SPEC_AND_RESEARCH.md` and handed off via Session Bus (`MSG-20270102-001`) to `web` (`5515d2dc-d14b-4c01-a2ce-0ffc14aaaf13`).

---

## [2.62.1] - 2027-01-02

### Hotfix: Eliminate Axum Startup Crash on Duplicate Trash Route
- **Moved Global Entity Trash endpoints to `/api/sync/entity-trash*`:** Resolved a fatal runtime panic in `crates/filepass-daemon/src/lib.rs` (`Overlapping method route. Handler for POST /api/sync/trash/restore already exists`) that caused macOS `v2.62.0` builds to abort immediately on launch (`SIGABRT` via `NSAppleEventManager` → `objc_exception_rethrow`).
- **Preserved legacy P2P folder sync Trash restore:** Kept `POST /api/sync/trash/restore` (`sync_restore_trash_handler` / `api.syncRestoreTrash`) intact for full backward compatibility.
- **Added regression guards:** Added `daemon_router_builds_without_overlapping_routes` (`start_daemon` boot + HTTP 200 smoke test on `/api/sync/coordinator/status` and `/api/sync/entity-trash`) and a static duplicate `(method, path)` Axum route checker in `test-core.unit.mjs`.

---

## [2.62.0] - 2026-12-31

### Unified Cloud Sync Coordinator, Global Synced Trash (`Kuka`) & Unlimited Chunked RecordPass
- **Universal `sync_tombstones` & Global Trash (`crates/filepass-vault/src/suite.rs`, `superapp.rs`, `recordpass.rs`):**
  - Eliminates deleted note/entity resurrection during cloud pulls by recording tombstones across Notes, Projects, Tasks, Talk channels, Remote hosts, Contacts, Tickets, Agents, Clipboard items, Automations, and RecordPass notes/meetings/dictionary entries.
  - Upgraded `export_superapp_snapshot` / `import_superapp_snapshot` with Phase 1 (tombstones applied first) → Phase 2 (LWW entities guarded against tombstones) and RecordPass snapshot sync.
  - Added list / restore / purge / empty Trash APIs.
- **Single-flight Daemon Sync Coordinator (`crates/filepass-daemon/src/sync_coordinator.rs`, `lib.rs`, `recordpass.rs`):**
  - Debounced auto-push (`1200 ms`), background pull loop (`45 s` idle / `15 s` backoff up to `120 s`), ETag `If-None-Match` `304` fast pull, `412` conflict retry (up to 3 attempts), and 6 new routes under `/api/sync/coordinator/*` and `/api/sync/trash*`.
  - Wired RecordPass dictionary/note handlers into `schedule_superapp_cloud_sync`.
- **Global Trash UI & Coordinator Status (`SpaceSyncCenter.tsx`, `NotesPassView.tsx`, `AppTopbar.tsx`, `App.tsx`):**
  - Added live Coordinator status + 1-click **"Teljes szinkron most"** + **"Közös Kuka"** panel in `SpaceSyncCenter`.
  - Added **`Kuka (N)`** toolbar pill, Trash grid view, Restore / Delete forever / Empty Trash controls, and `"skillpass-sync-updated"` auto-refresh in `NotesPassView` (switched autosave push to `runSyncCoordinator`).
  - Added 30 s + focus `getSyncCoordinatorStatus()` polling and live status cues on `AppTopbar`'s sync pill.
- **Unlimited Chunked RecordPass + Draggable Background Pill (`macos_speech.m`, `recordpass_native.rs`, `whisperDictation.ts`, `RecordOverlayPill.tsx`, `RecordPassView.tsx`, `AppTopbar.tsx`, `App.tsx`):**
  - Added `max_recording_minutes` (default `0` = unlimited) and `chunk_interval_sec` (default `60 s`) with continuous `AVAudioEngine` segment draining (`sp_macos_audio_drain_wav`, `60 min`/segment cap, `g_paused`) and incremental Vault persistence.
  - Added draggable floating overlay pill (`core:window:allow-start-dragging`, preserves dragged position), Pause/Resume, Minimize-to-background, persistent shared controller across tab/app switches, compact pulsing `REC` pill in `AppTopbar`, and persistent bottom REC bar while actively recording.

---

## [2.61.0] - 2026-12-31

### RecordPass v2 Refactor (Native CoreAudio Capture, Adaptive VAD, 1-Click HD Setup & Opt-in Cloud Pro BYOK)
- **Native macOS CoreAudio `AVAudioEngine` capture (`macos_speech.m`, `recordpass_native.rs`, `build.rs`):**
  - Captures crisp 16 kHz mono float32 directly from CoreAudio via `AVAudioEngine` + `AVAudioConverter` (bypasses quiet WKWebView `ScriptProcessorNode`), with live RMS metering (`get_native_mic_level`), microphone selector dropdown, and `140 ms` post-chime delay so start beeps are never transcribed.
- **Adaptive VAD & boosted soft-limited normalization (`recordpassHelpers.ts`, `crates/filepass-vault/src/recordpass.rs`):**
  - Lowered default VAD threshold `0.012 → 0.004` (with one-time `migration_vad_v2610`), added adaptive peak-relative gating (`280 ms` padding), quiet-recording fallback instead of dropping speech, DC-offset removal + up to `24×` soft-limited gain, and `decodeWavBase64ToPcm16k`.
- **1-Click Hungarian HD Engine Banner & Apple Speech Server Opt-in (`RecordPassView.tsx`, `RecordOverlayPill.tsx`):**
  - Main Dictation tab displays a real **Active ASR Engine** KPI card, 14-bar responsive audio level meter, and an actionable 1-click upgrade banner when running in low-accuracy `whisper-base` WASM fallback mode.
  - Added opt-in **Apple system dictation fallback** (`macos_speech_allow_server`, OFF by default) and `open_dictation_settings()` button.
- **Opt-in Cloud Pro BYOK ASR (`POST /api/recordpass/transcribe-cloud`):**
  - Supports user-supplied keys for **Groq** (`whisper-large-v3-turbo`), **OpenAI** (`gpt-4o-transcribe`), **Gemini** (`gemini-2.5-flash`), and **ElevenLabs** (`scribe_v1`) with pure-Rust multipart builder, strict HTTPS allowlist, model sanitizer, `__KEEP__` sentinel redaction, and export key clearing.

---

## [2.60.0] - 2026-12-30

### Hybrid RecordPass Engine (Apple Speech + Native `whisper.cpp` Metal/AVX2 + Local Ollama QA) & In-App `<textarea>` Continuation
- **In-app `<textarea>` / `<input>` / `[contenteditable]` cursor tracking (`recordpassInsert.ts`, `recordpass_native.rs`, `App.tsx`):**
  - Continuously remembers the last focused editable element and caret selection inside the `main` window so clicking the Orb mic button or pressing `⌥⇧D` continues dictating right inside **NotesPass** (and every other module) instead of creating a duplicate note.
  - Uses native React value setter + `input`/`change` events with `smartJoinInsertedText` spacing and ACK-verified IPC (`insert_text_in_main_window` / `ack_recordpass_inapp_insert`).
- **Sub-millisecond macOS `AXUIElement` + On-Device `Speech.framework` (`macos_speech.m`, `build.rs`, `Info.plist`):**
  - Compiled dual-arch (`arm64`/`x86_64`) via system `clang` (zero extra Rust crates / pure-Rust lockfile preserved).
  - Probes external app focus editability in `< 1 ms` via `AXUIElementCopyAttributeValue` and treats unknown Chromium/WKWebView roles cleanly so auto-paste works reliably outside desktop shells.
  - Supports fully offline `SFSpeechRecognizer` (`requiresOnDeviceRecognition = YES`, `addsPunctuation = YES`, `contextualStrings` from RecordPass dictionary) whenever the macOS language pack is installed.
- **Cross-platform Native `whisper.cpp` (Metal / AVX2) & Model Downloader (`crates/filepass-daemon/src/recordpass.rs`):**
  - Added `/api/recordpass/transcribe-native`, `/api/recordpass/native-model/download`, `/api/recordpass/native-model/progress`, and `/api/recordpass/native-engine/install` (1-click Homebrew `whisper-cpp` install on macOS).
  - Injects RecordPass dictionary + active field context via `build_asr_initial_prompt` (`<= 220` chars UTF-8 safe).
  - Allowlisted GGML models: `ggml-large-v3-turbo-q5_0.bin` (574 MB, recommended for Hungarian), `ggml-small-q5_1.bin` (190 MB), `ggml-base-q5_1.bin` (60 MB). Checks sovereign EU Cosmos mirror first with explicit opt-in fallback.
- **Automatic Local Ollama Hungarian/Multilingual QA Post-Processing (`filepass-vault` + `filepass-daemon`):**
  - Automatically cleans punctuation, grammar, suffixes, filler words, and self-corrections when local Ollama is running (`127.0.0.1:11434`, `temperature: 0.0`, `5 s` timeout).
  - Protected by deterministic `validate_qa_polish_output` anti-drift guard rejecting empty replies, chatty meta-commentary, or drastic word-count drift (`< 50%` or `> 145% + 4 words`).

---

## [2.59.3] - 2026-12-30

### NotesPass Modal Editor Collapse Fix & RecordPass Overlay / DSP / Whisper Refactor
- **NotesPass modal textarea collapse fix (`design-kit.css`, `superapp.css`):** Excluded `.keep-modal-editor-textarea` from generic `:is(..., .modal-box) textarea` and `.modal-box textarea` overrides (`min-height: 76px`) and enforced full-height flex sizing (`flex: 1 1 auto; min-height: 280px; height: 100%;`) inside `.keep-modal-canvas` and `.keep-modal-split-grid`.
- **RecordPass overlay ACL & re-trigger lifecycle (`capabilities/default.json`, `recordpass_native.rs`, `lib.rs`, `RecordOverlayPill.tsx`):**
  - Added `"record-overlay"` to `capabilities/default.json` `windows` so Tauri IPC/events work inside the floating overlay window (previously blocked silently by ACL, breaking re-triggers).
  - Added `PENDING_OVERLAY_TRIGGER` + `take_pending_record_overlay_trigger` command so first launch reliably receives focused app context (`app_name`, `has_focused_text_input`) without event race conditions, and subsequent triggers emit directly to `win.emit("recordpass-overlay-trigger", payload)`.
  - Made the left mic status dot clickable to start/retry or stop dictation directly from the pill.
- **RecordPass audio DSP, Whisper speed, Hungarian accuracy & anti-hallucination (`recordpassHelpers.ts`, `whisperDictation.ts`, `whisperWorker.ts`, `filepass-vault`):**
  - Added triangular-weighted anti-aliased downsampler (`downsampleTo16kAntiAliased`) eliminating 48 kHz → 16 kHz aliasing distortion, DC-removal/gain normalizer (`normalizeSpeechPcm`), and deterministic loop guard (`collapseRepetitionLoop`).
  - Configured `AudioContext({ sampleRate: 16000 })` (with fallback + `ctx.resume()`), zeroed output buffer, and routed `ScriptProcessorNode` through a muted `GainNode(0)` to prevent echo/feedback.
  - Added background model pre-warming (`preloadBackground`) during recording without clobbering `phase === "recording"`.
  - Tuned Whisper decoding for CPU speed and zero repetition loops (`return_timestamps: false`, `no_repeat_ngram_size: 4`, `repetition_penalty: 1.15`, dynamic `max_new_tokens`, chunking only above `28 s`).
  - Upgraded default model from `Xenova/whisper-tiny` to `onnx-community/whisper-base` across Rust & UI, with an idempotent one-time Vault migration (`migration_whisper_base_v2593`).

---

## [2.59.2] - 2026-12-29

### RecordPass macOS WASM Backend Fix, Freeze Prevention & NotesPass Auto-Save
- **Fix `no available backend found. ERR: [wasm]` on macOS (`whisperWorker.ts`, `tauri.conf.json`, `public/ort/`):**
  - Bundled the 24 KB `ort-wasm-simd-threaded.mjs` ES module glue locally under `apps/commander-ui/public/ort/` (served from `'self'`, CSP-compliant) while streaming the 14 MB `ort-wasm-simd-threaded.wasm` binary from the sovereign EU Cosmos mirror (`https://models.skillpass.space/transformers/4.3.2/dist/`).
  - Explicitly pinned `wasmPaths: { mjs, wasm }` to the non-asyncify artifact (avoiding the missing `.asyncify.wasm` HTTP 404 in `@huggingface/transformers@4.3.2`), with `proxy = false` and `numThreads = 1`.
  - Updated `script-src` in `tauri.conf.json` to `'self' 'wasm-unsafe-eval' blob:`.
- **Freeze & hang elimination (`whisperDictation.ts`, `RecordOverlayPill.tsx`, `recordpass_native.rs`):**
  - Added worker `onerror` / `onmessageerror` handlers plus `90 s` (`LOAD`) and `45 s` (`TRANSCRIBE`) timeouts with clean worker termination/reset and promise rejection.
  - Mounted the `RecordOverlayPill` controller and `recordpass-overlay-trigger` listener exactly once (`[]`) using refs so re-renders never recreate the worker or deadlock `busyRef`.
  - Added `macos_run_static_osascript_timeout` (650 ms polling `try_wait()` with kill+reap) and moved `capture_focused_app_context` onto `tokio::task::spawn_blocking` inside `toggle_record_overlay`.
- **Automatic & manual `NotesPass` saving (`recordpass_native.rs`, `RecordOverlayPill.tsx`, `RecordPassView.tsx`, `recordpassHelpers.ts`):**
  - Added `has_focused_text_input` and `focused_role` detection on macOS (`AXFocusedUIElement` role check excluding Finder/Dock/loginwindow) and Windows (`GetGUIThreadInfo` caret check).
  - When no text input field is focused (or `auto_paste` is disabled or paste fails), `RecordOverlayPill` automatically saves the transcription as a new `NotesPass` note (label `recordpass`, concise 1-line title via `makeNotesPassTitle`) and copies it to the clipboard.
  - Added explicit `StickyNote` save-to-`NotesPass` buttons in the floating overlay pill (widened to `412 × 76`) during recording/completion, in the Quick Dictation composer, and on every History card in `RecordPassView`.

---

## [2.59.1] - 2026-12-29

### SpaceDeck Companion Column Full Height & Governance Companion Visibility Split
- **Governance separation in UI shell (`isGovernanceCompanionApp`):** `GovPass`, `LegalPass`, `ISOPass`, `NISPass`, and `PrivacyPass` are now automatically hidden from the open-source `SkillPass Space Modulok (*Pass)` grid, sidebar (`AppRail`), `EcosystemSwitcher`, Command Palette, and Mobile Drawer whenever the separate closed-source `Governance` companion app (`superskiller/governance`) is not connected via `GovConnector`. The lightweight `Base Safety Floor` remains active inside core.
- **SpaceDeck middle column full height (`space-deck.css`):** Removed the artificial `max-height: 340px` cap on `.sp-deck-companion-list` so `GÉPEN LÉVŐ ALKALMAZÁSOK` stretches cleanly down to the bottom of the dropdown drawer alongside Columns 1 and 3.
- **Canonical 10-app companion fallback (`SpaceDeckDrawer.tsx`):** Updated `fallbackCompanions` to all 10 canonical slugs (`ai-creative-agency`, `vpe`, `sqe`, `cjm`, `cmn`, `aisentinel`, `smm`, `aibuilder`, `aibizdev`, `governance`).

---

## [2.59.0] - 2026-12-29

### RecordPass — CPU-First Local Dictation Anywhere, Polish, Dictionary, Scratchpad, Meetings & Local MCP
- **New `RecordPass` module (`recordpass`)** implementing full Wispr Flow parity with zero cloud dependency by default:
  - **Low-resource CPU Whisper WASM engine (`q8`, `numThreads = 1`):** `Xenova/whisper-tiny` default (~40 MB disk / ~120 MB RAM), optional `whisper-base` & `whisper-small`, **VAD silence trimming** (`trimSilenceAndDetectSpeech`), **5-min idle RAM unload** (`UNLOAD`), **15 s chunked Meeting Recorder** (`ChunkedPcm16kRecorder` + optional system audio mix), 30 Whisper languages, and Web Audio cues.
  - **Cross-platform "Dictate Anywhere" & Global Polish:** Floating non-focus-stealing pill (`record-overlay`), global hotkeys (**`⌥⇧D` / `Alt+Shift+D`** toggle-start/stop & auto-paste, **`⌥⇧P` / `Alt+Shift+P`** polish selection), SkillPass Orb mic button, system tray entry, `AXIsProcessTrusted` check, System Settings deep links, and injection-safe stdin-piped clipboard/paste (`pbcopy`/`wl-copy`/`xclip` + Win32 `SetClipboardData`/`SendInput`).
  - **SQLCipher Data Model (`crates/filepass-vault/src/recordpass.rs`):** 10 encrypted tables (`recordpass_history`, `recordpass_polish`, `recordpass_dictionary`, `recordpass_notes`, `recordpass_note_versions`, `recordpass_meetings`, `recordpass_meeting_versions`, `recordpass_links`, `recordpass_calendar_events`, `recordpass_settings`) plus pure-Rust formatter, spoken punctuation/newline commands, dictionary/snippets expander, local Polish, meeting summary/action-item extractor, and RFC 5545 `.ics` parser.
  - **REST API & Local MCP (`crates/filepass-daemon/src/recordpass.rs`, `mcp.rs`):** Full `/api/recordpass/*` endpoints with BLAKE3 `audit_chain` logging, `NotesPass` export bridge, 8 local SQLCipher MCP tools, `recordpass://note/<id>` & `recordpass://meeting/<id>` resources, and unconditional HITL hard-block (`RECORDPASS_MCP_FORBIDDEN_CAPTURE`) for AI-initiated recording/pasting.
  - **Design Kit v4 UI (`RecordPassView.tsx`, `RecordOverlayPill.tsx`, `recordpass.css`)** across all 7 tabs, 3-step setup wizard, light/dark themes, and 30-language i18n.

---

## [2.58.2] - 2026-12-28

### Final Canonical Module Slugs & `legacy_slugs` Backward-Compatibility Aliases (`MSG-20261228-034-APP`)
- Updated `COMPANION_CATALOG`, `module_manager.rs`, and `gov_connector.rs` to the 10 canonical repo/module slugs: `ai-creative-agency`, `vpe`, `sqe`, `cjm`, `cmn`, `aisentinel`, `smm`, `aibuilder`, `aibizdev`, `governance`.
- Added `legacy_slugs` alias resolution (`bizdevpass→aibizdev`, `govpass→governance`, `vpe-studio→vpe`, `cmn-studio→cmn`, `aibuilder-studio→aibuilder`, `cjm-guru→cjm`, `everengine→ai-creative-agency`, `squeezy-smm→smm`) so existing installations remain 100% compatible.

---

## [2.58.1] - 2026-12-28

### Security Hotfix (`MSG-20261228-023-SECURITY` — All 3 `P3` Audit Findings Fixed)
- **`P0` (`module_manager.rs`):** Removed caller-supplied `ed25519_pubkey_b64` and `min_revocation_epoch` from `install` and `verify-launch` endpoints; pinned compile-time `SKILLPASS_ROOT_ED25519_PUBKEY_B64` (fail-closed `HTTP 503 PINNED_ROOT_KEY_MISSING` when unset) and added local `0o600` monotonic high-water mark (`module-revocation-epochs.json`).
- **`P1` (`module_manager.rs`):** Added strict slug allowlist `^[a-z0-9][a-z0-9-]{0,63}$` on all module endpoints (`download-ticket`, `install`, `verify-launch`) and rejected future `issued_at_sec > now + 300s` clock-skew bypasses.
- **`P1` (`gov_connector.rs`):** Replaced `starts_with("http://127.0.0.1:")` with strict `url::Url::parse` validation rejecting `@` userinfo bypasses (`http://127.0.0.1:4790@evil.example`) on both config save and runtime evaluate.

---

## [2.58.0] - 2026-12-28

### `P3` — Dynamic Companion Module Manager (`Ed25519` + `7d` Offline Grace) & `GovernanceConnector` (`L-MOD-2`)
- **Dynamic Module Manager (`crates/filepass-daemon/src/module_manager.rs`)**:
  - Added signed dynamic catalog cache (`~/.config/skillpass/module-catalog.cache.json`, `0o600` at creation) with fallback to the built-in 10-app catalog (`bizdevpass` & `govpass` registered as external closed companions — **0 bytes** of closed companion code in this public repository!).
  - Added `/api/v1/modules/entitlements`, `/api/v1/modules/{slug}/download-ticket`, `/api/v1/modules/{slug}/install` (`SHA-256` + `Ed25519` verification via `ed25519-dalek`; immediate temp-file deletion on mismatch), and `/api/v1/modules/{slug}/verify-launch` (`7-day` offline grace + `revocation_epoch` check).
  - **`SP_STORE_BUILD` (`Apple 3.1.1` / `MSG-20261228-020-APP`):** hides uninstalled paid/closed modules, disables download-ticket & install endpoints (`HTTP 403 SP_STORE_BUILD_FORBIDDEN`), zero prices/external download copy.
  - **Anti-lock-in:** revocation/expiry never deletes user local files.
- **Thin `GovernanceConnector` (`crates/filepass-daemon/src/gov_connector.rs`, `L-MOD-2`)**:
  - `base_safety_floor` (Art. 50, A5 prohibited stop, P3/P4 external egress block, CAS human approval) always active even without `GovPass` companion.
  - Configurable `fail_mode`: `base_floor` (default, visible status banner in `SpaceDeckDrawer` & `GovPassView`) or `strict_lock` (`400 ms` fail-closed `HTTP 503`).
- **Companion Shell Hardening (`companion_shell.rs`)**:
  - Upgraded `atomic_write_json` to `OpenOptionsExt::mode(0o600)` at creation (zero TOCTOU window).
- **Security Refinement (`MSG-20261228-013-SECURITY`)**:
  - Switched `swarm_s1.rs::is_sensitive_routing_label` to Unicode `to_lowercase()` (catches uppercase `"ÜTTV"`/`"EÜAK"`) with token-boundary matching for short acronyms (`p3`, `p4`, `d3`, `nda`, `hpt`).
- **30-Language i18n**: Synced 5 new P3 phrases across all 28 non-HU/EN locales (`6333` AST phrases, `0` HU leaks, `0` stray literals).

---

## [2.57.0] - 2026-12-28

### `S1` — QueuePass VRAM Scheduler (`P0–P3`), `SEC-Q1..Q3` / `L-MOD-6` & TalkPass↔ProjectPass Swarm `M5`
- **QueuePass VRAM-Aware Local Compute Scheduler (`local_scheduler.rs`, `swarm_s1.rs`, `QueuePassView.tsx`)**:
  - Added `local_compute_queue_slots`, explicit `num_ctx > 0` admission control (`Safety_Margin >= 2048 MB`), 4-tier priority queue (`P0_RESUMED_ESCALATION > P1_INTERACTIVE_TALKPASS > P2_ACTIVE_AGENT_TASK > P3_RACE_PIPELINE_BATCH`), `0-GPU Pause` release on `awaiting_human`, thermal throttle badge, and 1-click `[Prioritás emelése]`, `[Átküldés másik gépre]`, and `[Szüneteltetés]` controls.
- **Security & Legal Guardrails (`SEC-Q1..Q3`, `L-MOD-4`, `L-MOD-6`)**:
  - Removed `&workers[0]` fail-open fallback in `suite.rs` dispatch/execute handlers (now returns `HTTP 503` fail-closed when no eligible worker exists).
  - Strictly restricted `P3/P4`, `D3/NDA`, `local_only`, and `sector:*` jobs to `own_machines` (`trust_tier <= 1`) in both `suite.rs` and `local_scheduler.rs`.
  - Enforced AI-only `agent_category_ratings` (`L-MOD-4` / `Mt. 11/A. §`): human escalation reassignment never touches ratings and human IDs are rejected with `HTTP 422`.
- **TalkPass ↔ ProjectPass Swarm `M5` (`swarm_m5.rs`, `talkIntentTf.ts`, `TalkPassView.tsx`, `InteractiveDecisionCard.tsx`, `CompletionReceiptCard.tsx`, `ProjectPassView.tsx`)**:
  - Added deterministic slash-command parser (`/task`, `/edit`, `/assign`, `/handoff`), `"Csak emberi döntések"` filter pill, 1-click `[+ Feladat]` / `[Módosítás]` message actions, `[Átadás másik embernek]` escalation handoff, 3-step SHA-256 delivery (`stored → received → completed`), 15m `Lane Claim Lease` heartbeat & sweep, `MAX_FILES_PER_PR = 15` & version-file guardrail helper, cross-model review (`Author Family ≠ Reviewer Family`), honest `tests_written_awaiting_approval` badge, `[Hiba → Új kártya]`, and 6-step `Zero-to-Kanban` Project Import Wizard (`ecc_shield` secret scan + private-by-default).
- **30-Language i18n**: Synced 42 new S1 phrases across all 28 non-HU/EN locales (`6328` AST phrases, `0` HU leaks, `0` stray literals).

---

## [2.56.0] - 2026-12-27

### SkillPass Compliance & Governance Suite — Full MVP 2 + MVP 3 + MVP 4 (`OpenAPI v3.1` 100%)
- **MVP 2 — 11-Step Fail-Closed Runtime Harness & 9-Scope Kill Switch (`crates/filepass-daemon/src/gov/runtime.rs`, `red_bin.rs`)**:
  - Added `/api/v1/gov/runtime/evaluate` implementing immutable Passport hash verification, active Kill Switch check (`TERMINATE`), `A5`/`prohibited` hard stop, `ecc_shield` **Monotonic Guard**, Art. 5 / `2026-12-02` Digital Omnibus red-stop, `Intent Gate` egress policy, `OWASP ASI07` token attenuation, `OWASP ASI05` `code_execution` sandbox enforcement, `Rev3`/`Rev4`/`A4` human approval gate, and BLAKE3-chained `gov_runtime_audit_events`.
  - Added `/api/v1/gov/runtime/kill-switch` (all 9 scopes: `single_run`, `single_action`, `single_integration`, `single_agent`, `agent_version`, `workflow`, `model`, `vendor`, `organization`) wired to `ActiveHarnessRegistry::kill_matching`, `vault.update_agent_control_session_status`, and `agents.rs::dispatch_agent_session_core`.
  - Added `PATCH /api/v1/gov/red-bin/{id}` for RCA/CAPA workflows while keeping `allow_training_use = 0` strictly enforced at the SQLCipher layer.
- **MVP 3 — `ISOPass`, `NISPass`, `PrivacyPass` & `LegalPass` Art. 4 / Commercial Guardrails**:
  - **`ISOPass` (`/api/v1/gov/iso/{soa,audits,auditor-room}`):** Auto-seeded live ISO/IEC 42001/27001/23894 & NIST AI RMF Statement of Applicability, internal audit & CAPA tracking, and strictly `read_only = 1` time-boxed Auditor Rooms.
  - **`NISPass` (`/api/v1/gov/incidents`, `/nis/{scope,sbom}`):** Parallel `NIS2` (`24h` + phone / `72h` / `1m`), `CRA Art. 14` (`24h`/`72h`/`14d`), `GDPR 72h`, `AI Act Art. 73`, and `DORA` countdown clocks, 1-click *Téves feltöltés Elsősegély* 6-step containment checklist (`auto_submitted = 0` always), NIS2/CRA/DORA scope assessments, and CycloneDX 1.5 SBOM + MCP hash pin (`OWASP ASI04`).
  - **`PrivacyPass` (`/api/v1/gov/privacy/{ropa,dpia,dsar,reid-test}`):** GDPR Art. 30 ROPA, DPIA/LIA/TIA, DSAR 1+2 month clock with live 7-surface cascade check (`crm`, `brain_index`, `preview`, `cache`, `log`, `backup`, `art19_recipients`), and local EDPB 28/2024 k-anonymity re-identification risk tester.
  - **`LegalPass` Extensions (`/api/v1/gov/literacy`, `/legal/commercial-check`):** Server-graded 6-scenario EU AI Act Art. 4 *Zárópróba* (80% threshold) and commercial/consumer law checker (`Tpvt.`, `45/2014`, `Grt.`, `Fttv.`, `Art. 5(1)(f)` workplace emotion/HR hard ban).
- **MVP 4 — `AIBOS Control Tower` (`crates/filepass-daemon/src/gov/control_tower.rs`)**:
  - Added Board Pack / U27 / Cross-Matrix export (`JSON` & pure-Rust `PDF`), `Shadow AI` (`AGGREGATED_ANONYMIZED` default; `HTTP 403 gov_mt11a_required` for individual view without `Mt. 11/A. §` notice), Vendors & Change Notice Impact Graph, `V = P×A×Q×R - C` Business Value Scorecards (strictly separating estimated hours saved vs. realized cash EUR), AI Governance Committee meetings, and metadata-only ZK sync delta (`raw_prompts_included: false`).
- **UI & 30-Language i18n**: Registered `isopass`, `nispass`, and `privacypass` as full Design Kit v4 modules + added `Control Tower` and `AI Red Bin` tabs to `MonitorPassView` and `literacy`/`commercial` tabs to `LegalPassView`, localized across all 30 languages.

---

## [2.48.0] - 2026-12-26

### CleanPass v2 Pro — Contents-Only Safe Cleaning, Lock/Age/TOCTOU Guardrails, Dry-Run Simulator & Integrated Trash Manager
- **Contents-Only Safe Cleaning (`crates/filepass-daemon/src/cleanpass.rs`)**:
  - Switched all container targets (`~/Library/Logs`, `node_modules/`, `target/`, `.next/`, `.turbo/`, `.vite/`, `.pytest_cache/`, global dev caches, browser caches, `updates/versions`) to `clean_scope = "contents_only"` — keeping parent folders, ACLs, and `.localized` markers intact while cleaning only inner children.
  - Added symlink-safe read-only permission normalization (`make_tree_writable_no_follow`) so `0444`/`0555` files inside `node_modules`/`.cargo` and Trash delete/empty cleanly without `Permission denied`.
  - Added bounded open-handle detection (`lsof -F pc -- <path>`, 350 ms timeout, no shell), running dev-tool detection (`node`/`cargo`/`rustc`/`xcodebuild`/`gradle`/`java`/`docker`), 10-minute active-log age guard (`min_age_secs = 600`), expanded protected-path guardrails (`Containers`, `Group Containers`, `Keychains`, `Preferences`, `Application Support/SkillPass`), and symlink/TOCTOU ancestor checks (`has_symlink_component`).
  - Elevated Firefox `places.sqlite` (bookmarks + history) to **`high`** risk.
- **Integrated Trash Manager & Honest Space Reporting (`GET /api/cleanpass/trash`, `POST /api/cleanpass/trash/empty`, `POST /api/cleanpass/trash/restore`)**:
  - Added full **`Kuka` (Trash)** tab inspecting OS Trash + SkillPass staging trash with macOS Full Disk Access hints, open-handle lock badges, **Restore** support (`.sp_meta.json` / `.trashinfo`), **Dry-Run** preview, and read-only bit normalization before emptying.
  - Separated `moved_to_trash_bytes` from `freed_immediately_bytes` so moving items to Trash never falsely reports immediately reclaimed disk space, plus APFS local snapshot notice.
  - Added **`dry_run: true`** simulation mode to both CleanPass execute and Trash empty, bumped legal version to `2026.12-cleanpass-v2`, fixed stale KPI summary recomputation (`cleanpassHelpers.ts`), and added Floating Orb right-side clearance.
- **Tests & 30-Language i18n**: Added 10 backend failure-simulation tests in `cleanpass.rs` + 3 frontend unit tests in `test-core.unit.mjs`, and synced all 30 languages with 0 missing keys / 0 HU leaks / 0 hardcoded JSX.

---

## [2.47.0] - 2026-12-26

### `SP-PQT2` Fast & Hardened Cross-Machine Engine + 3-Lane Async Scheduler + OS Live Index + Multi-Format Archive Pack
- **`SP-PQT2` Wire Protocol (`crates/filepass-sync/src/pq_tunnel.rs`, `remote.rs`)**:
  - Added pure-Rust `lz4_flex` wire compression (`compress_block_v2` / `decompress_block_v2` with strict prepended-size decompression-bomb rejection) and backward-compatible codec negotiation (`lz4` / `deflate`).
  - Added pure-Rust `fastcdc` v2020 content-defined chunking (`compute_fastcdc_file_chunks`) and domain-separated BLAKE3 binary Merkle tree + inclusion proofs (`>90%` chunk reuse after 1-byte insertion).
  - Added SkillPass.ID HMAC-SHA256 Node-Cert pinning helpers (`sign_node_cert` / `verify_node_cert` with expiry & constant-time verification).
- **Hardened `PeerFs` Engine (`crates/filepass-daemon/src/peer_fs.rs`, `lib.rs`)**:
  - Wired `FastCDC` content-hash delta matching + `AssembleFromLocalChunks` local receiver assembly to reuse shifted unchanged chunks without wire transfer.
  - Added direct `peer:// → peer://` delegation (`DelegatedPullFile`) so Machine C pulls directly from Machine B over `SP-PQT2` with automatic fallback.
  - Added **Anti-Ransomware Circuit Breaker** (`PeerRansomwareGuard`, 60s sliding window for remote deletes/overwrites, HTTP 429, BLAKE3 audit event, `GET /api/mesh/security`, `POST /api/mesh/security/reset-breaker`), recoverable OS Trash-first remote delete, cross-platform `verify_no_symlink_in_path` guard, and hash-chained **Chain-of-Custody** receipts (`GET /api/transfers/custody`).
- **Yazi-Inspired 3-Lane Async Transfer Scheduler (`crates/filepass-transfer/src/lib.rs`)**:
  - Partitioned pending items into a folder-spread high-parallelism small-file lane (`<= 4 MiB`) and a sequential per-volume large-file lane (`> 4 MiB`) interleaved so small files finish immediately without stalling behind multi-GB transfers.
- **OS-Native Live Fast Index Watcher (`crates/filepass-daemon/src/file_tools.rs`, `CommandPalette.tsx`)**:
  - Added `notify::RecommendedWatcher` (`FSEvents` / `inotify` / `ReadDirectoryChangesW`) incremental `upsert` / `remove` updates and live badge in `CommandPalette`.
- **Pure-Rust Multi-Format Archive Packing (`crates/filepass-vfs/src/archives.rs`, `lib.rs`, `App.tsx`)**:
  - Added atomic `.part` pure-Rust `pack_any_archive` supporting `.zip`, `.tar.gz`/`.tgz`, `.tar.zst`/`.tzst` (`ruzstd`), and `.7z` (`sevenz-rust2`) with format selector pills in the `Alt+F5` pack modal (zero `zstd-sys` / `bzip2-sys`).
- **30-Language i18n**: Synced and localized all **5,812 AST phrases** across all 30 languages (`0` missing keys, `0` HU leaks, `0` hardcoded JSX).

---

## [2.46.0] - 2026-12-24

### New App: CleanPass (Risk-Tiered Disk Cleaner & Build Artifact Sweeper) + Live Disk Space Fix (`0.0 MB` Bug)
- **Live Disk Space Fix (`crates/filepass-vfs/src/lib.rs`, `crates/filepass-daemon/src/lib.rs`, `SettingsModal.tsx`)**:
  - Fixed the root cause of the `0.0 MB` free-space updater blocker: `list_volumes()` previously prepended a synthetic `"home"` entry with `total_bytes: 0, available_bytes: 0`, which won the longest-prefix match in `available_disk_bytes_for()`.
  - `list_volumes()` now populates real `sysinfo::Disk` totals for `"home"`; `disk_space_info_for()` queries real `sysinfo::Disks` directly (preferring APFS `/System/Volumes/Data` on macOS).
  - Updates tab now shows live available space (GB/MB), a manual **"Szabad hely ellenőrzése"** button, auto-clears stale disk-full errors once `>= 350 MB` is free, and links directly to **CleanPass**.
- **CleanPass Backend (`crates/filepass-daemon/src/cleanpass.rs`)**:
  - Added `/api/cleanpass/disk-status`, `/api/cleanpass/scan`, `/api/cleanpass/execute`, and `/api/cleanpass/history`.
  - Cross-platform risk-tiered scanner: **Safe** (SkillPass update cache/temp, old OS temp/logs/thumbnails), **Build Caches** (Cargo registry/git, npm, pnpm, Yarn, pip, Gradle, Maven, Xcode DerivedData, Homebrew, HuggingFace, plus Kondo/cargo-sweep style project `target/`/`node_modules/`/`.next/`/`.turbo/`/`.vite/`/`.pytest_cache/`), **Browser & Medium** (browser caches, history, stale Downloads installers > 30 days with running-browser lock warnings), and **High Risk** (browser cookies, optional BLAKE3 duplicates, optional > 500 MB large files).
  - Hard safety guardrails: server-side `CleanPassScanStore` (never accepts arbitrary client paths), protected system/user-root/SSH/GPG/SkillPass Vault path blocker, mandatory explicit legal consent (`2026.12-cleanpass-v1`), recoverable **Trash** vs immediate **Permanent delete**, history log (`cleanpass-history.json`), and BLAKE3 `audit_chain` recording.
- **CleanPass Design Kit v4 UI & 30-Language i18n (`CleanPassView.tsx`, `manifest.ts`, `appIcons.tsx`, `AppRail.tsx`, `EcosystemSwitcher.tsx`, `RolePassView.tsx`, `App.tsx`)**:
  - Added full CleanPass module with `<KitWizardStepper />`, live disk progress bar, 4 clickable risk KPI cards, selection presets, running-browser warnings, full legal disclosure, Trash/Permanent mode switch, and History tab.
  - Synced and localized all **5,811 AST phrases** across all **30 languages** (`0` missing keys, `0` HU leaks, `0` hardcoded JSX).

---

## [2.45.0] - 2026-12-24

### Audit Fixes: OS CSPRNG, `peer://` Raw Media/PDF Preview, CoW `reflink` CopyPass, CommandPalette Fast Search & E2E Fix
- **Security & Cross-Machine Media Preview (`crates/filepass-daemon/src/peer_fs.rs`, `lib.rs`)**:
  - Replaced non-CSPRNG ID generator in `peer_fs.rs` (`getrandom_bytes`) with OS CSPRNG via `rand::rng().fill_bytes(out)` (+ unit test).
  - Implemented `peer_vfs_read_raw()` (encrypted `SP-PQT1` chunked `ReadBlock` assembly, 16 MiB cap, MIME hint) and wired `peer://` into `/api/vfs/raw` for remote image/PDF/media preview.
  - Guarded `build_windows_updater_script` with `#[cfg(any(target_os = "windows", test))]` for **zero compiler warnings** on macOS/Linux.
- **Zero-Copy CoW `reflink` Fast Path (`crates/filepass-transfer/Cargo.toml`, `src/lib.rs`)**:
  - Added pure-Rust `reflink-copy = "0.1"` (`MIT OR Apache-2.0`, zero C-FFI) for instant O(1) Copy-on-Write duplication on APFS/Btrfs/XFS/ReFS with atomic backup-swap and seamless fallback to streaming copy (+ unit test).
- **`CommandPalette` Fast Filename Search UI (`apps/commander-ui/src/components/CommandPalette.tsx`, `App.tsx`)**:
  - Wired `GET /api/vfs/fast-search` and `POST /api/vfs/index/refresh` into `CommandPalette` with debounced live search, `All/Files/Folders` filters, index count & timing pill, 1-click refresh, unified keyboard navigation, and 2 quick commands.
  - Synced and localized all **5,745 AST phrases** across all **30 languages** (`0` missing keys, `0` HU leaks, `0` hardcoded JSX).
- **Startup Resilience & `SkillPass CI` `verify:e2e` Fix (`apps/commander-ui/src/App.tsx`)**:
  - Made `api.listVolumes()` fault-tolerant during bootstrap so workspaces always load and localize (resolving the `v2.42.1`+ `zh.Drive` E2E failure; `verify-e2e-smoke.py` now 100% green).
- **CI Reliability (`54300a9`)**:
  - Added max 3-version retention on `gh-pages` in `.github/workflows/release.yml` to prevent `HTTP 500` push overflows.

---

## [2.44.0] - 2026-12-24

### Pure-Rust Multi-Format Archives, OS Trash & Undo, Folder-Spread CopyPass, Shelf, Treemap, Lockers, Fast Search & Offline Converter
- **Pure-Rust Multi-Format Archive VFS & Recoverable Trash (`crates/filepass-vfs/src/archives.rs`, `iso.rs`, `trash_undo.rs`)**:
  - Zero C/C++ `-sys` FFI archive stack (verified zero `zstd-sys`/`bzip2-sys` in both `Cargo.lock` files to protect Android NDK & RPi `arm64` cross-compilation).
  - Added unified browse/preview/extract across `.zip` (with CP852/CP437 legacy non-UTF-8 filename fallback via `oem_cp`), `.tar`/`.tgz`/`.tar.gz`, `.tar.zst`/`.tzst`/`.zst` (`ruzstd`), `.tar.bz2`/`.tbz2`/`.bz2` (`bzip2-rs`), `.7z` (`sevenz-rust2` pure-Rust features), `.rar` (zero-dep Apache-2.0 `rar-codec` RAR4/RAR5), and `.iso` (custom pure-Rust ISO-9660 + Joliet reader) with `safe_archive_rel_path` Zip-Slip protection on every extraction.
  - Added `delete_with_mode` routing desktop deletes to the OS Trash (`trash` crate) and Android/removable mounts to a recoverable staging directory, while keeping `VfsRouter::delete(uris)` backward-compatible.
- **`CopyPass` Folder-Spread Scheduling & Atomic Backup Swap (`crates/filepass-transfer/src/lib.rs`)**:
  - Added `spread_small_file_indices()` round-robin interleaving small files across destination directories inside `run_job()` while preserving original `job.items` indices.
  - Hardened `finalize_temp_to_dest()` with `.filepass-bak-<id>.tmp` backup-swap + rollback so interrupted overwrites never destroy existing destination files.
- **Daemon File Tools (`crates/filepass-daemon/src/file_tools.rs`, `lib.rs`)**:
  - Added persistent Undo Stack (`file-undo-history.json`, max 100 entries) with `GET/POST /api/vfs/undo` reverting `rename`, empty `mkdir`, and `trash_restore`.
  - Added bounded, symlink-safe Squarified Treemap (`POST /api/drives/treemap`), File-Locker Detector (`POST /api/vfs/lockers` via `lsof -F pcn` on macOS/Linux & `sysinfo` on Windows), Fast Local Filename Index (`GET /api/vfs/fast-search`, `POST /api/vfs/index/refresh`), and Offline Pure-Rust File Converter (`POST /api/vfs/convert` for images via `image` + `csv ↔ json ↔ md ↔ txt` via atomic temp+rename).
- **Supply-Chain Policy (`deny.toml`)**:
  - Added `cargo-deny` v2 permissive license allow-list blocking transitive GPL/AGPL crates and RustSec advisories.
- **Design Kit v4 UI & 30-Language i18n (`FileShelfBar.tsx`, `FileConvertModal.tsx`, `DriveTreemapPanel.tsx`, `FileContextMenu.tsx`, `DrivesView.tsx`, `App.tsx`)**:
  - Integrated Trash-default delete (`F8`), permanent delete (`Shift+Delete`), `Ctrl/Cmd+Z` Undo toast/action, multi-folder File Shelf bar, Offline Converter modal, Context Menu actions, and `DrivesView` Treemap tab.
  - Synced and localized all **5,736 AST phrases** across all **30 languages** (`0` missing keys, `0` HU leaks, `0` hardcoded JSX).

---

## [2.43.0] - 2026-12-23

### Native Rust ECC Intelligence, Security & Control-Plane Suite (Waves 1–3)
- **SQLCipher Vault ECC Persistence (`crates/filepass-vault/src/ecc.rs`)**:
  - Added 5 backward-compatible additive SQLCipher tables: `brain_memory_vault` (`ecc.memory.v1` create-only immutable entries with supersession lineage & default `trust: "unreviewed"`), `brain_instincts` (Continuous Learning v2.1 project-scoped instincts with confidence & promotion tracking), `agent_control_sessions` & `agent_session_logs` (monotonic cursor log stream), and `agent_harness_evals` (SHA-256 canonical config evaluation & promotion gate).
- **Native Rust `AgentShield`, Tool Risk Scorer, Control-Plane & Bundle Exchange (`crates/filepass-daemon/src/ecc_shield.rs`, `mcp.rs`)**:
  - 100% local, symlink-safe, budget-bounded (16 MiB / 512 KiB per file) AI config & MCP health scanner detecting hardcoded secrets (redacted previews only), prompt injection, bidi Unicode spoofing, shell metacharacters, overbroad permissions, and untrusted HTTP base URLs — zero Node.js runtime or external cloud telemetry.
  - Deterministic `assess_tool_risk()` wired into `mcp.rs::execute_tool()` with `minimal` / `standard` / `strict` hook profiles and `lean` / `full` context profiles.
  - Added multi-session control-plane API (`start`/`pause`/`resume`/`stop` + monotonic cursor logs), SHA-256 harness eval promotion gate, and AgentShield-gated `SKILL.md` / `agent.yaml` bundle export/import.
- **`BrainPass` Memory Vault v2 & Instincts API (`crates/filepass-daemon/src/ecc_memory.rs`)**:
  - Added `/api/brain/memory` (create, list, supersede, human review) with pre-write secret & bidi blockers (`422`), plus `/api/brain/instincts` (create/merge, reinforce, promote to global/skill, delete, offline deterministic extractor).
- **Design Kit v4 UI & 30-Language i18n (`AgentShieldPanel.tsx`, `BrainMemoryInstinctsPanel.tsx`, `AgentPassView`, `MonitorPassView`, `BrainPassView`, `RolePassView`)**:
  - Added warm-cached, responsive Design Kit v4 panels for AgentShield & MCP health, Hook/Context Profiles & Risk Simulator, Control-Plane & Evals, `SKILL.md` Bundles, Memory Vault v2, and Project-Scoped Instincts.
  - Synced all **5,700 AST phrases** across all **30 languages** (`0` missing keys, `0` HU leaks, `0` hardcoded JSX).

---

## [2.42.3] - 2026-12-22

### Low-Disk-Space Updater Protection (`ENOSPC` / `os error 28` / Windows `112`) & 1-Click Cache Cleanup
- **Backend Disk-Space Guard & Automatic Cleanup (`crates/filepass-daemon/src/lib.rs`)**:
  - Extended `UpdateStatusDto` with `disk_free_bytes` and `update_cache_bytes` (populated via `available_disk_bytes_for()` & `compute_update_cache_bytes()`).
  - Added cross-platform `is_disk_full_io_error()` (POSIX `ENOSPC=28`, Windows `ERROR_DISK_FULL=112` / `39`, `ErrorKind::StorageFull`), `cleanup_update_storage()` (cleans stale `*.part.*` partials, `skillpass_stage_*` / `skillpass_dmg_*` / `skillpass_mnt_*` temp dirs, and old rollback caches), and `POST /api/updates/cleanup-cache`.
  - Updated `perform_update_download_and_install()` to prune stale partials/rollbacks upfront, run preflight space checks before downloading (auto-clearing old cached versions when tight, aborting cleanly with `507 Insufficient Storage` + human-readable MB message if still insufficient), skip redundant local `.app` rollback copies when disk headroom is low, always delete partial `.part` files on write error, and check temp space before `ditto` extraction in `apply_macos_dmg_in_place()`.
- **Settings Updates Low-Disk Banner & 30-Language i18n (`types/api.ts`, `api/client.ts`, `SettingsModal.tsx`, `src/i18n/phrases/*.json`)**:
  - Added a Design Kit v4 low-disk-space warning card in *Beállítások → Frissítések* displaying free space, reclaimable update cache, and a 1-click **"Gyorsítótár és régi mentések törlése"** button (`POST /api/updates/cleanup-cache`).
  - Synced and localized all 4 new keys across all 30 languages (`5,589` AST phrases, `0` HU leaks).

---

## [2.42.2] - 2026-12-21

### Strict SkillPass.ID `PeerFs` Auth, Fast WAN Discovery, `peer://` CopyPass/Inspect/Preview & `Space` Folder Sizes
- **Strict SkillPass.ID & RolePass Authorization (`crates/filepass-sync/src/remote.rs`, `suite.rs`, `peer_fs.rs`)**:
  - Updated `authorize_rpc()` to verify `account_hash` first and return the auth method (`account` / `sync_key` / `share_code` / `none`).
  - `PeerFs` now strictly requires verified `account_hash` proof for owner access — `sync_key` or 12-digit share codes can never grant `PeerFs` owner rights, and signed-out callers are rejected immediately.
  - Stopped `sync_remote_identity_once()` from falling back to stale cached `subject_id` / `account_email` when `!live_auth.authenticated`, and stopped `mesh_machines_handler()` from probing or listing remote machines while signed out.
- **macOS Hostname Self-Dedup & Faster WAN/Relay Discovery (`crates/filepass-daemon/src/lib.rs`, `peer_fs.rs`)**:
  - Cached `local_machine_label()` from `filepass_sync::config::default_device_name()` so macOS `.app` resolves its real hostname (e.g. `Kerek-MacBook-Pro`) instead of `skillpass-macos`.
  - Added `pull_profile_cloud_if_stale()` on `?refresh=true` (>10s throttle), `invalidate_mesh_cache()` on device import/update, `10s` per-peer parallel probe timeout for cold WAN/Relay handshakes, and a 60s background `spawn_peer_mesh_warmer()` loop.
- **Symlink-Dir Fix, `peer://` CopyPass Plan, Inspect, Preview & Recursive Dir Sizes (`crates/filepass-daemon/src/peer_fs.rs`, `lib.rs`, `filepass-ops/src/compare.rs`)**:
  - Followed symlinks in `ListDir` (`fs::metadata`) so symlinked volumes like macOS `/Volumes/Macintosh HD` show as directories instead of 1 B files.
  - Added `plan_peer_copypass()`, `peer_ops_inspect()`, and `peer_vfs_preview()` (using `SP-PQT1` encrypted `ReadBlock`, up to 512 KiB) and wired them into `/api/copypass/plan`, `/api/ops/inspect`, and `/api/vfs/preview`.
  - Added bounded recursive folder size calculation to `filepass_ops::inspect_file()`.
- **Total Commander `Space` Folder Size Calculation (`apps/commander-ui/src/components/FilePane.tsx`, `App.tsx`)**:
  - Pressing `Space` on any local or remote `peer://` folder selects it and computes its recursive byte size live in the `MÉRET` column and selected byte total in `.pane-footer`.

---

## [2.42.1] - 2026-12-21

### Machine Picker Portal Fix, Cloud `remote_node_id` Sync & Cross-OS `peer://` Path Hardening
- **Machine & Drive Picker Modal Portal (`src/components/MachinePickerModal.tsx`, `FilePane.tsx`, `App.tsx`, `superapp.css`)**:
  - Rendered `MachinePickerModal` via React `createPortal(..., document.body)` with `z-index: 1600` and `Escape` close support so `.drive-bar` (`overflow-x: auto`) and `.sp-scroll-fade-x` (`mask-image`) no longer clip the modal to a 34px strip on macOS/Windows.
  - Wired `refreshingMeshDevices` spinner state from `App.tsx` through `FilePane` into `MachinePickerModal`.
  - Fixed `peer://` breadcrumbs to use `peer://<node_id>/@drives` for machine root and trailing slash for bare Windows drive roots (`peer://<node_id>/C:/`).
- **Cloud-Synced `remote_node_id` Discovery (`crates/filepass-vault/src/superapp.rs`, `filepass-daemon/src/lib.rs`, `suite.rs`)**:
  - Added `remote_node_id` column and field to `DeviceDirectoryDto` / `devices` SQLite table (preserving non-empty values on heartbeat and syncing through `export_superapp_snapshot` / `import_superapp_snapshot`).
  - Published each machine's `remote_p2p.node_id()` from `sync_profile_registry_with_auth` and `sync_remote_identity_once` (triggering `schedule_superapp_cloud_sync` when changed).
- **Windows Verbatim Paths, POSIX Root `/` vs `@drives` & Parallel Probing (`crates/filepass-daemon/src/peer_fs.rs`)**:
  - Added `clean_host_path()` to strip Windows verbatim prefixes (`\\?\`, `//?/`, `/?/`), normalize backslashes, strip `/C:/` leading slashes, and append trailing slash on bare `C:` drives across all RPC replies and `verify_canonical_within_roots`.
  - Distinguished `peer://<node_id>/@drives` (calls `ListDrives`) from `peer://<node_id>/` (calls `ListDir("/")` on POSIX, or lists drives on Windows), fixing the infinite loop opening macOS `Macintosh HD` from Windows.
  - Rewrote `mesh_machines_handler` to bootstrap `account_hash` on cold start, gather peers from LAN UDP / `.skillpass-remote-nodes` / static mesh / Cloud `remote_node_id` / RolePass 64-hex assignments, probe all candidates in parallel (`JoinSet`, 4s timeout each), deduplicate offline devices, and sort `self` → `online` → name.

---

## [2.42.0] - 2026-12-21

### Quantum-Encrypted P2P Machine Picker (`SP-PQT1`), RolePass Drive/Folder ACL + TTL & Rsync-Delta CopyPass Engine
- **Post-Quantum P2P Tunnel (`SP-PQT1`) (`crates/filepass-sync/src/pq_tunnel.rs`, `remote.rs`)**:
  - Added ephemeral hybrid **NIST FIPS 203 `ML-KEM-768` + RFC 7748 `X25519`** handshake with domain-separated `BLAKE3` transcript KDF, deterministic epoch key ratcheting every 1 GiB, and per-block **`ChaCha20-Poly1305`** AEAD encryption with bound AAD (`session_id | path_hash | offset | len | compressed | epoch | counter`).
  - Added adaptive deflate compression (automatically skipping already-compressed media/archives like `.mp4`, `.mov`, `.jpg`, `.zip`, `.dmg`, `.pdf`) with hard decompression cap against zip bombs.
  - Extended `RemoteP2pNode` with `actor_sub`/`actor_email` auth propagation, `RemoteRpcOp::PeerFs`, live transport route detection (`lan` / `wan_p2p` / `relay`), and `call_peer_fs()`.
- **RolePass Per-SkillPass.ID Drive & Folder ACL + TTL (`crates/filepass-vault/src/superapp.rs`, `src/components/RolePassView.tsx`)**:
  - Migrated `role_assignments` with `expires_at_ms` (TTL), `drive_paths_json`, and `actions_override_json` (`list`, `read`, `write`, `mkdir`, `delete`, `delta_sync`).
  - Added `evaluate_peer_fs_access()` enforcing `SkillPass.ID` / email grants, LAN-only mode, TTL expiration, component-safe root containment (blocking sibling prefix tricks like `/Work2` and `..` traversal), and canonical symlink-escape verification on the target host.
  - Updated `RolePassView` assignment form & cards with drive/folder list, action checkboxes, and TTL selector (`Never`, `24h`, `7d`, `30d`).
- **Dual-Pane `peer://` VFS, `GET /api/mesh/machines` & Rsync-Delta CopyPass (`crates/filepass-daemon/src/peer_fs.rs`, `filepass-transfer/src/lib.rs`, `filepass-core/src/transfer.rs`)**:
  - Added `peer://<node_id>/<path>` VFS routing (`list`, `mkdir`, `rename`, `delete`) across POSIX and Windows drive paths.
  - Added `GET /api/mesh/machines` combining local drives, MonitorPass/Iroh peers (`same_skillpass_id`), and RolePass-permitted machines (`rolepass_grant`) with live drive capacities, permissions, and TTLs (15s cache + `?refresh=true`).
  - Built 4-stream concurrent cross-machine **BLAKE3 block-level delta engine** supporting `local:// → peer://`, `peer:// → local://`, and `peer://A → peer://B` with `.sppart` instant resume, atomic finalize, full-file BLAKE3 verification, optional bandwidth pacing, and full `transfer_audit_log` + hash-chained `vault_audit_chain` logging (`transfer_kind`, `source_machine`, `dest_machine`, `encryption_alg`, `transport_route`, `delta_saved_bytes`, `wire_bytes`).
- **Design Kit v4 Machine Picker Modal & PQ/Delta Badges (`src/components/MachinePickerModal.tsx`, `FilePane.tsx`, `TransferBar.tsx`, `CopyPassView.tsx`, `styles/superapp.css`)**:
  - Replaced the small popover on `Gépek (N)` with a searchable, filterable modal (`All`, `Online`, `My ID`, `RolePass`) displaying OS icons, LAN/WAN/Relay route, `PQ ML-KEM-768` badge, drive capacity bars, read/write chips, TTL pills, and direct RolePass/MonitorPass shortcuts.
  - Added `PQ ML-KEM-768` and `Delta -XX%` badges to `TransferBar` and `CopyPass` History rows.
  - Translated all 33 new UI phrases across all 28 extra languages (30 languages total, 100% parity).

## [2.41.2] - 2026-12-21

### Cross-Machine Database Sync Fix (150× Snapshot Reduction + Auto-Pull + Full Triggers) & UI Overflow Containment
- **Cloud Sync Snapshot Bloat Fix (`crates/filepass-vault/src/superapp.rs`)**:
  - Added `sanitize_clipboard_items_for_cloud()` inside `export_superapp_snapshot()` to strip oversized inline Base64 screenshots (`> 24 KB`) from JSON cloud sync snapshots (fixing HTTP `413 payload_too_large` caused by ~18.7 MB of ClipPass screenshots expanding to ~25 MB after ChaCha20-Poly1305 + Base64 encoding while real DB tables were only ~120 KB).
  - Kept text/metadata items (capped at 64 KB/item, 80 items, 512 KB total) and updated `clipboard_items` import SQL with `COALESCE(NULLIF(?5, ''), (SELECT image_data FROM clipboard_items WHERE id=?1), '')` so local full-resolution screenshots are never wiped during import.
  - Added unit test `test_export_superapp_snapshot_strips_large_clipboard_images_and_preserves_local_on_import`.
- **Daemon Auto-Sync Wiring & Conditional Pull (`crates/filepass-daemon/src/lib.rs`, `suite.rs`, `superapp.rs`, `contacts_crm.rs`)**:
  - Wired `schedule_superapp_cloud_sync(&state)` into all remaining database mutation handlers: Notes (`create`/`update`/`delete`/`to_task`), AutoPass (`upsert`/`update`/`delete`), ClipPass (text/annotated items `create`/`update`/`delete`), Contacts (`upsert`/`update`/`delete`), Contacts CRM (custom fields, groups, interactions, merge/unmerge, bulk update, import), and Drives (`update_sharing`/`update_metadata`).
  - Added pre-PUT size guard (~19 MB), explicit `413` error reporting, `tracing::warn!` logging on background sync failures, and automatic pull-merge-retry once on `412 Precondition Failed`.
  - Added `if_changed` & `wrap` query parameters + `X-SkillPass-Sync-Changed` header to `POST /api/profile/cloud/pull` for zero-overhead ETag polling across both Tauri IPC proxy and HTTP fetch.
- **Live Frontend Auto-Pull & Cross-View BroadcastChannel Refresh (`src/api/client.ts`, `src/App.tsx`, `src/components/ContactsPassView.tsx`, `src/components/DashboardView.tsx`)**:
  - Added `profileCloudPullIfChanged()` and a throttled background poller (45s interval + window `focus` / `visibilitychange`, 15s cooldown) while authenticated with cloud sync enabled.
  - Unified `broadcastDatabaseSync()` across `skillpass-projects-sync`, `skillpass-notes-sync`, `skillpass-contacts-sync`, and `skillpass-dashboard-sync` and wired listeners in `ContactsPassView` and `DashboardView`.
- **UI Overflow Containment (`src/styles.css`, `src/styles/superapp.css`, `src/components/ProjectPassView.tsx`, `src/components/TaskDetailModal.tsx`)**:
  - Fixed `AppRail` horizontal overflow (e.g., `OrganigramPass`) by constraining `.rail-btn` to `width: 100%; max-width: 100%; min-width: 0; overflow: hidden;` with ellipsized labels and full-name tooltips.
  - Fixed `ProjectPass` Kanban card & attachment overflow (e.g., long unbroken PDF filenames overlapping adjacent columns) with `min-width: 0; max-width: 100%; overflow: hidden;`, `grid-template-columns: minmax(0, 1fr);`, `overflow-wrap: anywhere;`, `.att-label` ellipsis truncation, and `title={att.name}` tooltips on cards and `TaskDetailModal`, plus overflow containment on `.prj-list-row` and `.kanban-move-row select`.

## [2.41.1] - 2026-12-20

### Comprehensive 30-Language Localization Audit, Space Deck & App Naming Consistency, Collapsible Release Notes & Hardened AST Scanner
- **Space Deck & App Naming Consistency (`src/pass-sdk/manifest.ts`, `src/space-chrome/SpaceDeckDrawer.tsx`, `src/space-chrome/ecosystemCatalog.ts`, `src/components/EcosystemSwitcher.tsx`, `src/components/AppRail.tsx`, `src/components/AppTopbar.tsx`)**:
  - Added `passNameHu`/`passNameEn` + `getLocalizedModuleName()` so `Overview` (never hardcoded Hungarian `"Áttekintés"`), `ModelPass`/`ModellPass`, and `SharePass` (no truncation) localize consistently across Space Deck, AppTopbar, and Mobile headers.
  - Standardized all 27 `*Pass` modules in `AppRail` to display their consistent `*Pass` brand name while keeping localized rich tooltips and localized `Overview`.
  - Added `nameHu`/`nameEn` to `EcosystemWebApp` (`AI Agents in Practice`, `SkillPass Storage & Credits`, `SuperSkiller Hardware & Books`), replaced `"Core 5"` and `"Lego"` with localized `Core 5` / `Modules`, and wrapped built-in workspace names (`Drive`, `Creative & Agency Workspace`, `AI Research & Learning DB`) everywhere with `localizeBuiltinWorkspaceName()`.
- **Settings → Updates Tab Polish (`src/components/SettingsModal.tsx`, `src/styles.css`)**:
  - Localized `ON`/`OFF` badges (`settings.nav.sync`, telemetry), `Online`/`Offline`, `Android Bubbles API`, `macOS Floating Dock`, `Windows Toast`, `rb.kind`, and `"GitHub"` → `Release page` buttons.
  - Mapped `updateProgress.phase` to localized progress messages instead of displaying raw English daemon strings.
  - Wrapped `latestRel.body` in a collapsible clipped preview (`max-height: 170px` with fade mask + `Show full release notes` / `Collapse` toggle), added `Technical changelog (EN)` badge, and reset scroll position on tab switch.
- **Hardened i18n AST Scanner & Full Codebase Sweep (`scripts/i18n-ast-extract.mjs`, `scripts/verify-i18n.mjs`, `src/components/*`)**:
  - Fixed all remaining hardcoded UI strings (`SaveAsModal`, `InspectorPane`, `App`, `DrivesView`, `VaultView`, `AgentPassView`, `AgentPassProTabs`, `CloudPassView`, `CompareModal`, `ModelPassView`, `MonitorPassView`, `ContactsPassView`, `NotesPassView`, `ClipPassView`, `TalkPassView`, `signpassHelpers`).
  - Fixed all 7 missing `bcp47` locale args in `.toLocaleString()` / `.toLocaleTimeString()`.
  - Enabled AST scanning of `src/i18n/builtinNames.ts`, added `["passNameHu", "passNameEn"]` pair extraction, tightened `ALLOW_RAW_UI_TOKEN`, and added zero-arg `toLocale*String()` & stray Hungarian (`[őűŐŰ]`) AST gates.
- **Professional 30-Language Translation & Proofread Sweep (`src/i18n/phrases/*.json`, `src/i18n/extraLocales.ts`)**:
  - Translated all new keys, remaining untranslated entries, and proofread high-visibility Core UI / Kanban / Dashboard / Updates terms across all 28 extra languages (including fixing Russian `"todo"`/`"todos"` from `"дело"`/`"дел"` → `"к выполнению"`/`"задач"`).

## [2.41.0] - 2026-12-20

### Windows Single-UAC Updater, FilePass Multi-Select & Transfer Queue, Read-Only/Slash Fixes, Binary Viewer Guard & Cross-OS ProjectPass/ScreenPass Sync
- **Windows Silent Updater (`crates/filepass-daemon/src/lib.rs`)**:
  - Replaced the non-elevated hidden PowerShell updater (which triggered 2 UAC prompts and dropped into interactive `uninstall.exe` after the app closed early) with a single-UAC `ShellExecuteW("runas", ..., SW_HIDE)` launcher executed synchronously while `skillpass-space.exe` is still in the foreground.
  - Added UTF-8 BOM PowerShell script (`build_windows_updater_script`) with `$ErrorActionPreference = 'Continue'`, zero nested `-Verb RunAs`, before/after version+mtime verification, silent `/S` upgrade with interactive fallback & clear `MessageBox` warning including log path, and relaunch via `explorer.exe`. Only exits once UAC is accepted (`rc > 32`).
- **Windows Transfer `os error 183` & Mixed Slash Fix (`crates/filepass-core/src/uri.rs`, `crates/filepass-transfer/src/lib.rs`)**:
  - Normalized `/` → `\` on Windows inside `local_string_to_path`, `start_pair_job`, and `expand_transfer_plan`.
  - Added `clear_readonly_attr` and `finalize_temp_to_dest` (clears read-only attribute on destination, retries `remove_file` + `rename` 3× with 50 ms backoff, falls back to `fs::copy` + cleanup) in both small-file and large-file transfer pipelines so read-only exFAT camera files (e.g. Sony `SONYCARD.IND`) overwrite cleanly.
- **FilePass Multi-Select Parity (`src/utils/selectionHelpers.ts`, `FilePane.tsx`, `App.tsx`, `styles.css`)**:
  - Unified Total Commander + macOS Finder + Windows Explorer selection: `Shift+Click` range, `Ctrl/Cmd+Click` toggle (including focused row when selection is empty), `Shift+ArrowUp/Down`, `Insert`/`Space` toggle+advance, `Ctrl/Cmd+A`, `Escape` clear, and subtle desktop hover checkboxes in both List and Grid views.
- **FilePass Queued vs Parallel Transfer Scheduling (`crates/filepass-core/src/transfer.rs`, `crates/filepass-transfer/src/lib.rs`, `CopyPassView.tsx`, `TransferBar.tsx`, `App.tsx`)**:
  - Added `queue_mode` (`"queued"` sequential default vs `"parallel"`) persisted in `localStorage`, `POST /api/transfers/{id}/start-now` endpoint, and **Indítás most / Start now** button on queued jobs in `TransferBar`.
- **Binary Attachment OOM/GPU Guard (`App.tsx`, `ViewerEditorModal.tsx`)**:
  - Clicking image/PDF/media/binary attachments (e.g. `screenpass_*.png`) in `ProjectPass` / `TaskDetailModal` now routes directly to `ViewerEditorModal` in bounded view mode (`decoding="async"`, `maxHeight: 75vh`) instead of loading raw binary bytes into `EditPass` (fixing WebView2 `Out of Memory` / RTX GPU spike). Added post-fetch binary/size guard (`> 2 MB` or null byte).
- **Win ↔ Mac ProjectPass LWW Sync & ScreenPass Synced Folder (`crates/filepass-vault/src/superapp.rs`, `crates/filepass-daemon/src/{lib.rs,superapp.rs,suite.rs}`, `ProjectPassView.tsx`)**:
  - Upgraded `import_superapp_snapshot` to LWW (`updated_at_ms`) merge for projects & tasks and union merge (`INSERT OR IGNORE`) for project folders.
  - Wired debounced (`1.5s`) `schedule_superapp_cloud_sync` into all 8 project/folder/task mutation handlers and added prominent manual **Szinkron / Sync** buttons in `ProjectPassView` (with `BroadcastChannel("skillpass-projects-sync")` live reload).
  - ScreenPass now saves into `<sync_dir>/ScreenPass` (fallback `~/SkillPass/ScreenPass`), best-effort mirrors PNGs (`<= 15 MB`) to `space-sync/file?key=ScreenPass/<name>`, and resolves cross-OS attachments via `GET /api/screenpass/resolve`.

## [2.40.3] - 2026-12-20

### ConnectPass Mailgun 3-Mode Selector, `?` Help Panel & Authenticated SkillPass Fix-IP Proxy
- **Authenticated Mailgun Proxy (`crates/filepass-daemon/src/connect.rs`, `diagnostics.rs`)**:
  - Extended `resolve_mailgun_base_url()` across all 5 modes (`eu`, `us`, `direct_eu`, `direct_us`, `custom`) with strict `https://` + no-userinfo validation for custom proxies (blocking plain `http://`).
  - Added `is_skillpass_mailgun_proxy_url()` (exact `https://mgeu.skillpass.space` / `https://mg.skillpass.space`, port `None | Some(443)`, no userinfo) and `attach_mailgun_proxy_auth()` so `X-SkillPass-Auth: Bearer <access_token>` is attached **exclusively** to SkillPass's own fixed-IP proxy endpoints (on both send and test) and never leaked to `api.eu.mailgun.net`, `api.mailgun.net`, or custom hosts.
  - Updated error redaction (`redact_secrets`) to mask both `api_key` and `access_token` (including HTTP error bodies), and added `x-skillpass-auth` / `x_skillpass_auth` to `diagnostics.rs`.
  - Added unit tests covering all 5 modes, `http://` and userinfo rejection, host-check invariants, and dual secret redaction.
- **ConnectPass Mailgun 3-Mode UI (`apps/commander-ui/src/components/ConnectPassView.tsx`)**:
  - Replaced the flat region dropdown with 3 clear Design Kit v4 modes (**SkillPass Fixed IP Proxy**, **Direct Mailgun API**, **Custom Proxy / Host**), a collapsible **`?` Help** explanation panel, 1-click copy button for fixed IP `195.242.153.253`, EU/US region sub-select, inline `http://` warning for custom URLs, and preserved the Schrems II notice on US regions.
  - Translated all 28 new UI phrases across all 28 extra languages (`5 468` → `5 493` catalog phrases).

## [2.40.2] - 2026-12-20

### Security, Apple Privacy Manifest, Legal Parity & i18n Cleanup Hotfix
- **MCP Vault Keyfile Hardening (`crates/filepass-daemon/src/mcp.rs`)**:
  - Added `catalog_db.key`, `catalog_db.key.tmp`, and `connect_seal.key` to `is_sensitive_blocked_path` and the governance `blocked_patterns` list (alongside `ui_token`), with unit tests asserting denial for all three keyfiles.
- **macOS `PrivacyInfo.xcprivacy` Bundle Wiring (`src-tauri/PrivacyInfo.xcprivacy`, `tauri.conf.json`, `.github/workflows/release.yml`)**:
  - Wired `PrivacyInfo.xcprivacy` into `Contents/Resources/PrivacyInfo.xcprivacy` via `bundle.macOS.files`, added a CI presence + `plutil -lint` check before `codesign`, and populated `NSPrivacyCollectedDataTypes` (`Name`, `EmailAddress`, `UserID`, all `Linked = true`, `Tracking = false`, `AppFunctionality`).
- **Store & Legal Document Parity (`docs/play-store-handoff/`)**:
  - Removed the contradictory Google Play Billing line from the English summary of `terms.md` and aligned `terms.md` / `terms.html` 100% with the HU text (Zero Upgrade / Zero IAP in Store builds, closed Space Credits, 45/2014. Korm. r. § 29(1)(m), Ptk. § 6:152, EU AI Act Art. 4/5/50 & Annex III, EU CRA CVD, EU DSA Art. 11–12 & 16).
  - Updated `store-listing.md` EN Release Notes (`v2.5.2` → `v2.40.2`), removed `"vagy In-App előkészítéssel"`, and corrected `"Post-Quantum S3"` → `"Zero-Knowledge AEAD (SPZK1) S3"`.
  - Updated `privacy.md` / `privacy.html` with `POST_NOTIFICATIONS` and `FOREGROUND_SERVICE_DATA_SYNC` justifications, `vault/catalog_db.key` (`0600`, MCP-blocked) note, and aligned account deletion URL (`https://skillpass.id/account/delete` + in-app button, fallback `https://skillpass.id/hu/account`).
- **i18n Cleanup (`phrases/*.json`)**:
  - Replaced legacy `"100% EU GDPR-compliant"` wording in `de.json`, `es.json`, `ro.json`, `sk.json`, `sr.json`, and `tr.json` with the approved EU-datacenter, Big-Tech-independent Cosmos wording.

## [2.40.1] - 2026-12-20

### Full 30-Language i18n Audit, Workspace Language Persistence Fix & RTL Orb Mirroring
- **Fixed workspace switch reverting selected language back to Hungarian (`App.tsx`)**: removed `if (ws.language) setLang(ws.language)` inside `applyWorkspace` so the selected UI language remains a global user preference across all workspaces.
- **Full hardcoded-label & built-in name localization (`builtinNames.ts`, `AppRail.tsx`, `AppTopbar.tsx`, `DashboardView.tsx`, `ProjectPassView.tsx`, `EcosystemSwitcher.tsx`, `SettingsModal.tsx`, `ConnectPassView.tsx`, `StoreModal.tsx`, `whisperDictation.ts`, `App.tsx`)**:
  - Added dynamic localization for built-in workspace names (`Project`, `Drive`, `Agent`, `Default`, `Kreatív & Ügynökségi Munkatér Sablon`, `AI Kutató & Tanuló Adatbázis Munkatér`) and built-in seeded project name (`Általános · SkillPass Space`) without renaming user-created items.
  - Localized previously hardcoded AppRail labels (`Notes`, `Auto`, `Cloud`, `Queue`, `Anonim`, `Hub`), `Contacts`/`Organigram`, `ConnectPass` provider labels, `StoreModal` trust badges, `whisperDictation` Auto label, and command-palette entries.
- **Translated all remaining missing & English-fallback phrases across all 28 extra languages (`phrases/*.json`)** to eliminate stray English/Hungarian UI strings.
- **RTL Floating Orb Positioning (`talk-bubble.css`)**: mirrored `.sp-mobile-orb-anchor` from `right: 10px` to `left: 10px` under `[dir="rtl"]` so the Orb no longer overlaps the right-side AppRail Store button in Hebrew/Arabic.
- **E2E Regression Test (`verify-e2e-smoke.py`)**: verifies language persistence across workspace switches and localized built-in workspace/rail labels.

## [2.40.0] - 2026-12-20

### Legal, Store Compliance, EU AI Act (2026), Default SQLCipher Encryption & 5-Tier Marketplace
- **QueuePass Honesty, Space Kredit & Cosmos Disclosure (`suite.rs`, `brain.rs`, `QueuePassView.tsx`, `DrivesView.tsx`, `SpaceDeckDrawer.tsx`, `ecosystemCatalog.ts`)**:
  - Removed misleading `Blind RAM` / `Blind Enclave` claims on non-attested nodes and hid simulated community preview workers (`space_comm_alpha`/`beta`) behind verified SuperAdmin preview with `online: false`.
  - Introduced honest `Tier 0–3` trust badges/tooltips (strictly prohibiting `confidential`/`restricted`/PII on `Tier 3`), renamed `"Space Token"` to closed non-transferable `"Space Kredit"`, and standardized the EU Cosmos disclosure (`Iron Mountain AMS-1, Haarlem, NL` · `SSD Nodes / Strasmore, Inc.` · subprocessor `Hivelocity, LLC`).
- **Google Play, Apple App Store & Microsoft Store Blockers**:
  - Added compile-time + runtime `is_store_managed_build()` guard disabling `spawn_auto_update_loop` on mobile and `SP_STORE_BUILD=1` builds.
  - Set Android `cleartextTrafficPermitted="false"` and `android:usesCleartextTraffic="false"` (preserving `127.0.0.1` / `localhost` loopback only).
  - Added missing macOS TCC descriptions & English `NSServices` default in `Info.plist`, created `PrivacyInfo.xcprivacy` and `tauri.store.conf.json` (`macOSPrivateApi: false`), and added native in-app **Delete Account** button (`POST /api/auth/skillpass/delete-account`).
  - Localized Windows Explorer context menu to English default in `nsis-hooks.nsh` and added interactive-only WebView2 check while preserving `webviewInstallMode.type: "skip"`.
- **EU AI Act Art. 50, Annex III & GDPR Art. 9/22 (`ai_compliance.rs`, `AiActComplianceKit.tsx`, `SignPassVoiceConsentCard.tsx`)**:
  - Added `ai_act.art50.*` badges/banners/tooltips across `TalkPass` (spoken opening greeting), `AgentPass`, and `SignPass` (`AudioSeal` / `C2PA` provenance endpoint).
  - Added `SignPass` GDPR Art. 9 `voice_consent_id` manager with unchecked-by-default granular opt-in purposes, `local-only` raw sample guarantee, `HTTP 403` `consent_verifier`, and 1-transaction cascade revoke.
  - Added `high_annex_iii` HITL warning bar & GDPR Art. 22(3) **Request Human Review** modal escalating into `ProjectPass` with 5-year audit retention.
- **Real `SQLCipher` AES-256 Encryption (`sqlcipher.rs`, `SettingsPrivacySecurityCard.tsx`)**:
  - Switched `rusqlite` to `bundled-sqlcipher-vendored-openssl`, encrypting `catalog.db` at rest by default with atomic `sqlcipher_export` migration, plus user-freedom toggle in Settings with mandatory red risk-acceptance modal and `plaintext_user_opted_out` audit event.
- **5-Tier Marketplace, Verified SuperAdmin & Store "Zero Upgrade"**:
  - Added `membership_tier`, `entitlements`, and `is_superadmin` claims strictly from verified OIDC token / `/userinfo` (`email_verified === true`, never `localStorage`), 5-tier access gating (`public_open`, `skillpass_id`, `book`, `aibootcamp_premium`, `superadmin_only` + preview selector), and Store Zero Upgrade locked UI.
- **Security & Legal Documentation**:
  - Added `SECURITY.md` (EU CRA 90-day CVD), CycloneDX 1.5 JSON SBOM in `release.yml`, updated `EarlyAlphaTermsGate.tsx`, risk warnings (`ConnectPass` US Mailgun, `MonitorPass` Mt. 11/A. §, `ScreenPass` PII, `standard` mode), `docs/play-store-handoff/legal/{privacy,terms}.{md,html}`, and `store-listing.md`.

## [2.39.0] - 2026-12-19
- Expanded built-in UI localization from 8 to **30 QA-verified languages** (including `he` and `ar` RTL CSS mirroring, SVG flags, searchable language picker, and lazy chunk splitting).

## [2.38.0–2.38.3] - 2026-12-19
- Dynamic `ResizeObserver` anchoring for Space Control Deck (`v2.38.0`), fixed rail workspace pill collapse + macOS `accept_first_mouse(true)` + Orb center click routing (`v2.38.1`), fixed Dashboard card vertical squish + clickable Attention panel (`v2.38.2`), and stopped macOS TCC `Removable Volumes` passive scan prompt loop (`v2.38.3`).

## [2.34.0–2.37.0] - 2026-12-19
- Design Kit v4, uniform 3px accents & overflow guardrails (`v2.34.0`), RemotePass macOS capture auto-wake (`v2.34.1`), SharePass `shr.skillpass.space` cloud publishing (`v2.35.0`), native project Dashboard & continuous version watcher (`v2.36.0`), canonical button hover system & wizard-first Settings/Update Center (`v2.37.0`).

## [2.29.0–2.33.0] - 2026-12-18 to 2026-12-19
- SignPass M0–M5 suite (`v2.29.0`), Android FGS/Windows multi-user updater + GPU monitor + SignPass 4-step Wizard (`v2.30.0`), draggable/resizable SignPass Studio (`v2.31.0`), SignPass preview/reminders & ConnectPass Mailgun EU/US (`v2.32.0`), Minimalist White Design System v3 & DrivePass sync modes (`v2.33.0`).

## [2.18.0–2.28.0] - 2026-12-14 to 2026-12-18
- AnonimPass, OrganigramPass, TalkPass P2P attachments & Meta-style floating Orb (`v2.26.0`–`v2.28.0`), BrowsePass universal picker & OS compat matrix (`v2.22.0`, `v2.25.0`), enterprise ContactsPass CRM & e-Cégjegyzék (`v2.24.0`), Windows ModelPass/AgentPass & cross-platform GPU/NPU telemetry (`v2.23.0`), Azure Artifact Signing & 1-click Restart to Update.

## [2.17.0] - 2026-12-13

### Real Two-Way Telegram Bot Engine, Auth-Aware MCP Server, Microsoft Teams & 13 Provider-Specific ConnectPass Forms
- **Real Two-Way Telegram Bot Engine (`filepass-daemon::connect`, `filepass-vault`)**:
  - Replaced stubbed Telegram test/send behavior with real Telegram Bot API `getMe`, `getUpdates` chat/group discovery (`/start` DMs + groups), and `sendMessage` (HTML/Markdown with automatic plain-text fallback and redacted token safety).
  - Added `POST /api/connect/telegram/probe` (verify token & discover chats before saving), `POST /api/connect/channels/{id}/sync`, real draft-approval delivery, MonitorPass alert dispatch, and a 5-second background polling loop (`LocalOnly` egress-safe).
  - Added PQ Vault primary + ChaCha20-Poly1305 device-sealed fallback (`connect_seal.key`, `0600`) so ConnectPass bots continue working across restarts even when the Vault is locked.
- **AutoPass Telegram Bot Studio (`filepass-daemon::suite`, `AutoPassView.tsx`)**:
  - Added `telegram_message` instant event triggers (`0` min cooldown option), 5 bot conditions (`telegram_command`, `telegram_text_contains`, `telegram_chat_id`, `telegram_sender`, `telegram_channel_id`), `telegram_reply` action (`{{monitor_summary}}`, `{{command_args}}`, `{{last_agent_reply}}`), real delivery for `connectpass_alert`, and 3 ready-made Telegram Bot recipes (`/status`, `/task`, `/ai`).
- **Auth-Aware MCP Server (`Stdio` / `Streamable HTTP` / `SSE`) & Microsoft Teams (`ConnectPassView.tsx`, `connect.rs`)**:
  - Added full transport + 6-mode auth configuration (`none` / No Auth, `bearer`, `api_key_header`, `basic`, `oauth2`, `custom_headers`, plus `Stdio` working dir & secret env injection) with real JSON-RPC `initialize` + `tools/list` probing.
  - Added **Microsoft Teams** (`teams`) supporting Power Automate Workflow / Incoming Webhooks (Adaptive Card v1.4) and Microsoft Graph API (Entra ID OAuth2 2-way send + sync).
  - Upgraded all 13 ConnectPass providers (`Slack`, `Telegram`, `Microsoft Teams`, `Email`, `WhatsApp`, `SMS`, `Call/SIP`, `Messenger`, `Mobile Push`, `TalkPass`, `MCP`, `REST API`, `Webhook`) with tailored forms, auth selectors, and 8-language i18n parity.

## [2.16.0] - 2026-12-13

### MonitorPass v2.5, Make.com-Style AutoPass Visual Scenario Studio, NotesPass Scroll Fix & Universal SWR Cache + Skeletons
- **MonitorPass v2.5 (`filepass-daemon::monitor`, `MonitorPassView.tsx`)**:
  - Added hardware/metric icons on CPU, RAM, Temperature/Thermal (`sysinfo::Components` + Apple Silicon thermal level fallback), and Live Network tiles, plus an animated radar beacon (`Élő figyelés`) indicating active network monitoring.
  - Added real installed-software app icons in front of every CPU, RAM, and Network consumer process row, Publisher (`Gyártó`) dropdown filter, high-visibility `Okos figyelés` highlights & active badge, and owner-gated Normal (`SIGTERM`) & Hard (`SIGKILL` / `taskkill /F` with confirmation modal) process termination logged to the BLAKE3 `audit_chain`.
  - Redesigned **Biztonság & Pluginok** into a spacious 2-column shield card grid with large 44×44 colored icons and plain-language security explanations, and streamlined **Riasztások** into an active feed + Make.com AutoPass workflow handoff.
- **Make.com-Style AutoPass Visual Scenario Builder (`AutoPassView.tsx`, `suite.rs`)**:
  - Upgraded the rule builder and card list with circular visual flow nodes (`Trigger ● ──▶ AND/OR Router ◆ ──▶ Multi-Branch Action Circles ●`), per-branch labels, MonitorPass system triggers/conditions (`monitor_cpu_pct`, `monitor_ram_pct`, `monitor_temp_c`, `monitor_disk_free_pct`, `monitor_watched_app`), actions (`connectpass_alert`, `audit_log`, `terminate_app`), and ready-made MonitorPass recipes.
- **NotesPass Scroll/Render Fix & Universal Instant Caching (`viewCache.ts`, `ModuleSkeleton.tsx`, `modern-web.css`, `superapp.css`)**:
  - Fixed WKWebView `column-count: 3` masonry scroll jumping and blank white card rendering by removing `content-visibility: auto` on variable-height masonry cards and stabilizing `inline-flex` column breaks, while eliminating double-fetch re-renders.
  - Added NotesPass-grade outer breathing room (`20px 24px 32px` desktop / `12px 12px 24px` mobile) to `.vault-view` modules and rolled out two-tier L1 memory + L2 `sessionStorage` SWR caching (`viewCache`) plus shared `<ModuleSkeleton />` fallbacks across all 19 data-driven `*Pass` views.

## [2.15.1] - 2026-12-13

### Live Streaming Updater Progress (%, Speed, ETA, 4-Step Guide), Topbar Version Badge & Windows CI Fix
- **Streaming Update Download & Progress UI (`filepass-daemon`, `SettingsModal.tsx`)**:
  - Added live chunked download telemetry (`GET /api/updates/progress`, `UpdateProgressDto`) reporting exact downloaded/total MB, completion percentage, real-time MB/s throughput, and estimated remaining seconds (`ETA`), plus a clear 4-step visual stepper (`Letöltés → Ellenőrzés → Mentés → Telepítés`) and plain-language user explanation of what happens at each step.
- **Topbar Logo Version Badge & Clickable `!` Update Indicator (`AppTopbar.tsx`, `space-deck.css`)**:
  - Displays the current app version (`v2.15.1`) directly under the top-left SkillPass Space brand logo on both desktop and mobile (without wrapping or crowding mobile navigation), paired with a clickable red `!` badge whenever a newer release is available that jumps straight to **Beállítások → Frissítések**.
- **Cross-Platform CI & QA (`suite.rs`, `verify-layout-geometry.py`)**:
  - Fixed Windows path handling test in `filepass-daemon::suite` (`parse_local_uri_path_handles_unix_and_windows_drives`) and tightened mobile topbar overflow rules for `360x800` & `390x844`.

## [2.15.0] - 2026-12-13

### BrainPass Corporate Vault Brain, RolePass 4D RBAC, ConnectPass, MonitorPass v2, Tier 2 PQ Enclaves & EU GDPR Audit
- **BrainPass Corporate Vault Brain (`filepass-vault::brain`, `filepass-daemon::brain`, `BrainPassView.tsx`)**:
  - FTS5 full-text anonymized Markdown repository backed by reversible `ML-KEM-768 + X25519` PII token sessions (`[[SP:<KIND>:<HEX>]]`) and irreversible raw secret redaction.
  - Multi-format local extractor supporting TXT, MD, CSV/TSV, HTML, DOCX, XLSX, PPTX, ODT, PDF, and image OCR metadata, plus unified one-click sync across **NotesPass**, **TalkPass**, **ConnectPass**, **DrivePass**, and **CloudPass** mounts (`POST /api/brain/ingest/sources`).
  - RolePass & AgentPass visibility simulator and SCP-sandboxed MCP tools (`skillpass_brain_search`, `skillpass_brain_read`), Zero-Cloud local Ollama (`127.0.0.1:11434`) or deterministic offline summary enrichment (`POST /api/brain/docs/{id}/enrich`), **QueuePass ↔ BrainPass ↔ ProjectPass** end-to-end pipelines, **Scheduled Background Crawler** (`brain_watch_rules` + 60s scheduler), and **EU GDPR & 3-2-1 Compliance Report** export (`GET /api/brain/compliance-report`).
- **RolePass 4D Permission Matrix & Focused Workspaces (`filepass-vault::superapp`, `roles.rs`, `RolePassView.tsx`, `App.tsx`)**:
  - 4-dimensional access control across Subject Type (`owner_company` / `owner_user` / `employee` / `supplier` / `client` / `ai_agent`), Machine Access Level (`full_remote` / `full_lan_only` / `read_all` / `presence_only` / `hidden`), Storage Scope (`all_drives`..`multi_file`), and AI Token Quotas with canonical `SpaceAppId` & `.widget-strip` workspace generation and legacy alias normalization.
- **ConnectPass Omnichannel Hub (`connect.rs`, `ConnectPassView.tsx`, `ProjectPassView.tsx`)**:
  - Unified Inbox, Vault-encrypted credentials, Local-Only vs. Encrypted SkillPass.space sync toggle, RolePass per-channel permissions (`read`/`draft`/`reply`/`edit`/`delete`), 1-click draft approval (`Approve & Send`), and Human-in-the-Loop Agent Approval banner inside ProjectPass.
- **MonitorPass v2 & QueuePass Tier 2 Blind RAM Enclaves (`monitor.rs`, `MonitorPassView.tsx`, `QueuePassView.tsx`)**:
  - Topbar-consistent NotesPass header, skeleton-first progressive loading with `sessionStorage` cache, `SkillPass-DeviceMetrics` cached collectors, process drilldowns, installed app icons, in-app update notifications, and **Tier 2 Confidential Compute Enclaves** (`confidential_enclaves`, `/api/queue/enclaves/*`, `verify_enclave_pq_roundtrip`) with real `ML-KEM-768 + X25519` shard sealing and strict trust-tier routing guards.
- **Full 8-Language QA**: Zero unlocalized strings and 100% parity across all 8 languages (`hu, en, de, es, ro, sk, sr, tr` — 3,912+ dictionary entries).

## [2.14.0] - 2026-12-13

### MonitorPass Pro, DrivePass Visual Explorer, FilePass Mesh Picker, Android Direct-APK Updater & Live Sync Stability
- **MonitorPass Pro Cross-Platform Redesign (`filepass-daemon::monitor`, `MonitorPassView.tsx`)**:
  - Added "This Machine" Hero Card first on desktop and mobile showing host specs (OS/version/kernel/arch/uptime, CPU cores & GPU, AI runtimes), copyable Primary LAN IP + multi-NIC IPv4 & live Rx/Tx telemetry, LAN RTT & Internet Mbps throughput, and directly clickable drive cards linking straight into **DrivePass**.
  - Added color-coded, searchable, group-filterable fleet list below Hero (green LAN, blue Internet/P2P, gray Offline, Own vs. Shared ownership badges), **Installed Software** inventory tab (`collect_installed_software`), **When & How Alerts** (`notify_in_app`, `audit_on_trigger`, `notify_talkpass`, `notify_os_badge`, `alert_on_peer_offline`), and per-plugin on/off toggles in **Security & Plugins**.
  - Extended `devices` SQLite schema & API (`owner_company_id`, `allowed_contact_ids`) so machines can be named, grouped, assigned to an owner company/contact, and shared with authorized users from ContactsPass.
- **DrivePass Visual File-System Explorer & Separated Backups (`DrivesView.tsx`, `App.tsx`)**: Added bidirectional **MonitorPass** deep-links (`focusMountPath`), a proportional file-category breakdown bar, interactive breadcrumb **Visual File-System Explorer**, and a dedicated 3-column **Full Drive Backup** panel (S3 / Sovereign Cloud, P2P Network Machine, or Local/External Drive via CopyPass) clearly separated from per-item file/folder rules.
- **FilePass Dual-Pane Cross-Machine Drive Picker (`FilePane.tsx`, `App.tsx`)**: Added a unified **`Gépek (N)`** selector to both left and right pane drive bars (desktop + mobile) to browse local volumes, online LAN/WAN peer drives, and offline indexed catalogs side-by-side.
- **Android Direct-APK vs. Play Store Updater (`release.yml`, `client.ts`, `SettingsModal.tsx`, `SpaceDeckDrawer.tsx`)**: Added `SkillPassAndroid.isPlayStoreInstall()` detection so Play Store installs remain store-compliant with a 1-tap Play link while sideloaded `.apk` builds unlock in-app `.apk` updates from `updates.skillpass.space`, plus a direct mobile Update button in `SpaceDeckDrawer`.
- **4 Live & CI Fixes**: Throttled `.skillpass-remote-nodes/*.json` writes (30s poll / 90s unchanged skip), cleaned legacy conflict copies and skipped conflict generation in `.skillpass-remote-nodes/`, fixed false sleep/wake loops in `engine.rs` (`wall_elapsed - mono_elapsed > 15s`), fixed Speed Test to separate TTFB and benchmark up to 4 MB `Range` on sovereign binaries, and fixed Windows `local://C:\...` path parsing & macOS `dead_code` warnings for green Windows CI.

## [2.13.0] - 2026-12-12

### NIST FIPS 203 PQ Vault, MonitorPass, Zero-Trust Partner Tunnels, P2P Mesh AI Queue, 3-2-1 Asset Safety & Agent Governance
- **NIST FIPS 203 Hybrid Post-Quantum Vault (`filepass-vault::pq`, `VaultView.tsx`)**: Upgraded Vault encryption and `QueuePass` shard sealing to real `ML-KEM-768 + X25519 + BLAKE3 + ChaCha20-Poly1305` (`fips203 0.5.0`), 24-word BIP39 mnemonic recovery (backward compatible with 12 words), configurable In-App Auto-Lock, `.spvault` encrypted file containers, secret reveal, and universal BLAKE3 `audit_chain` coverage.
- **MonitorPass & Canonical Host Telemetry (`filepass-daemon::monitor`, `MonitorPassView.tsx`)**: Consolidated host hardware profiling across `MonitorPass` and `ModellPass`, live CPU/RAM/Swap/Disk/Network telemetry, sovereign-aware Speed Test (disk MB/s + LAN RTT + internet bandwidth), configurable threshold alerts written to `audit_chain`, and pluggable Security & AV sensor hub (OS Firewall/Encryption + ESET/ClamAV slots).
- **Live P2P Path Telemetry & Zero-Trust External Partner Tunnels (`filepass-sync::partners`, `SyncView.tsx`)**: Surfaced live Iroh `connection_kind`, `remote_addr`, and `rtt_ms` on peer cards with inline `sp-peer://` pairing, plus scoped `sp-partner://` partner grants (`read_only` / `drop_box` / `read_write`, expiration, instant revocation, dedicated TalkPass partner room, never sharing `sync_key`).
- **Real Iroh P2P Mesh Queue Execution & 3-2-1 Asset Safety Center (`QueuePassView.tsx`, `DrivesView.tsx`)**: Added `RemoteRpcOp::QueueExecuteShard` over Iroh QUIC with RTT-ranked worker selection and local PII-safe Markdown indexing (`/api/queue/jobs/{id}/execute`), alongside `VaultManager::asset_safety_report` (`/api/drives/safety-321`) with Red/Yellow/Green 3-2-1 scoring and 1-click CopyPass backup handoff.
- **Vault Brain Agent Governance, Core 5 Focus Presets & Updater Hardening (`mcp.rs`, `AgentPassView.tsx`)**: Per-agent MCP folder scope policies and Human-in-the-Loop approval gate (`/api/agents/governance/*`), 1-click `Core 5` / `Team` / `AI & Mesh` workspace presets, mobile narrow-screen CSS ergonomics, and release-digest-first SHA-256 verification in `filepass-daemon`.

## [2.12.0] - 2026-12-12

### Sovereign Air-Gapped / Own-VPN Mesh, Local PII Firewall, Real X25519 Envelopes & Tamper-Evident Audit Chain
- **Hard Offline / Air-Gapped Kill Switch (`filepass-sync` + `filepass-daemon` + `commander-ui`)**: Enforces `RelayMode::Disabled` and empty DNS/Pkarr/ICE/TURN/Registry/Update/Models endpoints in `local_only` mode, blocks any accidental non-loopback/non-VPN outbound calls with HTTP `451 offline_egress_blocked`, removes `https:`/`wss:` wildcards from Tauri CSP `connect-src`, and surfaces an interactive Offline Shield pill in `AppTopbar` and `SettingsModal`.
- **Self-Forming LAN & Own-VPN Mesh Hub (`filepass-sync`, `static_peers.json`)**: Added `sp-peer://` invite URI formatting/parsing, persistent static VPN/LAN peer registration hydrated on daemon startup, Iroh QUIC `RemoteRpcOp::MeshGossipPeers` gossip discovery across peers, and a dedicated Mesh Hub UI in `SettingsModal`.
- **Real X25519 + BLAKE3 + ChaCha20-Poly1305 Queue Envelopes (`filepass-vault`)**: Replaced legacy QueuePass `pqenv_mlkem768_` stub IDs with real RFC 7748 X25519 (`curve25519-dalek`) + BLAKE3 KDF + ChaCha20-Poly1305 AEAD shard envelopes (`x25519_blake3_chacha20`, `spzk_x25519_...`), alongside Machine Trust Tiers (`Tier 0` Local, `Tier 1` Own LAN/VPN Mesh, `Tier 3` Community blind compute).
- **Local Reversible PII & Irreversible Secret Redaction (`filepass-vault::pii` + `agents.rs`)**: Added 100% local in-memory redaction stripping secrets (`[[SP:SECRET:REDACTED]]`) and deterministically tokenizing emails, IBANs, Luhn-checked payment cards, EU VAT/HU tax/TAJ IDs, and phone numbers (`[[SP:<KIND>:<8HEX>]]`) with Vault-encrypted session rehydration (`/api/vault/pii/redact`, `/api/vault/pii/rehydrate`) and automatic protection before external AI dispatch.
- **Tamper-Evident BLAKE3 Audit Chain & Compliance Report (`/api/vault/audit-chain`, `/api/network/compliance-report`)**: Added sequential hash-chained audit logging strip-verified on read and 1-click `.md` / `.json` Zero-Cloud & GDPR Art. 25/32 Compliance Report export in Settings.
- **Zero-Knowledge Profile & DrivePass Cloud Sealing (`SPZK1`) + Language Studio**: Client-side ChaCha20-Poly1305 + BLAKE3 AAD envelopes for cloud profile sections and DrivePass uploads, conflict diff viewer, built-in 8-language Language Studio editor (`LanguageStudio.tsx`), and 100% AST/Playwright verification across 3,250 phrases.

## [2.11.0] - 2026-12-12

### 100% Big-Tech-Free EU Cosmos Sovereign Default & Zero Vendor Lock-In
- **Sovereign EU Cosmos Default (`filepass-sync`, `NetworkSovereigntyMode::EuCosmos`)**: Switched the default networking stack from third-party public relays/DNS to self-hosted EU GDPR infrastructure (`relay.skillpass.space`, `pkarr.skillpass.space`, `dns.skillpass.space`, `app.skillpass.space/api/v1/ice-servers`, `turn.skillpass.space:3478`, `signal.skillpass.space/call`, `registry.skillpass.space/index.json`, `updates.skillpass.space/releases.json`, and `models.skillpass.space`) via custom `iroh::address_lookup` (`PkarrPublisher`, `PkarrResolver`, `DnsAddressLookup`) and `RelayMode::custom`.
- **Enterprise Zero Lock-In (`custom_self_hosted`, `local_only`, `standard`)**: Added `GET/PUT /api/network/sovereignty`, `GET /api/talk/ice-servers`, persisted `network_sovereignty.json`, and a full Settings UI panel (`Hálózati szuverenitás & Saját szerver (Zero Lock-In)`) allowing organizations to swap every service URL to their own infrastructure, switch to air-gapped local LAN mode, or explicitly opt in to public Big-Tech interop.
- **Sovereign Updates, WebRTC & Offline Whisper AI (`filepass-daemon`, `commander-ui`)**:
  - Updated `fetch_sovereign_updates` to read EU `updates.skillpass.space/releases.json` (or custom enterprise update feeds) and validate asset URLs cleanly against the active sovereignty profile.
  - Replaced hardcoded Google STUN in `superapp.rs` guest WebRTC calls and `webrtcCall.ts` with dynamic `/api/talk/ice-servers` + EU TURN fallback, and routed TalkPass call signaling through `signal.skillpass.space/call/<roomId>` with automatic daemon `/ws/call` fallback.
  - Defaulted Whisper WASM runtime and `Xenova/whisper-tiny` / `onnx-community/whisper-base` / `onnx-community/whisper-small` model loading to EU mirror `https://models.skillpass.space/` (`onnx-community/whisper-tiny`, `whisper-base`, `whisper-small` + `Xenova/whisper-tiny` mirrored in `skillpass.space/scripts/sync-sovereign-mirrors.sh`).
- **Pre-Release QA**: Added automated sovereign compliance checks to `verify-store-compliance.mjs` and API route mocks to `verify-layout-geometry.py`, with 100% 8-language i18n coverage.

## [2.10.2] - 2026-12-12

### Mobile UX Overhaul, Android OIDC & DrivePass Fixes
- **Android Auth `Chrome ↗` & WindowInsets Fix (`release.yml`)**: Added `<package android:name="com.android.chrome" />` `<queries>`, `openInExternalChrome(rawUrl)` (`Intent.ACTION_VIEW` + `FLAG_ACTIVITY_NEW_TASK`) for opening SkillPass.ID login externally in Chrome, and `WindowInsetsCompat` bottom padding on `AuthWebViewDialog` so Android navigation bars no longer overlap cookie buttons.
- **DrivePass Android Online & Scan Fix (`filepass-vault` + `filepass-daemon`)**: Added host-aware `get_drive_details_for_host` so local Android drives remain `Online` in DrivePass details instead of false `Offline`, excluded scoped `/storage/emulated/0/Android/{data,obb}` directories during scanning, and raised daemon local scan proxy timeout to 600s.
- **Cross-Platform Mobile (`<= 767px`) Redesign**:
  - Eliminated double safe-area bottom padding gap (`100dvh` + `padding-bottom: 0` on `.app-shell.is-mobile`), anchored `.toast-pill` at top below topbar, and made `.mobile-action-bar` contextual/selection-aware (`is-idle` 2-button bar vs 6-button bar).
  - Surfaced Workspaces prominently via `.sp-mobile-ws-pill` (`data-mobile-workspace-switcher`), `SpaceDeckDrawer` mobile workspace strip with inline quick create, workspace-color-accented dynamic 4+1 `.mobile-bottom-nav`, and `.mobile-drawer-workspaces` switcher.
  - Added compact 44px `FilePane` mobile header + collapsible `.mobile-file-tools-drawer`, Master→Detail (`data-mobile-back`) mobile views for `ProjectPass`, `TalkPass` (pinned single-row composer + scrollable messages), and `DrivePass` (collapsible UUID banner & secondary tools), stacked/non-clipping `TaskDetailModal` at `360px`/`390px`, `RemotePass` Mobile Controller Mode (demoting Android `self` host), and mobile-native `ScreenPass` gallery/camera/blank-canvas actions.
- **8-Language i18n & Mobile Geometry QA**: Synchronized 100% phrase coverage across all 8 languages (`hu`, `en`, `de`, `es`, `tr`, `ro`, `sk`, `sr`) and upgraded `verify-mobile-safety.mjs`, `verify-layout-geometry.py`, and `.agents/skills/ui-layout-geometry-qa` with mock-backed multi-viewport (`360×800`, `390×844`, `960×700`, `1280×800`, `1440×900`) mobile audits.

## [2.10.1] - 2026-12-12

### Security & Legal Compliance (`SkillPass` + `skillpass.space`)
- **RemotePass / TalkPass P0 LAN Beacon & HMAC RPC Hardening (`filepass-sync`)**: Removed raw `account_hash` / `sync_key_hash` fields from unauthenticated UDP LAN beacons (`v: 2`) in favor of one-way domain-separated discovery tags, and bound P2P RPC authorization (`authorize_rpc`) to verified `conn.remote_id()` + target node ID via constant-time HMAC-SHA256 proof (`ring::hmac`).
- **Daemon CORS Allowlist & MCP Filesystem Sandbox (`filepass-daemon`)**: Replaced wildcard `AllowOrigin::any()` with a strict allowlist (`tauri://localhost`, loopback origins, `https://app.skillpass.space`, `https://skillpass.space`) and restricted MCP file tools (`skillpass_list_files`, `skillpass_read_file`, `skillpass_write_file`) to registered ProjectPass folders, `sync_dir`, and `SKILLPASS_MCP_ALLOWED_ROOTS` with credential/Vault path blocking and audit logging.
- **Network Sovereignty Profiles (`NetworkSovereigntyMode`)**: Added `standard`, `local_only` (`RelayMode::Disabled`, WebRTC `iceServers: []`), `eu_cosmos` (`relay.skillpass.space`), and `custom_self_hosted` modes exposed in `/api/diagnostics`.
- **Legal Documentation, Installers & Tap Migration**: Synchronized `privacy.md`/`terms.md`/`support.md` with GDPR Art. 6 legal bases and real encryption posture, updated `installers/*` & `README.md` to `superskiller/skillpass-space` and `superskiller/tap/skillpass-space`, and fixed broken `/aszf` links via `https://skillpass.space/aszf`.

## [2.10.0] - 2026-12-12

### Added & Improved
- **Dynamic Marketplace (`superskiller/marketplace-registry` + `@skillpass/space-chrome@0.2.0`)**: Real install/uninstall across built-in and live Registry apps/widgets/webshops, 1-click Workspace template creation (`workspacePreset`), local Dev Manifest preview + `manifest.json` download + 1-click PR submission, and sandboxed `postMessage` (`skillpass:hello` -> `skillpass:host_ready`) WebPass bridge.
- **Zero-Knowledge Encrypted Profile Backup & Diff (`SpaceSyncCenter`)**: Client-side PBKDF2-SHA256 (250k iterations) + AES-256-GCM `.spvault.json` encrypted export/import, plus delta column (`Δ`) and collapsible JSON metadata diff on cloud sync conflicts.
- **Full 8-Language Localization (`verify:i18n`)**: Eliminated all 1,348 untranslated UI lines and hardcoded `hu-HU` locale calls across 47 files; added `tr(hu, en)`, `translatePair`, 8-language phrase coverage (`hu`, `en`, `de`, `es`, `tr`, `ro`, `sk`, `sr`), and automatic `<html lang>` sync.
- **CopyPass OS Integration & Modular SDK (`@skillpass/app-copypass@2.10.0`)**: Extracted pure green-fit capacity planner engine & unit tests plus 1-click Windows `.reg` download and macOS Finder Quick Action clipboard export inside CopyPass.
- **Production Resilience & Store Compliance (`ErrorBoundary`, `verify:store`, `verify:e2e`)**: Added app- and module-level React `ErrorBoundary`, enforced mobile Store self-update/APK-download restrictions (`isMobileStoreBuild()`), exposed mandatory in-app Privacy Policy & Account Deletion links, migrated default updater to `superskiller/skillpass-space` (with archive fallback + Pages rollback URL allowlist), and added headless Playwright E2E smoke tests.

## [2.9.2] - 2026-12-10

### Fixed & Improved
- **Cross-Platform SkillPass.ID Auth**: Added native Android `AuthWebViewDialog` bypassing Chrome Local Network Access loopback hangs, awaited token exchange before callback HTML, and improved desktop window focus return.
- **Space Deck, WebPass & Store Compliance**: Mobile ring gauge centering fix, instant language switcher on Early Alpha Terms Gate, and automated zero-redirect Microsoft Store `.exe` hosting on GitHub Pages.

## [2.8.1] - 2026-12-08

### Added — In-App Self-Updater & Offline Local Version Rollback Vault
- **Update Modes (`Automatikus` / `1 kattintásos` / `Kézi`)**: Configurable check interval, automatic local snapshot before applying an update, and retention count via `/api/updates/prefs` and Settings -> Frissítések.
- **Verified In-Place Replacement**: Downloads release packages alongside sibling `checksums.txt`, verifies SHA-256 digests (`sha2`), and applies upgrades in-place across macOS (`.dmg` mount + `/Applications/SkillPass Space.app` swap + clean relaunch), Windows (`/S` silent NSIS installer), and Linux AppImage swap.
- **Offline Local Rollback Archive**: Stores verified version packages in `~/.config/skillpass/versions/` with `backup-current`, `list`, `rollback` (zero GitHub network dependency), and `delete` endpoints (`/api/updates/rollbacks`).

## [2.8.0] - 2026-12-08

### Added & Improved
- **ScreenPass Stúdió (`ScreenPassView`, `psdCodec`, `pdfExporter`)**:
  - Képernyő, többmonitoros, ablak, kijelölt terület és görgetős összefűző felvétel, videórögzítés (`MediaRecorder`), rajzoló/szerkesztő rétegkezelő (`PNG`, többoldalas `PDF` és rétegzett `.PSD` oda-vissza kompatibilis exporttal), valamint 1 kattintásos továbbadás NotesPass-ba, ProjectPass-ba és ClipPass-ba.
- **ClipPass & SkillPass Space Gyorsvezérlő (`ClipPassView`, `⌘⇧V` / `Ctrl+Shift+V`)**:
  - Okos vágólap-előzmények + `Prompt`, `SKILL.md`, `Guardrail`, `Eval` és `Agent Preset` tárhely adatvédelmi/szinkronizációs szabályokkal (`sync_scope` / `share_scope`) és beépített Space gyorsindítóval.
- **SuperSkiller (`github.com/superskiller`) Marketplace & QA/Zero-Trust Standard (`StoreModal`, `docs/MARKETPLACE_STANDARD.md`)**:
  - 6 kategória (`app`, `widget`, `workspace`, `datasource`, `model`, `database`), on-demand moduláris betöltés, 5 kapus QA és Anti-Exfiltration szabvány (`MARKETPLACE_MANIFEST_SCHEMA.json`), sablon-munkatér telepítés és aktív munkatér exportálása Marketplace csomagként.
- **Munkatér RBAC & Védett Adatforrások / Tanuló Adatbázisok (`SettingsModal`, `filepass-daemon`)**:
  - Részletes tagonkénti szerepkörök (beleértve a `restricted_app` célnézetet engedélyezett appokkal és widgetekkel), valamint adatlopás-elleni (`prevent_raw_export`, `encrypted_at_rest`, `ai_inference_only`, `watermark_queries`, `audit_reads`) adatforrás-védelem.
- **NotesPass Pro, DrivePass Pro, P2P Gépnév & Vault 3-2-1 Redesign**:
  - Jegyzetmappák, 1 kattintásos `.md` export, projekt/feladat aljegyzetek és alfeladatok, átnevezhető/színezhető munkaterek, DrivePass valós idejű scan-folyamatjelző és leíró mezők, valamint újraépített 3-2-1 Vault katalógus.
- **RemotePass Többplatformos Javítás (`remote_host.rs`, `RemotePassView.tsx`)**:
  - Natív Windows többmonitoros felsorolás (`EnumDisplayMonitors`), DPI-tudatos képernyőfelvétel és `SendInput` egér/billentyűzet vezérlés; macOS interaktív Képernyőfelvétel / Accessibility jogosultságkérő gombok és lépésről lépésre útmutató; élő `75 ms` egérmozgatás (`CGWarpMouseCursorPosition`), `object-fit: contain` koordináta-korrekció és pontos képkocka hibaüzenetek.

## [2.7.1] - 2026-12-07

### Fixed & Added
- **Mobil UI Biztonsági Rendszer (Samsung S25 Ultra fejléc-átfedés javítás)**:
  - Az `.app-topbar-mobile` szigorúan egysoros (`flex-wrap: nowrap; height: auto`), és az `@media (max-width: 1200px)` tördelési szabály már nem csúsztatja le a mobil jobb oldali ikonokat a szivárványsávra és az oldalak fejlécére.
  - Letisztult mobil fejléc (kereső, téma, profil/értesítések, menü) + automatikus regresszióvédelmi script (`npm run verify:ui`).
- **Android SkillPass.ID Első Próbálkozásos Belépés Javítása (`filepass-auth`, `App.tsx`)**:
  - Automatikus 5 próbálkozásos exponenciális backoff retry friss HTTP/TLS klienssel az átmeneti háttérből visszatérő DNS/kapcsolódási hibákra (`No address associated with hostname`) a token, discovery, userinfo, JWKS és refresh hívásoknál.
  - Gyorsabb (700 ms-os) háttér/előtér állapot-szinkron visszatéréskor + automatikus felhő szinkron letöltés belépés után.
- **NotesPass & AutoPass Teljes Eszközök Közötti Felhő Szinkron (`filepass-vault`, `NotesPassView.tsx`, `SettingsModal.tsx`)**:
  - A NotesPass jegyzetek (egyedi `#RRGGBB` színekkel, címkékkel, ellenőrzőlistákkal, projektkapcsolattal) és az AutoPass automatizmusok bekerültek a Space Cloud Sync pillanatképbe LWW (`updated_at_ms`) ütközéskezeléssel.
  - Új **NotesPass Szinkron Sáv** közvetlenül a NotesPass tetején: jelzi, ha nincs bekapcsolva a szinkron, **1 kattintással bekapcsolható + szinkronizálható**, és automatikus háttérmentést futtat.
- **macOS CI Stabilitás (`crates/filepass-sync/src/remote.rs`)**:
  - A `RemoteP2pNode::endpoint_addr()` loopback fallback címet ad `bound_sockets()`-ból az izolált `macos-latest` CI futtatókon.

## [2.7.0] - 2026-12-07

### Added & Improved
- **Android SkillPass.ID OIDC/PKCE Bejelentkezés Javítás (`release.yml`, `filepass-auth`, `App.tsx`, `AccountMenu.tsx`)**:
  - Android 11+ `<queries>` böngésző-láthatóság, `android:launchMode="singleTask"`, deep-link `<intent-filter>` (`space.skillpass.desktop` és `https://app.skillpass.space/auth/`), `MainActivity.onNewIntent` / `handleIncomingAuthIntent`, `consumePendingAuthCallback()` és `onResume` → `skillpass:auth-resumed` / `skillpass:auth-callback` híd.
  - Mobil böngésző automatikus visszaugrás (`space.skillpass.desktop://auth-done`) és 180 mp-es elakadás-lejárat (`login_started_at_ms`).
- **Homogén Design Újratervezés (`styles.css`, `superapp.css`, `AppTopbar.tsx`)**:
  - **Light mód**: Antigravity + Claude.ai meleg alabástrom felület (`#faf9f5` vászon, `#ffffff` panelek, `#f4f2ec` másodlagos felületek, `#e6e3da` finom elválasztók).
  - **Dark mód**: Visual Studio Code Dark Modern színvilág (`#181818` vászon/oldalsáv, `#1f1f1f` panelek, `#252526` kiemelések, `#0078d4` akcentus).
  - **Pulzáló Szivárványsáv & `app.skillpass.space` fejléc**: Folyamatosan pulzáló, színváltó 3 px-es spektrumsáv a felső fejléc (logó + egységes `⌘K` kereső + tárhely/szinkron kapszulák + SkillPass.ID profilgyűrű) és az alatta lévő **munkatér-sáv** (`+ Új munkatér`, `Rendezés`) között.
- **Munkatér-alapú Kedvencek & Húzható Sorrendezés (`AppRail.tsx`, `EcosystemSwitcher.tsx`)**:
  - A bal oldali sáv kizárólag az aktuális munkatér kedvenc appjait jeleníti meg; a bal felső logóra kattintva elérhető az alkalmazáskereső, csillaggal történő kedvencelés és élő Pointer Events drag-and-drop sorrendezés.
- **NotesPass Pro Újratervezés (`NotesPassView.tsx`, `src-tauri/src/lib.rs`)**:
  - Véletlen kikattintás elleni védelem a felugró szerkesztőben (Markdown szerkesztés / előnézet / osztott nézet, azonnali 300 ms autosave).
  - Egyes jegyzetek kiszervezése külön OS-ablakba (`open_note_window` + valós idejű kereszt-ablakos szinkron).
  - Projekthez rendelt jegyzetek látható `FELADAT` szalaggal, élő Kanban státusz-váltóval és projekt-linkkel.
  - Tömör (nem átlátszó) kártyafelületek 4 px-es tömör élsávval, egyedi `#RRGGBB` színválasztóval és interaktív `#címke` stúdióval.
- **RemotePass Iroh QUIC P2P + Multi-Monitor Fal (`remote.rs`, `remote_host.rs`, `RemotePassView.tsx`)**:
  - Valódi Iroh QUIC P2P (`ALPN b"skillpass/remote/1"`) és LAN UDP `47839` felderítés, 6+ kijelzős Grid / Spatial Map nézet.
- **ContactsPass, AutoPass & ModellPass Újratervezések**:
  - 3-paneles ContactsPass CRM (360° adatlap, cégfa, CSV/vCard export), AutoPass vizuális Shortcuts stúdió (`MIKOR → HA → AKKOR` kártyák és 3 lépéses varázsló), valamint egyenletes kártyaméretű ModellPass RAM/tárhely kompatibilitás-mérővel.

## [2.6.0] - 2026-12-06

### Added & Improved
- **Single-Source SkillPass.space Cloud Sync (`space-sync`)**:
  - Added `/api/v1/space-sync` MinIO object storage endpoint to `skillpass.space` (`space-sync.ts` / `route.ts`), authenticated via SkillPass.ID token.
  - All app settings and local workspace data (`ProjectPass`, `TalkPass`, `ContactsPass`, `DrivePass`, `AgentPass`, `RemotePass`, `SharePass`, `TicketsPass`, workspaces, hotlist, custom dictionaries) now sync **exclusively** to `https://app.skillpass.space/api/v1/space-sync` (SkillPass.ID is strictly for authentication; legacy `sios.ws` / `skillpass.id` data sync endpoints are rejected/migrated).
  - Cloud sync is **opt-in (`cloud_sync_enabled: false` by default)** so local data never leaves the machine unless explicitly enabled.
- **Redesigned Settings UI (`SettingsModal.tsx`)**:
  - New responsive two-column layout with clear **"Mit kapsz ettől?"** explanations for every tab, dedicated ON/OFF SkillPass.space Sync hero card, and dedicated per-app settings cards for all 8 modules (`FilePass`, `EditPass`, `ProjectPass`, `TalkPass`, `DrivePass`, `RemotePass`, `AgentPass`, `Vault`).
- **EditPass Multi-Folder Project Explorer (`EditPassView.tsx`, `EditPassExplorer.tsx`)**:
  - Top project switcher bar to switch between projects, create new projects, and attach/select **multiple folders** (active folder, mounted volumes, multi-select subfolder picker, custom paths) rendered together in the left VS Code-style multi-root sidebar tree.
- **AgentPass & Built-in MCP Server (`AgentPassView.tsx`, `agents.rs`, `mcp.rs`, `skillpass mcp`)**:
  - Collected coding agents (`Codex`, `Claude`, `Antigravity`, `Gemini`), local LLM models (`Ollama`, Apple `MLX` auto-discovery & live execution), and MCP clients (`Perplexity`, `Grok`) in a unified workspace.
  - Built-in JSON-RPC 2.0 MCP server (18 tools, 6 resources) exposed via both HTTP `POST /mcp` and CLI stdio (`skillpass mcp`) with one-click copyable configs for all supported agents.
- **Two-Way ProjectPass <-> Agent <-> TalkPass Integration (`ProjectPassView.tsx`, `TaskDetailModal.tsx`)**:
  - Dispatch projects and individual tasks directly to AI agents (`Agent Sessionök` tab & `Kiosztás Agentnek`), automatically logging every session into a TalkPass channel and allowing one-click ingestion of agent responses back into ProjectPass tasks.

## [2.5.2] - 2026-12-06

### Changed & Fixed
- **Binary & Background Item Rename (`skillpass-space`)**: Renamed the Tauri desktop crate/executable/library from `filepass-commander-tauri` (`filepass_commander_lib`) to `skillpass-space` (`skillpass_space_lib`) so background processes, Activity Monitor entries, and OS login items clearly identify SkillPass Space.
- **macOS Login Items Association**: Added `AssociatedBundleIdentifiers` (`space.skillpass.desktop`) to `~/Library/LaunchAgents/space.skillpass.desktop.plist` in `autostart.rs`, linking the LaunchAgent directly to `SkillPass Space.app` in macOS Login Items & Background Activity.
- **Windows NSIS Upgrade Cleanup**: Removed legacy `filepass-commander-tauri.exe` during install/uninstall hooks in `nsis-hooks.nsh` alongside registering `skillpass-space.exe --autostart`.

## [2.5.1] - 2026-12-06

### Fixed & Added
- **Windows SkillPass.ID OAuth Callback Hardening**: Guarded `start_login_with_hint` against double-click listener cancellation that killed the active loopback port (`ERR_CONNECTION_REFUSED`), extended the loopback listener timeout to 600s, delayed response flush teardown asynchronously (1500ms), and added a manual callback URL fallback (`complete_manual_callback` / `POST /api/auth/skillpass/complete-callback`) in `AccountMenu`, `VaultView`, and the top banner.
- **1-Click In-App Updater (`POST /api/updates/install`)**: Replaced `<a target="_blank">` installer links inside WebView2 with native daemon download + OS installer launch (`ShellExecuteW` on Windows, `open` on macOS, `xdg-open` on Linux) and a 1-click **"Frissítés telepítése"** CTA in Settings -> Updates.
- **Topbar Overflow Fix**: Constrained `.ws-select-wrap` width so workspace names truncate cleanly without overlapping the command palette button (`⌘⇧P`).
- **Dark-Mode Brand Assets & README**: Added high-contrast dark/light `1024x1024` GitHub organization avatar SVGs/PNGs (`docs/brand/github-org-avatar-{dark,light}.{svg,png}`) and adaptive `<picture>` logo header in `README.md`.

## [2.5.0] - 2026-12-06

### Added & Improved
- **EditPass IDE — „Mentés másként” (Save As) párbeszédablak (`SaveAsModal.tsx`)**: Bármely nyitott fájl vagy új jegyzet elmenthető választott célmappába, kötetre vagy új névre interaktív mappaböngészővel (`↑`, új mappa létrehozása helyben, felülírási figyelmeztetés, választható „Mentés másolatként új lapon”), valamint `Ctrl/Cmd+S` és `Ctrl/Cmd+Shift+S` gyorsbillentyűkkel.
- **EditPass IDE — VS Code-szerű bal oldali Projekt & Fájlfa oldalsáv (`EditPassExplorer.tsx`)**:
  - **Nyitott fájlok (Open Editors)** szekció több fájl kényelmes kezeléséhez és azonnali **„Összes mentése”** gombbal.
  - **Lusta rekurzív Projekt Fájlfa** szűréssel, ProjectPass projektmappák és meghajtók egykattintásos váltásával, egyéni mappaútvonal megnyitásával és közvetlen új fájl / új mappa létrehozással.

## [2.4.2] - 2026-12-06

### Fixed
- **macOS Apple Silicon & Intel `.dmg` / `.app` Aláírási Hiba Javítása**:
  - Korábban a macOS `.app` binárisa nyers `linker-signed` ad-hoc aláírást kapott (`Info.plist=not bound`, `Sealed Resources=none`), amitől a `codesign --verify --deep --strict` elbukott (*„code has no resources but signature indicates they must be present”*) és a macOS Gatekeeper **„Az alkalmazás sérült, helyezd a Kukába”** hibát dobott másoláskor/indításkor.
  - Mostantól a CI és a helyi build is tisztítja a kiterjesztett attribútumokat (`xattr -cr`), szabályosan lepecsételi az `Info.plist`-et és az erőforrásokat (`codesign --force --deep --sign - --identifier "space.skillpass.desktop"` vagy Developer ID + Apple Notarization secret megléte esetén azzal), szigorúan ellenőrzi `codesign --verify --deep --strict`-tel, majd tiszta `hdiutil create` `.dmg`-t csomagol és a felcsatolt `.dmg` belsején is lefuttatja az ellenőrzést.

## [2.4.1] - 2026-12-06

### Improved
- **DrivePass — Gépek és azon belül meghajtók hierarchikus fa (`DrivesView.tsx`, `styles/superapp.css`)**:
  - A bal oldali sáv immár gépekre bontva (helyi gép + P2P párosított / távoli eszközök, laptop/szerver/mobil ikonokkal és Online/Offline státusszal) jeleníti meg az adott géphez tartozó belső és külső meghajtókat.
  - Keresőmező gép- és meghajtónévre, **Online** szűrő, **Összes kinyitása / becsukása**, gép-szintű KPI számláló, valamint `Gép › Meghajtó` útvonaljelző (breadcrumb) a jobb oldali adatlapon.

## [2.4.0] - 2026-12-06

### Added
- **Lokális, ingyenes CPU alapú diktálás a TalkPass-ban (`@huggingface/transformers` + Whisper ONNX)**:
  - Dedikált Vite ES Web Worker (`whisperWorker.ts`) `device: "wasm"`, `dtype: "q8"`, egyszálú (`numThreads = 1`) ONNX Runtime konfigurációval, így teljesen ingyenesen, helyi CPU-n és böngészőben/WebView-ban gyorsítótárazva fut internetes API nélkül.
  - Választható modellek (`WHISPER_MODELS`): `onnx-community/whisper-base` (ajánlott), `onnx-community/whisper-small` (legpontosabb magyar) és `onnx-community/whisper-tiny` (ultragyors / mobil), valamint nyelv- és Auto-küldés választó (`TalkDictationPanel.tsx`).
  - Saját 16 kHz mono PCM hangrögzítő (`Pcm16kRecorder` a `whisperDictation.ts`-ben) valós idejű hangerő-jelzővel mind a TalkPass csevegőmezőjében (azonnali `@`/`+`/`#` és TensorFlow.js szándékfelismeréssel), mind a Jegyzet & Átirat szerkesztőben.

## [2.3.1] - 2026-12-06

### Fixed & Improved
- **Android USB OTG / SD Hotplug Auto-Detection**: `MainActivity` now registers `UsbManager.ACTION_USB_DEVICE_ATTACHED` / `DETACHED` and `StorageManager.StorageVolumeCallback` (API 30+), scheduling delayed rescans (`0ms`, `900ms`, `2500ms`) and dispatching `skillpass:volumes-changed` directly to the WebView when external drives mount or unmount while the app is open.
- **Automatic Volume Polling & 1-Tap Refresh Button**: `App.tsx`, `FilePane.tsx`, and `DrivesView.tsx` listen for native `skillpass:volumes-changed` events, poll `/api/volumes` every 4 seconds while visible (showing toast notifications when external drives connect/disconnect), and provide a dedicated `RefreshCw` button right at the start of the `.drive-bar` for instant manual rescanning.

## [2.3.0] - 2026-12-06

### Added & Changed
- **TalkPass Multi-Peer WebRTC Calls (`webrtcCall.ts`, `TalkCallStage.tsx`)**: Valódi STUN mesh több résztvevős hang-, videó- és képernyőmegosztás `RTCPeerConnection`-nal, `replaceTrack` alapú azonnali képernyőváltással, valós idejű hangerő-jelzővel (`AudioContext`), kamera/mikrofon eszközválasztóval és szerver nélküli kézi P2P (Base64 SDP Offer/Answer) kapcsolattal.
- **Böngészős Vendég Hívásoldal & Nyilvános Jelzőcsatorna (`/call/{room}`, `/ws/call`)**: Token nélkül böngészőből is csatlakozható híváslink megosztás és 1-kattintásos *Vendég teszt* ablak.
- **Natív Média Jogosultságok**: `Info.plist` (macOS kamera/mikrofon/lokális hálózat) és Android CI `RECORD_AUDIO`, `CAMERA`, `MODIFY_AUDIO_SETTINGS`.
- **Teljes Strukturális Refaktorálás & UI/UX Polish**: `AppTopbar.tsx`, `AppRail.tsx` és `TalkWhiteboard.tsx` modulokra bontás, `React.lazy` + `Suspense` kódhasítás a nehéz modulokhoz, külön `styles/superapp.css` stíluslap és sötét Teams/Meet-szerű lebegő vezérlődock.

## [2.2.0] - 2026-12-06

### ProjectPass Részletes Adatlap & TalkPass AI / TensorFlow.js
- **ProjectPass részletes projekt adatlap:** szerkeszthető projekt adatlap KPI sávval (ügyfél, projektvezető, prioritás, kezdés/határidő, költség/órakeret, Git/munkatér URL, csapattagok, Markdown leírás és előnézet).
- **4 feladatnézet & részletes feladat popup (`TaskDetailModal`):** váltás **Kanban**, **Lista**, **Táblázat** és **Határidők** nézet között, keresővel és felelős/prioritás szűrőkkel; bármelyik feladatra kattintva megnyílik a részletes felugró adatlap (Markdown leírás előnézettel, felelős, határidő, ellenőrzőlista alfeladatokkal, csatolt fájlok és **feladathoz rendelhető helyi/külső/DrivePass mappa**).
- **TalkPass okos parancsok (`@`, `+`, `#`):**
  - `@` személy meghívása (új személyt is felvesz a névjegyekhez és a szobába),
  - `+` projekt csatolása vagy azonnali új projekt létrehozása,
  - `#` feladat kiválasztása vagy létrehozása a csatolt projektbe.
- **Beépített TensorFlow.js AI asszisztens:** helyi, offline neurális szándékfelismerő (`@tensorflow/tfjs`) a TalkPass csevegésben — automatikusan felismeri, ha a felhasználó projektet és/vagy feladatot szeretne létrehozni vagy embert meghívni, és 1 kattintásos végrehajtást ajánl előre kitöltött mezőkkel.

---

## [2.1.1] - 2026-12-06

### Vizuális & Felületi Javítások (UI Polish)
- **Varázsló (OnboardingWizardModal) háttér & gombok javítása:** a `.modal-box` osztály és a kiegészített CSS téma-változók (`--surface`, `--bg-elevated`, `--bg-soft`, `--text-muted`, `--accent`, `.btn-primary`, `.muted-sm`) használatával a Varázsló ablak, az App-váltó popover és a kártyák minden nézetben tiszta, nem áttetsző, kontrasztos hátteret és egységes gombokat kaptak.
- **Egysoros felső eszköztár (Topbar) javítása:** a márkanév (`SkillPass Space`) többé nem törik két sorba, a felső gombsor (`Appok`, `Keresés`, `Store`, `Varázsló`, `Beállítások`, fiók menü) egyetlen tiszta vízszintes sorban marad normál asztali szélességnél is.

---

## [2.1.0] - 2026-12-06

### SkillPass Space Szuperapp Kiadás (Super App Edition)
- **ProjectPass (Projektek, Kanban & Meghajtók):** teljes körű projekt- és feladatkezelő (Kanban + Lista nézet, felelősök, határidők, prioritás), több gépen / USB meghajtón / P2P mappán / Google Drive linkeken átívelő mappacsatolással és 1 kattintásos fájl/mappa küldéssel a FilePassból és az EditPassból.
- **TalkPass (Teams-jellegű kommunikáció, Hangátírás & Whiteboard):** csoportszobák és megbeszélések élő beszélőkhöz kötött hangátírással, valós idejű felirat-fordítással, közös Markdown jegyzetekkel, interaktív HTML5 Whiteboard vászonnal, hang/videó/képernyőmegosztással és felvétellel, valamint 1 kattintásos **Konvertálás Projektté / Feladattá** funkcióval.
- **RemotePass & NodePass (Távoli Képernyő & Vezérlés):** PIN-védett WebRTC képernyőmegosztás és távoli beviteli vezérlés (`/ws/signal`), vágólap-küldéssel, megerősítő sávval, azonnali leállítással és VPS/SSH compliance ellenőrzőlistával.
- **EditPass IDE & Dokumentumstúdió (önálló alkalmazás):** több lapos (`.md` alapértelmezett) szerkesztő autosave-vel és jóváhagyásos bezárással, 1 kattintásos fájl/mappa útvonal másolással, HTML/Word/PDF exporttal, színes CSV táblázattal, teljes Git verziótörténettel és 1 kattintásos visszaállítással (`/api/git/log`, `/api/git/show`, `/api/git/restore`), valamint beépített BLAKE3 & biztonsági ellenőrzővel.
- **Space Hub (SharePass, ContactsPass, TicketsPass, NewsPass):** `shr.skillpass.space` + közvetlen LAN (`/s/{slug}`) letöltésszámlálós fájlmegosztás, egyesített névjegyzék (SkillPass.ID + DrivePass + P2P gépek), SkillPass.ID & GitHub hibajegyek, valamint élő **NewsPass** hírfolyam az `aibootcamp.hu/cikkek/` oldalról.
- **Ökoszisztéma App-váltó & Varázsló:** gyors váltás a SkillPass Space modulok és a testvér munkaterek (`app.skillpass.id`, `app.superskiller.com`, `app.aibos.club`, `app.ai2know.it`, `app.aiagentekagyakorlatban.hu`, `app.aiaudit.club`, `app.monitor.cat`, `app.aibootcamp.hu`) között + 5 lépéses bemutató Varázsló.

---

## [2.0.4] - 2026-12-06

### DrivePass Meghajtókezelő & P2P Gépek Közötti Szinkron
- **Szétesett DrivePass elrendezés javítása:** dedikált függőleges `.drives-workspace`, `.drive-card`, `.drive-detail-card` és `.btn-sm` fül-stílusok, így a meghajtólistán semmi nem tömörül össze vízszintesen és minden gomb/bemeneti mező egységes megjelenésű.
- **Eszközök közötti meghajtó-láthatóság (Mac ↔ Android ↔ Windows):** ha bekapcsolod egy meghajtón a *„Megosztás a saját bejelentkezett gépeim között”* opciót és a gépek párosítva vannak a P2P Sync fülön, a meghajtóleltárak (`.skillpass-drives/`) automatikusan átkerülnek a többi eszközöd DrivePass nézetébe is (`Távoli · <eszköznév>` jelzéssel).
- **macOS `/System/Volumes/Data` duplikátum takarítása:** az elavult szkenneletlen másodlagos kötet-bejegyzés automatikusan törlődik.

---

## [2.0.3] - 2026-12-05

### Külső tárhely & meghajtókezelés minden platformon / Cross-Platform External Drives
- **Android USB-C / OTG és SD kártyák felismerése:** a natív Android `StorageManager` + `StatFs` + `BroadcastReceiver` (`ACTION_MEDIA_MOUNTED`/`EJECT`) és `/proc/mounts` közösen listázza a csatlakoztatott külső tárolókat a valós névvel és kapacitással mind a **FilePass**-ban, mind a **DrivePass** meghajtóleltárban.
- **macOS `/Volumes` & duplikátum javítás:** minden `/Volumes/*` külső meghajtó automatikusan külső USB/tárolóként jelenik meg, és megszűnt a duplikált `Macintosh HD` kártya.
- **Windows & Linux:** Windows-on az `USB`/`SD`/`MMC` buszú külső SSD-k pontosan külső meghajtóként azonosulnak; Linuxon a `/media/$USER/*` és `/run/media/$USER/*` csatolások is megjelennek.
- **Automatikus frissítés:** fókusz-visszaváltáskor és panel-frissítéskor újracsatolt USB meghajtók azonnal megjelennek újraindítás nélkül.

### Mobil UI & SkillPass.ID csiszolások / Mobile UI Polish
- **Tiszta nevek a sávokon:** a panelváltóban és morzsasávban `0` és `ated 0` helyett emberi név (`Belső tárhely`, `USB-tárolóeszköz 1`) jelenik meg.
- **Levágás nélküli alsó műveleti gombok & 2 soros útvonalsáv:** mobilon a `Másolás`, `Áthelyez` gombok tisztán kiférnek, az útvonalválasztó és a gyors szűrő pedig külön sorban, teljes szélességben használható.
- **Állapotsor-kontraszt & Android adaptív ikon:** világos témában jól olvasható sötét óra/ikonok felül; belső margóval ellátott Android indítóikon; **„Vissza a SkillPass Space-be”** gomb a sikeres böngészős belépés oldalán.

---

## [2.0.2] - 2026-12-05

### Android `Failed to fetch` végleges javítása (Samsung Galaxy S22 & Android 12–15)
- **`AndroidManifest.xml` & `network_security_config.xml`:** javítva a release APK-ban korábban `false`-ra értékelődő `${usesCleartextTraffic}` helyőrző (`android:usesCleartextTraffic="true"` + `@xml/network_security_config`), valamint a WebView `MIXED_CONTENT_ALWAYS_ALLOW` beállítása.
- **Beépített Tauri IPC tartalék csatorna (`daemon_api_proxy`):** ha bármely eszköz WebView-ja hálózati okból mégis blokkolná a helyi HTTP loopback kérést, a frontend automatikusan és észrevétlenül átvált belső Rust Tauri IPC-re (`fetch` → `tauri-ipc`), így a FilePass, a Vault, a P2P Sync és a SkillPass.ID is biztosan működik.
- **Közvetlen jogosultságkérő gomb:** a fájlkezelő jogosultsági kártyájáról közvetlenül megnyitható az Android *Összes fájl elérése* rendszerbeállítása.

### Részletes, többplatformos diagnosztikai jelentés (*Beállítások → Támogatás*)
- **Élő állapot-kártyák:** verzió és eszközmodell, daemon kapcsolat módja (`HTTP` vagy `Tauri IPC`), tárhely-jogosultság állapota (kötetszámmal és Android `MANAGE_EXTERNAL_STORAGE` / `/storage/emulated/0` teszttel), valamint SkillPass.ID és P2P Sync státusz.
- **Teljes hibariport & napló:** kliensoldali API hibagyűrű (utolsó 25 hiba), aktív útvonalak, háttérátviteli hibák, **Frissítés**, **Riport másolása** és **Mentés `.txt`** gomb minden eszközön (Windows, macOS, Linux, Android).

---

## [2.0.1] - 2026-12-05

### Verziózás & Támogatás / Clean Versioning & Support
- **Tiszta, növekvő verziószámozás (`v2.0.1` → `v2.0.2`, ...):** az `alpha.x` utótag helyett egyértelmű, sorban növekvő verziószámokkal jelennek meg a kiadások (`v2.0.1`, majd `v2.0.2`, stb.).
- **Fiókalapú támogatás & hibajegy:** bejelentkezett SkillPass.ID felhasználóként közvetlen privát hibajegy nyitható a [skillpass.id/hu/account/tickets/add](https://skillpass.id/hu/account/tickets/add) oldalon (automatikusan vágólapra másolt diagnosztikával); belépés nélkül GitHub visszajelzés / issue érhető el.

### Felületi javítások / UI Fixes
- **Fájlinformációk & Új fájl párbeszédablakok:** pótolva a hiányzó `.modal-card`, `.modal-md`, `.modal-body` és `.btn-xs` stílusokat, így átlátszó dobozok helyett tiszta, olvasható, kártyázott kimenetet kapnak.
- **Súgó & Gyorsbillentyűk ablak:** a fülgombok egységes `.btn-sm` / `.btn-sm.primary` megjelenést kaptak macOS-en és Windows-on is, az ablak alján közvetlen hibajegy/visszajelzés gombbal.

---

## [2.0.0-alpha.2] - 2026-12-05

### Javítások Windows-on / Windows Native Fixes
- **Felugró DOS / PowerShell ablakok teljes megszüntetése:** az automatikus indítás (`autostart`), a Windows Hitelesítőadat-kezelő (`CredReadW` / `CredWriteW` / `CredDeleteW`), valamint a böngészőnyitás (`ShellExecuteW`) közvetlen natív Win32 rendszerhívásokra állt át (`advapi32.dll`, `shell32.dll`), így induláskor és bejelentkezéskor többé egyetlen háttér-parancssori ablak sem villan fel.
- **Meghajtóleltár gyorsítótár:** a DrivePass hardver-lekérdezése 60 másodperces gyorsítótárat és csendes `stdin`-t használ.
- **Automatikus indítás:** minden kiadás már új verziószámmal jelenik meg, és a Registry-bejegyzés közvetlenül, segédprogram indítása nélkül frissül.

### Verziókövetés, Kiadási Jegyzetek & Visszaállás / Versioning & Rollback
- **Szekvenciális verziózás és `CHANGELOG.md`:** a korábbi `v2.0.0-alpha.1` kiadás érintetlen marad visszaállási célpontként.
- **Formázott kiadási jegyzetek:** a *Beállítások → Frissítések* fül tisztán formázott Markdown nézetet jelenít meg széteső nyers táblázatok és hosszú linkek nélkül, dátummal és állapottal (`Jelenlegi` / `Új kiadás` / `Korábbi verzió`).
- **Egykattintásos frissítés és visszaállás:** minden kiadásnál közvetlen, az aktuális operációs rendszerhez illesztett telepítő letöltés / **Visszaállás erre a verzióra** gomb érhető el (`.exe`, `.dmg`, `.apk`, `.AppImage`, `.deb`).

### Felület, Súgó & Ablakméretek / UI, Help & Responsive Layouts
- **Újratervezett Súgó & Gyorsbillentyűk ablak:** külön fülek a *Gyakori kérdések (FAQ)* és a *Gyorsbillentyűk* között, egységes görgetéssel (dupla belső görgetősáv nélkül), kétoszlopos elrendezéssel és frissített billentyűkombinációkkal (`F1`–`F8`, `⌘`/`Ctrl` felismerés).
- **Reszponzív ablakkezelés:** finomhangolt modálmagasságok (`dvh`) és panel-töréspontok kisebb kijelzőkhöz (`900px`–`1366px`, `720px` magasság és mobil).

---

## [2.0.0-alpha.1] - 2026-12-04

### Újdonságok / Initial Unified Release
- **FilePass kétpaneles fájlkezelő:** másolás és áthelyezés átnevezéssel, tab másolása a másik panelbe, Lista / Kompakt / Rács előnézeti nézetek, fájlnév és méret vágólapra másolása, OS-függő `⌘`/`Ctrl` gyorsbillentyűk.
- **DocPass Pro IDE & Előnézetek:** natív kép-, PDF-, videó- és hangelőnézet (HTTP `Range` streameléssel), GitHub-stílusú Markdown táblázat/feladatlista szerkesztő eszköztárral, CSV szivárványszínezés, IDE sorszámozás, keresés, automatikus piszkozatmentés, nem mentett kilépési védelem, Git verziókövetés és Markdown Tudásbázis panel.
- **SafeCopy, Mappa-összehasonlítás & 2-irányú szinkron:** folytatható SQLite átviteli sor 4 MiB ellenőrzőpontokkal, átviteli napló és rugalmas mappa-szinkron.
- **DrivePass Meghajtóleltár:** hardveres azonosítás külső és belső meghajtókhoz, Top 50 legnagyobb fájl/mappa statisztika, változásnapló, megosztási jogosultságok és opcionális felhős leltármentés.
- **SkillPass.ID & Többprofilos bejelentkezés:** Chrome-stílusú fejléc fiókváltó, értesítések, több helyi profil gyors váltással és felhős app-konfig szinkronnal.
- **Egykattintásos telepítők & Android mobil UI:** aláírt `.apk` + Android App Links (`app.skillpass.space`), Windows `.exe` NSIS telepítő, macOS `.dmg` (Apple Silicon & Intel) és Linux `.AppImage`/`.deb`.
