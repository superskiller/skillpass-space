# Security Policy — SkillPass Space

SuperSkiller.com ZRt. follows a Coordinated Vulnerability Disclosure (CVD) policy aligned with the **EU Cyber Resilience Act (CRA, Regulation (EU) 2024/2847)**.

## Supported Versions

| Version | Supported |
| :--- | :--- |
| `2.52.x` (latest) | ✅ Yes |
| `< 2.54.0` | ⚠️ Upgrade to latest release |

## Reporting a Vulnerability

- **Security Contact:** `security@skillpass.space` (CC: `support@skillpass.id`)
- **Abuse / EU DSA Art. 16 Notice-and-Action:** `abuse@skillpass.space`
- **Do NOT** open public GitHub issues for undisclosed vulnerabilities, credentials, or personal data.

### What to Include
1. Affected version, OS, and module (e.g. `filepass-daemon`, `filepass-vault`, `SignPass`, `TalkPass`, `WebPass`, `CleanPass`).
2. Reproduction steps or minimal proof of concept.
3. Expected vs. actual security impact.

### Response & Disclosure Timeline (90-Day CVD)
- **Acknowledgement:** within **48 hours** (24 hours for actively exploited critical vulnerabilities).
- **Triage & Fix Target:** critical issues patched within **14 days**; high/medium issues within **90 days**.
- **Public Advisory & Coordinated Disclosure:** **90 days** after report receipt (or earlier once a patched release is deployed).

## Security Architecture Highlights
- **Client-side Zero-Knowledge Cloud Sync (`SPZK1`):** `ChaCha20-Poly1305` + `BLAKE3` AEAD before upload; keys never leave the user's device.
- **At-Rest Local Database Encryption:** `SQLCipher` (AES-256-CBC + HMAC-SHA512) enabled by default on `catalog.db` (users may freely opt out to `plaintext_user_opted_out` after explicit risk confirmation).
- **Post-Quantum Hybrid P2P & Vault:** `NIST FIPS 203 ML-KEM-768` + `X25519` + `ChaCha20-Poly1305` over `Iroh QUIC / TLS 1.3`.
- **Tamper-Evident Audit Chain:** BLAKE3 chained local audit log for vault, sync, AI Act Annex III human-review, escalation (`CAS`), and consent events.
- **WebPass & Asset Import Hardening (`v2.52.0` / `v2.52.1`):** Strict `postMessage` origin allowlist (never `"*"` `targetOrigin`); `AgentShield` (`ecc_shield.rs`) blocks critical imported `SKILL.md` / prompt / MCP payloads (`HTTP 422`); unregistered domains (`worldatlasofdomains.com`, `atlasofdomains.com`) removed from both JS catalog and native Tauri `lib.rs` `__spFirstPartyRoots` with Rust-side `is_first_party_skillpass_host` guard before injecting `sub`/`email`; one-time consent before sending `login_hint` to non-SuperSkiller operators (`Everengine Kft.` / `WorldAtlasOfAI`).
- **Scoped MCP Tokens (`ProjectPass` M1):** 256-bit `CSPRNG` task-bound tokens (`spmcp_*`), stored as `SHA-256` hash only, restricted strictly to `/mcp` and single `project_id`/`task_id` scope; `maker != approver` and `dispatcher != approver` four-eyes checks on `HIGH_RISK_ACTION_APPROVAL`; `A5_HARD_STOP` enforced server-side.
- **Auto-Draft Secret Hygiene:** `saveAccountAutoDraft` recursively strips `api_key`, `secret`, `token`, `password`, `mailgun`, `s3_*`, and `private_key` keys before writing to `localStorage`.
- **BYO CLI & Companion Suite Boundary:** External `BYO CLI` agents (OpenAI, Anthropic, Google) are user-owned accounts — NOT SuperSkiller processors. Closed-source companion desktop apps (`SP-DEV-*`, `suite-context.json`, `sibling-assertion`) are licensed separately from the `MIT OR Apache-2.0` open-source core.
- **Store Build Compliance:** `is_store_managed_build()` / `VITE_STORE_BUILD=1` hard-blocks self-updates and remote `app_update` commands in mobile and desktop Store editions.
- **Supply Chain Integrity:** Every GitHub Release publishes `checksums.txt` (SHA-256) and a CycloneDX 1.5 JSON SBOM (`SkillPass-Space-sbom.cdx.json`).
