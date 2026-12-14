# Agent notes — Jira to Workstatus Timesheet Automation

Source of truth: `Jira_to_Workstatus_Timesheet_Automation_v2.1.docx`
(design document; the user has the original). If behaviour is ambiguous,
ask the user — do not guess.

## Verify commands

- `docker compose ps` — postgres + n8n up, postgres healthy
- `node scripts/migrate.js` — apply/verify schema migrations (idempotent)
- `node scripts/seed.js` — seed defaults (idempotent)
- `node scripts/import-calendar.js` — CSV → working_calendar upsert
- `node scripts/test-jira.js [date]` — Jira connectivity (needs real `.env` values)
- Unit tests: `node --test tests/*.test.js` (Windows: `node --test tests/` misresolves the directory — use the glob)

## Conventions

- No npm dependencies in `scripts/` — Node 22 stdlib only; psql runs via
  `docker compose exec -T postgres psql` (see `scripts/lib/pg.js`).
- Line endings LF everywhere; `.gitattributes` enforces it — shell scripts
  execute inside Linux containers and CRLF breaks them.
- Secrets only in `.env` (gitignored). Never in workflow JSON, code or git.
- Timeline/rounding/validation logic (Phase 3) lives in shared JS modules
  unit-tested with `node --test`, and the same source is inlined into n8n
  Code nodes — single source of truth.
- `playwright-worker/` is intentionally unimplemented until the user
  confirms Phase 0 (written permission + Workstatus screenshots).
- Timezone everywhere: Asia/Kolkata. Defaults: lunch 14:30/60 min, rounding
  15 min, trigger 19:30 IST, 480 min/day, MON–FRI working days.
