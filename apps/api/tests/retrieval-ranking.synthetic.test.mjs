import test from "node:test";
import assert from "node:assert/strict";
import { fuseRanks, rankPassages } from "../dist/services/retrievalSearch.js";

const channel=(...ids)=>ids.map((id,i)=>({id,score:1/(i+1)}));
const ids=values=>values.map(x=>x.id);
test("dense-first protects cross-language candidates from equal RRF lexical overlap",()=>{
  // Synthetic ranks model a semantically relevant foreign-language passage with
  // no shared tokens, and a distractor matching lexical terms and rank 3 dense.
  const channels={semantic:channel("relevant-hindi","second-dense","overlap-distractor"),
    lexical:channel("overlap-distractor","keyword-only"),exact:[]};
  assert.equal(fuseRanks(channels,4)[0].id,"overlap-distractor");
  const hits=rankPassages(channels,4,"dense-first-v1");
  assert.deepEqual(ids(hits),["relevant-hindi","second-dense","overlap-distractor","keyword-only"]);
  assert.equal(hits[0].lexicalRank,null);
  assert.equal(hits[3].semanticRank,null);
  // Diagnostic reciprocal-rank score intentionally isn't the dense-first sort key.
  assert.ok(hits[0].score<hits[2].score);
});
test("typed exact citation priority, strength, semantic disambiguation and deterministic ties",()=>{
  const channels={semantic:channel("ordinary-best","exact-one-context","exact-two-context"),
    lexical:channel("exact-one-id","exact-two-id","ordinary-best"),
    exact:[{id:"exact-two-id",score:2},{id:"exact-two-context",score:2},{id:"exact-one-id",score:1},{id:"exact-one-context",score:1}]};
  assert.deepEqual(ids(rankPassages(channels,5,"dense-first-v1")),[
    "exact-two-context","exact-two-id","exact-one-context","exact-one-id","ordinary-best"]);
  assert.deepEqual(ids(rankPassages(channels,2,"dense-first-v1")),["exact-two-context","exact-two-id"]);
  const tie={semantic:[],lexical:[],exact:[{id:"a",score:1},{id:"b",score:1}]};
  assert.deepEqual(ids(rankPassages(tie,10,"dense-first-v1")),["a","b"]);
});
test("lexical mode never admits dense-only candidates and preserves prior exact/BM25 ordering",()=>{
  const channels={semantic:channel("dense-only","ordinary-word"),
    lexical:channel("ordinary-word","second-word"),exact:channel("exact-only")};
  const baseline=fuseRanks({...channels,semantic:[]},10);
  assert.deepEqual(rankPassages(channels,10,"lexical-exact-v1"),baseline);
  assert.deepEqual(ids(baseline),["exact-only","ordinary-word","second-word"]);
  assert.deepEqual(rankPassages({semantic:[],lexical:[],exact:[]},10,"dense-first-v1"),[]);
});
