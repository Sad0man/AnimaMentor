"use client";

import { useRef, useState } from "react";

type Subject = "Math" | "Physics" | "Algo" | "Coding";

interface Props {
  onAsk: (question: string, photoB64: string | null, subject: string, code?: string) => void;
  isLoading: boolean;
  subject: Subject;
}

export function QuestionPanel({ onAsk, isLoading, subject }: Props) {
  const [question,     setQuestion]     = useState("");
  const [photoPreview, setPhotoPreview] = useState<string | null>(null);
  const [photoB64,     setPhotoB64]     = useState<string | null>(null);
  const [code,         setCode]         = useState("");
  const fileRef = useRef<HTMLInputElement>(null);

  const handleFilePhoto = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (ev) => {
      const result = ev.target?.result as string;
      setPhotoPreview(result);
      setPhotoB64(result.split(",")[1]);
    };
    reader.readAsDataURL(file);
  };

  const canSubmit = () => {
    if (isLoading) return false;
    if (subject === "Algo") return code.trim().length > 0;
    return question.trim().length > 0;
  };

  const submit = () => {
    if (!canSubmit()) return;
    onAsk(
      question.trim() || (subject === "Algo" ? "Trace this code step by step" : ""),
      photoB64,
      subject,
      subject === "Algo" ? code.trim() : undefined,
    );
    setQuestion("");
    setCode("");
    setPhotoPreview(null);
    setPhotoB64(null);
    if (fileRef.current) fileRef.current.value = "";
  };

  const placeholder = (() => {
    switch (subject) {
      case "Physics": return "e.g. Draw the free body diagram of a block on an inclined plane";
      case "Algo":    return "e.g. What does this code do? (optional — code is required above)";
      case "Coding":  return "Paste any CP/interview problem (Codeforces, LeetCode, etc.)...\n\nThe full problem statement with constraints works best!";
      default:        return "e.g. Why does completing the square work?";
    }
  })();

  return (
    <div className="flex flex-col gap-4">

      {/* Algo: code textarea */}
      {subject === "Algo" && (
        <div>
          <p className="text-xs font-bold uppercase tracking-widest mb-2" style={{ color: "var(--text-muted)" }}>
            Your Code
          </p>
          <textarea
            value={code}
            onChange={(e) => setCode(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) submit(); }}
            placeholder="def two_sum(nums, target):&#10;    ..."
            rows={10}
            className="w-full border-2 rounded-2xl px-5 py-4 text-sm placeholder-stone-400 focus:outline-none resize-none font-mono micro-focus"
            style={{
              borderColor: "var(--card-border)",
              backgroundColor: "var(--code-input-bg)",
              color: "var(--code-input-text)",
            }}
          />
        </div>
      )}

      {/* Question textarea */}
      <div>
        <p className="text-xs font-bold uppercase tracking-widest mb-2" style={{ color: "var(--text-muted)" }}>
          {subject === "Algo" ? "Question (optional)" : "My question"}
        </p>
        <textarea
          value={question}
          onChange={(e) => setQuestion(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) submit(); }}
          placeholder={placeholder}
          rows={subject === "Coding" ? 12 : subject === "Algo" ? 2 : 5}
          className="w-full border-2 rounded-2xl px-5 py-4 text-sm placeholder-stone-300 focus:outline-none resize-none font-semibold micro-focus"
          style={{
            borderColor: "var(--card-border)",
            backgroundColor: "var(--input-bg)",
            color: "var(--text)",
          }}
        />
        <p className="text-xs font-semibold mt-1" style={{ color: "var(--text-muted)", opacity: 0.6 }}>
          Ctrl + Enter to send
        </p>
      </div>

      {/* Photo preview */}
      {photoPreview && (
        <div className="relative inline-block w-fit">
          <img src={photoPreview} alt="Problem photo" className="max-h-28 rounded-xl border" style={{ borderColor: "var(--card-border)" }} />
          <button
            onClick={() => { setPhotoPreview(null); setPhotoB64(null); }}
            className="absolute -top-2 -right-2 w-6 h-6 rounded-full text-xs font-black flex items-center justify-center"
            style={{ backgroundColor: "var(--red)", color: "#fff" }}
          >
            x
          </button>
        </div>
      )}

      {/* Actions */}
      <div className="flex gap-3 mt-1">
        {subject !== "Algo" && (
          <>
            <button
              onClick={() => fileRef.current?.click()}
              className="btn-press flex items-center gap-2 px-5 py-3 rounded-xl text-sm font-bold"
              style={{ backgroundColor: "var(--gold)", color: "var(--gold-dark)", boxShadow: "0 2px 8px rgba(245,197,66,0.3)" }}
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/>
              </svg>
              Upload
            </button>
            <input ref={fileRef} type="file" accept="image/*" className="hidden" onChange={handleFilePhoto} />
          </>
        )}

        <button
          onClick={submit}
          disabled={!canSubmit()}
          className="btn-press micro-glow flex-1 py-3 rounded-xl text-sm font-bold"
          style={{
            backgroundColor: !canSubmit() ? "var(--accent-light)" : "var(--accent)",
            color: !canSubmit() ? "var(--accent)" : "var(--text-on-accent)",
            borderRadius: "14px",
            opacity: !canSubmit() ? 0.7 : 1,
            boxShadow: canSubmit() ? "0 3px 12px rgba(43,165,176,0.3)" : "none",
          }}
        >
          {isLoading ? (
            <span className="flex items-center justify-center gap-2">
              <span className="w-4 h-4 rounded-full border-2 border-white border-t-transparent animate-spin" />
              Thinking...
            </span>
          ) : (
            "Ask AnimaMentor"
          )}
        </button>
      </div>
    </div>
  );
}
