import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createServer } from "vite";

// Real page in a real browser against a scripted API: no server, database or account is used.
const A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const matter = (id, title, status) => ({ id, title, caseNumber: null, courtName: null, createdAt: "2026-01-01", updatedAt: "2026-01-01", documents: [{ id: "file-" + title, title: "File of " + title, filename: "f.pdf", status, pages: null }] });

test("a slow reply about one matter never replaces or deletes the matter now open", { timeout: 60_000, skip: !(process.env.LEXORA_BROWSER_DRIVER && process.env.LEXORA_CHROME_EXECUTABLE) && "Supply LEXORA_BROWSER_DRIVER and LEXORA_CHROME_EXECUTABLE" }, async () => {
  const root = fileURLToPath(new URL("..", import.meta.url));
  const vite = await createServer({ root, configFile: root + "vite.config.ts", server: { host: "127.0.0.1", port: 0, strictPort: false }, logLevel: "error" });
  await vite.listen();
  const origin = "http://127.0.0.1:" + vite.httpServer.address().port;
  const { chromium } = await import(pathToFileURL(process.env.LEXORA_BROWSER_DRIVER).href);
  const browser = await chromium.launch({ headless: true, executablePath: process.env.LEXORA_CHROME_EXECUTABLE });
  try {
    const page = await browser.newPage(), deleted = [], slow = [];
    const cors = { "access-control-allow-origin": origin, "access-control-allow-credentials": "true", "access-control-allow-headers": "content-type,x-lexora-client", "access-control-allow-methods": "GET,POST,DELETE" };
    let opened = false, slowDelete;
    // Only API calls: the app's own modules live under /src and may contain "api" too.
    await page.route(url => url.pathname.startsWith("/api/"), async route => {
      const request = route.request(), { pathname } = new URL(request.url());
      const json = value => route.fulfill({ headers: cors, contentType: "application/json", body: JSON.stringify(value) }).catch(() => {});
      if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers: cors });
      if (request.method() === "DELETE") { deleted.push(pathname); await slowDelete; return route.fulfill({ status: 204, headers: cors }).catch(() => {}); }
      if (pathname.endsWith("/auth/config")) return json({ mode: "public", registrationEnabled: true });
      if (pathname.endsWith("/auth/me")) return json({ user: { id: "u", tenantId: "t", name: "X", email: "x@example.invalid", role: "admin", designation: null, barRollNumber: null, chamber: "T" } });
      if (pathname.endsWith(A)) { if (opened) await new Promise(done => slow.push(done)); return json(matter(A, "CASE-A", "processing")); }
      if (pathname.endsWith(B)) return json(matter(B, "CASE-B", "ready"));
      return json([]);
    });
    const go = path => page.evaluate(to => { history.pushState({}, "", to); dispatchEvent(new PopStateEvent("popstate")); }, path);
    const heading = name => page.getByRole("heading", { name, exact: true });
    await page.goto(origin + "/matters/" + A); await heading("CASE-A").waitFor();
    opened = true; // The next status refresh of A hangs until released.
    for (let i = 0; !slow.length && i < 100; i++) await page.waitForTimeout(100);
    assert.ok(slow.length, "a status refresh of A must be in flight");
    await go("/matters/" + B); await heading("CASE-B").waitFor();
    slow.splice(0).forEach(done => done()); await page.waitForTimeout(500);
    assert.equal(await heading("CASE-A").count(), 0); await heading("CASE-B").waitFor();

    // A deletion that finishes after moving on must not throw the reader out of the next matter.
    let finish; slowDelete = new Promise(done => { finish = done; });
    await page.getByRole("button", { name: "Delete matter" }).click();
    await page.locator(".lx-form-actions").getByRole("button", { name: "Delete matter" }).click();
    for (let i = 0; !deleted.length && i < 50; i++) await page.waitForTimeout(50);
    assert.ok(deleted.length === 1 && deleted[0].endsWith(B));
    opened = false; await go("/matters/" + A); await heading("CASE-A").waitFor();
    finish(); await page.waitForTimeout(500);
    assert.ok(page.url().endsWith(A)); await heading("CASE-A").waitFor();
  } finally { await browser.close(); await vite.close(); }
});
