import React from "react";
import { Navigate, useLocation } from "react-router-dom";
import { Navbar } from "../organisms/Navbar";
import { Footer } from "./Footer";
import { useAuth } from "../../services/AuthContext";

export const ChambersLayout: React.FC<{ children: React.ReactNode; hideFooter?: boolean }> = ({ children, hideFooter = false }) => {
  const { user, loading } = useAuth();
  const location = useLocation();
  if (loading) return <div className="lx-route-state" role="status">Checking session.</div>;
  if (!user) return <Navigate to="/auth/login" state={{ returnTo: location.pathname + location.search + location.hash }} replace />;
  if (/^\/portal\/?$/i.test(location.pathname) && user.role !== "admin") return <Navigate to="/" replace />;
  return (
    <div className="lx-shell">
      <Navbar />
      <div className="lx-content">
        <main id="main-content" className="lx-content-main">{children}</main>
        {!hideFooter && <Footer />}
      </div>
    </div>
  );
};
