import "dotenv/config";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import pg from "pg";
import { HTTPException } from "hono/http-exception";
import * as schema from "./schema.js";
import { abortable, admissionGate, AnalysisUnavailable, checkDeadline, deadlineForSignal, deadlineScope, type AnalysisDeadline } from "../services/analysisDeadline.js";

const connectionString = process.env.DATABASE_URL;
const pool = connectionString ? new pg.Pool({
  connectionString,
  max: 10,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 40000,
}) : null;

pool?.on("error", () => console.error("PostgreSQL idle connection failed"));

const drizzleDb = pool ? drizzle(pool, { schema }) : null;

export function database() {
  if (!drizzleDb) {
    throw new HTTPException(503, { message: "Database is not configured" });
  }
  return drizzleDb;
}

export async function getDbStatus() {
  let connected = false;
  try {
    if (pool) {
      await pool.query("SELECT 1");
      connected = true;
    }
  } catch {
    // An unavailable database must never switch the API to sample data.
  }
  return { connected, hasConnectionString: Boolean(connectionString), type: "PostgreSQL" };
}

export async function closeDatabase() {
  await pool?.end();
}

// Matter reads share the normal pool but have their own bounded admission, so
// stalled analysis cannot occupy all ten connections or leave an unlimited list
// of pool.connect() waiters after their HTTP requests have timed out.
export type AnalysisDb = NodePgDatabase<typeof schema>;
const acquireMatterRead = admissionGate(4, 20);
const MATTER_DB_TIMEOUT_MS = 30_000;

/** Execute matter database work on an explicitly borrowed client. On timeout or failed cleanup destroy
 * that client rather than returning a busy connection to the pool. A server
 * statement timeout remains a backstop if the process/connection disappears.
 * A caller can open a bounded read-only or guarded mutation transaction and check the supplied deadline before committing.
 */
export async function withAnalysisConnection<T>(parent: AbortSignal | undefined, read: (db: AnalysisDb, scope: AnalysisDeadline) => Promise<T>): Promise<T> {
  if (!pool) throw new HTTPException(503, { message: "Database is not configured" });
  const scope = deadlineScope(Math.min(deadlineForSignal(parent), performance.now() + MATTER_DB_TIMEOUT_MS), parent);
  let release: (() => void) | undefined, client: pg.PoolClient | undefined, pending: Promise<pg.PoolClient> | undefined;
  let returned = false;
  try {
    release = await acquireMatterRead(scope);
    checkDeadline(scope);
    pending = pool.connect();
    client = await abortable(pending, scope.signal);
    pending = undefined;
    const borrowed = client;
    const result = await abortable((async () => {
      checkDeadline(scope);
      // Pool-local setting with explicit reset after settled work. Interrupted reads
      // destroy the connection, preventing timeout settings leaking to other work.
      const remaining = Math.max(1, Math.ceil(scope.deadline - performance.now()));
      await borrowed.query("select set_config('statement_timeout', $1, false)", [String(remaining)]);
      checkDeadline(scope);
      let value!: T, readError: unknown, failed = false;
      try { value = await read(drizzle(borrowed, { schema }), scope); }
      catch (error) { failed = true; readError = error; }
      checkDeadline(scope);
      await borrowed.query("reset statement_timeout");
      checkDeadline(scope);
      returned = true;
      if (failed) throw readError;
      return value;
    })(), scope.signal);
    return result;
  } catch (error) {
    // Drizzle may wrap PostgreSQL SQLSTATE in an error cause.
    let cause: unknown = error;
    for (let depth = 0; depth < 4 && cause && typeof cause === "object"; depth++) {
      if ("code" in cause && (cause.code === "57014" || cause.code === "55P03")) throw new AnalysisUnavailable("The matter database operation took too long");
      cause = "cause" in cause ? cause.cause : undefined;
    }
    throw error;
  } finally {
    scope.dispose();
    try {
      if (client) client.release(!returned);
    } finally {
      if (pending) {
        // pg does not expose cancellation of queued acquisition. Keep its slot
        // until the pool resolves/rejects and dispose of any late connection.
        const done = release;
        void pending.then(late => { late.release(true); }, () => {}).finally(() => done?.()).catch(() => {});
      } else release?.();
    }
  }
}

export const withAnalysisRead = withAnalysisConnection;
