-- User-directed change (Phase 2): the approval preview must visibly mark
-- user-edited entries. Original entry_source is kept; the edit itself is
-- recorded in audit_log with before/after values.
ALTER TABLE timesheet_entry
  ADD COLUMN is_edited BOOLEAN NOT NULL DEFAULT FALSE;
