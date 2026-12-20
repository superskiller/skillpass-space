# Security Policy — SkillPass Space

SuperSkiller.com ZRt. follows a Coordinated Vulnerability Disclosure (CVD) policy aligned with the **EU Cyber Resilience Act (CRA, Regulation (EU) 2024/2847)**.

## Supported Versions

| Version | Supported |
| :--- | :--- |
| `2.40.x` (latest) | ✅ Yes |
| `< 2.40.0` | ⚠️ Upgrade to latest release |

## Reporting a Vulnerability

- **Security Contact:** `security@skillpass.space` (CC: `support@skillpass.id`)
- **Abuse / EU DSA Art. 16 Notice-and-Action:** `abuse@skillpass.space`
- **Do NOT** open public GitHub issues for undisclosed vulnerabilities, credentials, or personal data.

### What to Include
1. Affected version, OS, and module (e.g. `filepass-daemon`, `filepass-vault`, `SignPass`, `TalkPass`).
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
- **Tamper-Evident Audit Chain:** BLAKE3 chained local audit log for vault, sync, AI Act Annex III human-review, and consent events.
- **Supply Chain Integrity:** Every GitHub Release publishes `checksums.txt` (SHA-256) and a CycloneDX 1.5 JSON SBOM (`SkillPass-Space-sbom.cdx.json`).
