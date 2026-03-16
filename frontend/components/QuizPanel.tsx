"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Quiz, QuizQuestion } from "@/lib/types";
import { AnimationCanvas } from "@/components/AnimationCanvas";
import { MathText } from "@/components/MathText";

type Props = {
  quiz: Quiz;
  onClose: () => void;
  onContextChange?: (context: string) => void;
};

type AnswerMap = Record<string, string | null>; // questionId -> optionId

type Phase = "in_progress" | "finished" | "solutions";

function clampInt(n: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, Math.floor(n)));
}

function formatTime(sec: number): string {
  const s = clampInt(sec, 0, 10_000);
  const m = Math.floor(s / 60);
  const r = s % 60;
  return m > 0 ? `${m}:${String(r).padStart(2, "0")}` : `${r}s`;
}

/**
 * Normalize a quiz visual to ensure it matches AnimationScript structure.
 * Gemini sometimes returns:
 * 1. Proper structure: { explanation: "...", steps: [{narration: "", animation: {...}}] }
 * 2. Just an animation: { type: "show_text", text: "..." }
 * 3. Step without wrapper: { narration: "...", animation: {...} }
 * 4. Nested oddly: { visual: {...} } or { animation: {...} }
 */
function normalizeVisual(visual: any): QuizQuestion["visual"] | null {
  if (!visual || typeof visual !== "object") return null;
  
  // Already proper structure
  if (Array.isArray(visual.steps) && visual.steps.length > 0) {
    return visual;
  }
  
  // Check if visual IS an animation step (has `type`)
  if (typeof visual.type === "string") {
    return {
      explanation: "",
      steps: [{ narration: "", animation: visual }]
    };
  }
  
  // Check if it's a single step { narration, animation }
  if (visual.animation && typeof visual.animation === "object") {
    return {
      explanation: visual.explanation ?? "",
      steps: [visual]
    };
  }
  
  // Check nested visual/animation
  if (visual.visual && typeof visual.visual === "object") {
    return normalizeVisual(visual.visual);
  }
  
  return null;
}

// Check if visual has any meaningful steps to render
function hasVisualContent(visual: QuizQuestion["visual"]): boolean {
  const normalized = normalizeVisual(visual);
  if (!normalized) return false;
  
  const steps = normalized.steps;
  if (!Array.isArray(steps) || steps.length === 0) return false;
  
  // Check if any step has an animation with renderable content
  return steps.some((s: any) => {
    const anim = s?.animation;
    if (!anim || typeof anim.type !== "string") return false;

    const hasRenderableDiagramElement = (elements: any[]): boolean => {
      if (!Array.isArray(elements) || elements.length === 0) return false;
      return elements.some((el: any) => {
        if (!el || typeof el !== "object") return false;
        const kind = String(el.kind ?? "").toLowerCase();
        const coords = Array.isArray(el.coordinates) ? el.coordinates : null;
        if (kind === "text" || kind === "label") {
          return (
            (coords && coords.length >= 2 && (el.text || el.label)) ||
            (typeof el.x === "number" && typeof el.y === "number" && (el.text || el.label))
          );
        }
        if (kind === "circle") {
          return (coords && coords.length >= 2) || (typeof el.x === "number" && typeof el.y === "number");
        }
        if (kind === "line" || kind === "arrow" || kind === "rect" || kind === "arc") {
          return !!coords && coords.length >= 4;
        }
        return false;
      });
    };
    
    switch (anim.type) {
      case "show_text":
        return typeof anim.text === "string" && anim.text.trim().length > 0;
      case "write_expr":
        return typeof anim.expr === "string" && anim.expr.trim().length > 0;
      case "highlight":
        return typeof anim.target === "string" && anim.target.trim().length > 0;
      case "transform_expr":
        return typeof anim.from === "string" && anim.from.trim().length > 0;
      case "add_terms":
        return typeof anim.add === "string" && anim.add.trim().length > 0;
      case "show_tree":
      case "show_graph_ds":
        return Array.isArray(anim.nodes) && anim.nodes.length > 0;
      case "show_array":
        return Array.isArray(anim.values) && anim.values.length > 0;
      case "show_code":
        return typeof anim.code === "string" && anim.code.trim().length > 0;
      case "show_stack_queue":
        return Array.isArray(anim.values) && anim.values.length > 0;
      case "show_table":
        return Array.isArray(anim.rows) && anim.rows.length > 0;
      case "show_complexity":
        return !!(anim.time || anim.space);
      case "show_approach":
        return typeof anim.title === "string" && anim.title.trim().length > 0;
      case "draw_diagram":
        return hasRenderableDiagramElement(anim.elements);
      case "draw_fbd":
        return Array.isArray(anim.forces) && anim.forces.length > 0;
      case "draw_circuit":
        return Array.isArray(anim.components) && anim.components.length > 0;
      case "pause":
      case "clear":
        return false;
      case "draw_graph":
      case "draw_numberline":
      case "draw_grid":
      case "draw_wave":
      case "draw_arrow":
      case "fill_region":
      case "show_pointer":
        return true;
      default:
        return false;
    }
  });
}

export function QuizPanel({ quiz, onClose, onContextChange }: Props) {
  const questions = quiz.questions.slice(0, 5);

  const [phase, setPhase] = useState<Phase>("in_progress");
  const [idx, setIdx] = useState(0);
  const [answers, setAnswers] = useState<AnswerMap>({});
  const [locked, setLocked] = useState(false);
  const [solIdx, setSolIdx] = useState(0);
  const [solKey, setSolKey] = useState(0);

  const currentQ: QuizQuestion | null = questions[idx] ?? null;

  const initialTime = useMemo(() => {
    const t = currentQ?.time_limit_sec ?? 45;
    return clampInt(t, 10, 300);
  }, [currentQ?.id]);

  const [timeLeft, setTimeLeft] = useState(initialTime);
  const timerRef = useRef<number | null>(null);

  // Reset timer when question changes
  useEffect(() => {
    setTimeLeft(initialTime);
    setLocked(false);
  }, [initialTime, idx]);

  // Tick timer
  useEffect(() => {
    if (phase !== "in_progress") return;
    if (!currentQ) return;

    timerRef.current = window.setInterval(() => {
      setTimeLeft((t) => t - 1);
    }, 1000);

    return () => {
      if (timerRef.current) window.clearInterval(timerRef.current);
      timerRef.current = null;
    };
  }, [phase, currentQ?.id]);

  // Time-out handling
  useEffect(() => {
    if (phase !== "in_progress") return;
    if (!currentQ) return;
    if (timeLeft >= 0) return;

    // No answer selected => null, then advance
    setAnswers((prev) => ({ ...prev, [currentQ.id]: prev[currentQ.id] ?? null }));
    advance();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [timeLeft, phase, currentQ?.id]);

  const score = useMemo(() => {
    let s = 0;
    for (const q of questions) {
      const a = answers[q.id];
      if (a && a === q.correct_option_id) s++;
    }
    return s;
  }, [answers, questions]);

  useEffect(() => {
    if (!onContextChange) return;

    const summarizeQuestion = (q: QuizQuestion, qIndex: number) => {
      const correctOpt = q.options.find((o) => o.id === q.correct_option_id);
      const userAnswer = answers[q.id];
      const userOpt = q.options.find((o) => o.id === userAnswer);
      const userAnswerText = userOpt ? `${userOpt.id}. ${userOpt.text ?? ""}` : "none";
      const correctText = correctOpt ? `${correctOpt.id}. ${correctOpt.text ?? ""}` : q.correct_option_id;
      return `Q${qIndex + 1}: ${q.prompt}\nUser answer: ${userAnswerText}\nCorrect answer: ${correctText}`;
    };

    let phaseContext = "";
    if (phase === "in_progress" && currentQ) {
      const currentSelected = answers[currentQ.id];
      const currentSelectedOpt = currentQ.options.find((o) => o.id === currentSelected);
      phaseContext = [
        "Quiz phase: in progress",
        `Current question index: ${idx + 1}/${questions.length}`,
        `Current prompt: ${currentQ.prompt}`,
        currentSelectedOpt ? `Selected option: ${currentSelectedOpt.id}. ${currentSelectedOpt.text ?? ""}` : "Selected option: none yet",
      ].join("\n");
    } else if (phase === "finished") {
      phaseContext = [
        "Quiz phase: finished",
        `Score: ${score}/${questions.length}`,
      ].join("\n");
    } else if (phase === "solutions") {
      const solQ = questions[solIdx];
      if (solQ) {
        const sol = solQ.solution;
        const solSummary = sol?.explanation ?? "No detailed solution text available.";
        phaseContext = [
          "Quiz phase: solutions review",
          `Currently viewing solution for question ${solIdx + 1}/${questions.length}`,
          summarizeQuestion(solQ, solIdx),
          `Solution summary: ${solSummary}`,
        ].join("\n");
      }
    }

    const answeredSummaries = questions
      .map((q, i) => summarizeQuestion(q, i))
      .slice(0, 5)
      .join("\n\n");

    const context = [
      `Quiz title: ${quiz.title}`,
      phaseContext,
      answeredSummaries ? `Quiz Q/A summary:\n${answeredSummaries}` : "",
    ]
      .filter(Boolean)
      .join("\n\n");

    onContextChange(context);
  }, [onContextChange, phase, currentQ, idx, solIdx, answers, questions, score, quiz.title]);

  const advance = () => {
    setLocked(false);
    setIdx((i) => {
      const next = i + 1;
      if (next >= questions.length) {
        setPhase("finished");
        return i;
      }
      return next;
    });
  };

  const selectOption = (optionId: string) => {
    if (!currentQ) return;
    if (locked) return;

    setLocked(true);
    setAnswers((prev) => ({ ...prev, [currentQ.id]: optionId }));

    // Brief feedback pause, then advance
    window.setTimeout(() => {
      advance();
    }, 550);
  };

  if (!currentQ && phase === "in_progress") {
    return null;
  }

  return (
    <div className="card-warm overflow-hidden">
      <div
        className="px-5 py-3 flex items-center justify-between"
        style={{ backgroundColor: "var(--surface-elevated)", borderBottom: "2px solid var(--card-border)" }}
      >
        <div className="flex flex-col">
          <span className="text-xs font-extrabold uppercase tracking-widest" style={{ color: "var(--text-muted)" }}>
            {phase === "solutions" ? "Solutions" : "Take a quiz"}
          </span>
          <span className="text-sm font-black" style={{ color: "var(--brown-dark)" }}>
            {quiz.title}
          </span>
        </div>

        {phase === "in_progress" ? (
          <div className="flex items-center gap-3">
            <span className="text-xs font-bold" style={{ color: "var(--text-muted)" }}>
              Q{idx + 1}/{questions.length}
            </span>
            <span
              className="text-xs font-black px-3 py-1 rounded-full"
              style={{
                backgroundColor: timeLeft <= 10 ? "#FEF2F2" : "var(--accent-light)",
                color: timeLeft <= 10 ? "#991B1B" : "var(--accent)",
              }}
            >
              {formatTime(timeLeft)}
            </span>
          </div>
        ) : (
          <span
            className="text-xs font-black px-3 py-1 rounded-full"
            style={{ backgroundColor: "var(--accent-light)", color: "var(--accent)" }}
          >
            Score: {score}/{questions.length}
          </span>
        )}
      </div>

      {phase === "in_progress" && currentQ ? (
        <div className="p-5 grid grid-cols-1 lg:grid-cols-5 gap-5">
          {/* Visual prompt */}
          <div className="lg:col-span-3">
            <div className="rounded-2xl overflow-hidden border" style={{ borderColor: "var(--card-border)", backgroundColor: "var(--surface-elevated)" }}>
              {hasVisualContent(currentQ.visual) ? (
                <AnimationCanvas script={normalizeVisual(currentQ.visual)} scriptKey={idx + 1000} streamDone={true} variant="embed" />
              ) : (
                <div className="p-8 min-h-48 flex items-center justify-center">
                  <p className="text-xl font-black text-center leading-relaxed" style={{ color: "var(--brown-dark)" }}>
                    <MathText text={currentQ.prompt ?? ""} />
                  </p>
                </div>
              )}
            </div>
            <p className="mt-3 text-sm font-extrabold" style={{ color: "var(--brown-dark)" }}>
              <MathText text={currentQ.prompt ?? ""} />
            </p>
          </div>

          {/* Options */}
          <div className="lg:col-span-2 flex flex-col gap-2">
            {currentQ.options.map((opt) => {
              const selected = answers[currentQ.id] === opt.id;
              const correct = opt.id === currentQ.correct_option_id;
              const showFeedback = locked;

              let bg = "var(--surface-elevated)";
              let border = "var(--card-border)";
              let color = "var(--text)";

              if (showFeedback && selected && correct) {
                bg = "#ECFDF5";
                border = "#34D399";
                color = "#065F46";
              } else if (showFeedback && selected && !correct) {
                bg = "#FEF2F2";
                border = "#FCA5A5";
                color = "#991B1B";
              }

              return (
                <button
                  key={opt.id}
                  onClick={() => selectOption(opt.id)}
                  disabled={locked}
                  className="btn-press text-left px-4 py-3 rounded-2xl border-2 transition-all"
                  style={{ backgroundColor: bg, borderColor: border, color, opacity: locked && !selected ? 0.7 : 1 }}
                >
                  <div className="flex items-start gap-3">
                    <div
                      className="w-7 h-7 rounded-xl flex items-center justify-center text-xs font-black shrink-0"
                      style={{ backgroundColor: "var(--accent-light)", color: "var(--accent)" }}
                    >
                      {opt.id}
                    </div>
                    <div className="pt-0.5 flex-1">
                      <div className="text-sm font-extrabold leading-relaxed">
                        <MathText text={opt.text ?? ""} />
                      </div>
                      {opt.visual && hasVisualContent(opt.visual) && (
                        <div className="mt-2 rounded-xl overflow-hidden border" style={{ borderColor: "var(--card-border)", backgroundColor: "var(--surface-elevated)" }}>
                          <AnimationCanvas script={normalizeVisual(opt.visual)} scriptKey={idx + 2000 + opt.id.charCodeAt(0)} streamDone={true} variant="embed" />
                        </div>
                      )}
                    </div>
                  </div>
                </button>
              );
            })}

            <p className="text-xs font-semibold mt-2" style={{ color: "var(--text-muted)", opacity: 0.7 }}>
              Difficulty: {currentQ.difficulty} · {formatTime(currentQ.time_limit_sec)} per question
            </p>
          </div>
        </div>
      ) : phase === "finished" ? (
        <div className="p-6 flex flex-col items-center gap-4">
          <div className="text-center">
            <p className="text-sm font-black" style={{ color: "var(--brown-dark)" }}>
              Quiz finished
            </p>
            <p className="text-xs font-bold mt-1" style={{ color: "var(--text-muted)" }}>
              You scored {score} out of {questions.length}
            </p>
          </div>

          <div className="flex items-center gap-3">
            <button
              onClick={() => {
                setSolIdx(0);
                setSolKey((k) => k + 1);
                setPhase("solutions");
              }}
              className="btn-press micro-glow px-6 py-3 rounded-full text-sm font-black"
              style={{ backgroundColor: "var(--accent)", color: "var(--text-on-accent)" }}
            >
              See Solutions
            </button>
            <button
              onClick={onClose}
              className="btn-press px-4 py-3 rounded-full text-sm font-bold"
              style={{ backgroundColor: "var(--brown-light)", color: "var(--brown)" }}
            >
              Back to Explanation
            </button>
          </div>
        </div>
      ) : (
        /* ── Solutions phase ────────────────────────────────────────────── */
        (() => {
          const solQ = questions[solIdx];
          if (!solQ) return null;
          const userAnswer = answers[solQ.id];
          const isCorrect = userAnswer === solQ.correct_option_id;
          const correctOpt = solQ.options.find((o) => o.id === solQ.correct_option_id);
          const userOpt = solQ.options.find((o) => o.id === userAnswer);
          const sol = solQ.solution;
          const normalizedSol = normalizeVisual(sol);
          const solHasVisual = !!sol && hasVisualContent(sol);

          return (
            <div className="flex flex-col">
              {/* Solution header */}
              <div
                className="px-5 py-3 flex items-center justify-between"
                style={{ borderBottom: "1px solid var(--card-border)" }}
              >
                <div className="flex items-center gap-3">
                  <button
                    onClick={() => { setSolIdx((i) => Math.max(0, i - 1)); setSolKey((k) => k + 1); }}
                    disabled={solIdx === 0}
                    className="btn-press w-8 h-8 rounded-full flex items-center justify-center"
                    style={{
                      backgroundColor: solIdx === 0 ? "var(--brown-light)" : "var(--accent)",
                      color: solIdx === 0 ? "var(--text-muted)" : "var(--text-on-accent)",
                      opacity: solIdx === 0 ? 0.5 : 1,
                    }}
                  >
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round"><polyline points="15 18 9 12 15 6" /></svg>
                  </button>
                  <span className="text-sm font-black" style={{ color: "var(--brown-dark)" }}>
                    Solution {solIdx + 1}/{questions.length}
                  </span>
                  <button
                    onClick={() => { setSolIdx((i) => Math.min(questions.length - 1, i + 1)); setSolKey((k) => k + 1); }}
                    disabled={solIdx === questions.length - 1}
                    className="btn-press w-8 h-8 rounded-full flex items-center justify-center"
                    style={{
                      backgroundColor: solIdx === questions.length - 1 ? "var(--brown-light)" : "var(--accent)",
                      color: solIdx === questions.length - 1 ? "var(--text-muted)" : "var(--text-on-accent)",
                      opacity: solIdx === questions.length - 1 ? 0.5 : 1,
                    }}
                  >
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round"><polyline points="9 18 15 12 9 6" /></svg>
                  </button>
                </div>
                <div className="flex items-center gap-2">
                  <span
                    className="text-xs font-bold px-2 py-0.5 rounded-full"
                    style={{
                      backgroundColor: isCorrect ? "#ECFDF5" : "#FEF2F2",
                      color: isCorrect ? "#065F46" : "#991B1B",
                    }}
                  >
                    {isCorrect ? "Correct" : "Incorrect"}
                  </span>
                  <button
                    onClick={onClose}
                    className="btn-press text-xs font-bold px-3 py-1.5 rounded-full"
                    style={{ backgroundColor: "var(--brown-light)", color: "var(--brown)" }}
                  >
                    Exit
                  </button>
                </div>
              </div>

              {/* Question + answer summary */}
              <div className="px-5 pt-4 pb-3 space-y-3" style={{ backgroundColor: "var(--surface-soft)" }}>
                <p className="text-sm font-extrabold leading-relaxed" style={{ color: "var(--brown-dark)" }}>
                  <MathText text={solQ.prompt} />
                </p>
                <div className="flex flex-wrap gap-2">
                  {userOpt && !isCorrect && (
                    <span className="text-xs font-bold px-3 py-1.5 rounded-xl border-2" style={{ borderColor: "#FCA5A5", backgroundColor: "#FEF2F2", color: "#991B1B" }}>
                      Your answer: {userOpt.id}. <MathText text={userOpt.text ?? ""} />
                    </span>
                  )}
                  {!userAnswer && (
                    <span className="text-xs font-bold px-3 py-1.5 rounded-xl border-2" style={{ borderColor: "#FCA5A5", backgroundColor: "#FEF2F2", color: "#991B1B" }}>
                      No answer (timed out)
                    </span>
                  )}
                  <span className="text-xs font-bold px-3 py-1.5 rounded-xl border-2" style={{ borderColor: "#34D399", backgroundColor: "#ECFDF5", color: "#065F46" }}>
                    Correct: {correctOpt?.id}. <MathText text={correctOpt?.text ?? ""} />
                  </span>
                </div>
              </div>

              {/* Animated solution canvas */}
              <div className="border-t" style={{ borderColor: "var(--card-border)" }}>
                {normalizedSol && solHasVisual ? (
                  <AnimationCanvas script={normalizedSol} scriptKey={solKey + solIdx * 100} streamDone={true} />
                ) : (
                  <div className="p-8 flex items-center justify-center" style={{ minHeight: 200 }}>
                    <p className="text-sm font-bold text-center" style={{ color: "var(--text-muted)" }}>
                      {sol?.explanation || "No detailed solution available for this question."}
                    </p>
                  </div>
                )}
              </div>

              {/* Bottom nav for quick question jumping */}
              <div
                className="px-5 py-3 flex items-center justify-center gap-1.5"
                style={{ borderTop: "1px solid var(--card-border)", backgroundColor: "var(--surface-elevated)" }}
              >
                {questions.map((q, qi) => {
                  const uAns = answers[q.id];
                  const qCorrect = uAns === q.correct_option_id;
                  const active = qi === solIdx;
                  return (
                    <button
                      key={q.id}
                      onClick={() => { setSolIdx(qi); setSolKey((k) => k + 1); }}
                      className="btn-press w-8 h-8 rounded-full flex items-center justify-center text-xs font-black transition-all"
                      style={{
                        backgroundColor: active ? "var(--accent)" : qCorrect ? "#ECFDF5" : "#FEF2F2",
                        color: active ? "var(--text-on-accent)" : qCorrect ? "#065F46" : "#991B1B",
                        border: active ? "2px solid var(--accent)" : `2px solid ${qCorrect ? "#34D399" : "#FCA5A5"}`,
                      }}
                    >
                      {qi + 1}
                    </button>
                  );
                })}
              </div>
            </div>
          );
        })()
      )}
    </div>
  );
}
