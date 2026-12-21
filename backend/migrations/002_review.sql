ALTER TABLE jobs ADD COLUMN experience text NOT NULL DEFAULT '',
 ADD COLUMN qualifications text NOT NULL DEFAULT '',
 ADD COLUMN questions text[] NOT NULL DEFAULT '{}';
ALTER TABLE applications ADD COLUMN verified_at timestamptz,
 ADD COLUMN recording_consent timestamptz,
 ADD COLUMN verification_hash text UNIQUE,
 ADD COLUMN verification_sid text,
 ADD COLUMN resume_until date,
 ADD COLUMN application_until date;
ALTER TABLE calls ADD COLUMN requirements jsonb,
 ADD COLUMN evaluation jsonb, ADD COLUMN synced_at timestamptz;
CREATE TABLE linkedin_tasks(
 job_id int REFERENCES jobs, version int, task text UNIQUE,
 state text NOT NULL, posting text, PRIMARY KEY(job_id,version)
);
CREATE VIEW recruitment_stats AS
SELECT j.id,j.title,j.status,count(a.id) AS applications,
 count(*) FILTER(WHERE a.stage=1) AS shortlisted,count(i.id) AS interviews,
 count(*) FILTER(WHERE a.stage=4) AS hired,count(*) FILTER(WHERE a.stage=5) AS declined,
 count(s.application_id) AS scored,
 count(*) FILTER(WHERE r.application_id IS NOT NULL AND s.application_id IS NULL AND a.reviewed_by IS NULL) AS pending_screenings,
 count(a.reviewed_by) AS reviewed,
 count(*) FILTER(WHERE i.starts_at>now()) AS scheduled,
 coalesce(sum(c.completed),0) AS completed_calls,coalesce(sum(c.pending),0) AS pending_calls,
 coalesce(sum(c.failed),0) AS failed_calls,coalesce(sum(c.evaluated),0) AS evaluated_calls
 FROM jobs j LEFT JOIN applications a ON j.id=a.job_id
 LEFT JOIN interviews i ON i.application_id=a.id AND i.cancelled_at IS NULL
 LEFT JOIN resumes r ON r.application_id=a.id
 LEFT JOIN candidate_scores s ON s.application_id=a.id AND s.job_version=j.version
 LEFT JOIN (SELECT application_id,count(*) FILTER(WHERE status='done') completed,
 count(*) FILTER(WHERE status NOT IN ('done','failed')) pending,
 count(*) FILTER(WHERE status='failed') failed, count(evaluation) evaluated FROM calls GROUP BY application_id) c ON c.application_id=a.id
 GROUP BY j.id;