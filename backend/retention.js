const { transaction } = require("./db");
const { fail } = require("./providers");
async function erase(c, target, full, user) {
  const a = (
    await c.query(
      "SELECT candidate_id FROM applications WHERE id=$1 FOR UPDATE",
      [target],
    )
  ).rows[0];
  if (!a) fail(404, "Application unavailable.");
  if (
    full &&
    (
      await c.query(
        "SELECT 1 FROM calls WHERE application_id=$1 AND status NOT IN ('done','failed','issued')",
        [target],
      )
    ).rowCount
  )
    fail(409, "Reconcile active calls before removing the application.");
  if (full)
    await c.query("SELECT id FROM candidates WHERE id=$1 FOR UPDATE", [
      a.candidate_id,
    ]);
  await c.query(
    "UPDATE resume_imports SET due=NULL,state='erased' WHERE application_id=$1",
    [target],
  );
  await c.query("DELETE FROM candidate_scores WHERE application_id=$1", [
    target,
  ]);
  await c.query("DELETE FROM resumes WHERE application_id=$1", [target]);
  if (full) {
    await c.query("DELETE FROM calls WHERE application_id=$1", [target]);
    await c.query("DELETE FROM interviews WHERE application_id=$1", [target]);
    await c.query("DELETE FROM applications WHERE id=$1", [target]);
    await c.query(
      "DELETE FROM candidates WHERE id=$1 AND NOT EXISTS(SELECT 1 FROM applications WHERE candidate_id=$1)",
      [a.candidate_id],
    );
  } else
    await c.query("UPDATE applications SET resume_until=NULL WHERE id=$1", [
      target,
    ]);
  await c.query(
    "INSERT INTO activity_logs(user_id,action,entity_id) VALUES($1,$2,$3)",
    [user, full ? "Application erased" : "Resume and scores erased", target],
  );
}
async function purge() {
  const { pool } = require("./db");
  const { rows } = await pool.query(
    "SELECT id FROM applications WHERE application_until<=current_date OR resume_until<=current_date",
  );
  for (const { id } of rows)
    await transaction(async (c) => {
      const a = (
        await c.query(
          "SELECT application_until<=current_date AS full_due,resume_until<=current_date AS resume_due FROM applications WHERE id=$1 FOR UPDATE",
          [id],
        )
      ).rows[0];
      if (a?.full_due || a?.resume_due) await erase(c, id, a.full_due, null);
    }).catch((e) => {
      console.error("Retention issue", id, e.code || e.status);
      process.exitCode = 1;
    });
}
if (require.main === module)
  purge()
    .catch(() => {
      process.exitCode = 1;
    })
    .finally(() => require("./db").pool.end());
module.exports = { erase, purge };
