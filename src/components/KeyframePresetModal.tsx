import { useEffect, useState } from "react";
import type { KeyframePreset, KeyframePresetConflict } from "../types";

interface Props {
  presets: KeyframePreset[];
  getConflicts: (presetId: string) => KeyframePresetConflict[];
  onApply: (presetId: string) => void;
  onDelete: (presetId: string) => void;
  onClose: () => void;
}

export function KeyframePresetModal({ presets, getConflicts, onApply, onDelete, onClose }: Props) {
  const [pendingId, setPendingId] = useState<string | null>(null);
  const pendingPreset = pendingId ? (presets.find((p) => p.id === pendingId) ?? null) : null;
  const pendingConflicts = pendingId ? getConflicts(pendingId) : [];

  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") {
        if (pendingId) setPendingId(null);
        else onClose();
      }
    }
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [pendingId, onClose]);

  function requestApply(id: string) {
    const conflicts = getConflicts(id);
    if (conflicts.length === 0) {
      onApply(id);
      onClose();
      return;
    }
    setPendingId(id);
  }

  function confirmApply() {
    if (!pendingPreset) return;
    onApply(pendingPreset.id);
    setPendingId(null);
    onClose();
  }

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal-card" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <span>Presets de keyframes</span>
          <button className="modal-close" onClick={onClose} title="Fechar">
            ×
          </button>
        </div>

        {pendingPreset ? (
          <div className="modal-body">
            <p className="modal-warning">
              Aplicar "{pendingPreset.name}" vai substituir {pendingConflicts.length} keyframe(s) existente(s), no(s)
              instante(s) {pendingConflicts.map((c) => `${c.time.toFixed(2)}s`).join(", ")}.
            </p>
            <div className="modal-actions">
              <button className="inspector-button modal-confirm" onClick={confirmApply}>
                Confirmar substituição
              </button>
              <button className="inspector-button" onClick={() => setPendingId(null)}>
                Cancelar
              </button>
            </div>
          </div>
        ) : presets.length === 0 ? (
          <div className="modal-body">
            <p className="inspector-hint">
              Nenhum preset salvo ainda. Selecione os keyframes de um segmento e use "Salvar keyframes como preset".
            </p>
          </div>
        ) : (
          <div className="modal-body keyframe-preset-list">
            {presets.map((preset) => (
              <div key={preset.id} className="keyframe-preset-item">
                <span className="keyframe-preset-name" title={preset.name}>
                  {preset.name}
                </span>
                <span className="keyframe-preset-steps">{preset.builtin ? "padrão" : `${preset.steps.length} keyframe(s)`}</span>
                <button onClick={() => requestApply(preset.id)}>Aplicar</button>
                {!preset.builtin && (
                  <button className="keyframe-preset-delete" onClick={() => onDelete(preset.id)} title="Remove este preset">
                    ×
                  </button>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
