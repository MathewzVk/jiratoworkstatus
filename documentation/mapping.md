# Mapping guide

How Jira projects become Workstatus projects and tasks (Section 7). Mapping
is user-provided configuration stored in PostgreSQL — never hard-coded in
the workflow.

## Project mapping (Section 7.1)

Not sure which project keys you work across? Two discovery scripts:

```bash
node scripts/list-touched-projects.js   # keys across issues you touched (30 days)
node scripts/list-projects.js           # keys you logged worklog time on (30 days)
```

One row per Jira project in `jira_workstatus_mapping`. Example using the
illustrative values from the design document — replace with your real
projects and the exact Workstatus project/task names **as they appear in the
Workstatus UI** (the browser worker selects them by visible name):

```sql
INSERT INTO jira_workstatus_mapping
  (user_id, jira_project_key, jira_project_name, workstatus_project_name, workstatus_task_name)
VALUES
  (1, 'MED',  'Mediation',   'Mediation Development', 'Development'),
  (1, 'OCS',  'OCS',         'OCS Support',           'Investigation'),
  (1, 'BILL', 'Billing',     'Billing System',        'Bug Fixing');
```

(Assumes the single `app_user` row has `id = 1` — check with
`SELECT * FROM app_user;`.) Apply with:

```bash
docker compose exec -T postgres psql -U jwa -d timesheet
```

Rules that depend on this table:

- Any worklog whose Jira project has **no active mapping** moves the whole
  draft to `NEEDS_INPUT`; the preview names the unmapped project key and the
  day cannot be approved until the mapping exists (Section 7.3).
- `is_active = FALSE` retires a mapping without deleting history.
- `mapping_override` (different Workstatus tasks by issue type, label or
  component) exists in the schema but is **out of scope for the first
  release** (Section 7.3).

## Standup mapping (Section 7.2)

The seed inserts one row with placeholder targets. Replace them:

```sql
UPDATE standup_configuration
SET workstatus_project_name = '<your Workstatus project>',
    workstatus_task_name    = '<your Workstatus task>'
WHERE user_id = 1;
```

The standup is generated at 10:00–11:00 on applicable working days only —
never on holidays or leave. If a standup did not happen, remove it in the
preview; the removal is audited and the day then needs an override to pass
validation (Section 7.2).

## Working calendar (open item #11 — CSV import)

```bash
cp config/calendar.example.csv config/calendar.csv   # edit real dates
node scripts/import-calendar.js
```

CSV columns: `calendar_date,day_type,expected_minutes,note`.

- `HOLIDAY` / `LEAVE` — the day produces no timesheet at all: the run ends
  as `SKIPPED` and no standup is generated (AC8).
- `HALF_DAY` — set `expected_minutes` (e.g. `240`); validation compares the
  total against that expectation instead of 480. A half-day total matching
  the expectation needs no override; a mismatch does (Section 9.4, AC11).
- `WORKING` — explicit working day (e.g. a weekend make-up day).
- Dates with no row: weekday (per `working_days` setting) = working day with
  the default expectation; weekend = non-working.

Import is an upsert on `(user_id, calendar_date)` — fix the CSV and re-run.

## Where mapping is used in the flow

```
Jira worklogs → group by issue → project key → jira_workstatus_mapping
             → Workstatus project + task in the preview
             → browser worker selects exactly these names in the UI (Phase 6)
```

If a Workstatus project or task is renamed, update the mapping rows — the
worker otherwise stops with "project or task not found in dropdown" by design
(Section 14).
