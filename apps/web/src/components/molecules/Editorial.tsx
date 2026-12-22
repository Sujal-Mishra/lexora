import React from "react";
import { FileText, AlertCircle, LoaderCircle } from "lucide-react";

export function PageHeading({ kicker, title, description, action }: { kicker?: string; title: string; description?: string; action?: React.ReactNode }) {
  return <header className="lx-page-heading">
    <div>{kicker && <div className="lx-kicker">{kicker}</div>}<h1>{title}</h1>{description && <p>{description}</p>}</div>
    {action && <div className="lx-page-action">{action}</div>}
  </header>;
}
export function SectionHeading({ title, description, action }: { title: string; description?: string; action?: React.ReactNode }) {
  return <div className="lx-section-heading"><div><h2>{title}</h2>{description && <p>{description}</p>}</div>{action}</div>;
}
export function EditorialState({ type, title, description, action }: { type: "empty" | "loading" | "error"; title: string; description?: string; action?: React.ReactNode }) {
  const Icon = type === "error" ? AlertCircle : type === "loading" ? LoaderCircle : FileText;
  return <div className="lx-state" role={type === "error" ? "alert" : "status"}>
    <Icon size={27} strokeWidth={1.35} className={type === "loading" ? "lx-spinner" : ""} aria-hidden="true"/>
    <h3>{title}</h3>
    {description && <p>{description}</p>}
    {action}
  </div>;
}
export function EditorialStatus({ status }: { status: string }) {
  const key = status === "Processed" ? "ready" : status === "Failed" ? "failed" : "pending";
  return <span className={"lx-status lx-status-" + key}><span aria-hidden="true"/>{status}</span>;
}
