const { execFileSync } = require("node:child_process");
const { parse } = require("dotenv");
const fs = require("node:fs");
const path = require("node:path");
const env = parse(fs.readFileSync(path.join(__dirname, ".env")));
const { workflow, binding } = require("./workflow-template")("intake", env.RESUME_LABEL_ID);
const { auth, gmail } = binding;
const secret = env.RESUME_IMPORT_SECRET;
if (!/^[a-f0-9]{64}$/.test(secret || "") || workflow.active !== false)
  throw Error("Check import settings");
function docker(args, input) {
  return execFileSync(
    "docker",
    ["exec", ...(input ? ["-i"] : []), "n8n", ...args],
    { input, encoding: "utf8", stdio: ["pipe", "pipe", "inherit"] },
  ).trim();
}
// This local Docker install uses SQLite. Inspect identifiers only, never credential contents.
function metadata() {
  return JSON.parse(
    docker([
      "node",
      "-e",
      `const db=new (require("node:sqlite").DatabaseSync)("/home/node/.n8n/database.sqlite",{readOnly:true});
 console.log(JSON.stringify({flows:db.prepare("SELECT id,name,active FROM workflow_entity").all(),credentials:db.prepare("SELECT id,name,type FROM credentials_entity").all()}))`,
    ]),
  );
}
const { flows, credentials } = metadata();
if (flows.some((w) => w.name === workflow.name || w.id === workflow.id))
  throw Error("Workflow already exists. No changes made.");
if (
  !credentials.some(
    (c) =>
      c.id === gmail.id && c.type === "gmailOAuth2" && c.name === gmail.name,
  )
)
  throw Error("Gmail credential mismatch.");
const existing = credentials.find(
  (c) => c.name === auth.name || c.id === auth.id,
);
if (
  existing &&
  (existing.name !== auth.name ||
    existing.id !== auth.id ||
    existing.type !== "httpHeaderAuth")
)
  throw Error("Import credential conflict.");
const dir = docker(["mktemp", "-d"]);
if (!/^\/tmp\/tmp\.[A-Za-z0-9]+$/.test(dir))
  throw Error("Unexpected temporary path");
function install(type, data) {
  const file = dir + "/" + type + ".json";
  try {
    docker(
      [
        "node",
        "-e",
        "require('fs').writeFileSync(process.argv[1],require('fs').readFileSync(0),{mode:384})",
        file,
      ],
      JSON.stringify([data]),
    );
    docker(["n8n", "import:" + type, "--input=" + file]);
  } finally {
    docker([
      "node",
      "-e",
      "require('fs').rmSync(process.argv[1],{force:true})",
      file,
    ]);
  }
}
if (!existing)
  install("credentials", {
    ...auth,
    type: "httpHeaderAuth",
    data: { name: "X-RecruitAI-Import", value: secret },
  });
install("workflow", workflow);
const result = metadata().flows.filter((w) => w.name === workflow.name);
if (result.length !== 1 || result[0].active || result[0].id !== workflow.id)
  throw Error("Check workflow state");
console.log("One inactive Resume Collection workflow installed.");
