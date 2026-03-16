"use client";

import { useEffect, useState } from "react";
import { useRouter, usePathname } from "next/navigation";
import { useAuth } from "@/components/AuthProvider";
import { signOut } from "@/lib/auth";
import { SessionsDrawer } from "@/components/SessionsDrawer";
import { AnimationScript } from "@/lib/types";

export default function AppLayout({ children }: { children: React.ReactNode }) {
  const { user, loading } = useAuth();
  const router = useRouter();
  const pathname = usePathname();

  const [drawerOpen, setDrawerOpen] = useState(false);
  const [menuOpen,   setMenuOpen]   = useState(false);
  const [theme,      setTheme]      = useState<"light" | "dark">("light");

  useEffect(() => {
    if (!loading && !user) router.replace("/login");
  }, [user, loading, router]);

  useEffect(() => {
    const saved = typeof window !== "undefined" ? window.localStorage.getItem("animamentor-theme") : null;
    const nextTheme: "light" | "dark" = saved === "dark" ? "dark" : "light";
    setTheme(nextTheme);
    document.documentElement.setAttribute("data-theme", nextTheme);
  }, []);

  const toggleTheme = () => {
    const nextTheme: "light" | "dark" = theme === "light" ? "dark" : "light";
    setTheme(nextTheme);
    document.documentElement.setAttribute("data-theme", nextTheme);
    window.localStorage.setItem("animamentor-theme", nextTheme);
  };

  const handleSignOut = async () => {
    await signOut();
    router.push("/login");
  };

  const handleLoadSession = (loadedScript: AnimationScript, question: string, videoUrl?: string, subject?: string) => {
    // Store session data in sessionStorage so SubjectPage can pick it up after navigation
    sessionStorage.setItem("animamentor-load-session", JSON.stringify({
      script: loadedScript,
      question,
      videoUrl: videoUrl ?? null,
    }));
    const subjectSlug = (subject ?? "Math").toLowerCase();
    router.push(`/app/${subjectSlug}`);
  };

  // Is the user on a subject page (not the picker)?
  const isSubjectPage = pathname !== "/app" && pathname !== "/app/";

  if (loading || !user) {
    return (
      <div className="min-h-screen flex items-center justify-center" style={{ backgroundColor: "var(--bg)" }}>
        <div className="w-6 h-6 rounded-full animate-spin" style={{ border: "3px solid var(--border)", borderTopColor: "var(--accent)" }} />
      </div>
    );
  }

  return (
    <div className="min-h-screen font-nunito" style={{ backgroundColor: "var(--bg)" }}>

      <SessionsDrawer
        open={drawerOpen}
        onClose={() => setDrawerOpen(false)}
        onLoadSession={handleLoadSession}
      />

      {/* Header */}
      <header className="px-6 pt-5 pb-4">
        <div
          className="max-w-6xl mx-auto flex items-center justify-between px-5 py-3 relative"
          style={{
            backgroundColor: "var(--glass-bg)",
            backdropFilter: "blur(16px)",
            WebkitBackdropFilter: "blur(16px)",
            borderRadius: "1rem",
            border: "1.5px solid var(--glass-border)",
            boxShadow: "var(--glass-shadow)",
          }}
        >
          <div
            className="flex items-center gap-3 group cursor-pointer"
            onClick={() => router.push("/app")}
          >
            <div
              className="w-10 h-10 rounded-xl flex items-center justify-center logo-spin"
              style={{ backgroundColor: "var(--accent)", boxShadow: "0 2px 8px rgba(43,165,176,0.35)" }}
            >
              <img src="/logo.svg" alt="AnimaMentor" className="w-6 h-6 object-cover" />
            </div>
            <div>
              <h1 className="text-base font-black tracking-tight logo-text-shimmer" style={{ color: "var(--text)" }}>
                Anima<span style={{ color: "var(--accent)" }}>Mentor</span>
              </h1>
              <p className="text-[10px] font-bold -mt-0.5 logo-subtitle-slide" style={{ color: "var(--text-muted)" }}>
                AI Learning Buddy
              </p>
            </div>
          </div>

          <nav className="relative flex items-center gap-2.5">
            {/* Back to categories — shown on subject pages */}
            {isSubjectPage && (
              <button
                onClick={() => router.push("/app")}
                className="btn-press flex items-center gap-1.5 text-xs font-bold px-3.5 py-2 rounded-xl transition-all"
                style={{ backgroundColor: "var(--brown-light)", color: "var(--brown)" }}
              >
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                  <polyline points="15 18 9 12 15 6"/>
                </svg>
                Categories
              </button>
            )}

            <button
              onClick={toggleTheme}
              className="btn-press inline-flex items-center gap-1.5 text-xs font-bold px-3.5 py-2 rounded-xl"
              style={{ backgroundColor: "var(--accent-light)", color: "var(--text)" }}
              aria-label={theme === "light" ? "Switch to dark theme" : "Switch to light theme"}
              title={theme === "light" ? "Switch to Dark" : "Switch to Light"}
            >
              {theme === "light" ? "Dark" : "Light"}
            </button>

            {/* Avatar button */}
            <button
              onClick={() => setMenuOpen((v) => !v)}
              className="btn-press w-10 h-10 rounded-xl overflow-hidden focus:outline-none"
              style={{
                border: menuOpen ? "2.5px solid var(--accent)" : "2px solid rgba(255,255,255,0.8)",
                boxShadow: menuOpen ? "0 0 0 3px rgba(43,165,176,0.2)" : "0 2px 8px rgba(0,0,0,0.08)",
              }}
            >
              {user.photoURL ? (
                <img src={user.photoURL} alt="" className="w-full h-full object-cover" referrerPolicy="no-referrer" />
              ) : (
                <div
                  className="w-full h-full flex items-center justify-center text-sm font-black"
                  style={{ backgroundColor: "var(--gold)", color: "var(--gold-dark)" }}
                >
                  {(user.displayName || user.email || "U")[0].toUpperCase()}
                </div>
              )}
            </button>

            {/* Dropdown */}
            {menuOpen && (
              <>
                <div className="fixed inset-0 z-40" onClick={() => setMenuOpen(false)} />
                <div
                  className="absolute right-0 top-full mt-2 w-52 rounded-xl z-50 overflow-hidden micro-fade-in"
                  style={{
                    backgroundColor: "var(--menu-bg)",
                    backdropFilter: "blur(20px)",
                    WebkitBackdropFilter: "blur(20px)",
                    border: "1.5px solid var(--menu-border)",
                    boxShadow: "0 12px 40px rgba(0,0,0,0.12)",
                  }}
                >
                  <div className="px-4 py-3" style={{ borderBottom: "1px solid var(--menu-divider)" }}>
                    <p className="text-xs font-extrabold truncate" style={{ color: "var(--text)" }}>
                      {user.displayName || "User"}
                    </p>
                    <p className="text-[10px] font-semibold truncate" style={{ color: "var(--text-muted)" }}>
                      {user.email}
                    </p>
                  </div>

                  <button
                    onClick={() => { setMenuOpen(false); setDrawerOpen(true); }}
                    className="w-full flex items-center gap-2.5 px-4 py-3 text-xs font-bold transition-colors hover:bg-white/50"
                    style={{ color: "var(--text)" }}
                  >
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="var(--accent)" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                      <circle cx="12" cy="12" r="1"/><circle cx="12" cy="5" r="1"/><circle cx="12" cy="19" r="1"/>
                    </svg>
                    History
                  </button>

                  <button
                    onClick={() => { setMenuOpen(false); handleSignOut(); }}
                    className="w-full flex items-center gap-2.5 px-4 py-3 text-xs font-bold transition-colors hover:bg-red-50/50"
                    style={{ color: "var(--red)" }}
                  >
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                      <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><polyline points="16 17 21 12 16 7"/><line x1="21" y1="12" x2="9" y2="12"/>
                    </svg>
                    Sign Out
                  </button>
                </div>
              </>
            )}
          </nav>
        </div>
      </header>

      <main className="max-w-6xl mx-auto px-4 py-10 space-y-8">
        {children}

        {/* Footer */}
        <p className="text-center text-xs font-semibold pb-6" style={{ color: "var(--text-muted)", opacity: 0.5 }}>
          AnimaMentor · Google Hackathon 2026
        </p>
      </main>
    </div>
  );
}
