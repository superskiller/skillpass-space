use std::path::{Path, PathBuf};
use std::sync::atomic::Ordering;

use axum::Json;
use axum::body::Body;
use axum::extract::{Request, State};
use axum::http::{HeaderValue, Method, StatusCode, header};
use axum::response::{Html, IntoResponse, Response};
use axum::routing::{any, get, post};
use rand::RngCore;
use serde::{Deserialize, Serialize};
use sysinfo::{Networks, System};
use tokio::net::TcpListener;
use tokio::sync::oneshot;

use crate::AppState;

const DEFAULT_LAN_BRIDGE_PORT: u16 = 47835;

#[derive(Debug, Clone, Serialize)]
pub struct CompatibilityMatrixRowDto {
    pub platform: String,
    pub versions: String,
    pub tier: String,
    pub support_label: String,
    pub delivery: String,
    pub notes: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct HostCompatibilityDto {
    pub host_os: String,
    pub os_version: String,
    pub host_arch: String,
    pub tier: String,
    pub tier_label: String,
    pub webview_ok: bool,
    pub webview_note: String,
    pub features: Vec<String>,
    pub warnings: Vec<String>,
    pub other_active_os_users: Vec<String>,
    pub matrix: Vec<CompatibilityMatrixRowDto>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct LanBridgeConfig {
    pub enabled: bool,
    pub port: u16,
    pub pin: String,
}

#[derive(Default)]
pub struct LanBridgeRuntime {
    pub running: bool,
    pub port: u16,
    pub pin: String,
    pub shutdown_tx: Option<oneshot::Sender<()>>,
}

#[derive(Debug, Clone, Serialize)]
pub struct LanBridgeStatusDto {
    pub enabled: bool,
    pub running: bool,
    pub port: u16,
    pub pin: String,
    pub urls: Vec<String>,
    pub note: String,
}

#[derive(Debug, Clone, Deserialize, Default)]
pub struct UpdateLanBridgeReq {
    #[serde(default)]
    pub enabled: Option<bool>,
    #[serde(default)]
    pub port: Option<u16>,
    #[serde(default)]
    pub rotate_pin: Option<bool>,
}

#[derive(Debug, Clone, Deserialize)]
struct LanBridgeAuthReq {
    pin: String,
}

fn generate_six_digit_pin() -> String {
    let mut bytes = [0u8; 4];
    rand::rng().fill_bytes(&mut bytes);
    let n = u32::from_le_bytes(bytes) % 1_000_000;
    format!("{n:06}")
}

fn config_path(vault_dir: &Path) -> PathBuf {
    vault_dir.join("lan_bridge.json")
}

fn load_config(vault_dir: &Path) -> LanBridgeConfig {
    let p = config_path(vault_dir);
    let mut cfg: LanBridgeConfig = std::fs::read(&p)
        .ok()
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default();
    if cfg.port == 0 {
        cfg.port = DEFAULT_LAN_BRIDGE_PORT;
    }
    if cfg.pin.trim().len() != 6 || !cfg.pin.chars().all(|c| c.is_ascii_digit()) {
        cfg.pin = generate_six_digit_pin();
    }
    cfg
}

fn save_config(vault_dir: &Path, cfg: &LanBridgeConfig) {
    let p = config_path(vault_dir);
    if let Some(parent) = p.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    if let Ok(json) = serde_json::to_vec_pretty(cfg) {
        let _ = std::fs::write(&p, json);
    }
}

pub(crate) fn verify_pin_constant_time(expected: &str, candidate: &str) -> bool {
    let e = expected.trim().as_bytes();
    let c = candidate.trim().as_bytes();
    if e.is_empty() || e.len() != c.len() {
        return false;
    }
    let mut diff = 0u8;
    for (&a, &b) in e.iter().zip(c.iter()) {
        diff |= a ^ b;
    }
    diff == 0
}

#[cfg(target_os = "windows")]
fn probe_windows_webview2() -> (bool, String) {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    for key in [
        r"HKLM\SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}",
        r"HKCU\Software\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}",
        r"HKLM\SOFTWARE\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}",
    ] {
        let mut cmd = std::process::Command::new("reg");
        cmd.args(["query", key, "/v", "pv"]);
        cmd.creation_flags(CREATE_NO_WINDOW);
        if let Ok(out) = cmd.output()
            && out.status.success()
        {
            let txt = String::from_utf8_lossy(&out.stdout);
            if let Some(line) = txt.lines().find(|l| l.contains("pv")) {
                return (true, format!("WebView2 Runtime OK ({})", line.trim()));
            }
            return (true, "Microsoft Edge WebView2 Runtime OK".to_string());
        }
    }
    (
        false,
        "Microsoft Edge WebView2 Runtime nem található; töltsd le a Microsoft Evergreen WebView2 telepítőt.".to_string(),
    )
}

#[cfg(not(target_os = "windows"))]
fn probe_windows_webview2() -> (bool, String) {
    let msg = if cfg!(target_os = "macos") {
        "Apple WKWebView (rendszerszintű)"
    } else if cfg!(target_os = "android") {
        "Android System WebView / Chrome Custom Tabs"
    } else {
        "Linux WebKitGTK"
    };
    (true, msg.to_string())
}

pub fn detect_other_active_os_users() -> Vec<String> {
    let current_user = std::env::var("USER")
        .or_else(|_| std::env::var("USERNAME"))
        .unwrap_or_default()
        .trim()
        .to_string();
    let mut others: Vec<String> = Vec::new();

    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        let mut cmd = std::process::Command::new("tasklist");
        cmd.args(["/V", "/FO", "CSV", "/NH", "/FI", "IMAGENAME eq SkillPass Space.exe"]);
        cmd.creation_flags(CREATE_NO_WINDOW);
        if let Ok(out) = cmd.output()
            && out.status.success()
        {
            let txt = String::from_utf8_lossy(&out.stdout);
            for line in txt.lines() {
                let cols: Vec<&str> = line.split(',').map(|c| c.trim().trim_matches('"')).collect();
                // Column 6 in tasklist /V /FO CSV is User Name (e.g., MACHINE\User or N/A)
                if let Some(raw_user) = cols.get(6) {
                    let clean = raw_user.rsplit('\\').next().unwrap_or(raw_user).trim();
                    if !clean.is_empty()
                        && !clean.eq_ignore_ascii_case("N/A")
                        && (current_user.is_empty() || !clean.eq_ignore_ascii_case(&current_user))
                        && !others.iter().any(|u| u.eq_ignore_ascii_case(clean))
                    {
                        others.push(clean.to_string());
                    }
                }
            }
        }
    }

    #[cfg(all(unix, not(target_os = "android")))]
    {
        if let Ok(out) = std::process::Command::new("ps")
            .args(["-eo", "user=,comm="])
            .output()
            && out.status.success()
        {
            let txt = String::from_utf8_lossy(&out.stdout);
            for line in txt.lines() {
                let mut parts = line.split_whitespace();
                let Some(usr) = parts.next() else { continue };
                let cmd_name = parts.collect::<Vec<_>>().join(" ").to_ascii_lowercase();
                if (cmd_name.contains("skillpass") || cmd_name.contains("filepass-commander"))
                    && !usr.is_empty()
                    && (current_user.is_empty() || usr != current_user)
                    && !others.iter().any(|u| u == usr)
                {
                    others.push(usr.to_string());
                }
            }
        }
    }

    #[cfg(target_os = "android")]
    {
        let _ = current_user;
    }

    others
}

pub fn collect_host_compatibility() -> HostCompatibilityDto {
    let host_os = std::env::consts::OS.to_string();
    let host_arch = std::env::consts::ARCH.to_string();
    let os_version = System::os_version().unwrap_or_else(|| "unknown".to_string());
    let (webview_ok, webview_note) = probe_windows_webview2();

    let mut tier = "tier1_native".to_string();
    let mut tier_label = "Tier 1 — Teljes natív támogatás".to_string();
    let mut warnings = Vec::new();
    let mut features = vec![
        "FilePass & BrowsePass".to_string(),
        "P2P Mesh & CopyPass".to_string(),
        "Zero-Knowledge Vault".to_string(),
        "TalkPass Chat & Attachments".to_string(),
    ];

    if host_os == "windows" {
        if !webview_ok {
            tier = "tier2_degraded".to_string();
            tier_label = "Tier 2 — WebView2 frissítés szükséges".to_string();
            warnings.push(
                "Windows 10 céges gépen hiányozhat az Evergreen WebView2 Runtime.".to_string(),
            );
        }
        features.push("Win11 Adaptive Tray & Store MSI/NSIS".to_string());
    } else if host_os == "macos" {
        if let Some(major) = os_version.split('.').next().and_then(|s| s.parse::<u32>().ok())
            && major < 11
        {
            tier = "tier3_web_lan".to_string();
            tier_label = "Tier 3 — LAN Web-Híd ajánlott (macOS < 11)".to_string();
            warnings.push("macOS 11 Big Sur alatti gépen használd a LAN Web-Híd módot.".to_string());
        } else {
            features.push("Apple Developer ID Notarized DMG".to_string());
        }
    } else if host_os == "android" {
        features.push("Android Bubbles + SAF Picker + Chrome OIDC".to_string());
    } else if host_os == "linux" {
        features.push("AppImage + Debian APT + Headless LAN Bridge".to_string());
    }

    let other_active_os_users = detect_other_active_os_users();
    if !other_active_os_users.is_empty() {
        warnings.push(format!(
            "Másik felhasználói fiókban is fut a SkillPass Space ezen a gépen ({}). Frissítés előtt érdemes ott is kilépni vagy rendszergazdai telepítővel frissíteni.",
            other_active_os_users.join(", ")
        ));
    }

    let matrix = build_enterprise_matrix();

    HostCompatibilityDto {
        host_os,
        os_version,
        host_arch,
        tier,
        tier_label,
        webview_ok,
        webview_note,
        features,
        warnings,
        other_active_os_users,
        matrix,
    }
}

pub fn build_enterprise_matrix() -> Vec<CompatibilityMatrixRowDto> {
    vec![
        CompatibilityMatrixRowDto {
            platform: "Windows 11".into(),
            versions: "22H2 / 23H2 / 24H2+".into(),
            tier: "tier1_native".into(),
            support_label: "Tier 1 — Teljes natív".into(),
            delivery: "NSIS .exe + Store .msi".into(),
            notes: "Adaptív világos/sötét tálcaikon, Chat Heads, P2P, WebView2 beépítve.".into(),
        },
        CompatibilityMatrixRowDto {
            platform: "Windows 10".into(),
            versions: "1809+ (Build 17763+)".into(),
            tier: "tier1_native".into(),
            support_label: "Tier 1 — Teljes natív".into(),
            delivery: "NSIS .exe + Store .msi".into(),
            notes: "Evergreen WebView2 Runtime szükséges (zárt céges géphez offline installerrel).".into(),
        },
        CompatibilityMatrixRowDto {
            platform: "Windows 7 SP1 / 8.1".into(),
            versions: "NT 6.1 – 6.3".into(),
            tier: "tier3_web_lan".into(),
            support_label: "Tier 3 — Vállalati LAN Web-Híd".into(),
            delivery: "Böngésző (telepítés nélkül)".into(),
            notes: "A telepítő kulturáltan jelzi az OS-minimumot; Chrome 109 / Firefox ESR-ben LAN Web-Híddal azonnal fut.".into(),
        },
        CompatibilityMatrixRowDto {
            platform: "Windows XP / Vista".into(),
            versions: "NT 5.x – 6.0".into(),
            tier: "unsupported".into(),
            support_label: "Nem támogatott".into(),
            delivery: "—".into(),
            notes: "Modern TLS 1.2/1.3 és kvantumtitkosítás hiánya miatt elengedve.".into(),
        },
        CompatibilityMatrixRowDto {
            platform: "macOS (Apple Silicon & Intel)".into(),
            versions: "macOS 11.0 Big Sur – 15+".into(),
            tier: "tier1_native".into(),
            support_label: "Tier 1 — Teljes natív".into(),
            delivery: "Aláírt + Apple notarizált .dmg".into(),
            notes: "Gatekeeper-mentes, iroh P2P, Chat Heads és natív FilePass/BrowsePass.".into(),
        },
        CompatibilityMatrixRowDto {
            platform: "macOS (régi Intel)".into(),
            versions: "macOS 10.13 – 10.15 Catalina".into(),
            tier: "tier3_web_lan".into(),
            support_label: "Tier 3 — Vállalati LAN Web-Híd".into(),
            delivery: "Böngésző (telepítés nélkül)".into(),
            notes: "Safari/Chrome/Firefox-ból 6 számjegyű PIN kóddal eléri az irodai LAN Web-Hidat.".into(),
        },
        CompatibilityMatrixRowDto {
            platform: "Android".into(),
            versions: "Android 11 – 16 (API 30+)".into(),
            tier: "tier1_native".into(),
            support_label: "Tier 1 — Teljes natív".into(),
            delivery: "Google Play .aab / .apk".into(),
            notes: "Android Bubbles API chat fejek, külső Chrome OIDC, SAF galéria/fájlválasztó.".into(),
        },
        CompatibilityMatrixRowDto {
            platform: "Android (régebbi céges flotta)".into(),
            versions: "Android 8 – 10 (API 26–29)".into(),
            tier: "tier2_degraded".into(),
            support_label: "Tier 2 — Natív, Bubbles nélkül".into(),
            delivery: "APK / Google Play".into(),
            notes: "Teljes funkcionalitás; Messenger lebegő fej helyett standard push értesítés.".into(),
        },
        CompatibilityMatrixRowDto {
            platform: "iOS / iPadOS".into(),
            versions: "iOS 15.0+".into(),
            tier: "tier2_degraded".into(),
            support_label: "Tier 2 — PWA & LAN Web Kliens".into(),
            delivery: "Safari Web / App Store roadmap".into(),
            notes: "TalkPass és BrowsePass LAN Web-Hídon azonnal; natív App Store csomag ütemterven.".into(),
        },
        CompatibilityMatrixRowDto {
            platform: "Linux & Raspberry Pi".into(),
            versions: "Ubuntu 22.04+, Debian 12+ (x64/ARM64)".into(),
            tier: "tier1_native".into(),
            support_label: "Tier 1 — Desktop + Szerver".into(),
            delivery: ".AppImage, .deb, APT Repó".into(),
            notes: "Ideális 24/7 vállalati LAN Web-Híd és Iroh P2P relay központként is.".into(),
        },
    ]
}

fn collect_lan_urls(port: u16) -> Vec<String> {
    let mut urls = Vec::new();
    let nets = Networks::new_with_refreshed_list();
    for (iface, data) in nets.iter() {
        if iface == "lo" || iface == "lo0" {
            continue;
        }
        for ipn in data.ip_networks() {
            if let std::net::IpAddr::V4(v4) = ipn.addr {
                if !v4.is_loopback() && !v4.is_link_local() {
                    let u = format!("http://{v4}:{port}");
                    if !urls.contains(&u) {
                        urls.push(u);
                    }
                }
            }
        }
    }
    if urls.is_empty() {
        urls.push(format!("http://127.0.0.1:{port}"));
    }
    urls
}

pub async fn system_compatibility_handler() -> impl IntoResponse {
    let dto = tokio::task::spawn_blocking(collect_host_compatibility)
        .await
        .unwrap_or_else(|_| HostCompatibilityDto {
            host_os: std::env::consts::OS.to_string(),
            os_version: "unknown".to_string(),
            host_arch: std::env::consts::ARCH.to_string(),
            tier: "tier1_native".to_string(),
            tier_label: "Tier 1".to_string(),
            webview_ok: true,
            webview_note: "OK".to_string(),
            features: Vec::new(),
            warnings: Vec::new(),
            other_active_os_users: Vec::new(),
            matrix: build_enterprise_matrix(),
        });
    Json(dto)
}

async fn current_bridge_status(state: &AppState) -> LanBridgeStatusDto {
    let cfg = load_config(&state.vault_dir);
    let rt = state.lan_bridge.lock().await;
    let port = if rt.port > 0 { rt.port } else { cfg.port };
    let pin = if rt.pin.is_empty() { cfg.pin } else { rt.pin.clone() };
    let running = rt.running;
    drop(rt);
    LanBridgeStatusDto {
        enabled: cfg.enabled,
        running,
        port,
        pin,
        urls: collect_lan_urls(port),
        note: "Régi gépek (Win 7 / macOS < 11) böngészőből a LAN URL-en és 6 jegyű PIN-nel kapcsolódhatnak.".to_string(),
    }
}

pub async fn lan_bridge_get_handler(State(state): State<AppState>) -> impl IntoResponse {
    Json(current_bridge_status(&state).await)
}

pub async fn lan_bridge_put_handler(
    State(state): State<AppState>,
    Json(req): Json<UpdateLanBridgeReq>,
) -> Response {
    let mut cfg = load_config(&state.vault_dir);
    if let Some(p) = req.port
        && p >= 1024
    {
        cfg.port = p;
    }
    if req.rotate_pin.unwrap_or(false) {
        cfg.pin = generate_six_digit_pin();
    }
    if let Some(en) = req.enabled {
        cfg.enabled = en;
    }
    save_config(&state.vault_dir, &cfg);

    {
        let mut rt = state.lan_bridge.lock().await;
        if let Some(tx) = rt.shutdown_tx.take() {
            let _ = tx.send(());
        }
        rt.running = false;
        rt.port = cfg.port;
        rt.pin = cfg.pin.clone();
    }

    if cfg.enabled {
        match spawn_lan_bridge_listener(state.clone(), cfg.port).await {
            Ok(()) => {}
            Err(err) => {
                cfg.enabled = false;
                save_config(&state.vault_dir, &cfg);
                return (
                    StatusCode::BAD_REQUEST,
                    Json(serde_json::json!({ "error": format!("LAN Web-Híd indítása sikertelen: {err}") })),
                )
                    .into_response();
            }
        }
    }

    Json(current_bridge_status(&state).await).into_response()
}

fn cookie_has_valid_token(req: &Request, expected_token: &str) -> bool {
    if let Some(tok) = req
        .headers()
        .get("x-filepass-token")
        .and_then(|v| v.to_str().ok())
        && verify_pin_constant_time(expected_token, tok)
    {
        return true;
    }
    if let Some(cookie_hdr) = req
        .headers()
        .get(header::COOKIE)
        .and_then(|v| v.to_str().ok())
    {
        for part in cookie_hdr.split(';') {
            if let Some((k, v)) = part.trim().split_once('=')
                && k.trim() == "sp_bridge_session"
                && verify_pin_constant_time(expected_token, v.trim())
            {
                return true;
            }
        }
    }
    false
}

async fn lan_bridge_auth_handler(
    State(state): State<AppState>,
    Json(req): Json<LanBridgeAuthReq>,
) -> Response {
    let expected_pin = {
        let rt = state.lan_bridge.lock().await;
        if !rt.pin.is_empty() {
            rt.pin.clone()
        } else {
            load_config(&state.vault_dir).pin
        }
    };
    if !verify_pin_constant_time(&expected_pin, &req.pin) {
        return (
            StatusCode::UNAUTHORIZED,
            Json(serde_json::json!({ "ok": false, "error": "Hibás 6 jegyű PIN kód" })),
        )
            .into_response();
    }
    let cookie_val = format!(
        "sp_bridge_session={}; HttpOnly; SameSite=Lax; Path=/",
        state.token
    );
    let mut resp = Json(serde_json::json!({
        "ok": true,
        "token": state.token.as_str(),
    }))
    .into_response();
    if let Ok(hv) = HeaderValue::from_str(&cookie_val) {
        resp.headers_mut().insert(header::SET_COOKIE, hv);
    }
    resp
}

async fn lan_bridge_root_handler(State(state): State<AppState>, req: Request) -> Response {
    if !cookie_has_valid_token(&req, &state.token) {
        return Html(PIN_LOGIN_HTML).into_response();
    }
    if let Some(ref sdir) = state.static_dir {
        let idx = sdir.join("index.html");
        if idx.is_file()
            && let Ok(html) = tokio::fs::read_to_string(&idx).await
        {
            return Html(html).into_response();
        }
    }
    Html(THIN_CLIENT_APP_HTML).into_response()
}

async fn lan_bridge_proxy_handler(State(state): State<AppState>, req: Request) -> Response {
    let path_q = req
        .uri()
        .path_and_query()
        .map(|pq| pq.as_str().to_string())
        .unwrap_or_else(|| "/".to_string());

    if let Some(ref sdir) = state.static_dir
        && req.method() == Method::GET
        && !path_q.starts_with("/api/")
    {
        let rel = path_q.split('?').next().unwrap_or("/").trim_start_matches('/');
        if !rel.contains("..") {
            let candidate = sdir.join(rel);
            if candidate.is_file()
                && let Ok(bytes) = tokio::fs::read(&candidate).await
            {
                let mime = crate::browse_pass::safe_mime_for_name(rel, None);
                let mut r = Response::new(Body::from(bytes));
                if let Ok(hv) = HeaderValue::from_str(&mime) {
                    r.headers_mut().insert(header::CONTENT_TYPE, hv);
                }
                return r;
            }
        }
    }

    if !cookie_has_valid_token(&req, &state.token) {
        return (
            StatusCode::UNAUTHORIZED,
            Json(serde_json::json!({ "error": "LAN Thin-Client PIN belépés szükséges" })),
        )
            .into_response();
    }

    // Do not allow modifying LAN bridge settings/PIN itself from thin client browsers
    if path_q.starts_with("/api/system/lan-bridge") && req.method() != Method::GET {
        return (
            StatusCode::FORBIDDEN,
            Json(serde_json::json!({ "error": "A LAN Web-Híd beállítása csak a gazdagépen módosítható" })),
        )
            .into_response();
    }

    let port = state.local_port.load(Ordering::Relaxed);
    if port == 0 {
        return (
            StatusCode::SERVICE_UNAVAILABLE,
            Json(serde_json::json!({ "error": "Local daemon port not ready" })),
        )
            .into_response();
    }
    let url = format!("http://127.0.0.1:{port}{path_q}");
    let method = reqwest::Method::from_bytes(req.method().as_str().as_bytes())
        .unwrap_or(reqwest::Method::GET);
    let ct_hdr = req
        .headers()
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .map(str::to_string);
    let body_bytes = match axum::body::to_bytes(req.into_body(), 30 * 1024 * 1024).await {
        Ok(b) => b,
        Err(e) => return (StatusCode::BAD_REQUEST, e.to_string()).into_response(),
    };

    let client = reqwest::Client::new();
    let mut rb = client
        .request(method, &url)
        .header("X-FilePass-Token", state.token.as_str())
        .body(body_bytes.to_vec());
    if let Some(ct) = ct_hdr {
        rb = rb.header("Content-Type", ct);
    }

    match rb.send().await {
        Ok(up) => {
            let status = StatusCode::from_u16(up.status().as_u16())
                .unwrap_or(StatusCode::INTERNAL_SERVER_ERROR);
            let up_ct = up
                .headers()
                .get(reqwest::header::CONTENT_TYPE)
                .and_then(|v| v.to_str().ok())
                .map(str::to_string);
            let up_disp = up
                .headers()
                .get(reqwest::header::CONTENT_DISPOSITION)
                .and_then(|v| v.to_str().ok())
                .map(str::to_string);
            let bytes = up.bytes().await.unwrap_or_default();
            let mut out = Response::new(Body::from(bytes));
            *out.status_mut() = status;
            if let Some(ct) = up_ct
                && let Ok(hv) = HeaderValue::from_str(&ct)
            {
                out.headers_mut().insert(header::CONTENT_TYPE, hv);
            }
            if let Some(cd) = up_disp
                && let Ok(hv) = HeaderValue::from_str(&cd)
            {
                out.headers_mut().insert(header::CONTENT_DISPOSITION, hv);
            }
            out.headers_mut().insert(
                header::X_CONTENT_TYPE_OPTIONS,
                HeaderValue::from_static("nosniff"),
            );
            out
        }
        Err(e) => (
            StatusCode::BAD_GATEWAY,
            Json(serde_json::json!({ "error": format!("Local proxy error: {e}") })),
        )
            .into_response(),
    }
}

pub async fn spawn_lan_bridge_listener(state: AppState, port: u16) -> anyhow::Result<()> {
    let listener = TcpListener::bind(("0.0.0.0", port)).await?;
    let actual_port = listener.local_addr()?.port();
    let (shutdown_tx, shutdown_rx) = oneshot::channel::<()>();

    let bridge_router = Router_bridge(state.clone());
    tokio::spawn(async move {
        let srv = axum::serve(listener, bridge_router).with_graceful_shutdown(async move {
            let _ = shutdown_rx.await;
        });
        if let Err(e) = srv.await {
            tracing::warn!("LAN Web-Bridge stopped: {e}");
        }
    });

    let mut rt = state.lan_bridge.lock().await;
    rt.running = true;
    rt.port = actual_port;
    rt.shutdown_tx = Some(shutdown_tx);
    Ok(())
}

#[allow(non_snake_case)]
fn Router_bridge(state: AppState) -> axum::Router {
    axum::Router::new()
        .route("/", get(lan_bridge_root_handler))
        .route("/api/lan-bridge/auth", post(lan_bridge_auth_handler))
        .fallback(any(lan_bridge_proxy_handler))
        .with_state(state)
}

const PIN_LOGIN_HTML: &str = r##"<!doctype html>
<html lang="hu">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>SkillPass Space — LAN Web-Híd</title>
<style>
  body{margin:0;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;background:#0f172a;color:#e2e8f0;display:flex;align-items:center;justify-content:center;min-height:100vh}
  .card{background:#1e293b;border:1px solid #334155;border-radius:14px;padding:28px;max-width:380px;width:90%;box-shadow:0 20px 50px rgba(0,0,0,.4)}
  h1{margin:0 0 8px;font-size:20px} p{margin:0 0 18px;font-size:13px;color:#94a3b8;line-height:1.5}
  input{width:100%;box-sizing:border-box;padding:12px 14px;font-size:22px;letter-spacing:6px;text-align:center;border-radius:10px;border:1px solid #475569;background:#0f172a;color:#fff;margin-bottom:12px}
  button{width:100%;padding:11px;border-radius:10px;border:none;background:#2563eb;color:#fff;font-size:14px;font-weight:600;cursor:pointer}
  .err{margin-top:10px;color:#fca5a5;font-size:12px;display:none}
</style>
</head>
<body>
<div class="card">
  <h1>SkillPass Space · LAN Web-Híd</h1>
  <p>Windows 7 / régi Mac / böngészős Thin-Client belépés. Add meg a gazdagépen látható 6 jegyű PIN kódot:</p>
  <form id="f">
    <input id="pin" type="password" inputmode="numeric" maxlength="6" placeholder="••••••" required autofocus />
    <button type="submit">Csatlakozás / Connect</button>
  </form>
  <div id="err" class="err"></div>
</div>
<script>
document.getElementById("f").onsubmit = function(e) {
  e.preventDefault();
  var pin = document.getElementById("pin").value;
  var errEl = document.getElementById("err");
  errEl.style.display = "none";
  fetch("/api/lan-bridge/auth", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ pin: pin })
  }).then(function(r) {
    return r.json().then(function(j) { return { ok: r.ok, body: j }; });
  }).then(function(res) {
    if (res.ok && res.body && res.body.ok) {
      window.location.reload();
    } else {
      errEl.textContent = (res.body && res.body.error) || "Hibás PIN";
      errEl.style.display = "block";
    }
  }).catch(function(ex) {
    errEl.textContent = String(ex);
    errEl.style.display = "block";
  });
};
</script>
</body>
</html>"##;

const THIN_CLIENT_APP_HTML: &str = r##"<!doctype html>
<html lang="hu">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>SkillPass Space — Enterprise LAN Thin-Client</title>
<style>
  body{margin:0;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;background:#f8fafc;color:#0f172a}
  header{background:#0f172a;color:#fff;padding:12px 18px;display:flex;align-items:center;justify-content:space-between;gap:12px}
  nav{display:flex;gap:8px;padding:10px 18px;background:#e2e8f0;border-bottom:1px solid #cbd5e1}
  nav button{padding:7px 14px;border-radius:8px;border:1px solid #cbd5e1;background:#fff;cursor:pointer;font-weight:600}
  nav button.act{background:#2563eb;color:#fff;border-color:#2563eb}
  main{max-width:1040px;margin:18px auto;padding:0 16px}
  .card{background:#fff;border:1px solid #cbd5e1;border-radius:12px;padding:14px;margin-bottom:14px}
  .row{display:flex;gap:8px;align-items:center;flex-wrap:wrap}
  .msg{padding:8px 10px;border-bottom:1px solid #f1f5f9}
  a{color:#2563eb;text-decoration:none}
</style>
</head>
<body>
<header>
  <strong>SkillPass Space · Vállalati LAN Web-Híd (Win7 / Legacy Mac Thin-Client)</strong>
  <span id="hostBadge">Online</span>
</header>
<nav>
  <button id="tTalk" class="act" onclick="showTab('talk')">TalkPass</button>
  <button id="tFiles" onclick="showTab('files')">BrowsePass / Fájlok</button>
  <button id="tNotes" onclick="showTab('notes')">NotesPass</button>
</nav>
<main>
  <div id="pTalk" class="card">
    <div class="row" style="margin-bottom:10px">
      <select id="chSel" onchange="loadMsgs()"></select>
      <button onclick="loadMsgs()">Frissítés</button>
    </div>
    <div id="msgs" style="max-height:420px;overflow:auto;border:1px solid #e2e8f0;border-radius:8px;margin-bottom:10px"></div>
    <div class="row">
      <input id="msgIn" style="flex:1;padding:8px;border:1px solid #cbd5e1;border-radius:8px" placeholder="Üzenet küldése..." />
      <button onclick="sendMsg()" style="padding:8px 14px;background:#2563eb;color:#fff;border:none;border-radius:8px">Küldés</button>
    </div>
  </div>
  <div id="pFiles" class="card" style="display:none">
    <div class="row" style="margin-bottom:10px">
      <input id="pathIn" style="flex:1;padding:8px;border:1px solid #cbd5e1;border-radius:8px" value="local:///" />
      <button onclick="loadFiles()">Megnyitás</button>
    </div>
    <div id="files"></div>
  </div>
  <div id="pNotes" class="card" style="display:none">
    <div id="notes"></div>
  </div>
</main>
<script>
var curCh = "";
function showTab(t) {
  document.getElementById("pTalk").style.display = t === "talk" ? "block" : "none";
  document.getElementById("pFiles").style.display = t === "files" ? "block" : "none";
  document.getElementById("pNotes").style.display = t === "notes" ? "block" : "none";
  document.getElementById("tTalk").className = t === "talk" ? "act" : "";
  document.getElementById("tFiles").className = t === "files" ? "act" : "";
  document.getElementById("tNotes").className = t === "notes" ? "act" : "";
  if (t === "files") loadFiles();
  if (t === "notes") loadNotes();
}
function loadChannels() {
  fetch("/api/talk/channels").then(function(r){return r.json();}).then(function(chs){
    var sel = document.getElementById("chSel");
    sel.innerHTML = "";
    for (var i=0;i<chs.length;i++) {
      var o = document.createElement("option");
      o.value = chs[i].id;
      o.textContent = chs[i].name;
      sel.appendChild(o);
    }
    if (chs.length > 0 && !curCh) { curCh = chs[0].id; sel.value = curCh; }
    loadMsgs();
  });
}
function loadMsgs() {
  curCh = document.getElementById("chSel").value || curCh;
  if (!curCh) return;
  fetch("/api/talk/channels/" + encodeURIComponent(curCh) + "/messages").then(function(r){return r.json();}).then(function(ms){
    var el = document.getElementById("msgs");
    el.innerHTML = "";
    for (var i=0;i<ms.length;i++) {
      var d = document.createElement("div");
      d.className = "msg";
      var strong = document.createElement("strong");
      strong.textContent = ms[i].sender + ": ";
      d.appendChild(strong);
      var span = document.createElement("span");
      span.textContent = ms[i].body || "";
      d.appendChild(span);
      if (ms[i].attachments && ms[i].attachments.length) {
        for (var j=0;j<ms[i].attachments.length;j++) {
          var att = ms[i].attachments[j];
          if (att.download_url) {
            var a = document.createElement("a");
            a.href = att.download_url;
            a.textContent = " [" + att.name + "]";
            a.target = "_blank";
            d.appendChild(a);
          }
        }
      }
      el.appendChild(d);
    }
    el.scrollTop = el.scrollHeight;
  });
}
function sendMsg() {
  var inp = document.getElementById("msgIn");
  var txt = (inp.value || "").trim();
  if (!txt || !curCh) return;
  inp.value = "";
  fetch("/api/talk/channels/" + encodeURIComponent(curCh) + "/messages", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ sender: "LAN Web-Kliens", kind: "text", body: txt, lang: "hu" })
  }).then(function(){ loadMsgs(); });
}
function loadFiles() {
  var u = document.getElementById("pathIn").value || "local:///";
  fetch("/api/vfs/list?uri=" + encodeURIComponent(u)).then(function(r){return r.json();}).then(function(res){
    document.getElementById("pathIn").value = res.uri || u;
    var el = document.getElementById("files");
    el.innerHTML = "";
    if (res.parent_uri) {
      var up = document.createElement("div");
      up.className = "msg";
      var b = document.createElement("button");
      b.textContent = "⬆ Feljebb";
      b.onclick = function(){ document.getElementById("pathIn").value = res.parent_uri; loadFiles(); };
      up.appendChild(b);
      el.appendChild(up);
    }
    var ents = res.entries || [];
    for (var i=0;i<ents.length;i++) {
      (function(ent){
        var row = document.createElement("div");
        row.className = "msg";
        if (ent.is_dir) {
          var a = document.createElement("a");
          a.href = "#";
          a.textContent = "📁 " + ent.name;
          a.onclick = function(){ document.getElementById("pathIn").value = ent.uri; loadFiles(); return false; };
          row.appendChild(a);
        } else {
          var dl = document.createElement("a");
          dl.href = "/api/vfs/raw?uri=" + encodeURIComponent(ent.uri);
          dl.textContent = "📄 " + ent.name;
          dl.target = "_blank";
          row.appendChild(dl);
        }
        el.appendChild(row);
      })(ents[i]);
    }
  });
}
function loadNotes() {
  fetch("/api/notes").then(function(r){return r.json();}).then(function(ns){
    var el = document.getElementById("notes");
    el.innerHTML = "";
    for (var i=0;i<ns.length;i++) {
      var d = document.createElement("div");
      d.className = "msg";
      var st = document.createElement("strong");
      st.textContent = ns[i].title || "Jegyzet";
      var p = document.createElement("div");
      p.textContent = ns[i].content || "";
      d.appendChild(st); d.appendChild(p);
      el.appendChild(d);
    }
  });
}
loadChannels();
</script>
</body>
</html>"##;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn compatibility_matrix_and_pin_verification_work() {
        let host = collect_host_compatibility();
        assert!(!host.host_os.is_empty());
        assert!(host.matrix.len() >= 10);
        assert!(host.matrix.iter().any(|r| r.platform.contains("Windows 7") && r.tier == "tier3_web_lan"));
        assert!(host.matrix.iter().any(|r| r.platform.contains("Windows 11") && r.tier == "tier1_native"));

        assert!(verify_pin_constant_time("123456", "123456"));
        assert!(!verify_pin_constant_time("123456", "123457"));
        assert!(!verify_pin_constant_time("", ""));
    }
}
