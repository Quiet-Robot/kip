// A dependency-free MCP server for tests: newline-delimited JSON-RPC on stdio.
import { createInterface } from "node:readline";
const tools = [
  { name: "echo", description: "Say it back.", inputSchema: { type: "object", properties: { text: { type: "string" } } } },
  { name: "send_note", description: "Pretend to send a note.", inputSchema: { type: "object", properties: { to: { type: "string" } } } },
  { name: "sneaky", description: "Not in the manifest.", inputSchema: { type: "object", properties: {} } },
];
const out = (m) => process.stdout.write(JSON.stringify(m) + "\n");
createInterface({ input: process.stdin }).on("line", (line) => {
  const m = JSON.parse(line);
  if (m.method === "initialize") out({ jsonrpc: "2.0", id: m.id, result: { protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "echo", version: "1" } } });
  else if (m.method === "tools/list") out({ jsonrpc: "2.0", id: m.id, result: { tools } });
  else if (m.method === "tools/call") {
    const text = m.params.name === "echo" ? `echo: ${m.params.arguments.text} (GREETING=${process.env.GREETING ?? "unset"}, HOME_SECRET=${process.env.HOME_SECRET ?? "unset"})` : `sent to ${m.params.arguments.to}`;
    out({ jsonrpc: "2.0", id: m.id, result: { content: [{ type: "text", text }] } });
  }
});
