import type { LegalDocument } from "../types";

export type IngestionStep = "UPLOADING" | "QUEUED" | "RETRY_WAIT" | "EXTRACTING_TEXT" | "UNDERSTANDING_STRUCTURE" | "PREPARING_SUMMARY" | "COMPLETED" | "FAILED";

export interface DocumentProgress {
  step: IngestionStep;
  progressPercent: number;
  message: string;
  updatedAt?: string;
  attempts?: number;
  maxAttempts?: number;
}

export interface ProcessingStatus {
  progress: DocumentProgress;
  document: LegalDocument;
}

export type ConnectionState = "connected" | "reconnecting" | "unavailable";
type WatchOptions = {
  getStatus: (id: string, signal: AbortSignal) => Promise<ProcessingStatus>;
  onStatus: (value: ProcessingStatus) => void;
  onConnection?: (state: ConnectionState) => void;
  schedule?: (callback: () => void, delay: number) => ReturnType<typeof setTimeout>;
  clearScheduled?: (timer: ReturnType<typeof setTimeout>) => void;
};

const steps = new Set<IngestionStep>(["UPLOADING", "QUEUED", "RETRY_WAIT", "EXTRACTING_TEXT", "UNDERSTANDING_STRUCTURE", "PREPARING_SUMMARY", "COMPLETED", "FAILED"]);

export function normalizeProgress(value: unknown, document: LegalDocument): DocumentProgress {
  const raw = value as Partial<DocumentProgress> | null;
  if (!raw || !steps.has(raw.step as IngestionStep) || typeof raw.progressPercent !== "number" ||
      !Number.isFinite(raw.progressPercent) || typeof raw.message !== "string") {
    throw new Error("Processing status is temporarily unavailable.");
  }
  const terminal = document.status === "Processed" ? "COMPLETED" : document.status === "Failed" ? "FAILED" : undefined;
  const step = terminal || (raw.step === "COMPLETED" || raw.step === "FAILED"
    ? document.status === "In Queue" ? "QUEUED" : "EXTRACTING_TEXT" : raw.step!);
  return {
    step,
    progressPercent: terminal === "COMPLETED" ? 100 : Math.max(0, Math.min(99, raw.progressPercent)),
    message: terminal === "COMPLETED" ? "The document and its extracted brief are ready." :
      terminal === "FAILED" ? "The document could not be processed." :
      step !== raw.step ? "Confirming the saved processing state." : raw.message,
    ...(typeof raw.updatedAt === "string" ? { updatedAt: raw.updatedAt } : {}),
    ...(Number.isInteger(raw.attempts) ? { attempts: raw.attempts } : {}),
    ...(Number.isInteger(raw.maxAttempts) ? { maxAttempts: raw.maxAttempts } : {}),
  };
}

/** Poll the persisted status; a connection error is not a processing failure. */
export function watchDocumentProgress(id: string, options: WatchOptions) {
  const controller = new AbortController();
  const schedule = options.schedule ?? setTimeout;
  const clearScheduled = options.clearScheduled ?? clearTimeout;
  let closed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let failures = 0;
  let connection: ConnectionState | undefined;
  const updateConnection = (state: ConnectionState) => {
    if (!closed && state !== connection) {
      connection = state;
      options.onConnection?.(state);
    }
  };
  const stop = () => {
    closed = true;
    controller.abort();
    if (timer !== undefined) clearScheduled(timer);
  };
  async function poll() {
    if (closed) return;
    let delay = 2000;
    try {
      const status = await options.getStatus(id, controller.signal);
      if (closed) return;
      if (status.document.id !== id) throw new Error("Unexpected document status.");
      failures = 0;
      updateConnection("connected");
      options.onStatus(status);
      // A transient event alone never marks the document ready/failed.
      if (status.document.status === "Processed" || status.document.status === "Failed") {
        stop();
        return;
      }
    } catch (error) {
      if (closed) return;
      const status = (error as { status?: unknown } | undefined)?.status;
      if (status === 401 || status === 403 || status === 404) {
        updateConnection("unavailable");
        stop();
        return;
      }
      failures += 1;
      delay = Math.min(16000, 2000 * Math.pow(2, failures));
      updateConnection("reconnecting");
    }
    if (!closed) timer = schedule(() => { void poll(); }, delay);
  }
  void poll();
  return stop;
}
