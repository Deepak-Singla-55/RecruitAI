const test = require("node:test");
const assert = require("node:assert/strict");
const providers = require("./providers");
const { evaluateInterview, mapAnswers } = require("./interview-evaluation");

test("voice retries a transient 503 once and keeps diagnostics free of provider text", async (t) => {
  process.env.GEMINI_API_KEY = "offline";
  const run = () => evaluateInterview(
    { skills: [], questions: ["Describe SQL"] },
    "agent: Describe SQL\nuser: I used SQL.",
    { name: "Gemini", model: "gemini-test" },
  );
  const events = [];
  const channel = require("node:diagnostics_channel").channel("recruitai.gemini");
  const record = event => events.push(event);
  channel.subscribe(record);
  t.after(() => channel.unsubscribe(record));
  let calls = 0;
  t.mock.method(global, "fetch", async () => {
    calls++;
    if (calls === 2) return Response.json({ candidates: [{
      finishReason: "STOP", content: { parts: [{ text: JSON.stringify({
        items: [{ index: 0, level: 2, option: 1 }],
      }) }] },
    }] });
    if (calls === 4) throw new DOMException("private", "TimeoutError");
    return Response.json({ error: { code: 503, status: "UNAVAILABLE", message: "private" } },
      { status: 503, headers: { "retry-after": calls === 1 ? "1" : "60" } });
  });
  assert.equal((await run()).evidence[0].quote, "I used SQL.");
  assert.deepEqual(events.map(e => e.http), [503, 200]);
  assert.equal(events[0].validation, "not reached");
  await assert.rejects(run(), /HTTP 503, UNAVAILABLE/);
  await assert.rejects(run(), /timed out/);
  assert.equal(calls, 4);
  assert.doesNotMatch(JSON.stringify(events), /private|offline|SQL/);
});

test("voice answers stay with the original prompt even when reordered or skipped", async (t) => {
  process.env.GEMINI_API_KEY = "offline";
  const questions = ["Describe SQL", "Describe Python", "Describe Docker", "Describe Go"];
  const transcript = [
    "agent: Welcome", "user: I developed Docker.", "agent: First, describe Python?",
    "user: I used SQL.", "agent: Describe Docker", "agent: Describe SQL?",
    "user: SQL", "user: I tested SQL.", "agent: Thanks!", "user: I developed Go.",
  ].join("\n");
  assert.deepEqual(mapAnswers(questions, transcript).map(a => a.status),
    ["answered", "answered", "unanswered", "unmapped"]);
  const ai = { name: "Gemini", model: "gemini-test" };
  let count = 0;
  const evaluate = () => evaluateInterview({ skills: [], questions }, transcript, ai);
  let mode = "retry";
  t.mock.method(global, "fetch", async (_, opts) => {
    count++;
    const req = JSON.parse(opts.body);
    assert.equal(req.generationConfig.responseSchema.properties.items.minItems, 4);
    const signals = JSON.parse(req.contents[0].parts[1].text);
    assert.deepEqual(signals.map(s => s.options.length), [2, 0, 0, 0]);
    assert.doesNotMatch(opts.body, /SQL|Docker|Python|Welcome/);
    const items = signals.map(({ index }) => ({ index, level: index ? 0 : 2, option: index ? 0 : 1 }));
    if (mode === "unsupported") items[0].option = 2;
    if (mode === "cross") items[1] = { index: 1, option: 1, level: 1 };
    if (mode === "missing") items.pop();
    if (mode === "duplicate") items[1].index = 0;
    if (mode === "extra") items[0].quote = "invented";
    if (mode === "quota") return new Response("", { status: 429 });
    return Response.json({ candidates: [{
      finishReason: mode === "truncated" ? "MAX_TOKENS" : "STOP",
      content: { parts: [{ text: count === 1 ? "{" : JSON.stringify({ items }) }] },
    }] });
  });
  const result = await evaluate();
  assert.equal(count, 2);
  assert.equal(result.evidence[0].quote, "I tested SQL.");
  assert.equal(result.evidence[0].sourceLine, 8);
  assert.equal(result.evidence[1].quote, null);
  assert.equal(result.evidence[2].weight, 0);
  assert.equal(result.evidence[3].weight, 0);
  for (const [kind, expected] of [
    ["cross", /option 1 has no evidence/], ["unsupported", /level 2 unsupported/],
    ["missing", /Expected 4 items, received 3/], ["duplicate", /expected index 1/],
    ["extra", /Invalid items.0/], ["truncated", /truncated/], ["quota", /quota/],
  ]) {
    mode = kind;
    const before = count;
    await assert.rejects(evaluate(), expected);
    assert.equal(count - before, kind === "quota" ? 1 : 2);
  }
  await assert.rejects(evaluateInterview({ skills: [], questions }, "agent: Describe SQL?", ai),
    /Q1 unanswered/);
});
const job = {
  description: "Build APIs",
  skills: ["SQL"],
  experience: "2 years",
  qualifications: "PrivateCertificate",
  questions: ["PrivateQuestion SQL"],
  extracted:
    "PrivateName private@example.invalid +12025550123\nBuilt APIs using SQL for 3 years at PrivateCompany.",
};
test("temporary resume fallback respects retries, exact evidence and HR review", async (t) => {
  Object.assign(process.env, {
    AI_PROVIDER: "gemini", GEMINI_MODEL: "gemini-test", GEMINI_API_KEY: "offline",
  });
  let status = 429;
  t.mock.method(global, "fetch", async () => Response.json({
    error: { details: [{ reason: "API_KEY_INVALID" }] },
  }, { status }));
  const fictional = {
    ...job, description: "Build REST APIs", skills: ["SQL", "Python"],
    qualifications: "B.Tech CSE",
    extracted: "Fictional Applicant\nBuilt REST endpoints using SQL.\nNo Python experience.\nWorked for 1 year.\nB.Tech CSE",
  };
  await assert.rejects(providers.scoreResume(fictional, false), { status: 429 });
  const result = await providers.scoreResume(fictional);
  assert.equal(result.provider, "Rule-based");
  assert.deepEqual(result.evidence.map(e => e.level), [2, 2, 0, 1, 2]);
  assert.equal(result.score, 78);
  for (const e of result.evidence)
    assert.ok(e.level ? fictional.extracted.includes(e.quote) : e.quote === null);
  status = 503;
  assert.deepEqual(await providers.scoreResume(fictional), result);
  await assert.rejects(providers.score(fictional, "Built REST APIs"), { status: 502 });
  const academic = await providers.scoreResume({
    ...fictional, extracted: "Academic project: Built REST endpoints using SQL for 4 years.",
  });
  assert.equal(academic.evidence[3].level, 0);
  await assert.rejects(providers.scoreResume({ ...fictional, extracted: "No SQL" }), { status: 422 });
  status = 400;
  await assert.rejects(providers.scoreResume(fictional), /API key invalid/);
});
test("Gemini privacy, exact local evidence, weights and safe errors", async (t) => {
  Object.assign(process.env, {
    AI_PROVIDER: "gemini",
    GEMINI_API_KEY: "offline",
    GEMINI_MODEL: "models/gemini-test",
    XAI_API_KEY: "unused",
    XAI_MODEL: "unused",
  });
  let response,
    requests = [];
  t.mock.method(global, "fetch", async (url, options) => {
    requests.push({ url, body: options.body });
    return response;
  });
  const fixture = (levels) =>
    Response.json({
      candidates: [
        {
          finishReason: "STOP",
          content: {
            parts: [
              {
                text: JSON.stringify({
                  items: levels.map((level, index) => ({
                    index,
                    level,
                    option: level ? 1 : 0,
                  })),
                }),
              },
            ],
          },
        },
      ],
    });
  response = fixture([2, 1, 2, 0]);
  const resume = await providers.score(job);
  assert.equal(resume.score, 69);
  assert.equal(resume.provider, "Gemini");
  assert.deepEqual(
    resume.evidence.map((e) => e.weight),
    [3, 1, 2, 2],
  );
  assert.equal(resume.evidence[0].quote, job.extracted.split("\n")[1]);
  const answer = "Built APIs using SQL for 3 years at PrivateEmployer.";
  response = fixture([2, 2, 2, 0, 1]);
  const call = await providers.score(job, answer);
  assert.equal(call.score, 70);
  assert.equal(call.evidence[4].quote, answer);
  assert.equal(requests.length, 2);
  for (const { url, body } of requests) {
    assert.ok(
      url ===
        "https://generativelanguage.googleapis.com/v1beta/models/gemini-test:generateContent",
    );
    assert.ok(
      !/private|SQL|APIs|12025550123|offline|unused|@|3 years/i.test(body),
    );
    for (const row of JSON.parse(JSON.parse(body).contents[0].parts[1].text)) {
      assert.deepEqual(Object.keys(row), ["index", "category", "options"]);
      for (const option of row.options)
        assert.deepEqual(Object.keys(option), [
          "coverage",
          "duration",
          "applied",
        ]);
    }
  }
  response = fixture([2, 2, 2, 2]);
  await assert.rejects(providers.score(job), { status: 502 });
  response = fixture([1]);
  await assert.rejects(providers.score(job), { status: 502 });
  response = new Response("provider error", { status: 429 });
  await assert.rejects(providers.score(job), { status: 429 });
  const count = requests.length;
  await assert.rejects(
    providers.score({ ...job, extracted: "Unrelated text." }),
    { status: 422 },
  );
  process.env.GEMINI_API_KEY = "";
  await assert.rejects(providers.score(job), { status: 503 });
  process.env.AI_PROVIDER = "unknown";
  await assert.rejects(providers.score(job), { status: 503 });
  assert.equal(requests.length, count);
});

test("equivalent credentials, academic work and fresher weights", () => {
  const { criteriaFor } = require("./requirements");
  const { localEvidence } = require("./gemini");
  const roles = [
    "Fresher",
    "Entry-level",
    "No prior professional experience required",
    "0-1 years",
    "0 to 2 years",
    "0",
  ];
  const skills = ["REST API", "REST APIs", "REST endpoints"];
  for (const experience of roles) {
    const { criteria, weights, fresher } = criteriaFor({
      experience,
      description: "Build REST APIs. Freshers welcome.",
      skills,
      qualifications: "B.Tech Computer Science and Engineering",
    });
    assert.equal(fresher, true);
    assert.deepEqual(weights, [3, 1, 2]);
    assert.equal(criteria.length, 3);
    assert.ok(!criteria.some((c) => c.startsWith("Experience:")));
    for (const alias of skills) {
      const quote = "Built " + alias + " for a course.";
      const rows = localEvidence(
        criteria,
        "Academic projects:\n" + quote + "\nEducation:\nB.Tech CSE",
      );
      for (const row of rows.slice(0, 2)) {
        const option = row.options[0];
        assert.equal(option.signal.coverage, "full");
        assert.ok(option.signal.academicProject && option.signal.applied);
        assert.equal(option.quote, quote);
      }
      assert.ok(rows[2].options[0].signal.degreeMatch);
      assert.equal(rows[2].options[0].quote, "B.Tech CSE");
    }
  }
  const degree = (text) =>
    localEvidence(["Qualifications: B.Tech CSE"], text)[0].options[0]?.signal;
  assert.ok(degree("B.Tech Computer Science and Engineering").degreeMatch);
  assert.ok(!degree("B.Tech Electronics").degreeMatch);
  assert.ok(!degree("Pursuing B.Tech CSE").degreeMatch);
  assert.equal(
    localEvidence(["Skill: REST APIs"], "Academic projects")[0].options.length,
    0,
  );
  assert.equal(
    localEvidence(["Skill: REST APIs"], "No REST endpoints implemented")[0]
      .options.length,
    0,
  );
  assert.equal(
    localEvidence(["Skill: REST APIs"], "Academic project: REST endpoints")[0]
      .options[0].signal.applied,
    false,
  );
  const senior = criteriaFor({
    description: "Build REST APIs and mentor freshers",
    skills,
    experience: "3 years professional experience",
  });
  assert.deepEqual(senior.weights, [3, 1, 2]);
  assert.equal(senior.fresher, false);
  assert.equal(
    localEvidence(
      senior.criteria,
      "Academic project: Built REST endpoints for 3 years",
    )[2].options.length,
    0,
  );
});
