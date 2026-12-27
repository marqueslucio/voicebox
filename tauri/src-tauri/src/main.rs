mod accessibility;
mod clipboard;
mod focus_capture;
mod hotkey_monitor;
mod input_monitoring;
mod key_codes;
mod keyboard_layout;
mod server;
mod synthetic_keys;

use std::sync::Mutex;
use tauri::{
    command, Listener, Manager, PhysicalPosition, RunEvent, State, WebviewUrl,
    WebviewWindowBuilder, WindowEvent,
};
use tauri_plugin_shell::ShellExt;

pub const DICTATE_WINDOW_LABEL: &str = "dictate";
const DICTATE_WINDOW_WIDTH: f64 = 420.0;
const DICTATE_WINDOW_HEIGHT: f64 = 64.0;

/// Create the floating dictate webview hidden. The HotkeyMonitor shows it on
/// chord-start; the frontend hides it after capture. Build it at setup so
/// the frontend can listen before the first shortcut.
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
const PILL_BOTTOM_MARGIN_FRAC: f64 = 0.05;

/// Prefer the cursor's monitor because the hidden pill is parked off-screen.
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

/// Convert using the target monitor's scale; physical positioning uses the
/// window's current scale, which can differ on a mixed-DPI setup.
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
fn show_main_window(app: &tauri::AppHandle) {
    let _ = app.set_activation_policy(tauri::ActivationPolicy::Regular);
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.set_focus();
    }
}

/// Milliseconds to wait between activating the target app and firing the
/// synthetic ⌘V, giving AppKit time to finish re-ordering windows and
/// restoring its last-focused field.
const POST_ACTIVATE_SETTLE_MS: u64 = 120;

/// Reports whether the process currently has macOS Accessibility trust.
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

// Creating the event tap requires existing Input Monitoring trust. Only the
// explicit request command may prompt.
#[derive(Default)]
struct HotkeyState(Mutex<Option<hotkey_monitor::HotkeyMonitor>>);

#[command]
async fn enable_hotkey(
    app: tauri::AppHandle,
    state: State<'_, HotkeyState>,
    push_to_talk: Vec<String>,
    toggle_to_talk: Vec<String>,
) -> Result<(), String> {
    let bindings = hotkey_monitor::Bindings::parse(&push_to_talk, &toggle_to_talk)?;
    if !input_monitoring::is_trusted() {
        return Err("Input Monitoring permission required for global shortcuts.".into());
    }
    if app.get_webview_window(DICTATE_WINDOW_LABEL).is_none() {
        build_dictate_window(&app).map_err(|e| e.to_string())?;
    }

    let mut slot = state.0.lock().map_err(|e| e.to_string())?;
    if slot
        .as_ref()
        .is_some_and(|monitor| monitor.is_running(&bindings))
    {
        return Ok(());
    }
    drop(slot.take());
    *slot = Some(hotkey_monitor::HotkeyMonitor::spawn(app, bindings)?);
    Ok(())
}

#[command]
async fn disable_hotkey(state: State<'_, HotkeyState>) -> Result<(), String> {
    let mut slot = state.0.lock().map_err(|e| e.to_string())?;
    drop(slot.take());
    Ok(())
}

#[command]
#[allow(deprecated)]
fn open_accessibility_settings(app: tauri::AppHandle) -> Result<(), String> {
    let url = "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility";
    app.shell()
        .open(url, None)
        .map_err(|e| format!("Failed to open Accessibility settings: {e}"))
}

#[command]
#[allow(deprecated)]
fn open_input_monitoring_settings(app: tauri::AppHandle) -> Result<(), String> {
    let url = "x-apple.systempreferences:com.apple.preference.security?Privacy_ListenEvent";
    app.shell()
        .open(url, None)
        .map_err(|e| format!("Failed to open Input Monitoring settings: {e}"))
}

/// Copy every completed dictation first, then optionally paste it into the
/// previously focused application. A failed activation or paste must never
/// remove the transcript from the clipboard.
#[command]
async fn paste_final_text(
    app: tauri::AppHandle,
    text: String,
    focus: Option<focus_capture::FocusSnapshot>,
    allow_auto_paste: bool,
) -> Result<bool, String> {
    let clipboard_count = clipboard::write_text(&text)?;
    let Some(focus) = focus else { return Ok(false) };
    if !allow_auto_paste
        || u32::try_from(focus.pid).ok() == Some(std::process::id())
        || focus.bundle_id.as_deref() == Some(app.config().identifier.as_str())
    {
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
    if !focus.matches(&focus_capture::capture_focus()?) {
        return Err("Focus changed. The transcript is on the clipboard.".into());
    }
    if clipboard::change_count()? != clipboard_count {
        return Err("Clipboard changed. Copy the transcript from History.".into());
    }
    synthetic_keys::send_paste()?;
    Ok(true)
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_shell::init())
        .manage(server::ServerState::default())
        .manage(HotkeyState::default())
        .setup(|app| {
            use tauri::menu::{MenuBuilder, MenuItemBuilder};
            use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};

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

            keyboard_layout::init();

            // Transparent windows may still intercept clicks after hide().
            let handle = app.handle().clone();
            app.listen("dictate:hide", move |_| {
                if let Some(window) = handle.get_webview_window(DICTATE_WINDOW_LABEL) {
                    let _ = window.set_ignore_cursor_events(true);
                    let _ = window.set_position(PhysicalPosition::new(-10_000, -10_000));
                    let _ = window.hide();
                }
            });
            if let Err(error) = build_dictate_window(app.handle()) {
                eprintln!("Failed to build dictation pill: {error}");
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            server::start_server,
            check_accessibility_permission,
            check_input_monitoring_permission,
            request_input_monitoring_permission,
            open_accessibility_settings,
            open_input_monitoring_settings,
            paste_final_text,
            enable_hotkey,
            disable_hotkey
        ])
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                // Keep shortcuts and the sidecar available from the menu bar.
                if window.label() == "main" {
                    api.prevent_close();
                    let _ = window.hide();
                    let _ = window
                        .app_handle()
                        .set_activation_policy(tauri::ActivationPolicy::Accessory);
                }
            }
        })
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|app, event| match event {
            RunEvent::Reopen { .. } => show_main_window(app),
            RunEvent::Exit => app.state::<server::ServerState>().shutdown(),
            _ => {}
        });
}
