//! Read-only knowledge base over one workspace folder, for MCP clients such as Claude.
//!
//! Lists, searches and reads Markdown notes, and reads the SQLite tables their
//! `database` blocks show. Nothing here writes: files are read through the
//! same containment checks as the editor (no links, no escapes, bounded size)
//! and SQLite files are opened read-only.

use crate::application::ports::{TableStore, WorkspaceStorage};
use crate::contracts::{DatabaseTable, WorkspaceError};
use crate::domain::knowledge::{self, SqliteView};
use crate::domain::search::MAX_TEXT_BYTES;
use crate::domain::storage;
use std::path::{Path, PathBuf};
use std::sync::Arc;

/// Directory entries visited in one walk before the result is marked incomplete.
const MAX_ENTRIES: usize = 5000;
/// Notes considered in one walk before the result is marked incomplete.
const MAX_NOTES: usize = 2000;
/// Rows returned per database table.
pub const MAX_KNOWLEDGE_ROWS: usize = 200;

/// One note in a listing.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NoteSummary {
    pub path: String,
    pub title: String,
}

/// One note matching a search, with its best lines.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NoteHit {
    pub path: String,
    pub title: String,
    pub score: usize,
    /// 1-based line numbers and excerpts.
    pub lines: Vec<(usize, String)>,
}

/// Read-only access to one workspace folder.
pub struct KnowledgeBase {
    root: PathBuf,
    storage: Arc<dyn WorkspaceStorage>,
    tables: Arc<dyn TableStore>,
}

impl KnowledgeBase {
    /// Open an existing folder as the knowledge base root.
    pub fn open(
        root: &Path,
        storage: Arc<dyn WorkspaceStorage>,
        tables: Arc<dyn TableStore>,
    ) -> Result<Self, WorkspaceError> {
        let root = storage.canonicalize(root)?;
        if !storage.metadata(&root)?.directory {
            return Err(WorkspaceError::InvalidPath);
        }
        Ok(Self {
            root,
            storage,
            tables,
        })
    }

    /// The canonical root folder.
    pub fn root(&self) -> &Path {
        &self.root
    }

    /// Root-relative form of a client path: `/` or `\` separators, no leading slash.
    fn relative(path: &str) -> String {
        path.replace('\\', "/").trim_start_matches('/').to_owned()
    }

    /// Markdown notes under `folder` (recursively, in path order) and whether the walk stopped early.
    fn notes_under(&self, folder: &str) -> Result<(Vec<String>, bool), WorkspaceError> {
        let mut pending = vec![Self::relative(folder).trim_end_matches('/').to_owned()];
        let mut notes = Vec::new();
        let mut entries = 0;
        let mut truncated = false;
        while let Some(folder) = pending.pop() {
            let directory = match folder.is_empty() {
                true => self.root.clone(),
                false => self.storage.resolve(&self.root, &folder)?,
            };
            let (children, omitted) = self
                .storage
                .read_search_entries(&directory, MAX_ENTRIES.saturating_sub(entries))?;
            truncated |= omitted;
            for entry in children {
                entries += 1;
                let name = entry.file_name().to_string_lossy().to_string();
                if name == ".git" || name.starts_with(".marxen-") || entry.info.is_symlink() {
                    continue;
                }
                let path = storage::relative(&self.root, &entry.path())?;
                if self.storage.resolve(&self.root, &path).is_err() {
                    continue;
                }
                if entry.info.is_dir() {
                    pending.push(path);
                } else if entry.info.is_file() && storage::markdown(&entry.path()) {
                    if notes.len() == MAX_NOTES {
                        truncated = true;
                        break;
                    }
                    notes.push(path);
                }
            }
            if entries >= MAX_ENTRIES || notes.len() == MAX_NOTES {
                truncated |= !pending.is_empty();
                break;
            }
        }
        notes.sort();
        Ok((notes, truncated))
    }

    /// Text of one contained Markdown note, at most 1 MiB.
    pub fn read(&self, path: &str) -> Result<String, WorkspaceError> {
        let target = self.storage.resolve(&self.root, &Self::relative(path))?;
        if !storage::markdown(&target) {
            return Err(WorkspaceError::NotMarkdown);
        }
        self.storage.read_search_text(&target, MAX_TEXT_BYTES)
    }

    /// Notes under `folder` with their titles; unreadable notes are left out.
    pub fn list(&self, folder: &str) -> Result<(Vec<NoteSummary>, bool), WorkspaceError> {
        let (paths, truncated) = self.notes_under(folder)?;
        let notes = paths
            .into_iter()
            .filter_map(|path| {
                let text = self.read(&path).ok()?;
                Some(NoteSummary {
                    title: knowledge::note_title(&text, &path),
                    path,
                })
            })
            .collect();
        Ok((notes, truncated))
    }

    /// Notes containing every term of `query` (in their path or text), best first.
    pub fn search(
        &self,
        query: &str,
        limit: usize,
    ) -> Result<(Vec<NoteHit>, bool), WorkspaceError> {
        let terms = knowledge::terms(query);
        if terms.is_empty() {
            return Err(WorkspaceError::InvalidPath);
        }
        let (paths, truncated) = self.notes_under("")?;
        let mut hits: Vec<NoteHit> = paths
            .into_iter()
            .filter_map(|path| {
                let text = self.read(&path).ok()?;
                let score = knowledge::score(&format!("{path}\n{text}"), &terms)?;
                Some(NoteHit {
                    title: knowledge::note_title(&text, &path),
                    lines: knowledge::matching_lines(&text, &terms, 3),
                    path,
                    score,
                })
            })
            .collect();
        hits.sort_by(|a, b| b.score.cmp(&a.score).then_with(|| a.path.cmp(&b.path)));
        hits.truncate(limit);
        Ok((hits, truncated))
    }

    /// Resolve a block's SQLite path like the editor: from the note's folder, or the root with `/`.
    fn sqlite_file(&self, note: &str, path: &str) -> Result<PathBuf, WorkspaceError> {
        let mut segments: Vec<&str> = match path.starts_with(['/', '\\']) {
            true => Vec::new(),
            false => note.split('/').filter(|s| !s.is_empty()).collect(),
        };
        if !path.starts_with(['/', '\\']) {
            segments.pop();
        }
        for segment in path
            .split(['/', '\\'])
            .filter(|s| !s.is_empty() && *s != ".")
        {
            if segment != ".." {
                segments.push(segment);
            } else if segments.pop().is_none() {
                return Err(WorkspaceError::OutsideWorkspace);
            }
        }
        let relative = segments.join("/");
        let extension = relative
            .rsplit_once('.')
            .map(|(_, e)| e.to_ascii_lowercase());
        if !matches!(extension.as_deref(), Some("sqlite" | "sqlite3" | "db")) {
            return Err(WorkspaceError::InvalidPath);
        }
        self.storage.resolve(&self.root, &relative)
    }

    /// Rows of every SQLite table the note's `database` blocks show, read without changing anything.
    #[allow(clippy::type_complexity)]
    pub fn databases(
        &self,
        note: &str,
    ) -> Result<Vec<(SqliteView, Result<DatabaseTable, WorkspaceError>)>, WorkspaceError> {
        let note = Self::relative(note);
        let text = self.read(&note)?;
        Ok(knowledge::sqlite_views(&text)
            .into_iter()
            .map(|view| {
                let rows = self.sqlite_file(&note, &view.path).and_then(|file| {
                    self.tables
                        .read_existing(&file, &view.table, MAX_KNOWLEDGE_ROWS)
                });
                (view, rows)
            })
            .collect())
    }
}
