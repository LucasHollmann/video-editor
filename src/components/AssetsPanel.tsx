import type { Asset } from "../types";

export const ASSET_DRAG_MIME = "application/x-video-editor-asset";

interface Props {
  assets: Asset[];
  usedAssetIds: Set<string>;
  thumbnails: Record<string, string>;
  onImport: () => void;
  onDelete: (id: string) => void;
  onAddText: () => void;
}

function kindIcon(kind: Asset["kind"]): string {
  if (kind === "video") return "🎬";
  if (kind === "audio") return "🎵";
  return "🖼";
}

function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds)) return "";
  const m = Math.floor(seconds / 60);
  const s = Math.floor(seconds % 60);
  return `${m}:${s.toString().padStart(2, "0")}`;
}

export function AssetsPanel({ assets, usedAssetIds, thumbnails, onImport, onDelete, onAddText }: Props) {
  return (
    <div className="assets-panel">
      <div className="assets-panel-header">
        <span>Assets</span>
        <div className="assets-panel-header-actions">
          <button onClick={onAddText} title="Adiciona um texto/título na camada selecionada">
            + Texto
          </button>
          <button onClick={onImport}>Importar</button>
        </div>
      </div>
      <div className="assets-panel-list">
        {assets.length === 0 && <div className="assets-panel-empty">Nenhum arquivo importado ainda.</div>}
        {assets.map((asset) => (
          <div
            key={asset.id}
            className="asset-item"
            draggable
            onDragStart={(e) => {
              e.dataTransfer.setData(ASSET_DRAG_MIME, asset.id);
              e.dataTransfer.effectAllowed = "copy";
            }}
            title={asset.sourcePath}
          >
            {thumbnails[asset.id] ? (
              <img className="asset-item-thumb" src={thumbnails[asset.id]} alt="" />
            ) : (
              <span className="asset-item-icon">{kindIcon(asset.kind)}</span>
            )}
            <span className="asset-item-name">{asset.name}</span>
            <span className="asset-item-duration">{formatDuration(asset.duration)}</span>
            <button
              className="asset-item-delete"
              title={usedAssetIds.has(asset.id) ? "Remove o asset e os segmentos que o usam" : "Remover asset"}
              onClick={(e) => {
                e.stopPropagation();
                onDelete(asset.id);
              }}
            >
              ×
            </button>
          </div>
        ))}
      </div>
    </div>
  );
}
