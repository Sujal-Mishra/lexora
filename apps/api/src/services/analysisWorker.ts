import { parentPort, workerData } from "node:worker_threads";
import { analyseMatter } from "./caseAnalysis.js";
import type { FactDocument } from "./caseFacts.js";

// Pure computation on text handed over by analysisRunner.ts: no database, files or network.
const analysis = analyseMatter(workerData as FactDocument[]);
// The timeline is ready first, so it is not held back by the slower comparison.
parentPort!.postMessage({ part: "timeline", value: analysis.timeline() });
parentPort!.postMessage({ part: "conflicts", value: analysis.conflicts() });
