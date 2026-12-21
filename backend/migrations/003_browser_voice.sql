ALTER TABLE calls
 ADD COLUMN channel text NOT NULL DEFAULT 'twilio' CHECK(channel IN ('twilio','browser')),
 ADD COLUMN voice_consent_at timestamptz,
 ADD COLUMN started_by int REFERENCES users,
 ADD COLUMN duration_seconds int CHECK(duration_seconds>=0),
 ADD CONSTRAINT browser_consent CHECK(channel!='browser' OR
 (voice_consent_at IS NOT NULL AND started_by IS NOT NULL AND conversation IS NOT NULL AND sid IS NULL));
DROP INDEX active_call;
CREATE UNIQUE INDEX active_call ON calls(application_id,channel)
 WHERE status NOT IN ('done','failed','issued');
CREATE OR REPLACE VIEW recruitment_stats AS
SELECT j.id,j.title,j.status,count(a.id) AS applications,
 count(*) FILTER(WHERE a.stage=1) AS shortlisted,count(i.id) AS interviews,
 count(*) FILTER(WHERE a.stage=4) AS hired,count(*) FILTER(WHERE a.stage=5) AS declined,
 count(s.application_id) AS scored,
 count(*) FILTER(WHERE r.application_id IS NOT NULL AND s.application_id IS NULL AND a.reviewed_by IS NULL) AS pending_screenings,
 count(a.reviewed_by) AS reviewed,
 count(*) FILTER(WHERE i.starts_at>now()) AS scheduled,
 coalesce(sum(c.completed),0) AS completed_calls,coalesce(sum(c.pending),0) AS pending_calls,
 coalesce(sum(c.failed),0) AS failed_calls,coalesce(sum(c.evaluated),0) AS evaluated_calls,
 coalesce(sum(c.browser_done),0) AS browser_completed,
 coalesce(sum(c.browser_pending),0) AS browser_pending,
 coalesce(sum(c.browser_failed),0) AS browser_failed,
 coalesce(sum(c.browser_evaluated),0) AS browser_evaluated
 FROM jobs j LEFT JOIN applications a ON j.id=a.job_id
 LEFT JOIN interviews i ON i.application_id=a.id AND i.cancelled_at IS NULL
 LEFT JOIN resumes r ON r.application_id=a.id
 LEFT JOIN candidate_scores s ON s.application_id=a.id AND s.job_version=j.version
 LEFT JOIN (
 SELECT application_id,
 count(*) FILTER(WHERE channel='twilio' AND status='done') completed,
 count(*) FILTER(WHERE channel='twilio' AND status NOT IN ('done','failed')) pending,
 count(*) FILTER(WHERE channel='twilio' AND status='failed') failed,
 count(evaluation) FILTER(WHERE channel='twilio') evaluated,
 count(*) FILTER(WHERE channel='browser' AND status='done') browser_done,
 count(*) FILTER(WHERE channel='browser' AND status NOT IN ('done','failed')) browser_pending,
 count(*) FILTER(WHERE channel='browser' AND status='failed') browser_failed,
 count(evaluation) FILTER(WHERE channel='browser') browser_evaluated
 FROM calls WHERE status!='issued' GROUP BY application_id
 ) c ON c.application_id=a.id GROUP BY j.id;
