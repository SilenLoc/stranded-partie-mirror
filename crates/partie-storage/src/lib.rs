//! SQLite-backed event history and shared room state for the Partie relay.
//!
//! All database work runs on one dedicated writer thread that owns the
//! connection. Callers enqueue commands without blocking; the thread drains
//! the queue in batches and applies each batch in a single transaction, so a
//! busy room costs one `fsync` per batch rather than one per event.
//!
//! Because reads go through the same queue, a read always observes every
//! write enqueued before it. The relay relies on this to hand joining clients
//! an exact, gap-free history up to the sequence number it saw at join time.

use std::path::Path;
use std::sync::mpsc;
use std::thread::JoinHandle;

use partie_protocol::{GameId, PeerId, RoomName, StoredEvent};
use rusqlite::{Connection, OptionalExtension, params};
use thiserror::Error;
use tokio::sync::oneshot;
use tracing::{debug, error, info};

/// Most commands applied in one transaction.
const MAX_BATCH: usize = 2048;

/// Errors from the storage layer.
#[derive(Debug, Error)]
pub enum StorageError {
    /// `SQLite` reported an error.
    #[error("sqlite: {0}")]
    Sqlite(#[from] rusqlite::Error),
    /// Creating the storage directory failed.
    #[error("creating storage directory: {0}")]
    Io(#[from] std::io::Error),
    /// The writer thread has stopped.
    #[error("storage writer is not running")]
    Closed,
}

/// Database id of a room.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub struct RoomId(pub i64);

/// A room loaded from storage.
#[derive(Clone, Debug, PartialEq)]
pub struct RoomRecord {
    /// Database id.
    pub id: RoomId,
    /// Highest persisted sequence number (0 when the room has no events).
    pub last_seq: u64,
    /// Shared state as `(key, raw JSON)` pairs.
    pub state: Vec<(String, String)>,
    /// `uid` of the player whose join created the room. `None` for rooms
    /// created before creators were recorded.
    pub creator: Option<String>,
}

/// One row of the room list.
#[derive(Clone, Debug, PartialEq)]
pub struct RoomRow {
    /// Game id.
    pub game: String,
    /// Room name.
    pub name: String,
    /// Highest persisted sequence number.
    pub last_seq: u64,
    /// Last time an event was stored, in Unix milliseconds.
    pub last_active: f64,
    /// `uid` of the room's creator, if known.
    pub creator: Option<String>,
}

/// Result of [`Storage::delete_room`].
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum DeleteOutcome {
    /// The room, its history and its state are gone.
    Deleted(RoomId),
    /// No such room.
    Missing,
    /// The room exists but was created by someone else (or by nobody known).
    NotCreator,
}

/// Tuning knobs for [`Storage::open`].
#[derive(Clone, Copy, Debug)]
pub struct StorageOptions {
    /// Events kept per room; older ones are pruned. `0` keeps everything.
    pub keep_events: u64,
}

impl Default for StorageOptions {
    fn default() -> Self {
        Self {
            keep_events: 100_000,
        }
    }
}

type Reply<T> = oneshot::Sender<Result<T, StorageError>>;

enum Cmd {
    OpenRoom {
        game: String,
        name: String,
        creator: String,
        reply: Reply<RoomRecord>,
    },
    DeleteRoom {
        game: String,
        name: String,
        creator: Option<String>,
        reply: Reply<DeleteOutcome>,
    },
    Append {
        room: RoomId,
        event: StoredEvent,
    },
    SetState {
        room: RoomId,
        key: String,
        value: Option<String>,
    },
    History {
        room: RoomId,
        after: u64,
        upto: u64,
        limit: u32,
        reply: Reply<Vec<StoredEvent>>,
    },
    ListRooms {
        game: Option<String>,
        limit: u32,
        reply: Reply<Vec<RoomRow>>,
    },
    Shutdown,
}

/// Cheap, cloneable handle to the storage writer.
#[derive(Clone)]
pub struct Storage {
    tx: mpsc::Sender<Cmd>,
}

/// Owns the writer thread. Call [`Writer::shutdown`] to flush and stop it.
pub struct Writer {
    tx: mpsc::Sender<Cmd>,
    thread: Option<JoinHandle<()>>,
}

/// A history read in flight. Resolve it with [`PendingHistory::wait`].
pub struct PendingHistory(oneshot::Receiver<Result<Vec<StoredEvent>, StorageError>>);

impl PendingHistory {
    /// Wait for the events.
    ///
    /// # Errors
    ///
    /// Returns [`StorageError`] if the query failed or the writer stopped.
    pub async fn wait(self) -> Result<Vec<StoredEvent>, StorageError> {
        self.0.await.map_err(|_| StorageError::Closed)?
    }
}

impl Storage {
    /// Open (creating if needed) the database at `path` and start the writer.
    ///
    /// # Errors
    ///
    /// Returns [`StorageError`] if the directory cannot be created or the
    /// database cannot be opened or migrated.
    pub fn open(path: &Path, options: StorageOptions) -> Result<(Self, Writer), StorageError> {
        if let Some(dir) = path.parent().filter(|d| !d.as_os_str().is_empty()) {
            std::fs::create_dir_all(dir)?;
        }
        let conn = Connection::open(path)?;
        migrate(&conn)?;
        info!(path = %path.display(), "storage opened");
        let (tx, rx) = mpsc::channel();
        let thread = std::thread::Builder::new()
            .name("partie-storage".into())
            .spawn(move || run(conn, &rx, options))?;
        Ok((
            Self { tx: tx.clone() },
            Writer {
                tx,
                thread: Some(thread),
            },
        ))
    }

    fn send(&self, cmd: Cmd) {
        if self.tx.send(cmd).is_err() {
            error!("storage writer is gone; dropping command");
        }
    }

    async fn request<T>(&self, make: impl FnOnce(Reply<T>) -> Cmd) -> Result<T, StorageError> {
        let (reply, rx) = oneshot::channel();
        self.tx
            .send(make(reply))
            .map_err(|_| StorageError::Closed)?;
        rx.await.map_err(|_| StorageError::Closed)?
    }

    /// Load a room, creating it if it does not exist. `creator` is recorded
    /// as the room's creator only when this call creates it.
    ///
    /// # Errors
    ///
    /// Returns [`StorageError`] if the query fails or the writer stopped.
    pub async fn open_room(
        &self,
        game: &GameId,
        name: &RoomName,
        creator: &str,
    ) -> Result<RoomRecord, StorageError> {
        let (game, name) = (game.as_str().to_owned(), name.as_str().to_owned());
        let creator = creator.to_owned();
        self.request(|reply| Cmd::OpenRoom {
            game,
            name,
            creator,
            reply,
        })
        .await
    }

    /// Delete a room with its history and state, if `creator` created it.
    /// `None` deletes it whoever created it (admin). Writes queued for the
    /// room afterwards are ignored.
    ///
    /// # Errors
    ///
    /// Returns [`StorageError`] if the query fails or the writer stopped.
    pub async fn delete_room(
        &self,
        game: &GameId,
        name: &RoomName,
        creator: Option<&str>,
    ) -> Result<DeleteOutcome, StorageError> {
        let (game, name) = (game.as_str().to_owned(), name.as_str().to_owned());
        let creator = creator.map(str::to_owned);
        self.request(|reply| Cmd::DeleteRoom {
            game,
            name,
            creator,
            reply,
        })
        .await
    }

    /// Queue an event for storage. Never blocks.
    pub fn append(&self, room: RoomId, event: StoredEvent) {
        self.send(Cmd::Append { room, event });
    }

    /// Queue a shared-state change (`None` deletes the key). Never blocks.
    pub fn set_state(&self, room: RoomId, key: String, value: Option<String>) {
        self.send(Cmd::SetState { room, key, value });
    }

    /// Queue a read of the newest `limit` events with `after < seq <= upto`,
    /// returned oldest first. The read sees every write queued before it.
    #[must_use]
    pub fn history(&self, room: RoomId, after: u64, upto: u64, limit: u32) -> PendingHistory {
        let (reply, rx) = oneshot::channel();
        self.send(Cmd::History {
            room,
            after,
            upto,
            limit,
            reply,
        });
        PendingHistory(rx)
    }

    /// List rooms, most recently active first.
    ///
    /// # Errors
    ///
    /// Returns [`StorageError`] if the query fails or the writer stopped.
    pub async fn list_rooms(
        &self,
        game: Option<&GameId>,
        limit: u32,
    ) -> Result<Vec<RoomRow>, StorageError> {
        let game = game.map(|g| g.as_str().to_owned());
        self.request(|reply| Cmd::ListRooms { game, limit, reply })
            .await
    }
}

impl Writer {
    /// Flush all queued commands and stop the writer thread.
    pub fn shutdown(mut self) {
        self.stop();
    }

    fn stop(&mut self) {
        let _ = self.tx.send(Cmd::Shutdown);
        if let Some(thread) = self.thread.take()
            && thread.join().is_err()
        {
            error!("storage writer panicked");
        }
    }
}

impl Drop for Writer {
    fn drop(&mut self) {
        self.stop();
    }
}

fn migrate(conn: &Connection) -> Result<(), rusqlite::Error> {
    conn.execute_batch(
        "PRAGMA journal_mode = WAL;
         PRAGMA synchronous = NORMAL;
         PRAGMA foreign_keys = ON;
         CREATE TABLE IF NOT EXISTS rooms (
             id          INTEGER PRIMARY KEY,
             game        TEXT NOT NULL,
             name        TEXT NOT NULL,
             created_at  REAL NOT NULL,
             last_active REAL NOT NULL,
             last_seq    INTEGER NOT NULL DEFAULT 0,
             creator     TEXT,
             UNIQUE (game, name)
         );
         CREATE TABLE IF NOT EXISTS events (
             room_id INTEGER NOT NULL REFERENCES rooms(id),
             seq     INTEGER NOT NULL,
             at      REAL NOT NULL,
             sender  INTEGER NOT NULL,
             payload BLOB NOT NULL,
             PRIMARY KEY (room_id, seq)
         ) WITHOUT ROWID;
         CREATE TABLE IF NOT EXISTS room_state (
             room_id INTEGER NOT NULL REFERENCES rooms(id),
             key     TEXT NOT NULL,
             value   TEXT NOT NULL,
             PRIMARY KEY (room_id, key)
         ) WITHOUT ROWID;
         -- Ids of deleted rooms are never handed out again, so a write still
         -- queued for a deleted room cannot land in a newer one.
         CREATE TABLE IF NOT EXISTS deleted_rooms (id INTEGER PRIMARY KEY);",
    )?;
    // Databases created before rooms recorded their creator.
    let has_creator: bool = conn.query_row(
        "SELECT COUNT(*) > 0 FROM pragma_table_info('rooms') WHERE name = 'creator'",
        [],
        |r| r.get(0),
    )?;
    if !has_creator {
        conn.execute_batch("ALTER TABLE rooms ADD COLUMN creator TEXT;")?;
    }
    Ok(())
}

fn run(mut conn: Connection, rx: &mpsc::Receiver<Cmd>, options: StorageOptions) {
    let mut batch = Vec::with_capacity(64);
    while let Ok(first) = rx.recv() {
        batch.push(first);
        batch.extend(rx.try_iter().take(MAX_BATCH));
        let len = batch.len();
        match apply_batch(&mut conn, batch.drain(..), options) {
            Ok(true) => break,
            Ok(false) => debug!(commands = len, "storage batch applied"),
            Err(err) => error!(%err, commands = len, "storage batch failed"),
        }
    }
    info!("storage writer stopped");
}

/// Apply commands in one transaction. Returns `true` on shutdown.
fn apply_batch(
    conn: &mut Connection,
    cmds: impl Iterator<Item = Cmd>,
    options: StorageOptions,
) -> Result<bool, rusqlite::Error> {
    let tx = conn.transaction()?;
    let mut touched: Vec<(RoomId, u64, f64)> = Vec::new();
    let mut shutdown = false;
    for cmd in cmds {
        match cmd {
            Cmd::Append { room, event } => {
                let seq = i64::try_from(event.seq).unwrap_or(i64::MAX);
                // A room deleted while events were in flight drops them instead of failing the batch.
                tx.prepare_cached("INSERT OR REPLACE INTO events (room_id, seq, at, sender, payload) SELECT ?1, ?2, ?3, ?4, ?5 WHERE EXISTS (SELECT 1 FROM rooms WHERE id = ?1)")?
                    .execute(params![room.0, seq, event.at, event.from.0, event.payload])?;
                match touched.iter_mut().find(|(r, ..)| *r == room) {
                    Some(entry) => *entry = (room, event.seq.max(entry.1), event.at),
                    None => touched.push((room, event.seq, event.at)),
                }
            }
            Cmd::SetState {
                room,
                key,
                value: Some(value),
            } => {
                tx.prepare_cached(
                    "INSERT OR REPLACE INTO room_state (room_id, key, value)
                     SELECT ?1, ?2, ?3 WHERE EXISTS (SELECT 1 FROM rooms WHERE id = ?1)",
                )?
                .execute(params![room.0, key, value])?;
            }
            Cmd::SetState {
                room,
                key,
                value: None,
            } => {
                tx.prepare_cached("DELETE FROM room_state WHERE room_id = ?1 AND key = ?2")?
                    .execute(params![room.0, key])?;
            }
            Cmd::OpenRoom {
                game,
                name,
                creator,
                reply,
            } => {
                flush_touched(&tx, &mut touched, options)?;
                let _ = reply.send(open_room(&tx, &game, &name, &creator).map_err(Into::into));
            }
            Cmd::DeleteRoom {
                game,
                name,
                creator,
                reply,
            } => {
                flush_touched(&tx, &mut touched, options)?;
                let _ = reply
                    .send(delete_room(&tx, &game, &name, creator.as_deref()).map_err(Into::into));
            }
            Cmd::History {
                room,
                after,
                upto,
                limit,
                reply,
            } => {
                let _ = reply.send(history(&tx, room, after, upto, limit).map_err(Into::into));
            }
            Cmd::ListRooms { game, limit, reply } => {
                flush_touched(&tx, &mut touched, options)?;
                let _ = reply.send(list_rooms(&tx, game.as_deref(), limit).map_err(Into::into));
            }
            Cmd::Shutdown => shutdown = true,
        }
    }
    flush_touched(&tx, &mut touched, options)?;
    tx.commit()?;
    Ok(shutdown)
}

/// Record the newest sequence per touched room and prune old events.
fn flush_touched(
    conn: &Connection,
    touched: &mut Vec<(RoomId, u64, f64)>,
    options: StorageOptions,
) -> Result<(), rusqlite::Error> {
    for (room, seq, at) in touched.drain(..) {
        let seq_i = i64::try_from(seq).unwrap_or(i64::MAX);
        conn.prepare_cached(
            "UPDATE rooms SET last_seq = MAX(last_seq, ?2), last_active = ?3 WHERE id = ?1",
        )?
        .execute(params![room.0, seq_i, at])?;
        if options.keep_events > 0 && seq > options.keep_events {
            let cutoff = i64::try_from(seq - options.keep_events).unwrap_or(i64::MAX);
            conn.prepare_cached("DELETE FROM events WHERE room_id = ?1 AND seq <= ?2")?
                .execute(params![room.0, cutoff])?;
        }
    }
    Ok(())
}

fn to_u64(v: i64) -> u64 {
    u64::try_from(v).unwrap_or(0)
}

fn open_room(
    conn: &Connection,
    game: &str,
    name: &str,
    creator: &str,
) -> Result<RoomRecord, rusqlite::Error> {
    let now = partie_protocol::now_ms();
    conn.prepare_cached(
        "INSERT OR IGNORE INTO rooms (id, game, name, created_at, last_active, creator)
         VALUES (1 + MAX(IFNULL((SELECT MAX(id) FROM rooms), 0),
                         IFNULL((SELECT MAX(id) FROM deleted_rooms), 0)),
                 ?1, ?2, ?3, ?3, ?4)",
    )?
    .execute(params![game, name, now, creator])?;
    let (id, last_seq, creator): (i64, i64, Option<String>) = conn
        .prepare_cached("SELECT id, last_seq, creator FROM rooms WHERE game = ?1 AND name = ?2")?
        .query_row(params![game, name], |r| {
            Ok((r.get(0)?, r.get(1)?, r.get(2)?))
        })?;
    // `last_seq` is maintained per batch; the events table is the source of truth.
    let max_event: Option<i64> = conn
        .prepare_cached("SELECT MAX(seq) FROM events WHERE room_id = ?1")?
        .query_row(params![id], |r| r.get(0))
        .optional()?
        .flatten();
    let state = conn
        .prepare_cached("SELECT key, value FROM room_state WHERE room_id = ?1 ORDER BY key")?
        .query_map(params![id], |r| Ok((r.get(0)?, r.get(1)?)))?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(RoomRecord {
        id: RoomId(id),
        last_seq: to_u64(last_seq.max(max_event.unwrap_or(0))),
        state,
        creator,
    })
}

fn delete_room(
    conn: &Connection,
    game: &str,
    name: &str,
    creator: Option<&str>,
) -> Result<DeleteOutcome, rusqlite::Error> {
    let row: Option<(i64, Option<String>)> = conn
        .prepare_cached("SELECT id, creator FROM rooms WHERE game = ?1 AND name = ?2")?
        .query_row(params![game, name], |r| Ok((r.get(0)?, r.get(1)?)))
        .optional()?;
    let Some((id, owner)) = row else {
        return Ok(DeleteOutcome::Missing);
    };
    if creator.is_some_and(|c| owner.as_deref() != Some(c)) {
        return Ok(DeleteOutcome::NotCreator);
    }
    conn.prepare_cached("DELETE FROM events WHERE room_id = ?1")?
        .execute(params![id])?;
    conn.prepare_cached("DELETE FROM room_state WHERE room_id = ?1")?
        .execute(params![id])?;
    conn.prepare_cached("DELETE FROM rooms WHERE id = ?1")?
        .execute(params![id])?;
    conn.prepare_cached("INSERT OR IGNORE INTO deleted_rooms (id) VALUES (?1)")?
        .execute(params![id])?;
    info!(game, room = name, "room deleted");
    Ok(DeleteOutcome::Deleted(RoomId(id)))
}

fn history(
    conn: &Connection,
    room: RoomId,
    after: u64,
    upto: u64,
    limit: u32,
) -> Result<Vec<StoredEvent>, rusqlite::Error> {
    let (after, upto) = (
        i64::try_from(after).unwrap_or(i64::MAX),
        i64::try_from(upto).unwrap_or(i64::MAX),
    );
    let mut events = conn
        .prepare_cached(
            "SELECT seq, at, sender, payload FROM events
             WHERE room_id = ?1 AND seq > ?2 AND seq <= ?3 ORDER BY seq DESC LIMIT ?4",
        )?
        .query_map(params![room.0, after, upto, limit], |r| {
            Ok(StoredEvent {
                seq: to_u64(r.get(0)?),
                at: r.get(1)?,
                from: PeerId(r.get(2)?),
                payload: r.get(3)?,
            })
        })?
        .collect::<Result<Vec<_>, _>>()?;
    events.reverse();
    Ok(events)
}

fn list_rooms(
    conn: &Connection,
    game: Option<&str>,
    limit: u32,
) -> Result<Vec<RoomRow>, rusqlite::Error> {
    conn.prepare_cached(
        "SELECT game, name, last_seq, last_active, creator FROM rooms
         WHERE ?1 IS NULL OR game = ?1 ORDER BY last_active DESC LIMIT ?2",
    )?
    .query_map(params![game, limit], |r| {
        Ok(RoomRow {
            game: r.get(0)?,
            name: r.get(1)?,
            last_seq: to_u64(r.get(2)?),
            last_active: r.get(3)?,
            creator: r.get(4)?,
        })
    })?
    .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn event(seq: u64) -> StoredEvent {
        StoredEvent {
            seq,
            at: 1000.0 + f64::from(u32::try_from(seq).unwrap()),
            from: PeerId(1),
            payload: vec![u8::try_from(seq % 256).unwrap()],
        }
    }

    fn ids() -> (GameId, RoomName) {
        (
            GameId::new("arcana").unwrap(),
            RoomName::new("main").unwrap(),
        )
    }

    #[tokio::test]
    async fn stores_and_replays_events_in_order() {
        let dir = tempfile::tempdir().unwrap();
        let (storage, writer) =
            Storage::open(&dir.path().join("db.sqlite"), StorageOptions::default()).unwrap();
        let (game, room) = ids();
        let rec = storage.open_room(&game, &room, "ada").await.unwrap();
        assert_eq!(rec.last_seq, 0);
        (1..=5).for_each(|s| storage.append(rec.id, event(s)));
        let all = storage.history(rec.id, 0, 5, 100).wait().await.unwrap();
        assert_eq!(
            all.iter().map(|e| e.seq).collect::<Vec<_>>(),
            vec![1, 2, 3, 4, 5]
        );
        let tail = storage.history(rec.id, 0, 4, 2).wait().await.unwrap();
        assert_eq!(tail.iter().map(|e| e.seq).collect::<Vec<_>>(), vec![3, 4]);
        let since = storage.history(rec.id, 3, 5, 100).wait().await.unwrap();
        assert_eq!(since, vec![event(4), event(5)]);
        writer.shutdown();
    }

    #[tokio::test]
    async fn survives_restart_with_state_and_sequence() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("nested/db.sqlite");
        let (game, room) = ids();
        {
            let (storage, writer) = Storage::open(&path, StorageOptions::default()).unwrap();
            let rec = storage.open_room(&game, &room, "ada").await.unwrap();
            storage.append(rec.id, event(1));
            storage.append(rec.id, event(2));
            storage.set_state(rec.id, "map".into(), Some("{\"seed\":1}".into()));
            storage.set_state(rec.id, "gone".into(), Some("1".into()));
            storage.set_state(rec.id, "gone".into(), None);
            writer.shutdown();
        }
        let (storage, writer) = Storage::open(&path, StorageOptions::default()).unwrap();
        let rec = storage.open_room(&game, &room, "ada").await.unwrap();
        assert_eq!(rec.last_seq, 2);
        assert_eq!(
            rec.state,
            vec![("map".to_owned(), "{\"seed\":1}".to_owned())]
        );
        let rows = storage.list_rooms(Some(&game), 10).await.unwrap();
        assert_eq!(rows.len(), 1);
        assert_eq!((rows[0].name.as_str(), rows[0].last_seq), ("main", 2));
        writer.shutdown();
    }

    #[tokio::test]
    async fn only_the_creator_deletes_a_room() {
        let dir = tempfile::tempdir().unwrap();
        let (storage, writer) =
            Storage::open(&dir.path().join("db.sqlite"), StorageOptions::default()).unwrap();
        let (game, room) = ids();
        let rec = storage.open_room(&game, &room, "ada").await.unwrap();
        assert_eq!(rec.creator.as_deref(), Some("ada"));
        // Reopening by someone else keeps the original creator.
        let again = storage.open_room(&game, &room, "bo").await.unwrap();
        assert_eq!(again.creator.as_deref(), Some("ada"));
        storage.append(rec.id, event(1));
        storage.set_state(rec.id, "k".into(), Some("1".into()));

        assert_eq!(
            storage.delete_room(&game, &room, Some("bo")).await.unwrap(),
            DeleteOutcome::NotCreator
        );
        assert_eq!(
            storage
                .delete_room(&game, &room, Some("ada"))
                .await
                .unwrap(),
            DeleteOutcome::Deleted(rec.id)
        );
        assert_eq!(
            storage
                .delete_room(&game, &room, Some("ada"))
                .await
                .unwrap(),
            DeleteOutcome::Missing
        );
        // Writes still in flight for the deleted room are dropped, not fatal.
        storage.append(rec.id, event(2));
        storage.set_state(rec.id, "k".into(), Some("2".into()));
        assert!(storage.list_rooms(None, 10).await.unwrap().is_empty());

        let fresh = storage.open_room(&game, &room, "bo").await.unwrap();
        assert_ne!(fresh.id, rec.id);
        assert_eq!((fresh.last_seq, fresh.state.len()), (0, 0));
        assert_eq!(fresh.creator.as_deref(), Some("bo"));

        // Without a creator to match (admin), any room can be deleted.
        assert_eq!(
            storage.delete_room(&game, &room, None).await.unwrap(),
            DeleteOutcome::Deleted(fresh.id)
        );
        writer.shutdown();
    }

    #[test]
    fn migrates_rooms_without_creator() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("db.sqlite");
        let conn = Connection::open(&path).unwrap();
        conn.execute_batch(
            "CREATE TABLE rooms (
                 id INTEGER PRIMARY KEY, game TEXT NOT NULL, name TEXT NOT NULL,
                 created_at REAL NOT NULL, last_active REAL NOT NULL,
                 last_seq INTEGER NOT NULL DEFAULT 0, UNIQUE (game, name));
             INSERT INTO rooms (game, name, created_at, last_active) VALUES ('arcana', 'old', 0, 0);",
        )
        .unwrap();
        migrate(&conn).unwrap();
        migrate(&conn).unwrap();
        let creator: Option<String> = conn
            .query_row("SELECT creator FROM rooms WHERE name = 'old'", [], |r| {
                r.get(0)
            })
            .unwrap();
        assert_eq!(creator, None);
    }

    #[tokio::test]
    async fn prunes_beyond_retention() {
        let dir = tempfile::tempdir().unwrap();
        let (storage, writer) = Storage::open(
            &dir.path().join("db.sqlite"),
            StorageOptions { keep_events: 3 },
        )
        .unwrap();
        let (game, room) = ids();
        let rec = storage.open_room(&game, &room, "ada").await.unwrap();
        (1..=10).for_each(|s| storage.append(rec.id, event(s)));
        // A list request flushes the touched rooms (and pruning) before reading.
        storage.list_rooms(None, 1).await.unwrap();
        let left = storage.history(rec.id, 0, 10, 100).wait().await.unwrap();
        assert_eq!(
            left.iter().map(|e| e.seq).collect::<Vec<_>>(),
            vec![8, 9, 10]
        );
        writer.shutdown();
    }
}
