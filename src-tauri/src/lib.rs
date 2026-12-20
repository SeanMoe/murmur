mod ptt;

use tauri::{webview::NewWindowResponse, window::Color, WebviewUrl, WebviewWindowBuilder};

fn is_allowed_popup_url(url: &tauri::Url) -> bool {
    let raw = url.as_str();
    if raw == "about:blank" || url.scheme() == "about" {
        return true;
    }
    match (url.scheme(), url.host_str()) {
        ("http", Some("tauri.localhost" | "localhost" | "127.0.0.1")) => true,
        ("https", Some(host)) => {
            host == "tauri.localhost"
                || host == "accounts.google.com"
                || host.ends_with(".google.com")
                || host == "google.com"
                || host.ends_with(".googleapis.com")
                || host.ends_with(".firebaseapp.com")
                || host.ends_with(".web.app")
                || host.ends_with(".gstatic.com")
        }
        _ => false,
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .manage(ptt::PttState::default())
        .invoke_handler(tauri::generate_handler![
            ptt::set_ptt_binding,
            ptt::get_ptt_status,
        ])
        .setup(|app| {
            ptt::spawn_listener(app.handle().clone());

            WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
                .title("Murmur")
                .inner_size(1280.0, 800.0)
                .min_inner_size(820.0, 560.0)
                .center()
                .background_color(Color(0x16, 0x15, 0x14, 0xFF))
                .on_new_window(|url, _features| {
                    if is_allowed_popup_url(&url) {
                        NewWindowResponse::Allow
                    } else {
                        NewWindowResponse::Deny
                    }
                })
                .build()?;

            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running Murmur desktop application");
}
