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

## Connect
- Claude Desktop / claude.ai: Settings → Connectors → Add custom connector → `https://agent-mail.rexcze.workers.dev/mcp`
- Claude Code: `claude mcp add --transport http agent-mail https://agent-mail.rexcze.workers.dev/mcp`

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
npm run admin -- allow someone@example.com "note"
npm run admin -- allowlist
```
