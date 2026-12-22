import React, { useState, useEffect } from 'react';
import { tenantsApi } from '../../services/tenantsApi';
import { documentsApi } from '../../services/documentsApi';
import { ChambersTenant, ChambersUser, LegalDocument } from '../../types';
import { Link } from 'react-router-dom';
import { Plus, X, ArrowUpRight } from 'lucide-react';
import { PageHeading, SectionHeading, EditorialState, EditorialStatus } from '../../components/molecules/Editorial';


export const PortalPage: React.FC = () => {
  const [tenant, setTenant] = useState<ChambersTenant | null>(null);
  const [users, setUsers] = useState<ChambersUser[]>([]);
  const [documents, setDocuments] = useState<LegalDocument[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [reload, setReload] = useState(0);
  const [section,setSection] = useState('Members');

  // Invite Counsel Modal State
  const [isInviteModalOpen, setIsInviteModalOpen] = useState(false);
  const [newCounselName, setNewCounselName] = useState('');
  const [newCounselEmail, setNewCounselEmail] = useState('');
  const [newCounselPassword, setNewCounselPassword] = useState('');
  const [resetUser, setResetUser] = useState<ChambersUser | null>(null);
  const [resetPassword, setResetPassword] = useState('');
  const [resetError, setResetError] = useState('');
  const [resetLoading, setResetLoading] = useState(false);
  const [newCounselRole, setNewCounselRole] = useState<'advocate' | 'staff' | 'admin'>('advocate');
  const [newCounselBarRoll, setNewCounselBarRoll] = useState('');
  const [newCounselDesignation, setNewCounselDesignation] = useState('Appellate Counsel');

  // Edit Tenant Details State
  const [isEditingTenant, setIsEditingTenant] = useState(false);
  const [tenantNameInput, setTenantNameInput] = useState('');
  const [tenantJurisdictionInput, setTenantJurisdictionInput] = useState('');
  const [tenantAddressInput, setTenantAddressInput] = useState('');
  const [toastMessage, setToastMessage] = useState<string | null>(null);

  const showToast = (msg: string) => {
    setToastMessage(msg);
    setTimeout(() => setToastMessage(null), 3500);
  };

  const handleResetPassword = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!resetUser) return;
    setResetLoading(true);
    setResetError('');
    try {
      await tenantsApi.resetUserPassword(resetUser.id, resetPassword);
      setResetPassword('');
      setResetUser(null);
      showToast('Password updated. Previous sessions have been revoked.');
    } catch (error) {
      setResetError(error instanceof Error ? error.message : 'Unable to reset password');
    } finally { setResetLoading(false); }
  };

  useEffect(() => {
    let active = true;
    setLoading(true); setLoadError("");
    Promise.all([tenantsApi.getTenants(), tenantsApi.getUsers(), documentsApi.getDocuments()]).then(([tList, uList, dList]) => {
      if (!active) return;
      const activeTenant = tList[0] || null;
      setTenant(activeTenant);
      if (!activeTenant) setLoadError("Your chambers could not be found.");
      else {
        setTenantNameInput(activeTenant.name);
        setTenantJurisdictionInput(activeTenant.jurisdiction || "");
        setTenantAddressInput(activeTenant.address || "");
      }
      setUsers(uList); setDocuments(dList);
    }).catch(() => { if (active) setLoadError("Unable to load your chambers."); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [reload]);

  const handleInviteUser = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!tenant) return;

    try {
      const created = await tenantsApi.createUser({
        tenantId: tenant.id,
        fullName: newCounselName,
        email: newCounselEmail,
        password: newCounselPassword,
        role: newCounselRole,
        barCouncilId: newCounselBarRoll || undefined,
        designation: newCounselDesignation || undefined,
      });

      setUsers((prev) => [created, ...prev]);
      setIsInviteModalOpen(false);
      setNewCounselName('');
      setNewCounselEmail('');
      setNewCounselPassword('');
      setNewCounselBarRoll('');
      showToast(`Counsel credentials issued for ${created.fullName || created.name || 'member'}`);
    } catch (err: any) {
      alert(err.message || 'Failed to add counsel');
    }
  };

  const handleSaveTenant = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!tenant) return;

    try {
      const updated = await tenantsApi.updateTenant(tenant.id, {
        name: tenantNameInput,
        jurisdiction: tenantJurisdictionInput,
        address: tenantAddressInput,
      });
      setTenant(updated);
      setIsEditingTenant(false);
      showToast('Chambers organization profile updated');
    } catch (err: any) {
      alert(err.message || 'Failed to update chambers');
    }
  };

  const stats = {
    totalDocs: documents.length,
    processed: documents.filter((d) => d.status === 'Processed').length,
    inQueue: documents.filter((d) => d.status === 'In Queue' || d.status === 'Processing').length,
    counselCount: users.filter((u) => u.role === 'admin' || u.role === 'advocate').length,
    staffCount: users.filter((u) => u.role === 'staff').length,
  };

  if(loading)return <div className="lx-page"><EditorialState type="loading" title="Loading chambers"/></div>;
  if(loadError||!tenant)return <div className="lx-page"><EditorialState type="error" title={loadError||"Chambers unavailable"} action={<button className="lx-button" onClick={()=>setReload(n=>n+1)}>Try again</button>}/></div>;
  return <div className="lx-page">
   <PageHeading kicker="Organization administration" title={tenant.name} description={tenant.jurisdiction||"Manage your organization and its members."} action={<button className="lx-button lx-button-primary" onClick={()=>setIsInviteModalOpen(true)}><Plus size={16}/> Add member</button>}/>
   {toastMessage&&<p role="status" className="lx-panel lx-panel-padded">{toastMessage}</p>}
   <div className="lx-metrics"><div className="lx-metric"><strong>{users.length}</strong><span>Members</span></div><div className="lx-metric"><strong>{stats.totalDocs}</strong><span>Documents</span></div><div className="lx-metric"><strong>{stats.processed}</strong><span>Processed</span></div></div>
   <div className="lx-chip-list" aria-label="Organization sections">{["Members","Organization","Processing"].map(x=><button className={"lx-chip"+(section===x?" is-active":"")} aria-pressed={section===x} onClick={()=>setSection(x)} key={x}>{x}</button>)}</div>
   {section==="Members"&&<section><SectionHeading title="Members" description="Review account roles and manage credentials."/>
   {users.length?<div className="lx-panel lx-table-wrap"><table className="lx-table"><thead><tr><th>Name</th><th>Role</th><th className="lx-hide-small">Bar roll</th><th>Action</th></tr></thead><tbody>{users.map(u=><tr key={u.id}><td><strong>{u.fullName||u.name||u.email}</strong><span className="lx-doc-meta">{u.email}</span></td><td>{u.role}</td><td className="lx-hide-small">{u.barCouncilId||"—"}</td><td><button className="lx-link" onClick={()=>{setResetPassword("");setResetError("");setResetUser(u)}}>Reset password</button></td></tr>)}</tbody></table></div>:<EditorialState type="empty" title="No members"/>}</section>}
   {section==="Organization"&&<section><SectionHeading title="Organization details" action={!isEditingTenant&&<button className="lx-button" onClick={()=>setIsEditingTenant(true)}>Edit</button>}/>
   {isEditingTenant?<form className="lx-form lx-panel lx-panel-padded" onSubmit={handleSaveTenant}><label className="lx-field">Name<input className="lx-input" required minLength={2} maxLength={180} value={tenantNameInput} onChange={e=>setTenantNameInput(e.target.value)}/></label><label className="lx-field">Jurisdiction<input className="lx-input" value={tenantJurisdictionInput} onChange={e=>setTenantJurisdictionInput(e.target.value)}/></label><label className="lx-field">Address<textarea className="lx-input" value={tenantAddressInput} onChange={e=>setTenantAddressInput(e.target.value)}/></label><div className="lx-form-actions"><button className="lx-button lx-button-primary">Save details</button><button className="lx-button" type="button" onClick={()=>{setIsEditingTenant(false);setTenantNameInput(tenant.name);setTenantJurisdictionInput(tenant.jurisdiction||"");setTenantAddressInput(tenant.address||"")}}>Cancel</button></div></form>:<div className="lx-panel lx-panel-padded"><dl className="lx-detail-list"><div><dt>Name</dt><dd>{tenant.name}</dd></div><div><dt>Jurisdiction</dt><dd>{tenant.jurisdiction||"Not specified"}</dd></div><div><dt>Address</dt><dd>{tenant.address||"Not specified"}</dd></div><div><dt>Status</dt><dd>{tenant.status||"Not specified"}</dd></div></dl></div>}</section>}
   {section==="Processing"&&<section><SectionHeading title="Document processing" description="Live statuses from your chambers repository."/>{documents.length?<div className="lx-panel lx-table-wrap"><table className="lx-table"><thead><tr><th>Document</th><th>Status</th><th>Action</th></tr></thead><tbody>{documents.map(d=><tr key={d.id}><td>{d.title||d.filename}</td><td><EditorialStatus status={d.status}/></td><td><Link className="lx-link" to={"/documents/"+d.id}>Open <ArrowUpRight size={13}/></Link></td></tr>)}</tbody></table></div>:<EditorialState type="empty" title="No documents to process"/>}</section>}
   {isInviteModalOpen&&<div className="lx-dialog"><div role="dialog" aria-modal="true" aria-labelledby="member-dialog" className="lx-dialog-panel"><div className="lx-dialog-title"><h2 id="member-dialog">Add member.</h2><button type="button" className="lx-icon-button" aria-label="Close dialog" onClick={()=>setIsInviteModalOpen(false)}><X size={17}/></button></div><form className="lx-form" onSubmit={handleInviteUser}><label className="lx-field">Full name<input className="lx-input" required autoFocus value={newCounselName} onChange={e=>setNewCounselName(e.target.value)}/></label><label className="lx-field">Email<input className="lx-input" type="email" required value={newCounselEmail} onChange={e=>setNewCounselEmail(e.target.value)}/></label><label className="lx-field">Initial password (12–128 characters)<input className="lx-input" required type="password" autoComplete="new-password" minLength={12} maxLength={128} value={newCounselPassword} onChange={e=>setNewCounselPassword(e.target.value)}/></label><label className="lx-field">Role<select className="lx-input" value={newCounselRole} onChange={e=>setNewCounselRole(e.target.value as "admin"|"advocate"|"staff")}><option value="advocate">Advocate</option><option value="staff">Staff</option><option value="admin">Administrator</option></select></label><label className="lx-field">Bar roll (optional)<input className="lx-input" value={newCounselBarRoll} onChange={e=>setNewCounselBarRoll(e.target.value)}/></label><label className="lx-field">Designation (optional)<input className="lx-input" value={newCounselDesignation} onChange={e=>setNewCounselDesignation(e.target.value)}/></label><p className="lx-meta">Account creation does not send an invitation email.</p><button className="lx-button lx-button-primary">Create account</button></form></div></div>}
   {resetUser&&<div className="lx-dialog"><div role="dialog" aria-modal="true" aria-labelledby="reset-dialog" className="lx-dialog-panel"><div className="lx-dialog-title"><h2 id="reset-dialog">Reset password.</h2><button type="button" className="lx-icon-button" aria-label="Close dialog" onClick={()=>setResetUser(null)}><X size={17}/></button></div><form className="lx-form" onSubmit={handleResetPassword}><p className="lx-copy">Reset credentials for {resetUser.fullName||resetUser.name||resetUser.email}. Current sessions will be revoked.</p>{resetError&&<p className="lx-error-inline" role="alert">{resetError}</p>}<label className="lx-field">New password (12–128 characters)<input className="lx-input" autoFocus required type="password" minLength={12} maxLength={128} autoComplete="new-password" value={resetPassword} onChange={e=>setResetPassword(e.target.value)}/></label><button className="lx-button lx-button-primary" disabled={resetLoading}>{resetLoading?"Updating…":"Reset password"}</button></form></div></div>}
   </div>;
};
export const Portal=PortalPage;
