# RecruitAI

RecruitAI is a recruitment workspace for a single HR team. It brings job publishing, applications, resume evidence, interview scheduling and voice screening into one review process. HR controls shortlisting, hiring and rejection.

## Features

- Publish versioned job descriptions and collect applications through `/apply/<job-id>`, HR upload or a dedicated Gmail label.
- Parse PDF and DOCX resumes, detect duplicates, and route ambiguous email submissions to HR.
- Compare resume evidence with job requirements. Review the quoted source, evidence level, weight and evaluation method.
- Schedule interviews, issue single-use interview invitations and review saved ElevenLabs transcripts.
- Track application stages, activity, integration status and reports. Manage resume and application retention separately.

## Technology and architecture

| Layer | Components |
| --- | --- |
| Web | React, Vite, Lucide, ElevenLabs React SDK |
| API | Node.js, Express, Zod, Helmet, Multer, PostgreSQL client |
| Persistence | PostgreSQL, ordered SQL migrations, transactional queues |
| Documents | unpdf, Mammoth and AdmZip in a child process |
| Optional services | Gemini, Grok, ElevenLabs, Gmail through n8n, Twilio and LinkedIn |

```mermaid
flowchart LR
  HR[HR dashboard] --> Web[React / Vite]
  Applicant[Applicant] --> Web
  Web -->|/api| API[Express]
  API <--> DB[(PostgreSQL)]
  API --> Parse[Document parser]
  API -->|Evidence signals| Gemini
  API -->|Signed sessions and transcripts| ElevenLabs
  Web <-->|Voice session| ElevenLabs
  Gmail -->|Labeled applications| Intake[n8n intake]
  Intake -->|Authenticated import| API
  API -->|Events and approved invitations| Events[n8n events]
  Events -->|Invitations| Gmail
```

The backend stores application data, resumes, job snapshots and evaluations. Its workers process queued imports and events. The n8n templates are optional. A local installation can accept web applications without external services.

## Local setup

Use Node.js 22.20 or a compatible newer release, npm and a running PostgreSQL server. Docker with n8n is optional. Run the examples in PowerShell from the repository root. On other systems use `npm` and `cp` in place of `npm.cmd` and `Copy-Item`.

### 1. Create PostgreSQL databases

For a **fresh installation**, connect with `psql` as a database administrator and run the following. The password prompts keep credentials out of the commands. Use separate roles for development and tests.

```sql
CREATE ROLE recruitai_app LOGIN;
\password recruitai_app
CREATE DATABASE recruitai OWNER recruitai_app;
CREATE ROLE recruitai_tests LOGIN;
\password recruitai_tests
CREATE DATABASE recruitai_test OWNER recruitai_tests;
```

For an existing installation, verify the database target and take a backup before migrating. Skip database and account creation if they already exist.

### 2. Configure the backend

```powershell
Set-Location backend
npm.cmd ci
if (!(Test-Path .env)) { Copy-Item .env.example .env }
```

Edit `backend/.env` privately. The process also accepts environment variables. Restart the API after changing settings.

| Setting | Value |
| --- | --- |
| `DATABASE_URL` | PostgreSQL URI for the application database |
| `TEST_DATABASE_URL` | Separate URI ending in `/recruitai_test` for the isolated test suite |
| `HR_EMAIL`, `HR_PASSWORD` | First HR login and a unique password of 14–128 characters |
| `APP_ORIGIN` | Exact browser origin, normally `http://localhost:5173`, without a trailing slash |
| `PORT` | API port, normally `5000` |
| `PUBLIC_APP_URL` | Frontend origin used in invitations. Localhost works only on the same device |

Use a PostgreSQL URI with the role, password, host, port and database name. Percent-encode reserved characters in credentials. Leave unused integrations disabled.

```powershell
npm.cmd run migrate
npm.cmd run create-hr
```

The migration runner applies pending files from `backend/migrations/` in filename order inside a transaction. It tracks them in `recruitai_migrations`. Add new numbered migrations for future changes. Remove `HR_PASSWORD` from the environment and local file after account creation.

```powershell
npm.cmd start
```

The API listens on loopback. Open [the health endpoint](http://127.0.0.1:5000/api/health) to verify PostgreSQL connectivity. Use `npm.cmd run dev` for automatic backend restarts during development.

### 3. Start the frontend

In a second terminal at the repository root, run the following.

```powershell
Set-Location frontend
npm.cmd ci
npm.cmd run dev
```

Open [RecruitAI](http://localhost:5173) and sign in. Vite proxies `/api` to `127.0.0.1:5000`. Adjust `frontend/vite.config.js` if you change the API port. No frontend secrets are required. Everything bundled into the browser is public.

## Optional integrations

### Gemini evaluation

Set `AI_PROVIDER=gemini`, `GEMINI_API_KEY` and `GEMINI_MODEL` in the backend. Choose a model with structured output access for your project. The example model is configurable. Check provider availability and usage limits before running live checks.

- The backend extracts evidence locally and sends abstract signals to Gemini. It validates response structure, evidence options and quotes before saving.
- Email resume processing retries temporary failures. After the retry budget is exhausted, eligible temporary failures use local rules. Manual resume screening can use the same fallback. The dashboard identifies rule-based results.
- Voice evaluation uses the original screening questions and candidate turns. Unanswered and unmapped questions are marked separately. Use **Voice history** to evaluate or re-evaluate a completed transcript. Failed validation leaves the prior result intact.
- Grok is optional. Review its data handling before enabling it. Resume evaluation can send masked resume text and job requirements.

### ElevenLabs voice interviews

1. Set `ELEVENLABS_API_KEY` and `ELEVENLABS_AGENT_ID` on the server. Configure a private voice agent with authentication, agent read access, signed session access and conversation read access.
2. Configure the agent to use `{{job_title}}` and `{{screening_questions}}`. Ask the supplied questions individually, preserving the wording. Publish the job with screening questions.
3. Obtain consent and use a microphone on localhost or HTTPS. Refresh completed interviews from ElevenLabs before evaluation when needed. Treat signed URLs and recordings as private.

Browser interviews do not require Twilio. Phone calls require separate Twilio Verify and ElevenLabs phone configuration, consent and enabled call settings. Recording access is independently controlled. External services can incur charges.

### Gmail and n8n

Both workflow JSON files are **inactive templates**. Import copies into a private n8n instance using the editor. Assign credentials there. Keep raw exports, pinned data, execution payloads and OAuth information outside Git. The optional Docker installer scripts require private `backend/n8n-bindings.local` metadata and are unnecessary for editor imports.

| Template | Purpose | Credential bindings |
| --- | --- | --- |
| [Recruitment events](recruitai-n8n.json) | Event receipts and HR-approved Gmail invitations | Header Auth on Webhook, Gmail OAuth2 on Send interview invitation |
| [Resume collection](recruitai-resume-collection.json) | Poll, filter, download and import applications | Same Gmail OAuth2 on trigger and download, separate Header Auth on import and status |

**Events and invitations**

1. Keep n8n private on loopback port 5678. Generate an independent 32-byte random secret encoded as 64 lowercase hexadecimal characters. Set it as `N8N_WEBHOOK_SECRET` and the value of the `X-RecruitAI-Key` Header Auth credential.
2. Bind the intended Gmail sender. Review the workflow before publishing. Use the production URL `http://127.0.0.1:5678/webhook/recruitai-events`. Set `N8N_ENABLED=true`, restart the backend and check the connection in Settings.
3. Enable `GMAIL_INVITES_ENABLED` only after configuring browser voice, the correct public origin and invitation delivery. For remote candidates, use a reachable HTTPS origin that serves `/interview`.

**Resume collection**

1. Connect the same mailbox advertised in RecruitAI. Create the label `RecruitAI-Applications` and a Gmail filter for incoming recruitment mail. Obtain the mailbox-specific label ID.
2. In a private copy, replace every `Label_REPLACE_ME` with that ID before importing. Set the identical value in `RESUME_LABEL_ID`. Bind the same Gmail account to both Gmail nodes.
3. Generate a second independent 64-character lowercase hexadecimal secret. Configure `RESUME_IMPORT_SECRET` and `X-RecruitAI-Import` Header Auth on both the HTTP import and status webhook. Verify that the container can reach the backend at the configured Docker host address. Keep the API private.
4. Publish the collection workflow, restart the API and enable collection in Settings. Configure the recruiting mailbox and choose whether to enable automatic evaluation.
5. Test with a fictional PDF or DOCX up to 5 MB from a separate test mailbox. Send it after enabling collection with the exact subject `RecruitAI Application #<job-id>` for a published job. Verify the import and execution ID in RecruitAI.

The trigger polls every minute and excludes sent, spam and trash. Manual editor runs skip imports. The workflow checks label and subject before downloading attachments. Sender discrepancies, multiple documents and ambiguous jobs require HR review. Duplicate checks remain in the backend. Successful execution data is disabled in the templates to limit retained applicant information.

## Verification

Build the frontend first. Run tests against a dedicated test database with permission to create temporary schemas. Keep live integration flags unset for routine tests.

```powershell
Set-Location frontend
npm.cmd run lint
npm.cmd run build
Set-Location ../backend
npm.cmd test
```

The backend suite uses fictional fixtures, mocked providers and an isolated PostgreSQL schema. It exercises intake, duplicate handling, evidence validation, interview re-evaluation and invitation workflows. The optional `npm.cmd run check-gemini` uses live Gemini requests with fictional examples and consumes quota. It does not write to PostgreSQL.

## Limitations and deployment considerations

- This is a single-team application. HR accounts share access. Review access controls, retention, backups and audit requirements before collecting real applications.
- Evidence extraction depends on readable document text and question wording. Scanned PDFs, paraphrased questions and incomplete transcripts may need manual review. Scores assist HR and never decide a recruitment outcome.
- Provider quotas and temporary outages can interrupt evaluation. Gmail polling depends on active workflows, correct labels and network connectivity. LinkedIn publishing requires approved external access.
- For deployment, serve `frontend/dist` over HTTPS with SPA routing for `/apply/*` and `/interview`, proxy `/api` to Express and set the production origins and `NODE_ENV=production`. Review upload scanning, parser isolation, proxy limits, session handling and provider retention before exposing the service.
- The retention command `npm.cmd run purge` can erase expired records. Review retention dates, backups and authorization before running it. It is not part of setup.

## Repository hygiene

Commit source, lockfiles, SQL migrations, sanitized examples and reviewed workflow templates. Keep local configuration, provider exports, database snapshots, resumes, interview recordings and transcripts private. Review `git status --short --untracked-files=all` and `git diff --cached` locally before each submission. Git ignore rules cannot protect previously tracked files or prevent cloud-folder synchronization.
