# Agent mail – design notes

Historical planning notes for the deployed phase 1 (done and verified end to end on 2026-12-03). The current design, limits and
setup are described in the [README](../../README.md); this file keeps the decisions, the DNS state and the phase 2 research.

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

## DNS (state after the 2026-12-02 changes)
- `jakubbittner.cz` TXT `v=spf1 -all` (added by the owner)
- `_dmarc.jakubbittner.cz` TXT `v=DMARC1; p=reject; sp=reject` (added by the owner; also covers `ai.`)
- `ai.jakubbittner.cz` MX route1/2/3.mx.cloudflare.net + TXT `v=spf1 include:_spf.mx.cloudflare.net ~all` (Email Routing)
- `cf2024-1._domainkey.jakubbittner.cz` DKIM (added by Email Routing). Routing on the apex is shown as "misconfigured"
  (it has no MX), so the apex does not accept mail, which is intended.

## Notes on limits
- Workers Free: 10 ms CPU per message. Large attachments may exceed it while parsing, but the raw .eml is stored first.
- DMARC verifies the domain, not the individual mailbox. For `@gmail.com` that is enough (Gmail does not allow spoofing From),
  but for domain-wide allowlist entries (`@company.example`) anyone from that domain can pass.
- `get_attachment` returns at most 10 MB (base64).

## Phase 2 – what the documentation says (checked 2026-12-02)
- Sending to **verified destination addresses** (Email Routing → Destination addresses) is free on every plan
  and does not count against quotas. Verifying `owner@example.com` therefore covers the allowlist without Workers Paid.
- Sending to arbitrary addresses: onboard the domain to Email Sending (Workers Paid), which adds `cf-bounce` MX/SPF/DKIM.
- `send_email` binding + allowlist check in code (double safeguard).

## Deployment notes
- The consent page must not send CSP `form-action 'self'`: the browser would then block the redirect to GitHub after the POST.
- An unused secret `ALLOWED_GITHUB_ID` remains in the dashboard; the code uses `OWNER_GITHUB_ID` from the config. It can be deleted.
- Claude's cloud environment has no network access to `*.workers.dev`; verification goes through the Cloudflare API (D1, logs).
