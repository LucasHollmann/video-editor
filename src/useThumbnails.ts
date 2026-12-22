import { useEffect, useRef, useState } from "react";
import { convertFileSrc } from "@tauri-apps/api/core";
import type { Asset } from "./types";

const THUMB_WIDTH = 160;
const THUMB_HEIGHT = 90;

function generateVideoThumbnail(sourcePath: string): Promise<string | null> {
  return new Promise((resolve) => {
    const video = document.createElement("video");
    video.muted = true;
    video.preload = "metadata";
    video.src = convertFileSrc(sourcePath);

    const cleanup = () => {
      video.src = "";
    };

    video.addEventListener("loadedmetadata", () => {
      video.currentTime = Math.min(1, video.duration * 0.1 || 0);
    });

    video.addEventListener("seeked", () => {
      try {
        const canvas = document.createElement("canvas");
        canvas.width = THUMB_WIDTH;
        canvas.height = THUMB_HEIGHT;
        const ctx = canvas.getContext("2d");
        if (!ctx) {
          cleanup();
          resolve(null);
          return;
        }
        ctx.drawImage(video, 0, 0, THUMB_WIDTH, THUMB_HEIGHT);
        const dataUrl = canvas.toDataURL("image/jpeg", 0.6);
        cleanup();
        resolve(dataUrl);
      } catch {
        cleanup();
        resolve(null);
      }
    });

    video.addEventListener("error", () => {
      cleanup();
      resolve(null);
    });
  });
}

// Caches one thumbnail per asset (image assets resolve immediately via
// convertFileSrc; video assets grab a frame ~10% into the clip via an
// offscreen <video>+<canvas>). Audio assets never get an entry.
export function useThumbnails(assets: Asset[]): Record<string, string> {
  const [thumbs, setThumbs] = useState<Record<string, string>>({});
  const startedRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    for (const asset of assets) {
      if (startedRef.current.has(asset.id)) continue;
      startedRef.current.add(asset.id);

      if (asset.kind === "image") {
        setThumbs((prev) => ({ ...prev, [asset.id]: convertFileSrc(asset.sourcePath) }));
      } else if (asset.kind === "video") {
        generateVideoThumbnail(asset.sourcePath).then((dataUrl) => {
          if (dataUrl) {
            setThumbs((prev) => ({ ...prev, [asset.id]: dataUrl }));
          } else {
            // Let a later effect run (e.g. another asset added/removed) retry
            // this one instead of giving up on it for the rest of the session.
            startedRef.current.delete(asset.id);
          }
        });
      }
    }
  }, [assets]);

  return thumbs;
}
