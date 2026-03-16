"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { askChatbot } from "@/lib/api";
import { ChatMessage, ChatbotAttachment, ChatbotMessage } from "@/lib/types";
import { MathText } from "@/components/MathText";

type Subject = "Math" | "Physics" | "Algo" | "Coding";

interface FloatingChatbotProps {
  subject: Subject;
  contextText?: string;
  contextImageDataUrl?: string;
}

type Point = { x: number; y: number };
type PendingAttachment = {
  id: string;
  name: string;
  mime: string;
  size: number;
  b64: string;
  dataUrl: string;
};

const ICON_SIZE = 56;
const EDGE_GAP = 16;
const MAX_ATTACHMENTS = 5;
const MAX_FILE_SIZE_BYTES = 12 * 1024 * 1024;
const MAX_TOTAL_BYTES = 30 * 1024 * 1024;

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

function getPanelSize() {
  if (typeof window === "undefined") return { width: 360, height: 520 };
  return {
    width: Math.min(360, Math.floor(window.innerWidth * 0.88)),
    height: Math.min(520, Math.floor(window.innerHeight * 0.65)),
  };
}

function formatBytes(size: number): string {
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
  return `${(size / (1024 * 1024)).toFixed(1)} MB`;
}

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = (ev) => resolve(String(ev.target?.result || ""));
    reader.onerror = () => reject(new Error("Failed to read file."));
    reader.readAsDataURL(file);
  });
}

function fileKind(mime?: string | null, name?: string | null): "image" | "audio" | "pdf" | "doc" | "sheet" | "slide" | "text" | "file" {
  const lowerMime = (mime || "").toLowerCase();
  const lowerName = (name || "").toLowerCase();
  const ext = lowerName.includes(".") ? lowerName.split(".").pop() || "" : "";

  if (lowerMime.startsWith("image/")) return "image";
  if (lowerMime.startsWith("audio/")) return "audio";
  if (lowerMime.includes("pdf") || ext === "pdf") return "pdf";
  if (lowerMime.includes("word") || ["doc", "docx"].includes(ext)) return "doc";
  if (lowerMime.includes("sheet") || ["xls", "xlsx", "csv"].includes(ext)) return "sheet";
  if (lowerMime.includes("presentation") || ["ppt", "pptx"].includes(ext)) return "slide";
  if (lowerMime.startsWith("text/") || ["txt", "md", "json", "py", "ts", "tsx", "js", "java", "cpp", "c"].includes(ext)) return "text";
  return "file";
}

function attachmentBadge(kind: ReturnType<typeof fileKind>): { label: string; bg: string; color: string } {
  if (kind === "image") return { label: "IMG", bg: "#DDF2FF", color: "#0B69A3" };
  if (kind === "audio") return { label: "AUD", bg: "#FDEAC7", color: "#8A4B00" };
  if (kind === "pdf") return { label: "PDF", bg: "#FFE1E1", color: "#B42318" };
  if (kind === "doc") return { label: "DOC", bg: "#E6EDFF", color: "#2249B2" };
  if (kind === "sheet") return { label: "XLS", bg: "#DEF7E4", color: "#146C32" };
  if (kind === "slide") return { label: "PPT", bg: "#FFE8D8", color: "#A64A00" };
  if (kind === "text") return { label: "TXT", bg: "#EEEFF2", color: "#334155" };
  return { label: "FILE", bg: "#EEEFF2", color: "#334155" };
}

function AttachmentChip({ name, mime }: { name?: string; mime?: string }) {
  const kind = fileKind(mime, name);
  const badge = attachmentBadge(kind);
  return (
    <div className="mt-2 inline-flex max-w-full items-center gap-2 rounded-lg border px-2 py-1 text-[11px] font-bold" style={{ borderColor: "var(--card-border)", backgroundColor: "var(--bg-light)" }}>
      <span className="rounded px-1.5 py-0.5 text-[10px] font-black" style={{ backgroundColor: badge.bg, color: badge.color }}>
        {badge.label}
      </span>
      <span className="truncate" title={name || "Attachment"} style={{ color: "var(--text)" }}>
        {name || "Attachment"}
      </span>
    </div>
  );
}

function normalizeFractionTokens(expr: string): string {
  return expr.replace(
    /(\([^()\n]+\)|[A-Za-z0-9]+)\s*\/\s*(\([^()\n]+\)|[A-Za-z0-9]+)/g,
    (_match, num: string, den: string) => `\\frac{${num.trim()}}{${den.trim()}}`,
  );
}

function formatAssistantMath(raw: string, subject: Subject): string {
  if (subject !== "Math" && subject !== "Physics") return raw;

  // Keep existing explicit LaTeX untouched.
  if (/\$\$[\s\S]+?\$\$|\$[^$]+\$|\\\([\s\S]+?\\\)|\\\[[\s\S]+?\\\]/.test(raw)) {
    return raw;
  }

  const eqLike = /[=]|∫|\bintegral\b|\bderivative\b|\blim\b|\bd\/dx\b/i;
  const hasMath = /[xXyYztuvw]|\d\s*[+\-*/^]\s*\d/.test(raw);
  if (!eqLike.test(raw) && !hasMath) return raw;

  let out = raw;

  // Turn equation substrings into display blocks so each equation appears on a new line.
  out = out.replace(
    /([A-Za-z0-9()\[\]{}\\^+\-*/\s]+=[A-Za-z0-9()\[\]{}\\^+\-*/\s]+)/g,
    (chunk) => {
      const trimmed = chunk.trim();
      if (trimmed.length < 5) return chunk;
      const latex = normalizeFractionTokens(trimmed);
      return `\n$$${latex}$$\n`;
    },
  );

  // If we still have plain slash fractions, render those terms in inline math.
  out = out.replace(
    /(\([^()\n]+\)|[A-Za-z0-9]+)\s*\/\s*(\([^()\n]+\)|[A-Za-z0-9]+)/g,
    (_m, num: string, den: string) => `$\\frac{${num.trim()}}{${den.trim()}}$`,
  );

  // Clean repeated blank lines introduced during block insertion.
  out = out.replace(/\n{3,}/g, "\n\n").trim();
  return out;
}

export function FloatingChatbot({ subject, contextText, contextImageDataUrl }: FloatingChatbotProps) {
  const [open, setOpen] = useState(false);
  const [input, setInput] = useState("");
  const [isSending, setIsSending] = useState(false);
  const [isRecording, setIsRecording] = useState(false);
  const [showHint, setShowHint] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [attachments, setAttachments] = useState<PendingAttachment[]>([]);
  const [iconPos, setIconPos] = useState<Point | null>(null);
  const [panelPos, setPanelPos] = useState<Point | null>(null);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const dragRef = useRef<{ target: "icon" | "panel"; offsetX: number; offsetY: number } | null>(null);
  const dragMovedRef = useRef(false);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<BlobPart[]>([]);

  const greeting = useMemo(
    () => `Hi! I am your AnimaMentor Chatbot for ${subject}. Ask me anything about the lesson.`,
    [subject],
  );

  const [messages, setMessages] = useState<ChatbotMessage[]>([
    { role: "assistant", content: greeting },
  ]);

  useEffect(() => {
    setShowHint(true);
    const timer = window.setTimeout(() => setShowHint(false), 4500);
    return () => window.clearTimeout(timer);
  }, []);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const { width: panelW, height: panelH } = getPanelSize();
    const nextIcon = {
      x: Math.max(EDGE_GAP, window.innerWidth - ICON_SIZE - 24),
      y: Math.max(EDGE_GAP, window.innerHeight - ICON_SIZE - 78),
    };
    const nextPanel = {
      x: Math.max(EDGE_GAP, window.innerWidth - panelW - 24),
      y: Math.max(EDGE_GAP, window.innerHeight - panelH - ICON_SIZE - 36),
    };
    setIconPos(nextIcon);
    setPanelPos(nextPanel);
  }, []);

  useEffect(() => {
    return () => {
      try {
        recorderRef.current?.stop();
      } catch {
        // Ignore cleanup recorder stop errors.
      }
      streamRef.current?.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
      recorderRef.current = null;
    };
  }, []);

  const clampIcon = useCallback((x: number, y: number): Point => {
    if (typeof window === "undefined") return { x, y };
    return {
      x: clamp(x, EDGE_GAP, window.innerWidth - ICON_SIZE - EDGE_GAP),
      y: clamp(y, EDGE_GAP, window.innerHeight - ICON_SIZE - EDGE_GAP),
    };
  }, []);

  const clampPanel = useCallback((x: number, y: number): Point => {
    if (typeof window === "undefined") return { x, y };
    const { width, height } = getPanelSize();
    return {
      x: clamp(x, EDGE_GAP, window.innerWidth - width - EDGE_GAP),
      y: clamp(y, EDGE_GAP, window.innerHeight - height - EDGE_GAP),
    };
  }, []);

  useEffect(() => {
    const onResize = () => {
      setIconPos((prev) => (prev ? clampIcon(prev.x, prev.y) : prev));
      setPanelPos((prev) => (prev ? clampPanel(prev.x, prev.y) : prev));
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, [clampIcon, clampPanel]);

  useEffect(() => {
    if (!open || !iconPos) return;
    setPanelPos((prev) => {
      if (prev) return prev;
      const { width } = getPanelSize();
      const nearIconX = iconPos.x + ICON_SIZE - width;
      const nearIconY = iconPos.y - 12;
      return clampPanel(nearIconX, nearIconY);
    });
  }, [open, iconPos, clampPanel]);

  const removeAttachment = (id: string) => {
    setAttachments((prev) => prev.filter((a) => a.id !== id));
  };

  const onPickAttachment = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const incoming = Array.from(e.target.files ?? []);
    if (!incoming.length) return;

    const currentTotal = attachments.reduce((acc, a) => acc + a.size, 0);
    let nextTotal = currentTotal;
    const availableSlots = MAX_ATTACHMENTS - attachments.length;
    const filesToProcess = incoming.slice(0, Math.max(0, availableSlots));

    if (incoming.length > availableSlots) {
      setError(`Only ${MAX_ATTACHMENTS} attachments are allowed per message.`);
    }

    const added: PendingAttachment[] = [];
    for (const file of filesToProcess) {
      if (file.size > MAX_FILE_SIZE_BYTES) {
        setError(`\"${file.name}\" is too large (${formatBytes(file.size)}). Max file size is 12 MB.`);
        continue;
      }
      if (nextTotal + file.size > MAX_TOTAL_BYTES) {
        setError("Total attachment size cannot exceed 30 MB.");
        continue;
      }
      try {
        const dataUrl = await readFileAsDataUrl(file);
        if (!dataUrl.includes(",")) {
          setError(`Could not process \"${file.name}\".`);
          continue;
        }
        added.push({
          id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
          name: file.name || "attachment",
          mime: file.type || "application/octet-stream",
          size: file.size,
          b64: dataUrl.split(",")[1],
          dataUrl,
        });
        nextTotal += file.size;
      } catch {
        setError(`Failed to read \"${file.name}\".`);
      }
    }

    if (added.length) {
      setAttachments((prev) => [...prev, ...added]);
      setError(null);
    }

    if (fileInputRef.current) fileInputRef.current.value = "";
  };

  const toggleRecording = async () => {
    if (isRecording) {
      try {
        recorderRef.current?.stop();
      } catch {
        setError("Could not stop recording cleanly.");
      }
      return;
    }

    if (attachments.length >= MAX_ATTACHMENTS) {
      setError(`Only ${MAX_ATTACHMENTS} attachments are allowed per message.`);
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const recorder = new MediaRecorder(stream);
      chunksRef.current = [];
      recorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) chunksRef.current.push(ev.data);
      };
      recorder.onstop = async () => {
        const mime = recorder.mimeType || "audio/webm";
        const blob = new Blob(chunksRef.current, { type: mime });
        stream.getTracks().forEach((t) => t.stop());
        streamRef.current = null;
        recorderRef.current = null;
        setIsRecording(false);

        if (blob.size === 0) {
          setError("No audio was captured. Please try again.");
          return;
        }
        if (blob.size > MAX_FILE_SIZE_BYTES) {
          setError("Recorded audio is too large. Please record a shorter clip.");
          return;
        }

        const total = attachments.reduce((acc, a) => acc + a.size, 0);
        if (total + blob.size > MAX_TOTAL_BYTES) {
          setError("Total attachment size cannot exceed 30 MB.");
          return;
        }

        const fileName = `voice-note-${new Date().toISOString().replace(/[:.]/g, "-")}.webm`;
        const dataUrl = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = (ev) => resolve(String(ev.target?.result || ""));
          reader.onerror = () => reject(new Error("Failed to read recording."));
          reader.readAsDataURL(blob);
        });
        if (!dataUrl.includes(",")) {
          setError("Could not process recorded audio.");
          return;
        }

        setAttachments((prev) => [
          ...prev,
          {
            id: `${Date.now()}-recorded`,
            name: fileName,
            mime,
            size: blob.size,
            b64: dataUrl.split(",")[1],
            dataUrl,
          },
        ]);
        setError(null);
      };

      recorderRef.current = recorder;
      streamRef.current = stream;
      recorder.start();
      setIsRecording(true);
      setError(null);
    } catch {
      setError("Microphone access was denied or unavailable.");
      setIsRecording(false);
    }
  };

  const bindDrag = useCallback((target: "icon" | "panel", startClientX: number, startClientY: number) => {
    const current = target === "icon" ? iconPos : panelPos;
    if (!current) return;

    dragMovedRef.current = false;
    dragRef.current = {
      target,
      offsetX: startClientX - current.x,
      offsetY: startClientY - current.y,
    };

    const onMove = (ev: MouseEvent | TouchEvent) => {
      const isTouch = "touches" in ev;
      const clientX = isTouch ? ev.touches[0]?.clientX ?? 0 : (ev as MouseEvent).clientX;
      const clientY = isTouch ? ev.touches[0]?.clientY ?? 0 : (ev as MouseEvent).clientY;
      const drag = dragRef.current;
      if (!drag) return;
      dragMovedRef.current = true;

      const nextX = clientX - drag.offsetX;
      const nextY = clientY - drag.offsetY;
      if (drag.target === "icon") {
        setIconPos(clampIcon(nextX, nextY));
      } else {
        setPanelPos(clampPanel(nextX, nextY));
      }
    };

    const onUp = () => {
      dragRef.current = null;
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
      window.removeEventListener("touchmove", onMove);
      window.removeEventListener("touchend", onUp);
    };

    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    window.addEventListener("touchmove", onMove, { passive: true });
    window.addEventListener("touchend", onUp);
  }, [iconPos, panelPos, clampIcon, clampPanel]);

  const send = async () => {
    const question = input.trim();
    if ((!question && attachments.length === 0) || isSending) return;

    const mappedAttachments: ChatbotAttachment[] = attachments.map((a) => ({
      name: a.name,
      mime: a.mime,
      dataUrl: a.dataUrl,
    }));
    const firstImage = attachments.find((a) => a.mime.startsWith("image/"));

    const userMessage: ChatbotMessage = {
      role: "user",
      content: question || "[Attachment]",
      imageDataUrl: firstImage?.dataUrl,
      attachments: mappedAttachments,
    };

    const nextMessages = [...messages, userMessage];
    setMessages(nextMessages);
    setInput("");
    setError(null);
    setIsSending(true);

    try {
      const history: ChatMessage[] = nextMessages.slice(-12).map((m) => ({
        role: m.role,
        content: m.content,
      }));

      const answer = await askChatbot({
        subject,
        question: question || "Please analyze the attached file and help me.",
        history,
        imageB64:
          (firstImage?.b64 ?? null)
          ?? (contextImageDataUrl?.split(",")[1] ?? null),
        attachmentB64: null,
        attachmentMime: null,
        attachmentName: null,
        attachments: attachments.map((a) => ({
          b64: a.b64,
          mime: a.mime,
          name: a.name,
        })),
        context: contextText ?? null,
      });

      setMessages((prev) => [...prev, { role: "assistant", content: answer }]);
      setAttachments([]);
    } catch (err) {
      setError(String(err));
    } finally {
      setIsSending(false);
    }
  };

  const hintStyle = useMemo(() => {
    const x = iconPos?.x ?? EDGE_GAP;
    const y = iconPos?.y ?? EDGE_GAP;
    const left = clamp(x - 196, EDGE_GAP, (typeof window !== "undefined" ? window.innerWidth : 1024) - 210);
    return {
      left,
      top: y + 10,
    };
  }, [iconPos]);

  return (
    <>
      {showHint && (
        <div
          className="pointer-events-none fixed z-[52] rounded-full border px-3 py-2 text-xs font-black shadow-lg"
          style={{
            left: hintStyle.left,
            top: hintStyle.top,
            borderColor: "var(--card-border)",
            backgroundColor: "var(--surface-elevated)",
            color: "var(--text)",
            animation: "chatbotHintInOut 4.5s ease forwards",
          }}
        >
          Ask the AnimaMentor
        </div>
      )}

      {open && (
        <div
          className="w-[88vw] max-w-[360px] h-[65vh] max-h-[520px] mb-3 rounded-2xl border-2 flex flex-col overflow-hidden shadow-2xl micro-fade-in"
          style={{
            position: "fixed",
            left: panelPos?.x ?? EDGE_GAP,
            top: panelPos?.y ?? EDGE_GAP,
            zIndex: 50,
            backgroundColor: "var(--surface-elevated)",
            borderColor: "var(--card-border)",
          }}
        >
          <div
            className="px-4 py-3 border-b flex items-center justify-between cursor-move select-none"
            style={{ borderColor: "var(--card-border)", backgroundColor: "var(--accent-light)" }}
            onMouseDown={(e) => bindDrag("panel", e.clientX, e.clientY)}
            onTouchStart={(e) => {
              const touch = e.touches[0];
              if (!touch) return;
              bindDrag("panel", touch.clientX, touch.clientY);
            }}
          >
            <div>
              <p className="text-sm font-black" style={{ color: "var(--text)" }}>AnimaMentor Chatbot</p>
              <p className="text-[11px] font-bold" style={{ color: "var(--text-muted)" }}>{subject} context</p>
            </div>
            <div className="flex items-center gap-2">
              <svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true" style={{ color: "var(--text-muted)" }}>
                <circle cx="4" cy="4" r="1.2" />
                <circle cx="8" cy="4" r="1.2" />
                <circle cx="12" cy="4" r="1.2" />
                <circle cx="4" cy="8" r="1.2" />
                <circle cx="8" cy="8" r="1.2" />
                <circle cx="12" cy="8" r="1.2" />
                <circle cx="4" cy="12" r="1.2" />
                <circle cx="8" cy="12" r="1.2" />
                <circle cx="12" cy="12" r="1.2" />
              </svg>
            <button
              onClick={() => setOpen(false)}
              className="w-8 h-8 rounded-full font-black"
              style={{ backgroundColor: "var(--surface-elevated)", color: "var(--text)" }}
              aria-label="Close chatbot"
            >
              x
            </button>
            </div>
          </div>

          <div className="flex-1 overflow-y-auto p-3 space-y-3" style={{ backgroundColor: "var(--bg-light)" }}>
            {messages.map((m, idx) => (
              <div key={idx} className={`flex ${m.role === "user" ? "justify-end" : "justify-start"}`}>
                <div
                  className="max-w-[85%] px-3 py-2 rounded-2xl text-sm font-semibold leading-relaxed"
                  style={{
                    backgroundColor: m.role === "user" ? "var(--accent)" : "var(--surface-elevated)",
                    color: m.role === "user" ? "var(--text-on-accent)" : "var(--text)",
                    border: m.role === "assistant" ? "1px solid var(--card-border)" : "none",
                  }}
                >
                  <div className="whitespace-pre-wrap">
                    <MathText text={m.role === "assistant" ? formatAssistantMath(m.content, subject) : m.content} />
                  </div>
                  {m.imageDataUrl && (
                    <img
                      src={m.imageDataUrl}
                      alt="Uploaded"
                      className="mt-2 rounded-xl border max-h-32"
                      style={{ borderColor: "var(--card-border)" }}
                    />
                  )}
                  {m.attachments && m.attachments.length > 0 && (
                    <div className="mt-2 space-y-1">
                      {m.attachments.map((a, i) => (
                        <div key={`${a.name}-${i}`}>
                          {a.mime.startsWith("image/") && a.dataUrl ? (
                            <img src={a.dataUrl} alt={a.name} className="rounded-xl border max-h-28" style={{ borderColor: "var(--card-border)" }} />
                          ) : a.mime.startsWith("audio/") && a.dataUrl ? (
                            <audio controls src={a.dataUrl} className="max-w-[220px]" />
                          ) : (
                            <AttachmentChip name={a.name} mime={a.mime} />
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                  {!m.imageDataUrl && m.attachmentName && (
                    <AttachmentChip name={m.attachmentName} mime={m.attachmentMime} />
                  )}
                </div>
              </div>
            ))}
            {isSending && (
              <div className="text-xs font-bold" style={{ color: "var(--text-muted)" }}>
                AnimaMentor is thinking...
              </div>
            )}
          </div>

          <div className="p-3 border-t" style={{ borderColor: "var(--card-border)", backgroundColor: "var(--surface-elevated)" }}>
            {attachments.length > 0 && (
              <div className="mb-2 max-h-36 overflow-auto space-y-2 pr-1">
                {attachments.map((a) => (
                  <div key={a.id} className="relative inline-flex max-w-full items-center gap-2 pr-6">
                    {a.mime.startsWith("image/") ? (
                      <img src={a.dataUrl} alt={a.name} className="h-16 rounded-lg border" style={{ borderColor: "var(--card-border)" }} />
                    ) : a.mime.startsWith("audio/") ? (
                      <audio controls src={a.dataUrl} className="max-w-[220px]" />
                    ) : (
                      <AttachmentChip name={`${a.name} (${formatBytes(a.size)})`} mime={a.mime} />
                    )}
                    <button
                      onClick={() => removeAttachment(a.id)}
                      className="absolute -top-2 right-0 w-5 h-5 rounded-full text-[10px] font-black"
                      style={{ backgroundColor: "var(--red)", color: "white" }}
                      aria-label={`Remove ${a.name}`}
                    >
                      x
                    </button>
                  </div>
                ))}
              </div>
            )}

            <textarea
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  send();
                }
              }}
              placeholder="Ask your doubt here..."
              rows={2}
              className="w-full rounded-xl border px-3 py-2 text-sm font-semibold focus:outline-none micro-focus resize-none"
              style={{
                borderColor: "var(--card-border)",
                backgroundColor: "var(--input-bg)",
                color: "var(--text)",
              }}
            />

            {error && (
              <p className="mt-1 text-[11px] font-bold" style={{ color: "var(--red)" }}>
                {error}
              </p>
            )}

            <div className="mt-2 flex items-center gap-2">
              <button
                onClick={() => fileInputRef.current?.click()}
                className="btn-press px-3 py-2 rounded-lg text-xs font-bold"
                style={{ backgroundColor: "var(--gold)", color: "var(--gold-dark)" }}
              >
                Attach
              </button>
              <input
                ref={fileInputRef}
                type="file"
                accept="image/*,audio/*,.pdf,.doc,.docx,.txt,.rtf,.csv,.xls,.xlsx,.ppt,.pptx"
                multiple
                className="hidden"
                onChange={onPickAttachment}
              />

              <button
                onClick={toggleRecording}
                className="btn-press px-3 py-2 rounded-lg text-xs font-bold"
                style={{
                  backgroundColor: isRecording ? "#FCA5A5" : "#DDEDF7",
                  color: isRecording ? "#7F1D1D" : "#0F4C75",
                }}
                aria-label={isRecording ? "Stop recording" : "Record audio"}
                title={isRecording ? "Stop recording" : "Record audio"}
              >
                <span className="inline-flex items-center gap-1">
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                    <path d="M12 15a3 3 0 0 0 3-3V6a3 3 0 1 0-6 0v6a3 3 0 0 0 3 3Zm-1 4.93V22h2v-2.07A8.01 8.01 0 0 0 20 12h-2a6 6 0 1 1-12 0H4a8.01 8.01 0 0 0 7 7.93Z" />
                  </svg>
                  {isRecording ? "Stop" : "Record"}
                </span>
              </button>

              <button
                onClick={send}
                disabled={isSending || (!input.trim() && attachments.length === 0)}
                className="btn-press flex-1 px-3 py-2 rounded-lg text-xs font-bold"
                style={{
                  backgroundColor: isSending || (!input.trim() && attachments.length === 0) ? "var(--accent-light)" : "var(--accent)",
                  color: isSending || (!input.trim() && attachments.length === 0) ? "var(--accent)" : "var(--text-on-accent)",
                }}
              >
                {isSending ? "Sending..." : "Send"}
              </button>
            </div>
          </div>
        </div>
      )}

      <button
        onMouseDown={(e) => bindDrag("icon", e.clientX, e.clientY)}
        onTouchStart={(e) => {
          const touch = e.touches[0];
          if (!touch) return;
          bindDrag("icon", touch.clientX, touch.clientY);
        }}
        onClick={() => {
          if (dragMovedRef.current) {
            dragMovedRef.current = false;
            return;
          }
          setOpen((v) => !v);
        }}
        className="btn-press w-14 h-14 rounded-full shadow-xl flex items-center justify-center"
        style={{
          position: "fixed",
          left: iconPos?.x ?? EDGE_GAP,
          top: iconPos?.y ?? EDGE_GAP,
          zIndex: 51,
          backgroundColor: "var(--accent)",
          color: "var(--text-on-accent)",
          border: "2px solid var(--accent-light)",
          cursor: "grab",
        }}
        aria-label="Open AnimaMentor chatbot"
        title="AnimaMentor Chatbot"
      >
        <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
          <path d="M21 11.5a8.5 8.5 0 0 1-8.5 8.5H6l-3 3v-6.5A8.5 8.5 0 1 1 21 11.5Z" />
        </svg>
      </button>

      <style jsx global>{`
        @keyframes chatbotHintInOut {
          0% { opacity: 0; transform: translateX(24px) scale(0.92); }
          12% { opacity: 1; transform: translateX(0) scale(1); }
          75% { opacity: 1; transform: translateX(0) scale(1); }
          100% { opacity: 0; transform: translateX(22px) scale(0.96); }
        }
      `}</style>
    </>
  );
}
