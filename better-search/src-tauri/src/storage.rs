// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Atharv Remeshan. Part of Better Search: see LICENSE, and NOTICE for the additional terms.

//! Where the search index lives. By default in the app's local data folder
//! on the Windows drive, the backend's own default (database.DefaultPath).
//! When that drive is short of space the user can keep it on another one, in
//! `INDEX_FOLDER` at that drive's root (`Settings::index_folder`); the index
//! still covers every drive, only the file moves. The helper and the watcher
//! get its path as `-db`.

use std::path::{Path, PathBuf};

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_log::log;

use crate::settings::{self, Settings, SettingsState};

/// The folder made at the root of a drive the index is moved to.
const INDEX_FOLDER: &str = "better-search-data";

/// The index and its WAL. The shared-memory file is rebuilt from them.
const INDEX_FILES: [&str; 2] = ["index.db", "index.db-wal"];

/// Matches database.MinFreeSpace: enough for ~400,000 files.
const MIN_FREE_SPACE: u64 = 300 << 20;

/// Where the uninstaller looks for a moved index (hooks.nsh), as it can't
/// read settings.json.
#[cfg(windows)]
const UNINSTALL_KEY: &str = r"Software\better-search";

fn default_dir(app: &AppHandle) -> Result<PathBuf, String> {
    app.path().app_local_data_dir().map_err(|e| e.to_string())
}

/// The folder the index is in.
pub fn index_dir(app: &AppHandle, settings: &Settings) -> Result<PathBuf, String> {
    if settings.index_folder.is_empty() {
        default_dir(app)
    } else {
        Ok(PathBuf::from(&settings.index_folder))
    }
}

/// The `-db` to start the backend with: none for the default place, so an
/// index that never moved is opened exactly as before.
pub fn db_arg(app: &AppHandle) -> Option<PathBuf> {
    let folder = app.state::<SettingsState>().0.lock().unwrap().index_folder.clone();
    (!folder.is_empty()).then(|| PathBuf::from(folder).join("index.db"))
}

fn index_bytes(dir: &Path) -> u64 {
    INDEX_FILES.iter().filter_map(|f| std::fs::metadata(dir.join(f)).ok()).map(|m| m.len()).sum()
}

/// Free space a full index wants, like database.SpaceNeeded: at its peak it
/// holds the old index, the new one and the search tables being rebuilt.
fn space_needed(index_bytes: u64) -> u64 {
    MIN_FREE_SPACE.max(3 * index_bytes)
}

/// "C:" for C:\anything.
fn drive_of(path: &Path) -> String {
    path.to_string_lossy().chars().take(2).collect::<String>().to_uppercase()
}

#[cfg(windows)]
fn free_space(drive: &str) -> u64 {
    use windows::core::PCWSTR;
    use windows::Win32::Storage::FileSystem::GetDiskFreeSpaceExW;

    let root: Vec<u16> = format!("{drive}\\").encode_utf16().chain(Some(0)).collect();
    let mut free = 0u64;
    let _ = unsafe { GetDiskFreeSpaceExW(PCWSTR(root.as_ptr()), Some(&mut free), None, None) };
    free
}

#[cfg(not(windows))]
fn free_space(_drive: &str) -> u64 {
    0
}

#[derive(Serialize)]
pub struct IndexLocation {
    /// The folder the index is in.
    folder: String,
    /// "C:"
    drive: String,
    /// The drive the index is on when it hasn't been moved.
    default_drive: String,
    index_bytes: u64,
    /// Free space a full index wants on its drive.
    needed_bytes: u64,
    free_bytes: u64,
}

fn location(app: &AppHandle, settings: &Settings) -> Result<IndexLocation, String> {
    let dir = index_dir(app, settings)?;
    let drive = drive_of(&dir);
    let bytes = index_bytes(&dir);
    Ok(IndexLocation {
        folder: dir.to_string_lossy().into_owned(),
        free_bytes: free_space(&drive),
        drive,
        default_drive: drive_of(&default_dir(app)?),
        index_bytes: bytes,
        needed_bytes: space_needed(bytes),
    })
}

#[tauri::command]
pub fn index_location(app: AppHandle, state: State<'_, SettingsState>) -> Result<IndexLocation, String> {
    let settings = state.0.lock().unwrap().clone();
    location(&app, &settings)
}

/// The space Better Search itself takes, for the Indexing page's storage card.
#[derive(Serialize)]
pub struct Footprint {
    /// The program: the app, its helpers and the uninstaller.
    app_bytes: u64,
    index_bytes: u64,
    /// Settings, logs and the webview's caches.
    data_bytes: u64,
}

fn folder_bytes(dir: &Path, skip: &[PathBuf]) -> u64 {
    let Ok(entries) = std::fs::read_dir(dir) else { return 0 };
    entries
        .flatten()
        .map(|e| {
            let path = e.path();
            if skip.contains(&path) {
                return 0;
            }
            match e.file_type() {
                Ok(t) if t.is_dir() => folder_bytes(&path, skip),
                Ok(t) if t.is_file() => e.metadata().map(|m| m.len()).unwrap_or(0),
                _ => 0,
            }
        })
        .sum()
}

#[tauri::command]
pub async fn app_footprint(app: AppHandle) -> Result<Footprint, String> {
    let settings = app.state::<SettingsState>().0.lock().unwrap().clone();
    let index = index_dir(&app, &settings)?;
    let paths = app.path();
    let mut data_dirs: Vec<PathBuf> = [paths.app_local_data_dir(), paths.app_data_dir(), paths.app_log_dir()]
        .into_iter()
        .flatten()
        .collect();
    // The log folder is inside the local data one: count it once.
    data_dirs.sort();
    data_dirs.dedup();
    let data_dirs: Vec<PathBuf> = data_dirs.iter().filter(|d| !data_dirs.iter().any(|o| o != *d && d.starts_with(o))).cloned().collect();

    tauri::async_runtime::spawn_blocking(move || {
        // Only the program's own files: in development the exe's folder holds
        // the whole build.
        let app_bytes = std::env::current_exe()
            .ok()
            .and_then(|exe| exe.parent().map(Path::to_path_buf))
            .and_then(|dir| std::fs::read_dir(dir).ok())
            .map(|entries| {
                entries
                    .flatten()
                    .filter(|e| {
                        let name = e.file_name().to_string_lossy().to_lowercase();
                        (name.starts_with("better-search") && name.ends_with(".exe")) || name == "bs.exe" || name == "uninstall.exe"
                    })
                    .filter_map(|e| e.metadata().ok())
                    .map(|m| m.len())
                    .sum()
            })
            .unwrap_or(0);
        let index_files: Vec<PathBuf> = ["index.db", "index.db-wal", "index.db-shm"].iter().map(|f| index.join(f)).collect();
        let index_bytes = index_files.iter().filter_map(|f| std::fs::metadata(f).ok()).map(|m| m.len()).sum();
        let data_bytes = data_dirs.iter().map(|d| folder_bytes(d, &index_files)).sum();
        Footprint { app_bytes, index_bytes, data_bytes }
    })
    .await
    .map_err(|e| e.to_string())
}

/// Moves the index to `drive` ("D:"): to `INDEX_FOLDER` at its root, or back
/// to the default folder for the default drive. The helper and the watcher
/// are stopped while the files are copied, and started again on the new path.
/// Not while indexing: the page doesn't offer it then.
#[tauri::command]
pub async fn move_index(app: AppHandle, drive: String) -> Result<IndexLocation, String> {
    let task = app.clone();
    tauri::async_runtime::spawn_blocking(move || move_to(&task, &drive))
        .await
        .map_err(|e| e.to_string())?
}

fn move_to(app: &AppHandle, drive: &str) -> Result<IndexLocation, String> {
    let drive = drive.trim_end_matches('\\').to_uppercase();
    let fixed = settings::list_drives().into_iter().any(|d| d.letter.eq_ignore_ascii_case(&drive));
    if !fixed {
        return Err(format!("{drive} isn't a drive in this computer."));
    }

    let current = app.state::<SettingsState>().0.lock().unwrap().clone();
    let from = index_dir(app, &current)?;
    let default = default_dir(app)?;
    let (to, folder) = if drive == drive_of(&default) {
        (default, String::new())
    } else {
        let dir = PathBuf::from(format!("{drive}\\{INDEX_FOLDER}"));
        let folder = dir.to_string_lossy().into_owned();
        (dir, folder)
    };
    if to == from {
        return location(app, &current);
    }
    // The helper holds it, with no sharing, while it indexes.
    if from.join("index.lock").exists() && std::fs::remove_file(from.join("index.lock")).is_err() {
        return Err("Wait for indexing to finish, then move the index.".into());
    }
    let size = index_bytes(&from);
    let (needed, free) = (space_needed(size), free_space(&drive));
    if free < needed {
        return Err(format!(
            "{drive} has {} MB free. The index needs about {} MB there.",
            free >> 20,
            needed >> 20
        ));
    }
    if folder.is_empty() {
        std::fs::create_dir_all(&to).map_err(|e| format!("Couldn't make {}: {e}", to.display()))?;
    } else {
        // At a drive's root, a new folder would let every account on the PC
        // read and change the index: made private before anything goes in.
        private::make(&to)?;
    }

    crate::stop_backend(app);
    crate::stop_watcher(app);
    let moved = copy_index(&from, &to).and_then(|_| {
        let settings = Settings { index_folder: folder.clone(), ..current.clone() };
        settings::save(app, &settings)?;
        *app.state::<SettingsState>().0.lock().unwrap() = settings.clone();
        let _ = app.emit("settings-changed", &settings);
        Ok(settings)
    });
    let result = match moved {
        Ok(settings) => {
            log::info!("Moved the index from {} to {}", from.display(), to.display());
            remember_for_uninstall(&folder);
            remove_index(&from);
            if !current.index_folder.is_empty() {
                let _ = std::fs::remove_dir(&from); // only if nothing else is in it
            }
            location(app, &settings)
        }
        Err(e) => {
            remove_index(&to);
            Err(format!("Couldn't move the index: {e}"))
        }
    };
    crate::start_watcher(app);
    crate::start_backend(app);
    result
}

/// Copies the index, with its WAL, over whatever an earlier move left in `to`.
fn copy_index(from: &Path, to: &Path) -> Result<(), String> {
    remove_index(to);
    for f in INDEX_FILES {
        let src = from.join(f);
        if !src.exists() {
            continue;
        }
        // The stopped processes may hold the files a moment longer.
        let mut tries = 0;
        loop {
            match std::fs::copy(&src, to.join(f)) {
                Ok(_) => break,
                Err(_) if tries < 20 => {
                    tries += 1;
                    std::thread::sleep(std::time::Duration::from_millis(100));
                }
                Err(e) => return Err(e.to_string()),
            }
        }
    }
    Ok(())
}

/// Deletes the index files in `dir`, waiting a moment for stopped processes
/// to let go of them.
fn remove_index(dir: &Path) {
    for f in INDEX_FILES.iter().copied().chain(["index.db-shm"]) {
        let path = dir.join(f);
        for _ in 0..20 {
            if !path.exists() || std::fs::remove_file(&path).is_ok() {
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(100));
        }
    }
}

/// An index moved by an earlier version sits in a folder that inherited its
/// drive root's permissions, which let every account on the PC change what's
/// inside (Authenticated Users: Modify). Called at startup, before the helper
/// opens it: makes that folder private too.
pub fn secure_moved_index(app: &AppHandle) {
    let folder = app.state::<SettingsState>().0.lock().unwrap().index_folder.clone();
    if folder.is_empty() {
        return;
    }
    let dir = PathBuf::from(&folder);
    if !dir.exists() {
        return;
    }
    if let Err(e) = private::make(&dir) {
        log::warn!("Couldn't make the index folder private to this Windows user. Details: {e}");
    }
}

/// A folder only this Windows user, administrators and the system can open,
/// for the index (which lists every file on the PC, other users' included:
/// the indexer reads the drives' whole file tables).
#[cfg(windows)]
mod private {
    use std::os::windows::fs::MetadataExt;
    use std::path::Path;

    use windows::core::{HSTRING, PWSTR};
    use windows::Win32::Foundation::{CloseHandle, LocalFree, HANDLE, HLOCAL, WIN32_ERROR};
    use windows::Win32::Security::Authorization::{
        ConvertSidToStringSidW, ConvertStringSecurityDescriptorToSecurityDescriptorW, GetNamedSecurityInfoW,
        SetNamedSecurityInfoW, SDDL_REVISION_1, SE_FILE_OBJECT,
    };
    use windows::Win32::Security::{
        GetSecurityDescriptorDacl, GetTokenInformation, TokenUser, ACL, DACL_SECURITY_INFORMATION,
        OWNER_SECURITY_INFORMATION, PROTECTED_DACL_SECURITY_INFORMATION, PSECURITY_DESCRIPTOR, PSID, SECURITY_ATTRIBUTES,
        TOKEN_QUERY, TOKEN_USER,
    };
    use windows::Win32::Storage::FileSystem::{CreateDirectoryW, FILE_ATTRIBUTE_REPARSE_POINT};
    use windows::Win32::System::Threading::{GetCurrentProcess, OpenProcessToken};

    /// A security descriptor from LocalAlloc, freed when dropped.
    struct Descriptor(PSECURITY_DESCRIPTOR);

    impl Drop for Descriptor {
        fn drop(&mut self) {
            if !self.0 .0.is_null() {
                unsafe { LocalFree(Some(HLOCAL(self.0 .0))) };
            }
        }
    }

    /// This process's user, as "S-1-5-21-…".
    fn user_sid() -> Result<String, String> {
        // SAFETY: the token is closed on every path; the TOKEN_USER is read
        // from a buffer the size GetTokenInformation asked for, and the SID
        // string is freed after it's copied.
        unsafe {
            let mut token = HANDLE::default();
            OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token).map_err(|e| e.message())?;
            let mut len = 0u32;
            let _ = GetTokenInformation(token, TokenUser, None, 0, &mut len);
            // u64s, so the TOKEN_USER at its start is aligned.
            let mut buf = vec![0u64; (len as usize).div_ceil(8)];
            let got = GetTokenInformation(token, TokenUser, Some(buf.as_mut_ptr().cast()), len, &mut len);
            let _ = CloseHandle(token);
            got.map_err(|e| e.message())?;
            let user = &*(buf.as_ptr() as *const TOKEN_USER);
            let mut text = PWSTR::null();
            ConvertSidToStringSidW(user.User.Sid, &mut text).map_err(|e| e.message())?;
            let sid = text.to_string().map_err(|e| e.to_string());
            LocalFree(Some(HLOCAL(text.0.cast())));
            sid
        }
    }

    /// Full control for this user, the system and administrators, passed on
    /// to everything inside; nothing inherited from the drive's root.
    fn descriptor(user: &str) -> Result<Descriptor, String> {
        let sddl = HSTRING::from(format!("D:P(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)(A;OICI;FA;;;{user})"));
        let mut sd = PSECURITY_DESCRIPTOR::default();
        unsafe { ConvertStringSecurityDescriptorToSecurityDescriptorW(&sddl, SDDL_REVISION_1, &mut sd, None) }
            .map_err(|e| e.message())?;
        Ok(Descriptor(sd))
    }

    /// Whether `dir` belongs to this user (or to administrators, for one made
    /// from an elevated program), not to another account that made it first.
    fn owned_by(dir: &Path, user: &str) -> Result<bool, String> {
        let mut owner = PSID::default();
        let mut sd = PSECURITY_DESCRIPTOR::default();
        let err = unsafe {
            GetNamedSecurityInfoW(&HSTRING::from(dir), SE_FILE_OBJECT, OWNER_SECURITY_INFORMATION, Some(&mut owner), None, None, None, &mut sd)
        };
        let sd = Descriptor(sd);
        if err != WIN32_ERROR(0) {
            return Err(windows::core::Error::from(err.to_hresult()).message());
        }
        let mut text = PWSTR::null();
        unsafe { ConvertSidToStringSidW(owner, &mut text) }.map_err(|e| e.message())?;
        let sid = unsafe { text.to_string() }.unwrap_or_default();
        unsafe { LocalFree(Some(HLOCAL(text.0.cast()))) };
        drop(sd);
        Ok(sid == user || sid == "S-1-5-32-544")
    }

    /// Makes `dir` private to this user: created that way when it's new, its
    /// permissions replaced (and what's inside with them) when it's there.
    /// Turns down a link to elsewhere and a folder another account made.
    pub fn make(dir: &Path) -> Result<(), String> {
        let user = user_sid()?;
        let sd = descriptor(&user)?;
        match std::fs::symlink_metadata(dir) {
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                let sa = SECURITY_ATTRIBUTES {
                    nLength: size_of::<SECURITY_ATTRIBUTES>() as u32,
                    lpSecurityDescriptor: sd.0 .0,
                    bInheritHandle: false.into(),
                };
                return unsafe { CreateDirectoryW(&HSTRING::from(dir), Some(&sa)) }
                    .map_err(|e| format!("Couldn't make {}: {}", dir.display(), e.message()));
            }
            Err(e) => return Err(format!("Couldn't open {}: {e}", dir.display())),
            Ok(meta) => {
                if !meta.is_dir() || meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT.0 != 0 {
                    return Err(format!("{} isn't a plain folder, so the index wasn't put there.", dir.display()));
                }
            }
        }
        if !owned_by(dir, &user)? {
            return Err(format!(
                "{} was made by another Windows account, so the index wasn't put there. Delete or rename it, then try again.",
                dir.display()
            ));
        }
        let mut present = windows::core::BOOL::default();
        let mut defaulted = windows::core::BOOL::default();
        let mut dacl: *mut ACL = std::ptr::null_mut();
        unsafe { GetSecurityDescriptorDacl(sd.0, &mut present, &mut dacl, &mut defaulted) }.map_err(|e| e.message())?;
        let err = unsafe {
            SetNamedSecurityInfoW(
                &HSTRING::from(dir),
                SE_FILE_OBJECT,
                DACL_SECURITY_INFORMATION | PROTECTED_DACL_SECURITY_INFORMATION,
                None,
                None,
                Some(dacl),
                None,
            )
        };
        if err != WIN32_ERROR(0) {
            return Err(format!("Couldn't make {} private: {}", dir.display(), windows::core::Error::from(err.to_hresult()).message()));
        }
        Ok(())
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        #[test]
        fn makes_a_private_folder() {
            let dir = std::env::temp_dir().join(format!("better-search-private-{}", std::process::id()));
            let _ = std::fs::remove_dir_all(&dir);
            make(&dir).unwrap();
            // Again, on the folder that's there now: its owner is this user.
            make(&dir).unwrap();
            let user = user_sid().unwrap();
            assert!(owned_by(&dir, &user).unwrap());
            let out = std::process::Command::new("icacls").arg(&dir).output().unwrap();
            let acl = String::from_utf8_lossy(&out.stdout);
            // Nothing inherited (no "(I)"), and no one but these three.
            assert!(!acl.contains("(I)"), "{acl}");
            assert!(!acl.contains("Authenticated Users") && !acl.contains("BUILTIN\\Users"), "{acl}");
            std::fs::write(dir.join("index.db"), b"x").unwrap();
            let out = std::process::Command::new("icacls").arg(dir.join("index.db")).output().unwrap();
            let acl = String::from_utf8_lossy(&out.stdout);
            assert!(!acl.contains("Authenticated Users") && !acl.contains("BUILTIN\\Users"), "{acl}");
            std::fs::remove_dir_all(&dir).unwrap();
        }

        #[test]
        fn turns_down_a_file() {
            let file = std::env::temp_dir().join(format!("better-search-not-a-folder-{}", std::process::id()));
            std::fs::write(&file, b"x").unwrap();
            assert!(make(&file).unwrap_err().contains("isn't a plain folder"));
            std::fs::remove_file(&file).unwrap();
        }
    }
}

#[cfg(not(windows))]
mod private {
    pub fn make(dir: &std::path::Path) -> Result<(), String> {
        std::fs::create_dir_all(dir).map_err(|e| format!("Couldn't make {}: {e}", dir.display()))
    }
}

/// The uninstaller deletes a moved index along with the app's other data.
#[cfg(windows)]
fn remember_for_uninstall(folder: &str) {
    use winreg::{enums::HKEY_CURRENT_USER, RegKey};

    let hkcu = RegKey::predef(HKEY_CURRENT_USER);
    let result = if folder.is_empty() {
        hkcu.delete_subkey_all(UNINSTALL_KEY).or_else(|e| match e.kind() {
            std::io::ErrorKind::NotFound => Ok(()),
            _ => Err(e),
        })
    } else {
        hkcu.create_subkey(UNINSTALL_KEY).and_then(|(key, _)| key.set_value("IndexFolder", &folder))
    };
    if let Err(e) = result {
        log::warn!("Couldn't tell the uninstaller where the index is, so uninstalling may leave the index folder behind. Details: {e}");
    }
}

#[cfg(not(windows))]
fn remember_for_uninstall(_folder: &str) {}
