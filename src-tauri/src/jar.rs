use std::collections::HashSet;

use rusqlite::{Connection, params};
use serde::{Deserialize, Serialize};

const HTTP_ONLY_PREFIX: &str = "#HttpOnly_";

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StoredCookie {
    pub domain: String,
    pub include_subdomains: bool,
    pub path: String,
    pub secure: bool,
    pub http_only: bool,
    /// Unix seconds; 0 means a session cookie.
    pub expires: i64,
    pub name: String,
    pub value: String,
}

impl StoredCookie {
    /// Parses a libcurl / Netscape cookie-file line.
    pub fn from_netscape(line: &str) -> Option<Self> {
        let (http_only, rest) = match line.strip_prefix(HTTP_ONLY_PREFIX) {
            Some(rest) => (true, rest),
            None if line.starts_with('#') => return None,
            None => (false, line),
        };
        let fields: Vec<&str> = rest.split('\t').collect();
        if fields.len() < 7 {
            return None;
        }
        Some(Self {
            domain: fields[0].to_string(),
            include_subdomains: fields[1].eq_ignore_ascii_case("TRUE"),
            path: fields[2].to_string(),
            secure: fields[3].eq_ignore_ascii_case("TRUE"),
            http_only,
            expires: fields[4].parse().unwrap_or(0),
            name: fields[5].to_string(),
            value: fields[6..].join("\t"),
        })
    }

    pub fn to_netscape(&self) -> String {
        let flag = |b: bool| if b { "TRUE" } else { "FALSE" };
        format!(
            "{}{}\t{}\t{}\t{}\t{}\t{}\t{}",
            if self.http_only { HTTP_ONLY_PREFIX } else { "" },
            self.domain,
            flag(self.include_subdomains),
            self.path,
            flag(self.secure),
            self.expires,
            self.name,
            self.value
        )
    }

    fn key(&self) -> (String, String, String) {
        (self.domain.clone(), self.path.clone(), self.name.clone())
    }
}

pub fn list(conn: &Connection) -> rusqlite::Result<Vec<StoredCookie>> {
    let mut stmt = conn.prepare(
        "SELECT domain, include_subdomains, path, secure, http_only, expires, name, value
         FROM cookies ORDER BY domain, path, name",
    )?;
    let rows = stmt.query_map([], |r| {
        Ok(StoredCookie {
            domain: r.get(0)?,
            include_subdomains: r.get(1)?,
            path: r.get(2)?,
            secure: r.get(3)?,
            http_only: r.get(4)?,
            expires: r.get(5)?,
            name: r.get(6)?,
            value: r.get(7)?,
        })
    })?;
    rows.collect()
}

pub fn load_lines(conn: &Connection) -> rusqlite::Result<Vec<String>> {
    Ok(list(conn)?.iter().map(StoredCookie::to_netscape).collect())
}

/// Applies the jar state libcurl reported after a request. Cookies that were sent but are no
/// longer present were deleted or expired by the server; cookies added concurrently by other
/// requests are left alone.
pub fn apply(conn: &mut Connection, sent: &[String], after: &[String]) -> rusqlite::Result<()> {
    let after: Vec<StoredCookie> = after.iter().filter_map(|l| StoredCookie::from_netscape(l)).collect();
    let remaining: HashSet<_> = after.iter().map(StoredCookie::key).collect();
    let tx = conn.transaction()?;
    for gone in sent.iter().filter_map(|l| StoredCookie::from_netscape(l)).filter(|c| !remaining.contains(&c.key())) {
        tx.execute("DELETE FROM cookies WHERE domain = ?1 AND path = ?2 AND name = ?3", params![gone.domain, gone.path, gone.name])?;
    }
    for c in &after {
        tx.execute(
            "INSERT INTO cookies (domain, include_subdomains, path, secure, http_only, expires, name, value)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
             ON CONFLICT (domain, path, name) DO UPDATE SET
                include_subdomains = excluded.include_subdomains, secure = excluded.secure,
                http_only = excluded.http_only, expires = excluded.expires, value = excluded.value",
            params![c.domain, c.include_subdomains, c.path, c.secure, c.http_only, c.expires, c.name, c.value],
        )?;
    }
    tx.commit()
}

pub fn delete(conn: &Connection, domain: &str, path: &str, name: &str) -> rusqlite::Result<()> {
    conn.execute("DELETE FROM cookies WHERE domain = ?1 AND path = ?2 AND name = ?3", params![domain, path, name])?;
    Ok(())
}

pub fn clear(conn: &Connection, domain: Option<&str>) -> rusqlite::Result<()> {
    match domain {
        Some(d) => conn.execute("DELETE FROM cookies WHERE domain = ?1", [d])?,
        None => conn.execute("DELETE FROM cookies", [])?,
    };
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db;

    #[test]
    fn netscape_round_trip() {
        let line = "#HttpOnly_.example.com\tTRUE\t/api\tTRUE\t1893456000\tsid\ta\tb";
        let c = StoredCookie::from_netscape(line).unwrap();
        assert!(c.http_only && c.secure && c.include_subdomains);
        assert_eq!(c.domain, ".example.com");
        assert_eq!(c.value, "a\tb");
        assert_eq!(c.to_netscape(), line);
        assert!(StoredCookie::from_netscape("# comment").is_none());
    }

    #[test]
    fn apply_upserts_and_removes_deleted() {
        let mut conn = db::open_in_memory().unwrap();
        let a = "example.com\tFALSE\t/\tFALSE\t0\ta\t1".to_string();
        let b = "example.com\tFALSE\t/\tFALSE\t0\tb\t1".to_string();
        apply(&mut conn, &[], &[a.clone(), b.clone()]).unwrap();
        assert_eq!(list(&conn).unwrap().len(), 2);

        // `a` changed, `b` was deleted by the server, `c` is new.
        let a2 = "example.com\tFALSE\t/\tFALSE\t0\ta\t2".to_string();
        let c = "other.com\tFALSE\t/\tFALSE\t0\tc\t1".to_string();
        apply(&mut conn, &[a, b], &[a2, c]).unwrap();
        let cookies = list(&conn).unwrap();
        let names: Vec<_> = cookies.iter().map(|c| (c.name.as_str(), c.value.as_str())).collect();
        assert_eq!(names, vec![("a", "2"), ("c", "1")]);

        clear(&conn, Some("other.com")).unwrap();
        assert_eq!(list(&conn).unwrap().len(), 1);
    }
}
