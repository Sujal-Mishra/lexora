import React from "react";
import { Navigate, useLocation } from "react-router-dom";
import { Navbar } from "../organisms/Navbar";
import { Footer } from "./Footer";
import { ArchiveTopNav, ArchiveVolumeTab, archiveVolumeFor } from "../archive/Archive";
import { useAuth } from "../../services/AuthContext";

export const ChambersLayout: React.FC<{ children: React.ReactNode; hideFooter?: boolean }> = ({ children, hideFooter = false }) => {
  const { user, loading } = useAuth();
  const location = useLocation();
  if (loading) return <div className="lx-route-state" role="status">Checking session.</div>;
  if (!user) return <Navigate to="/auth/login" state={{ returnTo: location.pathname + location.search + location.hash }} replace />;
  if (/^\/portal\/?$/i.test(location.pathname) && user.role !== "admin") return <Navigate to="/" replace />;
  const volume = archiveVolumeFor(location.pathname);
  const tones: Record<string,string> = {"02":"#f0eff2","03":"#f1efec","04":"#f2ede6","05":"#f3e7d9","06":"#eee9e1","07":"#ece7df","08":"#f2ede6","09":"#efeee9"};
  return (
    <>
      <ArchiveTopNav/>
      <div className="lx-shell lx-archive-shell" style={{"--volume-paper":tones[volume.code] || "#f1ebe3"} as React.CSSProperties}>
        <Navbar />
        <div className="lx-content">
          <ArchiveVolumeTab pathname={location.pathname}/>
          <main id="main-content" className="lx-content-main">{children}</main>
          {!hideFooter && <Footer />}
        </div>
      </div>
    </>
  );
};
