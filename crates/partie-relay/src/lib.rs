//! HTTP and WebSocket front of Partie.
//!
//! Serves the bundled web client, exchanges the shared entry code for a
//! session token, and runs the generic relay: clients join rooms and send
//! opaque events that are fanned out to the other members (and optionally
//! persisted to the room history through `partie-storage`). The relay has no
//! game logic; games live entirely in the client.
//!
//! Routes:
//!
//! * `GET /up`: health check, always `200 OK`, no auth.
//! * `POST /api/login` with `{"code": "..."}`: returns `{"token": "..."}`.
//! * `GET /api/session` with `Authorization: Bearer <token>`: `204` or `401`.
//! * `POST /api/admin` with `Authorization: Bearer <token>` and `{"code": "..."}`
//!   (the admin code): returns `{"token": "..."}`, an admin token for the
//!   `admin` WebSocket message. `404` when no admin code is configured.
//! * `GET /api/join-qr?base=<origin>` with `Authorization: Bearer <token>` and
//!   `X-Admin-Token: <admin token>`: an SVG QR code of
//!   `<origin>/#join=<token>`, which signs a phone in without typing the code.
//! * `GET /ws?token=<token>`: the relay WebSocket (see `partie-protocol`).
//! * Anything else: static files of the client bundle, falling back to `index.html`.

mod auth;
mod conn;
mod hub;

use std::path::PathBuf;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use axum::Router;
use axum::extract::ws::{WebSocketUpgrade, rejection::WebSocketUpgradeRejection};
use axum::extract::{Query, Request, State};
use axum::http::{HeaderMap, HeaderValue, StatusCode, header};
use axum::middleware::{self, Next};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use partie_storage::Storage;
use serde::Deserialize;
use tokio::sync::watch;
use tower_http::compression::CompressionLayer;
use tower_http::services::{ServeDir, ServeFile};
use tracing::info;

use crate::auth::Auth;
use crate::hub::Hub;

/// Relay settings.
#[derive(Clone, Debug)]
pub struct Config {
    /// Shared code players type to get in.
    pub entry_code: String,
    /// Separate code that unlocks admin mode (deleting any room). `None`
    /// disables admin mode.
    pub admin_code: Option<String>,
    /// Directory holding the built client (`index.html` and `assets/`).
    pub static_dir: PathBuf,
    /// Most persisted events replayed to a joining client.
    pub history_limit: u32,
}

/// The running relay: build its [`Router`] and close it on shutdown.
///
/// # Examples
///
/// ```no_run
/// # async fn demo(storage: partie_storage::Storage) -> std::io::Result<()> {
/// use partie_relay::{Config, Relay};
/// let relay = Relay::new(&Config {
///     entry_code: "letmein".into(),
///     admin_code: None,
///     static_dir: "client/dist".into(),
///     history_limit: 5000,
/// }, storage);
/// let listener = tokio::net::TcpListener::bind("0.0.0.0:8080").await?;
/// axum::serve(listener, relay.router()).await
/// # }
/// ```
#[derive(Clone)]
pub struct Relay {
    state: AppState,
    static_dir: PathBuf,
    shutdown: Arc<watch::Sender<bool>>,
}

#[derive(Clone)]
struct AppState {
    hub: Arc<Hub>,
    auth: Arc<Auth>,
    shutdown: watch::Receiver<bool>,
}

impl Relay {
    /// Create a relay backed by `storage`.
    #[must_use]
    pub fn new(config: &Config, storage: Storage) -> Self {
        let (tx, rx) = watch::channel(false);
        Self {
            state: AppState {
                hub: Arc::new(Hub::new(storage, config.history_limit)),
                auth: Arc::new(Auth::new(&config.entry_code, config.admin_code.as_deref())),
                shutdown: rx,
            },
            static_dir: config.static_dir.clone(),
            shutdown: Arc::new(tx),
        }
    }

    /// All routes, ready for [`axum::serve`].
    pub fn router(&self) -> Router {
        let index = self.static_dir.join("index.html");
        let files = ServeDir::new(&self.static_dir).fallback(ServeFile::new(index));
        Router::new()
            .route("/up", get(|| async { "ok" }))
            .route("/api/login", post(login))
            .route("/api/session", get(session))
            .route("/api/admin", post(admin_login))
            .route("/api/join-qr", get(join_qr))
            .route("/ws", get(ws))
            .fallback_service(files)
            .layer(middleware::from_fn(cache_headers))
            .layer(CompressionLayer::new())
            .with_state(self.state.clone())
    }

    /// Close every WebSocket (clients reconnect) so a graceful shutdown can finish.
    pub fn close_all(&self) {
        info!("closing all connections");
        let _ = self.shutdown.send(true);
    }
}

/// Serve `relay` on `listener` until `shutdown` resolves, then drain connections.
///
/// `shutdown` should call [`Relay::close_all`] so open sockets end.
///
/// # Errors
///
/// Returns the I/O error that stopped the server.
pub async fn serve(
    listener: tokio::net::TcpListener,
    relay: &Relay,
    shutdown: impl Future<Output = ()> + Send + 'static,
) -> std::io::Result<()> {
    axum::serve(listener, relay.router())
        .with_graceful_shutdown(shutdown)
        .await
}

/// Lock a mutex, ignoring poisoning: every critical section leaves its data consistent.
pub(crate) fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(PoisonError::into_inner)
}

#[derive(Deserialize)]
struct LoginBody {
    code: String,
}

fn client_key(headers: &HeaderMap) -> String {
    // Behind the reverse proxy every socket address is the proxy's, so use the forwarded client.
    headers
        .get("x-forwarded-for")
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.split(',').next())
        .map_or_else(|| "direct".to_owned(), |v| v.trim().to_owned())
}

async fn login(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: axum::Json<LoginBody>,
) -> Response {
    let client = client_key(&headers);
    if !state.auth.allowed(&client) {
        return (
            StatusCode::TOO_MANY_REQUESTS,
            "too many attempts, try again later",
        )
            .into_response();
    }
    if !state.auth.check_code(&body.code) {
        state.auth.record_failure(&client);
        return (StatusCode::UNAUTHORIZED, "wrong entry code").into_response();
    }
    axum::Json(serde_json::json!({ "token": state.auth.token() })).into_response()
}

fn bearer(headers: &HeaderMap) -> &str {
    headers
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.strip_prefix("Bearer "))
        .unwrap_or_default()
}

async fn session(State(state): State<AppState>, headers: HeaderMap) -> StatusCode {
    if state.auth.check_token(bearer(&headers)) {
        StatusCode::NO_CONTENT
    } else {
        StatusCode::UNAUTHORIZED
    }
}

/// Exchange the admin code for an admin token. Needs a valid session and
/// shares the entry code's guessing limit.
async fn admin_login(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: axum::Json<LoginBody>,
) -> Response {
    if !state.auth.check_token(bearer(&headers)) {
        return (StatusCode::UNAUTHORIZED, "enter the entry code first").into_response();
    }
    if !state.auth.admin_enabled() {
        return (StatusCode::NOT_FOUND, "admin mode is not enabled").into_response();
    }
    let client = client_key(&headers);
    if !state.auth.allowed(&client) {
        return (
            StatusCode::TOO_MANY_REQUESTS,
            "too many attempts, try again later",
        )
            .into_response();
    }
    let Some(token) = state.auth.admin_login(&body.code) else {
        state.auth.record_failure(&client);
        return (StatusCode::FORBIDDEN, "wrong admin code").into_response();
    };
    axum::Json(serde_json::json!({ "token": token })).into_response()
}

#[derive(Deserialize)]
struct JoinQrQuery {
    /// The site's origin as the admin's browser sees it, e.g. `https://partie.example`.
    base: String,
}

/// A QR code that signs a browser in with the current session token. Only
/// admins get one. The token is the session's, not the entry code, so the code
/// itself is never shown, and changing the code makes old codes stop working.
async fn join_qr(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(q): Query<JoinQrQuery>,
) -> Response {
    let admin = headers
        .get("x-admin-token")
        .and_then(|v| v.to_str().ok())
        .unwrap_or_default();
    if !state.auth.check_token(bearer(&headers)) || !state.auth.check_admin_token(admin) {
        return (StatusCode::UNAUTHORIZED, "admin mode is required").into_response();
    }
    let base = q.base.trim_end_matches('/');
    let plain_origin = base
        .strip_prefix("https://")
        .or_else(|| base.strip_prefix("http://"))
        .is_some_and(|host| {
            !host.is_empty()
                && !host.contains(|c: char| c == '/' || c == '#' || c == '?' || c.is_whitespace())
        });
    if !plain_origin || base.len() > 256 {
        return (
            StatusCode::BAD_REQUEST,
            "base must be the site's http(s) origin",
        )
            .into_response();
    }
    let link = format!("{base}/#join={}", state.auth.token());
    let Ok(code) = qrcode::QrCode::new(link.as_bytes()) else {
        return (
            StatusCode::INTERNAL_SERVER_ERROR,
            "could not build the code",
        )
            .into_response();
    };
    let svg = code
        .render::<qrcode::render::svg::Color>()
        .min_dimensions(240, 240)
        .quiet_zone(true)
        .build();
    (
        [
            (header::CONTENT_TYPE, "image/svg+xml"),
            (header::CACHE_CONTROL, "no-store"),
        ],
        svg,
    )
        .into_response()
}

#[derive(Deserialize)]
struct WsQuery {
    #[serde(default)]
    token: String,
}

async fn ws(
    State(state): State<AppState>,
    Query(q): Query<WsQuery>,
    upgrade: Result<WebSocketUpgrade, WebSocketUpgradeRejection>,
) -> Response {
    if !state.auth.check_token(&q.token) {
        return StatusCode::UNAUTHORIZED.into_response();
    }
    let upgrade = match upgrade {
        Ok(upgrade) => upgrade,
        Err(rejection) => return rejection.into_response(),
    };
    upgrade
        .max_message_size(partie_protocol::MAX_FRAME_BYTES)
        .on_upgrade(move |socket| conn::run(socket, state.hub, state.auth, state.shutdown))
}

/// Bundled assets carry a content hash in their name and are cached forever;
/// everything else (notably `index.html`) is revalidated on every load.
async fn cache_headers(req: Request, next: Next) -> Response {
    let immutable = req.uri().path().starts_with("/assets/");
    let mut res = next.run(req).await;
    let value = if immutable && res.status().is_success() {
        "public, max-age=31536000, immutable"
    } else {
        "no-cache"
    };
    res.headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static(value));
    res
}
