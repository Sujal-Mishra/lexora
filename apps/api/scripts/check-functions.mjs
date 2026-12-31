import { readdir, readFile, stat } from "node:fs/promises";
import { resolve, join } from "node:path";
import { createHash } from "node:crypto";
import { E5_QUANTIZED_SHA256, E5_TOKENIZER_SHA256 } from "../dist/services/embeddingService.js";

// Run from apps/api against local Vercel Build Output, or use --trace for a Linux estimate.
const budget=250_000_000;
const config=JSON.parse(await readFile(process.argv[2]==="--trace" && process.argv[3] || "../../vercel.json","utf8"));
const models=new Map([["model-uint8.onnx",E5_QUANTIZED_SHA256],["tokenizer.json",E5_TOKENIZER_SHA256]]);
const trace=process.argv[2]==="--trace";
const root=resolve("../..");
async function walk(dir,prefix=""){
  const list=[];
  for(const entry of await readdir(dir,{withFileTypes:true})){
    const name=prefix+entry.name;
    if(entry.isDirectory())list.push(...await walk(join(dir,entry.name),name+"/"));
    else list.push(name);
  }
  return list;
}
async function estimate(handler,options){
  const {nodeFileTrace}=await import("@vercel/nft");
  const {default:picomatch}=await import("picomatch");
  // Handler imports use .js extensions for TypeScript modules. Trace the emitted
  // consumer too so a resolver that skips that edge cannot undercount its tree.
  const entry={"api/index.ts":"app","api/ocr-queue.ts":"services/vercelQueueConsumer","api/search-queue.ts":"services/searchIndexConsumer"}[handler];
  const {fileList,warnings}=await nodeFileTrace([resolve(root,handler),resolve("dist/"+entry+".js")],{base:root,processCwd:root,ts:true});
  const include=picomatch(options.includeFiles,{dot:true});
  const exclude=options.excludeFiles?picomatch(options.excludeFiles,{dot:true}):()=>false;
  for(const file of await walk(process.cwd(),"apps/api/"))if(include(file))fileList.add(file);
  for(const warning of warnings)console.warn(handler,warning.message.split("\n")[0]);
  return [...fileList].filter(name=>!exclude(name));
}
for(const [handler,options] of Object.entries(config.functions)){
  const ocr=handler==="api/ocr-queue.ts";
  const dir=trace?root:join(root,".vercel/output/functions",handler.replace(/\.ts$/,".func"));
  const files=trace?await estimate(handler,options):await walk(dir);
  let bytes=0;
  for(const file of files){
    const info=await stat(join(dir,file));
    if(!info.isFile())throw Error("Unexpected directory link "+file);
    bytes+=info.size;
  }
  const required=ocr?["dist/services/ocrService.js","legacy/build/pdf.mjs","legacy/build/pdf.worker.mjs",
    "skia.linux-x64-gnu.node"]:["tokenizers.linux-x64-gnu.node","onnxruntime_binding.node","libonnxruntime.so.1"];
  if(!trace)required.push(".vc-config.json");
  for(const name of required)if(!files.some(file=>file===name||file.endsWith("/"+name)))throw Error(handler+" missing "+name);
  if(!ocr)for(const [name,expected] of models){
    const path="apps/api/.e5-assets/"+name;
    if(!files.includes(path)||createHash("sha256").update(await readFile(join(dir,path))).digest("hex")!==expected)
      throw Error(handler+" missing or altered "+name);
  }
  console.log(JSON.stringify({handler,trace,files:files.length,bytes,budget}));
  if(bytes>budget)throw Error(handler+" exceeds local uncompressed budget");
}
