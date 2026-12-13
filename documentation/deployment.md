# Deployment

Everything runs on the user's own Windows machine (Section 5.4, option A).
Nothing is exposed beyond localhost.

## Components

| Component | Where | Port | Data |
|---|---|---|---|
| PostgreSQL 16 | Docker container `jwa-postgres` | `127.0.0.1:5432` | volume `postgres-data` |
| n8n (pinned, see compose file) | Docker container `jwa-n8n` | `127.0.0.1:5678` | volume `n8n-data` |
| Playwright worker (Phase 6) | Node.js process on the host | `127.0.0.1:3210` | `playwright-worker/` (profile, logs, screenshots — all gitignored) |

n8n runs in Docker but reaches the host-located worker (Phase 6) via
`host.docker.internal` — documented in the runbook when the worker exists.

## Daily operation

- The machine must be **on and awake** at the trigger time (19:30 IST
  default, configurable). Missed days are caught by back-fill and the
  pending-days list (Section 5.4).
- n8n and postgres are `restart: unless-stopped` and come back after reboot
  with Docker Desktop. The Playwright worker (Phase 6) needs a visible
  desktop session — it starts with the user's login, not as a service.

## Backup and recovery

What matters, in order:

1. **`N8N_ENCRYPTION_KEY`** (in `.env`) — losing it makes n8n's stored
   credentials unreadable. Keep a copy in a password manager (Section 15).
2. **Postgres data** — mappings, drafts, history, audit:

   ```bash
   docker compose exec -T postgres pg_dump -U jwa timesheet > backup-timesheet-<date>.sql
   ```

3. **n8n data volume** — workflow state and credentials (encrypted).
   The workflow JSON itself is in git and can be re-imported.

The Chrome profile (Phase 6) is *not* backed up: it holds live session
cookies and re-login is the designed recovery path (Sections 11.3, 15).

## Updating

- n8n: bump the pinned tag in `docker-compose.yml`, `docker compose pull &&
  docker compose up -d`. Test the workflow after any n8n upgrade — nodes and
  the form/wait behaviour can change.
- Schema changes arrive as new files in `database/migrations/`; apply with
  `node scripts/migrate.js` (idempotent, tracked in `schema_migrations`).

## Security posture (Section 15)

- Both containers and the worker bind to localhost only; never publish ports
  beyond `127.0.0.1`.
- n8n has its owner-account authentication; limit who can edit workflows.
- Jira token: read-only, least privilege; rotate regularly and after any
  suspected exposure, together with the worker bearer token.
- Screenshots (Phase 6) stay local with a 30-day retention sweep
  (`screenshot_retention_days` setting).
- Full-disk encryption on the host is assumed (the Chrome profile holds live
  session cookies).
- Jira comments are used only to build descriptions inside the system —
  never sent to external AI services (Section 15).

## Fallback: assisted entry

If Phase 0 check 1 (permission) fails, the Playwright worker is never built.
The n8n workflow still produces the approved, ready-to-type timesheet and
delivers it by email; the user types it into Workstatus manually (Section 4
go/no-go). Everything except the worker is reused.
