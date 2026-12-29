import { useEffect, useRef, useState, type CSSProperties, type PointerEvent, type ReactNode } from "react";
import { ArrowUpRight, ArrowUp, ArrowLeft, Scale, LockKeyhole } from "lucide-react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { useAuth } from "../../services/AuthContext";
import { authApi } from "../../services/authApi";

type Volume = { title: string; path: string; code: string; series: string; description: string; index: string[]; color: string; ink: string };
const volumes: Volume[] = [
  {title:"Workspace",path:"/#recent",code:"01",series:"I · CHAMBERS",description:"Return to your recent documents, processing activity and intelligence briefs.",index:["Recent documents","Processing activity","Recent briefs"],color:"#3c3731",ink:"#fffaf0"},
  {title:"Documents",path:"/documents",code:"02",series:"I · CHAMBERS",description:"Open, organize and read your secure legal document repository.",index:["Document ledger","Original files","Extracted text"],color:"#c1c5d0",ink:"#26252a"},
  {title:"Matters",path:"/matters",code:"03",series:"II · CASEWORK",description:"Connect the records of a case, review its timeline and compare conflicting evidence.",index:["Case files","Timeline","Conflict review"],color:"#d9d7d3",ink:"#26231f"},
  {title:"Intelligence briefs",path:"/summary",code:"04",series:"II · CASEWORK",description:"Review extracted insights and structured summaries alongside their source documents.",index:["Summaries","Insights","Evidence"],color:"#f1ebe3",ink:"#28241f"},
  {title:"Legal research",path:"/search",code:"05",series:"III · RESEARCH",description:"Search across your own documents and explore supported precedent research when available.",index:["Document search","Passages","Precedents"],color:"#d99b6d",ink:"#272018"},
  {title:"Drafts",path:"/drafts",code:"06",series:"III · RESEARCH",description:"Prepare and organize working legal drafts with the existing drafting tools.",index:["Draft ledger","Working drafts","Editor"],color:"#bfb6a9",ink:"#28241f"},
  {title:"New document",path:"/upload",code:"07",series:"IV · RECORDS",description:"Bring a new legal document into your chambers for processing and review.",index:["Upload","Processing","Document record"],color:"#9f978b",ink:"#211e19"},
  {title:"Account",path:"/settings",code:"08",series:"IV · RECORDS",description:"Manage your profile and chambers preferences.",index:["Profile","Chambers","Account settings"],color:"#403a34",ink:"#fffaf0"},
];
const sheetDescriptions: Record<string, string[]> = {
  "01": ["Return to the records you recently opened.", "Check current extraction and document processing.", "Review the latest generated intelligence briefs."],
  "02": ["Browse and organize the documents in your chambers.", "Open the original source file.", "Read and verify the extracted document text."],
  "03": ["Group the records that belong to a legal matter.", "Review the chronology with its supporting sources.", "Compare conflicting information between documents."],
  "04": ["Read the structured brief for a processed document.", "Review the key points identified during extraction.", "Return to the original document to verify the record."],
  "05": ["Find documents by title, keyword and category.", "Locate relevant passages in indexed records.", "Explore supported judgment research when enabled."],
  "06": ["Organize and reopen saved working drafts.", "Prepare your own legal writing.", "Use the document editor and its source references."],
  "07": ["Select a supported document for upload.", "Follow its processing progress.", "Open the document after it has been processed."],
  "08": ["Review your account and profile.", "Access your chambers information.", "Manage available account preferences."],
};
export const archiveVolumeFor = (pathname: string) => pathname === "/portal"
  ? {title:"Chambers portal",code:"09",series:"V · ADMINISTRATION",color:"#d9d7d3",ink:"#26231f"}
  : volumes.find(v => v.path !== "/#recent" && (pathname === v.path || pathname.startsWith(v.path + "/"))) || volumes[0];

export function ArchiveEmblem() {
  const [balanced, setBalanced] = useState(false);
  return <button type="button" className={"la-emblem"+(balanced?" is-balanced":"")} aria-label="Calibrate the Lexora scales" aria-pressed={balanced} onClick={()=>setBalanced(x=>!x)}>
    <svg width="120" height="102" viewBox="0 0 120 102" aria-hidden="true" fill="none">
      <path d="M23 13h74M23 88h74" stroke="currentColor" strokeWidth="1.25"/>
      <g className="la-emblem-beam"><path d="M16 30 4 62Q16 75 28 62L16 30ZM104 30 92 62Q104 75 116 62L104 30Z" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round"/><path d="M16 30 60 24 104 30" stroke="currentColor" strokeWidth="1.05"/></g>
      <text x="60" y="76" fill="currentColor" textAnchor="middle" fontFamily="Georgia, serif" fontSize="55">L</text>
    </svg>
    <span className="la-emblem-caption">{balanced?"BALANCE 0.0°":"BALANCE −2.0°"}</span>
  </button>;
}

export function ArchiveTopNav({home=false}: {home?:boolean}) {
  const {user,setUser}=useAuth(); const navigate=useNavigate(); const location=useLocation();
  const [signing,setSigning]=useState(false); const [error,setError]=useState(false);
  async function signout(){ if(signing)return; setSigning(true);setError(false);try{await authApi.logout();setUser(null);navigate("/auth/login",{replace:true})}catch{setError(true)}finally{setSigning(false)} }
  return <header className={"la-topnav"+(home?" la-topnav-home":"")}><nav aria-label="Archive navigation">
    <Link to="/" className={location.pathname === "/" ? "is-active":""}>Home</Link>
    <Link to="/#volumes">Volumes</Link>
    <Link to="/#about">About</Link>
    {user ? <Link to="/settings">Account</Link> : <Link to="/auth/login">Sign in</Link>}
    {user ? <button className="la-nav-solid" type="button" onClick={signout} disabled={signing}>{signing?"Wait":"Sign out"}</button> : <span className="la-nav-solid la-nav-mark" aria-label="Lexora">LX</span>}
  </nav>{error&&<p className="la-nav-error" role="alert">Unable to sign out. Try again.</p>}</header>;
}

function FolderDeck({items,selected,setSelected}:{items:Volume[];selected:Volume;setSelected:(v:Volume)=>void}) {
  const navigate=useNavigate();
  const pointer=useRef<{y:number;id:number;code:string}|null>(null);
  const didDrag=useRef(false);
  function startDrag(e:PointerEvent<HTMLAnchorElement>,v:Volume){if(e.button!==0||e.pointerType==="touch")return;pointer.current={y:e.clientY,id:e.pointerId,code:v.code};didDrag.current=false;e.currentTarget.setPointerCapture(e.pointerId);}
  function stopDrag(e:PointerEvent<HTMLAnchorElement>,v:Volume){const p=pointer.current;pointer.current=null;if(p&&p.id===e.pointerId&&p.code===v.code&&p.y-e.clientY>35){didDrag.current=true;navigate(v.path)}}
  return <div className="la-archive-box" aria-label="Interactive legal archive">
    <div className="la-archive-back" aria-hidden="true"/>
    <div className="la-folder-stack">
      {items.map((v,i)=><Link key={v.code} to={v.path} draggable={false} aria-label={"Open volume "+v.code+" "+v.title}
        className={"la-folder"+(v.code===selected.code?" is-selected":"")} style={{"--folder":v.color,"--folder-ink":v.ink,"--tab":((i%4)*19+1)+"%","--level":i} as CSSProperties}
        onPointerEnter={()=>setSelected(v)} onFocus={()=>setSelected(v)} onPointerDown={e=>startDrag(e,v)} onPointerUp={e=>stopDrag(e,v)} onPointerCancel={()=>{pointer.current=null}}
        onClick={e=>{if(didDrag.current){e.preventDefault();didDrag.current=false}}}>
        <div className="la-folder-face">
          <div className="la-folder-tab"><small>VOL. {v.code}</small><span>{v.title}</span><ArrowUpRight size={13}/></div>
          <div className="la-folder-spine"><span>LX-ARC-{v.code} | {v.title}</span><span className="la-spine-series">{v.series}</span><span className="la-spine-hint" aria-hidden="true">⠿ DRAG UP OR CLICK <ArrowUp size={14}/></span></div>
          <div className="la-folder-sheet" aria-hidden="true">
            <div className="la-inner-sheet">
              <div className="la-sheet-row la-sheet-head"><span>NO.</span><span>SECTION</span><span>{v.title.toUpperCase()} · INDEX</span></div>
              {v.index.map((entry,j)=><div className="la-sheet-row" key={entry}><span>{String(j+1).padStart(2,"0")}</span><span>{entry}</span><span>{sheetDescriptions[v.code]?.[j]||entry}</span></div>)}
            </div>
            <div className="la-sheet-edge" />
          </div>
        </div>
      </Link>)}
    </div>
    <div className="la-archive-front">
      <div className="la-front-stamp">{String(items.length).padStart(2,"0")} VOLUMES<br/>LEXORA ARCHIVE</div>
      <div className="la-archive-label" style={{"--label-accent":selected.color} as CSSProperties}>
        <div className="la-label-header"><Scale size={35} strokeWidth={1.15} aria-hidden="true"/><div><div className="la-mono">LX-ARC-{selected.code} · {selected.series}</div><h2>VOL. {selected.code} · {selected.title}</h2></div><span className="la-mono la-label-number">NO. LX-01/{String(items.length).padStart(2,"0")}<br/>ARCHIVE</span></div>
        <p>{selected.description}</p>
        <div className="la-label-footer"><div className="la-dots" aria-label="Select a volume to preview">{items.map(v=><button key={v.code} type="button" aria-label={"Preview volume "+v.code+" "+v.title} aria-pressed={v.code===selected.code} title={v.title} onClick={()=>setSelected(v)} style={{"--dot":v.color} as CSSProperties}/>)}</div><Link className="la-open-button" to={selected.path}>Open vol. {selected.code}<ArrowUp size={16}/></Link></div>
      </div>
      <div className="la-front-wordmark"><Scale size={32} strokeWidth={1}/><span>LEXORA</span></div>
    </div>
    <div className="la-box-caption la-mono"><span>LEXORA · THE LEGAL ARCHIVE</span><span>INDEX 01—{String(items.length).padStart(2,"0")} · HOVER TO PREVIEW · SELECT TO OPEN</span></div>
  </div>
}

export function ArchiveHome({children}:{children?:ReactNode}) {
  const {user}=useAuth(); const location=useLocation();
  const items=volumes.filter(v=>!(user?.role==="staff"&&v.path==="/drafts"));
  const [selected,setSelected]=useState(items[0]);
  const active=items.find(v=>v.code===selected.code)||items[0];
  // Hash navigation should work both within the archive and from an opened volume.
  useEffect(()=>{
    if(!location.hash)return;
    const frame=requestAnimationFrame(()=>document.getElementById(location.hash.slice(1))?.scrollIntoView({block:"start"}));
    return ()=>cancelAnimationFrame(frame);
  },[location.hash]);
  return <div className="la-home">
    <ArchiveTopNav home/>
    <main className="la-home-main" id="main-content">
      <section className="la-masthead">
        <div className="la-masthead-meta la-mono"><span>LEXORA · VOL. 01—{String(items.length).padStart(2,"0")}</span><span>LEGAL INTELLIGENCE</span><span>{user?"PRIVATE CHAMBERS":"RESEARCH WORKSPACE"}</span></div>
        <div className="la-brand-center"><ArchiveEmblem/><h1>LEXORA<span>.</span></h1><div className="la-brand-sub la-mono">THE LEGAL ARCHIVE</div><div className="la-ornament" aria-hidden="true"><i/></div><p>Understand more. Search faster.</p></div>
        <div className="la-masthead-meta la-mono la-masthead-bottom"><span>DOCUMENT INTELLIGENCE <i/> CASE RESEARCH <i/> SECURE CHAMBERS</span><div className="la-swatches" aria-hidden="true">{items.map(v=><i key={v.code} style={{background:v.color}}/>)}</div></div>
      </section>
      <section id="volumes" className="la-volume-section" aria-label="Volumes">
        <FolderDeck items={items} selected={active} setSelected={setSelected}/>
      </section>
      <section id="about" className="la-about"><div><span className="la-mono">00 / LEXORA</span><h2>Legal knowledge,<br/>beautifully ordered.</h2></div><div><p>Start with the record. Understand the facts, trace the evidence, and find the relevant sources. Lexora brings your chambers' research, documents and working drafts into one organized archive.</p><p><LockKeyhole size={16}/> Your chambers' private records remain behind the existing sign-in and authorization controls.</p>{!user&&<Link to="/auth/login" className="la-open-button">Enter the workspace <ArrowUpRight size={16}/></Link>}</div></section>
      <section className="la-index"><div className="la-index-heading"><div><span className="la-mono">01 / TABLE OF CONTENTS · INDEX 01—{String(items.length).padStart(2,"0")}</span><h2>Volume Index</h2></div><span className="la-mono">OPEN A VOLUME OR GO DIRECTLY TO AN ENTRY</span></div><div className="la-index-grid">{items.map(v=><Link key={v.code} className="la-index-item" to={v.path} onPointerEnter={()=>setSelected(v)} onFocus={()=>setSelected(v)}><span className="la-index-id"><i style={{background:v.color}}/>{v.code}</span><div><h3>{v.title}</h3><span className="la-mono">LX-ARC-{v.code}</span><p>{v.index.join(" / ")}</p></div><ArrowUpRight size={19}/></Link>)}</div>{user?.role==="admin"&&<Link className="la-index-admin" to="/portal">09 / Chambers portal <ArrowUpRight size={15}/></Link>}</section>
      <div id="recent" className="la-recent">{user?children:<section className="la-guest-notice"><div><span className="la-mono">PRIVATE CHAMBERS · ACCESS REQUIRED</span><h2>Your records await.</h2><p>Sign in to open your own documents, matters and intelligence briefs.</p></div><Link to="/auth/login" className="la-open-button">Sign in <ArrowUpRight size={16}/></Link></section>}</div>
      <footer className="la-home-footer"><span className="la-mono">LEXORA · THE LEGAL ARCHIVE</span><span>Verify extracted information against your original documents.</span></footer>
    </main>
  </div>
}

export function ArchiveVolumeTab({pathname}:{pathname:string}) {
 const v=archiveVolumeFor(pathname);
 return <div className="la-volume-tabrow"><Link to="/" className="la-volume-back"><ArrowLeft size={15}/> Back to archive</Link><div className="la-volume-active-tab"><span>VOL. {v.code}</span> {v.title}</div><span className="la-volume-code">LX-ARC-{v.code}</span></div>
}