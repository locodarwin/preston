//! A note in a window of its own, which can stay on top of other windows. It shows pages of
//! the place it was opened from and nothing else, whatever the main window goes on to show.

use crate::{clipped, close, going, on_download, open_outside, places, quick, window, App, Going};
use std::sync::atomic::AtomicBool;
use tauri::webview::NewWindowResponse;
use tauri::{AppHandle, Manager, Webview, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

/// Their labels: "note-1" and on. The lowest free number is used again, and with it the
/// size and place the window had.
pub const PREFIX: &str = "note-";
/// How many can be open: it is a page that asks for them.
const MOST: usize = 12;
const TITLE: usize = 120;

pub fn all(app: &AppHandle) -> Vec<WebviewWindow> {
    app.webview_windows().into_iter().filter(|(label, _)| label.starts_with(PREFIX)).map(|(_, w)| w).collect()
}

/// Whether this is a note's ID, as Preston writes them. The address is made from it here:
/// no page says where a window goes.
fn is_note_id(id: &str) -> bool {
    id.len() == 36
        && id.char_indices().all(|(i, c)| if matches!(i, 8 | 13 | 18 | 23) { c == '-' } else { c.is_ascii_digit() || ('a'..='f').contains(&c) })
}

fn free_label(taken: &[String]) -> Option<String> {
    (1..=MOST).map(|n| format!("{PREFIX}{n}")).find(|label| !taken.contains(label))
}

/// Whether a window at this address shows this note.
fn shows(address: &url::Url, origin: &str, id: &str) -> bool {
    places::same_origin(address, origin) && address.query_pairs().any(|(key, value)| key == "note" && value == id)
}

/// Opens a note in a window of its own, or brings forward the one that shows it already.
/// Async, since a window made in a plain command hangs the app on Windows.
#[tauri::command]
pub async fn desktop_open_note(webview: Webview, handle: AppHandle, id: String) -> Result<(), String> {
    if !is_note_id(&id) {
        return Err("That is not a note.".into());
    }
    let page = webview.url().map_err(|e| e.to_string())?;
    let origin = page.origin().ascii_serialization();
    if let Some(w) = all(&handle).into_iter().find(|w| w.url().is_ok_and(|at| shows(&at, &origin, &id))) {
        let _ = w.unminimize();
        return w.set_focus().map_err(|e| e.to_string());
    }
    let taken: Vec<String> = all(&handle).iter().map(|w| w.label().to_string()).collect();
    let label = free_label(&taken).ok_or(format!("{MOST} notes are open in windows of their own. Close one first."))?;
    let address = url::Url::parse(&format!("{origin}/notes?note={id}")).map_err(|e| e.to_string())?;
    let (nav, popups, downloads) = (handle.clone(), handle.clone(), handle.clone());
    let built = WebviewWindowBuilder::new(&handle, label, WebviewUrl::External(address))
        .title("Preston")
        .inner_size(560.0, 640.0)
        .min_inner_size(320.0, 240.0)
        .on_navigation(move |address| match going(address, Some(&origin), &AtomicBool::new(false)) {
            Going::Stay => true,
            Going::Outside => {
                open_outside(&nav, address);
                false
            }
            Going::Refused => false,
        })
        .on_new_window(move |address, _| {
            open_outside(&popups, &address);
            NewWindowResponse::Deny
        })
        .on_download(move |_, event| on_download(&downloads, event))
        .on_document_title_changed(|w, title| {
            let _ = w.set_title(&clipped(title, TITLE));
        })
        .build();
    built.map(|_| ()).map_err(|e| e.to_string())
}

/// Keeps the note's window that asks on top of other windows, or no longer; without `on` it
/// only says whether it is.
#[tauri::command]
pub fn desktop_on_top(window: WebviewWindow, on: Option<bool>) -> Result<bool, String> {
    if !window.label().starts_with(PREFIX) {
        return Err("Only a note in a window of its own can stay on top.".into());
    }
    if let Some(on) = on {
        if on && !quick::may_stay_on_top() {
            return Err("Your system lets no program do this. The menu of the window itself may have Always on Top.".into());
        }
        window.set_always_on_top(on).map_err(|e| e.to_string())?;
        return Ok(on);
    }
    window.is_always_on_top().map_err(|e| e.to_string())
}

/// A note's window closes once its page has saved, and Preston with the last window, if it is
/// not to keep running.
pub fn closed(app: &AppHandle, label: &str) {
    let Some(w) = app.get_webview_window(label) else { return };
    let app = app.clone();
    std::thread::spawn(move || {
        let _ = w.hide();
        crate::let_pages_save(std::slice::from_ref(&w));
        let _ = w.destroy();
        let others = all(&app).iter().any(|o| o.label() != w.label());
        let main = window(&app).is_some_and(|w| w.is_visible().unwrap_or(true));
        if !others && !main && !app.state::<App>().places.lock().unwrap().keep_running {
            close(&app);
        }
    });
}

/// Closes a place's windows, before the place is signed out or removed. Not for the
/// window's own thread.
pub fn close_those_of(app: &AppHandle, origin: &str) {
    let of_it: Vec<WebviewWindow> = all(app).into_iter().filter(|w| w.url().is_ok_and(|at| places::same_origin(&at, origin))).collect();
    crate::let_pages_save(&of_it);
    for w in of_it {
        let _ = w.destroy();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const ID: &str = "0192f7c1-5a3b-7c4d-8e9f-0123456789ab";

    #[test]
    fn only_a_notes_id_opens_a_window() {
        assert!(is_note_id(ID));
        for id in ["", "0192f7c1", "../../settings/security?x=0192f7c1-5a3b", "0192f7c1-5a3b-7c4d-8e9f-0123456789a&", "0192F7C1-5A3B-7C4D-8E9F-0123456789AB", "0192f7c1x5a3b-7c4d-8e9f-0123456789ab"] {
            assert!(!is_note_id(id), "{id}");
        }
    }

    #[test]
    fn a_number_is_used_again_and_they_run_out() {
        assert_eq!(free_label(&[]).as_deref(), Some("note-1"));
        assert_eq!(free_label(&["note-1".into(), "note-3".into()]).as_deref(), Some("note-2"));
        let full: Vec<String> = (1..=MOST).map(|n| format!("note-{n}")).collect();
        assert_eq!(free_label(&full), None);
    }

    #[test]
    fn the_window_that_shows_a_note_is_found() {
        let at = |s: &str| url::Url::parse(s).unwrap();
        let origin = "https://notes.example.com";
        assert!(shows(&at(&format!("{origin}/unfiled?note={ID}")), origin, ID));
        assert!(!shows(&at(&format!("https://other.example.com/unfiled?note={ID}")), origin, ID));
        assert!(!shows(&at(&format!("{origin}/unfiled")), origin, ID));
    }
}
