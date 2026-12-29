mod ptt;

use tauri::{webview::NewWindowResponse, window::Color, WebviewUrl, WebviewWindowBuilder};

#[tauri::command]
fn open_external_url(url: String) -> Result<(), String> {
    let parsed = tauri::Url::parse(url.trim()).map_err(|_| "Invalid URL".to_string())?;
    if (parsed.scheme() != "http" && parsed.scheme() != "https") || parsed.host_str().is_none() {
        return Err("Only http:// and https:// URLs are allowed".to_string());
    }
    let target = parsed.as_str();

    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        std::process::Command::new("rundll32")
            .args(["url.dll,FileProtocolHandler", target])
            .creation_flags(CREATE_NO_WINDOW)
            .spawn()
            .map_err(|e| format!("Failed to open browser: {e}"))?;
    }

    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg(target)
            .spawn()
            .map_err(|e| format!("Failed to open browser: {e}"))?;
    }

    #[cfg(all(unix, not(target_os = "macos")))]
    {
        std::process::Command::new("xdg-open")
            .arg(target)
            .spawn()
            .map_err(|e| format!("Failed to open browser: {e}"))?;
    }

    Ok(())
}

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

#[cfg(windows)]
fn configure_windows_media_permissions(window: &tauri::WebviewWindow) {
    use webview2_com::{
        take_pwstr,
        Microsoft::Web::WebView2::Win32::{
            COREWEBVIEW2_PERMISSION_KIND, COREWEBVIEW2_PERMISSION_KIND_AUTOPLAY,
            COREWEBVIEW2_PERMISSION_KIND_CAMERA, COREWEBVIEW2_PERMISSION_KIND_MICROPHONE,
            COREWEBVIEW2_PERMISSION_STATE_ALLOW,
        },
        PermissionRequestedEventHandler,
    };
    use windows_core::PWSTR;

    let _ = window.with_webview(|platform_webview| unsafe {
        let Ok(core) = platform_webview.controller().CoreWebView2() else {
            return;
        };
        let mut token: i64 = 0;
        let handler = PermissionRequestedEventHandler::create(Box::new(|_, args| {
            let Some(args) = args else {
                return Ok(());
            };
            let mut kind = COREWEBVIEW2_PERMISSION_KIND::default();
            args.PermissionKind(&mut kind)?;
            if kind == COREWEBVIEW2_PERMISSION_KIND_MICROPHONE
                || kind == COREWEBVIEW2_PERMISSION_KIND_CAMERA
                || kind == COREWEBVIEW2_PERMISSION_KIND_AUTOPLAY
            {
                let mut uri_ptr = PWSTR::null();
                args.Uri(&mut uri_ptr)?;
                let uri = take_pwstr(uri_ptr);
                if uri.starts_with("http://tauri.localhost")
                    || uri.starts_with("https://tauri.localhost")
                    || uri.starts_with("http://localhost:")
                    || uri.starts_with("http://127.0.0.1:")
                {
                    args.SetState(COREWEBVIEW2_PERMISSION_STATE_ALLOW)?;
                }
            }
            Ok(())
        }));
        let _ = core.add_PermissionRequested(&handler, &mut token);
    });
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
            open_external_url,
        ])
        .setup(|app| {
            ptt::spawn_listener(app.handle().clone());

            let builder =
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
                    });

            #[cfg(windows)]
            let builder = builder.additional_browser_args(
                "--autoplay-policy=no-user-gesture-required --enable-accelerated-video-decode --enable-accelerated-video-encode",
            );

            let main_window = builder.build()?;

            #[cfg(windows)]
            configure_windows_media_permissions(&main_window);

            #[cfg(not(windows))]
            let _ = main_window;

            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running Murmur desktop application");
}
