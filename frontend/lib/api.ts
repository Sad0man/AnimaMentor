import { AnimationScript, ChatMessage, Quiz, Step } from "./types";

const API_BASE = process.env.NEXT_PUBLIC_API_URL || "http://localhost:8000";
const WS_BASE  = API_BASE.replace(/^http/, "ws");

export async function askQuestion(params: {
  frameB64: string | null;
  question: string;
  photoB64: string | null;
  history: ChatMessage[];
  videoContext?: string | null;
}): Promise<AnimationScript> {
  const res = await fetch(`${API_BASE}/api/ask`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      frame_b64:     params.frameB64,
      question:      params.question,
      photo_b64:     params.photoB64,
      history:       params.history,
      video_context: params.videoContext ?? null,
    }),
  });

  if (!res.ok) {
    const detail = await res.text().catch(() => res.statusText);
    throw new Error(detail || `API error ${res.status}`);
  }

  const data = await res.json();
  return data.script as AnimationScript;
}

export async function askChatbot(params: {
  subject: string;
  question: string;
  history: ChatMessage[];
  imageB64?: string | null;
  attachmentB64?: string | null;
  attachmentMime?: string | null;
  attachmentName?: string | null;
  attachments?: Array<{
    b64: string;
    mime: string;
    name: string;
  }>;
  context?: string | null;
}): Promise<string> {
  const res = await fetch(`${API_BASE}/api/chatbot`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      subject: params.subject,
      question: params.question,
      history: params.history,
      image_b64: params.imageB64 ?? null,
      attachment_b64: params.attachmentB64 ?? null,
      attachment_mime: params.attachmentMime ?? null,
      attachment_name: params.attachmentName ?? null,
      attachments: params.attachments ?? null,
      context: params.context ?? null,
    }),
  });

  if (!res.ok) {
    const detail = await res.text().catch(() => res.statusText);
    throw new Error(detail || `Chatbot API error ${res.status}`);
  }

  const data = await res.json();
  return String(data.answer ?? "");
}

export type CompilerLanguage = "python" | "c" | "cpp" | "java" | "javascript";

export interface CompilerRunResponse {
  stdout: string;
  stderr: string;
  compile_output?: string;
  runtime: string;
  memory: string;
}

export interface CompilerFixResponse {
  corrected_code: string;
  explanation: string;
  line_reasoning: string[];
}

export interface CompilerOptimizeResponse {
  optimized_code: string;
  explanation: string;
  time_complexity: string;
  space_complexity: string;
}

export interface CompilerScriptResponse {
  script: AnimationScript;
  explanation?: string;
}

export async function runCompilerCode(params: {
  language: CompilerLanguage;
  code: string;
  input: string;
}): Promise<CompilerRunResponse> {
  const res = await fetch(`${API_BASE}/api/compiler/run`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      language: params.language,
      code: params.code,
      stdin: params.input,
    }),
  });
  if (!res.ok) {
    const detail = await res.text().catch(() => res.statusText);
    throw new Error(detail || `Compiler run error ${res.status}`);
  }
  return res.json();
}

export async function fixCompilerCode(params: {
  language: CompilerLanguage;
  code: string;
  error?: string;
}): Promise<CompilerFixResponse> {
  const res = await fetch(`${API_BASE}/api/compiler/fix`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(params),
  });
  if (!res.ok) {
    const detail = await res.text().catch(() => res.statusText);
    throw new Error(detail || `Compiler fix error ${res.status}`);
  }
  return res.json();
}

export async function optimizeCompilerCode(params: {
  language: CompilerLanguage;
  code: string;
}): Promise<CompilerOptimizeResponse> {
  const res = await fetch(`${API_BASE}/api/compiler/optimize`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(params),
  });
  if (!res.ok) {
    const detail = await res.text().catch(() => res.statusText);
    throw new Error(detail || `Compiler optimize error ${res.status}`);
  }
  return res.json();
}

export async function visualizeCompilerCode(params: {
  language: CompilerLanguage;
  code: string;
}): Promise<CompilerScriptResponse> {
  const res = await fetch(`${API_BASE}/api/compiler/visualize`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(params),
  });
  if (!res.ok) {
    const detail = await res.text().catch(() => res.statusText);
    throw new Error(detail || `Compiler visualize error ${res.status}`);
  }
  return res.json();
}

export async function debugCompilerCode(params: {
  language: CompilerLanguage;
  code: string;
  input?: string;
  stderr?: string;
  stdout?: string;
}): Promise<CompilerScriptResponse> {
  const res = await fetch(`${API_BASE}/api/compiler/debug`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(params),
  });
  if (!res.ok) {
    const detail = await res.text().catch(() => res.statusText);
    throw new Error(detail || `Compiler debug error ${res.status}`);
  }
  return res.json();
}

// ─── Quiz generation ─────────────────────────────────────────────────────────

export async function generateQuiz(params: {
  frameB64: string | null;
  question: string;
  photoB64: string | null;
  history: ChatMessage[];
  videoContext?: string | null;
  isYouTube?: boolean;
  subject?: string;
  code?: string | null;
  referenceExplanation?: string | null;
}): Promise<Quiz> {
  const res = await fetch(`${API_BASE}/api/quiz`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      frame_b64: params.frameB64,
      question: params.question,
      photo_b64: params.photoB64,
      history: params.history,
      video_context: params.videoContext ?? null,
      is_youtube: params.isYouTube ?? false,
      subject: params.subject ?? "Math",
      code: params.code ?? null,
      reference_explanation: params.referenceExplanation ?? null,
    }),
  });

  if (!res.ok) {
    const detail = await res.text().catch(() => res.statusText);
    throw new Error(detail || `Quiz API error ${res.status}`);
  }

  const data = await res.json();
  return data.quiz as Quiz;
}

// ─── Manim render ─────────────────────────────────────────────────────────────

export async function triggerRender(
  script: AnimationScript,
  question: string = "",
  explanation: string = "",
  subject: string = "Math",
): Promise<string> {
  const res = await fetch(`${API_BASE}/api/render`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ script, question, explanation, subject }),
  });
  if (!res.ok) throw new Error(`Render start failed: ${res.status}`);
  const data = await res.json();
  return data.job_id as string;
}

export async function pollRender(
  jobId: string,
  onDone: (url: string) => void,
  onError: (msg: string) => void,
  onProgress?: (msg: string) => void,
): Promise<void> {
  const INTERVAL = 2500;
  const MAX_POLLS = 200; // ~8 min (physics renders can take longer with retries)
  let polls = 0;

  const tick = async () => {
    if (polls++ > MAX_POLLS) { onError("Render timed out"); return; }
    try {
      const res  = await fetch(`${API_BASE}/api/render/${jobId}`);
      if (!res.ok) {
        const detail = await res.text().catch(() => res.statusText);
        onError(detail || `Render status failed: ${res.status}`);
        return;
      }
      const data = await res.json();
      if (data.progress && onProgress) onProgress(data.progress as string);
      if      (data.status === "done")   onDone(data.url as string);
      else if (data.status === "failed") onError(data.error ?? "Render failed");
      else    setTimeout(tick, INTERVAL);
    } catch (e) {
      onError(String(e));
    }
  };
  setTimeout(tick, INTERVAL);
}

export interface StreamCallbacks {
  onExplanation: (text: string) => void;
  onStep:        (step: Step)   => void;
  onDone:        ()             => void;
  onError:       (msg: string)  => void;
}

/** Opens a WebSocket to /ws/ask and streams events back.
 *  Returns a cleanup function that closes the socket. */
export function askQuestionStream(
  params: {
    frameB64: string | null;
    question: string;
    photoB64: string | null;
    history:  ChatMessage[];
    videoContext?: string | null;
    isYouTube?: boolean;
    subject?: string;
    code?: string;
  },
  callbacks: StreamCallbacks,
): () => void {
  const ws = new WebSocket(`${WS_BASE}/ws/ask`);
  let done = false;

  ws.onopen = () => {
    if (process.env.NODE_ENV === 'development') console.log("[ws] Connected, sending request...");
    ws.send(JSON.stringify({
      frame_b64:     params.frameB64,
      question:      params.question,
      photo_b64:     params.photoB64,
      history:       params.history,
      video_context: params.videoContext ?? null,
      is_youtube:    params.isYouTube ?? false,
      subject:       params.subject ?? "Math",
      code:          params.code ?? null,
    }));
  };

  ws.onmessage = (evt) => {
    try {
      const event = JSON.parse(evt.data as string);
      if (process.env.NODE_ENV === 'development') console.log(`[ws] Event: ${event.type}`, event.type === "step" ? event.animation?.type : "");
      if (event.type === "explanation") {
        callbacks.onExplanation(event.text);
      } else if (event.type === "step") {
        // Validate step structure before passing through
        if (!event.animation || !event.animation.type) {
          if (process.env.NODE_ENV === 'development') console.warn("[ws] Dropped step with missing animation:", JSON.stringify(event).slice(0, 200));
          return;
        }
        callbacks.onStep({ narration: event.narration ?? "", animation: event.animation });
      } else if (event.type === "done") {
        done = true; callbacks.onDone(); ws.close();
      } else if (event.type === "error") {
        done = true; callbacks.onError(event.message); ws.close();
      } else {
        if (process.env.NODE_ENV === 'development') console.warn("[ws] Unknown event type:", event.type);
      }
    } catch (err) {
      console.error("[ws] Failed to parse message:", (evt.data as string).slice(0, 200), err);
    }
  };

  ws.onclose = (ev) => { if (process.env.NODE_ENV === 'development') console.log(`[ws] Closed: code=${ev.code} reason=${ev.reason} done=${done}`); };
  ws.onerror = () => { console.error("[ws] WebSocket error"); if (!done) callbacks.onError("WebSocket connection error"); };

  return () => { if (!done) { done = true; ws.close(); } };
}
