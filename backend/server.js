const automation = require("./n8n");
const { pool, transaction, passwordHash } = require("./db");
const express = require("express");
const crypto = require("node:crypto");
const z = require("zod");
const multer = require("multer");
const { rateLimit } = require("express-rate-limit");
const parse = require("./parse");
const providers = require("./providers");
const { fail, integrations } = providers;
const app = express();
const invites = require("./invitations"),
  publicRoutes = express.Router();
const sha = (value) => crypto.createHash("sha256").update(value).digest("hex");
const id = z.coerce.number().int().positive().max(2147483647);
const field = z.string().trim().min(1).max(150);
const email = z.string().trim().toLowerCase().max(254).email();
const limits = (limit) =>
  rateLimit({
    windowMs: 600000,
    limit,
    message: { error: "Too many attempts. Try later." },
  });
const upload = multer({
  limits: { fileSize: 5 * 1024 * 1024, files: 1, fields: 8, fieldSize: 2000 },
}).single("resume");
async function one(sql, args, db = pool) {
  const row = (await db.query(sql, args)).rows[0];
  if (!row) fail(404, "Record unavailable.");
  return row;
}
function log(db, user, action, target) {
  return db.query(
    "INSERT INTO activity_logs(user_id,action,entity_id) VALUES ($1,$2,$3)",
    [user, action, target],
  );
}
const intake = require("./intake")({ app, limits, one, log, storeApplication });
app.use(
  require("helmet")(
    process.env.SERVE_INTERVIEW_PAGE === "true"
      ? {
          contentSecurityPolicy: {
            directives: {
              connectSrc: [
                "'self'",
                "wss://api.elevenlabs.io",
                "https://api.elevenlabs.io",
                "blob:",
              ],
              scriptSrc: ["'self'", "blob:"],
              workerSrc: ["'self'", "blob:"],
              mediaSrc: ["'self'", "blob:"],
              upgradeInsecureRequests:
                process.env.NODE_ENV === "production" ? [] : null,
            },
          },
        }
      : {},
  ),
  require("cookie-parser")(),
  express.json({ limit: "32kb" }),
);
app.use((req, res, next) => {
  res.set("Cache-Control", "no-store");
  if (
    req.method !== "GET" &&
    !(
      req.path === "/api/public/interview" &&
      req.headers.origin &&
      req.headers.origin === invites.origin()
    ) &&
    req.headers.origin !== (process.env.APP_ORIGIN || "http://localhost:5173")
  )
    fail(403, "Unexpected request origin.");
  next();
});
if (process.env.SERVE_INTERVIEW_PAGE === "true") {
  const dist = require("node:path").resolve(__dirname, "../frontend/dist");
  app.use("/assets", express.static(dist + "/assets"));
  app.get("/interview", (req, res) => res.sendFile(dist + "/index.html"));
}
app.get("/api/health", async (req, res) => {
  await pool.query("SELECT 1");
  res.json({ message: "PostgreSQL connected" });
});
app.post("/api/login", limits(10), async (req, res) => {
  const input = z
    .object({ email, password: z.string().max(128) })
    .parse(req.body);
  const user = (
    await pool.query("SELECT * FROM users WHERE email=$1", [input.email])
  ).rows[0];
  const hash = await passwordHash(
    input.password,
    user?.password_hash.split(":")[0],
  );
  if (
    !user ||
    !crypto.timingSafeEqual(Buffer.from(hash), Buffer.from(user.password_hash))
  )
    fail(401, "Invalid email or password.");
  const token = crypto.randomBytes(32).toString("hex");
  await transaction(async (c) => {
    await c.query("DELETE FROM sessions WHERE expires<=now()");
    await c.query(
      "INSERT INTO sessions VALUES($1,$2,now()+interval '8 hours')",
      [sha(token), user.id],
    );
    await log(c, user.id, "HR signed in", user.id);
  });
  res
    .cookie("hr", token, {
      httpOnly: true,
      sameSite: "strict",
      secure: process.env.NODE_ENV === "production",
      maxAge: 28800000,
    })
    .json({ ok: true });
});
app.get("/api/public/jobs/:id", async (req, res) => {
  const job = await one(
    "SELECT id,title,department,employment,location,skills,description,experience,qualifications,(SELECT mailbox FROM intake_settings WHERE enabled) AS mailbox FROM jobs WHERE id=$1 AND status='published'",
    [id.parse(req.params.id)],
  );
  if (!job.mailbox || !(await intake.published())) job.mailbox = null;
  res.json(job);
});
async function storeApplication(
  c,
  input,
  { text, kind, bytes, digest },
  user,
  source,
  token = null,
) {
  const job = await one(
    "SELECT status FROM jobs WHERE id=$1 FOR SHARE",
    [input.job],
    c,
  );
  if (user ? job.status === "archived" : job.status !== "published")
    fail(409, "Job is closed.");
  await c.query("SELECT pg_advisory_xact_lock(hashtext($1))", [digest]);
  if (
    (
      await c.query(
        "SELECT 1 FROM resumes r JOIN applications a ON a.id=r.application_id WHERE r.digest=$1 AND a.job_id=$2",
        [digest, input.job],
      )
    ).rowCount
  )
    fail(409, "Duplicate application or resume.");
  const person = await one(
    "INSERT INTO candidates(email) VALUES($1) ON CONFLICT(email) DO UPDATE SET email=excluded.email RETURNING id",
    [input.email],
    c,
  );
  const a = await one(
    `INSERT INTO applications(candidate_id,job_id,name,phone,consent_at,source)
 VALUES($1,$2,$3,$4,CASE WHEN $5 THEN now() END,$6) RETURNING id`,
    [
      person.id,
      input.job,
      input.name,
      input.phone,
      !!input.consent && !user,
      source,
    ],
    c,
  );
  if (input.recording && input.consent && !user)
    await c.query(
      "UPDATE applications SET recording_consent=now(),verification_hash=$1 WHERE id=$2",
      [token ? sha(token) : null, a.id],
    );
  await c.query("INSERT INTO resumes VALUES($1,$2,$3,$4,$5)", [
    a.id,
    kind,
    bytes,
    text,
    digest,
  ]);
  await automation.enqueue(c, "application_received", a.id);
  await log(c, user?.id, "Application received", a.id);

  return a.id;
}
async function apply(req, res) {
  const input = z
    .object({
      job: id,
      name: field,
      email,
      phone: z.string().regex(/^\+[1-9]\d{7,14}$/),
      consent: z.literal("on").optional(),
      recording: z.literal("on").optional(),
    })
    .parse(req.body);
  if (!req.user)
    await one("SELECT id FROM jobs WHERE id=$1 AND status='published'", [
      input.job,
    ]);
  const { text, kind } = await parse(req.file);
  const bytes = req.file.buffer;
  const digest = sha(bytes);
  const token =
    !req.user && input.consent && input.recording && integrations().verify
      ? crypto.randomBytes(32).toString("hex")
      : null;
  await transaction((c) =>
    storeApplication(
      c,
      input,
      { text, kind, bytes, digest },
      req.user,
      req.user ? "HR" : "Public",
      token,
    ),
  );
  res.status(201).json({ ok: true, token });
}
app.post("/api/public/applications", limits(15), upload, apply);
app.post("/api/public/verify", limits(6), async (req, res) => {
  const { token, code } = z
    .object({
      token: z.string().length(64),
      code: z
        .string()
        .regex(/^\d{4,10}$/)
        .optional(),
    })
    .parse(req.body);
  if (!integrations().verify) fail(503, "Twilio Verify unconfigured.");
  await transaction(async (c) => {
    const a = await one(
      "SELECT * FROM applications WHERE verification_hash=$1 AND created_at>now()-interval '15 minutes' AND consent_at IS NOT NULL AND recording_consent IS NOT NULL FOR UPDATE",
      [sha(token)],
      c,
    );
    if (code && !a.verification_sid) fail(409, "Request a code first.");
    if (!code && a.verification_sid) fail(409, "Already sent.");
    const sid = await providers.verify(a.phone, a.verification_sid, code);
    if (code) {
      await c.query(
        "UPDATE applications SET verified_at=now(),verification_hash=NULL,verification_sid=NULL WHERE id=$1",
        [a.id],
      );
      await log(c, null, "Phone verified", a.id);
    } else
      await c.query("UPDATE applications SET verification_sid=$1 WHERE id=$2", [
        sid,
        a.id,
      ]);
  });
  res.json({ ok: true });
});
app.use(publicRoutes);
app.use("/api", async (req, res, next) => {
  const hash = sha(req.cookies.hr || "");
  const { rows } = await pool.query(
    "SELECT u.id,u.email FROM sessions s JOIN users u ON u.id=s.user_id WHERE token_hash=$1 AND expires>now()",
    [hash],
  );
  if (!rows.length) fail(401, "Sign in again.");
  req.user = rows[0];
  next();
});
intake.hrRoutes();
invites.routes({ app, publicRoutes, limits, one, id, log });
app.post("/api/logout", async (req, res) => {
  await pool.query("DELETE FROM sessions WHERE token_hash=$1", [
    sha(req.cookies.hr),
  ]);
  res.clearCookie("hr").json({ ok: true });
});
app.post("/api/applications", upload, apply);
app.get("/api/workspace", async (req, res) => {
  const jobs = (
    await pool.query(
      "SELECT j.*,t.state AS linkedin_status,t.task,t.posting FROM jobs j LEFT JOIN linkedin_tasks t ON t.job_id=j.id AND j.version=t.version ORDER BY j.id DESC",
    )
  ).rows;
  const people = (
    await pool.query(`SELECT a.id,coalesce(nullif(a.name,''),c.email) AS name,ri.state AS import_status,a.job_id,j.title AS role,a.source,a.phone,a.consent_at,a.recording_consent,a.verified_at,a.resume_until::text,a.application_until::text,exists(select 1 from resumes where application_id=a.id) as has_resume,a.stage,a.notes,c.email,
 to_char(a.created_at AT TIME ZONE 'Asia/Kolkata','YYYY-MM-DD') AS date,
 v.expires AS invite_expires,v.delivery AS invite_delivery,
 CASE WHEN v.used_at IS NOT NULL THEN CASE WHEN vc.status='failed' THEN 'interview failed' ELSE coalesce(vc.status,'incomplete') END
 WHEN v.revoked_at IS NOT NULL THEN 'revoked'
 WHEN v.expires<=now() THEN 'expired'
 WHEN v.job_version<>j.version OR j.status='archived' OR a.stage>=3 THEN 'inactive'
 WHEN v.delivery='sending' AND v.created_at<now()-interval '1 minute' THEN 'unconfirmed'
 ELSE v.delivery END AS invitation,
 i.starts_at,i.mode AS type,i.link,s.result
 FROM applications a JOIN candidates c ON a.candidate_id=c.id JOIN jobs j ON j.id=a.job_id
 LEFT JOIN resume_imports ri ON ri.application_id=a.id
 LEFT JOIN LATERAL (SELECT * FROM interview_invites WHERE application_id=a.id ORDER BY created_at DESC LIMIT 1) v ON true
 LEFT JOIN calls vc ON vc.id=v.call_id
 LEFT JOIN interviews i ON i.application_id=a.id AND i.cancelled_at IS NULL
 LEFT JOIN candidate_scores s ON s.application_id=a.id AND s.job_version=j.version ORDER BY a.id DESC`)
  ).rows;
  const metrics =
    await one(`SELECT (SELECT count(*)::int FROM jobs WHERE status='published') AS jobs,
 count(*)::int AS applications,
 count(distinct candidate_id) FILTER(WHERE stage=1)::int AS shortlisted,
 (SELECT count(DISTINCT x.candidate_id)::int FROM applications x JOIN jobs j ON j.id=x.job_id JOIN candidate_scores s ON s.application_id=x.id AND s.job_version=j.version) AS scored,
 (SELECT coalesce(sum(pending_screenings),0)::int FROM recruitment_stats) AS pending,
 (SELECT count(*)::int FROM calls WHERE channel='twilio' AND status='done') AS completed,
 (SELECT count(*)::int FROM calls WHERE channel='twilio' AND status NOT IN ('failed','done')) AS waiting,
 (SELECT count(*)::int FROM interviews WHERE cancelled_at IS NULL AND starts_at>now()) AS scheduled,
 count(distinct candidate_id)::int AS candidates,count(*) FILTER(WHERE stage=4)::int AS hires FROM applications`);
  res.json({
    jobs,
    people,
    profile: req.user.email,
    metrics,
    integrations: { ...integrations(), invitations: invites.ready() },
  });
});
const jobSchema = z.object({
  title: field,
  experience: z.string().trim().min(1).max(600).optional().default(""),
  qualifications: z.string().trim().max(800).default(""),
  questions: z.array(z.string().trim().min(3).max(400)).max(10).default([]),
  location: field,
  employment: field,
  department: field,
  description: z.string().trim().min(1).max(8000),
  skills: z
    .array(field)
    .min(1)
    .max(30)
    .refine((a) => new Set(a.map((x) => x.toLowerCase())).size === a.length),
});
async function saveJob(req, res) {
  const j = jobSchema.parse(req.body);
  const args = [
    j.title,
    j.department,
    j.location,
    j.employment,
    j.description,
    j.skills,
    j.experience,
    j.qualifications,
    j.questions,
  ];
  const job = await transaction(async (c) => {
    const row = req.params.id
      ? await one(
          `UPDATE jobs SET title=$1,department=$2,location=$3,employment=$4,description=$5,skills=$6,experience=$7,qualifications=$8,questions=$9,version=version+1,status='draft' WHERE id=$10 AND status!='archived' AND version=$11 RETURNING *`,
          [...args, id.parse(req.params.id), id.parse(req.body.version)],
          c,
        )
      : await one(
          "INSERT INTO jobs(title,department,location,employment,description,skills,experience,qualifications,questions) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *",
          args,
          c,
        );
    await log(
      c,
      req.user.id,
      req.params.id ? "Job edited and returned to draft" : "Job created",
      row.id,
    );
    return row;
  });
  res.json(job);
}
app.post("/api/jobs", saveJob);
app.put("/api/jobs/:id", saveJob);
app.patch("/api/jobs/:id", async (req, res) => {
  const status = z
    .enum(["approved", "published", "archived"])
    .parse(req.body.status);
  const allowed = {
    approved: ["draft"],
    published: ["approved"],
    archived: ["draft", "approved", "published"],
  };
  const job = await transaction(async (c) => {
    const row = await one(
      "UPDATE jobs SET status=$1 WHERE id=$2 AND status=ANY($3) AND version=$4 RETURNING *",
      [
        status,
        id.parse(req.params.id),
        allowed[status],
        id.parse(req.body.version),
      ],
      c,
    );
    await log(c, req.user.id, "Job " + status, row.id);
    return row;
  });
  res.json(job);
});
app.get("/api/resumes/:id/text", async (req, res) => {
  const target = id.parse(req.params.id);
  const result = await one(
    "SELECT extracted,j.skills FROM resumes r JOIN applications a ON a.id=r.application_id JOIN jobs j ON j.id=a.job_id WHERE application_id=$1",
    [target],
  );
  await log(pool, req.user.id, "Resume text viewed", target);
  res.json({
    extracted: result.extracted,
    sections: require("./extract")(result.extracted, result.skills),
  });
});
app.get("/api/resumes/:id", async (req, res) => {
  const target = id.parse(req.params.id);
  const r = await one(
    "SELECT kind,contents FROM resumes WHERE application_id=$1",
    [target],
  );
  await log(pool, req.user.id, "Resume downloaded", target);
  res.attachment("resume-" + target + "." + r.kind).send(r.contents);
});
app.patch("/api/applications/:id", async (req, res) => {
  const target = id.parse(req.params.id);
  const data = z
    .object({
      stage: z.number().int().min(0).max(5),
      notes: z.string().max(5000),
      reviewed: z.literal(true),
    })
    .parse(req.body);
  await transaction(async (c) => {
    const previous = await one(
      "SELECT stage FROM applications WHERE id=$1 FOR UPDATE",
      [target],
      c,
    );
    if (data.stage >= 3)
      await c.query(
        "UPDATE interview_invites SET revoked_at=now() WHERE application_id=$1 AND used_at IS NULL AND revoked_at IS NULL",
        [target],
      );
    if (data.stage === 1 && previous.stage !== 1)
      await automation.enqueue(c, "candidate_shortlisted", target);
    await one(
      "UPDATE applications SET stage=$1,notes=$2,reviewed_by=$3 WHERE id=$4 RETURNING id",
      [data.stage, data.notes, req.user.id, target],
      c,
    );
    await log(
      c,
      req.user.id,
      "HR reviewed application, stage " + data.stage,
      target,
    );
  });
  res.json({ ok: true });
});
app.post("/api/applications/:id/score", limits(30), async (req, res) => {
  const target = id.parse(req.params.id);
  const input = await one(
    "SELECT j.*,r.extracted FROM applications a JOIN jobs j ON j.id=a.job_id JOIN resumes r ON r.application_id=a.id WHERE a.id=$1",
    [target],
  );
  const result = await providers.scoreResume(input);
  await transaction(async (c) => {
    await one("SELECT 1 FROM applications WHERE id=$1 FOR UPDATE", [target], c);
    await one(
      "SELECT 1 FROM resumes WHERE application_id=$1 FOR SHARE",
      [target],
      c,
    );
    const saved = await c.query(
      "INSERT INTO candidate_scores VALUES($1,$2,$3,$4,now()) ON CONFLICT(application_id,job_version) DO UPDATE SET result=excluded.result,model=excluded.model,created_at=now() WHERE excluded.model <> 'rules-v1' OR candidate_scores.model='rules-v1'",
      [target, input.version, result, result.provider === "Rule-based" ? "rules-v1" : providers.aiSettings().model],
    );
    if (!saved.rowCount)
      providers.fail(409, "Gemini temporarily unavailable. Existing evaluation retained.");
    await automation.enqueue(c, "resume_evaluated", target);
    await log(c, req.user.id, "Resume evidence extracted", target);
  });
  res.json(result);
});

app.put("/api/applications/:id/interview", async (req, res) => {
  const target = id.parse(req.params.id);
  const data = z
    .object({
      starts: z.iso.datetime(),
      mode: z.enum(["Video", "Phone", "In person"]),
      link: z.union([z.literal(""), z.url({ protocol: /^https$/ }).max(1500)]),
    })
    .parse(req.body);
  if (
    Date.parse(data.starts) <= Date.now() ||
    (data.mode === "Video" && !data.link)
  )
    fail(400, "Use a future time and include an HTTPS link for video.");
  await transaction(async (c) => {
    await one(
      "SELECT id FROM applications WHERE id=$1 FOR UPDATE",
      [target],
      c,
    );
    await c.query(
      `INSERT INTO interviews(application_id,starts_at,mode,link) VALUES($1,$2,$3,$4)
 ON CONFLICT(application_id) WHERE cancelled_at IS NULL DO UPDATE SET starts_at=excluded.starts_at,mode=excluded.mode,link=excluded.link`,
      [target, data.starts, data.mode, data.link],
    );
    await automation.enqueue(c, "interview_scheduled", target);
    await log(
      c,
      req.user.id,
      "Interview scheduled or edited for application",
      target,
    );
  });
  res.json({ ok: true });
});
app.delete("/api/applications/:id/interview", async (req, res) => {
  const target = id.parse(req.params.id);
  await transaction(async (c) => {
    await one(
      "UPDATE interviews SET cancelled_at=now() WHERE application_id=$1 AND cancelled_at IS NULL RETURNING id",
      [target],
      c,
    );
    await log(c, req.user.id, "Interview cancelled for application", target);
  });
  res.json({ ok: true });
});
app.delete("/api/applications/:id/consent", async (req, res) => {
  const target = id.parse(req.params.id);
  await transaction(async (c) => {
    await one(
      "UPDATE applications SET consent_at=NULL,recording_consent=NULL,verification_hash=NULL,verification_sid=NULL WHERE id=$1 RETURNING id",
      [target],
      c,
    );
    await log(
      c,
      req.user.id,
      "Phone consent withdrawn for application",
      target,
    );
  });
  res.json({ ok: true });
});
app.post("/api/applications/:id/calls", limits(5), async (req, res) => {
  const target = id.parse(req.params.id);
  if (req.body.authorized !== true)
    fail(403, "Confirm authorization and verify the number.");
  const { phone, callId, job } = await transaction(async (c) => {
    const a = await one(
      "SELECT a.phone,a.consent_at,a.verified_at,a.recording_consent,j.title,j.description,j.skills,j.experience,j.qualifications,j.questions,j.status FROM applications a JOIN jobs j ON j.id=a.job_id WHERE a.id=$1 FOR UPDATE",
      [target],
      c,
    );
    if (!a.consent_at) fail(403, "No calling consent.");
    if (!integrations().calling)
      fail(503, "Calling disabled or missing credentials.");
    if (!a.verified_at || !a.recording_consent)
      fail(403, "Phone verification and recording consent required.");
    if (!a.questions.length || a.status !== "published")
      fail(409, "Publish a job with screening questions first.");
    const {
      title,
      description,
      skills,
      experience,
      qualifications,
      questions,
    } = a;
    const job = {
      title,
      description,
      skills,
      experience,
      qualifications,
      questions,
    };
    const call = await one(
      "INSERT INTO calls(application_id,status,requirements) VALUES($1,'pending',$2) RETURNING id",
      [target, job],
      c,
    );
    await log(c, req.user.id, "HR authorized call", call.id);
    return { phone: a.phone, callId: call.id, job };
  });
  try {
    const r = await providers.call(phone, job);
    await pool.query(
      "UPDATE calls SET conversation=$1,sid=$2,status='submitted' WHERE id=$3",
      [r.conversation_id, r.callSid, callId],
    );
    res.json({ ok: true });
  } catch (err) {
    await pool.query("UPDATE calls SET status='unconfirmed' WHERE id=$1", [
      callId,
    ]);
    throw err;
  }
});
app.get("/api/calls", async (req, res) =>
  res.json(
    (
      await pool.query(
        "SELECT calls.*,a.name,a.recording_consent FROM calls JOIN applications a ON a.id=application_id WHERE calls.status!='issued' ORDER BY calls.id DESC",
      )
    ).rows,
  ),
);
require("./operations")({ app, one, log, id, limits });
app.get("/api/n8n", limits(60), async (req, res) =>
  res.json(await automation.status()),
);
app.get("/api/activity", async (req, res) =>
  res.json(
    (
      await pool.query(
        "SELECT l.*,u.email FROM activity_logs l LEFT JOIN users u ON u.id=l.user_id ORDER BY l.id DESC LIMIT 250",
      )
    ).rows,
  ),
);
app.get(["/api/reports", "/api/reports.csv"], async (req, res) => {
  const { rows } = await pool.query(
    "SELECT * FROM recruitment_stats ORDER BY id DESC",
  );
  if (!req.path.endsWith(".csv")) return res.json(rows);
  const cell = (x) =>
    '"' +
    String(x)
      .replace(/^([\s]*[=+@-])/, "'$1")
      .replaceAll('"', '""') +
    '"';
  await log(pool, req.user.id, "Report exported", req.user.id);
  res
    .attachment("recruitment.csv")
    .send(
      [
        rows.length
          ? Object.keys(rows[0]).join(",")
          : "id,title,status,applications,shortlisted,interviews,hired,declined,scored,pending_screenings,reviewed,scheduled,completed_calls,pending_calls,failed_calls,evaluated_calls,browser_completed,browser_pending,browser_failed,browser_evaluated",
        ...rows.map((row) => Object.values(row).map(cell).join(",")),
      ].join("\r\n"),
    );
});
app.use((req, res) => res.status(404).json({ error: "Unknown endpoint." }));
app.use((err, req, res, next) => {
  if (err instanceof z.ZodError)
    return res.status(400).json({
      error: "Invalid " + (err.issues[0].path.join(".") || "input") + ".",
    });
  if (err instanceof multer.MulterError)
    return res.status(400).json({ error: "Upload one resume up to 5 MB." });
  if (err.code === "23505")
    return res
      .status(409)
      .json({ error: "Duplicate application or active call." });
  if (err.public || err.status === 422)
    return res.status(err.status).json({ error: err.message });
  if ([400, 413].includes(err.status))
    return res.status(err.status).json({ error: "Invalid request." });
  console.error("Request failed", err.code || err.name);
  res
    .status(500)
    .json({ error: "Service unavailable. Check database and migrations." });
});
if (require.main === module)
  app.listen(process.env.PORT || 5000, "127.0.0.1", () => {
    automation.start();
    intake.start();
    console.log("RecruitAI API listening");
  });
module.exports = app;
