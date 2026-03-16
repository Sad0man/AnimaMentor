"use client";

import Link from "next/link";
import { useEffect, useRef } from "react";

const features = [
  {
    icon: (
      <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="var(--accent)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <circle cx="12" cy="12" r="10" />
        <path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3" />
        <line x1="12" y1="17" x2="12.01" y2="17" />
      </svg>
    ),
    title: "Ask Any Question",
    desc: "Pause your lecture video and ask about anything on screen — from algebra to calculus.",
  },
  {
    icon: (
      <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="var(--accent)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <polygon points="5 3 19 12 5 21 5 3" />
      </svg>
    ),
    title: "Watch It Animate",
    desc: "See step-by-step animated explanations with graphs, number lines, and equations.",
  },
  {
    icon: (
      <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="var(--accent)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <path d="M12 2a4 4 0 0 0-4 4v2H6a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V10a2 2 0 0 0-2-2h-2V6a4 4 0 0 0-4-4z" />
        <circle cx="12" cy="15" r="2" />
      </svg>
    ),
    title: "AI-Powered Explanations",
    desc: "Powered by Gemini AI — get clear, grade-appropriate explanations in seconds.",
  },
];

const steps = [
  { num: "1", title: "Upload or Paste a Video", desc: "Drop in a lecture recording or paste a YouTube link." },
  { num: "2", title: "Ask Your Question", desc: "Type what you're stuck on — or snap a photo of the problem." },
  { num: "3", title: "Watch the Animation", desc: "AnimaMentor generates an animated, narrated walkthrough." },
];

export default function LandingPage() {
  const observerRef = useRef<IntersectionObserver | null>(null);

  useEffect(() => {
    observerRef.current = new IntersectionObserver(
      (entries) => {
        entries.forEach((e) => {
          if (e.isIntersecting) e.target.classList.add("micro-fade-in");
        });
      },
      { threshold: 0.15 }
    );
    document.querySelectorAll("[data-reveal]").forEach((el) => {
      (el as HTMLElement).style.opacity = "0";
      observerRef.current?.observe(el);
    });
    return () => observerRef.current?.disconnect();
  }, []);

  return (
    <div className="min-h-screen font-nunito" style={{ backgroundColor: "var(--bg)" }}>
      {/* ── Nav ──────────────────────────────────────────────────── */}
      <header className="px-6 py-5" style={{ backgroundColor: "#FFFFFF", borderBottom: "2px solid var(--card-border)" }}>
        <div className="max-w-5xl mx-auto flex items-center justify-between">
          <div className="flex items-center gap-3 group">
            <img src="/logo.svg" alt="AnimaMentor" className="w-10 h-10 rounded-2xl object-cover logo-spin" />
            <div>
              <h1 className="text-lg font-black tracking-tight logo-text-shimmer" style={{ color: "var(--brown-dark)" }}>
                AnimaMentor
              </h1>
              <p className="text-xs font-semibold -mt-0.5 logo-subtitle-slide" style={{ color: "var(--text-muted)" }}>
                AI Learning Buddy
              </p>
            </div>
          </div>
          <nav className="flex items-center gap-3">
            <Link
              href="/login"
              className="btn-press text-xs font-bold px-4 py-2 rounded-full transition-colors"
              style={{ color: "var(--brown-dark)" }}
            >
              Sign In
            </Link>
            <Link
              href="/signup"
              className="btn-press text-xs font-bold px-5 py-2 rounded-full transition-colors"
              style={{ backgroundColor: "var(--accent)", color: "#fff" }}
            >
              Get Started
            </Link>
          </nav>
        </div>
      </header>

      {/* ── Hero ─────────────────────────────────────────────────── */}
      <section className="max-w-5xl mx-auto px-4 pt-20 pb-16 text-center micro-fade-in">
        <div className="inline-block mb-6">
          <img
            src="/logo.svg"
            alt=""
            className="w-20 h-20 rounded-3xl mx-auto micro-float"
            style={{ boxShadow: "0 8px 30px -4px rgba(74,173,181,0.25)" }}
          />
        </div>
        <h2 className="text-5xl md:text-6xl font-black leading-tight" style={{ color: "var(--brown-dark)" }}>
          Learn by <span style={{ color: "var(--accent)" }}>Watching</span>
        </h2>
        <p className="mt-4 text-lg font-semibold max-w-xl mx-auto" style={{ color: "var(--text-muted)" }}>
          Upload your math video, ask a question, and watch an AI-animated explanation unfold step by step.
        </p>
        <div className="mt-8 flex items-center justify-center gap-4 flex-wrap">
          <Link
            href="/signup"
            className="btn-press micro-glow text-sm font-bold px-8 py-3 rounded-full transition-all"
            style={{ backgroundColor: "var(--accent)", color: "#fff" }}
          >
            Get Started — It&apos;s Free
          </Link>
          <Link
            href="/login"
            className="btn-press text-sm font-bold px-8 py-3 rounded-full transition-all"
            style={{ backgroundColor: "var(--brown-light)", color: "var(--brown-dark)" }}
          >
            Sign In
          </Link>
        </div>
      </section>

      {/* ── Features ─────────────────────────────────────────────── */}
      <section className="max-w-5xl mx-auto px-4 pb-20">
        <div className="grid grid-cols-1 md:grid-cols-3 gap-6" data-reveal>
          {features.map((f) => (
            <div key={f.title} className="card-warm p-8 text-center">
              <div
                className="w-14 h-14 rounded-2xl flex items-center justify-center mx-auto mb-4"
                style={{ backgroundColor: "var(--accent-light)" }}
              >
                {f.icon}
              </div>
              <h3 className="text-base font-extrabold mb-2" style={{ color: "var(--brown-dark)" }}>
                {f.title}
              </h3>
              <p className="text-sm font-semibold leading-relaxed" style={{ color: "var(--text-muted)" }}>
                {f.desc}
              </p>
            </div>
          ))}
        </div>
      </section>

      {/* ── How It Works ─────────────────────────────────────────── */}
      <section className="max-w-3xl mx-auto px-4 pb-24" data-reveal>
        <h3 className="text-2xl font-black text-center mb-10" style={{ color: "var(--brown-dark)" }}>
          How It Works
        </h3>
        <div className="space-y-6">
          {steps.map((s) => (
            <div key={s.num} className="flex items-start gap-5">
              <div
                className="w-10 h-10 rounded-xl flex items-center justify-center text-lg font-black shrink-0"
                style={{ backgroundColor: "var(--accent)", color: "#fff" }}
              >
                {s.num}
              </div>
              <div>
                <h4 className="text-sm font-extrabold mb-0.5" style={{ color: "var(--brown-dark)" }}>
                  {s.title}
                </h4>
                <p className="text-sm font-semibold" style={{ color: "var(--text-muted)" }}>
                  {s.desc}
                </p>
              </div>
            </div>
          ))}
        </div>
      </section>

      {/* ── Footer ───────────────────────────────────────────────── */}
      <footer className="pb-10">
        <p className="text-center text-xs font-semibold" style={{ color: "var(--text-muted)", opacity: 0.5 }}>
          AnimaMentor · Google Hackathon 2026
        </p>
      </footer>
    </div>
  );
}
