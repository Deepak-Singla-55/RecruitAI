const { randomBytes, randomUUID, createHash } = require("node:crypto");
const { pool, transaction } = require("./db");
const providers = require("./providers");
const { fail, integrations } = providers;
const automation = require("./n8n");
const env = process.env;
const hash = (value) => createHash("sha256").update(value).digest("hex");
function origin() {
  try {
    const u = new URL(env.PUBLIC_APP_URL);
    if (
      u.origin === env.PUBLIC_APP_URL &&
      (u.protocol === "https:" ||
        (u.protocol === "http:" &&
          ["localhost", "127.0.0.1"].includes(u.hostname)))
    )
      return u.origin;
  } catch {}
}
function ready() {
  return Boolean(
    origin() &&
    env.GMAIL_INVITES_ENABLED === "true" &&
    automation.configured() &&
    integrations().browserVoice,
  );
}
const available =
  "i.revoked_at IS NULL AND i.used_at IS NULL AND i.expires>clock_timestamp() AND i.delivery IN ('sent','unconfirmed') AND j.version=i.job_version AND j.status!='archived' AND a.stage<3";
const lookup =
  " FROM interview_invites i JOIN applications a ON a.id=i.application_id JOIN jobs j ON j.id=a.job_id WHERE i.token_hash=$1 AND " +
  available;
function routes({ app, publicRoutes, limits, one, id, log }) {
  const endpoint = "/api/applications/:id/invitation";
  app.delete(endpoint, limits(20), async (req, res) => {
    const target = id.parse(req.params.id);
    await transaction(async (c) => {
      await one(
        "UPDATE interview_invites SET revoked_at=now() WHERE application_id=$1 AND revoked_at IS NULL AND used_at IS NULL RETURNING id",
        [target],
        c,
      );
      await log(c, req.user.id, "Interview invitation revoked", target);
    });
    res.json({ ok: true });
  });
  app.post(endpoint, limits(15), async (req, res) => {
    if (req.body?.approved !== true) fail(403, "HR approval required.");
    if (!ready()) fail(503, "Check Gmail, public URL and voice settings.");
    const target = id.parse(req.params.id),
      token = randomBytes(32).toString("hex"),
      key = randomUUID();
    const recipient = await transaction(async (c) => {
      const person = await one(
        "SELECT j.version,j.questions,c.email FROM applications a JOIN candidates c ON c.id=a.candidate_id JOIN jobs j ON j.id=a.job_id WHERE a.id=$1 AND a.stage<3 AND j.status!='archived' FOR UPDATE OF a",
        [target],
        c,
      );
      if (!person.questions.length) fail(409, "Add screening questions first.");
      await c.query(
        "UPDATE interview_invites SET revoked_at=now() WHERE application_id=$1 AND revoked_at IS NULL AND used_at IS NULL AND (expires<=now() OR delivery='failed')",
        [target],
      );
      if (
        (
          await c.query(
            "SELECT 1 FROM interview_invites WHERE application_id=$1 AND revoked_at IS NULL UNION ALL SELECT 1 FROM calls WHERE application_id=$1 AND channel='browser' AND status!='failed'",
            [target],
          )
        ).rowCount
      )
        fail(409, "An invitation or interview already exists.");
      await c.query(
        "INSERT INTO interview_invites(id,application_id,approved_by,job_version,token_hash) VALUES($1,$2,$3,$4,$5)",
        [key, target, req.user.id, person.version, hash(token)],
      );
      await log(c, req.user.id, "HR approved AI invitation", target);
      return person.email;
    });
    let delivery = "unconfirmed",
      execution = null;
    try {
      const receipt = await automation.send("interview_invitation", key, {
        recipient,
        link: origin() + "/interview#" + token,
      });
      execution = receipt.executionId;
      if (["sent", "failed"].includes(receipt.message))
        delivery = receipt.message;
    } catch {
      // An absent receipt can mean Gmail accepted the email. Do not resend automatically.
    }
    await transaction(async (c) => {
      await c.query(
        "UPDATE interview_invites SET delivery=$1,execution_id=$2 WHERE id=$3",
        [delivery, execution, key],
      );
      await log(c, req.user.id, "Gmail invitation " + delivery, target);
    });
    res.json({ delivery });
  });
  publicRoutes.post("/api/public/interview", limits(60), async (req, res) => {
    const { token, action, consent } = req.body || {};
    if (!/^[a-f0-9]{64}$/.test(typeof token === "string" ? token : ""))
      fail(404, "Invitation unavailable.");
    const digest = hash(token);
    if (action === "details") {
      const { rows } = await pool.query(
        "SELECT j.title,j.description,j.location,j.employment,i.expires" +
          lookup,
        [digest],
      );
      if (!rows.length)
        fail(410, "Invitation expired, withdrawn or already used.");
      return res.json(rows[0]);
    }
    if (action !== "start" || consent !== true) fail(403, "Consent required.");
    const result = await transaction(async (c) => {
      const {
        rows: [job],
      } = await c.query(
        "SELECT i.id AS invite,i.approved_by,a.id AS target,j.id,j.version,j.title,j.description,j.skills,j.questions,j.experience,j.qualifications" +
          lookup +
          " FOR UPDATE OF a,i,j",
        [digest],
      );
      if (!job) fail(410, "Invitation expired, withdrawn or already used.");
      const { invite, approved_by, target, ...requirements } = job;
      if (
        (
          await c.query(
            "SELECT 1 FROM calls WHERE application_id=$1 AND channel='browser' AND status!='failed'",
            [target],
          )
        ).rowCount
      )
        fail(409, "Interview already issued.");
      const session = await providers.browserSession();
      const call = await one(
        "INSERT INTO calls(application_id,channel,status,conversation,requirements,voice_consent_at,started_by) VALUES($1,'browser','issued',$2,$3,now(),$4) RETURNING id",
        [target, session.conversation, requirements, approved_by],
        c,
      );
      await one(
        "UPDATE interview_invites SET used_at=clock_timestamp(),call_id=$1 WHERE id=$2 AND expires>clock_timestamp() AND used_at IS NULL RETURNING id",
        [call.id, invite],
        c,
      );
      await log(
        c,
        null,
        "Candidate consented and started AI interview",
        target,
      );
      return {
        ...session,
        dynamicVariables: {
          job_title: job.title,
          screening_questions: job.questions.join("\n"),
        },
      };
    });
    res.json(result);
  });
}
module.exports = { routes, ready, origin };
