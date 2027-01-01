import { useCallback, useEffect, useState } from "react";
import { AdminDashboard } from "../admin/AdminDashboard";
import { AdminLogin } from "../admin/AdminLogin";

const SESSION_KEY = "tgjoin.admin.session.v1";

type StoredSession = {
  token: string;
  expiresAt: number;
};

function readStoredSession(): StoredSession | null {
  try {
    const raw = window.sessionStorage.getItem(SESSION_KEY);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return null;
    const candidate = parsed as Partial<StoredSession>;
    if (typeof candidate.token !== "string" || !candidate.token) return null;
    if (typeof candidate.expiresAt !== "number" || !Number.isFinite(candidate.expiresAt)) return null;
    if (candidate.expiresAt <= Date.now() / 1000) {
      window.sessionStorage.removeItem(SESSION_KEY);
      return null;
    }
    return { token: candidate.token, expiresAt: candidate.expiresAt };
  } catch {
    return null;
  }
}

export function AdminPage() {
  const [session, setSession] = useState<StoredSession | null>(() => readStoredSession());
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    const previousTitle = document.title;
    document.title = "Admin | Telegram Join";
    const meta = document.createElement("meta");
    meta.name = "robots";
    meta.content = "noindex, nofollow";
    document.head.appendChild(meta);
    return () => {
      document.title = previousTitle;
      meta.remove();
    };
  }, []);

  const handleLogin = useCallback((token: string, expiresAt: number) => {
    const next: StoredSession = { token, expiresAt };
    try {
      window.sessionStorage.setItem(SESSION_KEY, JSON.stringify(next));
    } catch {
      // Storage can be unavailable in locked-down browsers; the in-memory session still works.
    }
    setNotice(null);
    setSession(next);
  }, []);

  const handleLogout = useCallback((message?: string) => {
    try {
      window.sessionStorage.removeItem(SESSION_KEY);
    } catch {
      // Ignore storage access failures.
    }
    setSession(null);
    setNotice(message ?? null);
    window.scrollTo(0, 0);
  }, []);

  useEffect(() => {
    if (!session) return;
    const remainingMs = session.expiresAt * 1000 - Date.now();
    if (remainingMs <= 0) {
      handleLogout("Your session expired. Sign in again.");
      return;
    }
    const timer = window.setTimeout(() => {
      handleLogout("Your session expired. Sign in again.");
    }, remainingMs);
    return () => window.clearTimeout(timer);
  }, [session, handleLogout]);

  if (!session) {
    return <AdminLogin onLogin={handleLogin} notice={notice} />;
  }

  return <AdminDashboard token={session.token} onLogout={handleLogout} />;
}
