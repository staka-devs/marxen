//! Pure rules for the read-only knowledge base that MCP clients query:
//! search terms and scoring, matching lines, note titles, and the SQLite
//! tables that `database` blocks name. Nothing here touches the disk.

use crate::domain::database::created_table;

/// Longest line excerpt returned for a match, in characters.
const MAX_EXCERPT_CHARS: usize = 200;

/// Lowercased, whitespace-separated search terms; empty when the query has none.
pub fn terms(query: &str) -> Vec<String> {
    query.split_whitespace().map(str::to_lowercase).collect()
}

/// Total occurrences of every term in `haystack`, or None when any term is missing.
pub fn score(haystack: &str, terms: &[String]) -> Option<usize> {
    let haystack = haystack.to_lowercase();
    terms.iter().try_fold(0, |total, term| {
        match haystack.matches(term.as_str()).count() {
            0 => None,
            count => Some(total + count),
        }
    })
}

/// Up to `max` lines (1-based number, trimmed and shortened text) that contain any term.
pub fn matching_lines(text: &str, terms: &[String], max: usize) -> Vec<(usize, String)> {
    text.lines()
        .enumerate()
        .filter(|(_, line)| {
            let lower = line.to_lowercase();
            terms.iter().any(|term| lower.contains(term.as_str()))
        })
        .take(max)
        .map(|(index, line)| {
            let line = line.trim();
            let mut excerpt: String = line.chars().take(MAX_EXCERPT_CHARS).collect();
            if line.chars().count() > MAX_EXCERPT_CHARS {
                excerpt.push('…');
            }
            (index + 1, excerpt)
        })
        .collect()
}

/// A note's title: its frontmatter `title:`, else its first `# ` heading, else its file name.
pub fn note_title(text: &str, path: &str) -> String {
    let mut lines = text.lines();
    if text.starts_with("---") {
        lines.next();
        for line in lines.by_ref() {
            if line.trim_end() == "---" {
                break;
            }
            if let Some(title) = line.strip_prefix("title:") {
                let title = title.trim().trim_matches(['"', '\'']);
                if !title.is_empty() {
                    return title.to_owned();
                }
            }
        }
    }
    lines
        .find_map(|line| line.strip_prefix("# ").map(str::trim))
        .filter(|title| !title.is_empty())
        .map(str::to_owned)
        .unwrap_or_else(|| {
            let name = path.rsplit('/').next().unwrap_or(path);
            name.strip_suffix(".md")
                .or_else(|| name.strip_suffix(".markdown"))
                .unwrap_or(name)
                .to_owned()
        })
}

/// A SQLite table a `database` block shows: its file (as written in the block) and table name.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SqliteView {
    pub path: String,
    pub table: String,
}

/// SQLite views named by the note's fenced `database` blocks, read like the editor reads them:
/// `sqlite:` and `table:` lines, or a `CREATE TABLE` alone (the note folder's `database.db`).
/// Folder views (their rows are notes) and blocks naming no SQLite table are skipped.
pub fn sqlite_views(text: &str) -> Vec<SqliteView> {
    let mut views = Vec::new();
    let mut lines = text.lines();
    while let Some(line) = lines.next() {
        let fence = line.trim_start();
        let marker = fence.chars().next().filter(|c| *c == '`' || *c == '~');
        let Some(marker) = marker else { continue };
        let width = fence.chars().take_while(|c| *c == marker).count();
        if width < 3 || !fence[width..].trim().eq_ignore_ascii_case("database") {
            continue;
        }
        let body: Vec<&str> = lines
            .by_ref()
            .take_while(|line| {
                let line = line.trim();
                !(line.chars().take_while(|c| *c == marker).count() >= width
                    && line.trim_start_matches(marker).is_empty())
            })
            .collect();
        let sql = body.iter().position(|line| {
            let mut words = line.split_whitespace();
            words
                .next()
                .is_some_and(|w| w.eq_ignore_ascii_case("CREATE"))
                && words
                    .next()
                    .is_some_and(|w| w.eq_ignore_ascii_case("TABLE"))
        });
        let field = |key: &str| {
            body[..sql.unwrap_or(body.len())].iter().find_map(|line| {
                let (name, value) = line.split_once(':')?;
                name.trim()
                    .eq_ignore_ascii_case(key)
                    .then(|| value.trim().to_owned())
            })
        };
        let created = sql.and_then(|start| created_table(&body[start..].join("\n")));
        let path = match (field("sqlite"), field("folder")) {
            (Some(path), None) if !path.is_empty() => path,
            (None, None) if created.is_some() => "database.db".to_owned(),
            _ => continue,
        };
        let table = field("table")
            .filter(|table| !table.is_empty())
            .or(created)
            .unwrap_or_else(|| "items".to_owned());
        views.push(SqliteView { path, table });
    }
    views
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    /// Every term must appear; the score counts all of their occurrences, case-insensitively.
    fn scores_notes_that_contain_every_term() {
        let terms = terms("  Rust  メモ ");
        assert_eq!(terms, ["rust", "メモ"]);
        assert_eq!(score("RUST のメモ。rust", &terms), Some(3));
        assert_eq!(score("rust だけ", &terms), None);
        assert_eq!(
            matching_lines("一行目\n  Rust を書く  \nメモ\n無関係", &terms, 1),
            [(2, "Rust を書く".to_owned())]
        );
        let long = format!("rust {}", "あ".repeat(300));
        assert!(matching_lines(&long, &terms, 3)[0].1.ends_with('…'));
    }

    #[test]
    /// Frontmatter titles win over headings, which win over the file name.
    fn titles_come_from_frontmatter_heading_or_name() {
        assert_eq!(
            note_title("---\ntitle: \"計画\"\n---\n# 見出し", "a.md"),
            "計画"
        );
        assert_eq!(
            note_title("---\ntags: x\n---\n本文\n# 見出し", "a.md"),
            "見出し"
        );
        assert_eq!(note_title("本文だけ", "notes/日記.md"), "日記");
    }

    #[test]
    /// SQLite views come from `sqlite:`/`table:` or a lone CREATE TABLE; folder views are skipped.
    fn reads_sqlite_views_from_database_blocks() {
        let note = [
            "# 一覧",
            "```database",
            "view: board",
            "CREATE TABLE \"タスク\" (名前 TEXT)",
            "```",
            "````database",
            "sqlite: /data/books.db",
            "table: 本",
            "````",
            "```database",
            "folder: notes",
            "```",
            "```ts",
            "sqlite: x.db",
            "```",
        ]
        .join("\n");
        assert_eq!(
            sqlite_views(&note),
            [
                SqliteView {
                    path: "database.db".into(),
                    table: "タスク".into()
                },
                SqliteView {
                    path: "/data/books.db".into(),
                    table: "本".into()
                },
            ]
        );
    }
}
