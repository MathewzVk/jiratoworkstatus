-- ============================================================================
-- Jira to Workstatus Timesheet Automation — canonical schema
-- Matches Section 12 of the design document (v2.1) exactly.
--
-- Documented additions beyond the printed DDL (all additive, no columns or
-- tables removed or altered):
--   [A1] CHECK constraints on status columns, enforcing the Section 13
--        status model ("constraints enforce the rules the workflow relies on").
--   [A2] Supporting indexes for the queries the workflow runs daily.
--   [A3] schema_migrations bookkeeping table used by scripts/migrate.js
--        (not part of the application schema).
-- ============================================================================

-- 12.1 Users and Settings ----------------------------------------------------

CREATE TABLE app_user (
  id               BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  display_name     VARCHAR(255) NOT NULL,
  jira_account_id  VARCHAR(100),
  timezone         VARCHAR(50) NOT NULL DEFAULT 'Asia/Kolkata'
);

CREATE TABLE app_setting (
  user_id  BIGINT NOT NULL REFERENCES app_user(id),
  key      VARCHAR(100) NOT NULL,
  value    VARCHAR(500) NOT NULL,
  PRIMARY KEY (user_id, key)
);
-- keys: daily_minutes=480, lunch_start=14:30, lunch_minutes=60,
--       rounding_minutes=15, trigger_time=19:30, lookback_days=7,
--       working_days=MON,TUE,WED,THU,FRI

-- 12.2 Mapping, Standup and Calendar -----------------------------------------

CREATE TABLE jira_workstatus_mapping (
  id                       BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id                  BIGINT NOT NULL REFERENCES app_user(id),
  jira_project_key         VARCHAR(100) NOT NULL,
  jira_project_name        VARCHAR(255),
  workstatus_project_name  VARCHAR(255) NOT NULL,
  workstatus_task_name     VARCHAR(255) NOT NULL,
  is_active                BOOLEAN NOT NULL DEFAULT TRUE,
  UNIQUE (user_id, jira_project_key)
);

-- Optional: enable after the first release
CREATE TABLE mapping_override (
  id                    BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  mapping_id            BIGINT NOT NULL REFERENCES jira_workstatus_mapping(id),
  match_type            VARCHAR(20) NOT NULL
                        CHECK (match_type IN ('ISSUE_TYPE','LABEL','COMPONENT')),
  match_value           VARCHAR(255) NOT NULL,
  workstatus_task_name  VARCHAR(255) NOT NULL,
  priority              INT NOT NULL DEFAULT 100
);

CREATE TABLE standup_configuration (
  id                       BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id                  BIGINT NOT NULL REFERENCES app_user(id),
  activity_name            VARCHAR(100) NOT NULL,
  start_time               TIME NOT NULL,
  end_time                 TIME NOT NULL,
  workstatus_project_name  VARCHAR(255) NOT NULL,
  workstatus_task_name     VARCHAR(255) NOT NULL,
  is_active                BOOLEAN NOT NULL DEFAULT TRUE
);

CREATE TABLE working_calendar (
  user_id           BIGINT NOT NULL REFERENCES app_user(id),
  calendar_date     DATE NOT NULL,
  day_type          VARCHAR(20) NOT NULL
                    CHECK (day_type IN ('HOLIDAY','LEAVE','HALF_DAY','WORKING')),
  expected_minutes  INT,
  note              TEXT,
  PRIMARY KEY (user_id, calendar_date)
);

-- 12.3 Timesheets and Entries -------------------------------------------------

CREATE TABLE daily_timesheet (
  id                BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id           BIGINT NOT NULL REFERENCES app_user(id),
  work_date         DATE NOT NULL,
  expected_minutes  INT NOT NULL,
  total_minutes     INT,
  status            VARCHAR(30) NOT NULL,   -- see Section 13
  override_reason   VARCHAR(255),
  approved_at       TIMESTAMPTZ,
  entered_at        TIMESTAMPTZ,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (user_id, work_date),
  -- [A1] enforce the Section 13 status model
  CONSTRAINT daily_timesheet_status_check CHECK (status IN
    ('DRAFT','NEEDS_INPUT','READY_FOR_APPROVAL','APPROVED','ENTERING',
     'ENTERED','PARTIALLY_ENTERED','FAILED','SKIPPED','EXPIRED'))
);

CREATE TABLE timesheet_entry (
  id                       BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  timesheet_id             BIGINT NOT NULL REFERENCES daily_timesheet(id)
                           ON DELETE CASCADE,
  jira_issue_key           VARCHAR(100),
  jira_worklog_ids         VARCHAR(50)[],
  workstatus_project_name  VARCHAR(255) NOT NULL,
  workstatus_task_name     VARCHAR(255) NOT NULL,
  start_time               TIMESTAMPTZ,
  end_time                 TIMESTAMPTZ,
  duration_minutes         INT NOT NULL CHECK (duration_minutes > 0),
  activity_description     TEXT,
  entry_source             VARCHAR(20) NOT NULL
                           CHECK (entry_source IN
                           ('WORKLOG','SUGGESTED','STANDUP','MANUAL')),
  status                   VARCHAR(30) NOT NULL DEFAULT 'PENDING',
  idempotency_key          VARCHAR(200) NOT NULL UNIQUE,
  -- [A4] user-directed addition (Phase 2): the approval preview must
  -- visibly mark user-edited entries. entry_source is preserved; the edit
  -- before/after is recorded in audit_log.
  is_edited                BOOLEAN NOT NULL DEFAULT FALSE,
  -- [A1] enforce the Section 13 entry status model
  CONSTRAINT timesheet_entry_status_check CHECK (status IN
    ('PENDING','ENTERED','VERIFIED','FAILED','SKIPPED_DUPLICATE'))
);
-- The idempotency_key is a hash of user ID, work date, project, task,
-- start time, duration and issue key (Section 12.3).

-- 12.4 History and Audit -------------------------------------------------------

CREATE TABLE jira_worklog_processed (
  jira_worklog_id    VARCHAR(50) PRIMARY KEY,
  user_id            BIGINT NOT NULL REFERENCES app_user(id),
  jira_issue_key     VARCHAR(100) NOT NULL,
  work_date          DATE NOT NULL,
  time_spent_seconds INT NOT NULL,
  jira_updated_at    TIMESTAMPTZ NOT NULL,
  timesheet_id       BIGINT REFERENCES daily_timesheet(id),
  first_seen_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE browser_execution_history (
  id                  BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  timesheet_entry_id  BIGINT NOT NULL REFERENCES timesheet_entry(id),
  attempt_no          INT NOT NULL DEFAULT 1,
  execution_status    VARCHAR(30) NOT NULL,
  error_message       TEXT,
  screenshot_path     VARCHAR(500),
  started_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  finished_at         TIMESTAMPTZ
);

CREATE TABLE audit_log (
  id           BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id      BIGINT REFERENCES app_user(id),
  event_type   VARCHAR(50) NOT NULL,   -- GENERATED, EDITED, APPROVED, OVERRIDE,
                                       -- ENTERED, FAILED, ...
  entity_type  VARCHAR(50),
  entity_id    BIGINT,
  details      JSONB,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- [A2] Supporting indexes ------------------------------------------------------

CREATE INDEX idx_timesheet_entry_timesheet   ON timesheet_entry (timesheet_id);
CREATE INDEX idx_worklog_processed_user_date ON jira_worklog_processed (user_id, work_date);
CREATE INDEX idx_browser_exec_entry          ON browser_execution_history (timesheet_entry_id);
CREATE INDEX idx_audit_log_user_time         ON audit_log (user_id, created_at);
CREATE INDEX idx_audit_log_entity            ON audit_log (entity_type, entity_id);
CREATE INDEX idx_daily_timesheet_status      ON daily_timesheet (status);

-- [A3] Migration bookkeeping (used by scripts/migrate.js) ----------------------

CREATE TABLE schema_migrations (
  filename    VARCHAR(255) PRIMARY KEY,
  applied_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
