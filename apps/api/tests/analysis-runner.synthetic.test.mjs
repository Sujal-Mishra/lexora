import test from "node:test";
import assert from "node:assert/strict";
import { createAnalysisRunner, AnalysisUnavailable } from "../dist/services/analysisRunner.js";
import { analyseMatter, editDistance, oneEditApart } from "../dist/services/caseAnalysis.js";

const record = (id, text, pages = 1) => ({ id, title: id, pages: Array.from({ length: pages }, (_, i) => ({ page: i + 1, text: text.replaceAll("#", String(i % 28 + 1)), source: "text-layer", confidence: null })) });
const pair = [record("a", "The accident took place on 12.03.2023 near Shivaji Chowk."), record("b", "The accident took place on 21.03.2023 near Shivaji Chowk.")];
const large = Array.from({ length: 40 }, (_, i) => record("d" + i, "The notice dated #.03.2023 was served on Ramesh Kulkarni at Pune. ".repeat(25), 40));

test("both views come from one run and match a direct analysis", async () => {
  const analyse = createAnalysisRunner();
  let loads = 0;
  const load = async () => { loads++; return pair; };
  const [events, conflicts, again] = await Promise.all([analyse("k", load, "timeline"), analyse("k", load, "conflicts"), analyse("k", load, "conflicts")]);
  assert.deepEqual(events, analyseMatter(pair).timeline()); assert.deepEqual(conflicts, analyseMatter(pair).conflicts());
  assert.equal(conflicts.length, 1); assert.equal(again, conflicts); assert.equal(loads, 1);
  await analyse("changed evidence", load, "timeline"); assert.equal(loads, 2);
});
test("the server keeps answering while a large matter is read", async () => {
  const analyse = createAnalysisRunner();
  let longest = 0, last = performance.now();
  const beat = setInterval(() => { const now = performance.now(); longest = Math.max(longest, now - last); last = now; }, 5);
  const started = performance.now();
  await analyse("large", async () => large, "conflicts");
  const took = performance.now() - started; clearInterval(beat);
  assert.ok(took > 300, "the matter must be large enough to show blocking");
  assert.ok(longest < took / 3 && longest < 400, `held for ${Math.round(longest)} of ${Math.round(took)} ms`);
});
test("slow, oversized, failed and excess runs end with an error, and are tried again next time", async () => {
  const slow = createAnalysisRunner({ timeoutMs: 1 });
  await assert.rejects(slow("k", async () => large, "timeline"), AnalysisUnavailable);
  await assert.rejects(createAnalysisRunner({ memoryMb: 8 })("k", async () => large, "conflicts"), AnalysisUnavailable);
  const analyse = createAnalysisRunner({ running: 1, waiting: 1 });
  let release; const held = new Promise(done => { release = done; });
  const first = analyse("one", async () => { await held; return pair; }, "conflicts"), second = analyse("two", async () => { throw new Error("database lost"); }, "conflicts");
  await assert.rejects(analyse("three", async () => pair, "conflicts"), AnalysisUnavailable);
  release(); assert.equal((await first).length, 1);
  await assert.rejects(second, /database lost/);
  assert.equal((await analyse("two", async () => pair, "conflicts")).length, 1);
});
test("a leftover run that failed is replaced for the next reader", async () => {
  const analyse = createAnalysisRunner();
  let loads = 0; const load = async () => { if (!loads++) throw new AnalysisUnavailable("paused"); return pair; };
  const [first, second] = await Promise.allSettled([analyse("k", load, "conflicts"), analyse("k", load, "conflicts")]);
  assert.equal(first.status, "rejected"); assert.equal(second.value?.length, 1); assert.equal(loads, 2);
});
test("dates that lost their spaces are read, codes are not", () => {
  const dates = text => analyseMatter([record("a", text)]).timeline().map(event => event.date);
  assert.deepEqual(dates("DATE OF JUDGMENT09/11/1978 BENCH"), ["1978-11-09"]);
  assert.deepEqual(dates("as per orderdated03/02/2021inCrl.M.C. the matter was heard"), ["2021-02-03"]);
  assert.deepEqual(dates("Petition No.346 of 2006 12.1.2016Assailing the order"), ["2016-01-12"]);
  for (const text of ["on A6.02.2026 and the", "code AB12/03/2021X was given", "ref ABC1.2.3.2020.4 stands", "file ORD12/03/2021/55 was opened"]) assert.deepEqual(dates(text), [], text);
});
test("oneEditApart gives the same answer as the full edit distance", () => {
  let seed = 7; const next = n => (seed = seed * 48271 % 2147483647) % n;
  const word = () => Array.from({ length: next(7) }, () => "0123"[next(4)]).join("");
  for (let i = 0; i < 60_000; i++) { const a = word(), b = word(); assert.equal(oneEditApart(a, b), editDistance(a, b) === 1, a + " " + b); }
});
