// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Atharv Remeshan. Part of Better Search: see LICENSE, and NOTICE for the additional terms.

//! Sign in with OpenRouter, instead of pasting a key. This is OpenRouter's
//! PKCE flow (openrouter.ai/docs/guides/overview/auth/oauth): the browser
//! opens OpenRouter's `/auth` page, the user approves a key for Better Search
//! (and can set its credit limit and expiry there), and comes back to a
//! one-off listener on 127.0.0.1 with a code that only this attempt's PKCE
//! verifier can exchange for the key.
//!
//! What comes back is an ordinary OpenRouter API key on the user's account:
//! it's checked and saved like a pasted one (ai.rs), in Windows Credential
//! Manager, and spends the user's OpenRouter credits (its free models need
//! none). There's no client registration, ID token or refresh: signing out is
//! removing the key, and the key itself is deleted on OpenRouter's key page.

use std::{
    sync::atomic::{AtomicU64, Ordering},
    sync::OnceLock,
    time::Duration,
};

use ring::digest;
use serde_json::{json, Value};
use tauri::AppHandle;
use tauri_plugin_log::log;
use tauri_plugin_opener::OpenerExt;

use crate::ai::{self, KeyStatus};
use crate::loopback;
use crate::web_search::vault;

const AUTH_URL: &str = "https://openrouter.ai/auth";
const EXCHANGE_URL: &str = "https://openrouter.ai/api/v1/auth/keys";
/// Where the signed-in owner of a key manages it, by the key's SHA-256.
const KEY_PAGE: &str = "https://openrouter.ai/keys/";
/// The provider in ai.rs whose key this is.
const PROVIDER: &str = "openrouter";
/// Prefills the key's name on OpenRouter's page.
const KEY_LABEL: &str = "Better Search";
const CALLBACK_PATH: &str = "/callback";
/// OpenRouter names a local app by its host and port, so a fixed port keeps
/// the name the same from one sign-in to the next; any free one when taken.
const PREFERRED_PORT: u16 = 47615;
/// How long a sign-in waits for the browser.
const SIGN_IN_TIMEOUT: Duration = Duration::from_secs(10 * 60);
/// OpenRouter's codes are good for 10 minutes; the exchange takes seconds.
const EXCHANGE_TIMEOUT: Duration = Duration::from_secs(30);

/// Bumped by each sign-in and by `openrouter_cancel_sign_in`: a sign-in still
/// waiting for the browser stops.
static SIGNING_IN: AtomicU64 = AtomicU64::new(0);

/// Never follows a redirect, which would take the code and verifier along.
fn client() -> &'static reqwest::Client {
    static CLIENT: OnceLock<reqwest::Client> = OnceLock::new();
    CLIENT.get_or_init(|| {
        crate::web_search::install_tls_provider();
        reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(10))
            .timeout(EXCHANGE_TIMEOUT)
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .expect("HTTP client")
    })
}

/// The address of OpenRouter's approval page for this attempt.
fn auth_url(callback_url: &str, challenge: &str, state: &str) -> Result<url::Url, String> {
    url::Url::parse_with_params(
        AUTH_URL,
        [
            ("callback_url", callback_url),
            ("code_challenge", challenge),
            ("code_challenge_method", "S256"),
            ("state", state),
            ("key_label", KEY_LABEL),
        ],
    )
    .map_err(|e| e.to_string())
}

/// The key on OpenRouter's key page, by its SHA-256 in hex.
fn key_page(key: &str) -> String {
    let hash = digest::digest(&digest::SHA256, key.as_bytes());
    KEY_PAGE.to_string() + &hash.as_ref().iter().map(|b| format!("{b:02x}")).collect::<String>()
}

/// Signs in with OpenRouter in the default browser, waits for it to finish,
/// then checks and saves the key it made.
#[tauri::command]
pub async fn openrouter_sign_in(app: AppHandle) -> Result<KeyStatus, String> {
    let attempt = SIGNING_IN.fetch_add(1, Ordering::SeqCst) + 1;
    let (listener, callback_url) = loopback::listen(PREFERRED_PORT, CALLBACK_PATH, "the OpenRouter sign-in").await?;
    let state = loopback::random_token()?;
    let verifier = loopback::random_token()?;
    let challenge = loopback::pkce_challenge(&verifier);
    let auth = auth_url(&callback_url, &challenge, &state)?;
    app.opener()
        .open_url(auth.as_str(), None::<&str>)
        .map_err(|_| "Couldn't open your browser to sign in.".to_string())?;

    // This attempt's state, or nothing at all: OpenRouter comes back with
    // neither a code nor the state when the user declines.
    let ours = |c: &loopback::Callback| match c.get("state") {
        Some(s) => s == state,
        None => c.get("code").is_none(),
    };
    let Some(callback) = loopback::wait_for_callback(&listener, CALLBACK_PATH, &SIGNING_IN, attempt, SIGN_IN_TIMEOUT, ours).await else {
        return Err(if SIGNING_IN.load(Ordering::SeqCst) == attempt {
            "The sign-in timed out. Try again.".into()
        } else {
            "Sign-in cancelled.".into()
        });
    };
    drop(listener);

    let result = finish_sign_in(&callback, &state, &verifier).await;
    let (ok, page) = match &result {
        Ok(_) => (true, "Better Search can now answer with OpenRouter. You can close this tab.".to_string()),
        Err(e) => (false, format!("{e} You can close this tab and return to Better Search.")),
    };
    loopback::reply(callback.stream, ok, &page).await;
    if result.is_ok() {
        log::info!("OpenRouter sign-in: signed in.");
    }
    result
}

async fn finish_sign_in(callback: &loopback::Callback, state: &str, verifier: &str) -> Result<KeyStatus, String> {
    // OpenRouter comes back without a code (or the state) when it's declined.
    let Some(code) = callback.get("code").filter(|c| !c.is_empty()) else {
        return Err("You didn't allow Better Search to use OpenRouter.".into());
    };
    // A code that isn't for this attempt is never exchanged.
    if callback.get("state") != Some(state) {
        return Err("The sign-in didn't match the one Better Search started.".into());
    }
    let key = exchange(code, verifier).await?;
    // Checked with OpenRouter and saved as a pasted key would be.
    ai::check_and_save(PROVIDER, &key).await
}

/// Trades the code, with this attempt's verifier, for the key.
async fn exchange(code: &str, verifier: &str) -> Result<String, String> {
    let response = client()
        .post(EXCHANGE_URL)
        .json(&json!({ "code": code, "code_verifier": verifier, "code_challenge_method": "S256" }))
        .send()
        .await
        .map_err(|_| "Couldn't reach OpenRouter to finish the sign-in. Check your internet connection.".to_string())?;
    let status = response.status().as_u16();
    let body: Value = response.json().await.unwrap_or_default();
    if status != 200 {
        log::warn!("OpenRouter sign-in: the code exchange failed (error {status}).");
        return Err(describe_exchange_error(status, &body));
    }
    body["key"]
        .as_str()
        .map(str::trim)
        .filter(|k| !k.is_empty())
        .map(String::from)
        .ok_or_else(|| "OpenRouter didn't send a key. Try again.".into())
}

fn describe_exchange_error(status: u16, body: &Value) -> String {
    let reason = body["error"]["message"].as_str().or(body["error"].as_str()).or(body["message"].as_str()).unwrap_or_default();
    if status == 403 && reason.to_ascii_lowercase().contains("expired") {
        return "The sign-in expired before it finished. Try again.".into();
    }
    match status {
        403 => "OpenRouter didn't accept the sign-in. Try again.".into(),
        _ if !reason.is_empty() => format!("OpenRouter didn't finish the sign-in: {}", reason.chars().take(200).collect::<String>()),
        _ => format!("OpenRouter didn't finish the sign-in (error {status})."),
    }
}

/// Stops a sign-in that's waiting for the browser.
#[tauri::command]
pub fn openrouter_cancel_sign_in() {
    SIGNING_IN.fetch_add(1, Ordering::SeqCst);
}

/// Where the saved key can be renamed, limited or deleted on OpenRouter (for
/// the account that owns it); None without a key. Only the key's hash leaves
/// the shell.
#[tauri::command]
pub fn openrouter_key_page() -> Option<String> {
    vault::read(&format!("ai/{PROVIDER}")).map(|key| key_page(&key))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn builds_the_approval_address() {
        let url = auth_url("http://127.0.0.1:47615/callback", "chal", "st").unwrap();
        assert_eq!(url.host_str(), Some("openrouter.ai"));
        assert_eq!(url.path(), "/auth");
        let get = |k: &str| url.query_pairs().find(|(n, _)| n == k).map(|(_, v)| v.into_owned());
        assert_eq!(get("callback_url").as_deref(), Some("http://127.0.0.1:47615/callback"));
        assert_eq!(get("code_challenge").as_deref(), Some("chal"));
        assert_eq!(get("code_challenge_method").as_deref(), Some("S256"));
        assert_eq!(get("state").as_deref(), Some("st"));
        assert_eq!(get("key_label").as_deref(), Some("Better Search"));
    }

    #[test]
    fn links_the_key_by_its_hash() {
        // SHA-256 of "abc".
        assert_eq!(key_page("abc"), "https://openrouter.ai/keys/ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    }

    #[test]
    fn describes_exchange_errors() {
        assert!(describe_exchange_error(403, &json!({ "error": { "message": "Authorization code expired" } })).contains("expired"));
        assert!(describe_exchange_error(403, &json!({ "error": { "message": "Invalid code or code_verifier" } })).contains("didn't accept"));
        assert!(describe_exchange_error(400, &json!({ "error": { "message": "Invalid code_challenge_method" } })).contains("code_challenge_method"));
        assert!(describe_exchange_error(500, &Value::Null).contains("500"));
    }
}
