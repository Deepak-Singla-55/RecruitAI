// Optional live smoke test. No database connection or persistence.
require("dotenv").config({
  quiet: true,
  path: require("node:path").join(__dirname, ".env"),
});
const { score, scoreInterview, integrations } = require("./providers");
const { retryTransient } = require("./gemini");
require("node:diagnostics_channel").subscribe("recruitai.gemini", event =>
  console.log(JSON.stringify(event)));

async function checkOperation(name, run, source, count, interview = false) {
  console.log("Checking " + name);
  try {
    let result;
    try {
      result = await run();
    } catch (error) {
      // Interview evaluation owns its retry budget.
      if (interview || !(await retryTransient(error, 1))) throw error;
      result = await run();
    }
    if (result.provider !== "Gemini" || !result.fresher ||
        result.evidence.length !== count || !Number.isFinite(result.score) ||
        result.evidence.some(x => x.level && (!x.quote || !source.includes(x.quote))) ||
        (interview && result.evidence.at(-1).answerStatus !== "answered"))
      throw Error();
    console.log(name + " validated.");
  } catch (error) {
    console.error(name + " failed. " + (error.public ? error.message : "Evidence check failed."));
    process.exitCode = 1;
    if (error.status === 429 || /API key invalid/.test(error.message)) throw error;
  }
}
async function check() {
  const ai = integrations().ai;
  if (ai.name !== "Gemini" || !ai.configured) {
    console.error("Gemini unconfigured. Check backend/.env.");
    process.exitCode = 1;
    return;
  }
  const job = {
    title: "Fresher Developer",
    description: "Build REST APIs",
    skills: ["REST API", "SQL"],
    experience: "No professional experience required",
    qualifications: "B.Tech Computer Science and Engineering",
    questions: [],
    extracted:
      "Academic projects:\nBuilt REST endpoints using SQL.\nEducation:\nB.Tech CSE",
  };
  const answer = "I built REST endpoints using SQL in my academic project.";
  await checkOperation("Gemini resume evaluation", () => score(job), job.extracted, 4);
  await checkOperation("Gemini response evaluation", () => score(job, answer), answer, 4);
  const question = "How did you build REST APIs?";
  const transcript = "agent: " + question + "\nuser: " + answer;
  await checkOperation("Gemini voice interview evaluation",
    () => scoreInterview({ ...job, questions: [question] }, transcript), answer, 5, true);
}
check().catch((e) => {
  if (!e.public) console.error("Gemini check failed.");
  process.exitCode = 1;
});
