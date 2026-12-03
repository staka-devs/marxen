//! Folder-scoped IPC. Commands share the ID registry and actor locks.
use crate::application::root_registry::RootRegistry;
#[cfg(feature = "desktop")]
use crate::application::workspace::Workspace;
use crate::contracts::RootEvent;
use std::sync::{Arc, Mutex};

pub struct ActorState {
    pub services: crate::application::ports::DocumentServices,
    pub files: Arc<dyn crate::application::ports::WorkspaceStorage>,
    pub clock: Arc<dyn crate::application::ports::Clock>,
    pub workspace: Arc<Mutex<RootRegistry>>,
    pub pending: Arc<Mutex<Vec<RootEvent>>>,
}
impl ActorState {
    /// Retain injected native dependencies alongside the workspace/event locks.
    pub fn new(
        services: crate::application::ports::DocumentServices,
        files: Arc<dyn crate::application::ports::WorkspaceStorage>,
        clock: Arc<dyn crate::application::ports::Clock>,
    ) -> Self {
        Self {
            services,
            files,
            clock,
            workspace: Arc::new(Mutex::new(RootRegistry::default())),
            pending: Arc::new(Mutex::new(Vec::new())),
        }
    }
}
/// Injected PDF converter (pandoc), owned by the composition root.
pub struct PdfState {
    pub converter: Arc<dyn crate::application::ports::PdfConverter>,
}
/// Injected SQLite adapter for database views, owned by the composition root.
pub struct DatabaseState {
    pub tables: Arc<dyn crate::application::ports::TableStore>,
}
#[cfg(feature = "desktop")]
pub use desktop::*;
#[cfg(feature = "desktop")]
mod desktop {
    use super::*;
    use crate::contracts::*;
    use tauri::Manager;
    /// Serialize a workspace use case under the shared registry lock.
    fn with_workspace<T>(
        state: &ActorState,
        scope: &RootScope,
        call: impl FnOnce(&mut Workspace) -> Result<T, WorkspaceError>,
    ) -> Result<T, WorkspaceError> {
        let mut guard = state.workspace.lock().map_err(|_| WorkspaceError::Io {
            detail: "workspace lock poisoned".into(),
        })?;
        call(guard.workspace_mut(scope)?)
    }
    /// Authorize a captured document location while holding the registry mutation lock.
    fn with_document<T>(
        state: &ActorState,
        id: String,
        location: &DocumentLocation,
        call: impl FnOnce(&mut Workspace) -> Result<T, WorkspaceError>,
    ) -> Result<T, WorkspaceError> {
        let mut guard = state.workspace.lock().map_err(|_| WorkspaceError::Io {
            detail: "workspace lock poisoned".into(),
        })?;
        call(guard.document_mut(&id, location)?)
    }
    /// Validate a captured recovery descriptor before restoring or removing its bytes.
    fn with_recovery<T>(
        state: &ActorState,
        id: String,
        location: &DocumentLocation,
        call: impl FnOnce(&mut Workspace) -> Result<T, WorkspaceError>,
    ) -> Result<T, WorkspaceError> {
        let mut guard = state.workspace.lock().map_err(|_| WorkspaceError::Io {
            detail: "workspace lock poisoned".into(),
        })?;
        call(guard.recovery_mut(&id, location)?)
    }
    /// Construct the typed document ID and revision boundary for a command.
    fn request(document_id: String, base_revision: u32) -> SaveRequest {
        SaveRequest {
            location: None,
            document_id: DocumentId(document_id),
            base_revision: Revision(base_revision),
        }
    }
    #[tauri::command(async)]
    /// Resolve recovery storage and checkpoint current working copies before switching folders.
    pub fn open_workspace(
        app: tauri::AppHandle,
        state: tauri::State<'_, ActorState>,
        path: String,
    ) -> Result<WorkspaceInfo, WorkspaceError> {
        let recovery = app
            .path()
            .app_data_dir()
            .map_err(|e| WorkspaceError::Io {
                detail: e.to_string(),
            })?
            .join("recovery");
        let mut guard = state.workspace.lock().map_err(|_| WorkspaceError::Io {
            detail: "workspace lock poisoned".into(),
        })?;
        let workspace = Workspace::open(
            std::path::Path::new(&path),
            &recovery,
            state.services.clone(),
            state.files.clone(),
            state.clock.clone(),
        )?;
        let info = guard.replace(workspace)?;
        state
            .pending
            .lock()
            .map_err(|_| WorkspaceError::Io {
                detail: "event lock poisoned".into(),
            })?
            .clear();
        Ok(info)
    }
    #[tauri::command(async)]
    /// Add one independent root while keeping existing documents and buffers.
    pub fn add_workspace(
        app: tauri::AppHandle,
        state: tauri::State<'_, ActorState>,
        path: String,
    ) -> Result<WorkspaceInfo, WorkspaceError> {
        let recovery = app
            .path()
            .app_data_dir()
            .map_err(|e| WorkspaceError::Io {
                detail: e.to_string(),
            })?
            .join("recovery");
        let mut guard = state.workspace.lock().map_err(|_| WorkspaceError::Io {
            detail: "workspace lock poisoned".into(),
        })?;
        let workspace = Workspace::open(
            std::path::Path::new(&path),
            &recovery,
            state.services.clone(),
            state.files.clone(),
            state.clock.clone(),
        )?;
        guard.add(workspace)
    }
    #[tauri::command(async)]
    /// List every registered root incarnation in stable identifier order.
    pub fn list_workspaces(
        state: tauri::State<'_, ActorState>,
    ) -> Result<Vec<WorkspaceInfo>, WorkspaceError> {
        let guard = state.workspace.lock().map_err(|_| WorkspaceError::Io {
            detail: "workspace lock poisoned".into(),
        })?;
        Ok(guard.list())
    }
    #[tauri::command(async)]
    /// Remove one clean root incarnation while keeping all other roots and tabs.
    pub fn remove_workspace(
        state: tauri::State<'_, ActorState>,
        scope: RootScope,
        action: CloseAction,
    ) -> Result<Option<WorkspaceInfo>, WorkspaceError> {
        let mut guard = state.workspace.lock().map_err(|_| WorkspaceError::Io {
            detail: "workspace lock poisoned".into(),
        })?;
        let info = guard.remove_with_decision(&scope, action)?;
        if info.is_some() {
            if let Ok(mut pending) = state.pending.lock() {
                pending.retain(|event| event.scope != scope);
            }
        }
        Ok(info)
    }
    #[tauri::command(async)]
    /// Return supported direct workspace children through the registry use case.
    pub fn list_workspace(
        state: tauri::State<'_, ActorState>,
        scope: RootScope,
        path: String,
    ) -> Result<Vec<WorkspaceEntry>, WorkspaceError> {
        with_workspace(&state, &scope, |w| w.list(&path))
    }
    #[tauri::command(async)]
    /// Return authoritative descriptors for all registered documents.
    pub fn list_documents(
        state: tauri::State<'_, ActorState>,
        scope: RootScope,
    ) -> Result<Vec<OpenDocument>, WorkspaceError> {
        with_workspace(&state, &scope, |w| w.documents())
    }
    #[tauri::command(async)]
    /// Open a contained Markdown document through the shared registry.
    pub fn open_markdown(
        state: tauri::State<'_, ActorState>,
        scope: RootScope,
        path: String,
    ) -> Result<OpenDocument, WorkspaceError> {
        with_workspace(&state, &scope, |w| w.open_markdown(&path))
    }
    #[tauri::command(async)]
    /// Open a supported contained text document through the shared registry.
    pub fn open_text_file(
        state: tauri::State<'_, ActorState>,
        scope: RootScope,
        path: String,
    ) -> Result<OpenDocument, WorkspaceError> {
        with_workspace(&state, &scope, |w| w.open_text_file(&path))
    }
    #[tauri::command(async)]
    /// Return bounded workspace image bytes for the explorer viewer.
    pub fn load_workspace_image(
        state: tauri::State<'_, ActorState>,
        scope: RootScope,
        path: String,
    ) -> Result<ImageData, WorkspaceError> {
        with_workspace(&state, &scope, |w| w.load_workspace_image(&path))
    }
    #[tauri::command(async)]
    /// Insert a workspace image reference at the caller's exact revision and UTF-16 range.
    pub fn insert_workspace_image(
        state: tauri::State<'_, ActorState>,
        location: DocumentLocation,
        document_id: String,
        base_revision: u32,
        path: String,
        range: Utf16Range,
    ) -> Result<DocumentSnapshot, WorkspaceError> {
        with_document(&state, document_id.clone(), &location, |w| {
            w.insert_workspace_image(request(document_id, base_revision), &path, range)
        })
    }
    #[tauri::command(async)]
    /// Import an external image and insert its reference through the revision-checked use case.
    #[allow(clippy::too_many_arguments)]
    pub fn import_external_image(
        state: tauri::State<'_, ActorState>,
        location: DocumentLocation,
        document_id: String,
        base_revision: u32,
        path: String,
        folder: String,
        name: String,
        range: Utf16Range,
    ) -> Result<PasteResult, WorkspaceError> {
        with_document(&state, document_id.clone(), &location, |w| {
            w.import_external_image(
                request(document_id, base_revision),
                std::path::Path::new(&path),
                &folder,
                &name,
                range,
            )
        })
    }
    #[tauri::command(async)]
    /// Pack a bundle folder into a user-chosen `.marxenpack` file.
    pub fn export_bundle(
        state: tauri::State<'_, ActorState>,
        scope: RootScope,
        path: String,
        destination: String,
    ) -> Result<(), WorkspaceError> {
        with_workspace(&state, &scope, |w| {
            w.export_bundle(&path, std::path::Path::new(&destination))
        })
    }
    #[tauri::command(async)]
    /// Convert a document's current text to PDF with the configured pandoc command.
    ///
    /// The text is read under the registry lock; pandoc runs after it is released.
    pub fn export_pdf(
        state: tauri::State<'_, ActorState>,
        pdf: tauri::State<'_, PdfState>,
        location: DocumentLocation,
        document_id: String,
        destination: String,
        program: String,
        args: Vec<String>,
    ) -> Result<(), WorkspaceError> {
        let (text, folder) = with_document(&state, document_id.clone(), &location, |w| {
            w.pdf_source(&document_id)
        })?;
        crate::application::workspace::export_pdf(
            pdf.converter.as_ref(),
            &text,
            &folder,
            std::path::Path::new(&destination),
            &program,
            &args,
        )
    }
    #[tauri::command(async)]
    /// Unpack a user-chosen `.marxenpack` into a folder and return the new note path.
    pub fn import_bundle(
        state: tauri::State<'_, ActorState>,
        scope: RootScope,
        source: String,
        folder: String,
    ) -> Result<String, WorkspaceError> {
        with_workspace(&state, &scope, |w| {
            w.import_bundle(std::path::Path::new(&source), &folder)
        })
    }
    #[tauri::command(async)]
    /// Create a new contained Markdown document through the workspace registry.
    pub fn create_markdown(
        state: tauri::State<'_, ActorState>,
        scope: RootScope,
        path: String,
        text: String,
    ) -> Result<OpenDocument, WorkspaceError> {
        with_workspace(&state, &scope, |w| w.create(&path, &text))
    }
    #[tauri::command(async)]
    /// Create a new folder inside the active workspace without opening a document.
    pub fn create_folder(
        state: tauri::State<'_, ActorState>,
        scope: RootScope,
        path: String,
    ) -> Result<WorkspaceEntry, WorkspaceError> {
        with_workspace(&state, &scope, |w| w.create_folder(&path))
    }
    #[tauri::command(async)]
    /// Rename a document only at the supplied revision and a safe workspace destination.
    pub fn rename_markdown(
        state: tauri::State<'_, ActorState>,
        location: DocumentLocation,
        document_id: String,
        base_revision: u32,
        path: String,
    ) -> Result<OpenDocument, WorkspaceError> {
        with_document(&state, document_id.clone(), &location, |w| {
            w.rename(request(document_id, base_revision), &path)
        })
    }
    #[tauri::command(async)]
    /// Rename a workspace image without a document actor, verifying its captured fingerprint.
    pub fn rename_image(
        state: tauri::State<'_, ActorState>,
        scope: RootScope,
        source: String,
        dest: String,
        fingerprint: String,
    ) -> Result<WorkspaceEntry, WorkspaceError> {
        use crate::domain::storage::Fingerprint;
        with_workspace(&state, &scope, |w| {
            w.rename_image(&source, &dest, Fingerprint(fingerprint))
        })
    }
    #[tauri::command(async)]
    /// Rename a workspace folder without moving open descendants or AI working copies.
    pub fn rename_folder(
        state: tauri::State<'_, ActorState>,
        isolation: tauri::State<'_, crate::presentation::isolation::IsolationState>,
        scope: RootScope,
        source: String,
        dest: String,
    ) -> Result<WorkspaceEntry, WorkspaceError> {
        let mut wguard = state.workspace.lock().map_err(|_| WorkspaceError::Io {
            detail: "workspace lock poisoned".into(),
        })?;
        let workspace = wguard.workspace_mut(&scope)?;
        let mguard = isolation.manager.lock().map_err(|_| WorkspaceError::Io {
            detail: "isolation lock poisoned".into(),
        })?;
        if mguard.has_active_copy_under(&scope, &source) {
            return Err(WorkspaceError::FolderWorkingCopy);
        }
        workspace.rename_folder(&source, &dest)
    }
    #[tauri::command(async)]
    /// Register an untitled authoritative buffer through the active workspace.
    pub fn open_document(
        state: tauri::State<'_, ActorState>,
        scope: RootScope,
        text: String,
        path: Option<String>,
    ) -> Result<DocumentSnapshot, WorkspaceError> {
        if path.is_some() {
            return Err(WorkspaceError::InvalidPath);
        }
        with_workspace(&state, &scope, |w| {
            let id = DocumentId(w.new_id());
            w.open_untitled(id, text).map(|d| d.snapshot)
        })
    }
    #[tauri::command(async)]
    /// Return the authoritative document snapshot from the registry actor.
    pub fn fetch_snapshot(
        state: tauri::State<'_, ActorState>,
        location: DocumentLocation,
        document_id: String,
    ) -> Result<DocumentSnapshot, WorkspaceError> {
        with_document(&state, document_id.clone(), &location, |w| {
            Ok(w.actor(&document_id)?.sync_from_nvim()?)
        })
    }
    #[tauri::command(async)]
    /// Validate and apply revision-tagged GUI ranges through the authoritative actor.
    pub fn apply_gui_edits(
        state: tauri::State<'_, ActorState>,
        location: DocumentLocation,
        document_id: String,
        base_revision: u32,
        edits: Vec<TextEdit>,
        expected_cursor: Option<CursorUpdate>,
    ) -> Result<DocumentSnapshot, WorkspaceError> {
        with_document(&state, document_id.clone(), &location, |w| {
            let actor = w.actor(&document_id)?;
            let request = EditRequest {
                document_id: DocumentId(document_id),
                base_revision: Revision(base_revision),
                source: EditSource::Gui,
                edits,
            };
            Ok(match expected_cursor {
                Some(cursor) => actor.apply_editor_edits(request, cursor)?,
                None => actor.apply_edits(request)?,
            })
        })
    }
    #[tauri::command(async)]
    /// Save the requested document through the actor's disk conflict contract.
    pub fn save_document(
        state: tauri::State<'_, ActorState>,
        location: DocumentLocation,
        document_id: String,
        base_revision: u32,
    ) -> Result<SaveResult, WorkspaceError> {
        with_document(&state, document_id.clone(), &location, |w| {
            Ok(w.actor(&document_id)?
                .save(request(document_id, base_revision))?)
        })
    }
    #[tauri::command(async)]
    /// Reload disk text through the requested revision-aware actor operation.
    pub fn reload_document(
        state: tauri::State<'_, ActorState>,
        location: DocumentLocation,
        document_id: String,
        base_revision: u32,
    ) -> Result<DocumentSnapshot, WorkspaceError> {
        with_document(&state, document_id.clone(), &location, |w| {
            Ok(w.actor(&document_id)?
                .reload(request(document_id, base_revision))?)
        })
    }
    #[tauri::command(async)]
    /// Apply the explicit close decision before removing the registered actor.
    pub fn close_document(
        state: tauri::State<'_, ActorState>,
        location: DocumentLocation,
        document_id: String,
        base_revision: u32,
        action: CloseAction,
    ) -> Result<bool, WorkspaceError> {
        with_document(&state, document_id.clone(), &location, |w| {
            w.close(request(document_id, base_revision), action)
        })
    }
    #[tauri::command(async)]
    /// Return supported workspace text matches through the registry search use case.
    pub fn search_workspace(
        state: tauri::State<'_, ActorState>,
        scope: RootScope,
        query: String,
        options: SearchOptions,
        root: String,
    ) -> Result<SearchResults, WorkspaceError> {
        with_workspace(&state, &scope, |w| {
            w.search_with_options(&query, &options, &root)
        })
    }
    #[tauri::command(async)]
    /// Prepare native search edits without saving or bypassing the document revision queue.
    pub fn plan_search_replacement(
        state: tauri::State<'_, ActorState>,
        scope: RootScope,
        request: SearchReplaceRequest,
    ) -> Result<SearchReplacePlan, WorkspaceError> {
        with_workspace(&state, &scope, |w| w.plan_search_replacement(request))
    }
    #[tauri::command(async)]
    /// Collect pending document, save and disk-change events in registry order.
    pub fn poll_workspace_events(
        state: tauri::State<'_, ActorState>,
        scope: RootScope,
    ) -> Result<Vec<RootEvent>, WorkspaceError> {
        with_workspace(&state, &scope, |w| {
            let mut pending = state.pending.lock().map_err(|_| WorkspaceError::Io {
                detail: "event lock poisoned".into(),
            })?;
            let queued = std::mem::take(&mut *pending);
            let (mut events, retained): (Vec<_>, Vec<_>) =
                queued.into_iter().partition(|event| event.scope == scope);
            *pending = retained;
            events.extend(w.poll().into_iter().map(|event| RootEvent {
                scope: scope.clone(),
                event,
            }));
            Ok(events)
        })
    }
    #[tauri::command(async)]
    /// Close an unedited document and move its file to the OS trash.
    pub fn trash_document(
        state: tauri::State<'_, ActorState>,
        location: DocumentLocation,
        document_id: String,
        base_revision: u32,
    ) -> Result<(), WorkspaceError> {
        with_document(&state, document_id.clone(), &location, |w| {
            w.trash_document(request(document_id, base_revision))
        })
    }
    #[tauri::command(async)]
    /// Return available workspace recovery descriptors.
    pub fn list_recovery(
        state: tauri::State<'_, ActorState>,
        scope: RootScope,
    ) -> Result<Vec<RecoveryEntry>, WorkspaceError> {
        with_workspace(&state, &scope, |w| w.pending_recovery_entries())
    }
    #[tauri::command(async)]
    /// Restore the selected recovery entry through the registry's containment and conflict checks.
    pub fn restore_recovery(
        state: tauri::State<'_, ActorState>,
        location: DocumentLocation,
        document_id: String,
    ) -> Result<OpenDocument, WorkspaceError> {
        with_recovery(&state, document_id.clone(), &location, |w| {
            w.restore(&document_id)
        })
    }
    #[tauri::command(async)]
    /// Dismiss the selected recovery entry without changing live documents.
    pub fn discard_recovery(
        state: tauri::State<'_, ActorState>,
        location: DocumentLocation,
        document_id: String,
    ) -> Result<(), WorkspaceError> {
        with_recovery(&state, document_id.clone(), &location, |w| {
            w.discard_recovery(&document_id)
        })
    }
    #[tauri::command(async)]
    /// Resolve bounded document-relative image bytes through the workspace use case.
    pub fn load_relative_image(
        state: tauri::State<'_, ActorState>,
        location: DocumentLocation,
        document_id: String,
        path: String,
    ) -> Result<ImageData, WorkspaceError> {
        with_document(&state, document_id.clone(), &location, |w| {
            w.load_image(&document_id, &path)
        })
    }
    #[tauri::command(async)]
    /// Import supplied image bytes and replace an exact revision-tagged UTF-16 range.
    #[allow(clippy::too_many_arguments)]
    pub fn paste_image(
        state: tauri::State<'_, ActorState>,
        location: DocumentLocation,
        document_id: String,
        base_revision: u32,
        folder: String,
        name: String,
        bytes: Vec<u8>,
        range: Utf16Range,
    ) -> Result<PasteResult, WorkspaceError> {
        with_document(&state, document_id.clone(), &location, |w| {
            w.paste_image(
                request(document_id, base_revision),
                &folder,
                &name,
                &bytes,
                range,
            )
        })
    }
    #[tauri::command(async)]
    /// Return the actor's native Vim mode and authoritative revision.
    pub fn fetch_mode(
        state: tauri::State<'_, ActorState>,
        location: DocumentLocation,
        document_id: String,
    ) -> Result<ModeUpdate, WorkspaceError> {
        with_document(&state, document_id.clone(), &location, |w| {
            Ok(w.actor(&document_id)?.current_mode()?)
        })
    }
    #[tauri::command(async)]
    /// Route native keys and return post-yank clipboard side effects in revision order.
    pub fn nvim_input_with_copy(
        state: tauri::State<'_, ActorState>,
        location: DocumentLocation,
        document_id: String,
        base_revision: u32,
        keys: String,
    ) -> Result<VimInputResult, WorkspaceError> {
        with_document(&state, document_id.clone(), &location, |w| {
            Ok(w.actor(&document_id)?
                .input_with_copy(request(document_id, base_revision), &keys)?)
        })
    }
    #[tauri::command(async)]
    /// Query a native mode mapping prefix without interpreting it in presentation.
    pub fn has_nvim_mapping(
        state: tauri::State<'_, ActorState>,
        location: DocumentLocation,
        document_id: String,
        mode: String,
        lhs: String,
    ) -> Result<bool, WorkspaceError> {
        with_document(&state, document_id.clone(), &location, |w| {
            Ok(w.actor(&document_id)?.has_user_mapping(&mode, &lhs)?)
        })
    }
    #[tauri::command(async)]
    /// Undo through the requested actor's authoritative native history.
    pub fn undo_document(
        state: tauri::State<'_, ActorState>,
        location: DocumentLocation,
        document_id: String,
    ) -> Result<DocumentSnapshot, WorkspaceError> {
        with_document(&state, document_id.clone(), &location, |w| {
            Ok(w.actor(&document_id)?.undo()?)
        })
    }
    #[tauri::command(async)]
    /// Redo through the requested actor's authoritative native history.
    pub fn redo_document(
        state: tauri::State<'_, ActorState>,
        location: DocumentLocation,
        document_id: String,
    ) -> Result<DocumentSnapshot, WorkspaceError> {
        with_document(&state, document_id.clone(), &location, |w| {
            Ok(w.actor(&document_id)?.redo()?)
        })
    }
    #[tauri::command(async)]
    /// Feed native Vim key notation at the supplied document revision.
    pub fn nvim_input(
        state: tauri::State<'_, ActorState>,
        location: DocumentLocation,
        document_id: String,
        base_revision: u32,
        keys: String,
    ) -> Result<DocumentSnapshot, WorkspaceError> {
        with_document(&state, document_id.clone(), &location, |w| {
            Ok(w.actor(&document_id)?
                .input_checked(request(document_id, base_revision), &keys)?)
        })
    }
    #[tauri::command(async)]
    /// Return the actor's current native selection in global UTF-16 coordinates.
    pub fn fetch_cursor(
        state: tauri::State<'_, ActorState>,
        location: DocumentLocation,
        document_id: String,
    ) -> Result<CursorUpdate, WorkspaceError> {
        with_document(&state, document_id.clone(), &location, |w| {
            Ok(w.actor(&document_id)?.cursor()?)
        })
    }
    #[tauri::command(async)]
    /// Make the GUI find bar's query the document's native last search pattern.
    pub fn set_search_pattern(
        state: tauri::State<'_, ActorState>,
        location: DocumentLocation,
        document_id: String,
        pattern: String,
    ) -> Result<(), WorkspaceError> {
        with_document(&state, document_id.clone(), &location, |w| {
            Ok(w.actor(&document_id)?.set_search_pattern(&pattern)?)
        })
    }
    #[tauri::command(async)]
    /// Read the rows of a database view embedded in a document.
    pub fn database_query(
        state: tauri::State<'_, ActorState>,
        databases: tauri::State<'_, DatabaseState>,
        location: DocumentLocation,
        document_id: String,
        source: DatabaseSource,
    ) -> Result<DatabaseTable, WorkspaceError> {
        with_document(&state, document_id.clone(), &location, |w| {
            w.database_query(&document_id, &source, databases.tables.as_ref())
        })
    }
    #[tauri::command(async)]
    /// Apply one database view edit and return the refreshed rows.
    pub fn database_edit(
        state: tauri::State<'_, ActorState>,
        databases: tauri::State<'_, DatabaseState>,
        location: DocumentLocation,
        document_id: String,
        source: DatabaseSource,
        edit: DatabaseEdit,
    ) -> Result<DatabaseTable, WorkspaceError> {
        with_document(&state, document_id.clone(), &location, |w| {
            w.database_edit(&document_id, &source, &edit, databases.tables.as_ref())
        })
    }
    #[tauri::command(async)]
    /// Capture revision-bound native selection and effective editor configuration.
    pub fn fetch_editor_context(
        state: tauri::State<'_, ActorState>,
        location: DocumentLocation,
        document_id: String,
        base_revision: u32,
    ) -> Result<EditorContext, WorkspaceError> {
        with_document(&state, document_id.clone(), &location, |w| {
            Ok(w.actor(&document_id)?
                .editor_context(request(document_id, base_revision))?)
        })
    }
    #[tauri::command(async)]
    /// Traverse native history only after the actor validates the menu's captured revision.
    pub fn editor_history(
        state: tauri::State<'_, ActorState>,
        location: DocumentLocation,
        document_id: String,
        base_revision: u32,
        redo: bool,
    ) -> Result<DocumentSnapshot, WorkspaceError> {
        with_document(&state, document_id.clone(), &location, |w| {
            Ok(w.actor(&document_id)?
                .editor_history(request(document_id, base_revision), redo)?)
        })
    }
    #[tauri::command(async)]
    /// Perform explicit clipboard actions through actor-owned selection and the injected clipboard.
    pub fn editor_clipboard(
        state: tauri::State<'_, ActorState>,
        location: DocumentLocation,
        clipboard: tauri::State<'_, crate::presentation::clipboard::ClipboardState>,
        expected: CursorUpdate,
        action: String,
    ) -> Result<DocumentSnapshot, WorkspaceError> {
        with_document(&state, expected.document_id.0.clone(), &location, |w| {
            Ok(w.actor(&expected.document_id.0)?.editor_clipboard(
                expected.clone(),
                &action,
                clipboard.0.as_ref(),
            )?)
        })
    }
    #[tauri::command(async)]
    /// Validate and install a GUI selection through the actor's native cursor operation.
    pub fn report_cursor(
        state: tauri::State<'_, ActorState>,
        location: DocumentLocation,
        document_id: String,
        revision: u32,
        anchor: u32,
        head: u32,
        block: Option<bool>,
    ) -> Result<CursorUpdate, WorkspaceError> {
        with_document(&state, document_id.clone(), &location, |w| {
            let actor = w.actor(&document_id)?;
            let update = CursorUpdate {
                document_id: DocumentId(document_id),
                revision: Revision(revision),
                anchor: Utf16Offset(anchor),
                head: Utf16Offset(head),
            };
            Ok(if block == Some(true) {
                actor.set_block_cursor(update)?
            } else {
                actor.set_cursor(update)?
            })
        })
    }
    #[tauri::command(async)]
    /// Return a resized native grid snapshot for the selected document.
    pub fn fetch_grid(
        state: tauri::State<'_, ActorState>,
        location: DocumentLocation,
        document_id: String,
        width: u32,
        height: u32,
    ) -> Result<GridUpdate, WorkspaceError> {
        with_document(&state, document_id.clone(), &location, |w| {
            Ok(w.actor(&document_id)?.grid(width, height)?)
        })
    }
    #[tauri::command(async)]
    /// Apply explicitly selected native configuration through the revision-aware actor.
    pub fn configure_document(
        state: tauri::State<'_, ActorState>,
        location: DocumentLocation,
        document_id: String,
        base_revision: u32,
        path: Option<String>,
    ) -> Result<NvimConfig, WorkspaceError> {
        with_document(&state, document_id.clone(), &location, |w| {
            Ok(w.actor(&document_id)?.configure(
                request(document_id, base_revision),
                path.map(std::path::PathBuf::from),
            )?)
        })
    }
    #[tauri::command(async)]
    /// Return the active configuration source and captured boot errors.
    pub fn fetch_config(
        state: tauri::State<'_, ActorState>,
        location: DocumentLocation,
        document_id: String,
    ) -> Result<NvimConfig, WorkspaceError> {
        with_document(&state, document_id.clone(), &location, |w| {
            let actor = w.actor(&document_id)?;
            Ok(NvimConfig {
                path: Some(actor.config_source()),
                errors: actor
                    .config_errors()
                    .into_iter()
                    .chain(actor.copy_key_errors()?)
                    .collect(),
                copy_keys: actor.copy_keys()?,
                app_keys: actor.app_keys()?,
            })
        })
    }
}
