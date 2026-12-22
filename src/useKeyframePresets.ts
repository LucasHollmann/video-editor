import { useCallback, useEffect, useState } from "react";
import { BUILTIN_KEYFRAME_PRESETS, type KeyframePreset, type Segment, buildKeyframePreset } from "./types";

const STORAGE_KEY = "video-editor.keyframe-presets";

// Presets are a reusable animation library, independent of any one project, so
// they persist in localStorage rather than in the project file.
function loadPresets(): KeyframePreset[] {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as KeyframePreset[]) : [];
  } catch {
    return [];
  }
}

export function useKeyframePresets() {
  const [userPresets, setUserPresets] = useState<KeyframePreset[]>(() => loadPresets());

  useEffect(() => {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(userPresets));
  }, [userPresets]);

  const savePreset = useCallback((name: string, segment: Segment) => {
    const preset = buildKeyframePreset(segment, name);
    if (!preset) return null;
    setUserPresets((list) => [...list, preset]);
    return preset;
  }, []);

  const deletePreset = useCallback((id: string) => {
    setUserPresets((list) => list.filter((p) => p.id !== id));
  }, []);

  const presets = [...BUILTIN_KEYFRAME_PRESETS, ...userPresets];
  return { presets, savePreset, deletePreset };
}
