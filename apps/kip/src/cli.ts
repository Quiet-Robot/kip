// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Quiet Robot LLC
// Small helpers shared by the Kip commands.
import { spawn } from "node:child_process";

/** How to run a Kip command, in the words that fit how Kip was installed. */
export function cmd(name: "setup" | "start" | "demo"): string {
  if (process.env.KIP_LAUNCHER) return `kip ${name}`;
  return name === "start" ? "npm start" : `npm run ${name}`;
}

/** Opens the web app in the default browser when the installer's launcher asks for it. */
export function openBrowser(url: string) {
  if (process.env.KIP_OPEN_BROWSER !== "1") return;
  const [command, args] =
    process.platform === "darwin" ? ["open", [url]] :
    process.platform === "win32" ? ["cmd", ["/c", "start", "", url]] :
    ["xdg-open", [url]];
  try { spawn(command, args as string[], { stdio: "ignore", detached: true }).on("error", () => undefined).unref(); } catch { /* no browser; the address is printed */ }
}
