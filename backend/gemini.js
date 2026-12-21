const z = require("zod");
const diagnostics = require("node:diagnostics_channel").channel("recruitai.gemini");
const providerCodes = new Set([
  "INVALID_ARGUMENT", "UNAUTHENTICATED", "PERMISSION_DENIED", "NOT_FOUND",
  "RESOURCE_EXHAUSTED", "DEADLINE_EXCEEDED", "INTERNAL", "UNAVAILABLE",
  "FAILED_PRECONDITION", "CANCELLED", "UNKNOWN",
]);

// Only retry a definite transient rejection. Do not replay a timed-out
// generation, a quota error or a response with a long Retry-After.
async function retryTransient(error, attempt) {
  if (attempt >= 2 || !error.retryDelayMs) return false;
  await new Promise(resolve => setTimeout(resolve, error.retryDelayMs));
  return true;
}
const { normalize } = require("./requirements");
// Quotes and words never leave this process. Gemini sees only fixed labels and ordinals.
function terms(text) {
  const ignored = new Set(
    "and or the this is for at of to in with from you your how do did have what describe explain tell about required minimum year experience relevant work skill ability must using use".split(
      " ",
    ),
  );
  return new Set(
    (normalize(text).match(/[\p{L}][\p{L}\p{N}+#.]*/gu) || [])
      .map((t) =>
        t
          .replace(/\.+$/, "")
          .replace(/^built$/, "build")
          .replace(/ing$/, "")
          .replace(/s$/, ""),
      )
      .filter((t) => t.length > 1 && !ignored.has(t)),
  );
}
function years(text) {
  const m = text.match(
    /\b(\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten)\+?\s*(?:years?|yrs?)\b/i,
  );
  if (!m) return null;
  return (
    Number(m[1]) ||
    "zero one two three four five six seven eight nine ten"
      .split(" ")
      .indexOf(m[1].toLowerCase())
  );
}
function localEvidence(criteria, source) {
  let inAcademicSection = false;
  const passages = source
    .split(/[\r\n]+|(?<=[.!?])\s+|[,;]\s+but\s+/iu)
    .flatMap((line) => line.match(/.{1,340}/gu) || [])
    .map((s) => s.trim())
    .filter((s) => s.length >= 2)
    .map((quote) => {
      if (
        /^(academic|college|university|course|capstone|final[- ]year|semester|student)\s+projects?\s*:?$/i.test(
          quote,
        )
      )
        inAcademicSection = true;
      else if (
        /^(education|skills|certifications|employment|(?:professional |work )?experience|internships?|qualifications)\s*:?$/i.test(
          quote,
        )
      )
        inAcademicSection = false;
      return {
        quote,
        words: terms(quote),
        duration: years(quote),
        project:
          inAcademicSection ||
          /\b(?:academic|college|university|course|capstone|final[- ]year|semester|student)\s+projects?\b/i.test(
            quote,
          ),
        applied:
          /\b(built|created|led|integrated|coded|programmed|constructed|designed|tested|implemented|managed|deployed|developed|delivered|maintained|optimized|used|earned|certified|completed)\b/i.test(
            quote,
          ),
      };
    });
  return criteria.map((criterion, index) => {
    const colon = criterion.indexOf(":");
    const category = z
      .enum([
        "Responsibilities",
        "Skill",
        "Experience",
        "Qualifications",
        "Question",
      ])
      .parse(criterion.slice(0, colon));
    const description = criterion.slice(colon + 1);
    const needed = terms(description);
    const required = years(description);
    const matches = [];
    for (const p of passages) {
      if (/\b(no|never|without|not|don't|lack|lacking)\b/i.test(p.quote))
        continue;
      if (category === "Experience" && p.project) continue;
      let hits = 0;
      for (const word of p.words) if (needed.has(word)) hits++;
      if (!hits && (required === null || p.duration === null)) continue;
      const coverage = hits === needed.size ? "full" : "partial";
      const duration =
        required === null
          ? "irrelevant"
          : p.duration === null || p.project
            ? "unknown"
            : p.duration >= required
              ? "meets"
              : "short";
      const degree =
        category === "Qualifications" &&
        coverage === "full" &&
        needed.has("btech") &&
        p.words.has("btech") &&
        !/\b(pursuing|expected|ongoing|incomplete|enrolled)\b/i.test(p.quote);
      const signal = {
        coverage,
        duration,
        applied:
          category === "Qualifications" && needed.has("btech")
            ? degree && p.applied
            : p.applied,
      };
      if (degree) signal.degreeMatch = true;
      if (p.project) signal.academicProject = true;
      matches.push({
        quote: p.quote,
        hits,
        signal,
      });
    }
    matches.sort(
      (a, b) =>
        b.hits - a.hits || Number(b.signal.applied) - Number(a.signal.applied),
    );
    return { index, category, options: matches.slice(0, 3) };
  });
}
const prompt =
  "Review abstract job requirement evidence for HR. Each requirement has an index and zero or more options. Return exactly one item per index in order. Choose the strongest relevant option by its 1-based position. Use level 0 and option 0 if evidence is absent. Use level 1 for partial coverage, mentions without demonstrated use, or unmet or unknown duration. Level 2 requires full coverage with applied evidence, an explicit degreeMatch, or matching required duration. Academic project work is valid applied evidence of skills and responsibilities, never a bonus or proof of professional tenure. A project heading alone proves nothing. Never infer personal traits, generate questions or recommend a hiring decision.";
const schema = {
  type: "OBJECT",
  properties: {
    items: {
      type: "ARRAY",
      items: {
        type: "OBJECT",
        properties: {
          index: { type: "INTEGER" },
          level: { type: "INTEGER" },
          option: { type: "INTEGER" },
        },
        required: ["index", "level", "option"],
      },
    },
  },
  required: ["items"],
};
function problem(status, message, temporaryGemini = false) {
  throw Object.assign(Error(message), { status, public: true, temporaryGemini });
}
// Use the same evidence limits and quote validation as the structured model.
function rules(criteria, source) {
  const rows = localEvidence(criteria, source);
  const items = rows.map(({ index, category, options }) => {
    let best = { index, level: 0, option: 0 };
    options.forEach(({ signal: s, quote }, i) => {
      if (category === "Experience" &&
          (/\b(education|studied|coursework|degree|school|university|college|student|training)\b/i.test(quote) ||
           !/\b(experience|employment|worked|employed|professional|internship|developer|engineer|analyst|manager)\b/i.test(quote))) return;
      const demonstrated = category === "Qualifications"
        ? s.degreeMatch || (s.applied && /\b(earned|certified|completed)\b/i.test(quote) &&
            !/\b(pursuing|expected|ongoing|incomplete|enrolled)\b/i.test(quote))
        : category === "Experience"
          ? s.duration === "meets" || s.applied
          : s.applied;
      const level = s.coverage === "full" && demonstrated &&
        !["short", "unknown"].includes(s.duration) ? 2 : 1;
      if (level > best.level) best = { index, level, option: i + 1 };
    });
    return best;
  });
  if (!items.some((item) => item.level))
    problem(422, "No matching evidence. Review the resume manually.");
  return validate(JSON.stringify({ items }), rows);
}
async function evaluate(criteria, source, model, otherProvider) {
  const rows = localEvidence(criteria, source);
  if (!rows.some((row) => row.options.length))
    problem(
      422,
      "No matching evidence to evaluate privately. Review the source manually.",
    );
  const signals = rows.map(({ index, category, options }) => ({
    index,
    category,
    options: options.map((o) => o.signal),
  }));
  const content = otherProvider
    ? await otherProvider(prompt, signals)
    : await generate(model, signals);
  return validate(content, rows, otherProvider ? undefined : message =>
    Object.assign(Error("Gemini validation failed. " + message + ". No result saved."),
      { public: true, status: 502 }));
}
async function generate(model, signals, interview) {
  const started = Date.now();
  let response;
  try {
    response = await fetch(
      "https://generativelanguage.googleapis.com/v1beta/models/" +
        model +
        ":generateContent",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-goog-api-key": process.env.GEMINI_API_KEY.trim(),
        },
        body: JSON.stringify({
          contents: [
            {
              role: "user",
              parts: [{ text: interview?.prompt ?? prompt }, { text: JSON.stringify(signals) }],
            },
          ],
          generationConfig: {
            responseMimeType: "application/json",
            responseSchema: interview?.schema ?? schema,
          },
        }),
        redirect: "error",
        signal: AbortSignal.timeout(45000),
      },
    );
  } catch (error) {
    problem(502, error.name === "TimeoutError"
      ? "Gemini request timed out after 45 seconds."
      : "Gemini connection failed before an HTTP response.", true);
  }
  if (!response.ok) {
    const http = response.status;
    const body = await response.json().catch(() => null);
    const error = body?.error;
    const details = Array.isArray(error?.details) ? error.details : [];
    const code = providerCodes.has(error?.status) ? error.status : "UNKNOWN";
    const invalidKey = details.some(d => d?.reason === "API_KEY_INVALID");
    const hint = response.headers.get("retry-after") ??
      details.find(d => typeof d?.retryDelay === "string")?.retryDelay?.replace(/s$/, "");
    const wait = hint == null ? 1500 : Math.max(1000, Math.ceil(Number(hint) * 1000));
    const retry = [500, 502, 503, 504].includes(http) && wait <= 5000 &&
      !invalidKey && code !== "RESOURCE_EXHAUSTED";
    const cause = invalidKey ? "API key invalid" :
      http === 429 ? "rate limit or quota reached" :
      http === 400 ? "request rejected by provider" :
      http === 503 ? "temporarily unavailable" : "request failed";
    const numericCode = Number.isInteger(error?.code) ? error.code : null;
    diagnostics.publish({ http, code, numericCode, elapsedMs: Date.now() - started,
      validation: "not reached" });
    throw Object.assign(Error("Gemini " + cause + " (HTTP " + http + ", " +
      code + (numericCode && numericCode !== http ? " " + numericCode : "") +
      "). No result saved."), {
      public: true, status: http === 429 ? 429 : 502,
      temporaryGemini: [408, 429, 500, 502, 503, 504].includes(http),
      retryDelayMs: retry ? wait : null,
    });
  }
  try {
    const body = await response.json();
    const candidate = body.candidates?.[0];
    const finish = ["STOP", "MAX_TOKENS", "SAFETY", "RECITATION", "OTHER"]
      .includes(candidate?.finishReason) ? candidate.finishReason : "UNKNOWN";
    diagnostics.publish({ http: response.status, finish, elapsedMs: Date.now() - started,
      tokens: Number.isInteger(body.usageMetadata?.totalTokenCount) ? body.usageMetadata.totalTokenCount : null });
    if (!candidate) throw Error();
    if (candidate.finishReason !== "STOP") {
      if (interview && candidate.finishReason === "MAX_TOKENS")
        throw interview.invalid("Gemini truncated the response");
      problem(502, "Gemini stopped generation (" + finish + "). No result saved.");
    }
    return candidate.content.parts
      .filter((x) => !x.thought)
      .map((x) => x.text)
      .join("");
  } catch (error) {
    if (error.public) throw error;
    if (error.name === "TimeoutError")
      problem(502, "Gemini response body timed out after 45 seconds.", true);
    if (interview) {
      if (error.public || error.invalidInterview) throw error;
      throw interview.invalid("Missing Gemini candidate or response content");
    }
    problem(502, "Incomplete Gemini response.");
  }
}
function validate(content, rows, invalid) {
  try {
    const raw = JSON.parse(content);
    if (invalid && (!Array.isArray(raw?.items) || Object.keys(raw).length !== 1))
      throw invalid("Expected a JSON object containing only items");
    if (invalid && raw.items.length !== rows.length)
      throw invalid("Expected " + rows.length + " items, received " + raw.items.length);
    const items = z
      .array(
        z.strictObject({
          index: z.number().int(),
          level: z.number().int().min(0).max(2),
          option: z.number().int().min(0).max(3),
        }),
      )
      .length(rows.length)
      .parse(raw.items);
    return {
      items: items.map(({ index, level, option }, i) => {
        const reject = (detail) => {
          throw invalid ? invalid("Item " + i + " (" + rows[i].category + ") " + detail) : Error();
        };
        if (index !== i) reject("expected index " + i + ", received " + index);
        if (!level !== !option) reject("level and option must both be zero or both positive");
        if (!level)
          return {
            level,
            quote: null,
            reason: "Insufficient matching evidence. Review manually.",
          };
        if (!rows[i].options[option - 1]) reject("option " + option + " has no evidence");
        const { quote, signal } = rows[i].options[option - 1];
        const { coverage, duration, applied } = signal;
        if (
          level === 2 &&
          (coverage !== "full" ||
            ["unknown", "short"].includes(duration) ||
            (!applied && !signal.degreeMatch && duration !== "meets"))
        )
          reject("level 2 unsupported by option " + option + " (" + coverage +
            " coverage, duration " + duration + ", applied " + applied + ")");
        const reason = [
          coverage === "full" ? "Full term match" : "Partial term match",
          signal.degreeMatch
            ? "matching qualification"
            : applied
              ? "action described"
              : "mention only",
          signal.academicProject ? "academic project" : "",
          duration === "irrelevant" ? "" : "duration " + duration,
        ]
          .filter(Boolean)
          .join(", ");
        return { level, quote, reason };
      }),
    };
  } catch (error) {
    if (invalid) {
      if (error.invalidInterview || error.public) {
        diagnostics.publish({ validation: error.message });
        throw error;
      }
      const issue = error.issues?.[0];
      const detail = issue ? "Invalid items." + issue.path.join(".") + " (" + issue.code + ")" : "Malformed JSON";
      diagnostics.publish({ validation: detail });
      throw invalid(detail);
    }
    problem(
      502,
      "Provider returned incomplete or unsupported evidence. No result saved.",
    );
  }
}
module.exports = { evaluate, localEvidence, rules, generate, schema, prompt, validate, retryTransient };
