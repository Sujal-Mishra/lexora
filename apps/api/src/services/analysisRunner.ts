import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { Worker } from "node:worker_threads";
import type { Conflict, TimelineEvent } from "./caseAnalysis.js";
import type { FactDocument } from "./caseFacts.js";
import { abortable, admissionGate, ANALYSIS_TIMEOUT_MS, AnalysisUnavailable, checkDeadline, deadlineScope, type AnalysisDeadline } from "./analysisDeadline.js";

export { AnalysisUnavailable } from "./analysisDeadline.js";
interface Results { timeline: TimelineEvent[]; conflicts: Conflict[] }
type Load = (signal: AbortSignal) => Promise<FactDocument[]>;
interface Run { scope: ReturnType<typeof deadlineScope>; promise: Promise<Results>; readers: number; finished: boolean }
export interface RunnerOptions {
  running?: number;
  waiting?: number;
  kept?: number;
  timeoutMs?: number;
  memoryMb?: number;
  /** Dependency injection for worker lifecycle regression tests. */
  workerFactory?: (documents: FactDocument[], memoryMb: number) => Worker;
}

function workerUrl(): URL {
  const hosted = resolve(process.cwd(), "apps/api/dist/services/analysisWorker.js");
  if (process.env.VERCEL && existsSync(hosted)) return pathToFileURL(hosted);
  return new URL(import.meta.url.endsWith(".ts") ? "./analysisWorker.ts" : "./analysisWorker.js", import.meta.url);
}

function spawn(documents: FactDocument[], memoryMb: number): Worker {
  const url = workerUrl();
  return new Worker(url, {
    workerData: documents, env: {}, resourceLimits: { maxOldGenerationSizeMb: memoryMb },
    execArgv: url.pathname.endsWith(".ts") ? ["--import", pathToFileURL(createRequire(import.meta.url).resolve("tsx")).href] : [],
  });
}

export function createAnalysisRunner({ running = 2, waiting = 20, kept = 20, timeoutMs = ANALYSIS_TIMEOUT_MS, memoryMb = 1024, workerFactory = spawn }: RunnerOptions = {}) {
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > ANALYSIS_TIMEOUT_MS ||
      !Number.isSafeInteger(kept) || kept < 0) throw new Error("Invalid matter runner limits");
  const acquire = admissionGate(running, waiting);
  const inFlight = new Map<string, Run>(), completed = new Map<string, Results>();

  async function execute(load: Load, scope: AnalysisDeadline): Promise<Results> {
    let worker: Worker | undefined, release: (() => void) | undefined, exited: Promise<void> | undefined;
    try {
      release = await acquire(scope);
      checkDeadline(scope);
      // A loader must honor cancellation (the API loader destroys its borrowed
      // PostgreSQL connection). Late fulfillment cannot start a worker.
      const documents = await abortable(Promise.resolve().then(() => { checkDeadline(scope); return load(scope.signal); }), scope.signal);
      checkDeadline(scope);
      const results = new Promise<Results>((done, reject) => {
        try { worker = workerFactory(documents, memoryMb); }
        catch { reject(new AnalysisUnavailable("The matter could not be read")); return; }
        let timeline: TimelineEvent[] | undefined;
        exited = new Promise<void>(resolveExit => worker!.once("exit", () => {
          resolveExit();
          reject(new AnalysisUnavailable("The matter could not be read"));
        }));
        worker.on("error", () => reject(new AnalysisUnavailable("The matter could not be read")));
        worker.on("message", (message: unknown) => {
          if (scope.signal.aborted) return;
          if (typeof message !== "object" || message === null || !("part" in message) || !("value" in message) ||
              !Array.isArray(message.value)) { reject(new AnalysisUnavailable("The matter could not be read")); return; }
          if (message.part === "timeline" && timeline === undefined) timeline = message.value as TimelineEvent[];
          else if (message.part === "conflicts" && timeline !== undefined)
            done({ timeline, conflicts: message.value as Conflict[] });
          else reject(new AnalysisUnavailable("The matter could not be read"));
        });
      });
      const value = await abortable(results, scope.signal);
      checkDeadline(scope);
      return value;
    } finally {
      if (worker && exited) {
        // Initiate termination immediately. A timeout/abandoned reader gets a
        // bounded response, but the slot remains fenced until the worker exits.
        // If terminate itself fails, its eventual exit still releases capacity.
        const cleanup = exited.then(() => { release?.(); });
        try { void worker.terminate().catch(() => {}); }
        catch { /* Exit is still the authority for releasing the slot. */ }
        await abortable(cleanup, scope.signal);
        checkDeadline(scope);
      } else release?.();
    }
  }

  function start(key: string, load: Load, caller: AnalysisDeadline): Run {
    const scope = deadlineScope(Math.min(caller.deadline, performance.now() + timeoutMs));
    const run: Run = { scope, readers: 0, finished: false, promise: undefined! };
    run.promise = execute(load, scope).then(value => {
      checkDeadline(scope);
      // Do not retain partial, timed-out, or abandoned runs. Cache both views
      // atomically only after the worker has actually shut down.
      if (inFlight.get(key) === run) {
        completed.set(key, value);
        while (completed.size > kept) completed.delete(completed.keys().next().value!);
      }
      return value;
    }).finally(() => {
      run.finished = true;
      if (inFlight.get(key) === run) inFlight.delete(key);
      scope.dispose();
    });
    // A caller can disconnect while waiting, so always observe the shared run.
    run.promise.catch(() => {});
    inFlight.set(key, run);
    return run;
  }

  return async function analyse<Part extends keyof Results>(key: string, load: Load, part: Part, caller?: AnalysisDeadline): Promise<Results[Part]> {
    const scope = deadlineScope(Math.min(caller?.deadline ?? Infinity, performance.now() + timeoutMs), caller?.signal);
    let run: Run | undefined;
    try {
      checkDeadline(scope);
      const cached = completed.get(key);
      if (cached) {
        completed.delete(key); completed.set(key, cached);
        return cached[part];
      }
      run = inFlight.get(key);
      if (!run) run = start(key, load, scope);
      run.readers++;
      const value = await abortable(run.promise, scope.signal);
      checkDeadline(scope);
      return value[part];
    } finally {
      scope.dispose();
      if (run && --run.readers === 0 && !run.finished) {
        // One disconnected reader must not cancel other readers of the same
        // evidence. Once the last leaves, abandon the shared run immediately.
        if (inFlight.get(key) === run) inFlight.delete(key);
        run.scope.cancel();
      }
    }
  };
}

export const runAnalysis = createAnalysisRunner();
