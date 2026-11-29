//! Simple load test: sends one request repeatedly from a pool of concurrent workers.

use std::collections::{BTreeMap, HashMap};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};

use crate::checks;
use crate::db;
use crate::engine;
use crate::resolve::{self, RequestDraft, Scope};
use crate::runner::percentile;
use crate::workspace;

pub const MAX_CONCURRENCY: u32 = 200;
const MAX_DURATION_SECS: u32 = 3600;
const MAX_REQUESTS: u32 = 1_000_000;
const REPORT_EVERY: Duration = Duration::from_millis(500);
const TOP_ERRORS: usize = 5;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct LoadConfig {
    pub concurrency: u32,
    /// Stop after this many requests; 0 means no limit.
    pub requests: u32,
    /// Stop after this many seconds; 0 means no limit.
    pub duration_secs: u32,
}

impl Default for LoadConfig {
    fn default() -> Self {
        Self { concurrency: 10, requests: 100, duration_secs: 0 }
    }
}

impl LoadConfig {
    pub fn validate(&self) -> Result<(), String> {
        if !(1..=MAX_CONCURRENCY).contains(&self.concurrency) {
            return Err(format!("Concurrency must be between 1 and {MAX_CONCURRENCY}"));
        }
        if self.requests == 0 && self.duration_secs == 0 {
            return Err("Set a request count or a duration".into());
        }
        if self.requests > MAX_REQUESTS || self.duration_secs > MAX_DURATION_SECS {
            return Err(format!("Limits: {MAX_REQUESTS} requests, {MAX_DURATION_SECS} seconds"));
        }
        Ok(())
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum LoadStatus {
    Running,
    Completed,
    Cancelled,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Count {
    pub label: String,
    pub count: u32,
}

/// Requests that completed during one second of the test.
#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Bucket {
    pub second: u32,
    pub requests: u32,
    pub failed: u32,
    pub avg_ms: f64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LoadSnapshot {
    pub id: String,
    pub status: LoadStatus,
    pub started_at: i64,
    pub elapsed_ms: f64,
    pub config: LoadConfig,
    pub completed: u32,
    /// Responses with a passing status (or passing assertions, when the request has any).
    pub succeeded: u32,
    pub failed: u32,
    /// Requests that got no response; included in `failed`.
    pub errors: u32,
    pub rps: f64,
    pub avg_ms: f64,
    pub min_ms: f64,
    pub max_ms: f64,
    pub p50_ms: f64,
    pub p90_ms: f64,
    pub p95_ms: f64,
    pub p99_ms: f64,
    pub bytes: u64,
    pub status_codes: Vec<Count>,
    pub error_messages: Vec<Count>,
    pub timeline: Vec<Bucket>,
}

enum Sample {
    Response { status: u32, ms: f64, bytes: u64, passed: bool },
    Error(String),
}

#[derive(Default)]
struct Stats {
    latencies: Vec<f64>,
    succeeded: u32,
    failed: u32,
    errors: u32,
    bytes: u64,
    status_codes: BTreeMap<u32, u32>,
    error_messages: HashMap<String, u32>,
    /// Per second: (requests, failed, summed latency of responses, responses).
    timeline: Vec<(u32, u32, f64, u32)>,
}

impl Stats {
    fn record(&mut self, second: usize, sample: Sample) {
        if self.timeline.len() <= second {
            self.timeline.resize(second + 1, (0, 0, 0.0, 0));
        }
        let slot = &mut self.timeline[second];
        slot.0 += 1;
        match sample {
            Sample::Response { status, ms, bytes, passed } => {
                self.latencies.push(ms);
                self.bytes += bytes;
                *self.status_codes.entry(status).or_default() += 1;
                slot.2 += ms;
                slot.3 += 1;
                if passed {
                    self.succeeded += 1;
                } else {
                    self.failed += 1;
                    slot.1 += 1;
                }
            }
            Sample::Error(message) => {
                self.failed += 1;
                self.errors += 1;
                slot.1 += 1;
                *self.error_messages.entry(message).or_default() += 1;
            }
        }
    }

    fn snapshot(&self, id: &str, status: LoadStatus, started_at: i64, elapsed: Duration, config: &LoadConfig) -> LoadSnapshot {
        let mut sorted = self.latencies.clone();
        sorted.sort_by(f64::total_cmp);
        let completed = self.succeeded + self.failed;
        let secs = elapsed.as_secs_f64();
        let mut errors: Vec<Count> = self.error_messages.iter().map(|(label, &count)| Count { label: label.clone(), count }).collect();
        errors.sort_by(|a, b| b.count.cmp(&a.count));
        errors.truncate(TOP_ERRORS);
        let mut status_codes: Vec<Count> = self.status_codes.iter().map(|(code, &count)| Count { label: code.to_string(), count }).collect();
        if self.errors > 0 {
            status_codes.push(Count { label: "Error".into(), count: self.errors });
        }
        LoadSnapshot {
            id: id.to_string(),
            status,
            started_at,
            elapsed_ms: secs * 1000.0,
            config: config.clone(),
            completed,
            succeeded: self.succeeded,
            failed: self.failed,
            errors: self.errors,
            rps: if secs > 0.0 { completed as f64 / secs } else { 0.0 },
            avg_ms: if sorted.is_empty() { 0.0 } else { sorted.iter().sum::<f64>() / sorted.len() as f64 },
            min_ms: sorted.first().copied().unwrap_or(0.0),
            max_ms: sorted.last().copied().unwrap_or(0.0),
            p50_ms: percentile(&sorted, 50.0),
            p90_ms: percentile(&sorted, 90.0),
            p95_ms: percentile(&sorted, 95.0),
            p99_ms: percentile(&sorted, 99.0),
            bytes: self.bytes,
            status_codes,
            error_messages: errors,
            timeline: self
                .timeline
                .iter()
                .enumerate()
                .map(|(i, &(requests, failed, total_ms, responses))| Bucket {
                    second: i as u32,
                    requests,
                    failed,
                    avg_ms: if responses > 0 { total_ms / responses as f64 } else { 0.0 },
                })
                .collect(),
        }
    }
}

fn send_once(draft: &RequestDraft, scope: &Scope, jar: &[String], abort: &Arc<AtomicBool>) -> Option<Sample> {
    let request = match resolve::prepare(draft, scope, &workspace::new_id()) {
        Ok(r) => r,
        Err(err) => return Some(Sample::Error(err)),
    };
    match engine::execute(&request, abort.clone(), jar) {
        Ok((res, _)) => {
            let passed = if draft.assertions.iter().any(|a| a.enabled) {
                checks::evaluate(&draft.assertions, &[], &res, &scope.vars).passed()
            } else {
                res.status < 400
            };
            Some(Sample::Response { status: res.status, ms: res.timing.total, bytes: res.body_size as u64, passed })
        }
        // Aborted by a stop or the time limit: not a result.
        Err(_) if abort.load(Ordering::Relaxed) => None,
        Err(err) => Some(Sample::Error(err)),
    }
}

/// Runs the test to completion on the calling thread. The cookie jar is read-only for the whole test.
pub fn run(
    id: &str,
    draft: &RequestDraft,
    scope: &Scope,
    jar: &[String],
    config: &LoadConfig,
    cancel: &AtomicBool,
    emit: &(dyn Fn(LoadSnapshot) + Sync),
) -> LoadSnapshot {
    let started = Instant::now();
    let started_at = db::now_ms();
    let deadline = (config.duration_secs > 0).then(|| started + Duration::from_secs(config.duration_secs.into()));
    let abort = Arc::new(AtomicBool::new(false));
    let issued = AtomicU64::new(0);
    let stats = Mutex::new(Stats::default());
    let finished = AtomicBool::new(false);

    std::thread::scope(|s| {
        let workers: Vec<_> = (0..config.concurrency)
            .map(|_| {
                s.spawn(|| {
                    while !abort.load(Ordering::Relaxed) {
                        if config.requests > 0 && issued.fetch_add(1, Ordering::Relaxed) >= u64::from(config.requests) {
                            break;
                        }
                        let Some(sample) = send_once(draft, scope, jar, &abort) else { break };
                        stats.lock().unwrap().record(started.elapsed().as_secs() as usize, sample);
                    }
                })
            })
            .collect();

        s.spawn(|| {
            let mut last_report = Instant::now();
            while !finished.load(Ordering::Relaxed) {
                if cancel.load(Ordering::Relaxed) || deadline.is_some_and(|d| Instant::now() >= d) {
                    abort.store(true, Ordering::Relaxed);
                }
                if last_report.elapsed() >= REPORT_EVERY {
                    last_report = Instant::now();
                    emit(stats.lock().unwrap().snapshot(id, LoadStatus::Running, started_at, started.elapsed(), config));
                }
                std::thread::sleep(Duration::from_millis(25));
            }
        });

        for worker in workers {
            let _ = worker.join();
        }
        finished.store(true, Ordering::Relaxed);
    });

    let status = if cancel.load(Ordering::Relaxed) { LoadStatus::Cancelled } else { LoadStatus::Completed };
    stats.into_inner().unwrap().snapshot(id, status, started_at, started.elapsed(), config)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{BufRead, BufReader, Write};
    use std::net::TcpListener;
    use std::thread;

    /// Answers every connection with `status`, one at a time, until the test process exits.
    fn serve(status: u16) -> String {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        thread::spawn(move || {
            for stream in listener.incoming() {
                let Ok(mut stream) = stream else { continue };
                let mut reader = BufReader::new(stream.try_clone().unwrap());
                let mut line = String::new();
                while reader.read_line(&mut line).is_ok_and(|n| n > 2) {
                    line.clear();
                }
                let body = "ok";
                let _ = write!(stream, "HTTP/1.1 {status} X\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len());
            }
        });
        format!("http://{addr}")
    }

    fn draft(url: &str) -> RequestDraft {
        serde_json::from_value(serde_json::json!({ "method": "GET", "url": url })).unwrap()
    }

    #[test]
    fn sends_the_requested_number_of_requests() {
        let base = serve(200);
        let config = LoadConfig { concurrency: 4, requests: 20, duration_secs: 0 };
        let progress = Mutex::new(0);
        let snap = run("t", &draft(&format!("{base}/x")), &Scope::default(), &[], &config, &AtomicBool::new(false), &|_| {
            *progress.lock().unwrap() += 1;
        });
        assert_eq!(snap.status, LoadStatus::Completed);
        assert_eq!((snap.completed, snap.succeeded, snap.failed), (20, 20, 0));
        assert_eq!(snap.status_codes.len(), 1);
        assert_eq!((snap.status_codes[0].label.as_str(), snap.status_codes[0].count), ("200", 20));
        assert_eq!(snap.timeline.iter().map(|b| b.requests).sum::<u32>(), 20);
        assert!(snap.p95_ms >= snap.p50_ms && snap.max_ms >= snap.p99_ms);
    }

    #[test]
    fn counts_error_statuses_and_network_errors_as_failures() {
        let base = serve(503);
        let config = LoadConfig { concurrency: 2, requests: 6, duration_secs: 0 };
        let snap = run("t", &draft(&format!("{base}/x")), &Scope::default(), &[], &config, &AtomicBool::new(false), &|_| {});
        assert_eq!((snap.completed, snap.failed, snap.errors), (6, 6, 0));

        let unresolved = run("t", &draft("{{missing}}/x"), &Scope::default(), &[], &config, &AtomicBool::new(false), &|_| {});
        assert_eq!((unresolved.failed, unresolved.errors), (6, 6));
        assert_eq!(unresolved.error_messages.len(), 1);
    }

    #[test]
    fn stops_on_duration_or_cancel() {
        let base = serve(200);
        let config = LoadConfig { concurrency: 2, requests: 0, duration_secs: 1 };
        let started = Instant::now();
        let snap = run("t", &draft(&format!("{base}/x")), &Scope::default(), &[], &config, &AtomicBool::new(false), &|_| {});
        assert_eq!(snap.status, LoadStatus::Completed);
        assert!(snap.completed > 0);
        assert!(started.elapsed() < Duration::from_secs(3));

        let cancelled = run("t", &draft(&format!("{base}/x")), &Scope::default(), &[], &config, &AtomicBool::new(true), &|_| {});
        assert_eq!(cancelled.status, LoadStatus::Cancelled);
    }

    #[test]
    fn validates_config() {
        assert!(LoadConfig { concurrency: 0, ..Default::default() }.validate().is_err());
        assert!(LoadConfig { requests: 0, duration_secs: 0, ..Default::default() }.validate().is_err());
        assert!(LoadConfig::default().validate().is_ok());
    }
}
