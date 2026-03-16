"use client";

interface Props {
  title?: string;
  summary: string;
  bullets?: string[];
  codePreview?: string;
}

export function AIMentorPanel({ title = "AI Mentor Panel", summary, bullets = [], codePreview }: Props) {
  return (
    <div className="card-warm p-4">
      <p className="text-xs font-extrabold uppercase tracking-widest mb-3" style={{ color: "var(--text-muted)" }}>
        {title}
      </p>

      <p className="text-sm font-semibold leading-relaxed" style={{ color: "var(--text)" }}>
        {summary || "Run, fix, optimize, or visualize code to see AnimaMentor guidance here."}
      </p>

      {bullets.length > 0 && (
        <ul className="mt-3 space-y-1.5">
          {bullets.map((item, idx) => (
            <li key={`${idx}-${item.slice(0, 16)}`} className="text-sm font-semibold" style={{ color: "var(--text-muted)" }}>
              • {item}
            </li>
          ))}
        </ul>
      )}

      {codePreview && (
        <pre className="mt-3 rounded-xl border-2 p-3 text-xs overflow-x-auto" style={{ borderColor: "var(--card-border)", backgroundColor: "#0F172A", color: "#E2E8F0" }}>
          {codePreview}
        </pre>
      )}
    </div>
  );
}
