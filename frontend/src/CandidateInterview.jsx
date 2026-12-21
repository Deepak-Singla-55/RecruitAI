import { lazy, Suspense, useEffect, useState } from "react";
import { api } from "./api";
const VoiceInterview = lazy(() => import("./VoiceInterview"));
export default function CandidateInterview() {
  const [token] = useState(() => location.hash.slice(1));
  const [job, setJob] = useState(null);
  const [error, setError] = useState("");
  useEffect(() => {
    history.replaceState(null, "", "/interview");
    api("public/interview", "POST", { token, action: "details" })
      .then(setJob)
      .catch(() =>
        setError(
          "This link is unavailable. Reopen the original invitation or contact your recruiter.",
        ),
      );
  }, [token]);
  return (
    <section className="entry panel">
      <div className="voice">
        <strong>RecruitAI</strong>
        {error ? (
          <p role="alert">{error}</p>
        ) : !job ? (
          <p>Checking invitation...</p>
        ) : (
          <>
            <h1>{job.title}</h1>
            <strong>
              {job.location} / {job.employment}
            </strong>
            <p style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>
              {job.description}
            </p>
            <p>
              An AI voice agent will ask screening questions. HR reviews your
              answers and makes the hiring decision.
            </p>
            <p>
              Choose a quiet place and allow microphone access when prompted.
              You can start once. Keep this tab open until you finish.
            </p>
            <small>Start before {new Date(job.expires).toLocaleString()}</small>
          </>
        )}
      </div>
      {job && (
        <Suspense fallback={<p>Loading interview...</p>}>
          <VoiceInterview token={token} />
        </Suspense>
      )}
    </section>
  );
}
