import test from "node:test";
import { EventEmitter } from "node:events";
import { createAnalysisDeadline } from "../dist/services/analysisDeadline.js";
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
test("a shared failure is returned to both readers and a later explicit retry starts a new run", async () => {
  const analyse = createAnalysisRunner();
  let loads = 0; const load = async () => { if (!loads++) throw new AnalysisUnavailable("paused"); return pair; };
  const [first, second] = await Promise.allSettled([analyse("k", load, "conflicts"), analyse("k", load, "conflicts")]);
  assert.equal(first.status, "rejected"); assert.equal(second.status, "rejected"); assert.equal(loads, 1);
  assert.equal((await analyse("k", load, "conflicts")).length, 1); assert.equal(loads, 2);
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

function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
const tick = () => new Promise(resolve => setImmediate(resolve));
const fakeWorker = (control = {}) => {
  const worker = new EventEmitter();
  worker.terminate = () => {
    if (control.terminate) return control.terminate(worker);
    queueMicrotask(() => worker.emit("exit", 0));
    return Promise.resolve(0);
  };
  worker.complete = (timeline = [], conflicts = []) => {
    worker.emit("message", { part: "timeline", value: timeline });
    worker.emit("message", { part: "conflicts", value: conflicts });
  };
  return worker;
};
const quickWorker = () => {
  const worker = fakeWorker();
  setImmediate(() => worker.complete());
  return worker;
};
const caller = (controller, ms = 5000) => ({ signal: controller.signal, deadline: performance.now() + ms });

test("the deadline starts before loading; a hung load is rejected and cannot start late work or poison the next run", async () => {
  let workers = 0;
  const analyse = createAnalysisRunner({ running: 1, waiting: 1, timeoutMs: 120, workerFactory: () => { workers++; return quickWorker(); } });
  const held = deferred(), entered = deferred();
  const expired = analyse("old", signal => { entered.resolve(signal); return held.promise; }, "conflicts");
  const signal = await entered.promise;
  await assert.rejects(expired, AnalysisUnavailable);
  assert.equal(signal.aborted, true);
  held.resolve(pair);
  await tick();
  assert.equal(workers, 0);
  await analyse("old", async () => pair, "conflicts");
  assert.equal(workers, 1);
});

test("aborted queue tickets are removed; cancelled work is never loaded and followers can be admitted", async () => {
  const analyse = createAnalysisRunner({ running: 1, waiting: 1, workerFactory: quickWorker });
  const held = deferred(), entered = deferred();
  const first = analyse("first", async () => { entered.resolve(); return held.promise; }, "timeline");
  await entered.promise;
  const controller = new AbortController();
  let expiredLoaded = false;
  const expired = analyse("queued", async () => { expiredLoaded = true; return pair; }, "conflicts", caller(controller));
  await assert.rejects(analyse("overflow", async () => pair, "conflicts"), AnalysisUnavailable);
  controller.abort();
  await assert.rejects(expired, AnalysisUnavailable);
  const follower = analyse("follower", async () => pair, "conflicts");
  held.resolve(pair);
  await Promise.all([first, follower]);
  assert.equal(expiredLoaded, false);
});

test("the original queue deadline expires instead of starting a fresh worker timer at dispatch", async () => {
  const analyse = createAnalysisRunner({ running: 1, waiting: 1, workerFactory: quickWorker });
  const held = deferred(), entered = deferred();
  const first = analyse("first", async () => { entered.resolve(); return held.promise; }, "timeline");
  await entered.promise;
  let loads = 0;
  await assert.rejects(analyse("expired", async () => { loads++; return pair; }, "timeline", caller(new AbortController(), 40)), AnalysisUnavailable);
  held.resolve(pair);
  await first;
  assert.equal(loads, 0);
});

test("a partial timeline followed by timeout or worker failure is never published or cached", async () => {
  let created = deferred(), calls = 0;
  const analyse = createAnalysisRunner({ workerFactory: () => { const worker = fakeWorker(); calls++; created.resolve(worker); return worker; } });
  const controller = new AbortController();
  const a = analyse("same", async () => pair, "timeline", caller(controller));
  const b = analyse("same", async () => pair, "conflicts", caller(controller));
  const first = await created.promise;
  first.emit("message", { part: "timeline", value: [{ date: "old" }] });
  controller.abort();
  await Promise.all([assert.rejects(a, AnalysisUnavailable), assert.rejects(b, AnalysisUnavailable)]);
  created = deferred();
  const retry = analyse("same", async () => pair, "timeline");
  const second = await created.promise;
  second.emit("message", { part: "timeline", value: [{ date: "wrong" }] });
  second.emit("error", new Error("worker crashed"));
  await assert.rejects(retry, AnalysisUnavailable);
  created = deferred();
  const final = analyse("same", async () => pair, "timeline");
  (await created.promise).complete([{ date: "fresh" }]);
  assert.deepEqual(await final, [{ date: "fresh" }]);
  assert.equal(calls, 3);
});

test("complete messages do not publish before worker exit; capacity is fenced until actual exit", async () => {
  const created = deferred();
  let calls = 0;
  const stalled = fakeWorker({ terminate: () => Promise.reject(new Error("termination failed")) });
  const analyse = createAnalysisRunner({ running: 1, waiting: 0, workerFactory: () => {
    calls++;
    if (calls === 1) { created.resolve(stalled); return stalled; }
    return quickWorker();
  } });
  const controller = new AbortController();
  const pending = analyse("k", async () => pair, "timeline", caller(controller));
  await created.promise;
  stalled.complete([{ date: "stale" }]);
  await tick();
  controller.abort();
  await assert.rejects(pending, AnalysisUnavailable);
  await assert.rejects(analyse("other", async () => pair, "timeline"), AnalysisUnavailable);
  stalled.emit("exit", 1);
  await tick();
  assert.deepEqual(await analyse("k", async () => pair, "timeline"), []);
  assert.equal(calls, 2);
});

test("cancellation of one shared reader does not cancel the remaining current reader", async () => {
  const created = deferred(), controller = new AbortController();
  let loads = 0;
  const analyse = createAnalysisRunner({ workerFactory: () => { const w = fakeWorker(); created.resolve(w); return w; } });
  const load = async () => { loads++; return pair; };
  const a = analyse("k", load, "timeline", caller(controller));
  const b = analyse("k", load, "conflicts");
  const worker = await created.promise;
  controller.abort();
  await assert.rejects(a, AnalysisUnavailable);
  worker.complete([{ date: "new" }], []);
  assert.deepEqual(await b, []);
  assert.deepEqual(await analyse("k", load, "timeline"), [{ date: "new" }]);
  assert.equal(loads, 1);
});

test("authenticated request admission has a bounded queue before evidence loading", async () => {
  const deadline = createAnalysisDeadline({ running: 1, waiting: 1, timeoutMs: 5000 });
  const held = deferred(), started = deferred(), cancelled = new AbortController();
  const first = deadline(undefined, async () => { started.resolve(); return held.promise; });
  await started.promise;
  let secondStarted = false;
  const second = deadline(cancelled.signal, async () => { secondStarted = true; });
  await assert.rejects(deadline(undefined, async () => {}), AnalysisUnavailable);
  cancelled.abort();
  await assert.rejects(second, AnalysisUnavailable);
  const follower = deadline(undefined, async () => "ok");
  held.resolve("first");
  assert.deepEqual(await Promise.all([first, follower]), ["first", "ok"]);
  assert.equal(secondStarted, false);
});
