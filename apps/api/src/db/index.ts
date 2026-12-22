import "dotenv/config";
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import { HTTPException } from "hono/http-exception";
import * as schema from "./schema.js";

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
