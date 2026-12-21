const assert = require("node:assert/strict");
const { randomBytes } = require("node:crypto");
const { evaluateNext } = require("./intake");
const flow = JSON.parse(JSON.stringify(require("../recruitai-resume-collection.json"))
  .replaceAll("Label_REPLACE_ME", "Label_FICTIONAL"));
module.exports = async function ({ api, pool, env, job, pdf, Zip }) {
  const before = { ...env },
    transport = global.fetch;
  Object.assign(env, {
    RESUME_LABEL_ID: "Label_FICTIONAL",
    RESUME_IMPORT_SECRET: randomBytes(32).toString("hex"),
    AI_PROVIDER: "gemini",
    GEMINI_API_KEY: "offline",
    GEMINI_MODEL: "gemini-test",
  });
  const settings = {
    enabled: true,
    evaluate: true,
    mailbox: "jobs@example.org",
  };
  const submit = async (data, key = env.RESUME_IMPORT_SECRET, status = 200) => {
    const r = await transport(env.APP_ORIGIN + "/api/imports/resumes", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-RecruitAI-Import": key,
      },
      body: JSON.stringify(data),
    });
    assert.equal(r.status, status);
    return (await r.json()).state;
  };
  const zip = new Zip();
  const lines = [
    "Name: Casey Example",
    "Email: casey@example.org",
    "Phone: +12025550127",
    "Skills: SQL",
    "Education: BSc",
    "Experience: Built APIs using SQL for two years",
  ];
  zip.addFile(
    "word/document.xml",
    Buffer.from(
      '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>' +
        lines
          .map((l) => "<w:p><w:r><w:t>" + l + "</w:t></w:r></w:p>")
          .join("") +
        "</w:body></w:document>",
    ),
  );
  const docx = zip.toBuffer();
  const subject = "RecruitAI Application #" + job;
  const sender = "casey@example.org";
  const [trigger, guard, , split] = flow.nodes;
  assert.equal(flow.active, false);
  assert.match(trigger.parameters.filters.q, /label:RecruitAI-Applications/);
  const code = new (Object.getPrototypeOf(async () => {}).constructor)(
    "$input",
    "$execution",
    "$",
    split.parameters.jsCode,
  );
  const mail = {
    json: {
      id: "fictional_01",
      labelIds: ["Label_FICTIONAL"],
      subject,
      from: { value: [{ address: sender, name: "Casey" }] },
      html: "private email content",
    },
    binary: {
      resume_0: { fileName: "casey.docx" },
      banner: { fileName: "signature.png" },
    },
  };
  const run = (items, mode = "production") =>
    code.call(
      { helpers: { getBinaryDataBuffer: async () => docx } },
      { all: () => items },
      { mode, id: "7001" },
      () => ({
        all: () =>
          items.map(({ json }) => ({
            json: { id: json.id, receivedAt: Date.now() },
          })),
      }),
    );
  assert.deepEqual(await run([mail], "manual"), []);
  assert.deepEqual(
    await run([{ ...mail, json: { subject: "Unrelated" } }]),
    [],
  );
  const filter = new (Object.getPrototypeOf(async () => {}).constructor)(
    "$input",
    "$execution",
    guard.parameters.jsCode,
  );
  const meta = {
    id: "fictional_01",
    Subject: subject,
    internalDate: String(Date.now()),
    labels: [{ id: "Label_FICTIONAL", name: "RecruitAI-Applications" }],
  };
  assert.deepEqual(
    await filter({ all: () => [{ json: meta }] }, { mode: "test" }),
    [],
  );
  assert.deepEqual(await run([mail], "test"), []);
  const rejected = [
    "RecruitAI Application",
    "Re: " + subject,
    subject + " #2",
    "RecruitAI Application #0",
    subject + " extra",
  ];
  const group = [
    meta,
    { ...meta, labels: [] },
    ...rejected.map((Subject) => ({ ...meta, Subject })),
  ];
  assert.equal(
    (
      await filter(
        { all: () => group.map((json) => ({ json })) },
        { mode: "production" },
      )
    ).length,
    1,
  );
  assert.deepEqual(
    await run([{ ...mail, json: { ...mail.json, labelIds: [] } }]),
    [],
  );
  for (const subject of rejected)
    assert.deepEqual(
      await run([{ ...mail, json: { ...mail.json, subject } }]),
      [],
    );
  const items = await run([mail]);
  assert.equal(items.length, 1);
  const data = items[0].json;
  assert.ok(!JSON.stringify(data).includes("private email content"));
  let live = false;
  let requests = 0,
    unavailable = false;
  global.fetch = async (url, opts) => {
    if (String(url).startsWith(env.APP_ORIGIN + "/"))
      return transport(url, opts);
    if (String(url).endsWith("/webhook/recruitai-collection-ready"))
      return Response.json({ labelId: live ? "Label_FICTIONAL" : null });
    assert.equal(new URL(url).hostname, "generativelanguage.googleapis.com");
    requests++;
    if (unavailable) return new Response("", { status: 429 });
    assert.doesNotMatch(opts.body, /Casey|12025550127|example.org|Built APIs/i);
    const signals = JSON.parse(JSON.parse(opts.body).contents[0].parts[1].text);
    return Response.json({
      candidates: [
        {
          finishReason: "STOP",
          content: {
            parts: [
              {
                text: JSON.stringify({
                  items: signals.map(({ index, options }) => ({
                    index,
                    option: options.length ? 1 : 0,
                    level: options.length ? 1 : 0,
                  })),
                }),
              },
            ],
          },
        },
      ],
    });
  };
  try {
    await submit(data, "wrong", 401);
    await submit(data, undefined, 403);
    await api("intake", "PUT", settings);
    assert.equal((await api("public/jobs/" + job)).mailbox, null);
    live = true;
    await submit({ ...data, labelId: "other" }, undefined, 400);
    await submit({ ...data, subject: subject + " #2" }, undefined, 400);
    assert.equal((await api("public/jobs/" + job)).mailbox, settings.mailbox);
    assert.equal(
      await submit({ ...data, receivedAt: Date.now() - 86400000 }),
      "ignored",
    );
    data.receivedAt = Date.now();
    assert.equal(
      await submit({
        ...data,
        messageId: "fictional_mismatch",
        sender: "forwarder@example.org",
      }),
      "review",
    );
    const held = (await api("intake")).review[0];
    assert.deepEqual(held.reasons, ["Sender and resume email differ"]);
    assert.equal(await evaluateNext(), false);
    assert.equal(requests, 0);
    await api("intake/" + held.import_id, "POST", { dismiss: true });
    const results = await Promise.all([submit(data), submit(data)]);
    assert.deepEqual(results.sort(), ["duplicate", "queued"]);
    assert.equal(
      await submit({
        ...data,
        messageId: "different_mail",
      }),
      "duplicate",
    );
    const file = {
      ...data,
      messageId: "fictional_02",
      filename: "test.pdf",
      content: pdf().toString("base64"),
    };
    assert.equal(await submit(file), "duplicate");
    const stop = require("./server").locals.startResumeWorker();
    try {
      for (let i = 0; i < 100; i++) {
        if (
          (
            await pool.query(
              "SELECT state FROM resume_imports WHERE message_id=$1",
              [data.messageId],
            )
          ).rows[0].state === "evaluated"
        )
          break;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
    } finally {
      stop();
    }
    const person = (await api("workspace")).people.find(
      (p) => p.email === sender,
    );
    assert.equal(person.source, "Email");
    assert.equal(person.name, "Casey Example");
    assert.equal(person.phone, "+12025550127");
    assert.equal(person.stage, 0);
    assert.equal(person.consent_at, null);
    assert.equal(person.import_status, "evaluated");
    assert.equal(person.result.provider, "Gemini");
    assert.ok(
      person.result.score > 0 && person.result.evidence.some((e) => e.quote),
    );
    const { sections } = await api("resumes/" + person.id + "/text");
    assert.ok(
      sections.education.includes("BSc") &&
        sections.skills.includes("SQL") &&
        sections.experience.length,
    );
    assert.equal(requests, 1);
    assert.equal(
      await submit({
        ...file,
        messageId: "ambiguous_mail",
        sender: "review@example.org",
        multiple: true,
      }),
      "review",
    );
    const info = await api("intake");
    const pending = info.review[0];
    assert.ok(pending.reasons.includes("Multiple documents or senders"));
    assert.equal(info.recent[0].execution_id, "7001");
    const route = "intake/" + pending.import_id;
    assert.match((await api(route)).extracted, /SQL/);
    assert.equal(
      (await api(route, "POST", { job, email: pending.sender })).state,
      "queued",
    );
    await api("intake", "PUT", { ...settings, evaluate: false });
    assert.equal(await evaluateNext(), false);
    await api("intake", "PUT", settings);
    unavailable = true;
    for (let n = 0; n < 3; n++) {
      await pool.query(
        "UPDATE resume_imports SET due=now() WHERE state='queued'",
      );
      assert.equal(await evaluateNext(), true);
      const { rows: [attempt] } = await pool.query(
        "SELECT state, attempts, due FROM resume_imports WHERE id=$1",
        [pending.import_id],
      );
      assert.equal(attempt.attempts, n + 1);
      assert.equal(attempt.state, n < 2 ? "queued" : "evaluated");
      assert.equal(Boolean(attempt.due), n < 2);
    }
    const { rows: [fallback] } = await pool.query(
      "SELECT s.model,s.result,a.stage FROM resume_imports i JOIN applications a ON a.id=i.application_id JOIN candidate_scores s ON s.application_id=a.id WHERE i.id=$1",
      [pending.import_id],
    );
    assert.equal(fallback.model, "rules-v1");
    assert.equal(fallback.result.provider, "Rule-based");
    assert.equal(fallback.stage, 0);
    assert.equal(
      await submit({ ...file, messageId: "wrong_pdf", content: "QUJD" }),
      "failed",
    );
    assert.equal(
      await submit({
        ...data,
        messageId: "big_doc",
        content: Buffer.alloc(5242881).toString("base64"),
      }),
      "failed",
    );
    assert.equal(
      await submit({
        ...data,
        messageId: "closed_job",
        subject: "RecruitAI Application #999999",
      }),
      "review",
    );
    const last = (await api("intake")).review[0];
    assert.ok(last.reasons.includes("Job is not published"));
    assert.equal(
      (await api("intake/" + last.import_id, "POST", { dismiss: true })).state,
      "dismissed",
    );
    await api("intake", "PUT", {
      ...settings,
      enabled: false,
      evaluate: false,
    });
    await submit(data, undefined, 403);
    const log = (await api("activity")).map((r) => r.action).join(" ");
    for (const term of [
      "duplicate",
      "failed",
      "Gemini error, retry queued",
      "Rule-based evaluation completed",
      "imported",
      "needs HR review",
    ])
      assert.ok(log.includes(term));
    console.log(
      "Email import, concurrent duplicates, review, PDF/DOCX, Gemini privacy, scoring and retries passed",
    );
  } finally {
    global.fetch = transport;
    if (!before.RESUME_LABEL_ID) delete env.RESUME_LABEL_ID;
    Object.assign(env, before);
  }
};
