import { collection, getDocs, query, limit, where } from "firebase/firestore";
import { db } from "./firebase";
import { auth } from "./firebase";
import { AnimationScript } from "./types";

const NESTED_ARRAY_MARKER = "__anmNestedArray";

function decodeNestedArrays(value: any): any {
  if (Array.isArray(value)) {
    return value.map((item) => decodeNestedArrays(item));
  }
  if (value && typeof value === "object") {
    if (
      Object.prototype.hasOwnProperty.call(value, NESTED_ARRAY_MARKER) &&
      Array.isArray((value as Record<string, any>)[NESTED_ARRAY_MARKER])
    ) {
      return decodeNestedArrays((value as Record<string, any>)[NESTED_ARRAY_MARKER]);
    }
    const out: Record<string, any> = {};
    for (const [k, v] of Object.entries(value as Record<string, any>)) {
      out[k] = decodeNestedArrays(v);
    }
    return out;
  }
  return value;
}

export interface FetchedSession {
  id:          string;
  question:    string;
  explanation: string;
  steps:       AnimationScript["steps"];
  hasVideo:    boolean;
  videoUrl?:   string;
  subject:     string;
  createdAt:   Date;
}

/**
 * Wait for Firebase Auth to resolve before querying.
 * auth.currentUser is null until onAuthStateChanged fires.
 */
function getUid(): Promise<string | null> {
  if (auth.currentUser?.uid) return Promise.resolve(auth.currentUser.uid);
  return new Promise((resolve) => {
    const unsub = auth.onAuthStateChanged((user) => {
      unsub();
      resolve(user?.uid ?? null);
    });
    // Timeout after 5s to avoid hanging
    setTimeout(() => resolve(null), 5000);
  });
}

export async function getSessions(count = 30): Promise<FetchedSession[]> {
  if (!process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID) return [];
  const uid = await getUid();
  if (!uid) return [];

  try {
    // Simple query without orderBy to avoid composite index requirement
    const q = query(
      collection(db, "sessions"),
      where("uid", "==", uid),
      limit(count),
    );
    const snap = await getDocs(q);
    const sessions = snap.docs.map((doc) => {
      const d = doc.data();
      return {
        id:          doc.id,
        question:    d.question   ?? "",
        explanation: d.explanation ?? "",
        steps:       decodeNestedArrays(d.steps ?? []),
        hasVideo:    d.hasVideo   ?? false,
        videoUrl:    d.videoUrl   ?? undefined,
        subject:     d.subject    ?? "Math",
        createdAt:   d.createdAt?.toDate?.() ?? new Date(),
      } as FetchedSession;
    });
    // Sort client-side (newest first)
    sessions.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
    return sessions;
  } catch (err) {
    console.warn("Failed to fetch sessions:", err);
    return [];
  }
}
