//! A copy of a place's notes that can be read without Preston: Markdown files and what is
//! in the notes, in Documents/Preston. The place's own export (GET /notebooks/{id}/export)
//! makes the files. This keeps a folder like it, writes only what changed, and never reads
//! anything back. A file that somebody changed there is put aside and not written over.

use crate::{confirm, cookies_for, now_seconds, origin_of, places, save_places, App};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs;
use std::io::{Read, Seek, Write};
use std::path::{Component, Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant, UNIX_EPOCH};
use tauri::{AppHandle, Manager, Webview};
use tauri_plugin_opener::OpenerExt;

/// How often a place is copied again: one on this computer, and a server, which has to send
/// all of it each time.
const EVERY_HERE: Duration = Duration::from_secs(5 * 60);
const EVERY_SERVER: Duration = Duration::from_secs(30 * 60);
/// A copy that took long waits this many times as long for the next.
const REST: u32 = 20;
/// No file of a note is larger; a zip that says so is no export.
const MOST_IN_A_FILE: u64 = 8 << 30;

/// How the copies go, by place, since the app started.
#[derive(Default)]
pub struct Copies {
    of: Mutex<HashMap<String, Going>>,
    worker: OnceLock<std::thread::Thread>,
}

#[derive(Clone, Default)]
struct Going {
    next: Option<Instant>,
    running: bool,
    problem: Option<String>,
}

/// What was written of a place before: by notebook, its folder and files. In the app's own
/// folder, beside places.json.
#[derive(Default, Serialize, Deserialize)]
struct Written {
    #[serde(default)]
    at: Option<u64>,
    #[serde(default)]
    notebooks: BTreeMap<String, Notebook>,
}

#[derive(Default, Serialize, Deserialize)]
struct Notebook {
    folder: String,
    files: BTreeMap<String, Kept>,
}

/// A file as it was written, to tell whether anyone has changed it since.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
struct Kept {
    crc: u32,
    size: u64,
    changed: u64,
}

fn base() -> Option<PathBuf> {
    dirs::document_dir().or_else(|| dirs::home_dir().map(|h| h.join("Documents"))).map(|d| d.join("Preston"))
}

fn list_of(home: &Path, id: &str) -> PathBuf {
    let name: String = id.chars().map(|c| if c.is_ascii_alphanumeric() { c } else { '-' }).collect();
    home.join("copies").join(format!("{name}.json"))
}

fn read_list(home: &Path, id: &str) -> Written {
    fs::read(list_of(home, id)).ok().and_then(|raw| serde_json::from_slice(&raw).ok()).unwrap_or_default()
}

fn save_list(home: &Path, id: &str, written: &Written) -> std::io::Result<()> {
    let to = list_of(home, id);
    fs::create_dir_all(home.join("copies"))?;
    let part = to.with_extension("part");
    fs::write(&part, serde_json::to_vec(written)?)?;
    fs::rename(part, to)
}

/// Whether every system can have a file or folder of this name, and it names nothing else.
fn is_plain(name: &str) -> bool {
    let stem = name.split('.').next().unwrap_or_default().to_ascii_uppercase();
    let is_device = matches!(stem.as_str(), "CON" | "PRN" | "AUX" | "NUL") || (stem.len() == 4 && (stem.starts_with("COM") || stem.starts_with("LPT")) && stem.ends_with(|c: char| c.is_ascii_digit()));
    !name.is_empty() && name.len() <= 255 && !name.ends_with(['.', ' ']) && !is_device && !name.chars().any(|c| c.is_control() || "<>:\"/\\|?*".contains(c))
}

/// Any words as such a name.
fn as_name(words: &str) -> String {
    let name: String = words.chars().map(|c| if c.is_control() || "<>:\"/\\|?*".contains(c) { ' ' } else { c }).take(80).collect();
    let name = name.split_whitespace().collect::<Vec<_>>().join(" ").trim_matches(['.', ' ']).to_string();
    if is_plain(&name) { name } else { format!("Notes {name}").trim().to_string() }
}

/// A name that is not among those taken, whatever their capitals, and takes it.
fn free_name(name: &str, taken: &mut HashSet<String>) -> String {
    let mut to = name.to_string();
    let mut n = 1;
    while !taken.insert(to.to_lowercase()) {
        n += 1;
        to = format!("{name} ({n})");
    }
    to
}

/// Makes the folders down to `inside`, none of which may be a link to somewhere else.
fn folders(root: &Path, inside: &Path) -> std::io::Result<PathBuf> {
    let mut at = root.to_path_buf();
    let mut steps = vec![at.clone()];
    for part in inside.components() {
        at.push(part);
        steps.push(at.clone());
    }
    for step in steps {
        match fs::symlink_metadata(&step) {
            Ok(found) if found.is_dir() => {}
            Ok(_) => return Err(std::io::Error::other(format!("{} is not a folder", step.display()))),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => fs::create_dir(&step)?,
            Err(e) => return Err(e),
        }
    }
    Ok(at)
}

fn kept_of(path: &Path, crc: u32) -> std::io::Result<Kept> {
    let found = fs::symlink_metadata(path)?;
    let changed = found.modified()?.duration_since(UNIX_EPOCH).map(|d| d.as_nanos() as u64).unwrap_or(0);
    Ok(Kept { crc, size: found.len(), changed })
}

fn crc_of(path: &Path) -> std::io::Result<u32> {
    let mut file = fs::File::open(path)?;
    let mut hash = crc32fast::Hasher::new();
    let mut part = vec![0; 64 << 10];
    loop {
        match file.read(&mut part)? {
            0 => return Ok(hash.finalize()),
            n => hash.update(&part[..n]),
        }
    }
}

/// Whether a file is still as Preston wrote it.
fn untouched(path: &Path, was: Option<&Kept>) -> std::io::Result<bool> {
    let Some(was) = was else { return Ok(false) };
    let now = kept_of(path, was.crc)?;
    Ok(now == *was || (now.size == was.size && fs::symlink_metadata(path)?.is_file() && crc_of(path)? == was.crc))
}

/// Makes a notebook's folder like its export. Gives how many files it could not have.
fn mirror(dir: &Path, zip: impl Read + Seek, files: &mut BTreeMap<String, Kept>) -> Result<usize, String> {
    let mut zip = zip::ZipArchive::new(zip).map_err(|_| "What the server sent is not an export.".to_string())?;
    let said = |path: &Path, e: std::io::Error| format!("Could not write {}: {e}", path.display());
    let mut there = HashSet::new();
    let mut left_out = 0;
    for i in 0..zip.len() {
        let mut entry = zip.by_index(i).map_err(|e| format!("What the server sent can't be read: {e}"))?;
        let Ok(name) = entry.name().map(|name| name.to_string()) else {
            left_out += 1;
            continue;
        };
        // What only Preston reads, to import it again.
        if entry.is_dir() || name == "preston.json" || name.starts_with("preston/") {
            continue;
        }
        let parts: Vec<&str> = name.split('/').collect();
        if !parts.iter().all(|p| is_plain(p)) || entry.size() > MOST_IN_A_FILE {
            left_out += 1;
            continue;
        }
        let inside: PathBuf = parts[..parts.len() - 1].iter().collect();
        let last = parts[parts.len() - 1];
        let folder = folders(dir, &inside).map_err(|e| said(&dir.join(&inside), e))?;
        let to = folder.join(last);
        there.insert(name.clone());
        if fs::symlink_metadata(&to).is_ok() {
            let as_written = untouched(&to, files.get(&name)).map_err(|e| said(&to, e))?;
            if as_written && files[&name].crc == entry.crc32() && files[&name].size == entry.size() {
                continue;
            }
            // The same already, as after a copy that was cut short.
            let is_file = fs::symlink_metadata(&to).is_ok_and(|f| f.is_file() && f.len() == entry.size());
            if is_file && crc_of(&to).map_err(|e| said(&to, e))? == entry.crc32() {
                files.insert(name, kept_of(&to, entry.crc32()).map_err(|e| said(&to, e))?);
                continue;
            }
            if !as_written {
                put_aside(&to).map_err(|e| said(&to, e))?;
            }
        }
        let part = folder.join(".preston-part");
        let _ = fs::remove_file(&part);
        let wrote = fs::File::create_new(&part).and_then(|mut file| {
            let size = entry.size();
            std::io::copy(&mut entry.by_ref().take(size), &mut file)?;
            file.flush()
        });
        wrote.and_then(|()| fs::rename(&part, &to)).map_err(|e| {
            let _ = fs::remove_file(&part);
            said(&to, e)
        })?;
        files.insert(name, kept_of(&to, entry.crc32()).map_err(|e| said(&to, e))?);
    }
    // What is no longer in the notebook goes, unless somebody changed it.
    let gone: Vec<String> = files.keys().filter(|name| !there.contains(*name)).cloned().collect();
    for name in gone {
        let path = dir.join(&name);
        let was = files.remove(&name);
        if untouched(&path, was.as_ref()).unwrap_or(false) {
            fs::remove_file(&path).map_err(|e| said(&path, e))?;
            // Its folders too, once nothing is in them: this fails while something is.
            let mut up = path.parent();
            while let Some(folder) = up.filter(|f| *f != dir && fs::remove_dir(f).is_ok()) {
                up = folder.parent();
            }
        }
    }
    Ok(left_out)
}

/// Gives a file that somebody changed another name, beside the one that is to be written.
fn put_aside(path: &Path) -> std::io::Result<()> {
    let stem = path.file_stem().unwrap_or_default().to_string_lossy();
    let end = path.extension().map(|e| format!(".{}", e.to_string_lossy())).unwrap_or_default();
    let name = format!("{stem} (changed outside Preston){end}");
    fs::rename(path, crate::unused_path(path.parent().unwrap_or(Path::new("")), Path::new(&name)))
}

/// Copies a place now. An error says why not, for the person.
fn copy(app: &AppHandle, place: &places::Place, folder: &str) -> Result<(), String> {
    let home = app.state::<App>().home.clone();
    let origin = origin_of(place).ok_or("It has not been opened yet.")?;
    let root = base().ok_or("This computer has no folder for documents.")?.join(folder);
    let mut written = read_list(&home, &place.id);
    if !root.exists() && !written.notebooks.is_empty() {
        return Err("Its folder is gone. To have it again, turn the copy off and on.".into());
    }
    let cookie = cookies_for(app, &origin).ok_or("You are not signed in there.")?;
    let agent = ureq::AgentBuilder::new().redirects(0).timeout_connect(Duration::from_secs(10)).timeout_read(Duration::from_secs(120)).build();
    let get = |path: &str| {
        agent.get(&format!("{origin}/api/v1{path}")).set("Cookie", &cookie).call().map_err(|e| match e {
            ureq::Error::Status(401, _) => "You are not signed in there.".to_string(),
            ureq::Error::Status(404, _) => "The Preston on that server is older than this app and can't do this yet.".to_string(),
            ureq::Error::Status(code, _) => format!("The server answered with an error ({code})."),
            ureq::Error::Transport(_) => "It couldn't be reached.".to_string(),
        })
    };
    let list: serde_json::Value = get("/notebooks")?.into_json().map_err(|_| "It couldn't be reached.".to_string())?;
    let documents = root.parent().and_then(Path::parent).unwrap_or(Path::new(""));
    fs::create_dir_all(documents).map_err(|e| format!("Could not make {}: {e}", documents.display()))?;
    folders(documents, &Path::new("Preston").join(folder)).map_err(|e| format!("Could not make {}: {e}", root.display()))?;
    let mut left_out = 0;
    // A notebook that is no longer there for this person keeps its files, and its folder.
    let listed: Vec<(String, String)> = list
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|n| Some((n["id"].as_str()?.to_string(), as_name(n["name"].as_str()?))))
        .collect();
    let mut taken: HashSet<String> =
        written.notebooks.iter().filter(|(id, _)| !listed.iter().any(|(l, _)| l == *id)).map(|(_, n)| n.folder.to_lowercase()).collect();
    for (id, name) in listed {
        if !id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-') {
            continue;
        }
        let name = free_name(&name, &mut taken);
        let notebook = written.notebooks.entry(id.clone()).or_default();
        if notebook.folder != name {
            let (from, to) = (root.join(&notebook.folder), root.join(&name));
            if notebook.folder.is_empty() || to.exists() || fs::rename(from, to).is_err() {
                notebook.files.clear();
            }
            notebook.folder = name.clone();
        }
        let zip = home.join("copies").join("export.zip");
        let done = get(&format!("/notebooks/{id}/export")).and_then(|answer| {
            fs::create_dir_all(home.join("copies")).map_err(|e| e.to_string())?;
            let mut file = fs::File::create(&zip).map_err(|e| format!("Could not write {}: {e}", zip.display()))?;
            std::io::copy(&mut answer.into_reader(), &mut file).map_err(|_| "The copy was cut short.".to_string())?;
            let dir = folders(&root, Path::new(&name)).map_err(|e| format!("Could not make {name}: {e}"))?;
            mirror(&dir, fs::File::open(&zip).map_err(|e| e.to_string())?, &mut notebook.files)
        });
        let _ = fs::remove_file(&zip);
        let kept = save_list(&home, &place.id, &written).map_err(|e| format!("Could not note what was written: {e}"));
        left_out += done?;
        kept?;
    }
    written.at = Some(now_seconds());
    save_list(&home, &place.id, &written).map_err(|e| format!("Could not note what was written: {e}"))?;
    match left_out {
        0 => Ok(()),
        n => Err(format!("{n} files are not in it, since this computer can't have files of their names.")),
    }
}

/// Copies what is due, for as long as the app runs.
pub fn start(app: &AppHandle) {
    let app = app.clone();
    std::thread::spawn(move || {
        let _ = app.state::<App>().copies.worker.set(std::thread::current());
        loop {
            std::thread::park_timeout(Duration::from_secs(20));
            let state = app.state::<App>();
            let list = state.places.lock().unwrap().list.clone();
            for place in list {
                let Some(folder) = place.copy_to.clone().filter(|f| is_plain(f)) else { continue };
                let runs = !place.is_local() || state.local.lock().unwrap().contains_key(&place.id);
                {
                    let mut of = state.copies.of.lock().unwrap();
                    let going = of.entry(place.id.clone()).or_default();
                    if !runs || state.closing.load(std::sync::atomic::Ordering::SeqCst) || going.next.is_some_and(|t| t > Instant::now()) {
                        continue;
                    }
                    going.running = true;
                    // Asked for again meanwhile, it is due again.
                    going.next = Some(Instant::now() + Duration::from_secs(3600));
                }
                let began = Instant::now();
                let problem = copy(&app, &place, &folder).err();
                if let Some(e) = &problem {
                    eprintln!("the copy of {} in {folder}: {e}", place.id);
                }
                let every = if place.is_local() || problem.is_some() { EVERY_HERE } else { EVERY_SERVER };
                let next = Instant::now() + every.max(began.elapsed() * REST);
                state.copies.of.lock().unwrap().insert(place.id.clone(), Going { next: Some(next), running: false, problem });
            }
        }
    });
}

#[derive(Serialize)]
pub struct CopyView {
    on: bool,
    /// The folder it is in, or would be.
    folder: String,
    running: bool,
    /// When it was last brought up to date, in seconds since 1970.
    at: Option<u64>,
    problem: Option<String>,
}

fn copy_now(app: &AppHandle, id: &str) {
    let state = app.state::<App>();
    state.copies.of.lock().unwrap().insert(id.to_string(), Going { running: true, ..Default::default() });
    if let Some(worker) = state.copies.worker.get() {
        worker.unpark();
    }
}

/// The copy of the place whose page asks: how it goes, once it is turned "on" or "off",
/// copied "now", or its folder shown ("show"). Where it goes the app says, and no page. For
/// a server the person is asked first, in a dialog that no page can answer.
#[tauri::command]
pub async fn desktop_copy(webview: Webview, handle: AppHandle, what: Option<String>) -> Result<CopyView, String> {
    let page = webview.url().map_err(|e| e.to_string())?;
    let find = || {
        let places = handle.state::<App>().places.lock().unwrap().list.clone();
        places.into_iter().find(|p| origin_of(p).is_some_and(|o| places::same_origin(&page, &o)))
    };
    let place = find().ok_or("The app doesn't know that place.")?;
    let base = base().ok_or("This computer has no folder for documents.")?;
    let home = handle.state::<App>().home.clone();
    let new_folder = || {
        let mut taken: HashSet<String> = fs::read_dir(&base).into_iter().flatten().flatten().map(|f| f.file_name().to_string_lossy().to_lowercase()).collect();
        taken.extend(handle.state::<App>().places.lock().unwrap().list.iter().filter_map(|p| p.copy_to.as_ref().map(|f| f.to_lowercase())));
        free_name(&as_name(&place.title()), &mut taken)
    };
    let set = |to: Option<String>| {
        if let Some(p) = handle.state::<App>().places.lock().unwrap().list.iter_mut().find(|p| p.id == place.id) {
            p.copy_to = to;
        }
        save_places(&handle);
    };
    match what.as_deref() {
        Some("on") if place.copy_to.is_none() => {
            let folder = new_folder();
            if !place.is_local() && !confirm::copy_notes(&handle, &place.title(), &base.join(&folder).display().to_string()).await {
                return Err("You said no, so nothing is copied.".into());
            }
            // A new folder, with nothing in it that was written before.
            let _ = fs::remove_file(list_of(&home, &place.id));
            set(Some(folder));
            copy_now(&handle, &place.id);
        }
        Some("off") => set(None),
        Some("now") if place.copy_to.is_some() => copy_now(&handle, &place.id),
        Some("show") => {
            let folder = base.join(place.copy_to.as_deref().ok_or("There is no copy.")?);
            handle.opener().open_path(folder.display().to_string(), None::<&str>).map_err(|e| e.to_string())?;
        }
        _ => {}
    }
    let folder = find().and_then(|p| p.copy_to);
    let going = handle.state::<App>().copies.of.lock().unwrap().get(&place.id).cloned().unwrap_or_default();
    let on = folder.is_some();
    Ok(CopyView {
        on,
        folder: base.join(folder.unwrap_or_else(new_folder)).display().to_string(),
        running: on && going.running,
        at: if on { read_list(&home, &place.id).at } else { None },
        problem: going.problem.filter(|_| on),
    })
}

/// Whether a name kept in places.json is one this made.
pub fn is_folder(name: &str) -> bool {
    is_plain(name) && Path::new(name).components().all(|c| matches!(c, Component::Normal(_)))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;

    fn zip_of(files: &[(&str, &str)]) -> Cursor<Vec<u8>> {
        let mut zip = zip::ZipWriter::new(Cursor::new(vec![]));
        for (name, text) in files {
            zip.start_file(*name, zip::write::SimpleFileOptions::default()).unwrap();
            zip.write_all(text.as_bytes()).unwrap();
        }
        zip.finish().unwrap()
    }

    fn all_in(dir: &Path) -> Vec<String> {
        let mut out = vec![];
        let mut todo = vec![dir.to_path_buf()];
        while let Some(at) = todo.pop() {
            for f in fs::read_dir(at).unwrap().flatten() {
                if f.path().is_dir() {
                    todo.push(f.path());
                }
                out.push(f.path().strip_prefix(dir).unwrap().to_string_lossy().replace('\\', "/"));
            }
        }
        out.sort();
        out
    }

    fn folder() -> PathBuf {
        let dir = std::env::temp_dir().join(format!("preston-copy-{}", crate::signin::random_token(6)));
        fs::create_dir(&dir).unwrap();
        dir
    }

    #[test]
    fn a_folder_becomes_like_the_export_and_keeps_what_people_changed() {
        let dir = folder();
        let mut files = BTreeMap::new();
        let first = [("Unfiled/One.md", "one"), ("Work/Two.md", "two"), ("Work/Two/Three.md", "three"), ("preston.json", "{}"), ("preston/text/x", "x")];
        assert_eq!(mirror(&dir, zip_of(&first), &mut files), Ok(0));
        assert_eq!(all_in(&dir), ["Unfiled", "Unfiled/One.md", "Work", "Work/Two", "Work/Two.md", "Work/Two/Three.md"]);

        // One is changed by hand and in Preston, one is gone from Preston, one is the person's own.
        fs::write(dir.join("Unfiled/One.md"), "one, by hand").unwrap();
        fs::write(dir.join("Unfiled/Mine.txt"), "mine").unwrap();
        assert_eq!(mirror(&dir, zip_of(&[("Unfiled/One.md", "one, again"), ("Work/Two.md", "two")]), &mut files), Ok(0));
        assert_eq!(all_in(&dir), ["Unfiled", "Unfiled/Mine.txt", "Unfiled/One (changed outside Preston).md", "Unfiled/One.md", "Work", "Work/Two.md"]);
        assert_eq!(fs::read_to_string(dir.join("Unfiled/One.md")).unwrap(), "one, again");
        assert_eq!(fs::read_to_string(dir.join("Unfiled/One (changed outside Preston).md")).unwrap(), "one, by hand");

        // Nothing new: nothing is written. Gone from Preston but changed by hand: it stays.
        let was = files.clone();
        assert_eq!(mirror(&dir, zip_of(&[("Unfiled/One.md", "one, again"), ("Work/Two.md", "two")]), &mut files), Ok(0));
        assert_eq!(files, was);
        fs::write(dir.join("Work/Two.md"), "two, by hand").unwrap();
        assert_eq!(mirror(&dir, zip_of(&[]), &mut files), Ok(0));
        assert_eq!(all_in(&dir), ["Unfiled", "Unfiled/Mine.txt", "Unfiled/One (changed outside Preston).md", "Work", "Work/Two.md"]);
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn nothing_is_written_outside_the_folder() {
        let dir = folder();
        let mut files = BTreeMap::new();
        let hostile = [("../out.md", "x"), ("/abs.md", "x"), ("a/../../b.md", "x"), ("c:\\d.md", "x"), ("CON.md", "x"), ("e/f:g.md", "x"), ("ok.md", "x")];
        assert_eq!(mirror(&dir, zip_of(&hostile), &mut files), Ok(6));
        assert_eq!(all_in(&dir), ["ok.md"]);
        #[cfg(unix)]
        {
            let elsewhere = folder();
            std::os::unix::fs::symlink(&elsewhere, dir.join("link")).unwrap();
            assert!(mirror(&dir, zip_of(&[("link/x.md", "x")]), &mut files).is_err());
            assert_eq!(all_in(&elsewhere), Vec::<String>::new());
            fs::remove_dir_all(elsewhere).unwrap();
        }
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn any_words_make_a_name() {
        assert_eq!(as_name("Work: 2026/27?"), "Work 2026 27");
        assert_eq!(as_name(".."), "Notes");
        assert_eq!(as_name("con"), "Notes con");
        let mut taken = HashSet::new();
        assert_eq!(free_name("Home", &mut taken), "Home");
        assert_eq!(free_name("home", &mut taken), "home (2)");
    }
}
