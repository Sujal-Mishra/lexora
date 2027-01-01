import test from "node:test";
import assert from "node:assert/strict";
import {mkdir,mkdtemp,readFile,writeFile,rm,symlink,lstat} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join,dirname} from "node:path";
import {pruneHostedNative,assertHostedNativeTarget} from "../dist/pruneHostedNative.js";

async function fixture(t) {
  const root=await mkdtemp(join(tmpdir(),"lexora-native-prune-"));
  t.after(()=>rm(root,{recursive:true,force:true}));
  async function file(name,contents="binary"){const dest=join(root,name);await mkdir(dirname(dest),{recursive:true});await writeFile(dest,contents);return dest;}
  const ort="onnxruntime-node",tok="tokenizers";
  await file(ort+"/package.json",JSON.stringify({name:ort,version:"1.31.1"}));
  await file(tok+"/package.json",JSON.stringify({name:tok,version:"1.0.0"}));
  const base=ort+"/bin/napi-v6/";
  const kept=await Promise.all([file(base+"linux/x64/onnxruntime_binding.node"),file(base+"linux/x64/libonnxruntime.so.1"),file(tok+"/tokenizers.linux-x64-gnu.node"),file(tok+"/index.js"),file("@napi-rs/canvas-linux-x64-gnu/skia.linux-x64-gnu.node")]);
  const gone=await Promise.all([file(base+"linux/arm64/libonnxruntime.so.1"),file(base+"win32/x64/DirectML.dll"),file(base+"darwin/arm64/libonnxruntime.1.31.1.dylib"),file(tok+"/tokenizers.darwin-arm64.node")]);
  return {root,file,kept,gone};
}

test("prunes only foreign native files, preserves selected binaries and OCR, idempotent",async t=>{
  const {root,kept,gone}=await fixture(t);
  const before=await Promise.all(kept.map(f=>readFile(f)));
  assert.deepEqual(await pruneHostedNative(root),{removedFiles:4,removedBytes:24});
  await Promise.all(gone.map(f=>assert.rejects(lstat(f),{code:"ENOENT"})));
  for(let i=0;i<kept.length;i++)assert.deepEqual(await readFile(kept[i]),before[i]);
  assert.deepEqual(await pruneHostedNative(root),{removedFiles:0,removedBytes:0});
});
test("wrong package version rejects before mutation",async t=>{
  const {root,file,gone}=await fixture(t);
  await file("tokenizers/package.json",JSON.stringify({name:"tokenizers",version:"2.0.0"}));
  await assert.rejects(pruneHostedNative(root),/version/);
  await Promise.all(gone.map(f=>readFile(f)));
});
test("missing exact native runtime rejects before mutation",async t=>{
  const {root,kept,gone}=await fixture(t);
  await rm(kept[0]);
  await assert.rejects(pruneHostedNative(root));
  await Promise.all(gone.map(f=>readFile(f)));
});
test("new foreign-platform layout rejects before mutation",async t=>{
  const {root,file,gone}=await fixture(t);
  await file("onnxruntime-node/bin/napi-v6/linux/riscv64/libonnxruntime.so.1");
  await assert.rejects(pruneHostedNative(root),/Unexpected ONNX native target/);
  await Promise.all(gone.map(f=>readFile(f)));
});
test("new tokenizer binary rejects before mutation",async t=>{
  const {root,file,gone}=await fixture(t);
  await file("tokenizers/tokenizers.linux-x64-unknown.node");
  await assert.rejects(pruneHostedNative(root),/Unexpected foreign tokenizer/);
  await Promise.all(gone.map(f=>readFile(f)));
});
test("refuses a linked foreign binary without touching its target",async t=>{
  const {root,file,gone}=await fixture(t);
  const external=await file("protected-file","do not remove");
  await rm(gone[0]);
  await symlink(external,gone[0],"file");
  await assert.rejects(pruneHostedNative(root),/regular nonempty file/);
  assert.equal(await readFile(external,"utf8"),"do not remove");
  await Promise.all(gone.slice(1).map(f=>readFile(f)));
});
test("normal local runtime refuses the hosted pruning entry point",()=>{
  const saved=process.env.VERCEL;delete process.env.VERCEL;
  try{assert.throws(assertHostedNativeTarget,/only runs in the Vercel/);}
  finally{if(saved!==undefined)process.env.VERCEL=saved;}
});
