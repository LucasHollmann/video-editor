import { type DragEvent as ReactDragEvent, type PointerEvent as ReactPointerEvent, useEffect, useRef, useState } from "react";
import {
  type Asset,
  type Segment,
  type SegmentKind,
  type Track,
  findSegmentAtTime,
  segmentDuration,
  segmentEnd,
  totalDuration,
} from "../types";
import { ASSET_DRAG_MIME } from "./AssetsPanel";
import { ResizeHandle } from "./ResizeHandle";

interface Props {
  tracks: Track[];
  assets: Asset[];
  playhead: number;
  height: number;
  onResizeHeight: (delta: number) => void;
  selectedSegmentId: string | null;
  selectedTrackId: string | null;
  onSeek: (time: number) => void;
  onSelectSegment: (id: string | null, trackId: string | null) => void;
  onSelectTrack: (id: string) => void;
  onTrim: (id: string, patch: { inPoint?: number; outPoint?: number }) => void;
  onMoveSegment: (id: string, trackId: string, start: number) => void;
  onDropAsset: (assetId: string, trackId: string, start: number) => void;
  onMoveTrackUp: (id: string) => void;
  onMoveTrackDown: (id: string) => void;
  onDeleteTrack: (id: string) => void;
  onAddTrack: () => void;
  onRenameTrack: (id: string, name: string) => void;
  onToggleTrackMute: (id: string) => void;
  onToggleTrackSolo: (id: string) => void;
  isPlaying: boolean;
  canSplit: boolean;
  canDelete: boolean;
  canDuplicate: boolean;
  onPlayPause: () => void;
  onSplit: () => void;
  onDelete: () => void;
  onDuplicate: () => void;
}

const BASE_PX_PER_SECOND = 80;
const MIN_ZOOM = 0.2;
const MAX_ZOOM = 6;
const MIN_TRACK_WIDTH = 640;
const HEADER_WIDTH = 160;
const SNAP_THRESHOLD_PX = 8;

type Drag =
  | { type: "scrub" }
  | { type: "trim"; segmentId: string; edge: "in" | "out"; startX: number; startIn: number; startOut: number; startSegmentStart: number }
  | { type: "move"; segmentId: string; startX: number; startStart: number; currentTrackId: string };

function formatTime(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = Math.floor(seconds % 60);
  return `${m}:${s.toString().padStart(2, "0")}`;
}

function kindIcon(kind: SegmentKind): string {
  if (kind === "video") return "🎬 ";
  if (kind === "audio") return "🎵 ";
  if (kind === "text") return "🔤 ";
  return "🖼 ";
}

// Candidate absolute timeline positions (seconds) to snap a dragged edge to:
// the playhead, zero, and every other segment's start/end on any track.
export function snapCandidates(tracks: Track[], excludeSegmentId: string, playhead: number): number[] {
  const set = new Set<number>([0, playhead]);
  for (const t of tracks) {
    for (const s of t.segments) {
      if (s.id === excludeSegmentId) continue;
      set.add(s.start);
      set.add(segmentEnd(s));
    }
  }
  return [...set];
}

export function nearestSnap(time: number, candidates: number[], pxPerSecond: number): { time: number; snapped: boolean } {
  const thresholdSec = SNAP_THRESHOLD_PX / pxPerSecond;
  let best = time;
  let bestDist = thresholdSec;
  let snapped = false;
  for (const c of candidates) {
    const d = Math.abs(time - c);
    if (d <= bestDist) {
      bestDist = d;
      best = c;
      snapped = true;
    }
  }
  return { time: best, snapped };
}

export function Timeline({
  tracks,
  assets,
  playhead,
  height,
  onResizeHeight,
  selectedSegmentId,
  selectedTrackId,
  onSeek,
  onSelectSegment,
  onSelectTrack,
  onTrim,
  onMoveSegment,
  onDropAsset,
  onMoveTrackUp,
  onMoveTrackDown,
  onDeleteTrack,
  onAddTrack,
  onRenameTrack,
  onToggleTrackMute,
  onToggleTrackSolo,
  isPlaying,
  canSplit,
  canDelete,
  canDuplicate,
  onPlayPause,
  onSplit,
  onDelete,
  onDuplicate,
}: Props) {
  const gridRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<Drag | null>(null);
  const rowRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const [zoom, setZoom] = useState(1);
  const [snapEnabled, setSnapEnabled] = useState(true);
  const [snapGuide, setSnapGuide] = useState<number | null>(null);
  const [editingTrackId, setEditingTrackId] = useState<string | null>(null);
  const [editingName, setEditingName] = useState("");

  const PX_PER_SECOND = BASE_PX_PER_SECOND * zoom;
  const duration = Math.max(totalDuration(tracks), 1);
  const widthPx = Math.max(duration * PX_PER_SECOND, MIN_TRACK_WIDTH);
  const anySolo = tracks.some((t) => t.solo);

  // Ctrl+wheel zooms the timeline, keeping the time under the cursor fixed.
  useEffect(() => {
    const grid = gridRef.current;
    if (!grid) return;
    function handleNativeWheel(e: WheelEvent) {
      if (!e.ctrlKey) return;
      e.preventDefault();
      const rect = grid!.getBoundingClientRect();
      const cursorX = e.clientX - rect.left - HEADER_WIDTH + grid!.scrollLeft;
      const factor = e.deltaY < 0 ? 1.15 : 1 / 1.15;
      setZoom((z) => {
        const nextZoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, z * factor));
        const timeAtCursor = cursorX / (BASE_PX_PER_SECOND * z);
        requestAnimationFrame(() => {
          if (gridRef.current) {
            gridRef.current.scrollLeft = timeAtCursor * BASE_PX_PER_SECOND * nextZoom - (e.clientX - rect.left - HEADER_WIDTH);
          }
        });
        return nextZoom;
      });
    }
    grid.addEventListener("wheel", handleNativeWheel, { passive: false });
    return () => grid.removeEventListener("wheel", handleNativeWheel);
  }, []);

  function xToTime(clientX: number) {
    const rect = gridRef.current!.getBoundingClientRect();
    const x = clientX - rect.left - HEADER_WIDTH + gridRef.current!.scrollLeft;
    return Math.max(0, x / PX_PER_SECOND);
  }

  function trackIdAtY(clientY: number): string | null {
    for (const [trackId, el] of rowRefs.current) {
      const rect = el.getBoundingClientRect();
      if (clientY >= rect.top && clientY <= rect.bottom) return trackId;
    }
    return null;
  }

  function handleRowPointerDown(e: ReactPointerEvent<HTMLDivElement>, track: Track) {
    const time = xToTime(e.clientX);
    onSeek(time);
    const segment = findSegmentAtTime(track.segments, time);
    onSelectSegment(segment ? segment.id : null, track.id);
    onSelectTrack(track.id);
    dragRef.current = { type: "scrub" };
    e.currentTarget.setPointerCapture(e.pointerId);
  }

  function handleRowPointerMove(e: ReactPointerEvent<HTMLDivElement>) {
    if (dragRef.current?.type === "scrub") onSeek(xToTime(e.clientX));
  }

  function handleRowPointerUp() {
    dragRef.current = null;
  }

  function handleRulerPointerDown(e: ReactPointerEvent<HTMLDivElement>) {
    onSeek(xToTime(e.clientX));
    dragRef.current = { type: "scrub" };
    e.currentTarget.setPointerCapture(e.pointerId);
  }

  function handleRowDragOver(e: ReactDragEvent<HTMLDivElement>) {
    if (e.dataTransfer.types.includes(ASSET_DRAG_MIME)) e.preventDefault();
  }

  function handleRowDrop(e: ReactDragEvent<HTMLDivElement>, track: Track) {
    e.preventDefault();
    const assetId = e.dataTransfer.getData(ASSET_DRAG_MIME);
    if (!assetId) return;
    onDropAsset(assetId, track.id, xToTime(e.clientX));
  }

  function handleSegmentPointerDown(e: ReactPointerEvent<HTMLDivElement>, segment: Segment, track: Track) {
    e.stopPropagation();
    onSelectSegment(segment.id, track.id);
    onSelectTrack(track.id);
    dragRef.current = { type: "move", segmentId: segment.id, startX: e.clientX, startStart: segment.start, currentTrackId: track.id };
    e.currentTarget.setPointerCapture(e.pointerId);
  }

  function handleSegmentPointerMove(e: ReactPointerEvent<HTMLDivElement>) {
    const drag = dragRef.current;
    if (!drag || drag.type !== "move") return;
    e.stopPropagation();
    const segment = tracks.flatMap((t) => t.segments).find((s) => s.id === drag.segmentId);
    if (!segment) return;
    const duration = segmentDuration(segment);
    const deltaSeconds = (e.clientX - drag.startX) / PX_PER_SECOND;
    let candidateStart = Math.max(0, drag.startStart + deltaSeconds);
    let guide: number | null = null;

    if (snapEnabled) {
      const candidates = snapCandidates(tracks, drag.segmentId, playhead);
      const startSnap = nearestSnap(candidateStart, candidates, PX_PER_SECOND);
      const endSnap = nearestSnap(candidateStart + duration, candidates, PX_PER_SECOND);
      if (startSnap.snapped && endSnap.snapped) {
        const dStart = Math.abs(startSnap.time - candidateStart);
        const dEnd = Math.abs(endSnap.time - (candidateStart + duration));
        if (dStart <= dEnd) {
          candidateStart = startSnap.time;
          guide = startSnap.time;
        } else {
          candidateStart = endSnap.time - duration;
          guide = endSnap.time;
        }
      } else if (startSnap.snapped) {
        candidateStart = startSnap.time;
        guide = startSnap.time;
      } else if (endSnap.snapped) {
        candidateStart = endSnap.time - duration;
        guide = endSnap.time;
      }
    }

    setSnapGuide(guide);
    const hoveredTrackId = trackIdAtY(e.clientY) ?? drag.currentTrackId;
    drag.currentTrackId = hoveredTrackId;
    onMoveSegment(drag.segmentId, hoveredTrackId, candidateStart);
  }

  function handleSegmentPointerUp(e: ReactPointerEvent<HTMLDivElement>) {
    e.stopPropagation();
    dragRef.current = null;
    setSnapGuide(null);
  }

  function handleHandlePointerDown(e: ReactPointerEvent<HTMLDivElement>, segment: Segment, edge: "in" | "out") {
    e.stopPropagation();
    dragRef.current = {
      type: "trim",
      segmentId: segment.id,
      edge,
      startX: e.clientX,
      startIn: segment.inPoint,
      startOut: segment.outPoint,
      startSegmentStart: segment.start,
    };
    e.currentTarget.setPointerCapture(e.pointerId);
  }

  function handleHandlePointerMove(e: ReactPointerEvent<HTMLDivElement>) {
    const drag = dragRef.current;
    if (!drag || drag.type !== "trim") return;
    e.stopPropagation();
    const deltaSeconds = (e.clientX - drag.startX) / PX_PER_SECOND;
    const originalEnd = drag.startSegmentStart + (drag.startOut - drag.startIn);
    let guide: number | null = null;

    if (drag.edge === "in") {
      let targetAbs = drag.startSegmentStart + deltaSeconds;
      if (snapEnabled) {
        const candidates = snapCandidates(tracks, drag.segmentId, playhead);
        const snap = nearestSnap(targetAbs, candidates, PX_PER_SECOND);
        if (snap.snapped) {
          targetAbs = snap.time;
          guide = snap.time;
        }
      }
      onTrim(drag.segmentId, { inPoint: drag.startIn + (targetAbs - drag.startSegmentStart) });
    } else {
      let targetAbs = originalEnd + deltaSeconds;
      if (snapEnabled) {
        const candidates = snapCandidates(tracks, drag.segmentId, playhead);
        const snap = nearestSnap(targetAbs, candidates, PX_PER_SECOND);
        if (snap.snapped) {
          targetAbs = snap.time;
          guide = snap.time;
        }
      }
      onTrim(drag.segmentId, { outPoint: drag.startOut + (targetAbs - originalEnd) });
    }
    setSnapGuide(guide);
  }

  function handleHandlePointerUp(e: ReactPointerEvent<HTMLDivElement>) {
    e.stopPropagation();
    dragRef.current = null;
    setSnapGuide(null);
  }

  function startRenaming(track: Track) {
    setEditingTrackId(track.id);
    setEditingName(track.name);
  }

  function commitRename() {
    if (editingTrackId) onRenameTrack(editingTrackId, editingName);
    setEditingTrackId(null);
  }

  const ticks = [];
  for (let t = 0; t <= duration + 1; t++) {
    ticks.push(t);
  }

  return (
    <div className="timeline" style={{ height }}>
      <ResizeHandle axis="vertical" edge="top" onDrag={(delta) => onResizeHeight(-delta)} />
      <div className="timeline-toolbar">
        <button title={isPlaying ? "Pausar (Espaço)" : "Reproduzir (Espaço)"} onClick={onPlayPause}>
          {isPlaying ? "⏸" : "▶"}
        </button>
        <button title="Cortar (S)" disabled={!canSplit} onClick={onSplit}>
          ✂
        </button>
        <button title="Duplicar segmento (Ctrl+D)" disabled={!canDuplicate} onClick={onDuplicate}>
          ⧉
        </button>
        <button title="Excluir segmento (Del)" disabled={!canDelete} onClick={onDelete}>
          🗑
        </button>
        <span className="toolbar-sep" />
        <button
          title={snapEnabled ? "Desativar encaixe (snap)" : "Ativar encaixe (snap)"}
          className={snapEnabled ? "toggle-on" : ""}
          onClick={() => setSnapEnabled((v) => !v)}
        >
          🧲
        </button>
        <span className="toolbar-sep" />
        <button title="Reduzir zoom" onClick={() => setZoom((z) => Math.max(MIN_ZOOM, z / 1.3))}>
          −
        </button>
        <button className="zoom-label" title="Redefinir zoom" onClick={() => setZoom(1)}>
          {Math.round(zoom * 100)}%
        </button>
        <button title="Aumentar zoom" onClick={() => setZoom((z) => Math.min(MAX_ZOOM, z * 1.3))}>
          +
        </button>
      </div>
      <div ref={gridRef} className="timeline-grid">
        <div className="timeline-row timeline-ruler-row">
          <div className="track-header sticky-col" />
          <div
            className="timeline-ruler"
            style={{ width: widthPx }}
            onPointerDown={handleRulerPointerDown}
            onPointerMove={handleRowPointerMove}
            onPointerUp={handleRowPointerUp}
          >
            {ticks.map((t) => (
              <div key={t} className="ruler-tick" style={{ left: t * PX_PER_SECOND }}>
                {t % 5 === 0 && <span>{formatTime(t)}</span>}
              </div>
            ))}
          </div>
        </div>
        {tracks.map((track, i) => (
          <div className="timeline-row" key={track.id}>
            <div
              className={`track-header sticky-col${track.id === selectedTrackId ? " selected" : ""}`}
              onClick={() => onSelectTrack(track.id)}
            >
              {editingTrackId === track.id ? (
                <input
                  autoFocus
                  className="track-header-name-input"
                  value={editingName}
                  onChange={(e) => setEditingName(e.target.value)}
                  onBlur={commitRename}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") commitRename();
                    else if (e.key === "Escape") setEditingTrackId(null);
                  }}
                  onClick={(e) => e.stopPropagation()}
                />
              ) : (
                <span
                  className="track-header-name"
                  title="Clique duas vezes para renomear"
                  onDoubleClick={(e) => {
                    e.stopPropagation();
                    startRenaming(track);
                  }}
                >
                  {track.name}
                </span>
              )}
              <div className="track-header-actions">
                <button
                  title={track.muted ? "Reativar som" : "Silenciar camada"}
                  className={track.muted ? "toggle-on-mute" : ""}
                  onClick={(e) => {
                    e.stopPropagation();
                    onToggleTrackMute(track.id);
                  }}
                >
                  M
                </button>
                <button
                  title={track.solo ? "Remover solo" : "Isolar só esta camada (solo)"}
                  className={track.solo ? "toggle-on-solo" : ""}
                  onClick={(e) => {
                    e.stopPropagation();
                    onToggleTrackSolo(track.id);
                  }}
                >
                  S
                </button>
                <button
                  title="Mover para cima"
                  disabled={i === 0}
                  onClick={(e) => {
                    e.stopPropagation();
                    onMoveTrackUp(track.id);
                  }}
                >
                  ▲
                </button>
                <button
                  title="Mover para baixo"
                  disabled={i === tracks.length - 1}
                  onClick={(e) => {
                    e.stopPropagation();
                    onMoveTrackDown(track.id);
                  }}
                >
                  ▼
                </button>
                <button
                  title="Remover camada"
                  disabled={tracks.length <= 1}
                  onClick={(e) => {
                    e.stopPropagation();
                    onDeleteTrack(track.id);
                  }}
                >
                  ×
                </button>
              </div>
            </div>
            <div
              ref={(el) => {
                if (el) rowRefs.current.set(track.id, el);
                else rowRefs.current.delete(track.id);
              }}
              className={`timeline-track${track.id === selectedTrackId ? " selected" : ""}${
                track.muted || (anySolo && !track.solo) ? " muted" : ""
              }`}
              style={{ width: widthPx }}
              onPointerDown={(e) => handleRowPointerDown(e, track)}
              onPointerMove={handleRowPointerMove}
              onPointerUp={handleRowPointerUp}
              onDragOver={handleRowDragOver}
              onDrop={(e) => handleRowDrop(e, track)}
            >
              {track.segments.map((segment) => {
                const asset = assets.find((a) => a.id === segment.assetId);
                const left = segment.start * PX_PER_SECOND;
                const width = Math.max(segmentDuration(segment) * PX_PER_SECOND, 4);
                const selected = segment.id === selectedSegmentId;
                return (
                  <div
                    key={segment.id}
                    className={`clip-block clip-${segment.kind}${selected ? " selected" : ""}`}
                    style={{ left, width }}
                    onPointerDown={(e) => handleSegmentPointerDown(e, segment, track)}
                    onPointerMove={handleSegmentPointerMove}
                    onPointerUp={handleSegmentPointerUp}
                  >
                    <div
                      className="trim-handle trim-handle-left"
                      onPointerDown={(e) => handleHandlePointerDown(e, segment, "in")}
                      onPointerMove={handleHandlePointerMove}
                      onPointerUp={handleHandlePointerUp}
                    />
                    <span className="clip-label">
                      {kindIcon(segment.kind)}
                      {segment.kind === "text" ? (segment.text?.content || "Texto") : (asset?.name ?? segment.assetId)}
                    </span>
                    <div
                      className="trim-handle trim-handle-right"
                      onPointerDown={(e) => handleHandlePointerDown(e, segment, "out")}
                      onPointerMove={handleHandlePointerMove}
                      onPointerUp={handleHandlePointerUp}
                    />
                  </div>
                );
              })}
            </div>
          </div>
        ))}
        <div className="timeline-row timeline-add-track-row">
          <div className="track-header sticky-col add-track-cell">
            <button className="add-track-button" title="Nova camada" onClick={onAddTrack}>
              +
            </button>
          </div>
        </div>
        <div className="playhead" style={{ left: HEADER_WIDTH + playhead * PX_PER_SECOND }} />
        {snapGuide != null && <div className="snap-guide" style={{ left: HEADER_WIDTH + snapGuide * PX_PER_SECOND }} />}
      </div>
    </div>
  );
}
