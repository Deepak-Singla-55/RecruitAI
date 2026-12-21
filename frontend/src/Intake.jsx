import { useEffect, useState } from "react";
import { api } from "./api";

export default function Intake({ jobs, load }) {
  const [data, set] = useState(null),
    [message, report] = useState(""),
    [busy, wait] = useState(false);
  useEffect(() => {
    let current = true;
    api("intake")
      .then((next) => {
        if (current) set(next);
      })
      .catch((e) => {
        if (current) report(e.message);
      });
    return () => {
      current = false;
    };
  }, [jobs]);
  const latest = data?.recent?.find((r) => r.execution_id);
  const latestReview = data?.review.find(
    (item) => item.import_id === latest?.id,
  );
  async function save(path, method, body) {
    wait(true);
    try {
      const result = await api(path, method, body);
      set(await api("intake"));
      await load();
      report(
        result.state
          ? "Review saved / " + result.state
          : "Email settings saved",
      );
    } catch (e) {
      report(e.message);
    } finally {
      wait(false);
    }
  }
  return (
    <div className="intake">
      <h2>Email applications</h2>
      <p role="status">{message}</p>
      {data && (
        <>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const f = new FormData(e.currentTarget);
              save("intake", "PUT", {
                mailbox: f.get("mailbox").trim(),
                enabled: f.has("enabled"),
                evaluate: f.has("evaluate"),
              });
            }}
          >
            <label>
              Public recruiting address
              <input
                type="email"
                name="mailbox"
                defaultValue={data.mailbox}
                placeholder="careers@example.org"
              />
            </label>
            <label className="check">
              <input
                type="checkbox"
                name="enabled"
                defaultChecked={data.enabled}
              />
              Accept new Gmail imports and show application instructions
            </label>
            <label className="check">
              <input
                type="checkbox"
                name="evaluate"
                defaultChecked={data.evaluate}
              />
              Automatically evaluate new email resumes with Gemini.
              Local rules apply if temporary failures persist after retries.
            </label>
            <small>
              Only messages labeled RecruitAI-Applications with the exact
              subject RecruitAI Application # followed by a job ID qualify.
              Publish Resume Collection in n8n to start polling.
            </small>
            {data.enabled && !data.published && (
              <small>
                Public email instructions are hidden. The collection workflow is
                unpublished or unavailable.
              </small>
            )}
            {!data.configured && (
              <small>Import credential missing on the backend.</small>
            )}
            <button className="primary" disabled={busy}>
              Save email settings
            </button>
          </form>
          {data.enabled && data.published && (
            <small>
              Collection workflow published / Gmail checks every minute
            </small>
          )}
          {data.enabled && !jobs.some((j) => j.status === "published") && (
            <p role="alert">
              No published jobs. Publish an approved role in Jobs before
              collecting applications automatically.
            </p>
          )}
          {latest && (
            <div aria-live="polite">
              <p>
                <strong>Latest automatic import</strong> / n8n #
                {latest.execution_id} /{" "}
                {new Date(latest.created_at).toLocaleString()}
              </p>
              {latest.state === "review" ? (
                <p>
                  Received and held for HR review.{" "}
                  {latestReview?.reasons?.join(". ")}. Verify the details below
                  before creating the application and starting evaluation.
                </p>
              ) : (
                <p>
                  {latest.state}
                  {latest.application_id &&
                    " / Application #" + latest.application_id}
                </p>
              )}
            </div>
          )}
          <details>
            <summary>Recent email imports</summary>
            {data.recent?.length ? (
              data.recent.map((r) => (
                <p key={r.id}>
                  #{r.id} / {new Date(r.created_at).toLocaleString()} /{" "}
                  {r.state}
                  {r.application_id && " / Application #" + r.application_id}
                  {r.execution_id && " / n8n #" + r.execution_id}
                </p>
              ))
            ) : (
              <small>No imports recorded.</small>
            )}
          </details>
          <h2>Needs HR review ({data.review.length})</h2>
          {data.review.map((item) => (
            <Review
              key={item.import_id}
              item={item}
              jobs={jobs}
              save={save}
              busy={busy}
            />
          ))}
        </>
      )}
    </div>
  );
}
function Review({ item, jobs, save, busy }) {
  const [text, show] = useState("");
  const path = "intake/" + item.import_id;
  return (
    <details>
      <summary>
        #{item.import_id} / {item.subject} / {item.sender}
      </summary>
      <p>{item.reasons?.join(" / ")}</p>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          save(path, "POST", Object.fromEntries(new FormData(e.currentTarget)));
        }}
      >
        <small>
          Verify the applicant address and job against the document before
          importing. Enter the confirmed address if the sender differs.
        </small>
        <button
          type="button"
          onClick={async () => {
            try {
              show((await api(path)).extracted);
            } catch (e) {
              show(e.message);
            }
          }}
        >
          Preview resume text
        </button>
        {text && <div className="copy">{text}</div>}
        <label>
          Candidate email
          <input
            required
            name="email"
            type="email"
            defaultValue={item.contact.conflict ? "" : item.sender}
          />
        </label>
        <label>
          Published job
          <select name="job" required defaultValue="">
            <option value="">Select job</option>
            {jobs
              .filter((j) => j.status === "published")
              .map((j) => (
                <option value={j.id} key={j.id}>
                  #{j.id} / {j.title}
                </option>
              ))}
          </select>
        </label>
        <div className="row">
          <button
            className="primary"
            disabled={busy || !jobs.some((j) => j.status === "published")}
          >
            Import application
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() =>
              window.confirm("Discard this pending document?") &&
              save(path, "POST", { dismiss: true })
            }
          >
            Dismiss
          </button>
        </div>
      </form>
    </details>
  );
}
