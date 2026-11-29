use std::path::Path;
use std::time::{SystemTime, UNIX_EPOCH};

use rusqlite::{Connection, params};
use serde::Serialize;

use crate::engine::{HttpRequest, HttpResponse};

const MIGRATIONS: &[&str] = &[r#"
    CREATE TABLE executions (
        id            TEXT PRIMARY KEY,
        request_id    TEXT,
        created_at    INTEGER NOT NULL,
        method        TEXT NOT NULL,
        url           TEXT NOT NULL,
        status        INTEGER,
        error         TEXT,
        dns_ms        REAL,
        tcp_ms        REAL,
        tls_ms        REAL,
        ttfb_ms       REAL,
        download_ms   REAL,
        total_ms      REAL,
        body_size     INTEGER,
        request_json  TEXT NOT NULL
    );
    CREATE INDEX idx_executions_created_at ON executions (created_at DESC);
    CREATE INDEX idx_executions_request_id ON executions (request_id, created_at DESC);
"#, r#"
    CREATE TABLE nodes (
        id          TEXT PRIMARY KEY,
        parent_id   TEXT REFERENCES nodes (id) ON DELETE CASCADE,
        kind        TEXT NOT NULL CHECK (kind IN ('collection', 'folder', 'request')),
        name        TEXT NOT NULL,
        sort        INTEGER NOT NULL,
        data        TEXT NOT NULL DEFAULT '{}',
        created_at  INTEGER NOT NULL,
        updated_at  INTEGER NOT NULL
    );
    CREATE INDEX idx_nodes_parent ON nodes (parent_id, sort);

    CREATE TABLE environments (
        id         TEXT PRIMARY KEY,
        name       TEXT NOT NULL,
        sort       INTEGER NOT NULL,
        variables  TEXT NOT NULL DEFAULT '[]'
    );
    INSERT INTO environments (id, name, sort) VALUES ('globals', 'Globals', 0);

    CREATE TABLE cookies (
        domain              TEXT NOT NULL,
        path                TEXT NOT NULL,
        name                TEXT NOT NULL,
        value               TEXT NOT NULL,
        include_subdomains  INTEGER NOT NULL,
        secure              INTEGER NOT NULL,
        http_only           INTEGER NOT NULL,
        expires             INTEGER NOT NULL,
        PRIMARY KEY (domain, path, name)
    );
"#, r#"
    CREATE TABLE runs (
        id              TEXT PRIMARY KEY,
        target_id       TEXT,
        name            TEXT NOT NULL,
        environment_id  TEXT,
        status          TEXT NOT NULL,
        started_at      INTEGER NOT NULL,
        finished_at     INTEGER,
        config          TEXT NOT NULL,
        summary         TEXT NOT NULL DEFAULT '{}'
    );
    CREATE INDEX idx_runs_started_at ON runs (started_at DESC);

    ALTER TABLE executions ADD COLUMN run_id TEXT REFERENCES runs (id) ON DELETE CASCADE;
    ALTER TABLE executions ADD COLUMN iteration INTEGER;
    ALTER TABLE executions ADD COLUMN result_json TEXT;
    CREATE INDEX idx_executions_run_id ON executions (run_id);
"#];

/// Links an execution to the run that produced it.
pub struct RunLink<'a> {
    pub run_id: &'a str,
    pub iteration: u32,
    pub result_json: String,
}

pub fn open(path: &Path) -> rusqlite::Result<Connection> {
    let conn = Connection::open(path)?;
    conn.pragma_update(None, "journal_mode", "WAL")?;
    conn.pragma_update(None, "foreign_keys", "ON")?;
    migrate(&conn)?;
    Ok(conn)
}

#[cfg(test)]
pub fn open_in_memory() -> rusqlite::Result<Connection> {
    let conn = Connection::open_in_memory()?;
    conn.pragma_update(None, "foreign_keys", "ON")?;
    migrate(&conn)?;
    Ok(conn)
}

fn migrate(conn: &Connection) -> rusqlite::Result<()> {
    let version: i64 = conn.pragma_query_value(None, "user_version", |r| r.get(0))?;
    for (i, sql) in MIGRATIONS.iter().enumerate().skip(version as usize) {
        conn.execute_batch(sql)?;
        conn.pragma_update(None, "user_version", i as i64 + 1)?;
    }
    Ok(())
}

pub fn now_ms() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0)
}

pub fn record_execution(
    conn: &Connection,
    request: &HttpRequest,
    request_id: Option<&str>,
    result: &Result<HttpResponse, String>,
    run: Option<RunLink>,
) -> rusqlite::Result<()> {
    let request_json = serde_json::to_string(request).unwrap_or_default();
    let (status, error, timing, body_size) = match result {
        Ok(res) => (Some(res.status), None, Some(&res.timing), Some(res.body_size as i64)),
        Err(err) => (None, Some(err.as_str()), None, None),
    };
    conn.execute(
        "INSERT INTO executions (id, request_id, created_at, method, url, status, error,
            dns_ms, tcp_ms, tls_ms, ttfb_ms, download_ms, total_ms, body_size, request_json,
            run_id, iteration, result_json)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18)",
        params![
            request.id,
            request_id,
            now_ms(),
            request.method.to_ascii_uppercase(),
            request.url,
            status,
            error,
            timing.map(|t| t.dns),
            timing.map(|t| t.tcp),
            timing.map(|t| t.tls),
            timing.map(|t| t.ttfb),
            timing.map(|t| t.download),
            timing.map(|t| t.total),
            body_size,
            request_json,
            run.as_ref().map(|r| r.run_id),
            run.as_ref().map(|r| r.iteration),
            run.as_ref().map(|r| r.result_json.as_str()),
        ],
    )?;
    Ok(())
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryEntry {
    pub id: String,
    pub request_id: Option<String>,
    pub created_at: i64,
    pub method: String,
    pub url: String,
    pub status: Option<u32>,
    pub error: Option<String>,
    pub total_ms: Option<f64>,
    pub body_size: Option<i64>,
    /// Set when the execution was part of a collection run.
    pub run_id: Option<String>,
    pub request: serde_json::Value,
}

const HISTORY_COLUMNS: &str = "id, request_id, created_at, method, url, status, error, total_ms, body_size, run_id, request_json";

fn history_row(r: &rusqlite::Row) -> rusqlite::Result<HistoryEntry> {
    let request_json: String = r.get(10)?;
    Ok(HistoryEntry {
        id: r.get(0)?,
        request_id: r.get(1)?,
        created_at: r.get(2)?,
        method: r.get(3)?,
        url: r.get(4)?,
        status: r.get(5)?,
        error: r.get(6)?,
        total_ms: r.get(7)?,
        body_size: r.get(8)?,
        run_id: r.get(9)?,
        request: serde_json::from_str(&request_json).unwrap_or(serde_json::Value::Null),
    })
}

pub fn list_history(conn: &Connection, limit: u32) -> rusqlite::Result<Vec<HistoryEntry>> {
    let mut stmt =
        conn.prepare(&format!("SELECT {HISTORY_COLUMNS} FROM executions WHERE run_id IS NULL ORDER BY created_at DESC LIMIT ?1"))?;
    let rows = stmt.query_map([limit], history_row)?;
    rows.collect()
}

/// Executions of one saved request, from manual sends and collection runs alike.
pub fn request_history(conn: &Connection, request_id: &str, limit: u32) -> rusqlite::Result<Vec<HistoryEntry>> {
    let mut stmt =
        conn.prepare(&format!("SELECT {HISTORY_COLUMNS} FROM executions WHERE request_id = ?1 ORDER BY created_at DESC LIMIT ?2"))?;
    let rows = stmt.query_map(params![request_id, limit], history_row)?;
    rows.collect()
}

pub fn clear_history(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute("DELETE FROM executions WHERE run_id IS NULL", [])?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::{RequestBody, RequestSettings, Timing};

    fn sample_request(id: &str) -> HttpRequest {
        HttpRequest {
            id: id.into(),
            method: "get".into(),
            url: "http://example.com".into(),
            headers: vec![],
            cookies: vec![],
            body: RequestBody::None,
            settings: RequestSettings::default(),
        }
    }

    #[test]
    fn records_and_lists_executions() {
        let conn = open_in_memory().unwrap();
        migrate(&conn).unwrap();

        record_execution(&conn, &sample_request("e1"), None, &Err("boom".into()), None).unwrap();
        let ok = HttpResponse {
            status: 200,
            status_text: "OK".into(),
            http_version: "1.1".into(),
            headers: vec![],
            cookies: vec![],
            content_type: String::new(),
            body: String::new(),
            body_is_binary: false,
            body_truncated: false,
            body_size: 5,
            header_size: 0,
            request_size: 0,
            timing: Timing { total: 12.5, ..Default::default() },
            remote_addr: String::new(),
            final_url: String::new(),
            redirect_count: 0,
        };
        record_execution(&conn, &sample_request("e2"), Some("r1"), &Ok(ok), None).unwrap();

        let history = list_history(&conn, 10).unwrap();
        assert_eq!(history.len(), 2);
        let e2 = history.iter().find(|h| h.id == "e2").unwrap();
        assert_eq!(e2.method, "GET");
        assert_eq!(e2.status, Some(200));
        assert_eq!(e2.total_ms, Some(12.5));
        assert_eq!(e2.request_id.as_deref(), Some("r1"));
        assert_eq!(e2.request["url"], "http://example.com");
        let e1 = history.iter().find(|h| h.id == "e1").unwrap();
        assert_eq!(e1.error.as_deref(), Some("boom"));

        let own = request_history(&conn, "r1", 10).unwrap();
        assert_eq!(own.iter().map(|h| h.id.as_str()).collect::<Vec<_>>(), ["e2"]);

        clear_history(&conn).unwrap();
        assert!(list_history(&conn, 10).unwrap().is_empty());
    }
}
