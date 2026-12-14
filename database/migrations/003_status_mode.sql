-- Status-based time-source mode (user-directed change request, approved plan).
-- Additive only. See documentation/design-amendments.md.

-- Which (issue_type, status) combinations count as "worked on" (Section 2
-- of the change request). project_key NULL means the rule applies to all
-- projects. NULLS NOT DISTINCT keeps the unique constraint honest.
CREATE TABLE status_rule (
  id          BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id     BIGINT NOT NULL REFERENCES app_user(id),
  issue_type  VARCHAR(100) NOT NULL,
  status_name VARCHAR(100) NOT NULL,
  project_key VARCHAR(100),
  is_active   BOOLEAN NOT NULL DEFAULT TRUE,
  UNIQUE NULLS NOT DISTINCT (user_id, issue_type, status_name, project_key)
);

-- Evidence for "why is this entry here" (point 5 of the change request) and
-- the confirmation gate for SUGGESTED durations (Section 9.3 already blocks
-- approval of unconfirmed estimates; this is the schema support).
ALTER TABLE timesheet_entry
  ADD COLUMN evidence JSONB,
  ADD COLUMN user_confirmed BOOLEAN NOT NULL DEFAULT FALSE;
