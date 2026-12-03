# agentic-mail

A private mailbox (`agent@ai.jakubbittner.cz`) for an AI agent, built on Cloudflare Email Routing,
an Email Worker, D1 and KV, with an OAuth-protected remote MCP server. The agent never gets access
to the owner's Gmail. See [docs/plans/agent-mail.md](docs/plans/agent-mail.md) for the design.

## MCP tools
- `list_emails` – newest first, paging with `before_id`, optional `unread_only`
- `read_email` – headers, plain-text body, attachment list
- `get_attachment` – one attachment as a base64 resource (max 10 MB)

Only mail from allowlisted senders that passes Cloudflare's DMARC check is visible. Everything
else is quarantined and never reachable through MCP.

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
npm run admin -- connections   # signed-in MCP clients
npm run admin -- revoke-all    # kill switch: sign out every MCP client
```

## Security
- Only the GitHub account `OWNER_GITHUB_ID` (in `wrangler.jsonc`) can sign in; `/mcp` also re-checks it on every request.
- Scopes `mail:read` and `mail:archive`. The only write the agent has is `archive_email` (sets `archived_at`; ids go to
  Workers Logs). It cannot delete or unarchive. Archived mail is hidden from `list_emails` by default and the daily
  cron deletes it 30 days after archiving (`ARCHIVE_DAYS`). Quarantine is never reachable from MCP.
- Access tokens 1 h; refresh tokens expire after 14 days unused or 30 days total.
- Served only on `mcp.ai.jakubbittner.cz` (workers.dev off). A zone WAF custom rule blocks every path except
  `/mcp`, `/authorize`, `/callback`, `/oauth/token`, `/oauth/register` and `/.well-known/oauth-*`.
- Per-IP rate limits (`AUTH_LIMITER`, `API_LIMITER`); login attempts, refused tokens and tool calls (name only) go to Workers Logs.

## License
[MIT](LICENSE)
