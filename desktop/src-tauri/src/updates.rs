//! The app's own updates, from Preston's releases on GitHub. Each is signed with a key
//! that only Preston's releases are, and checked against the public half in tauri.conf.json
//! before anything is replaced. The person chooses when: as the app closes (never while
//! they work), when they say so, or never, which asks GitHub nothing.

use crate::{confirm, places, refresh_menu_soon, save_places, show_start, App};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use std::sync::Mutex;
use std::time::Duration;
use tauri::{AppHandle, Manager};
use tauri_plugin_updater::{Update, UpdaterExt};

/// How long after the start the first look is, and how long until the next.
const FIRST_LOOK: Duration = Duration::from_secs(20);
const EVERY: Duration = Duration::from_secs(24 * 60 * 60);
/// How long the list of releases may take, and a whole download.
const LOOK_TIMEOUT: Duration = Duration::from_secs(30);
const DOWNLOAD_TIMEOUT: Duration = Duration::from_secs(30 * 60);
/// A file beside the program that marks the portable copy for Windows: an installer
/// can't update that one, so it doesn't try.
#[cfg(windows)]
const PORTABLE: &str = "portable.txt";

/// When an update is installed.
#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase", from = "String")]
pub enum When {
    /// Downloaded as it is found, and installed as the app closes.
    #[default]
    Close,
    /// Named in the menu, for the person to choose.
    Ask,
    /// Never looked for.
    Never,
}

/// A word this version doesn't know installs nothing unasked, and loses nothing else in
/// the file it is in.
impl From<String> for When {
    fn from(word: String) -> When {
        match word.as_str() {
            "close" => When::Close,
            "never" => When::Never,
            _ => When::Ask,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Stage {
    Found,
    Downloading,
    /// Downloaded and checked, waiting in the app's folder.
    Ready,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Offer {
    pub version: String,
    pub stage: Stage,
    pub when: When,
}

struct Held {
    update: Update,
    stage: Stage,
    when: When,
}

#[derive(Default)]
pub struct Updates {
    held: Mutex<Option<Held>>,
}

impl Updates {
    /// The newer version there is, if any, for the menu.
    pub fn offered(&self) -> Option<Offer> {
        self.held.lock().unwrap().as_ref().map(|h| Offer { version: h.update.version.clone(), stage: h.stage, when: h.when })
    }
}

/// What the menu says of an update: a line that can't be pressed, and one that can.
pub fn menu_words(offer: Option<&Offer>) -> Option<(Option<String>, Option<String>)> {
    let Offer { version, stage, when } = offer?;
    Some(match (stage, when) {
        (Stage::Downloading, _) => (Some(format!("Downloading Preston {version}…")), None),
        (Stage::Ready, When::Close) => (Some(format!("Preston {version} installs when you close the app")), Some("Update now…".to_string())),
        _ => (None, Some(format!("Update to Preston {version}…"))),
    })
}

/// Whether tauri.conf.json holds a real public key: a copy of this app built without one
/// has nothing to check an update with.
fn is_public_key(key: &str) -> bool {
    STANDARD
        .decode(key.trim())
        .ok()
        .and_then(|raw| String::from_utf8(raw).ok())
        .is_some_and(|text| text.starts_with("untrusted comment:") && text.trim().lines().count() == 2)
}

/// Whether this copy can replace itself: a release (a developer's build has no version),
/// signed releases to look for, and on Linux the AppImage, on Windows an installed copy.
pub fn supported(app: &AppHandle) -> bool {
    let key = app.config().plugins.0.get("updater").and_then(|u| u["pubkey"].as_str().map(str::to_string)).unwrap_or_default();
    // The AppImage's path is known only to a Linux build, so this can't be a plain if.
    #[cfg(windows)]
    let replaceable = std::env::current_exe().ok().and_then(|exe| exe.parent().map(|dir| !dir.join(PORTABLE).exists())).unwrap_or(false);
    #[cfg(not(windows))]
    let replaceable = app.env().appimage.is_some();
    crate::version() != "0.0.0" && is_public_key(&key) && replaceable
}

/// Where a downloaded update waits: the app's own folder, which is this person's alone.
/// Its signature is checked again before it is installed.
fn waiting(app: &AppHandle) -> PathBuf {
    app.state::<App>().home.join("update.download")
}

fn when(app: &AppHandle) -> When {
    app.state::<App>().places.lock().unwrap().updates
}

/// Looks for updates now and then for as long as the app runs.
pub fn start(app: &AppHandle) {
    // One left by a run that ended before it could be installed: it is found again.
    let _ = std::fs::remove_file(waiting(app));
    if !supported(app) {
        return;
    }
    let app = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(FIRST_LOOK);
        loop {
            look(&app);
            std::thread::sleep(EVERY);
        }
    });
}

/// The person chose when updates are installed: forgets what is held if never, and
/// otherwise looks at once.
pub fn chosen(app: &AppHandle) {
    let when = when(app);
    {
        let state = app.state::<App>();
        let mut held = state.updates.held.lock().unwrap();
        if when == When::Never {
            *held = None;
            let _ = std::fs::remove_file(waiting(app));
        } else if let Some(held) = held.as_mut() {
            held.when = when;
        }
    }
    refresh_menu_soon(app);
    if when != When::Never && supported(app) {
        let app = app.clone();
        std::thread::spawn(move || look(&app));
    }
}

/// Asks GitHub for a newer release, and downloads it if it is to be installed on closing.
/// A look that fails, offline for one, says nothing: the next one may not.
fn look(app: &AppHandle) {
    let when = when(app);
    if when == When::Never {
        return;
    }
    let found = tauri::async_runtime::block_on(async {
        app.updater_builder().timeout(LOOK_TIMEOUT).build()?.check().await
    });
    let mut update = match found {
        Ok(Some(update)) => update,
        Ok(None) => return,
        Err(e) => {
            eprintln!("could not look for updates: {e}");
            return;
        }
    };
    // The look's own limit, which a download would outlast.
    update.timeout = Some(DOWNLOAD_TIMEOUT);
    {
        let state = app.state::<App>();
        let mut held = state.updates.held.lock().unwrap();
        // The same one again, or one on its way, stays as it is.
        let same = held.as_ref().is_some_and(|h| h.stage == Stage::Downloading || h.update.version == update.version);
        if !same {
            *held = Some(Held { update, stage: Stage::Found, when });
        }
    }
    refresh_menu_soon(app);
    if when == When::Close {
        if let Err(e) = download(app) {
            eprintln!("could not download the update: {e}");
        }
    }
}

/// Downloads the update that was found, checks its signature, and keeps it until it is
/// installed. One already here, or on its way, isn't fetched again.
fn download(app: &AppHandle) -> Result<(), String> {
    let state = app.state::<App>();
    let update = {
        let mut held = state.updates.held.lock().unwrap();
        let held = held.as_mut().ok_or("There is no update.")?;
        match held.stage {
            Stage::Ready => return Ok(()),
            Stage::Downloading => return Err("The update is still downloading.".into()),
            Stage::Found => held.stage = Stage::Downloading,
        }
        held.update.clone()
    };
    refresh_menu_soon(app);
    let done = tauri::async_runtime::block_on(update.download(|_, _| {}, || {}))
        .map_err(|e| e.to_string())
        .and_then(|bytes| std::fs::write(waiting(app), bytes).map_err(|e| e.to_string()));
    let dropped = {
        let mut held = state.updates.held.lock().unwrap();
        match held.as_mut() {
            Some(held) => {
                held.stage = if done.is_ok() { Stage::Ready } else { Stage::Found };
                false
            }
            None => true,
        }
    };
    if dropped {
        // The person chose never to update while it was on its way.
        let _ = std::fs::remove_file(waiting(app));
        return Err("Updates were turned off.".into());
    }
    refresh_menu_soon(app);
    done
}

/// Puts the update that is ready in place of this program. On Windows its installer
/// takes over and this program ends here.
fn install(app: &AppHandle, reopen: bool) -> Result<(), String> {
    let held = app.state::<App>().updates.held.lock().unwrap().take();
    let held = held.filter(|h| h.stage == Stage::Ready).ok_or("There is no update to install.")?;
    let file = waiting(app);
    let bytes = std::fs::read(&file).map_err(|e| e.to_string());
    let _ = std::fs::remove_file(&file);
    let bytes = bytes?;
    // Checked as it was downloaded; again, since the file has waited on the disk.
    held.update.verify(&bytes).map_err(|e| e.to_string())?;
    held.update.restart_after_install(reopen).install(bytes).map_err(|e| e.to_string())
}

/// As the app closes, with its places on this computer stopped: installs the update that
/// is ready, if that is what the person chose.
pub fn at_close(app: &AppHandle) {
    let ready = app.state::<App>().updates.offered().is_some_and(|o| o.stage == Stage::Ready);
    if ready && when(app) == When::Close {
        if let Err(e) = install(app, false) {
            eprintln!("could not install the update: {e}");
        }
    }
}

/// The menu's Update: asks, downloads it if need be, closes what is running, installs it
/// and opens the app again.
pub fn now(app: &AppHandle) {
    let app = app.clone();
    std::thread::spawn(move || {
        let Some(offer) = app.state::<App>().updates.offered() else { return };
        if !tauri::async_runtime::block_on(confirm::update_now(&app, &offer.version)) {
            return;
        }
        let result = download(&app).and_then(|()| {
            crate::let_page_save(&app);
            save_places(&app);
            // Their program is replaced too, and on Windows can't be while it runs.
            app.state::<App>().local.lock().unwrap().clear();
            install(&app, true)
        });
        match result {
            Ok(()) => app.restart(),
            Err(e) => {
                *app.state::<App>().notice.lock().unwrap() =
                    Some(format!("Could not update to Preston {}: {e} You can get it from {}.", offer.version, places::name_of(crate::RELEASES)));
                show_start(&app, None);
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    fn offer(stage: Stage, when: When) -> Offer {
        Offer { version: "1.2.0".into(), stage, when }
    }

    #[test]
    fn a_choice_is_kept_by_its_word() {
        for (when, word) in [(When::Close, "\"close\""), (When::Ask, "\"ask\""), (When::Never, "\"never\"")] {
            assert_eq!(serde_json::to_string(&when).unwrap(), word);
            assert_eq!(serde_json::from_str::<When>(word).unwrap(), when);
        }
        assert_eq!(serde_json::from_str::<When>("\"tomorrow\"").unwrap(), When::Ask, "nothing unasked");
    }

    #[test]
    fn only_a_real_public_key_counts() {
        // A made-up key of the right shape, as `tauri signer generate` writes one.
        let key = STANDARD.encode("untrusted comment: minisign public key: 0123456789ABCDEF\nRWQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA\n");
        assert!(is_public_key(&key));
        assert!(!is_public_key(""));
        assert!(!is_public_key("a key"));
        assert!(!is_public_key(&STANDARD.encode("something else")));
    }

    #[test]
    fn updates_are_checked_against_a_key_and_come_from_the_releases() {
        let conf: serde_json::Value = serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        let key = conf["plugins"]["updater"]["pubkey"].as_str().unwrap();
        assert!(is_public_key(key), "{key}");
        assert_eq!(conf["plugins"]["updater"]["requireSignedVersion"], true, "an old release can't pass for a new one");
        for at in conf["plugins"]["updater"]["endpoints"].as_array().unwrap() {
            assert!(at.as_str().unwrap().starts_with("https://github.com/locodarwin/preston/releases/"), "{at}");
        }
    }

    #[test]
    fn the_menu_says_how_far_an_update_is() {
        assert_eq!(menu_words(None), None);
        let press = |o: Offer| menu_words(Some(&o)).unwrap();
        assert_eq!(press(offer(Stage::Found, When::Ask)), (None, Some("Update to Preston 1.2.0…".into())));
        assert_eq!(press(offer(Stage::Downloading, When::Close)), (Some("Downloading Preston 1.2.0…".into()), None));
        assert_eq!(press(offer(Stage::Ready, When::Close)), (Some("Preston 1.2.0 installs when you close the app".into()), Some("Update now…".into())));
        assert_eq!(press(offer(Stage::Ready, When::Ask)), (None, Some("Update to Preston 1.2.0…".into())));
    }
}
