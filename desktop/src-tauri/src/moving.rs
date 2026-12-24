//! Move to a server: takes the notebooks of a place on this computer to a server, with the
//! place's own export and the server's own import, and leaves the place as it was, by another
//! name. Each notebook goes whole or not at all. The import changes what an earlier one made
//! rather than make it again, and the server gives the same notebook for the same one here,
//! so a move that stopped is simply begun again, and nothing need be remembered here.

use crate::{cookies_for, ensure_local, on_places_screen, places, refresh_menu_soon, save_places, App};
use serde::Serialize;
use std::collections::BTreeMap;
use std::fs;
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::{AppHandle, Manager};

/// What a stopped move ends with.
const STOPPED: &str = "stopped";
/// An import of many pictures answers only when it is done.
const LONGEST_ANSWER: Duration = Duration::from_secs(60 * 60);
/// No list in an export is longer; one that says so is damaged.
const MOST_READ: u64 = 1 << 30;

type Counts = BTreeMap<String, u64>;

#[derive(Default)]
pub struct Moving {
    now: Mutex<Option<MoveView>>,
    stop: Arc<AtomicBool>,
    /// The place that is being read, which can't be opened or removed meanwhile.
    reading: Mutex<Option<String>>,
}

/// Holds a place while it is read.
struct Reading<'a>(&'a AppHandle);

impl<'a> Reading<'a> {
    fn begin(app: &'a AppHandle, id: &str) -> Result<Reading<'a>, String> {
        let state = app.state::<App>();
        let mut reading = state.moving.reading.lock().unwrap();
        if reading.is_some() {
            return Err("Notes are being read for a move already.".into());
        }
        *reading = Some(id.to_string());
        Ok(Reading(app))
    }
}

impl Drop for Reading<'_> {
    fn drop(&mut self) {
        *self.0.state::<App>().moving.reading.lock().unwrap() = None;
    }
}

/// Refuses while a place's notes are read for a move.
pub fn not_from(app: &AppHandle, id: &str) -> Result<(), String> {
    match app.state::<App>().moving.reading.lock().unwrap().as_deref() {
        Some(reading) if reading == id => Err("Its notes are being read to move them. Wait until that is done, or stop it.".into()),
        _ => Ok(()),
    }
}

/// How a move goes, for the Places screen.
#[derive(Clone, Default, Serialize)]
pub struct MoveView {
    /// The place it is from, and the server.
    from: String,
    to: String,
    to_title: String,
    /// What is being done, and how far that is, from 0 to 1, when it can be told.
    step: String,
    part: Option<f64>,
    running: bool,
    /// Why it ended, if not well.
    problem: Option<String>,
    /// What went, notebook by notebook.
    done: Vec<Moved>,
    /// What the place here is called now that all went.
    aside: Option<String>,
}

/// A notebook that went: what was here, and how much of that is there now.
#[derive(Clone, Serialize)]
struct Moved {
    name: String,
    here: Counts,
    there: Counts,
    /// What the server said can't come along.
    notices: Vec<String>,
}

#[derive(Clone, Serialize)]
pub struct Notebook {
    id: String,
    name: String,
    /// Whether it is one's own, which goes into one's own there.
    own: bool,
    counts: Counts,
    bytes: u64,
}

/// A Preston this app may ask things of, as the person who is signed in there.
struct Session {
    origin: String,
    cookie: String,
    agent: ureq::Agent,
}

impl Session {
    fn new(origin: &str, cookie: String) -> Session {
        let agent = ureq::AgentBuilder::new().redirects(0).timeout_connect(Duration::from_secs(10)).timeout_read(LONGEST_ANSWER).timeout_write(Duration::from_secs(120)).build();
        Session { origin: origin.to_string(), cookie, agent }
    }

    fn request(&self, method: &str, path: &str) -> ureq::Request {
        self.agent.request(method, &format!("{}/api/v1{path}", self.origin)).set("Cookie", &self.cookie).set("Origin", &self.origin)
    }

    fn get(&self, path: &str) -> Result<ureq::Response, String> {
        self.request("GET", path).call().map_err(said)
    }

    fn post(&self, path: &str, body: serde_json::Value) -> Result<serde_json::Value, ureq::Error> {
        self.request("POST", path).send_json(body).and_then(|r| r.into_json().map_err(ureq::Error::from))
    }

    fn notebooks(&self) -> Result<Vec<(String, String, bool)>, String> {
        let list: serde_json::Value = self.get("/notebooks")?.into_json().map_err(|_| UNREACHED.to_string())?;
        let one = |n: &serde_json::Value| Some((plain_id(n["id"].as_str()?)?, n["name"].as_str()?.to_string(), n["isPersonal"] == true));
        Ok(list.as_array().into_iter().flatten().filter_map(one).collect())
    }
}

const UNREACHED: &str = "The server couldn't be reached.";

/// A refusal in words: the server's own, if it gave some.
fn said(e: ureq::Error) -> String {
    match e {
        ureq::Error::Status(401, _) => "You are not signed in there. Open the server, sign in, and come back here.".into(),
        ureq::Error::Status(404, _) => "The Preston on that server is older than this app and can't take the notes yet.".into(),
        ureq::Error::Status(413, r) if !r.content_type().contains("json") => "The server, or something in front of it, takes no files as large as this notebook.".into(),
        ureq::Error::Status(code, r) => r
            .into_json::<serde_json::Value>()
            .ok()
            .and_then(|b| b["message"].as_str().map(str::to_string))
            .unwrap_or_else(|| format!("The server answered with an error ({code}).")),
        ureq::Error::Transport(_) => UNREACHED.into(),
    }
}

/// An ID that can go in an address as it is.
fn plain_id(id: &str) -> Option<String> {
    (!id.is_empty() && id.len() <= 64 && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')).then(|| id.to_string())
}

/// Asks the place on this computer, which it starts if need be. `mine` then says that the
/// window has not used its key, so that it is stopped again after.
fn session_here(app: &AppHandle, id: &str) -> Result<(Session, bool), String> {
    let (origin, key) = ensure_local(app, id)?;
    let Some(key) = key else {
        let cookie = cookies_for(app, &origin).ok_or("Open that place once, and come back here.")?;
        return Ok((Session::new(&origin, cookie), false));
    };
    let agent = ureq::AgentBuilder::new().redirects(0).timeout(Duration::from_secs(30)).build();
    let answer = agent.get(&format!("{origin}/api/v1/auth/local?key={key}")).call();
    let cookie: Vec<String> =
        answer.map(|r| r.all("set-cookie").iter().filter_map(|c| c.split(';').next()).map(str::to_string).collect()).unwrap_or_default();
    if cookie.is_empty() {
        stop_here(app, id);
        return Err("The place on this computer didn't let the app in.".into());
    }
    Ok((Session::new(&origin, cookie.join("; ")), true))
}

/// Stops the place, for the window to get a key of its own when it is opened.
fn stop_here(app: &AppHandle, id: &str) {
    let server = app.state::<App>().local.lock().unwrap().remove(id);
    drop(server);
}

/// What an export holds, as preston.json in it says, by the names sync has for things.
fn counts_of(zip: impl Read + Seek) -> Result<Counts, String> {
    let bad = |_| "The place on this computer gave an export that can't be read.".to_string();
    let mut zip = zip::ZipArchive::new(zip).map_err(|_| bad(()))?;
    let head: serde_json::Value = serde_json::from_reader(zip.by_name("preston.json").map_err(|_| bad(()))?.take(MOST_READ)).map_err(|_| bad(()))?;
    let mut counts = Counts::new();
    for (name, rows) in head["rows"].as_object().into_iter().flatten() {
        let n = rows.as_array().map_or(0, Vec::len) as u64;
        if n > 0 {
            counts.insert(name.clone(), n);
        }
    }
    let past: Vec<String> = head["rows"]["note"].as_array().into_iter().flatten().filter_map(|n| n["history"].as_str().map(str::to_string)).collect();
    let mut versions = 0;
    for name in past {
        let list: Vec<serde::de::IgnoredAny> = serde_json::from_reader(zip.by_name(&name).map_err(|_| bad(()))?.take(MOST_READ)).map_err(|_| bad(()))?;
        versions += list.len() as u64;
    }
    if versions > 0 {
        counts.insert("note_version".into(), versions);
    }
    Ok(counts)
}

/// Where exports wait on their way: in the app's own folder, and gone after.
fn folder(home: &Path) -> PathBuf {
    home.join("moving")
}

/// Has the place on this computer export a notebook, with its history.
fn export(here: &Session, home: &Path, id: &str, stop: &AtomicBool) -> Result<fs::File, String> {
    let dir = folder(home);
    places::prepare_home(&dir).map_err(|e| format!("Could not make {}: {e}", dir.display()))?;
    let path = dir.join("export.zip");
    let _ = fs::remove_file(&path);
    let mut file = fs::File::options().read(true).write(true).create_new(true).open(&path).map_err(|e| format!("Could not write {}: {e}", path.display()))?;
    let answer = here.get(&format!("/notebooks/{id}/export?history=true"))?;
    let mut from = Watched { of: answer.into_reader(), at: 0, stop, tell: &mut |_| {} };
    std::io::copy(&mut from, &mut file).map_err(|e| if stop.load(Ordering::SeqCst) { STOPPED.into() } else { format!("The export was cut short: {e}") })?;
    file.seek(SeekFrom::Start(0)).map_err(|e| e.to_string())?;
    Ok(file)
}

/// Reads on until it is told to stop, and says how far it is.
struct Watched<'a, R> {
    of: R,
    at: u64,
    stop: &'a AtomicBool,
    tell: &'a mut dyn FnMut(u64),
}

impl<R: Read> Read for Watched<'_, R> {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        if self.stop.load(Ordering::SeqCst) {
            return Err(std::io::Error::other(STOPPED));
        }
        let n = self.of.read(buf)?;
        self.at += n as u64;
        (self.tell)(self.at);
        Ok(n)
    }
}

/// Sends an export to a notebook on the server. Gives the import's ID.
fn send(there: &Session, notebook: &str, mut file: fs::File, stop: &AtomicBool, tell: &mut dyn FnMut(f64)) -> Result<String, String> {
    let size = file.metadata().map_err(|e| e.to_string())?.len();
    file.seek(SeekFrom::Start(0)).map_err(|e| e.to_string())?;
    let edge = format!("preston-{}", crate::signin::random_token(18));
    let head = format!("--{edge}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"move.zip\"\r\nContent-Type: application/zip\r\n\r\n");
    let tail = format!("\r\n--{edge}--\r\n");
    let length = head.len() as u64 + size + tail.len() as u64;
    let body = head.as_bytes().chain(file.take(size)).chain(tail.as_bytes());
    let mut body = Watched { of: body, at: 0, stop, tell: &mut |at| tell(at as f64 / length as f64) };
    let answer = there
        .request("POST", &format!("/notebooks/{notebook}/imports"))
        .set("Content-Type", &format!("multipart/form-data; boundary={edge}"))
        .set("Content-Length", &length.to_string())
        .send(&mut body);
    let answer: serde_json::Value = match answer {
        Err(_) if stop.load(Ordering::SeqCst) => return Err(STOPPED.into()),
        answer => answer.map_err(said)?.into_json().map_err(|_| UNREACHED.to_string())?,
    };
    answer["id"].as_str().and_then(plain_id).ok_or_else(|| "The server took the notebook and gave no answer that makes sense.".into())
}

/// Has the server make the import. The same one can be asked for again, and is made once: an
/// answer that didn't arrive is asked for again.
fn make(there: &Session, notebook: &str, import: &str) -> Result<(Counts, Vec<String>), String> {
    let into = serde_json::json!({ "update": true, "mine": true });
    let at = format!("/notebooks/{notebook}/imports/{import}");
    let look = there.post(&format!("{at}/look"), into.clone()).map_err(said)?;
    let notices = look["notices"].as_array().into_iter().flatten().filter_map(|n| n.as_str().map(str::to_string)).collect();
    let mut tries = 0;
    let made = loop {
        match there.post(&at, into.clone()) {
            Err(ureq::Error::Transport(_)) if tries < 5 => {
                tries += 1;
                std::thread::sleep(Duration::from_secs(3 * tries));
            }
            made => break made.map_err(said)?,
        }
    };
    let there = made["here"].as_object().ok_or("The Preston on that server is older than this app and can't say what arrived.")?;
    Ok((there.iter().filter_map(|(k, v)| Some((k.clone(), v.as_u64()?))).collect(), notices))
}

/// The notebook on the server that one from here goes into: one's own into one's own.
fn notebook_there(there: &Session, id: &str, name: &str, own: bool) -> Result<String, String> {
    if own {
        let mine = there.notebooks()?.into_iter().find(|(_, _, own)| *own);
        return mine.map(|(id, _, _)| id).ok_or_else(|| "You have no notebook of your own on that server.".into());
    }
    let made = there.post("/notebooks", serde_json::json!({ "name": name, "movedFrom": id })).map_err(said)?;
    made["id"].as_str().and_then(plain_id).ok_or_else(|| "The server made no notebook.".into())
}

/// What a place is called once its notes have gone to a server.
fn aside(title: &str, all: bool) -> String {
    let bare = title.strip_suffix(" (moved)").or_else(|| title.strip_suffix(" (partly moved)")).unwrap_or(title);
    let end = if all { " (moved)" } else { " (partly moved)" };
    // tidy_name keeps 60 letters.
    format!("{}{end}", bare.chars().take(60 - end.len()).collect::<String>().trim_end())
}

fn tell(app: &AppHandle, change: impl FnOnce(&mut MoveView)) {
    if let Some(view) = app.state::<App>().moving.now.lock().unwrap().as_mut() {
        change(view);
    }
}

/// Refuses what a page may not ask, and gives the place.
fn local_place(app: &AppHandle, id: &str) -> Result<places::Place, String> {
    on_places_screen(&app.state::<App>().current)?;
    let list = app.state::<App>().places.lock().unwrap().list.clone();
    list.into_iter().find(|p| p.id == id && p.is_local()).ok_or_else(|| "The app doesn't know that place.".into())
}

/// Looks at what a place on this computer has, notebook by notebook.
#[tauri::command]
pub async fn move_look(handle: AppHandle, id: String) -> Result<Vec<Notebook>, String> {
    local_place(&handle, &id)?;
    if handle.state::<App>().moving.now.lock().unwrap().as_ref().is_some_and(|m| m.running) {
        return Err("Notes are moving already.".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let _reading = Reading::begin(&handle, &id)?;
        let home = handle.state::<App>().home.clone();
        let (here, started) = session_here(&handle, &id)?;
        let look = || {
            let mut out = vec![];
            for (id, name, own) in here.notebooks()? {
                let file = export(&here, &home, &id, &AtomicBool::new(false))?;
                let bytes = file.metadata().map_err(|e| e.to_string())?.len();
                out.push(Notebook { id, name, own, counts: counts_of(file)?, bytes });
            }
            Ok(out)
        };
        let out = look();
        let _ = fs::remove_dir_all(folder(&home));
        if started {
            stop_here(&handle, &id);
        }
        out
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Begins to move the notebooks named to a server the app is signed in to. How it goes,
/// move_status says.
#[tauri::command]
pub async fn move_start(handle: AppHandle, id: String, to: String, notebooks: Vec<String>) -> Result<(), String> {
    let place = local_place(&handle, &id)?;
    let server = {
        let state = handle.state::<App>();
        let list = state.places.lock().unwrap().list.clone();
        list.into_iter().find(|p| p.id == to && !p.is_local()).ok_or("The app doesn't know that server.")?
    };
    if notebooks.is_empty() {
        return Err("Choose at least one notebook.".into());
    }
    {
        let state = handle.state::<App>();
        let mut now = state.moving.now.lock().unwrap();
        if now.as_ref().is_some_and(|m| m.running) {
            return Err("Notes are moving already.".into());
        }
        state.moving.stop.store(false, Ordering::SeqCst);
        *now = Some(MoveView { from: id.clone(), to: server.id.clone(), to_title: server.title(), step: "Getting ready".into(), running: true, ..Default::default() });
    }
    std::thread::spawn(move || {
        let ended = run(&handle, &place, &server.id, &notebooks);
        if let Ok(name) = &ended {
            {
                let state = handle.state::<App>();
                let mut places = state.places.lock().unwrap();
                if let Some(p) = places.list.iter_mut().find(|p| p.id == place.id) {
                    p.name = Some(name.clone());
                }
                // From now on the app works there.
                places.last = Some(server.id.clone());
            }
            save_places(&handle);
            refresh_menu_soon(&handle);
        }
        tell(&handle, |m| {
            m.running = false;
            m.part = None;
            match ended {
                Ok(name) => m.aside = Some(name),
                Err(e) => m.problem = Some(e),
            }
        });
    });
    Ok(())
}

/// Moves the notebooks, one after another. Gives what the place here is called from now on.
fn run(app: &AppHandle, place: &places::Place, to: &str, notebooks: &[String]) -> Result<String, String> {
    let _reading = Reading::begin(app, &place.id)?;
    let home = app.state::<App>().home.clone();
    let stop = app.state::<App>().moving.stop.clone();
    let there = Session::new(to, cookies_for(app, to).ok_or("You are not signed in there. Open the server, sign in, and come back here.")?);
    // Before anything is made: it says at once if one is not signed in.
    there.notebooks()?;
    let (here, started) = session_here(app, &place.id)?;
    let go = || {
        let all = here.notebooks()?;
        let mut left = all.len();
        for (id, name, own) in all.iter().filter(|(id, _, _)| notebooks.contains(id)) {
            let step = |what: String, part: Option<f64>| {
                tell(app, |m| (m.step, m.part) = (what, part));
                if stop.load(Ordering::SeqCst) { Err(STOPPED.to_string()) } else { Ok(()) }
            };
            step(format!("Collecting {name}"), None)?;
            let file = export(&here, &home, id, &stop)?;
            let counts = counts_of(&file)?;
            step(format!("Sending {name}"), Some(0.0))?;
            let into = notebook_there(&there, id, name, *own)?;
            let import = send(&there, &into, file, &stop, &mut |part| tell(app, |m| m.part = Some(part)))?;
            // From here the server makes it whole, or not at all.
            step(format!("The server is putting {name} in place"), None)?;
            let (arrived, notices) = make(&there, &into, &import)?;
            tell(app, |m| m.done.push(Moved { name: name.clone(), here: counts, there: arrived, notices }));
            left -= 1;
        }
        Ok(aside(&place.title(), left == 0))
    };
    let ended = go();
    let _ = fs::remove_dir_all(folder(&home));
    if started {
        stop_here(app, &place.id);
    }
    ended
}

/// How the move goes, if there is one.
#[tauri::command]
pub fn move_status(handle: AppHandle) -> Result<Option<MoveView>, String> {
    on_places_screen(&handle.state::<App>().current)?;
    Ok(handle.state::<App>().moving.now.lock().unwrap().clone())
}

/// Stops a move that goes on, or lets go of one that has ended.
#[tauri::command]
pub fn move_end(handle: AppHandle) -> Result<(), String> {
    on_places_screen(&handle.state::<App>().current)?;
    let state = handle.state::<App>();
    let mut now = state.moving.now.lock().unwrap();
    if now.as_ref().is_some_and(|m| m.running) {
        state.moving.stop.store(true, Ordering::SeqCst);
    } else {
        *now = None;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Cursor, Write};

    #[test]
    fn an_exports_rows_and_versions_are_counted() {
        let mut zip = zip::ZipWriter::new(Cursor::new(vec![]));
        for (name, text) in [
            ("preston.json", r#"{"rows":{"note":[{"id":"a","history":"preston/history/a.json"},{"id":"b"}],"file":[],"subnotebook":[{"id":"c"}]}}"#),
            ("preston/history/a.json", r#"[{"at":"x"},{"at":"y"},{"at":"z"}]"#),
        ] {
            zip.start_file(name, zip::write::SimpleFileOptions::default()).unwrap();
            zip.write_all(text.as_bytes()).unwrap();
        }
        let counts = counts_of(zip.finish().unwrap()).unwrap();
        let want: Counts = [("note", 2), ("subnotebook", 1), ("note_version", 3)].map(|(k, v)| (k.to_string(), v)).into();
        assert_eq!(counts, want);
        assert!(counts_of(Cursor::new(b"no zip".to_vec())).is_err());
    }

    #[test]
    fn a_place_set_aside_says_so_once() {
        assert_eq!(aside("On this computer", true), "On this computer (moved)");
        assert_eq!(aside("Home (partly moved)", true), "Home (moved)");
        assert_eq!(aside("Home (moved)", false), "Home (partly moved)");
        let long = aside(&"é".repeat(60), true);
        assert_eq!(places::tidy_name(&long).as_deref(), Some(long.as_str()));
    }

    #[test]
    fn reading_stops_when_told() {
        let stop = AtomicBool::new(false);
        let mut seen = 0;
        let mut out = vec![0; 3];
        let mut tell = |at| seen = at;
        let mut from = Watched { of: &b"abcdef"[..], at: 0, stop: &stop, tell: &mut tell };
        assert_eq!(from.read(&mut out).unwrap(), 3);
        stop.store(true, Ordering::SeqCst);
        assert!(from.read(&mut out).is_err());
        assert_eq!(seen, 3);
    }

    #[test]
    fn only_a_plain_id_goes_in_an_address() {
        assert!(plain_id("0191-abC").is_some());
        for bad in ["", "a/b", "a?b", "..", &"a".repeat(65)] {
            assert!(plain_id(bad).is_none(), "{bad}");
        }
    }
}
