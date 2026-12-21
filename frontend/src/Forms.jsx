import { useState, useEffect, lazy, Suspense } from "react";
const VoiceInterview = lazy(() => import("./VoiceInterview"));
import { Verify, Evidence, Retention } from "./Controls";
import { api } from "./api";
import { stages } from "./data";
export function ApplicationFields({ job, jobs }) {
  return (
    <>
      {!job && (
        <label>
          Position
          <select name="job" required>
            {jobs
              .filter((j) => j.status !== "archived")
              .map((j) => (
                <option key={j.id} value={j.id}>
                  {j.title} · #{j.id}
                </option>
              ))}
          </select>
        </label>
      )}
      <label>
        Full name
        <input required name="name" maxLength={150} />
      </label>
      <label>
        Email
        <input required name="email" type="email" />
      </label>
      <label>
        Phone with country code
        <input
          required
          name="phone"
          type="tel"
          pattern="[+][1-9][0-9]{7,14}"
          placeholder="+12025550123"
        />
      </label>
      <label>
        Resume · PDF or DOCX up to 5 MB
        <input required name="resume" type="file" accept=".pdf,.docx" />
      </label>
      {job && (
        <>
          <input type="hidden" name="job" value={job.id} />
          <small>
            HR will review your application. AI may assist HR with job-related
            evidence. Gemini receives only abstract matching signals. Grok, if
            selected, receives masked resume text.
          </small>
          <label className="check">
            <input type="checkbox" name="consent" />I agree to an automated
            recruitment call at this number using Twilio and ElevenLabs,
            including transcription and summarization. Optional. Contact HR to
            withdraw.
          </label>
          <label className="check">
            <input type="checkbox" name="recording" />I also consent to
            recording, HR playback and AI review of screening answers. Gemini
            uses abstract matching signals. Grok uses masked answers. Calls
            require both permissions and SMS verification. I can apply without a
            call.
          </label>
        </>
      )}
    </>
  );
}
export function Entry({ jobId, login, error }) {
  const [job, setJob] = useState(null),
    [message, report] = useState(""),
    [busy, wait] = useState(false),
    [done, finish] = useState(false);
  useEffect(() => {
    if (jobId)
      api("public/jobs/" + encodeURIComponent(jobId))
        .then(setJob)
        .catch((e) => report(e.message));
  }, [jobId]);
  async function submit(e) {
    e.preventDefault();
    if (done) return;
    const f = new FormData(e.currentTarget);
    wait(true);
    report("");
    try {
      if (jobId) {
        const result = await api("public/applications", "POST", f);
        finish(result);
      } else await login(Object.fromEntries(f));
    } catch (err) {
      report(err.message);
    } finally {
      wait(false);
    }
  }
  return (
    <article className="entry panel">
      <div className="brand">
        <img src="/mark.svg" alt="" />
        <span>
          Recruit<b>AI</b>
        </span>
      </div>
      <form onSubmit={submit}>
        <h1>{jobId ? job?.title || "Application" : "HR sign in"}</h1>
        {done ? (
          <>
            <p>Application received. Thank you.</p>
            {done.token ? (
              <Verify token={done.token} />
            ) : (
              <small>Automated calling inactive for this application.</small>
            )}
          </>
        ) : jobId ? (
          job && (
            <>
              <strong>
                {job.department} · {job.location} · {job.employment}
              </strong>
              <div className="copy">{job.description}</div>
              <div>Skills · {job.skills.join(", ")}</div>
              {job.experience && <div>Experience: {job.experience}</div>}
              {job.qualifications && (
                <div>Qualifications: {job.qualifications}</div>
              )}
              {job.mailbox && (
                <div className="copy">
                  <strong>Apply by email</strong>
                  <p>
                    Send one PDF or DOCX resume (up to 5 MB) from the email
                    address shown on your resume. A different sender address
                    requires HR verification. Include your name and phone number
                    in the document. HR reviews applications and may use AI to
                    assess resume evidence.
                  </p>
                  <a
                    href={
                      "mailto:" +
                      job.mailbox +
                      "?subject=" +
                      encodeURIComponent("RecruitAI Application #" + job.id)
                    }
                  >
                    {job.mailbox}
                  </a>
                  <p>Subject: RecruitAI Application #{job.id}</p>
                </div>
              )}
              <ApplicationFields job={job} />
              <button className="primary" disabled={busy}>
                Submit application
              </button>
            </>
          )
        ) : (
          <>
            <label>
              Email
              <input
                type="email"
                name="email"
                required
                autoComplete="username"
              />
            </label>
            <label>
              Password
              <input
                type="password"
                name="password"
                required
                autoComplete="current-password"
              />
            </label>
            <button className="primary" disabled={busy}>
              Sign in
            </button>
          </>
        )}
        {(message || error) && <div role="alert">{message || error}</div>}
      </form>
    </article>
  );
}
export function JobForm({ job, run }) {
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        const fields = Object.fromEntries(new FormData(e.currentTarget));
        fields.questions = fields.questions
          .split("\n")
          .map((x) => x.trim())
          .filter(Boolean);
        fields.skills = fields.skills.split(",").map((x) => x.trim());
        run(job ? "jobs/" + job.id : "jobs", job ? "PUT" : "POST", {
          ...fields,
          version: job?.version,
        });
      }}
    >
      {["title", "department", "location", "employment"].map((k) => (
        <label key={k}>
          {k === "employment"
            ? "Employment type"
            : k[0].toUpperCase() + k.slice(1)}
          <input required maxLength={150} name={k} defaultValue={job?.[k]} />
        </label>
      ))}
      <label>
        Job description
        <textarea
          required
          name="description"
          maxLength={8000}
          defaultValue={job?.description}
        />
      </label>
      <label>
        Job skills, comma separated
        <textarea
          required
          name="skills"
          defaultValue={job?.skills.join(", ")}
        />
      </label>
      <small>
        Use only job-related criteria. Editing returns the job to draft and
        requires fresh approval and scoring.
      </small>
      <label>
        Relevant experience required
        <textarea
          name="experience"
          required
          maxLength={600}
          placeholder="Duration and responsibilities, or no prior experience"
          defaultValue={job?.experience}
        />
      </label>
      <label>
        Relevant qualifications
        <textarea
          name="qualifications"
          maxLength={800}
          defaultValue={job?.qualifications}
        />
      </label>
      <label>
        Screening questions (one per line, up to 10)
        <textarea name="questions" defaultValue={job?.questions.join("\n")} />
      </label>
      <button className="primary">Save draft</button>
    </form>
  );
}
export function JobList({ jobs, people, nav, open, run, integrations }) {
  return (
    <section className="panel">
      {!jobs.length && <p>No jobs yet. Create your first draft.</p>}
      {jobs.map((j) => {
        const change = (status) =>
          run("jobs/" + j.id, "PATCH", { status, version: j.version });
        return (
          <div key={j.id} className="row">
            <div>
              <strong>
                {j.title} · #{j.id}
              </strong>
              <small>
                {j.location} · {j.status}
              </small>
            </div>
            <button onClick={() => nav(2, String(j.id))}>
              {people.filter((p) => p.job_id === j.id).length} applications
            </button>
            {(j.status === "published" || j.task) && (
              <>
                <button
                  disabled={
                    !integrations.linkedin || (!j.task && !!j.linkedin_status)
                  }
                  onClick={() => {
                    if (
                      j.task ||
                      window.confirm(
                        "Authorize a real external LinkedIn submission?",
                      )
                    )
                      run("jobs/" + j.id + "/linkedin", "POST", {
                        authorized: true,
                        version: j.version,
                      });
                  }}
                >
                  {!integrations.linkedin
                    ? "LinkedIn unconfigured"
                    : j.task
                      ? "Refresh LinkedIn task"
                      : "Submit to LinkedIn"}
                </button>
                {j.linkedin_status && (
                  <small>
                    LinkedIn task: {j.linkedin_status} {j.posting}
                  </small>
                )}
              </>
            )}
            {j.status !== "archived" && (
              <>
                <button onClick={() => open({ job: j })}>Edit</button>
                {j.status === "draft" && (
                  <button className="link" onClick={() => change("approved")}>
                    Approve
                  </button>
                )}
                {j.status === "approved" && (
                  <button
                    className="link"
                    onClick={() =>
                      window.confirm(
                        "Make the application form public on RecruitAI?",
                      ) && change("published")
                    }
                  >
                    Publish on RecruitAI
                  </button>
                )}
                {j.status === "published" && (
                  <a target="_blank" rel="noreferrer" href={"/apply/" + j.id}>
                    Application link
                  </a>
                )}
                <button
                  onClick={() =>
                    window.confirm(
                      "Archive this job and close applications?",
                    ) && change("archived")
                  }
                >
                  Archive
                </button>
              </>
            )}
          </div>
        );
      })}
    </section>
  );
}
export function Interview({ person, people, date, run }) {
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        const f = Object.fromEntries(new FormData(e.currentTarget));
        run("applications/" + f.id + "/interview", "PUT", {
          mode: f.mode,
          link: f.link,
          starts: new Date(f.date + "T" + f.time).toISOString(),
        });
      }}
    >
      {person ? (
        <input type="hidden" name="id" value={person.id} />
      ) : (
        <label>
          Application
          <select required name="id">
            {people
              .filter((p) => !p.meeting)
              .map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name} · {p.role} #{p.job_id}
                </option>
              ))}
          </select>
        </label>
      )}
      <label>
        Date
        <input
          name="date"
          type="date"
          required
          defaultValue={person?.meeting || date}
        />
      </label>
      <label>
        Time ({Intl.DateTimeFormat().resolvedOptions().timeZone})
        <input type="time" name="time" required defaultValue={person?.time} />
      </label>
      <label>
        Mode
        <select name="mode" defaultValue={person?.type || "Video"}>
          <option>Video</option>
          <option>Phone</option>
          <option>In person</option>
        </select>
      </label>
      <label>
        Meeting link (HTTPS for video)
        <input name="link" type="url" defaultValue={person?.link || ""} />
      </label>
      <button className="primary">
        {person?.meeting ? "Update interview" : "Schedule interview"}
      </button>
      {person?.meeting && (
        <button
          type="button"
          onClick={() =>
            window.confirm("Cancel interview?") &&
            run("applications/" + person.id + "/interview", "DELETE")
          }
        >
          Cancel interview
        </button>
      )}
    </form>
  );
}
export function Review({ p, run, open, integrations }) {
  const [text, show] = useState("");
  const path = "applications/" + p.id;
  return (
    <>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          const f = Object.fromEntries(new FormData(e.currentTarget));
          run(path, "PATCH", {
            stage: +f.stage,
            notes: f.notes,
            reviewed: f.reviewed === "on",
          });
        }}
      >
        <strong>
          {p.role} · #{p.job_id}
        </strong>
        <div>
          {p.email} · {p.phone}
        </div>
        {p.import_status && (
          <small>
            Gmail import / {p.result ? "evaluated" : p.import_status}
          </small>
        )}
        {p.has_resume ? (
          <>
            <a href={"/api/resumes/" + p.id}>Download resume</a>
            <button
              type="button"
              className="link"
              onClick={async () => {
                if (text) return show("");
                try {
                  show(await api("resumes/" + p.id + "/text"));
                } catch (err) {
                  window.alert(err.message);
                }
              }}
            >
              {text ? "Hide resume text" : "View extracted text"}
            </button>
            {text && (
              <div
                className="copy"
                style={{ maxHeight: 260, overflow: "auto" }}
              >
                {Object.entries(text.sections).map(([key, values]) => (
                  <p key={key}>
                    <strong>{key}</strong>{" "}
                    {values.join(" | ") || "No section detected"}
                  </p>
                ))}
                <details>
                  <summary>Original text</summary>
                  {text.extracted}
                </details>
              </div>
            )}
            {p.result && <Evidence result={p.result} />}
            <small>
              Check evidence against the resume. Missing evidence does not
              establish lack of skill.
            </small>
            <button
              type="button"
              className="link"
              disabled={!integrations.ai.configured}
              onClick={() =>
                window.confirm(
                  integrations.ai.name === "Gemini"
                    ? "Send anonymous evidence signals to Gemini? Resume and job text stay local. Temporary failures use local rules."
                    : "Send masked resume text and job requirements to Grok?",
                ) && run(path + "/score", "POST", {}, p.id)
              }
            >
              {integrations.ai.configured
                ? "Screen with " + integrations.ai.name
                : integrations.ai.name + " unconfigured"}
            </button>
          </>
        ) : (
          <small>Resume removed</small>
        )}
        <label>
          Stage
          <select name="stage" defaultValue={p.stage}>
            {stages.map((s, i) => (
              <option key={s} value={i}>
                {s}
              </option>
            ))}
          </select>
        </label>
        <label>
          Recruiter notes
          <textarea name="notes" defaultValue={p.notes} />
        </label>
        <label className="check">
          <input type="checkbox" required name="reviewed" />I reviewed this
          application against job requirements.
        </label>
        <button className="primary">Save HR review</button>
      </form>
      <div className="row">
        {p.link && (
          <a href={p.link} target="_blank" rel="noreferrer">
            Join meeting
          </a>
        )}
        <button onClick={() => open({ person: p })}>
          {p.meeting ? "Edit or cancel interview" : "Schedule interview"}
        </button>
      </div>
      <div className="invite-box">
        <h2>Email interview invitation</h2>
        <p>
          {p.invitation
            ? "Status: " +
              p.invitation +
              " / Gmail: " +
              p.invite_delivery +
              " / Link expires " +
              new Date(p.invite_expires).toLocaleString()
            : "No invitation yet"}
        </p>
        {["sent", "sending", "unconfirmed", "inactive"].includes(
          p.invitation,
        ) ? (
          <button
            onClick={() =>
              window.confirm("Invalidate this link?") &&
              run("applications/" + p.id + "/invitation", "DELETE", {}, p.id)
            }
          >
            Revoke invitation
          </button>
        ) : (
          p.stage < 3 &&
          (!p.invitation ||
            ["failed", "expired", "revoked"].includes(p.invitation)) && (
            <button
              className="primary"
              disabled={!integrations.invitations}
              onClick={() =>
                window.confirm(
                  "Approve this AI interview and email a single-use link to " +
                    p.email +
                    "?",
                ) &&
                run(
                  "applications/" + p.id + "/invitation",
                  "POST",
                  { approved: true },
                  p.id,
                )
              }
            >
              Approve and email invitation
            </button>
          )
        )}
        {!integrations.invitations && (
          <small>Gmail invitations disabled or unconfigured.</small>
        )}
      </div>
      {integrations.browserVoice ? (
        <Suspense fallback={<p>Loading browser interview...</p>}>
          <VoiceInterview application={p.id} />
        </Suspense>
      ) : (
        <div className="row">
          <small>Browser voice interviews unconfigured</small>
        </div>
      )}
      <div className="row">
        {p.verified_at && <small>Phone verified</small>}
        {p.consent_at ? (
          <>
            <small>
              Consent recorded {new Date(p.consent_at).toLocaleString()}
            </small>
            <button
              onClick={() =>
                window.confirm("Record withdrawal of call consent?") &&
                run(path + "/consent", "DELETE")
              }
            >
              Withdraw consent
            </button>
            <button
              disabled={
                !integrations.calling || !p.verified_at || !p.recording_consent
              }
              onClick={() =>
                window.confirm(
                  "I verified the candidate owns " +
                    p.phone +
                    ", consent remains valid and I authorize a real automated call now.",
                ) && run(path + "/calls", "POST", { authorized: true })
              }
            >
              {!integrations.calling
                ? "Calling unconfigured or disabled"
                : !p.recording_consent
                  ? "No recording consent"
                  : !p.verified_at
                    ? "Phone unverified"
                    : "Call candidate"}
            </button>
          </>
        ) : (
          <small>No consent for automated calls.</small>
        )}
      </div>
      <Retention p={p} run={run} />
    </>
  );
}
