import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { Asset } from "./types";

const PEAK_COUNT = 400;

// Decoding happens in Rust (ffmpeg downsamples to mono 8kHz PCM before peaks
// are computed), so only a small array of floats crosses the IPC bridge —
// the original file, however large, is never read into the webview itself.
async function computePeaks(sourcePath: string): Promise<number[] | null> {
  try {
    return await invoke<number[]>("compute_waveform", { path: sourcePath, peakCount: PEAK_COUNT });
  } catch {
    return null;
  }
}

// One normalized peaks array (0..1, PEAK_COUNT samples spanning the whole
// asset) per video/audio asset, cached by asset id. Segment rendering slices
// into this array proportionally by inPoint/outPoint/duration.
export function useWaveforms(assets: Asset[]): Record<string, number[]> {
  const [waveforms, setWaveforms] = useState<Record<string, number[]>>({});
  const startedRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    for (const asset of assets) {
      if (asset.kind !== "audio" && asset.kind !== "video") continue;
      if (startedRef.current.has(asset.id)) continue;
      startedRef.current.add(asset.id);
      computePeaks(asset.sourcePath).then((peaks) => {
        if (peaks) {
          setWaveforms((prev) => ({ ...prev, [asset.id]: peaks }));
        } else {
          // Let a later effect run (e.g. another asset added/removed) retry
          // this one instead of giving up on it for the rest of the session.
          startedRef.current.delete(asset.id);
        }
      });
    }
  }, [assets]);

  return waveforms;
}
