// Standalone Node Web Handler. The explicit server-only marker is scoped to the
// authorized Lexora developer-test deployment; provider system env may be absent.
export default {
  async fetch(request: Request): Promise<Response> {
    const target = process.env.VERCEL_ENV?.trim();
    const marker = process.env.LEXORA_PROTECTED_PREVIEW?.trim();
    const mode = process.env.LEXORA_AUTH_MODE?.trim();
    if ((process.env.LEXORA_ISOLATED_HOSTED_PROOF?.trim() === "1" && target !== "preview") ||
        (target && !["preview","production"].includes(target)) ||
        marker !== "1" || mode !== "developer") {
      console.warn("Lexora preview config guard denied", {
        targetAccepted: !target || ["preview","production"].includes(target),
        markerAccepted: marker === "1", developerAccepted: mode === "developer",
      });
      return new Response("Not available", {status:404,headers:{"Cache-Control":"no-store"}});
    }
    // CLI stdin transport may append whitespace. Normalize scoped flags and the
    // outer whitespace of serialized URL/JSON configuration before app modules
    // inspect process.env. Never log credential values or expose them to clients.
    process.env.LEXORA_PROTECTED_PREVIEW = marker;
    process.env.LEXORA_AUTH_MODE = mode;
    if(process.env.DATABASE_URL) process.env.DATABASE_URL=process.env.DATABASE_URL.trim();
    if(process.env.LEXORA_DEVELOPER_ACCOUNTS) process.env.LEXORA_DEVELOPER_ACCOUNTS=process.env.LEXORA_DEVELOPER_ACCOUNTS.trim();
    // Uploads remain closed unless the exact hosted queue and worker have
    // passed real synthetic proof and the release operator opted in.
    for(const name of ["LEXORA_STORAGE_MODE","LEXORA_HOSTED_INGESTION_READY","LEXORA_BLOB_PRIVATE_MARKER","BLOB_READ_WRITE_TOKEN","LEXORA_OCR_QUEUE_ENABLED","LEXORA_OCR_PROVIDER","LEXORA_RETRIEVAL_ENABLED"]){
      if(process.env[name])process.env[name]=process.env[name]!.trim();
    }
    if(process.env.LEXORA_HOSTED_INGESTION_READY!=="1"||process.env.LEXORA_STORAGE_MODE!=="blob"||process.env.LEXORA_OCR_QUEUE_ENABLED!=="1"||process.env.LEXORA_OCR_PROVIDER!=="remote"){
      process.env.LEXORA_STORAGE_MODE="disabled";
    }
    const url = new URL(request.url);
    if(url.pathname==="/api/index" || url.pathname==="/api") {
      const inbound=url.searchParams.get("lexora_internal_path");
      if(inbound===null) return new Response("Not found",{status:404});
      url.pathname="/api/"+inbound.replace(/^\/+/, "");
      url.searchParams.delete("lexora_internal_path");
      request=new Request(url,request);
    }
    if(!url.pathname.startsWith("/api/"))return new Response("Not found",{status:404});
    const {default: app} = await import("../apps/api/src/app.js");
    return app.fetch(request);
  }
};
