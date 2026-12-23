import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const entry = fileURLToPath(new URL("../dist/retrievalPreflight.js", import.meta.url));
function run(assetsDir){
  // An invalid DB URL proves this probe does not need database access.
  const env={...process.env,DATABASE_URL:"postgresql://invalid.invalid/never-use"};
  if(assetsDir===undefined)delete env.E5_ASSETS_DIR;
  else env.E5_ASSETS_DIR=assetsDir;
  const result=spawnSync(process.execPath,[entry],{env,encoding:"utf8",timeout:100_000});
  assert.ifError(result.error);
  return result;
}
test("preflight refuses missing or corrupt assets without exposing directory paths",async()=>{
  const missing=run(undefined);
  assert.equal(missing.status,1);
  assert.equal(missing.stdout.trim(),"");
  assert.match(missing.stderr,/failed: asset\/runtime initialization/);
  const dir=await mkdtemp(join(tmpdir(),"lexora-preflight-"));
  try{
    await writeFile(join(dir,"tokenizer.json"),"{}");
    await writeFile(join(dir,"model-uint8.onnx"),"corrupt");
    const corrupt=run(dir);
    assert.equal(corrupt.status,1);
    assert.equal(corrupt.stdout.trim(),"");
    assert.equal(corrupt.stderr.includes(dir),false);
    assert.match(corrupt.stderr,/failed: asset\/runtime initialization/);
  }finally{await rm(dir,{recursive:true,force:true});}
});
test("preflight validates pinned bilingual inference on the actual CPU host",{skip:!process.env.E5_ASSETS_DIR},()=>{
  const result=run(process.env.E5_ASSETS_DIR);
  assert.equal(result.status,0,result.stderr);
  const summary=JSON.parse(result.stdout.trim());
  assert.equal(summary.status,"ready");
  assert.equal(summary.dimensions,384);
  assert.equal(summary.samples,2);
});
