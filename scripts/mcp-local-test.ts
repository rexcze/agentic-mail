// Dev-only: calls the MCP tools against the LOCAL D1/KV (wrangler dev state), bypassing OAuth.
// Run: npx tsx scripts/mcp-local-test.ts
import { getPlatformProxy } from "wrangler";
import { createMcpHandler } from "agents/mcp/server";
import { createServer } from "../src/mcp";

const { env, dispose } = await getPlatformProxy<any>({ configPath: "wrangler.jsonc" });
const handler = createMcpHandler(() => createServer(env, ["mail:read", "mail:archive"]), { route: "/mcp" });
let n = 0;
async function rpc(method: string, params: unknown = {}) {
  const res = await handler.fetch(
    new Request("http://localhost/mcp", {
      method: "POST",
      headers: { host: "localhost", "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": "2025-06-18" },
      body: JSON.stringify({ jsonrpc: "2.0", id: ++n, method, params }),
    })
  );
  const body = await res.text();
  const json = body.startsWith("{") ? JSON.parse(body) : JSON.parse(body.split("\n").find((l) => l.startsWith("data:"))!.slice(5));
  return json;
}
await rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "0" } });
const tl = await rpc("tools/list"); console.log("TOOLS", JSON.stringify(tl).slice(0, 600));
const list = await rpc("tools/call", { name: "list_emails", arguments: {} });
console.log("LIST\n", list.result.content[0].text);
const ids = [...list.result.content[0].text.matchAll(/"id":"([0-9a-f]{28})"/g)].map((m) => m[1]);
const all = await env.DB.prepare("select id, folder from emails").all();
for (const row of all.results as any[]) {
  const r = await rpc("tools/call", { name: "read_email", arguments: { id: row.id } });
  console.log(`READ ${row.folder}:`, r.result.isError ? "ERROR " + r.result.content[0].text : "OK");
}
const att = await env.DB.prepare("select a.id, e.folder from attachments a join emails e on e.id=a.email_id").all();
for (const a of att.results as any[]) {
  const r = await rpc("tools/call", { name: "get_attachment", arguments: { attachment_id: a.id } });
  console.log(`ATTACHMENT ${a.folder}:`, r.result.isError ? "ERROR " + r.result.content[0].text : r.result.content[0].text);
}
console.log("listed ids", ids.length);
if (ids[0]) {
  console.log("ARCHIVE", (await rpc("tools/call", { name: "archive_email", arguments: { ids: [ids[0]] } })).result.content[0].text);
  console.log("ARCHIVE again", (await rpc("tools/call", { name: "archive_email", arguments: { ids: [ids[0]] } })).result.content[0].text);
  const def = (await rpc("tools/call", { name: "list_emails", arguments: {} })).result.content[0].text;
  console.log("hidden by default:", !def.includes(ids[0]));
  const only = (await rpc("tools/call", { name: "list_emails", arguments: { archive: "only" } })).result.content[0].text;
  console.log("shown with archive=only:", only.includes(ids[0]));
  console.log("read archived:", (await rpc("tools/call", { name: "read_email", arguments: { id: ids[0] } })).result.isError ? "ERROR" : "OK");
}
await dispose();
