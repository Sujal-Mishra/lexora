import { parentPort, workerData } from "node:worker_threads";
import { analyseMatter } from "./caseAnalysis.js";
import type { FactDocument } from "./caseFacts.js";

// Pure computation on text handed over by analysisRunner.ts: no database, files or network.
const analysis = analyseMatter(workerData as FactDocument[]);
// Emit the two views; the runner publishes neither until both arrive and this worker exits.
parentPort!.postMessage({ part: "timeline", value: analysis.timeline() });
parentPort!.postMessage({ part: "conflicts", value: analysis.conflicts() });
