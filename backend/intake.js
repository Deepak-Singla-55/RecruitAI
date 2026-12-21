const crypto = require("node:crypto");
const express = require("express");
const z = require("zod");
const { pool, transaction } = require("./db");
const providers = require("./providers");
const { fail } = providers;
const parse = require("./parse");
const automation = require("./n8n");
const hash = (b) => crypto.createHash("sha256").update(b).digest("hex");
const max = 5 * 1024 * 1024;
const email = z.string().trim().toLowerCase().email().max(254);
const id = z.coerce.number().int().positive().max(2147483647);
const key = () => process.env.RESUME_IMPORT_SECRET || "";
const label = () => process.env.RESUME_LABEL_ID || "";
const configured = () =>
  /^[0-9a-f]{64}$/.test(key()) && /^Label_[a-zA-Z0-9_-]+$/.test(label());
let probe;
async function published() {
  if (!configured()) return false;
  if (!probe)
    probe = (async () => {
      try {
        const r = await fetch(
          "http://127.0.0.1:5678/webhook/recruitai-collection-ready",
          {
            method: "POST",
            headers: { "X-RecruitAI-Import": key() },
            redirect: "error",
            signal: AbortSignal.timeout(1800),
          },
        );
        return r.ok && (await r.json()).labelId === label();
      } catch {
        return false;
      }
    })().finally(() => {
      probe = null;
    });
  return probe;
}
function reviewReasons(published, conflict, multiple) {
  return [
    !published && "Job is not published",
    conflict && "Sender and resume email differ",
    multiple && "Multiple documents or senders",
  ].filter(Boolean);
}
function contact(text, sender, display) {
  const addresses = [
    ...new Set(
      (text.match(/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/gi) || []).map((s) =>
        s.toLowerCase(),
      ),
    ),
  ];
  const name =
    text
      .match(/^(?:full )?name[ \t]*:[ \t]*([^\r\n]{1,150})$/im)?.[1]
      ?.trim() || display;
  const phone =
    text.match(
      /(?:^|\s)(?:phone|mobile|tel|contact number)[ \t]*:?\s*(\+?\d[\d ().-]{6,23}\d)/im,
    )?.[1] ||
    text.match(/(?:^|\s)(\+[1-9]\d{7,14})\b/)?.[1] ||
    "";
  return {
    name,
    phone,
    email: sender,
    conflict: addresses.some((a) => a !== sender),
  };
}
async function record(c, state, target, user = null) {
  await c.query(
    "INSERT INTO activity_logs(user_id,action,entity_id) VALUES($1,$2,$3)",
    [user, "Email resume " + state, target],
  );
}
async function evaluateNext() {
  return transaction(async (c) => {
    const {
      rows: [row],
    } = await c.query(
      "SELECT i.* FROM resume_imports i WHERE i.due<=now() AND (SELECT evaluate FROM intake_settings) ORDER BY due LIMIT 1 FOR UPDATE SKIP LOCKED",
    );
    if (!row) return false;
    const target = row.application_id;
    const {
      rows: [input],
    } = await c.query(
      "SELECT j.*,r.extracted FROM applications a JOIN jobs j ON j.id=a.job_id JOIN resumes r ON r.application_id=a.id WHERE a.id=$1 AND j.status='published' AND a.stage=0 AND NOT EXISTS (SELECT 1 FROM candidate_scores WHERE application_id=a.id AND job_version=j.version)",
      [target],
    );
    if (!input) {
      await c.query(
        "UPDATE resume_imports SET due=NULL,state='imported' WHERE id=$1",
        [row.id],
      );
      await record(c, "automatic evaluation skipped", row.id);
      return true;
    }
    let result;
    const ai = providers.aiSettings();
    try {
      if (ai.name !== "Gemini" || !ai.configured)
        fail(503, "Gemini unavailable");
      result = await providers.scoreResume(input, row.attempts >= 2);
    } catch (e) {
      const retry = row.attempts < 2 && [429, 502, 503, 504].includes(e.status);
      await c.query(
        "UPDATE resume_imports SET attempts=attempts+1,state=$2,due=CASE WHEN $3 THEN now()+interval '30 seconds' * power(3,attempts) END WHERE id=$1",
        [row.id, retry ? "queued" : "evaluation error", retry],
      );
      await record(
        c,
        (retry ? "Gemini error, retry queued" : "Gemini evaluation error") +
          (e.public ? " (" + e.message + ")" : ""),
        target,
      );
      return true;
    }
    const ok = await c.query(
      "SELECT 1 FROM applications a JOIN jobs j ON j.id=a.job_id JOIN resumes r ON r.application_id=a.id WHERE a.id=$1 AND j.version=$2 AND j.status='published' AND a.stage=0 FOR SHARE",
      [target, input.version],
    );
    const saved =
      ok.rowCount &&
      (
        await c.query(
          "INSERT INTO candidate_scores VALUES($1,$2,$3,$4,now()) ON CONFLICT DO NOTHING",
          [target, input.version, result, result.provider === "Rule-based" ? "rules-v1" : ai.model],
        )
      ).rowCount;
    await c.query(
      "UPDATE resume_imports SET due=NULL,attempts=attempts+1,state=$2 WHERE id=$1",
      [row.id, saved ? "evaluated" : "imported"],
    );
    if (saved) await automation.enqueue(c, "resume_evaluated", target);
    await record(
      c,
      saved ? result.provider + " evaluation completed" : "automatic evaluation skipped",
      target,
    );
    return true;
  });
}
module.exports = function setup({ app, limits, one, log, storeApplication }) {
  async function assign(c, row, job, user) {
    const current = await c.query(
      "SELECT 1 FROM jobs WHERE id=$1 AND status='published' FOR SHARE",
      [job],
    );
    if (!current.rowCount) fail(409, "Select a published job.");
    const {
      rows: [settings],
    } = await c.query("SELECT evaluate FROM intake_settings");
    await c.query("SAVEPOINT intake");
    let target;
    try {
      target = await storeApplication(
        c,
        { ...row.contact, job },
        {
          text: row.extracted,
          kind: row.kind,
          bytes: row.contents,
          digest: row.digest,
        },
        null,
        "Email",
      );
    } catch (e) {
      if (e.code !== "23505" && e.status !== 409) throw e;
      await c.query("ROLLBACK TO SAVEPOINT intake");
    }
    const state = !target
      ? "duplicate"
      : settings.evaluate
        ? "queued"
        : "imported";
    await c.query(
      "UPDATE resume_imports SET state=$2,application_id=$3,due=CASE WHEN $2='queued' THEN now() END WHERE id=$1",
      [row.id, state, target],
    );
    await c.query("DELETE FROM intake_review WHERE import_id=$1", [row.id]);
    await record(
      c,
      target ? "imported for application" : "duplicate",
      target || row.id,
      user,
    );
    return { state, importId: row.id, applicationId: target };
  }
  const path = "/api/imports/resumes";
  app.post(
    path,
    limits(120),
    (req, res, next) => {
      res.set("Cache-Control", "no-store");
      const provided = req.get("X-RecruitAI-Import") || "";
      if (
        !configured() ||
        !crypto.timingSafeEqual(
          Buffer.from(hash(provided)),
          Buffer.from(hash(key())),
        )
      )
        return res.status(401).json({ error: "Unauthorized" });
      next();
    },
    async (req, res, next) => {
      const {
        rows: [settings],
      } = await pool.query(
        "SELECT enabled, enabled_since FROM intake_settings",
      );
      if (!settings.enabled)
        return res.status(403).json({ error: "Collection disabled" });
      res.locals.enabledSince = settings.enabled_since;
      next();
    },
    express.json({ limit: "7mb" }),
    async (req, res) => {
      const data = z
        .object({
          executionId: z.string().regex(/^\d{1,24}$/),
          receivedAt: z
            .number()
            .int()
            .positive()
            .max(Date.now() + 60000),
          messageId: z.string().regex(/^[A-Za-z0-9_-]{5,128}$/),
          subject: z
            .string()
            .max(500)
            .regex(/^RecruitAI Application #[1-9][0-9]{0,9}$/)
            .refine((v) => Number(v.split("#")[1]) <= 2147483647),
          labelId: z.literal(label()),
          sender: email,
          display: z.string().trim().max(150).default(""),
          filename: z.string().max(255),
          content: z.string(),
          multiple: z.boolean().default(false),
        })
        .parse(req.body);
      if (
        !res.locals.enabledSince ||
        data.receivedAt < res.locals.enabledSince.getTime()
      )
        return res.json({
          state: "ignored",
          reason: "before collection enabled",
        });
      const bytes = Buffer.from(data.content, "base64");
      const digest = hash(bytes);
      const keyArgs = [data.messageId, digest];
      const existing = await pool.query(
        "SELECT id FROM resume_imports WHERE message_id=$1 AND digest=$2",
        keyArgs,
      );
      if (existing.rowCount) {
        await record(pool, "duplicate", existing.rows[0].id);
        return res.json({ state: "duplicate" });
      }
      let doc;
      if (
        bytes.length &&
        bytes.length <= max &&
        data.content === bytes.toString("base64") &&
        /\.(pdf|docx)$/i.test(data.filename)
      ) {
        try {
          doc = await parse({ originalname: data.filename, buffer: bytes });
        } catch (e) {
          if (e.status !== 422) throw e;
        }
      }
      const result = await transaction(async (c) => {
        const {
          rows: [row],
        } = await c.query(
          "INSERT INTO resume_imports(message_id,digest,state,execution_id,received_at) VALUES($1,$2,'failed',$3,$4) ON CONFLICT DO NOTHING RETURNING id",
          [...keyArgs, data.executionId, new Date(data.receivedAt)],
        );
        if (!row) {
          const prev = await one(
            "SELECT id FROM resume_imports WHERE message_id=$1 AND digest=$2",
            keyArgs,
            c,
          );
          await record(c, "duplicate", prev.id);
          return { state: "duplicate" };
        }
        if (!doc) {
          await record(
            c,
            "failed: unreadable, unsupported or over 5 MB",
            row.id,
          );
          return { state: "failed" };
        }
        const person = contact(doc.text, data.sender, data.display);
        const job = id.safeParse(
          data.subject.match(/^RecruitAI Application #([1-9]\d*)$/i)?.[1],
        );
        const published =
          job.success &&
          (
            await c.query(
              "SELECT 1 FROM jobs WHERE id=$1 AND status='published' FOR SHARE",
              [job.data],
            )
          ).rowCount;
        if (!published || person.conflict || data.multiple) {
          await c.query(
            "UPDATE resume_imports SET state='review' WHERE id=$1",
            [row.id],
          );
          await c.query(
            "INSERT INTO intake_review(import_id,subject,sender,contact,kind,contents,extracted,multiple) VALUES($1,$2,$3,$4,$5,$6,$7,$8)",
            [
              row.id,
              data.subject,
              data.sender,
              person,
              doc.kind,
              bytes,
              doc.text,
              data.multiple,
            ],
          );
          const reasons = reviewReasons(
            published,
            person.conflict,
            data.multiple,
          );
          await record(
            c,
            "needs HR review (" + reasons.join(", ") + ")",
            row.id,
          );
          return { state: "review", importId: row.id, reasons };
        }
        return assign(
          c,
          {
            ...row,
            contact: person,
            kind: doc.kind,
            contents: bytes,
            extracted: doc.text,
            digest,
          },
          job.data,
        );
      });
      res.json(result);
    },
    async (err, req, res, next) => {
      if (
        err.status === 413 ||
        err instanceof z.ZodError ||
        err.type === "entity.parse.failed"
      ) {
        await record(pool, "failed: invalid or oversized request", 0);
        return res
          .status(err.status === 413 ? 413 : 400)
          .json({ error: "Invalid resume submission" });
      }
      next(err);
    },
  );
  function hrRoutes() {
    app.get("/api/intake", async (req, res) => {
      const settings = await one(
        "SELECT enabled,evaluate,mailbox FROM intake_settings",
      );
      const { rows: review } = await pool.query(
        "SELECT r.import_id,r.subject,r.sender,r.contact,r.kind,r.multiple,exists(SELECT 1 FROM jobs WHERE status='published' AND lower(r.subject)='recruitai application #'||id::text) AS published FROM intake_review r ORDER BY r.import_id LIMIT 50",
      );
      res.json({
        ...settings,
        configured: configured(),
        published: settings.enabled && (await published()),
        review: review.map((r) => ({
          ...r,
          reasons: reviewReasons(r.published, r.contact.conflict, r.multiple),
        })),
        recent: (
          await pool.query(
            "SELECT id,state,application_id,execution_id,created_at,attempts FROM resume_imports ORDER BY id DESC LIMIT 10",
          )
        ).rows,
      });
    });
    app.put("/api/intake", async (req, res) => {
      const s = z
        .object({
          enabled: z.boolean(),
          evaluate: z.boolean(),
          mailbox: z.union([z.literal(""), email]),
        })
        .parse(req.body);
      if (s.enabled && (!configured() || !s.mailbox))
        fail(409, "Set a public mailbox and configure the import credential.");
      if (
        s.evaluate &&
        (providers.aiSettings().name !== "Gemini" ||
          !providers.aiSettings().configured)
      )
        fail(409, "Configure Gemini before enabling evaluation.");
      await transaction(async (c) => {
        await c.query(
          "UPDATE intake_settings SET enabled_since=CASE WHEN NOT $1 THEN NULL WHEN NOT enabled THEN now() ELSE enabled_since END, enabled=$1,evaluate=$2,mailbox=$3",
          [s.enabled, s.evaluate, s.mailbox],
        );
        await log(
          c,
          req.user.id,
          "Email collection " +
            (s.enabled ? "enabled" : "disabled") +
            ", Gemini automation " +
            (s.evaluate ? "enabled" : "disabled"),
          req.user.id,
        );
      });
      res.json({ ok: true });
    });
    app.get("/api/intake/:id", async (req, res) => {
      const target = id.parse(req.params.id);
      const row = await one(
        "SELECT extracted FROM intake_review WHERE import_id=$1",
        [target],
      );
      await log(pool, req.user.id, "Email resume previewed", target);
      res.json(row);
    });
    app.post("/api/intake/:id", async (req, res) => {
      const target = id.parse(req.params.id);
      res.json(
        await transaction(async (c) => {
          const row = await one(
            "SELECT i.id,i.digest,r.* FROM intake_review r JOIN resume_imports i ON i.id=r.import_id WHERE import_id=$1 FOR UPDATE",
            [target],
            c,
          );
          if (req.body?.dismiss === true) {
            await c.query("DELETE FROM intake_review WHERE import_id=$1", [
              target,
            ]);
            await c.query(
              "UPDATE resume_imports SET state='dismissed' WHERE id=$1",
              [target],
            );
            await record(c, "dismissed", target, req.user.id);
            return { state: "dismissed" };
          }
          row.contact.email = email.parse(req.body?.email);
          return assign(c, row, id.parse(req.body?.job), req.user.id);
        }),
      );
    });
  }
  function start() {
    let stopped = false,
      timer;
    async function tick() {
      try {
        await evaluateNext();
      } catch {
        console.error("Resume evaluation queue unavailable");
      }
      if (!stopped) timer = setTimeout(tick, 10000).unref();
    }
    tick();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }
  app.locals.startResumeWorker = start;
  return { hrRoutes, start, published };
};
module.exports.evaluateNext = evaluateNext;
