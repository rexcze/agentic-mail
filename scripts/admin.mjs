#!/usr/bin/env node
// Owner-only mailbox administration. Runs against the deployed D1 database through wrangler,
// with your own Cloudflare login. The agent has no access to these commands.
//
//   npm run admin -- quarantine            list quarantined mail (sender, subject, reason only)
//   npm run admin -- release <id>          move one quarantined message to the inbox
//   npm run admin -- delete <id>           delete one message from the database
//   npm run admin -- allow <address|@domain> [note]
//   npm run admin -- disallow <address|@domain>
//   npm run admin -- allowlist             show the allowlist
//   Add --local to any command to use the local wrangler dev database instead.
import { execFileSync } from "node:child_process";

const args = process.argv.slice(2);
const local = args.includes("--local");
const [cmd, arg, ...rest] = args.filter((a) => a !== "--local");

const ID = /^[0-9a-f]{28}$/;
const PATTERN = /^(@|[a-z0-9._%+\-]+@)[a-z0-9.\-]+\.[a-z]{2,}$/;

function sql(command) {
  const out = execFileSync(
    "npx",
    ["wrangler", "d1", "execute", "agent-mail", local ? "--local" : "--remote", "--json", "--command", command],
    { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] }
  );
  return JSON.parse(out)[0].results;
}
const q = (s) => `'${s.replace(/'/g, "''")}'`;
const fail = (m) => {
  console.error(m);
  process.exit(1);
};

switch (cmd) {
  case "quarantine":
    console.table(
      sql(
        "SELECT id, received_at, envelope_from, from_address, substr(subject,1,60) AS subject, quarantine_reason FROM emails WHERE folder='quarantine' ORDER BY id DESC LIMIT 100"
      )
    );
    break;
  case "release":
    if (!ID.test(arg ?? "")) fail("usage: release <id>");
    sql(`UPDATE emails SET folder='inbox', quarantine_reason=NULL WHERE id=${q(arg)} AND folder='quarantine'`);
    console.log("released", arg);
    break;
  case "delete":
    if (!ID.test(arg ?? "")) fail("usage: delete <id>");
    sql(`DELETE FROM attachments WHERE email_id=${q(arg)}; DELETE FROM emails WHERE id=${q(arg)}`);
    console.log("deleted from D1 (blobs are left in KV; remove with wrangler kv key delete if needed)", arg);
    break;
  case "allow": {
    const p = (arg ?? "").toLowerCase();
    if (!PATTERN.test(p)) fail("usage: allow <user@example.com | @example.com> [note]");
    sql(`INSERT OR REPLACE INTO allowlist (pattern, note) VALUES (${q(p)}, ${q(rest.join(" "))})`);
    console.log("allowed", p);
    break;
  }
  case "disallow": {
    const p = (arg ?? "").toLowerCase();
    if (!PATTERN.test(p)) fail("usage: disallow <user@example.com | @example.com>");
    sql(`DELETE FROM allowlist WHERE pattern=${q(p)}`);
    console.log("removed", p);
    break;
  }
  case "allowlist":
    console.table(sql("SELECT pattern, note, added_at FROM allowlist ORDER BY pattern"));
    break;
  default:
    fail("commands: quarantine | release <id> | delete <id> | allow <pattern> [note] | disallow <pattern> | allowlist");
}
