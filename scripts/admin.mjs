#!/usr/bin/env node
// Owner-only mailbox administration. Runs against the deployed D1 database through wrangler,
// with your own Cloudflare login. The agent has no access to these commands.
//
//   npm run admin -- quarantine            list quarantined mail (sender, subject, reason only)
//   npm run admin -- release <id>          move one quarantined message to the inbox
//   npm run admin -- archived              list archived mail (auto-deleted 30 days after archiving)
//   npm run admin -- unarchive <id>        put an archived message back in the inbox view
//   npm run admin -- delete <id>           permanently delete one message (D1 rows and KV blobs)
//   npm run admin -- allow <address|@domain> [note]
//   npm run admin -- disallow <address|@domain>
//   npm run admin -- allowlist             show the allowlist
//   npm run admin -- trust-forwarder <address> [note]   mail auto-forwarded by this mailbox's own forwarding (Gmail filter) skips the allowlist
//   npm run admin -- untrust-forwarder <address>
//   npm run admin -- forwarders            show trusted forwarders
//   npm run admin -- connections           list signed-in MCP connections (OAuth grants)
//   npm run admin -- revoke-all            sign out every MCP client at once (kill switch)
//   Add --local to any command to use the local wrangler dev database instead.
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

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
// OAuth grants and tokens live in the OAUTH_KV namespace under grant:<userId>:… and token:<userId>:…
function kv(args) {
  return execFileSync("npx", ["wrangler", "kv", ...args, "--binding", "OAUTH_KV", local ? "--local" : "--remote"], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "inherit"],
  });
}
const kvKeys = (prefix) => JSON.parse(kv(["key", "list", "--prefix", prefix])).map((k) => k.name);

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
  case "archived":
    console.table(
      sql(
        "SELECT id, archived_at, from_address, substr(subject,1,60) AS subject FROM emails WHERE archived_at IS NOT NULL ORDER BY archived_at DESC LIMIT 100"
      )
    );
    break;
  case "unarchive":
    if (!ID.test(arg ?? "")) fail("usage: unarchive <id>");
    sql(`UPDATE emails SET archived_at=NULL WHERE id=${q(arg)} AND folder='inbox'`);
    console.log("unarchived", arg);
    break;
  case "delete": {
    if (!ID.test(arg ?? "")) fail("usage: delete <id>");
    const keys = [
      ...sql(`SELECT raw_key AS k FROM emails WHERE id=${q(arg)}`),
      ...sql(`SELECT kv_key AS k FROM attachments WHERE email_id=${q(arg)}`),
    ]
      .map((r) => r.k)
      .filter(Boolean);
    for (const k of keys) {
      execFileSync("npx", ["wrangler", "kv", "key", "delete", k, "--binding", "BLOBS", local ? "--local" : "--remote"], {
        stdio: ["ignore", "ignore", "inherit"],
      });
    }
    sql(`DELETE FROM attachments WHERE email_id=${q(arg)}; DELETE FROM emails WHERE id=${q(arg)}`);
    console.log(`deleted ${arg} (D1 rows and ${keys.length} KV blobs)`);
    break;
  }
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
  case "trust-forwarder": {
    const p = (arg ?? "").toLowerCase();
    if (!PATTERN.test(p) || p.startsWith("@")) fail("usage: trust-forwarder <user@example.com> [note] (exact address, no domains)");
    sql(`INSERT OR REPLACE INTO trusted_forwarders (pattern, note) VALUES (${q(p)}, ${q(rest.join(" "))})`);
    console.log("trusted forwarder", p);
    break;
  }
  case "untrust-forwarder": {
    const p = (arg ?? "").toLowerCase();
    if (!PATTERN.test(p)) fail("usage: untrust-forwarder <user@example.com>");
    sql(`DELETE FROM trusted_forwarders WHERE pattern=${q(p)}`);
    console.log("removed", p);
    break;
  }
  case "forwarders":
    console.table(sql("SELECT pattern, note, added_at FROM trusted_forwarders ORDER BY pattern"));
    break;
  case "connections": {
    const grants = kvKeys("grant:");
    console.log(grants.length ? grants.join("\n") : "no active connections");
    break;
  }
  case "revoke-all": {
    const keys = [...kvKeys("grant:"), ...kvKeys("token:")];
    if (!keys.length) {
      console.log("nothing to revoke");
      break;
    }
    const dir = mkdtempSync(join(tmpdir(), "agent-mail-"));
    const file = join(dir, "keys.json");
    writeFileSync(file, JSON.stringify(keys));
    try {
      kv(["bulk", "delete", file, "--force"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
    console.log(`revoked ${keys.length} keys; every MCP client must sign in again`);
    break;
  }
  default:
    fail(
      "commands: quarantine | release <id> | archived | unarchive <id> | delete <id> | allow <pattern> [note] | disallow <pattern> | allowlist | trust-forwarder <address> [note] | untrust-forwarder <address> | forwarders | connections | revoke-all"
    );
}
