import { createServer } from "vite";
import { fileURLToPath } from "node:url";

// Explicit local-only UI fixture. Never imports real accounts, credentials or legal records.
const root=fileURLToPath(new URL("..",import.meta.url));
process.env.VITE_API_BASE_URL="/api";
const identity={id:"preview-identity",tenantId:"preview-tenant",email:"preview@example.invalid",name:"Preview Counsel",designation:null,barRollNumber:null,chamber:"Preview Chambers",role:"advocate"};
const sample={id:"sample-document",tenantId:"preview-tenant",filename:"sample-brief.pdf",title:"Sample case memorandum",courtName:"Illustrative court",caseNumber:"DEMO-01",category:"judgment",createdAt:"2026-12-01T10:00:00Z",status:"ready",pages:2,ocrText:"Illustrative content for layout testing only. No real case or client information.",detectedActs:[]};
const summary={id:"sample-summary",documentId:sample.id,title:"Sample intelligence brief",summaryText:"Illustrative summary for layout testing.",executiveSummary:"This is a fictional document, included solely to preview the legal archive.",modelUsed:"fixture",keyTakeaways:[],generatedAt:"2026-12-01T10:00:00Z",concordance:null};
const matter={id:"sample-matter",title:"Sample matter",caseNumber:"DEMO-01",courtName:"Illustrative court",updatedAt:"2026-12-01T10:00:00Z",documents:1};
function fixture(req,res,next){
 const url=new URL(req.url,"http://127.0.0.1");
 if(url.pathname==="/" && url.searchParams.has("preview")){res.setHeader("Set-Cookie","lexora_ui_preview="+(url.searchParams.get("preview")==="workspace"?"workspace":"guest")+"; Path=/; HttpOnly; SameSite=Strict");return next();}
 if(!url.pathname.startsWith("/api/"))return next();
 const guest=(req.headers.cookie||"").includes("lexora_ui_preview=guest");
 const send=(status,body)=>{res.statusCode=status;res.setHeader("Content-Type","application/json");res.setHeader("Cache-Control","no-store");res.end(JSON.stringify(body))};
 const path=url.pathname.slice(4);
 if(path==="/auth/config")return send(200,{mode:"developer",registrationEnabled:false});
 if(path==="/auth/logout"&&req.method==="POST"){res.setHeader("Set-Cookie","lexora_ui_preview=guest; Path=/; HttpOnly; SameSite=Strict");return send(200,{success:true});}
 if(path==="/auth/me")return guest?send(401,{error:"Sign in required"}):send(200,{user:identity});
 if(req.method!=="GET")return send(403,{error:"This local design preview is read-only. Please do not enter real passwords or client data."});
 if(guest)return send(401,{error:"Sign in required"});
 if(path==="/documents"||path==="/search")return send(200,[sample]);
 if(path==="/documents/"+sample.id)return send(200,sample);
 if(path==="/summaries")return send(200,[summary]);
 if(path==="/summaries/"+sample.id)return send(200,summary);
 if(path==="/matters")return send(200,[matter]);
 if(path==="/matters/"+matter.id)return send(200,{...matter,documents:[{id:sample.id,title:sample.title,filename:sample.filename,status:"ready",pages:"2"}]});
 if(path.endsWith("/timeline"))return send(200,{analysed:1,waiting:0,failed:0,unreadPages:0,events:[]});
 if(path.endsWith("/conflicts"))return send(200,{analysed:1,waiting:0,failed:0,unreadPages:0,conflicts:[]});
 if(path==="/drafts/config")return send(200,{enabled:true});
 if(path==="/retrieval/config")return send(200,{enabled:false});
 if(path==="/precedents/corpus")return send(200,{enabled:false,judgments:0});
 return send(200,[]);
}
const server=await createServer({root,configFile:root+"vite.config.ts",server:{host:"127.0.0.1",port:3194,strictPort:true},plugins:[{name:"archive-ui-fixture-only",configureServer(server){server.middlewares.use(fixture)}}]});
await server.listen();
console.log("Lexora local UI-only preview (synthetic data): http://localhost:3194/?preview=workspace");