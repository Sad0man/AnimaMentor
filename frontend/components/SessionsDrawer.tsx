"use client";

import { useEffect, useState } from "react";
import { getSessions, FetchedSession } from "@/lib/getSessions";
import { AnimationScript } from "@/lib/types";

interface Props {
  open:          boolean;
  onClose:       () => void;
  onLoadSession: (script: AnimationScript, question: string, videoUrl?: string, subject?: string) => void;
}

function fmt(date: Date): string {
  return date.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
}

export function SessionsDrawer({ open, onClose, onLoadSession }: Props) {
  const [sessions,  setSessions]  = useState<FetchedSession[]>([]);
  const [loading,   setLoading]   = useState(false);
  const [refreshed, setRefreshed] = useState(false);

  // Reset refreshed state when drawer closes so it re-fetches on next open
  useEffect(() => {
    if (!open) setRefreshed(false);
  }, [open]);

  useEffect(() => {
    if (!open || refreshed) return;
    setLoading(true);
    getSessions().then((data) => {
      setSessions(data);
      setLoading(false);
      setRefreshed(true);
    });
  }, [open, refreshed]);

  const handleLoad = (s: FetchedSession) => {
    const script: AnimationScript = { explanation: s.explanation, steps: s.steps };
    onLoadSession(script, s.question, s.videoUrl, s.subject);
    onClose();
  };

  return (
    <>
      {/* Backdrop */}
      <div
        className="fixed inset-0 z-40 transition-opacity duration-200"
        style={{
          backgroundColor: "rgba(0,0,0,0.35)",
          opacity: open ? 1 : 0,
          pointerEvents: open ? "auto" : "none",
        }}
        onClick={onClose}
      />

      {/* Drawer */}
      <div
        className="fixed top-0 right-0 h-full z-50 flex flex-col"
        style={{
          width: 380,
          backgroundColor: "#FFFAF5",
          boxShadow: "-4px 0 32px rgba(0,0,0,0.10)",
          transform: open ? "translateX(0)" : "translateX(100%)",
          transition: "transform 0.25s ease",
        }}
      >
        {/* Header */}
        <div
          className="px-5 py-4 flex items-center justify-between shrink-0"
          style={{ backgroundColor: "var(--brown-dark)" }}
        >
          <div>
            <p className="font-black text-sm" style={{ color: "#D4A574" }}>Saved Sessions</p>
            <p className="text-xs font-semibold" style={{ color: "#A08070" }}>
              {sessions.length} saved · click to replay
            </p>
          </div>
          <div className="flex items-center gap-3">
            <button
              onClick={() => setRefreshed(false)}
              className="transition-colors"
              style={{ color: "#A08070" }}
              title="Refresh"
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                <path d="M23 4v6h-6" /><path d="M1 20v-6h6" />
                <path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15" />
              </svg>
            </button>
            <button onClick={onClose} style={{ color: "#A08070" }} aria-label="Close">
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round">
                <line x1="18" y1="6" x2="6" y2="18" /><line x1="6" y1="6" x2="18" y2="18" />
              </svg>
            </button>
          </div>
        </div>

        {/* Accent strip */}
        <div style={{ backgroundColor: "var(--accent)", height: 3, flexShrink: 0 }} />

        {/* Body */}
        <div className="flex-1 overflow-y-auto px-4 py-4 space-y-3">
          {loading && (
            <div className="flex flex-col items-center gap-3 py-16">
              <div
                className="w-8 h-8 rounded-full border-4 border-t-transparent animate-spin"
                style={{ borderColor: "var(--border)", borderTopColor: "var(--accent)" }}
              />
              <p className="text-xs font-bold" style={{ color: "var(--text-muted)" }}>Loading sessions…</p>
            </div>
          )}

          {!loading && sessions.length === 0 && (
            <div className="flex flex-col items-center gap-3 py-16">
              <div
                className="w-14 h-14 rounded-2xl flex items-center justify-center"
                style={{ backgroundColor: "var(--brown-light)" }}
              >
                <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="var(--brown-mid)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
                  <polyline points="14 2 14 8 20 8" />
                </svg>
              </div>
              <p className="text-sm font-bold" style={{ color: "var(--text-muted)" }}>No sessions saved yet</p>
            </div>
          )}

          {!loading && sessions.map((s) => (
            <div
              key={s.id}
              className="rounded-2xl border p-4 cursor-pointer transition-all hover:shadow-md hover:-translate-y-0.5"
              style={{ backgroundColor: "#fff", borderColor: "var(--border)" }}
              onClick={() => handleLoad(s)}
            >
              <div className="flex items-center gap-2 mb-2">
                <span
                  className="text-[10px] font-extrabold uppercase px-1.5 py-0.5 rounded-md shrink-0"
                  style={{ backgroundColor: "var(--accent-light)", color: "var(--accent)" }}
                >
                  {s.subject}
                </span>
                <p
                  className="text-sm font-bold leading-snug line-clamp-1"
                  style={{ color: "var(--brown-dark)" }}
                >
                  {s.question}
                </p>
              </div>
              <p
                className="text-xs font-semibold leading-relaxed line-clamp-2 mb-3"
                style={{ color: "var(--text-muted)" }}
              >
                {s.explanation}
              </p>
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <span className="text-xs font-semibold" style={{ color: "var(--text-muted)" }}>
                    {s.steps.length} steps
                  </span>
                  {s.videoUrl && (
                    <span
                      className="text-xs font-bold px-1.5 py-0.5 rounded-md"
                      style={{ backgroundColor: "var(--accent-light)", color: "var(--accent)" }}
                    >
                      polished
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-2">
                  <span className="text-xs font-semibold" style={{ color: "var(--text-muted)" }}>
                    {fmt(s.createdAt)}
                  </span>
                  <div
                    className="w-7 h-7 rounded-xl flex items-center justify-center"
                    style={{ backgroundColor: "var(--brown-dark)" }}
                  >
                    <svg width="12" height="12" viewBox="0 0 24 24" fill="#D4A574">
                      <polygon points="5 3 19 12 5 21 5 3" />
                    </svg>
                  </div>
                </div>
              </div>
            </div>
          ))}
        </div>
      </div>
    </>
  );
}
