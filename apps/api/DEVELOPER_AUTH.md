# Private developer preview sign-in

Lexora defaults to developer-only preview. There is no public signup, email
login or self-service password recovery in that mode. A developer signs in
with an assigned **Name** and their individual existing password. Accounts
continue to use the real PostgreSQL user, hashed password, tenant, role and
session rules. No special administrator privilege or demo token is issued.

## Activate named access

In **apps/api/.env** (ignored by Git), configure this with actual authorized
UUIDs, not display names from documents:

```dotenv
LEXORA_AUTH_MODE=developer
LEXORA_DEVELOPER_ACCOUNTS='[{"name":"developer-a","userId":"<existing-account-uuid>"},{"name":"developer-b","userId":"<other-account-uuid>"}]'
```

This example contains placeholders; it will not grant access. Supply the
legitimate UUID of each developer's account, obtained through an authorized
existing profile or a provisioned test chamber. Each UUID can occur only once.
Names are unique regardless of capitalization and repeated spaces, and may
contain ASCII letters, digits, spaces, periods, underscores, and hyphens.
Passwords must not be put in configuration, source code, shared messages, or
command-line flags.

If you need a new account, run the operator-only script in an interactive
terminal from **apps/api**, using the correct migrated development database:

```bash
npm run auth:provision-developer -- --name developer-a --full-name "Developer A" --email developer-a@example.invalid --chamber "Developer test workspace"
```

Use an actual assigned developer name, unique internal email, and an appropriate
test workspace. The CLI requires an explicit confirmation, prompts twice for
a private password without echo, creates one isolated developer chamber and
its administrator, and outputs one alias/UUID entry. It does not alter .env,
activate public signup, or issue a session.

For an existing authorized test chamber, use `--tenant <uuid>` instead of
`--chamber` with an appropriate role (`--role advocate` is the default).
Do not place test accounts inside a real client's chamber. Keep each account
and password individual. If the person already has an account, map the
confirmed UUID rather than creating another account or replacing the password.

After editing the private mapping, restart only the API to load the new
configuration. Reload the web app: it reads the server mode automatically
and displays the matching sign-in form. If the mapping is absent, malformed,
duplicates a normalized name or account UUID, or refers to an unavailable
user, access is denied, not switched to email login. Pre-existing sessions
from accounts removed from the developer mapping are not accepted in preview.

To reopen future normal account creation, explicitly set
`LEXORA_AUTH_MODE=public` and restart the API after that rollout is approved.
Legacy/public email registration remains a tested, separately configured mode;
the developer-only policy adds no public migration or schema fields.
The mobile application's current email sign-in UI will not grant access to
developer preview; use the web Name sign-in until a matching mobile UI is
implemented.
