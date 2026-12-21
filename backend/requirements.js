// Match aliases only in the search index. Evidence must retain the original wording.
function normalize(text) {
  return text
    .toLowerCase()
    .replace(/\brest(?:ful)?[\s-]+(?:apis?|endpoints?)\b/g, "rest api")
    .replace(
      /\b(?:b\s*\.?\s*tech(?:nology)?|bachelor of technology)\b\.?/g,
      "btech",
    )
    .replace(/\bcomputer science\s*(?:and|&)\s*engineering\b/g, "cse")
    .replace(/\bbtech\s+(?:in\s+)?cse\b/g, "btech cse")
    .replace(/\b(?:building|built)\b/g, "build")
    .replace(
      /\b(implement|develop|test|design|deploy|maintain)(?:ed|ing)\b/g,
      "$1",
    );
}
const entry =
  /\b(?:freshers?|entry[- ]level|new graduates?|recent graduates?|graduate trainees?)\b/i;
const optional =
  /\b(?:no (?:prior |previous |professional |work |industry )*(?:experience|exp)\b|(?:professional |work |industry )?experience (?:is )?(?:not (?:required|mandatory|necessary)|optional)|(?:0|zero)(?:\s*(?:-|–|to)\s*\d+)?\s*(?:years?|yrs?)\b)/i;
function criteriaFor(job, call) {
  const experience = job.experience?.trim() || "";
  const description = job.description || "";
  const fresher =
    entry.test(job.title || "") ||
    entry.test(experience) ||
    optional.test(experience) ||
    /^(?:0|zero)(?:\s*(?:-|\u2013|to)\s*\d+)?$/i.test(experience) ||
    optional.test(description) ||
    /\b(?:entry[- ]level|freshers? (?:are )?(?:eligible|welcome|can apply)|open to freshers?|recent graduates? welcome)\b/i.test(
      description,
    );
  // Remove eligibility wording without changing the weight of actual responsibilities.
  const duties = fresher
    ? description
        .replace(
          /\b(?:no (?:prior |previous |professional |work |industry )*experience(?: (?:is )?(?:required|needed|necessary))?|(?:professional |work |industry )?experience (?:is )?(?:not (?:required|mandatory|necessary)|optional))\b/gi,
          "",
        )
        .replace(
          /\b(?:0|zero)(?:\s*(?:-|–|to)\s*\d+)?\s*(?:years?|yrs?)\b(?: of)?(?: professional| work| industry)?(?: experience)?/gi,
          "",
        )
        .replace(
          /\b(?:freshers?|entry[- ]level|new graduates?|recent graduates?|graduate trainees?)(?: (?:are )?(?:welcome|eligible|can apply))?\b/gi,
          "",
        )
        .replace(
          /\b(?:[1-9]\d*\+?\s*(?:years?|yrs?)\s+(?:of\s+)?(?:prior |professional |industry |work )*experience)(?: (?:is )?(?:preferred|optional))?\b/gi,
          "",
        )
        .replace(/^[\s.,;:-]+|[\s.,;:-]+$/g, "")
    : description;
  const criteria = [];
  const weights = [];
  function add(label, value, weight) {
    if (value) {
      criteria.push(label + ": " + value);
      weights.push(weight);
    }
  }
  add("Responsibilities", duties, 3);
  const seen = new Set();
  for (const skill of job.skills) {
    const key = normalize(skill).trim();
    if (!seen.has(key)) add("Skill", skill, 1);
    seen.add(key);
  }
  if (!fresher) add("Experience", experience, 2);
  add("Qualifications", job.qualifications, 2);
  if (call)
    for (const question of job.questions || []) add("Question", question, 2);
  return { criteria, weights, fresher };
}
module.exports = { normalize, criteriaFor };
