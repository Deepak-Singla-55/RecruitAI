const gemini = require("./gemini");
const { criteriaFor } = require("./requirements");

function normalized(text) {
  return " " + text.normalize("NFKC").toLowerCase()
    .replace(/[^\p{L}\p{N}+#]+/gu, " ").trim() + " ";
}

// Never assign by position. A skipped prompt must not shift subsequent answers.
function mapAnswers(questions, transcript) {
  const prompts = questions.map(normalized);
  const answers = prompts.map(() => ({ status: "unmapped", turns: [] }));
  let current;
  transcript.split(/\r?\n/).forEach((line, i) => {
    if (!line.trim()) return;
    const turn = /^(agent|user):\s*(.*)$/.exec(line);
    if (!turn) { current = undefined; return; }
    const [, role, text] = turn;
    if (role === "agent") {
      current = undefined;
      const spoken = normalized(text);
      const matches = prompts.flatMap((q, j) => q.trim() && spoken.includes(q) ? [j] : []);
      if (matches.length !== 1) return;
      current = answers[matches[0]];
      if (!current.turns.length) current.status = "unanswered";
    } else if (current && text.trim() &&
        !/^(?:\[silence\]|\[inaudible\]|\[no response\]|skip|pass|i don['’]t know)[.! ]*$/i.test(text.trim())) {
      current.turns.push({ line: i + 1, text });
      current.status = "answered";
    }
  });
  return answers;
}

function invalid(message) {
  return Object.assign(Error(message), { invalidInterview: true });
}

async function evaluateInterview(job, transcript, ai, otherProvider) {
  const answers = mapAnswers(job.questions, transcript);
  const { criteria, weights, fresher } = criteriaFor(job, true);
  const firstQuestion = criteria.length - answers.length;
  const all = answers.flatMap(a => a.turns).sort((a, b) => a.line - b.line);
  const rows = criteria.map((criterion, index) => {
    const answer = answers[index - firstQuestion];
    const turns = answer?.turns ?? all;
    const source = turns.map(t => t.text).join("\n");
    const [row] = gemini.localEvidence([criterion], source);
    row.options = row.options.filter(o => !/\S+@\S+|\+?\d[\d ()-]{8,}\d/.test(o.quote));
    return { ...row, index, answer, turns };
  });
  if (!rows.some(row => row.options.length)) {
    const reason = all.length ? "No verifiable matching evidence" : "No mapped candidate responses";
    throw Object.assign(Error(reason + ". " + answers.map((a,i) =>
      "Q" + (i+1) + " " + a.status).join(", ") + ". No score saved."), { public: true, status: 422 });
  }
  const signals = rows.map(({ index, category, options }) => ({
    index, category,
    options: options.map(({ signal: s }) => ({
      ...s,
      maxLevel: s.coverage === "full" && !["short", "unknown"].includes(s.duration)
        && (s.applied || s.degreeMatch || s.duration === "meets") ? 2 : 1,
    })),
  }));
  const schema = structuredClone(gemini.schema);
  const list = schema.properties.items;
  list.minItems = list.maxItems = rows.length;
  for (const [key, maximum] of Object.entries({ index: rows.length - 1, level: 2, option: 3 }))
    Object.assign(list.items.properties[key], { minimum: 0, maximum });

  let feedback = "";
  for (let attempt = 1; attempt <= 2; attempt++) {
    const prompt = gemini.prompt + " Return exactly " + rows.length +
      " items, indexed from 0. Empty options require level 0 and option 0. Never exceed the selected option's maxLevel." + feedback;
    try {
      const content = otherProvider
        ? await otherProvider(prompt, signals)
        : await gemini.generate(ai.model, signals, { prompt, schema, invalid });
      const { items } = gemini.validate(content, rows, invalid);
      const evidence = items.map((item, i) => {
        const { answer, turns } = rows[i];
        const origin = item.quote && turns.find(t => t.text.includes(item.quote));
        if (item.level && !origin) throw invalid("Item " + i + " lacks a matching candidate turn");
        const entry = { ...item, skill: criteria[i], weight: weights[i] };
        if (origin) entry.sourceLine = origin.line;
        if (answer) {
          entry.answerStatus = answer.status;
          entry.answerLines = turns.map(t => t.line);
          if (answer.status !== "answered") {
            entry.weight = 0;
            entry.reason = answer.status === "unanswered"
              ? "Unanswered. Excluded from score."
              : "No unambiguous prompt match. Excluded from score. Review transcript.";
          }
        }
        return entry;
      });
      return {
        provider: ai.name, fresher, evidence,
        score: Math.round(50 * evidence.reduce((n,e) => n + e.weight * e.level, 0) /
          evidence.reduce((n,e) => n + e.weight, 0)),
        strengths: evidence.filter(e => e.level === 2),
        missing: evidence.filter(e => e.level < 2).map(e => e.skill),
      };
    } catch (error) {
      if (await gemini.retryTransient(error, attempt)) continue;
      if (!error.invalidInterview) throw error;
      if (attempt === 2) throw Object.assign(
        Error(ai.name + " validation failed after two attempts. " + error.message + ". No result saved."),
        { public: true, status: 502 },
      );
      feedback = " Correct this validation error in a fresh complete response. " + error.message;
    }
  }
}
module.exports = { evaluateInterview, mapAnswers };
