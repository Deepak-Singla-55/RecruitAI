const z = require("zod");
const { pool, transaction } = require("./db");
const providers = require("./providers");
const { fail, integrations } = providers;
const { erase } = require("./retention");
module.exports = function routes({ app, one, log, id, limits }) {
  app.post("/api/applications/:id/voice", limits(12), async (req, res) => {
    const target = id.parse(req.params.id);
    if (req.body?.consent !== true)
      fail(403, "Explicit browser interview consent required.");
    const job = await one(
      "SELECT j.id,j.version,j.title,j.description,j.skills,j.questions,j.experience,j.qualifications FROM applications a JOIN jobs j ON j.id=a.job_id WHERE a.id=$1 AND j.status!='archived'",
      [target],
    );
    if (
      (
        await pool.query(
          "SELECT 1 FROM calls WHERE application_id=$1 AND channel='browser' AND status NOT IN ('done','failed','issued')",
          [target],
        )
      ).rowCount
    )
      fail(409, "Refresh the active interview in Voice history first.");
    if (!job.questions.length)
      fail(409, "Add screening questions to this job before starting.");
    const { signedUrl, conversation } = await providers.browserSession();
    const session = await transaction(async (c) => {
      await one(
        "SELECT a.id FROM applications a JOIN jobs j ON j.id=a.job_id WHERE a.id=$1 AND j.version=$2 AND j.status!='archived' FOR UPDATE",
        [target, job.version],
        c,
      );
      if (
        (
          await c.query(
            "SELECT 1 FROM calls WHERE application_id=$1 AND channel='browser' AND status NOT IN ('done','failed','issued')",
            [target],
          )
        ).rowCount
      )
        fail(
          409,
          "A browser interview is still active. Refresh its status in history.",
        );
      if (
        (
          await c.query(
            "SELECT 1 FROM interview_invites WHERE application_id=$1 AND revoked_at IS NULL AND (used_at IS NOT NULL OR (expires>now() AND delivery!='failed'))",
            [target],
          )
        ).rowCount
      )
        fail(
          409,
          "Check the existing invitation before starting another interview.",
        );
      const row = await one(
        "INSERT INTO calls(application_id,channel,status,conversation,requirements,voice_consent_at,started_by) VALUES($1,'browser','issued',$2,$3,now(),$4) RETURNING id",
        [target, conversation, job, req.user.id],
        c,
      );
      await log(
        c,
        req.user.id,
        "Browser consent recorded and session issued",
        row.id,
      );
      return row;
    });
    res.json({
      id: session.id,
      signedUrl,
      conversation,
      dynamicVariables: {
        job_title: job.title,
        screening_questions: job.questions.join("\n"),
      },
    });
  });
  async function refresh(target, user) {
    const row = await one(
      "SELECT conversation,channel FROM calls WHERE id=$1 AND conversation IS NOT NULL",
      [target],
    );
    const values = await providers.history(
      row.conversation,
      row.channel === "browser",
    );
    await transaction(async (c) => {
      const before = await one(
        "SELECT status,application_id FROM calls WHERE id=$1 FOR UPDATE",
        [target],
        c,
      );
      if (values[0] === "done" && !["done", "failed"].includes(before.status))
        await require("./n8n").enqueue(
          c,
          "interview_completed",
          before.application_id,
        );
      await c.query(
        "UPDATE calls SET status=$1,transcript=coalesce($2,transcript),summary=coalesce($3,summary),duration_seconds=coalesce($4,duration_seconds),synced_at=now() WHERE id=$5 AND (status NOT IN ('done','failed') OR status=$1)",
        [...values, target],
      );
      if (user)
        await log(
          c,
          user,
          row.channel === "browser"
            ? "Browser interview refreshed"
            : "Call history refreshed",
          target,
        );
    });
  }
  app.post("/api/calls/:id/refresh", async (req, res) => {
    const target = id.parse(req.params.id);
    await refresh(target, req.user.id);
    res.json(
      await one(
        "SELECT status,transcript,summary,duration_seconds FROM calls WHERE id=$1",
        [target],
      ),
    );
  });
  // Poll a bounded set of active provider conversations while the API is running.
  let syncing = false;
  if (require.main?.filename === require.resolve("./server")) {
    setInterval(async () => {
      if (syncing || !process.env.ELEVENLABS_API_KEY) return;
      syncing = true;
      try {
        await pool.query(
          "DELETE FROM calls WHERE channel='browser' AND status='issued' AND created_at<now()-interval '24 hours'",
        );
        const { rows } = await pool.query(
          "SELECT id FROM calls WHERE conversation IS NOT NULL AND status NOT IN ('done','failed') AND (status!='issued' OR created_at>now()-interval '24 hours') ORDER BY synced_at NULLS FIRST,id LIMIT 10",
        );
        for (const row of rows)
          try {
            await refresh(row.id, null);
          } catch {
            await pool.query("UPDATE calls SET synced_at=now() WHERE id=$1", [
              row.id,
            ]);
            console.error("Could not synchronize call", row.id);
          }
      } catch {
        console.error("Call synchronization unavailable");
      } finally {
        syncing = false;
      }
    }, 60000).unref();
  }
  app.post("/api/calls/:id/evaluate", limits(20), async (req, res) => {
    const target = id.parse(req.params.id);
    const row = await one(
      "SELECT requirements,transcript,c.channel FROM calls c JOIN applications a ON a.id=c.application_id WHERE c.id=$1 AND status='done' AND ((c.channel='twilio' AND a.consent_at IS NOT NULL AND a.recording_consent IS NOT NULL) OR (c.channel='browser' AND c.voice_consent_at IS NOT NULL))",
      [target],
    );
    if (!row.transcript || !row.requirements?.questions?.length)
      fail(409, "Missing original screening questions or interview transcript.");
    const result = await providers.scoreInterview(row.requirements, row.transcript);
    await transaction(async (c) => {
      await one(
        "UPDATE calls SET evaluation=$1 WHERE id=$2 AND status='done' AND transcript=$3 AND ((channel='browser' AND voice_consent_at IS NOT NULL) OR (channel='twilio' AND EXISTS (SELECT 1 FROM applications WHERE id=calls.application_id AND consent_at IS NOT NULL AND recording_consent IS NOT NULL))) RETURNING id",
        [result, target, row.transcript],
        c,
      );
      await log(c, req.user.id, "Responses evaluated for HR review", target);
    });
    res.json(result);
  });
  app.get("/api/calls/:id/recording", async (req, res) => {
    if (!integrations().recording) fail(503, "Recording access unconfigured.");
    const target = id.parse(req.params.id);
    const row = await one(
      "SELECT conversation,channel FROM calls c JOIN applications a ON a.id=c.application_id WHERE c.id=$1 AND c.channel='twilio' AND c.status='done' AND a.recording_consent IS NOT NULL AND a.consent_at IS NOT NULL AND c.conversation IS NOT NULL",
      [target],
    );
    const bytes = await providers.audio(row.conversation);
    await log(pool, req.user.id, "Recording retrieved", target);
    res.attachment("conversation-" + target + ".mp3").send(bytes);
  });
  app.post("/api/jobs/:id/linkedin", limits(15), async (req, res) => {
    if (!integrations().linkedin)
      fail(503, "LinkedIn partner access unconfigured.");
    const target = id.parse(req.params.id);
    const version = id.parse(req.body.version);
    const job = await transaction(async (c) => {
      const j = await one(
        "SELECT * FROM jobs WHERE id=$1 AND version=$2 FOR UPDATE",
        [target, version],
        c,
      );
      const existing = (
        await c.query(
          "SELECT * FROM linkedin_tasks WHERE job_id=$1 AND version=$2",
          [target, version],
        )
      ).rows[0];
      if (existing?.task) return existing;
      if (existing || j.status !== "published" || req.body.authorized !== true)
        fail(
          409,
          "Confirm a published job or reconcile the prior submission first.",
        );
      await c.query(
        "INSERT INTO linkedin_tasks(job_id,version,state) VALUES($1,$2,'Unconfirmed')",
        [target, version],
      );
      await log(c, req.user.id, "LinkedIn submission authorized", target);
      return j;
    });
    const result = await providers.linkedin(job);
    await transaction(async (c) => {
      await c.query(
        "UPDATE linkedin_tasks SET task=$1,state=$2,posting=$3 WHERE job_id=$4 AND version=$5",
        [result.task, result.state, result.posting, target, version],
      );
      await log(c, req.user.id, "LinkedIn task response received", target);
    });
    res.json(result);
  });
  app.put("/api/applications/:id/retention", async (req, res) => {
    const target = id.parse(req.params.id);
    const date = z.iso.date().nullable();
    const { resume, application } = z
      .object({ resume: date, application: date })
      .parse(req.body);
    if (resume && application && resume > application)
      fail(
        400,
        "Application deletion also removes the resume. Choose an earlier resume date.",
      );
    await transaction(async (c) => {
      await one(
        "UPDATE applications SET resume_until=$1,application_until=$2 WHERE id=$3 RETURNING id",
        [resume, application, target],
        c,
      );
      await log(c, req.user.id, "Retention dates changed", target);
    });
    res.json({ ok: true });
  });
  for (const type of ["applications", "resumes"]) {
    app.delete("/api/" + type + "/:id", async (req, res) => {
      if (req.body?.confirm !== true)
        fail(400, "Deletion confirmation required.");
      await transaction((c) =>
        erase(c, id.parse(req.params.id), type === "applications", req.user.id),
      );
      res.json({ ok: true });
    });
  }
};
