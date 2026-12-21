CREATE TABLE intake_settings(
 singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
 enabled boolean NOT NULL DEFAULT false,
 evaluate boolean NOT NULL DEFAULT false,
 mailbox text NOT NULL DEFAULT ''
);
INSERT INTO intake_settings DEFAULT VALUES;
CREATE TABLE resume_imports(
 id serial PRIMARY KEY,
 message_id text NOT NULL,
 digest text NOT NULL,
 state text NOT NULL CHECK(state IN ('review','imported','duplicate','failed','queued','evaluated','evaluation error','dismissed','erased')),
 application_id int UNIQUE REFERENCES applications ON DELETE SET NULL,
 created_at timestamptz NOT NULL DEFAULT now(),
 attempts int NOT NULL DEFAULT 0,
 due timestamptz,
 UNIQUE(message_id,digest)
);
CREATE INDEX intake_due ON resume_imports(due) WHERE due IS NOT NULL;
CREATE TABLE intake_review(
 import_id int PRIMARY KEY REFERENCES resume_imports ON DELETE CASCADE,
 subject text NOT NULL, sender text NOT NULL,
 contact jsonb NOT NULL, kind text NOT NULL, contents bytea NOT NULL, extracted text NOT NULL
);
