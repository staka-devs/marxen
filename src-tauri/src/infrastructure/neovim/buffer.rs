//! Native authoritative-buffer adapter for document use cases.
//! Fallible operations preserve RPC diagnostics in the application `BufferError`.
use super::{rpc::RpcError, NeovimSession};
use crate::application::ports::*;
use crate::contracts::VimMode;
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
pub struct NativeBuffer(pub NeovimSession);
#[derive(Default)]
pub struct NativeBufferFactory {
    config_home: Option<PathBuf>,
}

impl NativeBufferFactory {
    /// Keep app configuration separate from the user's global Vim configuration.
    pub fn new(app_data: PathBuf) -> Self {
        Self {
            config_home: Some(app_data.join("marxen")),
        }
    }

    /// Resolve the persisted selection or the dedicated vimrc, without creating user files.
    fn default_source(&self) -> Result<ConfigSource, BufferError> {
        let Some(home) = &self.config_home else {
            return Ok(ConfigSource::Isolated);
        };
        let selection = match std::fs::read_to_string(home.join("vimrc-path")) {
            Ok(path) if !path.is_empty() => Some(PathBuf::from(path)),
            Ok(_) => None,
            Err(cause) if cause.kind() == std::io::ErrorKind::NotFound => None,
            Err(cause) => return Err(BufferError(cause.to_string())),
        };
        let path = selection.unwrap_or_else(|| home.join("vimrc"));
        if path.is_file() {
            Ok(ConfigSource::UserFile(path))
        } else if path == home.join("vimrc") {
            Ok(ConfigSource::Isolated)
        } else {
            Err(BufferError(format!("config not found: {}", path.display())))
        }
    }
}
impl From<RpcError> for BufferError {
    /// Convert transport diagnostics without exposing the RPC client to use cases.
    fn from(error: RpcError) -> Self {
        Self(error.to_string())
    }
}
impl BufferFactory for NativeBufferFactory {
    /// Store the chosen path atomically so new documents and restarts use the same file.
    fn select_config(&self, path: Option<&Path>) -> Result<(), BufferError> {
        let Some(home) = &self.config_home else {
            return Ok(());
        };
        std::fs::create_dir_all(home).map_err(|cause| BufferError(cause.to_string()))?;
        let target = home.join("vimrc-path");
        let expected = crate::infrastructure::storage::disk_fingerprint(&target)
            .map_err(|cause| BufferError(cause.to_string()))?;
        crate::infrastructure::storage::atomic_write(
            &target,
            path.and_then(Path::to_str).unwrap_or("").as_bytes(),
            expected.as_ref(),
            None,
        )
        .map_err(|cause| BufferError(cause.to_string()))?;
        Ok(())
    }
    /// Start the real isolated buffer, install write/yank interception, and preserve native undo initialization.
    fn open(
        &self,
        config: ConfigSource,
        text: &str,
        path: Option<&Path>,
        clean: bool,
    ) -> Result<Box<dyn Buffer>, BufferError> {
        let config = match config {
            ConfigSource::Isolated => self.default_source()?,
            ConfigSource::Standard => self
                .config_home
                .as_ref()
                .map(|home| home.join("vimrc"))
                .filter(|path| path.is_file())
                .map(ConfigSource::UserFile)
                .unwrap_or(ConfigSource::Isolated),
            config => config,
        };
        let nvim = NeovimSession::spawn_with_config(config).map_err(BufferError)?;
        super::grid::attach(nvim.client(), 80, 24)?;
        if clean {
            if let Some(path) = path {
                let _ = nvim.set_buf_name(&path.to_string_lossy());
            }
        }
        let levels = nvim.client().call(
            "nvim_get_option_value",
            vec!["undolevels".into(), rmpv::Value::Map(vec![])],
        )?;
        nvim.command("setlocal undolevels=-1")?;
        nvim.set_text(text)?;
        nvim.client().call(
            "nvim_set_option_value",
            vec!["undolevels".into(), levels, rmpv::Value::Map(vec![])],
        )?;
        if !clean {
            if let Some(path) = path {
                nvim.set_buf_name(&path.to_string_lossy())?;
            }
        }
        nvim.install_save_intercept()?;
        nvim.install_yank_observer()?;
        nvim.command("setlocal buftype=acwrite")?;
        if clean {
            nvim.command("silent! setlocal nomodified")?;
        }
        Ok(Box::new(NativeBuffer(nvim)))
    }
}
impl Buffer for NativeBuffer {
    /// Poll the embedded process for exit without sending an RPC request.
    fn is_alive(&self) -> Result<bool, BufferError> {
        Ok(self.0.is_alive()?)
    }
    /// Read all authoritative buffer lines joined by LF.
    fn get_text(&self) -> Result<String, BufferError> {
        Ok(self.0.get_text()?)
    }
    /// Replace all buffer lines by splitting the supplied text at LF, including empty text.
    fn set_text(&self, text: &str) -> Result<(), BufferError> {
        Ok(self.0.set_text(text)?)
    }
    /// Name the owned Neovim buffer so native write commands can target it.
    fn set_buf_name(&self, name: &str) -> Result<(), BufferError> {
        Ok(self.0.set_buf_name(name)?)
    }
    /// Feed Vim key notation through native mappings and return the accepted byte count.
    fn input(&self, keys: &str) -> Result<usize, BufferError> {
        Ok(self.0.input(keys)?)
    }
    /// Query the current contract mode through Neovim's fast mode API.
    fn mode(&self) -> Result<VimMode, BufferError> {
        Ok(self.0.mode()?)
    }
    /// Query the native mode and whether Neovim is blocking for more input.
    fn mode_state(&self) -> Result<(VimMode, bool), BufferError> {
        Ok(self.0.mode_state()?)
    }
    /// Detect blocking input, command-line mode, or pending mapping/operator state
    /// before an external edit can interrupt native input.
    fn input_pending(&self) -> Result<bool, BufferError> {
        Ok(self.0.input_pending()?)
    }
    /// Return zero-based start/end rows and UTF-8 byte columns, followed by flags
    /// for inclusion of the final newline and forward selection direction.
    fn visual_selection(&self) -> Result<(u32, u32, u32, u32, bool, bool), BufferError> {
        Ok(self.0.visual_selection()?)
    }
    /// Return the native cursor's one-based row and zero-based UTF-8 byte column.
    fn win_cursor(&self) -> Result<(u64, u64), BufferError> {
        Ok(self.0.win_cursor()?)
    }
    /// Run native undo while suppressing Vim errors such as an empty history.
    fn undo(&self) -> Result<(), BufferError> {
        Ok(self.0.undo()?)
    }
    /// Run native redo while suppressing Vim errors such as no redo entry.
    fn redo(&self) -> Result<(), BufferError> {
        Ok(self.0.redo()?)
    }
    /// Return accepted copy-format selectors from the active configuration.
    fn copy_keys(&self) -> Result<BTreeMap<String, String>, BufferError> {
        Ok(self.0.copy_keys()?)
    }
    /// Return the Normal-mode `:Marxen` mappings of the active configuration.
    fn app_keys(&self) -> Result<BTreeMap<String, String>, BufferError> {
        Ok(self.0.app_keys()?)
    }
    /// Read the session quickfix list for the GUI search tab.
    fn read_quickfix(&self) -> Result<crate::contracts::QuickfixList, BufferError> {
        Ok(self.0.read_quickfix()?)
    }
    /// Read the current `/` position; `None` without an active search.
    fn search_count(&self) -> Result<Option<crate::contracts::SearchCount>, BufferError> {
        Ok(self.0.search_count()?)
    }
    /// Set `@/` and the search history; direction and highlighting stay Vim's.
    fn set_search_pattern(&self, pattern: &str) -> Result<(), BufferError> {
        self.0.client().call(
            "nvim_exec_lua",
            vec![
                rmpv::Value::from("local pattern = ...; vim.fn.setreg('/', pattern); vim.fn.histadd('search', pattern)"),
                rmpv::Value::Array(vec![rmpv::Value::from(pattern)]),
            ],
        )?;
        Ok(())
    }
    /// Return accepted copy selectors and diagnostics for invalid, reserved, or duplicate keys.
    fn copy_config(&self) -> Result<(BTreeMap<String, String>, Vec<String>), BufferError> {
        Ok(self.0.copy_config()?)
    }
    /// Compare key strings after Neovim termcode expansion, including special-key aliases.
    fn same_key(&self, left: &str, right: &str) -> Result<bool, BufferError> {
        Ok(self.0.same_key(left, right)?)
    }

    /// Borrow the source label and startup/configuration diagnostics captured at spawn time.
    fn config_report(&self) -> &ConfigReport {
        self.0.config_report()
    }
    /// Test whether a global or current-buffer mapping starts with the typed key
    /// after native termcode normalization.
    fn has_mapping(&self, mode: &str, lhs: &str) -> Result<bool, BufferError> {
        Ok(super::mapping::has_mapping(self.0.client(), mode, lhs)?)
    }
    /// Read trusted runtime configuration without executing user-provided GUI expressions.
    fn editor_presentation(
        &self,
        mode: &str,
    ) -> Result<crate::contracts::EditorPresentation, BufferError> {
        Ok(super::mapping::editor_presentation(self.0.client(), mode)?)
    }
    /// Apply prevalidated ascending ranges in reverse order using zero-based rows
    /// and UTF-8 byte columns, joining later edits into the first edit's undo block.
    /// An RPC error may follow earlier successful edits; this adapter does not roll them back.
    fn apply_ranges(&self, edits: &[PositionedEdit]) -> Result<(), BufferError> {
        let edits = edits
            .iter()
            .rev()
            .map(|(sr, sc, er, ec, text)| {
                rmpv::Value::Array(vec![
                    (*sr).into(),
                    (*sc).into(),
                    (*er).into(),
                    (*ec).into(),
                    rmpv::Value::Array(text.split('\n').map(rmpv::Value::from).collect()),
                ])
            })
            .collect();
        self.0.client().call("nvim_exec_lua",vec![rmpv::Value::from("local buf, edits = ...; for i,e in ipairs(edits) do if i > 1 then vim.cmd('undojoin') end; vim.api.nvim_buf_set_text(buf,e[1],e[2],e[3],e[4],e[5]) end"),rmpv::Value::Array(vec![self.0.buf().clone(),rmpv::Value::Array(edits)])])?;
        Ok(())
    }
    /// Check whether Neovim's selection option is exactly `exclusive`.
    fn selection_exclusive(&self) -> Result<bool, BufferError> {
        Ok(self
            .0
            .client()
            .call(
                "nvim_get_option_value",
                vec!["selection".into(), rmpv::Value::Map(vec![])],
            )?
            .as_str()
            == Some("exclusive"))
    }
    /// Read current-window `virtualedit`, using empty text for a non-string result.
    fn virtualedit(&self) -> Result<String, BufferError> {
        Ok(self
            .0
            .exec_lua("return vim.wo.virtualedit")?
            .as_str()
            .unwrap_or_default()
            .to_owned())
    }
    /// Restore the supplied `virtualedit` value on the current native window.
    fn restore_virtualedit(&self, original: &str) -> Result<(), BufferError> {
        self.0.client().call(
            "nvim_set_option_value",
            vec![
                "virtualedit".into(),
                original.into(),
                rmpv::Value::Map(vec![("win".into(), 0.into())]),
            ],
        )?;
        Ok(())
    }
    /// Exit the prior selection, enable `onemore` virtual editing when needed,
    /// and install a characterwise or linewise selection at zero-based row/byte positions.
    /// The caller is responsible for restoring the previous `virtualedit` option.
    fn install_selection(
        &self,
        anchor: (u32, u32),
        head: (u32, u32),
        kind: VisualKind,
    ) -> Result<(), BufferError> {
        let kind = match kind {
            VisualKind::Char => "'v'",
            VisualKind::Line => "'V'",
            VisualKind::Block => "string.char(22)",
        };
        self.0.exec_lua(&format!("vim.cmd('normal! ' .. string.char(27)); local ve = vim.wo.virtualedit; if not ve:find('onemore', 1, true) and not ve:find('all', 1, true) then vim.wo.virtualedit = ve == '' and 'onemore' or ve .. ',onemore' end; vim.api.nvim_win_set_cursor(0, {{{}, {}}}); vim.cmd('normal! ' .. {}); vim.api.nvim_win_set_cursor(0, {{{}, {}}})",anchor.0+1,anchor.1,kind,head.0+1,head.1))?;
        Ok(())
    }
    /// Send unmapped Escape via `normal!` to leave visual selection.
    fn exit_visual(&self) -> Result<(), BufferError> {
        self.0.exec_lua("vim.cmd('normal! ' .. string.char(27))")?;
        Ok(())
    }
    /// Set the current window cursor from a zero-based row and UTF-8 byte column.
    fn set_cursor(&self, row: u32, col: u32) -> Result<(), BufferError> {
        self.0.client().call(
            "nvim_win_set_cursor",
            vec![
                0.into(),
                rmpv::Value::Array(vec![(row + 1).into(), col.into()]),
            ],
        )?;
        Ok(())
    }
    /// Resize the attached UI in display cells and request a complete native redraw.
    fn resize_grid(&self, width: u32, height: u32) -> Result<(), BufferError> {
        self.0
            .client()
            .call("nvim_ui_try_resize", vec![width.into(), height.into()])?;
        self.0.command("redraw!")?;
        Ok(())
    }
    /// Clear the owned buffer's modified flag after the application has saved it.
    fn clear_modified(&self) -> Result<(), BufferError> {
        Ok(self.0.command("setlocal nomodified")?)
    }
    /// Install Rust-directed write notifications and mark the buffer `acwrite`
    /// so application persistence owns writes.
    fn install_save_intercept(&self) -> Result<(), BufferError> {
        self.0.install_save_intercept()?;
        self.0.command("setlocal buftype=acwrite")?;
        Ok(())
    }
    /// Execute an Ex command for development fixtures, preserving native command errors.
    #[cfg(feature = "dev-tools")]
    fn command_for_fixture(&self, command: &str) -> Result<(), BufferError> {
        Ok(self.0.command(command)?)
    }
    /// Consume the notification queue and retain only save-request method names.
    /// Other queued notification kinds are discarded by this specialized drain.
    fn drain_save_requests(&self) -> Vec<String> {
        self.0
            .drain_save_requests()
            .into_iter()
            .map(|n| n.method)
            .collect()
    }
    /// Consume queued native events and translate yanks, save requests, and redraws.
    /// Ignore unknown methods, malformed yank payloads, and unencodable redraw payloads.
    fn drain_notifications(&self) -> Vec<BufferNotification> {
        self.0
            .drain_notifications()
            .into_iter()
            .filter_map(|n| match n.method.as_str() {
                "marxen:yanked" => n
                    .params
                    .first()
                    .and_then(rmpv::Value::as_str)
                    .map(|t| BufferNotification::Yank(t.to_owned())),
                "marxen:save-requested" => Some(BufferNotification::SaveRequested),
                "marxen:command" => n
                    .params
                    .first()
                    .and_then(rmpv::Value::as_str)
                    .map(|command| BufferNotification::Command(command.to_owned())),
                "marxen:quickfix" => Some(BufferNotification::Quickfix),
                "redraw" => serde_json::to_value(n.params)
                    .ok()
                    .map(BufferNotification::Redraw),
                _ => None,
            })
            .collect()
    }
}
