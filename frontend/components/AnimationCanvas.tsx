"use client";

import { useEffect, useRef, useState, useCallback } from "react";
import katex from "katex";
import { AnimationStep, AnimationScript, Step } from "@/lib/types";
import { MathText } from "@/components/MathText";
import { speak, stopSpeaking, pauseSpeaking, resumeSpeaking, setSpeechRate } from "@/lib/tts";

// ─── KaTeX helpers ─────────────────────────────────────────────────────────────

function sanitizeLatex(input: unknown): string {
  if (typeof input !== "string") return "";
  let s = input;
  // Strip dollar delimiters and displaystyle
  s = s.replace(/^\$\$?/, "").replace(/\$\$?$/, "").trim();
  s = s.replace(/\\displaystyle\s*/g, "");
  // Fix common Gemini LaTeX issues that trip up KaTeX:
  // 1) \arctan, \arcsin, \arccos → \operatorname{arctan} etc.
  s = s.replace(/\\(arctan|arcsin|arccos|arcctg|arcsec|arccsc|arccot)\b/g, "\\operatorname{$1}");
  // 2) \text{...} with math inside → just unwrap
  s = s.replace(/\\text\{([^}]*)\}/g, (_, inner) => inner);
  // 3) \bold, \Bold → \mathbf
  s = s.replace(/\\[Bb]old\b/g, "\\mathbf");
  // 4) \R, \N, \Z → \mathbb{R} etc.
  s = s.replace(/\\([RNZQC])\b(?!\{)/g, "\\mathbb{$1}");
  // 5) Double backslashes from JSON escaping: \\\\ → \\
  s = s.replace(/\\\\\\\\/g, "\\\\");
  // 6) \dfrac → \frac (KaTeX supports \dfrac but just in case)
  s = s.replace(/\\dfrac\b/g, "\\frac");
  // 7) Stray \left. \right. without matching pair — remove
  s = s.replace(/\\left\.\s*/g, "").replace(/\\right\.\s*/g, "");
  return s;
}

/** Client-side KaTeX renderer that avoids SSR/hydration issues. */
function KatexBlock({ latex, display = true, className, style }: { latex: unknown; display?: boolean; className?: string; style?: React.CSSProperties }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const sanitized = sanitizeLatex(latex);
    if (!sanitized) { el.textContent = ""; return; }
    try {
      katex.render(sanitized, el, { throwOnError: false, displayMode: display });
    } catch (err) {
      console.error("[KatexBlock] render failed:", err, "input:", sanitized.slice(0, 200));
      el.textContent = typeof latex === "string" ? latex : "";
    }
  }, [latex, display]);
  return <div ref={ref} className={className} style={style} />;
}

function renderMath(latex: unknown, display = true): string {
  const sanitized = sanitizeLatex(latex);
  if (!sanitized) return "";
  try {
    return katex.renderToString(sanitized, { throwOnError: false, displayMode: display });
  } catch (err) {
    console.error("[renderMath] KaTeX failed:", err, "input:", sanitized.slice(0, 200));
    const raw = typeof latex === "string" ? latex : "";
    return `<span style="font-family:monospace;color:#6B3A2A">${raw}</span>`;
  }
}

function isRenderableAnimation(step: AnimationStep | null | undefined): boolean {
  if (!step || typeof (step as any).type !== "string") return false;
  const s = step as any;

  switch (s.type) {
    case "pause":
    case "clear":
      return false;
    case "show_text":
      return typeof s.text === "string" && s.text.trim().length > 0;
    case "write_expr":
      return typeof s.expr === "string" && s.expr.trim().length > 0;
    case "highlight":
      return typeof s.target === "string" && s.target.trim().length > 0;
    case "transform_expr":
      return (typeof s.from === "string" && s.from.trim().length > 0) || (typeof s.to === "string" && s.to.trim().length > 0);
    case "add_terms":
      return (typeof s.add === "string" && s.add.trim().length > 0) || (typeof s.subtract === "string" && s.subtract.trim().length > 0);
    case "show_array":
      return Array.isArray(s.values) && s.values.length > 0;
    case "show_tree":
      return Array.isArray(s.nodes) && s.nodes.length > 0;
    case "show_graph_ds":
      return Array.isArray(s.nodes) && s.nodes.length > 0;
    case "show_stack_queue":
      return Array.isArray(s.values) && s.values.length > 0;
    case "show_table":
      return Array.isArray(s.rows) && s.rows.length > 0;
    case "show_code":
      return typeof s.code === "string" && s.code.trim().length > 0;
    case "show_approach":
      return (typeof s.title === "string" && s.title.trim().length > 0) || (Array.isArray(s.bullets) && s.bullets.length > 0);
    case "show_complexity":
      return !!(s.time || s.space);
    case "draw_diagram":
      return Array.isArray(s.elements) && s.elements.length > 0;
    case "draw_fbd":
      return Array.isArray(s.forces) && s.forces.length > 0;
    case "draw_circuit":
      return Array.isArray(s.components) && s.components.length > 0;
    case "draw_wave":
      return typeof s.amplitude === "number" && typeof s.wavelength === "number";
    case "draw_graph":
      return typeof s.fn === "string" && s.fn.trim().length > 0;
    case "draw_numberline":
      return Array.isArray(s.range) && s.range.length >= 2;
    case "draw_grid":
      return Number(s.rows) > 0 && Number(s.cols) > 0;
    case "draw_arrow":
      return (typeof s.from === "string" && s.from.trim().length > 0) || (typeof s.to === "string" && s.to.trim().length > 0);
    case "fill_region":
      return typeof s.region === "string" && s.region.trim().length > 0;
    case "show_pointer":
      return typeof s.index === "number";
    default:
      return true;
  }
}

function normaliseFn(fn: string): string {
  return fn
    .replace(/\^/g, "**")
    .replace(/(\d)(x)/g, "$1*$2")
    .replace(/\bsin\b/g,  "Math.sin")
    .replace(/\bcos\b/g,  "Math.cos")
    .replace(/\btan\b/g,  "Math.tan")
    .replace(/\bsqrt\b/g, "Math.sqrt")
    .replace(/\babs\b/g,  "Math.abs")
    .replace(/\bln\b/g,   "Math.log")
    .replace(/\blog\b/g,  "Math.log10")
    .replace(/\bexp\b/g,  "Math.exp")
    .replace(/\bpi\b/g,   "Math.PI");
}

function safeEvalMath(expr: string, x: number): number {
  // Tokenize and evaluate simple math expressions safely
  const normalized = normaliseFn(expr);
  // Replace x with its value, being careful about variable names
  const withX = normalized.replace(/\bx\b/g, `(${x})`);
  // Validate Math function calls — only allow known safe ones
  const tokens = withX.replace(/Math\.\w+\([^)]*\)/g, (m) => {
    const match = m.match(/^Math\.(sin|cos|tan|sqrt|abs|log|log10|exp|pow|floor|ceil|round|min|max|PI|E)\b/);
    if (!match) throw new Error("Unsafe function: " + m);
    return m;
  });
  // Final safety check - no identifiers except Math
  if (/[a-zA-Z_]/.test(tokens.replace(/Math\.\w+/g, '').replace(/\bE\b/g, '').replace(/\be\b/g, ''))) {
    throw new Error("Unsafe expression: " + expr);
  }
  // Use Function with validated input
  return new Function(`"use strict"; return ${tokens};`)() as number;
}

// ─── Sub-renderers ─────────────────────────────────────────────────────────────

function NumberLine({ range, mark }: { range: [number, number]; mark?: number[] }) {
  const [min, max] = range;
  const W = 480, H = 90, pad = 44;
  const lineY = H / 2;
  const toX = (v: number) => pad + ((v - min) / (max - min)) * (W - 2 * pad);
  const ticks: number[] = [];
  for (let i = Math.ceil(min); i <= Math.floor(max); i++) ticks.push(i);

  return (
    <svg width={W} height={H} className="mx-auto select-none">
      <line x1={pad} y1={lineY} x2={W - pad} y2={lineY} stroke="#6B3A2A" strokeWidth={2.5} strokeLinecap="round" />
      <polygon points={`${W-pad},${lineY} ${W-pad-10},${lineY-6} ${W-pad-10},${lineY+6}`} fill="#6B3A2A" />
      {ticks.map((t) => (
        <g key={t}>
          <line x1={toX(t)} y1={lineY - 8} x2={toX(t)} y2={lineY + 8} stroke="#8B5E3C" strokeWidth={1.5} strokeLinecap="round" />
          <text x={toX(t)} y={lineY + 26} textAnchor="middle" fill="#3E2117" fontSize={13} fontWeight="700" fontFamily="Nunito, sans-serif">
            {t}
          </text>
        </g>
      ))}
      {mark?.map((m) => (
        <g key={m}>
          <circle cx={toX(m)} cy={lineY} r={10} fill="#C47A5A" stroke="white" strokeWidth={2.5} />
          <text x={toX(m)} y={lineY + 5} textAnchor="middle" fill="white" fontSize={10} fontWeight="900" fontFamily="Nunito, sans-serif">
            {m}
          </text>
        </g>
      ))}
    </svg>
  );
}

function Graph({ fn, domain }: { fn: string; domain: [number, number] }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    // Defensive: ensure domain is a valid array with two numbers
    if (!Array.isArray(domain) || domain.length < 2) {
      ctx.fillStyle = "#FAFAF9";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.fillStyle = "#78716C";
      ctx.font = "bold 14px Nunito, sans-serif";
      ctx.textAlign = "center";
      ctx.fillText("(Graph: invalid domain)", canvas.width / 2, canvas.height / 2);
      return;
    }
    
    const W = canvas.width, H = canvas.height;
    const [xMin, xMax] = domain;
    const pad = 48;
    const SAMPLES = 400;

    let evalFn: ((x: number) => number) | null = null;
    try {
      evalFn = (xVal: number) => safeEvalMath(fn, xVal);
    } catch { return; }

    const ys: number[] = [];
    for (let i = 0; i <= SAMPLES; i++) {
      const x = xMin + (i / SAMPLES) * (xMax - xMin);
      try { const y = evalFn(x); if (isFinite(y)) ys.push(y); } catch {}
    }
    if (!ys.length) return;

    const rawYMin = Math.min(...ys), rawYMax = Math.max(...ys);
    const yPad = Math.max((rawYMax - rawYMin) * 0.15, 1);
    const yMin = rawYMin - yPad, yMax = rawYMax + yPad;

    const cx = (x: number) => pad + ((x - xMin) / (xMax - xMin)) * (W - 2 * pad);
    const cy = (y: number) => H - pad - ((y - yMin) / (yMax - yMin)) * (H - 2 * pad);

    ctx.fillStyle = "#FAFAF9";
    ctx.fillRect(0, 0, W, H);

    ctx.strokeStyle = "#E7E5E4";
    ctx.lineWidth = 1;
    for (let i = Math.ceil(xMin); i <= Math.floor(xMax); i++) {
      ctx.beginPath(); ctx.moveTo(cx(i), pad); ctx.lineTo(cx(i), H - pad); ctx.stroke();
    }

    ctx.strokeStyle = "#A8A29E";
    ctx.lineWidth = 1.5;
    if (yMin <= 0 && 0 <= yMax) {
      const y0 = cy(0);
      ctx.beginPath(); ctx.moveTo(pad, y0); ctx.lineTo(W - pad, y0); ctx.stroke();
    }
    if (xMin <= 0 && 0 <= xMax) {
      const x0 = cx(0);
      ctx.beginPath(); ctx.moveTo(x0, pad); ctx.lineTo(x0, H - pad); ctx.stroke();
    }

    ctx.fillStyle = "#78716C";
    ctx.font = "bold 11px Nunito, sans-serif";
    ctx.textAlign = "center";
    for (let i = Math.ceil(xMin); i <= Math.floor(xMax); i++) {
      if (i === 0) continue;
      ctx.fillText(String(i), cx(i), H - pad + 15);
    }

    ctx.strokeStyle = "#C47A5A";
    ctx.lineWidth = 2.5;
    ctx.lineJoin = "round";
    ctx.beginPath();
    let pen = false;
    for (let i = 0; i <= SAMPLES * 2; i++) {
      const x = xMin + (i / (SAMPLES * 2)) * (xMax - xMin);
      let y: number;
      try { y = evalFn(x); } catch { pen = false; continue; }
      if (!isFinite(y) || y < yMin - (yMax - yMin) || y > yMax + (yMax - yMin)) { pen = false; continue; }
      if (!pen) { ctx.moveTo(cx(x), cy(y)); pen = true; } else ctx.lineTo(cx(x), cy(y));
    }
    ctx.stroke();

    ctx.fillStyle = "#6B3A2A";
    ctx.font = "bold 12px Nunito, sans-serif";
    ctx.textAlign = "left";
    ctx.fillText(`y = ${fn}`, pad + 6, pad + 18);
  }, [fn, domain]);

  return <canvas ref={canvasRef} width={500} height={300} className="mx-auto rounded-xl" />;
}

// ─── Per-step visual ──────────────────────────────────────────────────────────

function StepVisual({ step }: { step: AnimationStep }) {
  const cardBase = "rounded-2xl mx-4 my-3 px-6 py-8 flex items-center justify-center min-h-40";

  switch (step.type) {
    case "write_expr":
      return (
        <div className={cardBase} style={{ backgroundColor: "var(--surface-elevated)" }}>
          <KatexBlock latex={(step as any).expr} display={true} style={{ color: "var(--text)" }} />
        </div>
      );

    case "highlight":
      {
        const target = typeof (step as any).target === "string" ? (step as any).target.trim() : "";
        if (!target) {
          return (
            <div className={`${cardBase} flex-col gap-3`} style={{ backgroundColor: "var(--surface-soft)" }}>
              <div className="px-6 py-4 rounded-xl border-2" style={{ borderColor: "var(--accent)", backgroundColor: "var(--surface-elevated)" }}>
                <p className="text-sm font-bold text-center" style={{ color: "var(--text)" }}>
                  Key term unavailable for this step
                </p>
              </div>
            </div>
          );
        }
      return (
        <div className={`${cardBase} flex-col gap-3`} style={{ backgroundColor: "var(--surface-soft)" }}>
          <div
            className="px-6 py-3 rounded-xl border-2"
            style={{ borderColor: step.color ?? "var(--accent)", backgroundColor: "var(--surface-elevated)" }}
          >
            <KatexBlock latex={target} display={true} />
          </div>
          <span className="text-xs font-extrabold uppercase tracking-widest" style={{ color: "var(--accent)" }}>
            highlighted term
          </span>
        </div>
      );
      }

    case "transform_expr":
      return (
        <div className={`${cardBase} flex-wrap gap-6`} style={{ backgroundColor: "var(--surface-elevated)" }}>
          <div className="rounded-xl px-5 py-3 border border-stone-200" style={{ backgroundColor: "var(--surface-elevated)" }}>
            <KatexBlock latex={(step as any).from} display={true} />
          </div>
          <svg width="32" height="24" viewBox="0 0 32 24" fill="none">
            <path d="M2 12h28M20 4l10 8-10 8" stroke="#6B3A2A" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
          <div className="rounded-xl px-5 py-3 border-2" style={{ borderColor: "#6B3A2A", backgroundColor: "var(--surface-elevated)" }}>
            <KatexBlock latex={(step as any).to} display={true} />
          </div>
        </div>
      );

    case "draw_numberline":
      return (
        <div className={cardBase} style={{ backgroundColor: "#F5EDE6" }}>
          <NumberLine range={step.range} mark={step.mark} />
        </div>
      );

    case "draw_graph": {
      const s = step as import("@/lib/types").DrawGraph;
      // Defensive: ensure valid fn and domain
      const fn = typeof s.fn === "string" ? s.fn : "x";
      const domain: [number, number] = Array.isArray(s.domain) && s.domain.length >= 2
        ? [Number(s.domain[0]) || -5, Number(s.domain[1]) || 5]
        : [-5, 5];
      return (
        <div className={`${cardBase} py-5`} style={{ backgroundColor: "#FAFAF9" }}>
          <Graph fn={fn} domain={domain} />
        </div>
      );
    }

    case "draw_grid":
      return (
        <div className={`${cardBase} flex-col gap-1`} style={{ backgroundColor: "var(--surface-elevated)" }}>
          {Array.from({ length: step.rows }, (_, r) => (
            <div key={r} className="flex gap-1">
              {Array.from({ length: step.cols }, (_, c) => (
                <div key={c} className="w-11 h-11 rounded-lg border-2" style={{ borderColor: "var(--card-border)", backgroundColor: "var(--surface-elevated)" }} />
              ))}
            </div>
          ))}
        </div>
      );

    case "fill_region":
      return (
        <div className={`${cardBase} flex-col gap-3`} style={{ backgroundColor: "var(--surface-soft)" }}>
          <div
            className="w-52 h-24 rounded-2xl flex items-center justify-center text-sm font-extrabold border-2"
            style={{ backgroundColor: `${step.color}20`, borderColor: step.color, color: step.color }}
          >
            {step.region}
          </div>
        </div>
      );

    case "add_terms":
      return (
        <div className={`${cardBase} flex-wrap gap-4`} style={{ backgroundColor: "var(--surface-elevated)" }}>
          <div className="rounded-xl px-4 py-2 border border-stone-200" style={{ backgroundColor: "var(--surface-elevated)" }}>
            <KatexBlock latex={(step as any).add} display={true} />
          </div>
          {step.subtract && (
            <>
              <span className="text-lg font-black" style={{ color: "#8B5E3C" }}>and</span>
              <div className="rounded-xl px-4 py-2 border border-stone-200 opacity-60" style={{ backgroundColor: "var(--surface-elevated)" }}>
                <KatexBlock latex={(step as any).subtract} display={true} />
              </div>
            </>
          )}
        </div>
      );

    case "draw_arrow":
      return (
        <div className={`${cardBase} gap-5`} style={{ backgroundColor: "var(--surface-soft)" }}>
          <div className="px-5 py-3 rounded-xl border border-stone-200 font-bold" style={{ color: "var(--text)", backgroundColor: "var(--surface-elevated)" }}>
            {step.from}
          </div>
          <div className="flex flex-col items-center gap-1">
            {step.label && (
              <span className="text-xs font-bold px-2 py-0.5 rounded-full" style={{ backgroundColor: "var(--accent-light)", color: "var(--accent)" }}>
                {step.label}
              </span>
            )}
            <svg width="40" height="20" viewBox="0 0 40 20" fill="none">
              <path d="M2 10h36M28 3l10 7-10 7" stroke="#6B3A2A" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </div>
          <div className="px-5 py-3 rounded-xl border-2 font-bold" style={{ borderColor: "#6B3A2A", color: "var(--text)", backgroundColor: "var(--surface-elevated)" }}>
            {step.to}
          </div>
        </div>
      );

    case "show_text":
      return (
        <div className={`${cardBase}`} style={{ backgroundColor: "var(--surface-soft)" }}>
          <div className="flex items-start gap-4 max-w-lg">
            <div className="w-1 self-stretch rounded-full shrink-0" style={{ backgroundColor: "var(--accent)" }} />
            <p className="text-lg font-extrabold leading-relaxed" style={{ color: "var(--text)" }}>
              <MathText text={String((step as any).text ?? "")} />
            </p>
          </div>
        </div>
      );

    case "draw_fbd": {
      const s = step as import("@/lib/types").DrawFBD;
      const W = 460, H = 360, cx = W / 2, cy = H / 2;
      const forces = Array.isArray((s as any).forces) ? (s as any).forces : [];
      const bodyLabel = typeof (s as any).body === "string" && (s as any).body.trim() ? (s as any).body : "object";
      const DIR: Record<string, [number, number]> = {
        up: [0, -1], down: [0, 1], left: [-1, 0], right: [1, 0],
        "up-left": [-0.707, -0.707], "up-right": [0.707, -0.707],
        "down-left": [-0.707, 0.707], "down-right": [0.707, 0.707],
      };
      const ARROW_LEN = 95;
      return (
        <div className={cardBase} style={{ backgroundColor: "#F5EDE6" }}>
          <svg width={W} height={H} viewBox={`-26 -26 ${W + 52} ${H + 52}`} className="mx-auto select-none overflow-visible">
            {/* Body */}
            <rect x={cx - 40} y={cy - 25} width={80} height={50} rx={10} fill="#FFFAF5" stroke="#6B3A2A" strokeWidth={2.5} />
            <text x={cx} y={cy + 5} textAnchor="middle" fill="#3E2117" fontSize={13} fontWeight="800" fontFamily="Nunito, sans-serif">{bodyLabel}</text>
            {/* Forces */}
            {forces.map((f: any, i: number) => {
              const [dx, dy] = DIR[f.direction.toLowerCase()] ?? [0, -1];
              const sx = cx + dx * 40, sy = cy + dy * 25;
              const ex = sx + dx * ARROW_LEN, ey = sy + dy * ARROW_LEN;
              const color = f.color ?? "#C47A5A";
              const labelX = ex + dx * 14;
              const labelY = ey + dy * 14 + 4;
              const anchor = labelX > W - 24 ? "end" : labelX < 24 ? "start" : "middle";
              return (
                <g key={i}>
                  <defs><marker id={`fbd-arrow-${i}`} markerWidth="8" markerHeight="6" refX="8" refY="3" orient="auto"><polygon points="0 0, 8 3, 0 6" fill={color} /></marker></defs>
                  <line x1={sx} y1={sy} x2={ex} y2={ey} stroke={color} strokeWidth={2.5} markerEnd={`url(#fbd-arrow-${i})`} />
                  <text x={labelX} y={labelY} textAnchor={anchor} fill={color} fontSize={12} fontWeight="800" fontFamily="Nunito, sans-serif">
                    {f.label}{f.magnitude ? ` (${f.magnitude})` : ""}
                  </text>
                </g>
              );
            })}
            {forces.length === 0 && (
              <text x={cx} y={cy + 60} textAnchor="middle" fill="#78716C" fontSize={12} fontWeight="700" fontFamily="Nunito, sans-serif">
                Force vectors unavailable for this step.
              </text>
            )}
          </svg>
        </div>
      );
    }

    case "draw_circuit": {
      const s = step as import("@/lib/types").DrawCircuit;
      const W = 480, H = 260;
      const pad = 60;
      const comps = Array.isArray((s as any).components) ? (s as any).components : [];
      const n = comps.length;
      const spacing = (W - 2 * pad) / Math.max(n, 1);
      // Symbol helpers
      const sym = (kind: string, x: number, y: number, i: number) => {
        const k = kind.toLowerCase();
        if (k === "resistor") {
          const pts = Array.from({ length: 7 }, (_, j) => `${x - 24 + j * 8},${y + (j % 2 === 0 ? -8 : 8)}`).join(" ");
          return <polyline key={i} points={pts} fill="none" stroke="#6B3A2A" strokeWidth={2} />;
        }
        if (k === "capacitor") {
          return <g key={i}><line x1={x - 3} y1={y - 14} x2={x - 3} y2={y + 14} stroke="#6B3A2A" strokeWidth={2.5} /><line x1={x + 3} y1={y - 14} x2={x + 3} y2={y + 14} stroke="#6B3A2A" strokeWidth={2.5} /></g>;
        }
        if (k === "battery") {
          return <g key={i}><line x1={x - 2} y1={y - 16} x2={x - 2} y2={y + 16} stroke="#6B3A2A" strokeWidth={3} /><line x1={x + 6} y1={y - 8} x2={x + 6} y2={y + 8} stroke="#6B3A2A" strokeWidth={1.5} /></g>;
        }
        // Default: generic box
        return <rect key={i} x={x - 14} y={y - 10} width={28} height={20} rx={4} fill="none" stroke="#6B3A2A" strokeWidth={2} />;
      };

      return (
        <div className={cardBase} style={{ backgroundColor: "#FAFAF9" }}>
          <svg width={W} height={H} className="mx-auto select-none">
            {/* Wires: top rail + bottom rail */}
            <line x1={pad} y1={80} x2={W - pad} y2={80} stroke="#8B5E3C" strokeWidth={1.5} />
            <line x1={pad} y1={180} x2={W - pad} y2={180} stroke="#8B5E3C" strokeWidth={1.5} />
            <line x1={pad} y1={80} x2={pad} y2={180} stroke="#8B5E3C" strokeWidth={1.5} />
            <line x1={W - pad} y1={80} x2={W - pad} y2={180} stroke="#8B5E3C" strokeWidth={1.5} />
            {/* Components */}
            {comps.map((c: any, i: number) => {
              const x = pad + spacing * (i + 0.5);
              return (
                <g key={i}>
                  {sym(c.kind, x, 80, i)}
                  <text x={x} y={60} textAnchor="middle" fill="#3E2117" fontSize={11} fontWeight="700" fontFamily="Nunito, sans-serif">
                    {c.label ?? c.kind}{c.value ? ` = ${c.value}` : ""}
                  </text>
                </g>
              );
            })}
            {comps.length === 0 && (
              <text x={W / 2} y={H / 2} textAnchor="middle" fill="#78716C" fontSize={12} fontWeight="700" fontFamily="Nunito, sans-serif">
                Circuit components unavailable for this step.
              </text>
            )}
            {/* Annotations */}
            {s.annotations?.map((a, i) => (
              <text key={i} x={W / 2} y={200 + i * 18} textAnchor="middle" fill="#C47A5A" fontSize={11} fontWeight="700" fontFamily="Nunito, sans-serif">{a}</text>
            ))}
          </svg>
        </div>
      );
    }

    case "draw_diagram": {
      const s = step as import("@/lib/types").DrawDiagram;
      const W = s.width ?? 480, H = s.height ?? 320;
      const elements: any[] = Array.isArray((s as any).elements) ? (s as any).elements : [];
      const hasRenderable = elements.some((el) => {
        if (!el || typeof el !== "object") return false;
        const anyEl = el as any;
        const kind = String(anyEl.kind ?? "").toLowerCase();
        const coords: number[] | undefined = Array.isArray(anyEl.coordinates) ? anyEl.coordinates : undefined;
        if (kind === "line" || kind === "arrow" || kind === "arc" || kind === "rect") {
          return !!coords && coords.length >= 4;
        }
        if (kind === "circle") {
          return (!!coords && coords.length >= 2) || (typeof anyEl.x === "number" && typeof anyEl.y === "number");
        }
        if (kind === "label" || kind === "text") {
          return (
            ((!!coords && coords.length >= 2) || (typeof anyEl.x === "number" && typeof anyEl.y === "number")) &&
            !!(anyEl.label ?? anyEl.text)
          );
        }
        return false;
      });
      const fallbackLabel = elements
        .map((el) => (el && typeof el === "object" ? (el as any).label ?? (el as any).text : null))
        .find((x) => typeof x === "string" && x.trim().length > 0) as string | undefined;
      return (
        <div className={cardBase} style={{ backgroundColor: "#FAFAF9" }}>
          {hasRenderable ? (
            <svg width={W} height={H} className="mx-auto select-none">
              {elements.map((el, i) => {
              const anyEl = el as any;
              const coords: number[] | undefined = Array.isArray(anyEl.coordinates) ? anyEl.coordinates : undefined;
              const color = anyEl.color ?? "#6B3A2A";
              const kind = String(anyEl.kind ?? "").toLowerCase();
              switch (kind) {
                case "line":
                  if (!coords || coords.length < 4) return null;
                  return <line key={i} x1={coords[0]} y1={coords[1]} x2={coords[2]} y2={coords[3]} stroke={color} strokeWidth={2} />;
                case "arrow": {
                  if (!coords || coords.length < 4) return null;
                  const mid = `diag-arr-${i}`;
                  return (
                    <g key={i}>
                      <defs><marker id={mid} markerWidth="8" markerHeight="6" refX="8" refY="3" orient="auto"><polygon points="0 0, 8 3, 0 6" fill={color} /></marker></defs>
                      <line x1={coords[0]} y1={coords[1]} x2={coords[2]} y2={coords[3]} stroke={color} strokeWidth={2} markerEnd={`url(#${mid})`} />
                    </g>
                  );
                }
                case "arc":
                  if (!coords || coords.length < 4) return null;
                  return <path key={i} d={`M ${coords[0]} ${coords[1]} A ${coords[4] ?? 30} ${coords[4] ?? 30} 0 0 1 ${coords[2]} ${coords[3]}`} fill="none" stroke={color} strokeWidth={2} />;
                case "circle":
                  if (coords && coords.length >= 2) {
                    return <circle key={i} cx={coords[0]} cy={coords[1]} r={coords[4] ?? 20} fill="none" stroke={color} strokeWidth={2} />;
                  }
                  if (typeof anyEl.x === "number" && typeof anyEl.y === "number") {
                    return <circle key={i} cx={anyEl.x} cy={anyEl.y} r={typeof anyEl.r === "number" ? anyEl.r : 20} fill="none" stroke={color} strokeWidth={2} />;
                  }
                  return null;
                case "rect":
                  if (!coords || coords.length < 4) return null;
                  return <rect key={i} x={coords[0]} y={coords[1]} width={coords[2] - coords[0]} height={coords[3] - coords[1]} fill="none" stroke={color} strokeWidth={2} rx={4} />;
                case "label":
                case "text":
                  {
                    const x = (coords && coords.length >= 1) ? coords[0] : (typeof anyEl.x === "number" ? anyEl.x : 0);
                    const y = (coords && coords.length >= 2) ? coords[1] : (typeof anyEl.y === "number" ? anyEl.y : 0);
                    const text = anyEl.label ?? anyEl.text ?? "";
                    return <text key={i} x={x} y={y} fill={color} fontSize={13} fontWeight="700" fontFamily="Nunito, sans-serif">{text}</text>;
                  }
                default:
                  return null;
              }
              })}
            </svg>
          ) : (
            <div className="px-4 py-3 rounded-xl border" style={{ borderColor: "#D6D3D1", backgroundColor: "#fff" }}>
              <p className="text-xs font-bold text-center" style={{ color: "#78716C" }}>
                {fallbackLabel ?? "Visual diagram unavailable for this quiz item."}
              </p>
            </div>
          )}
        </div>
      );
    }

    case "draw_wave": {
      const s = step as import("@/lib/types").DrawWave;
      const W = 480, H = 200;
      const midY = H / 2;
      const amp = Math.min(s.amplitude * 30, (H / 2) - 20);
      const wl = Math.min(s.wavelength * 40, W - 80);
      const pad = 40;
      // Generate sine wave points
      const pts: string[] = [];
      for (let x = pad; x <= W - pad; x += 2) {
        const y = midY - amp * Math.sin(((x - pad) / wl) * 2 * Math.PI);
        pts.push(`${x},${y}`);
      }
      return (
        <div className={cardBase} style={{ backgroundColor: "#F5EDE6" }}>
          <svg width={W} height={H} className="mx-auto select-none">
            {/* Axis */}
            <line x1={pad} y1={midY} x2={W - pad} y2={midY} stroke="#D6D3D1" strokeWidth={1} strokeDasharray="4 4" />
            {/* Wave */}
            <polyline points={pts.join(" ")} fill="none" stroke="#C47A5A" strokeWidth={2.5} strokeLinejoin="round" />
            {/* Amplitude annotation */}
            <line x1={pad + wl / 4} y1={midY} x2={pad + wl / 4} y2={midY - amp} stroke="#3B82F6" strokeWidth={1.5} strokeDasharray="4 3" />
            <text x={pad + wl / 4 + 8} y={midY - amp / 2 + 4} fill="#3B82F6" fontSize={11} fontWeight="700" fontFamily="Nunito, sans-serif">A</text>
            {/* Wavelength annotation */}
            <line x1={pad} y1={midY + amp + 16} x2={pad + wl} y2={midY + amp + 16} stroke="#059669" strokeWidth={1.5} />
            <line x1={pad} y1={midY + amp + 10} x2={pad} y2={midY + amp + 22} stroke="#059669" strokeWidth={1.5} />
            <line x1={pad + wl} y1={midY + amp + 10} x2={pad + wl} y2={midY + amp + 22} stroke="#059669" strokeWidth={1.5} />
            <text x={pad + wl / 2} y={midY + amp + 32} textAnchor="middle" fill="#059669" fontSize={11} fontWeight="700" fontFamily="Nunito, sans-serif">{"\u03BB"}</text>
            {/* Labels */}
            {s.labels?.map((l, i) => (
              <text key={i} x={W / 2} y={18 + i * 16} textAnchor="middle" fill="#3E2117" fontSize={12} fontWeight="700" fontFamily="Nunito, sans-serif">{l}</text>
            ))}
          </svg>
        </div>
      );
    }

    case "show_array": {
      const s = step as any;
      const values: (string | number)[] = Array.isArray(s.values) ? s.values : [];
      // Gemini sends highlights as {"0":"#color",...} (object) or [{index,color}] (array)
      let hlMap = new Map<number, string>();
      if (Array.isArray(s.highlights)) {
        hlMap = new Map(s.highlights.map((h: any) => [Number(h.index), h.color ?? "#C47A5A"]));
      } else if (s.highlights && typeof s.highlights === "object") {
        for (const [k, v] of Object.entries(s.highlights)) {
          hlMap.set(Number(k), typeof v === "string" ? v : "#C47A5A");
        }
      }
      if (values.length === 0) {
        return (
          <div className={cardBase} style={{ backgroundColor: "#FAFAF9" }}>
            <p className="text-xs font-bold text-center" style={{ color: "#78716C" }}>
              {s.caption ?? "No array data was provided for this step."}
            </p>
          </div>
        );
      }
      return (
        <div className={`${cardBase} flex-col gap-3`} style={{ backgroundColor: "#FAFAF9" }}>
          <div className="flex gap-0.5 items-end">
            {values.map((v, i) => (
              <div key={i} className="flex flex-col items-center gap-1">
                <div
                  className="w-12 h-12 flex items-center justify-center rounded-lg border-2 text-sm font-black"
                  style={{
                    borderColor: hlMap.has(i) ? hlMap.get(i) : "#D6D3D1",
                    backgroundColor: hlMap.has(i) ? `${hlMap.get(i)}20` : "#fff",
                    color: hlMap.has(i) ? hlMap.get(i) : "#3E2117",
                  }}
                >
                  {String(v)}
                </div>
                <span className="text-xs font-bold" style={{ color: "#A8A29E" }}>{i}</span>
              </div>
            ))}
          </div>
          {s.caption && (
            <p className="text-xs font-bold" style={{ color: "#78716C" }}>{s.caption}</p>
          )}
        </div>
      );
    }

    case "show_tree": {
      const s = step as any;
      const nodes: { id: string; label: string; children?: string[] }[] = Array.isArray(s.nodes) ? s.nodes : [];
      if (nodes.length === 0) {
        return (
          <div className={cardBase} style={{ backgroundColor: "#F5EDE6" }}>
            <p className="text-xs font-bold" style={{ color: "#78716C" }}>{s.caption ?? "(empty tree)"}</p>
          </div>
        );
      }
      // Gemini sends highlights as {"nodeId":"#color"} or ["nodeId"]
      let hlColorMap = new Map<string, string>();
      if (Array.isArray(s.highlights)) {
        for (const h of s.highlights) hlColorMap.set(String(h), "#C47A5A");
      } else if (s.highlights && typeof s.highlights === "object") {
        for (const [k, v] of Object.entries(s.highlights)) {
          hlColorMap.set(k, typeof v === "string" ? v : "#C47A5A");
        }
      }
      const nodeMap = new Map(nodes.map((n) => [n.id, n]));
      // Build layers via BFS
      const layers: string[][] = [];
      const visited = new Set<string>();
      let queue = nodes.length > 0 ? [nodes[0].id] : [];
      while (queue.length > 0) {
        layers.push(queue);
        queue.forEach((id) => visited.add(id));
        const next: string[] = [];
        for (const id of queue) {
          const node = nodeMap.get(id);
          for (const cid of node?.children ?? []) {
            if (!visited.has(cid)) next.push(cid);
          }
        }
        queue = next;
      }
      const W = 400, layerH = 60, padTop = 30;
      const positions = new Map<string, { x: number; y: number }>();
      layers.forEach((layer, li) => {
        const y = padTop + li * layerH;
        const spacing = W / (layer.length + 1);
        layer.forEach((id, ni) => positions.set(id, { x: spacing * (ni + 1), y }));
      });
      const H = padTop + layers.length * layerH + 20;
      return (
        <div className={cardBase} style={{ backgroundColor: "#F5EDE6" }}>
          <svg width={W} height={H} className="mx-auto select-none">
            {/* Edges */}
            {nodes.map((n) =>
              (n.children ?? []).map((cid) => {
                const p = positions.get(n.id);
                const c = positions.get(cid);
                if (!p || !c) return null;
                return <line key={`${n.id}-${cid}`} x1={p.x} y1={p.y + 16} x2={c.x} y2={c.y - 16} stroke="#D6D3D1" strokeWidth={2} />;
              })
            )}
            {/* Nodes */}
            {nodes.map((n) => {
              const pos = positions.get(n.id);
              if (!pos) return null;
              const hlColor = hlColorMap.get(n.id);
              return (
                <g key={n.id}>
                  <circle cx={pos.x} cy={pos.y} r={16} fill={hlColor ? `${hlColor}20` : "#fff"} stroke={hlColor ?? "#8B5E3C"} strokeWidth={2} />
                  <text x={pos.x} y={pos.y + 5} textAnchor="middle" fill={hlColor ?? "#3E2117"} fontSize={13} fontWeight="800" fontFamily="Nunito, sans-serif">{n.label}</text>
                </g>
              );
            })}
          </svg>
        </div>
      );
    }

    case "show_graph_ds": {
      const s = step as any;
      const rawNodes = Array.isArray(s.nodes) ? s.nodes : [];
      const sEdges = Array.isArray(s.edges) ? s.edges : [];
      if (rawNodes.length === 0) {
        return (
          <div className={cardBase} style={{ backgroundColor: "#FAFAF9" }}>
            <p className="text-xs font-bold" style={{ color: "#78716C" }}>{s.caption ?? "(empty graph)"}</p>
          </div>
        );
      }
      // highlights can be ["id"] or {"id":"#color"}
      let hlSet: Set<string>;
      if (Array.isArray(s.highlights)) {
        hlSet = new Set(s.highlights.map(String));
      } else if (s.highlights && typeof s.highlights === "object") {
        hlSet = new Set(Object.keys(s.highlights));
      } else {
        hlSet = new Set();
      }

      const W = 400, H = 280;
      // Normalize ids + coordinates so malformed model output cannot break SVG rendering.
      const sNodes = rawNodes.map((n: any, i: number) => {
        const id = n?.id != null && String(n.id).trim() !== "" ? String(n.id) : `node-${i}`;
        const label = n?.label != null && String(n.label).trim() !== "" ? String(n.label) : id;
        const nx = Number(n?.x);
        const ny = Number(n?.y);

        if (Number.isFinite(nx) && Number.isFinite(ny)) {
          return { id, label, x: nx, y: ny, key: `${id}-${i}` };
        }

        // Deterministic fallback layout when x/y are missing or invalid.
        const angle = (2 * Math.PI * i) / Math.max(rawNodes.length, 1);
        const radius = Math.min(W, H) * 0.35;
        return {
          id,
          label,
          x: W / 2 + radius * Math.cos(angle),
          y: H / 2 + radius * Math.sin(angle),
          key: `${id}-${i}`,
        };
      });

      const nodePos = new Map(sNodes.map((n: any) => [n.id, n] as [string, any]));
      return (
        <div className={cardBase} style={{ backgroundColor: "#FAFAF9" }}>
          <svg width={W} height={H} className="mx-auto select-none">
            {/* Edges */}
            {sEdges.map((e: any, i: number) => {
              const a: any = nodePos.get(e.from);
              const b: any = nodePos.get(e.to);
              if (!a || !b) return null;
              const mid = `gds-arr-${i}`;
              return (
                <g key={i}>
                  {e.directed !== false && (
                    <defs><marker id={mid} markerWidth="8" markerHeight="6" refX="8" refY="3" orient="auto"><polygon points="0 0, 8 3, 0 6" fill="#8B5E3C" /></marker></defs>
                  )}
                  <line x1={a.x} y1={a.y} x2={b.x} y2={b.y} stroke="#8B5E3C" strokeWidth={2} markerEnd={e.directed !== false ? `url(#${mid})` : undefined} />
                  {e.label && (
                    <text x={(a.x + b.x) / 2} y={(a.y + b.y) / 2 - 8} textAnchor="middle" fill="#C47A5A" fontSize={11} fontWeight="700" fontFamily="Nunito, sans-serif">{e.label}</text>
                  )}
                </g>
              );
            })}
            {/* Nodes */}
            {sNodes.map((n: any) => {
              const hl = hlSet.has(n.id);
              return (
                <g key={n.key}>
                  <circle cx={n.x} cy={n.y} r={20} fill={hl ? "#C47A5A20" : "#fff"} stroke={hl ? "#C47A5A" : "#6B3A2A"} strokeWidth={2} />
                  <text x={n.x} y={n.y + 5} textAnchor="middle" fill={hl ? "#C47A5A" : "#3E2117"} fontSize={13} fontWeight="800" fontFamily="Nunito, sans-serif">{n.label}</text>
                </g>
              );
            })}
          </svg>
        </div>
      );
    }

    case "show_stack_queue": {
      const s = step as any;
      const isStack = s.kind === "stack";
      const sqValues: (string | number)[] = Array.isArray(s.values) ? s.values : [];
      return (
        <div className={`${cardBase} flex-col gap-3`} style={{ backgroundColor: "#F5EDE6" }}>
          {s.operation && (
            <span className="text-xs font-extrabold uppercase tracking-widest px-2 py-0.5 rounded-full" style={{ backgroundColor: "#F9EDE7", color: "#C47A5A" }}>
              {s.operation}
            </span>
          )}
          <div className={`flex ${isStack ? "flex-col-reverse" : "flex-row"} gap-1`}>
            {sqValues.map((v, i) => (
              <div
                key={i}
                className={`${isStack ? "w-16" : "w-14"} h-10 flex items-center justify-center rounded-lg border-2 text-sm font-black`}
                style={{
                  borderColor: i === (isStack ? sqValues.length - 1 : 0) ? "#C47A5A" : "#D6D3D1",
                  backgroundColor: i === (isStack ? sqValues.length - 1 : 0) ? "#C47A5A10" : "#fff",
                  color: "#3E2117",
                }}
              >
                {String(v)}
              </div>
            ))}
          </div>
          <span className="text-xs font-bold" style={{ color: "#A8A29E" }}>{isStack ? "Stack (top ^)" : "Queue (front ->)"}</span>
        </div>
      );
    }

    case "show_table": {
      const s = step as any;
      const tableRows: (string | number)[][] = Array.isArray(s.rows) ? s.rows : [];
      const tableHl = Array.isArray(s.highlights) ? s.highlights : [];
      const hlMap = new Map(tableHl.map((h: any) => [`${h.row}-${h.col}`, h.color ?? "#C47A5A"]));
      return (
        <div className={`${cardBase} flex-col gap-2`} style={{ backgroundColor: "#FAFAF9" }}>
          <table className="border-collapse">
            {s.colLabels && (
              <thead>
                <tr>
                  {s.rowLabels && <th className="w-10" />}
                  {(s.colLabels as string[]).map((cl: string, ci: number) => (
                    <th key={ci} className="px-2 py-1 text-xs font-bold" style={{ color: "#78716C" }}>{cl}</th>
                  ))}
                </tr>
              </thead>
            )}
            <tbody>
              {tableRows.map((row, ri) => (
                <tr key={ri}>
                  {s.rowLabels && (
                    <td className="px-2 py-1 text-xs font-bold text-right" style={{ color: "#78716C" }}>{s.rowLabels[ri] ?? ""}</td>
                  )}
                  {row.map((cell, ci) => {
                    const hl = hlMap.get(`${ri}-${ci}`);
                    return (
                      <td
                        key={ci}
                        className="w-10 h-10 text-center border text-sm font-bold"
                        style={{
                          borderColor: "#E7E5E4",
                          backgroundColor: hl ? `${hl}20` : "#fff",
                          color: hl ? String(hl) : "#3E2117",
                        }}
                      >
                        {String(cell)}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    }

    case "show_pointer": {
      const s = step as import("@/lib/types").ShowPointer;
      const color = s.color ?? "#3B82F6";
      return (
        <div className={`${cardBase} flex-col gap-1`} style={{ backgroundColor: "transparent", minHeight: "auto", padding: "0.5rem 1rem" }}>
          <div className="flex items-center gap-1">
            <span className="text-xs font-extrabold" style={{ color }}>{s.label}</span>
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none">
              <path d="M8 2v10M4 8l4 4 4-4" stroke={color} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
            <span className="text-xs font-bold" style={{ color: "#A8A29E" }}>index {s.index}</span>
          </div>
        </div>
      );
    }

    case "show_code": {
      const s = step as any;
      // Gemini may send highlight_lines (snake_case) or highlightLines (camelCase)
      const hlSet = new Set<number>(s.highlightLines ?? s.highlight_lines ?? []);
      const codeStr = typeof s.code === "string" ? s.code : "";
      const lines = codeStr.split("\n");
      return (
        <div className={`${cardBase} flex-col relative`} style={{ backgroundColor: "#1C1C1C", alignItems: "stretch" }}>
          <CopyCodeButton code={codeStr} />
          <pre className="text-xs font-mono leading-relaxed overflow-x-auto" style={{ color: "#E5E5E5" }}>
            {lines.map((line: string, i: number) => (
              <div
                key={i}
                className="px-4 py-0.5"
                style={{
                  backgroundColor: hlSet.has(i + 1) ? "rgba(196,122,90,0.2)" : "transparent",
                  borderLeft: hlSet.has(i + 1) ? "3px solid #C47A5A" : "3px solid transparent",
                }}
              >
                <span className="inline-block w-8 text-right mr-4 select-none" style={{ color: "#78716C" }}>{i + 1}</span>
                {line}
              </div>
            ))}
          </pre>
        </div>
      );
    }

    case "show_approach": {
      const s = step as import("@/lib/types").ShowApproach;
      const bullets = Array.isArray((s as any).bullets) ? (s as any).bullets : [];
      const title = typeof (s as any).title === "string" ? (s as any).title : "Approach";
      const styleMap: Record<string, { bg: string; darkBg: string; border: string; accent: string; darkAccent: string; text: string; darkText: string }> = {
        observation: { bg: "#EFF6FF", darkBg: "#1A2744", border: "#3B82F6", accent: "#1D4ED8", darkAccent: "#60A5FA", text: "#1E3A5F", darkText: "#BFDBFE" },
        approach:    { bg: "#ECFDF5", darkBg: "#142F26", border: "#059669", accent: "#047857", darkAccent: "#34D399", text: "#064E3B", darkText: "#A7F3D0" },
        insight:     { bg: "#FFFBEB", darkBg: "#2C2209", border: "#D97706", accent: "#92400E", darkAccent: "#FBBF24", text: "#78350F", darkText: "#FDE68A" },
        warning:     { bg: "#FEF2F2", darkBg: "#2D1515", border: "#DC2626", accent: "#991B1B", darkAccent: "#F87171", text: "#7F1D1D", darkText: "#FECACA" },
      };
      const isDark = typeof document !== "undefined" && document.documentElement.getAttribute("data-theme") === "dark";
      const st = styleMap[s.style ?? "observation"] ?? styleMap.observation;
      const bgColor = isDark ? st.darkBg : st.bg;
      const accentColor = isDark ? st.darkAccent : st.accent;
      const textColor = isDark ? st.darkText : st.text;
      return (
        <div
          className={`${cardBase} flex-col items-start gap-3`}
          style={{ backgroundColor: bgColor, borderLeft: `4px solid ${st.border}` }}
        >
          <h3 className="text-sm font-extrabold" style={{ color: accentColor }}>{title}</h3>
          <ul className="space-y-1.5 list-disc list-inside">
            {bullets.map((b: string, i: number) => (
              <li key={i} className="text-sm font-semibold leading-relaxed" style={{ color: textColor }}><MathText text={b} /></li>
            ))}
          </ul>
          {bullets.length === 0 && (
            <p className="text-xs font-bold" style={{ color: isDark ? "#9CA3AF" : "#78716C" }}>
              No approach bullets were provided for this step.
            </p>
          )}
        </div>
      );
    }

    case "show_complexity": {
      const s = step as import("@/lib/types").ShowComplexity;
      return (
        <div className={`${cardBase} flex-col gap-4`} style={{ backgroundColor: "#F5EDE6" }}>
          <div className="flex gap-8">
            <div className="flex flex-col items-center gap-1">
              <span className="text-xs font-extrabold uppercase tracking-widest" style={{ color: "#78716C" }}>Time</span>
              <KatexBlock latex={s.time} display={false} style={{ color: "#3E2117" }} />
            </div>
            <div className="flex flex-col items-center gap-1">
              <span className="text-xs font-extrabold uppercase tracking-widest" style={{ color: "#78716C" }}>Space</span>
              <KatexBlock latex={s.space} display={false} style={{ color: "#3E2117" }} />
            </div>
          </div>
          {s.note && (
            <p className="text-xs font-bold" style={{ color: "#78716C" }}>{s.note}</p>
          )}
        </div>
      );
    }

    case "pause":
    case "clear":
      return <div className="py-10" />;

    default:
      // Self-healing: show unknown step types as text instead of blank
      console.warn("[AnimationCanvas] Unknown step type:", (step as { type: string }).type);
      return (
        <div className={`${cardBase}`} style={{ backgroundColor: "#FFF7ED" }}>
          <p className="text-sm font-bold" style={{ color: "#78716C" }}>
            (Unsupported visual: {(step as { type: string }).type})
          </p>
        </div>
      );
  }
}

// ─── Main component ────────────────────────────────────────────────────────────

interface Props {
  script:     AnimationScript | null;
  scriptKey:  number;   // increment each new question — triggers auto-play reset
  streamDone: boolean;  // false while steps are still streaming in
  variant?: "full" | "embed";
  embedStepIndex?: number;
}

function CopyCodeButton({ code }: { code: string }) {
  const [copied, setCopied] = useState(false);
  const handleCopy = () => {
    navigator.clipboard.writeText(code).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    });
  };
  return (
    <button
      onClick={handleCopy}
      className="absolute top-2 right-2 z-10 flex items-center gap-1 px-2 py-1 rounded-md text-xs font-bold transition-all"
      style={{ backgroundColor: copied ? "#059669" : "#374151", color: "#E5E5E5" }}
    >
      {copied ? (
        "Copied!"
      ) : (
        <>
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <rect x="9" y="9" width="13" height="13" rx="2" ry="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>
          </svg>
          Copy
        </>
      )}
    </button>
  );
}

export function AnimationCanvas({ script, scriptKey, streamDone, variant = "full", embedStepIndex = 0 }: Props) {
  if (variant === "embed") {
    const requested = script?.steps?.[embedStepIndex] ?? null;
    const firstRenderable = script?.steps?.find((s) => isRenderableAnimation(s?.animation)) ?? null;
    const step = (requested && isRenderableAnimation(requested.animation) ? requested : firstRenderable) ?? null;
    if (!step || !step.animation) {
      return (
        <div className="p-8 min-h-48 flex items-center justify-center" style={{ backgroundColor: "var(--surface-elevated)" }}>
          <p className="text-xs font-bold" style={{ color: "var(--text-muted)" }}>
            (No visual available)
          </p>
        </div>
      );
    }
    return (
      <div className="overflow-hidden" style={{ backgroundColor: "var(--surface-elevated)" }}>
        <div className="min-h-48" key={embedStepIndex}>
          <StepVisual step={step.animation} />
        </div>
      </div>
    );
  }

  const SPEEDS = [0.75, 1, 1.25, 1.5, 2];
  const [current,         setCurrent]         = useState(0);
  const [playing,         setPlaying]         = useState(false);
  const [waitingForStep,  setWaitingForStep]  = useState(false);
  const [speed,           setSpeed]           = useState(1);
  const prevStepsLen = useRef(0);
  const prevScriptKey = useRef(scriptKey);

  // Stable refs so the speech effect doesn't re-fire when script/streamDone change
  const scriptRef = useRef(script);
  scriptRef.current = script;
  const streamDoneRef = useRef(streamDone);
  streamDoneRef.current = streamDone;

  // Reset on new question (scriptKey change) and auto-play if steps exist
  // IMPORTANT: only depend on scriptKey — NOT script — so streaming new steps
  // doesn't reset current back to 0 (the "first slide echo" bug).
  useEffect(() => {
    const isReplay = prevScriptKey.current !== scriptKey;
    prevScriptKey.current = scriptKey;
    prevStepsLen.current = 0;
    setCurrent(0);
    setPlaying(false);
    setWaitingForStep(false);

    // If this is a replay (scriptKey changed) and we already have steps, start playing
    if (isReplay && scriptRef.current && scriptRef.current.steps.length > 0) {
      // Use timeout to ensure state is reset first
      setTimeout(() => {
        setCurrent(0);
        setPlaying(true);
      }, 50);
    }
  }, [scriptKey]); // eslint-disable-line react-hooks/exhaustive-deps

  // Start playing when first step arrives; resume when a new step arrives while waiting
  useEffect(() => {
    if (!script) return;
    const len = script.steps.length;
    if (len > 0 && prevStepsLen.current === 0) {
      // First step of this question — start
      setCurrent(0);
      setPlaying(true);
    }
    prevStepsLen.current = len;
  }, [script?.steps.length]); // eslint-disable-line react-hooks/exhaustive-deps

  // Resume auto-advance when a new step arrives after we were waiting
  // Self-healing: if stuck waiting for 30s, stop waiting and finalize playback
  useEffect(() => {
    if (!waitingForStep || !script) return;
    if (script.steps.length > current + 1) {
      setWaitingForStep(false);
      setCurrent((c) => c + 1);
      setPlaying(true);
      return;
    }
    // Timeout: if no new step arrives in 30s, stop waiting
    const timer = setTimeout(() => {
      if (streamDoneRef.current) {
        // Stream already finished — just stop waiting
        setWaitingForStep(false);
        setPlaying(false);
      } else {
        console.warn("[AnimationCanvas] Waited 30s for next step — giving up, playing what we have");
        setWaitingForStep(false);
        setPlaying(false);
      }
    }, 30_000);
    return () => clearTimeout(timer);
  }, [waitingForStep, script?.steps.length, current]); // eslint-disable-line react-hooks/exhaustive-deps

  // Single effect: speak narration, then advance when speech ends (if playing)
  // Only re-runs when `current` or `playing` change — NOT when new steps stream in.
  useEffect(() => {
    const scr = scriptRef.current;
    if (!scr) return;
    const step = scr.steps[current];
    if (!step) return;

    let cancelled = false;

    const advance = () => {
      if (cancelled) return;
      const latestScript = scriptRef.current;
      const latestDone = streamDoneRef.current;
      if (!latestScript) return;
      if (current < latestScript.steps.length - 1) {
        setCurrent((p) => p + 1);
      } else if (latestDone) {
        setPlaying(false); // truly finished
      } else {
        // More steps still streaming — park here and wait
        setWaitingForStep(true);
        setPlaying(false);
      }
    };

    // Pause-type step: just wait for its duration
    if (playing && step.animation.type === "pause") {
      const timer = setTimeout(advance, (step.animation as { duration: number }).duration * 1000);
      return () => { cancelled = true; clearTimeout(timer); };
    }

    // Speech-driven: only speak when playing
    if (!playing) return;
    speak(step.narration, advance);
    return () => { cancelled = true; stopSpeaking(); };
  }, [current, playing]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!script) {
    return (
      <div className="p-12 flex flex-col items-center gap-3" style={{ backgroundColor: "var(--surface-elevated)" }}>
        <div
          className="w-16 h-16 rounded-2xl flex items-center justify-center"
          style={{ backgroundColor: "var(--accent-light)" }}
        >
          <svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="var(--accent)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <polygon points="5 3 19 12 5 21 5 3" />
          </svg>
        </div>
        <p className="font-bold text-sm" style={{ color: "var(--text)" }}>
          Your animated explanation will appear here
        </p>
        <p className="text-xs font-semibold" style={{ color: "var(--text-muted)", opacity: 0.6 }}>
          Ask a question above to get started
        </p>
      </div>
    );
  }

  // Still waiting for first step to stream in
  if (script.steps.length === 0) {
    return (
      <div className="p-12 flex flex-col items-center gap-3" style={{ backgroundColor: "var(--surface-elevated)" }}>
        <div className="flex gap-2">
          {[0, 1, 2].map((i) => (
            <div
              key={i}
              className="w-3 h-3 rounded-full animate-bounce"
              style={{ backgroundColor: "var(--accent)", animationDelay: `${i * 0.15}s` }}
            />
          ))}
        </div>
        <p className="font-bold text-sm" style={{ color: "var(--text-muted)" }}>
          Generating your animation…
        </p>
        <p className="text-xs font-semibold" style={{ color: "var(--text-muted)", opacity: 0.5 }}>
          This can take up to 2 minutes for complex problems
        </p>
      </div>
    );
  }

  const step  = script.steps[current];
  const total = script.steps.length;

  // Guard against current being out of range mid-stream — show last valid step
  if (!step) {
    if (total > 0) {
      const lastValid = script.steps[total - 1];
      if (lastValid) {
        // Auto-correct: snap to last valid step
        setCurrent(total - 1);
      }
    }
    return null;
  }

  const cycleSpeed = () => {
    const idx = SPEEDS.indexOf(speed);
    const next = SPEEDS[(idx + 1) % SPEEDS.length];
    setSpeed(next);
    setSpeechRate(next);
  };

  const goTo = (i: number) => { stopSpeaking(); setCurrent(i); setPlaying(false); };
  const togglePlay = () => {
    if (playing) {
      // Pause everything
      pauseSpeaking();
      setPlaying(false);
    } else {
      // Resume — restart from beginning if at the end
      if (current === total - 1) {
        setCurrent(0);
      }
      resumeSpeaking();
      setPlaying(true);
    }
  };

  return (
    <div className="overflow-hidden">

      {/* Header bar */}
      <div
        className="px-5 py-3 flex items-center justify-between"
        style={{ backgroundColor: "var(--brown-dark)" }}
      >
        <span className="text-sm font-extrabold flex items-center gap-2" style={{ color: "var(--accent)" }}>
          Step {current + 1} of {total}
          {!streamDone && (
            <span className="flex gap-0.5 items-center">
              {[0,1,2].map((i) => (
                <span
                  key={i}
                  className="w-1.5 h-1.5 rounded-full animate-bounce"
                  style={{ backgroundColor: "var(--accent)", animationDelay: `${i * 0.15}s` }}
                />
              ))}
            </span>
          )}
        </span>

        {/* Step dots */}
        <div className="flex gap-1.5 items-center">
          {script.steps.map((_, i) => (
            <button
              key={i}
              onClick={() => goTo(i)}
              className="rounded-full transition-all"
              style={{
                width:  i === current ? 10 : 7,
                height: i === current ? 10 : 7,
                backgroundColor: i === current ? "var(--accent)" : i < current ? "var(--accent-hover)" : "rgba(255,255,255,0.2)",
                border: i === current ? "2px solid var(--accent)" : "none",
              }}
            />
          ))}
        </div>

        <div className="flex items-center gap-2">
          {/* Speed toggle */}
          <button
            onClick={cycleSpeed}
            className="btn-press h-8 px-2 rounded-lg text-xs font-black transition-all"
            style={{ backgroundColor: "rgba(255,255,255,0.1)", color: speed === 1 ? "var(--text-muted)" : "var(--accent)" }}
            title="Change speed"
          >
            {speed}x
          </button>

          {/* Play / Pause */}
          <button
            onClick={togglePlay}
            className="btn-press w-9 h-9 rounded-xl flex items-center justify-center transition-all"
            style={{ backgroundColor: playing ? "rgba(255,255,255,0.12)" : "var(--accent)" }}
            title={playing ? "Pause" : "Play"}
          >
            {playing ? (
              <svg width="14" height="14" viewBox="0 0 24 24" fill="var(--text-on-accent)" stroke="none">
                <rect x="6" y="4" width="4" height="16" rx="1"/>
                <rect x="14" y="4" width="4" height="16" rx="1"/>
              </svg>
            ) : (
              <svg width="14" height="14" viewBox="0 0 24 24" fill="var(--text-on-accent)" stroke="none">
                <polygon points="5 3 19 12 5 21 5 3"/>
              </svg>
            )}
          </button>
        </div>
      </div>

      {/* Visual area */}
      <div className="min-h-48 micro-slide-up" key={current} style={{ backgroundColor: "var(--surface-elevated)" }}>
        <StepVisual step={step.animation} />
      </div>

      {/* Narration — blockquote style */}
      <div
        className="mx-4 mb-3 rounded-2xl px-5 py-3 border-l-4"
        style={{ backgroundColor: "var(--accent-light)", borderLeftColor: "var(--accent)" }}
      >
        <p className="text-sm font-bold leading-relaxed italic" style={{ color: "var(--brown-dark)" }}>
          <MathText text={step.narration} />
        </p>
      </div>

      {/* Prev / Explanation / Next */}
      <div className="flex items-center gap-3 px-5 pb-4">
        <button
          onClick={() => goTo(Math.max(0, current - 1))}
          disabled={current === 0}
          className="btn-press px-4 py-2 rounded-xl text-xs font-bold disabled:opacity-30"
          style={{ backgroundColor: "var(--accent-light)", color: "var(--accent)" }}
        >
          Back
        </button>
        <div className="flex-1 text-center">
          <p className="text-xs font-semibold line-clamp-2" style={{ color: "var(--text-muted)" }}>
            <MathText text={script.explanation} />
          </p>
        </div>
        <button
          onClick={() => goTo(Math.min(total - 1, current + 1))}
          disabled={current === total - 1}
          className="btn-press px-4 py-2 rounded-xl text-xs font-bold disabled:opacity-30"
          style={{ backgroundColor: "var(--accent-light)", color: "var(--accent)" }}
        >
          Next
        </button>
      </div>
    </div>
  );
}
