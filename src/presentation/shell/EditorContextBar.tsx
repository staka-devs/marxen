import { ChevronRight, FileText, PanelsLeftRight } from "lucide-react";
import type { LabelKey } from "../../contracts/localization";
import { useI18n } from "../i18n/I18nProvider";
import { StyledSelect } from "../ui/select";
import type { ViewMode } from "./shellView";

const MODE_LABEL: Record<ViewMode, string> = {
  live: "ライブプレビュー",
  source: "Markdown",
  read: "プレビュー",
  split: "分割表示",
};

/** The open file's location and how its Markdown is shown. */
interface EditorContextBarProps {
  /** Path of the open file or image, or null for an untitled document. */
  path: string | null;
  /** Chosen view mode; split shows the side preview toggle as pressed. */
  viewMode: ViewMode;
  /** View mode actually shown, after non-Markdown files fall back. */
  effectiveViewMode: ViewMode;
  /** Only Markdown documents can change their view mode. */
  markdown: boolean;
  /** Choose how the Markdown document is shown. */
  onViewMode: (mode: ViewMode) => void;
}

/** Bar under the tabs with the file's breadcrumb and the view mode controls. */
export function EditorContextBar({ path, viewMode, effectiveViewMode, markdown, onViewMode }: EditorContextBarProps) {
  const { t } = useI18n();
  return (
    <div className="marxen-context-bar flex h-8 shrink-0 items-center gap-2 border-b border-border px-4 text-xs text-muted-foreground">
      <nav aria-label={t("ファイルの場所")} className="flex min-w-0 flex-1 items-center gap-1 overflow-hidden" title={path ?? undefined}>
        {(path ?? t("無題")).split(/[\\/]/).filter(Boolean).map((part, index, parts) => <span key={index} className="flex min-w-0 items-center gap-1">
          {index > 0 && <ChevronRight size={12} className="shrink-0 opacity-50" aria-hidden="true" />}
          {index === parts.length - 1 && <FileText size={13} className="shrink-0 text-primary/70" aria-hidden="true" />}
          <span className={index === parts.length - 1 ? "truncate text-foreground/80" : "truncate max-sm:hidden"}>{part}</span>
        </span>)}
      </nav>
      <label className="sr-only" htmlFor="view-mode-select">{t("表示モード")}</label>
      <StyledSelect
        id="view-mode-select"
        label={t("表示モード")}
        value={effectiveViewMode}
        disabled={!markdown}
        onChange={(value) => onViewMode(value as ViewMode)}
        className="marxen-select--bare max-w-36"
      >
        {(Object.keys(MODE_LABEL) as ViewMode[]).map((mode) => (
          <option key={mode} value={mode}>
            {t(MODE_LABEL[mode] as LabelKey)}
          </option>
        ))}
      </StyledSelect>
      <button
        type="button"
        onClick={() => onViewMode(viewMode === "split" ? "live" : "split")}
        aria-label={t("プレビューを横に開く")}
        disabled={!markdown}
        aria-pressed={viewMode === "split"}
        title={t("プレビューを横に開く")}
        className={`rounded p-1.5 hover:bg-muted ${viewMode === "split" ? "text-primary" : "text-muted-foreground"}`}
      >
        <PanelsLeftRight size={16} aria-hidden="true" />
      </button>
    </div>
  );
}
