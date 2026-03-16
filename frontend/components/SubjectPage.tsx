"use client";

import { useRef, useState, useEffect } from "react";
import { useAuth } from "@/components/AuthProvider";
import { VideoPlayer, VideoPlayerRef } from "@/components/VideoPlayer";
import { QuestionPanel }               from "@/components/QuestionPanel";
import { AnimationCanvas }             from "@/components/AnimationCanvas";
import { QuizPanel }                  from "@/components/QuizPanel";
import { askQuestionStream, generateQuiz, triggerRender, pollRender } from "@/lib/api";
import { AnimationScript, ChatMessage, Quiz } from "@/lib/types";
import { MathText } from "@/components/MathText";
import { createSession, updateSessionData, updateSessionVideo } from "@/lib/saveSession";
import { getSessions } from "@/lib/getSessions";
import { ManimPlayer } from "@/components/ManimPlayer";
import { FloatingChatbot } from "@/components/FloatingChatbot";

type Subject = "Math" | "Physics" | "Algo" | "Coding";

const HERO: Record<Subject, { title: React.ReactNode; subtitle: string }> = {
  Math: {
    title: <>Learn by <span style={{ color: "var(--accent)" }}>Watching</span></>,
    subtitle: "Upload your problem, ask a question, and watch the animated explanation unfold.",
  },
  Physics: {
    title: <>Understand <span style={{ color: "var(--accent)" }}>Physics</span></>,
    subtitle: "Upload your problem, ask a question, and watch the animated explanation unfold.",
  },
  Algo: {
    title: <>Visualize <span style={{ color: "var(--accent)" }}>Algorithms</span></>,
    subtitle: "Paste your code and watch a step-by-step trace animation.",
  },
  Coding: {
    title: <>Solve <span style={{ color: "var(--accent)" }}>Problems</span></>,
    subtitle: "Paste any competitive programming problem and get an animated walkthrough.",
  },
};

const QUESTION_HEADER: Record<Subject, string> = {
  Math: "Ask a Question",
  Physics: "Ask a Question",
  Algo: "Code & Question",
  Coding: "Problem Input",
};

function buildScriptContext(script: AnimationScript | null): string {
  if (!script || script.steps.length === 0) return "";

  const recentSteps = script.steps.slice(-10);
  const recentNarration = recentSteps
    .map((s) => s.narration?.trim())
    .filter(Boolean)
    .slice(-3) as string[];

  const exprSignals: string[] = [];
  for (const s of recentSteps) {
    const anim = s.animation as any;
    if (!anim || typeof anim !== "object") continue;
    const t = String(anim.type || "");
    if (t === "write_expr" && typeof anim.expr === "string") {
      exprSignals.push(anim.expr);
    } else if (t === "transform_expr" && typeof anim.to === "string") {
      exprSignals.push(anim.to);
    } else if (t === "highlight" && typeof anim.target === "string") {
      exprSignals.push(anim.target);
    } else if (t === "show_text" && typeof anim.text === "string") {
      exprSignals.push(anim.text);
    }
  }

  const uniqueSignals = Array.from(new Set(exprSignals.map((x) => x.trim()).filter(Boolean))).slice(-6);

  const parts: string[] = [];
  if (script.explanation?.trim()) {
    parts.push(`Lesson explanation: ${script.explanation.trim()}`);
  }
  if (uniqueSignals.length > 0) {
    parts.push(`Recent canvas expressions/labels: ${uniqueSignals.join(" | ")}`);
  }
  if (recentNarration.length > 0) {
    parts.push(`Recent narrated steps: ${recentNarration.join(" | ")}`);
  }
  return parts.join("\n");
}

interface Props {
  subject: Subject;
}

export function SubjectPage({ subject }: Props) {
  const { user, loading } = useAuth();

  // Load session from history drawer (via sessionStorage) or auto-restore last session
  const didRestore = useRef(false);
  useEffect(() => {
    if (loading || !user || didRestore.current) return;
    didRestore.current = true;

    // Check if the history drawer passed a session to load
    const stored = sessionStorage.getItem("animamentor-load-session");
    if (stored) {
      sessionStorage.removeItem("animamentor-load-session");
      try {
        const parsed = JSON.parse(stored);
        if (!parsed || typeof parsed !== 'object' || !parsed.script || typeof parsed.question !== 'string') {
          sessionStorage.removeItem("animamentor-load-session");
          return;
        }
        const { script, question, videoUrl } = parsed;
        if (script && question) {
          handleLoadSession(script, question, videoUrl ?? undefined);
          return;
        }
      } catch (e) {
        console.warn("[restore] Bad sessionStorage data:", e);
      }
    }

    // Otherwise auto-restore most recent session for this subject
    getSessions(10).then((sessions) => {
      const match = sessions.find((s) => s.subject === subject);
      if (!match) return;
      const loadedScript: AnimationScript = { explanation: match.explanation, steps: match.steps };
      handleLoadSession(loadedScript, match.question, match.videoUrl);
    }).catch((err) => {
      console.error("[restore] Failed:", err);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loading, user]);

  const videoRef = useRef<VideoPlayerRef>(null);
  const animationAreaRef = useRef<HTMLDivElement>(null);

  const [script,        setScript]        = useState<AnimationScript | null>(null);
  const [scriptKey,     setScriptKey]     = useState(0);
  const [streamDone,    setStreamDone]    = useState(true);
  const [appLoading,    setAppLoading]    = useState(false);
  const [error,         setError]         = useState<string | null>(null);
  const [history,       setHistory]       = useState<ChatMessage[]>([]);
  const [replayLabel,   setReplayLabel]   = useState<string | null>(null);
  const [renderStatus,   setRenderStatus]   = useState<"idle"|"rendering"|"done"|"failed">("idle");
  const [renderUrl,      setRenderUrl]     = useState<string | null>(null);
  const [renderError,    setRenderError]   = useState<string | null>(null);
  const [renderProgress, setRenderProgress] = useState<string | null>(null);
  const [canRender,     setCanRender]     = useState(false);
  const [showVideo,     setShowVideo]     = useState(false);
  const [captureWarning, setCaptureWarning] = useState<string | null>(null);
  const [questionImage,  setQuestionImage]  = useState<string | null>(null);

  const [quiz,           setQuiz]           = useState<Quiz | null>(null);
  const [quizLoading,    setQuizLoading]    = useState(false);
  const [quizError,      setQuizError]      = useState<string | null>(null);
  const [showQuiz,       setShowQuiz]       = useState(false);
  const [quizChatContext, setQuizChatContext] = useState<string>("");
  const quizReqId = useRef(0);

  const pendingRender = useRef<{ script: AnimationScript; question: string; subject: string } | null>(null);
  const sessionDocId  = useRef<string | null>(null);
  const streamedExplanation = useRef("");
  const streamedSteps       = useRef<AnimationScript["steps"]>([]);
  const streamTimeout       = useRef<ReturnType<typeof setTimeout> | null>(null);
  const retryCount          = useRef(0);
  const wsCleanup           = useRef<(() => void) | null>(null);
  const [retryAttempt,      setRetryAttempt]      = useState(0);

  const handleLoadSession = (loadedScript: AnimationScript, question: string, videoUrl?: string) => {
    setScript(loadedScript);
    setScriptKey((k) => k + 1);
    setStreamDone(true);
    setReplayLabel(question);
    setCanRender(false);
    setShowVideo(false);
    setHistory([
      { role: "user",      content: question },
      { role: "assistant", content: loadedScript.explanation },
    ]);
    if (videoUrl) {
      setRenderStatus("done");
      setRenderUrl(videoUrl);
    } else {
      setRenderStatus("idle");
      setRenderUrl(null);
    }
  };

  const handleNewSession = () => {
    setScript(null);
    setScriptKey((k) => k + 1);
    setStreamDone(true);
    setAppLoading(false);
    setError(null);
    setHistory([]);
    setReplayLabel(null);
    setRenderStatus("idle");
    setRenderUrl(null);
    setRenderError(null);
    setRenderProgress(null);
    setCanRender(false);
    setShowVideo(false);
    setCaptureWarning(null);
    setQuestionImage(null);
    setQuiz(null);
    setQuizLoading(false);
    setQuizError(null);
    setShowQuiz(false);
    setQuizChatContext("");
    pendingRender.current = null;
    sessionDocId.current = null;
  };

  const handleAsk = async (question: string, photoB64: string | null, _subject: string, code?: string) => {
    setReplayLabel(null);
    setAppLoading(true);
    setError(null);
    streamedExplanation.current = "";
    streamedSteps.current = [];
    pendingRender.current = null;
    sessionDocId.current = null;
    retryCount.current = 0;
    setRetryAttempt(0);
    setCanRender(false);
    setRenderStatus("idle");
    setRenderUrl(null);
    setRenderError(null);
    setRenderProgress(null);
    setShowVideo(false);
    setHistory([]);
    setQuiz(null);
    setQuizLoading(false);
    setQuizError(null);
    setShowQuiz(false);
    setQuizChatContext("");

    let frameB64: string | null = null;
    if (!photoB64) {
      try {
        frameB64 = (await videoRef.current?.captureFrame()) ?? null;
      } catch (err) {
        console.error("[handleAsk] Frame capture failed:", err);
      }
    }
    const videoContext = videoRef.current?.getVideoContext() ?? null;
    const isYouTube = (videoRef.current?.isYouTube() ?? false) && !frameB64 && !photoB64;

    if (!frameB64 && !photoB64 && (videoRef.current?.hasSource() ?? false)) {
      setCaptureWarning("Could not capture the video frame. Use Upload to send a screenshot for best results.");
    } else {
      setCaptureWarning(null);
    }
    const imgB64 = photoB64 || frameB64;
    setQuestionImage(imgB64 ? `data:image/jpeg;base64,${imgB64}` : null);

    // Kick off quiz generation in parallel (no waiting for user to click).
    // Important: do this AFTER captureFrame so we can include the same context.
    const myReqId = Date.now();
    quizReqId.current = myReqId;
    setQuizLoading(true);
    generateQuiz({
      frameB64,
      question,
      photoB64,
      history: [],
      videoContext,
      isYouTube,
      subject,
      code: code ?? null,
      referenceExplanation: null,
    })
      .then((q) => {
        if (quizReqId.current !== myReqId) return;
        setQuiz(q);
        setQuizError(null);
      })
      .catch((e) => {
        if (quizReqId.current !== myReqId) return;
        setQuizError(String(e));
      })
      .finally(() => {
        if (quizReqId.current !== myReqId) return;
        setQuizLoading(false);
      });

    createSession(question, !!frameB64, subject).then((id) => {
      if (id) sessionDocId.current = id;
    });

    const MAX_RETRIES        = 3;
    const FIRST_STEP_TIMEOUT = 120_000;
    const STEP_GAP_TIMEOUT   = 30_000;

    const clearStepTimer = () => {
      if (streamTimeout.current) { clearTimeout(streamTimeout.current); streamTimeout.current = null; }
    };

    const finalizeSuccess = (finalScript: AnimationScript) => {
      clearStepTimer();
      setStreamDone(true);
      setAppLoading(false);
      setRetryAttempt(0);
      setHistory([
        { role: "user",      content: question },
        { role: "assistant", content: finalScript.explanation },
      ]);
      if (sessionDocId.current) {
        updateSessionData(sessionDocId.current, finalScript);
      }
      pendingRender.current = { script: finalScript, question, subject };
      setCanRender(true);
    };

    const giveUp = (msg: string) => {
      clearStepTimer();
      if (wsCleanup.current) { wsCleanup.current(); wsCleanup.current = null; }
      setError(msg);
      setAppLoading(false);
      setStreamDone(true);
      setRetryAttempt(0);
    };

    const startStream = () => {
      if (wsCleanup.current) { wsCleanup.current(); wsCleanup.current = null; }

      streamedExplanation.current = "";
      streamedSteps.current = [];
      setScript({ explanation: "", steps: [] });
      setScriptKey((k) => k + 1);
      setStreamDone(false);

      const attempt = retryCount.current + 1;
      if (attempt > 1) {
        console.warn(`[handleAsk] Retry attempt ${attempt}/${MAX_RETRIES}`);
        setRetryAttempt(attempt);
      }

      clearStepTimer();
      streamTimeout.current = setTimeout(() => {
        if (streamedSteps.current.length === 0) {
          if (wsCleanup.current) { wsCleanup.current(); wsCleanup.current = null; }
          if (retryCount.current < MAX_RETRIES) {
            retryCount.current++;
            startStream();
          } else {
            giveUp("The AI failed to respond after 3 attempts. Please try again.");
          }
        }
      }, FIRST_STEP_TIMEOUT);

      wsCleanup.current = askQuestionStream(
        { frameB64, question, photoB64, history: [], videoContext, isYouTube, subject, code },
        {
          onExplanation: (text) => {
            streamedExplanation.current = text;
            setScript((prev) => prev ? { ...prev, explanation: text } : prev);
          },
          onStep: (step) => {
            clearStepTimer();
            streamedSteps.current = [...streamedSteps.current, step];
            setScript((prev) =>
              prev ? { ...prev, steps: [...prev.steps, step] } : prev
            );
            streamTimeout.current = setTimeout(() => {
              const partial: AnimationScript = {
                explanation: streamedExplanation.current,
                steps: streamedSteps.current,
              };
              finalizeSuccess(partial);
            }, STEP_GAP_TIMEOUT);
          },
          onDone: () => {
            clearStepTimer();
            const finalScript: AnimationScript = {
              explanation: streamedExplanation.current,
              steps: streamedSteps.current,
            };
            if (finalScript.steps.length === 0) {
              if (retryCount.current < MAX_RETRIES) {
                retryCount.current++;
                startStream();
              } else {
                giveUp("The AI couldn't generate animation steps after 3 attempts. Please try rephrasing.");
              }
              return;
            }
            finalizeSuccess(finalScript);
          },
          onError: (msg) => {
            clearStepTimer();
            if (streamedSteps.current.length > 0) {
              const partial: AnimationScript = {
                explanation: streamedExplanation.current,
                steps: streamedSteps.current,
              };
              finalizeSuccess(partial);
              return;
            }
            if (retryCount.current < MAX_RETRIES) {
              retryCount.current++;
              startStream();
            } else {
              giveUp(`Failed after 3 attempts: ${msg}`);
            }
          },
        },
      );
    };

    startStream();
  };

  const handleRender = () => {
    const pending = pendingRender.current;
    if (!pending || renderStatus === "rendering") return;
    setCanRender(false);
    setRenderStatus("rendering");
    setRenderUrl(null);
    setRenderError(null);
    setRenderProgress("Starting render pipeline...");
    triggerRender(pending.script, pending.question, pending.script.explanation, pending.subject)
      .then((jobId) =>
        pollRender(
          jobId,
          (url) => {
            setRenderStatus("done");
            setRenderUrl(url);
            setRenderProgress(null);
            setShowVideo(true);
            if (sessionDocId.current) updateSessionVideo(sessionDocId.current, url);
          },
          (err) => { setRenderStatus("failed"); setRenderError(err); setRenderProgress(null); setCanRender(true); },
          (progress) => { setRenderProgress(progress); },
        )
      )
      .catch((err) => { setRenderStatus("failed"); setRenderError(String(err)); setRenderProgress(null); setCanRender(true); });
  };

  const hasVideo = subject === "Math" || subject === "Physics";
  const question    = history.find(m => m.role === "user")?.content;
  const explanation = history.find(m => m.role === "assistant")?.content;
  const hero = HERO[subject];
  const scriptContext = buildScriptContext(script);
  const chatbotContext = [
    `Subject: ${subject}`,
    question ? `Current student question: ${question}` : "",
    explanation ? `Current explanation: ${explanation}` : "",
    quizChatContext ? `Quiz context:\n${quizChatContext}` : "",
    scriptContext,
  ]
    .filter(Boolean)
    .join("\n\n");

  return (
    <>
      {/* Hero / Ask section */}
      {!script && !appLoading && (
        <div className="text-center pt-6 pb-2 micro-fade-in">
          <h2 className="text-3xl font-black leading-tight" style={{ color: "var(--text)" }}>
            {hero.title}
          </h2>
          <p className="mt-2 text-sm font-semibold" style={{ color: "var(--text-muted)" }}>
            {hero.subtitle}
          </p>
        </div>
      )}

      {/* New Session button */}
      {(script || appLoading) && (
        <div className="flex justify-end">
          <button
            onClick={handleNewSession}
            className="btn-press flex items-center gap-2 text-xs font-bold px-4 py-2 rounded-xl transition-all"
            style={{ backgroundColor: "var(--surface-elevated)", color: "var(--accent)", border: "2px solid var(--card-border)" }}
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
              <line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/>
            </svg>
            New Session
          </button>
        </div>
      )}

      {/* Row 1: Video capture + Question input */}
      <div className={`grid grid-cols-1 gap-6 ${hasVideo ? "lg:grid-cols-5" : ""}`}>

        {/* Video card — only for Math / Physics */}
        {hasVideo && (
          <div className="lg:col-span-3 card-warm p-8">
            <div className="flex items-center gap-3 mb-5">
              <div
                className="w-9 h-9 rounded-xl flex items-center justify-center"
                style={{ backgroundColor: "var(--accent-light)" }}
              >
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="var(--accent)" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                  <polygon points="23 7 16 12 23 17 23 7"/><rect x="1" y="5" width="15" height="14" rx="2"/>
                </svg>
              </div>
              <h2 className="text-sm font-extrabold uppercase tracking-widest" style={{ color: "var(--text)" }}>
                Your Video
              </h2>
            </div>
            <VideoPlayer ref={videoRef} />
          </div>
        )}

        {/* Question card */}
        <div className={`card-warm p-8 ${hasVideo ? "lg:col-span-2" : ""}`}>
          <div className="flex items-center justify-between gap-3 mb-5">
            <div className="flex items-center gap-3">
            <div
              className="w-9 h-9 rounded-xl flex items-center justify-center"
              style={{ backgroundColor: "var(--accent-light)" }}
            >
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="var(--accent)" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                <circle cx="12" cy="12" r="10"/><path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3"/><line x1="12" y1="17" x2="12.01" y2="17"/>
              </svg>
            </div>
            <h2 className="text-sm font-extrabold uppercase tracking-widest" style={{ color: "var(--text)" }}>
              {QUESTION_HEADER[subject]}
            </h2>
            </div>
          </div>
          <QuestionPanel
            onAsk={handleAsk}
            isLoading={appLoading}
            subject={subject}
          />
          {captureWarning && (
            <div className="mt-3 px-3 py-2 rounded-xl text-xs font-bold"
              style={{ backgroundColor: "#FFFBEB", borderColor: "#FDE68A", color: "#92400E", border: "1px solid #FDE68A" }}>
              {captureWarning}
            </div>
          )}
          {error && (
            <div className="mt-4 px-4 py-3 rounded-2xl border text-sm font-bold"
              style={{ backgroundColor: "#FEF2F2", borderColor: "#FECACA", color: "#991B1B" }}>
              {error}
            </div>
          )}
        </div>
      </div>

      {/* Row 2: Animation / Video area */}
      <div ref={animationAreaRef} className="card-warm overflow-hidden">

        {showVideo && renderStatus === "done" ? (
          <ManimPlayer status={renderStatus} url={renderUrl} error={renderError} progress={renderProgress} />
        ) : (
          <AnimationCanvas script={script} scriptKey={scriptKey} streamDone={streamDone} />
        )}

        {/* Retry indicator */}
        {retryAttempt > 0 && appLoading && (
          <div
            className="flex items-center justify-center gap-2 px-4 py-2"
            style={{ backgroundColor: "#FFFBEB", borderTop: "1px solid #FDE68A" }}
          >
            <div className="w-2 h-2 rounded-full animate-pulse" style={{ backgroundColor: "#F59E0B" }} />
            <span className="text-xs font-bold" style={{ color: "#92400E" }}>
              Retrying... attempt {retryAttempt} of 3
            </span>
          </div>
        )}

        {/* Action bar */}
        <div
          className="flex items-center justify-between px-5 py-3"
          style={{ borderTop: "2px solid var(--card-border)", backgroundColor: "var(--surface-elevated)" }}
        >
          <div className="flex items-center gap-2">
            {showVideo && renderStatus === "done" && (
              <button
                onClick={() => setShowVideo(false)}
                className="btn-press text-xs font-bold px-3 py-1.5 rounded-full transition-all"
                style={{ backgroundColor: "var(--brown-light)", color: "var(--brown)" }}
              >
                Show Live Animation
              </button>
            )}
            {!showVideo && renderStatus === "done" && (
              <button
                onClick={() => setShowVideo(true)}
                className="btn-press text-xs font-bold px-3 py-1.5 rounded-full transition-all"
                style={{ backgroundColor: "var(--accent)", color: "var(--text-on-accent)" }}
              >
                Show Polished Video
              </button>
            )}
            {replayLabel && (
              <span
                className="text-xs font-bold px-2.5 py-0.5 rounded-full"
                style={{ backgroundColor: "var(--brown-light)", color: "var(--brown-mid)" }}
              >
                Saved session
              </span>
            )}
          </div>

          <div className="flex items-center gap-2">
            {script && streamDone && (
              <button
                onClick={() => { if (quiz) setShowQuiz(true); }}
                disabled={!quiz || quizLoading}
                className="btn-press text-xs font-bold px-4 py-2 rounded-full transition-all"
                style={{
                  backgroundColor: !quiz || quizLoading ? "var(--accent-light)" : "var(--gold)",
                  color: !quiz || quizLoading ? "var(--accent)" : "var(--gold-dark)",
                  opacity: !quiz || quizLoading ? 0.75 : 1,
                }}
                title={quizLoading ? "Preparing quiz..." : !quiz ? "Quiz not ready" : "Take a quiz"}
              >
                {quizLoading ? "Preparing Quiz..." : quiz ? "Take a Quiz" : "Quiz not ready"}
              </button>
            )}
            {canRender && renderStatus === "idle" && (
              <button
                onClick={handleRender}
                className="btn-press micro-glow micro-pop flex items-center gap-1.5 text-xs font-bold px-4 py-2 rounded-full transition-all"
                style={{ backgroundColor: "var(--accent)", color: "#fff" }}
              >
                Render Polished Video
              </button>
            )}
            {renderStatus === "rendering" && (
              <span className="flex items-center gap-2 text-xs font-bold" style={{ color: "var(--brown-mid)" }}>
                <span className="flex gap-0.5">
                  {[0,1,2].map(i => (
                    <span key={i} className="w-1.5 h-1.5 rounded-full animate-bounce"
                          style={{ backgroundColor: "var(--accent)", animationDelay: `${i*0.12}s` }} />
                  ))}
                </span>
                {renderProgress || "Rendering..."}
              </span>
            )}
            {renderStatus === "failed" && canRender && (
              <button
                onClick={handleRender}
                className="btn-press text-xs font-bold px-3 py-1.5 rounded-full"
                style={{ backgroundColor: "#FEF2F2", color: "#991B1B" }}
              >
                Retry
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Quiz area */}
      {quizError && script && streamDone && (
        <div className="mt-4 px-4 py-3 rounded-2xl border text-sm font-bold"
          style={{ backgroundColor: "#FEF2F2", borderColor: "#FECACA", color: "#991B1B" }}>
          Quiz generation failed: {quizError}
        </div>
      )}
      {showQuiz && quiz && (
        <div className="mt-6">
          <QuizPanel
            quiz={quiz}
            onContextChange={setQuizChatContext}
            onClose={() => {
              setShowQuiz(false);
              setShowVideo(false);
              // Reset animation to beginning so user can re-watch the explanation
              setScriptKey((k) => k + 1);
              // Scroll to animation area after a brief delay
              setTimeout(() => {
                animationAreaRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
              }, 100);
            }}
          />
        </div>
      )}

      {/* Row 3: Q & A card */}
      {question && (
        <div className="card-warm p-6 space-y-5 micro-fade-in">
          <div className="flex items-start gap-3">
            <div
              className="w-8 h-8 rounded-xl flex items-center justify-center text-xs font-black shrink-0"
              style={{ backgroundColor: "var(--accent)", color: "#fff" }}
            >
              Q
            </div>
            <div className="pt-1 flex-1">
              <p className="text-xs font-bold uppercase tracking-widest mb-1" style={{ color: "var(--text-muted)" }}>
                Your Question
              </p>
              <p className="text-sm font-bold leading-relaxed" style={{ color: "var(--brown-dark)" }}>
                {question}
              </p>
              {questionImage && (
                <img
                  src={questionImage}
                  alt="Captured frame"
                  className="mt-3 rounded-xl border max-h-40"
                  style={{ borderColor: "var(--border)" }}
                />
              )}
            </div>
          </div>

          <div style={{ height: 1, backgroundColor: "var(--border)" }} />

          {explanation && (
            <div className="flex items-start gap-3">
              <div
                className="w-8 h-8 rounded-xl flex items-center justify-center text-xs font-black shrink-0"
                style={{ backgroundColor: "var(--accent)", color: "var(--text-on-accent)" }}
              >
                A
              </div>
              <div className="pt-1">
                <p className="text-xs font-bold uppercase tracking-widest mb-1" style={{ color: "var(--text-muted)" }}>
                  Explanation
                </p>
                <div className="text-sm font-semibold leading-relaxed" style={{ color: "#4A3228" }}>
                  <MathText text={explanation} />
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      <FloatingChatbot
        subject={subject}
        contextText={chatbotContext}
        contextImageDataUrl={questionImage ?? undefined}
      />
    </>
  );
}
