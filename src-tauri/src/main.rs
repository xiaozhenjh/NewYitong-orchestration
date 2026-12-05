#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use serde::Serialize;
use tauri::Manager;

#[derive(Serialize, Clone)]
struct LaunchArgs {
    mode: Option<String>,
    server: Option<String>,
    project: Option<String>,
    fullscreen: bool,
}

fn parse_launch_args() -> LaunchArgs {
    let mut mode: Option<String> = None;
    let mut server: Option<String> = None;
    let mut project: Option<String> = None;
    let mut fullscreen = false;

    let args: Vec<String> = std::env::args().collect();
    let mut i = 1;
    while i < args.len() {
        let arg = &args[i];
        if let Some(val) = arg.strip_prefix("--mode=") {
            mode = Some(val.to_string());
        } else if arg == "--mode" && i + 1 < args.len() {
            mode = Some(args[i + 1].clone());
            i += 1;
        } else if arg == "--screen" {
            mode = Some("screen".to_string());
        } else if arg == "--director" {
            mode = Some("director".to_string());
        } else if let Some(val) = arg.strip_prefix("--server=") {
            server = Some(val.to_string());
        } else if arg == "--server" && i + 1 < args.len() {
            server = Some(args[i + 1].clone());
            i += 1;
        } else if let Some(val) = arg.strip_prefix("--project=") {
            project = Some(val.to_string());
        } else if arg == "--project" && i + 1 < args.len() {
            project = Some(args[i + 1].clone());
            i += 1;
        } else if arg == "--fullscreen" || arg == "-f" {
            fullscreen = true;
        }
        i += 1;
    }

    LaunchArgs {
        mode,
        server,
        project,
        fullscreen,
    }
}

#[tauri::command]
fn get_launch_args() -> LaunchArgs {
    parse_launch_args()
}

fn main() {
    let initial = parse_launch_args();
    tauri::Builder::default()
        .setup(move |app| {
            if initial.fullscreen {
                if let Some(window) = app.get_webview_window("main") {
                    let _ = window.set_fullscreen(true);
                }
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![get_launch_args])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
