use std::net::{SocketAddr, TcpStream};
use std::sync::Mutex;
use std::time::Duration;
use tauri::{AppHandle, Manager, State};
use tauri_plugin_shell::{
    process::{CommandChild, CommandEvent},
    ShellExt,
};

#[cfg(feature = "dev-isolation")]
const SERVER_PORT: u16 = 17494;
#[cfg(not(feature = "dev-isolation"))]
const SERVER_PORT: u16 = 17495;

#[derive(Default)]
pub(crate) struct ServerState {
    startup: tokio::sync::Mutex<()>,
    process: Mutex<ServerProcess>,
}

#[derive(Default)]
struct ServerProcess {
    child: Option<CommandChild>,
    quitting: bool,
}

impl ServerState {
    pub(crate) fn shutdown(&self) {
        let child = {
            let mut process = self.process.lock().unwrap();
            process.quitting = true;
            process.child.take()
        };
        if let Some(mut child) = child {
            if let Err(error) = child.write(b"shutdown\n") {
                eprintln!("Could not ask the sidecar to shut down: {error}");
                if let Err(error) = child.kill() {
                    eprintln!("Could not kill the sidecar: {error}");
                }
            }
        }
    }

    fn take_child(&self, pid: u32) -> Option<CommandChild> {
        let mut process = self.process.lock().unwrap();
        if process.child.as_ref().map(CommandChild::pid) == Some(pid) {
            process.child.take()
        } else {
            None
        }
    }
}

fn log_output(event: &CommandEvent) -> bool {
    let (stream, bytes) = match event {
        CommandEvent::Stdout(line) => ("stdout", line),
        CommandEvent::Stderr(line) => ("stderr", line),
        _ => return false,
    };
    let line = String::from_utf8_lossy(bytes);
    println!("Server {stream}: {line}");
    // Uvicorn logs its application startup before binding the port.
    line.contains("Uvicorn running on")
}

#[tauri::command]
pub(crate) async fn start_server(
    app: AppHandle,
    state: State<'_, ServerState>,
    models_dir: Option<String>,
) -> Result<String, String> {
    let _startup = state.startup.lock().await;
    let address = SocketAddr::from(([127, 0, 0, 1], SERVER_PORT));
    let url = format!("http://{address}");
    let (mut output, pid) = {
        let mut process = state.process.lock().unwrap();
        if process.quitting {
            return Err("Voicebox is quitting".into());
        }
        if process.child.is_some() {
            return Ok(url);
        }
        if TcpStream::connect_timeout(&address, Duration::from_millis(250)).is_ok() {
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
                "--host",
                "127.0.0.1",
                "--port",
                &SERVER_PORT.to_string(),
                "--parent-pid",
                &std::process::id().to_string(),
            ]);
        if let Some(dir) = models_dir.filter(|dir| !dir.is_empty()) {
            command = command.env("VOICEBOX_MODELS_DIR", dir);
        }
        let (output, child) = command
            .spawn()
            .map_err(|e| format!("Failed to spawn server: {e}"))?;
        let pid = child.pid();
        process.child = Some(child);
        (output, pid)
    };

    let startup = async {
        while let Some(event) = output.recv().await {
            if log_output(&event) {
                return Ok(());
            }
            if let CommandEvent::Terminated(status) = event {
                return Err(format!("Server exited during startup: {status:?}"));
            }
        }
        Err("Server output closed during startup".into())
    };
    let ready = tokio::time::timeout(Duration::from_secs(120), startup)
        .await
        .unwrap_or_else(|_| Err("Server startup timed out after 120 seconds".into()));
    if let Err(error) = ready {
        if let Some(child) = state.take_child(pid) {
            let _ = child.kill();
        }
        return Err(error);
    }

    tauri::async_runtime::spawn(async move {
        while let Some(event) = output.recv().await {
            log_output(&event);
        }
        app.state::<ServerState>().take_child(pid);
    });
    Ok(url)
}

#[cfg(test)]
mod tests {
    use super::*;
    use tauri::test::{mock_builder, mock_context, noop_assets};

    #[test]
    fn quitting_sends_the_owned_child_its_shutdown_command() {
        let app = mock_builder()
            .plugin(tauri_plugin_shell::init())
            .build(mock_context(noop_assets()))
            .unwrap();
        tauri::async_runtime::block_on(async {
            let state = ServerState::default();
            let (mut output, child) = app
                .shell()
                .command("/bin/sh")
                .args(["-c", r#"IFS= read -r message && [ "$message" = shutdown ]"#])
                .spawn()
                .unwrap();
            state.process.lock().unwrap().child = Some(child);

            state.shutdown();
            let code = tokio::time::timeout(Duration::from_secs(5), async {
                while let Some(event) = output.recv().await {
                    if let CommandEvent::Terminated(status) = event {
                        return status.code;
                    }
                }
                None
            })
            .await
            .expect("child did not exit after shutdown");
            assert_eq!(code, Some(0));

            let process = state.process.lock().unwrap();
            assert!(process.quitting);
            assert!(process.child.is_none());
        });
    }
}
