import { useEffect, useRef, useState } from "react";
import { ConversationProvider, useConversation } from "@elevenlabs/react";
import { api } from "./api";

function duration(seconds) {
  return [Math.floor(seconds / 60), seconds % 60]
    .map((n) => String(n).padStart(2, "0"))
    .join(":");
}
export default function VoiceInterview({ application, token }) {
  return (
    <ConversationProvider>
      <Session token={token} application={application} />
    </ConversationProvider>
  );
}
function Session({ application, token }) {
  const [used, markUsed] = useState(false);
  const [consent, allow] = useState(false);
  const [phase, setPhase] = useState("Ready");
  const [elapsed, setElapsed] = useState(0);
  const [result, setResult] = useState(null);
  const [error, report] = useState("");
  const session = useRef(null);
  const active = useRef(false);
  const mounted = useRef(false);
  const timer = useRef(null);
  const request = useRef(0);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      active.current = false;
      clearInterval(timer.current);
    };
  }, []);
  async function sync(id, attempt = 0) {
    if (!mounted.current || session.current?.id !== id) return;
    try {
      const row = await api("calls/" + id + "/refresh", "POST", {});
      if (!mounted.current || session.current?.id !== id) return;
      if (["done", "failed"].includes(row.status)) {
        setPhase(
          row.status === "done" ? "Completed" : "Provider reported failure",
        );
        setResult(row);
        if (row.duration_seconds != null) setElapsed(row.duration_seconds);
        return;
      }
    } catch (e) {
      if (e.status === 401) {
        setPhase("Sign in again to check history");
        return;
      }
    }
    if (!mounted.current || session.current?.id !== id) return;
    if (attempt >= 8) {
      setPhase("Awaiting provider confirmation. Check history later.");
      return;
    }
    setTimeout(
      () => sync(id, attempt + 1),
      Math.min(10000, 2000 * (attempt + 1)),
    );
  }
  function finish() {
    if (!active.current) return;
    active.current = false;
    clearInterval(timer.current);
    if (!mounted.current) return;
    allow(false);
    if (token && session.current) {
      setPhase("Session ended. HR will review your interview.");
      return;
    }
    const id = session.current?.id;
    if (!id) {
      setPhase("Stopped");
      return;
    }
    setPhase("Retrieving conversation");
    void sync(id);
  }
  useEffect(() => {
    if (phase !== "Connected") return;
    const start = Date.now();
    timer.current = setInterval(
      () => setElapsed(Math.floor((Date.now() - start) / 1000)),
      1000,
    );
    return () => clearInterval(timer.current);
  }, [phase]);
  const voice = useConversation({
    onConnect: ({ conversationId }) => {
      if (!active.current || conversationId !== session.current?.conversation) {
        voice.endSession();
        report("Session identity could not be confirmed.");
        finish();
        return;
      }
      // Establish the provider record early so closing the page will not lose history.
      if (!token)
        void api("calls/" + session.current.id + "/refresh", "POST", {}).catch(
          () => {},
        );
      setPhase("Connected");
    },
    onDisconnect: finish,
    onError: () => {
      report("Interview interrupted. Check the microphone and agent settings.");
      finish();
    },
  });
  async function start() {
    if (!consent || active.current) return;
    const n = ++request.current;
    session.current = null;
    active.current = true;
    setResult(null);
    report("");
    setElapsed(0);
    setPhase("Requesting microphone");
    try {
      if (!navigator.mediaDevices?.getUserMedia)
        throw Error("Microphone access needs HTTPS or localhost.");
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      stream.getTracks().forEach((t) => t.stop());
      if (!active.current || request.current !== n) return;
      setPhase("Connecting");
      const data = token
        ? await api("public/interview", "POST", {
            token,
            action: "start",
            consent: true,
          })
        : await api("applications/" + application + "/voice", "POST", {
            consent: true,
          });
      if (!active.current || request.current !== n) return;
      if (token) markUsed(true);
      session.current = { id: data.id, conversation: data.conversation };
      await voice.startSession({
        connectionType: "websocket",
        signedUrl: data.signedUrl,
        dynamicVariables: data.dynamicVariables,
      });
    } catch (e) {
      if (!mounted.current || request.current !== n) return;
      report(
        e.status
          ? e.message
          : "Unable to start. Check microphone permission, HTTPS and connectivity.",
      );
      finish();
    }
  }
  const running = ["Requesting microphone", "Connecting", "Connected"].includes(
    phase,
  );
  return (
    <div className="voice">
      <h2>AI Voice Interview</h2>
      <small>Browser audio only · No phone call</small>
      <label className="check">
        <input
          type="checkbox"
          checked={consent}
          disabled={used || running}
          onChange={(e) => allow(e.target.checked)}
        />
        I consent to microphone use, ElevenLabs audio processing and possible
        recording, transcription, summary storage and anonymized AI review by
        HR.
      </label>
      <div role="status">
        {phase} · {duration(elapsed)}
        {phase === "Connected" &&
          (voice.isSpeaking ? " · Speaking" : " · Listening")}
      </div>
      <div className="voice-actions">
        <button
          type="button"
          className="primary"
          disabled={
            used || !consent || running || phase === "Retrieving conversation"
          }
          onClick={start}
        >
          Start Interview
        </button>
        <button
          type="button"
          disabled={!running}
          onClick={() => {
            request.current++;
            voice.endSession();
            finish();
          }}
        >
          End Interview
        </button>
      </div>
      {error && <div role="alert">{error}</div>}
      {result?.summary && <div className="copy">{result.summary}</div>}
      {result?.transcript && (
        <details className="copy">
          <summary>Transcript</summary>
          {result.transcript}
        </details>
      )}
      {result?.status === "done" && (
        <small>
          Open Voice history for evaluation. Only available provider results are
          shown.
        </small>
      )}
    </div>
  );
}
