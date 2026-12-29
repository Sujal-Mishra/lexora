import React, { useState } from "react";
import { Link, Navigate, useLocation, useNavigate } from "react-router-dom";
import { authApi } from "../../services/authApi";
import { useAuth } from "../../services/AuthContext";
import { ArchiveEmblem, ArchiveTopNav } from "../../components/archive/Archive";

export function Login() {
  const navigate = useNavigate();
  const { user, config, setUser } = useAuth();
  const location = useLocation();
  const requested = (location.state as { returnTo?: unknown } | null)?.returnTo;
  const returnTo = typeof requested === "string" && /^\/(?![\\/])/u.test(requested) &&
    !/^\/auth(?:\/|$)/i.test(requested) ? requested : "/";
  const developer = config.mode === "developer";
  const [identifier, setIdentifier] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setLoading(true);
    setError("");
    try {
      const result = await authApi.login(developer ? { name: identifier, password } : { email: identifier, password });
      setUser(result.user);
      navigate(returnTo, { replace: true });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to sign in");
    } finally {
      setLoading(false);
    }
  }

  if (user) return <Navigate to={returnTo} replace />;
  return <div className="la-login">
    <ArchiveTopNav home/>
    <div className="lx-auth-page">
    <div className="la-login-brand"><ArchiveEmblem/><h2>LEXORA.</h2><span className="la-mono">THE LEGAL ARCHIVE</span><p>Understand more. Search faster.</p><Link to="/" className="lx-link">Back to archive</Link></div>
    <div className="lx-auth-card">
      <div className="lx-kicker">Lexora · {developer ? "Developer preview" : "Chambers"}</div>
      <h1>{developer ? "Developer sign in." : "Sign in."}</h1>
      <p>{developer ? "Private access for the Lexora development team." : "Access your chambers' legal documents and intelligence briefs."}</p>
      <form className="lx-form" onSubmit={handleSubmit}>
        {error && <p role="alert" className="lx-error-inline">{error}</p>}
        <label className="lx-field">{developer ? "Name" : "Email address"}
          <input type={developer ? "text" : "email"} className="lx-input" required
            maxLength={developer ? 128 : 255} autoComplete="username"
            placeholder={developer ? "Your assigned developer name" : undefined}
            value={identifier} onChange={e => setIdentifier(e.target.value)} />
        </label>
        <label className="lx-field">Password
          <input type={showPassword ? "text" : "password"} className="lx-input" required
            autoComplete="current-password" maxLength={128} value={password} onChange={e => setPassword(e.target.value)} />
        </label>
        <div className="lx-filter-row">
          <button type="button" className="lx-link" aria-pressed={showPassword}
            onClick={() => setShowPassword(value => !value)}>{showPassword ? "Hide" : "Show"} password</button>
          {config.registrationEnabled && <Link to="/auth/forgot-password" className="lx-link">Forgot password?</Link>}
        </div>
        <button className="lx-button lx-button-primary" disabled={loading}>{loading ? "Signing in." : "Sign in"}</button>
      </form>
      <p className="lx-notice mt-6">
        {developer ? "Public account creation is closed during this preview." : <>New chambers? <Link className="lx-link" to="/auth/register">Create an account</Link></>}
      </p>
    </div>
    </div>
  </div>;
}
