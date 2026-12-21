// Only the optional local Docker installers need instance-specific references.
const fs = require("node:fs");
const path = require("node:path");
module.exports = function bind(kind, label) {
  const file = path.join(__dirname, "n8n-bindings.local");
  if (!fs.existsSync(file))
    throw Error("Configure private n8n bindings or import the template in the editor.");
  const binding = JSON.parse(fs.readFileSync(file, "utf8"))[kind];
  if (!binding?.id || !binding.auth?.id || !binding.auth.name ||
      !binding.gmail?.id || !binding.gmail.name)
    throw Error("Missing workflow or credential references.");
  const intake = kind === "intake";
  if (intake && (!/^Label_[A-Za-z0-9_-]+$/.test(label || "") || label === "Label_REPLACE_ME"))
    throw Error("Configure the recruiting mailbox label ID.");
  const fileName = intake ? "recruitai-resume-collection.json" : "recruitai-n8n.json";
  const template = fs.readFileSync(path.join(__dirname, "..", fileName), "utf8");
  const workflow = JSON.parse(intake ? template.replaceAll("Label_REPLACE_ME", label) : template);
  workflow.id = binding.id;
  for (const node of workflow.nodes) {
    if (["n8n-nodes-base.gmail", "n8n-nodes-base.gmailTrigger"].includes(node.type))
      node.credentials = { gmailOAuth2: binding.gmail };
    if (["n8n-nodes-base.webhook", "n8n-nodes-base.httpRequest"].includes(node.type))
      node.credentials = { httpHeaderAuth: binding.auth };
  }
  return { workflow, binding };
};
