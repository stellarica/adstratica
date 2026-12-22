use serde::Serialize;
use tauri::{AppHandle, Emitter};
use tauri_plugin_updater::UpdaterExt;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopUpdateCheckDto {
    pub available: bool,
    pub current_version: String,
    pub version: Option<String>,
    pub body: Option<String>,
    pub date: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct DesktopUpdateProgressPayload {
    downloaded_bytes: usize,
    total_bytes: Option<u64>,
}

fn configure_updater(
    app: &AppHandle,
    endpoint: Option<String>,
    bearer_token: Option<String>,
    pubkey: Option<String>,
) -> Result<tauri_plugin_updater::Updater, String> {
    let mut builder = app.updater_builder();

    if let Some(pk) = pubkey.map(|s| s.trim().to_string()).filter(|s| !s.is_empty()) {
        builder = builder.pubkey(pk);
    }

    if let Some(ep) = endpoint.map(|s| s.trim().to_string()).filter(|s| !s.is_empty()) {
        let parsed =
            tauri::Url::parse(&ep).map_err(|e| format!("Invalid updater endpoint URL: {e}"))?;
        builder = builder.endpoints(vec![parsed]).map_err(|e| e.to_string())?;
    }

    if let Some(tok) = bearer_token
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
    {
        builder = builder
            .header("Authorization", format!("Bearer {tok}"))
            .map_err(|e| e.to_string())?;
    }

    builder.build().map_err(|e| e.to_string())
}

#[tauri::command]
async fn desktop_check_update(
    app: AppHandle,
    endpoint: Option<String>,
    bearer_token: Option<String>,
    pubkey: Option<String>,
) -> Result<DesktopUpdateCheckDto, String> {
    let current_version = app.package_info().version.to_string();
    let updater = configure_updater(&app, endpoint, bearer_token, pubkey)?;

    match updater.check().await.map_err(|e| e.to_string())? {
        Some(update) => Ok(DesktopUpdateCheckDto {
            available: true,
            current_version,
            version: Some(update.version),
            body: update.body,
            date: update.date.map(|d| d.to_string()),
        }),
        None => Ok(DesktopUpdateCheckDto {
            available: false,
            current_version,
            version: None,
            body: None,
            date: None,
        }),
    }
}

#[tauri::command]
async fn desktop_install_and_restart(
    app: AppHandle,
    endpoint: Option<String>,
    bearer_token: Option<String>,
    pubkey: Option<String>,
) -> Result<(), String> {
    let updater = configure_updater(&app, endpoint, bearer_token, pubkey)?;
    let Some(update) = updater.check().await.map_err(|e| e.to_string())? else {
        return Err("No desktop update is currently available".to_string());
    };

    let app_for_events = app.clone();
    let mut downloaded_bytes: usize = 0;

    update
        .download_and_install(
            move |chunk_len, content_len| {
                downloaded_bytes = downloaded_bytes.saturating_add(chunk_len);
                let _ = app_for_events.emit(
                    "adstratica://desktop-update-progress",
                    DesktopUpdateProgressPayload {
                        downloaded_bytes,
                        total_bytes: content_len,
                    },
                );
            },
            || {},
        )
        .await
        .map_err(|e| e.to_string())?;

    app.restart();
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .invoke_handler(tauri::generate_handler![
            desktop_check_update,
            desktop_install_and_restart
        ])
        .run(tauri::generate_context!())
        .expect("error while running Adstratica desktop");
}
