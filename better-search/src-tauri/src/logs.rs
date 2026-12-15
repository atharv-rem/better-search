// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Atharv Remeshan. Part of Better Search: see LICENSE, and NOTICE for the additional terms.

use std::path::Path;
use std::time::{SystemTime, UNIX_EPOCH};

use tauri::plugin::TauriPlugin;
use tauri::{AppHandle, Manager, Runtime};
use tauri_plugin_log::log;

/// The log file, in the app's log folder (`LogDir` in `run`).
const FILE_NAME: &str = "better-search.log";

/// Entries older than this many days are removed from the log file when the
/// app starts, and not shown in the meantime (it can run for weeks).
const KEEP_DAYS: i64 = 10;

/// Removes the log file's old entries as the app starts. Registered before
/// the log plugin, which opens the file in its own setup: plugins are set up
/// in the order they're added. The file isn't touched once the log plugin has
/// it, as the plugin keeps its own count of the file's size.
pub fn prune_plugin<R: Runtime>() -> TauriPlugin<R> {
    tauri::plugin::Builder::new("log-prune")
        .setup(|app, _api| {
            if let Ok(dir) = app.path().app_log_dir() {
                // No logger yet to report a failure to; the next start tries again.
                if let Err(e) = prune(&dir.join(FILE_NAME), cutoff()) {
                    eprintln!("Couldn't remove old entries from the log file. Details: {e}");
                }
            }
            Ok(())
        })
        .build()
}

/// The first day whose entries are kept, in days since 1970-01-01.
fn cutoff() -> i64 {
    let now = SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_secs());
    // The day in UTC: off by part of a day from the log's local dates at
    // most, which only keeps a few hours more or less.
    now as i64 / 86_400 - KEEP_DAYS
}

/// Rewrites the file without the entries from before `cutoff`, or deletes it
/// when none are left.
fn prune(path: &Path, cutoff: i64) -> std::io::Result<()> {
    let text = match std::fs::read(path) {
        Ok(bytes) => String::from_utf8_lossy(&bytes).into_owned(),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(e) => return Err(e),
    };
    match recent_part(&text, cutoff) {
        None => Ok(()),
        Some(kept) if kept.is_empty() => std::fs::remove_file(path),
        Some(kept) => {
            let temp = path.with_extension("log.tmp");
            std::fs::write(&temp, kept)?;
            std::fs::rename(&temp, path)
        }
    }
}

/// The text from the first entry dated `cutoff` or later, or None when
/// nothing is older. Entries are in time order, so the old ones are a prefix.
fn recent_part(text: &str, cutoff: i64) -> Option<String> {
    let mut offset = 0;
    for line in text.split_inclusive('\n') {
        if let Some((date, ..)) = parse(line) {
            if day_number(date).is_some_and(|day| day >= cutoff) {
                return (offset > 0).then(|| text[offset..].to_string());
            }
        }
        offset += line.len();
    }
    Some(String::new())
}

/// "2026-10-27" as days since 1970-01-01.
fn day_number(date: &str) -> Option<i64> {
    let mut parts = date.splitn(3, '-').map(|p| p.parse::<i64>().ok());
    let (y, m, d) = (parts.next()??, parts.next()??, parts.next()??);
    if !(1..=12).contains(&m) || !(1..=31).contains(&d) {
        return None;
    }
    // Howard Hinnant's days_from_civil.
    let y = if m <= 2 { y - 1 } else { y };
    let era = y.div_euclid(400);
    let yoe = y - era * 400;
    let doy = (153 * ((m + 9) % 12) + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    Some(era * 146_097 + doe - 719_468)
}

// How to write a log message, so a person and an agent reading a bug report
// can both follow it without the code:
//
// - Say what happened in plain words, as a sentence: "Couldn't read drive
//   D:'s change journal", not "USN read: err".
// - Then what it means for the user, or what the app does about it: "so
//   checking every folder for missed changes instead (slower)".
// - Put the raw error last, after "Details: ", so the sentence still reads
//   when it's long or cryptic.
// - Name drives as "drive C:", and settings by where they are: "Settings >
//   Indexing > Rebuild index".
// - Warnings are problems the app works around; errors are problems that
//   leave something not working. Only these are stored. Info lines (started,
//   caught up, indexed N files) show in the terminal in development only.

/// Writes a sidecar's line to the log. The Go programs have no levels of
/// their own: a line starting "ERROR: " or "WARN: " is logged at that level.
pub fn relay(source: &str, line: &[u8]) {
    let line = String::from_utf8_lossy(line);
    let line = line.trim_end();
    if let Some(msg) = line.strip_prefix("ERROR: ") {
        log::error!("[{source}] {msg}");
    } else if let Some(msg) = line.strip_prefix("WARN: ") {
        log::warn!("[{source}] {msg}");
    } else {
        log::info!("[{source}] {line}");
    }
}

#[derive(serde::Serialize)]
pub struct Entry {
    date: String,
    time: String,
    level: &'static str,
    source: String,
    message: String,
}

/// At most this many, newest first.
const MAX_ENTRIES: usize = 200;

/// The errors and warnings in the log file from the last KEEP_DAYS days, for
/// the Troubleshooting page.
/// Only those are stored (the log file's filter in `run`); older files may
/// still hold info lines, which are skipped. Async, so reading the file stays
/// off the main thread.
#[tauri::command]
pub async fn recent_log(app: AppHandle) -> Result<Vec<Entry>, String> {
    let path = app.path().app_log_dir().map_err(|e| e.to_string())?.join(FILE_NAME);
    let text = match std::fs::read(&path) {
        Ok(bytes) => String::from_utf8_lossy(&bytes).into_owned(),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(e) => return Err(e.to_string()),
    };

    let cutoff = cutoff();
    let mut entries: Vec<Entry> = Vec::new();
    // Whether the last entry was kept, so the lines of a message that spans
    // several follow it.
    let mut kept = false;
    for line in text.lines() {
        let Some((date, time, target, level, message)) = parse(line) else {
            if kept {
                if let Some(last) = entries.last_mut() {
                    last.message.push('\n');
                    last.message.push_str(line);
                }
            }
            continue;
        };
        let level = match level {
            "ERROR" => "error",
            "WARN" => "warn",
            _ => {
                kept = false;
                continue;
            }
        };
        if day_number(date).is_some_and(|day| day < cutoff) {
            kept = false;
            continue;
        }
        let (source, message) = source(target, message);
        entries.push(Entry {
            date: date.into(),
            time: time.into(),
            level,
            source,
            message: message.into(),
        });
        kept = true;
    }
    entries.reverse();
    entries.truncate(MAX_ENTRIES);
    Ok(entries)
}

const LEVELS: [&str; 5] = ["ERROR", "WARN", "INFO", "DEBUG", "TRACE"];

/// "[2026-10-27][07:43:28][WARN][better_search_lib] message" in parts, as
/// (date, time, target, level, message). The plugin swaps level and target
/// once given a timezone strategy, so lines from before then have them the
/// other way round.
fn parse(line: &str) -> Option<(&str, &str, &str, &str, &str)> {
    let mut rest = line;
    let mut field = || {
        let inner = rest.strip_prefix('[')?;
        let end = inner.find(']')?;
        rest = &inner[end + 1..];
        Some(&inner[..end])
    };
    let (date, time, a, b) = (field()?, field()?, field()?, field()?);
    let (target, level) = if LEVELS.contains(&a) { (b, a) } else { (a, b) };
    Some((date, time, target, level, rest.trim_start()))
}

/// Which program wrote it: a relayed sidecar line names its own, the rest
/// come from the app or one of its plugins.
fn source<'a>(target: &str, message: &'a str) -> (String, &'a str) {
    for name in ["backend", "watcher"] {
        if let Some(msg) = message.strip_prefix(&format!("[{name}] ")) {
            // The helper relays the elevated indexer's lines.
            return match msg.strip_prefix("[indexer] ") {
                Some(msg) => ("indexer".into(), msg),
                None => (name.into(), msg),
            };
        }
    }
    let crate_name = target.split("::").next().unwrap_or(target);
    let source = match crate_name {
        "better_search_lib" => "app",
        other => other.strip_prefix("tauri_plugin_").unwrap_or(other),
    };
    (source.into(), message)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn counts_days() {
        assert_eq!(day_number("1970-01-01"), Some(0));
        assert_eq!(day_number("2000-03-01"), Some(11_017));
        assert_eq!(day_number("2026-12-08"), Some(20_795));
        assert_eq!(day_number("2026-13-01"), None);
        assert_eq!(day_number("x"), None);
    }

    #[test]
    fn keeps_the_recent_part() {
        let text = "[2026-11-20][10:00:00][WARN][a] old\n  more of old\n[2026-12-01][10:00:00][ERROR][a] new\n  more of new\n";
        let cutoff = day_number("2026-11-28").unwrap();
        assert_eq!(
            recent_part(text, cutoff).as_deref(),
            Some("[2026-12-01][10:00:00][ERROR][a] new\n  more of new\n")
        );
        // Nothing older: left alone.
        assert_eq!(recent_part(text, day_number("2026-11-01").unwrap()), None);
        // Everything older: nothing left.
        assert_eq!(recent_part(text, day_number("2026-12-05").unwrap()).as_deref(), Some(""));
    }

    #[test]
    fn parses_entries() {
        assert_eq!(
            parse("[2026-10-27][07:43:28][better_search_lib][WARN] [backend] [indexer] Skipping D: access denied"),
            Some(("2026-10-27", "07:43:28", "better_search_lib", "WARN", "[backend] [indexer] Skipping D: access denied"))
        );
        assert_eq!(
            parse("[2026-10-27][07:43:28][ERROR][better_search_lib::logs] [watcher] x"),
            Some(("2026-10-27", "07:43:28", "better_search_lib::logs", "ERROR", "[watcher] x"))
        );
        assert_eq!(parse("  a continued line"), None);
    }

    #[test]
    fn names_the_source() {
        assert_eq!(source("better_search_lib", "[backend] [indexer] x"), ("indexer".into(), "x"));
        assert_eq!(source("better_search_lib", "[watcher] Watch C:: x"), ("watcher".into(), "Watch C:: x"));
        assert_eq!(source("better_search_lib", "Backend exited"), ("app".into(), "Backend exited"));
        assert_eq!(source("tauri_plugin_updater::updater", "x"), ("updater".into(), "x"));
    }
}
