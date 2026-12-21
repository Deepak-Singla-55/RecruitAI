// Called only from workflow.test.js inside its isolated PostgreSQL schema.
const assert = require("node:assert/strict");
async function browser(origin, token) {
  const browser = await require("playwright-core").chromium.launch({
    channel: "chrome",
    headless: true,
    args: [
      "--use-fake-device-for-media-stream",
      "--use-fake-ui-for-media-stream",
    ],
  });
  try {
    const page = await browser.newPage();
    page.setDefaultTimeout(12000);
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.route("**/*", (route) =>
      route
        .request()
        .url()
        .startsWith(origin + "/")
        ? route.continue()
        : route.abort(),
    );
    let variables,
      closed = false;
    await page.routeWebSocket(/.*/, (ws) => {
      const url = new URL(ws.url());
      if (url.hostname !== "api.elevenlabs.io") return ws.close();
      ws.onClose(() => {
        closed = true;
      });
      ws.onMessage((message) => {
        const event = JSON.parse(message);
        if (event.type === "conversation_initiation_client_data") {
          variables = event.dynamic_variables;
          ws.send(
            JSON.stringify({
              type: "conversation_initiation_metadata",
              conversation_initiation_metadata_event: {
                conversation_id: url.searchParams.get("conversation_id"),
                agent_output_audio_format: "pcm_16000",
                user_input_audio_format: "pcm_16000",
              },
            }),
          );
        }
      });
    });
    if (token) {
      await page.goto(origin + "/interview#" + token);
      await page
        .getByRole("heading", { name: "Developer", exact: true })
        .waitFor();
      assert.equal(page.url(), origin + "/interview");
    } else {
      await page.goto(origin);
      await page.fill("[name=email]", process.env.HR_EMAIL);
      await page.fill("[name=password]", process.env.HR_PASSWORD);
      await page.getByText("Sign in", { exact: true }).click();
      await page.locator("tr").filter({ hasText: "Applicant" }).first().click();
    }
    const panel = page
      .locator(".voice")
      .filter({ hasText: "AI Voice Interview" });
    const start = panel.getByRole("button", { name: "Start Interview" });
    await start.waitFor();
    assert.ok(await start.isDisabled());
    await panel.locator("input[type=checkbox]").check();
    await start.click();
    await panel
      .getByText(/Connected.*00:0[1-9]/)
      .waitFor()
      .catch(async (e) => {
        console.log(
          "Browser state",
          await panel.locator("[role=status]").textContent(),
          errors.length,
          "init sent",
          Boolean(variables),
        );
        throw e;
      });
    assert.equal(variables.job_title, "Developer");
    assert.equal(variables.screening_questions, "How did you build an API?");
    await panel.getByText("End Interview").click();
    if (token) {
      await panel.getByText(/Session ended/).waitFor();
      assert.ok(await start.isDisabled());
      assert.deepEqual(errors, []);
      return;
    }
    await panel.getByText("Fictional test summary").waitFor();
    await panel.locator("summary").click();
    await panel.getByText(/Built SQL APIs/).waitFor();
    assert.ok(closed);
    assert.deepEqual(errors, []);
    console.log(
      "React SDK, microphone consent, WebSocket variables, elapsed time, end and history passed",
    );
  } finally {
    await browser.close();
  }
}
module.exports = async ({ api, target, job, env }) => {
  const before = await api("workspace");
  const endpoint = "applications/" + target + "/voice";
  await api(endpoint, "POST", { consent: false }, 403);
  await api(endpoint, "POST", { consent: true }, 503);
  const original = global.fetch;
  const previous = { ...env };
  Object.assign(env, {
    ELEVENLABS_API_KEY: "offline",
    ELEVENLABS_AGENT_ID: "agent_demo",
    AI_PROVIDER: "grok",
    XAI_API_KEY: "offline",
    XAI_MODEL: "test",
  });
  let issued = 0,
    valid = true,
    body,
    privateAgent = false;
  global.fetch = async (url, opts) => {
    if (url.startsWith(env.APP_ORIGIN + "/")) return original(url, opts);
    if (url === "https://api.x.ai/v1/chat/completions") {
      body = opts.body;
      if (valid) {
        const signals = JSON.parse(JSON.parse(body).messages[1].content);
        const items = signals.map(({ index, options }) => ({
          index, option: options.length ? 1 : 0, level: options[0]?.maxLevel ?? 0,
        }));
        return Response.json({ choices: [{ message: { content: JSON.stringify({ items }) } }] });
      }
      return Response.json({ choices: [] });
    }
    const u = new URL(url);
    assert.equal(u.hostname, "api.elevenlabs.io");
    if (u.pathname.endsWith("/agents/agent_demo"))
      return Response.json({
        platform_settings: { auth: { enable_auth: privateAgent } },
      });
    if (u.pathname.endsWith("/get-signed-url")) {
      assert.equal(u.searchParams.get("include_conversation_id"), "true");
      issued++;
      return Response.json({
        signed_url:
          "wss://api.elevenlabs.io/v1/convai/conversation?agent_id=agent_demo&conversation_signature=fixture&conversation_id=conv_" +
          issued,
      });
    }
    const conversation = u.pathname.split("/").pop();
    assert.match(conversation, /^conv_\d+$/);
    return Response.json({
      conversation_id: conversation,
      agent_id: "agent_demo",
      status: "done",
      metadata: { call_duration_secs: 12 },
      analysis: { transcript_summary: "Fictional test summary" },
      transcript: [
        { role: "agent", message: "Fictional prompt. How did you build an API?" },
        { role: "user", message: "Built SQL APIs for FictionalEmployer." },
      ],
    });
  };
  try {
    await api(endpoint, "POST", { consent: true }, 409);
    privateAgent = true;
    const session = await api(endpoint, "POST", { consent: true });
    assert.equal(session.dynamicVariables.job_title, "Developer");
    assert.equal(
      session.dynamicVariables.screening_questions,
      "How did you build an API?",
    );
    assert.ok(!JSON.stringify(session).includes("offline"));
    assert.equal((await api("calls")).length, 0);
    const call = "calls/" + session.id;
    const row = await api(call + "/refresh", "POST", { transcript: "ignored" });
    assert.equal(row.duration_seconds, 12);
    assert.equal(row.summary, "Fictional test summary");
    assert.match(row.transcript, /Built SQL APIs/);
    const record = (await api("calls"))[0];
    assert.equal(record.channel, "browser");
    assert.ok(record.voice_consent_at && !record.sid);
    const evaluation = await api(call + "/evaluate", "POST", {});
    assert.equal(evaluation.evidence.at(-1).answerStatus, "answered");
    assert.deepEqual(await api(call + "/evaluate", "POST", {}), evaluation);
    valid = false;
    const failure = await api(call + "/evaluate", "POST", {}, 502);
    assert.match(failure.error, /after two attempts/);
    assert.deepEqual((await api("calls"))[0].evaluation, evaluation);
    // Opt in only for the synthetic completed call in the isolated test schema.
    if (env.LIVE_GEMINI_RECHECK === "1") {
      const { parse } = require("dotenv");
      const config = parse(require("node:fs").readFileSync(require("node:path").join(__dirname, ".env")));
      const channel = require("node:diagnostics_channel").channel("recruitai.gemini");
      const report = event => console.log("Saved interview", JSON.stringify(event));
      channel.subscribe(report);
      const mock = global.fetch;
      try {
        env.AI_PROVIDER = "gemini";
        env.GEMINI_API_KEY = config.GEMINI_API_KEY;
        env.GEMINI_MODEL = config.GEMINI_MODEL;
        global.fetch = (url, opts) => {
          if (!url.startsWith("https://generativelanguage.googleapis.com/")) return mock(url, opts);
          assert.ok(!/FictionalEmployer|Built SQL|Fictional prompt|Developer/.test(opts.body));
          return original(url, opts);
        };
        const saved = await api(call + "/evaluate", "POST", {});
        assert.equal(saved.provider, "Gemini");
        assert.equal(saved.evidence.at(-1).answerStatus, "answered");
        assert.ok(saved.evidence.some(e => e.level && e.quote));
        assert.ok(saved.evidence.every(e => !e.level ||
          (e.sourceLine === 2 && "Built SQL APIs for FictionalEmployer.".includes(e.quote))));
        const after = (await api("calls"))[0];
        assert.deepEqual(after.evaluation, saved);
        assert.equal(after.transcript, row.transcript);
        assert.equal(issued, 1);
      } finally {
        global.fetch = mock;
        channel.unsubscribe(report);
        for (const key of ["GEMINI_API_KEY", "GEMINI_MODEL"])
          if (previous[key] === undefined) delete env[key];
          else env[key] = previous[key];
      }
    }
    assert.ok(
      body &&
        !/FictionalEmployer|Built SQL|Fictional prompt|Developer/.test(body),
    );
    const report = (await api("reports")).find((r) => r.id === job);
    assert.equal(report.browser_completed, "1");
    assert.equal(report.completed_calls, "0");
    assert.equal(
      (await api("workspace")).metrics.completed,
      before.metrics.completed,
    );
    if (env.BROWSER_TEST === "1") await browser(env.APP_ORIGIN);
  } finally {
    global.fetch = original;
    for (const key of [
      "ELEVENLABS_API_KEY",
      "ELEVENLABS_AGENT_ID",
      "AI_PROVIDER",
      "XAI_API_KEY",
      "XAI_MODEL",
    ])
      if (previous[key] === undefined) delete env[key];
      else env[key] = previous[key];
  }
};

module.exports.browser = browser;
