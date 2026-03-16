"use client";

interface Props {
  value: string;
  onChange: (v: string) => void;
}

export function InputTerminal({ value, onChange }: Props) {
  return (
    <div className="card-warm p-4">
      <p className="text-xs font-extrabold uppercase tracking-widest mb-3" style={{ color: "var(--text-muted)" }}>
        Input Terminal (stdin)
      </p>
      <textarea
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder="Provide input lines here..."
        className="micro-focus w-full min-h-24 rounded-xl border-2 p-3 text-sm font-semibold"
        style={{
          borderColor: "var(--card-border)",
          color: "var(--text)",
          backgroundColor: "var(--surface-elevated)",
        }}
      />
    </div>
  );
}
