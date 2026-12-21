import Intake from "./Intake";
import { useState, useEffect, useRef } from "react";
import {
  FileSearch,
  ListChecks,
  ChartColumn,
  History,
  RefreshCw,
  Phone,
  LayoutDashboard,
  BriefcaseBusiness,
  Users,
  Columns3,
  CalendarDays,
  Settings,
  PanelLeft,
  Search,
  Bell,
  ChevronDown,
  Plus,
  ArrowRight,
  ChevronRight,
  Video,
  X,
  UserCheck,
  CalendarCheck,
  Menu,
} from "lucide-react";
import { day, dateLabel, timeLabel, colors, stages } from "./data";
import "./App.css";

const pages = [
  "Dashboard",
  "Jobs",
  "Candidates",
  "Pipeline",
  "Interviews",

  "Settings",
  "Resume Screening",
  "Shortlisted Candidates",
  "Reports",
  "Activity logs",
  "Voice history",
];
const icons = [
  LayoutDashboard,
  BriefcaseBusiness,
  Users,
  Columns3,
  CalendarDays,

  Settings,
  FileSearch,
  ListChecks,
  ChartColumn,
  History,
  Phone,
];
import { api, localParts } from "./api";
import {
  Entry,
  JobForm,
  JobList,
  ApplicationFields,
  Review,
  Interview,
} from "./Forms";
import Records from "./Records";
function Avatar({ name }) {
  return (
    <span
      className="avatar"
      style={{ "--ink": colors[name.charCodeAt(0) % 5] }}
    >
      {name
        .split(" ")
        .slice(0, 2)
        .map((n) => n[0])}
    </span>
  );
}
async function fetchWorkspace() {
  const data = await api("workspace");
  data.people = data.people.map((p) => ({ ...p, ...localParts(p.starts_at) }));
  return data;
}
function App() {
  const [db, set] = useState(null),
    [error, report] = useState(""),
    [ready, loaded] = useState(false);
  const jobId = window.location.pathname.match(/^\/apply\/(\d+)\/?$/)?.[1];
  const request = useRef(0);
  async function load() {
    const number = ++request.current;
    const data = await fetchWorkspace();
    if (request.current === number) set(data);
    return data;
  }
  useEffect(() => {
    let active = true;
    if (!jobId)
      fetchWorkspace()
        .then((data) => {
          if (active) set(data);
        })
        .catch((e) => {
          if (active && e.status !== 401) report(e.message);
        })
        .finally(() => {
          if (active) loaded(true);
        });
    return () => {
      active = false;
    };
  }, [jobId]);
  if (jobId || (!db && ready))
    return (
      <Entry
        jobId={jobId}
        error={error}
        login={async (fields) => {
          await api("login", "POST", fields);
          await load();
          report("");
        }}
      />
    );
  if (!db) return <article>Loading RecruitAI...</article>;
  return (
    <Workspace
      db={db}
      load={load}
      signOut={() => {
        request.current++;
        set(null);
      }}
    />
  );
}
function Workspace({ db, load, signOut }) {
  const [busy, wait] = useState(false);
  async function run(path, method, body, reopen) {
    if (busy) return;
    wait(true);
    try {
      await api(path, method, body);
      if (path === "logout") return signOut();
      const fresh = await load();
      open(reopen ? fresh.people.find((p) => p.id === reopen) : null);
      skip(0);
    } catch (e) {
      if (e.status === 401) signOut();
      else window.alert(e.message);
    } finally {
      wait(false);
    }
  }
  const { people, jobs, profile } = db;
  const [page, go] = useState(0),
    [small, toggle] = useState(false),
    [mobile, show] = useState(false),
    [query, search] = useState(""),
    [role, filter] = useState(""),
    [stage, select] = useState(""),
    [modal, open] = useState(null),
    [period, range] = useState(60),
    [health, status] = useState(""),
    [offset, skip] = useState(0),
    [date, pick] = useState(day());
  const [days, limit] = useState(0);
  const input = useRef(null);
  useEffect(() => {
    if (modal || busy) return;
    const timer = setInterval(() => {
      if (!document.hidden)
        load().catch((e) => {
          if (e.status === 401) signOut();
          else status("Refresh failed");
        });
    }, 30000);
    return () => clearInterval(timer);
  }, [modal, busy, load, signOut]);
  useEffect(() => {
    function key(e) {
      if (e.key === "Escape") {
        open(null);
        show(false);
      }
      if ((e.ctrlKey || e.metaKey) && e.key === "k") {
        e.preventDefault();
        input.current.focus();
      }
    }
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, []);
  function nav(p, r = "", s = "") {
    limit(0);
    go(p);
    filter(r);
    select(s);
    search("");
    show(false);
    open(null);
    skip(0);
    pick(day());
    window.scrollTo(0, 0);
  }
  const list = people.filter(
    (p) =>
      (!days || p.date >= day(1 - days)) &&
      (page !== 7 || p.stage === 1) &&
      (!role || String(p.job_id) === role) &&
      (stage === "" || p.stage === +stage) &&
      [p.name, p.role, p.email]
        .join(" ")
        .toLowerCase()
        .includes(query.trim().toLowerCase()),
  );
  const meetings = people
    .filter((p) => p.meeting === date)
    .sort((a, b) => a.time.localeCompare(b.time));
  const recent = people.filter((p) => p.date >= day(1 - period));
  const counts = stages.map(
    (_, i) => recent.filter((p) => p.stage === i).length,
  );
  const jobOptions = jobs.map((j) => (
    <option key={j.id} value={j.id}>
      {j.title} · #{j.id}
    </option>
  ));
  const stageOptions = stages.map((s, i) => (
    <option key={s} value={i}>
      {s}
    </option>
  ));
  const action = (label, p) => (
    <button className="link" onClick={() => nav(p)}>
      {label}
      <ArrowRight />
    </button>
  );
  const badge = (p) => (
    <span className="badge" style={{ "--ink": colors[p.stage] }}>
      {stages[p.stage]}
    </span>
  );
  const filters = (
    <div className="filters">
      {days > 0 && (
        <button
          onClick={() => {
            limit(0);
            skip(0);
          }}
        >
          Last {days} days
          <X />
        </button>
      )}
      <select
        aria-label="Job"
        value={role}
        onChange={(e) => {
          filter(e.target.value);
          skip(0);
        }}
      >
        <option value="">All jobs</option>
        {jobOptions}
      </select>
      {page === 2 && (
        <select
          aria-label="Stage"
          value={stage}
          onChange={(e) => {
            select(e.target.value);
            skip(0);
          }}
        >
          <option value="">All stages</option>
          {stageOptions}
        </select>
      )}
    </div>
  );
  const table = (
    <section className="panel table">
      <div className="row">
        <h2>
          {page ? "Applications (" + list.length + ")" : "Recent applications"}
        </h2>
        {page ? filters : action("View all", 2)}
      </div>
      <div className="scroll">
        <table>
          <thead>
            <tr>
              {[
                "Candidate",
                "Position",
                "Stage",
                page === 6 ? "Evidence score" : "Source",
                "Applied on",
                "",
              ].map((t) => (
                <th key={t}>{t}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {list.slice(offset, offset + (page ? 10 : 4)).map((p) => (
              <tr key={p.id} onClick={() => open(p)}>
                <td>
                  <button className="person">
                    <Avatar name={p.name} />
                    {p.name}
                  </button>
                </td>
                <td>
                  {p.role} · #{p.job_id}
                </td>
                <td>{badge(p)}</td>
                <td>
                  {page === 6
                    ? p.result
                      ? p.result.score +
                        "% \u00b7 " +
                        (p.result.provider === "Rule-based"
                          ? "Rule-based fallback"
                          : p.result.provider ? "AI · " + p.result.provider : "Provider unknown")
                      : "Unscreened"
                    : p.import_status
                      ? "Email / " + (p.result ? "evaluated" : p.import_status)
                      : p.source}
                </td>
                <td>{dateLabel(p.date)}</td>
                <td>
                  <ChevronRight />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {!list.length && <p>No candidates match these filters.</p>}
      {page !== 0 && (
        <div className="row">
          <button disabled={!offset} onClick={() => skip(offset - 10)}>
            Previous
          </button>
          {list.length ? offset + 1 : 0} – {Math.min(offset + 10, list.length)}{" "}
          of {list.length}
          <button
            disabled={offset + 10 >= list.length}
            onClick={() => skip(offset + 10)}
          >
            Next
          </button>
        </div>
      )}
    </section>
  );
  const pipeline = (
    <section className="panel">
      <div className="row">
        <h2>Hiring pipeline</h2>
        <select
          aria-label="Application period"
          value={period}
          onChange={(e) => range(+e.target.value)}
        >
          {[7, 30, 60].map((n) => (
            <option key={n} value={n}>
              Last {n} days
            </option>
          ))}
        </select>
      </div>
      <div className="bars">
        {stages.map((s, i) => (
          <button
            key={s}
            onClick={() => {
              nav(2, "", String(i));
              limit(period);
            }}
          >
            <span>{s}</span>
            <div className="track">
              <div
                style={{
                  width: (100 * counts[i]) / Math.max(...counts, 1) + "%",
                  background: colors[i],
                }}
              />
            </div>
            <strong>{counts[i]}</strong>
            <small>
              {Math.round((100 * counts[i]) / (recent.length || 1))}%
            </small>
          </button>
        ))}
      </div>
      <div className="row foot">
        {recent.length} total applications
        <button
          className="link"
          onClick={() => {
            nav(3);
            limit(period);
          }}
        >
          View pipeline
          <ArrowRight />
        </button>
      </div>
    </section>
  );
  const agenda = (
    <section className="panel">
      <div className="row">
        <h2>{page === 4 ? "Interview schedule" : "Today’s interviews"}</h2>
        {page === 4 ? (
          <input
            type="date"
            value={date}
            onChange={(e) => pick(e.target.value)}
          />
        ) : (
          action("View all", 4)
        )}
      </div>
      {meetings.map((p) => (
        <button className="meeting" key={p.id} onClick={() => open(p)}>
          <time>{timeLabel(p.time)}</time>
          <Avatar name={p.name} />
          <span>
            {p.name}
            <small>
              {p.role}
              {page === 4 ? " · " + p.type : ""}
            </small>
          </span>
          <Video />
        </button>
      ))}
      {!meetings.length && <p>No interviews scheduled.</p>}
    </section>
  );
  const hires = db.metrics.hires;
  const metrics = [
    ["Active jobs", db.metrics.jobs, BriefcaseBusiness, 1, "#087f8c"],
    ["Total candidates", db.metrics.candidates, Users, 2, "#447bb8"],
    ["Interviews today", meetings.length, CalendarCheck, 4, "#b57a24"],
    ["Total hires", hires, UserCheck, 2, "#35956f"],
    ["Total applications", db.metrics.applications, Columns3, 2, "#447bb8"],
    ["Pending resume screenings", db.metrics.pending, FileSearch, 6, "#b57a24"],
    ["Evaluated candidates", db.metrics.scored, UserCheck, 6, "#087f8c"],
    [
      "Shortlisted candidates",
      db.metrics.shortlisted,
      ListChecks,
      7,
      "#35956f",
    ],
    ["Completed calls", db.metrics.completed, Phone, 10, "#087f8c"],
    ["Pending calls", db.metrics.waiting, Phone, 10, "#b57a24"],
    ["Scheduled interviews", db.metrics.scheduled, CalendarDays, 4, "#447bb8"],
  ];
  return (
    <div
      className={"app " + (small ? "compact " : "") + (mobile ? "shown" : "")}
    >
      {mobile && <div className="shade" onClick={() => show(false)} />}
      <aside inert={Boolean(modal)}>
        <div className="brand">
          <img src="/mark.svg" />
          <span>
            Recruit<b>AI</b>
          </span>
        </div>
        {[0, 1, 2, 6, 7, 3, 4, 10, 8, 9, 5].map((i) => {
          const name = pages[i];
          const Icon = icons[i];
          return (
            <div key={name} className={"nav n" + i}>
              <button
                title={name}
                className={page === i ? "active" : ""}
                onClick={() => nav(i)}
              >
                <Icon />
                <span>{name}</span>
              </button>
            </div>
          );
        })}
        <button className="account" onClick={() => nav(5)}>
          <Avatar name={profile} />
          <span>
            {profile}
            <small>Hiring manager</small>
          </span>
        </button>
      </aside>
      <main inert={Boolean(modal || mobile)}>
        <header>
          <button
            aria-label="Toggle sidebar"
            onClick={() =>
              window.innerWidth <= 800 ? show(true) : toggle(!small)
            }
          >
            {mobile ? <Menu /> : <PanelLeft />}
          </button>
          <div className="search">
            <Search />
            <input
              ref={input}
              placeholder="Search candidates, jobs..."
              value={query}
              onChange={(e) => {
                if (![2, 6, 7].includes(page)) nav(2);
                search(e.target.value);
                skip(0);
              }}
            />
            {query ? (
              <button onClick={() => search("")}>
                <X />
              </button>
            ) : (
              <kbd>Ctrl K</kbd>
            )}
          </div>
          <button
            aria-label="Refresh workspace"
            title="Refresh workspace"
            onClick={() =>
              load().catch((e) =>
                e.status === 401 ? signOut() : window.alert(e.message),
              )
            }
          >
            <RefreshCw />
          </button>
          <button
            className="bell"
            aria-label="Today's schedule"
            onClick={() => nav(4)}
          >
            <Bell />
          </button>
          <button onClick={() => nav(5)}>
            <Avatar name={profile} />
            <ChevronDown />
          </button>
        </header>
        <article>
          <div className="title">
            <div>
              <h1>{pages[page]}</h1>
              {!page && (
                <small>
                  {new Date().toLocaleDateString("en-IN", {
                    weekday: "long",
                    month: "long",
                    day: "numeric",
                    year: "numeric",
                  })}
                </small>
              )}
            </div>
            {page < 5 && (
              <button
                className="primary"
                onClick={() =>
                  open(page === 1 ? "job" : page === 4 ? "schedule" : "new")
                }
              >
                <Plus />
                {page === 1
                  ? "Create job"
                  : page === 4
                    ? "Schedule interview"
                    : "Add candidate"}
              </button>
            )}
          </div>
          {page === 0 && (
            <>
              <div className="metrics">
                {metrics.map(([label, value, Icon, target, color], i) => (
                  <button
                    key={label}
                    className="panel metric"
                    onClick={() => nav(target, "", i === 3 ? "4" : "")}
                  >
                    <span>
                      <Icon style={{ color }} />
                      {label}
                    </span>
                    <strong>{value}</strong>
                  </button>
                ))}
              </div>
              <div className="split">
                {pipeline}
                {agenda}
              </div>
            </>
          )}
          {[0, 2, 6, 7].includes(page) && table}
          {page === 1 && (
            <JobList
              {...{
                jobs,
                people,
                nav,
                open,
                run,
                integrations: db.integrations,
              }}
            />
          )}
          {page >= 8 && <Records key={page} page={page} run={run} db={db} />}
          {page === 3 && (
            <>
              {filters}
              <div className="board">
                {stages.map((s, i) => (
                  <div key={s} style={{ borderColor: colors[i] }}>
                    <h2>
                      {s} · {list.filter((p) => p.stage === i).length}
                    </h2>
                    {list
                      .filter((p) => p.stage === i)
                      .map((p) => (
                        <button
                          className="panel"
                          onClick={() => open(p)}
                          key={p.id}
                        >
                          {p.name}
                          <small>{p.role}</small>
                        </button>
                      ))}
                  </div>
                ))}
              </div>
            </>
          )}
          {page === 4 && agenda}
          {page === 5 && (
            <section className="panel">
              <div className="row">
                {profile}
                <button onClick={() => run("logout", "POST", {})}>
                  Sign out
                </button>
              </div>
              <div className="row">
                {health || "API connection"}
                <button
                  onClick={async () => {
                    try {
                      status((await api("health")).message);
                    } catch {
                      status("Backend unavailable");
                    }
                  }}
                >
                  Check backend
                </button>
              </div>
              <AutomationStatus />
              <Intake jobs={jobs} load={load} />
              <p>
                Active AI provider: {db.integrations.ai.name} (
                {db.integrations.ai.configured ? "configured" : "unconfigured"})
              </p>
              <p>
                LinkedIn{" "}
                {db.integrations.linkedin
                  ? "partner credentials set"
                  : "unconfigured"}
              </p>
              <p>
                Browser voice interviews{" "}
                {db.integrations.browserVoice ? "configured" : "unconfigured"}
              </p>
              <p>
                Twilio Verify{" "}
                {db.integrations.verify ? "credentials set" : "unconfigured"}
              </p>
              <p>
                Recording access{" "}
                {db.integrations.recording
                  ? "enabled"
                  : "unconfigured or disabled"}
              </p>
              <p>
                Twilio / ElevenLabs{" "}
                {db.integrations.calling
                  ? "enabled"
                  : "unconfigured or disabled"}
              </p>
            </section>
          )}
        </article>
      </main>
      {modal && (
        <div
          className="shade"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) open(null);
          }}
        >
          <dialog
            open
            aria-modal="true"
            inert={busy}
            aria-label="Recruitment details"
          >
            <div className="row">
              <h2>
                {modal.name ||
                  (modal.job
                    ? "Edit job"
                    : modal === "job"
                      ? "Create job"
                      : modal === "new"
                        ? "Add candidate"
                        : "Interview")}
              </h2>
              <button aria-label="Close" onClick={() => open(null)}>
                <X />
              </button>
            </div>
            {modal === "job" || modal.job ? (
              <JobForm job={modal.job} run={run} />
            ) : modal === "new" ? (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  run("applications", "POST", new FormData(e.currentTarget));
                }}
              >
                <ApplicationFields jobs={jobs} />
                <button className="primary">Save application</button>
              </form>
            ) : modal === "schedule" || modal.person ? (
              <Interview person={modal.person} {...{ run, people, date }} />
            ) : (
              <Review
                p={modal}
                {...{ run, open }}
                integrations={db.integrations}
              />
            )}
          </dialog>
        </div>
      )}
      {busy && (
        <div className="saving" role="status">
          Working...
        </div>
      )}
    </div>
  );
}
export default App;

function AutomationStatus() {
  const [status, setStatus] = useState({ state: "Checking..." });
  async function check() {
    try {
      setStatus(await api("n8n"));
    } catch {
      setStatus({ state: "Unavailable" });
    }
  }
  useEffect(() => {
    const timer = setTimeout(check, 0);
    return () => clearTimeout(timer);
  }, []);
  return (
    <div>
      <p aria-live="polite">
        n8n &middot; {status.state}{" "}
        {status.pending != null &&
          " / " + status.pending + " pending / " + status.failed + " failed"}
      </p>
      <button type="button" onClick={check}>
        Check connection
      </button>
      <p>Recruitment notifications appear in Activity logs.</p>
      {status.recent?.length > 0 && (
        <details>
          <summary>Recent n8n events</summary>
          {status.recent.map((row) => (
            <p key={row.id}>
              {new Date(row.created_at).toLocaleString()} / Application #
              {row.application_id} / {row.event.replaceAll("_", " ")} /{" "}
              {row.execution_id
                ? "Execution #" + row.execution_id
                : row.last_error || "Queued"}{" "}
              / Attempts {row.attempts}
            </p>
          ))}
        </details>
      )}
    </div>
  );
}
