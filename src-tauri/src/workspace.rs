use rusqlite::{Connection, OptionalExtension, Transaction, params};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::db::now_ms;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum NodeKind {
    Collection,
    Folder,
    Request,
}

impl NodeKind {
    fn as_str(self) -> &'static str {
        match self {
            NodeKind::Collection => "collection",
            NodeKind::Folder => "folder",
            NodeKind::Request => "request",
        }
    }

    fn parse(s: &str) -> rusqlite::Result<Self> {
        match s {
            "collection" => Ok(NodeKind::Collection),
            "folder" => Ok(NodeKind::Folder),
            "request" => Ok(NodeKind::Request),
            other => Err(rusqlite::Error::InvalidParameterName(format!("unknown node kind {other}"))),
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Node {
    pub id: String,
    pub parent_id: Option<String>,
    pub kind: NodeKind,
    pub name: String,
    pub sort: i64,
    pub data: Value,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportNode {
    pub kind: NodeKind,
    pub name: String,
    #[serde(default)]
    pub data: Value,
    #[serde(default)]
    pub children: Vec<ImportNode>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Environment {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub sort: i64,
    #[serde(default)]
    pub variables: Value,
}

pub const GLOBALS_ID: &str = "globals";

pub fn new_id() -> String {
    uuid::Uuid::new_v4().to_string()
}

fn err(msg: impl Into<String>) -> String {
    msg.into()
}

fn row_to_node(r: &rusqlite::Row) -> rusqlite::Result<Node> {
    let kind: String = r.get(2)?;
    let data: String = r.get(5)?;
    Ok(Node {
        id: r.get(0)?,
        parent_id: r.get(1)?,
        kind: NodeKind::parse(&kind)?,
        name: r.get(3)?,
        sort: r.get(4)?,
        data: serde_json::from_str(&data).unwrap_or(Value::Null),
    })
}

const NODE_COLUMNS: &str = "id, parent_id, kind, name, sort, data";

pub fn list_nodes(conn: &Connection) -> rusqlite::Result<Vec<Node>> {
    let mut stmt = conn.prepare(&format!("SELECT {NODE_COLUMNS} FROM nodes ORDER BY sort"))?;
    let rows = stmt.query_map([], row_to_node)?;
    rows.collect()
}

pub fn get_node(conn: &Connection, id: &str) -> rusqlite::Result<Option<Node>> {
    conn.query_row(&format!("SELECT {NODE_COLUMNS} FROM nodes WHERE id = ?1"), [id], row_to_node).optional()
}

/// Returns the node followed by its ancestors, nearest first.
pub fn ancestry(conn: &Connection, id: &str) -> rusqlite::Result<Vec<Node>> {
    let mut chain = Vec::new();
    let mut next = Some(id.to_string());
    while let Some(current) = next {
        match get_node(conn, &current)? {
            Some(node) => {
                next = node.parent_id.clone();
                chain.push(node);
            }
            None => break,
        }
        if chain.len() > 64 {
            break;
        }
    }
    Ok(chain)
}

fn validate_parent(conn: &Connection, kind: NodeKind, parent_id: Option<&str>) -> Result<(), String> {
    match (kind, parent_id) {
        (NodeKind::Collection, None) => Ok(()),
        (NodeKind::Collection, Some(_)) => Err(err("Collections must be at the top level")),
        (_, None) => Err(err("Folders and requests must belong to a collection")),
        (_, Some(pid)) => match get_node(conn, pid).map_err(|e| e.to_string())? {
            Some(p) if p.kind != NodeKind::Request => Ok(()),
            Some(_) => Err(err("Cannot place items inside a request")),
            None => Err(err("Parent not found")),
        },
    }
}

fn next_sort(conn: &Connection, parent_id: Option<&str>) -> rusqlite::Result<i64> {
    conn.query_row("SELECT COALESCE(MAX(sort), -1) + 1 FROM nodes WHERE parent_id IS ?1", [parent_id], |r| r.get(0))
}

fn insert_node(conn: &Connection, parent_id: Option<&str>, kind: NodeKind, name: &str, data: &Value) -> rusqlite::Result<String> {
    let id = new_id();
    let now = now_ms();
    let data = if data.is_null() { "{}".to_string() } else { data.to_string() };
    conn.execute(
        "INSERT INTO nodes (id, parent_id, kind, name, sort, data, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?7)",
        params![id, parent_id, kind.as_str(), name, next_sort(conn, parent_id)?, data, now],
    )?;
    Ok(id)
}

pub fn create_node(conn: &Connection, parent_id: Option<&str>, kind: NodeKind, name: &str, data: &Value) -> Result<Node, String> {
    validate_parent(conn, kind, parent_id)?;
    let id = insert_node(conn, parent_id, kind, name, data).map_err(|e| e.to_string())?;
    get_node(conn, &id).map_err(|e| e.to_string())?.ok_or_else(|| err("Node vanished"))
}

pub fn update_node(conn: &Connection, id: &str, name: Option<&str>, data: Option<&Value>) -> Result<(), String> {
    let changed = conn
        .execute(
            "UPDATE nodes SET name = COALESCE(?2, name), data = COALESCE(?3, data), updated_at = ?4 WHERE id = ?1",
            params![id, name, data.map(Value::to_string), now_ms()],
        )
        .map_err(|e| e.to_string())?;
    if changed == 0 { Err(err("Node not found")) } else { Ok(()) }
}

pub fn delete_node(conn: &Connection, id: &str) -> rusqlite::Result<()> {
    conn.execute("DELETE FROM nodes WHERE id = ?1", [id])?;
    Ok(())
}

/// Moves a node under `parent_id` at position `index` among its new siblings.
pub fn move_node(conn: &mut Connection, id: &str, parent_id: Option<&str>, index: usize) -> Result<(), String> {
    let node = get_node(conn, id).map_err(|e| e.to_string())?.ok_or_else(|| err("Node not found"))?;
    validate_parent(conn, node.kind, parent_id)?;
    if let Some(pid) = parent_id
        && ancestry(conn, pid).map_err(|e| e.to_string())?.iter().any(|a| a.id == id)
    {
        return Err(err("Cannot move an item into itself"));
    }

    let tx = conn.transaction().map_err(|e| e.to_string())?;
    let mut siblings: Vec<String> = {
        let mut stmt = tx
            .prepare("SELECT id FROM nodes WHERE parent_id IS ?1 AND id != ?2 ORDER BY sort")
            .map_err(|e| e.to_string())?;
        stmt.query_map(params![parent_id, id], |r| r.get(0))
            .and_then(Iterator::collect)
            .map_err(|e| e.to_string())?
    };
    siblings.insert(index.min(siblings.len()), id.to_string());
    tx.execute("UPDATE nodes SET parent_id = ?2, updated_at = ?3 WHERE id = ?1", params![id, parent_id, now_ms()])
        .map_err(|e| e.to_string())?;
    for (i, sid) in siblings.iter().enumerate() {
        tx.execute("UPDATE nodes SET sort = ?2 WHERE id = ?1", params![sid, i as i64]).map_err(|e| e.to_string())?;
    }
    tx.commit().map_err(|e| e.to_string())
}

fn copy_subtree(tx: &Transaction, source: &Node, parent_id: Option<&str>, name: &str) -> rusqlite::Result<String> {
    let new_id = insert_node(tx, parent_id, source.kind, name, &source.data)?;
    let children: Vec<Node> = {
        let mut stmt = tx.prepare(&format!("SELECT {NODE_COLUMNS} FROM nodes WHERE parent_id = ?1 ORDER BY sort"))?;
        stmt.query_map([&source.id], row_to_node)?.collect::<rusqlite::Result<_>>()?
    };
    for child in &children {
        copy_subtree(tx, child, Some(&new_id), &child.name)?;
    }
    Ok(new_id)
}

/// Deep-copies a node next to the original and returns the copy's id.
pub fn duplicate_node(conn: &mut Connection, id: &str) -> Result<String, String> {
    let node = get_node(conn, id).map_err(|e| e.to_string())?.ok_or_else(|| err("Node not found"))?;
    let tx = conn.transaction().map_err(|e| e.to_string())?;
    let copy_id = copy_subtree(&tx, &node, node.parent_id.as_deref(), &format!("{} Copy", node.name)).map_err(|e| e.to_string())?;
    tx.commit().map_err(|e| e.to_string())?;
    let mut siblings: Vec<Node> = list_nodes(conn)
        .map_err(|e| e.to_string())?
        .into_iter()
        .filter(|n| n.parent_id == node.parent_id && n.id != copy_id)
        .collect();
    siblings.sort_by_key(|n| n.sort);
    let index = siblings.iter().position(|n| n.id == id).map_or(siblings.len(), |i| i + 1);
    move_node(conn, &copy_id, node.parent_id.as_deref(), index)?;
    Ok(copy_id)
}

fn import_subtree(tx: &Transaction, node: &ImportNode, parent_id: Option<&str>) -> Result<String, String> {
    validate_parent(tx, node.kind, parent_id)?;
    let id = insert_node(tx, parent_id, node.kind, &node.name, &node.data).map_err(|e| e.to_string())?;
    for child in &node.children {
        import_subtree(tx, child, Some(&id))?;
    }
    Ok(id)
}

pub fn import_nodes(conn: &mut Connection, parent_id: Option<&str>, nodes: &[ImportNode]) -> Result<Vec<String>, String> {
    let tx = conn.transaction().map_err(|e| e.to_string())?;
    let ids = nodes.iter().map(|n| import_subtree(&tx, n, parent_id)).collect::<Result<Vec<_>, _>>()?;
    tx.commit().map_err(|e| e.to_string())?;
    Ok(ids)
}

pub fn list_environments(conn: &Connection) -> rusqlite::Result<Vec<Environment>> {
    let mut stmt = conn.prepare("SELECT id, name, sort, variables FROM environments ORDER BY sort, name")?;
    let rows = stmt.query_map([], |r| {
        let vars: String = r.get(3)?;
        Ok(Environment {
            id: r.get(0)?,
            name: r.get(1)?,
            sort: r.get(2)?,
            variables: serde_json::from_str(&vars).unwrap_or(Value::Array(vec![])),
        })
    })?;
    rows.collect()
}

pub fn get_environment(conn: &Connection, id: &str) -> rusqlite::Result<Option<Environment>> {
    Ok(list_environments(conn)?.into_iter().find(|e| e.id == id))
}

/// Inserts or updates an environment; an empty id creates a new one.
pub fn save_environment(conn: &Connection, env: &Environment) -> rusqlite::Result<Environment> {
    let id = if env.id.is_empty() { new_id() } else { env.id.clone() };
    let sort = if env.id.is_empty() {
        conn.query_row("SELECT COALESCE(MAX(sort), 0) + 1 FROM environments", [], |r| r.get(0))?
    } else {
        env.sort
    };
    let vars = if env.variables.is_null() { "[]".to_string() } else { env.variables.to_string() };
    conn.execute(
        "INSERT INTO environments (id, name, sort, variables) VALUES (?1, ?2, ?3, ?4)
         ON CONFLICT (id) DO UPDATE SET name = excluded.name, variables = excluded.variables",
        params![id, env.name, sort, vars],
    )?;
    Ok(get_environment(conn, &id)?.expect("environment just saved"))
}

/// Sets variables on an environment, updating existing rows by key and appending new ones.
pub fn set_environment_vars(conn: &Connection, id: &str, vars: &[(String, String)]) -> Result<(), String> {
    let mut env = get_environment(conn, id).map_err(|e| e.to_string())?.ok_or_else(|| err("Environment not found"))?;
    let mut rows = match env.variables.take() {
        Value::Array(rows) => rows,
        _ => vec![],
    };
    for (key, value) in vars {
        let existing = rows.iter_mut().find(|r| r.get("key").and_then(Value::as_str).map(str::trim) == Some(key.as_str()));
        match existing {
            Some(Value::Object(row)) => {
                row.insert("value".into(), value.clone().into());
            }
            _ => rows.push(serde_json::json!({ "id": new_id(), "key": key, "value": value, "enabled": true })),
        }
    }
    env.variables = Value::Array(rows);
    save_environment(conn, &env).map_err(|e| e.to_string())?;
    Ok(())
}

/// Request nodes at or below `id`, in tree order.
pub fn requests_under(conn: &Connection, id: &str) -> rusqlite::Result<Vec<Node>> {
    let nodes = list_nodes(conn)?;
    let mut out = Vec::new();
    fn walk(nodes: &[Node], node: &Node, out: &mut Vec<Node>) {
        if node.kind == NodeKind::Request {
            out.push(node.clone());
            return;
        }
        // `nodes` is ordered by sort, so children come out in display order.
        for child in nodes.iter().filter(|n| n.parent_id.as_deref() == Some(node.id.as_str())) {
            walk(nodes, child, out);
        }
    }
    if let Some(root) = nodes.iter().find(|n| n.id == id) {
        walk(&nodes, root, &mut out);
    }
    Ok(out)
}

pub fn delete_environment(conn: &Connection, id: &str) -> Result<(), String> {
    if id == GLOBALS_ID {
        return Err(err("Globals cannot be deleted"));
    }
    conn.execute("DELETE FROM environments WHERE id = ?1", [id]).map_err(|e| e.to_string())?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db;
    use serde_json::json;

    fn names_under(conn: &Connection, parent: Option<&str>) -> Vec<String> {
        let mut nodes: Vec<_> = list_nodes(conn).unwrap().into_iter().filter(|n| n.parent_id.as_deref() == parent).collect();
        nodes.sort_by_key(|n| n.sort);
        nodes.into_iter().map(|n| n.name).collect()
    }

    #[test]
    fn tree_crud_move_duplicate_and_cascade() {
        let mut conn = db::open_in_memory().unwrap();
        let col = create_node(&conn, None, NodeKind::Collection, "API", &json!({})).unwrap();
        let folder = create_node(&conn, Some(&col.id), NodeKind::Folder, "Users", &json!({})).unwrap();
        let a = create_node(&conn, Some(&col.id), NodeKind::Request, "A", &json!({"url": "a"})).unwrap();
        let b = create_node(&conn, Some(&col.id), NodeKind::Request, "B", &json!({})).unwrap();
        assert_eq!(names_under(&conn, Some(&col.id)), ["Users", "A", "B"]);

        assert!(create_node(&conn, None, NodeKind::Request, "orphan", &json!({})).is_err());
        assert!(create_node(&conn, Some(&a.id), NodeKind::Request, "nested", &json!({})).is_err());

        move_node(&mut conn, &b.id, Some(&col.id), 0).unwrap();
        assert_eq!(names_under(&conn, Some(&col.id)), ["B", "Users", "A"]);
        move_node(&mut conn, &a.id, Some(&folder.id), 0).unwrap();
        assert_eq!(names_under(&conn, Some(&folder.id)), ["A"]);
        assert!(move_node(&mut conn, &col.id, Some(&folder.id), 0).is_err());
        let sub = create_node(&conn, Some(&folder.id), NodeKind::Folder, "Sub", &json!({})).unwrap();
        assert!(move_node(&mut conn, &folder.id, Some(&sub.id), 0).is_err(), "cycle must be rejected");

        update_node(&conn, &a.id, Some("A2"), Some(&json!({"url": "changed"}))).unwrap();
        let a2 = get_node(&conn, &a.id).unwrap().unwrap();
        assert_eq!(a2.name, "A2");
        assert_eq!(a2.data["url"], "changed");

        let copy = duplicate_node(&mut conn, &folder.id).unwrap();
        assert_eq!(names_under(&conn, Some(&col.id)), ["B", "Users", "Users Copy"]);
        assert_eq!(names_under(&conn, Some(&copy)), ["A2", "Sub"]);

        delete_node(&conn, &col.id).unwrap();
        assert!(list_nodes(&conn).unwrap().is_empty());
    }

    #[test]
    fn imports_nested_tree() {
        let mut conn = db::open_in_memory().unwrap();
        let tree: Vec<ImportNode> = serde_json::from_value(json!([{
            "kind": "collection", "name": "Imported", "data": {"variables": []},
            "children": [
                {"kind": "folder", "name": "F", "children": [{"kind": "request", "name": "R", "data": {"url": "x"}}]},
                {"kind": "request", "name": "Top"}
            ]
        }]))
        .unwrap();
        let ids = import_nodes(&mut conn, None, &tree).unwrap();
        assert_eq!(ids.len(), 1);
        assert_eq!(names_under(&conn, Some(&ids[0])), ["F", "Top"]);
        assert_eq!(list_nodes(&conn).unwrap().len(), 4);
    }

    #[test]
    fn environments_crud() {
        let conn = db::open_in_memory().unwrap();
        assert_eq!(list_environments(&conn).unwrap()[0].id, GLOBALS_ID);
        let env = save_environment(
            &conn,
            &Environment { id: String::new(), name: "Dev".into(), sort: 0, variables: json!([{"key": "a", "value": "1", "enabled": true}]) },
        )
        .unwrap();
        assert_eq!(env.name, "Dev");
        let renamed = save_environment(&conn, &Environment { name: "Development".into(), ..env.clone() }).unwrap();
        assert_eq!(renamed.name, "Development");
        assert_eq!(list_environments(&conn).unwrap().len(), 2);
        assert!(delete_environment(&conn, GLOBALS_ID).is_err());
        delete_environment(&conn, &env.id).unwrap();
        assert_eq!(list_environments(&conn).unwrap().len(), 1);
    }

    #[test]
    fn sets_environment_vars() {
        let conn = db::open_in_memory().unwrap();
        save_environment(&conn, &Environment { id: GLOBALS_ID.into(), name: "Globals".into(), sort: 0, variables: json!([{"key": "a", "value": "1", "enabled": false}]) }).unwrap();
        set_environment_vars(&conn, GLOBALS_ID, &[("a".into(), "2".into()), ("b".into(), "3".into())]).unwrap();
        let vars = get_environment(&conn, GLOBALS_ID).unwrap().unwrap().variables;
        let pairs: Vec<_> = vars.as_array().unwrap().iter().map(|r| (r["key"].as_str().unwrap(), r["value"].as_str().unwrap(), r["enabled"].as_bool().unwrap())).collect();
        assert_eq!(pairs, [("a", "2", false), ("b", "3", true)]);
        assert!(set_environment_vars(&conn, "missing", &[]).is_err());
    }

    #[test]
    fn lists_requests_in_tree_order() {
        let mut conn = db::open_in_memory().unwrap();
        let tree: Vec<ImportNode> = serde_json::from_value(json!([{
            "kind": "collection", "name": "C",
            "children": [
                {"kind": "request", "name": "1"},
                {"kind": "folder", "name": "F", "children": [{"kind": "request", "name": "2"}, {"kind": "folder", "name": "G", "children": [{"kind": "request", "name": "3"}]}]},
                {"kind": "request", "name": "4"}
            ]
        }]))
        .unwrap();
        let ids = import_nodes(&mut conn, None, &tree).unwrap();
        let names: Vec<_> = requests_under(&conn, &ids[0]).unwrap().into_iter().map(|n| n.name).collect();
        assert_eq!(names, ["1", "2", "3", "4"]);
        let one = list_nodes(&conn).unwrap().into_iter().find(|n| n.name == "2").unwrap();
        assert_eq!(requests_under(&conn, &one.id).unwrap().len(), 1);
        assert!(requests_under(&conn, "missing").unwrap().is_empty());
    }
}
