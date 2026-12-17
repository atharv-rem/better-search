// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Atharv Remeshan. Part of Better Search: see LICENSE, and NOTICE for the additional terms.

//! Checking for and installing updates. Done here rather than with the
//! updater plugin's own JavaScript `check()`, which can't be given a connect
//! timeout: GitHub serves releases from several addresses, and when a network
//! drops one of them (some ISPs do), each request waited out Windows' 21 s
//! connect timeout on it before trying the next.

use std::{sync::Mutex, time::Duration};

use serde::Serialize;
use tauri::{ipc::Channel, AppHandle, Manager};
use tauri_plugin_updater::{Update, Updater, UpdaterExt};

/// Split evenly over a host's addresses (hyper's connector), so an address
/// that never answers costs a couple of seconds, not 21.
const CONNECT_TIMEOUT: Duration = Duration::from_secs(8);

/// The updater, with the connect timeout. The daily check uses it too.
pub fn updater(app: &AppHandle) -> Result<Updater, String> {
    app.updater_builder()
        .configure_client(|client| client.connect_timeout(CONNECT_TIMEOUT))
        .build()
        .map_err(|e| e.to_string())
}

/// What the last check from the Update page found, for `install_update`.
#[derive(Default)]
pub struct Found(Mutex<Option<Update>>);

/// The newer version, or None when this one is the latest.
#[tauri::command]
pub async fn check_update(app: AppHandle) -> Result<Option<String>, String> {
    let found = updater(&app)?.check().await.map_err(|e| e.to_string())?;
    let version = found.as_ref().map(|u| u.version.clone());
    *app.state::<Found>().0.lock().unwrap() = found;
    Ok(version)
}

/// As the plugin's JavaScript `downloadAndInstall` reports it.
#[derive(Clone, Serialize)]
#[serde(tag = "event", content = "data", rename_all_fields = "camelCase")]
pub enum Progress {
    Started { content_length: Option<u64> },
    Progress { chunk_length: usize },
    Finished,
}

/// Downloads and runs the installer the last check found. Windows closes the
/// app to run it, and the installer opens it again.
#[tauri::command]
pub async fn install_update(app: AppHandle, on_progress: Channel<Progress>) -> Result<(), String> {
    let update = app.state::<Found>().0.lock().unwrap().clone().ok_or("Check for updates first.")?;
    let mut started = false;
    update
        .download_and_install(
            |chunk, total| {
                if !started {
                    started = true;
                    let _ = on_progress.send(Progress::Started { content_length: total });
                }
                let _ = on_progress.send(Progress::Progress { chunk_length: chunk });
            },
            || {
                let _ = on_progress.send(Progress::Finished);
            },
        )
        .await
        .map_err(|e| e.to_string())
}
