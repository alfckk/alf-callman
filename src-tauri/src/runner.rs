//! Collection runner: executes every request under a collection or folder, with iterations,
//! data rows, chained variables, assertions and optional parallelism.

use std::collections::{HashMap, VecDeque};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use rusqlite::{Connection, params};
use serde::{Deserialize, Serialize};

use crate::checks::{self, AssertionResult, Extracted};
use crate::db::{self, RunLink};
use crate::engine::{self, HttpRequest, RequestBody, Timing};
use crate::resolve::{self, RequestDraft};
use crate::workspace::{self, Node};
use crate::jar;

const BODY_EXCERPT_CHARS: usize = 4096;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct RunConfig {
    pub target_id: String,
    pub environment_id: Option<String>,
    /// Requests to include; `None` runs everything under the target.
    pub request_ids: Option<Vec<String>>,
    pub iterations: u32,
    pub delay_ms: u64,
    /// 1 runs requests one after another; higher values run that many at once within an iteration.
    pub concurrency: u32,
    pub stop_on_failure: bool,
    /// Data rows; iteration `i` sees the variables of row `i`. When present they set the iteration count.
    pub data: Vec<HashMap<String, String>>,
}

impl Default for RunConfig {
    fn default() -> Self {
        Self {
            target_id: String::new(),
            environment_id: None,
            request_ids: None,
            iterations: 1,
            delay_ms: 0,
            concurrency: 1,
            stop_on_failure: false,
            data: vec![],
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum RunStatus {
    Running,
    Completed,
    /// Stopped early because a request failed and `stop_on_failure` was set.
    Stopped,
    Cancelled,
    /// The app exited while the run was in progress.
    Interrupted,
}

impl RunStatus {
    fn as_str(self) -> &'static str {
        match self {
            Self::Running => "running",
            Self::Completed => "completed",
            Self::Stopped => "stopped",
            Self::Cancelled => "cancelled",
            Self::Interrupted => "interrupted",
        }
    }

    fn parse(s: &str) -> Self {
        match s {
            "running" => Self::Running,
            "completed" => Self::Completed,
            "stopped" => Self::Stopped,
            "cancelled" => Self::Cancelled,
            _ => Self::Interrupted,
        }
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct RunSummary {
    pub planned: u32,
    pub executed: u32,
    pub passed: u32,
    pub failed: u32,
    /// Requests that got no response at all (network errors, unresolved variables).
    pub errors: u32,
    pub assertions_passed: u32,
    pub assertions_failed: u32,
    pub avg_ms: f64,
    pub min_ms: f64,
    pub max_ms: f64,
    pub p50_ms: f64,
    pub p95_ms: f64,
    pub p99_ms: f64,
    pub duration_ms: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Run {
    pub id: String,
    pub target_id: String,
    pub name: String,
    pub environment_id: Option<String>,
    pub status: RunStatus,
    pub started_at: i64,
    pub finished_at: Option<i64>,
    pub config: RunConfig,
    pub summary: RunSummary,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RunResult {
    pub id: String,
    pub iteration: u32,
    /// Position of the request within the run's request list.
    pub index: u32,
    pub request_id: String,
    pub name: String,
    pub method: String,
    pub url: String,
    pub started_at: i64,
    pub status: Option<u32>,
    pub error: Option<String>,
    pub timing: Option<Timing>,
    pub body_size: Option<u64>,
    pub assertions: Vec<AssertionResult>,
    pub extracted: Vec<Extracted>,
    pub passed: bool,
    pub body_excerpt: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "type", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum RunEvent {
    Started { run: Run },
    Result { run_id: String, result: RunResult, summary: RunSummary },
    Finished { run: Run },
}

fn s(e: impl std::fmt::Display) -> String {
    e.to_string()
}

/// Nearest-rank percentile of an ascending slice.
pub fn percentile(sorted: &[f64], p: f64) -> f64 {
    if sorted.is_empty() {
        return 0.0;
    }
    let rank = ((p / 100.0) * sorted.len() as f64).ceil() as usize;
    sorted[rank.clamp(1, sorted.len()) - 1]
}

pub fn summarize(results: &[RunResult], planned: u32, duration_ms: f64) -> RunSummary {
    let mut times: Vec<f64> = results.iter().filter_map(|r| r.timing.as_ref().map(|t| t.total)).collect();
    times.sort_by(f64::total_cmp);
    let count = |f: &dyn Fn(&RunResult) -> bool| results.iter().filter(|r| f(r)).count() as u32;
    let assertions = |passed: bool| results.iter().flat_map(|r| &r.assertions).filter(|a| a.passed == passed).count() as u32;
    RunSummary {
        planned,
        executed: results.len() as u32,
        passed: count(&|r| r.passed),
        failed: count(&|r| !r.passed),
        errors: count(&|r| r.error.is_some()),
        assertions_passed: assertions(true),
        assertions_failed: assertions(false),
        avg_ms: if times.is_empty() { 0.0 } else { times.iter().sum::<f64>() / times.len() as f64 },
        min_ms: times.first().copied().unwrap_or(0.0),
        max_ms: times.last().copied().unwrap_or(0.0),
        p50_ms: percentile(&times, 50.0),
        p95_ms: percentile(&times, 95.0),
        p99_ms: percentile(&times, 99.0),
        duration_ms,
    }
}

/* ---------- Persistence ---------- */

fn save_run(conn: &Connection, run: &Run) -> rusqlite::Result<()> {
    conn.execute(
        "INSERT INTO runs (id, target_id, name, environment_id, status, started_at, finished_at, config, summary)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
         ON CONFLICT (id) DO UPDATE SET status = excluded.status, finished_at = excluded.finished_at, summary = excluded.summary",
        params![
            run.id,
            run.target_id,
            run.name,
            run.environment_id,
            run.status.as_str(),
            run.started_at,
            run.finished_at,
            serde_json::to_string(&run.config).unwrap_or_default(),
            serde_json::to_string(&run.summary).unwrap_or_default(),
        ],
    )?;
    Ok(())
}

pub fn list_runs(conn: &Connection, limit: u32) -> rusqlite::Result<Vec<Run>> {
    let mut stmt = conn.prepare(
        "SELECT id, target_id, name, environment_id, status, started_at, finished_at, config, summary
         FROM runs ORDER BY started_at DESC LIMIT ?1",
    )?;
    let rows = stmt.query_map([limit], |r| {
        let status: String = r.get(4)?;
        let config: String = r.get(7)?;
        let summary: String = r.get(8)?;
        Ok(Run {
            id: r.get(0)?,
            target_id: r.get::<_, Option<String>>(1)?.unwrap_or_default(),
            name: r.get(2)?,
            environment_id: r.get(3)?,
            status: RunStatus::parse(&status),
            started_at: r.get(5)?,
            finished_at: r.get(6)?,
            config: serde_json::from_str(&config).unwrap_or_default(),
            summary: serde_json::from_str(&summary).unwrap_or_default(),
        })
    })?;
    rows.collect()
}

pub fn run_results(conn: &Connection, run_id: &str) -> rusqlite::Result<Vec<RunResult>> {
    let mut stmt = conn.prepare("SELECT result_json FROM executions WHERE run_id = ?1 AND result_json IS NOT NULL")?;
    let mut results: Vec<RunResult> = stmt
        .query_map([run_id], |r| r.get::<_, String>(0))?
        .filter_map(|json| json.ok().and_then(|j| serde_json::from_str(&j).ok()))
        .collect();
    results.sort_by_key(|r| (r.iteration, r.index, r.started_at));
    Ok(results)
}

pub fn delete_run(conn: &Connection, run_id: &str) -> rusqlite::Result<()> {
    conn.execute("DELETE FROM runs WHERE id = ?1", [run_id])?;
    Ok(())
}

/// Marks runs left in the running state by a previous session as interrupted.
pub fn mark_interrupted(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute("UPDATE runs SET status = 'interrupted', finished_at = started_at WHERE status = 'running'", [])?;
    Ok(())
}

/* ---------- Execution ---------- */

/// Validates the config, resolves the request list and records the run as started.
pub fn create_run(conn: &Connection, mut config: RunConfig) -> Result<(Run, Vec<Node>), String> {
    let target = workspace::get_node(conn, &config.target_id).map_err(s)?.ok_or("Run target not found")?;
    let mut requests = workspace::requests_under(conn, &target.id).map_err(s)?;
    if let Some(ids) = &config.request_ids {
        requests.retain(|n| ids.contains(&n.id));
    }
    if requests.is_empty() {
        return Err("Nothing to run: no requests selected".into());
    }
    config.iterations = if config.data.is_empty() { config.iterations.max(1) } else { config.data.len() as u32 };
    config.concurrency = config.concurrency.max(1);

    let run = Run {
        id: workspace::new_id(),
        target_id: target.id,
        name: target.name,
        environment_id: config.environment_id.clone(),
        status: RunStatus::Running,
        started_at: db::now_ms(),
        finished_at: None,
        summary: RunSummary { planned: requests.len() as u32 * config.iterations, ..Default::default() },
        config,
    };
    save_run(conn, &run).map_err(s)?;
    Ok((run, requests))
}

struct Context<'a> {
    db: &'a Mutex<Connection>,
    run: &'a Run,
    cancel: Arc<AtomicBool>,
    /// Variables extracted so far in this run; they override every other scope.
    vars: Mutex<HashMap<String, String>>,
}

fn sleep_unless_cancelled(ms: u64, cancel: &AtomicBool) {
    let deadline = Instant::now() + Duration::from_millis(ms);
    while !cancel.load(Ordering::Relaxed) {
        let left = deadline.saturating_duration_since(Instant::now());
        if left.is_zero() {
            break;
        }
        std::thread::sleep(left.min(Duration::from_millis(50)));
    }
}

fn excerpt(body: &str) -> String {
    match body.char_indices().nth(BODY_EXCERPT_CHARS) {
        Some((at, _)) => format!("{}…", &body[..at]),
        None => body.to_string(),
    }
}

/// Returns `None` when the request was aborted by cancelling the run; such calls are not recorded.
fn run_one(ctx: &Context, node: &Node, draft: &RequestDraft, index: usize, iteration: u32, data_row: &HashMap<String, String>) -> Option<RunResult> {
    let id = workspace::new_id();
    let mut result = RunResult {
        id: id.clone(),
        iteration,
        index: index as u32,
        request_id: node.id.clone(),
        name: node.name.clone(),
        method: if draft.method.trim().is_empty() { "GET".into() } else { draft.method.to_ascii_uppercase() },
        url: draft.url.clone(),
        started_at: db::now_ms(),
        status: None,
        error: None,
        timing: None,
        body_size: None,
        assertions: vec![],
        extracted: vec![],
        passed: false,
        body_excerpt: None,
    };

    let prepared = {
        let conn = ctx.db.lock().unwrap();
        resolve::build_scope(&conn, Some(&node.id), ctx.run.environment_id.as_deref()).map_err(s).and_then(|mut scope| {
            scope.vars.extend(data_row.clone());
            scope.vars.extend(ctx.vars.lock().unwrap().clone());
            let request = resolve::prepare(draft, &scope, &id)?;
            let jar = if request.settings.use_cookie_jar { jar::load_lines(&conn).map_err(s)? } else { vec![] };
            Ok((request, jar, scope.vars))
        })
    };

    let (request, outcome, vars) = match prepared {
        Ok((request, jar_before, vars)) => {
            result.url = request.url.clone();
            let outcome = engine::execute(&request, ctx.cancel.clone(), &jar_before).map(|(res, jar_after)| (res, jar_before, jar_after));
            if outcome.is_err() && ctx.cancel.load(Ordering::Relaxed) {
                return None;
            }
            (request, outcome, vars)
        }
        Err(err) => {
            let placeholder = HttpRequest {
                id: id.clone(),
                method: result.method.clone(),
                url: draft.url.clone(),
                headers: vec![],
                cookies: vec![],
                body: RequestBody::None,
                settings: draft.settings.clone(),
            };
            (placeholder, Err(err), HashMap::new())
        }
    };

    let mut conn = ctx.db.lock().unwrap();
    let response = outcome.map(|(response, jar_before, jar_after)| {
        if let Some(after) = jar_after
            && let Err(err) = jar::apply(&mut conn, &jar_before, &after)
        {
            eprintln!("failed to update cookie jar: {err}");
        }
        response
    });

    match &response {
        Ok(res) => {
            let report = checks::evaluate(&draft.assertions, &draft.extractors, res, &vars);
            let mut run_vars = ctx.vars.lock().unwrap();
            for e in &report.extracted {
                if let Some(value) = &e.value {
                    run_vars.insert(e.name.clone(), value.clone());
                }
            }
            // Without assertions, an error status is the only failure signal.
            result.passed = if report.assertions.is_empty() { res.status < 400 } else { report.passed() };
            result.status = Some(res.status);
            result.timing = Some(res.timing.clone());
            result.body_size = Some(res.body_size);
            result.body_excerpt = (!res.body_is_binary).then(|| excerpt(&res.body));
            result.assertions = report.assertions;
            result.extracted = report.extracted;
        }
        Err(err) => result.error = Some(err.clone()),
    }

    let link = RunLink { run_id: &ctx.run.id, iteration, result_json: serde_json::to_string(&result).unwrap_or_default() };
    if let Err(err) = db::record_execution(&conn, &request, Some(&node.id), &response, Some(link)) {
        eprintln!("failed to record run execution: {err}");
    }
    Some(result)
}

/// Runs to completion (or cancellation) on the calling thread, emitting progress events.
pub fn execute_run(db: &Mutex<Connection>, mut run: Run, requests: Vec<Node>, cancel: Arc<AtomicBool>, emit: &(dyn Fn(RunEvent) + Sync)) -> Run {
    emit(RunEvent::Started { run: run.clone() });
    let started = Instant::now();
    let config = run.config.clone();
    let planned = run.summary.planned;
    let drafts: Vec<(Node, RequestDraft)> = requests
        .into_iter()
        .map(|n| {
            let draft = serde_json::from_value(n.data.clone()).unwrap_or_default();
            (n, draft)
        })
        .collect();

    let halted = AtomicBool::new(false);
    let results: Mutex<Vec<RunResult>> = Mutex::new(Vec::new());
    {
        let ctx = Context { db, run: &run, cancel: cancel.clone(), vars: Mutex::new(HashMap::new()) };
        for iteration in 0..config.iterations {
            if cancel.load(Ordering::Relaxed) || halted.load(Ordering::Relaxed) {
                break;
            }
            let data_row = config.data.get(iteration as usize).cloned().unwrap_or_default();
            let queue = Mutex::new((0..drafts.len()).collect::<VecDeque<_>>());
            let last_iteration = iteration + 1 == config.iterations;
            let workers = (config.concurrency as usize).min(drafts.len());
            std::thread::scope(|scope| {
                for _ in 0..workers {
                    scope.spawn(|| {
                        loop {
                            if cancel.load(Ordering::Relaxed) || halted.load(Ordering::Relaxed) {
                                break;
                            }
                            let Some(index) = queue.lock().unwrap().pop_front() else { break };
                            let (node, draft) = &drafts[index];
                            let Some(result) = run_one(&ctx, node, draft, index, iteration, &data_row) else { break };
                            if !result.passed && config.stop_on_failure {
                                halted.store(true, Ordering::Relaxed);
                            }
                            {
                                let mut all = results.lock().unwrap();
                                all.push(result.clone());
                                let summary = summarize(&all, planned, started.elapsed().as_secs_f64() * 1000.0);
                                emit(RunEvent::Result { run_id: run.id.clone(), result, summary });
                            }
                            let more = !(last_iteration && queue.lock().unwrap().is_empty());
                            if config.delay_ms > 0 && more {
                                sleep_unless_cancelled(config.delay_ms, &cancel);
                            }
                        }
                    });
                }
            });
        }
    }

    run.status = if cancel.load(Ordering::Relaxed) {
        RunStatus::Cancelled
    } else if halted.load(Ordering::Relaxed) {
        RunStatus::Stopped
    } else {
        RunStatus::Completed
    };
    run.finished_at = Some(db::now_ms());
    run.summary = summarize(&results.lock().unwrap(), planned, started.elapsed().as_secs_f64() * 1000.0);
    if let Err(err) = save_run(&db.lock().unwrap(), &run) {
        eprintln!("failed to save run: {err}");
    }
    emit(RunEvent::Finished { run: run.clone() });
    run
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::workspace::{ImportNode, import_nodes};
    use serde_json::json;
    use std::io::{BufRead, BufReader, Read, Write};
    use std::net::TcpListener;
    use std::thread;

    /// Serves `count` connections; `handler(request_line, headers)` returns (status, JSON body).
    fn serve(count: usize, handler: impl Fn(&str, &str) -> (u16, String) + Send + 'static) -> String {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        thread::spawn(move || {
            for _ in 0..count {
                let (mut stream, _) = listener.accept().unwrap();
                let mut reader = BufReader::new(stream.try_clone().unwrap());
                let mut request_line = String::new();
                reader.read_line(&mut request_line).unwrap();
                let mut headers = String::new();
                let mut content_length = 0usize;
                loop {
                    let mut line = String::new();
                    reader.read_line(&mut line).unwrap();
                    if line == "\r\n" || line.is_empty() {
                        break;
                    }
                    if let Some(v) = line.to_ascii_lowercase().strip_prefix("content-length:") {
                        content_length = v.trim().parse().unwrap();
                    }
                    headers.push_str(&line);
                }
                let mut body = vec![0u8; content_length];
                reader.read_exact(&mut body).unwrap();
                let (status, payload) = handler(request_line.trim(), &headers);
                write!(
                    stream,
                    "HTTP/1.1 {status} X\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{payload}",
                    payload.len()
                )
                .unwrap();
            }
        });
        format!("http://{addr}")
    }

    fn setup(base: &str, requests: serde_json::Value) -> (Mutex<Connection>, String) {
        let mut conn = db::open_in_memory().unwrap();
        let tree: Vec<ImportNode> = serde_json::from_value(json!([{
            "kind": "collection", "name": "Suite",
            "data": {"variables": [{"key": "base", "value": base, "enabled": true}]},
            "children": requests
        }]))
        .unwrap();
        let id = import_nodes(&mut conn, None, &tree).unwrap().remove(0);
        (Mutex::new(conn), id)
    }

    fn run_collecting(db: &Mutex<Connection>, config: RunConfig) -> (Run, Vec<RunEvent>) {
        let (run, requests) = create_run(&db.lock().unwrap(), config).unwrap();
        let events = Mutex::new(Vec::new());
        let run = execute_run(db, run, requests, Arc::new(AtomicBool::new(false)), &|e| events.lock().unwrap().push(e));
        (run, events.into_inner().unwrap())
    }

    #[test]
    fn chains_variables_across_requests_and_iterations() {
        let base = serve(4, |line, headers| {
            if line.starts_with("POST /login") {
                (200, r#"{"token": "tok-1"}"#.into())
            } else {
                let auth = headers.lines().find_map(|l| l.strip_prefix("Authorization: ")).unwrap_or("").trim().to_string();
                let path = line.split(' ').nth(1).unwrap_or("").to_string();
                (200, json!({"auth": auth, "path": path}).to_string())
            }
        });
        let (db, target) = setup(
            &base,
            json!([
                {"kind": "request", "name": "Login", "data": {
                    "method": "POST", "url": "{{base}}/login",
                    "assertions": [{"source": "status", "op": "eq", "expected": "200"}],
                    "extractors": [{"name": "token", "source": "jsonBody", "path": "token"}]
                }},
                {"kind": "request", "name": "Me", "data": {
                    "method": "GET", "url": "{{base}}/users/{{user}}",
                    "headers": [{"key": "Authorization", "value": "Bearer {{token}}", "enabled": true}],
                    "assertions": [
                        {"source": "jsonBody", "path": "auth", "op": "eq", "expected": "Bearer tok-1"},
                        {"source": "jsonBody", "path": "path", "op": "contains", "expected": "{{user}}"}
                    ]
                }}
            ]),
        );
        let data = vec![HashMap::from([("user".into(), "alice".into())]), HashMap::from([("user".into(), "bob".into())])];
        let (run, events) = run_collecting(&db, RunConfig { target_id: target, iterations: 9, data, ..Default::default() });

        assert_eq!(run.status, RunStatus::Completed);
        assert_eq!(run.config.iterations, 2);
        let s = &run.summary;
        assert_eq!((s.planned, s.executed, s.passed, s.failed, s.assertions_passed, s.assertions_failed), (4, 4, 4, 0, 6, 0));
        assert!(matches!(events.first(), Some(RunEvent::Started { .. })));
        assert!(matches!(events.last(), Some(RunEvent::Finished { .. })));
        assert_eq!(events.len(), 6);

        let conn = db.lock().unwrap();
        let results = run_results(&conn, &run.id).unwrap();
        let urls: Vec<_> = results.iter().map(|r| (r.iteration, r.name.as_str(), r.url.replace(&base, ""))).collect();
        assert_eq!(urls, [(0, "Login", "/login".into()), (0, "Me", "/users/alice".into()), (1, "Login", "/login".into()), (1, "Me", "/users/bob".into())]);
        assert_eq!(results[0].extracted[0].value.as_deref(), Some("tok-1"));
        assert!(results[1].body_excerpt.as_deref().unwrap().contains("Bearer tok-1"));

        let runs = list_runs(&conn, 10).unwrap();
        assert_eq!(runs.len(), 1);
        assert_eq!(runs[0].status, RunStatus::Completed);
        assert_eq!(runs[0].summary.passed, 4);
        assert!(db::list_history(&conn, 10).unwrap().is_empty(), "run executions stay out of history");

        delete_run(&conn, &run.id).unwrap();
        assert!(run_results(&conn, &run.id).unwrap().is_empty());
    }

    #[test]
    fn stops_on_failure_and_reports_errors() {
        let base = serve(1, |_, _| (500, "{}".into()));
        let (db, target) = setup(
            &base,
            json!([
                {"kind": "request", "name": "Broken", "data": {"url": "{{base}}/x"}},
                {"kind": "request", "name": "Never", "data": {"url": "{{base}}/y"}}
            ]),
        );
        let (run, _) = run_collecting(&db, RunConfig { target_id: target.clone(), iterations: 3, stop_on_failure: true, ..Default::default() });
        assert_eq!(run.status, RunStatus::Stopped);
        assert_eq!((run.summary.planned, run.summary.executed, run.summary.failed), (6, 1, 1));

        let (db, target) = setup("", json!([{"kind": "request", "name": "Unresolved", "data": {"url": "{{nope}}/x"}}]));
        let (run, _) = run_collecting(&db, RunConfig { target_id: target, ..Default::default() });
        assert_eq!(run.status, RunStatus::Completed);
        assert_eq!((run.summary.errors, run.summary.failed), (1, 1));
        let results = run_results(&db.lock().unwrap(), &run.id).unwrap();
        assert!(results[0].error.as_deref().unwrap().contains("{{nope}}"));
    }

    #[test]
    fn runs_in_parallel_and_filters_requests() {
        let base = serve(3, |_, _| (200, "{}".into()));
        let (db, target) = setup(
            &base,
            json!([
                {"kind": "request", "name": "A", "data": {"url": "{{base}}/a"}},
                {"kind": "request", "name": "B", "data": {"url": "{{base}}/b"}},
                {"kind": "request", "name": "C", "data": {"url": "{{base}}/c"}},
                {"kind": "request", "name": "Skipped", "data": {"url": "{{base}}/skip"}}
            ]),
        );
        let ids: Vec<String> = workspace::requests_under(&db.lock().unwrap(), &target).unwrap().into_iter().filter(|n| n.name != "Skipped").map(|n| n.id).collect();
        let (run, _) = run_collecting(&db, RunConfig { target_id: target, concurrency: 3, request_ids: Some(ids), ..Default::default() });
        assert_eq!(run.status, RunStatus::Completed);
        assert_eq!((run.summary.planned, run.summary.passed), (3, 3));
        let names: Vec<_> = run_results(&db.lock().unwrap(), &run.id).unwrap().into_iter().map(|r| r.name).collect();
        assert_eq!(names, ["A", "B", "C"]);
    }

    #[test]
    fn cancel_and_interrupt() {
        let (db, target) = setup("http://127.0.0.1:9", json!([{"kind": "request", "name": "A", "data": {"url": "{{base}}/a"}}]));
        let (run, requests) = create_run(&db.lock().unwrap(), RunConfig { target_id: target.clone(), ..Default::default() }).unwrap();
        let run = execute_run(&db, run, requests, Arc::new(AtomicBool::new(true)), &|_| {});
        assert_eq!(run.status, RunStatus::Cancelled);
        assert_eq!(run.summary.executed, 0);

        let (left_running, _) = create_run(&db.lock().unwrap(), RunConfig { target_id: target, ..Default::default() }).unwrap();
        let conn = db.lock().unwrap();
        mark_interrupted(&conn).unwrap();
        let status = list_runs(&conn, 10).unwrap().into_iter().find(|r| r.id == left_running.id).unwrap().status;
        assert_eq!(status, RunStatus::Interrupted);
        assert!(create_run(&conn, RunConfig { target_id: "missing".into(), ..Default::default() }).is_err());
    }

    #[test]
    fn cancelled_in_flight_requests_are_not_recorded() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let (db, target) = setup(&base, json!([{"kind": "request", "name": "Hang", "data": {"url": "{{base}}/hang"}}]));
        let (run, requests) = create_run(&db.lock().unwrap(), RunConfig { target_id: target, ..Default::default() }).unwrap();
        let cancel = Arc::new(AtomicBool::new(false));
        let flag = cancel.clone();
        thread::spawn(move || {
            let _held = listener.accept().unwrap();
            flag.store(true, Ordering::Relaxed);
            thread::sleep(Duration::from_secs(2));
        });
        let run = execute_run(&db, run, requests, cancel, &|_| {});
        assert_eq!(run.status, RunStatus::Cancelled);
        assert_eq!(run.summary.executed, 0);
        assert!(run_results(&db.lock().unwrap(), &run.id).unwrap().is_empty());
    }

    #[test]
    fn computes_percentiles() {
        let sorted: Vec<f64> = (1..=100).map(f64::from).collect();
        assert_eq!(percentile(&sorted, 50.0), 50.0);
        assert_eq!(percentile(&sorted, 95.0), 95.0);
        assert_eq!(percentile(&sorted, 99.0), 99.0);
        assert_eq!(percentile(&[7.0], 95.0), 7.0);
        assert_eq!(percentile(&[], 50.0), 0.0);
    }
}
