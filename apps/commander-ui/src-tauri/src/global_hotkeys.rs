use std::ffi::c_void;

fn dispatch_hotkey_action(app: tauri::AppHandle, id: u32) {
    match id {
        1 => {
            tauri::async_runtime::spawn(async move {
                let _ = crate::talk_overlay::toggle_talk_quick_hub(app, None).await;
            });
        }
        2 => {
            tauri::async_runtime::spawn(async move {
                let _ = crate::talk_overlay::toggle_talk_quick_hub(
                    app,
                    Some("clippass".to_string()),
                )
                .await;
            });
        }
        3 => {
            tauri::async_runtime::spawn(async move {
                let _ = crate::talk_overlay::open_pass_app_in_main(
                    app,
                    "screenpass".to_string(),
                    Some("record".to_string()),
                )
                .await;
            });
        }
        4 => {
            tauri::async_runtime::spawn(async move {
                let _ = crate::recordpass_native::toggle_record_overlay(
                    app,
                    Some("dictate".to_string()),
                )
                .await;
            });
        }
        5 => {
            tauri::async_runtime::spawn(async move {
                let _ = crate::recordpass_native::toggle_record_overlay(
                    app,
                    Some("polish".to_string()),
                )
                .await;
            });
        }
        _ => {}
    }
}

#[cfg(target_os = "macos")]
pub fn register_global_hotkeys(app: tauri::AppHandle) {
    use std::mem;
    use std::ptr;

    #[repr(C)]
    #[derive(Clone, Copy)]
    struct EventTypeSpec {
        event_class: u32,
        event_kind: u32,
    }

    #[repr(C)]
    #[derive(Clone, Copy)]
    struct EventHotKeyID {
        signature: u32,
        id: u32,
    }

    type EventHandlerProc =
        extern "C" fn(next_handler: *mut c_void, the_event: *mut c_void, user_data: *mut c_void) -> i32;

    #[link(name = "Carbon", kind = "framework")]
    unsafe extern "C" {
        fn GetApplicationEventTarget() -> *mut c_void;
        fn InstallEventHandler(
            in_target: *mut c_void,
            in_handler: EventHandlerProc,
            in_num_types: usize,
            in_list: *const EventTypeSpec,
            in_user_data: *mut c_void,
            out_ref: *mut *mut c_void,
        ) -> i32;
        fn RegisterEventHotKey(
            in_hot_key_code: u32,
            in_hot_key_modifiers: u32,
            in_hot_key_id: EventHotKeyID,
            in_target: *mut c_void,
            in_options: u32,
            out_ref: *mut *mut c_void,
        ) -> i32;
        fn GetEventParameter(
            in_event: *mut c_void,
            in_name: u32,
            in_desired_type: u32,
            out_actual_type: *mut u32,
            in_buffer_size: usize,
            out_actual_size: *mut usize,
            out_data: *mut c_void,
        ) -> i32;
    }

    extern "C" fn hotkey_callback(
        _next_handler: *mut c_void,
        the_event: *mut c_void,
        user_data: *mut c_void,
    ) -> i32 {
        const K_EVENT_PARAM_DIRECT_OBJECT: u32 = 0x2D2D_2D2D; // '----'
        const TYPE_EVENT_HOT_KEY_ID: u32 = 0x686B_6964; // 'hkid'
        const NO_ERR: i32 = 0;
        const EVENT_NOT_HANDLED_ERR: i32 = -9874;

        let mut hk_id = EventHotKeyID {
            signature: 0,
            id: 0,
        };
        let status = unsafe {
            GetEventParameter(
                the_event,
                K_EVENT_PARAM_DIRECT_OBJECT,
                TYPE_EVENT_HOT_KEY_ID,
                ptr::null_mut(),
                mem::size_of::<EventHotKeyID>(),
                ptr::null_mut(),
                (&mut hk_id as *mut EventHotKeyID).cast::<c_void>(),
            )
        };
        if status == NO_ERR && hk_id.signature == 0x5350_484B && !user_data.is_null() {
            let app_ref = unsafe { &*(user_data as *const tauri::AppHandle) };
            dispatch_hotkey_action(app_ref.clone(), hk_id.id);
            return NO_ERR;
        }
        EVENT_NOT_HANDLED_ERR
    }

    const K_EVENT_CLASS_KEYBOARD: u32 = 0x6B65_7962; // 'keyb'
    const K_EVENT_HOT_KEY_PRESSED: u32 = 6;
    const OPTION_SHIFT_MODS: u32 = 0x0800 | 0x0200; // optionKey | shiftKey
    const SIG_SPHK: u32 = 0x5350_484B; // 'SPHK'

    let spec = EventTypeSpec {
        event_class: K_EVENT_CLASS_KEYBOARD,
        event_kind: K_EVENT_HOT_KEY_PRESSED,
    };
    let app_ptr = Box::into_raw(Box::new(app)) as *mut c_void;
    unsafe {
        let target = GetApplicationEventTarget();
        if target.is_null() {
            return;
        }
        let mut handler_ref: *mut c_void = ptr::null_mut();
        let st = InstallEventHandler(target, hotkey_callback, 1, &spec, app_ptr, &mut handler_ref);
        if st != 0 {
            eprintln!("[global-hotkeys] macOS InstallEventHandler failed: {st}");
            return;
        }
        for (id, vk, label) in [
            (1u32, 0x31u32, "Option+Shift+Space"),
            (2u32, 0x08u32, "Option+Shift+C"),
            (3u32, 0x0Fu32, "Option+Shift+R"),
            (4u32, 0x02u32, "Option+Shift+D"),
            (5u32, 0x23u32, "Option+Shift+P"),
        ] {
            let mut hk_ref: *mut c_void = ptr::null_mut();
            let reg = RegisterEventHotKey(
                vk,
                OPTION_SHIFT_MODS,
                EventHotKeyID {
                    signature: SIG_SPHK,
                    id,
                },
                target,
                0,
                &mut hk_ref,
            );
            if reg != 0 {
                eprintln!("[global-hotkeys] could not register {label}: OSStatus={reg}");
            }
        }
    }
}

#[cfg(target_os = "windows")]
pub fn register_global_hotkeys(app: tauri::AppHandle) {
    #[repr(C)]
    struct Point {
        x: i32,
        y: i32,
    }
    #[repr(C)]
    struct Msg {
        hwnd: *mut c_void,
        message: u32,
        w_param: usize,
        l_param: isize,
        time: u32,
        pt: Point,
    }

    #[link(name = "user32")]
    unsafe extern "system" {
        fn RegisterHotKey(h_wnd: *mut c_void, id: i32, fs_modifiers: u32, vk: u32) -> i32;
        fn GetMessageW(
            lp_msg: *mut Msg,
            h_wnd: *mut c_void,
            w_msg_filter_min: u32,
            w_msg_filter_max: u32,
        ) -> i32;
    }

    std::thread::spawn(move || {
        const MOD_ALT: u32 = 0x0001;
        const MOD_SHIFT: u32 = 0x0004;
        const MOD_NOREPEAT: u32 = 0x4000;
        const WM_HOTKEY: u32 = 0x0312;
        let mods = MOD_ALT | MOD_SHIFT | MOD_NOREPEAT;

        for (id, vk, label) in [
            (1i32, 0x20u32, "Alt+Shift+Space"),
            (2i32, 0x43u32, "Alt+Shift+C"),
            (3i32, 0x52u32, "Alt+Shift+R"),
            (4i32, 0x44u32, "Alt+Shift+D"),
            (5i32, 0x50u32, "Alt+Shift+P"),
        ] {
            let ok = unsafe { RegisterHotKey(std::ptr::null_mut(), id, mods, vk) };
            if ok == 0 {
                eprintln!("[global-hotkeys] Windows RegisterHotKey failed for {label}");
            }
        }

        let mut msg = Msg {
            hwnd: std::ptr::null_mut(),
            message: 0,
            w_param: 0,
            l_param: 0,
            time: 0,
            pt: Point { x: 0, y: 0 },
        };
        while unsafe { GetMessageW(&mut msg as *mut Msg, std::ptr::null_mut(), 0, 0) } > 0 {
            if msg.message == WM_HOTKEY {
                dispatch_hotkey_action(app.clone(), msg.w_param as u32);
            }
        }
    });
}

#[cfg(all(not(target_os = "macos"), not(target_os = "windows")))]
pub fn register_global_hotkeys(_app: tauri::AppHandle) {}
