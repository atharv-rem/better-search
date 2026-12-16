// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Atharv Remeshan. Part of Better Search: see LICENSE, and NOTICE for the additional terms.

//! The user's settings, in settings.json in the app's config folder. The shell
//! owns the file: the pages read and change it with `get_settings` and
//! `update_settings`, and the backend's indexer reads its "indexing" section
//! (the sidecar gets the path as `-settings`).

use std::{collections::BTreeMap, path::PathBuf, str::FromStr, sync::Mutex};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut, ShortcutState};
use tauri_plugin_log::log;

#[derive(Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct Settings {
    /// Opens and closes the search, as an accelerator like "Alt+S".
    pub shortcut: String,
    pub search: SearchSettings,
    pub web: WebSettings,
    /// Answers from an AI model (ai.rs).
    pub ai: AiSettings,
    pub indexing: IndexingSettings,
    /// Reading the text in images with Windows' OCR (images.rs).
    pub images: ImageSettings,
    /// Keeping what's copied, to find it again from the search (clipboard.rs).
    pub clipboard: ClipboardSettings,
    /// The search window's zoom, on top of Windows' display scaling: 1.0 is
    /// 100%. Changed in steps of `UI_SCALE_STEP`.
    pub ui_scale: f64,
    /// How opaque the search bar, its pills and the results are: 1.0 is
    /// solid black, down to `BAR_OPACITY_MIN`. Changed in steps of 0.1.
    pub bar_opacity: f64,
    /// The first-run screen (admin rights, then the first index) has been
    /// finished or skipped. A settings file from before it existed counts as
    /// done, so only a fresh install sees it.
    #[serde(default = "done")]
    pub onboarded: bool,
    /// The folder the search index is in when the user moved it to another
    /// drive; empty for the default place (storage.rs). Changed only by
    /// `storage::move_index`, which moves the files too.
    pub index_folder: String,
}

fn done() -> bool {
    true
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct SearchSettings {
    pub max_results: u32,
    /// Enter shows the result in Explorer and Ctrl+Enter opens it, instead
    /// of the other way round.
    pub enter_reveals: bool,
    /// Every search starts from an empty box instead of the last query.
    pub clear_on_close: bool,
    pub show_preview: bool,
    /// List the last searches under the empty search box (recent.rs).
    pub remember_recent: bool,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct WebSettings {
    /// One of `ENGINES`.
    pub engine: String,
    /// For the "custom" engine: an https URL with %s where the query goes.
    pub custom_url: String,
    /// A browser id from `list_browsers`, or "default".
    pub browser: String,
    /// "browser" opens web searches in the browser; one of
    /// `web_search::PROVIDERS` shows its results in the search window, with
    /// the user's key for it.
    pub provider: String,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct AiSettings {
    /// One of `ai::PROVIDERS`, or "off".
    pub provider: String,
    /// The model picked for each provider, by provider; a provider without one
    /// uses its default.
    pub models: BTreeMap<String, String>,
    /// Search the web first (with the web search's provider, when there is
    /// one) and answer from the results, citing them.
    pub web_sources: bool,
}

/// Read by the backend's indexer (indexer/options.go); they apply the next
/// time the index is rebuilt.
#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct IndexingSettings {
    /// Drives not to index, like "D:".
    pub excluded_drives: Vec<String>,
    /// Full paths, or folder names skipped wherever they are.
    pub excluded_folders: Vec<String>,
}

/// Off until the user turns it on: reading every image takes a while, and
/// the text takes some space (images.db, apart from the index).
#[derive(Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct ImageSettings {
    pub enabled: bool,
    /// Folders whose images are read, subfolders included; empty for the
    /// user's Desktop, Documents, Pictures and Downloads.
    pub folders: Vec<String>,
}

/// On by default: it's kept on this PC only, encrypted for the Windows user.
#[derive(Clone, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct ClipboardSettings {
    pub enabled: bool,
}

impl Default for ClipboardSettings {
    fn default() -> Self {
        Self { enabled: true }
    }
}

pub const DEFAULT_SHORTCUT: &str = "Alt+S";
const UI_SCALE_STEP: f64 = 0.1;
/// Below this, text over a busy desktop gets hard to read.
const BAR_OPACITY_MIN: f64 = 0.5;
const ENGINES: [&str; 9] = [
    "google",
    "bing",
    "duckduckgo",
    "brave",
    "google-ai",
    "chatgpt",
    "claude",
    "perplexity",
    "custom",
];

impl Default for Settings {
    fn default() -> Self {
        Self {
            shortcut: DEFAULT_SHORTCUT.into(),
            search: SearchSettings::default(),
            web: WebSettings::default(),
            ai: AiSettings::default(),
            indexing: IndexingSettings::default(),
            images: ImageSettings::default(),
            clipboard: ClipboardSettings::default(),
            ui_scale: 1.0,
            bar_opacity: 1.0,
            onboarded: false,
            index_folder: String::new(),
        }
    }
}

impl Default for SearchSettings {
    fn default() -> Self {
        Self {
            max_results: 50,
            enter_reveals: false,
            clear_on_close: false,
            show_preview: true,
            remember_recent: true,
        }
    }
}

impl Default for WebSettings {
    fn default() -> Self {
        Self { engine: "google".into(), custom_url: String::new(), browser: "default".into(), provider: "browser".into() }
    }
}

impl Default for AiSettings {
    fn default() -> Self {
        Self { provider: "off".into(), models: BTreeMap::new(), web_sources: true }
    }
}

pub struct SettingsState(pub Mutex<Settings>);

pub fn path(app: &AppHandle) -> Option<PathBuf> {
    app.path().app_config_dir().ok().map(|dir| dir.join("settings.json"))
}

/// The saved settings, or the defaults when there are none yet (or the file
/// can't be read). Fields missing from the file get their defaults.
pub fn load(app: &AppHandle) -> Settings {
    let Some(path) = path(app) else { return Settings::default() };
    match std::fs::read_to_string(&path) {
        Ok(text) => serde_json::from_str(&text).unwrap_or_else(|e| {
            log::warn!("Couldn't read the settings file {}, so using the default settings. Details: {e}", path.display());
            Settings::default()
        }),
        Err(_) => Settings::default(),
    }
}

/// Writes to a temporary file first, so the indexer never reads half a file.
pub fn save(app: &AppHandle, settings: &Settings) -> Result<(), String> {
    let path = path(app).ok_or("no config folder")?;
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    let text = serde_json::to_string_pretty(settings).map_err(|e| e.to_string())?;
    let tmp = path.with_extension("json.tmp");
    std::fs::write(&tmp, text).map_err(|e| e.to_string())?;
    std::fs::rename(&tmp, &path).map_err(|e| e.to_string())
}

fn validate(mut s: Settings) -> Result<Settings, String> {
    s.shortcut = s.shortcut.trim().to_string();
    Shortcut::from_str(&s.shortcut).map_err(|e| format!("{} isn't a shortcut: {e}", s.shortcut))?;

    s.search.max_results = s.search.max_results.clamp(10, 500);
    s.ui_scale = if s.ui_scale.is_finite() {
        ((s.ui_scale / UI_SCALE_STEP).round() * UI_SCALE_STEP).clamp(0.7, 1.5)
    } else {
        1.0
    };
    s.bar_opacity = if s.bar_opacity.is_finite() {
        ((s.bar_opacity * 10.0).round() / 10.0).clamp(BAR_OPACITY_MIN, 1.0)
    } else {
        1.0
    };

    if !ENGINES.contains(&s.web.engine.as_str()) {
        s.web.engine = "google".into();
    }
    s.web.custom_url = s.web.custom_url.trim().to_string();
    if s.web.engine == "custom" && (!s.web.custom_url.starts_with("https://") || !s.web.custom_url.contains("%s")) {
        return Err("The search URL has to start with https:// and have %s where the search goes.".into());
    }
    if !crate::web_search::PROVIDERS.contains(&s.web.provider.as_str()) {
        s.web.provider = "browser".into();
    }

    if !crate::ai::PROVIDERS.contains(&s.ai.provider.as_str()) {
        s.ai.provider = "off".into();
    }
    s.ai.models = std::mem::take(&mut s.ai.models)
        .into_iter()
        .map(|(provider, model)| (provider, model.trim().to_string()))
        .filter(|(provider, model)| crate::ai::PROVIDERS.contains(&provider.as_str()) && !model.is_empty() && model.len() <= 200)
        .collect();
    let mut folders: Vec<String> = Vec::new();
    for f in &s.indexing.excluded_folders {
        let f = f.trim().trim_end_matches(['\\', '/']).to_string();
        if !f.is_empty() && !folders.iter().any(|g| g.eq_ignore_ascii_case(&f)) {
            folders.push(f);
        }
    }
    s.indexing.excluded_folders = folders;
    for d in &mut s.indexing.excluded_drives {
        *d = d.trim_end_matches('\\').to_uppercase();
    }
    s.indexing.excluded_drives.dedup();

    let mut folders: Vec<String> = Vec::new();
    for f in &s.images.folders {
        let f = f.trim().trim_end_matches(['\\', '/']).to_string();
        if !f.is_empty() && !folders.iter().any(|g| g.eq_ignore_ascii_case(&f)) {
            folders.push(f);
        }
    }
    s.images.folders = folders;
    Ok(s)
}

/// Opens the search in snap mode (snap.rs). Fixed for now; it goes along
/// whenever the search's shortcut is registered.
const SNAP_SHORTCUT: &str = "Alt+W";

/// Makes `accelerator` open and close the search, and `SNAP_SHORTCUT` the
/// snap mode. Only the search's shortcut can fail: without the snap one
/// (another app has it, or it's the search's own) the app works on.
pub fn register_shortcut(app: &AppHandle, accelerator: &str) -> Result<(), String> {
    let shortcut = Shortcut::from_str(accelerator).map_err(|e| format!("{accelerator} isn't a shortcut: {e}"))?;
    app.global_shortcut()
        .on_shortcut(shortcut, |app, _shortcut, event| {
            if event.state == ShortcutState::Pressed {
                crate::toggle_search(app, crate::Mode::Search);
            }
        })
        .map_err(|e| {
            log::warn!("Couldn't set up the {accelerator} shortcut; another app may already use it. Details: {e}");
            format!("{accelerator} is already used by another app.")
        })?;
    let snap = Shortcut::from_str(SNAP_SHORTCUT).expect("SNAP_SHORTCUT parses");
    if snap != shortcut {
        let registered = app.global_shortcut().on_shortcut(snap, |app, _shortcut, event| {
            if event.state == ShortcutState::Pressed {
                crate::toggle_search(app, crate::Mode::Snap);
            }
        });
        if let Err(e) = registered {
            log::warn!("Couldn't set up the {SNAP_SHORTCUT} shortcut for Snap; another app may already use it, so Snap won't open from the keyboard. Details: {e}");
        }
    }
    Ok(())
}

#[tauri::command]
pub fn get_settings(state: State<'_, SettingsState>) -> Settings {
    state.0.lock().unwrap().clone()
}

/// Saves the whole settings and tells every window ("settings-changed"). A
/// new shortcut is registered first: if another app has it, nothing is saved
/// and the old one stays.
#[tauri::command]
pub fn update_settings(app: AppHandle, state: State<'_, SettingsState>, settings: Settings) -> Result<Settings, String> {
    let mut settings = validate(settings)?;
    let mut current = state.0.lock().unwrap();
    // Only moving the files changes where they are.
    settings.index_folder = current.index_folder.clone();
    if !settings.shortcut.eq_ignore_ascii_case(&current.shortcut) {
        let _ = app.global_shortcut().unregister_all();
        if let Err(e) = register_shortcut(&app, &settings.shortcut) {
            let _ = register_shortcut(&app, &current.shortcut);
            return Err(e);
        }
    }
    save(&app, &settings)?;
    if settings.ui_scale != current.ui_scale {
        crate::scale_settings_window(&app, settings.ui_scale);
    }
    // Turned off: forget the ones kept so far too.
    if !settings.search.remember_recent {
        if let Err(e) = crate::recent::clear(&app) {
            log::warn!("Couldn't clear the list of recent searches after remembering them was turned off. Details: {e}");
        }
    }
    let old = std::mem::replace(&mut *current, settings.clone());
    drop(current);
    let _ = app.emit("settings-changed", &settings);
    crate::images::settings_changed(&app, &old.images, &settings.images);
    crate::clipboard::settings_changed(&app, old.clipboard.enabled, settings.clipboard.enabled);
    Ok(settings)
}

/// Turns image indexing on or off from the shell (`delete_image_index`),
/// saving and telling every window as `update_settings` does.
pub fn set_images_enabled(app: &AppHandle, enabled: bool) -> Result<(), String> {
    let state = app.state::<SettingsState>();
    let mut current = state.0.lock().unwrap();
    if current.images.enabled == enabled {
        return Ok(());
    }
    let mut settings = current.clone();
    settings.images.enabled = enabled;
    save(app, &settings)?;
    *current = settings.clone();
    drop(current);
    let _ = app.emit("settings-changed", &settings);
    Ok(())
}

/// Turns the shortcut off while the settings page records a new one, so
/// pressing the current one doesn't open the search.
#[tauri::command]
pub fn pause_shortcut(app: AppHandle, state: State<'_, SettingsState>, paused: bool) -> Result<(), String> {
    let _ = app.global_shortcut().unregister_all();
    if paused {
        return Ok(());
    }
    let shortcut = state.0.lock().unwrap().shortcut.clone();
    register_shortcut(&app, &shortcut)
}

/// A fixed drive the indexer could read.
#[derive(Serialize)]
pub struct Drive {
    /// "C:"
    pub letter: String,
    label: String,
    /// The indexer reads NTFS drives only.
    ntfs: bool,
    total_bytes: u64,
    free_bytes: u64,
}

#[cfg(windows)]
#[tauri::command]
pub fn list_drives() -> Vec<Drive> {
    use windows::core::PCWSTR;
    use windows::Win32::Storage::FileSystem::{GetDiskFreeSpaceExW, GetDriveTypeW, GetLogicalDrives, GetVolumeInformationW};

    const DRIVE_FIXED: u32 = 3;
    let mask = unsafe { GetLogicalDrives() };
    let mut drives = Vec::new();
    for i in 0..26u8 {
        if mask & (1 << i) == 0 {
            continue;
        }
        let letter = format!("{}:", (b'A' + i) as char);
        let root: Vec<u16> = format!("{letter}\\").encode_utf16().chain(Some(0)).collect();
        let root = PCWSTR(root.as_ptr());
        if unsafe { GetDriveTypeW(root) } != DRIVE_FIXED {
            continue;
        }
        let mut label = [0u16; 261];
        let mut fs = [0u16; 261];
        let has_info = unsafe { GetVolumeInformationW(root, Some(&mut label), None, None, None, Some(&mut fs)) }.is_ok();
        let text = |buf: &[u16]| String::from_utf16_lossy(&buf[..buf.iter().position(|&c| c == 0).unwrap_or(buf.len())]);
        let (mut free, mut total) = (0u64, 0u64);
        let _ = unsafe { GetDiskFreeSpaceExW(root, Some(&mut free), Some(&mut total), None) };
        drives.push(Drive {
            letter,
            label: if has_info { text(&label) } else { String::new() },
            ntfs: has_info && text(&fs).eq_ignore_ascii_case("NTFS"),
            total_bytes: total,
            free_bytes: free,
        });
    }
    drives
}

#[cfg(not(windows))]
#[tauri::command]
pub fn list_drives() -> Vec<Drive> {
    Vec::new()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bar_opacity_is_kept_readable() {
        let old: Settings = serde_json::from_str("{}").unwrap();
        assert_eq!(validate(old).unwrap().bar_opacity, 1.0);
        for (asked, kept) in [(0.1, 0.5), (0.73, 0.7), (1.4, 1.0), (f64::NAN, 1.0)] {
            let s = Settings { bar_opacity: asked, ..Settings::default() };
            assert_eq!(validate(s).unwrap().bar_opacity, kept, "asked {asked}");
        }
    }

    #[test]
    fn old_settings_with_search_shortcuts_still_load() {
        // Before the mode pills, "/", "\\" and "?" switched what a search searched.
        let old: Settings =
            serde_json::from_str(r##"{"search":{"content_trigger":";"},"web":{"trigger":"#"},"ai":{"trigger":"!"}}"##).unwrap();
        assert!(validate(old).is_ok());
    }

    #[test]
    fn ai_settings_are_tidied() {
        let mut s = Settings::default();
        s.ai.provider = "mistral".into();
        s.ai.models.insert("openai".into(), " gpt-5 ".into());
        s.ai.models.insert("groq".into(), "  ".into());
        s.ai.models.insert("nobody".into(), "x".into());
        let s = validate(s).unwrap();
        assert_eq!(s.ai.provider, "off");
        assert_eq!(s.ai.models.into_iter().collect::<Vec<_>>(), vec![("openai".to_string(), "gpt-5".to_string())]);
    }

    #[test]
    fn image_folders_are_tidied() {
        let mut s = Settings::default();
        s.images.folders = vec![r" C:\Notes\ ".into(), r"c:\notes".into(), "".into(), "D:/Shots/".into()];
        assert_eq!(validate(s).unwrap().images.folders, vec![r"C:\Notes".to_string(), "D:/Shots".to_string()]);
        // Off by default, and settings from before it have it off.
        assert!(!Settings::default().images.enabled);
        let old: Settings = serde_json::from_str(r#"{"shortcut":"Alt+S"}"#).unwrap();
        assert!(!old.images.enabled && old.images.folders.is_empty());
    }

}
