import { doc, getDoc, serverTimestamp, setDoc } from "firebase/firestore";
import { db } from "./firebase";
import { CompilerLanguage } from "./api";

export type CompilerSession = {
  language: CompilerLanguage;
  code: string;
  input: string;
  editorTheme?: "light" | "dark" | "night-owl";
};

const COLLECTION_NAME = "compilerSessions";

export async function getCompilerSession(uid: string): Promise<CompilerSession | null> {
  if (!process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID) return null;

  const snap = await getDoc(doc(db, COLLECTION_NAME, uid));
  if (!snap.exists()) return null;

  const data = snap.data();
  return {
    language: (data.language as CompilerLanguage) ?? "python",
    code: typeof data.code === "string" ? data.code : "",
    input: typeof data.input === "string" ? data.input : "",
    editorTheme: data.editorTheme === "dark" || data.editorTheme === "night-owl" ? data.editorTheme : "light",
  };
}

export async function saveCompilerSession(uid: string, session: CompilerSession): Promise<void> {
  if (!process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID) return;

  await setDoc(
    doc(db, COLLECTION_NAME, uid),
    {
      ...session,
      updatedAt: serverTimestamp(),
    },
    { merge: true },
  );
}