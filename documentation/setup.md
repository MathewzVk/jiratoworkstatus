# Setup

Initial setup for the Jira-to-Workstatus timesheet automation on the user's
own Windows machine (Section 5.4, option A). Prerequisites: Docker Desktop,
Node.js 18+, git.

## 1. Configure environment

```bash
cp .env.example .env
```

Edit `.env` and fill in:

| Key | What |
|---|---|
| `POSTGRES_PASSWORD` | Any strong random password (local-only database) |
| `N8N_ENCRYPTION_KEY` | `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"` — back this up securely; losing it makes stored n8n credentials unreadable (Section 15) |
| `JIRA_BASE_URL` | e.g. `https://yourcompany.atlassian.net` (no trailing slash) |
| `JIRA_EMAIL` / `JIRA_API_TOKEN` | Jira Cloud API token from <https://id.atlassian.com/manage-profile/security/api-tokens> — least privilege, read-only use (Section 15) |
| `APPROVAL_EMAIL_TO`, `SMTP_*` | Mailbox that receives the daily approval form link |
| `WORKER_BEARER_TOKEN` | Random hex, needed only from Phase 6 |

`.env` is gitignored. Never commit it.

## 2. Start the stack

```bash
docker compose up -d
```

This starts PostgreSQL 16 and n8n (pinned version, see `docker-compose.yml`),
both bound to localhost. On first start, `database/init/01-create-app-db.sh`
creates the application database (`timesheet`) next to n8n's own database.
The init script runs only on a fresh `postgres-data` volume — if you ever
need it to re-run, `docker compose down -v` destroys all data first.

## 3. Apply schema and seed configuration

```bash
node scripts/migrate.js    # applies database/migrations/*.sql in order
node scripts/seed.js       # app_user, default settings, standup placeholder
```

Both are idempotent. Seed defaults (Section 12.1, confirmed in Phase 1):
`daily_minutes=480`, `lunch_start=14:30`, `lunch_minutes=60`,
`rounding_minutes=15`, `trigger_time=19:30`, `lookback_days=7`,
`working_days=MON,TUE,WED,THU,FRI`, approval reminders at 30/120 minutes,
draft expiry after 7 days, screenshot retention 30 days.

## 4. Import the working calendar

```bash
cp config/calendar.example.csv config/calendar.csv   # then edit real dates
node scripts/import-calendar.js
```

Re-running upserts, so corrections are safe. Rows not in the CSV are left
untouched. See `documentation/mapping.md` for how holidays/leave interact
with the workflow (Section 8, step 1).

## 5. Add project mappings and fix the standup mapping

See `documentation/mapping.md`. Until every Jira project you log time on has
a row in `jira_workstatus_mapping` and the two `REPLACE_ME_*` standup values
are replaced, drafts will land in `NEEDS_INPUT` by design (Section 7.3).

## 6. Verify the Jira connection

```bash
node scripts/test-jira.js            # uses JIRA_TEST_DATE from .env, or:
node scripts/test-jira.js 2026-12-11
```

Expected output: three PASS lines — `/myself` (identity), the enhanced
`/rest/api/3/search/jql` endpoint with the Section 6.2 JQL, and
`/rest/api/3/worklog/updated`. Copy the printed `accountId` into the
`app_user` row:

```bash
docker compose exec postgres psql -U jwa -d timesheet \
  -c "UPDATE app_user SET jira_account_id='<accountId>' WHERE id=1"
```

## 7. Set up n8n

1. Open <http://localhost:5678> and create the owner account (first launch).
2. Create credentials (never stored in workflow JSON, Section 15):
   - **Postgres**: host `postgres`, port `5432`, database `timesheet`,
     user/password from `.env` — name it `Timesheet Postgres`.
   - **Jira**: an n8n header-auth credential holding the base64 of
     `email:api_token`. Per project rule, the Jira token lives only in n8n's
     encrypted credential store — never in `.env` references inside the
     workflow, never in workflow JSON. (`.env` holds it only for the
     host-side verification scripts, which do not run inside n8n.)
   - **SMTP**: for the approval emails.
3. Import `n8n/workflows/daily-timesheet.json` (produced in Phases 2–4).

## 8. Verify the whole phase

- `docker compose ps` — both containers `Up`, postgres `healthy`.
- `node scripts/migrate.js` — "schema already up to date".
- `node scripts/test-jira.js` — three PASS lines.
- `docker compose exec postgres psql -U jwa -d timesheet -c '\dt'` — 11 app
  tables plus `schema_migrations`.
