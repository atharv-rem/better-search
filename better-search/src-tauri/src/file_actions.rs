// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Atharv Remeshan. Part of Better Search: see LICENSE, and NOTICE for the additional terms.

//! Renaming a search result and sending it to the Recycle Bin, from the
//! buttons at the end of its row (search-results.tsx). The page then tells
//! the index itself (backend.renamed, backend.deleted), so the next search
//! has the change; the file watcher still sees it in the USN journal a
//! couple of seconds later, finds the index already matches, and is the
//! fallback if telling it failed.

use tauri::WebviewWindow;

/// Why a new name can't be used, in words for the row; None when it can.
fn invalid_name(name: &str) -> Option<&'static str> {
    if name.is_empty() {
        return Some("Type a name.");
    }
    if name.chars().any(|c| matches!(c, '\\' | '/' | ':' | '*' | '?' | '"' | '<' | '>' | '|') || c.is_control()) {
        return Some("A name can't have \\ / : * ? \" < > |");
    }
    // Windows drops these from the end of a name without saying so.
    if name.ends_with('.') || name.ends_with(' ') {
        return Some("A name can't end with a dot or a space.");
    }
    None
}

/// What a failed rename or delete tells the user, for the errors they can act on.
#[cfg(windows)]
fn describe(err: &windows::core::Error) -> String {
    // Win32 errors come wrapped as HRESULTs 0x8007xxxx.
    let code = err.code().0 as u32;
    let win32 = if code & 0xFFFF_0000 == 0x8007_0000 { code & 0xFFFF } else { code };
    match win32 {
        // ERROR_FILE_EXISTS, ERROR_ALREADY_EXISTS
        80 | 183 => "There's already something with that name.".into(),
        // ERROR_SHARING_VIOLATION, ERROR_LOCK_VIOLATION
        32 | 33 => "It's open in another app.".into(),
        // ERROR_ACCESS_DENIED
        5 => "Windows didn't allow it.".into(),
        // ERROR_FILE_NOT_FOUND, ERROR_PATH_NOT_FOUND
        2 | 3 => "It isn't there anymore.".into(),
        _ => err.message(),
    }
}

/// Renames a file or folder in place; returns its new path. Never replaces
/// something already there under the new name. Changing only the case
/// ("cv.pdf" to "CV.pdf") works.
#[cfg(windows)]
#[tauri::command]
pub async fn rename_result(path: String, name: String) -> Result<String, String> {
    use windows::core::HSTRING;
    use windows::Win32::Storage::FileSystem::{MoveFileExW, MOVE_FILE_FLAGS};

    if let Some(why) = invalid_name(&name) {
        return Err(why.into());
    }
    let from = std::path::Path::new(&path);
    let parent = from.parent().ok_or("Can't rename a drive.")?;
    let to = parent.join(&name);
    if to.as_os_str() == from.as_os_str() {
        return Ok(path);
    }
    let to = to.to_string_lossy().into_owned();
    let new_path = to.clone();
    tauri::async_runtime::spawn_blocking(move || {
        // No MOVEFILE_REPLACE_EXISTING: a name that's taken fails.
        unsafe { MoveFileExW(&HSTRING::from(&path), &HSTRING::from(&to), MOVE_FILE_FLAGS(0)) }
    })
    .await
    .map_err(|e| e.to_string())?
    .map_err(|e| describe(&e))?;
    Ok(new_path)
}

/// Sends a file or folder to the Recycle Bin, from where it can be restored.
/// Where there is no Recycle Bin (some removable and network drives), Windows
/// asks first, owned by the search window, before deleting it for good.
#[cfg(windows)]
#[tauri::command]
pub async fn delete_result(window: WebviewWindow, path: String) -> Result<(), String> {
    use windows::Win32::Foundation::HWND;
    use windows::Win32::UI::Shell::{
        SHFileOperationW, FOF_ALLOWUNDO, FOF_NOCONFIRMATION, FOF_SILENT, FOF_WANTNUKEWARNING, FO_DELETE, SHFILEOPSTRUCTW,
    };

    if std::path::Path::new(&path).parent().is_none() {
        return Err("Can't delete a drive.".into());
    }
    // SHFileOperation reads * and ? as wildcards and a NUL as the start of
    // another path, and a relative path against the current folder: one
    // result's full path only. (No file name has those characters.)
    if !std::path::Path::new(&path).is_absolute() || path.contains(['*', '?', '\0']) {
        return Err("Can't delete that.".into());
    }
    // As an isize: an HWND isn't Send, to cross into the blocking thread.
    let owner = window.hwnd().map(|h| h.0 as isize).unwrap_or_default();
    let result = tauri::async_runtime::spawn_blocking(move || {
        // A list of paths, each ended by a NUL, the list by one more.
        let from: Vec<u16> = path.encode_utf16().chain([0, 0]).collect();
        let mut op = SHFILEOPSTRUCTW {
            hwnd: HWND(owner as _),
            wFunc: FO_DELETE,
            pFrom: windows::core::PCWSTR(from.as_ptr()),
            fFlags: (FOF_ALLOWUNDO.0 | FOF_NOCONFIRMATION.0 | FOF_SILENT.0 | FOF_WANTNUKEWARNING.0) as u16,
            ..Default::default()
        };
        let code = unsafe { SHFileOperationW(&mut op) };
        (code, op.fAnyOperationsAborted.as_bool())
    })
    .await
    .map_err(|e| e.to_string())?;
    match result {
        (0, false) => Ok(()),
        // Said no to deleting it for good.
        (0, true) => Err("Not deleted.".into()),
        // SHFileOperation's own codes overlap Win32's only in part; these are
        // the Win32 ones it passes on.
        (code, _) => Err(describe(&windows::core::Error::from_hresult(windows::core::HRESULT::from_win32(code as u32)))),
    }
}

#[cfg(not(windows))]
#[tauri::command]
pub async fn rename_result(path: String, name: String) -> Result<String, String> {
    if let Some(why) = invalid_name(&name) {
        return Err(why.into());
    }
    let to = std::path::Path::new(&path).parent().ok_or("Can't rename a drive.")?.join(&name);
    if to.exists() {
        return Err("There's already something with that name.".into());
    }
    std::fs::rename(&path, &to).map_err(|e| e.to_string())?;
    Ok(to.to_string_lossy().into_owned())
}

#[cfg(not(windows))]
#[tauri::command]
pub async fn delete_result(_window: WebviewWindow, _path: String) -> Result<(), String> {
    Err("Deleting is only on Windows.".into())
}

#[cfg(test)]
mod tests {
    use super::invalid_name;

    #[test]
    fn names() {
        assert!(invalid_name("Resume.pdf").is_none());
        assert!(invalid_name("no extension").is_none());
        assert!(invalid_name("").is_some());
        assert!(invalid_name("a\\b").is_some());
        assert!(invalid_name("a/b").is_some());
        assert!(invalid_name("what?").is_some());
        assert!(invalid_name("trailing.").is_some());
        assert!(invalid_name("trailing ").is_some());
    }
}
