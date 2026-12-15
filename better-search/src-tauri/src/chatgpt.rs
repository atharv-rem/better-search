// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Atharv Remeshan. Part of Better Search: see LICENSE, and NOTICE for the additional terms.

//! Sign in with ChatGPT, so questions are answered with the usage included in
//! the user's ChatGPT plan instead of an API key. This follows OpenAI's flow
//! for open-source apps (developers.openai.com/siwc/token-sharing-open-source):
//!
//! - The first sign-in registers Better Search for that ChatGPT account
//!   (`client_id=dynamic_agent_client`); the callback brings the client ID
//!   OpenAI issued, which every later sign-in, refresh and sign-out uses.
//! - The browser comes back to a one-off listener on 127.0.0.1 (never
//!   "localhost"); PKCE, state and nonce are fresh for each attempt.
//! - The ID token's RS256 signature is checked against OpenAI's published
//!   keys, and plan use needs the granted `chatgpt.tokens.use.direct` scope.
//! - Answers go to the public Responses API (`POST /v1/responses`) with
//!   `store: false` and `stream: true`, never to ChatGPT's own backend.
//!
//! The tokens never reach the pages: they live in a file encrypted for this
//! Windows user (DPAPI) and every request is made from here, as with the API
//! keys (ai.rs).

use std::{
    path::PathBuf,
    sync::{
        atomic::{AtomicU64, Ordering},
        OnceLock,
    },
    time::{Duration, SystemTime, UNIX_EPOCH},
};

use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use ring::{
    digest,
    rand::{SecureRandom, SystemRandom},
    signature,
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::{AppHandle, Manager, State};
use tauri_plugin_log::log;
use tauri_plugin_opener::OpenerExt;
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{TcpListener, TcpStream},
    sync::Mutex,
};

use crate::settings::{self, SettingsState};

const ISSUER: &str = "https://auth.openai.com";
const DISCOVERY_URL: &str = "https://auth.openai.com/.well-known/openid-configuration";
const AUTHORIZE_URL: &str = "https://auth.openai.com/api/accounts/authorize";
const TOKEN_URL: &str = "https://auth.openai.com/api/accounts/oauth/token";
/// The audience of the access token, sent as `resource` on every grant.
const RESOURCE: &str = "https://api.openai.com/v1";
/// Where the Responses API and the model list are.
pub const API_BASE: &str = "https://api.openai.com/v1";
/// Where users see and limit what each app uses of their plan.
pub const USAGE_URL: &str = "https://chatgpt.com/settings/usage";
/// The client ID that starts a first-time registration; never saved.
const NEW_REGISTRATION: &str = "dynamic_agent_client";
/// Shown to the user when they approve the app; the same on every install.
const AGENT_NAME: &str = "Better Search";
const SCOPES: &str = "openid profile email offline_access resource.invoke chatgpt.tokens.use.direct";
/// Without it, the sign-in is kept but the plan isn't used for answers.
const PLAN_SCOPE: &str = "chatgpt.tokens.use.direct";
const CALLBACK_PATH: &str = "/auth/callback";
/// The port OpenAI's examples use; another free one when it's taken (only the
/// port of the callback may vary).
const PREFERRED_PORT: u16 = 1455;
/// How long a sign-in waits for the browser.
const SIGN_IN_TIMEOUT: Duration = Duration::from_secs(10 * 60);
/// Clock skew allowed when checking the ID token, as in OpenAI's examples.
const LEEWAY: u64 = 5;
/// Renew the access token this long before it expires.
const REFRESH_AHEAD: u64 = 120;

// ---------------------------------------------------------------------------
// What's saved

/// Everything kept between runs, in `chatgpt.dat` next to the settings.
#[derive(Serialize, Deserialize, Default)]
struct Store {
    /// This install's host ID ("urn:uuid:…"), made once before its first
    /// sign-in and kept for good, as OpenAI asks.
    host_id: String,
    /// Each ChatGPT account registered on this PC. A signed-out one keeps its
    /// issued client ID so signing in again reuses it.
    accounts: Vec<Account>,
    /// The client ID of the account in use; None when signed out.
    active: Option<String>,
    /// The "You're using your ChatGPT plan" welcome was shown (only once).
    welcomed: bool,
}

#[derive(Serialize, Deserialize, Clone)]
struct Account {
    /// Issued by OpenAI at registration ("oaiapp_…"), bound to this account
    /// and the workspace chosen then.
    client_id: String,
    /// The verified ID token's `sub`.
    subject: String,
    email: String,
    name: String,
    /// None once signed out.
    tokens: Option<Tokens>,
}

#[derive(Serialize, Deserialize, Clone)]
struct Tokens {
    access_token: String,
    /// Rotates: each refresh brings a new one.
    refresh_token: String,
    /// Kept for `id_token_hint` on the next sign-in to this account.
    id_token: String,
    scopes: Vec<String>,
    /// Unix seconds.
    expires_at: u64,
    /// Unix seconds; 0 when OpenAI didn't say.
    #[serde(default)]
    earliest_refresh_at: u64,
}

impl Tokens {
    fn plan(&self) -> bool {
        self.scopes.iter().any(|s| s == PLAN_SCOPE)
    }
}

impl Store {
    fn active(&self) -> Option<&Account> {
        let id = self.active.as_deref()?;
        self.accounts.iter().find(|a| a.client_id == id && a.tokens.is_some())
    }

    fn account_mut(&mut self, client_id: &str) -> Option<&mut Account> {
        self.accounts.iter_mut().find(|a| a.client_id == client_id)
    }
}

/// Held while the store is read and written back, and while tokens are
/// renewed, so two refreshes never race a rotating refresh token.
fn lock() -> &'static Mutex<()> {
    static LOCK: OnceLock<Mutex<()>> = OnceLock::new();
    LOCK.get_or_init(|| Mutex::new(()))
}

fn store_path(app: &AppHandle) -> Result<PathBuf, String> {
    app.path()
        .app_config_dir()
        .map(|dir| dir.join("chatgpt.dat"))
        .map_err(|_| "Couldn't find the app's data folder.".to_string())
}

fn load(app: &AppHandle) -> Store {
    let Ok(path) = store_path(app) else { return Store::default() };
    let Ok(sealed) = std::fs::read(&path) else { return Store::default() };
    match protect::open(&sealed).and_then(|bytes| serde_json::from_slice(&bytes).map_err(|e| e.to_string())) {
        Ok(store) => store,
        Err(e) => {
            log::warn!("ChatGPT sign-in: the saved sign-in couldn't be read ({e}); starting signed out.");
            Store::default()
        }
    }
}

/// Written whole to a temporary file, then moved over the old one.
fn save(app: &AppHandle, store: &Store) -> Result<(), String> {
    let path = store_path(app)?;
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| format!("Couldn't save the ChatGPT sign-in: {e}"))?;
    }
    let json = serde_json::to_vec(store).map_err(|e| e.to_string())?;
    let sealed = protect::seal(&json)?;
    let temp = path.with_extension("dat.tmp");
    std::fs::write(&temp, sealed).map_err(|e| format!("Couldn't save the ChatGPT sign-in: {e}"))?;
    std::fs::rename(&temp, &path).map_err(|e| format!("Couldn't save the ChatGPT sign-in: {e}"))
}

/// The saved sign-in, encrypted for the current Windows user with DPAPI, so
/// another user of the PC (or a copy of the file) can't read the tokens.
#[cfg(windows)]
mod protect {
    use windows::Win32::Foundation::{LocalFree, HLOCAL};
    use windows::Win32::Security::Cryptography::{
        CryptProtectData, CryptUnprotectData, CRYPTPROTECT_UI_FORBIDDEN, CRYPT_INTEGER_BLOB,
    };

    /// Ties the data to this use, so other apps' DPAPI blobs don't open as it.
    const ENTROPY: &[u8] = b"better-search/chatgpt-sign-in";

    fn run(data: &[u8], seal: bool) -> Result<Vec<u8>, String> {
        let input = CRYPT_INTEGER_BLOB { cbData: data.len() as u32, pbData: data.as_ptr() as *mut u8 };
        let entropy = CRYPT_INTEGER_BLOB { cbData: ENTROPY.len() as u32, pbData: ENTROPY.as_ptr() as *mut u8 };
        let mut output = CRYPT_INTEGER_BLOB::default();
        let result = unsafe {
            if seal {
                CryptProtectData(&input, None, Some(&entropy), None, None, CRYPTPROTECT_UI_FORBIDDEN, &mut output)
            } else {
                CryptUnprotectData(&input, None, Some(&entropy), None, None, CRYPTPROTECT_UI_FORBIDDEN, &mut output)
            }
        };
        result.map_err(|e| e.message())?;
        let bytes = unsafe { std::slice::from_raw_parts(output.pbData, output.cbData as usize).to_vec() };
        unsafe { LocalFree(Some(HLOCAL(output.pbData as _))) };
        Ok(bytes)
    }

    pub fn seal(data: &[u8]) -> Result<Vec<u8>, String> {
        run(data, true).map_err(|e| format!("Couldn't save the ChatGPT sign-in: {e}"))
    }

    pub fn open(data: &[u8]) -> Result<Vec<u8>, String> {
        run(data, false)
    }
}

#[cfg(not(windows))]
mod protect {
    pub fn seal(_data: &[u8]) -> Result<Vec<u8>, String> {
        Err("Signing in with ChatGPT needs Windows.".into())
    }

    pub fn open(_data: &[u8]) -> Result<Vec<u8>, String> {
        Err("needs Windows".into())
    }
}

fn now() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0)
}

fn random_bytes<const N: usize>() -> Result<[u8; N], String> {
    let mut bytes = [0u8; N];
    SystemRandom::new().fill(&mut bytes).map_err(|_| "Couldn't make a random value.".to_string())?;
    Ok(bytes)
}

/// A fresh random value for `state`, `nonce` or the PKCE verifier (43
/// characters of base64url, the shortest verifier PKCE allows).
fn random_token() -> Result<String, String> {
    Ok(URL_SAFE_NO_PAD.encode(random_bytes::<32>()?))
}

/// "urn:uuid:" and a random (version 4) UUID.
fn new_host_id() -> Result<String, String> {
    let mut b = random_bytes::<16>()?;
    b[6] = (b[6] & 0x0f) | 0x40;
    b[8] = (b[8] & 0x3f) | 0x80;
    let hex: String = b.iter().map(|x| format!("{x:02x}")).collect();
    Ok(format!("urn:uuid:{}-{}-{}-{}-{}", &hex[0..8], &hex[8..12], &hex[12..16], &hex[16..20], &hex[20..32]))
}

fn pkce_challenge(verifier: &str) -> String {
    URL_SAFE_NO_PAD.encode(digest::digest(&digest::SHA256, verifier.as_bytes()))
}

// ---------------------------------------------------------------------------
// OpenAI's endpoints

/// Like ai.rs's client, it never follows a redirect, which would take a token
/// along to wherever it pointed.
fn client() -> &'static reqwest::Client {
    static CLIENT: OnceLock<reqwest::Client> = OnceLock::new();
    CLIENT.get_or_init(|| {
        crate::web_search::install_tls_provider();
        reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(10))
            .timeout(Duration::from_secs(30))
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .expect("HTTP client")
    })
}

/// What OpenAI's discovery document says, read once per run.
#[derive(Clone)]
struct Discovery {
    jwks_uri: String,
    revocation_endpoint: Option<String>,
}

async fn discovery() -> Result<Discovery, String> {
    static CACHE: OnceLock<Discovery> = OnceLock::new();
    if let Some(d) = CACHE.get() {
        return Ok(d.clone());
    }
    let unreachable = || "Couldn't reach OpenAI to sign in. Check your internet connection.".to_string();
    let doc: Value = client()
        .get(DISCOVERY_URL)
        .send()
        .await
        .map_err(|_| unreachable())?
        .error_for_status()
        .map_err(|_| unreachable())?
        .json()
        .await
        .map_err(|_| unreachable())?;
    // Only OpenAI's own issuer and addresses on it are trusted.
    let on_issuer = |v: &Value| v.as_str().filter(|u| u.starts_with(&format!("{ISSUER}/"))).map(String::from);
    if doc["issuer"].as_str() != Some(ISSUER) {
        return Err("OpenAI's sign-in settings didn't look right, so Better Search stopped.".into());
    }
    let found = Discovery {
        jwks_uri: on_issuer(&doc["jwks_uri"]).ok_or_else(unreachable)?,
        revocation_endpoint: on_issuer(&doc["revocation_endpoint"]),
    };
    Ok(CACHE.get_or_init(|| found).clone())
}

/// What the token endpoint sends for a code or a refresh.
#[derive(Deserialize)]
struct TokenResponse {
    access_token: String,
    #[serde(default)]
    refresh_token: Option<String>,
    #[serde(default)]
    id_token: Option<String>,
    #[serde(default)]
    expires_in: Option<u64>,
    #[serde(default)]
    scope: Option<String>,
    #[serde(default)]
    earliest_refresh_at: Option<Value>,
}

/// Why the token endpoint said no.
enum GrantError {
    /// The refresh token (or code) can't be used again: sign in again.
    Unusable,
    /// The client ID isn't valid for this flow.
    InvalidClient,
    /// Nothing reached OpenAI, or it failed on its side: keep the tokens.
    Temporary,
    Other(String),
}

async fn token_request(form: &[(&str, &str)]) -> Result<TokenResponse, GrantError> {
    let response = client().post(TOKEN_URL).form(form).send().await.map_err(|_| GrantError::Temporary)?;
    let status = response.status();
    if status.is_success() {
        return response.json().await.map_err(|_| GrantError::Other("OpenAI sent a sign-in Better Search couldn't read.".into()));
    }
    if status.is_server_error() {
        return Err(GrantError::Temporary);
    }
    let body: Value = response.json().await.unwrap_or_default();
    let code = body["error"].as_str().or(body["error"]["code"].as_str()).unwrap_or_default().to_string();
    Err(match code.as_str() {
        "invalid_grant" | "invalid_refresh_token" | "token_expired" | "refresh_token_expired" | "refresh_token_invalidated"
        | "refresh_token_reused" => GrantError::Unusable,
        "invalid_client" => GrantError::InvalidClient,
        _ => GrantError::Other(match body["error_description"].as_str().or(body["error"]["message"].as_str()) {
            Some(why) => format!("OpenAI didn't finish the sign-in: {}", why.chars().take(200).collect::<String>()),
            None => format!("OpenAI didn't finish the sign-in (error {}).", status.as_u16()),
        }),
    })
}

fn earliest(value: &Option<Value>) -> u64 {
    match value {
        Some(Value::Number(n)) => n.as_u64().unwrap_or(0),
        Some(Value::String(s)) => s.parse().unwrap_or(0),
        _ => 0,
    }
}

fn split_scopes(scope: &str) -> Vec<String> {
    scope.split_whitespace().map(String::from).collect()
}

// ---------------------------------------------------------------------------
// The ID token

#[derive(Debug, PartialEq)]
struct Identity {
    subject: String,
    email: String,
    name: String,
}

/// Checks the ID token's signature against OpenAI's published keys, then its
/// issuer, audience (the issued client ID), expiry and nonce.
async fn verify_id_token(id_token: &str, client_id: &str, nonce: &str) -> Result<Identity, String> {
    let bad = || "OpenAI's sign-in couldn't be verified, so Better Search didn't use it. Try again.".to_string();
    let mut parts = id_token.split('.');
    let (Some(head), Some(body), Some(sig), None) = (parts.next(), parts.next(), parts.next(), parts.next()) else {
        return Err(bad());
    };
    let header: Value = URL_SAFE_NO_PAD.decode(head).ok().and_then(|b| serde_json::from_slice(&b).ok()).ok_or_else(bad)?;
    let kid = header["kid"].as_str().filter(|k| !k.is_empty()).ok_or_else(bad)?;
    if header["alg"] != "RS256" {
        return Err(bad());
    }
    let signature_bytes = URL_SAFE_NO_PAD.decode(sig).map_err(|_| bad())?;
    let (n, e) = signing_key(kid).await?;
    signature::RsaPublicKeyComponents { n: &n, e: &e }
        .verify(&signature::RSA_PKCS1_2048_8192_SHA256, format!("{head}.{body}").as_bytes(), &signature_bytes)
        .map_err(|_| bad())?;
    let claims: Value = URL_SAFE_NO_PAD.decode(body).ok().and_then(|b| serde_json::from_slice(&b).ok()).ok_or_else(bad)?;
    check_claims(&claims, client_id, nonce, now()).map_err(|why| {
        log::warn!("ChatGPT sign-in: the ID token was turned down ({why}).");
        bad()
    })
}

/// The claims an ID token must have, apart from its signature.
fn check_claims(claims: &Value, client_id: &str, nonce: &str, now: u64) -> Result<Identity, &'static str> {
    if claims["iss"].as_str() != Some(ISSUER) {
        return Err("issuer");
    }
    let audience_ok = match &claims["aud"] {
        Value::String(aud) => aud == client_id,
        Value::Array(auds) => auds.iter().any(|a| a.as_str() == Some(client_id)),
        _ => false,
    };
    if !audience_ok {
        return Err("audience");
    }
    let exp = claims["exp"].as_u64().ok_or("expiry")?;
    if exp + LEEWAY <= now {
        return Err("expired");
    }
    claims["iat"].as_u64().ok_or("issued-at")?;
    if claims["nonce"].as_str() != Some(nonce) {
        return Err("nonce");
    }
    let subject = claims["sub"].as_str().map(str::trim).filter(|s| !s.is_empty()).ok_or("subject")?;
    Ok(Identity {
        subject: subject.to_string(),
        email: claims["email"].as_str().unwrap_or_default().to_string(),
        name: claims["name"].as_str().unwrap_or_default().to_string(),
    })
}

/// The RSA key (modulus, exponent) OpenAI signs with under `kid`. The key set
/// is fetched again when it doesn't have `kid`, as keys rotate.
async fn signing_key(kid: &str) -> Result<(Vec<u8>, Vec<u8>), String> {
    static KEYS: OnceLock<std::sync::Mutex<Value>> = OnceLock::new();
    let keys = KEYS.get_or_init(|| std::sync::Mutex::new(Value::Null));
    let find = |set: &Value| -> Option<(Vec<u8>, Vec<u8>)> {
        let key = set["keys"].as_array()?.iter().find(|k| {
            k["kid"] == kid
                && k["kty"] == "RSA"
                && (k["alg"].is_null() || k["alg"] == "RS256")
                && (k["use"].is_null() || k["use"] == "sig")
        })?;
        Some((URL_SAFE_NO_PAD.decode(key["n"].as_str()?).ok()?, URL_SAFE_NO_PAD.decode(key["e"].as_str()?).ok()?))
    };
    if let Some(found) = find(&keys.lock().unwrap()) {
        return Ok(found);
    }
    let unreachable = || "Couldn't reach OpenAI to check the sign-in. Check your internet connection.".to_string();
    let set: Value = client()
        .get(discovery().await?.jwks_uri)
        .send()
        .await
        .map_err(|_| unreachable())?
        .error_for_status()
        .map_err(|_| unreachable())?
        .json()
        .await
        .map_err(|_| unreachable())?;
    let found = find(&set);
    *keys.lock().unwrap() = set;
    found.ok_or_else(|| "OpenAI's sign-in couldn't be verified, so Better Search didn't use it. Try again.".into())
}

// ---------------------------------------------------------------------------
// Signing in

/// Bumped by each sign-in and by `chatgpt_cancel_sign_in`: a sign-in still
/// waiting for the browser stops.
static SIGNING_IN: AtomicU64 = AtomicU64::new(0);

/// What the settings page shows.
#[derive(Serialize)]
pub struct Status {
    /// The account in use; None when signed out.
    account: Option<AccountInfo>,
    /// Accounts signed in before, to sign in to again.
    saved: Vec<SavedAccount>,
    /// The first-time welcome was shown.
    welcomed: bool,
    usage_url: &'static str,
}

#[derive(Serialize)]
struct AccountInfo {
    email: String,
    name: String,
    /// Answers may use the ChatGPT plan (the user granted it).
    plan: bool,
}

#[derive(Serialize)]
struct SavedAccount {
    /// The issued client ID, to pass back to `chatgpt_sign_in`.
    id: String,
    email: String,
}

fn status_of(store: &Store) -> Status {
    let active = store.active();
    Status {
        account: active.map(|a| AccountInfo {
            email: a.email.clone(),
            name: a.name.clone(),
            plan: a.tokens.as_ref().is_some_and(Tokens::plan),
        }),
        saved: store
            .accounts
            .iter()
            .filter(|a| active.is_none_or(|act| act.client_id != a.client_id))
            .map(|a| SavedAccount { id: a.client_id.clone(), email: a.email.clone() })
            .collect(),
        welcomed: store.welcomed,
        usage_url: USAGE_URL,
    }
}

#[tauri::command]
pub async fn chatgpt_status(app: AppHandle) -> Status {
    let _guard = lock().lock().await;
    status_of(&load(&app))
}

/// What the browser sent back to the listener.
struct Callback {
    params: Vec<(String, String)>,
    stream: TcpStream,
}

impl Callback {
    fn get(&self, name: &str) -> Option<&str> {
        self.params.iter().find(|(k, _)| k == name).map(|(_, v)| v.as_str())
    }
}

/// Binds the callback listener: the usual port, else any free one.
async fn listen() -> Result<(TcpListener, String), String> {
    let listener = match TcpListener::bind(("127.0.0.1", PREFERRED_PORT)).await {
        Ok(l) => l,
        Err(_) => TcpListener::bind(("127.0.0.1", 0))
            .await
            .map_err(|e| format!("Couldn't get ready for the ChatGPT sign-in: {e}"))?,
    };
    let port = listener.local_addr().map_err(|e| e.to_string())?.port();
    Ok((listener, format!("http://127.0.0.1:{port}{CALLBACK_PATH}")))
}

/// Waits for the browser to come back to the callback path; anything else
/// (a favicon, a stray request) gets a 404. None when cancelled or timed out.
async fn wait_for_callback(listener: &TcpListener, attempt: u64) -> Option<Callback> {
    let deadline = tokio::time::Instant::now() + SIGN_IN_TIMEOUT;
    loop {
        if SIGNING_IN.load(Ordering::SeqCst) != attempt || tokio::time::Instant::now() >= deadline {
            return None;
        }
        let Ok(Ok((mut stream, _))) = tokio::time::timeout(Duration::from_millis(500), listener.accept()).await else {
            continue;
        };
        let Some(target) = read_request_target(&mut stream).await else { continue };
        let Ok(url) = url::Url::parse(&format!("http://127.0.0.1{target}")) else { continue };
        if url.path() != CALLBACK_PATH {
            let _ = stream.write_all(b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n").await;
            continue;
        }
        let params = url.query_pairs().map(|(k, v)| (k.into_owned(), v.into_owned())).collect();
        return Some(Callback { params, stream });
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
async fn reply(mut stream: TcpStream, ok: bool, message: &str) {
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

/// Signs in with ChatGPT in the default browser and waits for it to finish.
/// `account`: the client ID of a saved account to sign in to again; None
/// registers a new one. `reconsent`: asks the account in use again for
/// permission to use its plan (after it was declined).
#[tauri::command]
pub async fn chatgpt_sign_in(app: AppHandle, account: Option<String>, reconsent: bool) -> Result<Status, String> {
    let attempt = SIGNING_IN.fetch_add(1, Ordering::SeqCst) + 1;

    // The host ID is made and saved before the first sign-in.
    let (host_id, existing) = {
        let _guard = lock().lock().await;
        let mut store = load(&app);
        if store.host_id.is_empty() {
            store.host_id = new_host_id()?;
            save(&app, &store)?;
        }
        let wanted = if reconsent { store.active.clone() } else { account };
        let existing = match wanted {
            Some(id) => Some(store.accounts.iter().find(|a| a.client_id == id).cloned().ok_or("That ChatGPT account isn't saved anymore.")?),
            None => None,
        };
        (store.host_id.clone(), existing)
    };

    let (listener, redirect_uri) = listen().await?;
    let state = random_token()?;
    let nonce = random_token()?;
    let verifier = random_token()?;
    let challenge = pkce_challenge(&verifier);

    let mut params: Vec<(&str, &str)> = vec![
        ("response_type", "code"),
        ("redirect_uri", &redirect_uri),
        ("scope", SCOPES),
        ("resource", RESOURCE),
        ("state", &state),
        ("nonce", &nonce),
        ("code_challenge", &challenge),
        ("code_challenge_method", "S256"),
        ("ext_agent_host_id", &host_id),
    ];
    match &existing {
        None => {
            params.push(("client_id", NEW_REGISTRATION));
            params.push(("agent_name_hint", AGENT_NAME));
        }
        Some(saved) => {
            params.push(("client_id", &saved.client_id));
            if let Some(tokens) = &saved.tokens {
                params.push(("id_token_hint", &tokens.id_token));
            }
            if !saved.email.is_empty() {
                params.push(("login_hint", &saved.email));
            }
            if reconsent {
                params.push(("prompt", "consent"));
            }
        }
    }
    let authorize = url::Url::parse_with_params(AUTHORIZE_URL, &params).map_err(|e| e.to_string())?;
    // The address can carry an ID token: it's never logged.
    app.opener()
        .open_url(authorize.as_str(), None::<&str>)
        .map_err(|_| "Couldn't open your browser to sign in.".to_string())?;

    let Some(callback) = wait_for_callback(&listener, attempt).await else {
        return Err(if SIGNING_IN.load(Ordering::SeqCst) == attempt {
            "The sign-in timed out. Try again.".into()
        } else {
            "Sign-in cancelled.".into()
        });
    };
    drop(listener);

    let result = finish_sign_in(&app, &callback, &state, &nonce, &verifier, &redirect_uri, existing.as_ref()).await;
    let page = match &result {
        Ok(store_status) if store_status.account.as_ref().is_some_and(|a| a.plan) => {
            (true, "Better Search can now answer with your ChatGPT plan. You can close this tab.".to_string())
        }
        Ok(_) => (true, "You can close this tab and return to Better Search.".to_string()),
        Err(e) => (false, format!("{e} You can close this tab and return to Better Search.")),
    };
    reply(callback.stream, page.0, &page.1).await;
    result
}

async fn finish_sign_in(
    app: &AppHandle,
    callback: &Callback,
    state: &str,
    nonce: &str,
    verifier: &str,
    redirect_uri: &str,
    existing: Option<&Account>,
) -> Result<Status, String> {
    // The state first: a callback that isn't for this attempt is ignored.
    if callback.get("state") != Some(state) {
        return Err("The sign-in didn't match the one Better Search started.".into());
    }
    if let Some(error) = callback.get("error") {
        return Err(if error == "access_denied" {
            "You didn't allow Better Search to sign in.".into()
        } else {
            format!("OpenAI didn't finish the sign-in ({}).", error.chars().take(60).collect::<String>())
        });
    }
    let code = callback.get("code").filter(|c| !c.is_empty()).ok_or("OpenAI didn't finish the sign-in.")?;
    // A new registration brings its issued client ID; signing in again keeps
    // the saved one, and a different one is turned down.
    let client_id = match existing {
        None => callback
            .get("client_id")
            .filter(|id| !id.is_empty() && *id != NEW_REGISTRATION)
            .ok_or("OpenAI didn't finish registering Better Search. Try again.")?
            .to_string(),
        Some(saved) => {
            if callback.get("client_id").is_some_and(|id| id != saved.client_id) {
                return Err("OpenAI sent back a different registration than the one saved, so Better Search didn't use it.".into());
            }
            saved.client_id.clone()
        }
    };

    let granted = token_request(&[
        ("grant_type", "authorization_code"),
        ("client_id", &client_id),
        ("code", code),
        ("code_verifier", verifier),
        ("redirect_uri", redirect_uri),
        ("resource", RESOURCE),
    ])
    .await
    .map_err(|e| match e {
        GrantError::Unusable => "The sign-in expired before it finished. Try again.".to_string(),
        GrantError::InvalidClient => "OpenAI didn't accept Better Search's registration. Try again.".to_string(),
        GrantError::Temporary => "Couldn't reach OpenAI to finish the sign-in. Check your internet connection.".to_string(),
        GrantError::Other(why) => why,
    })?;
    let id_token = granted.id_token.clone().ok_or("OpenAI didn't send who signed in.")?;
    let identity = verify_id_token(&id_token, &client_id, nonce).await?;
    if let Some(saved) = existing {
        if saved.subject != identity.subject {
            return Err(format!("That's a different ChatGPT account than {}. Sign in with that one, or add the other as a new account.", saved.email));
        }
    }
    let refresh_token = granted.refresh_token.clone().ok_or("OpenAI didn't send a way to stay signed in.")?;
    // The token response's scopes decide whether the plan may be used.
    let scopes = split_scopes(granted.scope.as_deref().unwrap_or_default());
    let tokens = Tokens {
        access_token: granted.access_token,
        refresh_token,
        id_token,
        scopes,
        expires_at: now() + granted.expires_in.unwrap_or(3600),
        earliest_refresh_at: earliest(&granted.earliest_refresh_at),
    };

    let _guard = lock().lock().await;
    let mut store = load(app);
    let account = Account {
        client_id: client_id.clone(),
        subject: identity.subject,
        email: identity.email,
        name: identity.name,
        tokens: Some(tokens),
    };
    match store.account_mut(&client_id) {
        Some(saved) => *saved = account,
        None => store.accounts.push(account),
    }
    store.active = Some(client_id);
    save(app, &store)?;
    log::info!("ChatGPT sign-in: signed in.");
    Ok(status_of(&store))
}

/// Stops a sign-in that's waiting for the browser.
#[tauri::command]
pub fn chatgpt_cancel_sign_in() {
    SIGNING_IN.fetch_add(1, Ordering::SeqCst);
}

/// The first-time welcome was seen; it isn't shown again.
#[tauri::command]
pub async fn chatgpt_welcomed(app: AppHandle) -> Result<(), String> {
    let _guard = lock().lock().await;
    let mut store = load(&app);
    store.welcomed = true;
    save(&app, &store)
}

#[derive(Serialize)]
pub struct SignedOut {
    status: Status,
    /// OpenAI confirmed the sign-in can't be renewed anymore. When it
    /// couldn't be reached, the tokens are still forgotten here, and the user
    /// can disconnect Better Search in ChatGPT's settings.
    revoked: bool,
}

/// Ends the renewable session with OpenAI, then forgets the tokens. The
/// account's registration is kept, to sign in to it again.
#[tauri::command]
pub async fn chatgpt_sign_out(app: AppHandle, state: State<'_, SettingsState>) -> Result<SignedOut, String> {
    let _guard = lock().lock().await;
    let mut store = load(&app);
    let Some(client_id) = store.active.take() else {
        return Ok(SignedOut { status: status_of(&store), revoked: true });
    };
    let tokens = store.account_mut(&client_id).and_then(|a| a.tokens.take());
    let revoked = match tokens {
        Some(tokens) => revoke(&client_id, &tokens.refresh_token).await,
        None => true,
    };
    save(&app, &store)?;
    drop(_guard);

    // Questions that went to ChatGPT are off again, as when a key is removed.
    let current = state.0.lock().unwrap().clone();
    if current.ai.provider == "chatgpt" {
        let mut changed = current;
        changed.ai.provider = "off".into();
        settings::update_settings(app.clone(), state, changed)?;
    }
    let store = {
        let _guard = lock().lock().await;
        load(&app)
    };
    Ok(SignedOut { status: status_of(&store), revoked })
}

/// Revokes the refresh token, retrying a few times when OpenAI can't be
/// reached. An empty 200 is success, also for a token that was already dead.
async fn revoke(client_id: &str, refresh_token: &str) -> bool {
    let Ok(Some(endpoint)) = discovery().await.map(|d| d.revocation_endpoint) else {
        return false;
    };
    let form = [("token", refresh_token), ("token_type_hint", "refresh_token"), ("client_id", client_id)];
    for wait in [0, 500, 1500, 3000] {
        tokio::time::sleep(Duration::from_millis(wait)).await;
        match client().post(&endpoint).form(&form).send().await {
            Ok(r) if r.status().is_success() => return true,
            Ok(r) if !r.status().is_server_error() => {
                log::warn!("ChatGPT sign-out: OpenAI didn't revoke the sign-in (error {}).", r.status().as_u16());
                return false;
            }
            _ => {}
        }
    }
    log::warn!("ChatGPT sign-out: couldn't reach OpenAI to revoke the sign-in.");
    false
}

// ---------------------------------------------------------------------------
// For answers (ai.rs)

/// The access token for the account in use, renewed first when it's about
/// to expire. `force` renews it anyway (after OpenAI turned it down).
pub async fn access_token(app: &AppHandle, force: bool) -> Result<String, String> {
    let _guard = lock().lock().await;
    let mut store = load(app);
    let account = store.active().cloned().ok_or("Sign in with ChatGPT in Settings → API keys.")?;
    let tokens = account.tokens.clone().expect("an active account has tokens");
    if !tokens.plan() {
        return Err("Better Search isn't allowed to use your ChatGPT plan. Turn it on in Settings → API keys, or add an API key.".into());
    }
    let now = now();
    let expired = now + LEEWAY >= tokens.expires_at;
    let due = now + REFRESH_AHEAD >= tokens.expires_at && now >= tokens.earliest_refresh_at;
    if !(force || expired || due) {
        return Ok(tokens.access_token);
    }
    let renewed = token_request(&[
        ("grant_type", "refresh_token"),
        ("client_id", &account.client_id),
        ("refresh_token", &tokens.refresh_token),
        ("resource", RESOURCE),
    ])
    .await;
    match renewed {
        Ok(granted) => {
            let next = Tokens {
                access_token: granted.access_token,
                // A replacement every time; the old one is spent.
                refresh_token: granted.refresh_token.unwrap_or(tokens.refresh_token),
                id_token: granted.id_token.unwrap_or(tokens.id_token),
                scopes: granted.scope.as_deref().map(split_scopes).unwrap_or(tokens.scopes),
                expires_at: now + granted.expires_in.unwrap_or(3600),
                earliest_refresh_at: earliest(&granted.earliest_refresh_at),
            };
            let token = next.access_token.clone();
            let plan = next.plan();
            if let Some(saved) = store.account_mut(&account.client_id) {
                saved.tokens = Some(next);
            }
            save(app, &store)?;
            if !plan {
                return Err("Better Search isn't allowed to use your ChatGPT plan anymore. Turn it on again in Settings → API keys.".into());
            }
            Ok(token)
        }
        Err(GrantError::Unusable) => {
            // Signed out (or disconnected in ChatGPT's settings): forget the
            // tokens, keep the registration to sign in to again.
            if let Some(saved) = store.account_mut(&account.client_id) {
                saved.tokens = None;
            }
            store.active = None;
            save(app, &store)?;
            log::info!("ChatGPT sign-in: the sign-in can't be renewed anymore; signed out.");
            Err("Your ChatGPT sign-in has ended. Sign in again in Settings → API keys.".into())
        }
        Err(GrantError::InvalidClient) => {
            log::warn!("ChatGPT sign-in: OpenAI turned down the client ID when renewing.");
            Err("OpenAI didn't accept Better Search's registration. Sign out and sign in again in Settings → API keys.".into())
        }
        // Not reached, or failed on OpenAI's side: the tokens are kept, and
        // one that's still valid is used.
        Err(GrantError::Temporary) | Err(GrantError::Other(_)) if !expired && !force => Ok(tokens.access_token),
        Err(GrantError::Temporary) => Err("Couldn't reach OpenAI to renew your ChatGPT sign-in. Check your internet connection.".into()),
        Err(GrantError::Other(why)) => Err(why),
    }
}

/// The message to show for a failed request to the Responses API or the
/// model list, from its status and body: a structured `error.code`, or the
/// `{"detail"}` admission errors come with. Each code's advice is OpenAI's.
pub fn describe_error(status: u16, body: &Value, request_id: Option<&str>) -> String {
    let code = body["error"]["code"].as_str().or(body["code"].as_str()).unwrap_or_default();
    let param = body["error"]["param"].as_str().or(body["param"].as_str());
    let detail = body["error"]["message"].as_str().or(body["detail"].as_str()).or(body["message"].as_str());
    log::warn!(
        "ChatGPT answer: error {status}{}{}.",
        if code.is_empty() { String::new() } else { format!(", {code}") },
        request_id.map(|id| format!(", request {id}")).unwrap_or_default()
    );
    let reference = request_id.map(|id| format!(" (Request {id}.)")).unwrap_or_default();
    match code {
        "subscription_sharing_usage_limit_exceeded" => {
            return "You've reached the ChatGPT usage limit for Better Search: your plan's limit, or one set for this app. Review it under Manage usage.".into()
        }
        "subscription_sharing_user_not_eligible" => {
            return "Your ChatGPT plan or workspace can't be used in other apps like Better Search. You can add an API key instead.".into()
        }
        "subscription_sharing_usage_unavailable" | "subscription_sharing_user_unavailable" => {
            return "ChatGPT couldn't check your plan's usage just now. Try again in a little while.".into()
        }
        "subscription_sharing_unsupported_capability" => {
            return match param {
                Some("model") => "That model can't be used with your ChatGPT plan. Choose another in Settings → API keys.".into(),
                Some(param) => format!("ChatGPT turned down part of the request ({param}).{reference}"),
                None => format!("ChatGPT turned down the request.{reference}"),
            }
        }
        "subscription_sharing_invalid_user" => {
            return format!("ChatGPT didn't accept your sign-in. Sign out and sign in again in Settings → API keys.{reference}")
        }
        "subscription_sharing_route_not_supported" | "chatpass_v2_scope_not_authorized" | "chatpass_v2_invalid_authorization_context" => {
            return format!("ChatGPT turned down Better Search's request ({code}). Sign out and sign in again in Settings → API keys.{reference}")
        }
        _ => {}
    }
    let detail = detail.map(|d| format!(": {}", d.chars().take(200).collect::<String>())).unwrap_or_default();
    match status {
        401 => format!("ChatGPT didn't accept your sign-in. Sign in again in Settings → API keys.{reference}"),
        403 => format!("ChatGPT can't answer here{detail}.{reference}"),
        429 => "Too many questions to ChatGPT right now. Try again in a moment.".into(),
        503 => "ChatGPT isn't available right now. Try again in a little while.".into(),
        _ => format!("ChatGPT couldn't answer (error {status}){detail}.{reference}"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn host_ids_are_v4_uuid_urns() {
        let id = new_host_id().unwrap();
        assert!(id.starts_with("urn:uuid:"), "{id}");
        let uuid = &id["urn:uuid:".len()..];
        assert_eq!(uuid.len(), 36);
        assert_eq!(&uuid[14..15], "4");
        assert!(matches!(&uuid[19..20], "8" | "9" | "a" | "b"));
        assert_ne!(new_host_id().unwrap(), id);
    }

    #[test]
    fn pkce_matches_the_rfc_example() {
        // RFC 7636, appendix B.
        assert_eq!(pkce_challenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"), "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM");
        assert_eq!(random_token().unwrap().len(), 43);
    }

    #[test]
    fn checks_the_id_token_claims() {
        let good = json!({ "iss": ISSUER, "aud": "oaiapp_1", "exp": 2000, "iat": 1000, "nonce": "n", "sub": "user-1", "email": "a@b.c" });
        let id = check_claims(&good, "oaiapp_1", "n", 1500).unwrap();
        assert_eq!(id, Identity { subject: "user-1".into(), email: "a@b.c".into(), name: String::new() });
        let with = |key: &str, value: Value| {
            let mut c = good.clone();
            c[key] = value;
            c
        };
        assert_eq!(check_claims(&with("aud", json!(["x", "oaiapp_1"])), "oaiapp_1", "n", 1500).map(|i| i.subject), Ok("user-1".into()));
        assert_eq!(check_claims(&with("iss", json!("https://evil.example")), "oaiapp_1", "n", 1500), Err("issuer"));
        assert_eq!(check_claims(&good, "oaiapp_2", "n", 1500), Err("audience"));
        assert_eq!(check_claims(&good, "oaiapp_1", "other", 1500), Err("nonce"));
        assert_eq!(check_claims(&good, "oaiapp_1", "n", 2010), Err("expired"));
        assert_eq!(check_claims(&with("sub", json!(" ")), "oaiapp_1", "n", 1500), Err("subject"));
    }

    #[test]
    fn describes_plan_errors() {
        let body = |code: &str| json!({ "error": { "code": code, "message": "m" } });
        assert!(describe_error(429, &body("subscription_sharing_usage_limit_exceeded"), None).contains("Manage usage"));
        assert!(describe_error(403, &body("subscription_sharing_user_not_eligible"), None).contains("API key"));
        let model = json!({ "error": { "code": "subscription_sharing_unsupported_capability", "param": "model" } });
        assert!(describe_error(400, &model, None).contains("model"));
        assert!(describe_error(403, &json!({ "detail": "region" }), Some("req_1")).contains("region"));
        assert!(describe_error(403, &json!({ "detail": "region" }), Some("req_1")).contains("req_1"));
    }

    #[cfg(windows)]
    #[test]
    fn seals_the_sign_in_for_this_user() {
        let sealed = protect::seal(b"tokens").unwrap();
        assert!(!sealed.windows(6).any(|w| w == b"tokens"));
        assert_eq!(protect::open(&sealed).unwrap(), b"tokens");
        assert!(protect::open(b"not sealed").is_err());
    }

    #[test]
    fn the_store_knows_the_active_account() {
        let tokens = Tokens {
            access_token: "a".into(),
            refresh_token: "r".into(),
            id_token: "i".into(),
            scopes: split_scopes("openid chatgpt.tokens.use.direct"),
            expires_at: 0,
            earliest_refresh_at: 0,
        };
        let account = |id: &str, tokens: Option<Tokens>| Account {
            client_id: id.into(),
            subject: "s".into(),
            email: format!("{id}@x"),
            name: String::new(),
            tokens,
        };
        let mut store = Store { accounts: vec![account("one", Some(tokens)), account("two", None)], ..Default::default() };
        assert!(store.active().is_none());
        store.active = Some("one".into());
        let status = status_of(&store);
        assert!(status.account.as_ref().is_some_and(|a| a.plan));
        assert_eq!(status.saved.iter().map(|s| s.id.as_str()).collect::<Vec<_>>(), ["two"]);
        // An account without tokens isn't signed in, even if it's "active".
        store.active = Some("two".into());
        assert!(store.active().is_none());
    }
}
