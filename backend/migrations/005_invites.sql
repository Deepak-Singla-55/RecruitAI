CREATE TABLE interview_invites (
 id uuid PRIMARY KEY,
 application_id int NOT NULL REFERENCES applications ON DELETE CASCADE,
 approved_by int NOT NULL REFERENCES users,
 job_version int NOT NULL,
 token_hash text UNIQUE NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(),
 expires timestamptz NOT NULL DEFAULT now()+interval '72 hours',
 delivery text NOT NULL DEFAULT 'sending' CHECK(delivery IN ('sending','sent','failed','unconfirmed')),
 execution_id text,
 revoked_at timestamptz,
 used_at timestamptz,
 call_id int UNIQUE REFERENCES calls ON DELETE SET NULL
);
CREATE UNIQUE INDEX current_invite ON interview_invites(application_id) WHERE revoked_at IS NULL;
