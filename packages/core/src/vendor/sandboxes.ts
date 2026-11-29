// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Quiet Robot LLC
// Client for Quiet Robot Sandboxes (copied from Quiet Robot's Sandboxes SDK).
// Will be replaced by the published @quietrobot/sandboxes package.
/**
 * Quiet Robot Sandboxes: TypeScript client.
 *
 *   const qr = new Sandboxes({ apiKey: process.env.QR_API_KEY });
 *   const sbx = await qr.create({ egress: { mode: "allowlist", allow: ["pypi.org"] } });
 *   const run = await sbx.exec("python3 -c 'print(42)'");
 *   await sbx.destroy();
 */

declare const process: { env: Record<string, string | undefined> } | undefined;

export type EgressMode = "deny" | "allowlist" | "open";

export interface SandboxInfo {
  id: string;
  name: string | null;
  status: "starting" | "running" | "stopped" | "error";
  template: string;
  driver: string;
  region: string | null;
  cpus: number;
  memoryMb: number;
  egress: { mode: EgressMode; allow: string[] };
  metadata: Record<string, string>;
  error: string | null;
  createdAt: string;
  startedAt: string | null;
  deadlineAt: string;
  endedAt: string | null;
}

export interface Execution {
  id: string;
  sandboxId: string;
  status: "pending_approval" | "running" | "completed" | "denied" | "failed";
  cmd: string;
  cwd: string | null;
  envKeys: string[];
  exitCode: number | null;
  stdout: string | null;
  stderr: string | null;
  durationMs: number | null;
  timedOut: boolean | null;
  requestedBy: { kind: string; id: string | null; label: string | null };
  approval: { reason: string; decidedBy: string | null; decidedAt: string | null; note: string | null } | null;
  createdAt: string;
  finishedAt: string | null;
}

export interface AuditEvent {
  seq: number;
  sandboxId: string | null;
  actorKind: string;
  actorLabel: string | null;
  action: string;
  detail: Record<string, unknown>;
  createdAt: string;
}

export interface CreateOptions {
  name?: string;
  template?: string;
  cpus?: 1 | 2 | 4 | 8;
  memoryMb?: number;
  timeoutSec?: number;
  region?: string;
  egress?: { mode?: EgressMode; allow?: string[] };
  env?: Record<string, string>;
  metadata?: Record<string, string>;
}

export interface ExecOptions {
  cwd?: string;
  env?: Record<string, string>;
  timeoutMs?: number;
  /** Wait for a person when a policy rule holds the command. Default true. */
  waitForApproval?: boolean;
  /** How long to wait for that person. Default 30 minutes. */
  approvalTimeoutMs?: number;
  onPending?: (e: Execution) => void;
}

export class SandboxesError extends Error {
  constructor(public status: number, public code: string, message: string) {
    super(message);
    this.name = "SandboxesError";
  }
}

/** Thrown by exec() when a person denies the command. */
export class CommandDeniedError extends SandboxesError {
  constructor(public execution: Execution) {
    super(403, "denied", `Command denied by ${execution.approval?.decidedBy ?? "an approver"}${execution.approval?.note ? `: ${execution.approval.note}` : ""}`);
    this.name = "CommandDeniedError";
  }
}

export interface ClientOptions {
  apiKey?: string;
  baseUrl?: string;
  fetch?: typeof fetch;
}

export class Sandboxes {
  private apiKey: string;
  private base: string;
  private f: typeof fetch;

  constructor(opts: ClientOptions = {}) {
    const env = typeof process !== "undefined" && process ? process.env : ({} as Record<string, string | undefined>);
    this.apiKey = opts.apiKey ?? env.QR_API_KEY ?? "";
    if (!this.apiKey) throw new Error("Pass apiKey or set QR_API_KEY");
    this.base = (opts.baseUrl ?? env.QR_BASE_URL ?? "https://sandboxes.quietrobot.ai").replace(/\/$/, "") + "/api/v1";
    this.f = opts.fetch ?? fetch;
  }

  /** @internal */
  async request<T>(method: string, path: string, body?: unknown, raw = false): Promise<T> {
    const isBytes = body instanceof Uint8Array || body instanceof ArrayBuffer || typeof body === "string";
    const res = await this.f(this.base + path, {
      method,
      headers: {
        Authorization: `Bearer ${this.apiKey}`,
        ...(body !== undefined && !isBytes ? { "Content-Type": "application/json" } : {}),
      },
      body: body === undefined ? undefined : isBytes ? (body as BodyInit) : JSON.stringify(body),
    });
    if (!res.ok) {
      const j = (await res.json().catch(() => null)) as { error?: { code: string; message: string } } | null;
      throw new SandboxesError(res.status, j?.error?.code ?? "http_error", j?.error?.message ?? `HTTP ${res.status}`);
    }
    return (raw ? new Uint8Array(await res.arrayBuffer()) : await res.json()) as T;
  }

  async create(opts: CreateOptions = {}): Promise<Sandbox> {
    return new Sandbox(this, await this.request<SandboxInfo>("POST", "/sandboxes", opts));
  }

  async get(id: string): Promise<Sandbox> {
    return new Sandbox(this, await this.request<SandboxInfo>("GET", `/sandboxes/${id}`));
  }

  async list(status?: SandboxInfo["status"]): Promise<SandboxInfo[]> {
    const r = await this.request<{ sandboxes: SandboxInfo[] }>("GET", `/sandboxes${status ? `?status=${status}` : ""}`);
    return r.sandboxes;
  }

  async execution(id: string): Promise<Execution> {
    return this.request<Execution>("GET", `/executions/${id}`);
  }

  async audit(opts: { before?: number; limit?: number; action?: string } = {}): Promise<AuditEvent[]> {
    const q = new URLSearchParams(Object.entries(opts).filter(([, v]) => v !== undefined).map(([k, v]) => [k, String(v)]));
    return (await this.request<{ events: AuditEvent[] }>("GET", `/audit?${q}`)).events;
  }
}

export class Sandbox {
  constructor(private client: Sandboxes, public info: SandboxInfo) {}

  get id() {
    return this.info.id;
  }

  async refresh() {
    this.info = await this.client.request<SandboxInfo>("GET", `/sandboxes/${this.id}`);
    return this.info;
  }

  /**
   * Runs a shell command. If a policy rule holds it for approval, waits until a
   * person decides (unless waitForApproval is false). Throws CommandDeniedError
   * if they deny it.
   */
  async exec(cmd: string, opts: ExecOptions = {}): Promise<Execution> {
    let e = await this.client.request<Execution>("POST", `/sandboxes/${this.id}/exec`, {
      cmd,
      cwd: opts.cwd,
      env: opts.env,
      timeoutMs: opts.timeoutMs,
    });
    if (e.status !== "pending_approval" || opts.waitForApproval === false) return e;
    opts.onPending?.(e);
    const until = Date.now() + (opts.approvalTimeoutMs ?? 30 * 60_000);
    let delay = 1000;
    while (e.status === "pending_approval" || e.status === "running") {
      if (Date.now() > until) throw new SandboxesError(408, "approval_timeout", `No decision on ${e.id} in time`);
      await new Promise((r) => setTimeout(r, delay));
      delay = Math.min(delay * 1.5, 5000);
      e = await this.client.execution(e.id);
    }
    if (e.status === "denied") throw new CommandDeniedError(e);
    return e;
  }

  readonly files = {
    read: (path: string) =>
      this.client.request<Uint8Array>("GET", `/sandboxes/${this.id}/files?path=${encodeURIComponent(path)}`, undefined, true),
    readText: async (path: string) => new TextDecoder().decode(await this.files.read(path)),
    write: (path: string, data: string | Uint8Array | ArrayBuffer) =>
      this.client.request<{ path: string; bytes: number }>("PUT", `/sandboxes/${this.id}/files?path=${encodeURIComponent(path)}`, data),
    remove: (path: string) =>
      this.client.request<{ path: string }>("DELETE", `/sandboxes/${this.id}/files?path=${encodeURIComponent(path)}`),
    list: (path?: string) =>
      this.client.request<{ path: string; entries: { name: string; path: string; type: string; size: number; modified: string }[] }>(
        "GET",
        `/sandboxes/${this.id}/files/list${path ? `?path=${encodeURIComponent(path)}` : ""}`,
      ),
  };

  /** Resets the deadline to now + timeoutSec. */
  async setTimeout(timeoutSec: number) {
    this.info = await this.client.request<SandboxInfo>("POST", `/sandboxes/${this.id}/timeout`, { timeoutSec });
    return this.info;
  }

  async executions(): Promise<Execution[]> {
    return (await this.client.request<{ executions: Execution[] }>("GET", `/sandboxes/${this.id}/executions`)).executions;
  }

  async audit(): Promise<AuditEvent[]> {
    return (await this.client.request<{ events: AuditEvent[] }>("GET", `/sandboxes/${this.id}/audit`)).events;
  }

  async destroy() {
    this.info = await this.client.request<SandboxInfo>("DELETE", `/sandboxes/${this.id}`);
    return this.info;
  }
}
