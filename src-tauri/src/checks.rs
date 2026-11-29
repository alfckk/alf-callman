//! Assertions and variable extractors evaluated against a response.

use std::cell::OnceCell;
use std::collections::HashMap;

use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::engine::HttpResponse;
use crate::resolve::substitute;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Source {
    #[default]
    Status,
    ResponseTime,
    BodySize,
    Header,
    Cookie,
    JsonBody,
    /// Raw body text; with a path, the path is a regex and its first capture group is used.
    Body,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Op {
    #[default]
    Eq,
    Neq,
    Gt,
    Gte,
    Lt,
    Lte,
    Contains,
    NotContains,
    Exists,
    NotExists,
    Matches,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Assertion {
    pub enabled: bool,
    pub source: Source,
    pub path: String,
    pub op: Op,
    pub expected: String,
}

impl Default for Assertion {
    fn default() -> Self {
        Self { enabled: true, source: Source::Status, path: String::new(), op: Op::Eq, expected: String::new() }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Extractor {
    pub enabled: bool,
    /// Variable the value is stored in.
    pub name: String,
    pub source: Source,
    pub path: String,
}

impl Default for Extractor {
    fn default() -> Self {
        Self { enabled: true, name: String::new(), source: Source::JsonBody, path: String::new() }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AssertionResult {
    pub source: Source,
    pub path: String,
    pub op: Op,
    /// Expected value after variable substitution.
    pub expected: String,
    pub actual: Option<String>,
    pub passed: bool,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Extracted {
    pub name: String,
    /// `None` when nothing matched.
    pub value: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TestReport {
    pub assertions: Vec<AssertionResult>,
    pub extracted: Vec<Extracted>,
}

impl TestReport {
    pub fn passed(&self) -> bool {
        self.assertions.iter().all(|a| a.passed)
    }
}

#[derive(Debug, PartialEq)]
enum Segment {
    Key(String),
    Index(i64),
}

/// Parses paths like `$.data.items[0].id`, `items[-1]`, `["odd key"].x`. The leading `$` is optional.
fn parse_path(path: &str) -> Result<Vec<Segment>, String> {
    let trimmed = path.trim();
    let chars: Vec<char> = trimmed.strip_prefix('$').unwrap_or(trimmed).chars().collect();
    let mut segments = Vec::new();
    let mut i = 0;
    while i < chars.len() {
        match chars[i] {
            '.' => i += 1,
            '[' => {
                let close = chars[i..].iter().position(|c| *c == ']').map(|p| p + i).ok_or_else(|| format!("Unclosed [ in path {path}"))?;
                let inner: String = chars[i + 1..close].iter().collect();
                let inner = inner.trim();
                let quoted = inner.len() >= 2 && (inner.starts_with('"') && inner.ends_with('"') || inner.starts_with('\'') && inner.ends_with('\''));
                segments.push(if quoted {
                    Segment::Key(inner[1..inner.len() - 1].to_string())
                } else if let Ok(n) = inner.parse::<i64>() {
                    Segment::Index(n)
                } else {
                    Segment::Key(inner.to_string())
                });
                i = close + 1;
            }
            _ => {
                let start = i;
                while i < chars.len() && chars[i] != '.' && chars[i] != '[' {
                    i += 1;
                }
                segments.push(Segment::Key(chars[start..i].iter().collect()));
            }
        }
    }
    Ok(segments)
}

/// Looks up a path in a JSON document. A trailing `length` on an array or string yields its length.
pub fn json_path(root: &Value, path: &str) -> Result<Option<Value>, String> {
    let segments = parse_path(path)?;
    let mut current = root;
    for (i, segment) in segments.iter().enumerate() {
        let last = i == segments.len() - 1;
        let next = match (segment, current) {
            (Segment::Key(k), Value::Object(map)) => map.get(k),
            (Segment::Key(k), Value::Array(items)) if k == "length" && last => return Ok(Some(items.len().into())),
            (Segment::Key(k), Value::String(s)) if k == "length" && last => return Ok(Some(s.chars().count().into())),
            (Segment::Index(n), Value::Array(items)) => {
                let index = if *n < 0 { items.len() as i64 + n } else { *n };
                usize::try_from(index).ok().and_then(|i| items.get(i))
            }
            _ => None,
        };
        match next {
            Some(v) => current = v,
            None => return Ok(None),
        }
    }
    Ok(Some(current.clone()))
}

fn display(v: &Value) -> String {
    match v {
        Value::String(s) => s.clone(),
        other => other.to_string(),
    }
}

struct Subject<'a> {
    response: &'a HttpResponse,
    json: OnceCell<Option<Value>>,
}

impl Subject<'_> {
    fn lookup(&self, source: Source, path: &str) -> Result<Option<Value>, String> {
        let res = self.response;
        let path = path.trim();
        Ok(match source {
            Source::Status => Some(res.status.into()),
            Source::ResponseTime => Some(((res.timing.total * 100.0).round() / 100.0).into()),
            Source::BodySize => Some(res.body_size.into()),
            Source::Header => res.headers.iter().find(|h| h.name.eq_ignore_ascii_case(path)).map(|h| h.value.clone().into()),
            Source::Cookie => res.cookies.iter().find(|c| c.name == path).map(|c| c.value.clone().into()),
            Source::JsonBody => {
                let json = self
                    .json
                    .get_or_init(|| if res.body_is_binary { None } else { serde_json::from_str(&res.body).ok() })
                    .as_ref()
                    .ok_or("Response body is not valid JSON")?;
                json_path(json, path)?
            }
            Source::Body if path.is_empty() => Some(res.body.clone().into()),
            Source::Body => {
                let re = Regex::new(path).map_err(|e| format!("Invalid regex: {e}"))?;
                re.captures(&res.body)
                    .and_then(|c| c.get(1).or_else(|| c.get(0)))
                    .map(|m| m.as_str().to_string().into())
            }
        })
    }
}

fn number(s: &str) -> Result<f64, String> {
    s.trim().parse::<f64>().map_err(|_| format!("\"{s}\" is not a number"))
}

fn equals(actual: &Value, shown: &str, expected: &str) -> bool {
    if shown == expected {
        return true;
    }
    if let (Ok(a), Ok(b)) = (shown.trim().parse::<f64>(), expected.trim().parse::<f64>()) {
        return a == b;
    }
    serde_json::from_str::<Value>(expected).is_ok_and(|e| &e == actual)
}

fn compare(op: Op, actual: Option<&Value>, expected: &str) -> Result<bool, String> {
    let present = actual.filter(|v| !v.is_null());
    match op {
        Op::Exists => return Ok(present.is_some()),
        Op::NotExists => return Ok(present.is_none()),
        _ => {}
    }
    let Some(actual) = actual else {
        return Err("Value not found".into());
    };
    let shown = display(actual);
    Ok(match op {
        Op::Eq => equals(actual, &shown, expected),
        Op::Neq => !equals(actual, &shown, expected),
        Op::Gt => number(&shown)? > number(expected)?,
        Op::Gte => number(&shown)? >= number(expected)?,
        Op::Lt => number(&shown)? < number(expected)?,
        Op::Lte => number(&shown)? <= number(expected)?,
        Op::Contains | Op::NotContains => {
            let found = match actual {
                Value::Array(items) => items.iter().any(|v| equals(v, &display(v), expected)),
                _ => shown.contains(expected),
            };
            found == (op == Op::Contains)
        }
        Op::Matches => Regex::new(expected).map_err(|e| format!("Invalid regex: {e}"))?.is_match(&shown),
        Op::Exists | Op::NotExists => unreachable!(),
    })
}

/// Runs enabled assertions and extractors. `vars` resolves `{{name}}` in expected values and paths.
pub fn evaluate(assertions: &[Assertion], extractors: &[Extractor], response: &HttpResponse, vars: &HashMap<String, String>) -> TestReport {
    let subject = Subject { response, json: OnceCell::new() };

    let assertions = assertions
        .iter()
        .filter(|a| a.enabled)
        .map(|a| {
            let path = substitute(&a.path, vars);
            let expected = substitute(&a.expected, vars);
            let (passed, actual, error) = match subject.lookup(a.source, &path) {
                Ok(value) => {
                    let shown = value.as_ref().map(display);
                    match compare(a.op, value.as_ref(), &expected) {
                        Ok(passed) => (passed, shown, None),
                        Err(e) => (false, shown, Some(e)),
                    }
                }
                Err(e) => (false, None, Some(e)),
            };
            AssertionResult { source: a.source, path, op: a.op, expected, actual, passed, error }
        })
        .collect();

    let extracted = extractors
        .iter()
        .filter(|e| e.enabled && !e.name.trim().is_empty())
        .map(|e| Extracted {
            name: e.name.trim().to_string(),
            value: subject.lookup(e.source, &substitute(&e.path, vars)).ok().flatten().filter(|v| !v.is_null()).map(|v| display(&v)),
        })
        .collect();

    TestReport { assertions, extracted }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::{Header, ResponseCookie, Timing};
    use serde_json::json;

    fn response(body: &str) -> HttpResponse {
        HttpResponse {
            status: 201,
            status_text: "Created".into(),
            http_version: "1.1".into(),
            headers: vec![Header { name: "Content-Type".into(), value: "application/json".into() }],
            cookies: vec![ResponseCookie { name: "sid".into(), value: "abc".into(), ..Default::default() }],
            content_type: "application/json".into(),
            body: body.into(),
            body_is_binary: false,
            body_truncated: false,
            body_size: body.len() as u64,
            header_size: 0,
            request_size: 0,
            timing: Timing { total: 123.456, ..Default::default() },
            remote_addr: String::new(),
            final_url: String::new(),
            redirect_count: 0,
        }
    }

    fn assertion(source: Source, path: &str, op: Op, expected: &str) -> Assertion {
        Assertion { enabled: true, source, path: path.into(), op, expected: expected.into() }
    }

    #[test]
    fn parses_and_walks_json_paths() {
        let doc = json!({"data": {"items": [{"id": 1}, {"id": 2}], "odd key": "x", "name": "abc"}});
        assert_eq!(json_path(&doc, "$.data.items[0].id").unwrap(), Some(json!(1)));
        assert_eq!(json_path(&doc, "data.items[-1].id").unwrap(), Some(json!(2)));
        assert_eq!(json_path(&doc, "data[\"odd key\"]").unwrap(), Some(json!("x")));
        assert_eq!(json_path(&doc, "data.items.length").unwrap(), Some(json!(2)));
        assert_eq!(json_path(&doc, "data.name.length").unwrap(), Some(json!(3)));
        assert_eq!(json_path(&doc, "data.missing.id").unwrap(), None);
        assert_eq!(json_path(&doc, "data.items[5]").unwrap(), None);
        assert_eq!(json_path(&doc, "$").unwrap(), Some(doc.clone()));
        assert!(json_path(&doc, "data[0").is_err());
    }

    #[test]
    fn evaluates_assertions() {
        let res = response(r#"{"ok": true, "user": {"id": 42, "roles": ["admin", "dev"]}, "token": null}"#);
        let vars = HashMap::from([("uid".to_string(), "42".to_string())]);
        let cases = [
            (assertion(Source::Status, "", Op::Eq, "201"), true),
            (assertion(Source::Status, "", Op::Lt, "300"), true),
            (assertion(Source::ResponseTime, "", Op::Lt, "100"), false),
            (assertion(Source::Header, "content-type", Op::Contains, "json"), true),
            (assertion(Source::Cookie, "sid", Op::Eq, "abc"), true),
            (assertion(Source::JsonBody, "user.id", Op::Eq, "{{uid}}"), true),
            (assertion(Source::JsonBody, "ok", Op::Eq, "true"), true),
            (assertion(Source::JsonBody, "user.roles", Op::Contains, "admin"), true),
            (assertion(Source::JsonBody, "user.roles", Op::Eq, r#"["admin","dev"]"#), true),
            (assertion(Source::JsonBody, "token", Op::NotExists, ""), true),
            (assertion(Source::JsonBody, "user.email", Op::Exists, ""), false),
            (assertion(Source::JsonBody, "user.email", Op::Eq, "x"), false),
            (assertion(Source::Body, "", Op::Matches, r#""id":\s*\d+"#), true),
            (assertion(Source::Body, r#""id": (\d+)"#, Op::Gte, "40"), true),
        ];
        let (list, expected): (Vec<_>, Vec<_>) = cases.into_iter().unzip();
        let report = evaluate(&list, &[], &res, &vars);
        let passed: Vec<bool> = report.assertions.iter().map(|a| a.passed).collect();
        assert_eq!(passed, expected, "{:#?}", report.assertions);
        assert_eq!(report.assertions[5].expected, "42");
        assert_eq!(report.assertions[11].error.as_deref(), Some("Value not found"));
        assert!(!report.passed());
    }

    #[test]
    fn reports_errors_for_bad_input() {
        let res = response("not json");
        let report = evaluate(
            &[assertion(Source::JsonBody, "a", Op::Eq, "1"), assertion(Source::Status, "", Op::Gt, "abc"), assertion(Source::Body, "", Op::Matches, "(")],
            &[],
            &res,
            &HashMap::new(),
        );
        let errors: Vec<_> = report.assertions.iter().map(|a| a.error.clone().unwrap_or_default()).collect();
        assert_eq!(errors[0], "Response body is not valid JSON");
        assert!(errors[1].contains("not a number"));
        assert!(errors[2].starts_with("Invalid regex"));
    }

    #[test]
    fn extracts_values() {
        let res = response(r#"{"auth": {"token": "t-1"}, "n": 5, "nothing": null}"#);
        let ex = |name: &str, source: Source, path: &str| Extractor { enabled: true, name: name.into(), source, path: path.into() };
        let report = evaluate(
            &[],
            &[
                ex("token", Source::JsonBody, "auth.token"),
                ex("n", Source::JsonBody, "n"),
                ex("ct", Source::Header, "Content-Type"),
                ex("code", Source::Status, ""),
                ex("digit", Source::Body, r#""n": (\d)"#),
                ex("missing", Source::JsonBody, "nothing"),
                ex("  ", Source::Status, ""),
            ],
            &res,
            &HashMap::new(),
        );
        let got: Vec<_> = report.extracted.iter().map(|e| (e.name.as_str(), e.value.as_deref())).collect();
        assert_eq!(
            got,
            [
                ("token", Some("t-1")),
                ("n", Some("5")),
                ("ct", Some("application/json")),
                ("code", Some("201")),
                ("digit", Some("5")),
                ("missing", None),
            ]
        );
    }
}
