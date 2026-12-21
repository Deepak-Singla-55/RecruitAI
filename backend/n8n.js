const { randomUUID } = require("node:crypto");
const { pool, transaction } = require("./db");
const env = process.env;
function enabled() {
  return env.N8N_ENABLED === "true";
}
function configured() {
  return (
    enabled() &&
    /^[a-f0-9]{64}$/i.test(env.N8N_WEBHOOK_SECRET || "") &&
    /^http:\/\/(127\.0\.0\.1|localhost):5678\/webhook\/recruitai-events$/.test(
      env.N8N_WEBHOOK_URL,
    )
  );
}
async function enqueue(c, event, target) {
  if (enabled())
    await c.query(
      "INSERT INTO recruitment_events(id,event,application_id) VALUES($1,$2,$3)",
      [randomUUID(), event, target],
    );
}
async function send(event, eventId, fields) {
  const response = await fetch(env.N8N_WEBHOOK_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-RecruitAI-Key": env.N8N_WEBHOOK_SECRET,
    },
    body: JSON.stringify({ event, eventId, ...fields }),
    redirect: "error",
    signal: AbortSignal.timeout(fields ? 20000 : 5000),
  });
  if (!response.ok) throw Error("HTTP " + response.status);
  const data = await response.json();
  if (
    data.event !== event ||
    data.eventId !== eventId ||
    !/^\d+$/.test(data.executionId || "") ||
    typeof data.message !== "string" ||
    !data.message.trim() ||
    data.message.length > 200
  )
    throw Error("Invalid receipt");
  return data;
}
async function deliver() {
  if (!configured()) return false;
  return transaction(async (c) => {
    const row = (
      await c.query(
        "SELECT * FROM recruitment_events WHERE due<=now() ORDER BY due LIMIT 1 FOR UPDATE SKIP LOCKED",
      )
    ).rows[0];
    if (!row) return false;
    let receipt;
    try {
      receipt = await send(row.event, row.id);
    } catch (e) {
      const reason = /^HTTP \d{3}$/.test(e.message)
        ? e.message
        : e.name === "TimeoutError"
          ? "Timeout"
          : "Connection or receipt error";
      await c.query(
        "UPDATE recruitment_events SET attempts=attempts+1,last_error=$2,due=CASE WHEN attempts<4 THEN clock_timestamp()+interval '5 seconds'*power(3,attempts) END WHERE id=$1",
        [row.id, reason],
      );
      return true;
    }
    await c.query(
      "UPDATE recruitment_events SET attempts=attempts+1,due=NULL,execution_id=$2,delivered_at=now(),last_error=NULL WHERE id=$1",
      [row.id, receipt.executionId],
    );
    await c.query("INSERT INTO activity_logs(action,entity_id) VALUES($1,$2)", [
      "n8n / " + receipt.message + " Application",
      row.application_id,
    ]);
    return true;
  });
}
function start() {
  if (!enabled()) return;
  async function tick() {
    let more = false;
    try {
      more = await deliver();
    } catch {
      console.error("n8n queue unavailable. Check migrations.");
    }
    setTimeout(tick, more ? 50 : 2000).unref();
  }
  tick();
}
async function status() {
  if (!configured())
    return { state: enabled() ? "Check configuration" : "Disabled" };
  const {
    rows: [counts],
  } = await pool.query(
    "SELECT count(*) FILTER(WHERE due IS NOT NULL) pending,count(*) FILTER(WHERE due IS NULL AND delivered_at IS NULL) failed FROM recruitment_events",
  );
  let state = "Unavailable";
  try {
    await send("connection_test", randomUUID());
    state = "Connected";
  } catch {}
  const { rows: recent } = await pool.query(
    "SELECT id,event,application_id,attempts,execution_id,last_error,created_at FROM recruitment_events ORDER BY created_at DESC LIMIT 8",
  );
  return { state, ...counts, recent };
}
module.exports = { configured, send, start, enqueue, deliver, status };
