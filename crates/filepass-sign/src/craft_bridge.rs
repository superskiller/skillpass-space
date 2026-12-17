use serde::{Deserialize, Serialize};
use std::path::Path;
use std::process::Command;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CraftAppStatusDto {
    pub id: String,
    pub name: String,
    pub installed: bool,
    pub app_path: String,
    pub has_mcp: bool,
    pub signpass_role: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CraftEcosystemProbeDto {
    pub pdfcraft_cli_available: bool,
    pub pdfcraft_cli_path: String,
    pub apps: Vec<CraftAppStatusDto>,
}

/// Detects installed Craft suite applications and `pdfcraft` CLI/MCP on the host OS.
pub fn probe_craft_ecosystem() -> CraftEcosystemProbeDto {
    let mut pdfcraft_path = String::new();
    for cand in [
        "/opt/homebrew/bin/pdfcraft-cli",
        "/usr/local/bin/pdfcraft-cli",
        "/Applications/PdfCraft.app/Contents/MacOS/pdfcraft",
    ] {
        if Path::new(cand).exists() {
            pdfcraft_path = cand.to_string();
            break;
        }
    }
    if pdfcraft_path.is_empty() {
        if let Ok(out) = Command::new("which").arg("pdfcraft-cli").output() {
            if out.status.success() {
                pdfcraft_path = String::from_utf8_lossy(&out.stdout).trim().to_string();
            }
        }
    }

    let craft_defs: &[(&str, &str, &str, bool, &str)] = &[
        (
            "pdfcraft",
            "PdfCraft",
            "/Applications/PdfCraft.app",
            true,
            "PDF szerkezeti előkészítés, sanitizáció, redakció",
        ),
        (
            "vectorcraft",
            "VectorCraft",
            "/Applications/VectorCraft.app",
            false,
            "Vektoros aláírás & céges bélyegző SVG készítése",
        ),
        (
            "photocraft",
            "PhotoCraft",
            "/Applications/PhotoCraft.app",
            false,
            "Fotózott aláírás & pecsét háttérmentesítése",
        ),
        (
            "filmcraft",
            "FilmCraft",
            "/Applications/FilmCraft.app",
            true,
            "Videós átadás-átvétel & jognyilatkozat boríték",
        ),
        (
            "effectcraft",
            "EffectCraft",
            "/Applications/EffectCraft.app",
            true,
            "VFX / Proof leadási anyagok hitelesítése",
        ),
        (
            "soundcraft",
            "SoundCraft",
            "/Applications/SoundCraft.app",
            true,
            "Hanganyag licenc & szinkron-szerződés hitelesítése",
        ),
        (
            "artcraft",
            "ArtCraft",
            "/Applications/ArtCraft Launcher.app",
            false,
            "Kreatív & Design jognyilatkozatok",
        ),
    ];

    let apps = craft_defs
        .iter()
        .map(|(id, name, path, has_mcp, role)| CraftAppStatusDto {
            id: (*id).to_string(),
            name: (*name).to_string(),
            installed: Path::new(path).exists() || (*id == "pdfcraft" && !pdfcraft_path.is_empty()),
            app_path: (*path).to_string(),
            has_mcp: *has_mcp,
            signpass_role: (*role).to_string(),
        })
        .collect();

    CraftEcosystemProbeDto {
        pdfcraft_cli_available: !pdfcraft_path.is_empty(),
        pdfcraft_cli_path: pdfcraft_path,
        apps,
    }
}

pub fn open_pdf_in_external_craft(pdf_path: &Path) -> Result<String, String> {
    if !pdf_path.exists() {
        return Err(format!("A PDF fájl nem található: {}", pdf_path.display()));
    }
    #[cfg(target_os = "macos")]
    {
        let app_target = if Path::new("/Applications/PdfCraft.app").exists() {
            "PdfCraft"
        } else {
            "Preview"
        };
        let res = Command::new("open")
            .arg("-a")
            .arg(app_target)
            .arg(pdf_path)
            .status();
        return match res {
            Ok(st) if st.success() => Ok(format!("Megnyitva ebben: {app_target}")),
            Ok(st) => Err(format!("Nem sikerült megnyitni ({st})")),
            Err(e) => Err(format!("Indítási hiba: {e}")),
        };
    }
    #[cfg(target_os = "windows")]
    {
        let res = Command::new("cmd")
            .args(["/C", "start", "", &pdf_path.to_string_lossy()])
            .status();
        return match res {
            Ok(st) if st.success() => Ok("Megnyitva az alapértelmezett PDF olvasóban.".to_string()),
            _ => Err("Windows megnyitási hiba.".to_string()),
        };
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        let res = Command::new("xdg-open").arg(pdf_path).status();
        match res {
            Ok(st) if st.success() => Ok("Megnyitva a rendszer PDF olvasójában.".to_string()),
            _ => Err("Nem található rendszer PDF olvasó.".to_string()),
        }
    }
}
