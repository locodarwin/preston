//! Keeping Preston running with its window closed, when the person asks for that: an icon
//! in the tray brings it back, opens a quick note or quits. Where the system shows no tray,
//! starting Preston again brings the window back.

use crate::{close, quick, save_places, show_window, App};
use tauri::menu::{MenuBuilder, MenuItemBuilder};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager, State};

const ID: &str = "preston";

/// Whether this computer has what draws the icon. On Linux it is libappindicator, which the
/// AppImage brings: without it, making one would end the app.
#[cfg(target_os = "linux")]
fn can_draw() -> bool {
    use std::ffi::{c_char, c_int, c_void, CStr};
    extern "C" {
        fn dlopen(name: *const c_char, flag: c_int) -> *mut c_void;
    }
    const RTLD_LAZY: c_int = 1;
    let names: [&CStr; 4] = [c"libayatana-appindicator3.so.1", c"libappindicator3.so.1", c"libayatana-appindicator3.so", c"libappindicator3.so"];
    // SAFETY: each name ends in a NUL, and what it loads stays for the icon.
    names.iter().any(|name| !unsafe { dlopen(name.as_ptr(), RTLD_LAZY) }.is_null())
}

#[cfg(windows)]
fn can_draw() -> bool {
    true
}

/// Shows the icon if Preston is to keep running, or takes it away. For the main thread.
pub fn follow(app: &AppHandle) {
    let wanted = app.state::<App>().places.lock().unwrap().keep_running;
    if !wanted {
        drop(app.remove_tray_by_id(ID));
    } else if app.tray_by_id(ID).is_none() && can_draw() {
        if let Err(e) = show(app) {
            eprintln!("could not show the icon in the tray: {e}");
        }
    }
}

fn show(app: &AppHandle) -> tauri::Result<()> {
    let menu = MenuBuilder::new(app)
        .item(&MenuItemBuilder::with_id("tray-open", "Open Preston").build(app)?)
        .item(&MenuItemBuilder::with_id("tray-quick", "Quick note").build(app)?)
        .separator()
        .item(&MenuItemBuilder::with_id("tray-quit", "Quit").build(app)?)
        .build()?;
    let mut icon = TrayIconBuilder::with_id(ID).menu(&menu).tooltip("Preston").show_menu_on_left_click(false).on_tray_icon_event(|icon, event| {
        // Linux tells of no clicks: its menu has all of this.
        if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = event {
            show_window(icon.app_handle());
        }
    });
    if let Some(image) = app.default_window_icon() {
        icon = icon.icon(image.clone());
    }
    icon.build(app)?;
    Ok(())
}

/// What the icon's menu does; false for an item that isn't its own.
pub fn chosen(app: &AppHandle, id: &str) -> bool {
    match id {
        "tray-open" => show_window(app),
        "tray-quick" => quick::open(app),
        "tray-quit" => close(app),
        _ => return false,
    }
    true
}

/// Whether closing the window leaves Preston running.
#[tauri::command]
pub fn desktop_set_keep_running(handle: AppHandle, app: State<App>, on: bool) -> Result<(), String> {
    app.places.lock().unwrap().keep_running = on;
    save_places(&handle);
    let inner = handle.clone();
    handle.run_on_main_thread(move || follow(&inner)).map_err(|e| e.to_string())
}
