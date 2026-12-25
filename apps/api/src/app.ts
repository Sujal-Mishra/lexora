import { Hono } from "hono";
import { cors } from "hono/cors";
import { HTTPException } from "hono/http-exception";
import { authRoutes } from "./routes/auth.js";
import { tenantsRouter } from "./routes/tenants.js";
import { usersRouter } from "./routes/users.js";
import { documentRoutes } from "./routes/documents.js";
import { summaryRoutes } from "./routes/summaries.js";
import { searchRoutes } from "./routes/search.js";
import { draftRoutes } from "./routes/drafts.js";
import { precedentRoutes } from "./routes/precedents.js";
import { matterRoutes } from "./routes/matters.js";
import { getDbStatus } from "./db/index.js";
import { authMiddleware, allowedWebOrigin, type AuthVariables } from "./middlewares/auth.js";

const app = new Hono<{ Variables: AuthVariables }>();
app.use("*", async (c, next) => {
  const start = Date.now();
  await next();
  // URLs and search terms can identify confidential legal matters.
  console.info(`Lexora API ${c.req.method} ${c.res.status} ${Date.now() - start}ms`);
});
app.use("*", cors({ origin: (origin,c) => allowedWebOrigin(origin,c.req.url) ? origin : "", credentials: true, allowHeaders: ["Content-Type", "Authorization", "X-Lexora-Client"] }));
app.use("*", async (c, next) => {
  await next();
  c.header("Cache-Control", "no-store");
});
app.onError((error, c) => {
  if (error instanceof HTTPException) return c.json({ error: error.message }, error.status);
  console.error("API request failed:", error.name);
  return c.json({ error: "Request could not be completed" }, 503);
});

app.get("/health", async (c) => {
  const database = await getDbStatus();
  return c.json({ status: database.connected ? "ok" : "degraded", service: "Lexora API", database },
    database.connected ? 200 : 503);
});

const api = new Hono<{ Variables: AuthVariables }>();
api.route("/auth", authRoutes);
api.use("*", authMiddleware);
api.route("/tenants", tenantsRouter);
api.route("/users", usersRouter);
api.route("/documents", documentRoutes);
api.route("/summaries", summaryRoutes);
api.route("/search", searchRoutes);
api.route("/drafts", draftRoutes);
api.route("/precedents", precedentRoutes);
api.route("/matters", matterRoutes);
app.route("/api", api);
app.route("/", api);

export default app;

