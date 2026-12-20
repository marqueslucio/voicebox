mod accessibility;
mod clipboard;
mod focus_capture;
#[cfg(desktop)]
mod hotkey_monitor;
mod input_monitoring;
#[cfg(desktop)]
mod key_codes;
mod keyboard_layout;
mod synthetic_keys;

use std::sync::Mutex;
use tauri::{
    command, Emitter, Listener, Manager, PhysicalPosition, RunEvent, State, WebviewUrl,
    WebviewWindowBuilder, WindowEvent,
};
use tauri_plugin_shell::ShellExt;

pub const DICTATE_WINDOW_LABEL: &str = "dictate";
const DICTATE_WINDOW_WIDTH: f64 = 420.0;
const DICTATE_WINDOW_HEIGHT: f64 = 64.0;

/// Create the floating dictate webview hidden. The HotkeyMonitor shows it on
/// chord-start; the frontend hides it when the capture pipeline finishes.
/// Building it at setup avoids a race where the first chord or agent-speech
/// event fires before the webview subscribes to the `dictate:*` events.
#[cfg(desktop)]
fn build_dictate_window(app: &tauri::AppHandle) -> tauri::Result<tauri::WebviewWindow> {
    let window = WebviewWindowBuilder::new(
        app,
        DICTATE_WINDOW_LABEL,
        WebviewUrl::App("?view=dictate".into()),
    )
    .title("Voicebox Dictate")
    .inner_size(DICTATE_WINDOW_WIDTH, DICTATE_WINDOW_HEIGHT)
    .decorations(false)
    .transparent(true)
    .always_on_top(true)
    // Follow the user across macOS Spaces / virtual desktops instead of
    // being pinned to the Space where the window was first created.
    .visible_on_all_workspaces(true)
    .skip_taskbar(true)
    .resizable(false)
    .shadow(false)
    .visible(false)
    .build()?;

    if let Some(monitor) = pill_monitor(&window) {
        window.set_position(pill_position(&monitor))?;
    }

    Ok(window)
}

/// Fraction of the monitor height kept as padding between the pill and
/// the bottom screen edge.
#[cfg(desktop)]
const PILL_BOTTOM_MARGIN_FRAC: f64 = 0.05;

/// Monitor the pill should appear on: the one under the cursor — the
/// user's locus of attention when the chord fires — falling back to the
/// window's monitor, then the primary. The pill parks at
/// (-10_000, -10_000) between cycles, so `current_monitor()` alone is
/// usually `None`; before this helper everything collapsed to the primary
/// monitor, which computed the position against the wrong display's
/// bounds on multi-monitor setups and dropped the pill at a seemingly
/// random spot.
#[cfg(desktop)]
pub(crate) fn pill_monitor(window: &tauri::WebviewWindow) -> Option<tauri::Monitor> {
    let app = window.app_handle();
    if let Ok(pos) = app.cursor_position() {
        if let Ok(Some(monitor)) = app.monitor_from_point(pos.x, pos.y) {
            return Some(monitor);
        }
    }
    window
        .current_monitor()
        .ok()
        .flatten()
        .or_else(|| window.primary_monitor().ok().flatten())
}

/// Where the dictate pill sits: horizontally centered, near the bottom of
/// the monitor with a small margin. Shared by every code path that
/// repositions the pill so recording, agent speech, and rebuilds all land
/// on the same spot.
///
/// Computed and applied in LOGICAL coordinates. Physical positions are
/// ambiguous across monitors with different scale factors: tao converts a
/// `PhysicalPosition` to points using the *window's* current scale, so a
/// pill parked near the built-in Retina display (scale 2) targeting an
/// external scale-1 monitor got every coordinate halved — landing
/// left-of-center at mid-height instead of bottom-center. macOS global
/// screen space is natively in points, so logical coordinates derived
/// from the target monitor's own scale factor are exact. The window size
/// is the logical `DICTATE_WINDOW_*` constants — the pill is undecorated,
/// so inner == outer.
#[cfg(desktop)]
pub(crate) fn pill_position(monitor: &tauri::Monitor) -> tauri::LogicalPosition<f64> {
    let scale = monitor.scale_factor();
    let pos = monitor.position().to_logical::<f64>(scale);
    let size = monitor.size().to_logical::<f64>(scale);
    let x = pos.x + (size.width - DICTATE_WINDOW_WIDTH) / 2.0;
    let y = pos.y + size.height - DICTATE_WINDOW_HEIGHT - size.height * PILL_BOTTOM_MARGIN_FRAC;
    tauri::LogicalPosition::new(x, y)
}

/// Restore the main window from the menu-bar tray: bring the Dock icon
/// back (Regular activation policy), then show and focus the window.
#[cfg(desktop)]
fn show_main_window(app: &tauri::AppHandle) {
    #[cfg(target_os = "macos")]
    let _ = app.set_activation_policy(tauri::ActivationPolicy::Regular);
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.set_focus();
    }
}

#[cfg(desktop)]
pub fn ensure_dictate_window(app: &tauri::AppHandle) {
    if app.get_webview_window(DICTATE_WINDOW_LABEL).is_none() {
        if let Err(e) = build_dictate_window(app) {
            eprintln!("ensure_dictate_window: failed to build pill: {e}");
        }
    }
}

#[cfg(feature = "dev-isolation")]
pub(crate) const SERVER_PORT: u16 = 17494;
#[cfg(not(feature = "dev-isolation"))]
pub(crate) const SERVER_PORT: u16 = 17495;

struct ServerState {
    child: Mutex<Option<tauri_plugin_shell::process::CommandChild>>,
    lifecycle: tokio::sync::Mutex<()>,
    keep_running_on_close: Mutex<bool>,
    models_dir: Mutex<Option<String>>,
    remote: Mutex<bool>,
}

fn stop_owned_server(state: &ServerState) -> Result<(), String> {
    if let Some(mut child) = state.child.lock().unwrap().take() {
        child
            .write(b"shutdown\n")
            .map_err(|e| format!("Failed to stop server: {e}"))?;
    }
    Ok(())
}

fn emit_server_log(
    app: &tauri::AppHandle,
    event: &tauri_plugin_shell::process::CommandEvent,
) -> bool {
    use tauri_plugin_shell::process::CommandEvent;
    let (stream, bytes) = match event {
        CommandEvent::Stdout(line) => ("stdout", line),
        CommandEvent::Stderr(line) => ("stderr", line),
        _ => return false,
    };
    let line = String::from_utf8_lossy(bytes);
    println!("Server {stream}: {line}");
    let _ = app.emit(
        "server-log",
        serde_json::json!({"stream": stream, "line": line.trim_end()}),
    );
    // Startup complete precedes binding the port; only the listening signal is ready.
    line.contains("Uvicorn running on")
}

fn is_server_port_open() -> bool {
    std::net::TcpStream::connect_timeout(
        &format!("127.0.0.1:{SERVER_PORT}").parse().unwrap(),
        std::time::Duration::from_millis(250),
    )
    .is_ok()
}

async fn launch_server(
    app: tauri::AppHandle,
    state: &ServerState,
    remote: Option<bool>,
    models_dir: Option<String>,
) -> Result<String, String> {
    if let Some(dir) = models_dir {
        *state.models_dir.lock().unwrap() = if dir.is_empty() { None } else { Some(dir) };
    }
    if let Some(remote) = remote {
        *state.remote.lock().unwrap() = remote;
    }
    let url = format!("http://127.0.0.1:{SERVER_PORT}");
    if state.child.lock().unwrap().is_some() {
        return Ok(url);
    }
    if is_server_port_open() {
        return Err(format!(
            "Port {SERVER_PORT} is already in use. Close the application using it and retry."
        ));
    }
    let data_dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    std::fs::create_dir_all(&data_dir).map_err(|e| e.to_string())?;
    let mut command = app
        .shell()
        .sidecar("voicebox-server")
        .map_err(|e| e.to_string())?
        .args([
            "--data-dir",
            &data_dir.to_string_lossy(),
            "--port",
            &SERVER_PORT.to_string(),
            "--parent-pid",
            &std::process::id().to_string(),
        ]);
    if *state.remote.lock().unwrap() {
        command = command.args(["--host", "0.0.0.0"]);
    }
    if let Some(dir) = state.models_dir.lock().unwrap().as_ref() {
        command = command.env("VOICEBOX_MODELS_DIR", dir);
    }
    let (mut rx, child) = command
        .spawn()
        .map_err(|e| format!("Failed to spawn server: {e}"))?;
    let pid = child.pid();
    *state.child.lock().unwrap() = Some(child);
    let startup = async {
        while let Some(event) = rx.recv().await {
            if emit_server_log(&app, &event) {
                return Ok(());
            }
            if let tauri_plugin_shell::process::CommandEvent::Terminated(status) = event {
                return Err(format!("Server exited during startup: {status:?}"));
            }
        }
        Err("Server output closed during startup".into())
    };
    match tokio::time::timeout(std::time::Duration::from_secs(120), startup).await {
        Ok(Ok(())) => {}
        result => {
            let error = match result {
                Ok(Err(e)) => e,
                _ => "Server startup timed out after 120 seconds".into(),
            };
            let _ = stop_owned_server(state);
            return Err(error);
        }
    }
    tauri::async_runtime::spawn(async move {
        while let Some(event) = rx.recv().await {
            emit_server_log(&app, &event);
        }
        let state = app.state::<ServerState>();
        let mut child = state.child.lock().unwrap();
        if child.as_ref().map(|c| c.pid()) == Some(pid) {
            child.take();
        }
    });
    Ok(url)
}

#[command]
async fn start_server(
    app: tauri::AppHandle,
    state: State<'_, ServerState>,
    remote: Option<bool>,
    models_dir: Option<String>,
) -> Result<String, String> {
    let _guard = state.lifecycle.lock().await;
    launch_server(app, &state, remote, models_dir).await
}

#[command]
async fn stop_server(state: State<'_, ServerState>) -> Result<(), String> {
    let _guard = state.lifecycle.lock().await;
    stop_owned_server(&state)
}

#[command]
async fn restart_server(
    app: tauri::AppHandle,
    state: State<'_, ServerState>,
    models_dir: Option<String>,
) -> Result<String, String> {
    let _guard = state.lifecycle.lock().await;
    stop_owned_server(&state)?;
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(10);
    while is_server_port_open() {
        if std::time::Instant::now() >= deadline {
            return Err("Server port was not released within 10 seconds".into());
        }
        tokio::time::sleep(std::time::Duration::from_millis(100)).await;
    }
    launch_server(app, &state, None, models_dir).await
}

#[command]
fn set_keep_server_running(state: State<'_, ServerState>, keep_running: bool) {
    *state.keep_running_on_close.lock().unwrap() = keep_running;
}

/// Identifier of the Voicebox app itself — used to short-circuit auto-paste
/// when the user fires a chord while focus was inside one of our own
/// windows. Paste into Voicebox-internal targets is step 6 territory and
/// goes through a different (JS-side) injection path.
///
/// Value matches what `focus_capture::capture_focus` writes into
/// `FocusSnapshot::bundle_id` on the current platform — reverse-DNS bundle
/// id on macOS, lowercased exe basename on Windows/Linux.
#[cfg(target_os = "macos")]
const VOICEBOX_BUNDLE_ID: &str = "sh.voicebox.app";

/// Milliseconds to wait between activating the target app and firing the
/// synthetic ⌘V, giving AppKit time to finish re-ordering windows and
/// restoring its last-focused field.
const POST_ACTIVATE_SETTLE_MS: u64 = 120;

/// Reports whether the process currently has macOS Accessibility trust.
/// Used by the settings UI and the paste debug harness to decide whether
/// synthetic key events will actually land.
#[command]
fn check_accessibility_permission() -> bool {
    accessibility::is_trusted()
}

/// Reports whether the process can observe global keyboard events. Read by
/// the Captures settings UI to surface a "missing — open Settings" hint
/// beside the hotkey toggle. No prompt side-effect.
#[command]
fn check_input_monitoring_permission() -> bool {
    input_monitoring::is_trusted()
}

#[command]
fn request_input_monitoring_permission() -> bool {
    input_monitoring::request()
}

/// Holds the lazily-spawned global hotkey monitor. The monitor is `None`
/// until the user opts in via the Captures settings toggle — that opt-in is
/// what triggers the macOS Input Monitoring TCC prompt, so a fresh-install
/// user who never enables the hotkey never sees the prompt.
///
/// Disabling the hotkey clears the monitor's internal `ChordMatcher` so
/// keytap's event tap is released while Tauri still owns this `HotkeyState`
/// for the rest of the process. A subsequent enable re-arms without
/// re-prompting for the Input Monitoring permission.
#[cfg(desktop)]
#[derive(Default)]
pub struct HotkeyState {
    monitor: Mutex<Option<hotkey_monitor::HotkeyMonitor>>,
}

#[cfg(desktop)]
fn build_chord_bindings(
    push_to_talk: &[String],
    toggle_to_talk: &[String],
) -> Result<hotkey_monitor::Bindings, String> {
    use hotkey_monitor::{Bindings, ChordAction};
    use keytap::Key;
    use std::collections::HashSet;

    fn build_chord(name: &str, names: &[String]) -> Result<HashSet<Key>, String> {
        if names.is_empty() {
            return Err(format!("{name} chord must have at least one key"));
        }
        let mut chord = HashSet::new();
        for raw in names {
            let key = key_codes::key_from_str(raw)
                .ok_or_else(|| format!("Unsupported key in {name} chord: {raw}"))?;
            chord.insert(key);
        }
        Ok(chord)
    }

    let push_chord = build_chord("push-to-talk", push_to_talk)?;
    let toggle_chord = build_chord("toggle-to-talk", toggle_to_talk)?;

    if push_chord == toggle_chord {
        return Err("Push-to-talk and toggle-to-talk chords must be different".into());
    }
    let mut bindings = Bindings::new();
    bindings.insert(ChordAction::PushToTalk, push_chord);
    bindings.insert(ChordAction::ToggleToTalk, toggle_chord);
    Ok(bindings)
}

/// Spawn the global hotkey monitor on first call; subsequent calls just push
/// the new bindings into the existing monitor. Idempotent on purpose — the
/// frontend invokes this both at startup (when `capture_settings.hotkey_enabled`
/// is true) and from the settings toggle.
///
/// Requires existing Input Monitoring trust. The settings toggle explicitly
/// invokes `request_input_monitoring_permission` when the user enables it.
#[cfg(desktop)]
#[command]
async fn enable_hotkey(
    app: tauri::AppHandle,
    state: State<'_, HotkeyState>,
    push_to_talk: Vec<String>,
    toggle_to_talk: Vec<String>,
) -> Result<(), String> {
    let bindings = build_chord_bindings(&push_to_talk, &toggle_to_talk)?;

    if !input_monitoring::is_trusted() {
        return Err("Input Monitoring permission required for global shortcuts.".into());
    }

    // The dictate pill webview must exist before the first chord fires so it
    // can subscribe to `dictate:start`. Build it here (idempotent — Tauri
    // returns the existing window when one with this label already exists).
    if app.get_webview_window(DICTATE_WINDOW_LABEL).is_none() {
        build_dictate_window(&app).map_err(|e| e.to_string())?;
    }

    let mut slot = state.monitor.lock().map_err(|e| e.to_string())?;
    match slot.as_mut() {
        Some(monitor) => monitor.update_bindings(bindings)?,
        None => {
            *slot = Some(hotkey_monitor::HotkeyMonitor::spawn(app, bindings)?);
        }
    }
    Ok(())
}

/// Quiet the global hotkey. Tears down the `ChordMatcher` (which stops
/// keytap's chord worker and closes the OS event tap) but keeps the
/// `HotkeyMonitor` handle around so a subsequent `enable_hotkey` re-arms
/// without re-prompting for Input Monitoring permission.
#[cfg(desktop)]
#[command]
async fn disable_hotkey(state: State<'_, HotkeyState>) -> Result<(), String> {
    let mut slot = state.monitor.lock().map_err(|e| e.to_string())?;
    if let Some(monitor) = slot.as_mut() {
        monitor.update_bindings(hotkey_monitor::Bindings::new())?;
    }
    Ok(())
}

/// Push a new chord configuration into the running `HotkeyMonitor`. Called
/// by the chord-picker UI when the user edits the chord. No-ops when the
/// monitor isn't spawned — the picker is gated behind the enable toggle, so
/// this can only happen if the frontend races; the next `enable_hotkey` will
/// pick up the saved chords.
///
/// Returns an error when a key name doesn't map to a `keytap::Key`, so the
/// picker UI can surface "this key isn't supported" instead of silently
/// dropping it from the chord.
#[cfg(desktop)]
#[command]
async fn update_chord_bindings(
    state: State<'_, HotkeyState>,
    push_to_talk: Vec<String>,
    toggle_to_talk: Vec<String>,
) -> Result<(), String> {
    let bindings = build_chord_bindings(&push_to_talk, &toggle_to_talk)?;
    let mut slot = state.monitor.lock().map_err(|e| e.to_string())?;
    if let Some(monitor) = slot.as_mut() {
        monitor.update_bindings(bindings)?;
    }
    Ok(())
}

/// Open the Privacy & Security → Accessibility pane in System Settings so
/// the user can grant the permission. The URL scheme is stable across
/// macOS 10.14–15; no-op on other platforms.
#[command]
fn open_accessibility_settings(app: tauri::AppHandle) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        let url = "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility";
        app.shell()
            .open(url, None)
            .map_err(|e| format!("Failed to open Accessibility settings: {e}"))?;
        Ok(())
    }
}

/// Open the Privacy & Security → Input Monitoring pane in System Settings.
/// Used by the Captures settings UI when the toggle is on but the grant
/// is missing, so the user can flip the system toggle without hunting.
#[command]
fn open_input_monitoring_settings(app: tauri::AppHandle) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        let url = "x-apple.systempreferences:com.apple.preference.security?Privacy_ListenEvent";
        app.shell()
            .open(url, None)
            .map_err(|e| format!("Failed to open Input Monitoring settings: {e}"))?;
        Ok(())
    }
}

/// Copy every completed dictation first, then optionally paste it into the
/// previously focused application. A failed activation or paste must never
/// remove the transcript from the clipboard.
#[command]
async fn paste_final_text(
    text: String,
    focus: Option<focus_capture::FocusSnapshot>,
    allow_auto_paste: bool,
) -> Result<bool, String> {
    let clipboard_count = clipboard::write_text(&text)?;
    let Some(focus) = focus else { return Ok(false) };
    if !allow_auto_paste || focus.bundle_id.as_deref() == Some(VOICEBOX_BUNDLE_ID) {
        return Ok(false);
    }
    if !accessibility::is_trusted() {
        return Err(
            "Accessibility permission required for auto-paste. Open System Settings → Privacy & Security → Accessibility and enable Voicebox."
                .into(),
        );
    }
    focus_capture::activate_pid(focus.pid)?;
    tokio::time::sleep(std::time::Duration::from_millis(POST_ACTIVATE_SETTLE_MS)).await;
    if focus_capture::capture_focus()?.pid != focus.pid {
        return Err("Focus changed. The transcript is on the clipboard.".into());
    }
    if clipboard::change_count()? != clipboard_count {
        return Err("Clipboard changed. Copy the transcript from History.".into());
    }
    synthetic_keys::send_paste()?;
    Ok(true)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_shell::init())
        .manage(ServerState {
            child: Mutex::new(None),
            lifecycle: tokio::sync::Mutex::new(()),
            keep_running_on_close: Mutex::new(false),
            models_dir: Mutex::new(None),
            remote: Mutex::new(false),
        })
        .setup(|app| {
            #[cfg(desktop)]
            {
                // Menu-bar tray: closing the main window hides the app to
                // the tray (no Dock icon) instead of quitting — server and
                // global hotkey keep running, so dictation works without
                // the window. Left click or "Open" restores the window.
                {
                    use tauri::menu::{MenuBuilder, MenuItemBuilder};
                    use tauri::tray::{
                        MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent,
                    };

                    let open_item = MenuItemBuilder::with_id("open", "Open Voicebox").build(app)?;
                    let quit_item = MenuItemBuilder::with_id("quit", "Quit Voicebox").build(app)?;
                    let menu = MenuBuilder::new(app)
                        .item(&open_item)
                        .item(&quit_item)
                        .build()?;

                    TrayIconBuilder::with_id("voicebox-tray")
                        .icon(
                            app.default_window_icon()
                                .cloned()
                                .expect("bundled app icon missing"),
                        )
                        // Render as a template image: macOS draws the icon's
                        // alpha channel monochrome, adapting to light/dark
                        // menu bars. The colored app icon reads as mid-gray
                        // and disappears against a dark menu bar otherwise.
                        .icon_as_template(true)
                        .tooltip("Voicebox")
                        .menu(&menu)
                        .show_menu_on_left_click(false)
                        .on_menu_event(|app, event| match event.id().as_ref() {
                            "open" => show_main_window(app),
                            "quit" => app.exit(0),
                            _ => {}
                        })
                        .on_tray_icon_event(|tray, event| {
                            if let TrayIconEvent::Click {
                                button: MouseButton::Left,
                                button_state: MouseButtonState::Up,
                                ..
                            } = event
                            {
                                show_main_window(tray.app_handle());
                            }
                        })
                        .build(app)?;
                }

                // Resolve the active keyboard layout's V keycode now, on
                // the main thread, and register an observer for layout
                // changes. The synthetic-paste hot path then only reads an
                // atomic. See keyboard_layout.rs for why this matters
                // (Cmd+V is matched by translated character, not keycode,
                // so QWERTY keycode 9 produces Cmd+. on Dvorak).
                keyboard_layout::init();

                // HotkeyMonitor is spawned lazily via the `enable_hotkey`
                // command — see HotkeyState. The hidden dictate webview is
                // safe to build up front because it does not create the global
                // keyboard tap or trigger the macOS Input Monitoring prompt.
                app.manage(HotkeyState::default());

                // The frontend emits `dictate:hide` whenever the pill cycle
                // finishes (rest-fade → hidden). `hide()` alone has been
                // unreliable for transparent always-on-top windows on macOS
                // — the NSWindow lingers as an invisible click target that
                // steals focus to the Voicebox app when the user clicks
                // where it used to be. Park the window off-screen and mark
                // it click-through as well, so even if `hide()` no-ops the
                // user sees and interacts with nothing.
                let handle_for_hide = app.handle().clone();
                app.handle().listen("dictate:hide", move |_event| {
                    if let Some(window) = handle_for_hide.get_webview_window(DICTATE_WINDOW_LABEL) {
                        // Skip on Linux: aborts if the window was never realized
                        // (see show_dictate_window).
                        #[cfg(not(target_os = "linux"))]
                        let _ = window.set_ignore_cursor_events(true);
                        let _ = window.set_position(PhysicalPosition::new(-10_000, -10_000));
                        let _ = window.hide();
                    }
                });

                ensure_dictate_window(app.handle());
            }

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            start_server,
            stop_server,
            restart_server,
            set_keep_server_running,
            check_accessibility_permission,
            check_input_monitoring_permission,
            request_input_monitoring_permission,
            open_accessibility_settings,
            open_input_monitoring_settings,
            paste_final_text,
            enable_hotkey,
            disable_hotkey,
            update_chord_bindings
        ])
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                // Closing the main window hides the app to the menu-bar
                // tray instead of quitting: prevent the close, hide the
                // window, and drop the Dock icon (Accessory policy). The
                // sidecar server and the global hotkey keep running, so
                // dictation stays available. A real quit goes through the
                // tray's "Quit" or Cmd+Q, where RunEvent::Exit handles the
                // server shutdown / keep-running logic. This replaced the
                // old frontend close-handshake ("window-close-requested" /
                // "window-close-allowed"), which is unreachable now that
                // the X button never actually closes.
                if window.label() == "main" {
                    api.prevent_close();
                    let _ = window.hide();
                    #[cfg(target_os = "macos")]
                    let _ = window
                        .app_handle()
                        .set_activation_policy(tauri::ActivationPolicy::Accessory);
                }
            }
        })
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|app, event| {
            let _ = &app; // used on unix
            match &event {
                // macOS sends Reopen when the running app is activated
                // again — Spotlight launch, Dock click, `open -a`. With the
                // main window hidden to the tray this is the user's "bring
                // it back" gesture, so restore window + Dock icon.
                #[cfg(target_os = "macos")]
                RunEvent::Reopen { .. } => {
                    show_main_window(app);
                }
                RunEvent::Exit => {
                    let state = app.state::<ServerState>();
                    let keep_running = *state.keep_running_on_close.lock().unwrap();
                    if keep_running {
                        if let Some(child) = state.child.lock().unwrap().as_mut() {
                            if let Err(error) = child.write(b"keep-running\n") {
                                eprintln!("Could not keep server running: {error}");
                            }
                        }
                    } else if let Err(error) = stop_owned_server(&state) {
                        eprintln!("{error}");
                    }
                }
                RunEvent::ExitRequested { api, .. } => {
                    println!("RunEvent::ExitRequested received");
                    // Don't prevent exit, just log it
                    let _ = api;
                }
                _ => {}
            }
        });
}

fn main() {
    run();
}

#[cfg(test)]
mod tests {
    use super::build_chord_bindings;

    fn keys(names: &[&str]) -> Vec<String> {
        names.iter().map(|name| (*name).to_owned()).collect()
    }

    #[test]
    fn rejects_identical_chords_in_different_order() {
        assert!(build_chord_bindings(
            &keys(&["MetaRight", "AltRight"]),
            &keys(&["AltRight", "MetaRight"]),
        )
        .is_err());
    }

    #[test]
    fn rejects_empty_chords() {
        assert!(build_chord_bindings(&[], &keys(&["Space"])).is_err());
        assert!(build_chord_bindings(&keys(&["Space"]), &[]).is_err());
    }

    #[test]
    fn rejects_unknown_keys() {
        assert!(build_chord_bindings(&keys(&["Unknown"]), &keys(&["Space"])).is_err());
    }

    #[test]
    fn accepts_distinct_valid_chords() {
        assert!(
            build_chord_bindings(&keys(&["MetaRight"]), &keys(&["MetaRight", "AltRight"]),).is_ok()
        );
    }
}
