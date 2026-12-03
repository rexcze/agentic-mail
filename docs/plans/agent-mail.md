# Agent mail – plan

Status as of 2026-12-03: **phase 1 is done and verified end to end.** Phase 2 is waiting for a go-ahead.

## Goal
An AI agent has its own address, `agent@ai.jakubbittner.cz`, with no access to the owner's Gmail.
Phase 1 = receiving and reading mail through MCP. Phase 2 = sending (allowlisted recipients only) + an optional Gmail filter.

## Decisions (owner's answers, 2026-12-02)
| Question | Decision |
|---|---|
| MCP client | Claude Desktop (primary) and Claude Code → **OAuth** (required by Desktop custom connectors) |
| Unknown senders | **Quarantine**, invisible to MCP; auto-deleted after 30 days |
| Allowlist | only `owner@example.com` for now |
| Encrypted attachments | stored unchanged; the agent decrypts locally, the server never sees the password |
| Workers plan | **Free** |
| R2 | not enabled → attachments and the original .eml live in **Workers KV** |
| MCP URL | `https://mcp.ai.jakubbittner.cz/mcp` |
| Secrets | entered by the owner only (dashboard or `wrangler secret put`); the agent never sees them |
| Apex domain | SPF `-all` + DMARC `p=reject` (nobody may send as the apex domain) |
| Retention | inbox unlimited, quarantine 30 days |

## Architecture
```
Sender ──SMTP──▶ Cloudflare Email Routing (MX ai.jakubbittner.cz)
                     │ rule: agent@ai.jakubbittner.cz → Worker agent-mail
                     ▼
   Worker agent-mail  email()   src/ingest.ts
     1. recipient other than agent@ → reject
     2. raw .eml → KV (BLOBS) first, so nothing is lost
     3. postal-mime parse
     4. src/sender.ts: inbox only if From is on the allowlist
        AND the first Authentication-Results from mx.cloudflare.net has dmarc=pass
        AND the envelope sender's domain matches the From domain; otherwise quarantine
     5. metadata + text → D1, attachments → KV, password detection (PDF /Encrypt, ZIP flag, OLE)
     6. executes nothing, forwards nothing, replies to nothing; logs metadata only
   Worker agent-mail  fetch()   src/index.ts
     OAuthProvider (@cloudflare/workers-oauth-provider 1.4)
       /authorize  consent page (per client, cannot be framed or spoofed) → GitHub login
       /callback   admits only the GitHub id in `OWNER_GITHUB_ID` (config); the GitHub token is not stored
       /oauth/token, /oauth/register (DCR), CIMD, discovery
       /mcp        only with a valid access token (scope mail:read)
     MCP (agents createMcpHandler, @modelcontextprotocol/server 2.4)  src/mcp.ts
       list_emails (archive hidden, `archive: include|only`), read_email, get_attachment, archive_email (scope mail:archive)
       every query hard-codes WHERE folder='inbox'; content wrapped in <untrusted-email-content>
   Worker agent-mail  scheduled()  daily 03:17 UTC: deletes quarantine older than 30 days and archive older than 30 days since archiving
```

### Storage
- **D1** `agent-mail` (`46582b00-…`): `emails`, `attachments`, `allowlist` (migrations/0001_init.sql).
- **KV** `agent-mail-blobs`: `raw/<id>.eml`, `att/<id>-<n>`. Free plan: 1 GB, 1000 writes/day, max 25 MiB per value.
- **KV** `agent-mail-oauth`: OAuth state (tokens stored only as hashes, props encrypted).

### Administration (owner only, through their own wrangler login)
`npm run admin -- quarantine | release <id> | archived | unarchive <id> | delete <id> (permanent, incl. KV) | allow <address|@domain> | disallow … | allowlist`

## DNS (state after the 2026-12-02 changes)
- `jakubbittner.cz` TXT `v=spf1 -all` (added by the owner)
- `_dmarc.jakubbittner.cz` TXT `v=DMARC1; p=reject; sp=reject` (added by the owner; also covers `ai.`)
- `ai.jakubbittner.cz` MX route1/2/3.mx.cloudflare.net + TXT `v=spf1 include:_spf.mx.cloudflare.net ~all` (Email Routing)
- `cf2024-1._domainkey.jakubbittner.cz` DKIM (added by Email Routing). Routing on the apex is shown as "misconfigured"
  (it has no MX), so the apex does not accept mail, which is intended.

## Known limitations
- Workers Free: 10 ms CPU per message. Large attachments may exceed it while parsing, but the raw .eml is stored first.
- DMARC verifies the domain, not the individual mailbox. For `@gmail.com` that is enough (Gmail does not allow spoofing From),
  but for domain-wide allowlist entries (`@company.example`) anyone from that domain can pass.
- `get_attachment` returns at most 10 MB (base64).

## Phase 2 – what the documentation says (checked 2026-12-02)
- Sending to **verified destination addresses** (Email Routing → Destination addresses) is free on every plan
  and does not count against quotas. Verifying `owner@example.com` therefore covers the allowlist without Workers Paid.
- Sending to arbitrary addresses: onboard the domain to Email Sending (Workers Paid), which adds `cf-bounce` MX/SPF/DKIM.
- `send_email` binding + allowlist check in code (double safeguard).

## Progress
- [x] Answers to the open questions
- [x] Repo `rexcze/agentic-mail`
- [x] Worker + D1 + KV, unit tests (17), local simulation of emails (inbox / spoof / unknown / other recipient)
- [x] MCP server + OAuth, local tool test (quarantine unreachable)
- [x] DNS + Email Routing for the subdomain
- [x] D1 migration in production, KV, workers.dev subdomain
- [x] Deployment through Workers Builds (push to `main` = deploy)
- [x] GitHub OAuth App + secret `GITHUB_CLIENT_SECRET` (the client id is public, in `wrangler.jsonc`)
- [x] Rule `agent@ai.jakubbittner.cz` → Worker
- [x] Claude Desktop connected (OAuth through the claude.ai CIMD client)
- [x] E2E 2026-12-02: mail from owner@example.com → inbox (dmarc=pass, 4 attachments); the agent listed it, opened it and downloaded an attachment
- [x] E2E 2026-12-03: mail from an unknown address → quarantine ("sender not on allowlist"), invisible to the agent

## Deployment notes
- The consent page must not send CSP `form-action 'self'`: the browser would then block the redirect to GitHub after the POST.
- An unused secret `ALLOWED_GITHUB_ID` remains in the dashboard; the code uses `OWNER_GITHUB_ID` from the config. It can be deleted.
- Claude's cloud environment has no network access to `*.workers.dev`; verification goes through the Cloudflare API (D1, logs).
