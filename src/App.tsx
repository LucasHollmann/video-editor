import { useCallback, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { open, save } from "@tauri-apps/plugin-dialog";
import { Preview } from "./components/Preview";
import { Timeline } from "./components/Timeline";
import { Toolbar } from "./components/Toolbar";
import { SegmentInspector } from "./components/SegmentInspector";
import { AssetsPanel } from "./components/AssetsPanel";
import { SegmentsPanel } from "./components/SegmentsPanel";
import { ProjectSetup } from "./components/ProjectSetup";
import { ResizeHandle } from "./components/ResizeHandle";
import { Toasts, type ToastItem, type ToastKind } from "./components/Toasts";
import { useEditorState } from "./useEditorState";
import { useKeyframePresets } from "./useKeyframePresets";
import { useThumbnails } from "./useThumbnails";
import { useWaveforms } from "./useWaveforms";
import {
  DEFAULT_IMAGE_DURATION,
  IMAGE_MAX_DURATION,
  type Asset,
  type AssetKind,
  type Marker,
  type ProjectSettings,
  type Segment,
  type TextStyle,
  type Track,
  type Transform,
  defaultSizingForAsset,
  defaultTextStyle,
  defaultTextTransform,
  findSegmentAtTime,
  findSegmentTrack,
  fullFrameTransform,
  mergeKeyframePreset,
  resolveTextContent,
  resolveTransform,
  resolveVolume,
  segmentDuration,
  totalDuration,
  trackAudible,
} from "./types";
import "./App.css";

interface MediaInfo {
  duration: number;
  width: number;
  height: number;
}

interface ExportProgressPayload {
  percent: number;
  outTimeSeconds: number;
  totalSeconds: number;
}

interface ProjectFile {
  version: 1;
  project: ProjectSettings;
  assets: Asset[];
  tracks: Track[];
  markers?: Marker[];
}

const VIDEO_EXTENSIONS = ["mp4", "mov", "mkv", "avi", "webm", "m4v"];
const IMAGE_EXTENSIONS = ["png", "jpg", "jpeg", "webp", "gif", "bmp"];
const AUDIO_EXTENSIONS = ["mp3", "wav", "aac", "m4a", "ogg", "flac"];
const PROJECT_EXTENSIONS = ["vedproj", "json"];
const FRAME_STEP = 1 / 30;

function kindForExtension(path: string): AssetKind | null {
  const ext = path.split(".").pop()?.toLowerCase() ?? "";
  if (VIDEO_EXTENSIONS.includes(ext)) return "video";
  if (IMAGE_EXTENSIONS.includes(ext)) return "image";
  if (AUDIO_EXTENSIONS.includes(ext)) return "audio";
  return null;
}

function normalizeSegment(raw: unknown): Segment {
  const s = (raw ?? {}) as Partial<Segment>;
  return {
    ...(s as Segment),
    speed: typeof s.speed === "number" && s.speed > 0 ? s.speed : 1,
  };
}

function normalizeTrack(raw: unknown): Track {
  const t = (raw ?? {}) as Partial<Track> & { segments?: unknown };
  return {
    id: typeof t.id === "string" ? t.id : crypto.randomUUID(),
    name: typeof t.name === "string" ? t.name : "Camada",
    segments: Array.isArray(t.segments) ? t.segments.map(normalizeSegment) : [],
    muted: Boolean(t.muted),
    solo: Boolean(t.solo),
  };
}

function normalizeMarker(raw: unknown): Marker {
  const m = (raw ?? {}) as Partial<Marker>;
  return {
    id: typeof m.id === "string" ? m.id : crypto.randomUUID(),
    time: typeof m.time === "number" ? Math.max(0, m.time) : 0,
    label: typeof m.label === "string" ? m.label : "Marcador",
  };
}

export default function App() {
  const { state, dispatch, undo, redo, canUndo, canRedo } = useEditorState();
  const { presets: keyframePresets, savePreset: saveKeyframePreset, deletePreset: deleteKeyframePreset } = useKeyframePresets();
  const thumbnails = useThumbnails(state.assets);
  const waveforms = useWaveforms(state.assets);
  const [isPlaying, setIsPlaying] = useState(false);
  const [isExporting, setIsExporting] = useState(false);
  const [exportProgress, setExportProgress] = useState<number | null>(null);
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const [projectPath, setProjectPath] = useState<string | null>(null);
  const [assetsPanelWidth, setAssetsPanelWidth] = useState(220);
  const [sidebarWidth, setSidebarWidth] = useState(280);
  const [timelineHeight, setTimelineHeight] = useState(260);
  const [rippleEnabled, setRippleEnabled] = useState(false);
  const [autosavePath, setAutosavePath] = useState<string | null>(null);
  const [autosaveReady, setAutosaveReady] = useState(false);

  const pushToast = useCallback((message: string, kind: ToastKind = "info") => {
    const id = crypto.randomUUID();
    setToasts((list) => [...list, { id, message, kind }]);
    window.setTimeout(() => {
      setToasts((list) => list.filter((t) => t.id !== id));
    }, kind === "error" ? 6000 : 3200);
  }, []);

  function dismissToast(id: string) {
    setToasts((list) => list.filter((t) => t.id !== id));
  }

  const duration = totalDuration(state.tracks);
  const selectedTrack = state.tracks.find((t) => t.id === state.selectedTrackId) ?? state.tracks[0] ?? null;
  const selectedSegment = state.tracks.flatMap((t) => t.segments).find((s) => s.id === state.selectedSegmentId) ?? null;
  const selectedAsset = selectedSegment ? (state.assets.find((a) => a.id === selectedSegment.assetId) ?? null) : null;
  const selectedSegmentLocalTime = selectedSegment
    ? Math.min(Math.max(state.playhead - selectedSegment.start, 0), segmentDuration(selectedSegment))
    : null;
  const activeKeyframe =
    selectedSegment && state.selectedKeyframeId
      ? (selectedSegment.keyframes.find((k) => k.id === state.selectedKeyframeId) ?? null)
      : null;
  // What the "segment options" sections should display/edit right now: the
  // selected keyframe's own values, or — with no keyframe selected — whatever
  // the segment's animation actually resolves to at the current playhead
  // (interpolated between keyframes, or the static transform with none at all).
  const effectiveTransform: Transform | null = !selectedSegment
    ? null
    : activeKeyframe
      ? {
          x: activeKeyframe.x,
          y: activeKeyframe.y,
          width: activeKeyframe.width,
          height: activeKeyframe.height,
          opacity: activeKeyframe.opacity,
          rotation: activeKeyframe.rotation,
        }
      : resolveTransform(selectedSegment, selectedSegmentLocalTime ?? 0);
  const effectiveVolume: number | null = !selectedSegment
    ? null
    : activeKeyframe
      ? activeKeyframe.volume
      : resolveVolume(selectedSegment, selectedSegmentLocalTime ?? 0);
  const effectiveText: string | null =
    !selectedSegment || selectedSegment.kind !== "text"
      ? null
      : activeKeyframe && activeKeyframe.text != null
        ? activeKeyframe.text
        : resolveTextContent(selectedSegment, selectedSegmentLocalTime ?? 0);
  const usedAssetIds = new Set(state.tracks.flatMap((t) => t.segments.map((s) => s.assetId)));

  // Keep the playhead inside the timeline whenever segments are trimmed/removed.
  useEffect(() => {
    if (state.playhead > duration) {
      dispatch({ type: "SET_PLAYHEAD", time: duration });
    }
  }, [state.tracks, state.playhead, duration, dispatch]);

  // On startup, look for a crash-recovery autosave and offer to restore it
  // before any project is open (so we never clobber an in-progress session).
  useEffect(() => {
    (async () => {
      try {
        const path = await invoke<string>("get_autosave_path");
        setAutosavePath(path);
        const contents = await invoke<string>("read_text_file", { path });
        const parsed = JSON.parse(contents) as Partial<ProjectFile>;
        if (parsed.project && Array.isArray(parsed.tracks)) {
          if (window.confirm("Foi encontrada uma recuperação automática de uma sessão anterior não salva. Deseja restaurá-la?")) {
            const tracks = parsed.tracks.map(normalizeTrack);
            const markers = Array.isArray(parsed.markers) ? parsed.markers.map(normalizeMarker) : [];
            dispatch({
              type: "LOAD_PROJECT",
              project: parsed.project,
              assets: Array.isArray(parsed.assets) ? parsed.assets : [],
              tracks,
              markers,
            });
            pushToast("Projeto recuperado automaticamente.", "success");
          } else {
            await invoke("delete_file_if_exists", { path });
          }
        }
      } catch {
        // No autosave file yet, or it couldn't be resolved/parsed — nothing to recover.
      } finally {
        setAutosaveReady(true);
      }
      // eslint-disable-next-line react-hooks/exhaustive-deps
    })();
  }, []);

  // Debounced crash-recovery autosave: only once a project is open and the
  // startup recovery check above has finished (so we never overwrite the
  // recovery file before the user has chosen to restore or discard it).
  useEffect(() => {
    if (!autosaveReady || !autosavePath || !state.project) return;
    const payload: ProjectFile = {
      version: 1,
      project: state.project,
      assets: state.assets,
      tracks: state.tracks,
      markers: state.markers,
    };
    const timer = window.setTimeout(() => {
      invoke("write_text_file", { path: autosavePath, contents: JSON.stringify(payload) }).catch(() => {});
    }, 5000);
    return () => window.clearTimeout(timer);
  }, [state, autosaveReady, autosavePath]);

  const handlePlayheadChange = useCallback(
    (time: number, fromPlayback?: boolean) => dispatch({ type: "SET_PLAYHEAD", time, fromPlayback }),
    [dispatch],
  );
  const handlePlayingChange = useCallback((playing: boolean) => setIsPlaying(playing), []);

  function handleCreateProject(width: number, height: number) {
    dispatch({ type: "CREATE_PROJECT", width, height });
    setProjectPath(null);
  }

  async function handleImportAssets() {
    const selected = await open({
      multiple: true,
      filters: [
        { name: "Mídia", extensions: [...VIDEO_EXTENSIONS, ...IMAGE_EXTENSIONS, ...AUDIO_EXTENSIONS] },
      ],
    });
    if (!selected) return;
    const paths = Array.isArray(selected) ? selected : [selected];
    // Each probe spawns its own ffprobe process; probing them in parallel
    // instead of one-at-a-time makes importing many files at once much
    // faster, since it's all I/O/process-spawn wait, not CPU work on our side.
    const outcomes = await Promise.all(
      paths.map(async (path): Promise<{ asset: Asset } | { error: string } | null> => {
        const kind = kindForExtension(path);
        if (!kind) return null;
        const name = path.split(/[\\/]/).pop() ?? path;
        try {
          if (kind === "image") {
            let width: number | undefined;
            let height: number | undefined;
            try {
              const info = await invoke<MediaInfo>("probe_media", { path });
              width = info.width || undefined;
              height = info.height || undefined;
            } catch {
              // Dimensions unknown; the segment falls back to stretch-to-box sizing.
            }
            return { asset: { id: crypto.randomUUID(), kind, sourcePath: path, name, duration: IMAGE_MAX_DURATION, width, height } };
          }
          const info = await invoke<MediaInfo>("probe_media", { path });
          return {
            asset: {
              id: crypto.randomUUID(),
              kind,
              sourcePath: path,
              name,
              duration: info.duration,
              width: info.width || undefined,
              height: info.height || undefined,
            },
          };
        } catch (err) {
          return { error: String(err) };
        }
      }),
    );
    let imported = 0;
    // Dispatched in selection order (the order Promise.all preserves), even
    // though the probes themselves settled in whatever order they finished.
    for (const outcome of outcomes) {
      if (!outcome) continue;
      if ("asset" in outcome) {
        dispatch({ type: "ADD_ASSET", asset: outcome.asset });
        imported += 1;
      } else {
        pushToast(outcome.error, "error");
      }
    }
    if (imported > 0) pushToast(`${imported} arquivo(s) importado(s).`, "success");
  }

  function handleDeleteAsset(id: string) {
    const asset = state.assets.find((a) => a.id === id);
    if (!asset) return;
    const usedCount = state.tracks.reduce((n, t) => n + t.segments.filter((s) => s.assetId === id).length, 0);
    if (usedCount > 0) {
      const ok = window.confirm(`Remover "${asset.name}"? Isso também removerá ${usedCount} segmento(s) que o usam.`);
      if (!ok) return;
    }
    dispatch({ type: "DELETE_ASSET", id });
    pushToast(`Asset "${asset.name}" removido${usedCount > 0 ? ` (${usedCount} segmento(s) junto)` : ""}.`, "info");
  }

  function handleDropAsset(assetId: string, trackId: string, start: number) {
    const asset = state.assets.find((a) => a.id === assetId);
    if (!asset || !state.project) return;
    const trackIndex = state.tracks.findIndex((t) => t.id === trackId);
    const depthFromBack = state.tracks.length - 1 - trackIndex;
    const outPoint = asset.kind === "image" ? DEFAULT_IMAGE_DURATION : asset.duration;
    const { transform, sizeMode } =
      asset.kind === "audio"
        ? {
            transform: fullFrameTransform(state.project.width, state.project.height),
            sizeMode: { lockAspectRatio: false, scaleAxes: { width: true, height: false } },
          }
        : defaultSizingForAsset(
            depthFromBack,
            state.project.width,
            state.project.height,
            asset.width && asset.height ? { width: asset.width, height: asset.height } : undefined,
          );
    const segment: Segment = {
      id: crypto.randomUUID(),
      assetId: asset.id,
      kind: asset.kind,
      start,
      inPoint: 0,
      outPoint,
      transform,
      sizeMode,
      keyframes: [],
      volume: 1,
      speed: 1,
    };
    dispatch({ type: "ADD_SEGMENT", trackId, segment });
  }

  function handleAddTextSegment() {
    if (!state.project) return;
    const trackId = selectedTrack?.id ?? state.tracks[0]?.id;
    if (!trackId) return;
    const segment: Segment = {
      id: crypto.randomUUID(),
      assetId: crypto.randomUUID(),
      kind: "text",
      start: state.playhead,
      inPoint: 0,
      outPoint: DEFAULT_IMAGE_DURATION,
      transform: defaultTextTransform(state.project.width, state.project.height),
      sizeMode: { lockAspectRatio: false, scaleAxes: { width: true, height: false } },
      keyframes: [],
      volume: 1,
      speed: 1,
      text: defaultTextStyle(),
    };
    dispatch({ type: "ADD_SEGMENT", trackId, segment });
  }

  function handleChangeText(id: string, patch: Partial<TextStyle>) {
    dispatch({ type: "SET_TEXT_STYLE", id, patch });
  }

  // Editing the content itself (unlike color/font/align/background, which
  // always stay constant) is keyframe-aware, mirroring handleChangeVolume: a
  // selected keyframe gets the new text, an already-animated segment gets a
  // new keyframe at the current time, and otherwise it just edits the base text.
  function handleChangeTextContent(id: string, content: string) {
    if (!selectedSegment || selectedSegment.id !== id) return;
    if (state.selectedKeyframeId) {
      dispatch({ type: "UPDATE_KEYFRAME", id, keyframeId: state.selectedKeyframeId, patch: { text: content } });
      return;
    }
    if (selectedSegment.keyframes.length > 0) {
      const localTime = selectedSegmentLocalTime ?? 0;
      const data = {
        ...resolveTransform(selectedSegment, localTime),
        volume: resolveVolume(selectedSegment, localTime),
        text: content,
      };
      dispatch({ type: "ADD_KEYFRAME", id, time: localTime, data });
      return;
    }
    dispatch({ type: "SET_TEXT_STYLE", id, patch: { content } });
  }

  function handleMoveSegment(id: string, trackId: string, start: number) {
    dispatch({ type: "MOVE_SEGMENT", id, trackId, start });
  }

  function handleAddTrack() {
    dispatch({ type: "ADD_TRACK" });
  }

  function handleMoveTrackUp(id: string) {
    dispatch({ type: "MOVE_TRACK_UP", id });
  }

  function handleMoveTrackDown(id: string) {
    dispatch({ type: "MOVE_TRACK_DOWN", id });
  }

  function handleDeleteTrack(id: string) {
    dispatch({ type: "DELETE_TRACK", id });
  }

  function handleSelectTrack(id: string) {
    dispatch({ type: "SELECT_TRACK", id });
  }

  function handleRenameTrack(id: string, name: string) {
    dispatch({ type: "RENAME_TRACK", id, name });
  }

  function handleToggleTrackMute(id: string) {
    dispatch({ type: "TOGGLE_TRACK_MUTE", id });
  }

  function handleToggleTrackSolo(id: string) {
    dispatch({ type: "TOGGLE_TRACK_SOLO", id });
  }

  function handlePlayPause() {
    if (state.tracks.every((t) => t.segments.length === 0)) return;
    setIsPlaying((playing) => !playing);
  }

  function handleSplit() {
    if (!selectedTrack) return;
    const segment = findSegmentAtTime(selectedTrack.segments, state.playhead);
    if (!segment) return;
    dispatch({ type: "SPLIT_SEGMENT", id: segment.id, atLocalTime: state.playhead - segment.start });
  }

  function handleDelete() {
    if (state.multiSelectedIds.length > 1) {
      dispatch({ type: "DELETE_SEGMENTS", ids: state.multiSelectedIds, ripple: rippleEnabled });
      return;
    }
    if (!state.selectedSegmentId) return;
    dispatch({ type: "DELETE_SEGMENT", id: state.selectedSegmentId, ripple: rippleEnabled });
  }

  function handleDuplicate() {
    if (state.multiSelectedIds.length > 1) {
      dispatch({ type: "DUPLICATE_SEGMENTS", ids: state.multiSelectedIds });
      return;
    }
    if (!state.selectedSegmentId) return;
    dispatch({ type: "DUPLICATE_SEGMENT", id: state.selectedSegmentId });
  }

  function handleToggleSegmentSelection(id: string, additive: boolean) {
    dispatch({ type: "TOGGLE_SEGMENT_SELECTION", id, additive });
  }

  function handleMoveSegments(moves: { id: string; trackId: string; start: number }[]) {
    dispatch({ type: "MOVE_SEGMENTS", moves });
  }

  function handleAddTransition(fromId: string, toId: string, duration: number) {
    dispatch({ type: "ADD_TRANSITION", fromId, toId, duration });
  }

  function handleAddMarker(time: number) {
    dispatch({ type: "ADD_MARKER", time, label: `Marcador ${state.markers.length + 1}` });
  }

  function handleRenameMarker(id: string, label: string) {
    dispatch({ type: "RENAME_MARKER", id, label });
  }

  function handleMoveMarker(id: string, time: number) {
    dispatch({ type: "MOVE_MARKER", id, time });
  }

  function handleDeleteMarker(id: string) {
    dispatch({ type: "DELETE_MARKER", id });
  }

  function handleSeek(time: number) {
    setIsPlaying(false);
    dispatch({ type: "SET_PLAYHEAD", time });
  }

  function handleSelectSegment(id: string | null, trackId: string | null) {
    dispatch({ type: "SELECT_SEGMENT", id });
    if (trackId) dispatch({ type: "SELECT_TRACK", id: trackId });
  }

  function handleTrim(id: string, patch: { inPoint?: number; outPoint?: number }) {
    dispatch({ type: "TRIM_SEGMENT", id, ...patch });
  }

  function handleChangeTransform(id: string, patch: Partial<Transform>) {
    if (!selectedSegment || selectedSegment.id !== id) return;

    // Keep width/height linked while the aspect ratio is locked, regardless of
    // whether this edit lands on the base transform or on a keyframe.
    const asset = state.assets.find((a) => a.id === selectedSegment.assetId);
    const natural = asset?.width && asset?.height ? { width: asset.width, height: asset.height } : null;
    let finalPatch = patch;
    if (selectedSegment.sizeMode.lockAspectRatio && natural) {
      if (patch.width != null && patch.height == null) {
        finalPatch = { ...patch, height: Math.round(patch.width * (natural.height / natural.width)) };
      } else if (patch.height != null && patch.width == null) {
        finalPatch = { ...patch, width: Math.round(patch.height * (natural.width / natural.height)) };
      }
    }

    if (state.selectedKeyframeId) {
      dispatch({ type: "UPDATE_KEYFRAME", id, keyframeId: state.selectedKeyframeId, patch: finalPatch });
      return;
    }
    if (selectedSegment.keyframes.length > 0) {
      // No keyframe selected, but the segment is already animated: editing a
      // value now should create a new keyframe at the current time instead of
      // touching the (otherwise ignored) base transform.
      const localTime = selectedSegmentLocalTime ?? 0;
      const data = {
        ...resolveTransform(selectedSegment, localTime),
        volume: resolveVolume(selectedSegment, localTime),
        ...finalPatch,
      };
      dispatch({ type: "ADD_KEYFRAME", id, time: localTime, data });
      return;
    }
    dispatch({ type: "SET_TRANSFORM", id, patch: finalPatch });
  }

  function handleChangeVolume(id: string, volume: number) {
    if (!selectedSegment || selectedSegment.id !== id) return;

    if (state.selectedKeyframeId) {
      dispatch({ type: "UPDATE_KEYFRAME", id, keyframeId: state.selectedKeyframeId, patch: { volume } });
      return;
    }
    if (selectedSegment.keyframes.length > 0) {
      const localTime = selectedSegmentLocalTime ?? 0;
      const data = { ...resolveTransform(selectedSegment, localTime), volume };
      dispatch({ type: "ADD_KEYFRAME", id, time: localTime, data });
      return;
    }
    dispatch({ type: "SET_VOLUME", id, volume });
  }

  function handleChangeSpeed(id: string, speed: number) {
    dispatch({ type: "SET_SPEED", id, speed });
    // Speed changes the mapping from timeline-local time to the media's own
    // currentTime; the preview only re-seeks on a segment change or a
    // seekVersion bump, so force one here (without touching play state, unlike
    // handleSeek) or the displayed frame would be stale until the next scrub.
    dispatch({ type: "SET_PLAYHEAD", time: state.playhead });
  }

  function handleSetAspectLock(id: string, locked: boolean) {
    dispatch({ type: "SET_ASPECT_LOCK", id, locked });
  }

  function handleSetScaleAxis(id: string, axis: "width" | "height", checked: boolean) {
    dispatch({ type: "SET_SCALE_AXIS", id, axis, checked });
  }

  function handleApplyScaleToCanvas(id: string) {
    if (!state.project || !selectedSegment || selectedSegment.id !== id || !effectiveTransform) return;
    const asset = state.assets.find((a) => a.id === selectedSegment.assetId);
    const natural = asset?.width && asset?.height ? { width: asset.width, height: asset.height } : null;
    const { width: fitWidth, height: fitHeight } = selectedSegment.sizeMode.scaleAxes;

    let width = effectiveTransform.width;
    let height = effectiveTransform.height;
    if (fitWidth && fitHeight) {
      // Both axes pinned: stretch to fill the canvas, distorting if needed.
      width = state.project.width;
      height = state.project.height;
    } else if (fitWidth) {
      width = state.project.width;
      if (natural) height = Math.round(width * (natural.height / natural.width));
    } else if (fitHeight) {
      height = state.project.height;
      if (natural) width = Math.round(height * (natural.width / natural.height));
    }
    handleChangeTransform(id, { width, height });
  }

  function handleChangeDuration(id: string, outPoint: number) {
    dispatch({ type: "TRIM_SEGMENT", id, outPoint });
  }

  function handleChangeStart(id: string, start: number) {
    const track = findSegmentTrack(state.tracks, id);
    if (!track) return;
    dispatch({ type: "MOVE_SEGMENT", id, trackId: track.id, start });
  }

  function handleSplitAudio(id: string) {
    dispatch({ type: "SPLIT_AUDIO", id });
  }

  function handleAddKeyframe() {
    if (!selectedSegment || selectedSegmentLocalTime == null) return;
    const data = {
      ...resolveTransform(selectedSegment, selectedSegmentLocalTime),
      volume: resolveVolume(selectedSegment, selectedSegmentLocalTime),
      ...(selectedSegment.kind === "text" ? { text: resolveTextContent(selectedSegment, selectedSegmentLocalTime) } : {}),
    };
    dispatch({ type: "ADD_KEYFRAME", id: selectedSegment.id, time: selectedSegmentLocalTime, data });
  }

  function handleSelectKeyframe(keyframeId: string | null) {
    dispatch({ type: "SELECT_KEYFRAME", id: keyframeId });
  }

  function handleChangeKeyframeTime(keyframeId: string, time: number) {
    if (!selectedSegment) return;
    dispatch({ type: "UPDATE_KEYFRAME", id: selectedSegment.id, keyframeId, patch: { time } });
  }

  function handleDeleteKeyframe(keyframeId: string) {
    if (!selectedSegment) return;
    dispatch({ type: "DELETE_KEYFRAME", id: selectedSegment.id, keyframeId });
  }

  function handleSaveKeyframePreset() {
    if (!selectedSegment || selectedSegment.keyframes.length === 0) {
      pushToast("Adicione ao menos um keyframe antes de salvar um preset.", "error");
      return;
    }
    const name = window.prompt("Nome do preset de keyframes:", "")?.trim();
    if (!name) return;
    const preset = saveKeyframePreset(name, selectedSegment);
    if (preset) pushToast(`Preset "${preset.name}" salvo.`, "success");
  }

  function getKeyframePresetConflicts(presetId: string) {
    const preset = keyframePresets.find((p) => p.id === presetId);
    if (!selectedSegment || !preset) return [];
    return mergeKeyframePreset(selectedSegment, preset).conflicts;
  }

  function handleApplyKeyframePreset(presetId: string) {
    if (!selectedSegment) return;
    const preset = keyframePresets.find((p) => p.id === presetId);
    if (!preset) return;
    const { keyframes, conflicts } = mergeKeyframePreset(selectedSegment, preset);
    dispatch({ type: "SET_KEYFRAMES", id: selectedSegment.id, keyframes });
    pushToast(
      conflicts.length > 0
        ? `Preset "${preset.name}" aplicado (${conflicts.length} keyframe(s) substituído(s)).`
        : `Preset "${preset.name}" aplicado.`,
      "success",
    );
  }

  function handleDeleteKeyframePreset(presetId: string) {
    deleteKeyframePreset(presetId);
  }

  function handleCloseInspector() {
    dispatch({ type: "SELECT_SEGMENT", id: null });
  }

  function handleNewProject() {
    const hasContent = state.tracks.some((t) => t.segments.length > 0) || state.assets.length > 0;
    if (hasContent && !window.confirm("Começar um novo projeto? As alterações não salvas serão perdidas.")) return;
    dispatch({ type: "RESET_PROJECT" });
    setProjectPath(null);
    setIsPlaying(false);
    if (autosavePath) invoke("delete_file_if_exists", { path: autosavePath }).catch(() => {});
  }

  async function handleSaveProject(forcePrompt = false) {
    if (!state.project) return;
    let target = projectPath;
    if (!target || forcePrompt) {
      const picked = await save({
        defaultPath: "projeto.vedproj",
        filters: [{ name: "Projeto de vídeo", extensions: PROJECT_EXTENSIONS }],
      });
      if (!picked) return;
      target = picked;
    }
    const payload: ProjectFile = {
      version: 1,
      project: state.project,
      assets: state.assets,
      tracks: state.tracks,
      markers: state.markers,
    };
    try {
      await invoke("write_text_file", { path: target, contents: JSON.stringify(payload, null, 2) });
      setProjectPath(target);
      pushToast("Projeto salvo.", "success");
      if (autosavePath) invoke("delete_file_if_exists", { path: autosavePath }).catch(() => {});
    } catch (err) {
      pushToast(String(err), "error");
    }
  }

  async function handleOpenProject() {
    const picked = await open({
      multiple: false,
      filters: [{ name: "Projeto de vídeo", extensions: PROJECT_EXTENSIONS }],
    });
    if (!picked) return;
    const path = Array.isArray(picked) ? picked[0] : picked;
    try {
      const contents = await invoke<string>("read_text_file", { path });
      const parsed = JSON.parse(contents) as Partial<ProjectFile>;
      if (!parsed.project || !Array.isArray(parsed.tracks)) {
        throw new Error("Arquivo de projeto inválido.");
      }
      const tracks = parsed.tracks.map(normalizeTrack);
      const markers = Array.isArray(parsed.markers) ? parsed.markers.map(normalizeMarker) : [];
      dispatch({
        type: "LOAD_PROJECT",
        project: parsed.project,
        assets: Array.isArray(parsed.assets) ? parsed.assets : [],
        tracks,
        markers,
      });
      setProjectPath(path);
      setIsPlaying(false);
      pushToast("Projeto carregado.", "success");
    } catch (err) {
      pushToast(String(err), "error");
    }
  }

  async function handleExport() {
    if (!state.project || state.tracks.every((t) => t.segments.length === 0)) return;
    const target = await save({
      defaultPath: "output.mp4",
      filters: [{ name: "MP4", extensions: ["mp4"] }],
    });
    if (!target) return;
    setIsExporting(true);
    setExportProgress(0);
    const unlisten = await listen<ExportProgressPayload>("export-progress", (event) => {
      setExportProgress(event.payload.percent);
    });
    try {
      await invoke("export_timeline", {
        tracks: state.tracks.map((track) => {
          const audible = trackAudible(state.tracks, track);
          return {
            clips: track.segments.map((s) => {
              const asset = state.assets.find((a) => a.id === s.assetId);
              return {
                kind: s.kind,
                sourcePath: asset?.sourcePath ?? "",
                start: s.start,
                inPoint: s.inPoint,
                outPoint: s.outPoint,
                transform: s.transform,
                volume: audible ? s.volume : 0,
                speed: s.speed || 1,
                keyframes: s.keyframes.map((k) => ({
                  time: k.time,
                  x: k.x,
                  y: k.y,
                  width: k.width,
                  height: k.height,
                  opacity: k.opacity,
                  rotation: k.rotation,
                  volume: audible ? k.volume : 0,
                  text: k.text,
                })),
                text:
                  s.kind === "text" && s.text
                    ? {
                        content: s.text.content,
                        color: s.text.color,
                        fontSize: s.text.fontSize,
                        align: s.text.align,
                        backgroundColor: s.text.backgroundColor,
                      }
                    : null,
              };
            }),
          };
        }),
        outputPath: target,
        canvasWidth: state.project.width,
        canvasHeight: state.project.height,
      });
      pushToast("Exportação concluída.", "success");
    } catch (err) {
      pushToast(String(err), "error");
    } finally {
      unlisten();
      setIsExporting(false);
      setExportProgress(null);
    }
  }

  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      // A modal (e.g. the keyframe preset picker) owns input while it's open —
      // global shortcuts like Ctrl+S or Delete shouldn't fire behind it.
      if (document.querySelector(".modal-overlay")) return;
      const mod = e.ctrlKey || e.metaKey;

      if (mod && (e.key === "z" || e.key === "Z")) {
        e.preventDefault();
        if (e.shiftKey) redo();
        else undo();
        return;
      }
      if (mod && (e.key === "y" || e.key === "Y")) {
        e.preventDefault();
        redo();
        return;
      }
      if (mod && (e.key === "d" || e.key === "D")) {
        e.preventDefault();
        handleDuplicate();
        return;
      }
      if (mod && (e.key === "s" || e.key === "S")) {
        e.preventDefault();
        handleSaveProject(e.shiftKey);
        return;
      }
      if (mod && (e.key === "o" || e.key === "O")) {
        e.preventDefault();
        handleOpenProject();
        return;
      }
      if (e.code === "Space") {
        e.preventDefault();
        handlePlayPause();
        return;
      }
      if (e.key === "s" || e.key === "S") {
        handleSplit();
        return;
      }
      if (e.key === "Delete" || e.key === "Backspace") {
        handleDelete();
        return;
      }
      if (e.key === "ArrowLeft") {
        e.preventDefault();
        handleSeek(Math.max(0, state.playhead - (e.shiftKey ? 1 : FRAME_STEP)));
        return;
      }
      if (e.key === "ArrowRight") {
        e.preventDefault();
        handleSeek(Math.min(duration, state.playhead + (e.shiftKey ? 1 : FRAME_STEP)));
        return;
      }
      if (e.key === "Home") {
        e.preventDefault();
        handleSeek(0);
        return;
      }
      if (e.key === "End") {
        e.preventDefault();
        handleSeek(duration);
      }
    }
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  });

  if (!state.project) {
    return <ProjectSetup onCreate={handleCreateProject} onOpenProject={handleOpenProject} />;
  }

  return (
    <div className="app">
      <Toolbar
        isExporting={isExporting}
        exportProgress={exportProgress}
        canExport={state.tracks.some((t) => t.segments.length > 0)}
        currentTime={state.playhead}
        totalDuration={duration}
        projectWidth={state.project.width}
        projectHeight={state.project.height}
        canUndo={canUndo}
        canRedo={canRedo}
        onUndo={undo}
        onRedo={redo}
        onNewProject={handleNewProject}
        onSaveProject={() => handleSaveProject(false)}
        onOpenProject={handleOpenProject}
        onExport={handleExport}
      />
      <div className="app-main">
        <div className="assets-panel-container" style={{ width: assetsPanelWidth }}>
          <AssetsPanel
            assets={state.assets}
            usedAssetIds={usedAssetIds}
            thumbnails={thumbnails}
            onImport={handleImportAssets}
            onDelete={handleDeleteAsset}
            onAddText={handleAddTextSegment}
          />
          <ResizeHandle
            axis="horizontal"
            edge="right"
            onDrag={(delta) => setAssetsPanelWidth((w) => Math.min(560, Math.max(160, w + delta)))}
          />
        </div>
        <Preview
          tracks={state.tracks}
          assets={state.assets}
          projectWidth={state.project.width}
          projectHeight={state.project.height}
          playhead={state.playhead}
          seekVersion={state.seekVersion}
          isPlaying={isPlaying}
          onPlayheadChange={handlePlayheadChange}
          onPlayingChange={handlePlayingChange}
        />
        <div className="right-sidebar" style={{ width: sidebarWidth }}>
          <ResizeHandle
            axis="horizontal"
            edge="left"
            onDrag={(delta) => setSidebarWidth((w) => Math.min(640, Math.max(200, w - delta)))}
          />
          {selectedSegment ? (
            <SegmentInspector
              segment={selectedSegment}
              asset={selectedAsset}
              effectiveTransform={effectiveTransform}
              effectiveVolume={effectiveVolume}
              effectiveText={effectiveText}
              projectWidth={state.project.width}
              projectHeight={state.project.height}
              currentLocalTime={selectedSegmentLocalTime}
              selectedKeyframeId={state.selectedKeyframeId}
              onSeek={handleSeek}
              onChangeTransform={handleChangeTransform}
              onChangeVolume={handleChangeVolume}
              onChangeSpeed={handleChangeSpeed}
              onChangeText={handleChangeText}
              onChangeTextContent={handleChangeTextContent}
              onSplitAudio={handleSplitAudio}
              onChangeDuration={handleChangeDuration}
              onChangeStart={handleChangeStart}
              onSetAspectLock={handleSetAspectLock}
              onSetScaleAxis={handleSetScaleAxis}
              onApplyScaleToCanvas={handleApplyScaleToCanvas}
              onAddKeyframe={handleAddKeyframe}
              onSelectKeyframe={handleSelectKeyframe}
              onChangeKeyframeTime={handleChangeKeyframeTime}
              onDeleteKeyframe={handleDeleteKeyframe}
              keyframePresets={keyframePresets}
              onSaveKeyframePreset={handleSaveKeyframePreset}
              onApplyKeyframePreset={handleApplyKeyframePreset}
              getKeyframePresetConflicts={getKeyframePresetConflicts}
              onDeleteKeyframePreset={handleDeleteKeyframePreset}
              onDuplicate={handleDuplicate}
              onClose={handleCloseInspector}
            />
          ) : state.multiSelectedIds.length > 1 ? (
            <div className="segment-inspector bulk-selection-panel">
              <div className="inspector-section-title">{state.multiSelectedIds.length} segmentos selecionados</div>
              <div className="inspector-row quick-actions">
                <button onClick={handleDuplicate}>Duplicar todos</button>
                <button onClick={handleDelete}>Excluir todos</button>
                <button onClick={() => handleSelectSegment(null, null)}>Limpar seleção</button>
              </div>
              <span className="inspector-hint">
                Arraste qualquer um dos segmentos selecionados para mover o grupo inteiro na timeline.
              </span>
            </div>
          ) : (
            <SegmentsPanel
              tracks={state.tracks}
              assets={state.assets}
              selectedSegmentId={state.selectedSegmentId}
              onSelect={(id, trackId) => handleSelectSegment(id, trackId)}
            />
          )}
        </div>
      </div>
      <Timeline
        tracks={state.tracks}
        assets={state.assets}
        playhead={state.playhead}
        height={timelineHeight}
        onResizeHeight={(delta) => setTimelineHeight((h) => Math.min(700, Math.max(140, h + delta)))}
        selectedSegmentId={state.selectedSegmentId}
        selectedTrackId={state.selectedTrackId}
        multiSelectedIds={state.multiSelectedIds}
        markers={state.markers}
        thumbnails={thumbnails}
        waveforms={waveforms}
        onSeek={handleSeek}
        onSelectSegment={handleSelectSegment}
        onToggleSegmentSelection={handleToggleSegmentSelection}
        onSelectTrack={handleSelectTrack}
        onTrim={handleTrim}
        onMoveSegment={handleMoveSegment}
        onMoveSegments={handleMoveSegments}
        onDropAsset={handleDropAsset}
        onMoveTrackUp={handleMoveTrackUp}
        onMoveTrackDown={handleMoveTrackDown}
        onDeleteTrack={handleDeleteTrack}
        onAddTrack={handleAddTrack}
        onRenameTrack={handleRenameTrack}
        onToggleTrackMute={handleToggleTrackMute}
        onToggleTrackSolo={handleToggleTrackSolo}
        isPlaying={isPlaying}
        canSplit={Boolean(selectedTrack && findSegmentAtTime(selectedTrack.segments, state.playhead))}
        canDelete={Boolean(state.selectedSegmentId) || state.multiSelectedIds.length > 1}
        canDuplicate={Boolean(state.selectedSegmentId) || state.multiSelectedIds.length > 1}
        onPlayPause={handlePlayPause}
        onSplit={handleSplit}
        onDelete={handleDelete}
        onDuplicate={handleDuplicate}
        rippleEnabled={rippleEnabled}
        onToggleRipple={() => setRippleEnabled((v) => !v)}
        onAddTransition={handleAddTransition}
        onAddMarker={handleAddMarker}
        onRenameMarker={handleRenameMarker}
        onMoveMarker={handleMoveMarker}
        onDeleteMarker={handleDeleteMarker}
      />
      <Toasts toasts={toasts} onDismiss={dismissToast} />
    </div>
  );
}
