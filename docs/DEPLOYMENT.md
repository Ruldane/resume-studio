# Deployment and operations

Self-hosting guide for Resume Studio. Everything here describes commands and files that exist in the repository; where
something was not exercised end to end it is said so (see [KNOWN_ISSUES.md](KNOWN_ISSUES.md)). Nothing in this
repository publishes, deploys remotely or contacts an employer.

## 1. What runs

| Service | Image / command | Port | Notes |
|---|---|---|---|
| `postgres` | `postgres:17.6-alpine` | 127.0.0.1:5433 | data in volume `pgdata` |
| `migrate` | `infra/Dockerfile` (`pnpm db:migrate`, then `pnpm seed:demo` when `DEMO_MODE=true`) | none | one-shot; applies pending migrations only, never resets data; `web` and `worker` wait for it |
| `web` | same image, `next start` | 127.0.0.1:3000 | UI, HTTP API, MCP endpoint `/api/mcp`; health `/api/v1/health` |
| `worker` | same image, `pnpm worker` | none | durable runs, polling PostgreSQL; drains on SIGTERM |
| `ollama` | `ollama/ollama` (profile `ollama`) | 127.0.0.1:11434 | optional, off by default |

Volumes: `pgdata` (database), `objects` (uploaded sources, artifacts and packets, mounted by `web` and `worker`),
`ollama`. The image runs as the non-root `node` user, installs Debian Chromium for the PDF renderer, ships the built-in
skills and sets `MIGRATIONS_FOLDER`, `SKILLS_BUILTIN_ROOT`, `RENDERER_FONTS_ROOT` and `RENDERER_CHROMIUM_PATH`. No Docker
socket is mounted anywhere.

## 2. Quick start (Docker Compose, local)

```bash
cp .env.example .env
# edit .env: set ENCRYPTION_KEY (and AUTH_SECRET, POSTGRES_PASSWORD)
node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"   # run twice: ENCRYPTION_KEY, AUTH_SECRET
docker compose --profile app up --build
```

Open http://127.0.0.1:3000. With `DEMO_MODE=true` the sign-in page offers the synthetic demo workspace (no paid key
needed; editing and exporting a resume works without any AI provider). To use your own data go to `/setup` and create the
owner account; set `BOOTSTRAP_TOKEN` first if the port is reachable by anyone else.

`docker compose up -d postgres` starts only the database (for `pnpm dev`). `.env` is read by Compose; it is git-ignored
and `.dockerignore` keeps it out of the image.

Image build was verified on this repository (about 3 minutes cold, 852 MB). The stack itself was verified step by step with
`docker run` (migrate, seed, web, health, demo login, PDF export); the `docker compose` command above was not executed in
the final verification because the development host already runs a Compose project of the same name.

## 3. Local development without Docker for the app

```bash
pnpm install
docker compose up -d postgres        # database on 127.0.0.1:5433
cp .env.example .env                 # keep DATABASE_URL, set ENCRYPTION_KEY
pnpm db:migrate
pnpm seed:demo
pnpm dev                             # web on 127.0.0.1:3000 and the worker
```

Other commands: `pnpm test` (Vitest, in-memory PGlite, mocked providers), `pnpm lint` (Biome), `pnpm typecheck`,
`pnpm build`, `pnpm test:e2e` (Playwright against a running server; see `apps/web/playwright.config.ts`).
Requirements: Node >= 24.11 (`.nvmrc`), pnpm 12.18.0 (`npm install -g pnpm@12.18.0`), Docker for PostgreSQL.

## 4. Configuration

[`.env.example`](../.env.example) lists every variable the code reads, with comments. The ones that matter:

| Variable | Purpose |
|---|---|
| `DATABASE_URL`, `POSTGRES_PASSWORD` | connection string; Compose password |
| `ENCRYPTION_KEY`, `ENCRYPTION_KEY_ID`, `ENCRYPTION_KEYS_PREVIOUS` | AES-256-GCM key for stored provider and MCP credentials, key id, old keys |
| `APP_BASE_URL` | public URL; `https://` enables the `Secure` cookie flag and fills the MCP endpoint shown in Settings |
| `BOOTSTRAP_TOKEN` | required by `/setup` when set |
| `DEMO_MODE` | enables the anonymous synthetic demo workspace |
| `TRUST_PROXY` | honour `X-Forwarded-For` for rate limits (only behind your own proxy) |
| `ALLOW_LOCAL_PROVIDER_HOSTS` | administrator allowlist of local `host:port` for Ollama, LM Studio, private gateways, MCP |
| `WORKER_CONCURRENCY`, `WORKER_POLL_MS`, `WORKER_SHUTDOWN_GRACE_MS` | worker tuning |
| `RENDERER_CONCURRENCY`, `RENDERER_TIMEOUT_MS`, `RENDERER_CHROMIUM_PATH`, `RENDERER_FONTS_ROOT` | PDF renderer |
| `STORAGE_PATH` | object directory (volume mount in Docker) |

Provider API keys are **not** environment variables: add them in Settings > AI providers. They are encrypted with
`ENCRYPTION_KEY` and never shown again. Only the filesystem storage driver exists; the `S3_*` variables of earlier drafts
are not read.

### Model budget

Each workspace has daily and monthly caps (defaults 300 calls per day, 3000 per month; optional token caps) checked
before every provider call in runs, copilot, career tools, screenshot import and skill AI. Owner-only API:

```bash
curl -b cookies.txt http://127.0.0.1:3000/api/v1/budget
curl -b cookies.txt -X PUT -H 'Content-Type: application/json' -H 'Origin: http://127.0.0.1:3000' \
  -d '{"dailyModelCalls":100,"monthlyModelCalls":1000,"dailyTokens":null}' http://127.0.0.1:3000/api/v1/budget
```

`null` lifts a cap. When a cap is reached the call fails with `budget_exceeded` (HTTP 402) and the message names the
window and the reset time (00:00 UTC, or the first of the month).

## 5. Exposing it beyond localhost

Do all of the following, in this order:

1. Put a TLS-terminating reverse proxy in front (Caddy, nginx, Traefik). Keep the app bound to 127.0.0.1 or a private
   network; publish only the proxy. Example Caddyfile:
   ```
   resume.example.com {
     encode zstd gzip
     header Strict-Transport-Security "max-age=31536000"
     reverse_proxy 127.0.0.1:3000
   }
   ```
2. `.env`: `DEMO_MODE=false`, `APP_BASE_URL=https://resume.example.com`, a strong `BOOTSTRAP_TOKEN`, `TRUST_PROXY=true`
   (only if the proxy overwrites `X-Forwarded-For`), a unique `POSTGRES_PASSWORD`. Do not publish port 5433.
3. Create the owner at `/setup` immediately, then leave `BOOTSTRAP_TOKEN` set (setup stays closed once an owner exists).
4. Decide per provider whether candidate data may leave (the per-provider data-sharing switch is off until you turn it on).
5. Leave `ALLOW_LOCAL_PROVIDER_HOSTS` empty unless you run a local model server; it is an administrator-only escape from
   the private-address block.

The app sends CSP, `nosniff`, frame and referrer headers, but **not HSTS** (add it at the proxy) and its CSP still
allows inline scripts. Rate limits are per process.

## 6. Migrations and upgrades

- Migrations run only through `pnpm db:migrate` (the `migrate` service). They are forward-only SQL and are never
  destructive on start-up.
- Upgrade: back up (section 7), `git pull`, `docker compose --profile app up --build`. `migrate` runs first; the web and
  worker containers start after it succeeds.
- **Rollback policy:** there are no down migrations. To roll back, restore the pre-upgrade backup into a fresh database
  and start the previous image. Always take the backup first.

## 7. Backup, restore and the restore drill

What to back up: the database, the object volume and, **separately**, `ENCRYPTION_KEY` (and `ENCRYPTION_KEYS_PREVIOUS`).
A backup stored next to the key defeats encryption at rest; a backup without the key cannot decrypt stored provider and
MCP credentials (re-enter them in Settings).

```bash
scripts/backup.sh backups/            # writes backups/resume-studio-<UTC>/{database.dump,objects.tar,MANIFEST.txt}
scripts/restore.sh backups/resume-studio-<UTC>     # into an EMPTY database and EMPTY object volume
```

`restore.sh` refuses to run when the target database has tables or the object volume has files. Manual equivalents
(these were run in the M7 drill, with identical row and migration counts afterwards):

```bash
docker compose exec -T postgres pg_dump -U resume -d resume_studio --format=custom --no-owner > database.dump
docker compose exec -T postgres createdb -U resume restore_drill
docker compose exec -T postgres pg_restore -U resume -d restore_drill --no-owner --exit-on-error < database.dump
```

Restore drill (do it before you need it): restore into a second database, point a throw-away `web` at it with the same
`ENCRYPTION_KEY`, check `/api/v1/health`, sign in, open a document and export a PDF. Backups hold personal data: encrypt
them before they leave the machine (for example with `age`) and apply your own retention. `scripts/backup.sh` and
`scripts/restore.sh` were syntax-checked only; run them once on a disposable stack.

Non-Docker use: `BACKUP_MODE=local DATABASE_URL=... STORAGE_PATH=... scripts/backup.sh` (needs `pg_dump` on the path).

## 8. Candidate export and deletion

All three are API calls by a signed-in user (no UI yet). Candidate ids are in `GET /api/v1/candidates`.

```bash
# portable export: JSON bundle, or ZIP with the stored files
curl -b cookies.txt -OJ "http://127.0.0.1:3000/api/v1/candidates/$ID/export"
curl -b cookies.txt -OJ "http://127.0.0.1:3000/api/v1/candidates/$ID/export?format=zip"

# permanent deletion: step 1 (dry run, returns counts and a 15-minute single-use token)
curl -b cookies.txt -X POST -H 'Origin: http://127.0.0.1:3000' "http://127.0.0.1:3000/api/v1/candidates/$ID/deletion"
# step 2: irreversible; owner only; the name must match exactly
curl -b cookies.txt -X DELETE -H 'Origin: http://127.0.0.1:3000' -H 'Content-Type: application/json' \
  -d '{"confirmationToken":"<token>","confirmName":"<exact display name>"}' "http://127.0.0.1:3000/api/v1/candidates/$ID"
```

Deletion removes every candidate-owned row (sources, claims, documents, applications, chats, runs, answers, packets,
evaluations), job postings that only that candidate's applications used, skill bindings and queued tasks that referenced
it, and the stored files; it scrubs audit metadata and revokes MCP tokens that only covered that candidate. It does **not**
reach database backups (they keep the data until they expire under your retention policy), data already sent to a model
provider or MCP server (their retention applies), or files you exported. This is not a statement of legal compliance.
Demo candidates cannot be deleted.

## 9. Secret rotation

- `ENCRYPTION_KEY`: generate a new key, set `ENCRYPTION_KEY_ID=k2`, move the old key to
  `ENCRYPTION_KEYS_PREVIOUS=k1:<old key>`, restart `web` and `worker`. Old credentials keep decrypting; re-save each
  provider key and MCP connection secret to move it to the new key. There is no bulk re-encryption command yet; do not
  drop the old key until every credential was re-saved or deleted.
- MCP tokens: revoke and re-issue in Settings > Integrations (revocation is immediate).
- `POSTGRES_PASSWORD`: change it in `.env` and in the database (`ALTER USER`), then restart the services.
- `BOOTSTRAP_TOKEN`: change it any time; it only matters while no owner exists.

## 10. Health, logs and troubleshooting

- `GET /api/v1/health` returns `{"status":"ok","db":"ok"}` or 503. Compose health checks use it for `web`; `worker`
  checks that the database answers.
- Logs: `docker compose --profile app logs -f web worker`. API errors are logged as `[requestId] message` with ORM
  parameters removed; the same request id is returned to the client in `x-request-id` and in error bodies.
- Queue depth and failed work:
  ```sql
  select state, count(*) from tasks group by state;
  select state, count(*) from runs group by state;
  select last_error from tasks where state = 'failed' order by updated_at desc limit 10;
  ```
- Model spend this month: `select sum((meta->>'calls')::int) from audit_events where action = 'model.usage' and at >= date_trunc('month', now());`
- PDF export fails with "Renderer could not start Chromium": set `RENDERER_CHROMIUM_PATH` (the image sets it).
- Provider error "unsafe endpoint": the host resolves to a private address; add the exact `host:port` to
  `ALLOW_LOCAL_PROVIDER_HOSTS` only if it is your own server.

## 11. Optional local model (Ollama)

`docker compose --profile app --profile ollama up`. In `.env` set `ALLOW_LOCAL_PROVIDER_HOSTS=ollama:11434` and add an
Ollama provider with base URL `http://ollama:11434/v1`. Not live-tested in this release. Consider the data-sharing switch:
a local model keeps data on your machine, which is the point.

## 12. Continuous integration

`.github/workflows/ci.yml`: install, Biome, typecheck, Vitest and production build on every push and pull request; an
`image` job builds `infra/Dockerfile`, starts the Compose stack and checks health plus demo login; a manual `e2e` job
(workflow_dispatch input `run_e2e`) builds, seeds and runs Playwright. The workflow has not been run on GitHub yet.
Container images are pinned by tag (Node 24.11.1, Postgres 17.6); the Debian packages inside are whatever the base image's
repositories serve at build time.

## 13. Licenses

`licenses/THIRD_PARTY_NOTICES.md` is generated by `node scripts/generate-third-party-notices.mjs` after `pnpm install`
(use `--check` to detect drift). It lists production dependencies, the ResumeSkills attribution and the font licenses.
