use argon2::{
    password_hash::{rand_core::OsRng, SaltString},
    Argon2, PasswordHash, PasswordHasher, PasswordVerifier,
};
use axum::{
    body::Body,
    extract::{
        ws::{CloseFrame, Message, WebSocket},
        Path as AxumPath, Query, RawQuery, State, WebSocketUpgrade,
    },
    http::{header, HeaderMap, HeaderValue, Method, StatusCode, Uri},
    response::{IntoResponse, Redirect, Response},
    routing::{get, post, put},
    Json, Router,
};
use futures_util::{SinkExt, StreamExt};
use rand::RngCore;
use rust_embed::RustEmbed;
use serde::Deserialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, HashMap},
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering},
        Arc,
    },
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use storage::{
    BackupStore, BotStore, CallbackStore, Checkin, CheckinStore, ConfigStore, InboxStore,
    McpServer, McpStore, McpTransport, MessengerStore, PublicFileStore, ReasoningLevel,
    ScheduleStore, SecretStore, UsageStore, WatchStore, WebAuthStore, WebhookStore, DEFAULT_BOT_ID,
};
use storage_sqlite::{AppKey, SqliteStorage};

const LIFETIME: i64 = 30 * 86400;
const COOKIE: &str = "blob_session";
struct WebContext {
    store: Arc<SqliteStorage>,
    /// Root data dir holding `agent.db` and `bots/<id>/agent.db`; backups
    /// snapshot every database under it.
    data_dir: PathBuf,
    /// `BLOB_1_APP_KEY`; backups seal archives with it (`serve` always sets it).
    app_key: Option<AppKey>,
    /// Serializes scheduled and manual backup runs within this process.
    backup: Arc<BackupRunner>,
    bots: crate::run::BotRegistry,
    nodes: Arc<crate::nodes::NodeRegistry>,
    settings_lock: tokio::sync::Mutex<()>,
    /// Serializes avatar write+sync so concurrent upload/reset can't diverge
    /// the database order from the Discord order.
    avatar_lock: tokio::sync::Mutex<()>,
    mcp: mcp::Mcp,
    public_url: Option<url::Url>,
    browser: crate::browser::Browser,
}
impl WebContext {
    fn secure_cookie(&self) -> bool {
        self.public_url
            .as_ref()
            .is_some_and(|url| url.scheme() == "https")
    }
}
impl std::ops::Deref for WebContext {
    type Target = SqliteStorage;
    fn deref(&self) -> &SqliteStorage {
        &self.store
    }
}
type Context = Arc<WebContext>;

#[derive(RustEmbed)]
#[folder = "../../apps/web/dist/"]
#[allow_missing = true]
struct Assets;

pub fn set_password(store: &SqliteStorage) -> crate::Result<()> {
    use std::io::{BufRead, IsTerminal};
    let password = if std::io::stdin().is_terminal() {
        let password = rpassword::prompt_password("Password: ")?;
        if password != rpassword::prompt_password("Confirm password: ")? {
            return Err("passwords do not match".into());
        }
        password
    } else {
        let mut line = String::new();
        std::io::stdin().lock().read_line(&mut line)?;
        line.trim_end_matches(['\r', '\n']).to_owned()
    };
    if password.is_empty() {
        return Err("password cannot be empty".into());
    }
    let salt = SaltString::generate(&mut OsRng);
    let hash = Argon2::default()
        .hash_password(password.as_bytes(), &salt)
        .map_err(|e| e.to_string())?
        .to_string();
    store.set_web_password(&hash)?;
    Ok(())
}

/// Validate `--public-url`: an absolute http(s) base URL the deployment is
/// reached at (e.g. a TLS-terminating proxy like Tailscale Serve). No path,
/// query or fragment.
pub fn public_url(raw: &str) -> crate::Result<url::Url> {
    let url =
        url::Url::parse(raw).map_err(|error| format!("invalid --public-url '{raw}': {error}"))?;
    if !matches!(url.scheme(), "http" | "https") || !url.has_host() {
        return Err("--public-url must be an absolute http(s) URL".into());
    }
    if url.path() != "/" || url.query().is_some() || url.fragment().is_some() {
        return Err("--public-url must not have a path, query or fragment".into());
    }
    Ok(url)
}

#[allow(clippy::too_many_arguments)]
pub async fn serve(
    listener: tokio::net::TcpListener,
    store: Arc<SqliteStorage>,
    bots: crate::run::BotRegistry,
    nodes: Arc<crate::nodes::NodeRegistry>,
    mcp: mcp::Mcp,
    shutdown: tokio::sync::watch::Receiver<bool>,
    public_url: Option<url::Url>,
    browser: crate::browser::Browser,
    data_dir: PathBuf,
    app_key: Option<AppKey>,
    backup: Arc<BackupRunner>,
) -> crate::Result<()> {
    let store = Arc::new(WebContext {
        store,
        data_dir,
        app_key,
        backup,
        bots,
        nodes,
        settings_lock: tokio::sync::Mutex::new(()),
        avatar_lock: tokio::sync::Mutex::new(()),
        mcp,
        public_url,
        browser,
    });
    let app = Router::new()
        .route("/api/session", get(session))
        .route("/api/login", post(login))
        .route("/api/logout", post(logout))
        .route(
            "/api/bots/{id}/avatar",
            put(bot_avatar_put)
                .get(bot_avatar_get)
                .delete(bot_avatar_delete),
        )
        .route("/api/mcp/login", get(mcp_login))
        .route("/api/mcp/callback", get(mcp_callback))
        .route("/ws", get(ws))
        .route("/ws/node", get(node_ws))
        .route("/p/{id}", get(public_file))
        .route("/p/{id}/{name}", get(public_file_named))
        .route("/hooks/cb/{token}", post(inbound_callback))
        .route("/hooks/{token}", post(inbound_webhook))
        .route("/secret/{token}", get(secret_form).post(secret_submit))
        .route("/reveal/{token}", get(reveal_form).post(reveal_submit))
        .fallback(assets)
        .with_state(store);
    axum::serve(listener, app)
        .with_graceful_shutdown(async move {
            let mut shutdown = shutdown;
            let _ = shutdown.changed().await;
        })
        .await?;
    Ok(())
}
fn now() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .expect("system time before epoch")
        .as_secs() as i64
}

/// Avatar versions need millisecond granularity: two uploads inside one second
/// must still produce distinct `?v=` URLs, since the bytes are immutable.
fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .expect("system time before epoch")
        .as_millis() as i64
}
fn token(headers: &HeaderMap) -> Option<&str> {
    headers
        .get(header::COOKIE)?
        .to_str()
        .ok()?
        .split(';')
        .find_map(|part| {
            let (key, value) = part.trim().split_once('=')?;
            (key == COOKIE).then_some(value)
        })
}
fn hash(token: &str) -> Option<Vec<u8>> {
    let bytes = hex::decode(token).ok()?;
    if bytes.len() != 32 {
        return None;
    }
    Some(Sha256::digest(bytes).to_vec())
}
fn cookie(token: &str, secure: bool) -> HeaderValue {
    HeaderValue::from_str(&format!(
        "{COOKIE}={token}; HttpOnly; SameSite=Lax; Path=/; Max-Age={LIFETIME}{}",
        if secure { "; Secure" } else { "" }
    ))
    .unwrap()
}
fn authenticated(ctx: &WebContext, headers: &HeaderMap) -> Result<Option<HeaderValue>, StatusCode> {
    let Some(token) = token(headers) else {
        return Ok(None);
    };
    let Some(hash) = hash(token) else {
        return Ok(None);
    };
    let now = now();
    ctx.store
        .authenticate_web_session(&hash, now, now + LIFETIME)
        .map(|valid| valid.then(|| cookie(token, ctx.secure_cookie())))
        .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)
}
/// Image types accepted as bot avatars: everything `<img>` renders statically,
/// so no inline-svg scripting surface.
const AVATAR_TYPES: &[&str] = &["image/png", "image/jpeg", "image/gif"];

/// Pushes an avatar change to the bot's Discord account when a token is
/// configured. Web is the master: upload and reset both apply to Discord,
/// and the generated DiceBear face never leaves the web. No token means no
/// Discord presence, so there is nothing to sync and nothing to report.
async fn sync_discord_avatar(
    ctx: &WebContext,
    bot_id: &str,
    data_uri: Option<&str>,
) -> Result<(), String> {
    let Ok(handle) = ctx.bots.get(bot_id).await else {
        return Ok(());
    };
    let token = handle
        .store
        .messenger_token("discord")
        .map_err(|error| error.to_string())?;
    let Some(token) = token else {
        return Ok(());
    };
    messenger_discord::set_avatar(&token, data_uri).await
}

/// `PUT /api/bots/{id}/avatar` replaces the bot's custom avatar with the raw
/// request body. Axum's default body limit caps the upload at 2 MiB.
async fn bot_avatar_put(
    State(store): State<Context>,
    headers: HeaderMap,
    AxumPath(id): AxumPath<String>,
    body: axum::body::Bytes,
) -> Response {
    match authenticated(&store, &headers) {
        Ok(Some(_)) => {}
        Ok(None) => return StatusCode::UNAUTHORIZED.into_response(),
        Err(error) => return error.into_response(),
    }
    let content_type = headers
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .map(|v| v.split(';').next().unwrap_or("").trim().to_owned())
        .unwrap_or_default();
    if !AVATAR_TYPES.contains(&content_type.as_str()) {
        return (
            StatusCode::UNSUPPORTED_MEDIA_TYPE,
            "avatar must be png, jpeg or gif",
        )
            .into_response();
    }
    if body.is_empty() {
        return (StatusCode::BAD_REQUEST, "empty avatar").into_response();
    }
    match store.store.bot(&id) {
        Ok(Some(_)) => {}
        Ok(None) => return StatusCode::NOT_FOUND.into_response(),
        Err(_) => return StatusCode::INTERNAL_SERVER_ERROR.into_response(),
    }
    use base64::{engine::general_purpose::STANDARD as BASE64, Engine as _};
    let _guard = store.avatar_lock.lock().await;
    match store
        .store
        .set_bot_avatar(&id, &body, &content_type, now_ms())
    {
        Ok(()) => {}
        Err(_) => return StatusCode::INTERNAL_SERVER_ERROR.into_response(),
    }
    let data_uri = format!("data:{content_type};base64,{}", BASE64.encode(&body));
    match sync_discord_avatar(&store, &id, Some(&data_uri)).await {
        Ok(()) => StatusCode::NO_CONTENT.into_response(),
        Err(error) => (
            StatusCode::BAD_GATEWAY,
            format!("Saved here, but the Discord sync failed: {error}"),
        )
            .into_response(),
    }
}

/// `GET /api/bots/{id}/avatar` serves the custom avatar. The only consumer is
/// the cache-busted `?v={updated_at}` URL, so the bytes are immutable.
async fn bot_avatar_get(
    State(store): State<Context>,
    headers: HeaderMap,
    AxumPath(id): AxumPath<String>,
) -> Response {
    match authenticated(&store, &headers) {
        Ok(Some(_)) => {}
        Ok(None) => return StatusCode::UNAUTHORIZED.into_response(),
        Err(error) => return error.into_response(),
    }
    match store.store.bot_avatar(&id) {
        Ok(Some((data, content_type))) => (
            [
                (header::CONTENT_TYPE, content_type),
                (
                    header::CACHE_CONTROL,
                    "private, max-age=31536000, immutable".to_owned(),
                ),
                (header::X_CONTENT_TYPE_OPTIONS, "nosniff".to_owned()),
            ],
            data,
        )
            .into_response(),
        Ok(None) => StatusCode::NOT_FOUND.into_response(),
        Err(_) => StatusCode::INTERNAL_SERVER_ERROR.into_response(),
    }
}

/// `DELETE /api/bots/{id}/avatar` resets the bot to its generated avatar.
async fn bot_avatar_delete(
    State(store): State<Context>,
    headers: HeaderMap,
    AxumPath(id): AxumPath<String>,
) -> Response {
    match authenticated(&store, &headers) {
        Ok(Some(_)) => {}
        Ok(None) => return StatusCode::UNAUTHORIZED.into_response(),
        Err(error) => return error.into_response(),
    }
    let _guard = store.avatar_lock.lock().await;
    match store.store.clear_bot_avatar(&id) {
        Ok(()) => {}
        Err(_) => return StatusCode::INTERNAL_SERVER_ERROR.into_response(),
    }
    match sync_discord_avatar(&store, &id, None).await {
        Ok(()) => StatusCode::NO_CONTENT.into_response(),
        Err(error) => (
            StatusCode::BAD_GATEWAY,
            format!("Reset here, but the Discord sync failed: {error}"),
        )
            .into_response(),
    }
}

async fn session(State(store): State<Context>, headers: HeaderMap) -> Response {
    match authenticated(&store, &headers) {
        Ok(Some(cookie)) => {
            (StatusCode::NO_CONTENT, [(header::SET_COOKIE, cookie)]).into_response()
        }
        Ok(None) => StatusCode::UNAUTHORIZED.into_response(),
        Err(e) => e.into_response(),
    }
}
#[derive(Deserialize)]
struct Login {
    password: String,
}
async fn login(State(store): State<Context>, Json(input): Json<Login>) -> Response {
    let password = match store.web_password() {
        Ok(Some(p)) => p,
        Ok(None) => {
            return (
                StatusCode::UNAUTHORIZED,
                Json(json!({"error":"Set a password with `agent web password set`"})),
            )
                .into_response()
        }
        Err(_) => return StatusCode::INTERNAL_SERVER_ERROR.into_response(),
    };
    let valid = PasswordHash::new(&password).ok().is_some_and(|h| {
        Argon2::default()
            .verify_password(input.password.as_bytes(), &h)
            .is_ok()
    });
    if !valid {
        return (
            StatusCode::UNAUTHORIZED,
            Json(json!({"error":"Wrong password"})),
        )
            .into_response();
    }
    let mut bytes = [0u8; 32];
    rand::rngs::OsRng.fill_bytes(&mut bytes);
    let token = hex::encode(bytes);
    match store.create_web_session(&Sha256::digest(bytes), now() + LIFETIME, &password) {
        Ok(true) => {}
        Ok(false) => {
            return (
                StatusCode::UNAUTHORIZED,
                Json(json!({"error":"Wrong password"})),
            )
                .into_response()
        }
        Err(_) => return StatusCode::INTERNAL_SERVER_ERROR.into_response(),
    }
    (
        StatusCode::NO_CONTENT,
        [(header::SET_COOKIE, cookie(&token, store.secure_cookie()))],
    )
        .into_response()
}
async fn logout(State(store): State<Context>, headers: HeaderMap) -> Response {
    if let Some(hash) = token(&headers).and_then(hash) {
        if store.delete_web_session(&hash).is_err() {
            return StatusCode::INTERNAL_SERVER_ERROR.into_response();
        }
    }
    (
        StatusCode::NO_CONTENT,
        [(
            header::SET_COOKIE,
            HeaderValue::from_static("blob_session=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0"),
        )],
    )
        .into_response()
}
async fn ws(
    State(store): State<Context>,
    headers: HeaderMap,
    RawQuery(query): RawQuery,
    upgrade: WebSocketUpgrade,
) -> Response {
    let cookie = match authenticated(&store, &headers) {
        Ok(Some(c)) => c,
        Ok(None) => return StatusCode::UNAUTHORIZED.into_response(),
        Err(e) => return e.into_response(),
    };
    let origin = headers
        .get(header::ORIGIN)
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.parse::<Uri>().ok());
    if !origin_ok(origin.as_ref(), &headers, store.public_url.as_ref()) {
        return StatusCode::FORBIDDEN.into_response();
    }
    // Clients opt in to `changed` frames so tabs running an older build,
    // which close on unknown frames, keep working until they reload.
    let push_changes = query.as_deref() == Some("changes=1");
    let mut response = upgrade
        .on_upgrade(move |socket| socket_loop(socket, store, headers, push_changes))
        .into_response();
    response.headers_mut().insert(header::SET_COOKIE, cookie);
    response
}

/// `/ws/node` is the node-facing socket: a remote executor dials in and says
/// hello; `NodeRegistry` authenticates the session before any work flows.
/// No cookie auth — nodes authenticate in-band with their credential.
async fn node_ws(State(ctx): State<Context>, upgrade: WebSocketUpgrade) -> Response {
    upgrade
        .max_frame_size(environment::node::MAX_FRAME_BYTES)
        .max_message_size(environment::node::MAX_FRAME_BYTES)
        .on_upgrade(move |socket| ctx.nodes.handle_connection(socket))
        .into_response()
}
/// A bare origin (`scheme://host[:port]`) must equal the public URL's; a
/// browser omits the port when it is the scheme's default.
fn origin_ok(origin: Option<&Uri>, headers: &HeaderMap, public_url: Option<&url::Url>) -> bool {
    let Some(origin) = origin else {
        return false;
    };
    if !(matches!(origin.path(), "" | "/") && origin.query().is_none()) {
        return false;
    }
    match public_url {
        Some(url) => {
            let port = origin.port_u16().or_else(|| match origin.scheme_str() {
                Some("http") => Some(80),
                Some("https") => Some(443),
                _ => None,
            });
            origin.scheme_str() == Some(url.scheme())
                && origin.host() == url.host_str()
                && port == url.port_or_known_default()
        }
        None => {
            let host = headers.get(header::HOST).and_then(|v| v.to_str().ok());
            matches!(origin.scheme_str(), Some("http" | "https"))
                && origin.authority().map(|a| a.as_str()) == host
        }
    }
}
/// Scheme+host for the OAuth redirect/callback URI: the `--public-url` base
/// when set, else the Host header honoring a TLS-terminating proxy via
/// X-Forwarded-Proto (e.g. Tailscale).
fn request_origin(ctx: &WebContext, headers: &HeaderMap) -> Option<String> {
    if let Some(url) = &ctx.public_url {
        return Some(url.as_str().trim_end_matches('/').to_string());
    }
    let host = headers.get(header::HOST)?.to_str().ok()?;
    let scheme = headers
        .get("x-forwarded-proto")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("http");
    Some(format!("{scheme}://{host}"))
}

/// `/api/mcp/login?id=<server>` begins the OAuth flow and redirects to the
/// authorization URL. Session-authenticated like the rest of the web API.
async fn mcp_login(
    State(ctx): State<Context>,
    headers: HeaderMap,
    Query(params): Query<HashMap<String, String>>,
) -> Response {
    match authenticated(&ctx, &headers) {
        Ok(Some(_)) => {}
        Ok(None) => return StatusCode::UNAUTHORIZED.into_response(),
        Err(e) => return e.into_response(),
    }
    let Some(id) = params.get("id") else {
        return (StatusCode::BAD_REQUEST, "missing ?id=").into_response();
    };
    let Some(origin) = request_origin(&ctx, &headers) else {
        return (StatusCode::BAD_REQUEST, "missing Host header").into_response();
    };
    match ctx
        .mcp
        .begin_login(id, &format!("{origin}/api/mcp/callback"))
        .await
    {
        Ok(url) => Redirect::to(&url).into_response(),
        Err(error) => (StatusCode::BAD_REQUEST, error).into_response(),
    }
}

/// `/api/mcp/callback` completes OAuth and lands the browser on the MCP
/// settings page. The `state` parameter identifies the server and is checked
/// against stored OAuth state.
async fn mcp_callback(
    State(ctx): State<Context>,
    headers: HeaderMap,
    Query(params): Query<HashMap<String, String>>,
) -> Response {
    match authenticated(&ctx, &headers) {
        Ok(Some(_)) => {}
        Ok(None) => return StatusCode::UNAUTHORIZED.into_response(),
        Err(e) => return e.into_response(),
    }
    let (Some(code), Some(state)) = (params.get("code"), params.get("state")) else {
        return (StatusCode::BAD_REQUEST, "missing ?code= or ?state=").into_response();
    };
    match ctx
        .mcp
        .complete_login(code, state, params.get("iss").map(String::as_str))
        .await
    {
        Ok(_) => Redirect::to("/settings/mcp").into_response(),
        Err(error) => (StatusCode::BAD_REQUEST, error).into_response(),
    }
}

async fn mcp_reply(mcp: &mcp::Mcp) -> crate::Result<Value> {
    Ok(serde_json::to_value(mcp.server_statuses().await)?)
}

async fn mcp_cached_reply(mcp: &mcp::Mcp) -> crate::Result<Value> {
    Ok(serde_json::to_value(mcp.cached_server_statuses().await)?)
}

fn str_map(payload: &Value, key: &str) -> BTreeMap<String, String> {
    payload
        .get(key)
        .and_then(Value::as_object)
        .map(|map| {
            map.iter()
                .filter_map(|(k, v)| v.as_str().map(|s| (k.clone(), s.to_string())))
                .collect()
        })
        .unwrap_or_default()
}

fn general_reply(
    global_store: &SqliteStorage,
    bot_store: &SqliteStorage,
    bot_id: &str,
) -> crate::Result<Value> {
    let bm = global_store.bot_models(bot_id)?;
    Ok(json!({
        "autoRespond": bot_store.auto_respond()?,
        "hasUtilityModel": bm.utility.is_some() || bm.decision.is_some(),
        "webHome": bot_store.homes()?.iter().any(|h| h.messenger == crate::webchat::NAME),
    }))
}

fn instructions_reply(store: &SqliteStorage) -> crate::Result<Value> {
    let instructions = store.instructions()?;
    Ok(json!({
        "text": instructions.as_deref().unwrap_or(harness::DEFAULT_INSTRUCTIONS),
        "isDefault": instructions.is_none()
    }))
}
fn models_reply(global_store: &SqliteStorage, bot_id: &str) -> crate::Result<Value> {
    let bm = global_store.bot_models(bot_id)?;
    let slot = |model: storage::ModelRef, reasoning: ReasoningLevel| json!({"provider":model.provider.0,"model":model.model,"reasoning":reasoning.as_str()});
    let main = bm.main.map(|m| slot(m, bm.main_reasoning)).unwrap_or_else(
        || json!({"provider":"","model":"","reasoning":bm.main_reasoning.as_str()}),
    );
    let compaction = bm
        .compaction
        .map(|m| slot(m, bm.compaction_reasoning.unwrap_or(bm.main_reasoning)));
    let utility = bm
        .utility
        .map(|(m, r)| slot(m, r.unwrap_or(ReasoningLevel::Low)));
    let decision = bm
        .decision
        .map(|m| json!({"provider": m.provider.0, "model": m.model}));
    let mut providers = Vec::new();
    for p in global_store.providers()? {
        let api = match p.api {
            storage::ProviderApi::OpenAiResponses => "responses",
            storage::ProviderApi::OpenAiCompletions => "completions",
            storage::ProviderApi::OpenCodeGo => "opencode-go",
            storage::ProviderApi::Decision => "decision",
        };
        let models: Vec<Value> = global_store.models(&p.id)?.into_iter().map(|m| json!({"id":m.id,"context":m.context_window,"limit":m.context_limit,"images":m.images,"enabled":m.enabled})).collect();
        providers.push(json!({"id":p.id.0,"api":api,"models":models}));
    }
    Ok(
        json!({"main":main,"compaction":compaction,"utility":utility,"decision":decision,"providers":providers}),
    )
}

async fn bots_reply(ctx: &WebContext) -> crate::Result<Value> {
    let bots = ctx.store.bots()?;
    let avatars: std::collections::HashMap<String, i64> =
        ctx.store.bot_avatar_versions()?.into_iter().collect();
    let mut out = Vec::with_capacity(bots.len());
    for bot in bots {
        let bm = ctx.store.bot_models(&bot.id)?;
        let main_model = bm.main.map(|m| format!("{}/{}", m.provider.0, m.model));
        let connection = match ctx.bots.get(&bot.id).await {
            Ok(handle) => connection_json(handle.discord.connection()),
            Err(_) => json!({"state": "off"}),
        };
        out.push(json!({
            "id": bot.id,
            "name": bot.name,
            "enabled": bot.enabled,
            "isDefault": bot.id == DEFAULT_BOT_ID,
            "createdAt": bot.created_at,
            "generation": bot.generation,
            "avatarAt": avatars.get(&bot.id).copied(),
            "mainModel": main_model,
            "environment": bot.environment,
            "environmentOnline": bot.environment == storage::LOCAL_ENVIRONMENT
                || ctx.nodes.availability(&bot.environment).borrow().is_some(),
            "connection": connection,
        }));
    }
    Ok(json!(out))
}

fn environments_reply(ctx: &WebContext) -> crate::Result<Value> {
    Ok(json!({
        "environments": ctx.nodes.environments(),
        "pending": ctx.nodes.pending(),
    }))
}

fn bot_mcp_reply(global_store: &SqliteStorage, bot_id: &str) -> crate::Result<Value> {
    let servers = global_store.mcp_servers()?;
    let disabled = global_store.bot_disabled_mcp_servers(bot_id)?;
    let items: Vec<Value> = servers
        .into_iter()
        .map(|s| {
            let enabled_for_bot = !disabled.iter().any(|id| id == &s.id);
            json!({
                "id": s.id,
                "enabledGlobal": s.enabled,
                "enabledForBot": enabled_for_bot,
            })
        })
        .collect();
    Ok(json!({ "servers": items }))
}

fn bot_skills_reply(skills: Vec<crate::run::BotSkill>) -> Value {
    let skills: Vec<Value> = skills
        .into_iter()
        .map(|skill| {
            json!({
                "name": skill.name,
                "description": skill.description,
                "source": if skill.managed { "managed" } else { "detected" },
                "mode": skill.mode.as_str(),
            })
        })
        .collect();
    json!({ "skills": skills })
}

fn connection_json(conn: messenger_discord::Connection) -> Value {
    match conn {
        messenger_discord::Connection::Off => json!({"state":"off"}),
        messenger_discord::Connection::Connecting => json!({"state":"connecting"}),
        messenger_discord::Connection::Online { bot } => json!({"state":"online","bot":bot}),
        messenger_discord::Connection::Error { message } => {
            json!({"state":"error","message":message})
        }
    }
}
fn providers_reply(store: &SqliteStorage) -> crate::Result<Value> {
    let mut result = Vec::new();
    for p in store.providers()? {
        let count = store.models(&p.id)?.len();
        result.push(json!({
            "id": p.id.0,
            "api": match p.api {
                storage::ProviderApi::OpenAiResponses => "responses",
                storage::ProviderApi::OpenAiCompletions => "completions",
                storage::ProviderApi::OpenCodeGo => "opencode-go",
                storage::ProviderApi::Decision => "decision",
            },
            "baseUrl": p.base_url,
            "apiKey": if p.has_api_key { "set" } else { "missing" },
            "modelCount": count,
        }));
    }
    Ok(json!(result))
}
fn describe_target(
    store: &SqliteStorage,
    to_dest: Option<u64>,
    reply: Option<&str>,
) -> Option<String> {
    if let Some(id) = to_dest {
        if let Ok(Some((_, place))) = store.place(id) {
            if place.dm {
                return Some("Direct message".to_string());
            }
            if let Some(thread) = place.thread {
                return Some(format!("Thread {thread}"));
            }
            return Some(format!("Channel {}", place.channel));
        }
        return Some(format!("d{id}"));
    }
    reply.map(|id| format!("Reply {id}"))
}

const WEEKDAYS: [&str; 7] = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];

const OCCURRENCE_PAGE_LIMIT: usize = 500;

fn occurrences_reply(
    store: &SqliteStorage,
    start: i64,
    end: i64,
    cursor: Option<(i64, &str)>,
) -> crate::Result<Value> {
    let effective_start = cursor.map_or(start, |(at, _)| start.max(at));
    let mut all: Vec<(i64, String)> = Vec::new();
    for s in store.schedules()? {
        let id = format!("s{}", s.id);
        // Fetch up to PAGE_LIMIT + 1 items strictly after `cursor` per schedule
        // so the merged sort is exact even when multiple schedules fire at the
        // same timestamp.
        let mut count = 0usize;
        for at in
            harness::schedule::occurrences(&s, effective_start, end, OCCURRENCE_PAGE_LIMIT + 2)
        {
            if let Some((c_at, c_id)) = cursor {
                if at < c_at || (at == c_at && id.as_str() <= c_id) {
                    continue;
                }
            }
            all.push((at, id.clone()));
            count += 1;
            if count > OCCURRENCE_PAGE_LIMIT {
                break;
            }
        }
    }
    all.sort_by(|a, b| a.0.cmp(&b.0).then_with(|| a.1.cmp(&b.1)));
    let has_more = all.len() > OCCURRENCE_PAGE_LIMIT;
    all.truncate(OCCURRENCE_PAGE_LIMIT);
    let next_cursor = if has_more {
        all.last()
            .map(|(at, id)| json!({ "at": at, "scheduleId": id }))
    } else {
        None
    };
    let occurrences = all
        .into_iter()
        .map(|(at, id)| json!({ "scheduleId": id, "at": at }))
        .collect::<Vec<_>>();
    Ok(json!({ "occurrences": occurrences, "nextCursor": next_cursor }))
}

fn schedule_reply(store: &SqliteStorage) -> crate::Result<Value> {
    let timezone = store.timezone()?;
    let now_s = now();
    let schedules = store
        .schedules()?
        .into_iter()
        .map(|s| {
            let (kind, when) = match (s.at, s.cron) {
                (Some(at), _) => ("at", at),
                (_, Some(cron)) => ("cron", cron),
                _ => ("at", String::new()),
            };
            json!({
                "id": format!("s{}", s.id),
                "text": s.text,
                "kind": kind,
                "when": when,
                "timezone": s.timezone,
                "nextDue": s.next_due,
                "target": describe_target(store, s.to_dest, s.reply.as_deref()),
            })
        })
        .collect::<Vec<_>>();
    let checkin_cfg = store.checkin()?;
    let next_checkin = checkin_cfg
        .as_ref()
        .and_then(|cfg| harness::schedule::next_checkin_timestamp(cfg, &timezone));
    let checkin = checkin_cfg.map(|c| {
        let days = c
            .days
            .split(',')
            .filter(|d| WEEKDAYS.contains(d))
            .collect::<Vec<_>>();
        json!({
            "every": c.every,
            "days": days,
            "startHour": c.start_hour,
            "endHour": c.end_hour,
            "discordInbox": c.discord_inbox,
        })
    });
    let watches = store
        .watches()?
        .into_iter()
        .filter(|w| w.until.is_none_or(|until| until > now_s))
        .map(|w| {
            json!({
                "id": format!("w{}", w.id),
                "text": w.text,
                "until": w.until,
                "target": describe_target(store, w.to_dest, w.reply.as_deref()),
            })
        })
        .collect::<Vec<_>>();
    Ok(json!({
        "timezone": timezone,
        "schedules": schedules,
        "checkin": checkin,
        "nextCheckin": next_checkin,
        "watches": watches,
    }))
}

fn discord_reply(bot: &crate::run::BotHandle) -> crate::Result<Value> {
    let store = &bot.store;
    let home = match store
        .homes()?
        .into_iter()
        .find(|h| h.messenger == "discord")
    {
        Some(h) => match h.target.strip_prefix("dm:") {
            Some(user) => json!({"kind":"dm","user":user}),
            None => json!({"kind":"channel","id":h.target}),
        },
        None => json!({"kind":"none"}),
    };
    let connection = connection_json(bot.discord.connection());
    let defaults = store.messenger_defaults("discord")?;
    Ok(json!({
        "allowed": store.allowed_users("discord")?,
        "defaultAccess": store.default_access("discord")?.as_str(),
        "accessRules": store.access_rules("discord")?.into_iter().map(|r| json!({"userId":r.user_id,"scope":r.scope.as_str(),"scopeId":r.scope_id,"effect":r.effect.as_str()})).collect::<Vec<_>>(),
        "home": home,
        "token": if store.messenger_token("discord")?.is_some() { "set" } else { "missing" },
        "connection": connection,
        "interactionModes": store.interaction_modes("discord")?.into_iter().map(|o| json!({"scope":o.scope.as_str(),"guildId":o.guild_id,"targetId":o.target_id,"mode":o.mode.as_str()})).collect::<Vec<_>>(),
        "defaultInteractionMode": defaults.interaction_mode.as_str(),
        "replyModes": store.reply_modes("discord")?.into_iter().map(|o| json!({"scope":o.scope.as_str(),"targetId":o.target_id,"mode":o.mode.as_str()})).collect::<Vec<_>>(),
        "defaultReplyMode": defaults.reply_mode.as_str(),
    }))
}
fn field<'a>(v: &'a Value, key: &str) -> Result<&'a str, String> {
    v.get(key)
        .and_then(Value::as_str)
        .ok_or_else(|| "Invalid payload".into())
}
fn numeric(s: &str) -> bool {
    !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit())
}
async fn resolve_bot(
    ctx: &WebContext,
    payload: &Value,
    bot_id: &str,
) -> crate::Result<crate::run::BotHandle> {
    let bot = ctx.bots.get(bot_id).await?;
    check_bot_generation(payload, bot.generation, bot_id)?;
    Ok(bot)
}

/// Rejects a write aimed at a bot instance that was deleted and recreated with the same slug.
fn check_bot_generation(payload: &Value, actual: i64, bot_id: &str) -> crate::Result<()> {
    if let Some(gen_val) = payload.get("botGeneration") {
        let Some(expected) = gen_val.as_i64() else {
            return Err("Invalid botGeneration".into());
        };
        if actual != expected {
            return Err(format!("Bot '{bot_id}' was replaced; reload to continue").into());
        }
    }
    Ok(())
}

/// Rejects an import whose source bot was deleted and recreated after the
/// checklist was loaded: the dialog's `fromBotGeneration` must still match.
fn check_source_generation(payload: &Value, actual: i64, bot_id: &str) -> crate::Result<()> {
    let expected = payload
        .get("fromBotGeneration")
        .and_then(Value::as_i64)
        .ok_or("Invalid fromBotGeneration")?;
    if expected != actual {
        return Err(format!("Bot '{bot_id}' was replaced; reload to continue").into());
    }
    Ok(())
}

/// Re-checks `botGeneration` against the persisted roster while `settings_lock`
/// is held, closing the window where remove+recreate ran during the lock wait.
/// `resolved` is the generation of the handle resolved before the lock; when a
/// request omits `botGeneration` it is the only tie to the original instance.
fn recheck_bot_generation(
    global: &SqliteStorage,
    payload: &Value,
    bot_id: &str,
    resolved: Option<i64>,
) -> crate::Result<()> {
    let current = global.bot(bot_id)?.map(|bot| bot.generation).unwrap_or(-1);
    check_bot_generation(payload, current, bot_id)?;
    if resolved.is_some_and(|gen| gen != current) {
        return Err(format!("Bot '{bot_id}' was replaced; reload to continue").into());
    }
    Ok(())
}

/// `browser.status` payload: companion state plus every profile with the
/// bots using it.
fn browser_status_reply(ctx: &WebContext) -> crate::Result<Value> {
    let (state, message) = ctx.browser.state();
    let bots = ctx.store.bots()?;
    let profiles = ctx
        .store
        .browser_profiles()?
        .into_iter()
        .map(|profile| {
            json!({
                "name": profile.name,
                "bots": bots.iter()
                    .filter(|bot| bot.browser_profile.as_deref() == Some(profile.name.as_str()))
                    .map(|bot| bot.id.clone())
                    .collect::<Vec<_>>(),
            })
        })
        .collect::<Vec<_>>();
    Ok(json!({
        "state": state.as_str(),
        "message": message,
        "profiles": profiles,
    }))
}

fn browser_tab_json(tab: crate::browser::BrowserTab) -> Value {
    json!({
        "tab": tab.tab,
        "profile": tab.profile,
        "url": tab.page.url,
        "title": tab.page.title,
        "kept": tab.kept,
        // The harness owner string carries a `task:` prefix; the web contract
        // exposes the task id itself.
        "task": tab
            .task
            .as_deref()
            .map(|task| task.strip_prefix("task:").unwrap_or(task)),
        "control": tab.control.as_str(),
        "generation": tab.generation,
        "watching": tab.watching,
    })
}

fn browser_tabs_json(
    ctx: &WebContext,
    bot_id: &str,
    socket: crate::browser::SocketId,
) -> Vec<Value> {
    ctx.browser
        .tabs_for_bot(bot_id, socket)
        .into_iter()
        .map(browser_tab_json)
        .collect()
}

fn payload_u32(payload: &Value, key: &str) -> Result<u32, String> {
    let value = payload
        .get(key)
        .and_then(Value::as_u64)
        .ok_or_else(|| "Invalid payload".to_owned())?;
    u32::try_from(value).map_err(|_| "Invalid payload".to_owned())
}

fn payload_u64(payload: &Value, key: &str) -> Result<u64, String> {
    payload
        .get(key)
        .and_then(Value::as_u64)
        .ok_or_else(|| "Invalid payload".to_owned())
}

/// `bot.browser.get` payload: the bot's assigned profile, the available
/// profiles, and the companion state.
fn bot_browser_reply(ctx: &WebContext, bot_id: &str) -> crate::Result<Value> {
    let (state, _) = ctx.browser.state();
    let bot = ctx
        .store
        .bot(bot_id)?
        .ok_or_else(|| format!("Unknown bot {bot_id}"))?;
    let profiles = ctx
        .store
        .browser_profiles()?
        .into_iter()
        .map(|profile| profile.name)
        .collect::<Vec<_>>();
    Ok(json!({
        "profile": bot.browser_profile,
        "profiles": profiles,
        "state": state.as_str(),
    }))
}

/// Per-process backup run state shared by the `serve` scheduler and the
/// `backup.*` RPCs, so a scheduled tick and a manual `backup.run` can't
/// overlap.
pub struct BackupRunner {
    running: AtomicBool,
    lock: Arc<tokio::sync::Mutex<()>>,
}

impl Default for BackupRunner {
    fn default() -> Self {
        Self {
            running: AtomicBool::new(false),
            lock: Arc::new(tokio::sync::Mutex::new(())),
        }
    }
}

impl BackupRunner {
    /// Whether a backup currently holds the run lock.
    pub fn is_running(&self) -> bool {
        self.running.load(Ordering::SeqCst)
    }

    /// Marks the runner busy and returns an owned guard that clears the flag
    /// and releases `lock` on drop. `None` when a backup is already running.
    pub(crate) fn begin(self: &Arc<Self>) -> Option<RunningBackup> {
        let permit = self.lock.clone().try_lock_owned().ok()?;
        self.running.store(true, Ordering::SeqCst);
        Some(RunningBackup {
            _permit: permit,
            runner: self.clone(),
        })
    }
}

/// Held for the duration of one backup; drop clears `running`.
pub(crate) struct RunningBackup {
    _permit: tokio::sync::OwnedMutexGuard<()>,
    runner: Arc<BackupRunner>,
}

impl Drop for RunningBackup {
    fn drop(&mut self) {
        self.runner.running.store(false, Ordering::SeqCst);
    }
}

/// `backup.get`/`save`/`clear`/`run` reply: the config (never the secret —
/// only `hasSecretKey`), last run status, and the live running flag.
/// Sample `running` *before* reading the persisted status so a run finishing
/// between the two reads never reports `running: false` with the stale outcome.
fn backup_reply(ctx: &WebContext) -> crate::Result<Value> {
    let running = ctx.backup.is_running();
    let config = ctx.store.backup_config()?;
    let status = ctx.store.backup_status()?;
    Ok(json!({
        "config": config.map(|config| json!({
            "enabled": config.enabled,
            "endpoint": config.endpoint,
            "region": config.region,
            "bucket": config.bucket,
            "prefix": config.prefix,
            "accessKeyId": config.access_key_id,
            "hasSecretKey": !config.secret_access_key.is_empty(),
            "pathStyle": config.path_style,
            "every": config.every,
            "keep": config.keep,
        })),
        "lastBackupAt": status.last_backup_at,
        "lastBackupKey": status.last_backup_key,
        "lastBackupSize": status.last_backup_size,
        "lastError": status.last_error,
        "running": running,
    }))
}

/// Builds an S3 client from a backup config; this is also the endpoint and
/// bucket validation every write path relies on.
pub(crate) fn backup_s3_client(config: &storage::BackupConfig) -> Result<crate::s3::S3Client, String> {
    crate::s3::S3Client::new(crate::s3::S3Config {
        endpoint: config.endpoint.clone(),
        region: config.region.clone(),
        bucket: config.bucket.clone(),
        prefix: config.prefix.clone(),
        access_key_id: config.access_key_id.clone(),
        secret_access_key: config.secret_access_key.clone(),
        path_style: config.path_style,
    })
}

/// Loads the stored backup config and builds its S3 client.
fn backup_s3(ctx: &WebContext) -> crate::Result<(storage::BackupConfig, crate::s3::S3Client)> {
    let config = ctx
        .store
        .backup_config()?
        .ok_or("backup is not configured")?;
    let s3 = backup_s3_client(&config)?;
    Ok((config, s3))
}

/// Runs one encrypted backup — config → S3 client → snapshot/upload/prune →
/// record the outcome — serialized per process by `runner`. The outcome is
/// always persisted; the `Err` is for the caller's toast/log.
pub(crate) async fn run_backup_now(
    store: &SqliteStorage,
    data_dir: &Path,
    app_key: Option<&AppKey>,
    runner: &Arc<BackupRunner>,
) -> Result<crate::backup::BackupRunResult, String> {
    let app_key = app_key.ok_or("set BLOB_1_APP_KEY")?;
    let running = runner
        .begin()
        .ok_or_else(|| "A backup is already in progress".to_owned())?;
    execute_backup(store, data_dir, app_key, running).await
}

/// Executes the backup while `running` is held. A prune failure after a
/// successful upload is recorded in `last_error` without erasing
/// `last_backup_at`, so the scheduler does not immediately re-upload. Status
/// writes are gated on `config.destination()` so an in-flight run for an old
/// bucket/prefix never overwrites a newly configured destination.
async fn execute_backup(
    store: &SqliteStorage,
    data_dir: &Path,
    app_key: &AppKey,
    _running: RunningBackup,
) -> Result<crate::backup::BackupRunResult, String> {
    let config = store
        .backup_config()
        .map_err(|error| error.to_string())?
        .ok_or_else(|| "backup is not configured".to_owned())?;
    let destination = config.destination();
    let result = async {
        let s3 = backup_s3_client(&config)?;
        crate::backup::run_backup(
            &s3,
            &config.prefix,
            config.keep as usize,
            data_dir,
            app_key,
            crate::VERSION,
        )
        .await
    }
    .await;
    match &result {
        Ok(run) => {
            store
                .record_backup_success(&destination, now(), &run.key, run.size)
                .map_err(|error| error.to_string())?;
            if let Some(error) = &run.prune_error {
                eprintln!("backup: retention pruning failed: {error}");
                let _ = store.record_backup_error(&destination, error);
            }
        }
        Err(error) => {
            let _ = store.record_backup_error(&destination, error);
        }
    }
    result
}

async fn dispatch(
    ctx: &Context,
    request_type: &str,
    payload: &Value,
    headers: &HeaderMap,
    client: &WebClient,
) -> crate::Result<Value> {
    let global = &ctx.store;
    let bot_id = payload
        .get("botId")
        .and_then(Value::as_str)
        .unwrap_or(DEFAULT_BOT_ID);
    {
        let invalid = || format!("Invalid {request_type} payload");
        let get = |key| field(payload, key).map_err(|_| invalid());
        match request_type {
            "bots.list" => bots_reply(ctx).await,
            "bots.create" => {
                let id = get("id")?.trim();
                let name = get("name")?.trim();
                let _guard = ctx.settings_lock.lock().await;
                ctx.bots.create(id, name).await?;
                bots_reply(ctx).await
            }
            "bots.update" => {
                let id = get("id")?;
                let name = match payload.get("name") {
                    None | Some(Value::Null) => None,
                    Some(Value::String(s)) => Some(s.as_str()),
                    Some(_) => return Err(invalid().into()),
                };
                let enabled = match payload.get("enabled") {
                    None | Some(Value::Null) => None,
                    Some(Value::Bool(b)) => Some(*b),
                    Some(_) => return Err(invalid().into()),
                };
                let _guard = ctx.settings_lock.lock().await;
                recheck_bot_generation(global, payload, id, None)?;
                ctx.bots.update(id, name, enabled).await?;
                bots_reply(ctx).await
            }
            "bots.remove" => {
                let id = get("id")?;
                let _guard = ctx.settings_lock.lock().await;
                recheck_bot_generation(global, payload, id, None)?;
                ctx.bots.remove(id).await?;
                bots_reply(ctx).await
            }
            "bots.setEnvironment" => {
                let id = get("botId")?;
                let environment = get("environment")?.trim();
                if environment.is_empty() {
                    return Err(invalid().into());
                }
                let target = (environment != storage::LOCAL_ENVIRONMENT).then_some(environment);
                if let Some(name) = target {
                    if !ctx.nodes.environment_exists(name) {
                        return Err(format!("Unknown environment '{name}'").into());
                    }
                }
                let _guard = ctx.settings_lock.lock().await;
                recheck_bot_generation(global, payload, id, None)?;
                ctx.bots.set_environment(id, target).await?;
                bots_reply(ctx).await
            }
            "environments.list" => environments_reply(ctx),
            "environments.accept" => {
                let node_id = get("nodeId")?;
                let name = payload
                    .get("name")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|v| !v.is_empty());
                let _guard = ctx.settings_lock.lock().await;
                ctx.nodes.accept(node_id, name).await?;
                environments_reply(ctx)
            }
            "environments.remove" => {
                let name = get("name")?;
                let _guard = ctx.settings_lock.lock().await;
                // Pending rows carry the `pending:<node_id>` name; removing
                // one discards the row and drops the socket (deny).
                match name.strip_prefix("pending:") {
                    Some(node_id) => ctx.nodes.deny(node_id).await?,
                    None => ctx.nodes.revoke(name).await?,
                }
                environments_reply(ctx)
            }
            "environments.rename" => {
                let name = get("name")?;
                let to = get("to")?.trim();
                if to.is_empty() {
                    return Err(invalid().into());
                }
                let _guard = ctx.settings_lock.lock().await;
                ctx.nodes.rename(name, to).await?;
                ctx.bots.restart_environment(to).await?;
                environments_reply(ctx)
            }
            "bot.skills.list" => {
                resolve_bot(ctx, payload, bot_id).await?;
                Ok(bot_skills_reply(ctx.bots.skill_catalog(bot_id).await?))
            }
            "bot.skills.setMode" => {
                let bot = resolve_bot(ctx, payload, bot_id).await?;
                let name = get("name")?;
                let mode = storage::SkillMode::parse(get("mode")?).ok_or_else(invalid)?;
                let _guard = ctx.settings_lock.lock().await;
                recheck_bot_generation(global, payload, bot_id, Some(bot.generation))?;
                Ok(bot_skills_reply(
                    ctx.bots.set_skill_mode(bot_id, name, mode).await?,
                ))
            }
            "bot.skills.read" => {
                resolve_bot(ctx, payload, bot_id).await?;
                let (skill, content, files) = ctx.bots.read_skill(bot_id, get("name")?).await?;
                Ok(json!({
                    "name": skill.name,
                    "description": skill.description,
                    "source": if skill.managed { "managed" } else { "detected" },
                    "content": content,
                    "files": files,
                }))
            }
            "bot.skills.adopt" => {
                let bot = resolve_bot(ctx, payload, bot_id).await?;
                let name = get("name")?;
                let _guard = ctx.settings_lock.lock().await;
                recheck_bot_generation(global, payload, bot_id, Some(bot.generation))?;
                Ok(bot_skills_reply(ctx.bots.adopt_skill(bot_id, name).await?))
            }
            "bot.skills.githubPreview" => {
                resolve_bot(ctx, payload, bot_id).await?;
                let (source, skills) = ctx
                    .bots
                    .preview_github_skills(bot_id, get("url")?, get("path")?)
                    .await?;
                let skills: Vec<Value> = skills
                    .into_iter()
                    .map(|preview| {
                        json!({
                            "folder": preview.skill.folder,
                            "name": preview.skill.name,
                            "description": preview.skill.description,
                            "files": preview.skill.files,
                            "bytes": preview.skill.bytes,
                            "conflict": preview.conflict.map(|managed| if managed { "managed" } else { "detected" }),
                        })
                    })
                    .collect();
                Ok(json!({
                    "repo": source.repo,
                    "commit": source.commit,
                    "path": source.path,
                    "skills": skills,
                }))
            }
            "bot.skills.githubImport" => {
                let bot = resolve_bot(ctx, payload, bot_id).await?;
                let folders: Vec<String> = payload
                    .get("folders")
                    .and_then(Value::as_array)
                    .ok_or_else(invalid)?
                    .iter()
                    .map(|folder| folder.as_str().map(str::to_owned).ok_or_else(invalid))
                    .collect::<std::result::Result<_, _>>()?;
                let _guard = ctx.settings_lock.lock().await;
                recheck_bot_generation(global, payload, bot_id, Some(bot.generation))?;
                Ok(bot_skills_reply(
                    ctx.bots
                        .import_github_skills(bot_id, get("repo")?, get("commit")?, &folders)
                        .await?,
                ))
            }
            "bot.skills.importFromBot" => {
                let bot = resolve_bot(ctx, payload, bot_id).await?;
                let names: Vec<String> = payload
                    .get("names")
                    .and_then(Value::as_array)
                    .ok_or_else(invalid)?
                    .iter()
                    .map(|name| name.as_str().map(str::to_owned).ok_or_else(invalid))
                    .collect::<std::result::Result<_, _>>()?;
                let from = get("fromBotId")?;
                let _guard = ctx.settings_lock.lock().await;
                recheck_bot_generation(global, payload, bot_id, Some(bot.generation))?;
                let source = global
                    .bot(from)?
                    .ok_or_else(|| format!("Unknown bot {from}"))?;
                check_source_generation(payload, source.generation, from)?;
                Ok(bot_skills_reply(
                    ctx.bots.import_bot_skills(bot_id, from, &names).await?,
                ))
            }
            "bot.skills.remove" => {
                let bot = resolve_bot(ctx, payload, bot_id).await?;
                let name = get("name")?;
                let _guard = ctx.settings_lock.lock().await;
                recheck_bot_generation(global, payload, bot_id, Some(bot.generation))?;
                Ok(bot_skills_reply(ctx.bots.remove_skill(bot_id, name).await?))
            }
            "bot.mcp.get" => {
                resolve_bot(ctx, payload, bot_id).await?;
                bot_mcp_reply(global, bot_id)
            }
            "bot.mcp.setEnabled" => {
                let bot = resolve_bot(ctx, payload, bot_id).await?;
                let id = get("id")?;
                let enabled = payload
                    .get("enabled")
                    .and_then(Value::as_bool)
                    .ok_or_else(invalid)?;
                if !global.mcp_servers()?.iter().any(|s| s.id == id) {
                    return Err(format!("no MCP server '{id}'").into());
                }
                let _guard = ctx.settings_lock.lock().await;
                recheck_bot_generation(global, payload, bot_id, Some(bot.generation))?;
                global.set_bot_mcp_server_enabled(bot_id, id, enabled)?;
                bot_mcp_reply(global, bot_id)
            }
            "browser.tabs" => {
                resolve_bot(ctx, payload, bot_id).await?;
                let (state, _) = ctx.browser.state();
                Ok(json!({
                    "state": state.as_str(),
                    "tabs": browser_tabs_json(ctx, bot_id, client.socket),
                }))
            }
            "browser.thumbnail" => {
                resolve_bot(ctx, payload, bot_id).await?;
                use base64::{engine::general_purpose::STANDARD as BASE64, Engine as _};
                let jpeg = ctx.browser.thumbnail(bot_id, get("tab")?).await?;
                Ok(json!({"jpeg": BASE64.encode(jpeg)}))
            }
            "browser.open" => {
                resolve_bot(ctx, payload, bot_id).await?;
                let url = match payload.get("url") {
                    None | Some(Value::Null) => None,
                    Some(Value::String(url)) => Some(url.clone()),
                    Some(_) => return Err(invalid().into()),
                };
                ctx.browser
                    .open_kept(bot_id, client.socket, url)
                    .await
                    .map(browser_tab_json)
                    .map_err(Into::into)
            }
            "browser.keep" => {
                resolve_bot(ctx, payload, bot_id).await?;
                ctx.browser
                    .keep_tab(bot_id, client.socket, get("tab")?)
                    .await
                    .map(browser_tab_json)
                    .map_err(Into::into)
            }
            "browser.close" => {
                resolve_bot(ctx, payload, bot_id).await?;
                ctx.browser.close_tab(bot_id, get("tab")?).await?;
                Ok(json!({"tabs": browser_tabs_json(ctx, bot_id, client.socket)}))
            }
            "browser.watch" => {
                resolve_bot(ctx, payload, bot_id).await?;
                let tab = get("tab")?;
                let width = payload_u32(payload, "width")?;
                let height = payload_u32(payload, "height")?;
                let writer = client.writer.clone();
                let sink: crate::browser::FrameSink =
                    Arc::new(move |frame| writer.send_binary(frame));
                ctx.browser
                    .watch(bot_id, client.socket, sink, tab, width, height)
                    .await?;
                Ok(json!({}))
            }
            "browser.unwatch" => {
                resolve_bot(ctx, payload, bot_id).await?;
                ctx.browser.unwatch(client.socket, get("tab")?).await?;
                Ok(json!({}))
            }
            "browser.ack" => {
                resolve_bot(ctx, payload, bot_id).await?;
                let frame = payload_u64(payload, "frame")?;
                ctx.browser.ack(client.socket, get("tab")?, frame).await;
                Ok(json!({}))
            }
            "browser.control.take" => {
                resolve_bot(ctx, payload, bot_id).await?;
                ctx.browser
                    .control_take(bot_id, client.socket, get("tab")?)
                    .map(browser_tab_json)
                    .map_err(Into::into)
            }
            "browser.control.release" => {
                resolve_bot(ctx, payload, bot_id).await?;
                ctx.browser
                    .control_release(bot_id, client.socket, get("tab")?)
                    .await
                    .map(browser_tab_json)
                    .map_err(Into::into)
            }
            "browser.input" => {
                resolve_bot(ctx, payload, bot_id).await?;
                let event = payload.get("event").cloned().ok_or_else(invalid)?;
                let event = serde_json::from_value::<browser_protocol::InputEvent>(event)
                    .map_err(|_| invalid())?;
                ctx.browser
                    .input(bot_id, client.socket, get("tab")?, event)
                    .await?;
                Ok(json!({}))
            }
            "browser.navigate" => {
                resolve_bot(ctx, payload, bot_id).await?;
                let url = get("url")?.trim();
                if url.is_empty() {
                    return Err(invalid().into());
                }
                // A bare host or path from the address bar gets https://.
                let url = if url.contains("://") || url.starts_with("about:") || url.starts_with("data:") {
                    url.to_owned()
                } else {
                    format!("https://{url}")
                };
                ctx.browser
                    .navigate(bot_id, client.socket, get("tab")?, url)
                    .await?;
                Ok(json!({}))
            }
            "browser.copy" => {
                resolve_bot(ctx, payload, bot_id).await?;
                let text = ctx
                    .browser
                    .selection(bot_id, client.socket, get("tab")?)
                    .await?;
                Ok(json!({ "text": text }))
            }
            "browser.back" | "browser.forward" | "browser.reload" => {
                resolve_bot(ctx, payload, bot_id).await?;
                let action = match request_type {
                    "browser.back" => crate::browser::HistoryAction::Back,
                    "browser.forward" => crate::browser::HistoryAction::Forward,
                    _ => crate::browser::HistoryAction::Reload,
                };
                ctx.browser
                    .history(bot_id, client.socket, get("tab")?, action)
                    .await?;
                Ok(json!({}))
            }
            "browser.resize" => {
                resolve_bot(ctx, payload, bot_id).await?;
                let width = payload_u32(payload, "width")?;
                let height = payload_u32(payload, "height")?;
                ctx.browser
                    .resize(bot_id, client.socket, get("tab")?, width, height)
                    .await?;
                Ok(json!({}))
            }
            "browser.status" => browser_status_reply(ctx),
            "browser.profiles.add" => {
                let name = get("name")?.trim();
                if !browser_protocol::valid_profile_name(name) {
                    return Err(
                        "Profile names use lowercase letters, digits and '-' (max 64)".into(),
                    );
                }
                let _guard = ctx.settings_lock.lock().await;
                if !ctx.store.add_browser_profile(name, now())? {
                    return Err(format!("Browser profile '{name}' already exists").into());
                }
                browser_status_reply(ctx)
            }
            "browser.profiles.remove" => {
                let name = get("name")?;
                let _guard = ctx.settings_lock.lock().await;
                if !ctx.store.remove_browser_profile(name)? {
                    return Err(format!("Unknown browser profile '{name}'").into());
                }
                drop(_guard);
                // Closes the profile's tabs and deletes its cookies and
                // storage, even while the companion is down.
                if let Err(error) = ctx.browser.delete_profile(name).await {
                    eprintln!("browser DeleteProfile {name}: {error}");
                }
                browser_status_reply(ctx)
            }
            "bot.browser.get" => {
                resolve_bot(ctx, payload, bot_id).await?;
                bot_browser_reply(ctx, bot_id)
            }
            "bot.browser.set" => {
                let bot = resolve_bot(ctx, payload, bot_id).await?;
                let profile = match payload.get("profile") {
                    None => return Err(invalid().into()),
                    Some(Value::Null) => None,
                    Some(Value::String(name)) => Some(name.clone()),
                    Some(_) => return Err(invalid().into()),
                };
                let _guard = ctx.settings_lock.lock().await;
                recheck_bot_generation(global, payload, bot_id, Some(bot.generation))?;
                if let Some(name) = &profile {
                    if !ctx
                        .store
                        .browser_profiles()?
                        .iter()
                        .any(|known| &known.name == name)
                    {
                        return Err(format!("Unknown browser profile '{name}'").into());
                    }
                }
                if !ctx
                    .store
                    .set_bot_browser_profile(bot_id, profile.as_deref())?
                {
                    return Err(format!("Unknown bot {bot_id}").into());
                }
                bot_browser_reply(ctx, bot_id)
            }
            "general.get" => {
                let bot = resolve_bot(ctx, payload, bot_id).await?;
                general_reply(global, &bot.store, bot_id)
            }
            "general.setAutoRespond" => {
                let bot = resolve_bot(ctx, payload, bot_id).await?;
                let enabled = payload
                    .get("enabled")
                    .and_then(Value::as_bool)
                    .ok_or_else(invalid)?;
                bot.store.set_auto_respond(enabled)?;
                general_reply(global, &bot.store, bot_id)
            }
            "general.setWebHome" => {
                let bot = resolve_bot(ctx, payload, bot_id).await?;
                let enabled = payload
                    .get("enabled")
                    .and_then(Value::as_bool)
                    .ok_or_else(invalid)?;
                crate::set_home(&bot.store, crate::webchat::NAME, enabled.then_some(""))?;
                general_reply(global, &bot.store, bot_id)
            }
            "instructions.get" => {
                let bot = resolve_bot(ctx, payload, bot_id).await?;
                instructions_reply(&bot.store)
            }
            "instructions.set" => {
                let bot = resolve_bot(ctx, payload, bot_id).await?;
                let text = get("text")?;
                crate::set_instructions(&bot.store, text)?;
                instructions_reply(&bot.store)
            }
            "instructions.reset" => {
                let bot = resolve_bot(ctx, payload, bot_id).await?;
                bot.store.set_instructions(None)?;
                instructions_reply(&bot.store)
            }
            "models.get" => {
                resolve_bot(ctx, payload, bot_id).await?;
                models_reply(global, bot_id)
            }
            "models.setMain" | "models.setCompaction" | "models.setUtility" => {
                let bot = resolve_bot(ctx, payload, bot_id).await?;
                let data = if request_type == "models.setMain" {
                    payload
                } else {
                    payload.get("slot").ok_or_else(invalid)?
                };
                let selected = if data.is_null() && request_type != "models.setMain" {
                    None
                } else {
                    let provider = field(data, "provider").map_err(|_| invalid())?;
                    let model = field(data, "model").map_err(|_| invalid())?;
                    let reasoning: ReasoningLevel = field(data, "reasoning")
                        .map_err(|_| invalid())?
                        .parse()
                        .map_err(|_| invalid())?;
                    let (prov, m) =
                        crate::known_model_with_provider(global, &format!("{provider}/{model}"))
                            .map_err(|_| "Unknown model")?;
                    if prov.api.is_decision() {
                        return Err("Decision models can only be used in the Decision slot".into());
                    }
                    Some((
                        storage::ModelRef {
                            provider: m.provider,
                            model: m.id,
                        },
                        reasoning,
                    ))
                };
                let _guard = ctx.settings_lock.lock().await;
                recheck_bot_generation(global, payload, bot_id, Some(bot.generation))?;
                match request_type {
                    "models.setMain" => {
                        let (model, reasoning) = selected.ok_or_else(invalid)?;
                        global.set_bot_main_model(bot_id, Some(&model), reasoning)?;
                    }
                    "models.setCompaction" => {
                        let (model, reasoning) = match selected {
                            Some((m, r)) => (Some(m), Some(r)),
                            None => (None, None),
                        };
                        global.set_bot_compaction_model(bot_id, model.as_ref(), reasoning)?;
                    }
                    _ => {
                        let value = selected.as_ref().map(|(m, r)| (m, Some(*r)));
                        global.set_bot_utility_model(bot_id, value)?;
                    }
                }
                models_reply(global, bot_id)
            }
            "models.setDecision" => {
                let bot = resolve_bot(ctx, payload, bot_id).await?;
                let data = payload.get("slot").ok_or_else(invalid)?;
                let selected = if data.is_null() {
                    None
                } else {
                    let provider = field(data, "provider").map_err(|_| invalid())?;
                    let model = field(data, "model").map_err(|_| invalid())?;
                    let (prov, m) =
                        crate::known_model_with_provider(global, &format!("{provider}/{model}"))
                            .map_err(|_| "Unknown model")?;
                    if !prov.api.is_decision() {
                        return Err(
                            "only decision providers can be used in the Decision slot".into()
                        );
                    }
                    Some(storage::ModelRef {
                        provider: m.provider,
                        model: m.id,
                    })
                };
                let _guard = ctx.settings_lock.lock().await;
                recheck_bot_generation(global, payload, bot_id, Some(bot.generation))?;
                global.set_bot_decision_model(bot_id, selected.as_ref())?;
                models_reply(global, bot_id)
            }
            "models.setEnabled" => {
                let provider = get("provider")?;
                let model = get("model")?;
                let enabled = payload
                    .get("enabled")
                    .and_then(Value::as_bool)
                    .ok_or_else(invalid)?;
                global
                    .set_enabled(&storage::ProviderId(provider.to_owned()), model, enabled)
                    .map_err(|_| "Unknown model")?;
                models_reply(global, bot_id)
            }
            "models.setContextLimit" | "models.setImages" => {
                let provider = get("provider")?;
                let model = get("model")?;
                let name = format!("{provider}/{model}");
                let command = if request_type == "models.setContextLimit" {
                    let limit = payload.get("limit").ok_or_else(invalid)?;
                    let tokens = if limit.is_null() {
                        "-".to_string()
                    } else {
                        let n = limit
                            .as_u64()
                            .filter(|n| *n > 0 && *n <= u32::MAX as u64)
                            .ok_or("Context limit must be a positive integer")?;
                        n.to_string()
                    };
                    crate::ModelCommand::Context {
                        model: name,
                        tokens,
                    }
                } else {
                    let images = payload
                        .get("images")
                        .and_then(Value::as_bool)
                        .ok_or_else(invalid)?;
                    crate::ModelCommand::Input {
                        model: name,
                        input: if images {
                            crate::InputKind::Image
                        } else {
                            crate::InputKind::Text
                        },
                    }
                };
                let model_name = format!("{provider}/{model}");
                crate::known_model(global, &model_name).map_err(|_| "Unknown model")?;
                crate::model_command(global, command)?;
                models_reply(global, bot_id)
            }
            "providers.list" => providers_reply(global),
            "providers.add" => {
                let id = get("id")?.trim();
                let api_key = match payload.get("apiKey") {
                    None | Some(Value::Null) => None,
                    Some(Value::String(s)) => {
                        let trimmed = s.trim();
                        if trimmed.is_empty() {
                            None
                        } else {
                            Some(trimmed)
                        }
                    }
                    Some(_) => return Err(invalid().into()),
                };
                let api = match get("api")? {
                    "responses" => storage::ProviderApi::OpenAiResponses,
                    "completions" => storage::ProviderApi::OpenAiCompletions,
                    "opencode-go" => storage::ProviderApi::OpenCodeGo,
                    "decision" => storage::ProviderApi::Decision,
                    _ => return Err(invalid().into()),
                };
                let base_url = match get("baseUrl")?.trim() {
                    "" if api == storage::ProviderApi::OpenCodeGo => {
                        "https://opencode.ai/inference/go".to_owned()
                    }
                    "" => return Err(invalid().into()),
                    base_url => base_url.to_owned(),
                };
                let explicit_models: Vec<storage::DiscoveredModel> = match payload.get("models") {
                    None | Some(Value::Null) => Vec::new(),
                    Some(Value::Array(items)) => items
                        .iter()
                        .map(|v| {
                            v.as_str()
                                .map(str::trim)
                                .ok_or_else(invalid)
                                .map(str::to_owned)
                        })
                        .collect::<std::result::Result<Vec<_>, _>>()?
                        .into_iter()
                        .filter(|m| !m.is_empty())
                        .map(|id| storage::DiscoveredModel {
                            id,
                            context_window: None,
                        })
                        .collect(),
                    Some(_) => return Err(invalid().into()),
                };
                if id.is_empty() || base_url.is_empty() {
                    return Err("ID and base URL are required".into());
                }
                if id.contains('/') {
                    return Err("Provider ID cannot contain '/'".into());
                }
                if global.providers()?.iter().any(|p| p.id.0 == id) {
                    return Err(format!("Provider {id} already exists").into());
                }
                if !crate::run::valid_http_url(&base_url) {
                    return Err("Base URL must be a valid http(s) URL".into());
                }
                if api.is_decision()
                    && !llm_rig::is_cloudflare_ai_url(&base_url)
                    && explicit_models.is_empty()
                {
                    return Err(
                        "Enter at least one model ID for non-Cloudflare decision endpoints".into(),
                    );
                }
                let provider_id = storage::ProviderId(id.into());
                let seeded = if api.is_decision() {
                    if !explicit_models.is_empty() {
                        explicit_models
                    } else if llm_rig::is_cloudflare_ai_url(&base_url) {
                        llm_rig::cloudflare_decision_models()
                    } else {
                        Vec::new()
                    }
                } else {
                    Vec::new()
                };
                global.save_provider(
                    storage::Provider {
                        id: provider_id.clone(),
                        api,
                        base_url,
                        has_api_key: api_key.is_some(),
                    },
                    api_key,
                )?;
                if !seeded.is_empty() {
                    global.replace_models(&provider_id, seeded)?;
                }
                providers_reply(global)
            }
            "providers.setKey" => {
                let id = get("id")?;
                let api_key = match payload.get("apiKey") {
                    Some(Value::Null) => None,
                    Some(Value::String(s)) => {
                        let trimmed = s.trim();
                        if trimmed.is_empty() {
                            None
                        } else {
                            Some(trimmed)
                        }
                    }
                    _ => return Err(invalid().into()),
                };
                global.set_provider_api_key(&storage::ProviderId(id.into()), api_key)?;
                providers_reply(global)
            }
            "providers.remove" | "providers.refresh" => {
                let id = get("id")?;
                let provider = global
                    .providers()?
                    .into_iter()
                    .find(|p| p.id.0 == id)
                    .ok_or_else(|| format!("Unknown provider {id}"))?;
                if request_type == "providers.refresh" {
                    crate::refresh_provider(global, &provider).await?;
                } else {
                    let _guard = ctx.settings_lock.lock().await;
                    if let Some(used_by) = global.provider_in_use_by_bot(&provider.id)? {
                        return Err(format!(
                            "Provider {id} is used by a model slot on bot '{used_by}'"
                        )
                        .into());
                    }
                    crate::provider(global, crate::ProviderCommand::Remove { id: id.into() })?;
                }
                providers_reply(global)
            }
            "discord.get" => {
                let bot = resolve_bot(ctx, payload, bot_id).await?;
                discord_reply(&bot)
            }
            "discord.allow" | "discord.disallow" => {
                let bot = resolve_bot(ctx, payload, bot_id).await?;
                let store = &bot.store;
                let user = get("user")?;
                if !numeric(user) {
                    return Err("User id must be numeric".into());
                }
                let exists = store.allowed_users("discord")?.iter().any(|u| u == user);
                if request_type == "discord.allow" {
                    if exists {
                        return Err("User is already allowed".into());
                    }
                    crate::messenger(
                        store,
                        crate::MessengerCommand::Allow {
                            messenger: "discord".into(),
                            user_id: user.into(),
                        },
                    )
                    .await?;
                } else {
                    if !exists {
                        return Err("User is not allowed".into());
                    }
                    crate::messenger(
                        store,
                        crate::MessengerCommand::Disallow {
                            messenger: "discord".into(),
                            user_id: user.into(),
                        },
                    )
                    .await?;
                }
                discord_reply(&bot)
            }
            "discord.setToken" => {
                let bot = resolve_bot(ctx, payload, bot_id).await?;
                let token = get("token")?.trim().to_owned();
                if token.is_empty() {
                    return Err("Token is required".into());
                }
                if let Err(error) = messenger_discord::validate_token(&token).await {
                    return Err(error.into());
                }
                // Two bots sharing one Discord account would list the same
                // servers in pickers and both answer the same messages. The
                // check and the write stay under settings_lock so concurrent
                // saves can't race past each other; twilight accepts an
                // optional "Bot " prefix, so compare without it.
                let _guard = ctx.settings_lock.lock().await;
                recheck_bot_generation(global, payload, bot_id, Some(bot.generation))?;
                let bare = token.trim_start_matches("Bot ");
                for other in ctx.bots.all_handles().await {
                    if other.id == bot.id {
                        continue;
                    }
                    if let Some(existing) = other.store.messenger_token("discord")? {
                        if existing.trim_start_matches("Bot ") == bare {
                            let name = global
                                .bot(&other.id)
                                .ok()
                                .flatten()
                                .map(|b| b.name)
                                .unwrap_or_else(|| other.id.clone());
                            return Err(format!("Token already in use by bot '{name}'").into());
                        }
                    }
                }
                bot.store.set_messenger_token("discord", Some(&token))?;
                let enabled = global.bot(bot_id)?.is_some_and(|b| b.enabled);
                if enabled && !bot.discord.uses_token(&token) {
                    bot.discord.connecting();
                }
                discord_reply(&bot)
            }
            "discord.clearToken" => {
                let bot = resolve_bot(ctx, payload, bot_id).await?;
                bot.store.set_messenger_token("discord", None)?;
                bot.discord.disconnect();
                discord_reply(&bot)
            }
            "discord.setHome" => {
                let bot = resolve_bot(ctx, payload, bot_id).await?;
                let store = &bot.store;
                let home = payload.get("home").ok_or_else(invalid)?;
                match field(home, "kind").map_err(|_| invalid())? {
                    "none" => crate::set_home(store, "discord", None)?,
                    kind @ ("channel" | "dm") => {
                        let id = field(home, if kind == "channel" { "id" } else { "user" })
                            .map_err(|_| invalid())?;
                        if !numeric(id) || id.parse::<u64>().map_or(true, |n| n == 0) {
                            return Err("Channel and user ids must be numeric".into());
                        }
                        let target = if kind == "dm" {
                            format!("dm:{id}")
                        } else {
                            id.into()
                        };
                        crate::set_home(store, "discord", Some(&target))?;
                    }
                    _ => return Err(invalid().into()),
                }
                discord_reply(&bot)
            }
            "discord.setInteractionMode" | "discord.clearInteractionMode" => {
                let bot = resolve_bot(ctx, payload, bot_id).await?;
                let store = &bot.store;
                let scope = match get("scope")? {
                    "channel" => storage::InteractionScope::Channel,
                    "user" => storage::InteractionScope::User,
                    "server" => storage::InteractionScope::Server,
                    _ => return Err(invalid().into()),
                };
                let target = get("targetId")?;
                let guild_id = match payload.get("guildId") {
                    None | Some(Value::Null) => None,
                    Some(Value::String(s)) => Some(s.as_str()),
                    Some(_) => return Err(invalid().into()),
                };
                if request_type == "discord.setInteractionMode" {
                    if !crate::valid_discord_id(target) {
                        return Err("Ids must be 17–20 digits".into());
                    }
                    match (scope, guild_id) {
                        (
                            storage::InteractionScope::Channel | storage::InteractionScope::Server,
                            None,
                        ) => {}
                        (storage::InteractionScope::User, Some(g))
                            if crate::valid_discord_id(g) => {}
                        (storage::InteractionScope::User, _) => {
                            return Err("Server IDs must be 17–20 digits".into());
                        }
                        (
                            storage::InteractionScope::Channel | storage::InteractionScope::Server,
                            Some(_),
                        ) => {
                            return Err(invalid().into());
                        }
                    }
                    let mode = match get("mode")? {
                        "always" => storage::InteractionMode::Always,
                        "mention-only" => storage::InteractionMode::MentionOnly,
                        "auto" => storage::InteractionMode::Auto,
                        _ => return Err(invalid().into()),
                    };
                    store.set_interaction_mode("discord", scope, guild_id, target, mode)?;
                } else {
                    if target.is_empty() {
                        return Err(invalid().into());
                    }
                    if scope != storage::InteractionScope::User && guild_id.is_some() {
                        return Err(invalid().into());
                    }
                    let guild_ref = guild_id.filter(|g| !g.is_empty());
                    store.clear_interaction_mode("discord", scope, guild_ref, target)?;
                }
                discord_reply(&bot)
            }
            "discord.setDefaultInteractionMode" => {
                let bot = resolve_bot(ctx, payload, bot_id).await?;
                let mode = match get("mode")? {
                    "mention-only" => storage::InteractionMode::MentionOnly,
                    "always" => storage::InteractionMode::Always,
                    "auto" => storage::InteractionMode::Auto,
                    _ => return Err(invalid().into()),
                };
                bot.store.set_default_interaction_mode("discord", mode)?;
                discord_reply(&bot)
            }
            "discord.setReplyMode" | "discord.clearReplyMode" => {
                let bot = resolve_bot(ctx, payload, bot_id).await?;
                let store = &bot.store;
                let scope = match get("scope")? {
                    "channel" => storage::ReplyScope::Channel,
                    "server" => storage::ReplyScope::Server,
                    _ => return Err(invalid().into()),
                };
                let target = get("targetId")?;
                if request_type == "discord.setReplyMode" {
                    if !crate::valid_discord_id(target) {
                        return Err("Ids must be 17–20 digits".into());
                    }
                    let mode = match get("mode")? {
                        "auto" => storage::ReplyMode::Auto,
                        "thread" => storage::ReplyMode::Thread,
                        "direct" => storage::ReplyMode::Direct,
                        _ => return Err(invalid().into()),
                    };
                    store.set_reply_mode("discord", scope, target, mode)?;
                } else {
                    if !crate::valid_discord_id(target) {
                        return Err("Ids must be 17–20 digits".into());
                    }
                    store.clear_reply_mode("discord", scope, target)?;
                }
                discord_reply(&bot)
            }
            "discord.setDefaultReplyMode" => {
                let bot = resolve_bot(ctx, payload, bot_id).await?;
                let mode = match get("mode")? {
                    "auto" => storage::ReplyMode::Auto,
                    "thread" => storage::ReplyMode::Thread,
                    "direct" => storage::ReplyMode::Direct,
                    _ => return Err(invalid().into()),
                };
                bot.store.set_default_reply_mode("discord", mode)?;
                discord_reply(&bot)
            }
            "discord.setDefaultAccess" => {
                let bot = resolve_bot(ctx, payload, bot_id).await?;
                let effect = match get("effect")? {
                    "allow" => storage::AccessEffect::Allow,
                    "block" => storage::AccessEffect::Block,
                    _ => return Err(invalid().into()),
                };
                bot.store.set_default_access("discord", effect)?;
                discord_reply(&bot)
            }
            "discord.setAccessRule" | "discord.removeAccessRule" => {
                let bot = resolve_bot(ctx, payload, bot_id).await?;
                let store = &bot.store;
                let user_id = match payload.get("userId") {
                    None | Some(Value::Null) => None,
                    Some(Value::String(s)) => Some(s.as_str()),
                    Some(_) => return Err(invalid().into()),
                };
                let scope = match get("scope")? {
                    "global" => storage::AccessScope::Global,
                    "server" => storage::AccessScope::Server,
                    "channel" => storage::AccessScope::Channel,
                    _ => return Err(invalid().into()),
                };
                let scope_id = match payload.get("scopeId") {
                    None | Some(Value::Null) => None,
                    Some(Value::String(s)) => Some(s.as_str()),
                    Some(_) => return Err(invalid().into()),
                };
                if request_type == "discord.setAccessRule" {
                    let effect = match get("effect")? {
                        "allow" => storage::AccessEffect::Allow,
                        "block" => storage::AccessEffect::Block,
                        _ => return Err(invalid().into()),
                    };
                    if let Some(uid) = user_id {
                        if !crate::valid_discord_id(uid) {
                            return Err("User IDs must be 17–20 digits".into());
                        }
                    }
                    match (scope, scope_id) {
                        (storage::AccessScope::Global, None) => {
                            if user_id.is_none() {
                                return Err(invalid().into());
                            }
                        }
                        (storage::AccessScope::Server, Some(id)) if crate::valid_discord_id(id) => {
                        }
                        (storage::AccessScope::Channel, Some(id))
                            if crate::valid_discord_id(id) => {}
                        (storage::AccessScope::Global, Some(_)) => return Err(invalid().into()),
                        (storage::AccessScope::Server, _) => {
                            return Err("Server IDs must be 17–20 digits".into());
                        }
                        (storage::AccessScope::Channel, _) => {
                            return Err("Channel IDs must be 17–20 digits".into());
                        }
                    }
                    store.set_access_rule("discord", user_id, scope, scope_id, effect)?;
                } else {
                    if user_id == Some("") {
                        return Err(invalid().into());
                    }
                    match (scope, scope_id) {
                        (storage::AccessScope::Global, None) if user_id.is_some() => {}
                        (
                            storage::AccessScope::Server | storage::AccessScope::Channel,
                            Some(id),
                        ) if !id.is_empty() => {}
                        _ => return Err(invalid().into()),
                    }
                    store.remove_access_rule("discord", user_id, scope, scope_id)?;
                }
                discord_reply(&bot)
            }
            "discord.directory" => {
                let bot = resolve_bot(ctx, payload, bot_id).await?;
                let store = &bot.store;
                let (guilds, mut channels, people) = match bot.discord.directory().await {
                    Ok(result) => result,
                    Err(error) => {
                        eprintln!("discord directory: {error}");
                        Default::default()
                    }
                };
                // Resolve any stored channel/thread overrides missing from the
                // top-level guild channel list so threads/channels still show
                // their name and server in Settings.
                let mut extra_ids = Vec::new();
                if let Ok(overrides) = store.interaction_modes("discord") {
                    extra_ids.extend(
                        overrides
                            .into_iter()
                            .filter(|o| o.scope == storage::InteractionScope::Channel)
                            .map(|o| o.target_id),
                    );
                }
                if let Ok(overrides) = store.reply_modes("discord") {
                    extra_ids.extend(
                        overrides
                            .into_iter()
                            .filter(|o| o.scope == storage::ReplyScope::Channel)
                            .map(|o| o.target_id),
                    );
                }
                if let Ok(rules) = store.access_rules("discord") {
                    extra_ids.extend(
                        rules
                            .into_iter()
                            .filter(|r| r.scope == storage::AccessScope::Channel)
                            .filter_map(|r| r.scope_id),
                    );
                }
                for cid in extra_ids {
                    if !channels.iter().any(|(id, _, _, _, _)| id == &cid) {
                        if let Ok(Some(resolved)) = bot.discord.resolve_channel(&cid, &guilds).await
                        {
                            channels.push(resolved);
                        }
                    }
                }
                Ok(
                    json!({"guilds":guilds.into_iter().map(|(id,name)| json!({"id":id,"name":name})).collect::<Vec<_>>(),"channels":channels.into_iter().map(|(id,name,server,guild_id,is_thread)| json!({"id":id,"name":name,"server":server,"guildId":guild_id,"kind":if is_thread { "thread" } else { "channel" }})).collect::<Vec<_>>(),"people":people.into_iter().map(|(p,g)| json!({"id":p.id,"name":p.name,"bot":p.bot,"guilds":g})).collect::<Vec<_>>() }),
                )
            }
            "mcp.list" => {
                ctx.mcp.probe_enabled().await;
                Ok(mcp_reply(&ctx.mcp).await?)
            }
            "mcp.add" => {
                let id = get("id")?;
                if !mcp::valid_id(id) {
                    return Err("Invalid id: use lowercase letters, digits and -".into());
                }
                let args = payload
                    .get("args")
                    .and_then(Value::as_array)
                    .map(|a| {
                        a.iter()
                            .filter_map(|v| v.as_str().map(String::from))
                            .collect()
                    })
                    .unwrap_or_default();
                let transport = match get("transport")? {
                    "stdio" => McpTransport::Stdio {
                        command: get("command")?.to_string(),
                        args,
                        env: str_map(payload, "env"),
                    },
                    "http" => McpTransport::Http {
                        url: get("url")?.to_string(),
                        headers: str_map(payload, "headers"),
                    },
                    _ => return Err(invalid().into()),
                };
                global.save_mcp_server(&McpServer {
                    id: id.to_string(),
                    transport,
                    enabled: true,
                })?;
                ctx.mcp.probe(id).await;
                Ok(mcp_reply(&ctx.mcp).await?)
            }
            "mcp.remove" => {
                let id = get("id")?;
                global.remove_mcp_server(id)?;
                Ok(mcp_reply(&ctx.mcp).await?)
            }
            "mcp.setEnabled" => {
                let id = get("id")?;
                let enabled = payload
                    .get("enabled")
                    .and_then(Value::as_bool)
                    .ok_or_else(invalid)?;
                let mut server = global
                    .mcp_servers()?
                    .into_iter()
                    .find(|server| server.id == id)
                    .ok_or_else(|| format!("no MCP server '{id}'"))?;
                server.enabled = enabled;
                global.save_mcp_server(&server)?;
                if enabled {
                    let mcp = ctx.mcp.clone();
                    let id_owned = id.to_owned();
                    tokio::spawn(async move {
                        mcp.probe(&id_owned).await;
                    });
                }
                Ok(mcp_cached_reply(&ctx.mcp).await?)
            }
            "mcp.login" => {
                let id = get("id")?;
                let server = global
                    .mcp_servers()?
                    .into_iter()
                    .find(|server| server.id == id)
                    .ok_or_else(|| format!("no MCP server '{id}'"))?;
                if !matches!(server.transport, McpTransport::Http { .. }) {
                    return Err(format!("MCP server '{id}' is not an HTTP server").into());
                }
                let origin = request_origin(ctx, headers).ok_or("missing Host header")?;
                Ok(json!({"url": format!("{origin}/api/mcp/login?id={id}")}))
            }
            "schedule.get" => {
                let bot = resolve_bot(ctx, payload, bot_id).await?;
                Ok(schedule_reply(&bot.store)?)
            }
            "schedule.occurrences" => {
                let bot = resolve_bot(ctx, payload, bot_id).await?;
                let start = payload
                    .get("start")
                    .and_then(Value::as_i64)
                    .ok_or_else(invalid)?;
                let end = payload
                    .get("end")
                    .and_then(Value::as_i64)
                    .ok_or_else(invalid)?;
                if end < start || end.saturating_sub(start) > 90 * 86400 {
                    return Err("Range must be at most 90 days".into());
                }
                let cursor = match payload.get("cursor") {
                    None | Some(Value::Null) => None,
                    Some(obj) => {
                        let at = obj.get("at").and_then(Value::as_i64).ok_or_else(invalid)?;
                        let id = obj
                            .get("scheduleId")
                            .and_then(Value::as_str)
                            .ok_or_else(invalid)?;
                        Some((at, id))
                    }
                };
                Ok(occurrences_reply(&bot.store, start, end, cursor)?)
            }
            "schedule.setTimezone" => {
                let bot = resolve_bot(ctx, payload, bot_id).await?;
                let tz = harness::schedule::validate_timezone(get("timezone")?.trim())
                    .map_err(|_| "Invalid timezone".to_string())?;
                bot.store.set_timezone(&tz)?;
                Ok(schedule_reply(&bot.store)?)
            }
            "schedule.add" => {
                let bot = resolve_bot(ctx, payload, bot_id).await?;
                let store = &bot.store;
                let text = get("text")?.trim().to_string();
                if text.is_empty() {
                    return Err("Task is required".into());
                }
                let kind = get("kind")?;
                let when = get("when")?.trim().to_string();
                let tz = match payload.get("timezone") {
                    None | Some(Value::Null) => None,
                    Some(Value::String(s)) if s.trim().is_empty() => None,
                    Some(Value::String(s)) => Some(s.trim().to_string()),
                    Some(_) => return Err(invalid().into()),
                };
                let (at, cron) = match kind {
                    "at" => (Some(when), None),
                    "cron" => (None, Some(when)),
                    _ => return Err(invalid().into()),
                };
                harness::schedule::add(
                    store.as_ref(),
                    store.as_ref(),
                    harness::schedule::Add {
                        text,
                        at,
                        cron,
                        tz,
                        to: None,
                        reply: None,
                    },
                )?;
                Ok(schedule_reply(store)?)
            }
            "schedule.remove" => {
                let bot = resolve_bot(ctx, payload, bot_id).await?;
                harness::schedule::remove(bot.store.as_ref(), get("id")?)?;
                Ok(schedule_reply(&bot.store)?)
            }
            "checkin.set" => {
                let bot = resolve_bot(ctx, payload, bot_id).await?;
                let every = payload
                    .get("every")
                    .and_then(Value::as_i64)
                    .ok_or_else(invalid)?;
                if every < 300 {
                    return Err("Interval must be at least 5 minutes".into());
                }
                let raw_days = payload
                    .get("days")
                    .and_then(Value::as_array)
                    .ok_or_else(invalid)?;
                let mut selected = std::collections::HashSet::new();
                for value in raw_days {
                    let day = value.as_str().ok_or_else(invalid)?;
                    if !WEEKDAYS.contains(&day) || !selected.insert(day) {
                        return Err("Invalid days".into());
                    }
                }
                if selected.is_empty() {
                    return Err("Choose at least one day".into());
                }
                let days = WEEKDAYS
                    .iter()
                    .copied()
                    .filter(|day| selected.contains(day))
                    .collect::<Vec<_>>()
                    .join(",");
                let start_hour = payload
                    .get("startHour")
                    .and_then(Value::as_u64)
                    .and_then(|v| u8::try_from(v).ok())
                    .ok_or_else(invalid)?;
                let end_hour = payload
                    .get("endHour")
                    .and_then(Value::as_u64)
                    .and_then(|v| u8::try_from(v).ok())
                    .ok_or_else(invalid)?;
                if start_hour >= end_hour || end_hour > 24 {
                    return Err("End hour must be after start hour".into());
                }
                let discord_inbox = match payload.get("discordInbox") {
                    None => true,
                    Some(value) => value.as_bool().ok_or_else(invalid)?,
                };
                bot.store.set_checkin(&Checkin {
                    every,
                    days,
                    start_hour,
                    end_hour,
                    discord_inbox,
                })?;
                if !discord_inbox {
                    bot.store.clear_inbox_pending("discord")?;
                }
                Ok(schedule_reply(&bot.store)?)
            }
            "checkin.clear" => {
                let bot = resolve_bot(ctx, payload, bot_id).await?;
                bot.store.clear_checkin()?;
                bot.store.clear_inbox_pending("discord")?;
                Ok(schedule_reply(&bot.store)?)
            }
            "watch.add" => {
                let bot = resolve_bot(ctx, payload, bot_id).await?;
                let store = &bot.store;
                let text = get("text")?.trim().to_string();
                let until = match payload.get("until") {
                    None | Some(Value::Null) => None,
                    Some(Value::String(s)) if s.trim().is_empty() => None,
                    Some(Value::String(s)) => Some(s.trim().to_string()),
                    Some(_) => return Err(invalid().into()),
                };
                harness::watch::add(
                    store.as_ref(),
                    store.as_ref(),
                    harness::watch::Add {
                        text,
                        to: None,
                        reply: None,
                        until,
                    },
                )?;
                Ok(schedule_reply(store)?)
            }
            "watch.remove" => {
                let bot = resolve_bot(ctx, payload, bot_id).await?;
                harness::watch::remove(bot.store.as_ref(), get("id")?)?;
                Ok(schedule_reply(&bot.store)?)
            }
            "usage.get" => {
                let bot = resolve_bot(ctx, payload, bot_id).await?;
                let days = payload
                    .get("days")
                    .and_then(Value::as_u64)
                    .unwrap_or(7)
                    .clamp(1, 90);
                let since = now().saturating_sub((days as i64) * 86_400);
                let summary = bot.store.usage_summary(since)?;
                Ok(json!({
                    "days": days,
                    "totals": {
                        "calls": summary.totals.calls,
                        "inputTokens": summary.totals.input_tokens,
                        "cachedTokens": summary.totals.cached_tokens,
                        "outputTokens": summary.totals.output_tokens,
                    },
                    "byKind": summary.by_kind.into_iter().map(|bucket| json!({
                        "kind": bucket.kind.as_str(),
                        "calls": bucket.totals.calls,
                        "inputTokens": bucket.totals.input_tokens,
                        "cachedTokens": bucket.totals.cached_tokens,
                        "outputTokens": bucket.totals.output_tokens,
                    })).collect::<Vec<_>>(),
                    "byModel": summary.by_model.into_iter().map(|bucket| json!({
                        "provider": bucket.provider,
                        "model": bucket.model,
                        "calls": bucket.totals.calls,
                        "inputTokens": bucket.totals.input_tokens,
                        "cachedTokens": bucket.totals.cached_tokens,
                        "outputTokens": bucket.totals.output_tokens,
                    })).collect::<Vec<_>>(),
                    "daily": summary.daily.into_iter().map(|bucket| json!({
                        "day": bucket.day,
                        "calls": bucket.totals.calls,
                        "inputTokens": bucket.totals.input_tokens,
                        "cachedTokens": bucket.totals.cached_tokens,
                        "outputTokens": bucket.totals.output_tokens,
                    })).collect::<Vec<_>>(),
                }))
            }
            "webhooks.list" => {
                let bot = resolve_bot(ctx, payload, bot_id).await?;
                Ok(webhooks_reply(ctx, &bot.store)?)
            }
            "webhooks.create" => {
                let bot = resolve_bot(ctx, payload, bot_id).await?;
                let name = get("name")?.trim().to_string();
                if name.is_empty() {
                    return Err("Webhook name is required".into());
                }
                if name.chars().count() > 80 {
                    return Err("Webhook name must be at most 80 characters".into());
                }
                let mut id_bytes = [0u8; 8];
                let mut token_bytes = [0u8; 24];
                OsRng.fill_bytes(&mut id_bytes);
                OsRng.fill_bytes(&mut token_bytes);
                let id = hex::encode(id_bytes);
                let token = hex::encode(token_bytes);
                let token_hash = Sha256::digest(token.as_bytes());
                bot.store
                    .create_webhook(&id, &name, &token, &token_hash, now())?;
                Ok(webhooks_reply(ctx, &bot.store)?)
            }
            "webhooks.setEnabled" => {
                let bot = resolve_bot(ctx, payload, bot_id).await?;
                let id = get("id")?;
                let enabled = payload
                    .get("enabled")
                    .and_then(Value::as_bool)
                    .ok_or_else(invalid)?;
                if !bot.store.set_webhook_enabled(id, enabled)? {
                    return Err("Webhook not found".into());
                }
                Ok(webhooks_reply(ctx, &bot.store)?)
            }
            "webhooks.remove" => {
                let bot = resolve_bot(ctx, payload, bot_id).await?;
                let id = get("id")?;
                if !bot.store.remove_webhook(id)? {
                    return Err("Webhook not found".into());
                }
                Ok(webhooks_reply(ctx, &bot.store)?)
            }
            "backup.get" => backup_reply(ctx),
            "backup.save" => {
                let enabled = payload
                    .get("enabled")
                    .and_then(Value::as_bool)
                    .ok_or_else(invalid)?;
                let endpoint = get("endpoint")?.trim().to_owned();
                let region = get("region")?.trim().to_owned();
                let bucket = get("bucket")?.trim().to_owned();
                let prefix = get("prefix")?.trim().to_owned();
                let access_key_id = get("accessKeyId")?.trim().to_owned();
                let path_style = payload
                    .get("pathStyle")
                    .and_then(Value::as_bool)
                    .ok_or_else(invalid)?;
                let every = payload
                    .get("every")
                    .and_then(Value::as_i64)
                    .ok_or_else(invalid)?;
                let keep = payload
                    .get("keep")
                    .and_then(Value::as_u64)
                    .ok_or_else(invalid)?;
                if region.is_empty() {
                    return Err("Region is required".into());
                }
                if bucket.is_empty() {
                    return Err("Bucket is required".into());
                }
                if access_key_id.is_empty() {
                    return Err("Access key ID is required".into());
                }
                if every < 3600 {
                    return Err("Backup interval must be at least 1 hour".into());
                }
                if keep > 10_000 {
                    return Err("Backup retention must be at most 10000".into());
                }
                let keep = u32::try_from(keep).map_err(|_| invalid())?;
                // A blank secret keeps the stored one; there must be one of the two.
                let secret_access_key = match payload.get("secretAccessKey") {
                    None | Some(Value::Null) => None,
                    Some(Value::String(secret)) => {
                        let secret = secret.trim();
                        (!secret.is_empty()).then(|| secret.to_owned())
                    }
                    Some(_) => return Err(invalid().into()),
                };
                let secret_access_key = match secret_access_key {
                    Some(secret) => secret,
                    None => ctx
                        .store
                        .backup_config()?
                        .map(|config| config.secret_access_key)
                        .filter(|secret| !secret.is_empty())
                        .ok_or("Secret access key is required")?,
                };
                let config = storage::BackupConfig {
                    enabled,
                    endpoint,
                    region,
                    bucket,
                    prefix,
                    access_key_id,
                    secret_access_key,
                    path_style,
                    every,
                    keep,
                };
                // Same validation `backup.test`/`backup.run` rely on.
                backup_s3_client(&config)?;
                ctx.store.save_backup_config(&config)?;
                backup_reply(ctx)
            }
            "backup.clear" => {
                ctx.store.clear_backup_config()?;
                backup_reply(ctx)
            }
            "backup.test" => {
                let (_, s3) = backup_s3(ctx)?;
                s3.test_connection().await?;
                Ok(json!({"ok": true}))
            }
            "backup.run" => {
                // Validate cheaply up front, then finish the upload in the
                // background: browser RPC clients time out long before large
                // backups complete.
                backup_s3(ctx)?;
                let app_key = ctx.app_key.clone().ok_or("set BLOB_1_APP_KEY")?;
                let running = ctx
                    .backup
                    .begin()
                    .ok_or_else(|| "A backup is already in progress".to_owned())?;
                let store = ctx.store.clone();
                let data_dir = ctx.data_dir.clone();
                tokio::spawn(async move {
                    if let Err(error) = execute_backup(&store, &data_dir, &app_key, running).await {
                        eprintln!("backup: {error}");
                    }
                });
                backup_reply(ctx)
            }
            "backup.list" => {
                let (config, s3) = backup_s3(ctx)?;
                let backups = crate::backup::list_backups(&s3, &config.prefix).await?;
                Ok(json!({
                    "backups": backups.into_iter().map(|object| json!({
                        "key": object.key,
                        "size": object.size,
                        "lastModified": object.last_modified,
                    })).collect::<Vec<_>>(),
                }))
            }
            "chat.history" => {
                let bot = resolve_bot(ctx, payload, bot_id).await?;
                let before = payload.get("before").and_then(Value::as_i64);
                Ok(chat_reply(&bot, before)?)
            }
            "chat.send" => {
                let bot = resolve_bot(ctx, payload, bot_id).await?;
                // Refuse before storing when the bot can't answer (stopped,
                // paused, or no working model), as callbacks do.
                bot.live_chat
                    .prepare()
                    .await
                    .map_err(|error| format!("The bot can't reply right now: {error}"))?;
                bot.webchat.post(get("text")?)?;
                Ok(chat_reply(&bot, None)?)
            }
            "secrets.list" => {
                let bot = resolve_bot(ctx, payload, bot_id).await?;
                Ok(secrets_reply(ctx, &bot.store)?)
            }
            "secrets.set" => {
                let bot = resolve_bot(ctx, payload, bot_id).await?;
                let name = get("name")?.trim();
                if !storage::valid_secret_name(name) {
                    return Err(SECRET_NAME_RULE.into());
                }
                let value = get("value")?;
                if value.trim().is_empty() {
                    return Err("Secret value is required".into());
                }
                bot.store.set_secret(name, value, now())?;
                Ok(secrets_reply(ctx, &bot.store)?)
            }
            "secrets.importFromBot" => {
                let bot = resolve_bot(ctx, payload, bot_id).await?;
                let from = get("fromBotId")?;
                if from == bot_id {
                    return Err("Choose another bot to import from".into());
                }
                // Holding the lock keeps either bot from being replaced mid-copy.
                let _guard = ctx.settings_lock.lock().await;
                recheck_bot_generation(global, payload, bot_id, Some(bot.generation))?;
                let source = ctx.bots.get(from).await?;
                check_source_generation(payload, source.generation, from)?;
                let names: Vec<&str> = payload
                    .get("names")
                    .and_then(Value::as_array)
                    .ok_or_else(invalid)?
                    .iter()
                    .map(|name| name.as_str().ok_or_else(invalid))
                    .collect::<std::result::Result<_, _>>()?;
                if names.is_empty() {
                    return Err("Choose at least one secret".into());
                }
                // Read every value first so a missing one copies nothing.
                let values = names
                    .iter()
                    .map(|name| {
                        source
                            .store
                            .secret_value(name)?
                            .map(|value| (*name, value))
                            .ok_or_else(|| format!("{from} has no secret named {name}").into())
                    })
                    .collect::<crate::Result<Vec<_>>>()?;
                for (name, value) in values {
                    bot.store.set_secret(name, &value, now())?;
                }
                Ok(secrets_reply(ctx, &bot.store)?)
            }
            "secrets.remove" => {
                let bot = resolve_bot(ctx, payload, bot_id).await?;
                if !bot.store.remove_secret(get("name")?)? {
                    return Err("Secret not found".into());
                }
                Ok(secrets_reply(ctx, &bot.store)?)
            }
            "secrets.request" => {
                let bot = resolve_bot(ctx, payload, bot_id).await?;
                let label = payload
                    .get("label")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|label| !label.is_empty());
                let link = harness::secret::create_request(
                    bot.store.as_ref(),
                    ctx.store.as_ref(),
                    get("name")?.trim(),
                    label,
                )
                .map_err(|error| error.to_string())?;
                Ok(json!({ "url": link.url, "expiresAt": link.expires_at }))
            }
            _ => Err(format!("Unknown request: {request_type}").into()),
        }
    }
}
async fn handle(
    ctx: &Context,
    request_type: &str,
    payload: Value,
    headers: &HeaderMap,
    client: &WebClient,
) -> Result<Value, String> {
    dispatch(ctx, request_type, &payload, headers, client)
        .await
        .map_err(|e| e.to_string())
}
const SOCKET_BUFFER_LIMIT: usize = 8 * 1024 * 1024;
static NEXT_SOCKET_ID: AtomicU64 = AtomicU64::new(1);

/// One web socket's serialized writer plus an approximate count of bytes
/// queued behind it. Live frames use the count for their 8 MiB backpressure
/// cutoff; small JSON control messages are always allowed through.
#[derive(Clone)]
struct SocketWriter {
    tx: tokio::sync::mpsc::UnboundedSender<(Message, usize)>,
    queued: Arc<AtomicUsize>,
}

impl SocketWriter {
    fn send(&self, message: Message, bytes: usize) -> bool {
        self.queued.fetch_add(bytes, Ordering::SeqCst);
        if self.tx.send((message, bytes)).is_err() {
            self.queued.fetch_sub(bytes, Ordering::SeqCst);
            return false;
        }
        true
    }

    fn send_text(&self, text: String) -> bool {
        let bytes = text.len();
        self.send(Message::Text(text.into()), bytes)
    }

    fn send_binary(&self, bytes: Vec<u8>) -> bool {
        let len = bytes.len();
        let mut queued = self.queued.load(Ordering::SeqCst);
        loop {
            let Some(next) = queued.checked_add(len) else {
                return false;
            };
            if next > SOCKET_BUFFER_LIMIT {
                return false;
            }
            match self
                .queued
                .compare_exchange(queued, next, Ordering::SeqCst, Ordering::SeqCst)
            {
                Ok(_) => break,
                Err(actual) => queued = actual,
            }
        }
        if self.tx.send((Message::Binary(bytes.into()), len)).is_err() {
            self.queued.fetch_sub(len, Ordering::SeqCst);
            return false;
        }
        true
    }

    fn close(&self, frame: CloseFrame) {
        let text = frame.reason.len() + 5;
        let _ = self.send(Message::Close(Some(frame)), text);
    }
}

#[derive(Clone)]
struct WebClient {
    socket: crate::browser::SocketId,
    writer: SocketWriter,
}

async fn answer_socket_request(
    ctx: Context,
    id: String,
    kind: String,
    payload: Value,
    headers: HeaderMap,
    client: WebClient,
) {
    let reply = match handle(&ctx, &kind, payload, &headers, &client).await {
        Ok(payload) => json!({"id": id, "ok": true, "payload": payload}),
        Err(error) => json!({"id": id, "ok": false, "error": error}),
    };
    let _ = client.writer.send_text(reply.to_string());
}

async fn socket_loop(socket: WebSocket, ctx: Context, headers: HeaderMap, push_changes: bool) {
    let (mut sender, mut receiver) = socket.split();
    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel::<(Message, usize)>();
    let queued = Arc::new(AtomicUsize::new(0));
    let writer_queued = queued.clone();
    let writer = tokio::spawn(async move {
        while let Some((message, bytes)) = rx.recv().await {
            let result = sender.send(message).await;
            writer_queued.fetch_sub(bytes, Ordering::SeqCst);
            if result.is_err() {
                break;
            }
        }
    });
    let client = WebClient {
        socket: NEXT_SOCKET_ID.fetch_add(1, Ordering::Relaxed),
        writer: SocketWriter { tx, queued },
    };
    ctx.browser.socket_open(client.socket);
    // Input and resize must reach the companion in socket receive order: key
    // down/up pairs break when independent tasks reorder them. One per-socket
    // worker serializes just these high-frequency control requests.
    let (ordered_tx, mut ordered_rx) =
        tokio::sync::mpsc::unbounded_channel::<(String, String, Value)>();
    let ordered = {
        let ctx = ctx.clone();
        let headers = headers.clone();
        let client = client.clone();
        tokio::spawn(async move {
            while let Some((id, kind, payload)) = ordered_rx.recv().await {
                answer_socket_request(
                    ctx.clone(),
                    id,
                    kind,
                    payload,
                    headers.clone(),
                    client.clone(),
                )
                .await;
            }
        })
    };
    let pusher = push_changes.then(|| {
        tokio::spawn(push_changes_loop(
            ctx.clone(),
            headers.clone(),
            client.writer.clone(),
        ))
    });
    while let Some(Ok(message)) = receiver.next().await {
        let text = match message {
            Message::Text(text) => Some(text),
            Message::Binary(_) => None,
            _ => continue,
        };
        if !matches!(authenticated(&ctx, &headers), Ok(Some(_))) {
            client.writer.close(CloseFrame {
                code: 4401,
                reason: "unauthorized".into(),
            });
            break;
        }
        let frame = text
            .and_then(|text| serde_json::from_str::<Value>(&text).ok())
            .and_then(|v| {
                let id = v.get("id")?.as_str()?.to_owned();
                let kind = v.get("type")?.as_str()?.to_owned();
                Some((id, kind, v.get("payload").cloned().unwrap_or(Value::Null)))
            });
        let Some((id, kind, payload)) = frame else {
            let reply = json!({"id": "", "ok": false, "error": "Invalid request"});
            let _ = client.writer.send_text(reply.to_string());
            continue;
        };
        if matches!(kind.as_str(), "browser.input" | "browser.resize") {
            if ordered_tx.send((id, kind, payload)).is_err() {
                break;
            }
            continue;
        }
        tokio::spawn(answer_socket_request(
            ctx.clone(),
            id,
            kind,
            payload,
            headers.clone(),
            client.clone(),
        ));
    }
    drop(ordered_tx);
    ordered.abort();
    let _ = ordered.await;
    ctx.browser.socket_closed(client.socket).await;
    drop(client);
    if let Some(pusher) = pusher {
        pusher.abort();
    }
    writer.abort();
}

/// Forwards bot data changes as `{"type":"changed","botId","topic"}` frames.
/// A burst (one row per write, a schedule plus its watch, a run's usage rows)
/// collapses into one frame per bot and topic after a short quiet window,
/// which also lets the triggering transaction commit before clients refetch.
async fn push_changes_loop(ctx: Context, headers: HeaderMap, writer: SocketWriter) {
    use tokio::sync::broadcast::error::{RecvError, TryRecvError};
    let mut changes = ctx.bots.changes();
    loop {
        let first = match changes.recv().await {
            Ok(change) => change,
            Err(RecvError::Lagged(_)) => continue,
            Err(RecvError::Closed) => return,
        };
        tokio::time::sleep(Duration::from_millis(250)).await;
        let mut batch = std::collections::BTreeSet::from([first]);
        loop {
            match changes.try_recv() {
                Ok(change) => {
                    batch.insert(change);
                }
                Err(TryRecvError::Lagged(_)) => continue,
                Err(_) => break,
            }
        }
        // Only a still-valid session hears about changes; the request path
        // closes the socket on its next frame.
        if !matches!(authenticated(&ctx, &headers), Ok(Some(_))) {
            continue;
        }
        for change in batch {
            let frame = json!({"type": "changed", "botId": change.bot_id, "topic": change.topic});
            if !writer.send_text(frame.to_string()) {
                return;
            }
        }
    }
}
const PUBLIC_FILE_CHUNK_BYTES: usize = 64 * 1024;

async fn public_file(
    method: Method,
    State(ctx): State<Context>,
    AxumPath(id): AxumPath<String>,
) -> Response {
    serve_public_file(&ctx, &id, method == Method::HEAD).await
}

async fn public_file_named(
    method: Method,
    State(ctx): State<Context>,
    AxumPath((id, _name)): AxumPath<(String, String)>,
) -> Response {
    serve_public_file(&ctx, &id, method == Method::HEAD).await
}

async fn serve_public_file(ctx: &WebContext, id: &str, head_only: bool) -> Response {
    let mut response = serve_public_file_inner(ctx, id, head_only).await;
    // Apply no-cache at the route boundary so 404s for temporarily missing or
    // repointed shares are never cached either.
    response
        .headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-cache"));
    response
}

async fn serve_public_file_inner(ctx: &WebContext, id: &str, head_only: bool) -> Response {
    let handles = ctx.bots.all_handles().await;
    let mut found = None;
    for bot in handles {
        match bot.store.public_file(id) {
            Ok(Some(record)) => {
                found = Some((bot, record));
                break;
            }
            Ok(None) => {}
            Err(_) => return StatusCode::INTERNAL_SERVER_ERROR.into_response(),
        }
    }
    let Some((bot, record)) = found else {
        return StatusCode::NOT_FOUND.into_response();
    };
    let mut record = record;
    let mut attempt = 0;
    let (file, len) = loop {
        // Reject links recorded under a different --workspace.
        if bot.workspace.canonical_path() != record.workspace {
            return StatusCode::NOT_FOUND.into_response();
        }
        let workspace = bot.workspace.clone();
        let rel_path = record.path.clone();
        let opened = tokio::task::spawn_blocking(
            move || -> Result<(std::fs::File, u64), (StatusCode, bool)> {
                let file = workspace.open_file_nofollow(&rel_path).map_err(|err| {
                    let missing = err.kind() == std::io::ErrorKind::NotFound;
                    (StatusCode::NOT_FOUND, missing)
                })?;
                let meta = file
                    .metadata()
                    .map_err(|_| (StatusCode::NOT_FOUND, false))?;
                let limit = harness::share::MAX_PUBLIC_FILE_BYTES;
                if meta.len() > limit {
                    return Err((StatusCode::PAYLOAD_TOO_LARGE, false));
                }
                Ok((file, meta.len()))
            },
        )
        .await;
        match opened {
            Ok(Ok(pair)) => break pair,
            Ok(Err((StatusCode::NOT_FOUND, true))) if attempt == 0 => {
                // An in-place share update writes a new snapshot and unlinks the
                // old one; re-read once so a racing reader follows the new path.
                attempt += 1;
                match bot.store.public_file(id) {
                    Ok(Some(updated)) if updated.path != record.path => {
                        record = updated;
                        continue;
                    }
                    Ok(_) => return StatusCode::NOT_FOUND.into_response(),
                    Err(_) => return StatusCode::INTERNAL_SERVER_ERROR.into_response(),
                }
            }
            Ok(Err((status, _))) => return status.into_response(),
            Err(_) => return StatusCode::INTERNAL_SERVER_ERROR.into_response(),
        }
    };
    let body = if head_only {
        Body::empty()
    } else {
        // Stream directly from the pinned file handle in 64 KiB chunks, capped
        // strictly at `len` (<= MAX_PUBLIC_FILE_BYTES) so concurrent growth
        // cannot buffer or exceed the cap.
        let reader = tokio::io::AsyncReadExt::take(tokio::fs::File::from_std(file), len);
        let stream = futures_util::stream::try_unfold(reader, |mut reader| async move {
            use tokio::io::AsyncReadExt;
            let mut buf = vec![0u8; PUBLIC_FILE_CHUNK_BYTES];
            let n = reader.read(&mut buf).await?;
            if n == 0 {
                Ok::<_, std::io::Error>(None)
            } else {
                buf.truncate(n);
                Ok(Some((buf, reader)))
            }
        });
        Body::from_stream(stream)
    };
    let content_type = HeaderValue::from_str(&record.content_type)
        .unwrap_or_else(|_| HeaderValue::from_static("application/octet-stream"));
    let mut response = Response::new(body);
    let headers = response.headers_mut();
    headers.insert(header::CONTENT_TYPE, content_type);
    // Set Content-Length only on HEAD; streaming GET omits it so a concurrent
    // file truncation does not abort the HTTP transfer.
    if head_only {
        if let Ok(len_header) = HeaderValue::from_str(&len.to_string()) {
            headers.insert(header::CONTENT_LENGTH, len_header);
        }
    }
    // Isolate generated HTML/SVG in an opaque null origin so scripts can render
    // freely without any access to same-origin cookies, /api, or /ws.
    headers.insert(
        header::CONTENT_SECURITY_POLICY,
        HeaderValue::from_static("sandbox allow-scripts"),
    );
    headers.insert(
        header::X_CONTENT_TYPE_OPTIONS,
        HeaderValue::from_static("nosniff"),
    );
    headers.insert(
        header::REFERRER_POLICY,
        HeaderValue::from_static("no-referrer"),
    );
    response
}

const MAX_WEBHOOK_BODY_BYTES: usize = 64 * 1024;

/// Web chat messages per page.
const CHAT_PAGE: u32 = 50;

/// A page of the bot's web chat (the newest, or those before `before`) plus
/// whether a task is working and until when the bot shows as typing.
fn chat_reply(bot: &crate::run::BotHandle, before: Option<i64>) -> crate::Result<Value> {
    use storage::WebChatStore;
    let messages = bot.store.web_messages(before, CHAT_PAGE)?;
    let (working, typing_until) = bot.webchat.status();
    Ok(json!({
        "hasMore": messages.len() == CHAT_PAGE as usize,
        "messages": messages.into_iter().map(|m| json!({
            "id": m.id,
            "bot": m.bot,
            "text": m.text,
            "createdAt": m.created_at,
        })).collect::<Vec<_>>(),
        "working": working,
        "typingUntil": typing_until,
    }))
}

const SECRET_NAME_RULE: &str =
    "Secret name must be 1-64 of letters, digits, '_', '.' or '-', not starting with '.'";

/// The bot's secrets without their values, which never leave the store here.
fn secrets_reply(ctx: &WebContext, store: &SqliteStorage) -> crate::Result<Value> {
    let public_url = ctx
        .public_url
        .as_ref()
        .map(|u| u.as_str().trim_end_matches('/').to_owned());
    Ok(json!({
        "publicUrl": public_url,
        "secrets": store.secrets()?.into_iter().map(|secret| json!({
            "name": secret.name,
            "createdAt": secret.created_at,
            "updatedAt": secret.updated_at,
        })).collect::<Vec<_>>(),
    }))
}

fn webhooks_reply(ctx: &WebContext, store: &SqliteStorage) -> crate::Result<Value> {
    let webhooks = store.webhooks()?;
    let public_url = ctx
        .public_url
        .as_ref()
        .map(|u| u.as_str().trim_end_matches('/').to_owned());
    Ok(json!({
        "publicUrl": public_url,
        "webhooks": webhooks.into_iter().map(|hook| json!({
            "id": hook.id,
            "name": hook.name,
            "token": hook.token,
            "enabled": hook.enabled,
            "createdAt": hook.created_at,
            "lastTriggeredAt": hook.last_triggered_at,
        })).collect::<Vec<_>>(),
    }))
}

async fn inbound_webhook(
    State(ctx): State<Context>,
    AxumPath(token): AxumPath<String>,
    body: Body,
) -> Response {
    let token_hash = Sha256::digest(token.as_bytes());
    let handles = ctx.bots.all_handles().await;
    let mut owner = None;
    for bot in handles {
        match bot.store.webhook_by_token_hash(&token_hash) {
            Ok(Some(hook)) if hook.enabled => {
                owner = Some(bot);
                break;
            }
            Ok(_) => {}
            Err(_) => return StatusCode::INTERNAL_SERVER_ERROR.into_response(),
        }
    }
    let Some(bot) = owner else {
        return StatusCode::NOT_FOUND.into_response();
    };
    let bytes = match axum::body::to_bytes(body, MAX_WEBHOOK_BODY_BYTES).await {
        Ok(bytes) => bytes,
        Err(_) => return StatusCode::PAYLOAD_TOO_LARGE.into_response(),
    };
    let text = String::from_utf8_lossy(&bytes).trim().to_owned();
    let payload = if text.is_empty() {
        "(empty payload)".to_owned()
    } else {
        text
    };
    let prepared = match bot.live_chat.prepare().await {
        Ok(prepared) => prepared,
        Err(error) => {
            return (
                StatusCode::SERVICE_UNAVAILABLE,
                Json(json!({ "ok": false, "error": error.to_string() })),
            )
                .into_response();
        }
    };
    match bot
        .store
        .enqueue_webhook_event(&token_hash, now(), &payload)
    {
        Ok(Some(_)) => {}
        Ok(None) => return StatusCode::NOT_FOUND.into_response(),
        Err(_) => return StatusCode::INTERNAL_SERVER_ERROR.into_response(),
    }
    prepared.wake();
    (StatusCode::ACCEPTED, Json(json!({ "ok": true }))).into_response()
}

async fn inbound_callback(
    State(ctx): State<Context>,
    AxumPath(token): AxumPath<String>,
    body: Body,
) -> Response {
    let token_hash = Sha256::digest(token.as_bytes());
    let handles = ctx.bots.all_handles().await;
    let mut owner = None;
    let ts = now();
    for bot in handles {
        match bot.store.has_active_callback(&token_hash, ts) {
            Ok(true) => {
                owner = Some(bot);
                break;
            }
            Ok(false) => {}
            Err(_) => return StatusCode::INTERNAL_SERVER_ERROR.into_response(),
        }
    }
    let Some(bot) = owner else {
        return StatusCode::NOT_FOUND.into_response();
    };
    let bytes = match axum::body::to_bytes(body, MAX_WEBHOOK_BODY_BYTES).await {
        Ok(bytes) => bytes,
        Err(_) => return StatusCode::PAYLOAD_TOO_LARGE.into_response(),
    };
    let text = String::from_utf8_lossy(&bytes).trim().to_owned();
    let payload = if text.is_empty() {
        "(empty payload)".to_owned()
    } else {
        text
    };
    // Validate live chat readiness BEFORE consuming a one-shot callback so a
    // transient 503 or shutdown never burns the caller's token. Once consumed,
    // the event is durably committed to `pending_events` in the same SQLite
    // transaction before returning 202 Accepted, surviving crashes or restarts.
    let prepared = match bot.live_chat.prepare().await {
        Ok(prepared) => prepared,
        Err(error) => {
            return (
                StatusCode::SERVICE_UNAVAILABLE,
                Json(json!({ "ok": false, "error": error.to_string() })),
            )
                .into_response();
        }
    };
    let cb = match bot.store.consume_callback(&token_hash, now(), &payload) {
        Ok(Some(cb)) => cb,
        Ok(None) => return StatusCode::NOT_FOUND.into_response(),
        Err(_) => return StatusCode::INTERNAL_SERVER_ERROR.into_response(),
    };
    prepared.wake();
    (
        StatusCode::ACCEPTED,
        Json(json!({ "ok": true, "remainingUses": cb.remaining_uses })),
    )
        .into_response()
}

/// A submitted secret's size cap; far above any token or key.
const MAX_SECRET_BYTES: usize = 64 * 1024;

/// The bot whose open secret request matches `token_hash`.
async fn secret_owner(
    ctx: &WebContext,
    token_hash: &[u8],
) -> Result<Option<(crate::run::BotHandle, storage::SecretRequest)>, StatusCode> {
    let ts = now();
    for bot in ctx.bots.all_handles().await {
        match bot.store.secret_request(token_hash, ts) {
            Ok(Some(request)) => return Ok(Some((bot, request))),
            Ok(None) => {}
            Err(_) => return Err(StatusCode::INTERNAL_SERVER_ERROR),
        }
    }
    Ok(None)
}

/// A minimal standalone page for the secret form. The token is in the URL, so
/// nothing is cached, no referrer leaves, no script runs, and the form posts
/// only back to this origin.
fn secret_page(status: StatusCode, title: &str, body: &str) -> Response {
    let html = format!(
        "<!doctype html><html><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width, initial-scale=1\"><title>{title}</title><style>body{{font-family:system-ui,sans-serif;max-width:28rem;margin:4rem auto;padding:0 1rem;color:#111}}h1{{font-size:1.1rem}}input{{width:100%;box-sizing:border-box;padding:.6rem .9rem;border:1px solid #ccc;border-radius:999px;font:inherit}}textarea{{width:100%;box-sizing:border-box;padding:.75rem 1rem;border:1px solid #ccc;border-radius:1rem;font:.9rem ui-monospace,monospace;resize:vertical}}button{{margin-top:.75rem;padding:.55rem 1.2rem;border:0;border-radius:999px;background:#111;color:#fff;font:inherit;cursor:pointer}}p{{color:#555}}</style></head><body><h1>{title}</h1>{body}</body></html>",
        title = storage::escape(title),
    );
    let mut response = (status, html).into_response();
    let headers = response.headers_mut();
    headers.insert(
        header::CONTENT_TYPE,
        HeaderValue::from_static("text/html; charset=utf-8"),
    );
    headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    headers.insert(
        header::REFERRER_POLICY,
        HeaderValue::from_static("no-referrer"),
    );
    headers.insert(
        header::CONTENT_SECURITY_POLICY,
        HeaderValue::from_static(
            "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
        ),
    );
    response
}

fn secret_gone() -> Response {
    secret_page(
        StatusCode::NOT_FOUND,
        "Link expired",
        "<p>This link has expired or was already used.</p>",
    )
}

fn secret_form_page(
    status: StatusCode,
    request: &storage::SecretRequest,
    error: Option<&str>,
) -> Response {
    let title = request.label.as_deref().unwrap_or(&request.name);
    let error = error
        .map(|error| format!("<p>{}</p>", storage::escape(error)))
        .unwrap_or_default();
    secret_page(
        status,
        title,
        &format!(
            "{error}<form method=\"post\"><input type=\"password\" name=\"value\" aria-label=\"{}\" autocomplete=\"off\" autofocus required><button type=\"submit\">Save</button></form>",
            storage::attribute(&request.name)
        ),
    )
}

/// `GET /secret/{token}`: the form for an open secret request.
async fn secret_form(State(ctx): State<Context>, AxumPath(token): AxumPath<String>) -> Response {
    let token_hash = Sha256::digest(token.as_bytes());
    match secret_owner(&ctx, &token_hash).await {
        Ok(Some((_, request))) => secret_form_page(StatusCode::OK, &request, None),
        Ok(None) => secret_gone(),
        Err(status) => status.into_response(),
    }
}

/// `POST /secret/{token}`: stores the submitted value, consumes the request
/// and wakes the bot with a `secret` event that never carries the value.
async fn secret_submit(
    State(ctx): State<Context>,
    AxumPath(token): AxumPath<String>,
    body: Body,
) -> Response {
    let token_hash = Sha256::digest(token.as_bytes());
    let (bot, request) = match secret_owner(&ctx, &token_hash).await {
        Ok(Some(found)) => found,
        Ok(None) => return secret_gone(),
        Err(status) => return status.into_response(),
    };
    let bytes = match axum::body::to_bytes(body, MAX_SECRET_BYTES).await {
        Ok(bytes) => bytes,
        Err(_) => return StatusCode::PAYLOAD_TOO_LARGE.into_response(),
    };
    let value = url::form_urlencoded::parse(&bytes)
        .find(|(key, _)| key == "value")
        .map(|(_, value)| value.into_owned())
        .unwrap_or_default();
    if value.trim().is_empty() {
        return secret_form_page(StatusCode::BAD_REQUEST, &request, Some("Enter a value."));
    }
    // As with callbacks, check the bot can take the event before consuming
    // the one-time request, so a stopped bot never burns the link.
    let prepared = match bot.live_chat.prepare().await {
        Ok(prepared) => prepared,
        Err(_) => {
            return secret_form_page(
                StatusCode::SERVICE_UNAVAILABLE,
                &request,
                Some("The bot isn't running right now. Try again shortly."),
            )
        }
    };
    match bot.store.fulfill_secret_request(&token_hash, &value, now()) {
        Ok(Some(_)) => {}
        Ok(None) => return secret_gone(),
        Err(_) => return StatusCode::INTERNAL_SERVER_ERROR.into_response(),
    }
    prepared.wake();
    secret_page(StatusCode::OK, "Saved", "<p>You can close this page.</p>")
}

/// The bot whose open secret share matches `token_hash`.
async fn share_owner(
    ctx: &WebContext,
    token_hash: &[u8],
) -> Result<Option<(crate::run::BotHandle, storage::SecretShare)>, StatusCode> {
    let ts = now();
    for bot in ctx.bots.all_handles().await {
        match bot.store.secret_share(token_hash, ts) {
            Ok(Some(share)) => return Ok(Some((bot, share))),
            Ok(None) => {}
            Err(_) => return Err(StatusCode::INTERNAL_SERVER_ERROR),
        }
    }
    Ok(None)
}

/// `GET /reveal/{token}`: a button that reveals a shared secret. Opening the
/// link shows nothing, so link previews can't use it up.
async fn reveal_form(State(ctx): State<Context>, AxumPath(token): AxumPath<String>) -> Response {
    let token_hash = Sha256::digest(token.as_bytes());
    match share_owner(&ctx, &token_hash).await {
        Ok(Some((_, share))) => secret_page(
            StatusCode::OK,
            share.label.as_deref().unwrap_or(&share.name),
            "<form method=\"post\"><button type=\"submit\">Reveal</button></form>",
        ),
        Ok(None) => secret_gone(),
        Err(status) => status.into_response(),
    }
}

/// `POST /reveal/{token}`: shows the value once, deletes the share and tells
/// the bot with a `secret-share` event that never carries the value.
async fn reveal_submit(State(ctx): State<Context>, AxumPath(token): AxumPath<String>) -> Response {
    let token_hash = Sha256::digest(token.as_bytes());
    let (bot, share) = match share_owner(&ctx, &token_hash).await {
        Ok(Some(found)) => found,
        Ok(None) => return secret_gone(),
        Err(status) => return status.into_response(),
    };
    // A stopped bot still reveals; the queued event reaches it on start.
    let prepared = bot.live_chat.prepare().await.ok();
    let value = match bot.store.reveal_secret_share(&token_hash, now()) {
        Ok(Some((_, value))) => value,
        Ok(None) => return secret_gone(),
        Err(_) => return StatusCode::INTERNAL_SERVER_ERROR.into_response(),
    };
    if let Some(prepared) = prepared {
        prepared.wake();
    }
    let rows = value.lines().count().clamp(1, 20);
    secret_page(
        StatusCode::OK,
        share.label.as_deref().unwrap_or(&share.name),
        &format!(
            "<textarea readonly rows=\"{rows}\" aria-label=\"{}\" autofocus>\n{}</textarea>",
            storage::attribute(&share.name),
            storage::escape(&value),
        ),
    )
}

async fn assets(uri: Uri) -> Response {
    let path = uri.path().trim_start_matches('/');
    if path == "api"
        || path.starts_with("api/")
        || path == "p"
        || path.starts_with("p/")
        || path == "hooks"
        || path.starts_with("hooks/")
    {
        return StatusCode::NOT_FOUND.into_response();
    }
    let (path, file) = match Assets::get(path) {
        Some(file) => (path, file),
        None => match Assets::get("index.html") {
            Some(file) => ("index.html", file),
            None => return StatusCode::NOT_FOUND.into_response(),
        },
    };
    let mut response = (
        [(
            header::CONTENT_TYPE,
            mime_guess::from_path(path)
                .first_or_octet_stream()
                .to_string(),
        )],
        file.data.into_owned(),
    )
        .into_response();
    if path.starts_with("assets/") {
        response.headers_mut().insert(
            header::CACHE_CONTROL,
            HeaderValue::from_static("public, max-age=31536000, immutable"),
        );
    }
    response
}

#[cfg(test)]
mod public_file_tests {
    use super::*;
    use storage::PublicFile;

    fn ctx_nodes(store: Arc<SqliteStorage>) -> Arc<crate::nodes::NodeRegistry> {
        crate::nodes::NodeRegistry::new(store)
    }

    #[tokio::test]
    async fn serves_shared_files_with_sandbox_csp_and_blocks_escapes() {
        let dir =
            std::env::temp_dir().join(format!("blob-1-web-share-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let workspace = dir.join("workspace");
        std::fs::create_dir_all(&workspace).unwrap();
        let store = Arc::new(SqliteStorage::open(dir.join("agent.db"), None).unwrap());
        store
            .set_public_url(Some("https://blob-1.example.com"))
            .unwrap();

        let pinned = harness::PinnedWorkspace::open(&workspace).unwrap();
        let tools = harness::ShareTools::new(store.clone(), store.clone(), pinned.clone());
        let md_url = tools
            .execute(r##"{"content":"# Hello\nworld","filename":"report"}"##)
            .unwrap();
        assert!(md_url.ends_with("/report.md"));
        let md_id = md_url
            .strip_prefix("https://blob-1.example.com/p/")
            .unwrap()
            .split('/')
            .next()
            .unwrap()
            .to_owned();

        std::fs::write(workspace.join("page.html"), "<script>1+1</script>").unwrap();
        let html_url = tools.execute(r#"{"path":"page.html"}"#).unwrap();
        let html_id = html_url
            .strip_prefix("https://blob-1.example.com/p/")
            .unwrap()
            .split('/')
            .next()
            .unwrap()
            .to_owned();

        // Store an entry pointing outside the workspace to verify serve-time containment.
        let outside = dir.join("secret.txt");
        std::fs::write(&outside, "secret").unwrap();
        store
            .create_public_file(&PublicFile {
                id: "escape".into(),
                workspace: pinned.canonical_path().to_owned(),
                path: "../secret.txt".into(),
                content_type: "text/plain; charset=utf-8".into(),
                created_at: 0,
                owned_snapshot: false,
            })
            .unwrap();

        // Store an entry recorded under a different workspace to verify workspace binding.
        let other_ws = dir.join("other-ws");
        std::fs::create_dir_all(&other_ws).unwrap();
        std::fs::write(other_ws.join("page.html"), "other").unwrap();
        let other_pinned = harness::PinnedWorkspace::open(&other_ws).unwrap();
        store
            .create_public_file(&PublicFile {
                id: "other-ws-link".into(),
                workspace: other_pinned.canonical_path().to_owned(),
                path: "page.html".into(),
                content_type: "text/html; charset=utf-8".into(),
                created_at: 0,
                owned_snapshot: false,
            })
            .unwrap();

        let mcp = mcp::Mcp::new(store.clone());
        let bots = crate::run::BotRegistry::new(
            store.clone(),
            dir.clone(),
            None,
            workspace.clone(),
            pinned,
            None,
            mcp.clone(),
            crate::nodes::NodeRegistry::new(store.clone()),
            crate::browser::Browser::start(&dir, store.clone()),
        );
        bots.register_default_for_test().await.unwrap();
        let ctx = WebContext {
            store: store.clone(),
            data_dir: dir.clone(),
            app_key: None,
            backup: Arc::new(BackupRunner::default()),
            bots,
            nodes: ctx_nodes(store.clone()),
            settings_lock: tokio::sync::Mutex::new(()),
            avatar_lock: tokio::sync::Mutex::new(()),
            mcp,
            public_url: Some(public_url("https://blob-1.example.com").unwrap()),
            browser: crate::browser::Browser::start(&dir, store.clone()),
        };

        let md_resp = serve_public_file(&ctx, &md_id, false).await;
        assert_eq!(md_resp.status(), StatusCode::OK);
        assert_eq!(
            md_resp.headers().get(header::CONTENT_TYPE).unwrap(),
            "text/plain; charset=utf-8"
        );
        assert_eq!(
            md_resp
                .headers()
                .get(header::CONTENT_SECURITY_POLICY)
                .unwrap(),
            "sandbox allow-scripts"
        );
        assert_eq!(
            md_resp
                .headers()
                .get(header::X_CONTENT_TYPE_OPTIONS)
                .unwrap(),
            "nosniff"
        );
        assert_eq!(
            md_resp.headers().get(header::CACHE_CONTROL).unwrap(),
            "no-cache"
        );
        assert!(md_resp.headers().get(header::CONTENT_LENGTH).is_none());
        let md_body = axum::body::to_bytes(md_resp.into_body(), 1024)
            .await
            .unwrap();
        assert_eq!(md_body.as_ref(), b"# Hello\nworld");

        let head_resp = serve_public_file(&ctx, &md_id, true).await;
        assert_eq!(head_resp.status(), StatusCode::OK);
        assert_eq!(
            head_resp.headers().get(header::CONTENT_LENGTH).unwrap(),
            "13"
        );
        let head_body = axum::body::to_bytes(head_resp.into_body(), 1024)
            .await
            .unwrap();
        assert!(head_body.is_empty());

        let html_resp = serve_public_file(&ctx, &html_id, false).await;
        assert_eq!(html_resp.status(), StatusCode::OK);
        assert_eq!(
            html_resp.headers().get(header::CONTENT_TYPE).unwrap(),
            "text/html; charset=utf-8"
        );
        let csp = html_resp
            .headers()
            .get(header::CONTENT_SECURITY_POLICY)
            .unwrap()
            .to_str()
            .unwrap();
        assert!(csp.contains("sandbox"));
        assert!(!csp.contains("allow-same-origin"));

        assert_eq!(
            serve_public_file(&ctx, "missing", false).await.status(),
            StatusCode::NOT_FOUND
        );
        assert_eq!(
            serve_public_file(&ctx, "escape", false).await.status(),
            StatusCode::NOT_FOUND
        );
        assert_eq!(
            serve_public_file(&ctx, "other-ws-link", false)
                .await
                .status(),
            StatusCode::NOT_FOUND
        );

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn inbound_webhook_validates_token_enabled_and_body_limit() {
        let dir = std::env::temp_dir().join(format!("blob-1-web-hook-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let workspace = dir.join("workspace");
        std::fs::create_dir_all(&workspace).unwrap();
        let key = storage_sqlite::AppKey::new("test-key".into());
        let store = Arc::new(SqliteStorage::open(dir.join("agent.db"), Some(key.clone())).unwrap());
        let pinned = harness::PinnedWorkspace::open(&workspace).unwrap();

        let token = "secret-hook-token";
        let hash = Sha256::digest(token.as_bytes());
        store
            .create_webhook("h1", "ci", token, &hash, now())
            .unwrap();

        let mcp = mcp::Mcp::new(store.clone());
        let bots = crate::run::BotRegistry::new(
            store.clone(),
            dir.clone(),
            Some(key.clone()),
            workspace.clone(),
            pinned,
            None,
            mcp.clone(),
            ctx_nodes(store.clone()),
            crate::browser::Browser::start(&dir, store.clone()),
        );
        bots.register_default_for_test().await.unwrap();
        let ctx = Arc::new(WebContext {
            store: store.clone(),
            data_dir: dir.clone(),
            app_key: Some(key),
            backup: Arc::new(BackupRunner::default()),
            bots,
            nodes: ctx_nodes(store.clone()),
            settings_lock: tokio::sync::Mutex::new(()),
            avatar_lock: tokio::sync::Mutex::new(()),
            mcp,
            public_url: Some(public_url("https://blob-1.example.com").unwrap()),
            browser: crate::browser::Browser::start(&dir, store.clone()),
        });

        // Unknown token -> 404.
        let r = inbound_webhook(
            State(ctx.clone()),
            AxumPath("wrong".into()),
            Body::from("hi"),
        )
        .await;
        assert_eq!(r.status(), StatusCode::NOT_FOUND);

        // Oversized payload (> 64 KiB) -> 413.
        let big = vec![b'a'; MAX_WEBHOOK_BODY_BYTES + 1];
        let r = inbound_webhook(State(ctx.clone()), AxumPath(token.into()), Body::from(big)).await;
        assert_eq!(r.status(), StatusCode::PAYLOAD_TOO_LARGE);

        // Valid token when chat harness is not attached yet -> 503 and does not update last_triggered_at.
        let r = inbound_webhook(
            State(ctx.clone()),
            AxumPath(token.into()),
            Body::from(r#"{"event":"push"}"#),
        )
        .await;
        assert_eq!(r.status(), StatusCode::SERVICE_UNAVAILABLE);
        assert_eq!(
            store
                .webhook_by_token_hash(&hash)
                .unwrap()
                .unwrap()
                .last_triggered_at,
            None
        );

        // Disabled webhook -> 404.
        store.set_webhook_enabled("h1", false).unwrap();
        let r = inbound_webhook(State(ctx.clone()), AxumPath(token.into()), Body::from("hi")).await;
        assert_eq!(r.status(), StatusCode::NOT_FOUND);

        // Temporary callback: unknown -> 404, oversized -> 413, 503 does not burn token, expired -> 404.
        let cb_token = "cb-secret-token";
        let cb_hash = Sha256::digest(cb_token.as_bytes());
        let ts = now();
        store
            .create_callback("cb1", "async-job", &cb_hash, Some("m17"), Some(1), ts + 600, ts)
            .unwrap();
        assert_eq!(
            inbound_callback(
                State(ctx.clone()),
                AxumPath("wrong".into()),
                Body::from("hi")
            )
            .await
            .status(),
            StatusCode::NOT_FOUND
        );
        let big = vec![b'a'; MAX_WEBHOOK_BODY_BYTES + 1];
        assert_eq!(
            inbound_callback(
                State(ctx.clone()),
                AxumPath(cb_token.into()),
                Body::from(big)
            )
            .await
            .status(),
            StatusCode::PAYLOAD_TOO_LARGE
        );
        // LiveChat not attached -> 503 AND callback remains unconsumed.
        assert_eq!(
            inbound_callback(
                State(ctx.clone()),
                AxumPath(cb_token.into()),
                Body::from("done")
            )
            .await
            .status(),
            StatusCode::SERVICE_UNAVAILABLE
        );
        assert!(store.has_active_callback(&cb_hash, now()).unwrap());

        // Expired callback -> 404.
        let exp_token = "cb-expired-token";
        let exp_hash = Sha256::digest(exp_token.as_bytes());
        store
            .create_callback("cb2", "old-job", &exp_hash, None, Some(1), ts - 1, ts - 60)
            .unwrap();
        assert_eq!(
            inbound_callback(
                State(ctx.clone()),
                AxumPath(exp_token.into()),
                Body::from("late")
            )
            .await
            .status(),
            StatusCode::NOT_FOUND
        );

        let _ = std::fs::remove_dir_all(&dir);
    }
}
