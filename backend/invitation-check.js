const assert = require("node:assert/strict");
module.exports = async function ({ api, env, pool, target, anonymous }) {
  const providers = require("./providers");
  const original = { ...providers },
    transport = global.fetch,
    prior = { ...env };
  const path = "applications/" + target + "/invitation",
    endpoint = "public/interview";
  Object.assign(env, {
    PUBLIC_APP_URL: "https://fictional.example.org",
    GMAIL_INVITES_ENABLED: "true",
    ELEVENLABS_AGENT_ID: "fake",
    ELEVENLABS_API_KEY: "fake",
    N8N_WEBHOOK_SECRET: "f".repeat(64),
    N8N_WEBHOOK_URL: "http://127.0.0.1:5678/webhook/recruitai-events",
  });
  let token,
    delivery = "failed",
    requests = 0,
    sessions = 0;
  global.fetch = async (url, options) => {
    if (url.startsWith(env.APP_ORIGIN + "/")) return transport(url, options);
    assert.equal(url, env.N8N_WEBHOOK_URL);
    const data = JSON.parse(options.body);
    assert.equal(data.recipient, "test@example.org");
    assert.equal(data.event, "interview_invitation");
    assert.ok(data.link.startsWith(env.PUBLIC_APP_URL + "/interview#"));
    token = data.link.split("#")[1];
    requests++;
    if (delivery === "timeout") throw new Error("Simulated lost response");
    return Response.json({
      event: data.event,
      eventId: data.eventId,
      message: delivery,
      executionId: "123",
    });
  };
  providers.browserSession = async () => {
    sessions++;
    return {
      conversation: "fictional_invite",
      signedUrl:
        "wss://api.elevenlabs.io/v1/convai/conversation?agent_id=agent_demo&conversation_signature=fixture&conversation_id=fictional_invite",
    };
  };
  providers.history = async () => [
    "done",
    "agent: How did you build an API?\nuser: Fictional SQL answer",
    "Fictional summary",
    25,
  ];
  providers.scoreInterview = async (job, transcript) => {
    assert.equal(transcript, "agent: How did you build an API?\nuser: Fictional SQL answer");
    assert.ok(job.questions.length);
    return { evidence: "SQL" };
  };
  const approve = (code = 200) => api(path, "POST", { approved: true }, code);
  const details = (code = 200) =>
    api(endpoint, "POST", { token, action: "details" }, code);
  try {
    await anonymous(() => approve(401));
    await api(path, "POST", {}, 403);
    assert.equal((await approve()).delivery, "failed");
    await details(410);
    delivery = "timeout";
    assert.equal((await approve()).delivery, "unconfirmed");
    await approve(409);
    await api(path, "DELETE");
    delivery = "sent";
    await approve();
    const old = token;
    await approve(409);
    await api(path, "DELETE");
    await details(410);
    await approve();
    assert.notEqual(old, token);
    await pool.query(
      "UPDATE interview_invites SET expires=now()-interval '1 minute' WHERE application_id=$1",
      [target],
    );
    await details(410);
    await approve();
    assert.equal(requests, 5);
    await anonymous(async () => {
      await api(
        endpoint,
        "POST",
        { token: "a".repeat(64), action: "details" },
        410,
      );
      const job = await details();
      assert.ok(job.title && !job.email && !job.questions);
      await api(
        endpoint,
        "POST",
        { token, action: "start", consent: false },
        403,
      );
      const start = () =>
        api(endpoint, "POST", { token, action: "start", consent: true });
      if (env.BROWSER_TEST === "1") {
        await require("./voice-check").browser(env.APP_ORIGIN, token);
      } else {
        const results = await Promise.allSettled([start(), start()]);
        assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
      }
      assert.equal(sessions, 1);
      await details(410);
      await api(
        endpoint,
        "POST",
        { token, action: "start", consent: true },
        410,
      );
    });
    const call = (
      await pool.query(
        "SELECT call_id FROM interview_invites WHERE used_at IS NOT NULL",
      )
    ).rows[0];
    const route = "calls/" + call.call_id;
    const result = await api(route + "/refresh", "POST", {});
    assert.equal(result.duration_seconds, 25);
    assert.equal(result.summary, "Fictional summary");
    assert.equal((await api(route + "/evaluate", "POST", {})).evidence, "SQL");
    const person = (await api("workspace")).people.find((p) => p.id === target);
    assert.equal(person.invitation, "done");
    assert.equal(person.stage, 1);
    await approve(409);
  } finally {
    global.fetch = transport;
    Object.assign(providers, original);
    for (const key of Object.keys(env)) if (!(key in prior)) delete env[key];
    Object.assign(env, prior);
  }
};
