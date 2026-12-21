require("dotenv").config({
  quiet: true,
  path: require("node:path").join(__dirname, ".env"),
});
const { Pool } = require("pg");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const derive = require("node:util").promisify(crypto.scrypt);
const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  connectionTimeoutMillis: 5000,
});
pool.on("error", (e) => console.error("Database connection error", e.code));
async function transaction(work) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await work(client);
    await client.query("COMMIT");
    return result;
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}
async function migrate() {
  const dir = path.join(__dirname, "migrations");
  await transaction(async (c) => {
    await c.query("SELECT pg_advisory_xact_lock(732031)");
    await c.query(
      "CREATE TABLE IF NOT EXISTS recruitai_migrations (file text PRIMARY KEY)",
    );
    for (const file of fs
      .readdirSync(dir)
      .filter((f) => f.endsWith(".sql"))
      .sort()) {
      if (
        (
          await c.query("SELECT 1 FROM recruitai_migrations WHERE file=$1", [
            file,
          ])
        ).rowCount
      )
        continue;
      await c.query(fs.readFileSync(path.join(dir, file), "utf8"));
      await c.query("INSERT INTO recruitai_migrations VALUES($1)", [file]);
    }
  });
}
async function passwordHash(
  password,
  salt = crypto.randomBytes(16).toString("hex"),
) {
  const hash = await derive(password, salt, 64, {
    N: 131072,
    maxmem: 256 * 1024 * 1024,
  });
  return salt + ":" + hash.toString("hex");
}
async function createHR() {
  const z = require("zod");
  const email = z.email().parse(process.env.HR_EMAIL?.trim().toLowerCase());
  const password = z.string().min(14).max(128).parse(process.env.HR_PASSWORD);
  await pool.query("INSERT INTO users(email,password_hash) VALUES($1,$2)", [
    email,
    await passwordHash(password),
  ]);
}
if (require.main === module) {
  const run = process.argv[2] === "migrate" ? migrate : createHR;
  run()
    .then(() => console.log("Completed"))
    .catch((e) => {
      console.error(
        "Check database, migration and HR settings",
        e.code || e.name,
      );
      process.exitCode = 1;
    })
    .finally(() => pool.end());
}
module.exports = { pool, transaction, migrate, passwordHash, createHR };
