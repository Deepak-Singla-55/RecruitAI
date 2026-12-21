CREATE TABLE recruitment_events (
 id uuid PRIMARY KEY, event text NOT NULL, application_id int NOT NULL REFERENCES applications ON DELETE CASCADE,
 created_at timestamptz NOT NULL DEFAULT now(), due timestamptz DEFAULT now(),
 attempts int NOT NULL DEFAULT 0, execution_id text, last_error text, delivered_at timestamptz
);
CREATE INDEX recruitment_due ON recruitment_events(due) WHERE due IS NOT NULL;
