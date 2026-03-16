"use client";

import { useState } from "react";
import { SubjectPage } from "@/components/SubjectPage";
import CompilerView from "@/components/compiler/CompilerView";

const TABS = [
  { key: "learn", label: "Learn" },
  { key: "code", label: "Code" },
] as const;

type Tab = (typeof TABS)[number]["key"];

export default function CodingPage() {
  const [tab, setTab] = useState<Tab>("learn");

  return (
    <div className="space-y-0">
      {/* Tab bar */}
      <div className="flex gap-1 p-1 rounded-2xl mb-6" style={{ backgroundColor: "var(--brown-light)" }}>
        {TABS.map((t) => (
          <button
            key={t.key}
            onClick={() => setTab(t.key)}
            className="flex-1 text-sm font-extrabold py-2.5 rounded-xl transition-all"
            style={{
              backgroundColor: tab === t.key ? "var(--accent)" : "transparent",
              color: tab === t.key ? "#fff" : "var(--brown-mid)",
            }}
          >
            {t.label}
          </button>
        ))}
      </div>

      {/* Tab content */}
      <div style={{ display: tab === "learn" ? "contents" : "none" }}>
        <SubjectPage subject="Coding" />
      </div>
      <div style={{ display: tab === "code" ? "block" : "none" }}>
        <CompilerView />
      </div>
    </div>
  );
}
