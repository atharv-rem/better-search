// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Atharv Remeshan. Part of Better Search: see LICENSE, and NOTICE for the additional terms.

//! Clipboard history. A hidden window hears every clipboard change
//! (WM_CLIPBOARDUPDATE) and hands what was copied, text or files copied in
//! Explorer, to the backend, which keeps it encrypted (backend's
//! internal/clipboard). Anything an app marks as not for clipboard history
//! (password managers do) is skipped. The search window lists the history
//! (the Clipboard pill), and picking a clip puts it back on the clipboard and
//! pastes it into the app that was in front.

use std::sync::atomic::{AtomicU64, Ordering};

use tauri::{AppHandle, Manager, WebviewWindow};
use tauri_plugin_log::log;

/// Larger copies aren't kept (`MaxBytes` in clipboard.go), so they aren't sent.
const MAX_BYTES: usize = 1 << 20;

static NEXT_ID: AtomicU64 = AtomicU64::new(1);

/// One request to the backend about the history; its data, or its error.
async fn call(app: &AppHandle, mut message: serde_json::Value) -> Result<serde_json::Value, String> {
    let id = format!("clip-{}", NEXT_ID.fetch_add(1, Ordering::Relaxed));
    message["id"] = id.clone().into();
    let line = crate::backend_send(app, id, message.to_string()).await?;
    let reply: serde_json::Value = serde_json::from_str(&line).map_err(|e| e.to_string())?;
    if reply["status"] != "ok" {
        return Err(match reply["code"].as_str() {
            Some("not_found") => "That clip is no longer in the history.".into(),
            _ => reply["error"].as_str().unwrap_or("backend error").to_string(),
        });
    }
    Ok(reply["data"].clone())
}

fn enabled(app: &AppHandle) -> bool {
    app.state::<crate::settings::SettingsState>().0.lock().unwrap().clipboard.enabled
}

/// Called when the setting changes: turning the history off forgets it, pinned
/// clips too, as turning off recent searches does.
pub fn settings_changed(app: &AppHandle, was: bool, now: bool) {
    if was && !now {
        let app = app.clone();
        tauri::async_runtime::spawn(async move {
            if let Err(e) = call(&app, serde_json::json!({ "type": "clip_wipe" })).await {
                log::warn!("Couldn't delete the clipboard history after it was turned off. Details: {e}");
            }
        });
    }
}

/// Puts clip `id` back on the clipboard and hides the search. With `paste`,
/// pastes it into the app that comes to the front, as Ctrl+V there would.
#[tauri::command]
pub async fn clipboard_paste(app: AppHandle, window: WebviewWindow, id: i64, paste: bool) -> Result<(), String> {
    let clip = call(&app, serde_json::json!({ "type": "clip_get", "clip_id": id })).await?;
    let kind = clip["kind"].as_str().unwrap_or("text").to_string();
    let text = clip["text"].as_str().unwrap_or_default().to_string();
    tauri::async_runtime::spawn_blocking(move || imp::set(&kind, &text))
        .await
        .map_err(|_| "Couldn't copy the clip.".to_string())??;
    #[cfg(windows)]
    let ours = window.hwnd().map(|h| h.0 as isize).unwrap_or_default();
    crate::hide_search(&window);
    if paste {
        #[cfg(windows)]
        tauri::async_runtime::spawn_blocking(move || imp::paste_when_away(ours));
    }
    Ok(())
}

/// Starts listening for clipboard changes, for as long as the app runs.
pub fn start(app: &AppHandle) {
    let app = app.clone();
    let spawned = std::thread::Builder::new().name("clipboard".into()).spawn(move || imp::watch(app));
    if let Err(e) = spawned {
        log::error!("Couldn't start watching the clipboard, so nothing copied is added to the clipboard history. Details: {e}");
    }
}

/// Something was copied: off to the backend, unless the history is off.
fn copied(app: &AppHandle, kind: &'static str, text: String) {
    if !enabled(app) || text.trim().is_empty() || text.len() > MAX_BYTES {
        return;
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let clip = serde_json::json!({ "type": "clip_add", "clip": { "kind": kind, "text": text } });
        // The backend may be restarting; this copy is then missed, which is all.
        if let Err(e) = call(&app, clip).await {
            log::info!("Clipboard history: a copy wasn't kept: {e}");
        }
    });
}

#[cfg(windows)]
mod imp {
    use std::sync::atomic::{AtomicIsize, AtomicU32, Ordering};
    use std::sync::OnceLock;
    use std::time::{Duration, Instant};

    use tauri::AppHandle;
    use tauri_plugin_log::log;
    use windows::core::{w, PCWSTR};
    use windows::Win32::Foundation::{GlobalFree, HANDLE, HGLOBAL, HWND, LPARAM, LRESULT, POINT, WPARAM};
    use windows::Win32::System::DataExchange::{
        AddClipboardFormatListener, CloseClipboard, EmptyClipboard, GetClipboardData, GetClipboardSequenceNumber,
        IsClipboardFormatAvailable, OpenClipboard, RegisterClipboardFormatW, SetClipboardData,
    };
    use windows::Win32::System::LibraryLoader::GetModuleHandleW;
    use windows::Win32::System::Memory::{GlobalAlloc, GlobalLock, GlobalSize, GlobalUnlock, GMEM_MOVEABLE};
    use windows::Win32::UI::Input::KeyboardAndMouse::{
        GetAsyncKeyState, SendInput, INPUT, INPUT_0, INPUT_KEYBOARD, KEYBDINPUT, KEYEVENTF_KEYUP, VIRTUAL_KEY, VK_CONTROL, VK_LWIN,
        VK_MENU, VK_RWIN, VK_SHIFT,
    };
    use windows::Win32::UI::Shell::{DragQueryFileW, DROPFILES, HDROP};
    use windows::Win32::UI::WindowsAndMessaging::{
        CreateWindowExW, DefWindowProcW, DispatchMessageW, GetForegroundWindow, GetMessageW, KillTimer, RegisterClassW, SetTimer,
        HWND_MESSAGE, MSG, WINDOW_EX_STYLE, WINDOW_STYLE, WM_CLIPBOARDUPDATE, WM_TIMER, WNDCLASSW,
    };

    const CF_UNICODETEXT: u32 = 13;
    const CF_HDROP: u32 = 15;

    /// How long after a change the clipboard is read. At once, the app that
    /// copied may still be writing it (OLE apps flush their data right after
    /// the change), and reading then holds the clipboard open so its write
    /// fails. Changes this close together are read once.
    const SETTLE_MS: u32 = 100;
    const SETTLE_TIMER: usize = 1;

    static APP: OnceLock<AppHandle> = OnceLock::new();
    /// The clipboard's sequence number when it was last read, so a change
    /// that was already read isn't again.
    static READ_SEQUENCE: AtomicU32 = AtomicU32::new(0);
    /// The listening window, which also owns what this app puts on the clipboard.
    static WINDOW: AtomicIsize = AtomicIsize::new(0);

    pub fn watch(app: AppHandle) {
        let _ = APP.set(app);
        // SAFETY: a message-only window made, listened on and pumped on this
        // thread for as long as the app runs.
        unsafe {
            let instance = GetModuleHandleW(None).unwrap_or_default();
            let class = WNDCLASSW {
                lpfnWndProc: Some(window_proc),
                hInstance: instance.into(),
                lpszClassName: w!("BetterSearchClipboard"),
                ..Default::default()
            };
            if RegisterClassW(&class) == 0 {
                log::error!("Couldn't register the clipboard listener, so nothing copied is added to the clipboard history.");
                return;
            }
            let hwnd = match CreateWindowExW(
                WINDOW_EX_STYLE::default(),
                w!("BetterSearchClipboard"),
                PCWSTR::null(),
                WINDOW_STYLE::default(),
                0,
                0,
                0,
                0,
                Some(HWND_MESSAGE),
                None,
                Some(instance.into()),
                None,
            ) {
                Ok(hwnd) => hwnd,
                Err(e) => {
                    log::error!("Couldn't make the clipboard listener, so nothing copied is added to the clipboard history. Details: {e}");
                    return;
                }
            };
            WINDOW.store(hwnd.0 as isize, Ordering::SeqCst);
            if let Err(e) = AddClipboardFormatListener(hwnd) {
                log::error!("Couldn't listen for clipboard changes, so nothing copied is added to the clipboard history. Details: {e}");
                return;
            }
            let mut msg = MSG::default();
            while GetMessageW(&mut msg, None, 0, 0).as_bool() {
                DispatchMessageW(&msg);
            }
        }
    }

    unsafe extern "system" fn window_proc(hwnd: HWND, msg: u32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
        if msg == WM_CLIPBOARDUPDATE {
            // Restarts the wait if one is already running.
            unsafe { SetTimer(Some(hwnd), SETTLE_TIMER, SETTLE_MS, None) };
            return LRESULT(0);
        }
        if msg == WM_TIMER && wparam.0 == SETTLE_TIMER {
            let _ = unsafe { KillTimer(Some(hwnd), SETTLE_TIMER) };
            let sequence = unsafe { GetClipboardSequenceNumber() };
            if READ_SEQUENCE.swap(sequence, Ordering::SeqCst) == sequence {
                return LRESULT(0);
            }
            if let Some(app) = APP.get() {
                // SAFETY: on the listener's thread, with its window.
                if let Some((kind, text)) = unsafe { read(hwnd) } {
                    super::copied(app, kind, text);
                }
            }
            return LRESULT(0);
        }
        unsafe { DefWindowProcW(hwnd, msg, wparam, lparam) }
    }

    /// The clipboard can be held open by another app for a moment.
    unsafe fn open(owner: HWND) -> bool {
        for _ in 0..10 {
            if unsafe { OpenClipboard(Some(owner)) }.is_ok() {
                return true;
            }
            std::thread::sleep(Duration::from_millis(15));
        }
        false
    }

    /// What was copied: files (their paths, one per line) or text. None for
    /// anything else, and for what's marked as not for clipboard history.
    unsafe fn read(owner: HWND) -> Option<(&'static str, String)> {
        if !unsafe { open(owner) } {
            return None;
        }
        let found = unsafe { read_open() };
        let _ = unsafe { CloseClipboard() };
        found
    }

    unsafe fn read_open() -> Option<(&'static str, String)> {
        if unsafe { private() } {
            return None;
        }
        if unsafe { IsClipboardFormatAvailable(CF_HDROP) }.is_ok() {
            let HANDLE(data) = unsafe { GetClipboardData(CF_HDROP) }.ok()?;
            let drop = HDROP(data);
            let count = unsafe { DragQueryFileW(drop, u32::MAX, None) };
            let mut paths = Vec::new();
            for i in 0..count {
                let len = unsafe { DragQueryFileW(drop, i, None) } as usize;
                let mut buf = vec![0u16; len + 1];
                let got = unsafe { DragQueryFileW(drop, i, Some(&mut buf)) } as usize;
                if got > 0 {
                    paths.push(String::from_utf16_lossy(&buf[..got]));
                }
            }
            return (!paths.is_empty()).then(|| ("files", paths.join("\n")));
        }
        if unsafe { IsClipboardFormatAvailable(CF_UNICODETEXT) }.is_ok() {
            let HANDLE(data) = unsafe { GetClipboardData(CF_UNICODETEXT) }.ok()?;
            let global = HGLOBAL(data);
            let size = unsafe { GlobalSize(global) } / 2;
            // Too big to keep: not even read.
            if size > super::MAX_BYTES {
                return None;
            }
            let ptr = unsafe { GlobalLock(global) } as *const u16;
            if ptr.is_null() {
                return None;
            }
            // SAFETY: the locked block holds `size` UTF-16 units, NUL-ended
            // within them.
            let units = unsafe { std::slice::from_raw_parts(ptr, size) };
            let end = units.iter().position(|&c| c == 0).unwrap_or(units.len());
            let text = String::from_utf16_lossy(&units[..end]);
            let _ = unsafe { GlobalUnlock(global) };
            return Some(("text", text));
        }
        None
    }

    /// Whether the app that copied asked for it to stay out of clipboard
    /// history: the formats password managers (and Windows' own clipboard
    /// history) use for that.
    unsafe fn private() -> bool {
        let format = |name: PCWSTR| unsafe { RegisterClipboardFormatW(name) };
        let has = |format: u32| format != 0 && unsafe { IsClipboardFormatAvailable(format) }.is_ok();
        if has(format(w!("ExcludeClipboardContentFromMonitorProcessing"))) || has(format(w!("Clipboard Viewer Ignore"))) {
            return true;
        }
        // A DWORD: 0 keeps it out of the history (Windows+V's own rule).
        let can_include = format(w!("CanIncludeInClipboardHistory"));
        if has(can_include) {
            if let Ok(HANDLE(data)) = unsafe { GetClipboardData(can_include) } {
                let global = HGLOBAL(data);
                let ptr = unsafe { GlobalLock(global) } as *const u32;
                if !ptr.is_null() {
                    let value = if unsafe { GlobalSize(global) } >= 4 { unsafe { ptr.read_unaligned() } } else { 1 };
                    let _ = unsafe { GlobalUnlock(global) };
                    if value == 0 {
                        return true;
                    }
                }
            }
        }
        false
    }

    /// A movable global block holding `bytes`, for the clipboard to own.
    unsafe fn global(bytes: &[u8]) -> Result<HGLOBAL, String> {
        let block = unsafe { GlobalAlloc(GMEM_MOVEABLE, bytes.len()) }.map_err(|e| e.to_string())?;
        let ptr = unsafe { GlobalLock(block) } as *mut u8;
        if ptr.is_null() {
            let _ = unsafe { GlobalFree(Some(block)) };
            return Err("Couldn't copy the clip.".into());
        }
        // SAFETY: the block was just allocated with room for `bytes`.
        unsafe { std::ptr::copy_nonoverlapping(bytes.as_ptr(), ptr, bytes.len()) };
        let _ = unsafe { GlobalUnlock(block) };
        Ok(block)
    }

    fn wide(text: &str) -> Vec<u8> {
        text.encode_utf16().chain(Some(0)).flat_map(u16::to_le_bytes).collect()
    }

    /// Puts a clip on the clipboard: text as text, files as Explorer copies
    /// them (pasting makes copies of them).
    pub fn set(kind: &str, text: &str) -> Result<(), String> {
        let owner = HWND(WINDOW.load(Ordering::SeqCst) as _);
        if owner.0.is_null() {
            return Err("The clipboard listener isn't running.".into());
        }
        let mut blocks: Vec<(u32, Vec<u8>)> = Vec::new();
        if kind == "files" {
            // DROPFILES, then each path NUL-ended, then one more NUL.
            let header = DROPFILES { pFiles: size_of::<DROPFILES>() as u32, pt: POINT::default(), fNC: false.into(), fWide: true.into() };
            // SAFETY: DROPFILES is plain data.
            let mut bytes =
                unsafe { std::slice::from_raw_parts(&header as *const DROPFILES as *const u8, size_of::<DROPFILES>()) }.to_vec();
            for path in text.lines().filter(|l| !l.is_empty()) {
                bytes.extend(wide(path));
            }
            bytes.extend([0, 0]);
            blocks.push((CF_HDROP, bytes));
            // DROPEFFECT_COPY, so Explorer pastes copies rather than moving them.
            let effect = unsafe { RegisterClipboardFormatW(w!("Preferred DropEffect")) };
            blocks.push((effect, 1u32.to_le_bytes().to_vec()));
        } else {
            blocks.push((CF_UNICODETEXT, wide(text)));
        }
        // SAFETY: the clipboard is opened before it's written and closed on
        // every path after; a block the clipboard took is its to free.
        unsafe {
            if !open(owner) {
                return Err("Another app is using the clipboard. Try again.".into());
            }
            let result = (|| {
                EmptyClipboard().map_err(|e| e.to_string())?;
                for (format, bytes) in &blocks {
                    let block = global(bytes)?;
                    if SetClipboardData(*format, Some(HANDLE(block.0))).is_err() {
                        let _ = GlobalFree(Some(block));
                        return Err("Couldn't copy the clip.".to_string());
                    }
                }
                Ok(())
            })();
            let _ = CloseClipboard();
            result
        }
    }

    fn key(vk: VIRTUAL_KEY, up: bool) -> INPUT {
        INPUT {
            r#type: INPUT_KEYBOARD,
            Anonymous: INPUT_0 {
                ki: KEYBDINPUT { wVk: vk, dwFlags: if up { KEYEVENTF_KEYUP } else { Default::default() }, ..Default::default() },
            },
        }
    }

    /// Once another window than the search (`ours`) is in front, presses
    /// Ctrl+V in it. Gives up, leaving the clip on the clipboard, if none
    /// comes to the front, or while keys are still held that would turn
    /// Ctrl+V into another shortcut.
    pub fn paste_when_away(ours: isize) {
        let started = Instant::now();
        let held = |vk: VIRTUAL_KEY| (unsafe { GetAsyncKeyState(vk.0 as i32) } as u16 & 0x8000) != 0;
        loop {
            let front = unsafe { GetForegroundWindow() }.0 as isize;
            let modifiers = [VK_SHIFT, VK_MENU, VK_LWIN, VK_RWIN, VK_CONTROL].into_iter().any(held);
            if front != 0 && front != ours && !modifiers {
                break;
            }
            if started.elapsed() > Duration::from_millis(800) {
                return;
            }
            std::thread::sleep(Duration::from_millis(15));
        }
        // The app that came to the front takes a moment to focus its field.
        std::thread::sleep(Duration::from_millis(60));
        let v = VIRTUAL_KEY(b'V' as u16);
        let inputs = [key(VK_CONTROL, false), key(v, false), key(v, true), key(VK_CONTROL, true)];
        // SAFETY: plain keyboard input, sized as SendInput asks.
        let sent = unsafe { SendInput(&inputs, size_of::<INPUT>() as i32) };
        if sent as usize != inputs.len() {
            log::info!("Clipboard history: couldn't paste into the app in front; the clip is on the clipboard.");
        }
    }
}

#[cfg(not(windows))]
mod imp {
    pub fn watch(_app: tauri::AppHandle) {}
    pub fn set(_kind: &str, _text: &str) -> Result<(), String> {
        Err("The clipboard history needs Windows.".into())
    }
}
