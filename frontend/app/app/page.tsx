"use client";

import Link from "next/link";

const CATEGORIES = [
  {
    name: "Math",
    emoji: "\uD83D\uDCD0",
    href: "/app/math",
    description: "Step-by-step animated math explanations",
    color: "var(--accent)",
    bg: "var(--accent-light)",
  },
  {
    name: "Physics",
    emoji: "\u269B\uFE0F",
    href: "/app/physics",
    description: "Free body diagrams, circuits & waves",
    color: "#8B5CF6",
    bg: "#EDE9FE",
  },
  {
    name: "Algorithms",
    emoji: "\uD83E\uDDE9",
    href: "/app/algo",
    description: "Visualize code execution step by step",
    color: "#059669",
    bg: "#D1FAE5",
  },
  {
    name: "Coding",
    emoji: "\uD83D\uDCBB",
    href: "/app/coding",
    description: "Learn, compile, run & debug code with AI",
    color: "#DC2626",
    bg: "#FEE2E2",
  },
] as const;

export default function CategoryPicker() {
  return (
    <div className="flex flex-col items-center pt-12 pb-8 micro-fade-in">
      <h2 className="text-3xl font-black leading-tight text-center" style={{ color: "var(--text)" }}>
        What do you want to{" "}
        <span style={{ color: "var(--accent)" }}>learn</span> today?
      </h2>
      <p className="mt-3 text-sm font-semibold text-center" style={{ color: "var(--text-muted)" }}>
        Pick a subject to get started with animated AI explanations
      </p>

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-5 mt-10 w-full max-w-6xl">
        {CATEGORIES.map((cat, idx) => (
          <Link
            key={cat.name}
            href={cat.href}
            className="card-warm light-card p-6 flex flex-col items-center text-center gap-3 transition-all hover:scale-[1.03] hover:shadow-lg btn-press"
            style={{ animationDelay: `${idx * 0.18}s` }}
          >
            <div
              className="w-16 h-16 rounded-2xl flex items-center justify-center text-3xl"
              style={{ backgroundColor: cat.bg }}
            >
              {cat.emoji}
            </div>
            <h3 className="text-base font-extrabold" style={{ color: cat.color }}>
              {cat.name}
            </h3>
            <p className="text-xs font-semibold leading-relaxed" style={{ color: "var(--text-muted)" }}>
              {cat.description}
            </p>
          </Link>
        ))}
      </div>
    </div>
  );
}
