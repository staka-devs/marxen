//! SQLite-backed database views through rusqlite.

use crate::application::ports::TableStore;
use crate::contracts::{DatabaseColumn, DatabaseEdit, DatabaseRow, DatabaseTable, WorkspaceError};
use crate::domain::database::{create_table_statement, sqlite_column_type, sqlite_identifier};
use rusqlite::{types::ValueRef, Connection, OpenFlags};
use std::collections::BTreeMap;
use std::path::Path;

/// Native SQLite table store; each call opens its own short-lived connection.
pub struct SqliteTables;

/// Map a SQLite failure to the workspace error shown by the view.
fn io(error: rusqlite::Error) -> WorkspaceError {
    WorkspaceError::Io {
        detail: error.to_string(),
    }
}

/// Open the file and create a missing table from the block's `schema`, or a starter table.
fn open(
    file: &Path,
    table: &str,
    schema: Option<&str>,
) -> Result<(Connection, String), WorkspaceError> {
    let quoted = sqlite_identifier(table)?;
    let connection = Connection::open(file).map_err(io)?;
    let exists: bool = connection
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?1)",
            [table],
            |row| row.get(0),
        )
        .map_err(io)?;
    if !exists {
        let create = match schema {
            Some(sql) => create_table_statement(sql, table)?.to_owned(),
            None => format!("CREATE TABLE {quoted} (id INTEGER PRIMARY KEY, title TEXT)"),
        };
        connection.execute(&create, []).map_err(io)?;
    }
    Ok((connection, quoted))
}

/// Render one stored value as the text a cell shows.
fn cell(value: ValueRef<'_>) -> String {
    match value {
        ValueRef::Null => String::new(),
        ValueRef::Integer(n) => n.to_string(),
        ValueRef::Real(n) => n.to_string(),
        ValueRef::Text(text) => String::from_utf8_lossy(text).into_owned(),
        ValueRef::Blob(bytes) => format!("<{} bytes>", bytes.len()),
    }
}

/// Declared-type markers of columns the store fills in: creation and last edit
/// time, who created and last edited the row, and an ID counting up from 1.
const CREATED: &str = "CREATED_TIME";
const EDITED: &str = "EDITED_TIME";
const CREATED_BY: &str = "CREATED_BY";
const EDITED_BY: &str = "EDITED_BY";
const UNIQUE_ID: &str = "UNIQUE_ID";
const FILLED: [&str; 5] = [CREATED, EDITED, CREATED_BY, EDITED_BY, UNIQUE_ID];

/// The signed-in user's name, as the operating system knows it.
fn user_name() -> String {
    std::env::var("USERNAME")
        .or_else(|_| std::env::var("USER"))
        .unwrap_or_default()
}

/// Columns from `table_info`; primary keys and time stamps are not edited in place.
fn columns(connection: &Connection, quoted: &str) -> Result<Vec<DatabaseColumn>, WorkspaceError> {
    let mut info = connection
        .prepare(&format!("PRAGMA table_info({quoted})"))
        .map_err(io)?;
    let columns = info
        .query_map([], |row| {
            let kind = row.get::<_, String>(2)?;
            let stamp = FILLED
                .iter()
                .any(|marker| kind.to_ascii_uppercase().contains(marker));
            Ok(DatabaseColumn {
                name: row.get::<_, String>(1)?,
                editable: row.get::<_, i64>(5)? == 0 && !stamp,
                kind,
            })
        })
        .map_err(io)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(io)?;
    Ok(columns)
}

/// Fill one row's columns whose declared type has one of `markers`: the local
/// time, the user's name, or the next ID.
fn stamp(
    connection: &Connection,
    quoted: &str,
    rowid: i64,
    markers: &[&str],
) -> Result<(), WorkspaceError> {
    for column in columns(connection, quoted)? {
        let declared = column.kind.to_ascii_uppercase();
        let Some(marker) = markers.iter().find(|marker| declared.contains(*marker)) else {
            continue;
        };
        let target = sqlite_identifier(&column.name)?;
        let update =
            |value: &str| format!("UPDATE {quoted} SET {target} = {value} WHERE rowid = ?1");
        match *marker {
            CREATED_BY | EDITED_BY => {
                connection.execute(&update("?2"), rusqlite::params![rowid, user_name()])
            }
            UNIQUE_ID => connection.execute(
                &update(&format!(
                    "(SELECT COALESCE(MAX({target}), 0) + 1 FROM {quoted})"
                )),
                [rowid],
            ),
            _ => connection.execute(
                &update("strftime('%Y-%m-%d %H:%M', 'now', 'localtime')"),
                [rowid],
            ),
        }
        .map_err(io)?;
    }
    Ok(())
}

/// Read columns from `table_info` and up to `limit` rows keyed by `rowid`.
fn rows(
    connection: &Connection,
    quoted: &str,
    limit: usize,
) -> Result<DatabaseTable, WorkspaceError> {
    let columns = columns(connection, quoted)?;
    let mut select = connection
        .prepare(&format!("SELECT rowid, * FROM {quoted} LIMIT ?1"))
        .map_err(io)?;
    let mut rows = Vec::new();
    let mut cursor = select.query([limit as i64 + 1]).map_err(io)?;
    while let Some(row) = cursor.next().map_err(io)? {
        let mut cells = BTreeMap::new();
        for (index, column) in columns.iter().enumerate() {
            cells.insert(
                column.name.clone(),
                cell(row.get_ref(index + 1).map_err(io)?),
            );
        }
        rows.push(DatabaseRow {
            id: cell(row.get_ref(0).map_err(io)?),
            cells,
            path: None,
        });
    }
    let truncated = rows.len() > limit;
    rows.truncate(limit);
    Ok(DatabaseTable {
        columns,
        rows,
        truncated,
    })
}

impl TableStore for SqliteTables {
    /// Open (creating a missing table from the block schema) and read the rows.
    fn read(
        &self,
        file: &Path,
        table: &str,
        schema: Option<&str>,
        limit: usize,
    ) -> Result<DatabaseTable, WorkspaceError> {
        let (connection, quoted) = open(file, table, schema)?;
        rows(&connection, &quoted, limit)
    }

    /// Open the file read-only and refuse a missing file or table instead of creating it.
    fn read_existing(
        &self,
        file: &Path,
        table: &str,
        limit: usize,
    ) -> Result<DatabaseTable, WorkspaceError> {
        let quoted = sqlite_identifier(table)?;
        let connection = Connection::open_with_flags(
            file,
            OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
        )
        .map_err(|_| WorkspaceError::NotFound)?;
        let exists: bool = connection
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?1)",
                [table],
                |row| row.get(0),
            )
            .map_err(io)?;
        if !exists {
            return Err(WorkspaceError::NotFound);
        }
        rows(&connection, &quoted, limit)
    }

    /// Insert, delete or update rows with bound values, and add, rename or drop columns by quoted name.
    fn edit(
        &self,
        file: &Path,
        table: &str,
        schema: Option<&str>,
        edit: &DatabaseEdit,
    ) -> Result<(), WorkspaceError> {
        let (connection, quoted) = open(file, table, schema)?;
        /// Parse a row id sent back by the view.
        fn rowid(id: &str) -> Result<i64, WorkspaceError> {
            id.parse().map_err(|_| WorkspaceError::NotFound)
        }
        match edit {
            DatabaseEdit::AddRow => {
                connection
                    .execute(&format!("INSERT INTO {quoted} DEFAULT VALUES"), [])
                    .map_err(io)?;
                return stamp(
                    &connection,
                    &quoted,
                    connection.last_insert_rowid(),
                    &FILLED,
                );
            }
            DatabaseEdit::SetCell { id, column, value } => {
                let changed = connection
                    .execute(
                        &format!(
                            "UPDATE {quoted} SET {} = ?1 WHERE rowid = ?2",
                            sqlite_identifier(column)?
                        ),
                        rusqlite::params![value, rowid(id)?],
                    )
                    .map_err(io)?;
                return match changed {
                    0 => Ok(()),
                    _ => stamp(&connection, &quoted, rowid(id)?, &[EDITED, EDITED_BY]),
                };
            }
            // SQLite cannot change a declared type in place: copy into a new column, then swap names.
            DatabaseEdit::ChangeColumnType {
                column,
                column_type,
            } => {
                let name = sqlite_identifier(column)?;
                let temporary = sqlite_identifier("marxen retype")?;
                connection.execute_batch(&format!(
                    "BEGIN;
                     ALTER TABLE {quoted} ADD COLUMN {temporary} {};
                     UPDATE {quoted} SET {temporary} = {name};
                     ALTER TABLE {quoted} DROP COLUMN {name};
                     ALTER TABLE {quoted} RENAME COLUMN {temporary} TO {name};
                     COMMIT;",
                    sqlite_column_type(column_type)?
                ))
            }
            DatabaseEdit::DeleteRow { id } => connection
                .execute(
                    &format!("DELETE FROM {quoted} WHERE rowid = ?1"),
                    [rowid(id)?],
                )
                .map(|_| ()),
            DatabaseEdit::AddColumn { name, column_type } => connection.execute_batch(&format!(
                "ALTER TABLE {quoted} ADD COLUMN {} {}",
                sqlite_identifier(name)?,
                sqlite_column_type(column_type)?
            )),
            DatabaseEdit::RenameColumn { column, name } => connection.execute_batch(&format!(
                "ALTER TABLE {quoted} RENAME COLUMN {} TO {}",
                sqlite_identifier(column)?,
                sqlite_identifier(name)?
            )),
            DatabaseEdit::DeleteColumn { column } => connection.execute_batch(&format!(
                "ALTER TABLE {quoted} DROP COLUMN {}",
                sqlite_identifier(column)?
            )),
        }
        .map_err(io)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    /// Create a starter table, then add, edit, widen and delete rows.
    fn edits_a_starter_table() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("tasks.sqlite");
        let store = SqliteTables;
        let empty = store.read(&file, "タスク", None, 10).unwrap();
        assert_eq!(empty.columns.len(), 2);
        assert!(!empty.columns[0].editable);
        store
            .edit(&file, "タスク", None, &DatabaseEdit::AddRow)
            .unwrap();
        store
            .edit(
                &file,
                "タスク",
                None,
                &DatabaseEdit::AddColumn {
                    name: "状態".into(),
                    column_type: "text".into(),
                },
            )
            .unwrap();
        store
            .edit(
                &file,
                "タスク",
                None,
                &DatabaseEdit::SetCell {
                    id: "1".into(),
                    column: "状態".into(),
                    value: "完了".into(),
                },
            )
            .unwrap();
        let table = store.read(&file, "タスク", None, 10).unwrap();
        assert_eq!(table.rows[0].cells["状態"], "完了");
        for edit in [
            DatabaseEdit::AddColumn {
                name: "期限".into(),
                column_type: "date".into(),
            },
            DatabaseEdit::RenameColumn {
                column: "状態".into(),
                name: "段階".into(),
            },
            DatabaseEdit::DeleteColumn {
                column: "期限".into(),
            },
        ] {
            store.edit(&file, "タスク", None, &edit).unwrap();
        }
        let table = store.read(&file, "タスク", None, 10).unwrap();
        let names: Vec<_> = table.columns.iter().map(|c| c.name.as_str()).collect();
        assert_eq!(names, ["id", "title", "段階"]);
        assert_eq!(table.rows[0].cells["段階"], "完了");
        assert!(store
            .edit(
                &file,
                "タスク",
                None,
                &DatabaseEdit::AddColumn {
                    name: "x".into(),
                    column_type: "blob); DROP TABLE x; --".into(),
                },
            )
            .is_err());
        assert!(store
            .edit(
                &file,
                "タスク",
                None,
                &DatabaseEdit::SetCell {
                    id: "1".into(),
                    column: "x\" = 1; --".into(),
                    value: "".into(),
                },
            )
            .is_err());
        store
            .edit(
                &file,
                "タスク",
                None,
                &DatabaseEdit::DeleteRow { id: "1".into() },
            )
            .unwrap();
        assert!(store
            .read(&file, "タスク", None, 10)
            .unwrap()
            .rows
            .is_empty());
    }

    #[test]
    /// Time stamp columns fill themselves and stay read-only; a retyped column keeps its values.
    fn stamps_rows_and_changes_column_types() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("db.sqlite");
        let store = SqliteTables;
        let schema =
            "CREATE TABLE t (名前 TEXT, 数 TEXT, 作成 TEXT_CREATED_TIME, 更新 TEXT_EDITED_TIME, 番号 UNIQUE_ID, 作成者 TEXT_CREATED_BY)";
        store.read(&file, "t", Some(schema), 10).unwrap();
        store.edit(&file, "t", None, &DatabaseEdit::AddRow).unwrap();
        let table = store.read(&file, "t", None, 10).unwrap();
        let created = table.rows[0].cells["作成"].clone();
        assert_eq!(created.len(), "2026-12-03 10:00".len());
        assert_eq!(table.rows[0].cells["更新"], created);
        assert!(!table.columns[2].editable && !table.columns[3].editable);
        assert!(!table.columns[4].editable && !table.columns[5].editable);
        assert_eq!(table.rows[0].cells["番号"], "1");
        assert_eq!(table.rows[0].cells["作成者"], user_name());
        store.edit(&file, "t", None, &DatabaseEdit::AddRow).unwrap();
        assert_eq!(
            store.read(&file, "t", None, 10).unwrap().rows[1].cells["番号"],
            "2"
        );
        store
            .edit(
                &file,
                "t",
                None,
                &DatabaseEdit::SetCell {
                    id: "1".into(),
                    column: "数".into(),
                    value: "12".into(),
                },
            )
            .unwrap();
        assert!(!store.read(&file, "t", None, 10).unwrap().rows[0].cells["更新"].is_empty());
        store
            .edit(
                &file,
                "t",
                None,
                &DatabaseEdit::ChangeColumnType {
                    column: "数".into(),
                    column_type: "number".into(),
                },
            )
            .unwrap();
        let table = store.read(&file, "t", None, 10).unwrap();
        let column = table.columns.iter().find(|c| c.name == "数").unwrap();
        assert_eq!(column.kind, "NUMERIC");
        assert_eq!(table.rows[0].cells["数"], "12");
        assert!(store
            .edit(
                &file,
                "t",
                None,
                &DatabaseEdit::ChangeColumnType {
                    column: "数".into(),
                    column_type: "blob); DROP TABLE t; --".into(),
                },
            )
            .is_err());
        assert_eq!(store.read(&file, "t", None, 10).unwrap().rows.len(), 2);
    }

    #[test]
    /// A block's CREATE TABLE defines a missing table once; declared types reach the view.
    fn creates_a_missing_table_from_the_block_schema() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("db.sqlite");
        let store = SqliteTables;
        let schema = "CREATE TABLE 本 (題名 TEXT, 読了 BOOLEAN, 日付 DATE);";
        let table = store.read(&file, "本", Some(schema), 10).unwrap();
        let kinds: Vec<_> = table
            .columns
            .iter()
            .map(|c| (c.name.as_str(), c.kind.as_str()))
            .collect();
        assert_eq!(
            kinds,
            [("題名", "TEXT"), ("読了", "BOOLEAN"), ("日付", "DATE")]
        );
        // The table exists now, so a changed schema no longer applies.
        let again = store
            .read(&file, "本", Some("CREATE TABLE 本 (x TEXT)"), 10)
            .unwrap();
        assert_eq!(again.columns.len(), 3);
        assert!(store
            .read(&file, "別", Some("CREATE TABLE 別 (x); DROP TABLE 本"), 10)
            .is_err());
        assert_eq!(store.read(&file, "本", None, 10).unwrap().columns.len(), 3);
        assert_eq!(
            store.read_existing(&file, "本", 10).unwrap().columns.len(),
            3
        );
        assert_eq!(
            store.read_existing(&file, "無い表", 10),
            Err(WorkspaceError::NotFound)
        );
        let missing = dir.path().join("missing.db");
        assert_eq!(
            store.read_existing(&missing, "本", 10),
            Err(WorkspaceError::NotFound)
        );
        assert!(!missing.exists());
    }
}
