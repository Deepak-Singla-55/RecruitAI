ALTER TABLE intake_settings ADD COLUMN enabled_since timestamptz;
UPDATE intake_settings SET enabled_since=coalesce(
  (SELECT max(created_at) FROM activity_logs WHERE action LIKE 'Email collection enabled,%'),now()
) WHERE enabled;
ALTER TABLE resume_imports ADD COLUMN execution_id text, ADD COLUMN received_at timestamptz;
ALTER TABLE intake_review ADD COLUMN multiple boolean;
