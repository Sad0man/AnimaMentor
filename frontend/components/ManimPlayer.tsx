"use client";

import { useRef, useState } from "react";

interface Props {
  status:    "idle" | "rendering" | "done" | "failed";
  url:       string | null;
  error:     string | null;
  progress?: string | null;
}

const API_BASE = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:8000";
const SPEEDS = [0.75, 1, 1.25, 1.5, 2];

function stageIndex(progress: string | null | undefined): number {
  if (!progress) return 0;
  const lower = progress.toLowerCase();
  if (lower.includes("rendering video") || lower.includes("rendering with") || lower.includes("fixing code") || lower.includes("standard"))
    return 2;
  if (lower.includes("synth") || lower.includes("audio"))
    return 1;
  return 0;
}

const STAGE_LABELS = [
  "Generating script",
  "Synthesising audio",
  "Rendering video",
];

export function ManimPlayer({ status, url, error, progress }: Props) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [speed, setSpeed] = useState(1);

  const cycleSpeed = () => {
    const idx = SPEEDS.indexOf(speed);
    const next = SPEEDS[(idx + 1) % SPEEDS.length];
    setSpeed(next);
    if (videoRef.current) videoRef.current.playbackRate = next;
  };

  if (status === "rendering") {
    const currentStage = stageIndex(progress);
    const pct = Math.min(95, ((currentStage + 0.5) / STAGE_LABELS.length) * 100);

    return (
      <div className="flex flex-col items-center gap-5 py-12 px-6" style={{ backgroundColor: "var(--cream)" }}>
        {/* Icon */}
        <div
          className="w-14 h-14 rounded-2xl flex items-center justify-center"
          style={{ backgroundColor: "var(--brown-dark)" }}
        >
          <div className="flex gap-1.5">
            {[0, 1, 2].map((i) => (
              <div
                key={i}
                className="w-2 h-2 rounded-full animate-bounce"
                style={{ backgroundColor: "#D4A574", animationDelay: `${i * 0.15}s` }}
              />
            ))}
          </div>
        </div>

        {/* Current progress message */}
        <p className="text-sm font-extrabold" style={{ color: "var(--brown-dark)" }}>
          {progress || "Starting render pipeline…"}
        </p>

        {/* Progress bar */}
        <div className="w-full max-w-xs">
          <div
            className="h-2 rounded-full overflow-hidden"
            style={{ backgroundColor: "var(--brown-light)" }}
          >
            <div
              className="h-full rounded-full"
              style={{
                width: `${pct}%`,
                backgroundColor: "var(--accent)",
                transition: "width 0.8s ease-in-out",
              }}
            />
          </div>
        </div>

        {/* Stage steps */}
        <div className="flex flex-col gap-1.5 w-full max-w-xs">
          {STAGE_LABELS.map((label, i) => {
            const done = i < currentStage;
            const active = i === currentStage;
            return (
              <div key={i} className="flex items-center gap-2.5">
                <div
                  className="w-5 h-5 rounded-full flex items-center justify-center text-xs font-black shrink-0"
                  style={{
                    backgroundColor: done ? "var(--accent)" : active ? "var(--brown-dark)" : "var(--brown-light)",
                    color: done ? "#fff" : active ? "#D4A574" : "var(--text-muted)",
                  }}
                >
                  {done ? "✓" : i + 1}
                </div>
                <span
                  className="text-xs font-bold"
                  style={{
                    color: done ? "var(--accent)" : active ? "var(--brown-dark)" : "var(--text-muted)",
                    opacity: done || active ? 1 : 0.5,
                  }}
                >
                  {label}
                </span>
                {active && (
                  <span className="flex gap-0.5 ml-auto">
                    {[0, 1, 2].map((j) => (
                      <span
                        key={j}
                        className="w-1 h-1 rounded-full animate-bounce"
                        style={{ backgroundColor: "var(--accent)", animationDelay: `${j * 0.12}s` }}
                      />
                    ))}
                  </span>
                )}
              </div>
            );
          })}
        </div>

        <p className="text-xs font-semibold text-center mt-1" style={{ color: "var(--text-muted)", opacity: 0.6 }}>
          Usually takes 30–60 seconds
        </p>
      </div>
    );
  }

  if (status === "done" && url) {
    const fullUrl = `${API_BASE}${url}?t=${Date.now()}`;
    return (
      <div className="relative">
        <video
          ref={videoRef}
          key={url}
          src={fullUrl}
          controls
          className="w-full"
          style={{ maxHeight: 480, backgroundColor: "#1A0F0A", display: "block" }}
          onLoadedMetadata={() => {
            if (videoRef.current) videoRef.current.playbackRate = speed;
          }}
        />
        {/* Speed badge — top-left overlay */}
        <button
          onClick={cycleSpeed}
          className="absolute top-3 left-3 h-7 px-2.5 rounded-lg text-xs font-black transition-all"
          style={{
            backgroundColor: "rgba(0,0,0,0.6)",
            color: speed === 1 ? "#D4A574" : "#C47A5A",
            backdropFilter: "blur(4px)",
          }}
        >
          {speed}x
        </button>
      </div>
    );
  }

  if (status === "failed") {
    return (
      <div className="px-6 py-8 flex flex-col gap-2">
        <p className="text-sm font-extrabold text-red-500">Render failed</p>
        <p className="text-xs font-semibold text-stone-500 break-words">{error}</p>
      </div>
    );
  }

  return null;
}
