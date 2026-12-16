// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Atharv Remeshan. Part of Better Search: see LICENSE, and NOTICE for the additional terms.

//! Files attached to a question for ChatGPT (Sign in with ChatGPT). The plan's
//! route has no Files upload API, so each file goes inside the request itself
//! (developers.openai.com/siwc/token-sharing-open-source/preview-limitations):
//! images as `input_image` data URLs, PDFs as `input_file` with `file_data`,
//! and text files as `input_text`. Nothing is kept by OpenAI (`store: false`):
//! asking again sends them again. The files are read here, never by the page.

use std::path::Path;

use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::{json, Value};

/// Files one question may carry.
pub const MAX_FILES: usize = 5;
/// An image or PDF; OpenAI's own cap for a request's files is 50 MB.
const MAX_FILE_BYTES: u64 = 20 * 1024 * 1024;
/// All of a question's files together.
const MAX_TOTAL_BYTES: u64 = 40 * 1024 * 1024;
/// A text file: past this it's more than a model reads well in one go.
const MAX_TEXT_BYTES: u64 = 512 * 1024;

/// Keep in step with `ATTACHABLE` in src/lib/ai.ts.
const IMAGES: [(&str, &str); 5] =
    [("png", "image/png"), ("jpg", "image/jpeg"), ("jpeg", "image/jpeg"), ("webp", "image/webp"), ("gif", "image/gif")];
const TEXT: [&str; 34] = [
    "txt", "md", "markdown", "csv", "tsv", "json", "jsonl", "log", "xml", "html", "htm", "yaml", "yml", "toml", "ini", "cfg",
    "rs", "ts", "tsx", "js", "jsx", "py", "go", "java", "kt", "c", "h", "cpp", "hpp", "cs", "css", "sql", "sh", "ps1",
];

enum Kind {
    Image(&'static str),
    Pdf,
    Text,
}

fn kind_of(path: &Path) -> Option<Kind> {
    let ext = path.extension()?.to_str()?.to_ascii_lowercase();
    if let Some((_, mime)) = IMAGES.iter().find(|(e, _)| *e == ext) {
        return Some(Kind::Image(mime));
    }
    if ext == "pdf" {
        return Some(Kind::Pdf);
    }
    TEXT.contains(&ext.as_str()).then_some(Kind::Text)
}

fn name_of(path: &Path) -> String {
    path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_else(|| "file".into())
}

fn megabytes(bytes: u64) -> u64 {
    bytes / (1024 * 1024)
}

/// The Responses API content parts for `paths`, in order; an error to show
/// for the first file that can't go.
fn read(paths: &[String]) -> Result<Vec<Value>, String> {
    if paths.len() > MAX_FILES {
        return Err(format!("Attach up to {MAX_FILES} files to a question."));
    }
    let mut total = 0;
    let mut parts = Vec::with_capacity(paths.len());
    for path in paths {
        let path = Path::new(path);
        let name = name_of(path);
        let kind = kind_of(path).ok_or_else(|| format!("ChatGPT can't read {name}. Attach a PDF, an image or a text file."))?;
        let size = std::fs::metadata(path).map_err(|_| format!("Couldn't open {name}. It may have been moved or deleted."))?.len();
        let cap = if matches!(kind, Kind::Text) { MAX_TEXT_BYTES } else { MAX_FILE_BYTES };
        if size > cap {
            return Err(match kind {
                Kind::Text => format!("{name} is too long to attach (over {} KB).", cap / 1024),
                _ => format!("{name} is too big to attach (over {} MB).", megabytes(cap)),
            });
        }
        total += size;
        if total > MAX_TOTAL_BYTES {
            return Err(format!("The attached files are too big together (over {} MB).", megabytes(MAX_TOTAL_BYTES)));
        }
        let bytes = std::fs::read(path).map_err(|_| format!("Couldn't read {name}."))?;
        parts.push(part(&name, &kind, &bytes));
    }
    Ok(parts)
}

fn part(name: &str, kind: &Kind, bytes: &[u8]) -> Value {
    match kind {
        Kind::Image(mime) => json!({
            "type": "input_image",
            "image_url": format!("data:{mime};base64,{}", STANDARD.encode(bytes)),
            "detail": "auto",
        }),
        Kind::Pdf => json!({
            "type": "input_file",
            "filename": name,
            "file_data": format!("data:application/pdf;base64,{}", STANDARD.encode(bytes)),
        }),
        Kind::Text => json!({
            "type": "input_text",
            "text": format!("Attached file {name}:\n\n{}", String::from_utf8_lossy(bytes)),
        }),
    }
}

/// `read`, off the async runtime: the files can be large.
pub async fn parts(paths: Vec<String>) -> Result<Vec<Value>, String> {
    if paths.is_empty() {
        return Ok(Vec::new());
    }
    tauri::async_runtime::spawn_blocking(move || read(&paths)).await.map_err(|_| "Couldn't read the attached files.".to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn knows_what_it_can_send() {
        assert!(matches!(kind_of(Path::new(r"C:\a\b.PNG")), Some(Kind::Image("image/png"))));
        assert!(matches!(kind_of(Path::new("b.jpg")), Some(Kind::Image("image/jpeg"))));
        assert!(matches!(kind_of(Path::new("b.pdf")), Some(Kind::Pdf)));
        assert!(matches!(kind_of(Path::new("notes.md")), Some(Kind::Text)));
        assert!(kind_of(Path::new("song.mp3")).is_none());
        assert!(kind_of(Path::new("README")).is_none());
    }

    #[test]
    fn builds_parts() {
        let image = part("a.png", &Kind::Image("image/png"), b"hi");
        assert_eq!(image["type"], "input_image");
        assert_eq!(image["image_url"], "data:image/png;base64,aGk=");
        let pdf = part("a.pdf", &Kind::Pdf, b"hi");
        assert_eq!(pdf["filename"], "a.pdf");
        assert_eq!(pdf["file_data"], "data:application/pdf;base64,aGk=");
        assert_eq!(part("a.txt", &Kind::Text, b"hi")["text"], "Attached file a.txt:\n\nhi");
    }

    #[test]
    fn turns_down_what_it_cant_send() {
        let too_many: Vec<String> = (0..=MAX_FILES).map(|i| format!("{i}.png")).collect();
        assert!(read(&too_many).unwrap_err().contains("up to"));
        assert!(read(&["clip.mp4".into()]).unwrap_err().contains("can't read clip.mp4"));
        assert!(read(&[r"C:\no\such\file.pdf".into()]).unwrap_err().contains("Couldn't open"));
        assert!(read(&[]).unwrap().is_empty());
    }
}
