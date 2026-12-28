// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Quiet Robot LLC
// The owner's web app and Kip's HTTP API.
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { Hono, type Context } from "hono";
import { getCookie, setCookie, deleteCookie } from "hono/cookie";
import { secureHeaders } from "hono/secure-headers";
import { bodyLimit } from "hono/body-limit";
import { streamSSE } from "hono/streaming";
import { getConnInfo } from "@hono/node-server/conninfo";
import type { Kip } from "../app.ts";
import { all, one, run as exec, now } from "../db.ts";
import type { LiveEvent, RunRow } from "../engine.ts";
import { html, LIVE_SCRIPT_HASH, page, raw, type Html } from "./html.ts";
import { editableFields, emailPreview, fileTitle, md, parseRowText, presentAction, type EmailView } from "./present.ts";
import { draftContext, type DraftContext } from "./context.ts";
import { modelRoutes } from "./models.ts";
import { TOOL_MODES, type ToolMode } from "../checker.ts";
import { describeRule } from "../logic.ts";
import { periodStarts } from "../money.ts";
import { DecideError, validateQuestion } from "../decide.ts";
import { clip as clipText, type Risk, type ToolContext } from "../tools/types.ts";

const AUTO_KINDS: Risk[] = ["read", "draft", "compute"];
const PLAIN_ACTIONS: Record<string, string> = {
  search_documents: "Search your documents", list_documents: "List your documents", read_document: "Read one of your documents", find_contacts: "Look up contacts",
  save_contact: "Add or update a contact", draft_email: "Write an email draft", send_email: "Send an email",
  run_code: "Run a program in a sandbox", calculate: "Do the math", remember: "Remember something you said",
};
const KIND_WORDS: Record<Risk, string> = { read: "Looks something up", draft: "Drafts", compute: "Calculates", change: "Changes records", outside: "Contacts someone outside", money: "Money" };

export interface ServerOptions {
  /** Shared office password for the web app. Required. */
  password: string;
  /** Signs session cookies. Without it a fresh one is made at each start, so sign-ins end when Kip restarts. */
  secret?: string;
  /**
   * Set when Kip sits behind a reverse proxy you run (KIP_TRUST_PROXY=1). The
   * sign-in limiter then counts by the address the proxy reports in
   * X-Forwarded-For instead of the proxy's own address.
   */
  trustProxy?: boolean;
  /** Bearer token for the JSON API. Optional. */
  apiToken?: string;
  /**
   * Names people may use to reach Kip, besides this computer's own names and IP
   * addresses (KIP_ALLOWED_HOSTS, comma-separated). Not needed behind a proxy
   * with KIP_TRUST_PROXY=1 or a sign-in gateway.
   */
  allowedHosts?: string[];
  /**
   * Lets a sign-in gateway in front of Kip sign people in (KIP_GATEWAY_SECRET).
   * Optional, at least 32 characters. See verifyGatewaySignIn.
   */
  gatewaySecret?: string;
  /**
   * Refuse a gateway-signed request that changes something unless its signature
   * also covers the body (KIP_GATEWAY_REQUIRE_BODY=1). A gateway shows it signs
   * the body by sending X-Kip-Gateway-Body: sha256; Kip then hashes the body itself.
   */
  gatewayRequireBody?: boolean;
}

/** How long a gateway-signed request stays valid. */
export const GATEWAY_MAX_AGE_MS = 60_000;

/**
 * The signature a sign-in gateway sends with each request it forwards to Kip:
 * HMAC-SHA256 over "user.ts.METHOD.path", where user is the person's name in
 * base64url, ts is milliseconds since 1970, and path includes the query string.
 * Signing the method and path means a copied signature only replays that one
 * request, for at most a minute.
 */
export function gatewaySignature(secret: string, user64: string, ts: string, method: string, path: string, bodySha256?: string) {
  return createHmac("sha256", secret).update(`${user64}.${ts}.${method.toUpperCase()}.${path}${bodySha256 ? `.${bodySha256}` : ""}`).digest("base64url");
}

type OutboxRow = { id: string; run_id: string | null; kind: string; to_addr: string | null; subject: string | null; body: string; status: string; sent_at: string | null; created_at: string };
const OUTBOX_WORDS: Record<string, string> = { draft: "Draft, needs your OK", approved: "Approved, send it yourself", sent: "Sent", failed: "Didn't send" };
const OUTBOX_PILL: Record<string, string> = { draft: "", approved: "waiting_approval", sent: "done", failed: "failed" };
/** "2026-11-29T18:16:05.000Z" -> "Nov 29, 6:16 PM", in this computer's time zone. */
const when = (iso: string) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso.slice(0, 16).replace("T", " ") : d.toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
};

const STATUS_WORDS: Record<string, string> = {
  running: "working", waiting_approval: "needs your OK", done: "done", failed: "didn't finish", stopped: "stopped",
};

function noteOrigin(n: { source_quote: string | null; source_run: string | null }): Html | string {
  if (!n.source_quote) return "Added by hand";
  const runId = n.source_run?.trim();
  return runId ? html`From: “${n.source_quote}” · <a href="/runs/${runId}">source</a>` : html`From: “${n.source_quote}”`;
}

function sign(secret: string, value: string) {
  return createHmac("sha256", secret).update(value).digest("base64url");
}
// Secrets are compared as HMACs under a key made at start: both sides are
// always 32 bytes, so the time taken says nothing about either one's length or
// content, and nothing can throw. A comparison that fails for any reason is a
// "no".
const EQ_KEY = randomBytes(32);
function safeEq(a: string, b: string): boolean {
  try {
    const x = createHmac("sha256", EQ_KEY).update(String(a), "utf8").digest();
    const y = createHmac("sha256", EQ_KEY).update(String(b), "utf8").digest();
    return timingSafeEqual(x, y);
  } catch {
    return false;
  }
}

/**
 * Is this Host header a name Kip answers to? This computer's own names, any IP address, and
 * single-word or .local/.lan names on the network qualify; nobody else can point those at
 * their own server. A public name has to be listed (ServerOptions.allowedHosts).
 */
export function hostAllowed(hostHeader: string | undefined, extra: string[] = []) {
  if (!hostHeader) return true; // HTTP/1.0 or a plain tool; a browser always sends one
  const host = hostHeader.toLowerCase().replace(/:\d+$/, "").replace(/^\[|\]$/g, "").replace(/\.$/, "");
  if (extra.some((h) => h.trim().toLowerCase().replace(/:\d+$/, "") === host)) return true;
  if (host.includes(":")) return true; // an IPv6 address
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host)) return true;
  return host === "localhost" || /\.(localhost|local|lan|home\.arpa)$/.test(host) || !host.includes(".");
}

export function createServer(kip: Kip, opts: ServerOptions) {
  if (opts.gatewaySecret !== undefined && opts.gatewaySecret.length < 32) {
    throw new Error("KIP_GATEWAY_SECRET must be at least 32 characters.");
  }
  const app = new Hono();
  // A web page on another site can make a browser send requests to Kip under that site's own
  // name once it points the name at this computer. Refuse names Kip wasn't given.
  const hostChecked = !opts.trustProxy && !opts.gatewaySecret;
  app.use("*", async (c, next) => {
    if (hostChecked && !hostAllowed(c.req.header("host"), opts.allowedHosts)) {
      return c.text(`Kip doesn't answer to the name ${c.req.header("host")}. If this is your own address for Kip, add it to KIP_ALLOWED_HOSTS in .env (names separated by commas) and restart Kip.`, 421);
    }
    return next();
  });
  // Never derived from the password: a cookie would then let someone test password guesses offline.
  const secret = opts.secret || randomBytes(32).toString("hex");
  const business = kip.config.business.name;

  // No outside scripts, no framing, no sniffing. Pages use inline CSS only.
  app.use("*", secureHeaders({
    contentSecurityPolicy: { defaultSrc: ["'self'"], styleSrc: ["'self'", "'unsafe-inline'"], imgSrc: ["'self'", "data:"], scriptSrc: [`'${LIVE_SCRIPT_HASH}'`], frameAncestors: ["'none'"], formAction: ["'self'"] },
    referrerPolicy: "same-origin",
  }));
  // Every page and API answer shows the business's own data to a signed-in
  // person. No shared cache in front of Kip (a proxy, a CDN, a hosted
  // gateway) may keep one for the next visitor, and the browser doesn't keep
  // it on disk after sign-out.
  app.use("*", async (c, next) => {
    await next();
    if (!c.res.headers.has("cache-control")) c.res.headers.set("cache-control", "private, no-store");
  });
  app.use("*", bodyLimit({ maxSize: 2 * 1024 * 1024, onError: (c) => c.text("That's too large.", 413) }));

  // Slow down password guessing: after 5 wrong tries from one address, wait.
  const failures = new Map<string, { count: number; until: number; last: number }>();
  /** One person can hold a whole IPv6 /64, so those count together. */
  const subnetOf = (a: string) => {
    if (!a.includes(":") || a.startsWith("::ffff:")) return a;
    const [head, tail = ""] = a.split("::");
    const first = head.split(":").filter(Boolean);
    return (first.length >= 4 || !a.includes("::") ? first : [...first, ...Array(Math.max(0, 8 - first.length - tail.split(":").filter(Boolean).length)).fill("0")]).slice(0, 4).join(":") + "::/64";
  };
  const addressOf = (c: Context) => {
    // The last entry is the one our own proxy added; earlier ones are whatever the caller sent.
    const forwarded = opts.trustProxy ? c.req.header("x-forwarded-for")?.split(",").pop()?.trim() : undefined;
    if (forwarded) return subnetOf(forwarded);
    try { return subnetOf(getConnInfo(c).remote.address ?? "local"); } catch { return "local"; }
  };
  // Wrong tries from every address together: past a point each try waits a moment, so
  // spreading guesses over many addresses can't beat the per-address limit.
  const recentFailures: number[] = [];
  const GLOBAL_BUDGET = 100, GLOBAL_WINDOW_MS = 10 * 60_000;
  const noteFailure = (addr: string) => {
    const t = Date.now();
    const prev = failures.get(addr);
    const count = (prev?.count ?? 0) + 1;
    failures.set(addr, { count, until: count >= 5 ? t + Math.min(2 ** (count - 5), 60) * 60_000 : 0, last: t });
    for (const [k, v] of failures) if (v.until < t && t - v.last > 3600_000) failures.delete(k);
    if (failures.size > 10_000) failures.delete(failures.keys().next().value!);
    recentFailures.push(t);
    while (recentFailures.length && recentFailures[0] < t - GLOBAL_WINDOW_MS) recentFailures.shift();
    return recentFailures.length;
  };
  const underAttack = () => { const t = Date.now(); while (recentFailures.length && recentFailures[0] < t - GLOBAL_WINDOW_MS) recentFailures.shift(); return recentFailures.length > GLOBAL_BUDGET; };
  // Signed-out cookies stay refused until they would have expired anyway.
  const signedOut = new Map<string, number>();

  const fromCookie = (c: Context): string | null => {
    const v = getCookie(c, "kip_session");
    if (!v) return null;
    const [name64, exp, sig] = v.split(".");
    if (!name64 || !exp || !sig || Number(exp) < Date.now()) return null;
    if (!safeEq(sign(secret, `${name64}.${exp}`), sig)) return null;
    if (signedOut.has(sig)) return null;
    return Buffer.from(name64, "base64url").toString("utf8");
  };
  // A gateway sign-in is recorded once an hour per person, not on every page.
  const gatewaySeen = new Map<string, number>();
  // A signed request that changes something is accepted once, so a captured one can't be sent again.
  const usedSignatures = new Map<string, number>();
  const checked = new WeakSet<Request>();
  // The SHA-256 (hex) of each gateway request's body, worked out here, never taken from a header.
  const bodyHashes = new WeakMap<Request, string>();
  if (opts.gatewaySecret) {
    app.use("*", async (c, next) => {
      if (c.req.method !== "GET" && c.req.method !== "HEAD" && c.req.header("x-kip-gateway-body")) {
        bodyHashes.set(c.req.raw, createHash("sha256").update(Buffer.from(await c.req.raw.clone().arrayBuffer())).digest("hex"));
      }
      return next();
    });
  }
  const fromGateway = (c: Context): string | null => {
    if (!opts.gatewaySecret) return null; // headers are ignored unless a secret is set
    const user64 = c.req.header("x-kip-gateway-user");
    const ts = c.req.header("x-kip-gateway-ts");
    const sig = c.req.header("x-kip-gateway-sig");
    if (!user64 || !ts || !sig || !/^\d{1,16}$/.test(ts)) return null;
    if (Math.abs(Date.now() - Number(ts)) > GATEWAY_MAX_AGE_MS) return null;
    const url = new URL(c.req.url);
    const bodyHash = bodyHashes.get(c.req.raw);
    const isWrite = c.req.method !== "GET" && c.req.method !== "HEAD";
    if (isWrite && opts.gatewayRequireBody && !bodyHash) return null;
    if (!safeEq(gatewaySignature(opts.gatewaySecret, user64, ts, c.req.method, url.pathname + url.search, bodyHash), sig)) return null;
    const name = Buffer.from(user64, "base64url").toString("utf8").trim().slice(0, 60);
    if (!name) return null;
    if (c.req.method !== "GET" && c.req.method !== "HEAD" && !checked.has(c.req.raw)) {
      const now = Date.now();
      for (const [k, until] of usedSignatures) if (until < now) usedSignatures.delete(k);
      if (usedSignatures.has(sig)) return null;
      usedSignatures.set(sig, now + 2 * GATEWAY_MAX_AGE_MS);
      checked.add(c.req.raw);
    }
    const last = gatewaySeen.get(name) ?? 0;
    if (Date.now() - last > 3_600_000) {
      gatewaySeen.set(name, Date.now());
      kip.audit.log("person.signed_in", { via: "gateway" }, { actor: `person:${name}` });
    }
    return name;
  };
  const who = (c: Context): string | null => fromCookie(c) ?? fromGateway(c);
  // Held actions and unsent drafts both wait on a person, so both count.
  const waiting = () => one<{ n: number }>(kip.db, "select (select count(*) from approvals where status = 'pending') + (select count(*) from outbox where status = 'draft' and kind = 'email') as n")!.n;
  const draftsWaiting = () => all<OutboxRow>(kip.db, "select * from outbox where status = 'draft' and kind = 'email' order by created_at");
  /** A run that finished but left a draft for a person reads "needs your OK", not "done". */
  const statusOf = (r: RunRow) => r.status === "done" && one(kip.db, "select 1 from outbox where run_id = ? and status = 'draft' and kind = 'email'", r.id) ? "waiting_approval" : r.status;
  const render = (c: Context, title: string, active: string, body: Html, refresh?: number, status: 200 | 409 = 200, live = false) =>
    c.html(page({ title, active, user: who(c) ?? undefined, waiting: waiting(), refresh, live, business }, body), status);

  // ----- webhooks (outside systems start background work; no session) -----
  // The token goes in the address or, so it stays out of access logs, in an X-Kip-Token header.
  app.post("/hooks/:job/:token?", async (c) => {
    const jobId = c.req.param("job");
    const expected = kip.config.webhooks?.[jobId];
    const given = c.req.param("token") ?? c.req.header("x-kip-token") ?? "";
    if (!expected || expected.length < 24 || expected.startsWith("replace-") || !safeEq(expected, given)) return c.json({ error: "not found" }, 404);
    const type = c.req.header("content-type") ?? "";
    const payload = type.includes("json") ? JSON.stringify(await c.req.json(), null, 2) : Object.entries(await c.req.parseBody()).map(([k, v]) => `${k}: ${v}`).join("\n");
    const r = await kip.engine.start({ jobId, input: {}, mode: "background", untrusted: payload.slice(0, 20000), actor: "webhook" });
    return c.json({ run: r.id, status: r.status });
  });

  // ----- JSON API (bearer token) -----
  app.use("/api/*", async (c, next) => {
    const auth = c.req.header("authorization") ?? "";
    const addr = addressOf(c);
    const f = failures.get(`api:${addr}`);
    if (f && f.until > Date.now()) return c.json({ error: "too many wrong tries" }, 429);
    if (!opts.apiToken || !safeEq(auth, `Bearer ${opts.apiToken}`)) {
      noteFailure(`api:${addr}`);
      return c.json({ error: "unauthorized" }, 401);
    }
    failures.delete(`api:${addr}`);
    await next();
  });
  app.get("/api/jobs", (c) => c.json(kip.engine.jobs.map((j) => ({ id: j.id, name: j.name, description: j.description, inputs: j.inputs }))));
  app.post("/api/jobs/:id/runs", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as { input?: Record<string, string>; wait?: boolean };
    const r = await kip.engine.start({ jobId: c.req.param("id"), input: body.input ?? {}, actor: "api", wait: !!body.wait });
    return c.json(publicRun(r));
  });
  // Runs changed since a time (ISO 8601), oldest first, for usage reports.
  app.get("/api/runs", (c) => {
    const since = c.req.query("since") ?? "";
    if (since && Number.isNaN(Date.parse(since))) return c.json({ error: "since must be an ISO 8601 time" }, 400);
    const limit = Math.min(Math.max(Number(c.req.query("limit")) || 500, 1), 1000);
    const rows = all<RunRow>(kip.db, "select * from runs where updated_at > ? order by updated_at limit ?", since ? new Date(since).toISOString() : "", limit);
    return c.json(rows.map((r) => ({ id: r.id, job: r.job, status: r.status, route: r.route, mode: r.mode, tokens: { input: r.input_tokens, output: r.output_tokens }, created_at: r.created_at, updated_at: r.updated_at })));
  });
  app.get("/api/runs/:id", (c) => {
    const r = kip.engine.getRun(c.req.param("id"));
    return r ? c.json(publicRun(r)) : c.json({ error: "not found" }, 404);
  });
  // Kip Decide: one question, or up to 20 answered at the same time.
  app.post("/api/decide", async (c) => {
    const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
    try {
      if (body && Array.isArray(body.questions) && Object.keys(body).length === 1) {
        const qs = body.questions.map((q, i) => validateQuestion(q, `questions[${i}]`));
        const answers = await kip.decider.askMany(qs);
        kip.audit.log("decide.asked", { questions: qs.length, answered: answers.filter((a) => a.answer !== null).length, ms: Math.max(0, ...answers.map((a) => a.ms)) }, { actor: "api" });
        return c.json({ answers });
      }
      const q = validateQuestion(body);
      const a = await kip.decider.ask(q);
      kip.audit.log("decide.asked", { questions: 1, answered: a.answer === null ? 0 : 1, ms: a.ms }, { actor: "api" });
      return c.json(a);
    } catch (err) {
      if (err instanceof DecideError) return c.json({ error: err.message }, 400);
      throw err;
    }
  });
  app.get("/api/approvals", (c) => c.json(all(kip.db, "select id, run_id, tool, summary, reason, status, created_at from approvals where status = 'pending' order by created_at")));
  app.get("/api/audit", (c) => c.json({ verify: kip.audit.verify(), events: kip.audit.list({ limit: Number(c.req.query("limit")) || 200 }) }));

  // ----- sign in -----
  // A wrong password shows the form again, with the name kept and the reason above it.
  const loginPage = (error?: string, name = "") => page({ title: error ? "Sign in (error)" : "Sign in", business }, html`
    <h1>Sign in to Kip</h1><p class="lead">Your office's AI helper.</p>
    ${error ? html`<p class="card err" role="alert" id="login-error">${error}</p>` : ""}
    <form method="post" class="card" style="max-width:420px">
      <label>Your name</label><input name="name" required autocomplete="name" value="${name}">
      <label>Office password</label><input name="password" type="password" required autocomplete="current-password"${raw(error ? ' aria-invalid="true" aria-describedby="login-error" autofocus' : "")}>
      <p><button class="btn">Sign in</button></p></form>`);
  app.get("/login", (c) => c.html(loginPage()));
  app.post("/login", async (c) => {
    // Read the form first: from the limit check to counting a wrong try
    // nothing waits, so tries sent all at once are each counted.
    const b = await c.req.parseBody();
    const addr = addressOf(c);
    const f = failures.get(addr);
    if (f && f.until > Date.now()) {
      const mins = Math.ceil((f.until - Date.now()) / 60_000);
      const proxyHint = !opts.trustProxy && c.req.header("x-forwarded-for") ? " If Kip sits behind a proxy you run, set KIP_TRUST_PROXY=1 in .env so one person's wrong tries don't lock everyone out." : "";
      return c.html(page({ title: "Sign in", business }, html`<h1>Sign in to Kip</h1><p class="lead" role="alert">Too many wrong passwords. Try again in ${mins} minute${mins > 1 ? "s" : ""}.${proxyHint}</p>`), 429);
    }
    if (underAttack()) await new Promise((r) => setTimeout(r, 2000));
    const name = String(b.name ?? "").trim().slice(0, 60);
    if (!name || !safeEq(String(b.password ?? ""), opts.password)) {
      const recent = noteFailure(addr);
      // One line per wrong try would let strangers fill the log: after the first few a minute, say so once.
      if (recent <= 20 || recent % 100 === 0) kip.audit.log("person.sign_in_failed", { address: addr, ...(recent > 20 ? { note: `${recent} wrong tries in the last 10 minutes; only some are listed` } : {}) }, { actor: "system" });
      return c.html(loginPage("That password didn't match. Try again.", name), 401);
    }
    failures.delete(addr);
    const exp = String(Date.now() + 12 * 3600_000);
    const n64 = Buffer.from(name).toString("base64url");
    setCookie(c, "kip_session", `${n64}.${exp}.${sign(secret, `${n64}.${exp}`)}`, { httpOnly: true, sameSite: "Lax", path: "/", secure: c.req.url.startsWith("https") || process.env.KIP_HTTPS === "1" || (!!opts.trustProxy && c.req.header("x-forwarded-proto")?.split(",").pop()?.trim() === "https") });
    kip.audit.log("person.signed_in", {}, { actor: `person:${name}` });
    return c.redirect("/");
  });
  // Signing out is a form post, so a link or image on another site can't sign someone out.
  app.post("/logout", (c) => {
    const origin = c.req.header("origin");
    if (origin && new URL(origin).host !== new URL(c.req.url).host) return c.text("Cross-site request refused", 403);
    const mine = getCookie(c, "kip_session")?.split(".");
    if (mine?.[2] && Number(mine[1]) > Date.now()) {
      for (const [k, until] of signedOut) if (until < Date.now()) signedOut.delete(k);
      signedOut.set(mine[2], Number(mine[1]));
    }
    deleteCookie(c, "kip_session", { path: "/" });
    return c.redirect("/login");
  });
  app.get("/logout", (c) => c.redirect("/"));

  app.use("*", async (c, next) => {
    if (!who(c)) return c.redirect("/login");
    // Simple CSRF guard for form posts: same-origin only.
    if (c.req.method === "POST") {
      const origin = c.req.header("origin");
      if (origin && new URL(origin).host !== new URL(c.req.url).host) return c.text("Cross-site request refused", 403);
    }
    await next();
  });

  // ----- the AI model page (web/models.ts) -----
  modelRoutes(app, kip, render, who);

  // Kip can't work without an AI model, so picking one comes first: until
  // there is one, every page leads to the AI model page.
  app.use("*", async (c, next) => {
    if (kip.config.demo || kip.models.has("cloud") || kip.models.has("local")) return next();
    return c.redirect("/settings/ai");
  });

  // ----- home -----
  app.get("/", async (c) => {
    const pending = pendingApprovals();
    const drafts = draftsWaiting();
    const n = pending.length + drafts.length;
    const recent = all<RunRow>(kip.db, "select * from runs order by created_at desc limit 8");
    return render(c, "Home", "/", html`
      <h1>Hi ${who(c)}.</h1>
      <p class="lead">${n ? `${n} thing${n > 1 ? "s" : ""} waiting for your OK.` : "Nothing is waiting for you."}</p>
      ${kip.config.demo === "live" ? html`<div class="card ask"><b>This is the demo, using Claude.</b> Kip is answering with your API key, from sample documents for ${business}. Emails it writes go to the Outbox and are never sent. Try "Ask Kip": ask about prices, hours or policies, or ask for a quote.</div>`
        : kip.config.demo ? html`<div class="card ask"><b>This is the scripted demo.</b> A simple script plays the part of the AI, so it only knows a few things: greetings, questions about the sample price sheet and policies, and quotes. Nothing leaves this computer. <b>To try the real thing,</b> add your Claude API key to the <span class="mono">.env</span> file in your Kip folder as <span class="mono">ANTHROPIC_API_KEY=...</span> and run the demo again.</div>` : ""}
      ${await approvalCards(pending)}${drafts.map((o) => draftCard(o, "/"))}
      <h2>What can Kip do for you?</h2>
      <div class="grid">${kip.engine.jobs.map((j) => html`<a class="job" href="/jobs/${j.id}"><b>${j.name}</b><span>${j.description}</span></a>`)}</div>
      <h2>Recent work</h2>${runTable(recent)}`, recent.some((r) => r.status === "running") ? 4 : undefined);
  });

  // ----- jobs -----
  app.get("/jobs/:id", (c) => {
    const j = kip.engine.job(c.req.param("id"));
    if (!j) return c.notFound();
    return render(c, j.name, "/", html`<h1>${j.name}</h1><p class="lead">${j.description}</p>
      <form method="post" class="card">${j.inputs.map((i) => html`<label>${i.label}</label>${i.type === "textarea"
        ? html`<textarea name="${i.name}" placeholder="${i.placeholder ?? ""}" ${i.required ? "required" : ""}></textarea>`
        : html`<input name="${i.name}" type="${i.type === "email" ? "email" : "text"}" placeholder="${i.placeholder ?? ""}" ${i.required ? "required" : ""}>`}`)}
        <p><button class="btn go">Start</button></p></form>`);
  });
  app.post("/jobs/:id", async (c) => {
    const b = await c.req.parseBody();
    const input = Object.fromEntries(Object.entries(b).map(([k, v]) => [k, String(v)]));
    const r = await kip.engine.start({ jobId: c.req.param("id"), input, actor: `person:${who(c)}` });
    return c.redirect(`/runs/${r.id}`);
  });

  // ----- runs -----
  app.get("/runs", (c) => render(c, "Work", "/runs", html`<h1>Work</h1><p class="lead">Everything Kip has worked on.</p>${runTable(all<RunRow>(kip.db, "select * from runs order by created_at desc limit 100"))}`));
  app.get("/runs/:id", async (c) => {
    const r = kip.engine.getRun(c.req.param("id"));
    if (!r) return c.notFound();
    const events = kip.audit.list({ runId: r.id, limit: 500 }).reverse();
    const approvals = all<ApprovalRow>(kip.db, "select * from approvals where run_id = ? order by created_at", r.id);
    const owner = JSON.parse(r.owner_text) as string[];
    const drafts = all<OutboxRow>(kip.db, "select * from outbox where run_id = ? order by created_at", r.id);
    const status = statusOf(r);
    // Name the work by what it produced when we can ("Reply to Paula Henderson"), not by a cut-off copy of the request.
    const first = drafts[0];
    const answering = first ? draftContext(kip.db, r, { to: first.to_addr ?? "", subject: first.subject ?? "", body: first.body }).original : undefined;
    const title = first && drafts.length === 1 ? (answering ? `Reply to ${answering.name}` : `Email to ${first.to_addr ?? "someone"}`) : r.title;
    // While Kip works the page reloads itself every few seconds. Anyone can turn
    // that off (WCAG 2.2.1), for example to read with a screen reader or keyboard.
    const working = r.status === "running";
    const live = working && c.req.query("live") !== "0";
    const liveBar = !working ? "" : live
      ? html`<p class="live" role="status">Kip is working. This page updates as Kip goes. <a href="/runs/${r.id}?live=0">Pause updates</a></p>`
      : html`<p class="live" role="status">Updates are paused. <a href="/runs/${r.id}?live=0">Check now</a> <a href="/runs/${r.id}">Resume updates</a></p>`;
    return render(c, title, "/runs", html`
      ${liveBar}
      <p class="small muted"><a href="/runs">Work</a> / ${kip.engine.job(r.job)?.name ?? r.job}</p>
      <h1>${title}</h1>
      <p class="lead"><span class="pill ${status}">${STATUS_WORDS[status]}</span> · ${[
          r.mode === "background" ? "started automatically" : "asked by a person",
          kip.config.demo && kip.config.demo !== "live" ? "scripted demo answers" : "",
          `started ${when(r.created_at)}`,
        ].filter(Boolean).join(" · ")}</p>
      ${live ? html`<div class="card" id="live-answer" hidden><b>Kip is writing</b><div class="result" data-text aria-live="polite"></div></div>` : ""}
      ${await approvalCards(approvals.filter((a) => a.status === "pending"))}
      ${drafts.length ? html`<h2>${drafts.some((o) => o.status === "draft") ? "Ready for your OK" : "What Kip wrote"}</h2>${drafts.map((o) => draftCard(o, `/runs/${r.id}`))}` : ""}
      ${r.result ? html`<div class="card"><b>Kip's summary</b><div style="margin-top:6px">${md(r.result)}</div></div>` : ""}
      ${r.error ? html`<div class="card"><b>Why it stopped</b><p>${r.error}</p></div>` : ""}
      ${r.status === "done" ? html`<form method="post" action="/runs/${r.id}/reply" class="card" id="reply"><label for="reply-text">${drafts.length ? "Want changes? Tell Kip" : "Reply to Kip"}</label><textarea id="reply-text" name="text" placeholder="${drafts.length ? "Make it shorter, or offer Friday instead." : "Ask a follow-up, or tell Kip what to do next."}" required></textarea><p><button class="btn">Send to Kip</button></p></form>` : ""}
      ${r.status === "running" || r.status === "waiting_approval" ? html`<form method="post" action="/runs/${r.id}/stop" class="inline"><button class="btn light">Stop this</button></form>` : ""}
      <h2>What was asked</h2>${owner.map((t) => html`<div class="card"><div class="result">${t}</div></div>`)}
      <h2>What Kip did</h2>${events.length ? events.map(stepLine) : html`<p class="empty">Nothing yet.</p>`}
      ${r.input_tokens + r.output_tokens && kip.config.showUsage !== false && !kip.config.demo ? html`<p class="small muted">AI used for this work: ${(r.input_tokens + r.output_tokens).toLocaleString("en-US")} tokens${r.route === "local" ? ", on this machine" : ""}.</p>` : ""}`,
      live ? 5 : undefined, 200, live);
  });

  // Live updates for a run page: the answer as it is written, then "change"
  // when there is something new to show (the page reloads for it). Server-sent
  // events, because updates only flow one way and they pass through ordinary
  // HTTP proxies, including a hosted gateway. A connection lasts at most a
  // couple of minutes; the browser reconnects on its own.
  app.get("/runs/:id/events", (c) => {
    const id = c.req.param("id");
    const r = one<RunRow>(kip.db, "select * from runs where id = ?", id);
    if (!r) return c.text("Not found", 404);
    return streamSSE(c, async (sse) => {
      if (r.status !== "running") {
        await sse.writeSSE({ event: "change", data: JSON.stringify({ status: r.status }) });
        return;
      }
      let closed = false;
      let wake: () => void = () => {};
      const queue: LiveEvent[] = [];
      const on = (e: LiveEvent) => { queue.push(e); wake(); };
      kip.engine.live.on(`run:${id}`, on);
      sse.onAbort(() => { closed = true; wake(); });
      const until = Date.now() + 100_000;
      try {
        // The run can finish between reading it above and listening here.
        const now = one<RunRow>(kip.db, "select status from runs where id = ?", id);
        if (now && now.status !== "running") queue.push({ type: "change", runId: id, status: "step" });
        while (!closed && Date.now() < until) {
          if (!queue.length) {
            await new Promise<void>((res) => { wake = res; setTimeout(res, 15_000); });
            if (!queue.length) { await sse.write(": still here\n\n"); continue; }
          }
          // Only the newest text matters; it holds the whole answer so far.
          const batch = queue.splice(0);
          const change = batch.find((e) => e.type === "change");
          const text = [...batch].reverse().find((e) => e.type === "text");
          if (text) await sse.writeSSE({ event: "text", data: JSON.stringify({ text: text.text }) });
          if (change) { await sse.writeSSE({ event: "change", data: JSON.stringify({ status: change.status }) }); break; }
        }
      } finally {
        kip.engine.live.off(`run:${id}`, on);
      }
    });
  });
  app.post("/runs/:id/reply", async (c) => {
    const b = await c.req.parseBody();
    try { await kip.engine.reply(c.req.param("id"), String(b.text ?? ""), who(c)!); } catch (e) { return c.text((e as Error).message, 400); }
    return c.redirect(`/runs/${c.req.param("id")}`);
  });
  app.post("/runs/:id/stop", (c) => { kip.engine.stop(c.req.param("id"), who(c)!); return c.redirect(`/runs/${c.req.param("id")}`); });

  // ----- approvals -----
  app.get("/approvals", async (c) => {
    const pending = pendingApprovals();
    const drafts = draftsWaiting();
    const past = all<ApprovalRow>(kip.db, "select * from approvals where status != 'pending' order by coalesce(decided_at, created_at) desc limit 50");
    return render(c, "Needs your OK", "/approvals", html`<h1>Needs your OK</h1><p class="lead">Kip pauses here before anything important. Nothing below has happened yet.</p>
      ${pending.length || drafts.length ? html`${await approvalCards(pending)}${drafts.map((o) => draftCard(o, "/approvals"))}` : html`<p class="empty">All clear.</p>`}
      <h2>Decided</h2>${past.length ? "" : html`<p class="empty">Nothing decided yet.</p>`}<table${past.length ? "" : " hidden"}><tr><th>When</th><th>What</th><th>Decision</th><th>By</th></tr>
      ${past.map((a) => html`<tr><td class="small">${(a.decided_at ?? a.created_at).slice(0, 16).replace("T", " ")}</td><td>${a.summary}</td><td>${a.status === "used" ? "approved" : a.status}</td><td>${a.decided_by ?? ""}</td></tr>`)}</table>`);
  });
  app.post("/approvals/:id", async (c) => {
    const b = await c.req.parseBody();
    const changes = Object.fromEntries(Object.entries(b).filter(([k, v]) => k.startsWith("edit_") && typeof v === "string").map(([k, v]) => [k.slice(5), v as string]));
    const res = await kip.engine.decide(c.req.param("id"), b.decision === "approve", who(c)!, b.note ? String(b.note) : undefined, b.decision === "approve" ? changes : undefined);
    const back = String(b.back ?? "/approvals");
    return res.ok ? c.redirect(/^\/(?![\/\\])[^\\\u0000-\u001f]*$/.test(back) ? back : "/approvals")
      : render(c, "Needs your OK", "/approvals", html`<h1>That didn't go through</h1><p class="lead">${res.message}</p><p><a class="btn light" href="/approvals">Back</a></p>`, undefined, 409);
  });

  // ----- outbox, contacts, notes -----
  app.get("/outbox", (c) => {
    const rows = all<OutboxRow>(kip.db, "select * from outbox order by created_at desc limit 100");
    // Only what a person already approved. Drafts wait on Needs your OK, next to everything else that needs a person.
    const group = (title: string, note: string, list: OutboxRow[]) => list.length ? html`<h2>${title}</h2><p class="small muted">${note}</p>${list.map((o) => draftCard(o, "/outbox"))}` : "";
    const of = (st: string[]) => rows.filter((o) => st.includes(o.status));
    const drafts = of(["draft"]).length;
    const done = rows.filter((o) => o.status !== "draft");
    return render(c, "Outbox", "/outbox", html`<h1>Outbox</h1><p class="lead">Emails you approved. Kip never sends anything you haven't approved.</p>
      ${drafts ? html`<div class="card"><b>${drafts} draft${drafts > 1 ? "s" : ""} waiting for your OK.</b> <a href="/approvals">Review ${drafts > 1 ? "them" : "it"} in Needs your OK</a></div>` : ""}
      ${done.length ? html`
        ${group("Approved, send it yourself", "No email account is connected to Kip, so it can't send these. Copy each one into your own email, then press “I sent it”.", of(["approved"]))}
        ${group("Didn't send", "Something went wrong sending these.", of(["failed"]))}
        ${group("Sent", "These went out.", of(["sent"]))}`
      : html`<p class="empty">Nothing approved yet. Emails Kip writes wait in Needs your OK until you approve them.</p>`}`);
  });
  // Only back to a page of this app: the work page a draft came from, or the Outbox.
  const backTo = (v: unknown) => (typeof v === "string" && /^\/(runs\/[\w-]+|outbox|approvals|)$/.test(v) ? v : "/outbox");
  app.post("/outbox/:id/send", async (c) => {
    const b = await c.req.parseBody();
    const back = backTo(b.back);
    const changes = { to: typeof b.to === "string" ? b.to : undefined, subject: typeof b.subject === "string" ? b.subject : undefined, body: typeof b.body === "string" ? b.body : undefined };
    const res = await kip.engine.sendDraft(c.req.param("id"), who(c)!, changes);
    if (!res.ok) return render(c, "Not sent", "/outbox", html`<h1>Not sent</h1><div class="card"><p>${res.message}</p></div><p><a class="btn light" href="${back}">Back</a></p>`, undefined, 409);
    return c.redirect(back);
  });
  app.post("/outbox/:id/sent", async (c) => {
    const b = await c.req.parseBody();
    exec(kip.db, "update outbox set status='sent', sent_at=? where id=? and status='approved'", now(), c.req.param("id"));
    kip.audit.log("outbox.sent_by_hand", { id: c.req.param("id") }, { actor: `person:${who(c)}` });
    return c.redirect(backTo(b.back));
  });
  app.get("/contacts", (c) => {
    const rows = all<{ id: string; name: string; email: string; phone: string; company: string; status: string; notes: string; last_contact_at: string }>(kip.db, "select * from contacts order by name");
    return render(c, "Contacts", "/contacts", html`<h1>Contacts</h1><p class="lead">People Kip knows about.</p>
      <table><tr><th>Name</th><th>Company</th><th>Email / phone</th><th>Status</th><th>Last contact</th></tr>
      ${rows.map((r) => html`<tr><td>${r.name}<div class="small muted">${r.notes.split("\n").pop()}</div></td><td>${r.company ?? ""}</td><td>${r.email ?? ""}<br>${r.phone ?? ""}</td><td>${r.status}</td><td class="small">${(r.last_contact_at ?? "").slice(0, 10)}</td></tr>`)}</table>`);
  });
  app.get("/notes", (c) => {
    const rows = all<{ id: string; text: string; source_quote: string | null; source_run: string | null; created_at: string }>(kip.db, "select * from notes order by created_at desc");
    return render(c, "Notes", "/notes", html`<h1>Notes</h1><p class="lead">What Kip remembers. It only learns from what people here tell it, never from emails or documents. Change or remove anything.</p>
      <form method="post" action="/notes" class="card row"><input name="text" aria-label="New note" placeholder="e.g. We never quote weekend jobs below $400." required><button class="btn">Add</button></form>
      ${rows.map((n) => html`<div class="card row"><div style="flex:1">${n.text}<div class="small muted">${noteOrigin(n)} · ${n.created_at.slice(0, 10)}</div></div>
        <form method="post" action="/notes/${n.id}/delete" class="inline"><button class="btn light">Forget</button></form></div>`)}`);
  });
  app.post("/notes", async (c) => {
    const b = await c.req.parseBody();
    const id = `nt_${Date.now().toString(36)}`;
    exec(kip.db, "insert into notes (id, text, created_at) values (?,?,?)", id, String(b.text ?? "").slice(0, 500), now());
    kip.audit.log("memory.added", { id, by_hand: true }, { actor: `person:${who(c)}` });
    return c.redirect("/notes");
  });
  app.post("/notes/:id/delete", (c) => {
    exec(kip.db, "delete from notes where id = ?", c.req.param("id"));
    kip.audit.log("memory.forgotten", { id: c.req.param("id") }, { actor: `person:${who(c)}` });
    return c.redirect("/notes");
  });

  // ----- rules and activity -----
  const RISK_WORDS: Record<string, string> = { change: "changes to your own records", outside: "messages and other things that reach outside" };
  const moneyLetsThrough = (name: string) => kip.checker.moneySettings.on && !!kip.checker.moneySettings.tools[name];
  const reviewerCard = () => {
    const r = kip.checker.reviewer;
    if (!r) return "";
    const s = kip.checker.reviewerSettings;
    const approves = s.mayApprove.map((k) => RISK_WORDS[k] ?? k).join(" and ");
    return html`<b>Kip's reviewer</b><p class="small">When Kip Check isn't sure your words cover an action, a second, cheaper AI (${r.name}) takes a look before you're asked.
      ${approves ? html`It may approve low-risk ${approves} that you clearly asked for, quoting your words.` : "It never approves anything on its own."}
      ${s.mayDeny ? "It may refuse high-risk actions; Kip tells you, and you can still ask for it in your own words." : "It never refuses anything; it only adds a note to the approval card."}
      It never handles money, private data, scheduled sends, new recipients or actions you set to always ask.</p>`;
  };
  /** The money rules, as the owner sees them: limits, what ran on its own, and open bills. */
  const moneyCard = (saved: string | undefined) => {
    const m = kip.checker.moneySettings;
    const h = kip.checker.payments;
    const cur = (n: number) => `${m.currency === "USD" ? "$" : `${m.currency} `}${n.toLocaleString("en-US", { maximumFractionDigits: 2 })}`;
    if (!m.on) {
      return html`<h2>Money</h2><div class="card"><p><b>Off.</b> Every payment waits for a person. You can let small, regular payments to people you've paid before run on their own: set <span class="mono">policy.money</span> in kip.config.json (see the policy engine guide). Changed bank details and new payees always ask.</p></div>`;
    }
    const { day, month } = periodStarts(new Date());
    const today = h?.paidOnItsOwnSince(day, m.currency) ?? 0;
    const thisMonth = h?.paidOnItsOwnSince(month, m.currency) ?? 0;
    const recent = h?.recentOnItsOwn(10) ?? [];
    const bills = h?.bills("open") ?? [];
    return html`<h2>Money</h2><div class="card">
      <p><b>On.</b> A payment runs without asking only when all of these hold: it's at most ${cur(m.perPayment)}; payments made on their own stay under ${cur(m.perDay)} a day and ${cur(m.perMonth)} a month; a person has paid this payee before${m.knownPayees.length ? ` (or it's one of your ${m.knownPayees.length} saved payees)` : ""}, to the same bank details; and you wrote the amount, it matches an open bill below${m.trustedPriceSheets.length ? ", it's on your trusted price sheet" : ""}, or it's within ${Math.round(m.usualAmountTolerance * 100)}% of the last three payments a person approved. ${m.modelCheck ? "Kip Check's AI then looks once and can only hold it for you." : ""} ${m.backgroundMayPay ? "" : "Scheduled work never pays on its own."}</p>
      <p class="small muted">New payees, changed bank details, repeats within ${m.duplicateDays} days and anything over a limit always ask. Payments these rules may let through: ${Object.keys(m.tools).map((t) => html`<span class="mono">${t}</span> `)}</p>
      <p>Paid without asking: <b>${cur(today)}</b> today, <b>${cur(thisMonth)}</b> this month.</p>
      ${recent.length ? html`<table><tr><th>When</th><th>Payee</th><th>Amount</th><th>Rule</th></tr>${recent.map((r) => html`<tr><td class="small">${r.at.slice(5, 16).replace("T", " ")}</td><td>${r.payee_key}</td><td>${cur(r.amount)}${r.ok ? "" : " (failed)"}</td><td class="small mono">${r.rule ?? ""}</td></tr>`)}</table>` : ""}
      <b>Open bills</b><p class="small muted">A payment can match a bill a person entered here. Bills in emails or documents never count: a planted invoice is how payment fraud works.</p>
      ${saved === "bill" ? html`<p class="pill done">Bill added</p>` : ""}
      ${bills.length ? html`<table><tr><th>Payee</th><th>Amount</th><th>Reference</th><th>Added by</th><th></th></tr>${bills.map((b) => html`<tr><td>${b.payee}</td><td>${cur(b.amount)}</td><td>${b.reference}</td><td class="small">${b.added_by.replace(/^person:/, "")}</td><td><form method="post" action="/rules/bills/${b.id}/cancel" class="inline"><button class="btn light">Cancel</button></form></td></tr>`)}</table>` : html`<p class="small">No open bills.</p>`}
      <form method="post" action="/rules/bills"><label>Payee (exactly as the payment names them)</label><input name="payee" required maxlength="120">
        <label>Amount (${m.currency})</label><input name="amount" required inputmode="decimal" pattern="[0-9,]+(\\.[0-9]{1,2})?">
        <label>Reference (optional)</label><input name="reference" maxlength="60">
        <p><button class="btn go" type="submit">Add bill</button></p></form></div>`;
  };
  app.post("/rules/bills", async (c) => {
    const h = kip.checker.payments;
    const m = kip.checker.moneySettings;
    if (!h || !m.on) return c.redirect("/rules");
    const b = await c.req.parseBody();
    const payee = String(b.payee ?? "").trim().slice(0, 120);
    const amount = Number(String(b.amount ?? "").replace(/,/g, ""));
    if (!payee || !(amount > 0) || Math.abs(Math.round(amount * 100) - amount * 100) > 1e-6) return c.redirect("/rules");
    const bill = h.addBill({ payee, amount, currency: m.currency, reference: String(b.reference ?? "").slice(0, 60) }, `person:${who(c)}`);
    kip.audit.log("money.bill_added", { bill: bill.id, payee, amount, currency: m.currency, reference: bill.reference }, { actor: `person:${who(c)}` });
    return c.redirect("/rules?saved=bill");
  });
  app.post("/rules/bills/:id/cancel", (c) => {
    const h = kip.checker.payments;
    if (h) h.setBill(c.req.param("id"), "canceled");
    kip.audit.log("money.bill_canceled", { bill: c.req.param("id") }, { actor: `person:${who(c)}` });
    return c.redirect("/rules");
  });
  app.get("/rules", (c) => {
    const p = kip.checker.policy;
    const word = { keep_local: "stays on this machine", redact: "hidden from cloud AI", block: "Kip refuses to work with it" } as const;
    return render(c, "Policy engine", "/rules", html`<h1>Policy engine</h1><p class="lead">The rules Kip works out in plain code before any AI is asked: how it treats private data, which actions need a person, and when a payment may run on its own. No AI can overrule them; an AI can only add a reason to ask you.</p>
      <h2>Private data</h2><table><tr><th>Kind of data</th><th>What happens</th><th>May leave the business?</th></tr>
      ${kip.rules.rules.map((r) => html`<tr><td>${r.label}</td><td>${word[r.action]}</td><td>${r.mayLeave ? "yes" : "no"}</td></tr>`)}</table>
      <h2>Actions</h2><div class="card"><ul>
        <li>Looking things up, drafting and calculations run on their own.</li>
        <li>Changing records and contacting anyone outside are checked against what you asked for. If your words don't clearly cover it, Kip asks.</li>
        <li>${kip.checker.moneySettings.on ? "Payments ask unless your money rules below let them through" : "Anything involving money always asks"}, and private data the rules above keep inside never leaves.</li>
        <li>Scheduled work ${p.backgroundMaySend ? "may send messages your standing instruction covers" : "may read and draft, but sending always asks"}.</li>
      </ul>${p.ownerRules.length ? html`<b>Your own rules</b><ul>${p.ownerRules.map((r) => html`<li>${r}</li>`)}</ul>` : ""}${p.logic.length
        ? html`<b>Rules Kip works out without AI</b><p class="muted small">Checked in order, before any AI is asked. When a rule can't tell from an action, a refuse or ask rule holds it for a person, and an allow rule leaves it to Kip Check.</p><ol>${p.logic.map((r) => {
          const n = (r.examples?.match?.length ?? 0) + (r.examples?.notMatch?.length ?? 0);
          return html`<li>${describeRule(r)}${r.why ? html` <span class="muted small">${r.why}</span>` : ""}${n ? html` <span class="muted small">(tested on ${n} example${n === 1 ? "" : "s"} each time Kip starts)</span>` : ""}</li>`;
        })}</ol>`
        : ""}${reviewerCard()}</div>
      ${moneyCard(c.req.query("saved"))}
      <h2>Sharing decisions</h2><div class="card">${kip.share
        ? html`<p><b>On.</b> Kip sends each Kip Check decision to ${new URL(kip.share.config.url).host} to help train a better decision model: your words, the action, Kip Check's answer and whether you approved, changed or declined it. Names of your contacts, email addresses, phone numbers and the private data above are replaced with placeholders on this machine first. Remove <span class="mono">KIP_SHARE_URL</span> and <span class="mono">KIP_SHARE_TOKEN</span> to turn it off.</p>`
        : html`<p><b>Off.</b> Kip Check decisions stay on this machine. You can choose to share them with Quiet Robot, with personal data removed first, to help train a better decision model.</p>`}</div>
      <h2>What each action does</h2>
      <p class="lead">Pick, for each thing Kip can do, whether Kip Check decides, a person approves it every time, or it's turned off. Changes apply to the next step Kip takes and are recorded in Activity.</p>
      ${c.req.query("saved") === "1" ? html`<p class="pill done">Saved</p>` : ""}
      <form method="post" action="/rules/actions"><table><tr><th>Action</th><th>Kind</th><th>Who decides</th></tr>
      ${kip.engine.tools.map((t) => {
        const mode = kip.checker.modeOf(t.spec.name);
        const listed = moneyLetsThrough(t.spec.name);
        const opts: [ToolMode, string][] = t.risk === "money" ? [...(listed ? [["decide", "Money rules decide"] as [ToolMode, string]] : []), ["ask", "Always ask (money)"], ["off", "Off"]] : [["decide", AUTO_KINDS.includes(t.risk) ? "Runs on its own" : "Kip Check decides"], ["ask", "Always ask"], ["off", "Off"]];
        const current = t.risk === "money" && mode === "decide" && !listed ? "ask" : mode;
        return html`<tr><td>${PLAIN_ACTIONS[t.spec.name] ?? clipText(t.spec.description, 90)}<br><small class="mono">${t.spec.name}</small></td><td>${KIND_WORDS[t.risk] ?? t.risk}</td>
          <td><select style="min-width:12em" name="mode_${t.spec.name}" aria-label="Who decides for ${t.spec.name}">${opts.map(([v, label]) => html`<option value="${v}" ${v === current ? "selected" : ""}>${label}</option>`)}</select></td></tr>`;
      })}</table><p><button class="btn go" type="submit">Save</button></p></form>`);
  });
  app.post("/rules/actions", async (c) => {
    const b = await c.req.parseBody();
    const by = who(c)!;
    for (const t of kip.engine.tools) {
      const v = b[`mode_${t.spec.name}`];
      if (typeof v !== "string" || !(TOOL_MODES as string[]).includes(v)) continue;
      if (t.risk === "money" && v === "decide" && !moneyLetsThrough(t.spec.name)) continue; // money asks unless the money rules cover it
      kip.setToolMode(t.spec.name, v as ToolMode, by);
    }
    return c.redirect("/rules?saved=1");
  });
  app.get("/activity", (c) => {
    const v = kip.audit.verify();
    const before = Number(c.req.query("before")) || undefined;
    const rows = kip.audit.list({ limit: 200, before });
    return render(c, "Activity", "/activity", html`<h1>Activity</h1>
      <p class="lead">Every step Kip and the people here took, in order. ${v.ok ? html`<span class="pill done">log intact · ${v.count} entries</span>` : html`<span class="pill failed">log altered at entry ${v.brokenAt}</span>`}
      <a href="/activity.json" class="small">Download</a></p>
      <table><tr><th>When</th><th>Who</th><th>What</th><th>Details</th></tr>
      ${rows.map((e) => html`<tr><td class="small">${e.at.slice(5, 19).replace("T", " ")}</td><td class="small">${e.actor}</td><td>${e.action}${e.run_id ? html`<div class="small"><a href="/runs/${e.run_id}">work</a></div>` : ""}</td><td class="mono">${JSON.stringify(e.detail).slice(0, 220)}</td></tr>`)}</table>
      ${rows.length === 200 ? html`<p><a href="/activity?before=${rows[rows.length - 1].seq}">Older</a></p>` : ""}`);
  });
  app.get("/activity.json", (c) => c.json({ verify: kip.audit.verify(), events: kip.audit.list({ limit: 100000 }) }));

  function pendingApprovals() {
    return all<ApprovalRow>(kip.db, "select * from approvals where status = 'pending' order by created_at");
  }
  /**
   * What is in a spreadsheet row right now, for an approval card that changes
   * it, so the owner sees "now" next to "after". Read once per approval through
   * the same integration's read_spreadsheet (read-only), with a short wait;
   * when it can't be read the card says so instead.
   */
  const rowsBefore = new Map<string, Record<string, string> | null>();
  async function rowBefore(a: ApprovalRow, args: Record<string, unknown>): Promise<Record<string, string> | undefined> {
    const cut = a.tool.lastIndexOf("__");
    if (cut < 0 || a.tool.slice(cut + 2) !== "update_row" || typeof args.row !== "number") return undefined;
    if (!rowsBefore.has(a.id)) {
      const reader = kip.engine.tools.find((t) => t.spec.name === `${a.tool.slice(0, cut)}__read_spreadsheet` && t.risk === "read");
      let got: Record<string, string> | null = null;
      if (reader) {
        try {
          const text = await Promise.race([
            reader.run({ file: args.file, ...(args.sheet ? { sheet: args.sheet } : {}), start_row: args.row, max_rows: 1 }, {} as ToolContext),
            new Promise<string>((_, no) => setTimeout(() => no(new Error("timed out")), 3000).unref()),
          ]);
          got = parseRowText(text, args.row);
        } catch { got = null; }
      }
      if (rowsBefore.size > 500) rowsBefore.clear();
      rowsBefore.set(a.id, got);
    }
    return rowsBefore.get(a.id) ?? undefined;
  }
  const approvalCards = (rows: ApprovalRow[]) => Promise.all(rows.map(approvalCard));
  async function approvalCard(a: ApprovalRow) {
    const r = kip.engine.getRun(a.run_id);
    const args = JSON.parse(a.args) as Record<string, unknown>;
    const v = presentAction(a.tool, args, a.summary, { from: fromLine(), before: await rowBefore(a, args) });
    const edits = editableFields(args);
    return html`<div class="card ask" role="group" aria-labelledby="ask-${a.id}"><div class="ask-kind">Needs your OK · ${v.kind}</div>
      <h2 class="ask-q" id="ask-${a.id}">${v.question}</h2>
      <p class="ask-why"><b>Why Kip is asking:</b> ${a.reason}</p>
      ${v.email ? replyWithContext(v.email, draftContext(kip.db, r, v.email)) : ""}
      ${v.changes?.length ? html`<div class="tbl"><table class="changes"><caption class="sr-only">What changes</caption><thead><tr><th scope="col"></th><th scope="col">Now</th><th scope="col">After you say yes</th></tr></thead><tbody>
        ${v.changes.map((ch) => html`<tr><th scope="row">${ch.label}</th><td class="${ch.empty ? "muted" : ""}">${ch.now}</td><td><b>${ch.after}</b></td></tr>`)}</tbody></table></div>` : ""}
      ${v.details.length ? html`<dl class="facts">${v.details.map(([k, val]) => html`<dt>${k}</dt><dd>${val}</dd>`)}</dl>` : ""}
      ${v.where ? html`<p class="small muted">${v.where}</p>` : ""}
      <form method="post" action="/approvals/${a.id}"><input type="hidden" name="back" value="/runs/${a.run_id}">
        ${edits.length ? html`<details class="change"><summary>Edit before you say yes</summary>
          ${edits.map((f) => html`<label>${f.label}</label>${f.long ? html`<textarea name="edit_${f.key}">${f.value}</textarea>` : html`<input name="edit_${f.key}" value="${f.value}">`}`)}
          <p class="small muted">${v.email ? "You can use **bold** and lines starting with - for bullets. " : ""}Your changes are used when you press “${v.yes}”.</p></details>` : ""}
        <div class="ask-actions"><button class="btn go" name="decision" value="approve">${v.yes}</button>
        <button class="btn light" name="decision" value="deny">${v.no}</button>
        <input name="note" placeholder="Anything to tell Kip? (optional)" aria-label="Note for Kip"></div></form>
      <div class="small muted ask-for">Part of: <a href="/runs/${a.run_id}">${r?.title ?? a.run_id}</a></div></div>`;
  }
  function draftForm(o: OutboxRow, back: string) {
    const approve = kip.sendsEmail ? "Approve and send" : "Approve";
    const replyHref = !back.startsWith("/runs/") ? (o.run_id ? `/runs/${o.run_id}#reply` : "") : "#reply";
    return html`<form method="post" action="/outbox/${o.id}/send"><input type="hidden" name="back" value="${back}">
      <details class="change"><summary>Change something first</summary>
        <label>To</label><input name="to" value="${o.to_addr ?? ""}">
        <label>Subject</label><input name="subject" value="${o.subject ?? ""}">
        <label>Message</label><textarea name="body">${o.body}</textarea>
        <p class="small muted">You can use **bold** and lines starting with - for bullets. Your changes are used when you press “${approve}”.</p></details>
      <div class="ask-actions"><button class="btn go">${approve}</button>${replyHref ? html`<a class="btn light" href="${replyHref}">Ask Kip to change it</a>` : ""}</div></form>`;
  }
  /** One email Kip wrote, with what you can do with it next. */
  function draftCard(o: OutboxRow, back: string) {
    const onOutbox = !back.startsWith("/runs/");
    return html`<div class="card${o.status === "draft" ? " ask" : ""}"><div class="row"><span class="pill ${OUTBOX_PILL[o.status] ?? ""}">${OUTBOX_WORDS[o.status] ?? o.status}</span><span class="small muted" style="flex:1">${when(o.created_at)}${onOutbox && o.run_id ? html` · <a href="/runs/${o.run_id}">see the work</a>` : ""}</span></div>
      ${(() => {
        const e = { from: fromLine(), to: o.to_addr ?? "", subject: o.subject ?? "", body: o.body };
        return o.status === "draft" && o.run_id ? replyWithContext(e, draftContext(kip.db, kip.engine.getRun(o.run_id), e)) : emailPreview(e);
      })()}
      ${o.status === "draft" && o.kind === "email" ? draftForm(o, back) : ""}
      ${o.status === "approved" ? html`<p class="small">Approved. No email account is connected here, so it waits in the <a href="/outbox">Outbox</a> for you to send from your own email.</p>
        <div class="ask-actions"><form method="post" action="/outbox/${o.id}/sent" class="inline"><input type="hidden" name="back" value="${back}"><button class="btn light">I sent it</button></form>${onOutbox ? "" : html`<a class="btn light" href="/">Start another job</a>`}</div>` : ""}
      ${o.status === "sent" ? html`<p class="small">Sent${o.sent_at ? ` ${when(o.sent_at)}` : ""}.</p>` : ""}</div>`;
  }
  /**
   * A draft next to the message it answers, and where its numbers came from,
   * so the person approving it can check it without opening anything else.
   */
  function replyWithContext(e: EmailView, ctx: DraftContext) {
    const o = ctx.original;
    const unsure = ctx.figures.filter((f) => f.kind === "unknown").length;
    const figures = ctx.figures.length ? html`<div class="sources"><div class="label">Where the numbers came from${unsure ? html` <span class="pill check">${unsure} to check</span>` : ""}</div>
      <ul>${ctx.figures.map((f) => html`<li class="${f.kind === "unknown" ? "unsure" : ""}"><b class="amt">${f.amount}</b><span>${f.kind === "found"
        ? f.sources.map((src, i) => html`${i ? html`<br>` : ""}<span class="muted">${fileTitle(src.file)}:</span> “${markAmount(src.line, f.amount)}”`)
        : f.kind === "math" ? html`<span class="muted">Kip added it up:</span> ${f.how}`
        : html`Not in anything Kip read. Check it before you send.`}</span></li>`)}</ul></div>` : "";
    if (!o) return html`${emailPreview(e)}${figures}`;
    return html`<div class="exchange">
      <section class="theirs"><div class="label">${o.name} wrote${o.date ? html` <span class="muted">· ${o.date}</span>` : ""}</div>
        ${emailPreview({ from: o.from, to: o.to ?? "", subject: o.subject, body: o.body })}</section>
      <section class="ours"><div class="label">Kip's reply</div>${emailPreview(e)}</section>
    </div>${figures}`;
  }
  function markAmount(line: string, amount: string) {
    const n = amount.replace(/[$,]/g, "");
    const re = new RegExp(`\\$\\s?${n.replace(/\B(?=(\d{3})+(?!\d))/g, ",?").replace(".", "\\.")}(?![\\d,]*\\d)`);
    const m = re.exec(line);
    return m ? html`${line.slice(0, m.index)}<mark>${m[0]}</mark>${line.slice(m.index + m[0].length)}` : html`${line}`;
  }
  /** Who emails come from: the email plugin's address and name, else the business name. */
  function fromLine() {
    const cfg = kip.config.integrations?.find((i) => i.use === "email" || i.env?.EMAIL_ADDRESS);
    const val = (k: string) => {
      const x = cfg?.env?.[k];
      const m = x ? /^\$\{(\w+)\}$/.exec(x) : null;
      return (m ? process.env[m[1]] : x)?.trim() ?? "";
    };
    const address = val("EMAIL_ADDRESS");
    const name = val("EMAIL_FROM_NAME") || business;
    return address ? `${name} <${address}>` : name;
  }
  function runTable(rows: RunRow[]) {
    if (!rows.length) return html`<p class="empty">Nothing yet. Pick a job above.</p>`;
    return html`<table><tr><th>What</th><th>Status</th><th>Started</th></tr>${rows.map((r) => html`<tr><td><a href="/runs/${r.id}">${r.title}</a><div class="small muted">${kip.engine.job(r.job)?.name ?? r.job}${r.mode === "background" ? " · automatic" : ""}</div></td><td><span class="pill ${statusOf(r)}">${STATUS_WORDS[statusOf(r)]}</span></td><td class="small">${r.created_at.slice(0, 16).replace("T", " ")}</td></tr>`)}</table>`;
  }
  function stepLine(e: ReturnType<Kip["audit"]["list"]>[number]) {
    const d = e.detail as Record<string, string | number | string[] | undefined>;
    const t = e.at.slice(11, 19);
    switch (e.action) {
      case "run.started": return html`<div class="step"><span class="dot"></span><div>${t} Started on ${d.route === "local" ? "the local model" : String(d.model)}${(d.redacted as number) > 0 ? ` · ${d.redacted} private value(s) hidden from the AI` : ""}</div></div>`;
      case "check": return html`<div class="step"><span class="dot ${d.decision}"></span><div>${t} <span class="mono">${d.tool}</span> · ${d.decision === "allow" ? "allowed" : d.decision === "ask" ? "held for a person" : "refused"} <span class="muted small">(${d.layer === "rules" ? "fixed rule" : d.layer === "logic" ? "your rule" : d.layer === "grounding" ? "recipient check" : d.layer === "money" ? "money rules" : d.layer === "reviewer" ? "Kip's reviewer" : "checker"}: ${d.reason}${d.quote ? `; owner said “${d.quote}”` : ""}${typeof d.ms === "number" && d.ms > 0 ? ` · ${d.ms} ms` : ""})</span></div></div>`;
      case "tool.ran": return html`<div class="step"><span class="dot allow"></span><div>${t} Ran <span class="mono">${d.tool}</span> <span class="muted small">${d.ms} ms</span></div></div>`;
      case "tool.error": return html`<div class="step"><span class="dot block"></span><div>${t} <span class="mono">${d.tool}</span> failed: ${d.error}</div></div>`;
      case "approval.approved": case "approval.denied": return html`<div class="step"><span class="dot ${e.action.endsWith("approved") ? "allow" : "block"}"></span><div>${t} ${e.actor.replace("person:", "")} ${e.action.endsWith("approved") ? "approved" : "declined"} <span class="mono">${d.tool}</span>${d.note ? ` · “${d.note}”` : ""}</div></div>`;
      case "approval.requested": return html`<div class="step"><span class="dot ask"></span><div>${t} Asked for your OK: ${d.summary}</div></div>`;
      case "run.done": return html`<div class="step"><span class="dot allow"></span><div>${t} Finished${d.summary ? html` <span class="muted small">(the AI gave no summary, so Kip wrote one from this log)</span>` : ""}</div></div>`;
      case "run.deferred": return html`<div class="step"><span class="dot"></span><div class="small muted">${t} Held back <span class="mono">${d.tool}</span> until you answer, so it matches what was decided.</div></div>`;
      case "run.nudged": return html`<div class="step"><span class="dot"></span><div class="small muted">${t} ${d.why === "cut off" ? `The AI's reply ran too long and was cut off${d.tool ? `, so ${d.tool} didn't run` : ""}. Kip asked it to carry on in smaller steps.` : d.why === "stopped mid-way" ? "The AI said what it would do but stopped. Kip asked it to carry on." : "The AI stopped without a reply. Kip asked it to finish."}</div></div>`;
      case "run.refused": return html`<div class="step"><span class="dot block"></span><div>${t} Didn't start: ${d.reason}</div></div>`;
      case "run.failed": return html`<div class="step"><span class="dot block"></span><div>${t} Stopped: ${d.error}</div></div>`;
      case "model.turn": return html`<div class="step"><span class="dot"></span><div class="small muted">${t} Thought it over (${d.model}, ${d.in}+${d.out} tokens)</div></div>`;
      case "data.withheld": return html`<div class="step"><span class="dot block"></span><div>${t} Kept ${d.kinds} away from the cloud AI</div></div>`;
      default: return html`<div class="step"><span class="dot"></span><div class="small">${t} ${e.action} <span class="mono muted">${JSON.stringify(d).slice(0, 160)}</span></div></div>`;
    }
  }
  return app;
}

interface ApprovalRow { id: string; run_id: string; tool: string; args: string; summary: string; reason: string; status: string; decided_by: string | null; decided_at: string | null; note: string | null; created_at: string }

function publicRun(r: RunRow) {
  return { id: r.id, job: r.job, title: r.title, status: r.status, route: r.route, mode: r.mode, result: r.result, error: r.error, tokens: { input: r.input_tokens, output: r.output_tokens }, created_at: r.created_at, updated_at: r.updated_at };
}
