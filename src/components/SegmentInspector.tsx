import { type PointerEvent as ReactPointerEvent, type ReactNode, useRef, useState } from "react";
import { type Asset, type KeyframePreset, type KeyframePresetConflict, type Segment, type TextAlign, type TextStyle, type Transform, segmentDuration } from "../types";
import { KeyframePresetModal } from "./KeyframePresetModal";

interface Props {
  segment: Segment | null;
  asset: Asset | null;
  effectiveTransform: Transform | null;
  effectiveVolume: number | null;
  effectiveText: string | null;
  projectWidth: number;
  projectHeight: number;
  currentLocalTime: number | null;
  selectedKeyframeId: string | null;
  onSeek: (time: number) => void;
  onChangeTransform: (id: string, patch: Partial<Transform>) => void;
  onChangeVolume: (id: string, volume: number) => void;
  onChangeSpeed: (id: string, speed: number) => void;
  onChangeText: (id: string, patch: Partial<TextStyle>) => void;
  onChangeTextContent: (id: string, content: string) => void;
  onSplitAudio: (id: string) => void;
  onChangeDuration: (id: string, outPoint: number) => void;
  onChangeStart: (id: string, start: number) => void;
  onSetAspectLock: (id: string, locked: boolean) => void;
  onSetScaleAxis: (id: string, axis: "width" | "height", checked: boolean) => void;
  onApplyScaleToCanvas: (id: string) => void;
  onAddKeyframe: () => void;
  onSelectKeyframe: (keyframeId: string | null) => void;
  onChangeKeyframeTime: (keyframeId: string, time: number) => void;
  onDeleteKeyframe: (keyframeId: string) => void;
  keyframePresets: KeyframePreset[];
  onSaveKeyframePreset: () => void;
  onApplyKeyframePreset: (presetId: string) => void;
  onDeleteKeyframePreset: (presetId: string) => void;
  getKeyframePresetConflicts: (presetId: string) => KeyframePresetConflict[];
  onDuplicate: (id: string) => void;
  onClose: () => void;
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="inspector-section">
      <div className="inspector-section-title">{title}</div>
      <div className="inspector-row">{children}</div>
    </div>
  );
}

export function SegmentInspector({
  segment,
  asset,
  effectiveTransform,
  effectiveVolume,
  effectiveText,
  projectWidth,
  projectHeight,
  currentLocalTime,
  selectedKeyframeId,
  onSeek,
  onChangeTransform,
  onChangeVolume,
  onChangeSpeed,
  onChangeText,
  onChangeTextContent,
  onSplitAudio,
  onChangeDuration,
  onChangeStart,
  onSetAspectLock,
  onSetScaleAxis,
  onApplyScaleToCanvas,
  onAddKeyframe,
  onSelectKeyframe,
  onChangeKeyframeTime,
  onDeleteKeyframe,
  keyframePresets,
  onSaveKeyframePreset,
  onApplyKeyframePreset,
  onDeleteKeyframePreset,
  getKeyframePresetConflicts,
  onDuplicate,
  onClose,
}: Props) {
  const [scaleOpen, setScaleOpen] = useState(false);
  const [presetModalOpen, setPresetModalOpen] = useState(false);
  const timelineRef = useRef<HTMLDivElement>(null);
  const scrubbingRef = useRef(false);

  if (!segment) return null;

  const hasVisual = segment.kind === "video" || segment.kind === "image" || segment.kind === "text";
  // Rotation isn't rendered by the exporter's drawtext path, so it's hidden for
  // text instead of offering a control that would silently do nothing on export.
  const hasRotation = segment.kind === "video" || segment.kind === "image";
  const hasAudio = segment.kind === "video" || segment.kind === "audio";
  const hasNaturalSize = Boolean(asset?.width && asset?.height);
  const speed = segment.speed || 1;
  const duration = segmentDuration(segment);

  const sortedKeyframes = [...segment.keyframes].sort((a, b) => a.time - b.time);
  const activeKeyframe = selectedKeyframeId ? (sortedKeyframes.find((k) => k.id === selectedKeyframeId) ?? null) : null;
  const effective = effectiveTransform ?? segment.transform;
  const effectiveVol = effectiveVolume ?? segment.volume;

  function numberField(label: string, value: number, onSet: (v: number) => void, step = 1) {
    return (
      <label className="inspector-field">
        <span>{label}</span>
        <input
          type="number"
          step={step}
          value={Math.round(value * 100) / 100}
          onChange={(e) => {
            const raw = Number(e.target.value);
            if (!Number.isNaN(raw)) onSet(raw);
          }}
        />
      </label>
    );
  }

  function setTransform(patch: Partial<Transform>) {
    onChangeTransform(segment!.id, patch);
  }

  function timeFromPointer(clientX: number): number {
    const el = timelineRef.current;
    if (!el || duration <= 0) return segment!.start;
    const rect = el.getBoundingClientRect();
    const fraction = Math.min(Math.max((clientX - rect.left) / rect.width, 0), 1);
    return segment!.start + fraction * duration;
  }

  function handleTimelinePointerDown(e: ReactPointerEvent<HTMLDivElement>) {
    onSelectKeyframe(null);
    onSeek(timeFromPointer(e.clientX));
    scrubbingRef.current = true;
    e.currentTarget.setPointerCapture(e.pointerId);
  }

  function handleTimelinePointerMove(e: ReactPointerEvent<HTMLDivElement>) {
    if (scrubbingRef.current) onSeek(timeFromPointer(e.clientX));
  }

  function handleTimelinePointerUp() {
    scrubbingRef.current = false;
  }

  return (
    <div className="segment-inspector">
      <div className="segment-inspector-header">
        <button className="segment-inspector-back" onClick={onClose} title="Voltar para a lista de segmentos">
          ←
        </button>
        <span className="inspector-title">{asset?.name ?? "Segmento"}</span>
        <button className="segment-inspector-duplicate" onClick={() => onDuplicate(segment.id)} title="Duplicar segmento (Ctrl+D)">
          ⧉
        </button>
      </div>

      <Section title="Início e duração">
        {numberField("Início (s)", segment.start, (v) => onChangeStart(segment.id, v), 0.1)}
        {numberField(
          "Duração (s)",
          duration,
          (v) => onChangeDuration(segment.id, segment.inPoint + Math.max(0.1, v) * speed),
          0.1,
        )}
      </Section>

      {segment.kind === "text" && segment.text && (
        <div className="inspector-section">
          <div className="inspector-section-title">Texto</div>
          <div className="inspector-row">
            <textarea
              className="text-content-input"
              value={effectiveText ?? segment.text.content}
              placeholder="Digite o texto..."
              onChange={(e) => onChangeTextContent(segment.id, e.target.value)}
            />
          </div>
          <span className="inspector-hint">
            Quebras de linha (Enter) são respeitadas na exportação; o texto não quebra linha sozinho.
            {activeKeyframe
              ? " Editando o texto deste keyframe — ele muda só a partir daqui."
              : segment.keyframes.length > 0
                ? " Este segmento já é animado: editar o texto agora cria um novo keyframe no instante atual."
                : ""}
          </span>
          <div className="inspector-row">
            <label className="inspector-field">
              <span>Cor</span>
              <input
                type="color"
                value={segment.text.color}
                onChange={(e) => onChangeText(segment.id, { color: e.target.value })}
              />
            </label>
            {numberField("Tamanho da fonte (px)", segment.text.fontSize, (v) => onChangeText(segment.id, { fontSize: Math.max(1, v) }))}
          </div>
          <div className="inspector-row quick-actions">
            {(["left", "center", "right"] as TextAlign[]).map((align) => (
              <button
                key={align}
                className={segment.text!.align === align ? "selected" : ""}
                onClick={() => onChangeText(segment.id, { align })}
              >
                {align === "left" ? "Esquerda" : align === "center" ? "Centro" : "Direita"}
              </button>
            ))}
          </div>
          <div className="inspector-row">
            <label className="size-mode-checkbox">
              <input
                type="checkbox"
                checked={segment.text.backgroundColor !== "transparent"}
                onChange={(e) => onChangeText(segment.id, { backgroundColor: e.target.checked ? "#000000" : "transparent" })}
              />
              <span>Fundo atrás do texto</span>
            </label>
            {segment.text.backgroundColor !== "transparent" && (
              <input
                type="color"
                value={segment.text.backgroundColor}
                onChange={(e) => onChangeText(segment.id, { backgroundColor: e.target.value })}
              />
            )}
          </div>
        </div>
      )}

      {(hasVisual || hasAudio) && (
        <div className="inspector-section">
          <div className="inspector-section-title">Keyframes</div>
          <div
            ref={timelineRef}
            className="keyframe-timeline"
            onPointerDown={handleTimelinePointerDown}
            onPointerMove={handleTimelinePointerMove}
            onPointerUp={handleTimelinePointerUp}
            title="Arraste para navegar; clique num losango para editar aquele keyframe"
          >
            {currentLocalTime != null && duration > 0 && (
              <div
                className="keyframe-timeline-playhead"
                style={{ left: `${Math.min(Math.max((currentLocalTime / duration) * 100, 0), 100)}%` }}
              />
            )}
            {sortedKeyframes.map((k) => (
              <button
                key={k.id}
                className={`keyframe-marker${k.id === selectedKeyframeId ? " selected" : ""}${k.text != null ? " has-text" : ""}`}
                style={{ left: `${duration > 0 ? Math.min(Math.max((k.time / duration) * 100, 0), 100) : 0}%` }}
                onPointerDown={(e) => e.stopPropagation()}
                onClick={(e) => {
                  e.stopPropagation();
                  onSelectKeyframe(k.id);
                }}
                title={k.text != null ? `t = ${k.time.toFixed(2)}s — texto: "${k.text}"` : `t = ${k.time.toFixed(2)}s`}
              />
            ))}
          </div>
          <div className="inspector-row">
            <button
              className="inspector-add-keyframe"
              disabled={currentLocalTime == null}
              onClick={onAddKeyframe}
              title="Adiciona um keyframe no instante atual do segmento"
            >
              + Keyframe{currentLocalTime != null ? ` (${currentLocalTime.toFixed(2)}s)` : ""}
            </button>
            {activeKeyframe && (
              <>
                {numberField("Tempo do keyframe (s)", activeKeyframe.time, (v) => onChangeKeyframeTime(activeKeyframe.id, v), 0.1)}
                <button className="inspector-button" onClick={() => onDeleteKeyframe(activeKeyframe.id)}>
                  Remover keyframe
                </button>
              </>
            )}
          </div>
          <span className="inspector-hint">
            {activeKeyframe
              ? `Editando o keyframe em ${activeKeyframe.time.toFixed(2)}s — as seções abaixo alteram esse ponto.`
              : "Nenhum keyframe selecionado — as seções abaixo alteram os valores base do segmento."}
          </span>

          <div className="inspector-section-title keyframe-presets-title">Presets de keyframes</div>
          <div className="inspector-row">
            <button
              className="inspector-button"
              onClick={onSaveKeyframePreset}
              disabled={segment.keyframes.length === 0}
              title="Salva o movimento (diferenças entre os keyframes) deste segmento como um preset reutilizável"
            >
              Salvar keyframes como preset
            </button>
            <button
              className="inspector-button"
              onClick={() => setPresetModalOpen(true)}
              disabled={keyframePresets.length === 0}
              title="Escolhe um preset salvo para aplicar neste segmento"
            >
              Aplicar preset...
            </button>
          </div>
          <span className="inspector-hint">
            Um preset guarda a diferença entre os keyframes (ex.: +20px em X), não a posição absoluta — ao aplicar em outro
            segmento, o movimento parte de onde esse segmento já está. Campos que não se aplicam ao tipo do segmento (ex.:
            volume numa imagem) são ignorados.
          </span>
          {presetModalOpen && (
            <KeyframePresetModal
              presets={keyframePresets}
              getConflicts={getKeyframePresetConflicts}
              onApply={onApplyKeyframePreset}
              onDelete={onDeleteKeyframePreset}
              onClose={() => setPresetModalOpen(false)}
            />
          )}
        </div>
      )}

      {hasAudio && (
        <div className="inspector-section">
          <div className="inspector-section-title">Volume</div>
          <div className="inspector-row opacity-row">
            <input
              type="range"
              min={0}
              max={100}
              value={Math.round(effectiveVol * 100)}
              onChange={(e) => onChangeVolume(segment.id, Number(e.target.value) / 100)}
            />
            {numberField("Volume (%)", Math.round(effectiveVol * 100), (v) =>
              onChangeVolume(segment.id, Math.max(0, v) / 100),
            )}
          </div>
          {segment.kind === "video" && (
            <button
              className="split-audio-button"
              onClick={() => onSplitAudio(segment.id)}
              title="Move o áudio deste vídeo para uma nova camada de áudio e silencia o vídeo original"
            >
              Separar áudio em nova camada
            </button>
          )}
        </div>
      )}

      {hasAudio && (
        <div className="inspector-section">
          <div className="inspector-section-title">Velocidade</div>
          <div className="inspector-row">
            {numberField("Velocidade (x)", segment.speed || 1, (v) => onChangeSpeed(segment.id, v), 0.25)}
          </div>
          <div className="inspector-row quick-actions">
            <button className={(segment.speed || 1) === 0.5 ? "selected" : ""} onClick={() => onChangeSpeed(segment.id, 0.5)}>
              0.5x
            </button>
            <button className={(segment.speed || 1) === 1 ? "selected" : ""} onClick={() => onChangeSpeed(segment.id, 1)}>
              1x
            </button>
            <button className={(segment.speed || 1) === 1.5 ? "selected" : ""} onClick={() => onChangeSpeed(segment.id, 1.5)}>
              1.5x
            </button>
            <button className={(segment.speed || 1) === 2 ? "selected" : ""} onClick={() => onChangeSpeed(segment.id, 2)}>
              2x
            </button>
          </div>
          <span className="inspector-hint">Altera a velocidade de reprodução; a duração na timeline se ajusta sozinha.</span>
        </div>
      )}

      {hasVisual && (
        <>
          <div className="inspector-section">
            <div className="inspector-section-title">Tamanho</div>
            <div className="inspector-row">
              {numberField("Largura (px)", effective.width, (v) => setTransform({ width: v }))}
              {numberField("Altura (px)", effective.height, (v) => setTransform({ height: v }))}
            </div>
            <button className="inspector-collapse-toggle" onClick={() => setScaleOpen((open) => !open)}>
              {scaleOpen ? "▾" : "▸"} Escalonar e manter proporção
            </button>
            {scaleOpen && (
              <div className="inspector-row size-mode-row">
                <label
                  className="size-mode-checkbox"
                  title={hasNaturalSize ? undefined : "Dimensões originais do asset desconhecidas"}
                >
                  <input
                    type="checkbox"
                    checked={segment.sizeMode.lockAspectRatio}
                    disabled={!hasNaturalSize}
                    onChange={(e) => onSetAspectLock(segment.id, e.target.checked)}
                  />
                  <span>Manter proporção original</span>
                </label>
                <div className="scale-to-canvas">
                  <button onClick={() => onApplyScaleToCanvas(segment.id)}>Escalonar para canvas inteiro</button>
                  <div className="scale-to-canvas-axes">
                    <label className="size-mode-checkbox">
                      <input
                        type="checkbox"
                        checked={segment.sizeMode.scaleAxes.width}
                        onChange={(e) => onSetScaleAxis(segment.id, "width", e.target.checked)}
                      />
                      <span>Largura</span>
                    </label>
                    <label className="size-mode-checkbox">
                      <input
                        type="checkbox"
                        checked={segment.sizeMode.scaleAxes.height}
                        onChange={(e) => onSetScaleAxis(segment.id, "height", e.target.checked)}
                      />
                      <span>Altura</span>
                    </label>
                  </div>
                </div>
              </div>
            )}
          </div>

          <div className="inspector-section">
            <div className="inspector-section-title">Posição</div>
            <div className="inspector-row">
              {numberField("X (px)", effective.x, (v) => setTransform({ x: v }))}
              {numberField("Y (px)", effective.y, (v) => setTransform({ y: v }))}
            </div>
            <div className="inspector-row quick-actions">
              <button onClick={() => setTransform({ x: 0, y: 0 })}>Origem (0,0)</button>
              <button
                onClick={() =>
                  setTransform({ x: (projectWidth - effective.width) / 2, y: (projectHeight - effective.height) / 2 })
                }
              >
                Centralizar
              </button>
              <button onClick={() => setTransform({ x: (projectWidth - effective.width) / 2 })}>Centralizar horizontal</button>
              <button onClick={() => setTransform({ y: (projectHeight - effective.height) / 2 })}>Centralizar vertical</button>
            </div>
          </div>

          {hasRotation && (
            <div className="inspector-section">
              <div className="inspector-section-title">Rotação</div>
              <div className="inspector-row">{numberField("Ângulo (°)", effective.rotation, (v) => setTransform({ rotation: v }))}</div>
              <div className="inspector-row quick-actions">
                <button onClick={() => setTransform({ rotation: effective.rotation - 90 })}>-90°</button>
                <button onClick={() => setTransform({ rotation: effective.rotation - 15 })}>-15°</button>
                <button onClick={() => setTransform({ rotation: effective.rotation + 15 })}>+15°</button>
                <button onClick={() => setTransform({ rotation: effective.rotation + 90 })}>+90°</button>
              </div>
            </div>
          )}

          <div className="inspector-section">
            <div className="inspector-section-title">Opacidade</div>
            <div className="inspector-row opacity-row">
              <input
                type="range"
                min={0}
                max={100}
                value={Math.round(effective.opacity * 100)}
                onChange={(e) => setTransform({ opacity: Number(e.target.value) / 100 })}
              />
              {numberField("Opacidade (%)", Math.round(effective.opacity * 100), (v) =>
                setTransform({ opacity: Math.min(100, Math.max(0, v)) / 100 }),
              )}
            </div>
          </div>
        </>
      )}
    </div>
  );
}
