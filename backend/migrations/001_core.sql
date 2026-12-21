CREATE TABLE users (
 id serial PRIMARY KEY, email text UNIQUE NOT NULL, password_hash text NOT NULL
);
CREATE TABLE sessions (
 token_hash text PRIMARY KEY, user_id int REFERENCES users NOT NULL,
 expires timestamptz NOT NULL
);
CREATE TABLE jobs (
 id serial PRIMARY KEY, title text NOT NULL, department text NOT NULL,
 location text NOT NULL, employment text NOT NULL, description text NOT NULL,
 skills text[] NOT NULL, status text NOT NULL DEFAULT 'draft'
 CHECK (status IN ('draft','approved','published','archived')),
 version int NOT NULL DEFAULT 1, created_at timestamptz DEFAULT now()
);
CREATE TABLE candidates (
 id serial PRIMARY KEY, email text UNIQUE NOT NULL CHECK(email=lower(email)),
 created_at timestamptz DEFAULT now()
);
-- Keep contact information per submission. A new applicant cannot overwrite prior details.
CREATE TABLE applications (
 id serial PRIMARY KEY, candidate_id int NOT NULL REFERENCES candidates,
 job_id int NOT NULL REFERENCES jobs, name text NOT NULL, phone text NOT NULL,
 consent_at timestamptz, source text NOT NULL, stage int NOT NULL DEFAULT 0 CHECK(stage BETWEEN 0 AND 5),
 notes text DEFAULT '', reviewed_by int REFERENCES users, created_at timestamptz DEFAULT now(),
 UNIQUE(candidate_id,job_id)
);
CREATE TABLE resumes (
 application_id int PRIMARY KEY REFERENCES applications, kind text NOT NULL,
 contents bytea NOT NULL, extracted text NOT NULL, digest text NOT NULL
);
CREATE INDEX resume_digest ON resumes(digest);
CREATE TABLE candidate_scores (
 application_id int REFERENCES applications, job_version int, result jsonb NOT NULL,
 model text NOT NULL, created_at timestamptz DEFAULT now(), PRIMARY KEY(application_id,job_version)
);
CREATE TABLE calls (
 id serial PRIMARY KEY, application_id int REFERENCES applications NOT NULL,
 conversation text UNIQUE, sid text, status text NOT NULL, transcript text, summary text,
 created_at timestamptz DEFAULT now()
);
CREATE UNIQUE INDEX active_call ON calls(application_id) WHERE status NOT IN ('done','failed');
CREATE TABLE interviews (
 id serial PRIMARY KEY, application_id int NOT NULL REFERENCES applications,
 starts_at timestamptz NOT NULL, mode text NOT NULL, link text NOT NULL,
 cancelled_at timestamptz
);
CREATE UNIQUE INDEX active_interview ON interviews(application_id) WHERE cancelled_at IS NULL;
CREATE TABLE activity_logs (
 id serial PRIMARY KEY, user_id int REFERENCES users, action text NOT NULL,
 entity_id int NOT NULL, created_at timestamptz DEFAULT now()
);
CREATE INDEX application_job ON applications(job_id);