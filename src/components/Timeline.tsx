import { type DragEvent as ReactDragEvent, type PointerEvent as ReactPointerEvent, useEffect, useRef, useState } from "react";
import {
  type Asset,
  type Marker,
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
  multiSelectedIds: string[];
  markers: Marker[];
  thumbnails: Record<string, string>;
  waveforms: Record<string, number[]>;
  onSeek: (time: number) => void;
  onSelectSegment: (id: string | null, trackId: string | null) => void;
  onToggleSegmentSelection: (id: string, additive: boolean) => void;
  onSelectTrack: (id: string) => void;
  onTrim: (id: string, patch: { inPoint?: number; outPoint?: number }) => void;
  onMoveSegment: (id: string, trackId: string, start: number) => void;
  onMoveSegments: (moves: { id: string; trackId: string; start: number }[]) => void;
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
  rippleEnabled: boolean;
  onToggleRipple: () => void;
  onAddTransition: (fromId: string, toId: string, duration: number) => void;
  onAddMarker: (time: number) => void;
  onRenameMarker: (id: string, label: string) => void;
  onMoveMarker: (id: string, time: number) => void;
  onDeleteMarker: (id: string) => void;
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
  | {
      type: "move";
      segmentId: string;
      startX: number;
      startStart: number;
      currentTrackId: string;
      group: { id: string; trackId: string; start: number }[];
    }
  | { type: "marker"; markerId: string; startX: number; startTime: number };

function formatTime(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = Math.floor(seconds % 60);
  return `${m}:${s.toString().padStart(2, "0")}`;
}

// Builds a filled waveform polygon (viewBox 0..100 wide, 0..40 tall) from a
// slice of peak samples, meant to be stretched to fill a clip block via
// preserveAspectRatio="none" — the slice already matches the segment's
// inPoint/outPoint range, so the browser's own horizontal scaling lines it up
// with the clip's pixel width (which already accounts for speed).
function waveformPath(peaks: number[]): string {
  if (peaks.length === 0) return "";
  const n = peaks.length;
  const top = peaks.map((p, i) => `${(i / (n - 1 || 1)) * 100},${20 - p * 18}`);
  const bottom = peaks.map((p, i) => `${(i / (n - 1 || 1)) * 100},${20 + p * 18}`).reverse();
  return `M${[...top, ...bottom].join(" L")} Z`;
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
  multiSelectedIds,
  markers,
  thumbnails,
  waveforms,
  onSeek,
  onSelectSegment,
  onToggleSegmentSelection,
  onSelectTrack,
  onTrim,
  onMoveSegment,
  onMoveSegments,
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
  rippleEnabled,
  onToggleRipple,
  onAddTransition,
  onAddMarker,
  onRenameMarker,
  onMoveMarker,
  onDeleteMarker,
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

  function handleMarkerPointerDown(e: ReactPointerEvent<HTMLDivElement>, marker: Marker) {
    e.stopPropagation();
    dragRef.current = { type: "marker", markerId: marker.id, startX: e.clientX, startTime: marker.time };
    e.currentTarget.setPointerCapture(e.pointerId);
  }

  function handleMarkerPointerMove(e: ReactPointerEvent<HTMLDivElement>) {
    const drag = dragRef.current;
    if (!drag || drag.type !== "marker") return;
    e.stopPropagation();
    const deltaSeconds = (e.clientX - drag.startX) / PX_PER_SECOND;
    onMoveMarker(drag.markerId, Math.max(0, drag.startTime + deltaSeconds));
  }

  function handleMarkerPointerUp(e: ReactPointerEvent<HTMLDivElement>) {
    e.stopPropagation();
    dragRef.current = null;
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
    const additive = e.ctrlKey || e.metaKey || e.shiftKey;
    if (additive) {
      onToggleSegmentSelection(segment.id, true);
    } else if (!multiSelectedIds.includes(segment.id)) {
      onSelectSegment(segment.id, track.id);
    }
    onSelectTrack(track.id);
    // If this segment is part of an existing multi-selection, drag the whole
    // group together (same-track only, no cross-track reassignment for bulk
    // moves); otherwise drag just this one segment.
    const groupIds = multiSelectedIds.includes(segment.id) && multiSelectedIds.length > 1 ? multiSelectedIds : [segment.id];
    const allSegments = tracks.flatMap((t) => t.segments.map((s) => ({ s, trackId: t.id })));
    const group = groupIds
      .map((id) => allSegments.find((x) => x.s.id === id))
      .filter((x): x is { s: Segment; trackId: string } => Boolean(x))
      .map((x) => ({ id: x.s.id, trackId: x.trackId, start: x.s.start }));
    dragRef.current = { type: "move", segmentId: segment.id, startX: e.clientX, startStart: segment.start, currentTrackId: track.id, group };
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

    if (drag.group.length > 1) {
      const appliedDelta = candidateStart - drag.startStart;
      onMoveSegments(drag.group.map((g) => ({ id: g.id, trackId: g.trackId, start: Math.max(0, g.start + appliedDelta) })));
      return;
    }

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
    // startIn/startOut are source-time; speed compresses/stretches that range
    // into less/more timeline time, so timeline-time deltas (from the drag)
    // need to be scaled by speed before they can adjust those source values.
    const draggedSegment = tracks.flatMap((t) => t.segments).find((s) => s.id === drag.segmentId);
    const speed = draggedSegment?.speed || 1;
    const deltaSeconds = (e.clientX - drag.startX) / PX_PER_SECOND;
    const originalEnd = drag.startSegmentStart + (drag.startOut - drag.startIn) / speed;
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
      onTrim(drag.segmentId, { inPoint: drag.startIn + (targetAbs - drag.startSegmentStart) * speed });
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
      onTrim(drag.segmentId, { outPoint: drag.startOut + (targetAbs - originalEnd) * speed });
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
        <button
          title={rippleEnabled ? "Desativar exclusão em cascata (ripple)" : "Ativar exclusão em cascata (ripple): ao excluir, os segmentos seguintes na mesma camada se deslocam para preencher o espaço"}
          className={rippleEnabled ? "toggle-on" : ""}
          onClick={onToggleRipple}
        >
          🌊
        </button>
        <span className="toolbar-sep" />
        <button title="Adicionar marcador no cursor" onClick={() => onAddMarker(playhead)}>
          🚩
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
            {markers.map((marker) => (
              <div
                key={marker.id}
                className="timeline-marker"
                style={{ left: marker.time * PX_PER_SECOND }}
                title={marker.label}
                onPointerDown={(e) => handleMarkerPointerDown(e, marker)}
                onPointerMove={handleMarkerPointerMove}
                onPointerUp={handleMarkerPointerUp}
                onClick={(e) => {
                  e.stopPropagation();
                  onSeek(marker.time);
                }}
                onDoubleClick={(e) => {
                  e.stopPropagation();
                  const next = window.prompt("Nome do marcador", marker.label);
                  if (next != null) onRenameMarker(marker.id, next.trim() || marker.label);
                }}
              >
                <span className="timeline-marker-flag">🚩</span>
                <button
                  className="timeline-marker-delete"
                  title="Remover marcador"
                  onClick={(e) => {
                    e.stopPropagation();
                    onDeleteMarker(marker.id);
                  }}
                >
                  ×
                </button>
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
              {(() => {
                const sorted = [...track.segments].sort((a, b) => a.start - b.start);
                return track.segments.map((segment) => {
                  const asset = assets.find((a) => a.id === segment.assetId);
                  const left = segment.start * PX_PER_SECOND;
                  const width = Math.max(segmentDuration(segment) * PX_PER_SECOND, 4);
                  const selected = segment.id === selectedSegmentId;
                  const multiSelected = multiSelectedIds.includes(segment.id);
                  const sortedIndex = sorted.findIndex((s) => s.id === segment.id);
                  const next = sorted[sortedIndex + 1];
                  const isAdjacentToNext = next && Math.abs(segmentEnd(segment) - next.start) < 0.05;
                  return (
                    // The transition button sits just outside the clip's right edge, so it
                    // lives in this unclipped wrapper rather than inside .clip-block (which
                    // has overflow:hidden and would clip/un-clickable half of it).
                    <div key={segment.id} className="clip-slot" style={{ left, width }}>
                      <div
                        className={`clip-block clip-${segment.kind}${selected ? " selected" : ""}${multiSelected ? " multi-selected" : ""}`}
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
                        {asset && thumbnails[asset.id] && (
                          <img className="clip-thumb" src={thumbnails[asset.id]} alt="" draggable={false} />
                        )}
                        {asset && waveforms[asset.id] && asset.duration > 0 && (() => {
                          const peaks = waveforms[asset.id];
                          const n = peaks.length;
                          const fromIdx = Math.max(0, Math.floor((segment.inPoint / asset.duration) * n));
                          const toIdx = Math.min(n, Math.ceil((segment.outPoint / asset.duration) * n));
                          const slice = peaks.slice(fromIdx, Math.max(fromIdx + 2, toIdx));
                          return (
                            <svg className="clip-waveform" viewBox="0 0 100 40" preserveAspectRatio="none">
                              <path d={waveformPath(slice)} fill="rgba(255,255,255,0.35)" />
                            </svg>
                          );
                        })()}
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
                      {isAdjacentToNext && (
                        <button
                          className="transition-add-button"
                          title="Adicionar transição (fade) entre os clipes"
                          onPointerDown={(e) => e.stopPropagation()}
                          onClick={(e) => {
                            e.stopPropagation();
                            const input = window.prompt("Duração da transição (segundos)", "0.5");
                            if (input == null) return;
                            const dur = Number(input);
                            if (Number.isFinite(dur) && dur > 0) onAddTransition(segment.id, next.id, dur);
                          }}
                        >
                          ⇄
                        </button>
                      )}
                    </div>
                  );
                });
              })()}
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
        {markers.map((marker) => (
          <div key={marker.id} className="marker-guide" style={{ left: HEADER_WIDTH + marker.time * PX_PER_SECOND }} />
        ))}
      </div>
    </div>
  );
}
