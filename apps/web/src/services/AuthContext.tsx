import React, { createContext, useContext, useEffect, useState } from "react";
import { authApi, type AuthConfig, type CounselProfile } from "./authApi";
import { ApiError } from "./http";

const closedPreview: AuthConfig = { mode: "developer", registrationEnabled: false };
const AuthContext = createContext<{
  user: CounselProfile | null;
  config: AuthConfig;
  loading: boolean;
  setUser: (user: CounselProfile | null) => void;
}>({ user: null, config: closedPreview, loading: true, setUser: () => {} });

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<CounselProfile | null>(null);
  const [config, setConfig] = useState<AuthConfig>(closedPreview);
  const [loading, setLoading] = useState(true);
  const [sessionError, setSessionError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let active = true;
    setLoading(true); setSessionError(false);
    const onExpired = () => setUser(null);
    window.addEventListener("lexora:session-expired", onExpired);
    Promise.all([
      authApi.config(),
      authApi.me().catch((error) => {
        if (error instanceof ApiError && error.status === 401) return null;
        throw error;
      }),
    ]).then(([authConfig, result]) => {
      if (active) {
        setConfig(authConfig);
        setUser(result?.user ?? null);
      }
    }).catch(() => {
      if (!active) return;
      setUser(null);
      setConfig(closedPreview);
      setSessionError(true);
    })
      .finally(() => { if (active) setLoading(false); });
    return () => {
      active = false;
      window.removeEventListener("lexora:session-expired", onExpired);
    };
  }, [attempt]);
  return <AuthContext.Provider value={{ user, config, loading, setUser }}>
    {loading ? <div className="lx-route-state" role="status">Checking session.</div> : sessionError ? <div className="lx-route-state" role="alert">
      <p>Could not check your session. Please check the connection and try again.</p>
      <button type="button" className="lx-button mt-4" onClick={() => { setLoading(true); setAttempt((n) => n + 1); }}>Try again</button>
    </div> : children}
  </AuthContext.Provider>;
}

export function useAuth() { return useContext(AuthContext); }
