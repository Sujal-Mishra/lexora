/** Shared, monotonic budgets for matter analysis and its bounded admission queues. */
export class AnalysisUnavailable extends Error {}
export const ANALYSIS_TIMEOUT_MS = 120_000;

export interface AnalysisDeadline { signal: AbortSignal; deadline: number }
const timeout = () => new AnalysisUnavailable("The matter took too long to read");
const cancelled = () => new AnalysisUnavailable("The matter read was cancelled");
const deadlines = new WeakMap<AbortSignal, number>();
export const deadlineForSignal = (signal?: AbortSignal): number => signal ? deadlines.get(signal) ?? Infinity : Infinity;

export function abortError(signal: AbortSignal): AnalysisUnavailable {
  return signal.reason instanceof AnalysisUnavailable ? signal.reason : cancelled();
}

export function checkDeadline(scope: AnalysisDeadline): void {
  if (scope.signal.aborted) throw abortError(scope.signal);
  if (performance.now() >= scope.deadline) throw timeout();
}

/** Abort listeners and timers belong to the owner, and are disposed on every path. */
export function deadlineScope(deadline: number, parent?: AbortSignal) {
  const controller = new AbortController();
  deadlines.set(controller.signal, deadline);
  const onAbort = () => controller.abort(parent ? abortError(parent) : cancelled());
  if (parent?.aborted) onAbort();
  else parent?.addEventListener("abort", onAbort, { once: true });
  const remaining = deadline - performance.now();
  const timer = remaining > 0 ? setTimeout(() => controller.abort(timeout()), remaining) : undefined;
  if (remaining <= 0) controller.abort(timeout());
  return {
    signal: controller.signal,
    deadline,
    cancel: () => controller.abort(cancelled()),
    dispose: () => { clearTimeout(timer); parent?.removeEventListener("abort", onAbort); },
  };
}

/** Reject promptly even when an operation has not yet cooperated with cancellation.
 * Always observe that operation's eventual completion/rejection; it cannot win after abort.
 */
export async function abortable<T>(operation: Promise<T>, signal: AbortSignal): Promise<T> {
  let onAbort!: () => void;
  const interrupted = new Promise<never>((_, reject) => {
    onAbort = () => reject(abortError(signal));
    if (signal.aborted) onAbort(); else signal.addEventListener("abort", onAbort, { once: true });
  });
  try { return await Promise.race([interrupted, operation]); }
  finally { signal.removeEventListener("abort", onAbort); }
}

type Ticket = { admit: () => void; cancel: () => void };

/** A bounded FIFO semaphore. An expired/cancelled waiter is removed immediately,
 * never given a slot later, and every granted ticket has one idempotent release.
 */
export function admissionGate(running: number, waiting: number) {
  if (!Number.isSafeInteger(running) || running < 1 || !Number.isSafeInteger(waiting) || waiting < 0)
    throw new Error("Invalid matter admission limits");
  let active = 0;
  const queue: Ticket[] = [];
  const grant = (): (() => void) => {
    active++;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      active--;
      queue.shift()?.admit();
    };
  };
  return async (scope: AnalysisDeadline): Promise<() => void> => {
    checkDeadline(scope);
    if (active < running) return grant();
    if (queue.length >= waiting) throw new AnalysisUnavailable("Too many matters are being read");
    return new Promise<() => void>((resolve, reject) => {
      const drop = () => {
        scope.signal.removeEventListener("abort", ticket.cancel);
        const index = queue.indexOf(ticket);
        if (index !== -1) queue.splice(index, 1);
      };
      const ticket: Ticket = {
        admit: () => {
          drop();
          try { checkDeadline(scope); resolve(grant()); }
          catch (error) { reject(error); queue.shift()?.admit(); }
        },
        cancel: () => { drop(); reject(abortError(scope.signal)); },
      };
      queue.push(ticket);
      scope.signal.addEventListener("abort", ticket.cancel, { once: true });
      if (scope.signal.aborted) ticket.cancel();
    });
  };
}

/** Separate bound for authenticated callers loading matter metadata (including
 * waiters on an existing worker). This is not a new unbounded queue before the runner.
 */
export function createAnalysisDeadline({ timeoutMs = ANALYSIS_TIMEOUT_MS, running = 8, waiting = 20 } = {}) {
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > ANALYSIS_TIMEOUT_MS)
    throw new Error("Invalid matter analysis timeout");
  const acquire = admissionGate(running, waiting);
  return async <T>(parent: AbortSignal | undefined, work: (scope: AnalysisDeadline) => Promise<T>): Promise<T> => {
    const scope = deadlineScope(performance.now() + timeoutMs, parent);
    let release: (() => void) | undefined;
    try {
      release = await acquire(scope);
      checkDeadline(scope);
      const result = await abortable(Promise.resolve().then(() => { checkDeadline(scope); return work(scope); }), scope.signal);
      checkDeadline(scope);
      return result;
    } finally {
      scope.cancel();
      scope.dispose();
      release?.();
    }
  };
}

const timeoutConfig = process.env.LEXORA_MATTER_ANALYSIS_TIMEOUT_MS;
const requestTimeout = timeoutConfig === undefined ? ANALYSIS_TIMEOUT_MS : Number(timeoutConfig);
export const withAnalysisDeadline = createAnalysisDeadline({ timeoutMs: requestTimeout });
