//! `marxen mcp <folder>` speaks MCP over stdio and only ever reads the folder.

use marxen_lib::application::ports::TableStore;
use marxen_lib::contracts::DatabaseEdit;
use marxen_lib::infrastructure::sqlite_tables::SqliteTables;
use serde_json::{json, Value};
use std::io::{BufRead, BufReader, Write};
use std::process::{Command, Stdio};

/// Send each request to a real `marxen mcp` process and return its replies in order.
fn session(folder: &std::path::Path, requests: &[Value]) -> Vec<Value> {
    let mut child = Command::new(env!("CARGO_BIN_EXE_marxen"))
        .arg("mcp")
        .arg(folder)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    let mut stdin = child.stdin.take().unwrap();
    for request in requests {
        writeln!(stdin, "{request}").unwrap();
    }
    drop(stdin);
    let replies = BufReader::new(child.stdout.take().unwrap())
        .lines()
        .map(|line| serde_json::from_str(&line.unwrap()).unwrap())
        .collect();
    assert!(child.wait().unwrap().success());
    replies
}

/// A `tools/call` request.
fn call(id: u64, name: &str, arguments: Value) -> Value {
    json!({ "jsonrpc": "2.0", "id": id, "method": "tools/call", "params": { "name": name, "arguments": arguments } })
}

/// Text of a tool result and whether it failed.
fn text(reply: &Value) -> (&str, bool) {
    (
        reply["result"]["content"][0]["text"].as_str().unwrap(),
        reply["result"]["isError"].as_bool().unwrap(),
    )
}

#[test]
/// Initialize, list tools, then search, list, read notes and database rows without writing anything.
fn serves_notes_and_databases_read_only() {
    let root = tempfile::tempdir().unwrap();
    let outside = tempfile::tempdir().unwrap();
    std::fs::write(outside.path().join("secret.md"), "secret").unwrap();
    std::fs::create_dir_all(root.path().join("notes")).unwrap();
    std::fs::create_dir_all(root.path().join("tasks.marxen")).unwrap();
    std::fs::write(
        root.path().join("notes/plan.md"),
        "---\ntitle: 計画\n---\nRust で MCP を作る。\nほかの話",
    )
    .unwrap();
    std::fs::write(root.path().join("notes/diary.md"), "# 日記\nRust の勉強").unwrap();
    std::fs::write(root.path().join(".git-ignored.txt"), "Rust MCP").unwrap();
    std::fs::write(
        root.path().join("tasks.marxen/index.md"),
        "# タスク\n```database\nview: board\nCREATE TABLE タスク (名前 TEXT, 状態 TEXT)\n```\n\n```database\nsqlite: missing.db\n```\n",
    )
    .unwrap();
    let db = root.path().join("tasks.marxen/database.db");
    let schema = Some("CREATE TABLE タスク (名前 TEXT, 状態 TEXT)");
    SqliteTables
        .edit(&db, "タスク", schema, &DatabaseEdit::AddRow)
        .unwrap();
    SqliteTables
        .edit(
            &db,
            "タスク",
            schema,
            &DatabaseEdit::SetCell {
                id: "1".into(),
                column: "名前".into(),
                value: "買い|物".into(),
            },
        )
        .unwrap();
    let before: Vec<_> = walk(root.path());

    let replies = session(
        root.path(),
        &[
            json!({ "jsonrpc": "2.0", "id": 1, "method": "initialize", "params": { "protocolVersion": "2025-03-26", "capabilities": {}, "clientInfo": { "name": "test", "version": "1" } } }),
            json!({ "jsonrpc": "2.0", "method": "notifications/initialized" }),
            json!({ "jsonrpc": "2.0", "id": 2, "method": "tools/list" }),
            call(3, "search_notes", json!({ "query": "rust mcp" })),
            call(4, "list_notes", json!({ "folder": "notes" })),
            call(5, "read_note", json!({ "path": "notes\\plan.md" })),
            call(
                6,
                "read_database",
                json!({ "path": "tasks.marxen/index.md" }),
            ),
            call(
                7,
                "read_note",
                json!({ "path": format!("../{}/secret.md", outside.path().file_name().unwrap().to_string_lossy()) }),
            ),
            json!({ "jsonrpc": "2.0", "id": 8, "method": "resources/list" }),
            json!("not a request"),
        ],
    );
    assert_eq!(replies.len(), 9, "{replies:#?}");
    assert_eq!(replies[0]["result"]["protocolVersion"], "2025-03-26");
    assert_eq!(replies[0]["result"]["serverInfo"]["name"], "marxen");
    let tools: Vec<_> = replies[1]["result"]["tools"]
        .as_array()
        .unwrap()
        .iter()
        .map(|tool| tool["name"].as_str().unwrap())
        .collect();
    assert_eq!(
        tools,
        ["search_notes", "read_note", "list_notes", "read_database"]
    );
    assert!(replies[1]["result"]["tools"]
        .as_array()
        .unwrap()
        .iter()
        .all(|tool| tool["annotations"]["readOnlyHint"] == true));

    let (found, failed) = text(&replies[2]);
    assert!(!failed);
    assert!(
        found.starts_with("## 計画\npath: notes/plan.md\n4: Rust で MCP を作る。"),
        "{found}"
    );
    assert!(
        !found.contains("diary") && !found.contains(".git-ignored"),
        "{found}"
    );
    assert_eq!(
        text(&replies[3]),
        ("- notes/diary.md — 日記\n- notes/plan.md — 計画\n", false)
    );
    assert_eq!(
        text(&replies[4]).0,
        "---\ntitle: 計画\n---\nRust で MCP を作る。\nほかの話"
    );
    let (rows, failed) = text(&replies[5]);
    assert!(!failed);
    assert!(
        rows.contains(
            "## タスク (database.db)\n| 名前 | 状態 |\n| --- | --- |\n| 買い\\|物 |  |\n"
        ),
        "{rows}"
    );
    assert!(
        rows.contains("## items (missing.db)\ncannot read"),
        "{rows}"
    );
    assert!(text(&replies[6]).1, "a path outside the folder must fail");
    assert_eq!(replies[7]["error"]["code"], -32601);
    assert_eq!(replies[8]["error"]["code"], -32600);
    assert_eq!(
        walk(root.path()),
        before,
        "the server must not create or change files"
    );
}

/// Every file under `dir` with its bytes, in path order.
fn walk(dir: &std::path::Path) -> Vec<(std::path::PathBuf, Vec<u8>)> {
    let mut out = Vec::new();
    for entry in std::fs::read_dir(dir).unwrap() {
        let path = entry.unwrap().path();
        if path.is_dir() {
            out.extend(walk(&path));
        } else {
            out.push((path.clone(), std::fs::read(&path).unwrap()));
        }
    }
    out.sort();
    out
}
