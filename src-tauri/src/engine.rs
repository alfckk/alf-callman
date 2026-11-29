use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use curl::easy::{Easy2, Form, Handler, List, WriteError};
use serde::{Deserialize, Serialize};

/// Response bodies larger than this are truncated in memory; the reported size stays accurate.
const MAX_BODY_BYTES: usize = 20 * 1024 * 1024;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KeyValue {
    pub key: String,
    pub value: String,
    pub enabled: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FormField {
    pub key: String,
    pub value: String,
    pub enabled: bool,
    #[serde(default)]
    pub is_file: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "kebab-case", rename_all_fields = "camelCase")]
pub enum RequestBody {
    None,
    Raw { content_type: String, text: String },
    UrlEncoded { fields: Vec<KeyValue> },
    FormData { fields: Vec<FormField> },
    Binary { path: String },
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RequestSettings {
    pub timeout_ms: u64,
    pub follow_redirects: bool,
    pub verify_ssl: bool,
    #[serde(default = "default_true")]
    pub use_cookie_jar: bool,
}

impl Default for RequestSettings {
    fn default() -> Self {
        Self { timeout_ms: 30_000, follow_redirects: true, verify_ssl: true, use_cookie_jar: true }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HttpRequest {
    /// Client-generated id, used to cancel an in-flight request.
    pub id: String,
    pub method: String,
    pub url: String,
    #[serde(default)]
    pub headers: Vec<KeyValue>,
    #[serde(default)]
    pub cookies: Vec<KeyValue>,
    pub body: RequestBody,
    #[serde(default)]
    pub settings: RequestSettings,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Timing {
    pub dns: f64,
    pub tcp: f64,
    pub tls: f64,
    /// Time from request fully sent until the first response byte (server processing).
    pub ttfb: f64,
    pub download: f64,
    pub redirect: f64,
    pub total: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Header {
    pub name: String,
    pub value: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ResponseCookie {
    pub name: String,
    pub value: String,
    pub domain: Option<String>,
    pub path: Option<String>,
    pub expires: Option<String>,
    pub max_age: Option<String>,
    pub same_site: Option<String>,
    pub http_only: bool,
    pub secure: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HttpResponse {
    pub status: u32,
    pub status_text: String,
    pub http_version: String,
    pub headers: Vec<Header>,
    pub cookies: Vec<ResponseCookie>,
    pub content_type: String,
    pub body: String,
    pub body_is_binary: bool,
    pub body_truncated: bool,
    pub body_size: u64,
    pub header_size: u64,
    pub request_size: u64,
    pub timing: Timing,
    pub remote_addr: String,
    pub final_url: String,
    pub redirect_count: u32,
}

struct Collector {
    body: Vec<u8>,
    body_total: u64,
    status_line: String,
    headers: Vec<Header>,
    cancel: Arc<AtomicBool>,
}

impl Handler for Collector {
    fn write(&mut self, data: &[u8]) -> Result<usize, WriteError> {
        self.body_total += data.len() as u64;
        let room = MAX_BODY_BYTES.saturating_sub(self.body.len());
        self.body.extend_from_slice(&data[..data.len().min(room)]);
        Ok(data.len())
    }

    fn header(&mut self, data: &[u8]) -> bool {
        let line = String::from_utf8_lossy(data);
        let line = line.trim_end();
        if line.starts_with("HTTP/") {
            // A new status line starts a new response (redirect hop or 1xx); keep only the last one.
            self.status_line = line.to_string();
            self.headers.clear();
        } else if let Some((name, value)) = line.split_once(':') {
            self.headers.push(Header { name: name.trim().to_string(), value: value.trim().to_string() });
        }
        true
    }

    fn progress(&mut self, _dltotal: f64, _dlnow: f64, _ultotal: f64, _ulnow: f64) -> bool {
        !self.cancel.load(Ordering::Relaxed)
    }
}

pub fn normalize_url(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("URL is empty".into());
    }
    let with_scheme = if trimmed.contains("://") { trimmed.to_string() } else { format!("http://{trimmed}") };
    url::Url::parse(&with_scheme).map(|u| u.to_string()).map_err(|e| format!("Invalid URL: {e}"))
}

fn header_line(key: &str, value: &str) -> String {
    // libcurl needs "Name;" to send a header with an empty value.
    if value.is_empty() { format!("{key};") } else { format!("{key}: {value}") }
}

fn ms(d: Result<Duration, curl::Error>) -> f64 {
    d.map(|d| d.as_secs_f64() * 1000.0).unwrap_or(0.0)
}

fn is_text_content_type(ct: &str) -> bool {
    let ct = ct.to_ascii_lowercase();
    ct.starts_with("text/")
        || ["json", "xml", "javascript", "x-www-form-urlencoded", "graphql", "yaml"].iter().any(|t| ct.contains(t))
}

pub fn parse_set_cookie(raw: &str) -> Option<ResponseCookie> {
    let mut parts = raw.split(';');
    let (name, value) = parts.next()?.split_once('=')?;
    let mut cookie = ResponseCookie {
        name: name.trim().to_string(),
        value: value.trim().to_string(),
        ..Default::default()
    };
    for attr in parts {
        let (k, v) = match attr.split_once('=') {
            Some((k, v)) => (k.trim(), Some(v.trim().to_string())),
            None => (attr.trim(), None),
        };
        match k.to_ascii_lowercase().as_str() {
            "domain" => cookie.domain = v,
            "path" => cookie.path = v,
            "expires" => cookie.expires = v,
            "max-age" => cookie.max_age = v,
            "samesite" => cookie.same_site = v,
            "httponly" => cookie.http_only = true,
            "secure" => cookie.secure = true,
            _ => {}
        }
    }
    Some(cookie)
}

fn configure_body(easy: &mut Easy2<Collector>, body: &RequestBody, headers: &mut Vec<String>, has_content_type: bool) -> Result<bool, String> {
    let default_content_type = |ct: &str, headers: &mut Vec<String>| {
        if !has_content_type && !ct.is_empty() {
            headers.push(header_line("Content-Type", ct));
        }
    };
    match body {
        RequestBody::None => Ok(false),
        RequestBody::Raw { content_type, text } => {
            default_content_type(content_type, headers);
            easy.post_fields_copy(text.as_bytes()).map_err(|e| e.to_string())?;
            Ok(true)
        }
        RequestBody::UrlEncoded { fields } => {
            let encoded = url::form_urlencoded::Serializer::new(String::new())
                .extend_pairs(fields.iter().filter(|f| f.enabled && !f.key.is_empty()).map(|f| (&f.key, &f.value)))
                .finish();
            default_content_type("application/x-www-form-urlencoded", headers);
            easy.post_fields_copy(encoded.as_bytes()).map_err(|e| e.to_string())?;
            Ok(true)
        }
        RequestBody::FormData { fields } => {
            let mut form = Form::new();
            for f in fields.iter().filter(|f| f.enabled && !f.key.is_empty()) {
                let mut part = form.part(&f.key);
                if f.is_file {
                    part.file(&f.value);
                } else {
                    part.contents(f.value.as_bytes());
                }
                part.add().map_err(|e| format!("Form field '{}': {e}", f.key))?;
            }
            easy.httppost(form).map_err(|e| e.to_string())?;
            Ok(true)
        }
        RequestBody::Binary { path } => {
            let bytes = std::fs::read(path).map_err(|e| format!("Cannot read file '{path}': {e}"))?;
            default_content_type("application/octet-stream", headers);
            easy.post_fields_copy(&bytes).map_err(|e| e.to_string())?;
            Ok(true)
        }
    }
}

/// Executes a request. `jar` holds Netscape-format cookie lines to send; when the request uses
/// the cookie jar, the returned list is the jar's full contents after the exchange.
pub fn execute(
    req: &HttpRequest,
    cancel: Arc<AtomicBool>,
    jar: &[String],
) -> Result<(HttpResponse, Option<Vec<String>>), String> {
    let url = normalize_url(&req.url)?;
    let method = req.method.trim().to_ascii_uppercase();
    let e = |e: curl::Error| e.to_string();

    let mut easy = Easy2::new(Collector {
        body: Vec::new(),
        body_total: 0,
        status_line: String::new(),
        headers: Vec::new(),
        cancel: cancel.clone(),
    });
    easy.url(&url).map_err(e)?;
    easy.follow_location(req.settings.follow_redirects).map_err(e)?;
    easy.max_redirections(20).map_err(e)?;
    if req.settings.timeout_ms > 0 {
        easy.timeout(Duration::from_millis(req.settings.timeout_ms)).map_err(e)?;
    }
    easy.ssl_verify_peer(req.settings.verify_ssl).map_err(e)?;
    easy.ssl_verify_host(req.settings.verify_ssl).map_err(e)?;
    easy.accept_encoding("").map_err(e)?;
    easy.useragent("Callman/0.1").map_err(e)?;
    easy.progress(true).map_err(e)?;

    if req.settings.use_cookie_jar {
        // An empty file name turns on the cookie engine without reading anything from disk.
        easy.cookie_file("").map_err(e)?;
        for line in jar {
            easy.cookie_list(line).map_err(e)?;
        }
    }

    let mut header_lines = Vec::new();
    let mut cookie_pairs = Vec::new();
    let mut has_content_type = false;
    for h in req.headers.iter().filter(|h| h.enabled && !h.key.trim().is_empty()) {
        if h.key.eq_ignore_ascii_case("cookie") {
            cookie_pairs.push(h.value.clone());
            continue;
        }
        has_content_type |= h.key.eq_ignore_ascii_case("content-type");
        header_lines.push(header_line(h.key.trim(), &h.value));
    }
    cookie_pairs.extend(
        req.cookies.iter().filter(|c| c.enabled && !c.key.trim().is_empty()).map(|c| format!("{}={}", c.key.trim(), c.value)),
    );
    if !cookie_pairs.is_empty() {
        // CURLOPT_COOKIE is merged with cookie-engine cookies into a single Cookie header.
        easy.cookie(&cookie_pairs.join("; ")).map_err(e)?;
    }
    // Avoid the 1s "Expect: 100-continue" stall on larger uploads.
    header_lines.push("Expect:".to_string());

    let has_body = configure_body(&mut easy, &req.body, &mut header_lines, has_content_type)?;
    match (method.as_str(), has_body) {
        ("GET", false) => easy.get(true).map_err(e)?,
        ("HEAD", _) => easy.nobody(true).map_err(e)?,
        ("POST", true) => {}
        ("POST", false) => {
            easy.post(true).map_err(e)?;
            easy.post_field_size(0).map_err(e)?;
        }
        (m, _) => easy.custom_request(m).map_err(e)?,
    }

    let mut list = List::new();
    for line in &header_lines {
        list.append(line).map_err(e)?;
    }
    easy.http_headers(list).map_err(e)?;

    if let Err(err) = easy.perform() {
        if cancel.load(Ordering::Relaxed) {
            return Err("Request cancelled".into());
        }
        return Err(err.description().to_string() + &err.extra_description().map(|d| format!(": {d}")).unwrap_or_default());
    }

    let status = easy.response_code().map_err(e)?;
    let dns = ms(easy.namelookup_time());
    let connect = ms(easy.connect_time());
    let app_connect = ms(easy.appconnect_time());
    let pre_transfer = ms(easy.pretransfer_time());
    let start_transfer = ms(easy.starttransfer_time());
    let total = ms(easy.total_time());
    let timing = Timing {
        dns,
        tcp: (connect - dns).max(0.0),
        tls: if app_connect > 0.0 { (app_connect - connect).max(0.0) } else { 0.0 },
        ttfb: (start_transfer - pre_transfer).max(0.0),
        download: (total - start_transfer).max(0.0),
        redirect: ms(easy.redirect_time()),
        total,
    };
    let header_size = easy.header_size().unwrap_or(0);
    let request_size = easy.request_size().unwrap_or(0);
    let remote_addr = match (easy.primary_ip(), easy.primary_port()) {
        (Ok(Some(ip)), Ok(port)) => format!("{ip}:{port}"),
        _ => String::new(),
    };
    let final_url = easy.effective_url().ok().flatten().unwrap_or(&url).to_string();
    let redirect_count = easy.redirect_count().unwrap_or(0);
    let jar_after = if req.settings.use_cookie_jar {
        let list = easy.cookies().map_err(e)?;
        Some(list.iter().map(|line| String::from_utf8_lossy(line).into_owned()).collect())
    } else {
        None
    };

    let collector = easy.get_ref();
    let mut status_parts = collector.status_line.splitn(3, ' ');
    let http_version = status_parts.next().unwrap_or("").trim_start_matches("HTTP/").to_string();
    let _ = status_parts.next();
    let status_text = match status_parts.next().map(str::trim).filter(|s| !s.is_empty()) {
        Some(text) => text.to_string(),
        None => http::StatusCode::from_u16(status as u16).ok().and_then(|s| s.canonical_reason()).unwrap_or("").to_string(),
    };
    let content_type = collector
        .headers
        .iter()
        .rev()
        .find(|h| h.name.eq_ignore_ascii_case("content-type"))
        .map(|h| h.value.clone())
        .unwrap_or_default();
    let cookies = collector
        .headers
        .iter()
        .filter(|h| h.name.eq_ignore_ascii_case("set-cookie"))
        .filter_map(|h| parse_set_cookie(&h.value))
        .collect();

    let (body, body_is_binary) = match std::str::from_utf8(&collector.body) {
        Ok(text) => (text.to_string(), false),
        Err(err) if is_text_content_type(&content_type) || collector.body.len() - err.valid_up_to() < 4 => {
            (String::from_utf8_lossy(&collector.body).into_owned(), false)
        }
        Err(_) => (String::new(), true),
    };

    let response = HttpResponse {
        status,
        status_text,
        http_version,
        headers: collector.headers.clone(),
        cookies,
        content_type,
        body,
        body_is_binary,
        body_truncated: collector.body_total > collector.body.len() as u64,
        body_size: collector.body_total,
        header_size,
        request_size,
        timing,
        remote_addr,
        final_url,
        redirect_count,
    };
    Ok((response, jar_after))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{BufRead, BufReader, Read, Write};
    use std::net::TcpListener;
    use std::thread;

    /// Serves one connection: echoes the request line, headers and body back as JSON-ish text.
    fn echo_server() -> (String, thread::JoinHandle<String>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let handle = thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let mut reader = BufReader::new(stream.try_clone().unwrap());
            let mut head = String::new();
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
                head.push_str(&line);
            }
            let mut body = vec![0u8; content_length];
            reader.read_exact(&mut body).unwrap();
            let received = format!("{head}\n{}", String::from_utf8_lossy(&body));
            let payload = "{\"ok\":true}";
            write!(
                stream,
                "HTTP/1.1 201 Created\r\nContent-Type: application/json\r\nSet-Cookie: sid=abc; Path=/; HttpOnly\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{payload}",
                payload.len()
            )
            .unwrap();
            received
        });
        (format!("http://{addr}"), handle)
    }

    fn kv(key: &str, value: &str) -> KeyValue {
        KeyValue { key: key.into(), value: value.into(), enabled: true }
    }

    #[test]
    fn sends_method_headers_cookies_and_body() {
        let (base, server) = echo_server();
        let req = HttpRequest {
            id: "t1".into(),
            method: "patch".into(),
            url: format!("{base}/items?x=1"),
            headers: vec![kv("X-Trace", "42"), KeyValue { key: "X-Off".into(), value: "no".into(), enabled: false }],
            cookies: vec![kv("a", "1"), kv("b", "2")],
            body: RequestBody::Raw { content_type: "application/json".into(), text: "{\"n\":1}".into() },
            settings: RequestSettings::default(),
        };
        let (res, _) = execute(&req, Arc::new(AtomicBool::new(false)), &[]).unwrap();
        let received = server.join().unwrap();

        assert!(received.starts_with("PATCH /items?x=1 HTTP/1.1"), "{received}");
        assert!(received.contains("X-Trace: 42"));
        assert!(!received.contains("X-Off"));
        assert!(received.contains("Cookie: a=1; b=2"));
        assert!(received.contains("Content-Type: application/json"));
        assert!(received.ends_with("{\"n\":1}"));

        assert_eq!(res.status, 201);
        assert_eq!(res.status_text, "Created");
        assert_eq!(res.http_version, "1.1");
        assert_eq!(res.body, "{\"ok\":true}");
        assert_eq!(res.body_size, 11);
        assert_eq!(res.cookies.len(), 1);
        assert_eq!(res.cookies[0].name, "sid");
        assert!(res.cookies[0].http_only);
        assert!(res.timing.total > 0.0);
    }

    #[test]
    fn sends_url_encoded_form() {
        let (base, server) = echo_server();
        let req = HttpRequest {
            id: "t2".into(),
            method: "POST".into(),
            url: base,
            headers: vec![],
            cookies: vec![],
            body: RequestBody::UrlEncoded { fields: vec![kv("name", "a b"), kv("x", "&")] },
            settings: RequestSettings::default(),
        };
        execute(&req, Arc::new(AtomicBool::new(false)), &[]).unwrap();
        let received = server.join().unwrap();
        assert!(received.starts_with("POST / HTTP/1.1"));
        assert!(received.contains("Content-Type: application/x-www-form-urlencoded"));
        assert!(received.ends_with("name=a+b&x=%26"));
    }

    #[test]
    fn cookie_jar_round_trip() {
        let get = |url: String, cookies: Vec<KeyValue>| HttpRequest {
            id: "jar".into(),
            method: "GET".into(),
            url,
            headers: vec![],
            cookies,
            body: RequestBody::None,
            settings: RequestSettings::default(),
        };

        let (base, server) = echo_server();
        let (_, jar) = execute(&get(base, vec![]), Arc::new(AtomicBool::new(false)), &[]).unwrap();
        server.join().unwrap();
        let jar = jar.unwrap();
        assert_eq!(jar.len(), 1);
        assert!(jar[0].contains("sid\tabc"), "{jar:?}");

        // Cookies are scoped by host, not port, so the second server receives the stored cookie.
        let (base, server) = echo_server();
        execute(&get(base, vec![kv("manual", "1")]), Arc::new(AtomicBool::new(false)), &jar).unwrap();
        let received = server.join().unwrap();
        let cookie_lines: Vec<_> = received.lines().filter(|l| l.starts_with("Cookie:")).collect();
        assert_eq!(cookie_lines.len(), 1, "{received}");
        assert!(cookie_lines[0].contains("sid=abc") && cookie_lines[0].contains("manual=1"));
    }

    #[test]
    fn cookie_jar_disabled_returns_none() {
        let (base, server) = echo_server();
        let mut settings = RequestSettings::default();
        settings.use_cookie_jar = false;
        let req = HttpRequest {
            id: "nojar".into(),
            method: "GET".into(),
            url: base,
            headers: vec![],
            cookies: vec![],
            body: RequestBody::None,
            settings,
        };
        let (_, jar) = execute(&req, Arc::new(AtomicBool::new(false)), &[]).unwrap();
        server.join().unwrap();
        assert!(jar.is_none());
    }

    #[test]
    fn normalizes_urls() {
        assert_eq!(normalize_url("example.com/a b").unwrap(), "http://example.com/a%20b");
        assert!(normalize_url("  ").is_err());
    }

    #[test]
    fn parses_set_cookie_attributes() {
        let c = parse_set_cookie("token=xyz; Domain=example.com; Path=/api; Secure; SameSite=Lax").unwrap();
        assert_eq!(c.name, "token");
        assert_eq!(c.domain.as_deref(), Some("example.com"));
        assert_eq!(c.path.as_deref(), Some("/api"));
        assert_eq!(c.same_site.as_deref(), Some("Lax"));
        assert!(c.secure && !c.http_only);
    }
}
