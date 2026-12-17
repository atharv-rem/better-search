// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Atharv Remeshan. Part of Better Search: see LICENSE, and NOTICE for the additional terms.

//! What the browser sign-ins share (Sign in with ChatGPT in chatgpt.rs, Sign
//! in with OpenRouter in openrouter.rs): PKCE and random values, and a one-off
//! listener on 127.0.0.1 the browser comes back to.

use std::{
    sync::atomic::{AtomicU64, Ordering},
    time::Duration,
};

use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use ring::{
    digest,
    rand::{SecureRandom, SystemRandom},
};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{TcpListener, TcpStream},
};

pub fn random_bytes<const N: usize>() -> Result<[u8; N], String> {
    let mut bytes = [0u8; N];
    SystemRandom::new().fill(&mut bytes).map_err(|_| "Couldn't make a random value.".to_string())?;
    Ok(bytes)
}

/// A fresh random value for `state`, `nonce` or the PKCE verifier (43
/// characters of base64url, the shortest verifier PKCE allows).
pub fn random_token() -> Result<String, String> {
    Ok(URL_SAFE_NO_PAD.encode(random_bytes::<32>()?))
}

pub fn pkce_challenge(verifier: &str) -> String {
    URL_SAFE_NO_PAD.encode(digest::digest(&digest::SHA256, verifier.as_bytes()))
}

/// What the browser sent back to the listener.
pub struct Callback {
    pub params: Vec<(String, String)>,
    pub stream: TcpStream,
}

impl Callback {
    pub fn get(&self, name: &str) -> Option<&str> {
        self.params.iter().find(|(k, _)| k == name).map(|(_, v)| v.as_str())
    }
}

/// Binds the callback listener on 127.0.0.1: `preferred` port, else any free
/// one. Gives the address to send the browser back to. `what` finishes
/// "Couldn't get ready for ...".
pub async fn listen(preferred: u16, path: &str, what: &str) -> Result<(TcpListener, String), String> {
    let listener = match TcpListener::bind(("127.0.0.1", preferred)).await {
        Ok(l) => l,
        Err(_) => TcpListener::bind(("127.0.0.1", 0)).await.map_err(|e| format!("Couldn't get ready for {what}: {e}"))?,
    };
    let port = listener.local_addr().map_err(|e| e.to_string())?.port();
    Ok((listener, format!("http://127.0.0.1:{port}{path}")))
}

/// Waits for the browser to come back to `path` with a callback `accept`
/// takes (its `state` is this attempt's); anything else (a favicon, a stray
/// request) gets a 404. A callback `accept` turns down gets an error page and
/// the wait goes on: any web page open in the browser can send a request to
/// 127.0.0.1, and one with a made-up code mustn't end the real sign-in. None
/// when `attempts` moved past `attempt` (cancelled, or a newer sign-in) or
/// after `timeout`.
pub async fn wait_for_callback(
    listener: &TcpListener,
    path: &str,
    attempts: &AtomicU64,
    attempt: u64,
    timeout: Duration,
    accept: impl Fn(&Callback) -> bool,
) -> Option<Callback> {
    let deadline = tokio::time::Instant::now() + timeout;
    loop {
        if attempts.load(Ordering::SeqCst) != attempt || tokio::time::Instant::now() >= deadline {
            return None;
        }
        let Ok(Ok((mut stream, _))) = tokio::time::timeout(Duration::from_millis(500), listener.accept()).await else {
            continue;
        };
        let Some(target) = read_request_target(&mut stream).await else { continue };
        let Ok(url) = url::Url::parse(&format!("http://127.0.0.1{target}")) else { continue };
        if url.path() != path {
            let _ = stream.write_all(b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n").await;
            continue;
        }
        let params = url.query_pairs().map(|(k, v)| (k.into_owned(), v.into_owned())).collect();
        let callback = Callback { params, stream };
        if !accept(&callback) {
            reply(callback.stream, false, "This isn't the sign-in Better Search is waiting for, so it was ignored.").await;
            continue;
        }
        return Some(callback);
    }
}

/// The path and query of a GET, from its request line.
async fn read_request_target(stream: &mut TcpStream) -> Option<String> {
    let mut buf = Vec::with_capacity(2048);
    let mut chunk = [0u8; 2048];
    while !buf.windows(4).any(|w| w == b"\r\n\r\n") {
        if buf.len() > 16 * 1024 {
            return None;
        }
        let n = tokio::time::timeout(Duration::from_secs(5), stream.read(&mut chunk)).await.ok()?.ok()?;
        if n == 0 {
            break;
        }
        buf.extend_from_slice(&chunk[..n]);
    }
    let text = String::from_utf8_lossy(&buf);
    let mut words = text.lines().next()?.split_whitespace();
    (words.next()? == "GET").then_some(())?;
    words.next().filter(|t| t.starts_with('/')).map(String::from)
}

/// The page the browser shows once it's back.
pub async fn reply(mut stream: TcpStream, ok: bool, message: &str) {
    let escaped = message.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;");
    let title = if ok { "You're signed in" } else { "Sign-in didn't finish" };
    let body = format!(
        "<!doctype html><html lang=\"en\"><head><meta charset=\"utf-8\"><title>Better Search</title>\
         <meta name=\"viewport\" content=\"width=device-width,initial-scale=1\"></head>\
         <body style=\"margin:0;min-height:100vh;display:grid;place-items:center;background:#0a0a0a;color:#e4e4e7;\
         font:14px/1.5 system-ui,-apple-system,'Segoe UI',sans-serif\"><main style=\"max-width:420px;padding:24px;text-align:center\">\
         <h1 style=\"font-size:18px;font-weight:600;color:#fff;margin:0 0 8px\">{title}</h1>\
         <p style=\"margin:0;color:#a1a1aa\">{escaped}</p></main></body></html>"
    );
    let response = format!(
        "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nCache-Control: no-store\r\n\
         Referrer-Policy: no-referrer\r\nConnection: close\r\n\r\n{body}",
        body.len()
    );
    let _ = stream.write_all(response.as_bytes()).await;
    let _ = stream.shutdown().await;
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pkce_matches_the_rfc_example() {
        // RFC 7636, appendix B.
        assert_eq!(pkce_challenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"), "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM");
        assert_eq!(random_token().unwrap().len(), 43);
    }

    #[test]
    fn waits_for_the_callback_path_only() {
        tauri::async_runtime::block_on(callback_path_only());
    }

    async fn callback_path_only() {
        let attempts = AtomicU64::new(1);
        let (listener, uri) = listen(0, "/callback", "a test").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        assert_eq!(uri, format!("http://127.0.0.1:{port}/callback"));
        let browser = tauri::async_runtime::spawn(async move {
            let mut pages = Vec::new();
            // A favicon; then what another web page could send (no state, a
            // wrong one), which mustn't end the sign-in; then the real one.
            for target in ["/favicon.ico", "/callback?code=evil", "/callback?code=evil&state=guess", "/callback?code=abc&state=s%201"] {
                let mut s = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
                s.write_all(format!("GET {target} HTTP/1.1\r\nHost: x\r\n\r\n").as_bytes()).await.unwrap();
                let mut out = Vec::new();
                let _ = s.read_to_end(&mut out).await;
                pages.push(String::from_utf8_lossy(&out).into_owned());
            }
            pages
        });
        let callback =
            wait_for_callback(&listener, "/callback", &attempts, 1, Duration::from_secs(10), |c| c.get("state") == Some("s 1"))
                .await
                .unwrap();
        assert_eq!(callback.get("code"), Some("abc"));
        assert_eq!(callback.get("state"), Some("s 1"));
        reply(callback.stream, true, "<done>").await;
        let pages = browser.await.unwrap();
        assert!(pages[0].starts_with("HTTP/1.1 404"));
        assert!(pages[1].contains("isn't the sign-in"), "{}", pages[1]);
        assert!(pages[2].contains("isn't the sign-in"));
        assert!(pages[3].contains("&lt;done&gt;"));
        // A cancelled attempt stops waiting.
        attempts.store(2, Ordering::SeqCst);
        assert!(wait_for_callback(&listener, "/callback", &attempts, 1, Duration::from_secs(10), |_| true).await.is_none());
    }
}
