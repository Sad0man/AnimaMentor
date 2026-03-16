"use client";

import { AnimationScript } from "@/lib/types";
import { AnimationCanvas } from "@/components/AnimationCanvas";

interface Props {
  script: AnimationScript | null;
  scriptKey: number;
}

export function ExecutionVisualizer({ script, scriptKey }: Props) {
  return (
    <div className="card-warm overflow-hidden">
      <div className="px-4 py-3" style={{ borderBottom: "2px solid var(--card-border)" }}>
        <p className="text-xs font-extrabold uppercase tracking-widest" style={{ color: "var(--text-muted)" }}>
          Execution Visualizer
        </p>
      </div>
      <AnimationCanvas script={script} scriptKey={scriptKey} streamDone={true} />
    </div>
  );
}
