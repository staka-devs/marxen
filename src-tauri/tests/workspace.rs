use marxen_lib::application::document::DocumentActor;
use marxen_lib::application::workspace::Workspace;
use marxen_lib::contracts::*;
use marxen_lib::infrastructure::storage;
use std::fs;
use std::path::Path;
use tempfile::TempDir;

/// Open a temporary workspace with a separate disposable recovery root.
fn setup() -> (TempDir, TempDir, Workspace) {
    let root = tempfile::tempdir().unwrap();
    let recovery = tempfile::tempdir().unwrap();
    let workspace = marxen_lib::open_workspace(root.path(), recovery.path()).unwrap();
    (root, recovery, workspace)
}
/// Capture the snapshot identity and revision for a guarded save or workspace action.
fn request(snapshot: &DocumentSnapshot) -> SaveRequest {
    SaveRequest {
        location: None,
        document_id: snapshot.document_id.clone(),
        base_revision: snapshot.revision,
    }
}
/// Apply one GUI edit to the latest actor snapshot using half-open UTF-16 endpoints.
fn edit(actor: &DocumentActor, start: u32, end: u32, text: &str) -> DocumentSnapshot {
    let s = actor.snapshot();
    actor
        .apply_edits(EditRequest {
            document_id: s.document_id,
            base_revision: s.revision,
            source: EditSource::Gui,
            edits: vec![TextEdit {
                range: Utf16Range {
                    start: Utf16Offset(start),
                    end: Utf16Offset(end),
                },
                text: text.into(),
            }],
        })
        .unwrap()
}
/// Construct a half-open global UTF-16 range for an image or text operation.
fn range(start: u32, end: u32) -> Utf16Range {
    Utf16Range {
        start: Utf16Offset(start),
        end: Utf16Offset(end),
    }
}

#[test]
/// Preserve BOM, mixed newline styles and final newline state when a document is saved without a relevant edit.
fn exact_bytes_bom_mixed_newlines_and_final_newline_survive_save() {
    for bytes in [
        b"\xef\xbb\xbf# title\r\ntext\nend".as_slice(),
        b"a\r\n".as_slice(),
        b"a\n\n".as_slice(),
        b"".as_slice(),
    ] {
        let (root, _recovery, mut w) = setup();
        fs::write(root.path().join("a.md"), bytes).unwrap();
        let opened = w.open_markdown("a.md").unwrap();
        assert_eq!(opened.snapshot.text.as_bytes(), bytes);
        w.actor(&opened.snapshot.document_id.0)
            .unwrap()
            .save(request(&opened.snapshot))
            .unwrap();
        assert_eq!(fs::read(root.path().join("a.md")).unwrap(), bytes);
    }
}
#[test]
/// Require a range replacement to leave every byte outside the requested span unchanged.
fn range_edit_changes_only_requested_bytes() {
    let (root, _recovery, mut w) = setup();
    let bytes = "\u{feff}日本\r\nabc\r\nlast";
    fs::write(root.path().join("a.md"), bytes).unwrap();
    let doc = w.open_markdown("a.md").unwrap();
    let actor = w.actor(&doc.snapshot.document_id.0).unwrap();
    let changed = edit(actor, 5, 8, "😀");
    actor.save(request(&changed)).unwrap();
    assert_eq!(
        fs::read(root.path().join("a.md")).unwrap(),
        "\u{feff}日本\r\n😀\r\nlast".as_bytes()
    );
}
#[test]
/// Refuse a save after external replacement or deletion without overwriting the observed disk state.
fn fingerprint_conflict_and_deletion_never_overwrite_disk() {
    let (root, _recovery, mut w) = setup();
    let doc = w.create("a.md", "abc").unwrap();
    let actor = w.actor(&doc.snapshot.document_id.0).unwrap();
    let changed = edit(actor, 0, 3, "xyz");
    fs::write(root.path().join("a.md"), b"def").unwrap();
    assert!(matches!(
        actor.save(request(&changed)),
        Err(marxen_lib::application::document::ActorError::Workspace(
            WorkspaceError::Conflict { .. }
        ))
    ));
    assert_eq!(fs::read(root.path().join("a.md")).unwrap(), b"def");
    assert!(actor.snapshot().dirty);
    fs::remove_file(root.path().join("a.md")).unwrap();
    assert!(actor.save(request(&changed)).is_err());
    assert!(!root.path().join("a.md").exists());
}
#[test]
/// Emit each external change once and require an explicit reload before replacing the live buffer.
fn external_events_are_deduplicated_and_reload_is_explicit() {
    let (root, _recovery, mut w) = setup();
    let doc = w.create("a.md", "one").unwrap();
    fs::write(root.path().join("a.md"), "two").unwrap();
    assert!(matches!(
        w.poll().as_slice(),
        [WorkspaceEvent::ExternalChange {
            dirty: false,
            deleted: false,
            ..
        }]
    ));
    assert!(w.poll().is_empty());
    let actor = w.actor(&doc.snapshot.document_id.0).unwrap();
    assert_eq!(actor.snapshot().text, "one");
    let reloaded = actor.reload(request(&doc.snapshot)).unwrap();
    assert_eq!(reloaded.text, "two");
    assert_eq!(reloaded.revision, Revision(1));
    let changed = edit(actor, 0, 3, "gui");
    assert!(actor.reload(request(&changed)).is_err());
    fs::remove_file(root.path().join("a.md")).unwrap();
    assert!(matches!(
        w.poll().as_slice(),
        [WorkspaceEvent::ExternalChange {
            dirty: true,
            deleted: true,
            ..
        }]
    ));
}
#[test]
/// Preserve original disk bytes, dirty live text and recovery data when saving fails.
fn save_failure_keeps_original_dirty_text_and_recovery() {
    let (root, _recovery, mut w) = setup();
    let doc = w.create("a.md", "original").unwrap();
    let actor = w.actor(&doc.snapshot.document_id.0).unwrap();
    let changed = edit(actor, 0, 8, "pending");
    let path = root.path().join("a.md");
    let original_permissions = fs::metadata(&path).unwrap().permissions();
    let mut readonly = original_permissions.clone();
    readonly.set_readonly(true);
    fs::set_permissions(&path, readonly).unwrap();
    assert!(actor.save(request(&changed)).is_err());
    assert!(actor.snapshot().dirty);
    assert_eq!(fs::read(&path).unwrap(), b"original");
    assert_eq!(w.recovery_entries().unwrap().len(), 1);
    fs::set_permissions(&path, original_permissions).unwrap();
    actor.save(request(&changed)).unwrap();
    assert!(!actor.snapshot().dirty);
    assert!(w.recovery_entries().unwrap().is_empty());
}
#[test]
/// Issue #127: trash an unedited document's file, but never one edited since the given revision.
fn trash_document_moves_only_unedited_files_to_the_trash() {
    let (root, _recovery, mut w) = setup();
    let kept = w.create("kept.md", "ai").unwrap();
    let stale = request(&kept.snapshot);
    edit(w.actor(&kept.snapshot.document_id.0).unwrap(), 0, 2, "user");
    assert!(w.trash_document(stale).is_err());
    assert!(root.path().join("kept.md").exists());

    let created = w.create("created.md", "ai").unwrap();
    w.trash_document(request(&created.snapshot)).unwrap();
    assert!(!root.path().join("created.md").exists());
    assert!(w.actor(&created.snapshot.document_id.0).is_err());
}
#[test]
/// Keep the document open when closing is cancelled or the requested pre-close save fails.
fn close_cancel_retains_buffer_and_save_failure_prevents_close() {
    let (root, _recovery, mut w) = setup();
    let doc = w.create("a.md", "one").unwrap();
    let s = edit(w.actor(&doc.snapshot.document_id.0).unwrap(), 0, 3, "two");
    assert!(!w.close(request(&s), CloseAction::Cancel).unwrap());
    assert_eq!(w.actor(&s.document_id.0).unwrap().snapshot(), s);
    assert!(matches!(
        w.ensure_clean(),
        Err(WorkspaceError::UnsavedChanges { .. })
    ));
    fs::write(root.path().join("a.md"), "ext").unwrap();
    assert!(w.close(request(&s), CloseAction::Save).is_err());
    assert!(w.actor(&s.document_id.0).is_ok());
    assert!(w.close(request(&s), CloseAction::Discard).unwrap());
    assert!(w.actor(&s.document_id.0).is_err());
    assert!(w.recovery_entries().unwrap().is_empty());
}
#[test]
/// Exercise workspace navigation and document lifecycle while retaining safe paths and stable identities.
fn listing_open_create_rename_and_tabs_are_safe() {
    let (root, _recovery, mut w) = setup();
    fs::create_dir(root.path().join("notes")).unwrap();
    fs::write(root.path().join("other.txt"), "text").unwrap();
    let a = w.create("notes/a.md", "abc").unwrap();
    let b = w.create("b.markdown", "def").unwrap();
    assert_ne!(a.snapshot.document_id, b.snapshot.document_id);
    assert_eq!(w.open_markdown("notes/a.md").unwrap(), a);
    assert!(w.create("b.markdown", "overwrite").is_err());
    assert!(w.open_markdown("other.txt").is_err());
    let s = edit(w.actor(&a.snapshot.document_id.0).unwrap(), 0, 1, "X");
    let renamed = w.rename(request(&s), "notes/renamed.md").unwrap();
    assert_eq!(renamed.snapshot.document_id, s.document_id);
    assert_eq!(renamed.snapshot.revision, s.revision);
    assert_eq!(renamed.snapshot.text, s.text);
    assert_eq!(renamed.snapshot.dirty, s.dirty);
    assert_eq!(
        renamed.snapshot.location.as_ref().unwrap().path.as_deref(),
        Some("notes/renamed.md")
    );
    assert_eq!(
        renamed.snapshot.location.as_ref().unwrap().position,
        s.location.as_ref().unwrap().position + 1
    );
    assert!(!root.path().join("notes/a.md").exists());
    assert_eq!(
        fs::read(root.path().join("notes/renamed.md")).unwrap(),
        b"abc"
    );
    assert!(w.rename(request(&s), "b.markdown").is_err());
    assert_eq!(
        w.actor(&s.document_id.0).unwrap().undo().unwrap().text,
        "abc"
    );
    assert_eq!(
        w.actor(&b.snapshot.document_id.0).unwrap().snapshot().text,
        "def"
    );
    assert_eq!(w.list("").unwrap()[0].name, "notes");
}

#[test]
/// Rename a dirty UTF-8 actor without saving its edits, replacing its identity, or resetting Undo.
fn text_rename_preserves_revision_dirty_undo_and_save_destination() {
    let (root, _recovery, mut w) = setup();
    fs::write(root.path().join("notes.txt"), "original").unwrap();
    let doc = w.open_text_file("notes.txt").unwrap();
    let changed = edit(
        w.actor(&doc.snapshot.document_id.0).unwrap(),
        0,
        8,
        "日本😀",
    );
    let renamed = w.rename(request(&changed), "renamed.rs").unwrap();
    assert_eq!(renamed.snapshot.document_id, changed.document_id);
    assert_eq!(renamed.snapshot.revision, changed.revision);
    assert_eq!(renamed.snapshot.text, changed.text);
    assert!(renamed.snapshot.dirty);
    assert!(!root.path().join("notes.txt").exists());
    assert_eq!(
        fs::read_to_string(root.path().join("renamed.rs")).unwrap(),
        "original"
    );
    let actor = w.actor(&changed.document_id.0).unwrap();
    let undone = actor.undo().unwrap();
    assert_eq!(undone.text, "original");
    let changed = edit(actor, 0, 8, "saved");
    actor.save(request(&changed)).unwrap();
    assert_eq!(
        fs::read_to_string(root.path().join("renamed.rs")).unwrap(),
        "saved"
    );
}

#[test]
/// Require a native image fingerprint and preserve both files when bytes or destinations conflict.
fn image_rename_checks_bytes_kind_collision_and_does_not_open_actors() {
    let (root, _recovery, w) = setup();
    let bytes = b"\x89PNG\r\n\x1a\nimage";
    fs::write(root.path().join("photo.png"), bytes).unwrap();
    fs::write(root.path().join("occupied.png"), bytes).unwrap();
    let captured = w.load_workspace_image("photo.png").unwrap();
    let fingerprint = marxen_lib::domain::storage::Fingerprint(captured.fingerprint);
    assert!(matches!(
        w.rename_image("photo.png", "occupied.png", fingerprint.clone()),
        Err(WorkspaceError::AlreadyExists)
    ));
    assert!(matches!(
        w.rename_image("photo.png", "photo.jpg", fingerprint.clone()),
        Err(WorkspaceError::InvalidImage)
    ));
    fs::write(root.path().join("photo.png"), b"\x89PNG\r\n\x1a\nchanged").unwrap();
    assert!(matches!(
        w.rename_image("photo.png", "new.png", fingerprint),
        Err(WorkspaceError::Conflict { .. })
    ));
    assert!(!root.path().join("new.png").exists());
    let captured = w.load_workspace_image("photo.png").unwrap();
    let entry = w
        .rename_image(
            "photo.png",
            "new.png",
            marxen_lib::domain::storage::Fingerprint(captured.fingerprint),
        )
        .unwrap();
    assert_eq!(entry.path, "new.png");
    assert_eq!(entry.kind, Some(WorkspaceFileKind::Image));
    assert!(!root.path().join("photo.png").exists());
    assert_eq!(fs::read(root.path().join("occupied.png")).unwrap(), bytes);
    assert!(w.documents().unwrap().is_empty());
}

#[test]
/// Preserve nested files and refuse roots, collisions, self moves, missing sources and open dirty descendants.
fn folder_rename_is_contained_and_never_closes_open_descendants() {
    let (root, _recovery, mut w) = setup();
    fs::create_dir_all(root.path().join("notes/child")).unwrap();
    fs::create_dir(root.path().join("occupied")).unwrap();
    fs::write(root.path().join("notes/child/a.txt"), "original").unwrap();
    assert!(matches!(
        w.rename_folder("", "new"),
        Err(WorkspaceError::InvalidPath)
    ));
    assert!(matches!(
        w.rename_folder("notes", "notes/child/new"),
        Err(WorkspaceError::InvalidPath)
    ));
    assert!(matches!(
        w.rename_folder("notes", "occupied"),
        Err(WorkspaceError::AlreadyExists)
    ));
    assert!(w.rename_folder("gone", "new").is_err());
    let doc = w.open_text_file("notes/child/a.txt").unwrap();
    let changed = edit(
        w.actor(&doc.snapshot.document_id.0).unwrap(),
        0,
        8,
        "pending",
    );
    assert!(matches!(
        w.rename_folder("notes", "new"),
        Err(WorkspaceError::FolderOpenDocuments)
    ));
    assert_eq!(w.actor(&changed.document_id.0).unwrap().snapshot(), changed);
    assert_eq!(
        fs::read_to_string(root.path().join("notes/child/a.txt")).unwrap(),
        "original"
    );
    assert!(w.close(request(&changed), CloseAction::Discard).unwrap());
    assert_eq!(w.rename_folder("notes", "new").unwrap().path, "new");
    assert!(root.path().join("new/child/a.txt").is_file());
    assert!(!root.path().join("notes").exists());
}

#[test]
/// Refuse image and folder operations through a link to another workspace.
fn rename_refuses_link_escape_for_source_and_destination() {
    let (root, _recovery, w) = setup();
    let outside = tempfile::tempdir().unwrap();
    make_link(outside.path(), &root.path().join("link"));
    fs::write(outside.path().join("photo.png"), b"\x89PNG\r\n\x1a\nimage").unwrap();
    fs::create_dir(outside.path().join("folder")).unwrap();
    fs::create_dir(root.path().join("safe")).unwrap();
    fs::write(root.path().join("photo.png"), b"\x89PNG\r\n\x1a\nimage").unwrap();
    let fingerprint = marxen_lib::domain::storage::Fingerprint(
        w.load_workspace_image("photo.png").unwrap().fingerprint,
    );
    assert!(matches!(
        w.rename_image("link/photo.png", "new.png", fingerprint.clone()),
        Err(WorkspaceError::OutsideWorkspace)
    ));
    assert!(matches!(
        w.rename_image("photo.png", "link/new.png", fingerprint),
        Err(WorkspaceError::OutsideWorkspace)
    ));
    assert!(matches!(
        w.rename_folder("link/folder", "new"),
        Err(WorkspaceError::OutsideWorkspace)
    ));
    assert!(matches!(
        w.rename_folder("safe", "link/new"),
        Err(WorkspaceError::OutsideWorkspace)
    ));
    assert!(outside.path().join("photo.png").exists());
    assert!(outside.path().join("folder").is_dir());
}
#[test]
/// Reject rooted and traversal paths, Windows alternate streams and reserved device names.
fn traversal_absolute_ads_and_reserved_names_are_rejected() {
    let (root, _recovery, mut w) = setup();
    for path in [
        "../outside.md",
        "/abs.md",
        "C:/a.md",
        "a.md:stream",
        "a\\b.md",
        "CON.md",
        ".marxen-save-x.md",
        "a?.md",
        "x./a.md",
    ] {
        assert!(w.create(path, "unsafe").is_err(), "{path}");
    }
    fs::write(root.path().join("invalid.md"), [0xff]).unwrap();
    assert!(matches!(
        w.open_markdown("invalid.md"),
        Err(WorkspaceError::InvalidUtf8)
    ));
}
/// Create the platform-specific symlink or junction used to exercise workspace containment.
fn make_link(target: &Path, link: &Path) {
    #[cfg(unix)]
    std::os::unix::fs::symlink(target, link).unwrap();
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let status = std::process::Command::new("powershell.exe")
            .creation_flags(0x08000000)
            .args(["-NoProfile", "-NonInteractive", "-Command"])
            .arg(format!(
                "New-Item -ItemType Junction -Path '{}' -Target '{}' -ErrorAction Stop | Out-Null",
                link.display(),
                target.display()
            ))
            .status()
            .unwrap();
        assert!(status.success());
    }
}
#[test]
/// Refuse file access redirected outside the workspace during both open and save.
fn external_symlink_or_junction_is_rejected_for_open_and_save() {
    let (root, _recovery, mut w) = setup();
    let outside = tempfile::tempdir().unwrap();
    fs::write(outside.path().join("a.md"), "outside").unwrap();
    make_link(outside.path(), &root.path().join("link"));
    assert!(w.open_markdown("link/a.md").is_err());
    fs::create_dir(root.path().join("notes")).unwrap();
    let doc = w.create("notes/a.md", "original").unwrap();
    let actor = w.actor(&doc.snapshot.document_id.0).unwrap();
    let s = edit(actor, 0, 8, "pending");
    fs::rename(root.path().join("notes"), root.path().join("moved")).unwrap();
    make_link(outside.path(), &root.path().join("notes"));
    assert!(actor.save(request(&s)).is_err());
    assert_eq!(fs::read(outside.path().join("a.md")).unwrap(), b"outside");
}
#[test]
/// Search authoritative dirty buffer text and return matches in global UTF-16 coordinates.
fn search_uses_unsaved_neovim_text_and_utf16_ranges() {
    let (_root, _recovery, mut w) = setup();
    let doc = w.create("a.md", "a😀日本\n日本").unwrap();
    let s = edit(w.actor(&doc.snapshot.document_id.0).unwrap(), 6, 8, "変更");
    let found = w.search("日本").unwrap();
    assert_eq!(found.len(), 1);
    assert_eq!(found[0].range, range(3, 5));
    assert_eq!(found[0].revision, Some(s.revision));
    assert_eq!(found[0].line, 1);
}

#[test]
/// Apply native one/all plans exactly at acknowledged revisions and leave disk unsaved.
fn native_search_replacement_plans_are_exact_and_do_not_save() {
    let (root, _recovery, mut workspace) = setup();
    fs::write(root.path().join("notes.txt"), "😀cat cat").unwrap();
    let options = SearchOptions::default();
    let found = workspace
        .search_with_options("cat", &options, &workspace.info().root)
        .unwrap();
    assert_eq!(found.limit, None);
    assert_eq!(found.matches.len(), 2);
    assert_eq!(found.matches[1].preview_range, range(6, 9));
    let hit = &found.matches[1];
    let plan = workspace
        .plan_search_replacement(SearchReplaceRequest {
            location: None,
            document_id: None,
            scope: None,
            root: workspace.info().root,
            path: hit.path.clone(),
            query: "cat".into(),
            options: options.clone(),
            replacement: "$1".into(),
            content_token: hit.content_token.clone(),
            revision: hit.revision,
            range: Some(hit.range.clone()),
        })
        .unwrap();
    assert_eq!(plan.edits.len(), 1);
    let snapshot = workspace
        .actor(&plan.document.snapshot.document_id.0)
        .unwrap()
        .apply_edits(EditRequest {
            document_id: plan.document.snapshot.document_id.clone(),
            base_revision: plan.document.snapshot.revision,
            source: EditSource::Gui,
            edits: plan.edits,
        })
        .unwrap();
    assert_eq!(snapshot.text, "😀cat $1");
    assert!(snapshot.dirty);
    let refreshed = workspace
        .search_with_options(
            r"cat\|\$1",
            &SearchOptions {
                regex: true,
                ..options.clone()
            },
            &workspace.info().root,
        )
        .unwrap();
    let hit = &refreshed.matches[0];
    let plan = workspace
        .plan_search_replacement(SearchReplaceRequest {
            location: None,
            document_id: None,
            scope: None,
            root: workspace.info().root,
            path: hit.path.clone(),
            query: r"cat\|\$1".into(),
            options: SearchOptions {
                regex: true,
                ..options
            },
            replacement: "".into(),
            content_token: hit.content_token.clone(),
            revision: hit.revision,
            range: None,
        })
        .unwrap();
    assert_eq!(plan.edits.len(), 2);
    let snapshot = workspace
        .actor(&plan.document.snapshot.document_id.0)
        .unwrap()
        .apply_edits(EditRequest {
            document_id: plan.document.snapshot.document_id.clone(),
            base_revision: plan.document.snapshot.revision,
            source: EditSource::Gui,
            edits: plan.edits,
        })
        .unwrap();
    assert_eq!(snapshot.text, "😀 ");
    assert_eq!(
        fs::read_to_string(root.path().join("notes.txt")).unwrap(),
        "😀cat cat"
    );
}

#[test]
/// Reject changed closed-file content, changed buffer revisions, wrong roots and guessed ranges.
fn native_search_plan_rejects_stale_sources_and_contexts() {
    let (root, _recovery, mut workspace) = setup();
    fs::write(root.path().join("a.md"), "cat").unwrap();
    let options = SearchOptions::default();
    let found = workspace
        .search_with_options("cat", &options, &workspace.info().root)
        .unwrap();
    let hit = &found.matches[0];
    let request = SearchReplaceRequest {
        location: None,
        document_id: None,
        scope: None,
        root: workspace.info().root,
        path: hit.path.clone(),
        query: "cat".into(),
        options,
        replacement: "dog".into(),
        content_token: hit.content_token.clone(),
        revision: hit.revision,
        range: Some(hit.range.clone()),
    };
    fs::write(root.path().join("a.md"), "cat changed").unwrap();
    assert_eq!(
        workspace
            .plan_search_replacement(request.clone())
            .unwrap_err(),
        WorkspaceError::StaleSearch
    );
    assert!(workspace.documents().unwrap().is_empty());
    fs::write(root.path().join("a.md"), "cat").unwrap();
    let opened = workspace.open_markdown("a.md").unwrap();
    let mut request = request;
    request.revision = Some(opened.snapshot.revision);
    edit(
        workspace.actor(&opened.snapshot.document_id.0).unwrap(),
        0,
        3,
        "cat",
    );
    assert_eq!(
        workspace
            .plan_search_replacement(request.clone())
            .unwrap_err(),
        WorkspaceError::StaleSearch
    );
    request.revision = None;
    request.range = Some(range(1, 3));
    assert_eq!(
        workspace
            .plan_search_replacement(request.clone())
            .unwrap_err(),
        WorkspaceError::StaleSearch
    );
    request.root = "other".into();
    assert_eq!(
        workspace.plan_search_replacement(request).unwrap_err(),
        WorkspaceError::StaleSearch
    );
    assert_eq!(
        workspace
            .search_with_options("cat", &SearchOptions::default(), "other")
            .unwrap_err(),
        WorkspaceError::StaleSearch
    );
}

#[test]
/// Expose incomplete counts, permit an exact displayed single edit and reject exhaustive plans.
fn native_search_limits_do_not_authorize_replace_all() {
    let (root, _recovery, mut workspace) = setup();
    fs::write(root.path().join("a.txt"), "cat ".repeat(2001)).unwrap();
    fs::write(root.path().join("large.txt"), "cat".repeat(400000)).unwrap();
    fs::write(root.path().join("ignored.png"), "cat").unwrap();
    let options = SearchOptions::default();
    let found = workspace
        .search_with_options("cat", &options, &workspace.info().root)
        .unwrap();
    assert_eq!(found.matches.len(), 2000);
    assert_eq!(found.limit, Some(SearchLimit::Matches));
    assert!(found.matches.iter().all(|hit| hit.path == "a.txt"));
    let hit = &found.matches[1999];
    let request = SearchReplaceRequest {
        location: None,
        document_id: None,
        scope: None,
        root: workspace.info().root,
        path: hit.path.clone(),
        query: "cat".into(),
        options,
        replacement: "dog".into(),
        content_token: hit.content_token.clone(),
        revision: hit.revision,
        range: Some(hit.range.clone()),
    };
    let plan = workspace.plan_search_replacement(request.clone()).unwrap();
    assert_eq!(plan.edits.len(), 1);
    assert_eq!(plan.edits[0].range, hit.range);
    assert_eq!(
        workspace
            .plan_search_replacement(SearchReplaceRequest {
                range: None,
                ..request
            })
            .unwrap_err(),
        WorkspaceError::SearchIncomplete
    );
    fs::write(root.path().join("a.txt"), "cat").unwrap();
    // The open authoritative buffer still contains the original text.
    let open = workspace.documents().unwrap().pop().unwrap();
    workspace
        .close(
            SaveRequest {
                location: None,
                document_id: open.snapshot.document_id,
                base_revision: open.snapshot.revision,
            },
            CloseAction::Discard,
        )
        .unwrap();
    let found = workspace
        .search_with_options("cat", &SearchOptions::default(), &workspace.info().root)
        .unwrap();
    assert_eq!(found.matches.len(), 1);
    assert_eq!(found.limit, Some(SearchLimit::FileBytes));
}

#[test]
/// Measure bounded conversion for 2000 late matches in near-1MiB text without requiring full results after a time limit.
fn native_search_late_match_conversion_budget() {
    let (root, _recovery, workspace) = setup();
    let text = format!("{}\n{}", "z".repeat(1_040_000), "cat ".repeat(2000));
    fs::write(root.path().join("late.txt"), &text).unwrap();
    let began = std::time::Instant::now();
    let result = workspace
        .search_with_options("cat", &SearchOptions::default(), &workspace.info().root)
        .unwrap();
    let elapsed = began.elapsed();
    eprintln!(
        "late-match conversion: bytes={} matches={} limit={:?} elapsed={elapsed:?}",
        text.len(),
        result.matches.len(),
        result.limit
    );
    assert!(matches!(result.limit, None | Some(SearchLimit::Time)));
    if result.limit.is_none() {
        assert_eq!(result.matches.len(), 2000);
    }
    for (index, hit) in result.matches.iter().enumerate() {
        assert_eq!(
            hit.range,
            range(1_040_001 + index as u32 * 4, 1_040_004 + index as u32 * 4)
        );
        assert_eq!(hit.line, 2);
        assert_eq!(
            &hit.preview[hit.preview_range.start.0 as usize..hit.preview_range.end.0 as usize],
            "cat"
        );
    }
}
#[test]
/// When invoked by the crash fixture, checkpoint an unsaved edit and terminate before normal cleanup.
fn crash_child() {
    let Ok(root) = std::env::var("MARXEN_CRASH_ROOT") else {
        return;
    };
    let recovery = std::env::var("MARXEN_CRASH_RECOVERY").unwrap();
    let mut w = marxen_lib::open_workspace(Path::new(&root), Path::new(&recovery)).unwrap();
    let doc = w.open_markdown("a.md").unwrap();
    edit(
        w.actor(&doc.snapshot.document_id.0).unwrap(),
        0,
        4,
        "recovered😀",
    );
    std::process::exit(79);
}
#[test]
/// Restore the last checkpoint after abrupt exit while preserving conflict protection for changed disk bytes.
fn abrupt_process_exit_restores_checkpoint_and_keeps_disk_conflict() {
    let (root, recovery, w) = setup();
    drop(w);
    fs::write(root.path().join("a.md"), "base").unwrap();
    let mut command = std::process::Command::new(std::env::current_exe().unwrap());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08000000);
    }
    let status = command
        .args(["--exact", "crash_child", "--nocapture"])
        .env("MARXEN_CRASH_ROOT", root.path())
        .env("MARXEN_CRASH_RECOVERY", recovery.path())
        .status()
        .unwrap();
    assert_eq!(status.code(), Some(79));
    assert_eq!(fs::read(root.path().join("a.md")).unwrap(), b"base");
    fs::write(root.path().join("a.md"), "external").unwrap();
    let mut w = marxen_lib::open_workspace(root.path(), recovery.path()).unwrap();
    let records = w.recovery_entries().unwrap();
    assert_eq!(records.len(), 1);
    assert!(records[0].conflict);
    let restored = w.restore(&records[0].document_id.0).unwrap();
    assert_eq!(restored.snapshot.text, "recovered😀");
    assert!(restored.snapshot.dirty);
    assert!(w
        .actor(&restored.snapshot.document_id.0)
        .unwrap()
        .save(request(&restored.snapshot))
        .is_err());
    assert_eq!(fs::read(root.path().join("a.md")).unwrap(), b"external");
}
#[test]
/// Keep the last acknowledged buffer revision recoverable when the native process dies.
fn neovim_exit_preserves_recoverable_last_acknowledged_revision() {
    let (_root, _recovery, mut w) = setup();
    assert!(!w.has_live_documents());
    let doc = w.create("a.md", "base").unwrap();
    assert!(w.has_live_documents());
    let actor = w.actor(&doc.snapshot.document_id.0).unwrap();
    let s = edit(actor, 0, 4, "pending");
    let _ = actor.nvim_command("qa!");
    assert!(actor.sync_from_nvim().is_err());
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(1);
    while actor.is_alive().unwrap() && std::time::Instant::now() < deadline {
        std::thread::sleep(std::time::Duration::from_millis(5));
    }
    assert!(!w.has_live_documents());
    assert_eq!(actor.snapshot(), s);
    assert_eq!(w.recovery_entries().unwrap()[0].revision, s.revision);
    assert!(w
        .poll()
        .iter()
        .any(|event| matches!(event, WorkspaceEvent::Error { .. })));
}
#[test]
/// Route native write requests through the same conflict checks and atomic writer as GUI saves.
fn vim_write_uses_same_conflict_aware_atomic_saver() {
    let (root, _recovery, mut w) = setup();
    let doc = w.create("a.md", "base").unwrap();
    let actor = w.actor(&doc.snapshot.document_id.0).unwrap();
    let s = edit(actor, 0, 4, "pending");
    actor.nvim_command("write").unwrap();
    let events = w.poll();
    assert!(events.iter().any(|e| matches!(e, WorkspaceEvent::Saved(_))));
    assert_eq!(fs::read(root.path().join("a.md")).unwrap(), b"pending");
    let actor = w.actor(&s.document_id.0).unwrap();
    let s = edit(actor, 0, 7, "again");
    fs::write(root.path().join("a.md"), "external").unwrap();
    actor.nvim_command("write").unwrap();
    assert!(w.poll().iter().any(|e| matches!(
        e,
        WorkspaceEvent::Error {
            error: WorkspaceError::Conflict { .. },
            ..
        }
    )));
    assert_eq!(fs::read(root.path().join("a.md")).unwrap(), b"external");
    assert!(w.actor(&s.document_id.0).unwrap().snapshot().dirty);
}
#[test]
/// Treat a GUI edit batch as one native Undo step and prevent Undo from removing initial loaded text.
fn gui_batch_is_one_undo_step_and_initial_text_is_undo_floor() {
    let (_root, _recovery, mut w) = setup();
    let doc = w.create("a.md", "abcdef").unwrap();
    let actor = w.actor(&doc.snapshot.document_id.0).unwrap();
    assert_eq!(actor.undo().unwrap().text, "abcdef");
    let s = actor.snapshot();
    actor
        .apply_edits(EditRequest {
            document_id: s.document_id,
            base_revision: s.revision,
            source: EditSource::Gui,
            edits: vec![
                TextEdit {
                    range: range(0, 1),
                    text: "A".into(),
                },
                TextEdit {
                    range: range(4, 6),
                    text: "EF".into(),
                },
            ],
        })
        .unwrap();
    assert_eq!(actor.snapshot().text, "AbcdEF");
    assert_eq!(actor.undo().unwrap().text, "abcdef");
    assert_eq!(actor.redo().unwrap().text, "AbcdEF");
    edit(actor, 1, 2, "B");
    assert_eq!(actor.undo().unwrap().text, "AbcdEF");
    assert_eq!(actor.undo().unwrap().text, "abcdef");
    assert_eq!(actor.undo().unwrap().text, "abcdef");
}
#[test]
/// Create a contained image asset only for a current revision and verify its inserted link can be loaded.
fn image_paste_is_contained_revision_checked_and_loadable() {
    let (root, _recovery, mut w) = setup();
    fs::create_dir(root.path().join("notes")).unwrap();
    let doc = w.create("notes/a.md", "😀").unwrap();
    let png = b"\x89PNG\r\n\x1a\npayload";
    let pasted = w
        .paste_image(
            request(&doc.snapshot),
            "images",
            "test.png",
            png,
            range(2, 2),
        )
        .unwrap();
    assert_eq!(pasted.snapshot.text, "😀![](images/test.png)");
    assert_eq!(
        w.load_image(&doc.snapshot.document_id.0, "images/test.png")
            .unwrap()
            .bytes,
        png
    );
    assert!(w
        .paste_image(
            request(&doc.snapshot),
            "images",
            "stale.png",
            png,
            range(2, 2)
        )
        .is_err());
    assert!(!root.path().join("notes/images/stale.png").exists());
    assert!(w
        .load_image(&doc.snapshot.document_id.0, "../../outside.png")
        .is_err());
    assert!(w
        .paste_image(
            request(&pasted.snapshot),
            "images",
            "../unsafe.png",
            png,
            range(2, 2)
        )
        .is_err());
    assert!(w
        .paste_image(
            request(&pasted.snapshot),
            "images",
            "unsafe.svg",
            b"<svg/>",
            range(2, 2)
        )
        .is_err());
}
#[test]
/// Paste into a configured nested folder, number repeated names and refuse folders that leave the workspace.
fn image_paste_uses_configured_folder_and_numbers_duplicates() {
    let (root, _recovery, mut w) = setup();
    fs::create_dir(root.path().join("notes")).unwrap();
    let doc = w.create("notes/a.md", "").unwrap();
    let png = b"\x89PNG\r\n\x1a\npayload";
    let first = w
        .paste_image(
            request(&doc.snapshot),
            "img/shots",
            "image.png",
            png,
            range(0, 0),
        )
        .unwrap();
    assert_eq!(first.path, "notes/img/shots/image.png");
    let second = w
        .paste_image(
            request(&first.snapshot),
            "img/shots",
            "image.png",
            png,
            range(0, 0),
        )
        .unwrap();
    assert_eq!(second.path, "notes/img/shots/image-1.png");
    assert_eq!(
        second.snapshot.text,
        "![](img/shots/image-1.png)![](img/shots/image.png)"
    );
    let here = w
        .paste_image(request(&second.snapshot), ".", "here.png", png, range(0, 0))
        .unwrap();
    assert_eq!(here.path, "notes/here.png");
    assert!(w
        .paste_image(request(&here.snapshot), "../..", "up.png", png, range(0, 0))
        .is_err());
    let shared = w
        .paste_image(
            request(&here.snapshot),
            "/assets",
            "up.png",
            png,
            range(0, 0),
        )
        .unwrap();
    assert_eq!(shared.path, "assets/up.png");
    assert!(shared.snapshot.text.starts_with("![](../assets/up.png)"));
    assert!(!root.path().parent().unwrap().join("up.png").exists());
}
#[test]
/// Create files atomically without replacing existing entries and retain their intended permissions.
fn atomic_create_never_clobbers_and_preserves_permissions() {
    let (root, _recovery, _w) = setup();
    let path = fs::canonicalize(root.path()).unwrap().join("a.md");
    let baseline = storage::atomic_write(
        &path,
        b"first",
        None,
        Some(&fs::canonicalize(root.path()).unwrap()),
    )
    .unwrap();
    assert!(storage::atomic_write(&path, b"bad", None, None).is_err());
    let permissions = fs::metadata(&path).unwrap().permissions();
    storage::atomic_write(&path, b"second", Some(&baseline), None).unwrap();
    assert_eq!(fs::metadata(&path).unwrap().permissions(), permissions);
    assert_eq!(fs::read(&path).unwrap(), b"second");
    assert!(!fs::read_dir(root.path()).unwrap().any(|e| e
        .unwrap()
        .file_name()
        .to_string_lossy()
        .starts_with(".marxen-save-")));
}

#[test]
/// Exercise revision guards, native cursor and grid queries, and user-config restart through the live bridge.
fn live_vim_bridge_checks_revisions_cursor_grid_and_config_restart() {
    let (root, _recovery, mut w) = setup();
    let doc = w.create("a.md", "a😀日本").unwrap();
    let actor = w.actor(&doc.snapshot.document_id.0).unwrap();
    actor
        .set_cursor(CursorUpdate {
            document_id: doc.snapshot.document_id.clone(),
            revision: Revision(0),
            anchor: Utf16Offset(3),
            head: Utf16Offset(3),
        })
        .unwrap();
    assert_eq!(actor.cursor().unwrap().head, Utf16Offset(3));
    let changed = actor
        .input_checked(request(&doc.snapshot), "iX<Esc>")
        .unwrap();
    assert_eq!(changed.text, "a😀X日本");
    assert!(actor.input_checked(request(&doc.snapshot), "x").is_err());
    assert!(!actor.grid(80, 24).unwrap().updates.is_empty());
    assert!(actor.grid(0, 24).is_err());
    let config = root.path().join("init.lua");
    fs::write(&config, "error('test configuration error')").unwrap();
    let result = actor.configure(request(&changed), Some(config)).unwrap();
    assert!(result
        .errors
        .iter()
        .any(|error| error.contains("test configuration error")));
    assert_eq!(actor.snapshot(), changed);
    assert_eq!(actor.undo().unwrap().text, changed.text);
    assert_eq!(actor.cursor().unwrap().revision, changed.revision);
}
#[test]
/// Clear dirty recovery after native Undo restores saved bytes and resolve Unicode image references.
fn undo_to_saved_bytes_clears_recovery_and_unicode_image_links_load() {
    let (root, _recovery, mut w) = setup();
    let doc = w.create("a.md", "abc").unwrap();
    let actor = w.actor(&doc.snapshot.document_id.0).unwrap();
    edit(actor, 0, 3, "changed");
    assert_eq!(w.recovery_entries().unwrap().len(), 1);
    assert!(!actor.undo().unwrap().dirty);
    assert!(w.recovery_entries().unwrap().is_empty());
    let s = actor.snapshot();
    let png = b"\x89PNG\r\n\x1a\npayload";
    let pasted = w
        .paste_image(request(&s), "images", "日本 #.png", png, range(3, 3))
        .unwrap();
    assert!(pasted.snapshot.text.contains("%E6%97%A5"));
    let loaded = w
        .load_image(&s.document_id.0, "images/%E6%97%A5%E6%9C%AC%20%23.png")
        .unwrap();
    assert_eq!(loaded.bytes, png);
    assert!(root.path().join("images/日本 #.png").exists());
    assert!(w
        .load_image(&s.document_id.0, "%2e%2e/outside.png")
        .is_err());
}

#[cfg(windows)]
#[test]
/// Preserve protected Windows access control and named streams across atomic file replacement.
fn windows_save_preserves_protected_acl_and_named_stream() {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Security::{
        GetFileSecurityW, SetFileSecurityW, SetSecurityDescriptorControl,
        DACL_SECURITY_INFORMATION, PROTECTED_DACL_SECURITY_INFORMATION, SE_DACL_PROTECTED,
    };
    let (root, _recovery, mut w) = setup();
    let doc = w.create("a.md", "original").unwrap();
    let path = root.path().join("a.md");
    let wide = path
        .as_os_str()
        .encode_wide()
        .chain(Some(0))
        .collect::<Vec<_>>();
    let read_acl = || {
        let mut needed = 0;
        // SAFETY: valid UTF-16 path and size output; the first call only queries
        // capacity, and the second uses aligned storage of the reported size.
        unsafe {
            GetFileSecurityW(
                wide.as_ptr(),
                DACL_SECURITY_INFORMATION,
                std::ptr::null_mut(),
                0,
                &mut needed,
            );
        }
        assert!(needed > 0);
        let mut descriptor = vec![0u32; needed.div_ceil(4) as usize];
        let result = unsafe {
            GetFileSecurityW(
                wide.as_ptr(),
                DACL_SECURITY_INFORMATION,
                descriptor.as_mut_ptr().cast(),
                needed,
                &mut needed,
            )
        };
        assert_ne!(result, 0, "{}", std::io::Error::last_os_error());
        descriptor
    };
    let mut initial = read_acl();
    let protected = unsafe {
        SetSecurityDescriptorControl(
            initial.as_mut_ptr().cast(),
            SE_DACL_PROTECTED,
            SE_DACL_PROTECTED,
        )
    };
    assert_ne!(protected, 0, "{}", std::io::Error::last_os_error());
    // SAFETY: aligned, self-relative descriptor returned by GetFileSecurityW.
    let result = unsafe {
        SetFileSecurityW(
            wide.as_ptr(),
            DACL_SECURITY_INFORMATION | PROTECTED_DACL_SECURITY_INFORMATION,
            initial.as_mut_ptr().cast(),
        )
    };
    assert_ne!(result, 0, "{}", std::io::Error::last_os_error());
    let before = read_acl();
    let stream = format!("{}:test-stream", path.display());
    fs::write(&stream, b"metadata").unwrap();
    let actor = w.actor(&doc.snapshot.document_id.0).unwrap();
    let changed = edit(actor, 0, 8, "pending");
    actor.save(request(&changed)).unwrap();
    let after = read_acl();
    assert_ne!((after[0] >> 16) & u32::from(SE_DACL_PROTECTED), 0);
    let normalize = |mut descriptor: Vec<u32>| {
        // ReplaceFileW normalizes inherited ACEs to explicit ACEs when the
        // DACL is protected. Permissions, SIDs and protection must stay equal.
        descriptor[0] &= !(0x0400 << 16); // SE_DACL_AUTO_INHERITED
        let acl = descriptor[4] as usize / 4;
        let count = descriptor[acl + 1] & 0xffff;
        let mut cursor = acl + 2;
        for _ in 0..count {
            let size = (descriptor[cursor] >> 16) as usize;
            descriptor[cursor] &= !(0x10 << 8); // INHERITED_ACE
            cursor += size / 4;
        }
        descriptor
    };
    assert_eq!(normalize(before), normalize(after));
    assert_eq!(fs::read(stream).unwrap(), b"metadata");
    assert_eq!(fs::read(&path).unwrap(), b"pending");
}
#[cfg(windows)]
#[test]
/// Keep original bytes and recoverable edits when Windows refuses replacement of a locked file.
fn locked_windows_replacement_preserves_original_and_recovery() {
    use std::os::windows::fs::OpenOptionsExt;
    let (root, _recovery, mut w) = setup();
    let doc = w.create("a.md", "original").unwrap();
    let path = root.path().join("a.md");
    let actor = w.actor(&doc.snapshot.document_id.0).unwrap();
    let changed = edit(actor, 0, 8, "pending");
    let locked = fs::OpenOptions::new()
        .read(true)
        .share_mode(3)
        .open(&path)
        .unwrap();
    assert!(actor.save(request(&changed)).is_err());
    assert_eq!(fs::read(&path).unwrap(), b"original");
    assert!(actor.snapshot().dirty);
    assert_eq!(w.recovery_entries().unwrap().len(), 1);
    drop(locked);
    actor.save(request(&changed)).unwrap();
    assert_eq!(fs::read(path).unwrap(), b"pending");
}

#[test]
/// Evaluate GUI search with Vim regular-expression semantics and Vim-style replacement.
fn native_search_uses_vim_semantics() {
    let (root, _recovery, mut workspace) = setup();
    fs::write(root.path().join("a.txt"), "scat cat\ndog\ncat").unwrap();
    let root_string = workspace.info().root;
    let vim = SearchOptions {
        regex: true,
        ..SearchOptions::default()
    };
    let found = workspace
        .search_with_options(r"\vcat|dog", &vim, &root_string)
        .unwrap();
    assert_eq!(found.limit, None);
    assert_eq!(found.matches.len(), 4);
    let word = SearchOptions {
        whole_word: true,
        ..SearchOptions::default()
    };
    let found = workspace
        .search_with_options("cat", &word, &root_string)
        .unwrap();
    assert_eq!(found.matches.len(), 2);
    assert_eq!(
        workspace
            .search_with_options("\\(", &vim, &root_string)
            .unwrap_err(),
        WorkspaceError::SearchPattern
    );
    let hit = &workspace
        .search_with_options("cat", &SearchOptions::default(), &root_string)
        .unwrap()
        .matches[1];
    let plan = workspace
        .plan_search_replacement(SearchReplaceRequest {
            location: None,
            document_id: None,
            scope: None,
            root: root_string,
            path: hit.path.clone(),
            query: "\\(c\\)\\(a\\)t".into(),
            options: vim,
            replacement: r"\1X".into(),
            content_token: hit.content_token.clone(),
            revision: hit.revision,
            range: Some(hit.range.clone()),
        })
        .unwrap();
    assert_eq!(plan.edits.len(), 1);
    assert_eq!(plan.edits[0].text, "cX");
}

#[test]
/// Show folder notes as rows from a bundle note, write cells through open buffers or atomically
/// on disk, and refuse databases in plain notes.
fn folder_database_reads_and_edits_note_properties() {
    let (root, _recovery, mut w) = setup();
    let tables = marxen_lib::infrastructure::sqlite_tables::SqliteTables;
    fs::create_dir(root.path().join("tasks")).unwrap();
    fs::write(
        root.path().join("tasks/a.md"),
        "---\nstatus: todo\n---\n# A\n",
    )
    .unwrap();
    fs::write(root.path().join("tasks/b.md"), "# B\n").unwrap();
    fs::create_dir(root.path().join("n.marxen")).unwrap();
    let index = w.create("n.marxen/index.md", "").unwrap();
    let id = index.snapshot.document_id.0.clone();
    let open = w.open_markdown("tasks/b.md").unwrap();
    let source = DatabaseSource::Folder {
        path: "/tasks".into(),
    };
    let plain = w.create("plain.md", "").unwrap();
    assert!(w
        .database_query(&plain.snapshot.document_id.0, &source, &tables)
        .is_err());
    // The template's `folder: ..` lists the notes beside the bundle.
    let beside = DatabaseSource::Folder { path: "..".into() };
    let listed = w.database_query(&id, &beside, &tables).unwrap();
    assert!(listed.rows.iter().any(|row| row.id == "plain.md"));
    let sibling = DatabaseSource::Folder {
        path: "../tasks".into(),
    };
    let listed = w.database_query(&id, &sibling, &tables).unwrap();
    assert_eq!(listed.rows.len(), 2);
    // Leaving the workspace is refused even when the path comes back in.
    let name = root.path().file_name().unwrap().to_str().unwrap();
    for path in ["/..".to_owned(), format!("/../{name}/tasks")] {
        let outside = DatabaseSource::Folder { path };
        assert_eq!(
            w.database_query(&id, &outside, &tables).unwrap_err(),
            WorkspaceError::OutsideWorkspace
        );
    }
    let table = w.database_query(&id, &source, &tables).unwrap();
    assert_eq!(table.rows.len(), 2);
    assert_eq!(table.columns[0].name, "status");
    assert_eq!(table.rows[0].cells["status"], "todo");

    let set = |id: &str, value: &str| DatabaseEdit::SetCell {
        id: id.into(),
        column: "status".into(),
        value: value.into(),
    };
    w.database_edit(&id, &source, &set("tasks/a.md", "done"), &tables)
        .unwrap();
    assert_eq!(
        fs::read_to_string(root.path().join("tasks/a.md")).unwrap(),
        "---\nstatus: done\n---\n# A\n"
    );
    let table = w
        .database_edit(&id, &source, &set("tasks/b.md", "doing"), &tables)
        .unwrap();
    assert_eq!(table.rows[1].cells["status"], "doing");
    assert_eq!(
        w.actor(&open.snapshot.document_id.0)
            .unwrap()
            .snapshot()
            .text,
        "---\nstatus: doing\n---\n# B\n"
    );
    assert_eq!(
        fs::read_to_string(root.path().join("tasks/b.md")).unwrap(),
        "# B\n"
    );

    let table = w
        .database_edit(&id, &source, &DatabaseEdit::AddRow, &tables)
        .unwrap();
    assert_eq!(table.rows.len(), 3);
    assert!(root.path().join("tasks/Untitled.md").exists());
    let table = w
        .database_edit(
            &id,
            &source,
            &DatabaseEdit::AddColumn {
                name: "due".into(),
                column_type: "date".into(),
            },
            &tables,
        )
        .unwrap();
    assert!(table.rows.iter().all(|row| row.cells.contains_key("due")));
    assert!(w
        .database_edit(
            &id,
            &source,
            &DatabaseEdit::DeleteRow {
                id: "tasks/b.md".into()
            },
            &tables
        )
        .is_err());
    assert!(w
        .database_edit(&id, &source, &set("index.md", "x"), &tables)
        .is_err());
    assert!(w
        .database_query(
            &id,
            &DatabaseSource::Folder {
                path: "../..".into()
            },
            &tables
        )
        .is_err());
    assert!(w
        .database_query(
            &id,
            &DatabaseSource::Sqlite {
                path: "tasks/a.md".into(),
                table: "t".into(),
                schema: None
            },
            &tables
        )
        .is_err());
}

#[test]
/// Pack a bundle with its assets, refuse unsaved notes, and unpack copies without overwriting.
fn bundle_exports_and_imports_as_a_pack() {
    let (root, _recovery, mut w) = setup();
    let out = tempfile::tempdir().unwrap();
    fs::create_dir_all(root.path().join("メモ.marxen/assets")).unwrap();
    fs::write(root.path().join("メモ.marxen/index.md"), "# メモ\n").unwrap();
    fs::write(root.path().join("メモ.marxen/assets/a.png"), b"\x89PNG").unwrap();
    let pack = out.path().join("メモ.marxenpack");
    w.export_bundle("メモ.marxen", &pack).unwrap();
    assert!(w
        .export_bundle("メモ.marxen", &out.path().join("x.zip"))
        .is_err());
    assert!(w.export_bundle("assets", &pack).is_err());

    let first = w.import_bundle(&pack, "受信").unwrap();
    assert_eq!(first, "受信/メモ.marxen/index.md");
    assert_eq!(
        fs::read(root.path().join("受信/メモ.marxen/assets/a.png")).unwrap(),
        b"\x89PNG"
    );
    assert_eq!(
        w.import_bundle(&pack, "受信").unwrap(),
        "受信/メモ-1.marxen/index.md"
    );

    let open = w.open_markdown("メモ.marxen/index.md").unwrap();
    let actor = w.actor(&open.snapshot.document_id.0).unwrap();
    edit(actor, 0, 0, "x");
    assert!(matches!(
        w.export_bundle("メモ.marxen", &pack),
        Err(WorkspaceError::UnsavedChanges { .. })
    ));
    fs::write(out.path().join("bad.marxenpack"), b"not a pack").unwrap();
    assert!(w
        .import_bundle(&out.path().join("bad.marxenpack"), "")
        .is_err());
}
