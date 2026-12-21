import { useState } from "react";
import { api } from "./api";
export function Verify({ token }) {
  const [sent, setSent] = useState(false),
    [verified, finish] = useState(false),
    [code, type] = useState(""),
    [busy, wait] = useState(false),
    [error, report] = useState("");
  async function verify() {
    wait(true);
    try {
      await api("public/verify", "POST", {
        token,
        code: sent ? code : undefined,
      });
      report("");
      if (sent) finish(true);
      else setSent(true);
    } catch (e) {
      report(e.message);
    } finally {
      wait(false);
    }
  }
  if (verified) return <strong>Phone verified.</strong>;
  return (
    <>
      <small>
        Optional screening calls require a verified phone. Complete verification
        within 15 minutes here. Your application is already saved.
      </small>
      {sent && (
        <label>
          SMS code
          <input
            autoComplete="one-time-code"
            inputMode="numeric"
            value={code}
            onChange={(e) => type(e.target.value)}
          />
        </label>
      )}
      <button
        type="button"
        className="primary"
        disabled={busy || (sent && !code)}
        onClick={verify}
      >
        {sent ? "Verify code" : "Send me an SMS code"}
      </button>
      {error && <span role="alert">{error}</span>}
    </>
  );
}
export function Evidence({ result, transcript }) {
  const turns = transcript?.split(/\r?\n/);
  return (
    <div className="copy">
      <strong>
        {result.provider === "Rule-based"
          ? "Rule-based fallback"
          : result.provider ? "AI · " + result.provider : "Provider unknown"}
        {" \u00b7 "}
        {result.evidence
          ? "Requirement evidence"
          : "Legacy skill coverage"} · {result.score}%
      </strong>
      {result.provider === "Rule-based" && (
        <small>
          Gemini was temporarily unavailable. Local rules scored weighted
          evidence at 0%, 50% or 100% per requirement. HR makes the decision.
        </small>
      )}
      {result.fresher && (
        <small>
          Fresher role. Professional experience excluded from scoring.
        </small>
      )}
      {(result.evidence || result.strengths).map((s, i) => (
        <p key={i}>
          <b>{s.skill}</b> {s.answerStatus && s.answerStatus !== "answered"
            ? "Unscored" : ["Insufficient", "Partial", "Supported"][s.level]}{" "}
          {s.reason} {s.quote && <q>{s.quote}</q>}
          {s.answerLines?.map(line => turns?.[line - 1]?.startsWith("user:") && (
            <small key={line}>Candidate reply (line {line}) · {turns[line - 1].slice(5).trim()}</small>
          ))}
        </p>
      ))}
      {!result.evidence && (
        <p>Missing evidence · {result.missing.join(", ") || "None"}</p>
      )}
      <small>HR review required. Verify every claim against the source.</small>
    </div>
  );
}
export function Retention({ p, run }) {
  const path = "applications/" + p.id;
  return (
    <details>
      <summary className="row">Retention and deletion</summary>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          const f = new FormData(e.currentTarget);
          run(path + "/retention", "PUT", {
            resume: f.get("resume") || null,
            application: f.get("application") || null,
          });
        }}
      >
        <small>
          Dates take effect when the administrator runs the purge command. Blank
          dates keep data until manual deletion.
        </small>
        {p.has_resume && (
          <label>
            Remove resume and scores on
            <input
              type="date"
              name="resume"
              defaultValue={p.resume_until || ""}
            />
          </label>
        )}
        <label>
          Remove application and all its local data on
          <input
            type="date"
            name="application"
            defaultValue={p.application_until || ""}
          />
        </label>
        <button className="primary">Save dates</button>
        {p.has_resume && (
          <button
            type="button"
            onClick={() =>
              window.confirm(
                "Permanently erase this resume and all its scores?",
              ) && run("resumes/" + p.id, "DELETE", { confirm: true })
            }
          >
            Delete resume now
          </button>
        )}
        <button
          type="button"
          onClick={() =>
            window.confirm(
              "Permanently erase the application, resume, scores, interviews and local call records? External provider copies are separate.",
            ) && run(path, "DELETE", { confirm: true })
          }
        >
          Delete application now
        </button>
      </form>
    </details>
  );
}
