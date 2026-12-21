// Keep original section lines as evidence. Never infer credentials from a job title.
const headings = {
  skills:
    "(?:technical |core |key |professional )?skills|technologies|competencies|tech stack",
  education: "education(?:al background)?|academics|academic qualifications",
  experience:
    "(?:(?:work|professional|employment|relevant) )?experience|employment history|work history",
  qualifications:
    "(?:relevant |professional )?qualifications|certifications?|licenses?|credentials|training",
  other:
    "projects?|summary|references|languages|interests|contact|awards|objective|profile",
};
module.exports = function extract(text, skills = []) {
  const sections = {
    skills: [],
    education: [],
    experience: [],
    qualifications: [],
  };
  let current;
  for (let line of text.split(/\r?\n/)) {
    line = line.trim().replace(/^[•*#-]+\s*/, "");
    if (!line) continue;
    for (const [name, pattern] of Object.entries(headings)) {
      const match = line.match(
        new RegExp("^(?:" + pattern + ")(?:\\s*[:–-]\\s*(.*)|$)", "i"),
      );
      if (match) {
        current = name;
        line = match[1] || "";
        break;
      }
    }
    if (!line) continue;
    if (current === "skills")
      sections.skills.push(
        ...line
          .split(/[,;|•]/)
          .map((x) => x.trim())
          .filter(Boolean),
      );
    else if (sections[current]) sections[current].push(line);
    else if (
      /\b(bachelor|master|phd|university|college|b\.tech|bsc|mba)\b/i.test(line)
    )
      sections.education.push(line);
    else if (/\b(certified|certification|license)\b/i.test(line))
      sections.qualifications.push(line);
    else if (
      /\b(?:19|20)\d\d\s*[-–]\s*(?:present|current|(?:19|20)\d\d)/i.test(line)
    )
      sections.experience.push(line);
  }
  for (const skill of skills) {
    const escaped = skill.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    if (
      new RegExp("(?:^|[^a-z0-9])" + escaped + "(?=$|[^a-z0-9])", "i").test(
        text,
      )
    )
      sections.skills.push(skill);
  }
  sections.skills = [
    ...new Map(sections.skills.map((x) => [x.toLowerCase(), x])).values(),
  ];
  return sections;
};
