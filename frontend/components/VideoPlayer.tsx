"use client";

import { useRef, useState, forwardRef, useImperativeHandle, useEffect, useCallback } from "react";

const API_BASE = process.env.NEXT_PUBLIC_API_URL || "http://localhost:8000";

export interface VideoPlayerRef {
  captureFrame: () => Promise<string | null>;
  getVideoContext: () => string | null;
  isYouTube: () => boolean;
  hasSource: () => boolean;
}

// ─── YouTube helpers ───────────────────────────────────────────────────────────

function extractYouTubeId(url: string): string | null {
  const match = url.match(
    /(?:youtube\.com\/watch\?v=|youtu\.be\/|youtube\.com\/embed\/|youtube\.com\/shorts\/)([^&?/\s]{11})/
  );
  return match ? match[1] : null;
}

async function fetchVideoMeta(videoId: string): Promise<{ title: string; author: string } | null> {
  try {
    const res = await fetch(
      `https://www.youtube.com/oembed?url=https://www.youtube.com/watch?v=${videoId}&format=json`
    );
    if (!res.ok) return null;
    const data = await res.json();
    return { title: data.title ?? "", author: data.author_name ?? "" };
  } catch {
    return null;
  }
}

/** Ask the backend to extract a frame from any video URL at the given time. */
async function fetchUrlFrame(url: string, timestamp: number): Promise<string | null> {
  try {
    const res = await fetch(`${API_BASE}/api/url-frame`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url, timestamp }),
    });
    if (!res.ok) return null;
    const data = await res.json();
    return data.frame_b64 ?? null;
  } catch {
    return null;
  }
}

/** Ask the backend to extract a frame from the YouTube video at the given time. */
async function fetchYtFrame(videoId: string, timestamp: number): Promise<string | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 100_000); // 100s timeout
  try {
    const res = await fetch(`${API_BASE}/api/yt-frame`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ video_id: videoId, timestamp }),
      signal: controller.signal,
    });
    clearTimeout(timer);
    if (!res.ok) return null;
    const data = await res.json();
    return data.frame_b64 ?? null;
  } catch {
    clearTimeout(timer);
    return null;
  }
}

// ─── Load YouTube IFrame API ──────────────────────────────────────────────────

let ytApiReady = false;
const ytApiCallbacks: (() => void)[] = [];

function ensureYtApi(): Promise<void> {
  if (ytApiReady) return Promise.resolve();
  return new Promise((resolve) => {
    ytApiCallbacks.push(resolve);
    if (typeof window !== "undefined" && !document.getElementById("yt-iframe-api")) {
      const tag = document.createElement("script");
      tag.id = "yt-iframe-api";
      tag.src = "https://www.youtube.com/iframe_api";
      document.head.appendChild(tag);
      (window as unknown as Record<string, unknown>).onYouTubeIframeAPIReady = () => {
        ytApiReady = true;
        ytApiCallbacks.forEach((cb) => cb());
        ytApiCallbacks.length = 0;
      };
    }
  });
}

let ytDivCounter = 0;

// ─── Component ────────────────────────────────────────────────────────────────

type SourceType = "file" | "youtube" | "direct";

interface Source {
  type: SourceType;
  url: string;
  youtubeId?: string;
}

export const VideoPlayer = forwardRef<VideoPlayerRef>((_, ref) => {
  const videoRef  = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const ytPlayerRef = useRef<YT.Player | null>(null);
  const sourceRef = useRef<Source | null>(null);
  const [source,   setSource]   = useState<Source | null>(null);
  const [urlInput, setUrlInput] = useState("");
  const [ytDivId]  = useState(() => `yt-player-${++ytDivCounter}`);
  const videoMeta = useRef<{ title: string; author: string } | null>(null);

  const destroyYtPlayerSafely = useCallback(() => {
    const p = ytPlayerRef.current as (YT.Player & { getIframe?: () => HTMLIFrameElement }) | null;
    if (!p) return;
    ytPlayerRef.current = null;

    try { p.stopVideo?.(); } catch { /* ignore */ }

    try {
      const iframe = p.getIframe?.();
      if (iframe && iframe.parentNode) {
        p.destroy();
      }
    } catch {
      // Ignore teardown races when React already removed the YouTube host node.
    }
  }, []);

  // Keep sourceRef in sync
  useEffect(() => { sourceRef.current = source; }, [source]);

  // Build / destroy YouTube player when source changes
  useEffect(() => {
    if (source?.type !== "youtube" || !source.youtubeId) return;
    const videoId = source.youtubeId;

    let player: YT.Player | null = null;
    let destroyed = false;

    ensureYtApi().then(() => {
      if (destroyed) return;
      const el = document.getElementById(ytDivId);
      if (!el) return;
      player = new YT.Player(ytDivId, {
        videoId,
        playerVars: { rel: 0, modestbranding: 1 },
        width: "100%",
        height: "100%",
      });
      ytPlayerRef.current = player;
    });

    return () => {
      destroyed = true;
      // Avoid removeChild races when the host div has already been removed.
      const host = typeof document !== "undefined" ? document.getElementById(ytDivId) : null;
      if (player && host) {
        try {
          const iframe = (player as YT.Player & { getIframe?: () => HTMLIFrameElement }).getIframe?.();
          if (iframe && iframe.parentNode) {
            player.destroy();
          }
        } catch {
          /* ignore */
        }
      }
      if (ytPlayerRef.current === player) {
        ytPlayerRef.current = null;
      }
    };
  }, [source, ytDivId]);

  const getYtTime = useCallback((): number => {
    try {
      const t = ytPlayerRef.current?.getCurrentTime?.() ?? 0;
      console.log("[VideoPlayer] YouTube currentTime:", t);
      return t;
    } catch {
      return 0;
    }
  }, []);

  useImperativeHandle(ref, () => ({
    hasSource: () => sourceRef.current !== null,
    isYouTube: () => sourceRef.current?.type === "youtube",
    getVideoContext: () => {
      if (!videoMeta.current) return null;
      const { title, author } = videoMeta.current;
      return `Title: ${title}\nChannel: ${author}`;
    },
    captureFrame: async () => {
      const src = sourceRef.current;
      if (!src) return null;

      // YouTube: grab exact frame via backend (yt-dlp + ffmpeg)
      if (src.type === "youtube" && src.youtubeId) {
        const t = getYtTime();
        console.log("[VideoPlayer] Capturing YT frame at", t, "for", src.youtubeId);
        return await fetchYtFrame(src.youtubeId, t);
      }

      // File / direct URL: try canvas first, fall back to backend ffmpeg
      const video  = videoRef.current;
      const canvas = canvasRef.current;
      const currentTime = video?.currentTime ?? 0;

      if (video && canvas && video.readyState >= 2) {
        try {
          canvas.width  = video.videoWidth;
          canvas.height = video.videoHeight;
          const ctx = canvas.getContext("2d");
          if (ctx) {
            ctx.drawImage(video, 0, 0);
            const b64 = canvas.toDataURL("image/jpeg", 0.8).split(",")[1];
            console.log("[VideoPlayer] Canvas capture succeeded");
            return b64;
          }
        } catch (err) {
          console.warn("[VideoPlayer] Canvas capture failed (CORS), falling back to backend:", err);
        }
      }

      // Fallback: ask backend to grab the frame via ffmpeg (works for any URL)
      if (src.type === "direct") {
        console.log("[VideoPlayer] Using backend ffmpeg for direct URL at t=", currentTime);
        return await fetchUrlFrame(src.url, currentTime);
      }

      console.warn("[VideoPlayer] No capture method available");
      return null;
    },
  }), [getYtTime]);

  const loadFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      destroyYtPlayerSafely();
      setSource({ type: "file", url: URL.createObjectURL(file) });
    }
  };

  const loadUrl = () => {
    const url = urlInput.trim();
    if (!url) return;
    destroyYtPlayerSafely();
    const ytId = extractYouTubeId(url);
    if (ytId) {
      setSource({ type: "youtube", url, youtubeId: ytId });
      fetchVideoMeta(ytId).then((meta) => { videoMeta.current = meta; });
    } else {
      setSource({ type: "direct", url });
      videoMeta.current = null;
    }
    setUrlInput("");
  };

  const handleChangeSource = () => {
    destroyYtPlayerSafely();
    setSource(null);
    videoMeta.current = null;
  };

  // ── Empty state ──────────────────────────────────────────────────────────────
  if (!source) {
    return (
      <div
        style={{ borderColor: "var(--card-border)", backgroundColor: "var(--surface-soft)" }}
        className="border-2 border-dashed rounded-2xl p-10 flex flex-col items-center gap-5 min-h-[320px] justify-center"
      >
        <div
          style={{ backgroundColor: "var(--accent-light)", color: "var(--accent)" }}
          className="w-16 h-16 rounded-2xl flex items-center justify-center micro-float"
        >
          <svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <polygon points="23 7 16 12 23 17 23 7" />
            <rect x="1" y="5" width="15" height="14" rx="2" ry="2" />
          </svg>
        </div>

        <p style={{ color: "var(--text-muted)" }} className="font-bold text-sm text-center">
          Paste a link to start learning
        </p>

        <div className="flex gap-2.5 w-full max-w-sm">
          <input
            type="text"
            placeholder="YouTube or direct video URL"
            value={urlInput}
            onChange={(e) => setUrlInput(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && loadUrl()}
            style={{ borderColor: "var(--card-border)", backgroundColor: "var(--surface-elevated)", color: "var(--text)" }}
            className="flex-1 border-2 rounded-xl px-4 py-3 text-sm font-semibold placeholder-stone-300 focus:outline-none micro-focus"
          />
          <button
            onClick={loadUrl}
            style={{ backgroundColor: "var(--accent)", color: "#fff", boxShadow: "0 2px 8px rgba(43,165,176,0.3)" }}
            className="btn-press px-5 py-3 rounded-xl text-sm font-extrabold micro-glow"
          >
            Load
          </button>
        </div>

        <div className="flex items-center gap-3 w-full max-w-xs">
          <div className="h-px flex-1" style={{ backgroundColor: "var(--border)" }} />
          <span style={{ color: "var(--text-muted)" }} className="text-xs font-bold">or upload a file</span>
          <div className="h-px flex-1" style={{ backgroundColor: "var(--border)" }} />
        </div>

        <label
          style={{ backgroundColor: "var(--gold)", color: "var(--gold-dark)", boxShadow: "0 2px 8px rgba(245,197,66,0.3)" }}
          className="btn-press cursor-pointer px-6 py-3 rounded-xl text-sm font-extrabold"
        >
          Upload Video File
          <input type="file" accept="video/*" className="hidden" onChange={loadFile} />
        </label>

        <p style={{ color: "var(--text-muted)", opacity: 0.6 }} className="text-xs font-semibold text-center">
          Supports YouTube links and direct MP4 / video URLs
        </p>
      </div>
    );
  }

  // ── YouTube embed (IFrame API) ────────────────────────────────────────────────
  if (source.type === "youtube" && source.youtubeId) {
    return (
      <div>
        <div className="relative rounded-2xl overflow-hidden bg-black" style={{ aspectRatio: "16/9" }}>
          <div id={ytDivId} className="w-full h-full" />
          <button
            onClick={handleChangeSource}
            style={{ backgroundColor: "rgba(255,255,255,0.92)", color: "var(--accent)" }}
            className="btn-press absolute top-3 right-3 px-3 py-1 rounded-lg text-xs font-bold shadow z-10"
          >
            Change
          </button>
        </div>
      </div>
    );
  }

  // ── Direct / file video ──────────────────────────────────────────────────────
  return (
    <div className="relative rounded-2xl overflow-hidden bg-black">
      <video
        ref={videoRef}
        src={source.url}
        controls
        crossOrigin="anonymous"
        className="w-full rounded-2xl"
        style={{ maxHeight: 360 }}
      />
      <button
        onClick={handleChangeSource}
        style={{ backgroundColor: "rgba(255,255,255,0.92)", color: "var(--brown)" }}
        className="btn-press absolute top-3 right-3 px-3 py-1 rounded-lg text-xs font-bold"
      >
        Change
      </button>
      <canvas ref={canvasRef} className="hidden" />
    </div>
  );
});

VideoPlayer.displayName = "VideoPlayer";
