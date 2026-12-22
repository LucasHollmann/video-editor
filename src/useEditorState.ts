import {
  type Asset,
  IMAGE_MAX_DURATION,
  KEYFRAME_CONFLICT_EPSILON,
  type Marker,
  type ProjectSettings,
  type Segment,
  type TextStyle,
  type Track,
  type Transform,
  type TransformKeyframe,
  findFreeStart,
  fullFrameTransform,
  resolveTransform,
  resolveVolume,
  segmentDuration,
  segmentEnd,
} from "./types";
import { useHistoryReducer } from "./useHistory";

export interface EditorState {
  project: ProjectSettings | null;
  assets: Asset[];
  tracks: Track[];
  markers: Marker[];
  selectedTrackId: string | null;
  selectedSegmentId: string | null;
  multiSelectedIds: string[];
  selectedKeyframeId: string | null;
  playhead: number;
  seekVersion: number;
}

type Action =
  | { type: "CREATE_PROJECT"; width: number; height: number }
  | { type: "RESET_PROJECT" }
  | { type: "LOAD_PROJECT"; project: ProjectSettings; assets: Asset[]; tracks: Track[]; markers: Marker[] }
  | { type: "ADD_ASSET"; asset: Asset }
  | { type: "DELETE_ASSET"; id: string }
  | { type: "ADD_TRACK" }
  | { type: "RENAME_TRACK"; id: string; name: string }
  | { type: "TOGGLE_TRACK_MUTE"; id: string }
  | { type: "TOGGLE_TRACK_SOLO"; id: string }
  | { type: "MOVE_TRACK_UP"; id: string }
  | { type: "MOVE_TRACK_DOWN"; id: string }
  | { type: "DELETE_TRACK"; id: string }
  | { type: "SELECT_TRACK"; id: string | null }
  | { type: "ADD_SEGMENT"; trackId: string; segment: Segment }
  | { type: "MOVE_SEGMENT"; id: string; trackId: string; start: number }
  | { type: "MOVE_SEGMENTS"; moves: { id: string; trackId: string; start: number }[] }
  | { type: "SELECT_SEGMENT"; id: string | null }
  | { type: "TOGGLE_SEGMENT_SELECTION"; id: string; additive: boolean }
  | { type: "DELETE_SEGMENT"; id: string; ripple?: boolean }
  | { type: "DELETE_SEGMENTS"; ids: string[]; ripple?: boolean }
  | { type: "DUPLICATE_SEGMENT"; id: string }
  | { type: "DUPLICATE_SEGMENTS"; ids: string[] }
  | { type: "SPLIT_SEGMENT"; id: string; atLocalTime: number }
  | { type: "SPLIT_AUDIO"; id: string }
  | { type: "TRIM_SEGMENT"; id: string; inPoint?: number; outPoint?: number }
  | { type: "SET_TRANSFORM"; id: string; patch: Partial<Transform> }
  | { type: "SET_ASPECT_LOCK"; id: string; locked: boolean }
  | { type: "SET_SCALE_AXIS"; id: string; axis: "width" | "height"; checked: boolean }
  | { type: "SET_VOLUME"; id: string; volume: number }
  | { type: "SET_SPEED"; id: string; speed: number }
  | { type: "SET_TEXT_STYLE"; id: string; patch: Partial<TextStyle> }
  | { type: "ADD_KEYFRAME"; id: string; time: number; data: Omit<TransformKeyframe, "id" | "time"> }
  | { type: "SELECT_KEYFRAME"; id: string | null }
  | { type: "UPDATE_KEYFRAME"; id: string; keyframeId: string; patch: Partial<Omit<TransformKeyframe, "id">> }
  | { type: "DELETE_KEYFRAME"; id: string; keyframeId: string }
  | { type: "SET_KEYFRAMES"; id: string; keyframes: TransformKeyframe[] }
  | { type: "ADD_TRANSITION"; fromId: string; toId: string; duration: number }
  | { type: "ADD_MARKER"; time: number; label: string }
  | { type: "RENAME_MARKER"; id: string; label: string }
  | { type: "MOVE_MARKER"; id: string; time: number }
  | { type: "DELETE_MARKER"; id: string }
  | { type: "SET_PLAYHEAD"; time: number; fromPlayback?: boolean };

const MIN_SEGMENT_LENGTH = 0.1;

function makeTrack(name: string): Track {
  return { id: crypto.randomUUID(), name, segments: [], muted: false, solo: false };
}

function freshState(): EditorState {
  const track = makeTrack("Camada 1");
  return {
    project: null,
    assets: [],
    tracks: [track],
    markers: [],
    selectedTrackId: track.id,
    selectedSegmentId: null,
    multiSelectedIds: [],
    selectedKeyframeId: null,
    playhead: 0,
    seekVersion: 0,
  };
}

const initialState: EditorState = freshState();

function mapTrackSegments(tracks: Track[], trackId: string, fn: (segments: Segment[]) => Segment[]): Track[] {
  return tracks.map((t) => (t.id === trackId ? { ...t, segments: fn(t.segments) } : t));
}

function findTrackIndexBySegment(tracks: Track[], segmentId: string): { trackIndex: number; segmentIndex: number } | null {
  for (let i = 0; i < tracks.length; i++) {
    const segmentIndex = tracks[i].segments.findIndex((s) => s.id === segmentId);
    if (segmentIndex !== -1) return { trackIndex: i, segmentIndex };
  }
  return null;
}

// Inserts a keyframe, replacing any existing one at ~the same time (within
// KEYFRAME_CONFLICT_EPSILON) rather than leaving two keyframes stacked at the
// same instant — same rule the keyframe-preset merge uses.
function upsertKeyframe(keyframes: TransformKeyframe[], keyframe: TransformKeyframe): TransformKeyframe[] {
  const kept = keyframes.filter((k) => Math.abs(k.time - keyframe.time) >= KEYFRAME_CONFLICT_EPSILON);
  return [...kept, keyframe].sort((a, b) => a.time - b.time);
}

// Removes one segment from its track; with ripple on, shifts every later
// segment on the same track back by the removed segment's duration to close
// the gap. Shared by DELETE_SEGMENT and DELETE_SEGMENTS (which just calls
// this once per id).
function deleteSegmentFromTracks(tracks: Track[], id: string, ripple: boolean | undefined): Track[] {
  return tracks.map((t) => {
    const removed = t.segments.find((s) => s.id === id);
    if (!removed) return t;
    const remaining = t.segments.filter((s) => s.id !== id);
    if (!ripple) return { ...t, segments: remaining };
    const duration = segmentDuration(removed);
    const removedEnd = segmentEnd(removed);
    return {
      ...t,
      segments: remaining.map((s) => (s.start >= removedEnd - 1e-6 ? { ...s, start: Math.max(0, s.start - duration) } : s)),
    };
  });
}

function reducer(state: EditorState, action: Action): EditorState {
  switch (action.type) {
    case "CREATE_PROJECT":
      return { ...state, project: { width: action.width, height: action.height } };

    case "RESET_PROJECT":
      return freshState();

    case "LOAD_PROJECT": {
      const tracks = action.tracks.length > 0 ? action.tracks : [makeTrack("Camada 1")];
      return {
        project: action.project,
        assets: action.assets,
        tracks,
        markers: action.markers,
        selectedTrackId: tracks[0]?.id ?? null,
        selectedSegmentId: null,
        multiSelectedIds: [],
        selectedKeyframeId: null,
        playhead: 0,
        seekVersion: state.seekVersion + 1,
      };
    }

    case "ADD_ASSET":
      return { ...state, assets: [...state.assets, action.asset] };

    case "DELETE_ASSET": {
      const assets = state.assets.filter((a) => a.id !== action.id);
      const tracks = state.tracks.map((t) => ({ ...t, segments: t.segments.filter((s) => s.assetId !== action.id) }));
      const selectionRemoved =
        state.selectedSegmentId != null && !tracks.some((t) => t.segments.some((s) => s.id === state.selectedSegmentId));
      return {
        ...state,
        assets,
        tracks,
        selectedSegmentId: selectionRemoved ? null : state.selectedSegmentId,
        selectedKeyframeId: selectionRemoved ? null : state.selectedKeyframeId,
      };
    }

    case "ADD_TRACK": {
      const track = makeTrack(`Camada ${state.tracks.length + 1}`);
      return { ...state, tracks: [...state.tracks, track], selectedTrackId: track.id };
    }

    case "RENAME_TRACK": {
      const name = action.name.trim();
      if (!name) return state;
      return { ...state, tracks: state.tracks.map((t) => (t.id === action.id ? { ...t, name } : t)) };
    }

    case "TOGGLE_TRACK_MUTE":
      return { ...state, tracks: state.tracks.map((t) => (t.id === action.id ? { ...t, muted: !t.muted } : t)) };

    case "TOGGLE_TRACK_SOLO":
      return { ...state, tracks: state.tracks.map((t) => (t.id === action.id ? { ...t, solo: !t.solo } : t)) };

    case "MOVE_TRACK_UP": {
      const index = state.tracks.findIndex((t) => t.id === action.id);
      if (index <= 0) return state;
      const tracks = [...state.tracks];
      [tracks[index - 1], tracks[index]] = [tracks[index], tracks[index - 1]];
      return { ...state, tracks };
    }

    case "MOVE_TRACK_DOWN": {
      const index = state.tracks.findIndex((t) => t.id === action.id);
      if (index === -1 || index >= state.tracks.length - 1) return state;
      const tracks = [...state.tracks];
      [tracks[index + 1], tracks[index]] = [tracks[index], tracks[index + 1]];
      return { ...state, tracks };
    }

    case "DELETE_TRACK": {
      if (state.tracks.length <= 1) return state;
      const tracks = state.tracks.filter((t) => t.id !== action.id);
      const removedSegmentIds = new Set(
        state.tracks.find((t) => t.id === action.id)?.segments.map((s) => s.id) ?? [],
      );
      return {
        ...state,
        tracks,
        selectedTrackId: state.selectedTrackId === action.id ? (tracks[0]?.id ?? null) : state.selectedTrackId,
        selectedSegmentId:
          state.selectedSegmentId && removedSegmentIds.has(state.selectedSegmentId) ? null : state.selectedSegmentId,
      };
    }

    case "SELECT_TRACK":
      return { ...state, selectedTrackId: action.id };

    case "ADD_SEGMENT": {
      const tracks = state.tracks.map((t) => {
        if (t.id !== action.trackId) return t;
        const duration = segmentDuration(action.segment);
        const start = findFreeStart(t.segments, action.segment.start, duration);
        return { ...t, segments: [...t.segments, { ...action.segment, start }] };
      });
      return {
        ...state,
        tracks,
        selectedTrackId: action.trackId,
        selectedSegmentId: action.segment.id,
        selectedKeyframeId: null,
        seekVersion: state.seekVersion + 1,
      };
    }

    case "MOVE_SEGMENT": {
      const location = findTrackIndexBySegment(state.tracks, action.id);
      if (!location) return state;
      const sourceTrack = state.tracks[location.trackIndex];
      const segment = sourceTrack.segments[location.segmentIndex];
      const duration = segmentDuration(segment);

      let tracks = state.tracks.map((t) =>
        t.id === sourceTrack.id ? { ...t, segments: t.segments.filter((s) => s.id !== action.id) } : t,
      );
      tracks = tracks.map((t) => {
        if (t.id !== action.trackId) return t;
        const start = findFreeStart(t.segments, action.start, duration);
        return { ...t, segments: [...t.segments, { ...segment, start }] };
      });
      return { ...state, tracks, selectedTrackId: action.trackId, selectedSegmentId: action.id };
    }

    case "MOVE_SEGMENTS": {
      let tracks = state.tracks;
      for (const move of action.moves) {
        const location = findTrackIndexBySegment(tracks, move.id);
        if (!location) continue;
        const sourceTrack = tracks[location.trackIndex];
        const segment = sourceTrack.segments[location.segmentIndex];
        const duration = segmentDuration(segment);
        tracks = tracks.map((t) =>
          t.id === sourceTrack.id ? { ...t, segments: t.segments.filter((s) => s.id !== move.id) } : t,
        );
        tracks = tracks.map((t) => {
          if (t.id !== move.trackId) return t;
          const start = findFreeStart(t.segments, move.start, duration);
          return { ...t, segments: [...t.segments, { ...segment, start }] };
        });
      }
      return { ...state, tracks };
    }

    case "SELECT_SEGMENT":
      return { ...state, selectedSegmentId: action.id, selectedKeyframeId: null, multiSelectedIds: [] };

    case "TOGGLE_SEGMENT_SELECTION": {
      if (!action.additive) {
        return { ...state, selectedSegmentId: action.id, selectedKeyframeId: null, multiSelectedIds: [action.id] };
      }
      const base = state.multiSelectedIds.length > 0 ? state.multiSelectedIds : state.selectedSegmentId ? [state.selectedSegmentId] : [];
      const multiSelectedIds = base.includes(action.id) ? base.filter((id) => id !== action.id) : [...base, action.id];
      return {
        ...state,
        multiSelectedIds,
        selectedSegmentId: multiSelectedIds.length === 1 ? multiSelectedIds[0] : null,
        selectedKeyframeId: null,
      };
    }

    case "DELETE_SEGMENT": {
      const tracks = deleteSegmentFromTracks(state.tracks, action.id, action.ripple);
      return {
        ...state,
        tracks,
        selectedSegmentId: state.selectedSegmentId === action.id ? null : state.selectedSegmentId,
        selectedKeyframeId: state.selectedSegmentId === action.id ? null : state.selectedKeyframeId,
        multiSelectedIds: state.multiSelectedIds.filter((id) => id !== action.id),
      };
    }

    case "DELETE_SEGMENTS": {
      let tracks = state.tracks;
      for (const id of action.ids) {
        tracks = deleteSegmentFromTracks(tracks, id, action.ripple);
      }
      const deletedSet = new Set(action.ids);
      return {
        ...state,
        tracks,
        selectedSegmentId: state.selectedSegmentId && deletedSet.has(state.selectedSegmentId) ? null : state.selectedSegmentId,
        selectedKeyframeId: state.selectedSegmentId && deletedSet.has(state.selectedSegmentId) ? null : state.selectedKeyframeId,
        multiSelectedIds: [],
      };
    }

    case "DUPLICATE_SEGMENT": {
      const location = findTrackIndexBySegment(state.tracks, action.id);
      if (!location) return state;
      const track = state.tracks[location.trackIndex];
      const original = track.segments[location.segmentIndex];
      const duration = segmentDuration(original);
      const start = findFreeStart(track.segments, segmentEnd(original), duration);
      const clone: Segment = {
        ...original,
        id: crypto.randomUUID(),
        start,
        keyframes: original.keyframes.map((k) => ({ ...k, id: crypto.randomUUID() })),
      };
      const tracks = mapTrackSegments(state.tracks, track.id, (segments) => [...segments, clone]);
      return {
        ...state,
        tracks,
        selectedTrackId: track.id,
        selectedSegmentId: clone.id,
        selectedKeyframeId: null,
        multiSelectedIds: [],
      };
    }

    case "DUPLICATE_SEGMENTS": {
      let tracks = state.tracks;
      const newIds: string[] = [];
      for (const id of action.ids) {
        const location = findTrackIndexBySegment(tracks, id);
        if (!location) continue;
        const track = tracks[location.trackIndex];
        const original = track.segments[location.segmentIndex];
        const duration = segmentDuration(original);
        const start = findFreeStart(track.segments, segmentEnd(original), duration);
        const clone: Segment = {
          ...original,
          id: crypto.randomUUID(),
          start,
          keyframes: original.keyframes.map((k) => ({ ...k, id: crypto.randomUUID() })),
        };
        newIds.push(clone.id);
        tracks = mapTrackSegments(tracks, track.id, (segments) => [...segments, clone]);
      }
      return {
        ...state,
        tracks,
        selectedSegmentId: newIds.length === 1 ? newIds[0] : null,
        multiSelectedIds: newIds,
        selectedKeyframeId: null,
      };
    }

    case "SPLIT_SEGMENT": {
      const location = findTrackIndexBySegment(state.tracks, action.id);
      if (!location) return state;
      const track = state.tracks[location.trackIndex];
      const segment = track.segments[location.segmentIndex];
      // action.atLocalTime is timeline-local; converting it to a source-time
      // split point needs the same speed scaling segmentDuration() uses.
      const splitAt = segment.inPoint + action.atLocalTime * (segment.speed || 1);
      if (splitAt <= segment.inPoint + MIN_SEGMENT_LENGTH || splitAt >= segment.outPoint - MIN_SEGMENT_LENGTH) {
        return state;
      }
      const left: Segment = { ...segment, outPoint: splitAt };
      const right: Segment = {
        ...segment,
        id: crypto.randomUUID(),
        inPoint: splitAt,
        start: segment.start + action.atLocalTime,
        keyframes: segment.keyframes.map((k) => ({ ...k, time: k.time - action.atLocalTime })),
      };
      const tracks = mapTrackSegments(state.tracks, track.id, (segments) => {
        const next = [...segments];
        next.splice(location.segmentIndex, 1, left, right);
        return next;
      });
      return { ...state, tracks, selectedSegmentId: left.id };
    }

    case "SPLIT_AUDIO": {
      const location = findTrackIndexBySegment(state.tracks, action.id);
      if (!location) return state;
      const sourceTrack = state.tracks[location.trackIndex];
      const original = sourceTrack.segments[location.segmentIndex];
      if (original.kind !== "video") return state;

      const projectWidth = state.project?.width ?? 1920;
      const projectHeight = state.project?.height ?? 1080;

      // The new audio segment inherits the original's volume keyframes (so any
      // volume animation moves with the sound); the leftover video is silenced
      // by zeroing volume everywhere, base and keyframes alike.
      const audioKeyframes = original.keyframes.map((k) => ({ ...k, id: crypto.randomUUID() }));
      const mutedKeyframes = original.keyframes.map((k) => ({ ...k, volume: 0 }));

      const audioSegment: Segment = {
        id: crypto.randomUUID(),
        assetId: original.assetId,
        kind: "audio",
        start: original.start,
        inPoint: original.inPoint,
        outPoint: original.outPoint,
        transform: fullFrameTransform(projectWidth, projectHeight),
        sizeMode: { lockAspectRatio: false, scaleAxes: { width: true, height: false } },
        keyframes: audioKeyframes,
        volume: original.volume,
        speed: original.speed,
      };

      const newTrack: Track = { ...makeTrack(`Camada ${state.tracks.length + 1}`), segments: [audioSegment] };

      const tracks = [
        ...state.tracks.map((t) =>
          t.id === sourceTrack.id
            ? { ...t, segments: t.segments.map((s) => (s.id === action.id ? { ...s, volume: 0, keyframes: mutedKeyframes } : s)) }
            : t,
        ),
        newTrack,
      ];

      return { ...state, tracks };
    }

    case "TRIM_SEGMENT": {
      const tracks = state.tracks.map((t) => {
        const original = t.segments.find((s) => s.id === action.id);
        if (!original) return t;
        const asset = state.assets.find((a) => a.id === original.assetId);
        // With no backing asset (text, or any future generated kind) there is no
        // real source length to cap at — fall back to the same "practically
        // unbounded" sentinel images use, instead of the current outPoint (which
        // would make the segment impossible to ever lengthen again).
        const maxOut = asset?.duration ?? IMAGE_MAX_DURATION;
        // inPoint/outPoint are source-time (seconds of the asset); `speed`
        // compresses/stretches that same source range into less/more timeline
        // time, so every conversion to/from timeline time (start, duration)
        // divides or multiplies by it. At speed 1 this is a no-op.
        const speed = original.speed || 1;

        let inPoint = action.inPoint ?? original.inPoint;
        let outPoint = action.outPoint ?? original.outPoint;
        inPoint = Math.max(0, Math.min(inPoint, outPoint - MIN_SEGMENT_LENGTH));
        outPoint = Math.min(maxOut, Math.max(outPoint, inPoint + MIN_SEGMENT_LENGTH));
        let start = original.start + (inPoint - original.inPoint) / speed;

        const others = t.segments.filter((s) => s.id !== action.id);
        const prevEnd = Math.max(0, ...others.filter((o) => segmentEnd(o) <= original.start + 1e-6).map(segmentEnd));
        const nextStarts = others.filter((o) => o.start >= segmentEnd(original) - 1e-6).map((o) => o.start);
        const nextStart = nextStarts.length > 0 ? Math.min(...nextStarts) : Infinity;

        start = Math.max(start, prevEnd);
        let duration = (outPoint - inPoint) / speed;
        if (start + duration > nextStart) {
          duration = Math.max(MIN_SEGMENT_LENGTH, nextStart - start);
          outPoint = inPoint + duration * speed;
        }

        return {
          ...t,
          segments: t.segments.map((s) => (s.id === action.id ? { ...s, inPoint, outPoint, start } : s)),
        };
      });
      return { ...state, tracks };
    }

    case "SET_TRANSFORM": {
      // Aspect-ratio linking is applied by the caller (it must also apply when the
      // edit lands on a keyframe instead of the base transform), so this just merges.
      const tracks = state.tracks.map((t) => ({
        ...t,
        segments: t.segments.map((s) => (s.id === action.id ? { ...s, transform: { ...s.transform, ...action.patch } } : s)),
      }));
      return { ...state, tracks };
    }

    case "SET_ASPECT_LOCK": {
      const tracks = state.tracks.map((t) => ({
        ...t,
        segments: t.segments.map((s) => {
          if (s.id !== action.id) return s;
          let scaleAxes = s.sizeMode.scaleAxes;
          // Locking while both axes are pinned would mean "stretch and keep ratio"
          // at once; drop back to width-only, matching the checkbox default.
          if (action.locked && scaleAxes.width && scaleAxes.height) {
            scaleAxes = { width: true, height: false };
          }
          return { ...s, sizeMode: { ...s.sizeMode, lockAspectRatio: action.locked, scaleAxes } };
        }),
      }));
      return { ...state, tracks };
    }

    case "SET_SCALE_AXIS": {
      const tracks = state.tracks.map((t) => ({
        ...t,
        segments: t.segments.map((s) => {
          if (s.id !== action.id) return s;
          const next = { ...s.sizeMode.scaleAxes, [action.axis]: action.checked };
          // Never allow both axes to end up unchecked.
          if (!next.width && !next.height) return s;
          // While locked, checking one axis clears the other (radio behavior).
          if (s.sizeMode.lockAspectRatio && action.checked) {
            if (action.axis === "width") next.height = false;
            else next.width = false;
          }
          return { ...s, sizeMode: { ...s.sizeMode, scaleAxes: next } };
        }),
      }));
      return { ...state, tracks };
    }

    case "SET_VOLUME": {
      const volume = Math.min(1, Math.max(0, action.volume));
      const tracks = state.tracks.map((t) => ({
        ...t,
        segments: t.segments.map((s) => (s.id === action.id ? { ...s, volume } : s)),
      }));
      return { ...state, tracks };
    }

    case "SET_SPEED": {
      const speed = Math.min(4, Math.max(0.25, action.speed));
      const tracks = state.tracks.map((t) => ({
        ...t,
        segments: t.segments.map((s) => (s.id === action.id ? { ...s, speed } : s)),
      }));
      return { ...state, tracks };
    }

    case "SET_TEXT_STYLE": {
      const tracks = state.tracks.map((t) => ({
        ...t,
        segments: t.segments.map((s) => (s.id === action.id && s.text ? { ...s, text: { ...s.text, ...action.patch } } : s)),
      }));
      return { ...state, tracks };
    }

    case "ADD_KEYFRAME": {
      const keyframe: TransformKeyframe = { id: crypto.randomUUID(), time: action.time, ...action.data };
      const tracks = state.tracks.map((t) => ({
        ...t,
        segments: t.segments.map((s) => (s.id === action.id ? { ...s, keyframes: [...s.keyframes, keyframe] } : s)),
      }));
      return { ...state, tracks, selectedKeyframeId: keyframe.id };
    }

    case "SELECT_KEYFRAME":
      return { ...state, selectedKeyframeId: action.id };

    case "UPDATE_KEYFRAME": {
      const tracks = state.tracks.map((t) => ({
        ...t,
        segments: t.segments.map((s) =>
          s.id === action.id
            ? { ...s, keyframes: s.keyframes.map((k) => (k.id === action.keyframeId ? { ...k, ...action.patch } : k)) }
            : s,
        ),
      }));
      return { ...state, tracks };
    }

    case "DELETE_KEYFRAME": {
      const tracks = state.tracks.map((t) => ({
        ...t,
        segments: t.segments.map((s) =>
          s.id === action.id ? { ...s, keyframes: s.keyframes.filter((k) => k.id !== action.keyframeId) } : s,
        ),
      }));
      return {
        ...state,
        tracks,
        selectedKeyframeId: state.selectedKeyframeId === action.keyframeId ? null : state.selectedKeyframeId,
      };
    }

    case "SET_KEYFRAMES": {
      const tracks = state.tracks.map((t) => ({
        ...t,
        segments: t.segments.map((s) => (s.id === action.id ? { ...s, keyframes: action.keyframes } : s)),
      }));
      return { ...state, tracks, selectedKeyframeId: null };
    }

    // A fade-through cut between two adjacent clips: fades `fromId` to opacity
    // 0 over its last `duration` seconds, and fades `toId` in from 0 over its
    // first `duration` seconds — built from two ordinary keyframes each, so it
    // reuses the exact same transform/volume resolution as everything else
    // (no new concept for the exporter or the live preview to know about).
    case "ADD_TRANSITION": {
      const duration = Math.max(0.05, action.duration);
      const tracks = state.tracks.map((t) => {
        let segments = t.segments;
        const from = segments.find((s) => s.id === action.fromId);
        if (from) {
          const fromDuration = segmentDuration(from);
          const holdTime = Math.max(0, fromDuration - duration);
          const hold = resolveTransform(from, holdTime);
          const holdVolume = resolveVolume(from, holdTime);
          const tailVolume = resolveVolume(from, fromDuration);
          const tail = resolveTransform(from, fromDuration);
          let keyframes = upsertKeyframe(from.keyframes, { id: crypto.randomUUID(), time: holdTime, ...hold, volume: holdVolume });
          keyframes = upsertKeyframe(keyframes, { id: crypto.randomUUID(), time: fromDuration, ...tail, opacity: 0, volume: tailVolume });
          segments = segments.map((s) => (s.id === action.fromId ? { ...s, keyframes } : s));
        }
        const to = segments.find((s) => s.id === action.toId);
        if (to) {
          const head = resolveTransform(to, 0);
          const headVolume = resolveVolume(to, 0);
          const settleTime = Math.min(segmentDuration(to), duration);
          const settle = resolveTransform(to, settleTime);
          const settleVolume = resolveVolume(to, settleTime);
          let keyframes = upsertKeyframe(to.keyframes, { id: crypto.randomUUID(), time: 0, ...head, opacity: 0, volume: headVolume });
          keyframes = upsertKeyframe(keyframes, { id: crypto.randomUUID(), time: settleTime, ...settle, volume: settleVolume });
          segments = segments.map((s) => (s.id === action.toId ? { ...s, keyframes } : s));
        }
        return segments === t.segments ? t : { ...t, segments };
      });
      return { ...state, tracks };
    }

    case "ADD_MARKER": {
      const marker: Marker = { id: crypto.randomUUID(), time: Math.max(0, action.time), label: action.label };
      return { ...state, markers: [...state.markers, marker].sort((a, b) => a.time - b.time) };
    }

    case "RENAME_MARKER": {
      const markers = state.markers.map((m) => (m.id === action.id ? { ...m, label: action.label } : m));
      return { ...state, markers };
    }

    case "MOVE_MARKER": {
      const markers = state.markers
        .map((m) => (m.id === action.id ? { ...m, time: Math.max(0, action.time) } : m))
        .sort((a, b) => a.time - b.time);
      return { ...state, markers };
    }

    case "DELETE_MARKER":
      return { ...state, markers: state.markers.filter((m) => m.id !== action.id) };

    case "SET_PLAYHEAD":
      return {
        ...state,
        playhead: Math.max(0, action.time),
        seekVersion: action.fromPlayback ? state.seekVersion : state.seekVersion + 1,
      };

    default:
      return state;
  }
}

const RESET_TYPES = new Set(["CREATE_PROJECT", "RESET_PROJECT", "LOAD_PROJECT"]);
const TRANSIENT_TYPES = new Set([
  "SELECT_TRACK",
  "SELECT_SEGMENT",
  "TOGGLE_SEGMENT_SELECTION",
  "SELECT_KEYFRAME",
  "SET_PLAYHEAD",
]);
const CONTINUOUS_TYPES = new Set([
  "MOVE_SEGMENT",
  "MOVE_SEGMENTS",
  "TRIM_SEGMENT",
  "SET_TRANSFORM",
  "SET_VOLUME",
  "SET_SPEED",
  "SET_TEXT_STYLE",
  "UPDATE_KEYFRAME",
  "MOVE_MARKER",
]);

function continuousKey(action: Action): string {
  if (action.type === "MOVE_SEGMENTS") {
    return `MOVE_SEGMENTS:${action.moves
      .map((m) => m.id)
      .sort()
      .join(",")}`;
  }
  const id = "id" in action ? action.id : "";
  const keyframeId = "keyframeId" in action ? action.keyframeId : "";
  return `${action.type}:${id}:${keyframeId}`;
}

export function useEditorState() {
  return useHistoryReducer(reducer, initialState, {
    resetTypes: RESET_TYPES,
    transientTypes: TRANSIENT_TYPES,
    continuousTypes: CONTINUOUS_TYPES,
    continuousKey,
  });
}
