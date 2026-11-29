// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Quiet Robot LLC
// Where Kip runs code: Quiet Robot Sandboxes (one isolated microVM per task,
// no internet by default, every command in the Sandboxes audit log).
//
// "local-dev" runs code as a child process on this machine. It is NOT isolated
// and exists only so a developer can try Kip without a Sandboxes account. It is
// off unless KIP_ALLOW_UNSAFE_LOCAL_EXEC=1.
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Sandboxes } from "./vendor/sandboxes.ts";

export interface CodeResult {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  durationMs: number;
  where: string;
  sandboxId?: string;
}

export interface SandboxRunner {
  kind: string;
  run(opts: { language: "python" | "shell"; code: string; files?: Record<string, string>; timeoutSec?: number; label?: string }): Promise<CodeResult>;
}

export class QuietRobotSandboxes implements SandboxRunner {
  kind = "sandboxes";
  private client: Sandboxes;
  constructor(opts: { apiKey: string; baseUrl?: string }) {
    this.client = new Sandboxes({ apiKey: opts.apiKey, baseUrl: opts.baseUrl });
  }

  async run(opts: Parameters<SandboxRunner["run"]>[0]): Promise<CodeResult> {
    const started = Date.now();
    const sbx = await this.client.create({
      name: opts.label ? `kip-${opts.label}`.slice(0, 60) : "kip-task",
      timeoutSec: Math.max(60, (opts.timeoutSec ?? 120) + 60),
      egress: { mode: "deny" },
      metadata: { app: "kip" },
    });
    try {
      for (const [path, body] of Object.entries(opts.files ?? {})) await sbx.files.write(`/home/sandbox/work/${path}`, body);
      const script = opts.language === "python" ? "main.py" : "main.sh";
      await sbx.files.write(`/home/sandbox/work/${script}`, opts.code);
      const cmd = opts.language === "python" ? `cd /home/sandbox/work && python3 ${script}` : `cd /home/sandbox/work && bash ${script}`;
      // Kip Check has already cleared this step. If a Sandboxes policy rule still
      // holds the command, report that instead of blocking the run for hours.
      const e = await sbx.exec(cmd, { timeoutMs: (opts.timeoutSec ?? 120) * 1000, waitForApproval: false });
      if (e.status === "pending_approval") {
        return { exitCode: null, stdout: "", stderr: `Held by a Sandboxes policy rule (${e.approval?.reason ?? "needs approval"}). Approve it in the Sandboxes dashboard, then try again.`, durationMs: Date.now() - started, where: "Quiet Robot Sandboxes", sandboxId: sbx.id };
      }
      return { exitCode: e.exitCode, stdout: e.stdout ?? "", stderr: e.stderr ?? "", durationMs: Date.now() - started, where: "Quiet Robot Sandboxes", sandboxId: sbx.id };
    } finally {
      await sbx.destroy().catch(() => undefined);
    }
  }
}

export class LocalDevRunner implements SandboxRunner {
  kind = "local-dev";
  async run(opts: Parameters<SandboxRunner["run"]>[0]): Promise<CodeResult> {
    if (process.env.KIP_ALLOW_UNSAFE_LOCAL_EXEC !== "1") {
      throw new Error("No Sandboxes account is set up, and running code on this machine is turned off. Set QR_API_KEY to use Quiet Robot Sandboxes.");
    }
    const dir = mkdtempSync(join(tmpdir(), "kip-"));
    const started = Date.now();
    try {
      for (const [path, body] of Object.entries(opts.files ?? {})) writeFileSync(join(dir, path.replace(/[\\/]/g, "_")), body);
      const script = join(dir, opts.language === "python" ? "main.py" : "main.sh");
      writeFileSync(script, opts.code);
      const [cmd, args] = opts.language === "python" ? ["python3", [script]] : ["bash", [script]];
      return await new Promise<CodeResult>((resolve) => {
        const p = spawn(cmd, args, { cwd: dir, env: { PATH: process.env.PATH ?? "/usr/bin:/bin" } });
        let stdout = "", stderr = "";
        p.stdout.on("data", (d) => (stdout += d));
        p.stderr.on("data", (d) => (stderr += d));
        const t = setTimeout(() => p.kill("SIGKILL"), (opts.timeoutSec ?? 60) * 1000);
        p.on("close", (code) => {
          clearTimeout(t);
          resolve({ exitCode: code, stdout: stdout.slice(0, 20000), stderr: stderr.slice(0, 20000), durationMs: Date.now() - started, where: "this machine (unsafe dev mode)" });
        });
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
}

export function sandboxFromEnv(): SandboxRunner {
  if (process.env.QR_API_KEY) return new QuietRobotSandboxes({ apiKey: process.env.QR_API_KEY, baseUrl: process.env.QR_BASE_URL });
  return new LocalDevRunner();
}
