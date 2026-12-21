const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
require("dotenv").config({ quiet: true });
const env = process.env;
if (
  !env.TEST_DATABASE_URL ||
  new URL(env.TEST_DATABASE_URL).pathname !== "/recruitai_test"
)
  throw Error("Set TEST_DATABASE_URL ending in /recruitai_test");
const schema = "test_" + crypto.randomBytes(10).toString("hex");
const url = new URL(env.TEST_DATABASE_URL);
url.searchParams.set("options", "-c search_path=" + schema);
Object.assign(env, {
  DATABASE_URL: url.href,
  N8N_ENABLED: "true",
  HR_EMAIL: "hr@example.org",
  HR_PASSWORD: crypto.randomUUID(),
  CALLS_ENABLED: "false",
  TWILIO_ACCOUNT_SID: "",
  RECORDINGS_ENABLED: "false",
  LINKEDIN_ENABLED: "false",
  NODE_ENV: "test",
  AI_PROVIDER: "grok",
  GEMINI_API_KEY: "",
  XAI_API_KEY: "",
  ELEVENLABS_API_KEY: "",
});
const { pool, migrate, createHR } = require("./db");
const app = require("./server");
const Zip = require("adm-zip");
function docx() {
  const zip = new Zip();
  zip.addFile(
    "word/document.xml",
    Buffer.from(
      '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>PostgreSQL developer</w:t></w:r></w:p></w:body></w:document>',
    ),
  );
  return zip.toBuffer();
}
function pdf() {
  const stream = "BT /F1 12 Tf 50 500 Td (SQL developer) Tj ET";
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    "<< /Length " + stream.length + " >>\nstream\n" + stream + "\nendstream",
  ];
  let s = "%PDF-1.4\n",
    xref = "xref\n0 6\n0000000000 65535 f \n";
  objects.forEach((obj, i) => {
    xref += String(s.length).padStart(10, "0") + " 00000 n \n";
    s += i + 1 + " 0 obj\n" + obj + "\nendobj\n";
  });
  return Buffer.from(
    s +
      xref +
      "trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n" +
      s.length +
      "\n%%EOF",
  );
}
test("isolated PostgreSQL recruitment workflow", async (t) => {
  await pool.query("CREATE SCHEMA " + schema);
  const express = require("express");
  const site = express();
  site.use(express.static("../frontend/dist"));
  site.get(["/apply/:id", "/interview"], (req, res) =>
    res.sendFile(require("node:path").resolve("../frontend/dist/index.html")),
  );
  site.use(app);
  const server = site.listen(0, "127.0.0.1");
  await require("node:events").once(server, "listening");
  env.APP_ORIGIN = "http://127.0.0.1:" + server.address().port;
  t.after(async () => {
    server.close();
    await pool.query("DROP SCHEMA " + schema + " CASCADE");
    await pool.end();
  });
  await migrate();
  await migrate();
  await createHR();
  let cookie = "";
  async function api(path, method = "GET", body, code = 200) {
    const form = body instanceof FormData;
    const r = await fetch(
      "http://127.0.0.1:" + server.address().port + "/api/" + path,
      {
        method,
        headers: {
          cookie,
          origin: env.APP_ORIGIN || "http://localhost:5173",
          ...(!form && { "Content-Type": "application/json" }),
        },
        body: form ? body : JSON.stringify(body),
      },
    );
    if (r.headers.has("set-cookie"))
      cookie = r.headers.get("set-cookie").split(";")[0];
    const data = await r.text();
    assert.equal(r.status, code, path + " " + data.slice(0, 100));
    return r.headers.get("content-type").includes("json")
      ? JSON.parse(data)
      : data;
  }
  await api("health");
  await api("applications/1/voice", "POST", { consent: true }, 401);
  await api("workspace", "GET", undefined, 401);
  await api("login", "POST", {
    email: env.HR_EMAIL,
    password: env.HR_PASSWORD,
  });
  assert.equal((await api("workspace")).people.length, 0);
  const job = {
    title: "Developer",
    department: "Engineering",
    description: "Build APIs",
    skills: ["SQL"],
    experience: "Two years building APIs",
    qualifications: "Database certification",
    questions: ["How did you build an API?"],
    location: "Remote",
    employment: "Full time",
  };
  await api("jobs", "POST", {}, 400);
  const j = await api("jobs", "POST", job);
  const updated = await api("jobs/" + j.id, "PUT", {
    ...j,
    title: "API developer",
  });
  await api("jobs/" + j.id, "PATCH", {
    version: updated.version,
    status: "approved",
  });
  await api("public/jobs/" + j.id, "GET", undefined, 404);
  function form(
    job,
    bytes,
    filename = "resume.docx",
    email = "Test@example.org",
  ) {
    const f = new FormData();
    for (const [k, v] of Object.entries({
      job,
      name: "Applicant",
      email,
      phone: "+12025550123",
      consent: "on",
    }))
      f.set(k, v);
    f.set("resume", new Blob([bytes]), filename);
    return f;
  }
  const resume = docx();
  await api("public/applications", "POST", form(j.id, resume), 404);
  await api("applications", "POST", form(j.id, "bad"), 422);
  await api("applications", "POST", form(j.id, resume), 201);
  await api(
    "applications",
    "POST",
    form(j.id, resume, "a.docx", "another@example.org"),
    409,
  );
  await api(
    "applications",
    "POST",
    form(j.id, pdf(), "a.pdf", "test@example.org"),
    409,
  );
  const other = await api("jobs", "POST", job);
  await api("applications", "POST", form(other.id, pdf(), "a.pdf"), 201);
  const ws = await api("workspace");
  assert.equal(ws.metrics.candidates, 1);
  assert.equal(ws.people.length, 2);
  assert.ok(
    (await pool.query("SELECT extracted FROM resumes")).rows.every((r) =>
      r.extracted.includes("SQL"),
    ),
  );
  const a = ws.people[0].id,
    path = "applications/" + a;
  await api("resumes/" + a);
  assert.match((await api("resumes/" + a + "/text")).extracted, /SQL/);
  await pool.query("UPDATE applications SET consent_at=now() WHERE id=$1", [a]);
  await api(path + "/calls", "POST", { authorized: true }, 503);
  await api(path + "/consent", "DELETE");
  assert.equal((await api("calls")).length, 0);
  await api(path + "/score", "POST", {}, 503);
  await api(path + "/calls", "POST", { authorized: true }, 403);
  await api(path, "PATCH", { stage: 1, notes: "" }, 400);
  await api(path, "PATCH", { stage: 1, notes: "Reviewed", reviewed: true });
  const meeting = {
    starts: new Date(Date.now() + 86400000).toISOString(),
    mode: "Video",
    link: "https://example.org/meeting",
  };
  await api(path + "/interview", "PUT", meeting);
  await api(path + "/interview", "PUT", { ...meeting, mode: "Phone" });
  assert.equal((await api("workspace")).people[0].type, "Phone");
  assert.equal((await api("workspace")).metrics.scheduled, 1);
  await api(path + "/interview", "DELETE");
  assert.equal((await api("workspace")).people[0].starts_at, null);
  assert.equal((await api("reports"))[0].shortlisted, "1");
  assert.match(await api("reports.csv"), /Developer/);
  await api("jobs/" + j.id, "PATCH", {
    version: updated.version,
    status: "archived",
  });
  const publicJob = await api("jobs", "POST", job);
  const jobPath = "jobs/" + publicJob.id;
  const version = publicJob.version;
  await api(jobPath, "PATCH", { version, status: "approved" });
  await api(jobPath, "PATCH", { version, status: "published" });
  await api(jobPath + "/linkedin", "POST", { version, authorized: true }, 503);
  const savedCookie = cookie;
  cookie = "";
  const details = await api("public/" + jobPath);
  assert.equal(details.experience, job.experience);
  assert.equal(details.questions, undefined);
  const submitted = form(
    publicJob.id,
    resume,
    "resume.docx",
    "public@example.org",
  );
  submitted.set("recording", "on");
  const receipt = await api("public/applications", "POST", submitted, 201);
  assert.equal(receipt.token, null);
  await api("public/applications", "POST", submitted, 409);
  await api("public/verify", "POST", { token: "x".repeat(64) }, 503);
  await api("workspace", "GET", undefined, 401);
  cookie = savedCookie;
  const fresh = await api("workspace");
  const applicant = fresh.people[0];
  assert.equal(applicant.source, "Public");
  assert.ok(
    applicant.consent_at &&
      applicant.recording_consent &&
      !applicant.verified_at,
  );
  assert.equal(fresh.metrics.applications, 3);
  assert.equal(fresh.metrics.shortlisted, 1);
  assert.equal(fresh.metrics.jobs, 1);
  assert.equal(fresh.metrics.pending, 2);
  assert.equal(fresh.metrics.scored, 0);
  env.AI_PROVIDER = "gemini";
  const ai = (await api("workspace")).integrations.ai;
  assert.deepEqual(ai, { name: "Gemini", configured: false });
  await api("applications/" + applicant.id + "/score", "POST", {}, 503);
  assert.equal(
    (await pool.query("SELECT 1 FROM candidate_scores")).rowCount,
    0,
  );
  env.AI_PROVIDER = "grok";
  const doc = await api("resumes/" + applicant.id + "/text");
  assert.match(doc.extracted, /SQL/);
  const sections = require("./extract")(
    "Skills: SQL, React\nEducation: BSc\nWork Experience: API developer\nCertifications: SQL certificate",
  );
  assert.deepEqual(sections, {
    skills: ["SQL", "React"],
    education: ["BSc"],
    experience: ["API developer"],
    qualifications: ["SQL certificate"],
  });
  await require("./voice-check")({
    api,
    target: applicant.id,
    job: publicJob.id,
    env,
  });

  const providers = require("./providers");
  const original = providers.scoreResume;
  try {
    providers.scoreResume = async () => ({ evidence: "Fictional SQL" });
    await api(path + "/score", "POST", {});
  } finally {
    providers.scoreResume = original;
  }
  await api(path, "PATCH", {
    stage: 1,
    notes: "Reviewed again",
    reviewed: true,
  });

  await require("./invitation-check")({
    api,
    env,
    pool,
    target: a,
    anonymous: async (work) => {
      const saved = cookie;
      cookie = "";
      try {
        await work();
      } finally {
        cookie = saved;
      }
    },
  });
  const automation = require("./n8n");
  const routes = require("../recruitai-n8n.json").nodes.slice(2);
  const transport = global.fetch;
  const live = env.TEST_N8N_LIVE === "1";
  if (!live) {
    env.N8N_WEBHOOK_SECRET = "a".repeat(64);
    env.N8N_WEBHOOK_URL = "http://127.0.0.1:5678/webhook/recruitai-events";
  }
  try {
    global.fetch = async () => new Response("", { status: 503 });
    assert.equal(await automation.deliver(), true);
    assert.equal(
      (
        await pool.query(
          "UPDATE recruitment_events SET due=now() WHERE last_error='HTTP 503'",
        )
      ).rowCount,
      1,
    );
    global.fetch = async (url, opts) => {
      if (url !== env.N8N_WEBHOOK_URL) return transport(url, opts);
      const body = JSON.parse(opts.body);
      assert.deepEqual(Object.keys(body), ["event", "eventId"]);
      if (live) return transport(url, opts);
      const route = routes.find(
        (r) => r.parameters.assignments.assignments[0].value === body.event,
      );
      return Response.json({
        ...body,
        executionId: "1",
        message: route.parameters.assignments.assignments[3].value,
      });
    };
    assert.equal((await api("n8n")).state, "Connected");
    while (await automation.deliver()) {}
    const events = (await pool.query("SELECT * FROM recruitment_events")).rows;
    assert.equal(new Set(events.map((r) => r.event)).size, 5);
    assert.equal(
      events.filter((r) => r.event === "candidate_shortlisted").length,
      1,
    );
    assert.ok(events.every((r) => r.delivered_at && r.execution_id));
    assert.equal(
      (await api("activity")).filter((r) => r.action.startsWith("n8n")).length,
      events.length,
    );
  } finally {
    global.fetch = transport;
  }
  if (env.BROWSER_TEST === "1" && !env.VOICE_ONLY)
    await require("./browser-check")({
      origin: env.APP_ORIGIN,
      job: publicJob.id,
      resume: pdf(),
    });
  const path2 = "applications/" + applicant.id;
  await api(path2 + "/calls", "POST", { authorized: true }, 503);
  await api("calls/1/recording", "GET", undefined, 503);
  await api(path2 + "/retention", "PUT", {
    resume: "2000-01-01",
    application: null,
  });
  await require("./retention").purge();
  await api("resumes/" + applicant.id, "GET", undefined, 404);
  await api(path2, "DELETE", { confirm: false }, 400);
  await api(path2, "DELETE", { confirm: true });
  assert.equal(
    (
      await pool.query("SELECT * FROM candidates WHERE email=$1", [
        "public@example.org",
      ])
    ).rowCount,
    0,
  );
  await api("resumes/" + a, "DELETE", { confirm: true });
  // Exercise the full verification route with an offline Twilio transport.
  const validCode = String(crypto.randomInt(100000, 1000000));
  const realFetch = global.fetch;
  Object.assign(env, {
    TWILIO_DISABLED: "false",
    TWILIO_ACCOUNT_SID: "test",
    TWILIO_AUTH_TOKEN: "test",
    TWILIO_VERIFY_SERVICE_SID: "test",
  });
  global.fetch = (url, options) => {
    if (url.startsWith(env.APP_ORIGIN + "/")) return realFetch(url, options);
    assert.equal(new URL(url).hostname, "verify.twilio.com");
    return Response.json({
      sid: "test-session",
      to: "+12025550123",
      status: options.body.get("Code") === validCode ? "approved" : "pending",
    });
  };
  try {
    const next = form(
      publicJob.id,
      resume,
      "second.docx",
      "second@example.org",
    );
    next.set("recording", "on");
    const { token } = await api("public/applications", "POST", next, 201);
    assert.ok(token);
    await api("public/verify", "POST", { token });
    await api("public/verify", "POST", { token, code: validCode === "888888" ? "777777" : "888888" }, 422);
    await api("public/verify", "POST", { token, code: validCode });
    await api("public/verify", "POST", { token, code: validCode }, 404);
    const verified = (await api("workspace")).people[0];
    assert.ok(verified.verified_at);
    await api("applications/" + verified.id + "/consent", "DELETE");
    await api(
      "applications/" + verified.id + "/calls",
      "POST",
      { authorized: true },
      403,
    );
  } finally {
    global.fetch = realFetch;
  }
  await require("./intake-check")({
    api,
    pool,
    env,
    job: publicJob.id,
    pdf,
    Zip,
  });
  await api(jobPath, "PATCH", { status: "archived", version });
  await api("public/" + jobPath, "GET", undefined, 404);
  assert.match(await api("reports.csv"), /completed_calls/);
  assert.ok((await api("activity")).length > 5);
  await api("logout", "POST", {});
  await api("resumes/" + a, "GET", undefined, 401);
});
