// The commands the app has, named so that a capability can allow each one: pages from
// a place get only those in `allow_place` (src/main.rs), and the app's own start page
// those in capabilities/start.json.
fn main() {
    tauri_build::try_build(
        tauri_build::Attributes::new().app_manifest(tauri_build::AppManifest::new().commands(&[
            "places_list",
            "place_status",
            "connect_server",
            "cancel_connect",
            "add_local",
            "open_place",
            "rename_place",
            "sign_out_place",
            "forget_place",
            "show_folder",
            "set_open_last",
            "set_updates",
            "desktop_take_sign_in",
            "desktop_take_forget",
            "desktop_forgot",
            "desktop_take_quick",
            "desktop_settings",
            "desktop_set_quick_keys",
            "desktop_set_keep_running",
            "desktop_open_note",
            "desktop_on_top",
            "desktop_copy",
            "move_look",
            "move_start",
            "move_status",
            "move_end",
            "smoke_report",
        ])),
    )
    .expect("building the app");
}
