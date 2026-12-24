//! A quick note from any program: the keys that open one, which the system gives to this app
//! while it runs, and `--quick-note`, which does the same from a command, for systems that
//! let no program take keys (Wayland).

use crate::{places, show_window, App};
use std::sync::atomic::Ordering;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Manager, State, Webview};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};

/// What opens a quick note as the app is started with it, or started again while it runs.
pub const ARGUMENT: &str = "--quick-note";

/// How long a quick note waits for a page to open it: a place on this computer may have to
/// start first, or the person to choose one.
const WAITS: Duration = Duration::from_secs(120);

/// The keys at first. An empty word is none.
pub fn first_keys() -> String {
    "Mod+Alt+n".into()
}

/// Whether this copy may take keys from the system. Wayland gives none to a program, and
/// taking them through its X11 part would work in some windows only.
pub fn may_take_keys() -> bool {
    !is_wayland(std::env::var("XDG_SESSION_TYPE").ok().as_deref(), std::env::var_os("WAYLAND_DISPLAY").is_some())
}

/// Whether a window can ask to stay on top. Wayland has no such thing, though the app's
/// window may run in its X11 part, as the AppImage's does, which has.
pub fn may_stay_on_top() -> bool {
    may_take_keys() || std::env::var("GDK_BACKEND").is_ok_and(|b| b.starts_with("x11"))
}

fn is_wayland(session: Option<&str>, display: bool) -> bool {
    cfg!(target_os = "linux") && (session == Some("wayland") || (display && session != Some("x11")))
}

/// The command that opens a quick note, to give a shortcut in the system's own settings: the
/// AppImage, whose program is elsewhere each time it runs, or the program.
fn command() -> String {
    let program = std::env::var("APPIMAGE").ok().or_else(|| std::env::current_exe().ok().map(|p| p.display().to_string()));
    format!("{} {ARGUMENT}", quoted(&program.unwrap_or_else(|| "preston-desktop".into())))
}

fn quoted(path: &str) -> String {
    if path.chars().all(|c| c.is_alphanumeric() || "/\\:._-+".contains(c)) {
        path.to_string()
    } else if cfg!(windows) {
        format!("\"{path}\"")
    } else {
        format!("'{}'", path.replace('\'', r"'\''"))
    }
}

/// Keys other programs and the system hold with two modifiers, which a server's page must
/// not take from them: a terminal's copy, paste and new tab, a browser's own, opening a
/// terminal, locking the screen, screenshots.
const HELD_KEYS: &[&str] = &[
    "Mod+Shift+C", "Mod+Shift+V", "Mod+Shift+X", "Mod+Shift+Z", "Mod+Shift+A", "Mod+Shift+T", "Mod+Shift+N", "Mod+Shift+W",
    "Mod+Shift+Q", "Mod+Shift+I", "Mod+Shift+J", "Mod+Shift+P", "Mod+Shift+R", "Mod+Shift+3", "Mod+Shift+4", "Mod+Shift+5",
    "Mod+Alt+T", "Mod+Alt+L", "Mod+Alt+D",
];

/// A person's keys, as the app writes them (web/src/lib/keys/chord.ts), in the words the
/// system's shortcuts read. They hold two modifier keys or more, and a letter, a digit or
/// Space, since they are taken from every other program and a server's page is what asks:
/// with one, a page could take paste from the whole computer. Made from what was understood,
/// never from the page's own words.
fn accelerator(keys: &str) -> Result<String, String> {
    let mut parts: Vec<&str> = keys.split('+').collect();
    let key = parts.pop().unwrap_or_default().to_uppercase();
    let held: Vec<&str> = ["Mod", "Alt", "Shift"].into_iter().filter(|m| parts.contains(m)).collect();
    let plain = key == "SPACE" || (key.len() == 1 && key.chars().all(|c| c.is_ascii_alphanumeric()));
    if held.len() < 2 || held.len() != parts.len() || !plain {
        return Err("Use two of Ctrl, Alt and Shift with a letter, a digit or Space.".into());
    }
    if HELD_KEYS.contains(&format!("{}+{key}", held.join("+")).as_str()) {
        return Err("Other programs use those keys. Choose others.".into());
    }
    let key = if key == "SPACE" { "Space".to_string() } else { key };
    Ok(format!("{}+{key}", held.join("+")).replace("Mod", "CmdOrCtrl"))
}

/// Gets ready to take keys, and takes the person's. Without that the app works all the same.
pub fn start(app: &AppHandle) {
    if !may_take_keys() {
        return;
    }
    let pressed = tauri_plugin_global_shortcut::Builder::new()
        .with_handler(|app, _, event| {
            if event.state() == ShortcutState::Pressed {
                open(app);
            }
        })
        .build();
    let state = app.state::<App>();
    let problem = match app.plugin(pressed) {
        Ok(()) => take(app, &state.places.lock().unwrap().quick_keys.clone()).err(),
        Err(e) => Some(format!("This system lets the app take no keys: {e}")),
    };
    *state.quick_problem.lock().unwrap() = problem;
}

/// Lets go of the keys there are, and takes these.
fn take(app: &AppHandle, keys: &str) -> Result<(), String> {
    let wanted = if keys.is_empty() { None } else { Some(accelerator(keys)?) };
    let system = app.global_shortcut();
    let _ = system.unregister_all();
    match wanted {
        Some(wanted) => system.register(wanted.as_str()).map_err(|_| "Another program has those keys. Choose others.".to_string()),
        None => Ok(()),
    }
}

/// Brings Preston forward with a quick note. On the Places screen the last place opens
/// first; with none yet, the person chooses one.
pub fn open(app: &AppHandle) {
    let state = app.state::<App>();
    if state.closing.load(Ordering::SeqCst) {
        return;
    }
    let before = state.quick.lock().unwrap().replace(Instant::now());
    show_window(app);
    if state.current.lock().unwrap().is_some() {
        // A page that is still loading asks for it once it has.
        if let Some(w) = crate::window(app) {
            let _ = w.eval("window.dispatchEvent(new Event('preston-quick-note'))");
        }
        return;
    }
    if before.is_some_and(|t| t.elapsed() < WAITS) {
        // Pressed again while the place opens.
        return;
    }
    let last = state.places.lock().unwrap().last.clone();
    if let Some(last) = last {
        crate::go_to_place(app, &last);
    }
}

/// Whether a quick note is asked for, once: only the place on show may take it.
#[tauri::command]
pub fn desktop_take_quick(webview: Webview, app: State<App>) -> bool {
    let current = app.current.lock().unwrap().clone();
    let is_place = webview.url().is_ok_and(|page| current.is_some_and(|o| places::same_origin(&page, &o)));
    webview.label() == "main" && is_place && app.quick.lock().unwrap().take().is_some_and(|t| t.elapsed() < WAITS)
}

/// The app's own settings on this computer, for Settings in the place on show.
#[derive(serde::Serialize)]
pub struct SettingsView {
    keys: String,
    /// Why the keys don't work, if they don't.
    problem: Option<String>,
    /// Whether the app may take keys at all, and the command for where it may not.
    takes_keys: bool,
    command: String,
    /// Whether closing the window leaves Preston running (src/tray.rs).
    keep_running: bool,
}

#[tauri::command]
pub fn desktop_settings(app: State<App>) -> SettingsView {
    // Copied first: a lock taken twice in one expression never opens.
    let places = app.places.lock().unwrap().clone();
    SettingsView {
        keys: places.quick_keys,
        problem: app.quick_problem.lock().unwrap().clone(),
        takes_keys: may_take_keys(),
        command: command(),
        keep_running: places.keep_running,
    }
}

/// Changes the keys. Ones that can't be had change nothing.
#[tauri::command]
pub fn desktop_set_quick_keys(handle: AppHandle, app: State<App>, keys: String) -> Result<(), String> {
    if !may_take_keys() {
        return Err("This system lets the app take no keys.".into());
    }
    let before = app.places.lock().unwrap().quick_keys.clone();
    if let Err(e) = take(&handle, &keys) {
        let _ = take(&handle, &before);
        return Err(e);
    }
    app.places.lock().unwrap().quick_keys = keys;
    *app.quick_problem.lock().unwrap() = None;
    crate::save_places(&handle);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_persons_keys_become_the_systems() {
        assert_eq!(accelerator(&first_keys()).as_deref(), Ok("CmdOrCtrl+Alt+N"));
        assert_eq!(accelerator("Mod+Shift+Space").as_deref(), Ok("CmdOrCtrl+Shift+Space"));
        assert_eq!(accelerator("Mod+Alt+Shift+7").as_deref(), Ok("CmdOrCtrl+Alt+Shift+7"));
    }

    #[test]
    fn keys_that_would_take_something_from_other_programs_are_refused() {
        for keys in ["Mod+v", "n", "g n", "Mod+Shift", "Mod+Mod+c", "Shift+Shift+a", "Ctrl+Alt+n", "Mod+Alt+F4", "Mod+Alt+Delete", "Mod+Alt+", "Mod+Shift+v", "Mod+Alt+t", ""] {
            assert!(accelerator(keys).is_err(), "{keys}");
        }
    }

    #[test]
    fn wayland_gives_a_program_no_keys() {
        if cfg!(target_os = "linux") {
            assert!(is_wayland(Some("wayland"), true));
            assert!(is_wayland(None, true));
            assert!(!is_wayland(Some("x11"), true), "an X11 session with a Wayland one inside it");
        }
        assert!(!is_wayland(Some("x11"), false));
        assert!(!is_wayland(None, false));
    }

    #[test]
    fn the_command_can_be_pasted_as_it_is() {
        assert_eq!(quoted("/opt/Preston_1.0.0_amd64.AppImage"), "/opt/Preston_1.0.0_amd64.AppImage");
        let spaced = quoted("/home/ada/My apps/Preston.AppImage");
        assert_eq!(spaced, if cfg!(windows) { "\"/home/ada/My apps/Preston.AppImage\"" } else { "'/home/ada/My apps/Preston.AppImage'" });
    }
}
