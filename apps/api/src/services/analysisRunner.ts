import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { Worker } from "node:worker_threads";
import type { Conflict, TimelineEvent } from "./caseAnalysis.js";
import type { FactDocument } from "./caseFacts.js";

/**
 * Runs matter analysis away from the server's own thread, so a large matter cannot hold up other requests.
 * One run yields both views. Results stay in memory under a key that changes with the evidence, so they cannot go stale.
 */
interface Results { timeline: TimelineEvent[]; conflicts: Conflict[] }
type Run = { [Part in keyof Results]: Promise<Results[Part]> };
export class AnalysisUnavailable extends Error {}
export interface RunnerOptions { running?: number; waiting?: number; kept?: number; timeoutMs?: number; memoryMb?: number }

function workerUrl(): URL {
  // The hosted bundle keeps the emitted worker beside the function, as it does for the OCR child.
  const hosted = resolve(process.cwd(), "apps/api/dist/services/analysisWorker.js");
  if (process.env.VERCEL && existsSync(hosted)) return pathToFileURL(hosted);
  return new URL(import.meta.url.endsWith(".ts") ? "./analysisWorker.ts" : "./analysisWorker.js", import.meta.url);
}
export function createAnalysisRunner({ running = 2, waiting = 20, kept = 20, timeoutMs = 120_000, memoryMb = 1024 }: RunnerOptions = {}) {
  const runs = new Map<string, Run>(), queue: Array<() => void> = [];
  let active = 0;
  const acquire = () => new Promise<void>((ready, refuse) => {
    if (active < running) { active++; ready(); }
    else if (queue.length >= waiting) refuse(new AnalysisUnavailable("Too many matters are being read"));
    else queue.push(ready);
  });
  // A waiting run takes over the finished run's place, so the count does not change.
  const release = () => { const next = queue.shift(); if (next) next(); else active--; };

  function start(load: () => Promise<FactDocument[]>): Run {
    const settle = {} as { [Part in keyof Results]: (value: never) => void };
    let fail!: (error: unknown) => void;
    const failed = new Promise<never>((_, reject) => { fail = reject; });
    const part = <Part extends keyof Results>(name: Part) => Promise.race([new Promise<Results[Part]>(done => { settle[name] = done as (value: never) => void; }), failed]);
    const run: Run = { timeline: part("timeline"), conflicts: part("conflicts") };
    // Someone may ask for only one view: the other's failure is still handled.
    run.timeline.catch(() => {}); run.conflicts.catch(() => {});
    void (async () => {
      await acquire();
      let worker: Worker | undefined, timer: NodeJS.Timeout | undefined;
      try {
        const url = workerUrl(), documents = await load();
        await new Promise<void>((done, reject) => {
          worker = new Worker(url, {
            workerData: documents, env: {}, resourceLimits: { maxOldGenerationSizeMb: memoryMb },
            execArgv: url.pathname.endsWith(".ts") ? ["--import", pathToFileURL(createRequire(import.meta.url).resolve("tsx")).href] : [],
          });
          timer = setTimeout(() => reject(new AnalysisUnavailable("The matter took too long to read")), timeoutMs);
          worker.on("message", (message: { part: keyof Results; value: never }) => { settle[message.part](message.value); if (message.part === "conflicts") done(); });
          worker.on("error", () => reject(new AnalysisUnavailable("The matter could not be read")));
          worker.on("exit", () => reject(new AnalysisUnavailable("The matter could not be read")));
        });
      } finally { clearTimeout(timer); await worker?.terminate(); release(); }
    })().catch(fail);
    return run;
  }
  function current(key: string, load: () => Promise<FactDocument[]>): { run: Run; earlier: boolean } {
    let run = runs.get(key);
    const earlier = !!run;
    if (run) runs.delete(key); // Most recently used last.
    else {
      const started = run = start(load);
      started.conflicts.catch(() => { if (runs.get(key) === started) runs.delete(key); }); // A failure is tried again next time.
    }
    runs.set(key, run);
    for (const oldest of runs.keys()) { if (runs.size <= kept) break; runs.delete(oldest); }
    return { run, earlier };
  }
  return async function analyse<Part extends keyof Results>(key: string, load: () => Promise<FactDocument[]>, part: Part): Promise<Results[Part]> {
    const { run, earlier } = current(key, load);
    try { return await (run[part] as Promise<Results[Part]>); }
    catch (error) {
      // A hosted server is paused between requests, so a run left over from an earlier one can expire while nobody was waiting.
      if (!earlier || !(error instanceof AnalysisUnavailable)) throw error;
      if (runs.get(key) === run) runs.delete(key);
      return current(key, load).run[part] as Promise<Results[Part]>;
    }
  };
}
export const runAnalysis = createAnalysisRunner();
