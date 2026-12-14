-- Seed for the status-based time-source mode. Idempotent.

DO $$
DECLARE
  v_user_id BIGINT;
BEGIN
  SELECT id INTO v_user_id FROM app_user ORDER BY id LIMIT 1;

  INSERT INTO app_setting (user_id, key, value) VALUES
    (v_user_id, 'time_source_mode', 'STATUS'),
    (v_user_id, 'require_activity_today', 'off')
  ON CONFLICT (user_id, key) DO NOTHING;

  -- The four approved rules. Global (project_key NULL = all projects).
  INSERT INTO status_rule (user_id, issue_type, status_name, project_key) VALUES
    (v_user_id, 'Story',    'In Progress', NULL),
    (v_user_id, 'Sub-task', 'In Progress', NULL),
    (v_user_id, 'Task',     'Define',      NULL),
    (v_user_id, 'Bug',      'Assigned',    NULL)
  ON CONFLICT (user_id, issue_type, status_name, project_key) DO NOTHING;
END $$;
