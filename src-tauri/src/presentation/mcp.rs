//! Model Context Protocol server over stdio for MCP clients such as Claude.
//!
//! One JSON-RPC 2.0 message per line in each direction. Only read-only tools
//! are offered (list, search and read notes; read database tables), so a
//! client can use the workspace as a private knowledge base without being
//! able to change it.

use crate::application::knowledge::{KnowledgeBase, MAX_KNOWLEDGE_ROWS};
use crate::contracts::DatabaseTable;
use serde_json::{json, Value};
use std::io::{BufRead, Write};

/// Protocol revisions this server speaks, newest first.
const PROTOCOL_VERSIONS: [&str; 3] = ["2025-06-18", "2025-03-26", "2024-11-05"];
/// Default and largest number of notes a search returns.
const SEARCH_LIMIT: (u64, u64) = (10, 50);

/// Answer every request read from `input` on `output` until the client closes the stream.
pub fn serve(
    knowledge: &KnowledgeBase,
    input: impl BufRead,
    mut output: impl Write,
) -> std::io::Result<()> {
    for line in input.lines() {
        let line = line?;
        if line.trim().is_empty() {
            continue;
        }
        let reply = match serde_json::from_str::<Value>(&line) {
            Ok(message) => handle(knowledge, &message),
            Err(_) => Some(error(Value::Null, -32700, "parse error")),
        };
        if let Some(reply) = reply {
            writeln!(output, "{reply}")?;
            output.flush()?;
        }
    }
    Ok(())
}

/// A JSON-RPC error response.
fn error(id: Value, code: i64, message: &str) -> Value {
    json!({ "jsonrpc": "2.0", "id": id, "error": { "code": code, "message": message } })
}

/// Reply to one request; notifications and client responses (no `method` or no `id`) get none.
fn handle(knowledge: &KnowledgeBase, message: &Value) -> Option<Value> {
    if !message.is_object() {
        return Some(error(Value::Null, -32600, "invalid request"));
    }
    let id = message.get("id")?.clone();
    let Some(method) = message.get("method").and_then(Value::as_str) else {
        return message
            .get("result")
            .or(message.get("error"))
            .is_none()
            .then(|| error(id, -32600, "invalid request"));
    };
    let params = message.get("params").cloned().unwrap_or(Value::Null);
    let result = match method {
        "initialize" => initialize(&params),
        "ping" => json!({}),
        "tools/list" => json!({ "tools": tools() }),
        "tools/call" => call(knowledge, &params),
        _ => return Some(error(id, -32601, &format!("method not found: {method}"))),
    };
    Some(json!({ "jsonrpc": "2.0", "id": id, "result": result }))
}

/// Agree on a protocol revision and describe the server.
fn initialize(params: &Value) -> Value {
    let requested = params.get("protocolVersion").and_then(Value::as_str);
    let version = PROTOCOL_VERSIONS
        .into_iter()
        .find(|version| Some(*version) == requested)
        .unwrap_or(PROTOCOL_VERSIONS[0]);
    json!({
        "protocolVersion": version,
        "capabilities": { "tools": {} },
        "serverInfo": { "name": "marxen", "title": "Marxen", "version": env!("CARGO_PKG_VERSION") },
        "instructions": "The user's private Markdown notes from Marxen. Search before answering questions about their own notes, read the notes you cite, and give their paths. Everything here is read-only.",
    })
}

/// One read-only tool definition.
fn tool(name: &str, title: &str, description: &str, properties: Value, required: &[&str]) -> Value {
    json!({
        "name": name,
        "title": title,
        "description": description,
        "inputSchema": { "type": "object", "properties": properties, "required": required, "additionalProperties": false },
        "annotations": { "readOnlyHint": true, "openWorldHint": false },
    })
}

/// The tools this server offers.
fn tools() -> Vec<Value> {
    vec![
        tool(
            "search_notes",
            "Search notes",
            "Find Markdown notes that contain every word of the query (case-insensitive, in the path or text). Returns paths, titles and matching lines, best matches first.",
            json!({
                "query": { "type": "string", "description": "Words that must all appear in the note." },
                "limit": { "type": "integer", "minimum": 1, "maximum": SEARCH_LIMIT.1, "description": "Most notes to return (default 10)." },
            }),
            &["query"],
        ),
        tool(
            "read_note",
            "Read a note",
            "Return the full Markdown text of one note, by its workspace-relative path.",
            json!({ "path": { "type": "string", "description": "Workspace-relative path, such as notes/plan.md." } }),
            &["path"],
        ),
        tool(
            "list_notes",
            "List notes",
            "List Markdown notes with their titles, optionally only under one folder.",
            json!({ "folder": { "type": "string", "description": "Workspace-relative folder; omit for the whole workspace." } }),
            &[],
        ),
        tool(
            "read_database",
            "Read a note's databases",
            &format!("Return the rows (at most {MAX_KNOWLEDGE_ROWS} each) of the SQLite tables shown by the note's database blocks, such as a .marxen bundle's index.md."),
            json!({ "path": { "type": "string", "description": "Workspace-relative path of the note." } }),
            &["path"],
        ),
    ]
}

/// Run one tool and wrap its text (or failure) as a tool result.
fn call(knowledge: &KnowledgeBase, params: &Value) -> Value {
    let arguments = params.get("arguments").cloned().unwrap_or(json!({}));
    let text = |key: &str| arguments.get(key).and_then(Value::as_str).unwrap_or("");
    let outcome = match params.get("name").and_then(Value::as_str).unwrap_or("") {
        "search_notes" => {
            let limit = arguments
                .get("limit")
                .and_then(Value::as_u64)
                .unwrap_or(SEARCH_LIMIT.0)
                .clamp(1, SEARCH_LIMIT.1) as usize;
            search(knowledge, text("query"), limit)
        }
        "read_note" => knowledge
            .read(text("path"))
            .map_err(|e| format!("cannot read {}: {e}", text("path"))),
        "list_notes" => list(knowledge, text("folder")),
        "read_database" => databases(knowledge, text("path")),
        name => Err(format!("unknown tool: {name}")),
    };
    let (text, failed) = match outcome {
        Ok(text) => (text, false),
        Err(text) => (text, true),
    };
    json!({ "content": [{ "type": "text", "text": text }], "isError": failed })
}

/// Notes matching a query, each with its path, title and best lines.
fn search(knowledge: &KnowledgeBase, query: &str, limit: usize) -> Result<String, String> {
    if query.trim().is_empty() {
        return Err("query is empty".into());
    }
    let (hits, truncated) = knowledge.search(query, limit).map_err(|e| e.to_string())?;
    if hits.is_empty() {
        return Ok(format!("No note contains every word of \"{query}\"."));
    }
    let mut out = String::new();
    for hit in hits {
        out.push_str(&format!("## {}\npath: {}\n", hit.title, hit.path));
        for (line, excerpt) in hit.lines {
            out.push_str(&format!("{line}: {excerpt}\n"));
        }
        out.push('\n');
    }
    if truncated {
        out.push_str("(The workspace is large; only part of it was searched.)\n");
    }
    Ok(out)
}

/// Notes under a folder, one per line.
fn list(knowledge: &KnowledgeBase, folder: &str) -> Result<String, String> {
    let (notes, truncated) = knowledge
        .list(folder)
        .map_err(|e| format!("cannot list {folder}: {e}"))?;
    let mut out: String = notes
        .iter()
        .map(|note| format!("- {} — {}\n", note.path, note.title))
        .collect();
    if notes.is_empty() {
        out.push_str("No notes.\n");
    }
    if truncated {
        out.push_str("(The list stops early: the workspace is large.)\n");
    }
    Ok(out)
}

/// One Markdown table cell: pipes escaped and line breaks flattened.
fn cell(value: &str) -> String {
    value.replace('|', "\\|").replace(['\r', '\n'], " ")
}

/// A database table as a Markdown table.
fn markdown_table(table: &DatabaseTable) -> String {
    let names: Vec<String> = table.columns.iter().map(|c| cell(&c.name)).collect();
    let mut out = format!(
        "| {} |\n|{}\n",
        names.join(" | "),
        " --- |".repeat(names.len())
    );
    for row in &table.rows {
        let values: Vec<String> = table
            .columns
            .iter()
            .map(|c| cell(row.cells.get(&c.name).map_or("", String::as_str)))
            .collect();
        out.push_str(&format!("| {} |\n", values.join(" | ")));
    }
    if table.truncated {
        out.push_str(&format!("(Only the first {MAX_KNOWLEDGE_ROWS} rows.)\n"));
    }
    out
}

/// Every SQLite table a note shows, or why each could not be read.
fn databases(knowledge: &KnowledgeBase, path: &str) -> Result<String, String> {
    let views = knowledge
        .databases(path)
        .map_err(|e| format!("cannot read {path}: {e}"))?;
    if views.is_empty() {
        return Ok(format!("{path} has no SQLite database block."));
    }
    Ok(views
        .into_iter()
        .map(|(view, rows)| match rows {
            Ok(table) => format!(
                "## {} ({})\n{}",
                view.table,
                view.path,
                markdown_table(&table)
            ),
            Err(e) => format!("## {} ({})\ncannot read: {e}\n", view.table, view.path),
        })
        .collect::<Vec<_>>()
        .join("\n"))
}
