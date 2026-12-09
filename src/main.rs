//! `partie`: the game relay server binary. Reads configuration from the
//! environment, opens the event history and serves until SIGTERM / Ctrl-C.
//!
//! Environment:
//!
//! * `ENTRY_CODE` (required): the code players enter to get in.
//! * `ADMIN_CODE` (optional): a separate code that unlocks deleting any room.
//! * `PORT` (default `80`), `BIND` (default `0.0.0.0`).
//! * `STORAGE_DIR` (default `/storage`): holds `partie.sqlite`.
//! * `STATIC_DIR` (default `client/dist`): the built web client.
//! * `HISTORY_LIMIT` (default `5000`): events replayed to a joining client.
//! * `KEEP_EVENTS` (default `100000`): events kept per room (`0` = all).
//! * `RUST_LOG` (default `info`).

use std::net::SocketAddr;
use std::path::PathBuf;

use anyhow::{Context, Result, bail};
use partie_relay::{Config, Relay};
use partie_storage::{Storage, StorageOptions};
use tracing::info;
use tracing_subscriber::EnvFilter;

fn env_or<T: std::str::FromStr>(key: &str, default: T) -> Result<T>
where
    T::Err: std::fmt::Display,
{
    match std::env::var(key) {
        Ok(v) if !v.trim().is_empty() => v
            .trim()
            .parse()
            .map_err(|e| anyhow::anyhow!("invalid {key}: {e}")),
        _ => Ok(default),
    }
}

#[tokio::main]
async fn main() -> Result<()> {
    tracing_subscriber::fmt()
        .with_env_filter(
            EnvFilter::try_from_default_env().unwrap_or_else(|_| EnvFilter::new("info")),
        )
        .init();

    let entry_code = std::env::var("ENTRY_CODE").unwrap_or_default();
    if entry_code.trim().is_empty() {
        bail!("ENTRY_CODE must be set to the code players use to get in");
    }
    let admin_code = std::env::var("ADMIN_CODE")
        .ok()
        .map(|c| c.trim().to_owned())
        .filter(|c| !c.is_empty());
    if admin_code.as_deref() == Some(entry_code.trim()) {
        bail!("ADMIN_CODE must differ from ENTRY_CODE, or every player could delete any room");
    }
    let port: u16 = env_or("PORT", 80)?;
    let bind: std::net::IpAddr = env_or("BIND", std::net::IpAddr::from([0, 0, 0, 0]))?;
    let storage_dir: PathBuf = env_or("STORAGE_DIR", PathBuf::from("/storage"))?;
    let config = Config {
        entry_code: entry_code.trim().to_owned(),
        admin_code,
        static_dir: env_or("STATIC_DIR", PathBuf::from("client/dist"))?,
        history_limit: env_or("HISTORY_LIMIT", 5000)?,
    };
    let options = StorageOptions {
        keep_events: env_or("KEEP_EVENTS", 100_000)?,
    };

    let db = storage_dir.join("partie.sqlite");
    let (storage, writer) =
        Storage::open(&db, options).with_context(|| format!("opening {}", db.display()))?;
    let relay = Relay::new(&config, storage);

    let addr = SocketAddr::new(bind, port);
    let listener = tokio::net::TcpListener::bind(addr)
        .await
        .with_context(|| format!("binding {addr}"))?;
    info!(%addr, static_dir = %config.static_dir.display(), admin = config.admin_code.is_some(), "partie listening");

    let closer = relay.clone();
    partie_relay::serve(listener, &relay, async move {
        shutdown_signal().await;
        closer.close_all();
    })
    .await
    .context("server error")?;

    writer.shutdown();
    info!("bye");
    Ok(())
}

async fn shutdown_signal() {
    let ctrl_c = async {
        let _ = tokio::signal::ctrl_c().await;
    };
    #[cfg(unix)]
    let term = async {
        if let Ok(mut s) = tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())
        {
            s.recv().await;
        }
    };
    #[cfg(not(unix))]
    let term = std::future::pending::<()>();
    tokio::select! {
        () = ctrl_c => {},
        () = term => {},
    }
    info!("shutting down");
}
