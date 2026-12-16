use serde::{Deserialize, Serialize};
use std::collections::VecDeque;
use std::sync::Mutex;

#[derive(Clone, Serialize, Deserialize)]
pub struct PendingBubbleMsg {
    pub id: String,
    pub channel_id: String,
    pub channel_name: String,
    pub sender: String,
    pub body: String,
    pub created_at_ms: u64,
}

#[derive(Default)]
pub struct PendingTalkBubblesState(pub Mutex<VecDeque<PendingBubbleMsg>>);

#[derive(Default)]
pub struct TalkActiveViewState(pub Mutex<(bool, Option<String>)>);

#[tauri::command]
pub fn get_pending_talk_bubbles(
    state: tauri::State<'_, PendingTalkBubblesState>,
) -> Vec<PendingBubbleMsg> {
    state
        .0
        .lock()
        .map(|g| g.iter().cloned().collect())
        .unwrap_or_default()
}

#[tauri::command]
pub fn clear_pending_talk_bubble(
    state: tauri::State<'_, PendingTalkBubblesState>,
    channel_id: Option<String>,
) {
    if let Ok(mut guard) = state.0.lock() {
        match channel_id {
            Some(ref cid) if !cid.trim().is_empty() => {
                guard.retain(|m| m.channel_id != cid.trim());
            }
            _ => guard.clear(),
        }
    }
}

#[tauri::command]
pub fn set_talk_active_view(
    state: tauri::State<'_, TalkActiveViewState>,
    active: bool,
    channel_id: Option<String>,
) {
    if let Ok(mut guard) = state.0.lock() {
        *guard = (active, channel_id.filter(|s| !s.trim().is_empty()));
    }
}

#[cfg(not(mobile))]
pub fn push_pending_bubble_msg(app: &tauri::AppHandle, msg: PendingBubbleMsg) {
    use tauri::Manager;
    if let Some(st) = app.try_state::<PendingTalkBubblesState>()
        && let Ok(mut guard) = st.0.lock()
    {
        if !msg.id.is_empty() && guard.iter().any(|x| x.id == msg.id) {
            return;
        }
        guard.push_back(msg);
        while guard.len() > 64 {
            guard.pop_front();
        }
    }
}

#[cfg(not(mobile))]
pub fn is_channel_actively_viewed(app: &tauri::AppHandle, channel_id: &str) -> bool {
    use tauri::Manager;
    let main_focused = app
        .get_webview_window("main")
        .and_then(|w| w.is_focused().ok())
        .unwrap_or(false);
    if !main_focused {
        return false;
    }
    if let Some(st) = app.try_state::<TalkActiveViewState>()
        && let Ok(guard) = st.0.lock()
    {
        return guard.0 && guard.1.as_deref() == Some(channel_id);
    }
    false
}

#[derive(Clone, Serialize)]
pub struct TalkOverlayCapabilitiesDto {
    pub platform: String,
    pub supports_floating_bubble: bool,
    pub supports_native_push: bool,
    pub wayland_limited: bool,
    pub macos_floating_dock: bool,
}

#[derive(Clone, Serialize)]
pub struct TalkOverlayVisibilityDto {
    pub bubble_visible: bool,
    pub popover_visible: bool,
}

#[tauri::command]
pub fn get_talk_overlay_capabilities() -> TalkOverlayCapabilitiesDto {
    #[cfg(target_os = "android")]
    {
        return TalkOverlayCapabilitiesDto {
            platform: "android".to_string(),
            supports_floating_bubble: true,
            supports_native_push: true,
            wayland_limited: false,
            macos_floating_dock: false,
        };
    }
    #[cfg(target_os = "ios")]
    {
        return TalkOverlayCapabilitiesDto {
            platform: "ios".to_string(),
            supports_floating_bubble: false,
            supports_native_push: false,
            wayland_limited: false,
            macos_floating_dock: false,
        };
    }
    #[cfg(target_os = "macos")]
    {
        return TalkOverlayCapabilitiesDto {
            platform: "macos".to_string(),
            supports_floating_bubble: true,
            supports_native_push: true,
            wayland_limited: false,
            macos_floating_dock: true,
        };
    }
    #[cfg(target_os = "windows")]
    {
        return TalkOverlayCapabilitiesDto {
            platform: "windows".to_string(),
            supports_floating_bubble: true,
            supports_native_push: true,
            wayland_limited: false,
            macos_floating_dock: false,
        };
    }
    #[cfg(all(
        not(target_os = "android"),
        not(target_os = "ios"),
        not(target_os = "macos"),
        not(target_os = "windows")
    ))]
    {
        let is_wayland = std::env::var("XDG_SESSION_TYPE")
            .map(|v| v.eq_ignore_ascii_case("wayland"))
            .unwrap_or(false)
            || std::env::var_os("WAYLAND_DISPLAY").is_some();
        TalkOverlayCapabilitiesDto {
            platform: "linux".to_string(),
            supports_floating_bubble: true,
            supports_native_push: true,
            wayland_limited: is_wayland,
            macos_floating_dock: false,
        }
    }
}

#[cfg(not(mobile))]
mod desktop {
    use std::sync::Mutex;
    use tauri::{
        Emitter, LogicalPosition, LogicalSize, Manager, WebviewUrl, WebviewWindow,
        WebviewWindowBuilder,
    };

    const BUBBLE_LABEL: &str = "talk-bubble";
    const POPOVER_LABEL: &str = "talk-popover";
    const BUBBLE_W: f64 = 104.0;
    const BUBBLE_BASE_H: f64 = 104.0;
    const POPOVER_W: f64 = 416.0;
    const POPOVER_H: f64 = 576.0;

    static LAST_POPOVER_TAB: Mutex<String> = Mutex::new(String::new());

    fn current_bubble_logical_size(bub: &WebviewWindow) -> (f64, f64) {
        let scale = bub.scale_factor().unwrap_or(1.0).max(1.0);
        bub.outer_size()
            .map(|s| {
                let ls = s.to_logical::<f64>(scale);
                (ls.width.max(BUBBLE_W), ls.height.max(BUBBLE_BASE_H))
            })
            .unwrap_or((BUBBLE_W, BUBBLE_BASE_H))
    }

    pub fn emit_overlay_state(app: &tauri::AppHandle) {
        let bubble_visible = app
            .get_webview_window(BUBBLE_LABEL)
            .and_then(|w| w.is_visible().ok())
            .unwrap_or(false);
        let popover_visible = app
            .get_webview_window(POPOVER_LABEL)
            .and_then(|w| w.is_visible().ok())
            .unwrap_or(false);
        let _ = app.emit(
            "talk-overlay-state",
            super::TalkOverlayVisibilityDto {
                bubble_visible,
                popover_visible,
            },
        );
    }

    pub fn get_visibility_state_impl(app: &tauri::AppHandle) -> super::TalkOverlayVisibilityDto {
        let bubble_visible = app
            .get_webview_window(BUBBLE_LABEL)
            .and_then(|w| w.is_visible().ok())
            .unwrap_or(false);
        let popover_visible = app
            .get_webview_window(POPOVER_LABEL)
            .and_then(|w| w.is_visible().ok())
            .unwrap_or(false);
        super::TalkOverlayVisibilityDto {
            bubble_visible,
            popover_visible,
        }
    }

    fn sanitize_channel_id(raw: &str) -> String {
        raw.chars()
            .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
            .collect()
    }

    fn sanitize_tab(raw: Option<&str>) -> String {
        match raw.map(str::trim).unwrap_or("chat") {
            "rooms" | "clippass" | "chat" => raw.unwrap_or("chat").trim().to_string(),
            _ => "chat".to_string(),
        }
    }

    #[cfg(target_os = "windows")]
    fn apply_win_orb_region(win: &WebviewWindow, logical_h: f64, head_count: u32, menu_open: bool) {
        if let Ok(hwnd) = win.hwnd() {
            #[link(name = "gdi32")]
            unsafe extern "system" {
                fn CreateEllipticRgn(x1: i32, y1: i32, x2: i32, y2: i32) -> isize;
                fn CreateRoundRectRgn(x1: i32, y1: i32, x2: i32, y2: i32, w: i32, h: i32) -> isize;
                fn CombineRgn(hrgn_dst: isize, hrgn_src1: isize, hrgn_src2: isize, fn_mode: i32) -> i32;
                fn DeleteObject(ho: isize) -> i32;
            }
            #[link(name = "user32")]
            unsafe extern "system" {
                fn SetWindowRgn(hwnd: isize, hrgn: isize, b_redraw: i32) -> i32;
            }
            const RGN_OR: i32 = 2;
            let s = win.scale_factor().unwrap_or(1.0).max(1.0);
            let px = |v: f64| (v * s).round() as i32;
            let base_y = (logical_h - BUBBLE_BASE_H).max(0.0);
            unsafe {
                // Main circular orb in bottom 104x104 stage + 4 symmetric corner pills
                let main_rgn = CreateEllipticRgn(
                    px(20.0),
                    px(base_y + 20.0),
                    px(84.0),
                    px(base_y + 84.0),
                );
                let mut extras = vec![
                    CreateEllipticRgn(px(8.0), px(base_y + 8.0), px(34.0), px(base_y + 34.0)),
                    CreateEllipticRgn(px(70.0), px(base_y + 8.0), px(96.0), px(base_y + 34.0)),
                    CreateEllipticRgn(px(8.0), px(base_y + 70.0), px(34.0), px(base_y + 96.0)),
                    CreateEllipticRgn(px(68.0), px(base_y + 68.0), px(96.0), px(base_y + 96.0)),
                ];
                if menu_open && base_y >= 100.0 {
                    extras.push(CreateRoundRectRgn(
                        px(6.0),
                        px(4.0),
                        px(98.0),
                        px(base_y - 2.0),
                        px(14.0),
                        px(14.0),
                    ));
                } else if head_count > 0 && base_y > 20.0 {
                    for i in 0..head_count.min(6) {
                        let cy = base_y - 28.0 - (i as f64) * 56.0;
                        if cy >= 24.0 {
                            extras.push(CreateEllipticRgn(
                                px(24.0),
                                px(cy - 26.0),
                                px(80.0),
                                px(cy + 26.0),
                            ));
                        }
                    }
                }
                if main_rgn != 0 {
                    for rgn in extras {
                        if rgn != 0 {
                            CombineRgn(main_rgn, main_rgn, rgn, RGN_OR);
                            DeleteObject(rgn);
                        }
                    }
                    if SetWindowRgn(hwnd.0 as isize, main_rgn, 1) == 0 {
                        DeleteObject(main_rgn);
                    }
                } else {
                    for rgn in extras {
                        if rgn != 0 {
                            DeleteObject(rgn);
                        }
                    }
                }
            }
        }
    }

    #[cfg(not(target_os = "windows"))]
    fn apply_win_orb_region(_win: &WebviewWindow, _logical_h: f64, _head_count: u32, _menu_open: bool) {}

    #[cfg(target_os = "windows")]
    fn apply_win11_rounded_corners(win: &WebviewWindow) {
        if let Ok(hwnd) = win.hwnd() {
            #[link(name = "dwmapi")]
            unsafe extern "system" {
                fn DwmSetWindowAttribute(
                    hwnd: isize,
                    dw_attribute: u32,
                    pv_attribute: *const u32,
                    cb_attribute: u32,
                ) -> i32;
            }
            const DWMWA_WINDOW_CORNER_PREFERENCE: u32 = 33;
            const DWMWCP_ROUND: u32 = 2;
            unsafe {
                let _ = DwmSetWindowAttribute(
                    hwnd.0 as isize,
                    DWMWA_WINDOW_CORNER_PREFERENCE,
                    &DWMWCP_ROUND as *const u32,
                    std::mem::size_of::<u32>() as u32,
                );
            }
        }
    }

    #[cfg(not(target_os = "windows"))]
    fn apply_win11_rounded_corners(_win: &WebviewWindow) {}

    fn monitor_work_bounds(
        app: &tauri::AppHandle,
        near_win: Option<&WebviewWindow>,
    ) -> (f64, f64, f64, f64) {
        let monitor = near_win
            .and_then(|w| w.current_monitor().ok().flatten())
            .or_else(|| app.primary_monitor().ok().flatten());
        if let Some(m) = monitor {
            let scale = m.scale_factor().max(1.0);
            let area = m.work_area();
            let x = area.position.x as f64 / scale;
            let y = area.position.y as f64 / scale;
            let w = area.size.width as f64 / scale;
            let h = area.size.height as f64 / scale;
            return (x, y, w.max(640.0), h.max(480.0));
        }
        (0.0, 0.0, 1280.0, 800.0)
    }

    fn position_popover_next_to_bubble(app: &tauri::AppHandle, pop: &WebviewWindow) {
        let Some(bubble) = app.get_webview_window(BUBBLE_LABEL) else {
            return;
        };
        let (mx, my, mw, mh) = monitor_work_bounds(app, Some(&bubble));
        let scale = bubble.scale_factor().unwrap_or(1.0).max(1.0);
        let (bw, bh) = current_bubble_logical_size(&bubble);
        let (bx, by) = bubble
            .outer_position()
            .map(|p| (p.x as f64 / scale, p.y as f64 / scale))
            .unwrap_or((mx + mw - bw - 16.0, my + mh - bh - 36.0));
        let pop_size: LogicalSize<f64> = pop
            .outer_size()
            .map(|s| s.to_logical(scale))
            .unwrap_or_else(|_| LogicalSize::new(POPOVER_W, POPOVER_H));
        let pw = pop_size.width.max(360.0);
        let ph = pop_size.height.max(460.0);

        // Always prefer opening to the left of the Orb when horizontal room allows.
        let target_x = if bx - pw - 12.0 >= mx + 12.0 {
            bx - pw - 12.0
        } else {
            bx + bw + 12.0
        };
        let clamped_x = target_x.clamp(mx + 12.0, (mx + mw - pw - 12.0).max(mx + 12.0));
        let clamped_y = (by + bh - ph)
            .clamp(my + 16.0, (my + mh - ph - 16.0).max(my + 16.0));
        let _ = pop.set_position(tauri::Position::Logical(LogicalPosition::new(
            clamped_x, clamped_y,
        )));
    }

    pub fn show_talk_bubble_impl(app: &tauri::AppHandle) -> Result<(), String> {
        if let Some(existing) = app.get_webview_window(BUBBLE_LABEL) {
            let (mx, my, mw, mh) = monitor_work_bounds(app, Some(&existing));
            let scale = existing.scale_factor().unwrap_or(1.0).max(1.0);
            let (bw, bh) = current_bubble_logical_size(&existing);
            if let Ok(pos) = existing.outer_position() {
                let cx = (pos.x as f64 / scale).clamp(mx, (mx + mw - bw).max(mx));
                let cy = (pos.y as f64 / scale).clamp(my + 12.0, (my + mh - bh - 12.0).max(my + 12.0));
                let _ = existing.set_position(tauri::Position::Logical(LogicalPosition::new(cx, cy)));
            }
            apply_win_orb_region(&existing, bh, 0, false);
            let _ = existing.show();
            let _ = existing.unminimize();
            emit_overlay_state(app);
            return Ok(());
        }

        let (mx, my, mw, mh) = monitor_work_bounds(app, None);
        let start_x = (mx + mw - BUBBLE_W - 14.0).max(mx + 16.0);
        let start_y = (my + mh - BUBBLE_BASE_H - 32.0).max(my + 32.0);
        let url = WebviewUrl::App("index.html?mode=talk-bubble".into());

        // On macOS/Linux use a transparent circular overlay; on Windows keep opaque WebView2
        // (avoids white composition freeze) and apply a crisp Win32 HRGN circular mask.
        let mut builder = WebviewWindowBuilder::new(app, BUBBLE_LABEL, url)
            .title("SkillPass Space Orb")
            .inner_size(BUBBLE_W, BUBBLE_BASE_H)
            .position(start_x, start_y)
            .visible(false)
            .decorations(false)
            .always_on_top(true)
            .skip_taskbar(true)
            .resizable(false)
            .visible_on_all_workspaces(true)
            .shadow(false);
        #[cfg(not(target_os = "windows"))]
        {
            builder = builder.transparent(true);
        }
        let bub = builder.build().map_err(|e| e.to_string())?;
        apply_win_orb_region(&bub, BUBBLE_BASE_H, 0, false);
        let _ = bub.show();
        emit_overlay_state(app);
        Ok(())
    }

    pub fn set_talk_bubble_expanded_impl(
        app: &tauri::AppHandle,
        extra_height: f64,
        head_count: u32,
        menu_open: bool,
    ) -> Result<(), String> {
        let Some(bub) = app.get_webview_window(BUBBLE_LABEL) else {
            return Ok(());
        };
        let scale = bub.scale_factor().unwrap_or(1.0).max(1.0);
        let (_, cur_h) = current_bubble_logical_size(&bub);
        let pos = bub.outer_position().map_err(|e| e.to_string())?;
        let cur_x = pos.x as f64 / scale;
        let cur_y = pos.y as f64 / scale;
        let (_mx, my, _, mh) = monitor_work_bounds(app, Some(&bub));
        let new_h = BUBBLE_BASE_H + extra_height.clamp(0.0, 360.0);
        let anchor_bottom = cur_y + cur_h;
        let new_y = (anchor_bottom - new_h).clamp(my + 12.0, (my + mh - new_h - 12.0).max(my + 12.0));
        if (cur_h - new_h).abs() >= 0.5 || (cur_y - new_y).abs() >= 0.5 {
            let _ = bub.set_size(tauri::Size::Logical(LogicalSize::new(BUBBLE_W, new_h)));
            let _ = bub.set_position(tauri::Position::Logical(LogicalPosition::new(cur_x, new_y)));
        }
        apply_win_orb_region(&bub, new_h, head_count, menu_open);
        Ok(())
    }

    pub fn hide_talk_bubble_impl(app: &tauri::AppHandle) -> Result<(), String> {
        let _ = set_talk_bubble_expanded_impl(app, 0.0, 0, false);
        if let Some(pop) = app.get_webview_window(POPOVER_LABEL) {
            let _ = pop.hide();
        }
        if let Some(bub) = app.get_webview_window(BUBBLE_LABEL) {
            let _ = bub.hide();
        }
        emit_overlay_state(app);
        Ok(())
    }

    pub fn move_talk_bubble_by_impl(app: &tauri::AppHandle, dx: f64, dy: f64) -> Result<(), String> {
        let Some(bub) = app.get_webview_window(BUBBLE_LABEL) else {
            return Ok(());
        };
        let scale = bub.scale_factor().unwrap_or(1.0).max(1.0);
        let (bw, bh) = current_bubble_logical_size(&bub);
        let pos = bub.outer_position().map_err(|e| e.to_string())?;
        let cur_x = pos.x as f64 / scale;
        let cur_y = pos.y as f64 / scale;
        let (mx, my, mw, mh) = monitor_work_bounds(app, Some(&bub));
        let next_x = (cur_x + dx).clamp(mx, (mx + mw - bw).max(mx));
        let next_y = (cur_y + dy).clamp(my, (my + mh - bh).max(my));
        bub.set_position(tauri::Position::Logical(LogicalPosition::new(next_x, next_y)))
            .map_err(|e| e.to_string())?;
        if let Some(pop) = app.get_webview_window(POPOVER_LABEL)
            && pop.is_visible().unwrap_or(false)
        {
            position_popover_next_to_bubble(app, &pop);
        }
        Ok(())
    }

    pub fn snap_talk_bubble_to_edge_impl(app: &tauri::AppHandle) -> Result<(), String> {
        let Some(bub) = app.get_webview_window(BUBBLE_LABEL) else {
            return Ok(());
        };
        let scale = bub.scale_factor().unwrap_or(1.0).max(1.0);
        let (bw, bh) = current_bubble_logical_size(&bub);
        let pos = bub.outer_position().map_err(|e| e.to_string())?;
        let cur_x = pos.x as f64 / scale;
        let cur_y = pos.y as f64 / scale;
        let (mx, my, mw, mh) = monitor_work_bounds(app, Some(&bub));
        let mid_x = mx + mw * 0.5;
        let snapped_x = if cur_x + bw * 0.5 >= mid_x {
            (mx + mw - bw - 8.0).max(mx + 8.0)
        } else {
            mx + 8.0
        };
        let snapped_y = cur_y.clamp(my + 12.0, (my + mh - bh - 12.0).max(my + 12.0));
        bub.set_position(tauri::Position::Logical(LogicalPosition::new(snapped_x, snapped_y)))
            .map_err(|e| e.to_string())?;
        if let Some(pop) = app.get_webview_window(POPOVER_LABEL)
            && pop.is_visible().unwrap_or(false)
        {
            position_popover_next_to_bubble(app, &pop);
        }
        Ok(())
    }

    pub fn toggle_talk_popover_impl(
        app: &tauri::AppHandle,
        channel_id: Option<String>,
        requested_tab: Option<String>,
    ) -> Result<(), String> {
        let clean_ch = channel_id
            .as_deref()
            .map(sanitize_channel_id)
            .filter(|s| !s.is_empty());
        let tab_opt = requested_tab.as_deref().map(|t| sanitize_tab(Some(t)));

        if let Some(pop) = app.get_webview_window(POPOVER_LABEL) {
            let visible = pop.is_visible().unwrap_or(false);
            let same_tab = match (&tab_opt, LAST_POPOVER_TAB.lock()) {
                (Some(req_t), Ok(prev)) => prev.as_str() == req_t.as_str(),
                (None, _) => true,
                _ => false,
            };
            if visible && clean_ch.is_none() && same_tab {
                let _ = pop.hide();
                emit_overlay_state(app);
                return Ok(());
            }
            apply_win11_rounded_corners(&pop);
            position_popover_next_to_bubble(app, &pop);
            let _ = pop.show();
            let _ = pop.unminimize();
            let _ = pop.set_focus();
            if let Some(ch) = clean_ch {
                let _ = app.emit(
                    "talk-popover-channel",
                    serde_json::json!({ "channelId": ch }),
                );
                if let Ok(mut guard) = LAST_POPOVER_TAB.lock() {
                    *guard = "chat".to_string();
                }
                let _ = app.emit(
                    "talk-popover-tab",
                    serde_json::json!({ "tab": "chat" }),
                );
            } else if let Some(ref t) = tab_opt {
                if let Ok(mut guard) = LAST_POPOVER_TAB.lock() {
                    *guard = t.clone();
                }
                let _ = app.emit("talk-popover-tab", serde_json::json!({ "tab": t }));
            }
            emit_overlay_state(app);
            return Ok(());
        }

        let eff_tab = tab_opt.unwrap_or_else(|| "chat".to_string());
        if let Ok(mut guard) = LAST_POPOVER_TAB.lock() {
            *guard = eff_tab.clone();
        }
        let query = match clean_ch {
            Some(ref ch) => format!("index.html?mode=talk-popover&channel={ch}&tab=chat"),
            None => format!("index.html?mode=talk-popover&tab={eff_tab}"),
        };
        let url = WebviewUrl::App(query.into());
        let pop = WebviewWindowBuilder::new(app, POPOVER_LABEL, url)
            .title("TalkPass Mini-Chat")
            .inner_size(POPOVER_W, POPOVER_H)
            .min_inner_size(360.0, 460.0)
            .visible(false)
            .decorations(false)
            .always_on_top(true)
            .skip_taskbar(true)
            .resizable(true)
            .shadow(true)
            .build()
            .map_err(|e| e.to_string())?;
        apply_win11_rounded_corners(&pop);
        position_popover_next_to_bubble(app, &pop);
        let _ = pop.show();
        let _ = pop.set_focus();
        emit_overlay_state(app);
        Ok(())
    }

    pub fn open_talk_quick_hub_impl(
        app: &tauri::AppHandle,
        tab: Option<String>,
    ) -> Result<(), String> {
        show_talk_bubble_impl(app)?;
        let eff_tab = sanitize_tab(tab.as_deref());
        if let Some(pop) = app.get_webview_window(POPOVER_LABEL) {
            apply_win11_rounded_corners(&pop);
            position_popover_next_to_bubble(app, &pop);
            let _ = pop.show();
            let _ = pop.unminimize();
            let _ = pop.set_focus();
            if let Ok(mut guard) = LAST_POPOVER_TAB.lock() {
                *guard = eff_tab.clone();
            }
            if tab.is_some() {
                let _ = app.emit("talk-popover-tab", serde_json::json!({ "tab": eff_tab }));
            }
            emit_overlay_state(app);
            return Ok(());
        }
        toggle_talk_popover_impl(app, None, Some(eff_tab))
    }

    pub fn toggle_talk_quick_hub_impl(
        app: &tauri::AppHandle,
        tab: Option<String>,
    ) -> Result<(), String> {
        let bubble_up = app
            .get_webview_window(BUBBLE_LABEL)
            .and_then(|w| w.is_visible().ok())
            .unwrap_or(false);
        let pop_up = app
            .get_webview_window(POPOVER_LABEL)
            .and_then(|w| w.is_visible().ok())
            .unwrap_or(false);
        if tab.is_none() && bubble_up && pop_up {
            return hide_talk_bubble_impl(app);
        }
        open_talk_quick_hub_impl(app, tab)
    }

    pub fn open_pass_app_in_main_impl(
        app: &tauri::AppHandle,
        app_id: String,
        action: Option<String>,
    ) -> Result<(), String> {
        let clean_app = sanitize_channel_id(&app_id);
        if clean_app.is_empty() {
            return Err("Invalid app_id".into());
        }
        crate::navigate_in_app(
            app,
            crate::TrayNavigatePayload {
                app: Some(clean_app.clone()),
                vault_tab: None,
                settings_tab: None,
                channel_id: None,
            },
        );
        if let Some(act) = action.filter(|s| !s.trim().is_empty()) {
            let clean_act = sanitize_channel_id(act.trim());
            if clean_app == "screenpass" {
                let _ = app.emit(
                    "screenpass-quick-action",
                    serde_json::json!({ "action": clean_act }),
                );
            }
        }
        Ok(())
    }

    pub fn send_native_notification_impl(
        title: String,
        body: String,
        channel_id: Option<String>,
        sound: bool,
    ) {
        let strip_ctrl = |s: &str| -> String {
            s.chars()
                .map(|c| if c.is_control() { ' ' } else { c })
                .collect::<String>()
                .trim()
                .to_string()
        };
        let title_clean = strip_ctrl(&title);
        let body_clean = strip_ctrl(&body);
        #[allow(unused_variables)]
        let chan = channel_id.map(|c| sanitize_channel_id(&c)).unwrap_or_default();

        std::thread::spawn(move || {
            #[cfg(target_os = "macos")]
            {
                let esc = |s: &str| s.replace('\\', "\\\\").replace('"', "\\\"");
                let sound_part = if sound { r#" sound name "Glass""# } else { "" };
                let script = format!(
                    r#"display notification "{}" with title "{}"{}"#,
                    esc(&body_clean),
                    esc(&title_clean),
                    sound_part
                );
                let _ = std::process::Command::new("osascript")
                    .args(["-e", &script])
                    .output();
            }
            #[cfg(target_os = "windows")]
            {
                use std::os::windows::process::CommandExt;
                const CREATE_NO_WINDOW: u32 = 0x08000000;
                let esc_xml = |s: &str| {
                    s.replace('&', "&amp;")
                        .replace('<', "&lt;")
                        .replace('>', "&gt;")
                        .replace('"', "&quot;")
                        .replace('\'', "&apos;")
                };
                let launch_uri = if chan.is_empty() {
                    "space.skillpass.desktop://talkpass".to_string()
                } else {
                    format!("space.skillpass.desktop://talkpass?channel={chan}")
                };
                let silent_xml = if sound { "" } else { r#"<audio silent="true"/>"# };
                let xml = format!(
                    r#"<toast launch="{}" activationType="protocol"><visual><binding template="ToastGeneric"><text>{}</text><text>{}</text></binding></visual>{}</toast>"#,
                    esc_xml(&launch_uri),
                    esc_xml(&title_clean),
                    esc_xml(&body_clean),
                    silent_xml
                );
                let ps_xml = xml.replace('\'', "''");
                let script = format!(
                    "[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null; \
                     [Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime] | Out-Null; \
                     $doc = New-Object Windows.Data.Xml.Dom.XmlDocument; \
                     $doc.LoadXml('{ps_xml}'); \
                     $toast = New-Object Windows.UI.Notifications.ToastNotification $doc; \
                     try {{ \
                       [Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier('SkillPass Space').Show($toast) \
                     }} catch {{ \
                       [Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier('{{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}}\\WindowsPowerShell\\v1.0\\powershell.exe').Show($toast) \
                     }}"
                );
                let _ = std::process::Command::new("powershell")
                    .args(["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-Command", &script])
                    .creation_flags(CREATE_NO_WINDOW)
                    .output();
            }
            #[cfg(all(not(target_os = "macos"), not(target_os = "windows")))]
            {
                let _ = (chan, sound);
                let _ = std::process::Command::new("notify-send")
                    .args(["-a", "SkillPass Space", "-i", "dialog-information", &title_clean, &body_clean])
                    .output();
            }
        });
    }
}

#[cfg(not(mobile))]
#[tauri::command]
pub async fn show_talk_bubble(app: tauri::AppHandle) -> Result<(), String> {
    desktop::show_talk_bubble_impl(&app)
}

#[cfg(mobile)]
#[tauri::command]
pub async fn show_talk_bubble(_app: tauri::AppHandle) -> Result<(), String> {
    Ok(())
}

#[cfg(not(mobile))]
#[tauri::command]
pub async fn hide_talk_bubble(app: tauri::AppHandle) -> Result<(), String> {
    desktop::hide_talk_bubble_impl(&app)
}

#[cfg(mobile)]
#[tauri::command]
pub async fn hide_talk_bubble(_app: tauri::AppHandle) -> Result<(), String> {
    Ok(())
}

#[cfg(not(mobile))]
#[tauri::command]
pub async fn move_talk_bubble_by(app: tauri::AppHandle, dx: f64, dy: f64) -> Result<(), String> {
    desktop::move_talk_bubble_by_impl(&app, dx, dy)
}

#[cfg(mobile)]
#[tauri::command]
pub async fn move_talk_bubble_by(_app: tauri::AppHandle, _dx: f64, _dy: f64) -> Result<(), String> {
    Ok(())
}

#[cfg(not(mobile))]
#[tauri::command]
pub async fn snap_talk_bubble_to_edge(app: tauri::AppHandle) -> Result<(), String> {
    desktop::snap_talk_bubble_to_edge_impl(&app)
}

#[cfg(mobile)]
#[tauri::command]
pub async fn snap_talk_bubble_to_edge(_app: tauri::AppHandle) -> Result<(), String> {
    Ok(())
}

#[cfg(not(mobile))]
#[tauri::command]
pub async fn set_talk_bubble_expanded(
    app: tauri::AppHandle,
    extra_height: f64,
    head_count: Option<u32>,
    menu_open: Option<bool>,
) -> Result<(), String> {
    desktop::set_talk_bubble_expanded_impl(
        &app,
        extra_height,
        head_count.unwrap_or(0),
        menu_open.unwrap_or(false),
    )
}

#[cfg(mobile)]
#[tauri::command]
pub async fn set_talk_bubble_expanded(
    _app: tauri::AppHandle,
    _extra_height: f64,
    _head_count: Option<u32>,
    _menu_open: Option<bool>,
) -> Result<(), String> {
    Ok(())
}

#[cfg(not(mobile))]
#[tauri::command]
pub async fn toggle_talk_popover(
    app: tauri::AppHandle,
    channel_id: Option<String>,
) -> Result<(), String> {
    desktop::toggle_talk_popover_impl(&app, channel_id, None)
}

#[cfg(mobile)]
#[tauri::command]
pub async fn toggle_talk_popover(
    _app: tauri::AppHandle,
    _channel_id: Option<String>,
) -> Result<(), String> {
    Ok(())
}

#[cfg(not(mobile))]
#[tauri::command]
pub async fn toggle_talk_quick_hub(
    app: tauri::AppHandle,
    tab: Option<String>,
) -> Result<(), String> {
    desktop::toggle_talk_quick_hub_impl(&app, tab)
}

#[cfg(mobile)]
#[tauri::command]
pub async fn toggle_talk_quick_hub(
    _app: tauri::AppHandle,
    _tab: Option<String>,
) -> Result<(), String> {
    Ok(())
}

#[cfg(not(mobile))]
#[tauri::command]
pub async fn open_talk_quick_hub(
    app: tauri::AppHandle,
    tab: Option<String>,
) -> Result<(), String> {
    desktop::open_talk_quick_hub_impl(&app, tab)
}

#[cfg(mobile)]
#[tauri::command]
pub async fn open_talk_quick_hub(
    _app: tauri::AppHandle,
    _tab: Option<String>,
) -> Result<(), String> {
    Ok(())
}

#[cfg(not(mobile))]
#[tauri::command]
pub fn get_talk_overlay_state(app: tauri::AppHandle) -> TalkOverlayVisibilityDto {
    desktop::get_visibility_state_impl(&app)
}

#[cfg(mobile)]
#[tauri::command]
pub fn get_talk_overlay_state(_app: tauri::AppHandle) -> TalkOverlayVisibilityDto {
    TalkOverlayVisibilityDto {
        bubble_visible: false,
        popover_visible: false,
    }
}

#[cfg(not(mobile))]
#[tauri::command]
pub async fn open_pass_app_in_main(
    app: tauri::AppHandle,
    app_id: String,
    action: Option<String>,
) -> Result<(), String> {
    desktop::open_pass_app_in_main_impl(&app, app_id, action)
}

#[cfg(mobile)]
#[tauri::command]
pub async fn open_pass_app_in_main(
    _app: tauri::AppHandle,
    _app_id: String,
    _action: Option<String>,
) -> Result<(), String> {
    Ok(())
}

#[cfg(not(mobile))]
#[tauri::command]
pub async fn open_talk_channel_in_main(
    app: tauri::AppHandle,
    channel_id: Option<String>,
) -> Result<(), String> {
    crate::navigate_in_app(
        &app,
        crate::TrayNavigatePayload {
            app: Some("talkpass".to_string()),
            vault_tab: None,
            settings_tab: None,
            channel_id,
        },
    );
    Ok(())
}

#[cfg(mobile)]
#[tauri::command]
pub async fn open_talk_channel_in_main(
    _app: tauri::AppHandle,
    _channel_id: Option<String>,
) -> Result<(), String> {
    Ok(())
}

#[cfg(not(mobile))]
#[tauri::command]
pub fn send_talk_native_notification(
    _app: tauri::AppHandle,
    title: String,
    body: String,
    channel_id: Option<String>,
    sound: Option<bool>,
) -> Result<(), String> {
    desktop::send_native_notification_impl(title, body, channel_id, sound.unwrap_or(true));
    Ok(())
}

#[cfg(mobile)]
#[tauri::command]
pub fn send_talk_native_notification(
    _app: tauri::AppHandle,
    _title: String,
    _body: String,
    _channel_id: Option<String>,
    _sound: Option<bool>,
) -> Result<(), String> {
    Ok(())
}

#[cfg(not(mobile))]
pub fn format_desktop_notification(
    msg: &serde_json::Value,
    channel_name: &str,
    preview_mode: &str,
) -> (String, String) {
    let sender = msg
        .get("sender")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("TalkPass");
    if preview_mode == "hidden" {
        return (
            "SkillPass TalkPass".to_string(),
            "Új titkosított üzenet érkezett".to_string(),
        );
    }
    let title = if channel_name.trim().is_empty() {
        sender.to_string()
    } else {
        format!("{sender} · #{}", channel_name.trim())
    };
    if preview_mode == "sender_only" {
        return (title, "Új üzenet a szobában".to_string());
    }
    let raw_body = msg
        .get("translated_body")
        .and_then(|v| v.as_str())
        .filter(|s| !s.trim().is_empty())
        .or_else(|| msg.get("body").and_then(|v| v.as_str()))
        .unwrap_or("")
        .trim();
    let body = if raw_body.is_empty() {
        msg.get("attachment_name")
            .and_then(|v| v.as_str())
            .filter(|s| !s.trim().is_empty())
            .map(|n| format!("📎 {n}"))
            .unwrap_or_else(|| "Új üzenet".to_string())
    } else {
        let mut s: String = raw_body.chars().take(140).collect();
        if raw_body.chars().count() > 140 {
            s.push('…');
        }
        s
    };
    (title, body)
}

#[cfg(not(mobile))]
pub fn dispatch_desktop_notification_direct(
    title: String,
    body: String,
    channel_id: Option<String>,
    sound: bool,
) {
    desktop::send_native_notification_impl(title, body, channel_id, sound);
}
