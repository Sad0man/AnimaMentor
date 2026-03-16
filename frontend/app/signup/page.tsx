"use client";

import { useState, useEffect } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { useAuth } from "@/components/AuthProvider";
import { signInWithGoogle, signUpWithEmail } from "@/lib/auth";

export default function SignupPage() {
  const { user, loading } = useAuth();
  const router = useRouter();
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!loading && user) router.replace("/app");
  }, [user, loading, router]);

  const handleGoogle = async () => {
    setError(null);
    setBusy(true);
    try {
      await signInWithGoogle();
      router.push("/app");
    } catch (e: unknown) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const handleEmail = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      await signUpWithEmail(email, password, name);
      router.push("/app");
    } catch (err: unknown) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  if (loading || user) {
    return (
      <div className="min-h-screen flex items-center justify-center" style={{ backgroundColor: "var(--cream)" }}>
        <div className="w-6 h-6 rounded-full animate-spin" style={{ border: "3px solid var(--border)", borderTopColor: "var(--accent)" }} />
      </div>
    );
  }

  return (
    <div className="min-h-screen flex items-center justify-center px-4" style={{ backgroundColor: "var(--cream)" }}>
      <div className="card-warm p-8 w-full max-w-md micro-fade-in">
        {/* Logo */}
        <div className="flex items-center gap-3 justify-center mb-8">
          <img src="/logo.svg" alt="AnimaMentor" className="w-10 h-10 rounded-2xl logo-spin" />
          <h1 className="text-xl font-black logo-text-shimmer" style={{ color: "var(--brown-dark)" }}>
            AnimaMentor
          </h1>
        </div>

        <h2 className="text-lg font-extrabold text-center mb-6" style={{ color: "var(--brown-dark)" }}>
          Create your account
        </h2>

        {/* Google */}
        <button
          onClick={handleGoogle}
          disabled={busy}
          className="btn-press w-full flex items-center justify-center gap-3 text-sm font-bold px-4 py-3 rounded-2xl border transition-colors"
          style={{ backgroundColor: "#fff", borderColor: "var(--border)", color: "var(--brown-dark)" }}
        >
          <svg width="18" height="18" viewBox="0 0 48 48">
            <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"/>
            <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"/>
            <path fill="#FBBC05" d="M10.53 28.59a14.5 14.5 0 0 1 0-9.18l-7.98-6.19a24.01 24.01 0 0 0 0 21.56l7.98-6.19z"/>
            <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"/>
          </svg>
          Continue with Google
        </button>

        {/* Divider */}
        <div className="flex items-center gap-3 my-6">
          <div className="flex-1 h-px" style={{ backgroundColor: "var(--border)" }} />
          <span className="text-xs font-bold" style={{ color: "var(--text-muted)" }}>or</span>
          <div className="flex-1 h-px" style={{ backgroundColor: "var(--border)" }} />
        </div>

        {/* Email form */}
        <form onSubmit={handleEmail} className="space-y-4">
          <div>
            <label className="block text-xs font-bold mb-1.5" style={{ color: "var(--text-muted)" }}>Display Name</label>
            <input
              type="text"
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="micro-focus w-full px-4 py-2.5 text-sm font-semibold rounded-xl border outline-none"
              style={{ borderColor: "var(--border)", backgroundColor: "#fff", color: "var(--brown-dark)" }}
              placeholder="Your name"
            />
          </div>
          <div>
            <label className="block text-xs font-bold mb-1.5" style={{ color: "var(--text-muted)" }}>Email</label>
            <input
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className="micro-focus w-full px-4 py-2.5 text-sm font-semibold rounded-xl border outline-none"
              style={{ borderColor: "var(--border)", backgroundColor: "#fff", color: "var(--brown-dark)" }}
              placeholder="you@example.com"
            />
          </div>
          <div>
            <label className="block text-xs font-bold mb-1.5" style={{ color: "var(--text-muted)" }}>Password</label>
            <input
              type="password"
              required
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="micro-focus w-full px-4 py-2.5 text-sm font-semibold rounded-xl border outline-none"
              style={{ borderColor: "var(--border)", backgroundColor: "#fff", color: "var(--brown-dark)" }}
              placeholder="••••••••"
              minLength={6}
            />
          </div>

          {error && (
            <div className="px-4 py-3 rounded-xl border text-xs font-bold"
              style={{ backgroundColor: "#FEF2F2", borderColor: "#FECACA", color: "#991B1B" }}>
              {error}
            </div>
          )}

          <button
            type="submit"
            disabled={busy}
            className="btn-press micro-glow w-full text-sm font-bold px-4 py-3 rounded-2xl transition-all"
            style={{ backgroundColor: "var(--accent)", color: "#fff" }}
          >
            {busy ? "Creating account…" : "Create Account"}
          </button>
        </form>

        <p className="text-center text-xs font-semibold mt-6" style={{ color: "var(--text-muted)" }}>
          Already have an account?{" "}
          <Link href="/login" className="font-bold" style={{ color: "var(--accent)" }}>
            Sign in
          </Link>
        </p>
      </div>
    </div>
  );
}
