// Contract tests use an in-memory transport. No provider account or live request.
const test = require("node:test");
const assert = require("node:assert/strict");
const providers = require("./providers");
const job = {
  id: 7,
  version: 1,
  title: "Engineer",
  skills: ["SQL"],
  description: "Build APIs",
  experience: "Two years",
  qualifications: "DB certification",
  questions: ["What did you build?"],
  extracted: "Two years building SQL APIs",
};
test("offline provider request and validation checks", async (t) => {
  Object.assign(process.env, {
    TWILIO_DISABLED: "false",
    TWILIO_ACCOUNT_SID: "test",
    TWILIO_AUTH_TOKEN: "test",
    TWILIO_VERIFY_SERVICE_SID: "test",
    AI_PROVIDER: "grok",
    XAI_MODEL: "test",
    XAI_API_KEY: "test",
    ELEVENLABS_API_KEY: "test",
    LINKEDIN_ENABLED: "true",
    LINKEDIN_ACCESS_TOKEN: "test",
    LINKEDIN_ORGANIZATION: "urn:li:organization:1",
    APP_ORIGIN: "https://example.org",
  });
  let fixture, request;
  t.mock.method(global, "fetch", async (url, options) => {
    request = { url, body: options.body };
    return Response.json(fixture);
  });
  const phone = "+12025550123";
  fixture = { sid: "test", to: phone, status: "pending" };
  assert.equal(await providers.verify(phone), "test");
  assert.equal(request.body.get("Channel"), "sms");
  await assert.rejects(providers.verify(phone, "test", "111111"), {
    status: 422,
  });
  fixture.status = "approved";
  await providers.verify(phone, "test", "111111");
  await assert.rejects(providers.verify(phone, "other", "111111"), {
    status: 422,
  });
  fixture = { success: false };
  await assert.rejects(providers.call(phone, job), { status: 502 });
  assert.equal(
    JSON.parse(request.body).conversation_initiation_client_data
      .dynamic_variables.screening_questions,
    job.questions[0],
  );
  fixture = { conversation_id: "other", status: "done" };
  await assert.rejects(providers.history("test"), { status: 502 });
  fixture = { conversation_id: "test", status: "processing" };
  assert.deepEqual(await providers.history("test"), [
    "processing",
    null,
    null,
    null,
  ]);
  fixture = {
    choices: [
      {
        message: {
          content: JSON.stringify({
            items: Array(4).fill({
              level: 2,
              reason: "test",
              quote: "absent evidence",
            }),
          }),
        },
      },
    ],
  };
  await assert.rejects(providers.score(job), { status: 502 });
  assert.match(request.body, /Two years/);
  assert.match(request.body, /DB certification/);
  const task = "urn:li:simpleJobPostingTask:test";
  fixture = {
    elements: [{ location: "/simpleJobPostings/" + encodeURIComponent(task) }],
  };
  assert.equal((await providers.linkedin(job)).state, "Submitted");
  assert.equal(
    JSON.parse(request.body).elements[0].companyApplyUrl,
    "https://example.org/apply/7",
  );
  fixture = { results: { [task]: { status: "FAILED" } } };
  assert.equal((await providers.linkedin({ task })).state, "FAILED");
  fixture = { elements: [{ error: { message: "Denied" } }] };
  await assert.rejects(providers.linkedin(job), { status: 502 });
});
