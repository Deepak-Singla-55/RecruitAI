const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const { workflow, binding } = require("./workflow-template")("events");
const envPath = path.join(__dirname, ".env");
const env = require("dotenv").parse(fs.readFileSync(envPath));
const id = binding.id;
if (
  process.argv[2] !== "--publish-existing" ||
  workflow.id !== id ||
  !/^[a-f0-9]{64}$/.test(env.N8N_WEBHOOK_SECRET)
)
  throw Error(
    "Expected existing RecruitAI workflow, local secret and --publish-existing",
  );
function docker(args, input) {
  return execFileSync("docker", args, {
    encoding: "utf8",
    input,
    stdio: ["pipe", "pipe", "inherit"],
  });
}
function cli(...args) {
  console.log(docker(["exec", "n8n", "n8n", ...args]).trim());
}
const dir = docker(["exec", "n8n", "mktemp", "-d"]).trim();
if (!/^\/tmp\/tmp\.[A-Za-z0-9]+$/.test(dir))
  throw Error("Unexpected temporary directory");
function stage(file, data) {
  docker(
    [
      "exec",
      "-i",
      "n8n",
      "node",
      "-e",
      "require('fs').writeFileSync(process.argv[1],require('fs').readFileSync(0),{mode:384})",
      dir + "/" + file,
    ],
    JSON.stringify([data]),
  );
}
cli("export:workflow", "--id=" + id, "--output=" + dir + "/original.json");
const backup = docker(["exec", "n8n", "cat", dir + "/original.json"]);
const [original] = JSON.parse(backup);
if (
  original.id !== id ||
  original.active ||
  !binding.versionId || original.versionId !== binding.versionId
)
  throw Error("Workflow changed. Review before importing.");
fs.writeFileSync(path.join(__dirname, "n8n-original.local"), backup, {
  flag: "wx",
});
stage("workflow.json", workflow);
try {
  stage("auth.json", {
    ...workflow.nodes[0].credentials.httpHeaderAuth,
    type: "httpHeaderAuth",
    data: { name: "X-RecruitAI-Key", value: env.N8N_WEBHOOK_SECRET },
  });
  cli("import:credentials", "--input=" + dir + "/auth.json");
} finally {
  docker([
    "exec",
    "n8n",
    "node",
    "-e",
    "require('fs').rmSync(process.argv[1],{force:true})",
    dir + "/auth.json",
  ]);
}
cli("import:workflow", "--input=" + dir + "/workflow.json");
cli("publish:workflow", "--id=" + id);
docker(["restart", "n8n"]);
async function verify() {
  process.env.N8N_ENABLED = "true";
  const { pool } = require("./db");
  try {
    for (let i = 0; i < 30; i++) {
      await new Promise((resolve) => setTimeout(resolve, 2000));
      if ((await require("./n8n").status()).state !== "Connected") continue;
      const response = await fetch(env.N8N_WEBHOOK_URL, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ event: "connection_test" }),
        signal: AbortSignal.timeout(5000),
      });
      if (![401, 403].includes(response.status))
        throw Error("Expected unauthenticated request rejection");
      fs.writeFileSync(
        envPath,
        fs
          .readFileSync(envPath, "utf8")
          .replace(/^N8N_ENABLED=false/m, "N8N_ENABLED=true"),
      );
      console.log(
        "Verified authenticated connection and rejected anonymous request",
      );
      return;
    }
    throw Error("Webhook did not become ready");
  } finally {
    await pool.end();
  }
}
verify().catch((e) => {
  console.error("Verification failed", e.code || e.name);
  process.exitCode = 1;
});
