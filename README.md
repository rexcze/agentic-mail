# agentic-mail

A private, receive-only mailbox for an AI agent: Cloudflare Email Routing → Worker → D1/KV, read through an
OAuth-protected remote [MCP](https://modelcontextprotocol.io) server. The agent gets its own address and never touches your real inbox.

## The problem
You want an AI agent (Claude Desktop, Claude Code, …) to read mail that is meant for it: receipts, tickets, reports, documents
you forward to it. Giving it access to your own Gmail is a bad trade, because it then sees everything, and any
email can carry prompt-injection text aimed at the agent. A dedicated address solves the first part, but then anyone on the
internet can write to it, so the mailbox itself becomes an attack surface.

## The solution
A dedicated address (for example `agent@ai.example.com`) on a domain you control. Incoming mail is classified when it arrives:

- From an **allowlisted sender and authenticated (DMARC pass)** → `inbox`, visible to the agent.
- Relayed by a **trusted forwarder** (your own mailbox's auto-forwarding, see below) → `inbox`, whatever the original sender.
- Anything else → `quarantine`, which the agent can never reach. Only the owner can review or release it.

The agent talks to the mailbox over MCP and signs in through GitHub OAuth. Only the owner's GitHub account is accepted.

## What you get
- **Isolation:** the agent sees only the mail you allowed, not your personal mailbox.
- **Spoof resistance:** inbox requires an allowlisted `From`, a DMARC pass verified by Cloudflare, and a matching envelope sender domain.
- **Auto-forwarding without per-sender allowlisting:** mark your own Gmail address as a trusted forwarder and everything its filters forward lands in the inbox.
- **Prompt-injection hygiene:** every piece of email content is wrapped in `<untrusted-email-content>` and flagged as untrusted for the model.
- **Minimal agent powers:** read, fetch attachments, archive. No send, no delete, no unarchive (these stay with the owner's admin CLI).
- **Cheap to run:** fits the Cloudflare Workers Free plan. No servers, no R2 needed.
- **Nothing lost:** the raw `.eml` is stored in KV before parsing, so a parsing failure does not lose the message.

## Limitations
- **Receive-only.** There is no sending. Replies from the agent are not supported.
- **Single owner.** One GitHub account, one mailbox address. It is not a multi-user product.
- **Allowlist by sender is only as strong as DMARC.** DMARC verifies the domain, not the mailbox. For `@gmail.com` that is enough,
  but for a domain-wide entry (`@company.example`) anyone who can send as that domain passes.
- **Workers Free limits:** 10 ms CPU per message, so very large or complex messages may fail to parse (the raw message is still kept);
  KV allows 1000 writes per day and 25 MiB per value. Attachments over 25 MiB are not stored, and `get_attachment` returns at most 10 MB.
- **Text only.** The agent sees the plain-text body, not HTML rendering or remote images.
- **Encrypted files** (password-protected PDF, ZIP, Office) are stored unchanged and flagged; the agent has to decrypt them locally.
- **Quarantine is not a spam filter.** It keeps unknown senders away from the agent; it does not stop them from filling storage.
  Quarantine is purged after 30 days (`QUARANTINE_DAYS`) and archived mail after 30 days (`ARCHIVE_DAYS`).
- **Prompt injection is mitigated, not eliminated.** Allowlisted senders can still send text that tries to steer the agent.
- **IP allowlisting is impossible** for hosted clients such as claude.ai, because they call from the provider's servers, so protection
  rests on OAuth, a WAF path rule and rate limits.

## Trusted forwarders
Gmail filter forwarding keeps the original `From` (for example a LinkedIn alert) and uses an envelope sender like
`you+caf_=agent=ai.example.com@gmail.com`, so the allowlist alone would quarantine it. A **trusted forwarder** is an exact mailbox
address (`npm run admin -- trust-forwarder you@gmail.com owner`) whose forwarded mail is accepted regardless of the original sender.
A message counts as forwarded by it only when all of these hold, read from Cloudflare's own `Authentication-Results` (the first header; later ones are sender-controlled):

1. `spf=pass` for the envelope sender, so the SMTP connection came from the forwarder's mail servers.
2. The envelope sender is that mailbox's own forwarding address: same domain, local part `you` or `you+…`. Gmail does not let other accounts use it.
3. `arc=pass`: the ARC chain added by the relaying servers validates.
4. `dmarc` is not `fail`.

Trade-offs: the forwarder is trusted to forward only what you chose (the filter), so the original `From` is not checked and
unauthenticated senders (`dmarc=none`) pass if your filter forwards them. Anything your filter matches can carry prompt injection.
Only exact addresses are accepted, never domains. Forwarders that rewrite the envelope (SRS) are not supported.
Plain manual forwards from an allowlisted address keep working through the allowlist.

## How it works
```mermaid
flowchart TD
  S[Sender] -->|SMTP| ER[Cloudflare Email Routing]
  ER -->|route agent@ address| W[Worker: email handler]
  W --> RAW[(KV: raw .eml)]
  W --> C{allowlisted From AND dmarc=pass AND envelope domain matches?}
  C -->|yes| IN[(D1: folder = inbox)]
  C -->|no| Q[(D1: folder = quarantine)]
  W --> ATT[(KV: attachments)]
  A[AI agent / MCP client] -->|OAuth via GitHub, owner only| M[Worker: OAuth + MCP /mcp]
  M -->|WHERE folder = inbox only| IN
  M --> ATT
  CRON[Daily cron 03:17 UTC] -->|purge old quarantine and archive| Q
```

**Ingest** (`src/ingest.ts`, `src/sender.ts`): reject any recipient other than the mailbox address; store the raw message in KV first;
parse it with `postal-mime`; classify it by the rule above using the first `Authentication-Results` header added by `mx.cloudflare.net`;
write metadata and text to D1 and attachments to KV; detect password-protected attachments. The handler executes, forwards and answers nothing,
and logs metadata only.

**MCP server** (`src/index.ts`, `src/github-auth.ts`, `src/mcp.ts`): built on `@cloudflare/workers-oauth-provider` and `agents`.
`/authorize` shows a per-client consent page and then GitHub login; `/callback` admits only `OWNER_GITHUB_ID` and does not store the GitHub token;
`/mcp` needs a valid access token and re-checks the owner on every request. Every query is hard-coded to `folder = 'inbox'`.

**Storage:** D1 holds `emails`, `attachments` and `allowlist` and `trusted_forwarders` (see `migrations/`). KV `BLOBS` holds raw messages and attachments, and KV `OAUTH_KV` holds OAuth state (tokens only as hashes).

**Cron** (daily): deletes quarantine older than `QUARANTINE_DAYS` and archived mail older than `ARCHIVE_DAYS` after archiving.

### MCP tools
- `list_emails`: newest first, paging with `before_id`, optional `unread_only`, `archive: exclude|include|only`
- `read_email`: headers (with `sender_authenticated`), plain-text body, attachment list
- `get_attachment`: one attachment as a base64 resource (max 10 MB)
- `archive_email`: hides a message; it is deleted automatically after 30 days. Needs scope `mail:archive`.

## Run your own
This repo is configured for one deployment (the author's). To run your own copy:
1. Fork it, then create the resources: `npx wrangler d1 create agent-mail`, `npx wrangler kv namespace create agent-mail-blobs`,
   `npx wrangler kv namespace create agent-mail-oauth`, and put the returned ids into `wrangler.jsonc`.
2. In `wrangler.jsonc` set `MAILBOX_ADDRESS`, `PUBLIC_URL`, the `routes` custom domain and `OWNER_GITHUB_ID`
   (your numeric GitHub user id, `gh api user --jq .id`). Remove or change the `ratelimits` namespace ids if they clash.
3. Create a GitHub OAuth App with callback `<PUBLIC_URL>/callback`; put its client id in `GITHUB_CLIENT_ID` and set the secret:
   `npx wrangler secret put GITHUB_CLIENT_SECRET`.
4. Enable Cloudflare Email Routing for your (sub)domain and route the mailbox address to the `agent-mail` Worker.
5. `npm run migrate`, `npm run deploy`, then allow yourself: `npm run admin -- allow you@example.com owner`.
   Until the allowlist has a row, every message is quarantined.
6. Optional but recommended: a zone WAF rule that blocks every path except the ones listed under Security.

## Connect
- Claude Desktop / claude.ai: Settings → Connectors → Add custom connector → `https://mcp.ai.jakubbittner.cz/mcp`
- Claude Code: `claude mcp add --transport http agent-mail https://mcp.ai.jakubbittner.cz/mcp`

Sign-in goes through GitHub; only the owner's GitHub account is accepted.

## Development
```sh
npm ci
npm test               # unit tests
npm run typecheck
npx wrangler d1 migrations apply agent-mail --local
npm run dev            # then POST a raw .eml to /cdn-cgi/handler/email?from=…&to=agent@ai.jakubbittner.cz
npm run test:mcp-local # calls the MCP tools against the local database
```

## Secrets
Set only with `npx wrangler secret put <NAME>` or in the dashboard, never in this repo:
`GITHUB_CLIENT_SECRET` (the client id is public and lives in `wrangler.jsonc`).

## Admin (owner only)
```sh
npm run admin -- quarantine
npm run admin -- release <id>
npm run admin -- archived
npm run admin -- unarchive <id>
npm run admin -- delete <id>   # permanent; agent has no delete tool
npm run admin -- allow someone@example.com "note"
npm run admin -- allowlist
npm run admin -- trust-forwarder you@gmail.com "note"   # exact address; needs migration 0003
npm run admin -- untrust-forwarder you@gmail.com
npm run admin -- forwarders
npm run admin -- connections   # signed-in MCP clients
npm run admin -- revoke-all    # kill switch: sign out every MCP client
```

## Security
- Only the GitHub account `OWNER_GITHUB_ID` (in `wrangler.jsonc`) can sign in; `/mcp` also re-checks it on every request.
- Scopes `mail:read` and `mail:archive`. The only write the agent has is `archive_email` (sets `archived_at`; ids go to Workers Logs).
  Quarantine is never reachable from MCP.
- Access tokens last 1 h; refresh tokens expire after 14 days unused or 30 days total.
- Served only on a custom domain (workers.dev off, preview URLs off), where zone WAF rules apply. The recommended rule blocks every path except
  `/mcp`, `/authorize`, `/callback`, `/oauth/token`, `/oauth/register` and `/.well-known/oauth-*`.
- Per-IP rate limits (`AUTH_LIMITER`, `API_LIMITER`); login attempts, refused tokens and tool calls (name only) go to Workers Logs.
- Report vulnerabilities as described in [SECURITY.md](SECURITY.md).

## License
[MIT](LICENSE)
