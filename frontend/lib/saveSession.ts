import { collection, addDoc, doc, updateDoc, serverTimestamp } from "firebase/firestore";
import { db } from "./firebase";
import { auth } from "./firebase";
import { AnimationScript } from "./types";

const NESTED_ARRAY_MARKER = "__anmNestedArray";

function encodeNestedArrays(value: any): any {
  if (Array.isArray(value)) {
    return value.map((item) => {
      if (Array.isArray(item)) {
        return { [NESTED_ARRAY_MARKER]: encodeNestedArrays(item) };
      }
      return encodeNestedArrays(item);
    });
  }
  if (value && typeof value === "object") {
    const out: Record<string, any> = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = encodeNestedArrays(v);
    }
    return out;
  }
  return value;
}

export interface SavedSession {
  uid:         string;
  question:    string;
  explanation: string;
  steps:       AnimationScript["steps"];
  hasVideo:    boolean;
  subject:     string;
  createdAt:   ReturnType<typeof serverTimestamp>;
}

/**
 * Creates a session doc immediately when the user asks a question.
 * Returns the doc ID so we can update it progressively.
 */
function getUid(): string | null {
  return auth.currentUser?.uid ?? null;
}

export async function createSession(question: string, hasVideo: boolean, subject?: string): Promise<string | null> {
  if (!process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID) return null;
  const uid = getUid();
  if (!uid) {
    console.warn("[createSession] No authenticated user");
    return null;
  }

  try {
    const ref = await addDoc(collection(db, "sessions"), {
      uid,
      question,
      explanation: "",
      steps:       [],
      hasVideo,
      subject:     subject ?? "Math",
      createdAt:   serverTimestamp(),
    } satisfies SavedSession);
    return ref.id;
  } catch (err) {
    console.error("[createSession] Firebase create FAILED:", err);
    return null;
  }
}

/**
 * Updates the session with explanation + steps after streaming completes.
 */
export async function updateSessionData(
  docId: string,
  script: AnimationScript,
): Promise<void> {
  if (!process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID) return;
  try {
    await updateDoc(doc(db, "sessions", docId), {
      explanation: script.explanation,
      steps:       encodeNestedArrays(script.steps),
    });
  } catch (err) {
    console.error("[updateSessionData] Firebase update FAILED:", err);
  }
}

/** Attach polished video URL to an existing session doc */
export async function updateSessionVideo(docId: string, videoUrl: string): Promise<void> {
  if (!process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID) return;
  try {
    await updateDoc(doc(db, "sessions", docId), { videoUrl });
  } catch (err) {
    console.warn("[updateSessionVideo] Firebase video update failed:", err);
  }
}

// Keep legacy function for backward compat
export async function saveSession(params: {
  question: string;
  script:   AnimationScript;
  hasVideo: boolean;
}): Promise<string | null> {
  const id = await createSession(params.question, params.hasVideo);
  if (id) await updateSessionData(id, params.script);
  return id;
}
