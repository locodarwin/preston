// Preston in a window of its own. A thin shell: a window showing
// a server's pages or those of a copy of Preston it runs on this computer, the Places screen
// and a menu to choose between them, signing in through the browser, and its own updates.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod confirm;
mod folder_copy;
mod local;
mod moving;
mod note_windows;
mod places;
mod quick;
mod signin;
mod tray;
mod updates;

#[cfg(not(any(target_os = "linux", windows)))]
compile_error!("the desktop app is for Windows and Linux only");

use places::{Place, Places, LOCAL};
use std::collections::{HashMap, VecDeque};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};
use tauri::menu::{CheckMenuItemBuilder, Menu, MenuBuilder, MenuItemBuilder, SubmenuBuilder};
use tauri::webview::{DownloadEvent, NewWindowResponse, PageLoadEvent};
use tauri::{AppHandle, Manager, RunEvent, State, Webview, WebviewUrl, WebviewWindowBuilder, WindowEvent};
use tauri_plugin_notification::NotificationExt;
use tauri_plugin_opener::OpenerExt;
use tauri_plugin_window_state::StateFlags;

/// This app's version: its release's number, which the release build gives
/// Tauri's config (Cargo.toml stays at 0.0.0), set as the app starts.
static VERSION: OnceLock<String> = OnceLock::new();

/// The version, or 0.0.0 for a build of no release (which never says a server is newer).
fn version() -> &'static str {
    VERSION.get().map(String::as_str).unwrap_or("0.0.0")
}

/// The app's name with its version, as the menu bar and the window's title show it.
fn named(version: &str) -> String {
    if version == "0.0.0" { "Preston".to_string() } else { format!("Preston {version}") }
}
const RELEASES: &str = "https://github.com/locodarwin/preston/releases";
/// How often a page can send the browser somewhere: a place can't be stopped from
/// trying, but it can't fill the screen with tabs.
const OUTSIDE_GAP: Duration = Duration::from_secs(2);
const OUTSIDE_A_MINUTE: usize = 5;
/// How many downloads a place can start in a minute: a page can start them with no click.
const DOWNLOADS_A_MINUTE: usize = 10;
/// How much of a file's name a notification shows.
const NOTICE_TITLE: usize = 80;
/// A place's own page that clears what the window keeps of it (web/src/routes/(auth)/
/// desktop/forget): only that place's pages can reach its storage in the window.
const FORGET_PATH: &str = "/desktop/forget";
/// How long that page has to take up a forget once the window goes there. Past it, the
/// place couldn't be reached, or its server is older than the page, and the app does what
/// it can without it.
const FORGET_WAIT: Duration = Duration::from_secs(20);

struct App {
    home: PathBuf,
    places: Mutex<Places>,
    /// The origin the window may show: a place's, or none on the Places screen.
    current: Mutex<Option<String>>,
    /// The place on show, by its id.
    current_place: Mutex<Option<String>>,
    /// The places on this computer running now, by id: each runs from when it is first
    /// opened until the app quits.
    local: Mutex<HashMap<String, local::Server>>,
    /// What each place's check last said ("ready", "stopped", "offline", "signin"), for
    /// the menu.
    statuses: Mutex<HashMap<String, &'static str>>,
    cancel: Mutex<Option<Arc<AtomicBool>>>,
    /// Set when the app itself is going to its start page, and used up by that one
    /// navigation: no page can send the window there.
    start_pending: AtomicBool,
    /// A sign-in the server's page is about to finish: the code and secret wait here
    /// rather than in its address, where any link could put a code of its own.
    handoff: Mutex<Option<Handoff>>,
    last_outside: Mutex<VecDeque<Instant>>,
    /// The downloads each place started lately, by its origin.
    downloads: Mutex<HashMap<String, VecDeque<Instant>>>,
    newer: AtomicBool,
    /// The self-test, when running: "local", or a server's address to sign in to.
    smoke: Option<String>,
    /// Whether the self-test's page has been asked to report: once, since Windows says a
    /// page has loaded again each time a link out of it is refused.
    smoke_asked: AtomicBool,
    /// How many addresses the self-test's page sent outside.
    smoke_outside: std::sync::atomic::AtomicUsize,
    /// What the window's on show to clear, until its page answers or the time runs out.
    forgetting: Mutex<Option<Forget>>,
    forgets: AtomicU64,
    /// How the last forget went, when the Places screen has something to say about it: said
    /// once.
    notice: Mutex<Option<String>>,
    /// The app is closing, once its page has saved.
    closing: AtomicBool,
    /// When a quick note was asked for that no page has opened yet, and why its keys don't
    /// work, if they don't (src/quick.rs).
    quick: Mutex<Option<Instant>>,
    quick_problem: Mutex<Option<String>>,
    /// The newer version of this app, once there is one (src/updates.rs).
    updates: updates::Updates,
    /// The readable copies of places' notes (src/folder_copy.rs).
    copies: folder_copy::Copies,
    /// Notes on their way to a server.
    moving: moving::Moving,
}

/// A place whose window storage (its copy of the notebooks, files kept offline, held
/// edits) is to be cleared by its own page, as a sign-out there does, before it is signed
/// out or removed here.
#[derive(Clone, Debug)]
struct Forget {
    serial: u64,
    id: String,
    origin: String,
    title: String,
    /// Off the list afterwards (Remove from this app); and for a place on this computer,
    /// its folder deleted too.
    remove: bool,
    delete: bool,
    /// Whether the page asks before deleting edits not sent yet. Deleting a place's work
    /// has been asked about twice already.
    ask: bool,
    since: Instant,
    /// Taken by the place's page, which alone may answer.
    taken: bool,
}

impl Forget {
    /// Whether a page at this address may take it up: the place's own forget page, in
    /// time, once. Anything else gets nothing, whatever it says about itself.
    fn takeable(&self, page: &url::Url, now: Instant) -> bool {
        !self.taken && now.duration_since(self.since) < FORGET_WAIT && self.at_its_page(page)
    }

    /// Whether a page at this address may answer for it: the one that took it.
    fn answerable(&self, page: &url::Url) -> bool {
        self.taken && self.at_its_page(page)
    }

    fn at_its_page(&self, page: &url::Url) -> bool {
        places::same_origin(page, &self.origin) && page.path() == FORGET_PATH
    }
}

/// How a forget ended.
#[derive(Debug, PartialEq)]
enum Cleared {
    /// The page cleared what the window kept, and said whether the server ended the session.
    Done { ended: bool },
    /// The person kept their edits not sent yet: nothing changes.
    Canceled,
    /// The page started and couldn't finish.
    Failed,
    /// No page took it up in time.
    Lapsed,
}

/// Which of a place's cookies the app lets go of, by name. A cookie belongs to a host and
/// not to a port, so places beside each other on one host (every place on this computer
/// is on 127.0.0.1) see each other's. A place's own session cookie, whose name carries its
/// port on this computer (`preston_session_<port>`), always goes; the host's plain ones
/// (`preston_session`, and `preston_device` when the place is removed, as a browser's sign-out
/// keeps it) only when no other place shares the host. Nothing else is touched.
fn cookies_to_drop(origin: &url::Url, names: &[String], host_shared: bool, remove: bool) -> Vec<String> {
    let own = origin.port_or_known_default().map(|p| format!("preston_session_{p}"));
    names
        .iter()
        .filter(|name| {
            Some(name.as_str()) == own.as_deref()
                || (!host_shared && (name.as_str() == "preston_session" || (remove && name.as_str() == "preston_device")))
        })
        .cloned()
        .collect()
}

/// A place's origin: a server's id, or for one on this computer its address once it has
/// had a port.
fn origin_of(place: &Place) -> Option<String> {
    if place.is_local() {
        place.port.map(|port| format!("http://127.0.0.1:{port}"))
    } else {
        Some(place.id.clone())
    }
}

/// While a forget is on, the window goes nowhere but the place's own pages: a server that
/// sent its forget page elsewhere would otherwise open the person's browser unasked.
fn while_forgetting(going: Going, forgetting: bool) -> Going {
    if forgetting && going == Going::Outside {
        Going::Refused
    } else {
        going
    }
}

struct Handoff {
    origin: String,
    code: String,
    verifier: String,
}

#[derive(serde::Serialize)]
struct HandoffView {
    code: String,
    verifier: String,
}

/// The app's own start page, whose address differs by system.
fn start_page() -> url::Url {
    let base = if cfg!(windows) { "http://tauri.localhost/" } else { "tauri://localhost/" };
    url::Url::parse(base).expect("a fixed address")
}

fn is_start_page(address: &url::Url) -> bool {
    // Exactly the app's own address: any port of that name could be anyone's.
    let own = |scheme, host| address.scheme() == scheme && address.host_str() == Some(host) && address.port().is_none();
    own("tauri", "localhost") || own("http", "tauri.localhost")
}

/// What becomes of a page's going somewhere in the window.
#[derive(Debug, PartialEq)]
enum Going {
    /// It stays in the window.
    Stay,
    /// It opens in the person's browser instead.
    Outside,
    /// It goes nowhere.
    Refused,
}

/// Only the place on show stays in the window, and the app's own start page when the
/// app itself is going there (`start_pending`, which this uses up). A place's page
/// that went there could otherwise reach the Places screen's commands.
fn going(address: &url::Url, current: Option<&str>, start_pending: &AtomicBool) -> Going {
    if address.as_str() == "about:blank" {
        // The page's first blank moment.
        return Going::Stay;
    }
    if is_start_page(address) {
        return if current.is_none() && start_pending.swap(false, Ordering::SeqCst) { Going::Stay } else { Going::Refused };
    }
    if current.is_some_and(|o| places::same_origin(address, o)) {
        Going::Stay
    } else {
        Going::Outside
    }
}

/// The Places screen's commands work only while it is on show: never while a place's
/// pages are, even if one got the window to the screen's address.
fn on_places_screen(current: &Mutex<Option<String>>) -> Result<(), String> {
    match current.lock().unwrap().as_ref() {
        None => Ok(()),
        Some(_) => Err("That's only for the app's Places screen.".into()),
    }
}

fn window(app: &AppHandle) -> Option<tauri::WebviewWindow> {
    app.get_webview_window("main")
}

/// Brings the window forward.
fn show_window(app: &AppHandle) {
    let Some(w) = window(app) else { return };
    let _ = w.unminimize();
    let _ = w.show();
    let _ = w.set_focus();
}

/// Pages from a place may use these commands and nothing else. Linux can't tell a frame
/// from the window, so a place's own pages keep frame-ancestors 'none'.
fn allow_place(app: &AppHandle, origin: &str) {
    let mut permissions = vec![
        "allow-desktop-take-sign-in",
        "allow-desktop-take-forget",
        "allow-desktop-forgot",
        "allow-desktop-take-quick",
        "allow-desktop-settings",
        "allow-desktop-set-quick-keys",
        "allow-desktop-set-keep-running",
        "allow-desktop-open-note",
        "allow-desktop-on-top",
        "allow-desktop-copy",
    ];
    if app.state::<App>().smoke.is_some() {
        permissions.push("allow-smoke-report");
    }
    let capability = serde_json::json!({
        "identifier": format!("place-{}", origin.replace(|c: char| !c.is_ascii_alphanumeric(), "-")),
        "windows": ["main", format!("{}*", note_windows::PREFIX)],
        "remote": { "urls": [format!("{origin}/*")] },
        "permissions": permissions,
    });
    if let Err(e) = app.add_capability(capability.to_string()) {
        eprintln!("could not allow {origin}: {e}");
    }
}

fn build_menu(app: &AppHandle) -> tauri::Result<Menu<tauri::Wry>> {
    let state = app.state::<App>();
    let places = state.places.lock().unwrap().clone();
    let statuses = state.statuses.lock().unwrap().clone();
    let current = state.current_place.lock().unwrap().clone();
    let mut go = SubmenuBuilder::new(app, named(version()))
        .item(&MenuItemBuilder::with_id("places", "All places…").accelerator("CmdOrCtrl+Shift+P").build(app)?)
        .separator();
    for place in &places.list {
        let said = match statuses.get(&place.id).copied() {
            Some("offline") => " (offline)",
            Some("signin") => " (sign in again)",
            _ => "",
        };
        let item = CheckMenuItemBuilder::with_id(format!("place:{}", place.id), format!("{}{said}", place.title()))
            .checked(current.as_deref() == Some(place.id.as_str()))
            .build(app)?;
        go = go.item(&item);
    }
    go = go
        .separator()
        .item(&MenuItemBuilder::with_id("add-server", "Connect to a server…").build(app)?)
        .item(&MenuItemBuilder::with_id("add-local", "New place on this computer…").build(app)?);
    if let Some((words, press)) = updates::menu_words(state.updates.offered().as_ref()) {
        go = go.separator();
        if let Some(said) = words {
            go = go.item(&MenuItemBuilder::with_id("update-said", said).enabled(false).build(app)?);
        }
        if let Some(press) = press {
            go = go.item(&MenuItemBuilder::with_id("update-now", press).build(app)?);
        }
    } else if state.newer.load(Ordering::SeqCst) {
        go = go.separator().item(&MenuItemBuilder::with_id("newer", "A newer version of this app exists…").build(app)?);
    }
    // The system's own Quit item does nothing on Linux, so this is the app's.
    go = go
        .separator()
        .item(&MenuItemBuilder::with_id("about", format!("Version {}", version())).enabled(false).build(app)?)
        .item(&MenuItemBuilder::with_id("quit", "Quit").accelerator("CmdOrCtrl+Q").build(app)?);
    MenuBuilder::new(app).item(&go.build()?).build()
}

fn refresh_menu(app: &AppHandle) {
    // The main window's own: a note in a window of its own has none.
    if let (Ok(menu), Some(w)) = (build_menu(app), window(app)) {
        let _ = w.set_menu(menu);
    }
}

/// The menu made again from any thread: menus belong to the main one.
fn refresh_menu_soon(app: &AppHandle) {
    let inner = app.clone();
    let _ = app.run_on_main_thread(move || refresh_menu(&inner));
}

fn now_seconds() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0)
}

/// Notes a place as the one on show and the one to come back to.
fn mark_opened(app: &AppHandle, id: &str) {
    let state = app.state::<App>();
    {
        let mut places = state.places.lock().unwrap();
        if let Some(place) = places.list.iter_mut().find(|p| p.id == id) {
            place.opened = Some(now_seconds());
        }
        places.last = Some(id.to_string());
    }
    *state.current_place.lock().unwrap() = Some(id.to_string());
    state.statuses.lock().unwrap().insert(id.to_string(), "ready");
    save_places(app);
    refresh_menu_soon(app);
}

fn save_places(app: &AppHandle) {
    let state = app.state::<App>();
    let places = state.places.lock().unwrap().clone();
    if let Err(e) = places::save(&state.home, &places) {
        eprintln!("could not save where things are: {e}");
    }
}

/// Opens an address in the person's browser, which is where anything but the place on
/// show belongs. It is the page that asks, with or without a click, so not too often.
fn open_outside(app: &AppHandle, address: &url::Url) {
    if !matches!(address.scheme(), "http" | "https") {
        return;
    }
    let state = app.state::<App>();
    if state.smoke.is_some() {
        smoke_say(&state.home, &format!("sent outside: {address}"));
        state.smoke_outside.fetch_add(1, Ordering::SeqCst);
        return;
    }
    let now = Instant::now();
    let mut sent = state.last_outside.lock().unwrap();
    // Two seconds apart, and a few a minute: a page that asks with no click could
    // otherwise keep opening the browser, which has the person's own sign-ins.
    if sent.back().is_some_and(|t| now.duration_since(*t) < OUTSIDE_GAP) || !recent_allowed(&mut sent, now, OUTSIDE_A_MINUTE) {
        return;
    }
    let _ = app.opener().open_url(address.as_str(), None::<&str>);
}

/// How long the app waits, as it closes, for the page to save what was typed a moment
/// ago, and then for the window to have written it to the disk.
const SAVE_WAIT: Duration = Duration::from_millis(1500);
const WRITE_WAIT: Duration = Duration::from_millis(400);
/// What a browser tells a page that is going away. A window that closes doesn't always
/// say so. Preston's pages save on it, those of older servers too.
const GOING_AWAY: &str = "window.dispatchEvent(new PageTransitionEvent('pagehide')); true";

/// Has every window's page save what it has not yet.
fn let_page_save(app: &AppHandle) {
    let mut windows = note_windows::all(app);
    if app.state::<App>().current.lock().unwrap().is_some() {
        windows.extend(window(app));
    }
    let_pages_save(&windows);
}

/// Has these windows' pages save what they have not yet, and waits until that is done,
/// though never for long: a page that hangs doesn't keep the app open. Not for the window's
/// own thread, which the pages need meanwhile.
fn let_pages_save(windows: &[tauri::WebviewWindow]) {
    let (told, saved) = std::sync::mpsc::channel();
    let asked = windows.iter().filter(|w| {
        let told = told.clone();
        w.eval_with_callback(GOING_AWAY, move |_| {
            let _ = told.send(());
        })
        .is_ok()
    });
    let asked = asked.count();
    let end = Instant::now() + SAVE_WAIT;
    let said = (0..asked).take_while(|_| saved.recv_timeout(end.saturating_duration_since(Instant::now())).is_ok()).count();
    if said > 0 {
        std::thread::sleep(WRITE_WAIT);
    }
}

/// The main window's close button: it hides the window if Preston is to keep running, or
/// while a note is open in a window of its own, and else quits. The page goes on behind it, saving and sending, and saves at once what was typed
/// a moment ago, as it does whenever it is out of sight.
fn window_closed(app: &AppHandle) {
    let keeps = app.state::<App>().places.lock().unwrap().keep_running;
    if !keeps && note_windows::all(app).is_empty() {
        return close(app);
    }
    if let Some(w) = window(app) {
        // A quick note open in it closes too, so that the keys open a new one.
        let _ = w.eval("window.dispatchEvent(new Event('preston-window-closed'))");
        let _ = w.hide();
    }
}

/// Closes the app once its page has saved. The window's close button and the menu's Quit
/// come here, and only the first of them does anything.
fn close(app: &AppHandle) {
    if app.state::<App>().closing.swap(true, Ordering::SeqCst) {
        return;
    }
    let app = app.clone();
    std::thread::spawn(move || {
        let_page_save(&app);
        app.exit(0);
    });
}

/// The Places screen, or one of its parts ("server", "local") by the address's fragment.
fn show_start(app: &AppHandle, part: Option<&str>) {
    // Leaving a forget's page before it answers leaves the place as it was.
    *app.state::<App>().forgetting.lock().unwrap() = None;
    *app.state::<App>().current.lock().unwrap() = None;
    *app.state::<App>().current_place.lock().unwrap() = None;
    refresh_menu_soon(app);
    if let Some(w) = window(app) {
        let mut address = start_page();
        address.set_fragment(part);
        app.state::<App>().start_pending.store(true, Ordering::SeqCst);
        let _ = w.navigate(address);
    }
}

fn show_server(app: &AppHandle, origin: &str) -> Result<(), String> {
    enter_server(app, origin);
    let address = url::Url::parse(origin).map_err(|e| e.to_string())?;
    window(app).ok_or("no window")?.navigate(address).map_err(|e| e.to_string())
}

/// Makes a server the place on show, before the window goes to any of its pages.
fn enter_server(app: &AppHandle, origin: &str) {
    let state = app.state::<App>();
    *state.forgetting.lock().unwrap() = None;
    allow_place(app, origin);
    *state.current.lock().unwrap() = Some(origin.to_string());
    state.start_pending.store(false, Ordering::SeqCst);
    mark_opened(app, origin);
    // Whether the server has moved on from this app, without holding up the window.
    let (handle, origin) = (app.clone(), origin.to_string());
    std::thread::spawn(move || {
        if server_is_newer(&origin) && !handle.state::<App>().newer.swap(true, Ordering::SeqCst) {
            let inner = handle.clone();
            let _ = handle.run_on_main_thread(move || refresh_menu(&inner));
        }
    });
}

fn instance_of(origin: &str) -> Result<serde_json::Value, String> {
    ureq::AgentBuilder::new()
        .timeout(Duration::from_secs(10))
        .build()
        .get(&format!("{origin}/api/v1/instance"))
        .call()
        .map_err(|_| "Preston couldn't reach that address.".to_string())?
        .into_json::<serde_json::Value>()
        .map_err(|_| "That address doesn't look like a Preston server.".to_string())
}

fn server_is_newer(origin: &str) -> bool {
    instance_of(origin)
        .ok()
        .and_then(|i| i["version"].as_str().map(|v| places::is_newer(v, version())))
        .unwrap_or(false)
}

/// Starts a place on this computer if it isn't running, and shows it.
fn show_local(app: &AppHandle, id: &str) -> Result<(), String> {
    let state = app.state::<App>();
    moving::not_from(app, id)?;
    {
        // The first place on this computer may be opened before it is listed: the
        // first start's choice, and the self-test.
        let mut places = state.places.lock().unwrap();
        if !places.list.iter().any(|p| p.id == id) {
            if id != LOCAL {
                return Err("The app doesn't know that place.".into());
            }
            places.list.push(Place { id: LOCAL.into(), name: None, port: None, opened: None, copy_to: None });
        }
    }
    let (origin, first_key) = ensure_local(app, id)?;
    *state.forgetting.lock().unwrap() = None;
    allow_place(app, &origin);
    *state.current.lock().unwrap() = Some(origin.clone());
    state.start_pending.store(false, Ordering::SeqCst);
    mark_opened(app, id);
    // The key works once, and signs in the window; from then on its cookie does.
    let address = match first_key {
        Some(key) => format!("{origin}/api/v1/auth/local?key={key}"),
        None => format!("{origin}/"),
    };
    let address = url::Url::parse(&address).map_err(|e| e.to_string())?;
    window(app).ok_or("no window")?.navigate(address).map_err(|e| e.to_string())
}

/// A place on this computer, running: its origin, and its sign-in key when it has just
/// started and the window has yet to use it.
fn ensure_local(app: &AppHandle, id: &str) -> Result<(String, Option<String>), String> {
    let state = app.state::<App>();
    let mut running = state.local.lock().unwrap();
    if let Some(server) = running.get(id) {
        return Ok((server.origin.clone(), None));
    }
    let wanted = state.places.lock().unwrap().list.iter().find(|p| p.id == id).and_then(|p| p.port);
    // Another place's port is never taken, even when that place isn't running now.
    let taken: Vec<u16> = state.places.lock().unwrap().list.iter().filter(|p| p.id != id).filter_map(|p| p.port).collect();
    let mut port = local::free_port(wanted).map_err(|e| e.to_string())?;
    while taken.contains(&port) {
        port = local::free_port(None).map_err(|e| e.to_string())?;
    }
    let dir = places::local_dir(&state.home, id);
    places::prepare_home(&dir).map_err(|e| format!("Could not make {}: {e}", dir.display()))?;
    let server = local::start(&dir, port)?;
    let (origin, key) = (server.origin.clone(), server.key.clone());
    running.insert(id.to_string(), server);
    drop(running);
    if let Some(place) = state.places.lock().unwrap().list.iter_mut().find(|p| p.id == id) {
        place.port = Some(port);
    }
    save_places(app);
    Ok((origin, Some(key)))
}

#[derive(serde::Serialize)]
struct PlaceView {
    id: String,
    title: String,
    local: bool,
    /// A server's address, or a place on this computer's folder.
    address: String,
    opened: Option<u64>,
    last: bool,
    running: bool,
}

#[derive(serde::Serialize)]
struct PlacesView {
    places: Vec<PlaceView>,
    open_last: bool,
    version: &'static str,
    /// How the last sign-out or removal went, when there is something to say about it.
    notice: Option<String>,
    /// When updates are installed ("close", "ask" or "never"); none for a copy of the app
    /// that can't update itself.
    updates: Option<updates::When>,
}

#[tauri::command]
fn places_list(handle: AppHandle, app: State<App>) -> Result<PlacesView, String> {
    on_places_screen(&app.current)?;
    let places = app.places.lock().unwrap().clone();
    let running = app.local.lock().unwrap();
    Ok(PlacesView {
        places: places
            .list
            .iter()
            .map(|p| PlaceView {
                id: p.id.clone(),
                title: p.title(),
                local: p.is_local(),
                address: if p.is_local() { places::local_dir(&app.home, &p.id).display().to_string() } else { places::name_of(&p.id) },
                opened: p.opened,
                last: places.last.as_deref() == Some(p.id.as_str()),
                running: running.contains_key(&p.id),
            })
            .collect(),
        open_last: places.open_last,
        version: version(),
        notice: app.notice.lock().unwrap().take(),
        updates: updates::supported(&handle).then_some(places.updates),
    })
}

#[derive(serde::Serialize)]
struct StatusView {
    /// "ready", "stopped", "offline" or "signin".
    status: &'static str,
    /// Who the window is signed in as there.
    who: Option<String>,
    notebooks: Option<u64>,
    /// Whether the server is newer than this app.
    newer: bool,
}

/// The window's own cookies for a server, as a Cookie header, so that the app can ask
/// it who is signed in without the page. They stay in this app.
fn cookies_for(app: &AppHandle, origin: &str) -> Option<String> {
    let address = url::Url::parse(origin).ok()?;
    let cookies = window(app)?.cookies_for_url(address).ok()?;
    let header: Vec<String> = cookies.iter().map(|c| format!("{}={}", c.name(), c.value())).collect();
    (!header.is_empty()).then(|| header.join("; "))
}

fn server_status(app: &AppHandle, origin: &str) -> StatusView {
    let Ok(instance) = instance_of(origin) else {
        return StatusView { status: "offline", who: None, notebooks: None, newer: false };
    };
    let newer = instance["version"].as_str().is_some_and(|v| places::is_newer(v, version()));
    let agent = ureq::AgentBuilder::new().timeout(Duration::from_secs(10)).build();
    let ask = |path: &str, cookie: &str| -> Option<serde_json::Value> {
        agent.get(&format!("{origin}/api/v1{path}")).set("Cookie", cookie).call().ok()?.into_json().ok()
    };
    let signed_in = cookies_for(app, origin).and_then(|cookie| {
        let state = ask("/auth/state", &cookie)?;
        let name = state["user"]["name"].as_str()?.to_string();
        let listed = ask("/notebooks", &cookie);
        let count = listed.as_ref().and_then(|w| w.as_array().or_else(|| w["items"].as_array())).map(|a| a.len() as u64);
        Some((name, count))
    });
    match signed_in {
        Some((who, notebooks)) => StatusView { status: "ready", who: Some(who), notebooks, newer },
        None => StatusView { status: "signin", who: None, notebooks: None, newer },
    }
}

/// How a place is, for the Places screen: asked in the background, never holding it up.
#[tauri::command]
async fn place_status(handle: AppHandle, id: String) -> Result<StatusView, String> {
    on_places_screen(&handle.state::<App>().current)?;
    let inner = handle.clone();
    let asked = id.clone();
    let view = tauri::async_runtime::spawn_blocking(move || {
        if places::is_local(&asked) {
            let running = inner.state::<App>().local.lock().unwrap().contains_key(&asked);
            StatusView { status: if running { "ready" } else { "stopped" }, who: None, notebooks: None, newer: false }
        } else {
            server_status(&inner, &asked)
        }
    })
    .await
    .map_err(|e| e.to_string())?;
    handle.state::<App>().statuses.lock().unwrap().insert(id, view.status);
    refresh_menu_soon(&handle);
    Ok(view)
}

/// Signs in to a server through the browser; resolves when the window has been sent on.
#[tauri::command]
async fn connect_server(handle: AppHandle, address: String) -> Result<(), String> {
    on_places_screen(&handle.state::<App>().current)?;
    let origin = places::normalize_server(&address)?;
    let probe = origin.clone();
    let instance = tauri::async_runtime::spawn_blocking(move || instance_of(&probe))
        .await
        .map_err(|e| e.to_string())??;
    if instance["name"] != "Preston" {
        return Err("That address doesn't look like a Preston server.".into());
    }
    let pending = signin::begin().map_err(|e| format!("Couldn't get ready to sign in: {e}"))?;
    let cancel = Arc::new(AtomicBool::new(false));
    *handle.state::<App>().cancel.lock().unwrap() = Some(cancel.clone());
    handle
        .opener()
        .open_url(signin::browser_url(&origin, &pending), None::<&str>)
        .map_err(|e| format!("Couldn't open your browser: {e}"))?;
    let verifier = pending.verifier.clone();
    let server = origin.clone();
    let waited = tauri::async_runtime::spawn_blocking(move || signin::wait_for_code(&pending, &server, &cancel))
        .await
        .map_err(|e| e.to_string())??;
    let Some(code) = waited else {
        return Err("canceled".into());
    };
    {
        let state = handle.state::<App>();
        let mut places = state.places.lock().unwrap();
        if !places.list.iter().any(|p| p.id == origin) {
            places.list.push(Place::server(&origin));
        }
    }
    save_places(&handle);
    refresh_menu(&handle);
    enter_server(&handle, &origin);
    let finish = url::Url::parse(&format!("{origin}/desktop/finish")).map_err(|e| e.to_string())?;
    *handle.state::<App>().handoff.lock().unwrap() = Some(Handoff { origin, code, verifier });
    window(&handle).ok_or("no window")?.navigate(finish).map_err(|e| e.to_string())
}

/// What the server's sign-in page asks for, once, and only from that server.
#[tauri::command]
fn desktop_take_sign_in(webview: Webview, app: State<App>) -> Option<HandoffView> {
    let page = webview.url().ok()?;
    let mut held = app.handoff.lock().unwrap();
    if !held.as_ref().is_some_and(|h| places::same_origin(&page, &h.origin)) {
        return None;
    }
    held.take().map(|h| HandoffView { code: h.code, verifier: h.verifier })
}

#[tauri::command]
fn cancel_connect(app: State<App>) {
    if on_places_screen(&app.current).is_err() {
        return;
    }
    if let Some(cancel) = app.cancel.lock().unwrap().take() {
        cancel.store(true, Ordering::SeqCst);
    }
}

/// Makes a new place on this computer, named as the person said, and opens it.
#[tauri::command]
async fn add_local(handle: AppHandle, name: Option<String>) -> Result<(), String> {
    on_places_screen(&handle.state::<App>().current)?;
    let id = {
        let state = handle.state::<App>();
        let mut places = state.places.lock().unwrap();
        let id = places::new_local_id(&places);
        let name = name.as_deref().and_then(places::tidy_name);
        places.list.push(Place { id: id.clone(), name, port: None, opened: None, copy_to: None });
        id
    };
    save_places(&handle);
    let inner = handle.clone();
    // Starting it blocks, and the window has to stay alive meanwhile.
    tauri::async_runtime::spawn_blocking(move || show_local(&inner, &id)).await.map_err(|e| e.to_string())?
}

#[tauri::command]
async fn open_place(handle: AppHandle, id: String) -> Result<(), String> {
    on_places_screen(&handle.state::<App>().current)?;
    if places::is_local(&id) {
        let inner = handle.clone();
        tauri::async_runtime::spawn_blocking(move || show_local(&inner, &id)).await.map_err(|e| e.to_string())?
    } else if handle.state::<App>().places.lock().unwrap().list.iter().any(|p| p.id == id) {
        show_server(&handle, &id)
    } else {
        Err("The app doesn't know that place.".into())
    }
}

/// Names a place, in this app only; an empty name goes back to its address.
#[tauri::command]
fn rename_place(handle: AppHandle, id: String, name: String) -> Result<String, String> {
    on_places_screen(&handle.state::<App>().current)?;
    let title = {
        let state = handle.state::<App>();
        let mut places = state.places.lock().unwrap();
        let place = places.list.iter_mut().find(|p| p.id == id).ok_or("The app doesn't know that place.")?;
        place.name = places::tidy_name(&name);
        place.title()
    };
    save_places(&handle);
    refresh_menu(&handle);
    Ok(title)
}

/// Signs the window out of a server, as its own Sign out would, through the server's own
/// page, which clears what the window keeps for it too. The place stays.
#[tauri::command]
async fn sign_out_place(handle: AppHandle, id: String) -> Result<(), String> {
    on_places_screen(&handle.state::<App>().current)?;
    if places::is_local(&id) {
        return Err("There is no signing in on this computer.".into());
    }
    if !handle.state::<App>().places.lock().unwrap().list.iter().any(|p| p.id == id) {
        return Err("The app doesn't know that place.".into());
    }
    begin_forget(&handle, &id, false, false)
}

/// Takes a place off the list. A server's page first clears what the window keeps for it
/// and ends the session there (begin_forget). A place on this computer stops, and its
/// work stays in its folder unless `delete` is set, `typed` is the place's name, as the
/// person typed it to say they mean it, and they say yes again in a dialog of the
/// system's own, which no page can answer for them; its page then clears the window's
/// copy before the folder goes.
#[tauri::command]
async fn forget_place(handle: AppHandle, id: String, delete: bool, typed: Option<String>) -> Result<(), String> {
    on_places_screen(&handle.state::<App>().current)?;
    moving::not_from(&handle, &id)?;
    let title = handle.state::<App>().places.lock().unwrap().list.iter().find(|p| p.id == id).map(Place::title).ok_or("The app doesn't know that place.")?;
    if delete && (!places::is_local(&id) || typed.as_deref().map(str::trim) != Some(title.as_str())) {
        return Err(format!("Type {title} to delete its notes."));
    }
    if delete && !confirm::delete_work(&handle, &title).await {
        return Err("You said no, so nothing was removed or deleted.".into());
    }
    // A place may have come on show while the dialog was open.
    on_places_screen(&handle.state::<App>().current)?;
    if !places::is_local(&id) || delete {
        let inner = handle.clone();
        // A place on this computer may have to start first, which blocks.
        return tauri::async_runtime::spawn_blocking(move || begin_forget(&inner, &id, true, delete)).await.map_err(|e| e.to_string())?;
    }
    let state = handle.state::<App>();
    if state.current_place.lock().unwrap().as_deref() == Some(id.as_str()) {
        show_start(&handle, None);
    }
    let running = state.local.lock().unwrap().get(&id).map(|s| s.origin.clone());
    if let Some(origin) = running {
        note_windows::close_those_of(&handle, &origin);
    }
    drop(state.local.lock().unwrap().remove(&id));
    unlist(&handle, &id);
    Ok(())
}

fn unlist(app: &AppHandle, id: &str) {
    let state = app.state::<App>();
    {
        let mut places = state.places.lock().unwrap();
        places.list.retain(|p| p.id != id);
        if places.last.as_deref() == Some(id) {
            places.last = None;
        }
    }
    state.statuses.lock().unwrap().remove(id);
    save_places(app);
    refresh_menu_soon(app);
}

/// Sends the window to a place's own forget page, which clears what the window keeps of
/// the place (nothing else can reach it, and the page can reach nothing else), ends its
/// session and answers with `desktop_forgot`. The place shows meanwhile, though not as the
/// one to come back to. Without an answer in time the app finishes on its own
/// (`finish_forget`), so a server that is gone, or too old for the page, never holds the
/// window. A place on this computer starts first if it isn't running.
fn begin_forget(app: &AppHandle, id: &str, remove: bool, delete: bool) -> Result<(), String> {
    let state = app.state::<App>();
    let place = state.places.lock().unwrap().list.iter().find(|p| p.id == id).cloned().ok_or("The app doesn't know that place.")?;
    let serial = state.forgets.fetch_add(1, Ordering::SeqCst) + 1;
    let started = if place.is_local() { ensure_local(app, id).map(|(origin, _)| origin) } else { Ok(id.to_string()) };
    let origin = match &started {
        Ok(origin) => origin.clone(),
        // Its work can still go, though its page can't run.
        Err(_) => origin_of(&place).unwrap_or_default(),
    };
    let forget = Forget {
        serial,
        id: id.to_string(),
        origin: origin.clone(),
        title: place.title(),
        remove,
        delete,
        ask: !delete,
        since: Instant::now(),
        taken: false,
    };
    if let Err(e) = started {
        eprintln!("{e}");
        std::thread::spawn({
            let app = app.clone();
            move || finish_forget(&app, forget, Cleared::Failed)
        });
        return Ok(());
    }
    note_windows::close_those_of(app, &origin);
    allow_place(app, &origin);
    *state.current.lock().unwrap() = Some(origin.clone());
    *state.current_place.lock().unwrap() = Some(id.to_string());
    state.start_pending.store(false, Ordering::SeqCst);
    *state.forgetting.lock().unwrap() = Some(forget);
    refresh_menu_soon(app);
    let address = url::Url::parse(&format!("{origin}{FORGET_PATH}")).map_err(|e| e.to_string())?;
    window(app).ok_or("no window")?.navigate(address).map_err(|e| e.to_string())?;
    let app = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(FORGET_WAIT);
        let lapsed = {
            let state = app.state::<App>();
            let mut pending = state.forgetting.lock().unwrap();
            if pending.as_ref().is_some_and(|f| f.serial == serial && !f.taken) { pending.take() } else { None }
        };
        if let Some(forget) = lapsed {
            finish_forget(&app, forget, Cleared::Lapsed);
        }
    });
    Ok(())
}

/// What a place's forget page asks first: whether the app sent the window there to clear
/// this place, and whether to ask about edits not sent yet. Once, in time, and only to
/// that place's own forget page; anything else gets nothing.
#[tauri::command]
fn desktop_take_forget(webview: Webview, app: State<App>) -> Option<ForgetView> {
    let page = webview.url().ok()?;
    let mut pending = app.forgetting.lock().unwrap();
    let forget = pending.as_mut().filter(|f| f.takeable(&page, Instant::now()))?;
    forget.taken = true;
    Some(ForgetView { ask: forget.ask })
}

#[derive(serde::Serialize)]
struct ForgetView {
    ask: bool,
}

/// The forget page's answer, from the page that took it up: "done", with whether the
/// server ended the session; "canceled", which changes nothing; or anything else, a page
/// that couldn't finish. What the page says is only how it went: which place, and what to
/// do with it, the app decided before.
#[tauri::command]
fn desktop_forgot(webview: Webview, handle: AppHandle, outcome: String, ended: bool) -> bool {
    let Ok(page) = webview.url() else { return false };
    let forget = {
        let state = handle.state::<App>();
        let mut pending = state.forgetting.lock().unwrap();
        if !pending.as_ref().is_some_and(|f| f.answerable(&page)) {
            return false;
        }
        pending.take()
    };
    let Some(forget) = forget else { return false };
    let cleared = match outcome.as_str() {
        "done" => Cleared::Done { ended },
        "canceled" => Cleared::Canceled,
        _ => Cleared::Failed,
    };
    // Cookies are read off the window's own thread (see cookies_for).
    std::thread::spawn(move || finish_forget(&handle, forget, cleared));
    true
}

/// Ends a forget, back on the Places screen. Unless the person canceled: the app lets go
/// of the place's session cookie (cookies_to_drop), having asked the server to end the
/// session itself when the page couldn't; then signs the place out here, or takes it off
/// the list and, if asked, deletes its folder. The screen says what stays behind.
fn finish_forget(app: &AppHandle, forget: Forget, cleared: Cleared) {
    let state = app.state::<App>();
    if cleared == Cleared::Canceled {
        show_start(app, None);
        return;
    }
    let local = places::is_local(&forget.id);
    if !local && !matches!(cleared, Cleared::Done { .. }) {
        end_session(app, &forget.origin);
    }
    drop_cookies(app, &forget);
    let title = &forget.title;
    let cleared_here = matches!(cleared, Cleared::Done { .. });
    let mut notice = match (&cleared, forget.remove, local) {
        (Cleared::Done { ended: false }, _, false) => Some(format!(
            "Cleared what this computer kept of {title}. It couldn't be reached to end your session there, which lasts until it runs out, but this app no longer holds it."
        )),
        (Cleared::Done { .. }, _, _) => None,
        (_, false, _) => Some(format!(
            "Signed out of {title} here, but what this computer keeps of it couldn't be cleared: it couldn't be reached, or is older than this app. Open it once it can be reached, and sign out again, to clear it."
        )),
        (_, true, false) => Some(format!(
            "Removed {title}, but what this computer keeps of it couldn't be cleared: it couldn't be reached, or is older than this app. To clear it, connect to it again once it can be reached, and sign out."
        )),
        (_, true, true) => Some(format!("Deleted the notes of {title}, but what this window kept of it couldn't be cleared.")),
    };
    if forget.remove {
        // Stopped before its folder goes: it may be writing.
        drop(state.local.lock().unwrap().remove(&forget.id));
        if forget.delete {
            if let Err(e) = places::delete_local(&state.home, &forget.id) {
                notice = Some(format!("Could not delete the notes of {title}: {e}"));
            }
        }
        unlist(app, &forget.id);
    } else {
        state.statuses.lock().unwrap().insert(forget.id.clone(), "signin");
    }
    *state.notice.lock().unwrap() = notice;
    show_start(app, None);
    refresh_menu_soon(app);
    if state.smoke.is_some() {
        let gone = !places::local_dir(&state.home, &forget.id).join("data").exists();
        smoke_say(&state.home, &format!("forget: {cleared:?}, notes deleted: {gone}"));
        finish_smoke(app, cleared_here && gone);
    }
}

/// Asks a server to end the window's session, with the window's own cookies, as the
/// window's Sign out would: for when its page couldn't. Off the window's own thread.
fn end_session(app: &AppHandle, origin: &str) {
    let Some(cookie) = cookies_for(app, origin) else { return };
    let _ = ureq::AgentBuilder::new()
        .timeout(Duration::from_secs(10))
        .build()
        .post(&format!("{origin}/api/v1/auth/sign-out"))
        .set("Cookie", &cookie)
        .set("Origin", origin)
        .call();
}

/// Lets go of a place's own cookies in the window (cookies_to_drop). Off the window's own
/// thread.
fn drop_cookies(app: &AppHandle, forget: &Forget) {
    let Ok(address) = url::Url::parse(&forget.origin) else { return };
    let Some(w) = window(app) else { return };
    let Ok(cookies) = w.cookies_for_url(address.clone()) else { return };
    let host_shared = app
        .state::<App>()
        .places
        .lock()
        .unwrap()
        .list
        .iter()
        .filter(|p| p.id != forget.id)
        .filter_map(origin_of)
        .filter_map(|o| url::Url::parse(&o).ok())
        .any(|o| o.host_str() == address.host_str());
    let names: Vec<String> = cookies.iter().map(|c| c.name().to_string()).collect();
    let gone = cookies_to_drop(&address, &names, host_shared, forget.remove);
    for cookie in cookies.into_iter().filter(|c| gone.iter().any(|n| n == c.name())) {
        if let Err(e) = w.delete_cookie(cookie) {
            eprintln!("could not let go of a cookie of {}: {e}", forget.origin);
        }
    }
}

/// Opens a place on this computer's folder in the system's file manager: only a listed
/// place's own.
#[tauri::command]
fn show_folder(handle: AppHandle, id: String) -> Result<(), String> {
    on_places_screen(&handle.state::<App>().current)?;
    let listed = handle.state::<App>().places.lock().unwrap().list.iter().any(|p| p.id == id);
    if !listed || !places::valid_local_id(&id) {
        return Err("Only a place on this computer has a folder here.".into());
    }
    let dir = places::local_dir(&handle.state::<App>().home, &id);
    handle.opener().open_path(dir.display().to_string(), None::<&str>).map_err(|e| e.to_string())
}

/// Whether the app opens the last place at once, rather than the Places screen.
#[tauri::command]
fn set_open_last(handle: AppHandle, on: bool) -> Result<(), String> {
    on_places_screen(&handle.state::<App>().current)?;
    handle.state::<App>().places.lock().unwrap().open_last = on;
    save_places(&handle);
    Ok(())
}

/// When this app's updates are installed.
#[tauri::command]
fn set_updates(handle: AppHandle, when: updates::When) -> Result<(), String> {
    on_places_screen(&handle.state::<App>().current)?;
    handle.state::<App>().places.lock().unwrap().updates = when;
    save_places(&handle);
    updates::chosen(&handle);
    Ok(())
}

/// A file a page is downloading, which goes in the person's downloads folder under its
/// own name, only ever there: with no such folder set, the webview saves to wherever the
/// app was started from. The window has nowhere else to say it's done, so it notifies.
fn on_download(app: &AppHandle, event: DownloadEvent<'_>) -> bool {
    match event {
        DownloadEvent::Requested { destination, .. } => {
            if !stays_in_folder(destination) {
                return false;
            }
            let state = app.state::<App>();
            let place = state.current.lock().unwrap().clone().unwrap_or_default();
            if !download_allowed(&mut state.downloads.lock().unwrap(), &place, Instant::now()) {
                return false;
            }
            let Some(folder) = dirs::download_dir().or_else(|| dirs::home_dir().map(|h| h.join("Downloads"))) else {
                return false;
            };
            if destination.parent() != Some(folder.as_path()) {
                let Some(name) = destination.file_name().map(|n| n.to_os_string()) else {
                    return false;
                };
                if std::fs::create_dir_all(&folder).is_err() {
                    return false;
                }
                *destination = unused_path(&folder, std::path::Path::new(&name));
            }
            true
        }
        DownloadEvent::Finished { path, success, .. } => {
            let name = path.as_deref().and_then(|p| p.file_name()).map(|n| n.to_string_lossy().into_owned());
            let state = app.state::<App>();
            if state.smoke.is_some() {
                smoke_say(&state.home, &format!("downloaded {name:?}: {success}"));
            }
            let (title, body) = match (success, name) {
                (true, Some(name)) => (format!("Saved {name}"), "It's in your downloads folder."),
                (true, None) => ("Download finished".to_string(), "It's in your downloads folder."),
                (false, _) => ("A download didn't finish".to_string(), "Try again."),
            };
            let _ = app.notification().builder().title(clipped(title, NOTICE_TITLE)).body(body).show();
            true
        }
        _ => true,
    }
}

/// A name in a folder that nothing has yet: "report.txt", then "report (1).txt".
fn unused_path(folder: &std::path::Path, name: &std::path::Path) -> PathBuf {
    let mut path = folder.join(name);
    let stem = name.file_stem().unwrap_or_default().to_string_lossy().into_owned();
    let ext = name.extension().map(|e| format!(".{}", e.to_string_lossy())).unwrap_or_default();
    let mut n = 1;
    while path.exists() {
        path = folder.join(format!("{stem} ({n}){ext}"));
        n += 1;
    }
    path
}

/// Whether a file's path holds nothing that climbs out of its folder.
fn stays_in_folder(path: &std::path::Path) -> bool {
    path.is_absolute() && !path.components().any(|c| matches!(c, std::path::Component::ParentDir))
}

/// Whether a place may start another download now, given those it started lately.
fn download_allowed(started: &mut HashMap<String, VecDeque<Instant>>, place: &str, now: Instant) -> bool {
    recent_allowed(started.entry(place.to_string()).or_default(), now, DOWNLOADS_A_MINUTE)
}

/// Whether one more fits in the last minute's `most`, counting it if so.
fn recent_allowed(shown: &mut VecDeque<Instant>, now: Instant, most: usize) -> bool {
    while shown.front().is_some_and(|t| now.duration_since(*t) >= Duration::from_secs(60)) {
        shown.pop_front();
    }
    if shown.len() >= most {
        return false;
    }
    shown.push_back(now);
    true
}

/// A notification's words, on one line and at most `most` characters: line breaks,
/// control characters and the invisible ones that reorder or hide text become spaces, so
/// that a file's name, which a page chooses, can't pass for something else.
fn clipped(text: String, most: usize) -> String {
    let hidden = |c: char| {
        c.is_control() || matches!(c, '\u{200B}'..='\u{200F}' | '\u{2028}'..='\u{202E}' | '\u{2060}'..='\u{2069}' | '\u{FEFF}')
    };
    let one_line: String = text.chars().map(|c| if hidden(c) { ' ' } else { c }).collect();
    one_line.split_whitespace().collect::<Vec<_>>().join(" ").chars().take(most).collect()
}

/// The self-test's way of hearing from the page: only ever acts when it is running.
#[tauri::command]
fn smoke_report(handle: AppHandle, app: State<App>, report: String) {
    if let Some(kind) = &app.smoke {
        smoke_say(&app.home, &format!("page says {report}"));
        let wanted = if kind == LOCAL || kind == "1" { "\"local\":true" } else { "\"local\":false" };
        let outside = app.smoke_outside.load(Ordering::SeqCst) == 3;
        if !outside {
            smoke_say(&app.home, "links to elsewhere did not all go to the browser");
        }
        let passed = outside && report.contains("\"bridge\":true") && report.contains("\"allowed\":true") && report.contains("\"user\":true") && report.contains(wanted);
        if !passed || !(kind == LOCAL || kind == "1") {
            finish_smoke(&handle, passed);
            return;
        }
        // Then the place's work is deleted as Remove from this app does, its page clearing
        // the window's copy first: finish_forget says how that went.
        let inner = handle.clone();
        std::thread::spawn(move || {
            let_page_save(&inner);
            let (tell, told) = std::sync::mpsc::channel();
            if let Some(w) = window(&inner) {
                let _ = w.eval_with_callback("localStorage.getItem('preston-self-test')", move |left| {
                    let _ = tell.send(left);
                });
            }
            if !told.recv_timeout(SAVE_WAIT).is_ok_and(|left| left.contains("left")) {
                smoke_say(&inner.state::<App>().home, "the page was not told that the app closes");
                return finish_smoke(&inner, false);
            }
            if let Err(e) = begin_forget(&inner, LOCAL, true, true) {
                smoke_say(&inner.state::<App>().home, &e);
                finish_smoke(&inner, false);
            }
        });
    }
}

/// What the self-test says, also to a file: a Windows app has no output of its own.
fn smoke_say(home: &std::path::Path, text: &str) {
    println!("smoke: {text}");
    use std::io::Write;
    if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(home.join("smoke.txt")) {
        let _ = writeln!(f, "{text}");
    }
}

fn finish_smoke(handle: &AppHandle, passed: bool) {
    smoke_say(&handle.state::<App>().home, if passed { "passed" } else { "FAILED" });
    // Not on this thread, which may be the window's own and has it to keep drawing.
    let handle = handle.clone();
    std::thread::spawn(move || {
        // Long enough to take a picture of it, when asked.
        if let Some(hold) = std::env::var("PRESTON_DESKTOP_SMOKE_HOLD").ok().and_then(|s| s.parse().ok()) {
            std::thread::sleep(Duration::from_secs(hold));
        }
        handle.state::<App>().local.lock().unwrap().clear();
        handle.exit(if passed { 0 } else { 1 });
    });
}

fn on_menu(app: &AppHandle, id: &str) {
    if tray::chosen(app, id) {
        return;
    }
    match id {
        "places" => show_start(app, None),
        "update-now" => updates::now(app),
        "quit" => close(app),
        "add-server" => show_start(app, Some("server")),
        "add-local" => show_start(app, Some("local")),
        "newer" => {
            let _ = app.opener().open_url(RELEASES, None::<&str>);
        }
        other => {
            if let Some(place) = other.strip_prefix("place:") {
                go_to_place(app, place);
            }
        }
    }
}

/// Shows a place on the list, or the Places screen when it can't start.
fn go_to_place(app: &AppHandle, id: &str) {
    if !places::is_local(id) {
        let _ = show_server(app, id);
        return;
    }
    let (inner, id) = (app.clone(), id.to_string());
    // Starting it blocks, and the window has to stay alive meanwhile.
    tauri::async_runtime::spawn_blocking(move || {
        if let Err(e) = show_local(&inner, &id) {
            eprintln!("{e}");
            show_start(&inner, None);
        }
    });
}

fn main() {
    let smoke = std::env::var("PRESTON_DESKTOP_SMOKE").ok();
    let smoking = smoke.is_some();
    let smoke_kind = smoke.clone();
    let home = std::env::var_os("PRESTON_DESKTOP_HOME").map(PathBuf::from).unwrap_or_else(places::data_home);
    if let Err(e) = places::prepare_home(&home) {
        eprintln!("could not make {}: {e}", home.display());
    }
    let loaded = places::load(&home);
    let built = tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, args, _| {
            // A second launch brings this one forward, with a quick note if that asks for one.
            if args.iter().skip(1).any(|a| a == quick::ARGUMENT) {
                quick::open(app);
            } else {
                show_window(app);
            }
        }))
        // Whether it was hidden is not kept: Preston always starts with its window.
        .plugin(tauri_plugin_window_state::Builder::default().with_state_flags(StateFlags::all() & !StateFlags::VISIBLE).build())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(App {
            home,
            places: Mutex::new(loaded),
            current: Mutex::new(None),
            current_place: Mutex::new(None),
            local: Mutex::new(HashMap::new()),
            statuses: Mutex::new(HashMap::new()),
            cancel: Mutex::new(None),
            // The window's first page is the start page.
            start_pending: AtomicBool::new(true),
            handoff: Mutex::new(None),
            last_outside: Mutex::new(VecDeque::new()),
            downloads: Mutex::new(HashMap::new()),
            newer: AtomicBool::new(false),
            smoke: smoke_kind,
            smoke_asked: AtomicBool::new(false),
            smoke_outside: Default::default(),
            forgetting: Mutex::new(None),
            forgets: AtomicU64::new(0),
            notice: Mutex::new(None),
            closing: AtomicBool::new(false),
            quick: Mutex::new(None),
            quick_problem: Mutex::new(None),
            updates: Default::default(),
            copies: Default::default(),
            moving: Default::default(),
        })
        .invoke_handler(tauri::generate_handler![
            places_list,
            place_status,
            connect_server,
            cancel_connect,
            add_local,
            open_place,
            rename_place,
            sign_out_place,
            forget_place,
            show_folder,
            set_open_last,
            set_updates,
            desktop_take_sign_in,
            desktop_take_forget,
            desktop_forgot,
            quick::desktop_take_quick,
            quick::desktop_settings,
            quick::desktop_set_quick_keys,
            tray::desktop_set_keep_running,
            note_windows::desktop_open_note,
            note_windows::desktop_on_top,
            folder_copy::desktop_copy,
            moving::move_look,
            moving::move_start,
            moving::move_status,
            moving::move_end,
            smoke_report
        ])
        .setup(move |tauri_app| {
            let _ = VERSION.set(tauri_app.package_info().version.to_string());
            // The window's own folders hold its sign-ins and a copy of the notes to work offline.
            // The webview makes them for everyone on this computer to read.
            #[cfg(unix)]
            for dir in [tauri_app.path().app_local_data_dir(), tauri_app.path().app_cache_dir()].into_iter().flatten() {
                if let Err(e) = places::prepare_home(&dir) {
                    eprintln!("could not keep {} to this person: {e}", dir.display());
                }
            }
            let app = tauri_app.handle().clone();
            let nav = app.clone();
            let loaded = app.clone();
            let popups = app.clone();
            let downloads = app.clone();
            WebviewWindowBuilder::new(tauri_app, "main", WebviewUrl::App("index.html".into()))
                .title(named(version()))
                .inner_size(1200.0, 800.0)
                .min_inner_size(480.0, 400.0)
                .on_navigation(move |address| {
                    // Only the place on show and the app's own page stay in the window.
                    let state = nav.state::<App>();
                    let current = state.current.lock().unwrap().clone();
                    let forgetting = state.forgetting.lock().unwrap().is_some();
                    match while_forgetting(going(address, current.as_deref(), &state.start_pending), forgetting) {
                        Going::Stay => true,
                        Going::Outside => {
                            open_outside(&nav, address);
                            false
                        }
                        Going::Refused => {
                            eprintln!("a page tried to open the Places screen");
                            false
                        }
                    }
                })
                // So that no window appears beyond the app's control. Linux's webview never
                // asks, and does nothing with such a link, so Preston's pages send those links
                // through this window's address (`keepLinksInWindow`).
                .on_new_window(move |address, _| {
                    open_outside(&popups, &address);
                    NewWindowResponse::Deny
                })
                .on_download(move |_, event| on_download(&downloads, event))
                .on_page_load(move |_, payload| {
                    // Past a sign-in's own page, the app's first page has its data.
                    let ready = payload.url().path() == "/" && payload.url().query().is_none_or(|q| !q.contains("key="));
                    let finishing = payload.url().path() == "/desktop/finish";
                    let is_place = loaded.state::<App>().current.lock().unwrap().as_ref().is_some_and(|o| places::same_origin(payload.url(), o));
                    if smoking
                        && payload.event() == PageLoadEvent::Finished
                        && is_place
                        && (ready || finishing)
                        && !loaded.state::<App>().smoke_asked.swap(true, Ordering::SeqCst)
                    {
                        smoke_say(&loaded.state::<App>().home, &format!("the page loaded at {}", payload.url()));
                        if let Some(w) = window(&loaded) {
                            // From the page itself, as Preston's own code would. A sign-in's
                            // page moves on by itself, and the rest waits for it.
                            let _ = w.eval(
                                r#"(async () => {
  const t = window.__TAURI_INTERNALS__;
  while (location.pathname.startsWith('/desktop')) await new Promise((r) => setTimeout(r, 100));
  const state = await (await fetch('/api/v1/auth/state')).json();
  const report = { bridge: !!t, local: state.local === true, user: !!state.user, sw: 'serviceWorker' in navigator };
  if (t) await t.invoke('desktop_take_sign_in').then(() => report.allowed = true, (e) => report.allowed = String(e));
  // As the app closes, it says so to the page, which saves what was typed.
  addEventListener('pagehide', () => localStorage.setItem('preston-self-test', 'left'));
  // The three ways out of Preston's pages, once they have drawn.
  while (!document.querySelector('nav')) await new Promise((r) => setTimeout(r, 100));
  await new Promise((r) => setTimeout(r, 500));
  const pause = () => new Promise((r) => setTimeout(r, 500));
  for (const target of ['', '_blank']) {
    const link = document.createElement('a');
    link.href = 'https://outside.invalid/' + target;
    link.target = target;
    document.body.append(link);
    link.click();
    link.remove();
    await pause();
  }
  window.open('https://outside.invalid/open', '_blank');
  await pause();
  const file = document.createElement('a');
  file.href = URL.createObjectURL(new Blob(['the self-test']));
  file.download = 'preston-self-test.txt';
  file.click();
  await new Promise((r) => setTimeout(r, 1500));
  if (t) await t.invoke('smoke_report', { report: JSON.stringify(report) });
})()"#,
                            );
                        }
                    }
                })
                .build()?;
            refresh_menu(&app);
            app.on_menu_event(|handle, event| on_menu(handle, event.id().as_ref()));
            let state = app.state::<App>();
            for place in state.places.lock().unwrap().list.iter().filter(|p| !p.is_local()) {
                allow_place(&app, &place.id);
            }
            // The Places screen shows at the start, unless the person asked for the last
            // place at once and it is still there.
            let last = {
                let places = state.places.lock().unwrap();
                places.last.clone().filter(|l| places.open_last && places.list.iter().any(|p| &p.id == l))
            };
            if let Some(kind) = smoke.clone() {
                let inner = app.clone();
                std::thread::spawn(move || {
                    let run = if kind == LOCAL || kind == "1" {
                        show_local(&inner, LOCAL)
                    } else {
                        tauri::async_runtime::block_on(connect_server(inner.clone(), kind))
                    };
                    if let Err(e) = run {
                        smoke_say(&inner.state::<App>().home, &e);
                        finish_smoke(&inner, false);
                    }
                });
                let inner = app.clone();
                std::thread::spawn(move || {
                    std::thread::sleep(Duration::from_secs(120));
                    smoke_say(&inner.state::<App>().home, "out of time");
                    finish_smoke(&inner, false);
                });
            } else {
                updates::start(&app);
                quick::start(&app);
                tray::follow(&app);
                folder_copy::start(&app);
                if std::env::args().skip(1).any(|a| a == quick::ARGUMENT) {
                    quick::open(&app);
                } else if let Some(id) = last {
                    go_to_place(&app, &id);
                }
            }
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("starting the app");
    built.run(|handle, event| match event {
        RunEvent::WindowEvent { label, event: WindowEvent::CloseRequested { api, .. }, .. } => {
            api.prevent_close();
            if label.starts_with(note_windows::PREFIX) {
                note_windows::closed(handle, &label);
            } else {
                window_closed(handle);
            }
        }
        RunEvent::Exit => {
            // Stops the places on this computer, and only then replaces their program.
            handle.state::<App>().local.lock().unwrap().clear();
            updates::at_close(handle);
        }
        _ => {}
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_menu_and_title_name_the_version() {
        assert_eq!(named("3.2.1"), "Preston 3.2.1");
        assert_eq!(named("0.0.0"), "Preston", "a build of no release has no number to show");
    }

    #[test]
    fn a_download_stays_in_its_folder() {
        let inside = std::env::temp_dir().join("report.txt");
        assert!(stays_in_folder(&inside));
        assert!(!stays_in_folder(&std::env::temp_dir().join("..").join("report.txt")));
        assert!(!stays_in_folder(std::path::Path::new("report.txt")));
    }

    #[test]
    fn a_download_never_overwrites_a_file() {
        let dir = std::env::temp_dir().join(format!("preston-downloads-{}", signin::random_token(6)));
        std::fs::create_dir(&dir).unwrap();
        let name = std::path::Path::new("report.txt");
        assert_eq!(unused_path(&dir, name), dir.join("report.txt"));
        std::fs::write(dir.join("report.txt"), "").unwrap();
        assert_eq!(unused_path(&dir, name), dir.join("report (1).txt"));
        std::fs::write(dir.join("report (1).txt"), "").unwrap();
        assert_eq!(unused_path(&dir, name), dir.join("report (2).txt"));
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn the_start_page_is_recognized_on_both_systems() {
        assert!(is_start_page(&url::Url::parse("tauri://localhost/index.html").unwrap()));
        assert!(is_start_page(&url::Url::parse("http://tauri.localhost/index.html").unwrap()));
        assert!(!is_start_page(&url::Url::parse("https://example.org/").unwrap()));
        assert!(!is_start_page(&url::Url::parse("http://tauri.localhost:5555/").unwrap()), "another port is anyone's");
        assert!(!is_start_page(&url::Url::parse("tauri://elsewhere/").unwrap()));
        assert!(!is_start_page(&url::Url::parse("https://tauri.localhost/").unwrap()));
        assert!(!is_start_page(&url::Url::parse("about:srcdoc").unwrap()));
    }

    #[test]
    fn a_places_page_cannot_send_the_window_to_the_start_page() {
        let at = |u: &str| url::Url::parse(u).unwrap();
        let place = Some("https://preston.example.com");
        let pending = AtomicBool::new(false);
        for start in ["tauri://localhost/", "http://tauri.localhost/", "tauri://localhost/#local"] {
            assert_eq!(going(&at(start), place, &pending), Going::Refused, "{start}");
            assert_eq!(going(&at(start), None, &pending), Going::Refused, "{start}, unasked");
        }
        // Even when the app is about to go there, not while a place is on show.
        pending.store(true, Ordering::SeqCst);
        assert_eq!(going(&at("tauri://localhost/"), place, &pending), Going::Refused);
        // The app's own going there, once.
        assert_eq!(going(&at("tauri://localhost/#server"), None, &pending), Going::Stay);
        assert_eq!(going(&at("tauri://localhost/"), None, &pending), Going::Refused, "only once");
        // The place's own pages stay, and anywhere else goes to the browser.
        assert_eq!(going(&at("https://preston.example.com/unfiled"), place, &pending), Going::Stay);
        assert_eq!(going(&at("https://elsewhere.example/"), place, &pending), Going::Outside);
        assert_eq!(going(&at("about:blank"), place, &pending), Going::Stay);
    }

    #[test]
    fn the_places_screens_commands_refuse_while_a_place_is_on_show() {
        assert!(on_places_screen(&Mutex::new(None)).is_ok());
        assert!(on_places_screen(&Mutex::new(Some("https://preston.example.com".into()))).is_err());
        assert!(on_places_screen(&Mutex::new(Some("http://127.0.0.1:9000".into()))).is_err());
    }

    fn forget(origin: &str) -> Forget {
        Forget {
            serial: 1,
            id: origin.into(),
            origin: origin.into(),
            title: "Work".into(),
            remove: false,
            delete: false,
            ask: true,
            since: Instant::now(),
            taken: false,
        }
    }

    #[test]
    fn only_the_places_own_forget_page_takes_its_forget() {
        let at = |u: &str| url::Url::parse(u).unwrap();
        let f = forget("https://preston.example.com");
        let now = Instant::now();
        assert!(f.takeable(&at("https://preston.example.com/desktop/forget"), now));
        assert!(f.takeable(&at("https://preston.example.com/desktop/forget?x=1#y"), now));
        // Another of its pages, another server, another port or scheme of the same host.
        assert!(!f.takeable(&at("https://preston.example.com/"), now));
        assert!(!f.takeable(&at("https://preston.example.com/desktop/forget/more"), now));
        assert!(!f.takeable(&at("https://elsewhere.example/desktop/forget"), now));
        assert!(!f.takeable(&at("https://preston.example.com:8443/desktop/forget"), now));
        assert!(!f.takeable(&at("http://preston.example.com/desktop/forget"), now));
        assert!(!f.takeable(&at("https://preston.example.com.evil.example/desktop/forget"), now));
        // A place on this computer, beside another on the next port.
        let here = forget("http://127.0.0.1:41000");
        assert!(here.takeable(&at("http://127.0.0.1:41000/desktop/forget"), now));
        assert!(!here.takeable(&at("http://127.0.0.1:41001/desktop/forget"), now));
        assert!(!here.takeable(&at("http://localhost:41000/desktop/forget"), now));
    }

    #[test]
    fn a_forget_is_taken_once_in_time_and_answered_by_its_taker() {
        let at = |u: &str| url::Url::parse(u).unwrap();
        let page = at("https://preston.example.com/desktop/forget");
        let mut f = forget("https://preston.example.com");
        assert!(!f.answerable(&page), "nothing to answer before it is taken");
        assert!(!f.takeable(&page, f.since + FORGET_WAIT), "too late");
        assert!(f.takeable(&page, f.since + FORGET_WAIT - Duration::from_secs(1)));
        f.taken = true;
        assert!(!f.takeable(&page, Instant::now()), "only once");
        assert!(f.answerable(&page));
        assert!(!f.answerable(&at("https://preston.example.com/")));
        assert!(!f.answerable(&at("https://elsewhere.example/desktop/forget")));
    }

    #[test]
    fn a_forget_lets_go_of_that_places_cookies_alone() {
        let names = |v: &[&str]| v.iter().map(|s| s.to_string()).collect::<Vec<_>>();
        let here = url::Url::parse("http://127.0.0.1:41000").unwrap();
        let jar = names(&["preston_session_41000", "preston_session_41001", "preston_device", "theirs"]);
        // Places on this computer share 127.0.0.1: each keeps its own session.
        assert_eq!(cookies_to_drop(&here, &jar, true, true), names(&["preston_session_41000"]));
        assert_eq!(cookies_to_drop(&here, &jar, false, true), names(&["preston_session_41000", "preston_device"]));
        assert_eq!(cookies_to_drop(&here, &jar, false, false), names(&["preston_session_41000"]));
        let server = url::Url::parse("https://preston.example.com").unwrap();
        let jar = names(&["preston_session", "preston_device", "preston_session_443", "theirs"]);
        assert_eq!(cookies_to_drop(&server, &jar, false, false), names(&["preston_session", "preston_session_443"]));
        assert_eq!(cookies_to_drop(&server, &jar, false, true), names(&["preston_session", "preston_device", "preston_session_443"]));
        // Another place on the host may hold the plain ones now.
        assert_eq!(cookies_to_drop(&server, &jar, true, true), names(&["preston_session_443"]));
        assert!(cookies_to_drop(&server, &names(&["theirs"]), false, true).is_empty());
    }

    #[test]
    fn a_places_origin_is_its_address_or_its_port_here() {
        assert_eq!(origin_of(&Place::server("https://preston.example.com")).as_deref(), Some("https://preston.example.com"));
        let here = Place { id: "local-ab12".into(), name: None, port: Some(41000), opened: None, copy_to: None };
        assert_eq!(origin_of(&here).as_deref(), Some("http://127.0.0.1:41000"));
        assert_eq!(origin_of(&Place { port: None, ..here }), None, "never started");
    }

    #[test]
    fn a_forget_sends_nothing_to_the_browser() {
        assert_eq!(while_forgetting(Going::Outside, true), Going::Refused);
        assert_eq!(while_forgetting(Going::Stay, true), Going::Stay);
        assert_eq!(while_forgetting(Going::Outside, false), Going::Outside);
    }

    #[test]
    fn a_place_can_only_start_so_many_downloads() {
        let mut started = HashMap::new();
        let start = Instant::now();
        for _ in 0..DOWNLOADS_A_MINUTE {
            assert!(download_allowed(&mut started, "https://a.example", start));
        }
        assert!(!download_allowed(&mut started, "https://a.example", start));
        assert!(download_allowed(&mut started, "https://b.example", start), "each place has its own");
        assert!(download_allowed(&mut started, "https://a.example", start + Duration::from_secs(61)));
    }

    #[test]
    fn a_notification_shows_a_files_name_on_one_line() {
        assert_eq!(clipped("Saved a\r\n\tb\u{2028}c\u{0}d.pdf".into(), NOTICE_TITLE), "Saved a b c d.pdf");
        assert_eq!(clipped("\u{202E}fdp.a\u{202C}\u{FEFF}".into(), NOTICE_TITLE), "fdp.a");
        assert_eq!(clipped("x".repeat(500), NOTICE_TITLE).len(), NOTICE_TITLE);
        // Names in other scripts stay as they are.
        assert_eq!(clipped("Fällig 今日.docx".into(), NOTICE_TITLE), "Fällig 今日.docx");
    }
}
