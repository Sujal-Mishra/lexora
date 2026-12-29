import React, { useState } from "react";
import { NavLink, Link, useLocation, useNavigate } from "react-router-dom";
import { LayoutDashboard, FolderOpen, BookOpen, Search, Building2, Settings, LogOut, Menu, X, Plus, ArrowUpRight, FilePenLine, Briefcase } from "lucide-react";
import { useAuth } from "../../services/AuthContext";
import { authApi } from "../../services/authApi";
import { archiveVolumeFor } from "../archive/Archive";

const workspaceLinks = [
  { label: "Overview", path: "/", icon: LayoutDashboard },
  { label: "Documents", path: "/documents", icon: FolderOpen },
  { label: "Matters", path: "/matters", icon: Briefcase },
  { label: "Intelligence briefs", path: "/summary", icon: BookOpen },
  { label: "Drafts", path: "/drafts", icon: FilePenLine },
  { label: "Search", path: "/search", icon: Search },
];

export function Navbar() {
  const location = useLocation();
  const navigate = useNavigate();
  const { user, setUser } = useAuth();
  const [expanded, setExpanded] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const [error, setError] = useState("");
  const adminLinks = [
    ...(user?.role === "admin" ? [{ label: "Chambers portal", path: "/portal", icon: Building2 }] : []),
    { label: "Account settings", path: "/settings", icon: Settings },
  ];
  const closeMenu = () => setExpanded(false);
  const signOut = async () => {
    if (signingOut) return;
    setSigningOut(true);
    setError("");
    try { await authApi.logout(); setUser(null); navigate("/auth/login", { replace: true }); }
    catch { setError("Unable to sign out. Try again."); }
    finally { setSigningOut(false); }
  };
  const volume = archiveVolumeFor(location.pathname);
  const renderLinks = (links: typeof workspaceLinks) => links.map(({ label, path, icon: Icon }) => (
    <NavLink key={path} to={path} end={path === "/"} onClick={closeMenu}
      className={({ isActive }) => "lx-nav-link" + (isActive ? " is-active" : "")}
    >
      <Icon size={18} strokeWidth={1.6} aria-hidden="true" className="la-nav-original-icon"/>
      <i className="la-nav-folder-swatch" style={{background:archiveVolumeFor(path).color}} aria-hidden="true"/>
      <span className="la-nav-folder-num" aria-hidden="true">{archiveVolumeFor(path).code}</span>
      <span>{label}</span>
    </NavLink>
  ));
  const initials = user?.name.trim().split(/\s+/).slice(0,2).map((part) => part[0]?.toUpperCase()).join("") || "L";
  const currentSection = workspaceLinks.concat(adminLinks).filter(({path}) => path === "/" ? location.pathname === "/" : location.pathname.startsWith(path)).pop()?.label || (location.pathname === "/upload" ? "New document" : "Workspace");
  return (
    <>
      <header className="lx-mobile-header">
        <Link to="/" className="lx-mobile-brand" onClick={closeMenu}>Lexora<span>.</span></Link>
        <span className="lx-mobile-section">{currentSection}</span>
        <button className="lx-icon-button" type="button" aria-label={expanded ? "Close navigation" : "Open navigation"} aria-expanded={expanded} aria-controls="lexora-sidebar" onClick={() => setExpanded(!expanded)}>{expanded ? <X size={22}/> : <Menu size={22}/>}</button>
      </header>
      {expanded && <button type="button" className="lx-mobile-overlay" aria-label="Close navigation" onClick={closeMenu}/>}
      <aside id="lexora-sidebar" className={"lx-sidebar" + (expanded ? " is-open" : "")}>
        <div className="la-sidebar-volume">
          <Link to="/" className="la-sidebar-back" onClick={closeMenu}>← BACK TO ARCHIVE</Link>
          <strong className="la-side-number">{volume.code} <i style={{background:volume.color}}/></strong>
          <div className="la-side-meta">LX-ARC-{volume.code}<br/>{volume.series}</div>
          <p>{volume.title} · Lexora legal intelligence workspace.</p>
        </div>
        <div className="lx-sidebar-body">
          <Link className="lx-button lx-button-primary lx-sidebar-upload" to="/upload" onClick={closeMenu}><Plus size={17} aria-hidden="true" /> New document</Link>
          <nav aria-label="Workspace navigation">
            <p className="lx-nav-heading">All volumes · archive index</p>
            {renderLinks(workspaceLinks.filter(link=>user?.role!=="staff"||link.path!=="/drafts"))}
            <p className="lx-nav-heading">Administration</p>
            {renderLinks(adminLinks)}
          </nav>
        </div>
        <div className="lx-sidebar-footer">
          <Link to="/settings" className="lx-account" onClick={closeMenu}>
            <span className="lx-avatar" aria-hidden="true">{initials}</span>
            <span className="lx-account-text"><strong>{user?.name || "Account"}</strong><small>{user?.chamber || "Chambers"}</small></span>
            <ArrowUpRight size={15} aria-hidden="true"/>
          </Link>
          <button type="button" disabled={signingOut} onClick={signOut} className="lx-signout"><LogOut size={16} aria-hidden="true"/> {signingOut ? "Signing out..." : "Sign out"}</button>
          {error && <p className="lx-error-inline" role="alert">{error}</p>}
        </div>
      </aside>
      {expanded && <nav className="lx-mobile-fallback" aria-hidden="true"/>}
    </>
  );
}
