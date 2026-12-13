-- Core seed data. Idempotent: safe to run repeatedly.
-- Single-user scope (Section 1.3): exactly one app_user row is created and
-- every per-user configuration row belongs to it.

DO $$
DECLARE
  v_user_id BIGINT;
BEGIN
  SELECT id INTO v_user_id FROM app_user ORDER BY id LIMIT 1;
  IF v_user_id IS NULL THEN
    INSERT INTO app_user (display_name, jira_account_id, timezone)
    VALUES ('Primary User', NULL, 'Asia/Kolkata')
    RETURNING id INTO v_user_id;
  END IF;

  -- Settings keys from Section 12.1. Defaults confirmed in Phase 1
  -- (open item #10): lunch 14:30 for 60 minutes, rounding 15 minutes,
  -- trigger 19:30 IST, 8 hours per day.
  INSERT INTO app_setting (user_id, key, value) VALUES
    (v_user_id, 'daily_minutes',   '480'),
    (v_user_id, 'lunch_start',     '14:30'),
    (v_user_id, 'lunch_minutes',   '60'),
    (v_user_id, 'rounding_minutes', '15'),
    (v_user_id, 'trigger_time',    '19:30'),
    (v_user_id, 'lookback_days',   '7'),
    (v_user_id, 'working_days',    'MON,TUE,WED,THU,FRI'),
    (v_user_id, 'approval_expiry_days',    '7'),
    (v_user_id, 'approval_reminder_minutes', '30,120'),
    (v_user_id, 'screenshot_retention_days', '30')
  ON CONFLICT (user_id, key) DO NOTHING;

  -- Standup mapping (Section 7.2). Times are fixed at 10:00-11:00 (1 hour).
  -- The Workstatus project and task are USER-PROVIDED (open item #4) —
  -- the placeholders below must be replaced before the first real run;
  -- they are deliberately obvious in any preview.
  IF NOT EXISTS (SELECT 1 FROM standup_configuration WHERE user_id = v_user_id) THEN
    INSERT INTO standup_configuration
      (user_id, activity_name, start_time, end_time, workstatus_project_name, workstatus_task_name)
    VALUES
      (v_user_id, 'Daily Standup', '10:00', '11:00',
       'REPLACE_ME_STANDUP_PROJECT', 'REPLACE_ME_STANDUP_TASK');
  END IF;
END $$;
