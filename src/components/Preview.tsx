import { useEffect, useRef, useState } from "react";
import { convertFileSrc } from "@tauri-apps/api/core";
import {
  type Asset,
  type SegmentAtTime,
  type Track,
  activeSegmentAt,
  resolveTextContent,
  resolveTransform,
  resolveVolume,
  totalDuration,
  trackAudible,
} from "../types";

interface Props {
  tracks: Track[];
  assets: Asset[];
  projectWidth: number;
  projectHeight: number;
  playhead: number;
  seekVersion: number;
  isPlaying: boolean;
  onPlayheadChange: (time: number, fromPlayback?: boolean) => void;
  onPlayingChange: (playing: boolean) => void;
}

interface LayerProps {
  at: SegmentAtTime | null;
  asset: Asset | null;
  isPlaying: boolean;
  seekVersion: number;
  zIndex: number;
  projectWidth: number;
  projectHeight: number;
  audible: boolean;
  canvasScale: number;
}

function Layer({ at, asset, isPlaying, seekVersion, zIndex, projectWidth, projectHeight, audible, canvasScale }: LayerProps) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const audioRef = useRef<HTMLAudioElement>(null);
  const loadedSrcRef = useRef<string | null>(null);

  const kind = at?.segment.kind ?? null;

  // Explicit resync: fires when the active segment changes or on a manual seek/edit (seekVersion bump).
  useEffect(() => {
    const video = videoRef.current;
    const audio = audioRef.current;
    if (kind !== "video" && video) video.pause();
    if (kind !== "audio" && audio) audio.pause();
    if (!at || !asset || (kind !== "video" && kind !== "audio")) return;

    const mediaEl = kind === "video" ? video : audio;
    if (!mediaEl) return;
    const url = convertFileSrc(asset.sourcePath);
    // at.localTime is timeline-local; speed compresses/stretches source time
    // relative to it, the same relationship segmentDuration() assumes.
    const targetTime = at.segment.inPoint + at.localTime * (at.segment.speed || 1);
    if (loadedSrcRef.current !== url) {
      loadedSrcRef.current = url;
      mediaEl.src = url;
      const onLoaded = () => {
        mediaEl.currentTime = targetTime;
        if (isPlaying) mediaEl.play().catch(() => {});
        mediaEl.removeEventListener("loadedmetadata", onLoaded);
      };
      mediaEl.addEventListener("loadedmetadata", onLoaded);
    } else {
      mediaEl.currentTime = targetTime;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [at?.segment.id, seekVersion]);

  useEffect(() => {
    const mediaEl = kind === "video" ? videoRef.current : kind === "audio" ? audioRef.current : null;
    if (!mediaEl) return;
    if (isPlaying) mediaEl.play().catch(() => {});
    else mediaEl.pause();
  }, [isPlaying, kind]);

  const speed = at?.segment.speed || 1;
  useEffect(() => {
    const mediaEl = kind === "video" ? videoRef.current : kind === "audio" ? audioRef.current : null;
    if (mediaEl) mediaEl.playbackRate = speed;
  }, [kind, speed]);

  const resolvedVolume = (at ? resolveVolume(at.segment, at.localTime) : 1) * (audible ? 1 : 0);

  useEffect(() => {
    const mediaEl = kind === "video" ? videoRef.current : kind === "audio" ? audioRef.current : null;
    if (mediaEl) mediaEl.volume = Math.min(1, Math.max(0, resolvedVolume));
  }, [kind, resolvedVolume]);

  const transform = at ? resolveTransform(at.segment, at.localTime) : null;
  const style = transform
    ? {
        left: `${(transform.x / projectWidth) * 100}%`,
        top: `${(transform.y / projectHeight) * 100}%`,
        width: `${(transform.width / projectWidth) * 100}%`,
        height: `${(transform.height / projectHeight) * 100}%`,
        opacity: transform.opacity,
        transform: `rotate(${transform.rotation}deg)`,
        zIndex,
      }
    : undefined;

  const showVideo = kind === "video";
  const text = at?.segment.text;
  const textContent = at && text ? resolveTextContent(at.segment, at.localTime) : "";

  return (
    <>
      <video ref={videoRef} className="preview-layer" style={{ ...style, display: showVideo ? "block" : "none" }} />
      <audio ref={audioRef} style={{ display: "none" }} />
      {at && asset && kind === "image" && <img src={convertFileSrc(asset.sourcePath)} className="preview-layer" style={style} />}
      {at && kind === "text" && text && (
        <div className="preview-layer preview-text-layer" style={style}>
          <div
            className="preview-text-content"
            style={{
              color: text.color,
              fontSize: `${Math.max(1, text.fontSize * canvasScale)}px`,
              textAlign: text.align,
              backgroundColor: text.backgroundColor,
            }}
          >
            {textContent}
          </div>
        </div>
      )}
    </>
  );
}

export function Preview({
  tracks,
  assets,
  projectWidth,
  projectHeight,
  playhead,
  seekVersion,
  isPlaying,
  onPlayheadChange,
  onPlayingChange,
}: Props) {
  const rafRef = useRef<number | null>(null);
  const lastFrameRef = useRef<number | null>(null);
  const playheadRef = useRef(playhead);
  playheadRef.current = playhead;
  const canvasRef = useRef<HTMLDivElement>(null);
  const [canvasScale, setCanvasScale] = useState(1);

  const duration = totalDuration(tracks);

  // Text font size is authored in project-pixel units (like Transform.width);
  // translating that to real on-screen CSS pixels needs the canvas's actual
  // rendered size, which varies with window size and isn't derivable from CSS
  // alone (the canvas is width/height-constrained by its flex container).
  useEffect(() => {
    const el = canvasRef.current;
    if (!el) return;
    const observer = new ResizeObserver((entries) => {
      const width = entries[0]?.contentRect.width;
      if (width) setCanvasScale(width / projectWidth);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [projectWidth]);

  // Drives the playhead at wall-clock speed while playing; individual media elements
  // play natively in parallel and stay in sync without being polled every frame.
  useEffect(() => {
    if (!isPlaying) {
      lastFrameRef.current = null;
      return;
    }
    function tick(now: number) {
      if (lastFrameRef.current == null) lastFrameRef.current = now;
      const dt = (now - lastFrameRef.current) / 1000;
      lastFrameRef.current = now;
      const next = playheadRef.current + dt;
      if (next >= duration) {
        onPlayheadChange(duration, true);
        onPlayingChange(false);
        return;
      }
      onPlayheadChange(next, true);
      rafRef.current = requestAnimationFrame(tick);
    }
    rafRef.current = requestAnimationFrame(tick);
    return () => {
      if (rafRef.current != null) cancelAnimationFrame(rafRef.current);
    };
  }, [isPlaying, duration, onPlayheadChange, onPlayingChange]);

  const hasContent = tracks.some((t) => t.segments.length > 0);

  return (
    <div className="preview">
      <div ref={canvasRef} className="preview-canvas" style={{ aspectRatio: `${projectWidth} / ${projectHeight}` }}>
        {tracks.map((track, i) => {
          const at = activeSegmentAt(track.segments, playhead);
          const asset = at ? (assets.find((a) => a.id === at.segment.assetId) ?? null) : null;
          return (
            <Layer
              key={track.id}
              at={at}
              asset={asset}
              isPlaying={isPlaying}
              seekVersion={seekVersion}
              zIndex={tracks.length - i}
              projectWidth={projectWidth}
              projectHeight={projectHeight}
              audible={trackAudible(tracks, track)}
              canvasScale={canvasScale}
            />
          );
        })}
        {!hasContent && <div className="preview-empty">Arraste um asset para a timeline para começar</div>}
      </div>
    </div>
  );
}
