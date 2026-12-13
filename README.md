# Jira to Workstatus — Daily Timesheet Automation

Generates the daily Workstatus timesheet from Jira worklogs, presents it for
explicit user approval, and — only after approval and only after the Phase 0
go decision — enters it into Workstatus through Playwright-driven Chrome.

Design document: *Jira to Workstatus Timesheet Automation, Functional &
Technical Design v2.1* (the source of truth for everything in this repo).

## Layout (Section 18.1)

```
n8n/workflows/daily-timesheet.json   workflow export (Phases 2–4)
playwright-worker/                   browser automation (Phase 6 — blocked on Phase 0)
database/schema.sql                  PostgreSQL schema (Section 12)
database/migrations/                 incremental migrations, applied by scripts/migrate.js
database/seeds/                      idempotent seed data
database/init/                       first-boot database creation
scripts/                             operational tooling (Node stdlib only)
config/calendar.example.csv          working-calendar import format
documentation/                       setup.md · mapping.md · deployment.md · runbook.md
```

## Quick start

```bash
cp .env.example .env       # fill in real values — never commit .env
docker compose up -d
node scripts/migrate.js
node scripts/seed.js
node scripts/test-jira.js  # needs real Jira credentials in .env
```

Then see `documentation/setup.md`.

## Non-negotiable rules

1. Hours come from Jira worklogs — never invented, estimated silently or
   adjusted without explicit user confirmation.
2. Nothing is entered into Workstatus without explicit daily approval.
3. Never bypass Workstatus login/MFA/CAPTCHA; never call private or
   undocumented endpoints; normal web UI only.
4. No screen-coordinate clicking; missing selector → stop, screenshot, report.
5. Read-before-write in Workstatus; read-back verification after each save.
6. Worker endpoint: bearer token, localhost only.
7. Lunch never becomes an entry; holidays and leave produce no timesheet.
