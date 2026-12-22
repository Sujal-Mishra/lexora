import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "vite";

let vite, uploads, progress;
before(async () => {
  vite = await createServer({ configFile: false, appType: "custom", server: { middlewareMode: true, hmr: false, watch: null } });
  uploads = await vite.ssrLoadModule("/src/services/documentUploads.ts");
  progress = await vite.ssrLoadModule("/src/services/documentProgress.ts");
});
after(async () => { await vite?.close(); });

const makeFile = (name = "example.pdf", body = "%PDF-1.7\nsynthetic") => new File([body], name, { type: "application/pdf" });
const CONFIG = { mode: "blob", enabled: true, maxBytes: 25 * 1024 * 1024, acceptedTypes: ["application/pdf", "image/png", "image/jpeg"] };
const document = status => ({ id: "fictional-doc", filename: "example.pdf", title: "Fictional", courtName: "Unknown court", type: "Judgment", date: "2026-12-22", pages: 0, status });
const raw = status => ({ id: "fictional-doc", filename: "example.pdf", status });
const mapDocument = input => document({ready:"Processed", failed:"Failed", uploaded:"In Queue", processing:"Processing"}[input.status]);
const session={uploadId:"12345678-1234-4234-8234-123456789abc",pathname:"blob/staging/22345678-1234-4234-8234-123456789abc/12345678-1234-4234-8234-123456789abc.pdf",clientToken:"vercel_blob_client_fixture_synthetic",expiresAt:9999999999999};
const wait = () => new Promise(resolve => setImmediate(resolve));

test("explicit config, file limits, extension and signature", async () => {
  const client = uploads.createDocumentUploadClient({ mapDocument, request: async path => {
    assert.equal(path,"/documents/upload-config"); return CONFIG;
  } });
  assert.deepEqual(await client.getConfig(new AbortController().signal), CONFIG);
  assert.equal(uploads.validateUploadFile(makeFile(), CONFIG), "application/pdf");
  assert.throws(() => uploads.validateUploadFile(makeFile("example.tiff"), CONFIG), /allowed/);
  assert.throws(() => uploads.validateUploadFile({ name:"big.pdf", size:CONFIG.maxBytes+1 }, CONFIG), /limit/);
  assert.throws(() => uploads.validateUploadFile(makeFile(), {...CONFIG,enabled:false}), /disabled/);
  await assert.rejects(() => uploads.validateFileSignature(makeFile("fake.pdf", "not a PDF"), "application/pdf"), /does not match/);
});

test("local multipart sends selected PDF only and waits for saved document", async () => {
  const calls=[]; const events=[];
  const client=uploads.createDocumentUploadClient({ mapDocument, request:async(path,init)=>{
    calls.push(path); assert.equal(init.method,"POST"); assert.ok(init.body instanceof FormData);
    assert.equal(init.body.get("document").name,"example.pdf"); return raw("uploaded");
  }});
  const doc=await client.send(makeFile(),{...CONFIG,mode:"local"},{signal:new AbortController().signal,onTransfer:ev=>events.push(ev)});
  assert.deepEqual(calls,["/documents/upload"]);assert.deepEqual(events,[{stage:"local-upload"}]);assert.equal(doc.status,"In Queue");
});

test("private direct transfer: scoped initiation, progress, and no key/token in finalization", async () => {
  const calls=[];const events=[];let receivedId;
  const file=makeFile();
  const client=uploads.createDocumentUploadClient({mapDocument,request:async(path,init)=>{
    calls.push([path,init]);return path.endsWith("initiate")?session:raw("uploaded");
  },putPrivateFile:async(s,f,mime,options)=>{
    assert.deepEqual(s,session);assert.equal(f,file);assert.equal(mime,"application/pdf");
    options.onTransfer({stage:"direct-upload",percentage:43});
  }});
  const doc=await client.send(file,CONFIG,{signal:new AbortController().signal,onTransfer:ev=>events.push(ev),onUploadId:id=>receivedId=id});
  assert.equal(receivedId,session.uploadId);assert.equal(doc.status,"In Queue");
  assert.deepEqual(JSON.parse(calls[0][1].body),{filename:file.name,size:file.size,mimeType:"application/pdf"});
  assert.deepEqual(calls.map(x=>x[0]),["/documents/uploads/initiate","/documents/uploads/12345678-1234-4234-8234-123456789abc/finalize"]);
  assert.equal(calls[1][1].body,undefined);assert.equal(calls[1][1].method,"POST");
  assert.deepEqual(events.map(e=>e.stage),["registering","direct-upload","direct-upload","finalizing"]);
  assert.equal(events[2].percentage,43);
});

test("failed transfer does not finalize, and explicit recovery finalizes the same upload without re-upload", async () => {
  const calls=[];let receivedId;
  const client=uploads.createDocumentUploadClient({mapDocument,request:async(path)=>{
    calls.push(path);return path.endsWith("initiate")?session:raw("uploaded");
  },putPrivateFile:async()=>{throw new Error("fixture interruption")}});
  await assert.rejects(()=>client.send(makeFile(),CONFIG,{signal:new AbortController().signal,onUploadId:id=>receivedId=id}),/interruption/);
  assert.deepEqual(calls,["/documents/uploads/initiate"]);assert.equal(receivedId,session.uploadId);
  const doc=await client.finalize(receivedId,new AbortController().signal);
  assert.equal(doc.status,"In Queue");assert.deepEqual(calls,["/documents/uploads/initiate","/documents/uploads/12345678-1234-4234-8234-123456789abc/finalize"]);
});

test("aborted transfer cannot continue to finalize", async () => {
  const controller=new AbortController();const calls=[];
  const client=uploads.createDocumentUploadClient({mapDocument,request:async path=>{calls.push(path);return session;},
    putPrivateFile:async()=>controller.abort()});
  await assert.rejects(()=>client.send(makeFile(),CONFIG,{signal:controller.signal}),/abort/i);
  assert.deepEqual(calls,["/documents/uploads/initiate"]);
});

function status(step,docStatus,progressPercent=0) {
  const doc=document(docStatus);
  return {document:doc,progress:progress.normalizeProgress({step,progressPercent,message:"synthetic processing"},doc)};
}
function makeScheduler() {
  const queued=[]; return {queued,schedule:(fn,delay)=>{const timer={fn,delay};queued.push(timer);return timer;},
    clearScheduled:timer=>{const index=queued.indexOf(timer);if(index>=0)queued.splice(index,1);}};
}

test("status interpreter does not treat a premature completed/failed event as terminal", () => {
  assert.equal(status("COMPLETED","Processing",100).progress.step,"EXTRACTING_TEXT");
  assert.equal(status("FAILED","In Queue").progress.step,"QUEUED");
  assert.equal(status("PREPARING_SUMMARY","Processed",95).progress.step,"COMPLETED");
  assert.equal(status("PREPARING_SUMMARY","Processed",95).progress.progressPercent,100);
  assert.equal(status("RETRY_WAIT","Processing").progress.step,"RETRY_WAIT");
  assert.equal(status("EXTRACTING_TEXT","Failed").progress.step,"FAILED");
});

test("durable queue retry reconnect and ready: no false failure, no post-terminal timer", async () => {
  const s=makeScheduler(),updates=[],connections=[];
  const values=[status("QUEUED","In Queue"),new Error("fixture connectivity failure"),status("RETRY_WAIT","Processing"),
    status("EXTRACTING_TEXT","Processing",55),status("COMPLETED","Processed",100)];
  progress.watchDocumentProgress("fictional-doc",{...s,getStatus:async()=>{const x=values.shift();if(x instanceof Error)throw x;return x},
    onStatus:x=>updates.push(x),onConnection:x=>connections.push(x)});
  await wait();assert.equal(s.queued[0].delay,2000);
  s.queued.shift().fn();await wait();assert.equal(s.queued[0].delay,4000);
  s.queued.shift().fn();await wait();assert.equal(s.queued[0].delay,2000);
  while(s.queued.length){s.queued.shift().fn();await wait();}
  assert.deepEqual(connections,["connected","reconnecting","connected"]);
  assert.deepEqual(updates.map(x=>x.progress.step),["QUEUED","RETRY_WAIT","EXTRACTING_TEXT","COMPLETED"]);
  assert.equal(updates.at(-1).document.status,"Processed");assert.equal(s.queued.length,0);
});

test("failed status remains distinct from inaccessible 404 and cancellation", async () => {
  const s=makeScheduler();const terminal=[];
  progress.watchDocumentProgress("fictional-doc",{...s,getStatus:async()=>status("FAILED","Failed"),onStatus:x=>terminal.push(x)});
  await wait();assert.equal(terminal[0].document.status,"Failed");assert.equal(s.queued.length,0);
  let connection;const missing=Object.assign(new Error("not found"),{status:404});
  progress.watchDocumentProgress("fictional-doc",{...s,getStatus:async()=>{throw missing},onStatus:()=>assert.fail(),onConnection:x=>connection=x});
  await wait();assert.equal(connection,"unavailable");assert.equal(s.queued.length,0);
  let complete,signal;const stop=progress.watchDocumentProgress("fictional-doc",{...s,
    getStatus:(_,s)=>{signal=s;return new Promise(resolve=>complete=resolve)},onStatus:()=>assert.fail()});
  stop();assert.equal(signal.aborted,true);complete(status("COMPLETED","Processed",100));await wait();assert.equal(s.queued.length,0);
});
