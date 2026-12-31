# Archive UI — backend integration

The archive redesign is a navigation and presentation change on top of the existing Lexora workspace. The eight dossier links open the existing workspaces for overview, documents, matters, intelligence briefs, legal research, drafts, upload and account. The admin-only chambers portal is available to administrators. Staff cannot open the drafting UI from the archive and the backend enforces its authorization independently. The 90px desktop dossier lift is retained.

The original authentication provider, HTTP client, cookie sessions, role checks, document processing, draft persistence, storage, database migrations and backend routes are unchanged. Production builds use the existing same-origin `/api` contract (unless an explicit `VITE_API_BASE_URL` is configured); local development uses the documented API endpoint. The synthetic visual preview in `apps/web/tests/archive-preview.mjs` is test-only and must not be served as a live application.

## Reproduce the integration

Use the locked dependencies and an installed Chromium/Chrome with a Playwright driver:

```powershell
npm --prefix apps/api ci --workspaces=false
npm --prefix apps/web ci --workspaces=false
npm run build:api
npm run build:web
$env:LEXORA_BROWSER_DRIVER = '<absolute path to playwright-core index.mjs>'
$env:LEXORA_CHROME_EXECUTABLE = '<absolute path to Chrome executable>'
node --test apps/api/tests/archive.browser.integration.test.mjs
node --test --test-concurrency=1 apps/api/tests/matters.integration.test.mjs apps/api/tests/retrieval.integration.test.mjs apps/api/tests/developer-auth.policy.test.mjs apps/api/tests/analysis-runner.synthetic.test.mjs apps/api/tests/case-analysis.synthetic.test.mjs
node --test apps/web/tests/upload.lifecycle.test.mjs
```

The new browser test starts a disposable migrated PGlite/pgvector database, a loopback Hono API, and the real Vite web application with a same-origin API proxy. Synthetic developer credentials and legal records are generated for the duration of each test, never committed. It verifies actual login return-to-route, upload and extraction, original byte integrity, matter/draft persistence, all eight volumes, search, summaries, account and admin, tenant denial, staff access, logout, 90px folder hover and 1440/768/390/320px layouts. No production account, record, payment, external AI model, or cloud storage is contacted.

Dec 31 local verification: production web/API builds passed; final browser suite passed without skips (18.55s); 39 self-contained API regression cases and 8 upload lifecycle regressions passed. This is local integrated evidence, not a hosted production release or a real-customer acceptance test.
