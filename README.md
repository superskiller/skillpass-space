<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/brand/github-org-avatar-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="docs/brand/github-org-avatar-light.svg" />
    <img alt="SkillPass Space logo" src="docs/brand/github-org-avatar-light.svg" width="96" />
  </picture>
</p>

# SkillPass Space — Universal Data Transport & Operations Platform

> [!NOTE]
> **Central Hub Repository:** **[github.com/superskiller/skillpass-space](https://github.com/superskiller/skillpass-space)**  
> **Modular Ecosystem Repositories (`github.com/superskiller/`):**
> - [`superskiller/skillpass-space`](https://github.com/superskiller/skillpass-space) — Központi keretrendszer, munkaterek, Rust motor és egységes letöltőközpont
> - [`superskiller/space-chrome`](https://github.com/superskiller/space-chrome) — `@skillpass/space-chrome` (hordozható fejléc & Space Deck Desktop/Mobil/`app.skillpass.space` felületre)
> - [`superskiller/pass-sdk`](https://github.com/superskiller/pass-sdk) — `@skillpass/pass-sdk` (szerződések, jogosultságok, önálló Dev Mock Host külső és belső fejlesztőknek)
> - [`superskiller/marketplace-registry`](https://github.com/superskiller/marketplace-registry) — Központi PR-alapú Marketplace katalógus automata QA/Store ellenőrzőkkel ([élő JSON](https://superskiller.github.io/marketplace-registry/index.json))
> - [`superskiller/app-copypass`](https://github.com/superskiller/app-copypass) — Önálló Dual-Mode CopyPass referencia modul

- **Official Website & Download Portal:** https://skillpass.space/
- **Account, Vault & Cloud Data Backend:** https://skillpass.id/

## Letöltés és egykattintásos telepítés / One-Click Download

Válaszd ki a rendszeredhez illő telepítőt, töltsd le, és indítsd el egy kattintással:

| Rendszer / Platform | Letöltés (1 kattintás) | Telepítés |
|---|---|---|
| **Windows 10 / 11 (x64)** | [SkillPass-Space-Windows-x64-Setup.exe](https://github.com/superskiller/skillpass-space/releases/latest/download/SkillPass-Space-Windows-x64-Setup.exe) · [MSI](https://github.com/superskiller/skillpass-space/releases/latest/download/SkillPass-Space-Windows-x64.msi) | Rendszerszintű (`perMachine`) `.exe` (`/S`) vagy `.msi` (`/qn`) telepítő. |
| **macOS (Apple Silicon M1–M4)** | [SkillPass-Space-macOS-AppleSilicon.dmg](https://github.com/superskiller/skillpass-space/releases/latest/download/SkillPass-Space-macOS-AppleSilicon.dmg) | Nyisd meg a `.dmg`-t és húzd a **SkillPass Space** ikont az *Applications* mappába (**Developer ID aláírt és Apple notarizált**). |
| **macOS (Intel)** | [SkillPass-Space-macOS-Intel.dmg](https://github.com/superskiller/skillpass-space/releases/latest/download/SkillPass-Space-macOS-Intel.dmg) | Nyisd meg a `.dmg`-t és húzd a **SkillPass Space** ikont az *Applications* mappába (**Developer ID aláírt és Apple notarizált**). |
| **Android (telefon / tablet)** | [SkillPass-Space-Android-arm64.apk](https://github.com/superskiller/skillpass-space/releases/latest/download/SkillPass-Space-Android-arm64.apk) | Nyisd meg a letöltött `.apk` fájlt és koppints a **Telepítés** gombra. |
| **Linux Desktop** | [AppImage](https://github.com/superskiller/skillpass-space/releases/latest/download/SkillPass-Space-Linux-x64.AppImage) · [.deb](https://github.com/superskiller/skillpass-space/releases/latest/download/SkillPass-Space-Linux-x64.deb) | Futtatható AppImage vagy `sudo apt install ./SkillPass-Space-Linux-x64.deb`. |

Összes kiadás és ellenőrzőösszeg: [GitHub Releases (`superskiller/skillpass-space`)](https://github.com/superskiller/skillpass-space/releases)

### Terminálos / Homebrew telepítés és eltávolítás

**macOS (Homebrew Cask):**
```sh
brew install --cask superskiller/tap/skillpass-space
# Eltávolítás:
brew uninstall --cask superskiller/tap/skillpass-space
```

**macOS & Linux (`sh`):**
```sh
curl -fsSL https://raw.githubusercontent.com/superskiller/skillpass-space/main/install.sh | sh
# Eltávolítás (a szinkronizált fájlok megmaradnak; teljes törléshez add hozzá: -s -- --purge):
curl -fsSL https://raw.githubusercontent.com/superskiller/skillpass-space/main/uninstall.sh | sh
```

**Windows (PowerShell):**
```powershell
irm https://raw.githubusercontent.com/superskiller/skillpass-space/main/install.ps1 | iex
# Eltávolítás:
irm https://raw.githubusercontent.com/superskiller/skillpass-space/main/uninstall.ps1 | iex
```

> **Első indítás tipp:**
> - **macOS:** a `.dmg` csomagok hiteles Developer ID tanúsítvánnyal aláírtak és Apple által notarizáltak.
> - **Windows:** SmartScreen jelzés esetén kattints a *További információ → Futtatás mindenképpen* gombra.
> - **Android:** engedélyezd a böngészőben az *Ismeretlen alkalmazások telepítése* opciót.

---

Open-source (`MIT OR Apache-2.0`) Rust + Tauri 2 + React/TypeScript suite combining **FilePass** (dual-pane commander, SafeCopy fault-tolerant transfer engine, and encrypted Iroh QUIC P2P folder synchronization) with encrypted credential & 3-2-1 backup cataloging.

## Workspace Crates
- `crates/filepass-core` — Unified `VfsUri`, volume/entry models, transfer DTOs
- `crates/filepass-vfs` — Async VFS router (`local://`, `archive://` for `.zip` / `.tar` / `.tar.gz`)
- `crates/filepass-transfer` — FilePass SafeCopy pipelined copy/move engine with adaptive buffers, per-volume scheduling, on-the-fly + read-back BLAKE3 verification, and selective failed-item retry
- `crates/filepass-sync` — Wire-compatible Iroh QUIC P2P folder sync engine (`~/.config/filepass/` compatible) + v0.5.6 live bridge
- `crates/filepass-vault` — Encrypted Secrets Vault + SQLite WAL/FTS5 3-2-1 Catalog + SkillPass.ID binding
- `crates/filepass-daemon` — Persistent HTTP + WebSocket API daemon (`skillpass-daemon`)
- `crates/filepass-cli` — `skillpass` CLI (`daemon`, `key`, `sync-status`, `ls`, `cp`, `hash`)
- `apps/commander-ui` — Tauri 2 + React + TypeScript SkillPass Shell UI (`FilePass`, `P2P Sync`, `Vault & 3-2-1`, `TalkPass`, `NodePass`)

## Raspberry Pi & Headless Linux (`apt`)

```sh
curl -fsSL https://superskiller.github.io/skillpass-space/apt/install-apt.sh | sh
systemctl --user enable --now skillpass
```

## Development Quick Start

```sh
# 1. Run all Rust workspace tests
cargo test

# 2. Build & preview React UI
cd apps/commander-ui
npm install
npm run build

# 3. Check Tauri 2 native wrapper
cargo check --manifest-path apps/commander-ui/src-tauri/Cargo.toml
```
