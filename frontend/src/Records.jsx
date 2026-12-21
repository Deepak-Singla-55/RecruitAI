import { useState, useEffect } from "react";
import { Evidence } from "./Controls";
import { api } from "./api";
export default function Records({ page, run, db }) {
  const [rows, set] = useState(null),
    [error, report] = useState("");
  useEffect(() => {
    let active = true;
    api({ 8: "reports", 9: "activity", 10: "calls" }[page])
      .then((data) => {
        if (active) set(data);
      })
      .catch((e) => report(e.message));
    return () => {
      active = false;
    };
  }, [page, db]);
  if (error) return <p role="alert">{error}</p>;
  if (!rows) return <p>Loading…</p>;
  return (
    <section className="panel records">
      {page === 8 && (
        <div className="row">
          <strong>Current stages by job</strong>
          <a href="/api/reports.csv">Export CSV</a>
        </div>
      )}
      {!rows.length ? (
        <p>No records yet.</p>
      ) : page === 8 ? (
        <div className="scroll">
          <table>
            <thead>
              <tr>
                {Object.keys(rows[0]).map((k) => (
                  <th key={k}>
                    {k.endsWith("_calls")
                      ? "Twilio " + k.split("_")[0]
                      : k.replaceAll("_", " ")}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.id}>
                  {Object.entries(row).map(([k, v]) => (
                    <td key={k}>{v}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        rows.map((r) => (
          <div key={r.id} className="row">
            <small>{new Date(r.created_at).toLocaleString()}</small>
            {page === 9 ? (
              <>
                <strong>
                  {r.action} #{r.entity_id}
                </strong>
                <span>{r.email || "System or public"}</span>
              </>
            ) : (
              <>
                <strong>
                  {r.channel === "browser"
                    ? "Browser interview"
                    : "Twilio phone call"}
                  {" / "}
                  {r.name} · {r.status}
                </strong>
                {r.duration_seconds != null && (
                  <small>{r.duration_seconds}s</small>
                )}
                {r.conversation && (
                  <button
                    className="link"
                    onClick={() =>
                      run("calls/" + r.id + "/refresh", "POST", {})
                    }
                  >
                    Refresh from ElevenLabs
                  </button>
                )}
                {r.status === "done" &&
                  (r.channel === "browser"
                    ? r.voice_consent_at
                    : r.recording_consent) && (
                    <>
                      {r.channel === "browser" ? null : db.integrations
                          .recording ? (
                        <a href={"/api/calls/" + r.id + "/recording"}>
                          Download authorized recording
                        </a>
                      ) : (
                        <small>Recording access unconfigured</small>
                      )}
                      {r.transcript && r.requirements && (
                        <button
                          disabled={!db.integrations.ai.configured}
                          onClick={() =>
                            window.confirm(
                              "Evaluate the saved transcript with " + db.integrations.ai.name +
                                " using anonymous evidence signals? A valid result replaces the current evaluation.",
                            ) && run("calls/" + r.id + "/evaluate", "POST", {})
                          }
                        >
                          {db.integrations.ai.configured
                            ? r.evaluation ? "Re-evaluate answers" : "Evaluate saved answers"
                            : db.integrations.ai.name + " unconfigured"}
                        </button>
                      )}
                      {r.evaluation && <Evidence result={r.evaluation} transcript={r.transcript} />}
                    </>
                  )}
                {r.summary && <p>{r.summary}</p>}
                {r.transcript && (
                  <details>
                    <summary>Transcript</summary>
                    {r.transcript}
                  </details>
                )}
              </>
            )}
          </div>
        ))
      )}
    </section>
  );
}
