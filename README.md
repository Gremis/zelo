# Zelo

Condominium occurrence management with Next.js, React, TypeScript and Supabase.

## First local run

Install Git, Node.js 24 using `.nvmrc`, npm and Docker Desktop. Configure Docker Desktop to publish ports to **Localhost by default**. Keep project ports 54320–54324 available.

From the cloned repository:

```bash
nvm install
nvm use
npm ci
cp .env.example .env.local
npm run db:start
npm run db:status
```

Fill `.env.local` using the environment reference below. Replace the Supabase key placeholders with values from the local `db:status`, not a shared project. Never commit environment files or share status output.

```bash
npm run dev
```

Open http://localhost:3000 and set `PUBLIC_APP_ORIGIN` to that address for development. Local confirmation emails are available at http://127.0.0.1:54324. Verify published Docker ports use `127.0.0.1` or `[::1]`. New accounts start without demonstration condominiums or occurrences.

## Local environment reference

Copy `.env.example` once; do not overwrite an existing `.env.local` when updating the project. Restart `npm run dev` after changing variables.

| Variable                          | Local value or source                                                                                                                                                                                            |
| --------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `NEXT_PUBLIC_SUPABASE_URL`        | Required: `http://127.0.0.1:54321` for the default local stack.                                                                                                                                                  |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY`   | Required: local `anon` key from `npm run db:status`; browser-safe public key.                                                                                                                                    |
| `SUPABASE_SERVICE_ROLE_KEY`       | Required for server-side confirmation and uploads: local `service_role` key from `db:status`. Keep server-only.                                                                                                  |
| `PUBLIC_APP_ORIGIN`               | Required: the exact app origin, without a path. Use `http://localhost:3000` with `npm run dev`, or `http://127.0.0.1:3100` for the production browser-test server.                                               |
| `NEXT_PUBLIC_APP_ENV`             | Keep `local` for local development.                                                                                                                                                                              |
| `IA_PROVIDER`                     | Optional: `gemini` (default) or `groq`. Set only the selected provider's key below.                                                                                                                              |
| `GEMINI_API_KEY` / `GROQ_API_KEY` | Optional for AI: create a development key in [Google AI Studio](https://aistudio.google.com/apikey) or [Groq Console](https://console.groq.com), matching `IA_PROVIDER`. Leave blank for the risk-rule fallback. |
| `CRON_SECRET`                     | Optional for ordinary browsing and registration; required to call `/api/internal/attachments/cleanup` with `Authorization: Bearer <secret>`. Generate a separate random local value.                             |

AI keys and `CRON_SECRET` must never have a `NEXT_PUBLIC_` prefix. The public resident form uses AI when configured; manager registration currently uses risk rules. Advanced AI overrides are `IA_MODEL`, `IA_BASE_URL` and `IA_TIMEOUT_MS` (default `8000`). Leave model and base URL unset to use the selected provider's defaults; do not set them to empty strings.

To generate a local `CRON_SECRET`, run the following command and copy its output into `.env.local` only:

```bash
node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
```

Keep `NEXT_PUBLIC_REGISTRATION_DEMO=disabled`, `NEXT_PUBLIC_REGISTRATION_DEMO_SCENARIO=standard` and `NEXT_PUBLIC_FIRST_STEPS_MOCK=disabled` for real local flows. These optional UI test switches are separate from the removed occurrence demonstrations. `ACCOUNT_DEMO_ENABLED` is no longer needed.

The default local email viewer needs no SMTP credentials. Custom SMTP is optional and uses a separate ignored `.env.smtp.local`, following `supabase/smtp.env.example`. Disabled Apple and Twilio integrations need no keys. Vercel tokens, remote database passwords and GitHub deployment secrets are not required locally or by `db:validate`.

## Daily development

Create task branches from an updated `develop`. After pulling database changes, inspect local migration history before applying reviewed pending migrations:

```bash
npx --no-install supabase migration up --local
npm run db:types
```

Stop if the local history differs from the repository; do not automatically repair it or reset data to bypass errors. Keep applied migrations unchanged and add new files for schema changes.

| Command                       | Purpose                                                                                                       |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------- |
| `npm run db:start`            | Start the project-local stack.                                                                                |
| `npm run db:stop`             | Stop it while preserving local data.                                                                          |
| `npm run db:types`            | Generate types from the running local database.                                                               |
| `npm test`                    | Run unit tests.                                                                                               |
| `npm run db:validate`         | Check migration history, upgrade, data preservation, fresh installation and SQL tests in disposable Supabase. |
| `npm run db:validate:cleanup` | Retry cleanup after an interrupted disposable validation.                                                     |
| `npm run test:e2e`            | Build production code and run browser tests on port 3100.                                                     |

`db:validate` uses separate temporary files, project IDs, ports and Docker resources. It does not reset your development database or use remote credentials. Its default comparison is `origin/develop`; fetch the destination branch first, or use `npm run db:validate -- --base=<commit-or-ref>`. Tests for new schema changes should add relevant synthetic data and preservation assertions under `tests/db/migrations` and SQL coverage under `supabase/tests/database`.

## Before opening a pull request

```bash
git fetch origin develop
npx playwright install chromium
npm run format
npm run verify
```

`verify` runs formatting checks, lint, typecheck, unit tests, disposable database validation, the production dependency audit, and browser tests. Docker must be running, port 3100 must be free, and the build needs access to Google Fonts. SQL validation may download Supabase images on its first run.

Open a PR to `develop` and wait for `Quality`. PRs do not deploy. Manual CI runs validate only by default; select the `deploy` input to deploy after validation on `develop` or `main`. Successful pushes to the configured permanent branches trigger the deployment pipeline. Never apply remote SQL manually to bypass migration failures. Remote history/schema checks and deployment dry-runs remain separate from disposable validation. See `AGENTS.md` for repository and release conventions.
