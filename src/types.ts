export type AssetKind = "video" | "image" | "audio";

// A segment can be one of the asset kinds, or "text": a generated title/caption
// overlay with no backing file in the asset library.
export type SegmentKind = AssetKind | "text";

export type TextAlign = "left" | "center" | "right";

// Static styling for a text segment. Unlike the transform, this is never
// keyframed — only position/size/opacity/rotation (via the shared Transform
// system) animate; content/look stay constant across the segment.
export interface TextStyle {
  content: string;
  color: string; // CSS color, e.g. "#ffffff"
  fontSize: number; // in project-pixel units, same space as Transform.width
  align: TextAlign;
  backgroundColor: string; // CSS color, or "transparent"
}

export function defaultTextStyle(): TextStyle {
  return { content: "Texto", color: "#ffffff", fontSize: 64, align: "center", backgroundColor: "transparent" };
}

// A centered box sized relative to the project resolution, roomy enough for a
// couple of lines at the default font size.
export function defaultTextTransform(projectWidth: number, projectHeight: number): Transform {
  const width = Math.round(projectWidth * 0.7);
  const height = Math.round(projectHeight * 0.25);
  return {
    x: Math.round((projectWidth - width) / 2),
    y: Math.round((projectHeight - height) / 2),
    width,
    height,
    opacity: 1,
    rotation: 0,
  };
}

// A file the user imported. Lives in the project's library independently of
// whatever segments on the timeline reference it (an asset can back zero, one,
// or many segments).
export interface Asset {
  id: string;
  kind: AssetKind;
  sourcePath: string;
  name: string;
  duration: number;
  width?: number;
  height?: number;
}

export interface ProjectSettings {
  width: number;
  height: number;
}

export const RESOLUTION_PRESETS: { label: string; width: number; height: number }[] = [
  { label: "1920x1080 (16:9)", width: 1920, height: 1080 },
  { label: "1080x1920 (9:16, vertical)", width: 1080, height: 1920 },
  { label: "1280x720 (HD)", width: 1280, height: 720 },
  { label: "3840x2160 (4K)", width: 3840, height: 2160 },
  { label: "1080x1080 (quadrado)", width: 1080, height: 1080 },
];

export const DEFAULT_IMAGE_DURATION = 5;
export const IMAGE_MAX_DURATION = 24 * 3600;

export interface Transform {
  x: number;
  y: number;
  width: number;
  height: number;
  opacity: number; // 0..1
  rotation: number; // degrees, clockwise
}

// A waypoint for the segment's full transform plus volume. `time` is local to
// the segment (0 = segment start), independent of where the segment sits on
// the track's timeline. Every field is captured so selecting a keyframe can
// edit position, size, rotation, opacity and volume all at that instant.
export interface TransformKeyframe {
  id: string;
  time: number;
  x: number;
  y: number;
  width: number;
  height: number;
  opacity: number;
  rotation: number;
  volume: number;
  // Only meaningful for text segments: an override of the displayed content
  // from this keyframe's time onward — a step change, not interpolated (text
  // can't be blended between two values). See resolveTextContent.
  text?: string;
}

// Controls how width/height are edited for a visual segment. `lockAspectRatio`
// makes editing one numeric field recompute the other from the asset's natural
// ratio. `scaleAxes` is which axis (or both) the "scale to canvas" button pins to
// the project's size; at least one is always on, and while locked at most one can
// be (checking one clears the other).
export interface SizeMode {
  lockAspectRatio: boolean;
  scaleAxes: { width: boolean; height: boolean };
}

// One item placed on a track's timeline, referencing an asset by id. A text
// segment still carries an assetId (unused, matches no real Asset) so every
// other code path that keys off assetId keeps working unmodified.
export interface Segment {
  id: string;
  assetId: string;
  kind: SegmentKind;
  start: number; // absolute position on the track, seconds
  inPoint: number; // trim within the asset's own source
  outPoint: number;
  transform: Transform; // meaningful for video/image/text
  sizeMode: SizeMode; // meaningful for video/image
  keyframes: TransformKeyframe[];
  volume: number; // 0..1, meaningful for video/audio
  speed: number; // playback speed multiplier, meaningful for video/audio; 1 = normal
  text?: TextStyle; // present only when kind === "text"
}

export interface Track {
  id: string;
  name: string;
  segments: Segment[];
  muted: boolean;
  solo: boolean;
}

// A named point on the timeline (not tied to any track), for navigation only —
// it has no effect on export.
export interface Marker {
  id: string;
  time: number;
  label: string;
}

export function fullFrameTransform(projectWidth: number, projectHeight: number): Transform {
  return { x: 0, y: 0, width: projectWidth, height: projectHeight, opacity: 1, rotation: 0 };
}

// The bottom-most track's default box is the whole canvas; any track above it
// defaults to a smaller picture-in-picture box so it doesn't fully hide the layers
// below it.
function defaultBoxForTrackIndex(trackIndex: number, projectWidth: number, projectHeight: number) {
  if (trackIndex <= 0) return { x: 0, y: 0, width: projectWidth, height: projectHeight };
  const width = Math.round(projectWidth * 0.35);
  const height = Math.round(projectHeight * 0.35);
  const margin = Math.round(projectWidth * 0.02);
  return { x: projectWidth - width - margin, y: margin, width, height };
}

// Computes the default transform + size mode for a newly placed segment. When the
// asset's natural size is known, the segment is scaled down/up to fit entirely
// inside its default box (preserving aspect ratio, centered) instead of being
// stretched to exactly fill it.
export function defaultSizingForAsset(
  trackIndex: number,
  projectWidth: number,
  projectHeight: number,
  naturalSize?: { width: number; height: number },
): { transform: Transform; sizeMode: SizeMode } {
  const box = defaultBoxForTrackIndex(trackIndex, projectWidth, projectHeight);

  if (!naturalSize || naturalSize.width <= 0 || naturalSize.height <= 0) {
    return {
      transform: { x: box.x, y: box.y, width: box.width, height: box.height, opacity: 1, rotation: 0 },
      sizeMode: { lockAspectRatio: false, scaleAxes: { width: true, height: false } },
    };
  }

  const scale = Math.min(box.width / naturalSize.width, box.height / naturalSize.height);
  const width = Math.round(naturalSize.width * scale);
  const height = Math.round(naturalSize.height * scale);
  const x = Math.round(box.x + (box.width - width) / 2);
  const y = Math.round(box.y + (box.height - height) / 2);

  return {
    transform: { x, y, width, height, opacity: 1, rotation: 0 },
    sizeMode: { lockAspectRatio: true, scaleAxes: { width: true, height: false } },
  };
}

// inPoint/outPoint are source-time (seconds of the asset); speed
// compresses/stretches that range into less/more timeline time. At speed 1
// this is exactly the old (outPoint - inPoint).
export function segmentDuration(segment: Segment): number {
  return (segment.outPoint - segment.inPoint) / (segment.speed || 1);
}

export function segmentEnd(segment: Segment): number {
  return segment.start + segmentDuration(segment);
}

export function segmentLocalTime(segment: Segment, globalTime: number): number {
  return Math.min(Math.max(globalTime - segment.start, 0), segmentDuration(segment));
}

// A reusable animation pattern captured from one segment's keyframes. Each step
// stores the *delta* from the previous point (the segment's base transform/volume
// for the first step, the previous keyframe for the rest) instead of absolute
// values, so applying the same preset to a segment starting at a different
// position/size/volume reproduces the same relative motion.
export interface KeyframePresetStep {
  time: number; // local time (seconds), as authored on the source segment
  dx: number;
  dy: number;
  dwidth: number;
  dheight: number;
  dopacity: number;
  drotation: number;
  dvolume: number;
}

export interface KeyframePreset {
  id: string;
  name: string;
  steps: KeyframePresetStep[];
  builtin?: boolean; // ships with the app — not user-deletable, not persisted
}

function step(partial: Partial<KeyframePresetStep> & { time: number }): KeyframePresetStep {
  return { dx: 0, dy: 0, dwidth: 0, dheight: 0, dopacity: 0, drotation: 0, dvolume: 0, ...partial };
}

// A small starter library so the preset system is useful immediately. All are
// "entrance" animations anchored to the segment's start (time 0) — an "exit"
// preset would need to anchor to the segment's *end*, which varies per
// segment, so that's left to transitions/user-made presets instead.
export const BUILTIN_KEYFRAME_PRESETS: KeyframePreset[] = [
  {
    id: "builtin-fade-in",
    name: "Fade in (0.5s)",
    builtin: true,
    steps: [step({ time: 0, dopacity: -1 }), step({ time: 0.5, dopacity: 1 })],
  },
  {
    id: "builtin-slide-in-left",
    name: "Deslizar da esquerda (0.5s)",
    builtin: true,
    steps: [step({ time: 0, dx: -300 }), step({ time: 0.5, dx: 300 })],
  },
  {
    id: "builtin-slide-in-right",
    name: "Deslizar da direita (0.5s)",
    builtin: true,
    steps: [step({ time: 0, dx: 300 }), step({ time: 0.5, dx: -300 })],
  },
  {
    id: "builtin-slide-in-top",
    name: "Deslizar de cima (0.5s)",
    builtin: true,
    steps: [step({ time: 0, dy: -300 }), step({ time: 0.5, dy: 300 })],
  },
  {
    id: "builtin-slide-in-bottom",
    name: "Deslizar de baixo (0.5s)",
    builtin: true,
    steps: [step({ time: 0, dy: 300 }), step({ time: 0.5, dy: -300 })],
  },
  {
    id: "builtin-zoom-in",
    name: "Zoom in (0.5s)",
    builtin: true,
    steps: [
      step({ time: 0, dwidth: -80, dheight: -80, dx: 40, dy: 40, dopacity: -1 }),
      step({ time: 0.5, dwidth: 80, dheight: 80, dx: -40, dy: -40, dopacity: 1 }),
    ],
  },
];

// Returns null when the segment has no keyframes to capture a pattern from.
export function buildKeyframePreset(segment: Segment, name: string): KeyframePreset | null {
  if (segment.keyframes.length === 0) return null;
  const sorted = [...segment.keyframes].sort((a, b) => a.time - b.time);
  let prevX = segment.transform.x;
  let prevY = segment.transform.y;
  let prevWidth = segment.transform.width;
  let prevHeight = segment.transform.height;
  let prevOpacity = segment.transform.opacity;
  let prevRotation = segment.transform.rotation;
  let prevVolume = segment.volume;
  const steps: KeyframePresetStep[] = sorted.map((k) => {
    const step: KeyframePresetStep = {
      time: k.time,
      dx: k.x - prevX,
      dy: k.y - prevY,
      dwidth: k.width - prevWidth,
      dheight: k.height - prevHeight,
      dopacity: k.opacity - prevOpacity,
      drotation: k.rotation - prevRotation,
      dvolume: k.volume - prevVolume,
    };
    prevX = k.x;
    prevY = k.y;
    prevWidth = k.width;
    prevHeight = k.height;
    prevOpacity = k.opacity;
    prevRotation = k.rotation;
    prevVolume = k.volume;
    return step;
  });
  return { id: crypto.randomUUID(), name, steps };
}

// Reconstructs absolute keyframes for `segment` by walking the preset's deltas
// cumulatively from the segment's own base transform/volume. Fields a target
// kind doesn't use (e.g. volume on an image, rotation on text) are still carried
// on the resulting keyframe for type uniformity, but are never read by the UI
// or the exporter for that kind — so applying any preset to any segment kind is
// always safe, automatically ignoring whatever doesn't apply.
export function applyKeyframePreset(segment: Segment, preset: KeyframePreset): TransformKeyframe[] {
  const duration = Math.max(segmentDuration(segment), 0);
  let x = segment.transform.x;
  let y = segment.transform.y;
  let width = segment.transform.width;
  let height = segment.transform.height;
  let opacity = segment.transform.opacity;
  let rotation = segment.transform.rotation;
  let volume = segment.volume;
  const raw = preset.steps.map((step) => {
    x += step.dx;
    y += step.dy;
    width += step.dwidth;
    height += step.dheight;
    opacity += step.dopacity;
    rotation += step.drotation;
    volume += step.dvolume;
    return {
      id: crypto.randomUUID(),
      time: Math.min(Math.max(step.time, 0), duration),
      x,
      y,
      width: Math.max(2, width),
      height: Math.max(2, height),
      opacity: Math.min(1, Math.max(0, opacity)),
      rotation,
      volume: Math.min(1, Math.max(0, volume)),
    };
  });
  // Clamping to a shorter target's duration can make several originally
  // distinct times collapse onto the same instant (e.g. every step past a much
  // shorter clip's end all clamp to `duration`). Keep only the last of each
  // run — its cumulative values already fold in every step before it — so two
  // keyframes never end up stacked at the exact same time.
  return raw.filter((k, i) => i === raw.length - 1 || raw[i + 1].time !== k.time);
}

// Two keyframes this close together (in seconds) are treated as the same
// instant for preset conflicts — matches the app's frame step at 30fps, since
// finer distinctions aren't something the UI lets a user place deliberately.
export const KEYFRAME_CONFLICT_EPSILON = 1 / 30;

export interface KeyframePresetConflict {
  existingKeyframeId: string;
  time: number;
}

// Applies a preset by merging its derived keyframes into the segment's existing
// ones: an existing keyframe whose time nearly coincides with an incoming one is
// replaced by it (two keyframes at ~the same instant would make the animation's
// value there ambiguous), while every other existing keyframe is kept untouched.
export function mergeKeyframePreset(
  segment: Segment,
  preset: KeyframePreset,
): { keyframes: TransformKeyframe[]; conflicts: KeyframePresetConflict[] } {
  const incoming = applyKeyframePreset(segment, preset);
  const conflicts: KeyframePresetConflict[] = [];
  const kept = segment.keyframes.filter((existing) => {
    const hit = incoming.some((inc) => Math.abs(inc.time - existing.time) < KEYFRAME_CONFLICT_EPSILON);
    if (hit) conflicts.push({ existingKeyframeId: existing.id, time: existing.time });
    return !hit;
  });
  const keyframes = [...kept, ...incoming].sort((a, b) => a.time - b.time);
  return { keyframes, conflicts };
}

export function trackDuration(track: Track): number {
  return track.segments.reduce((max, s) => Math.max(max, segmentEnd(s)), 0);
}

export function totalDuration(tracks: Track[]): number {
  return tracks.reduce((max, t) => Math.max(max, trackDuration(t)), 0);
}

export function findSegmentAtTime(segments: Segment[], time: number): Segment | null {
  return segments.find((s) => time >= s.start && time < segmentEnd(s)) ?? null;
}

export interface SegmentAtTime {
  segment: Segment;
  localTime: number;
}

export function activeSegmentAt(segments: Segment[], time: number): SegmentAtTime | null {
  const segment = findSegmentAtTime(segments, time);
  if (!segment) return null;
  return { segment, localTime: segmentLocalTime(segment, time) };
}

export function segmentsOverlap(aStart: number, aEnd: number, bStart: number, bEnd: number): boolean {
  return aStart < bEnd && bStart < aEnd;
}

// Pushes `desiredStart` forward until the [start, start+duration) window no longer
// overlaps any other segment already on the track (used for drag-and-drop placement
// and for moving/resizing an existing segment).
export function findFreeStart(segments: Segment[], desiredStart: number, duration: number, excludeId?: string): number {
  const others = segments.filter((s) => s.id !== excludeId).sort((a, b) => a.start - b.start);
  let start = Math.max(0, desiredStart);
  let moved = true;
  while (moved) {
    moved = false;
    for (const s of others) {
      const sEnd = segmentEnd(s);
      if (segmentsOverlap(start, start + duration, s.start, sEnd)) {
        start = sEnd;
        moved = true;
      }
    }
  }
  return start;
}

export function findSegmentTrack(tracks: Track[], segmentId: string): Track | null {
  return tracks.find((t) => t.segments.some((s) => s.id === segmentId)) ?? null;
}

// A track is audible if nothing is soloed and it isn't muted, or if it is
// itself one of the soloed tracks (solo overrides every other track's mute).
export function trackAudible(tracks: Track[], track: Track): boolean {
  const anySolo = tracks.some((t) => t.solo);
  return anySolo ? track.solo : !track.muted;
}

function keyframeTransform(k: TransformKeyframe): Transform {
  return { x: k.x, y: k.y, width: k.width, height: k.height, opacity: k.opacity, rotation: k.rotation };
}

// Resolves the segment's effective transform at a given local time (0 = segment
// start), linearly interpolating every field between the surrounding keyframes.
// With no keyframes, falls back to the segment's static transform.
export function resolveTransform(segment: Segment, localTime: number): Transform {
  const keyframes = segment.keyframes;
  if (!keyframes || keyframes.length === 0) return segment.transform;

  const sorted = [...keyframes].sort((a, b) => a.time - b.time);
  if (localTime <= sorted[0].time) return keyframeTransform(sorted[0]);
  const last = sorted[sorted.length - 1];
  if (localTime >= last.time) return keyframeTransform(last);

  for (let i = 0; i < sorted.length - 1; i++) {
    const a = sorted[i];
    const b = sorted[i + 1];
    if (localTime >= a.time && localTime <= b.time) {
      const span = Math.max(b.time - a.time, 1e-6);
      const t = (localTime - a.time) / span;
      const lerp = (p: number, q: number) => p + (q - p) * t;
      return {
        x: lerp(a.x, b.x),
        y: lerp(a.y, b.y),
        width: lerp(a.width, b.width),
        height: lerp(a.height, b.height),
        opacity: lerp(a.opacity, b.opacity),
        rotation: lerp(a.rotation, b.rotation),
      };
    }
  }
  return keyframeTransform(last);
}

// Resolves the segment's effective volume at a given local time, the same way
// resolveTransform does for the visual transform: linearly interpolated
// between the surrounding keyframes, or the segment's static volume with none.
export function resolveVolume(segment: Segment, localTime: number): number {
  const keyframes = segment.keyframes;
  if (!keyframes || keyframes.length === 0) return segment.volume;

  const sorted = [...keyframes].sort((a, b) => a.time - b.time);
  if (localTime <= sorted[0].time) return sorted[0].volume;
  const last = sorted[sorted.length - 1];
  if (localTime >= last.time) return last.volume;

  for (let i = 0; i < sorted.length - 1; i++) {
    const a = sorted[i];
    const b = sorted[i + 1];
    if (localTime >= a.time && localTime <= b.time) {
      const span = Math.max(b.time - a.time, 1e-6);
      const t = (localTime - a.time) / span;
      return a.volume + (b.volume - a.volume) * t;
    }
  }
  return last.volume;
}

// Resolves the text segment's displayed content at a given local time: the
// base text (from the Texto section) until the first keyframe that overrides
// it, then each override's content until the next one. Unlike transform/volume,
// this is a step function — text can't be interpolated — so it starts from the
// base text rather than the first keyframe's value.
export function resolveTextContent(segment: Segment, localTime: number): string {
  const base = segment.text?.content ?? "";
  const overrides = segment.keyframes.filter((k) => k.text != null).sort((a, b) => a.time - b.time);
  let active = base;
  for (const k of overrides) {
    if (k.time > localTime) break;
    active = k.text as string;
  }
  return active;
}
