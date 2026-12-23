//! One SQLite connection per database, shared by every Blood task. A transaction owns the
//! connection until it ends; statements outside it wait, as they do behind Effect's SQL client.

use crate::{ERR_INTERNAL, Failure, Reply, next_handle, reply, slice, utf8};
use rusqlite::types::{Value, ValueRef};
use rusqlite::{Connection, ErrorCode, OpenFlags};
use std::collections::HashMap;
use std::sync::{Arc, Condvar, LazyLock, Mutex, MutexGuard, Weak};
use std::time::Duration;

const ERR_CONNECTION: u8 = 10;
const ERR_BUSY: u8 = 11;
const ERR_UNIQUE: u8 = 12;
const ERR_FOREIGN_KEY: u8 = 13;
const ERR_CONSTRAINT: u8 = 14;
const ERR_SYNTAX: u8 = 15;
const ERR_TRANSACTION: u8 = 16;

const WAIT: Duration = Duration::from_secs(60);

struct State {
    conn: Connection,
    active: Option<u64>,
}

struct Database {
    state: Mutex<State>,
    idle: Condvar,
}

static OPEN: LazyLock<Mutex<HashMap<u64, Arc<Database>>>> = LazyLock::new(Default::default);
/// Writable databases by path, so every task that opens a file shares its one connection.
static SHARED: LazyLock<Mutex<HashMap<String, Weak<Database>>>> = LazyLock::new(Default::default);

impl From<rusqlite::Error> for Failure {
    fn from(error: rusqlite::Error) -> Self {
        let code = match error.sqlite_error() {
            Some(e) => match (e.code, e.extended_code) {
                (_, rusqlite::ffi::SQLITE_CONSTRAINT_UNIQUE | rusqlite::ffi::SQLITE_CONSTRAINT_PRIMARYKEY) => ERR_UNIQUE,
                (_, rusqlite::ffi::SQLITE_CONSTRAINT_FOREIGNKEY) => ERR_FOREIGN_KEY,
                (ErrorCode::ConstraintViolation, _) => ERR_CONSTRAINT,
                (ErrorCode::DatabaseBusy | ErrorCode::DatabaseLocked, _) => ERR_BUSY,
                (ErrorCode::CannotOpen | ErrorCode::NotADatabase | ErrorCode::DatabaseCorrupt, _) => ERR_CONNECTION,
                (ErrorCode::Unknown, _) => ERR_SYNTAX,
                _ => ERR_INTERNAL,
            },
            None => ERR_INTERNAL,
        };
        Failure::new(code, error.to_string())
    }
}

fn database(handle: u64) -> Result<Arc<Database>, Failure> {
    let open = OPEN.lock().unwrap_or_else(|e| e.into_inner());
    open.get(&handle).cloned().ok_or_else(|| Failure::new(ERR_CONNECTION, "database is closed"))
}

impl Database {
    /// Locks the connection for `tx`, or for a statement outside any transaction when `tx` is 0.
    fn enter(&self, tx: u64) -> Result<MutexGuard<'_, State>, Failure> {
        let state = self.state.lock().unwrap_or_else(|e| e.into_inner());
        if tx != 0 {
            return if state.active == Some(tx) {
                Ok(state)
            } else {
                Err(Failure::new(ERR_TRANSACTION, "transaction is not active"))
            };
        }
        let (state, wait) = self
            .idle
            .wait_timeout_while(state, WAIT, |s| s.active.is_some())
            .unwrap_or_else(|e| e.into_inner());
        if wait.timed_out() && state.active.is_some() {
            return Err(Failure::new(ERR_BUSY, "timed out waiting for a transaction"));
        }
        Ok(state)
    }

    fn end(&self, tx: u64, statement: &str) -> Result<(), Failure> {
        let mut state = self.enter(tx)?;
        let result = state.conn.execute_batch(statement);
        if state.conn.is_autocommit() {
            state.active = None;
            self.idle.notify_all();
        }
        Ok(result?)
    }
}

struct Reader<'a>(&'a [u8]);

impl<'a> Reader<'a> {
    fn take(&mut self, n: usize) -> Result<&'a [u8], Failure> {
        let (head, rest) = self.0.split_at_checked(n).ok_or_else(|| Failure::new(ERR_INTERNAL, "truncated parameters"))?;
        self.0 = rest;
        Ok(head)
    }
    fn array<const N: usize>(&mut self) -> Result<[u8; N], Failure> {
        self.take(N)?.try_into().map_err(|_| Failure::new(ERR_INTERNAL, "truncated parameters"))
    }
    fn chunk(&mut self) -> Result<&'a [u8], Failure> {
        let len = u32::from_le_bytes(self.array()?);
        self.take(len as usize)
    }
}

/// Parameters are `tag, payload` pairs: 0 null, 1 i64, 2 f64, 3 text and 4 blob (u32 length first).
fn params(bytes: &[u8]) -> Result<Vec<Value>, Failure> {
    let mut r = Reader(bytes);
    let mut out = Vec::new();
    while let Some(tag) = r.0.first().copied() {
        r.take(1)?;
        out.push(match tag {
            0 => Value::Null,
            1 => Value::Integer(i64::from_le_bytes(r.array()?)),
            2 => Value::Real(f64::from_le_bytes(r.array()?)),
            3 => Value::Text(utf8(r.chunk()?)?.to_owned()),
            4 => Value::Blob(r.chunk()?.to_vec()),
            _ => return Err(Failure::new(ERR_INTERNAL, "unknown parameter type")),
        });
    }
    Ok(out)
}

fn put_chunk(out: &mut Vec<u8>, tag: u8, bytes: &[u8]) {
    out.push(tag);
    out.extend_from_slice(&(bytes.len() as u32).to_le_bytes());
    out.extend_from_slice(bytes);
}

/// The reply is the column count, column names, then rows of tagged cells, each row led by a 1 byte
/// and the list ended by a 0 byte. A statement without columns replies with its change count.
fn run(conn: &Connection, sql: &str, args: Vec<Value>) -> Reply {
    let mut statement = conn.prepare_cached(sql)?;
    for (i, value) in args.into_iter().enumerate() {
        statement.raw_bind_parameter(i + 1, value)?;
    }
    let columns = statement.column_count();
    let mut out = (columns as u32).to_le_bytes().to_vec();
    if columns == 0 {
        let changes = statement.raw_execute()?;
        out.extend_from_slice(&(changes as i64).to_le_bytes());
        return Ok(out);
    }
    for name in statement.column_names() {
        put_chunk(&mut out, 3, name.as_bytes());
    }
    let mut rows = statement.raw_query();
    while let Some(row) = rows.next()? {
        out.push(1);
        for i in 0..columns {
            match row.get_ref(i)? {
                ValueRef::Null => out.push(0),
                ValueRef::Integer(n) => {
                    out.push(1);
                    out.extend_from_slice(&n.to_le_bytes());
                }
                ValueRef::Real(n) => {
                    out.push(2);
                    out.extend_from_slice(&n.to_le_bytes());
                }
                ValueRef::Text(t) => put_chunk(&mut out, 3, String::from_utf8_lossy(t).as_bytes()),
                ValueRef::Blob(b) => put_chunk(&mut out, 4, b),
            }
        }
    }
    out.push(0);
    Ok(out)
}

fn connect(path: &str, readonly: bool) -> Result<Arc<Database>, Failure> {
    let flags = OpenFlags::SQLITE_OPEN_NO_MUTEX
        | if readonly {
            OpenFlags::SQLITE_OPEN_READ_ONLY
        } else {
            OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_CREATE
        };
    let conn = Connection::open_with_flags(path, flags)?;
    conn.busy_timeout(Duration::from_secs(5))?;
    conn.set_prepared_statement_cache_capacity(256);
    if !readonly {
        conn.query_row("PRAGMA journal_mode = WAL", [], |_| Ok(()))?;
    }
    Ok(Arc::new(Database { state: Mutex::new(State { conn, active: None }), idle: Condvar::new() }))
}

fn open(path: &str, readonly: bool) -> Result<Arc<Database>, Failure> {
    if readonly || path == ":memory:" {
        return connect(path, readonly);
    }
    let mut shared = SHARED.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(db) = shared.get(path).and_then(Weak::upgrade) {
        return Ok(db);
    }
    let db = connect(path, readonly)?;
    shared.insert(path.to_owned(), Arc::downgrade(&db));
    Ok(db)
}

/// Opens `path` and replies with its handle. WAL mode matches Effect's SQLite client.
///
/// # Safety
/// `path` must address `len` bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn blob_sqlite_open(path: *const u8, len: usize, readonly: u32) -> u64 {
    let path = unsafe { slice(path, len) };
    reply(|| {
        let db = open(utf8(path)?, readonly != 0)?;
        let handle = next_handle();
        OPEN.lock().unwrap_or_else(|e| e.into_inner()).insert(handle, db);
        Ok(handle.to_le_bytes().to_vec())
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn blob_sqlite_close(handle: u64) {
    let closed = OPEN.lock().unwrap_or_else(|e| e.into_inner()).remove(&handle);
    drop(closed);
}

/// # Safety
/// `sql` and `args` must address their given lengths.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn blob_sqlite_run(
    handle: u64, tx: u64, sql: *const u8, sql_len: usize, args: *const u8, args_len: usize,
) -> u64 {
    let (sql, args) = unsafe { (slice(sql, sql_len), slice(args, args_len)) };
    reply(|| {
        let db = database(handle)?;
        let state = db.enter(tx)?;
        let sql = utf8(sql)?;
        // The statement text holds placeholders, never values, so this cannot leak a secret.
        run(&state.conn, sql, params(args)?).inspect_err(|e| eprintln!("sqlite: {} in: {sql}", e.message))
    })
}

/// Runs several statements without parameters.
///
/// # Safety
/// `sql` must address `len` bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn blob_sqlite_script(handle: u64, tx: u64, sql: *const u8, len: usize) -> u64 {
    let sql = unsafe { slice(sql, len) };
    reply(|| {
        let db = database(handle)?;
        let state = db.enter(tx)?;
        state.conn.execute_batch(utf8(sql)?)?;
        Ok(Vec::new())
    })
}

/// Starts a transaction and replies with its id. `mode` is 0 deferred, 1 immediate or 2 exclusive.
#[unsafe(no_mangle)]
pub extern "C" fn blob_sqlite_begin(handle: u64, mode: u32) -> u64 {
    reply(|| {
        let db = database(handle)?;
        let mut state = db.enter(0)?;
        state.conn.execute_batch(match mode {
            1 => "BEGIN IMMEDIATE",
            2 => "BEGIN EXCLUSIVE",
            _ => "BEGIN",
        })?;
        let tx = next_handle();
        state.active = Some(tx);
        Ok(tx.to_le_bytes().to_vec())
    })
}

/// Ends a transaction: commits when `commit` is nonzero, otherwise rolls back.
#[unsafe(no_mangle)]
pub extern "C" fn blob_sqlite_end(handle: u64, tx: u64, commit: u32) -> u64 {
    reply(|| {
        database(handle)?.end(tx, if commit != 0 { "COMMIT" } else { "ROLLBACK" })?;
        Ok(Vec::new())
    })
}
