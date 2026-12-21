export const stages = [
  "Applied",
  "Shortlisted",
  "Interview",
  "Offer",
  "Hired",
  "Declined",
];
export const colors = [
  "#447bb8",
  "#8771bd",
  "#087f8c",
  "#d99834",
  "#35956f",
  "#ac4551",
];
export function day(offset = 0) {
  const d = new Date();
  d.setDate(d.getDate() + offset);
  return [
    d.getFullYear(),
    String(d.getMonth() + 1).padStart(2, "0"),
    String(d.getDate()).padStart(2, "0"),
  ].join("-");
}
export const dateLabel = (d) =>
  new Date(d + "T12:00").toLocaleDateString("en-IN", {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
export const timeLabel = (t) =>
  new Date("2026-01-01T" + t).toLocaleTimeString("en-IN", {
    hour: "numeric",
    minute: "2-digit",
  });
