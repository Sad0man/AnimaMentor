"use client";

interface Props {
  stdout: string;
  stderr: string;
  compileOutput?: string;
  runtime?: string;
  memory?: string;
}

export function OutputConsole({ stdout, stderr, compileOutput, runtime, memory }: Props) {
  return (
    <div className="card-warm p-4">
      <div className="flex items-center justify-between mb-3">
        <p className="text-xs font-extrabold uppercase tracking-widest" style={{ color: "var(--text-muted)" }}>
          Output Console
        </p>
        <span className="text-[11px] font-bold" style={{ color: "var(--text-muted)" }}>
          Runtime: {runtime ?? "-"} | Memory: {memory ?? "-"}
        </span>
      </div>

      <div className="rounded-xl border-2 p-3 font-mono text-xs whitespace-pre-wrap min-h-24" style={{ borderColor: "var(--card-border)", backgroundColor: "#0F172A", color: "#E2E8F0" }}>
        {compileOutput
          ? `Compilation Error:\n${compileOutput}`
          : stderr
          ? `Runtime Error:\n${stderr}`
          : `Program Output:\n${stdout || "(no output)"}`}
      </div>
    </div>
  );
}
