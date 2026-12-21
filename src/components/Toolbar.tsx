interface Props {
  isExporting: boolean;
  exportProgress: number | null;
  canExport: boolean;
  currentTime: number;
  totalDuration: number;
  projectWidth: number;
  projectHeight: number;
  canUndo: boolean;
  canRedo: boolean;
  onUndo: () => void;
  onRedo: () => void;
  onNewProject: () => void;
  onSaveProject: () => void;
  onOpenProject: () => void;
  onExport: () => void;
}

function formatTime(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = Math.floor(seconds % 60);
  return `${m}:${s.toString().padStart(2, "0")}`;
}

export function Toolbar({
  isExporting,
  exportProgress,
  canExport,
  currentTime,
  totalDuration,
  projectWidth,
  projectHeight,
  canUndo,
  canRedo,
  onUndo,
  onRedo,
  onNewProject,
  onSaveProject,
  onOpenProject,
  onExport,
}: Props) {
  return (
    <div className="toolbar">
      <button title="Novo projeto" onClick={onNewProject}>
        Novo
      </button>
      <button title="Abrir projeto (Ctrl+O)" onClick={onOpenProject}>
        Abrir
      </button>
      <button title="Salvar projeto (Ctrl+S)" onClick={onSaveProject}>
        Salvar
      </button>
      <span className="toolbar-sep" />
      <button title="Desfazer (Ctrl+Z)" disabled={!canUndo} onClick={onUndo}>
        ↶
      </button>
      <button title="Refazer (Ctrl+Y)" disabled={!canRedo} onClick={onRedo}>
        ↷
      </button>
      <span className="toolbar-project-size">
        {projectWidth}×{projectHeight}
      </span>
      <span className="toolbar-time">
        {formatTime(currentTime)} / {formatTime(totalDuration)}
      </span>
      {isExporting && (
        <div className="toolbar-export-progress" title={`${Math.round(exportProgress ?? 0)}%`}>
          <div className="toolbar-export-progress-fill" style={{ width: `${Math.round(exportProgress ?? 0)}%` }} />
        </div>
      )}
      <button className="toolbar-export" onClick={onExport} disabled={!canExport || isExporting}>
        {isExporting ? `Exportando... ${Math.round(exportProgress ?? 0)}%` : "Exportar"}
      </button>
    </div>
  );
}
