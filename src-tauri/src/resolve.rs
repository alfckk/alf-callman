use std::collections::HashMap;
use std::time::{SystemTime, UNIX_EPOCH};

use rusqlite::Connection;
use serde::Deserialize;

use crate::checks::{Assertion, Extractor};
use crate::engine::{FormField, HttpRequest, KeyValue, RequestBody, RequestSettings};
use crate::workspace::{self, GLOBALS_ID, NodeKind};

/// A key/value row as stored by the editor (params, headers, variables, form fields).
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Row {
    pub key: String,
    pub value: String,
    pub enabled: bool,
    pub is_file: bool,
}

impl Default for Row {
    fn default() -> Self {
        Self { key: String::new(), value: String::new(), enabled: true, is_file: false }
    }
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct DraftBody {
    pub mode: String,
    pub raw_type: String,
    pub raw: String,
    pub url_encoded: Vec<Row>,
    pub form_data: Vec<Row>,
    pub binary_path: String,
}

impl Default for DraftBody {
    fn default() -> Self {
        Self {
            mode: "none".into(),
            raw_type: "json".into(),
            raw: String::new(),
            url_encoded: vec![],
            form_data: vec![],
            binary_path: String::new(),
        }
    }
}

/// The editor's request shape, as stored in request nodes.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct RequestDraft {
    pub method: String,
    pub url: String,
    pub headers: Vec<Row>,
    pub cookies: Vec<Row>,
    pub body: DraftBody,
    pub settings: RequestSettings,
    pub assertions: Vec<Assertion>,
    pub extractors: Vec<Extractor>,
}

/// Shared settings stored on collections and folders.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct GroupData {
    pub headers: Vec<Row>,
    pub variables: Vec<Row>,
    /// Prefixed onto request paths that start with `/`, and exposed as `{{baseUrl}}`.
    pub base_url: String,
}

#[derive(Debug, Default)]
pub struct Scope {
    pub vars: HashMap<String, String>,
    /// Headers inherited from collections/folders, outermost first.
    pub headers: Vec<Row>,
}

fn insert_rows(vars: &mut HashMap<String, String>, rows: &[Row]) {
    for r in rows.iter().filter(|r| r.enabled && !r.key.trim().is_empty()) {
        vars.insert(r.key.trim().to_string(), r.value.clone());
    }
}

/// Builds the variable scope. Precedence (lowest to highest): globals, collection and folders
/// (outermost first), then the active environment.
pub fn build_scope(conn: &Connection, node_id: Option<&str>, environment_id: Option<&str>) -> rusqlite::Result<Scope> {
    let mut scope = Scope::default();
    let env_rows = |id: &str| -> rusqlite::Result<Vec<Row>> {
        Ok(workspace::get_environment(conn, id)?
            .and_then(|e| serde_json::from_value(e.variables).ok())
            .unwrap_or_default())
    };
    insert_rows(&mut scope.vars, &env_rows(GLOBALS_ID)?);

    if let Some(id) = node_id {
        for group in workspace::ancestry(conn, id)?.iter().rev().filter(|n| n.kind != NodeKind::Request) {
            let data: GroupData = serde_json::from_value(group.data.clone()).unwrap_or_default();
            insert_rows(&mut scope.vars, &data.variables);
            // The dedicated field wins over a variable of the same name at this level.
            let base = data.base_url.trim();
            if !base.is_empty() {
                scope.vars.insert("baseUrl".to_string(), base.to_string());
            }
            scope.headers.extend(data.headers.into_iter().filter(|h| h.enabled && !h.key.trim().is_empty()));
        }
    }

    if let Some(env) = environment_id.filter(|id| *id != GLOBALS_ID) {
        insert_rows(&mut scope.vars, &env_rows(env)?);
    }
    Ok(scope)
}

fn dynamic_variable(name: &str) -> Option<String> {
    let now = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default();
    match name {
        "$guid" | "$uuid" | "$randomUUID" => Some(uuid::Uuid::new_v4().to_string()),
        "$timestamp" => Some(now.as_secs().to_string()),
        "$timestampMs" => Some(now.as_millis().to_string()),
        "$randomInt" => Some((uuid::Uuid::new_v4().as_u128() % 1000).to_string()),
        _ => None,
    }
}

fn substitute_once(input: &str, vars: &HashMap<String, String>) -> String {
    let mut out = String::with_capacity(input.len());
    let mut rest = input;
    while let Some(start) = rest.find("{{") {
        out.push_str(&rest[..start]);
        let after = &rest[start + 2..];
        match after.find("}}") {
            Some(end) => {
                let name = after[..end].trim();
                match vars.get(name).cloned().or_else(|| dynamic_variable(name)) {
                    Some(value) => out.push_str(&value),
                    None => out.push_str(&rest[start..start + 2 + end + 2]),
                }
                rest = &after[end + 2..];
            }
            None => {
                out.push_str(&rest[start..]);
                rest = "";
            }
        }
    }
    out.push_str(rest);
    out
}

/// `baseUrl`, then `base_url`, then `base`. Empty values are skipped.
fn effective_base(vars: &HashMap<String, String>) -> Option<&str> {
    ["baseUrl", "base_url", "base"].iter().find_map(|key| {
        vars.get(*key).map(|v| v.trim().trim_end_matches('/')).filter(|v| !v.is_empty())
    })
}

/// Prefixes a collection or folder base URL onto a path. Absolute URLs and unresolved
/// `{{variables}}` are left alone.
fn join_base(url: &str, vars: &HashMap<String, String>) -> String {
    let Some(base) = effective_base(vars) else { return url.to_string() };
    let path = url.trim();
    if path.starts_with('/') && !path.starts_with("//") && !path.contains("{{") {
        format!("{base}{path}")
    } else {
        url.to_string()
    }
}

/// Replaces `{{name}}` references; values may reference other variables (bounded depth).
/// Unknown variables are left untouched.
pub fn substitute(input: &str, vars: &HashMap<String, String>) -> String {
    let mut current = input.to_string();
    for _ in 0..5 {
        if !current.contains("{{") {
            break;
        }
        let next = substitute_once(&current, vars);
        if next == current {
            break;
        }
        current = next;
    }
    current
}

fn unresolved(input: &str) -> Option<&str> {
    let start = input.find("{{")?;
    let end = input[start..].find("}}")?;
    Some(&input[start..start + end + 2])
}

fn kv(rows: &[Row], vars: &HashMap<String, String>) -> Vec<KeyValue> {
    rows.iter()
        .filter(|r| !r.key.trim().is_empty())
        .map(|r| KeyValue { key: substitute(&r.key, vars), value: substitute(&r.value, vars), enabled: r.enabled })
        .collect()
}

fn raw_content_type(raw_type: &str) -> &'static str {
    match raw_type {
        "json" => "application/json",
        "xml" => "application/xml",
        "html" => "text/html",
        "javascript" => "application/javascript",
        _ => "text/plain",
    }
}

/// Resolves variables and inherited headers into a request the engine can execute.
pub fn prepare(draft: &RequestDraft, scope: &Scope, execution_id: &str) -> Result<HttpRequest, String> {
    let vars = &scope.vars;
    let url = join_base(&substitute(&draft.url, vars), vars);
    if let Some(name) = unresolved(&url) {
        return Err(format!("Unresolved variable {name} in URL"));
    }

    let own = kv(&draft.headers, vars);
    let mut headers: Vec<KeyValue> = kv(&scope.headers, vars)
        .into_iter()
        .filter(|inherited| !own.iter().any(|h| h.enabled && h.key.eq_ignore_ascii_case(&inherited.key)))
        .collect();
    headers.extend(own);

    let body = match draft.body.mode.as_str() {
        "raw" => RequestBody::Raw {
            content_type: raw_content_type(&draft.body.raw_type).into(),
            text: substitute(&draft.body.raw, vars),
        },
        "url-encoded" => RequestBody::UrlEncoded { fields: kv(&draft.body.url_encoded, vars) },
        "form-data" => RequestBody::FormData {
            fields: draft
                .body
                .form_data
                .iter()
                .filter(|r| !r.key.trim().is_empty())
                .map(|r| FormField {
                    key: substitute(&r.key, vars),
                    value: substitute(&r.value, vars),
                    enabled: r.enabled,
                    is_file: r.is_file,
                })
                .collect(),
        },
        "binary" => RequestBody::Binary { path: substitute(&draft.body.binary_path, vars) },
        _ => RequestBody::None,
    };

    Ok(HttpRequest {
        id: execution_id.to_string(),
        method: if draft.method.trim().is_empty() { "GET".into() } else { draft.method.clone() },
        url,
        headers,
        cookies: kv(&draft.cookies, vars),
        body,
        settings: draft.settings.clone(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db;
    use crate::workspace::{Environment, create_node, save_environment};
    use serde_json::json;

    fn vars(pairs: &[(&str, &str)]) -> HashMap<String, String> {
        pairs.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect()
    }

    #[test]
    fn substitutes_nested_unknown_and_dynamic() {
        let v = vars(&[("host", "api.{{domain}}"), ("domain", "example.com"), ("loop", "{{loop}}")]);
        assert_eq!(substitute("https://{{ host }}/x", &v), "https://api.example.com/x");
        assert_eq!(substitute("{{missing}} and {{", &v), "{{missing}} and {{");
        assert_eq!(substitute("{{loop}}", &v), "{{loop}}");
        assert_eq!(substitute("{{$guid}}", &v).len(), 36);
        assert!(substitute("{{$timestamp}}", &v).parse::<u64>().is_ok());
    }

    #[test]
    fn scope_precedence_and_inherited_headers() {
        let conn = db::open_in_memory().unwrap();
        let row = |k: &str, v: &str| json!({"key": k, "value": v, "enabled": true});
        save_environment(&conn, &Environment { id: GLOBALS_ID.into(), name: "Globals".into(), sort: 0, variables: json!([row("a", "global"), row("g", "only-global")]) }).unwrap();
        let env = save_environment(&conn, &Environment { id: String::new(), name: "Dev".into(), sort: 0, variables: json!([row("a", "env")]) }).unwrap();
        let col = create_node(&conn, None, NodeKind::Collection, "C", &json!({
            "variables": [row("a", "collection"), row("b", "collection")],
            "headers": [row("X-Team", "core"), row("Accept", "text/plain")]
        })).unwrap();
        let folder = create_node(&conn, Some(&col.id), NodeKind::Folder, "F", &json!({
            "variables": [row("b", "folder")], "headers": [row("X-Folder", "{{b}}")]
        })).unwrap();
        let req = create_node(&conn, Some(&folder.id), NodeKind::Request, "R", &json!({})).unwrap();

        let scope = build_scope(&conn, Some(&req.id), Some(&env.id)).unwrap();
        assert_eq!(scope.vars["a"], "env");
        assert_eq!(scope.vars["b"], "folder");
        assert_eq!(scope.vars["g"], "only-global");

        let draft: RequestDraft = serde_json::from_value(json!({
            "method": "POST",
            "url": "https://{{g}}.test/{{a}}",
            "headers": [row("accept", "application/json")],
            "body": {"mode": "raw", "rawType": "json", "raw": "{\"b\":\"{{b}}\"}"}
        })).unwrap();
        let prepared = prepare(&draft, &scope, "exec").unwrap();
        assert_eq!(prepared.url, "https://only-global.test/env");
        let headers: Vec<_> = prepared.headers.iter().map(|h| format!("{}: {}", h.key, h.value)).collect();
        assert_eq!(headers, ["X-Team: core", "X-Folder: folder", "accept: application/json"]);
        match prepared.body {
            RequestBody::Raw { text, content_type } => {
                assert_eq!(text, "{\"b\":\"folder\"}");
                assert_eq!(content_type, "application/json");
            }
            other => panic!("unexpected body {other:?}"),
        }
        assert!(prepared.settings.use_cookie_jar);
    }

    #[test]
    fn base_url_prefixes_paths_and_inner_folders_win() {
        let conn = db::open_in_memory().unwrap();
        let col = create_node(&conn, None, NodeKind::Collection, "C", &json!({
            "baseUrl": "https://api.example.com/",
            "variables": [{"key": "base", "value": "https://ignored.example", "enabled": true}]
        })).unwrap();
        let folder = create_node(&conn, Some(&col.id), NodeKind::Folder, "F", &json!({
            "baseUrl": "https://folder.example"
        })).unwrap();
        let req = create_node(&conn, Some(&folder.id), NodeKind::Request, "R", &json!({})).unwrap();
        let scope = build_scope(&conn, Some(&req.id), None).unwrap();
        let draft: RequestDraft = serde_json::from_value(json!({"url": "/users"})).unwrap();
        assert_eq!(prepare(&draft, &scope, "e").unwrap().url, "https://folder.example/users");

        let only_var = create_node(&conn, None, NodeKind::Collection, "V", &json!({
            "variables": [{"key": "base", "value": "https://from-var", "enabled": true}]
        })).unwrap();
        let req2 = create_node(&conn, Some(&only_var.id), NodeKind::Request, "R2", &json!({})).unwrap();
        let scope2 = build_scope(&conn, Some(&req2.id), None).unwrap();
        let absolute: RequestDraft = serde_json::from_value(json!({"url": "{{base}}/x"})).unwrap();
        assert_eq!(prepare(&absolute, &scope2, "e").unwrap().url, "https://from-var/x");
        let relative: RequestDraft = serde_json::from_value(json!({"url": "/v1"})).unwrap();
        assert_eq!(prepare(&relative, &scope2, "e").unwrap().url, "https://from-var/v1");
    }

    #[test]
    fn rejects_unresolved_url_variables() {
        let draft = RequestDraft { url: "{{base}}/x".into(), ..Default::default() };
        let err = prepare(&draft, &Scope::default(), "e").unwrap_err();
        assert!(err.contains("{{base}}"));
    }
}
