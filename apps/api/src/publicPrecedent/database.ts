import pg from "pg";

type Query = <T = Record<string, unknown>>(text: string, params?: unknown[]) => Promise<{ rows: T[] }>;
/** The small surface the corpus store needs, so it runs on embedded PGlite or real PostgreSQL. */
export interface PrecedentDb {
  query: Query;
  exec(sql: string): Promise<void>;
  transaction<T>(work: (tx: { query: Query }) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

export async function openPglite(directory?: string): Promise<PrecedentDb> {
  const { PGlite } = await import("@electric-sql/pglite");
  const { vector } = await import("@electric-sql/pglite-pgvector");
  const db = await PGlite.create(directory || "memory://", { extensions: { vector } });
  return {
    query: (text, params) => db.query(text, params) as never,
    exec: async sql => { await db.exec(sql); },
    transaction: work => db.transaction(tx => work({ query: (text, params) => tx.query(text, params) as never })) as never,
    close: () => db.close(),
  };
}

const DATE_OID = 1082;
export function openPostgres(connectionString: string): PrecedentDb {
  const pool = new pg.Pool({
    connectionString, max: 4, connectionTimeoutMillis: 10_000,
    // Keep calendar dates as text: a JS Date would shift decision dates by timezone.
    types: { getTypeParser: ((oid: number, format?: "text" | "binary") =>
      oid === DATE_OID ? (value: string) => value : pg.types.getTypeParser(oid, format as "text")) as typeof pg.types.getTypeParser },
  });
  pool.on("error", () => console.error("Precedent database idle connection failed"));
  return {
    query: (text, params) => pool.query(text, params) as never,
    exec: async sql => { await pool.query(sql); },
    async transaction(work) {
      const client = await pool.connect();
      try {
        await client.query("begin");
        const result = await work({ query: (text, params) => client.query(text, params) as never });
        await client.query("commit");
        return result;
      } catch (error) {
        await client.query("rollback").catch(() => {});
        throw error;
      } finally { client.release(); }
    },
    close: () => pool.end(),
  };
}
