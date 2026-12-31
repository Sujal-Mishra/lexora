import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  createE5Embedder, poolE5Masked, E5_DIMENSIONS, E5_MAX_TOKENS, E5TokenLimitError,
} from "../dist/services/embeddingService.js";
import { chunkLegalDocument, readSourceSpans } from "../dist/services/legalChunker.js";

test("masked mean excludes padding and L2-normalizes finite vectors", () => {
  const hidden = new Float32Array(3*E5_DIMENSIONS);
  hidden[0]=6; hidden[1]=8;
  hidden[E5_DIMENSIONS]=0; hidden[E5_DIMENSIONS+1]=0;
  hidden[2*E5_DIMENSIONS]=1000;
  const vectors = poolE5Masked(hidden,[1,3,E5_DIMENSIONS],BigInt64Array.from([1n,1n,0n]));
  assert.equal(vectors[0].length,384);
  assert.ok(Math.abs(vectors[0][0]-0.6)<1e-12);
  assert.ok(Math.abs(vectors[0][1]-0.8)<1e-12);
  assert.throws(()=>poolE5Masked(hidden,[1,3,E5_DIMENSIONS],BigInt64Array.from([0n,0n,0n])),/Empty/);
  assert.throws(()=>poolE5Masked(hidden,[1,3,E5_DIMENSIONS],BigInt64Array.from([2n,1n,0n])),/mask/);
  assert.throws(()=>poolE5Masked(new Float32Array(384),[1,1,384],BigInt64Array.from([1n])),/norm/);
});

test("untrusted or corrupt model assets fail closed", async () => {
  await assert.rejects(createE5Embedder({assetsDir:"relative/path"}),/absolute/);
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),"e5-corrupt-"));
  try {
    await fs.writeFile(path.join(dir,"model-uint8.onnx"),"not an ONNX model");
    await fs.writeFile(path.join(dir,"tokenizer.json"),"{}");
    await assert.rejects(createE5Embedder({assetsDir:dir}),/integrity check failed/);
  } finally { await fs.rm(dir,{recursive:true,force:true}); }
});

test("real pinned E5 tokenizer, strict multilingual ceiling, vectors and disposal", {skip:!process.env.E5_ASSETS_DIR}, async () => {
  const assetsDir=process.env.E5_ASSETS_DIR;
  const {Tokenizer}=await import("tokenizers");
  const original=Tokenizer.fromFile(path.join(assetsDir,"tokenizer.json"));
  const engine=await createE5Embedder({assetsDir,threads:2,batchSize:4});
  const opts={addSpecialTokens:true,padding:false,truncation:false};
  try {
    for(const text of ["Court order dated 20 June.","न्यायालय ने आदेश जारी किया।","Case नं. CIV-2026-0147","👩🏽‍⚖️ न्यायालय",""]) {
      const expected=original.encode("passage: "+text,opts).ids;
      assert.equal(expected[0],0);
      assert.equal(expected.at(-1),2);
      assert.equal(engine.tokenCounter.count(text),expected.length);
      if(text.trim()) assert.equal(engine.countQueryTokens(text),original.encode("query: "+text,opts).ids.length);
    }
    // Find an actual exactly 384-token source string with the real tokenizer,
    // not estimated character counts. A 385-token sibling must be rejected.
    let text384="",textOver="";
    for(let i=1;i<=600;i++){
      const value="record ".repeat(i);
      const count=engine.tokenCounter.count(value);
      if(count===E5_MAX_TOKENS)text384=value;
      if(count>E5_MAX_TOKENS){textOver=value;break;}
    }
    assert.ok(text384&&textOver);
    const boundary=await engine.embedDocuments([text384]);
    assert.equal(boundary[0].length,384);
    await assert.rejects(engine.embedDocuments([textOver]),E5TokenLimitError);
    await assert.rejects(engine.embedQueries(["न्यायालय ".repeat(600)]),E5TokenLimitError);
    await assert.rejects(engine.embedQueries(["  "]),/nonempty/);
    assert.deepEqual(await engine.embedDocuments([]),[]);
    const sample=["A judge considered a written notice.","न्यायालय ने लिखित सूचना पर विचार किया।"];
    const vectors=await engine.embedDocuments([...sample,sample[0]]);
    assert.equal(vectors.length,3);
    for (const vector of vectors) {
      assert.equal(vector.length,384);
      assert.ok(vector.every(Number.isFinite));
      assert.ok(Math.abs(Math.hypot(...vector)-1)<1e-6);
    }
    const maxDifference=Math.max(...vectors[0].map((v,i)=>Math.abs(v-vectors[2][i])));
    assert.ok(maxDifference<=1e-6,"identical inputs should match within tolerance");
    const query=(await engine.embedQueries([sample[0]]))[0];
    assert.ok(query.some((value,i)=>Math.abs(value-vectors[0][i])>1e-5),"query/passage prefixes must be distinct");
    const concurrent=Array.from({length:64},()=>engine.embedQueries([sample[0]]));
    await assert.rejects(engine.embedQueries([sample[0]]),/busy/);
    for(const [result] of await Promise.all(concurrent))assert.deepEqual(result,query);
    const pages=[{page:1,text:"Section 9\n"+"The notice record was submitted. ".repeat(90)},
      {page:2,text:"धारा ९\n"+"लिखित सूचना का अभिलेख पेश किया गया। ".repeat(90)}];
    const result=chunkLegalDocument(pages,{documentId:"synthetic",tokenCounter:engine.tokenCounter,targetTokens:352,maxTokens:384});
    assert.equal(result.requiresTokenizerVerification,false);
    assert.ok(result.children.length>=4);
    for(const child of result.children){
      assert.ok(child.tokenCount<=384);
      assert.equal(child.tokenCount,original.encode("passage: "+child.embeddingText,opts).ids.length);
      assert.equal(child.text,readSourceSpans(pages,child.spans));
    }
  }finally{await engine.dispose();}
  await assert.rejects(engine.embedQueries(["unavailable"]),/closed/);
});
