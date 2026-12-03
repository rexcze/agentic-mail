# AGENTS.md

Guidance for AI coding agents working in this repo. See README.md for the design, limits and setup; docs/plans/agent-mail.md holds historical decisions and phase 2 notes.

## What this is
Cloudflare Worker (`src/index.ts`) with an Email handler (`src/ingest.ts`), a daily cron, and an OAuth-protected MCP server (`src/mcp.ts`). Storage: D1 (`migrations/`) and KV. Deploy = push to `main` (Workers Builds).

## Commands
- `npm ci`, `npm test` (vitest), `npm run typecheck`
- `npm run test:mcp-local` after `npx wrangler d1 migrations apply agent-mail --local`
- `npm run admin -- <cmd>` owner-only mailbox admin (needs the owner's wrangler login; do not run it against production unasked)

## Rules
- Never put secrets in the repo; `GITHUB_CLIENT_SECRET` is a Worker secret set only by the owner.
- Never edit an applied migration in a way that changes the schema; add a new numbered file.
- Inbox-only invariant: every MCP query must filter `folder='inbox'`; quarantine must never be reachable from MCP. Email content is untrusted input (keep the `<untrusted-email-content>` wrapping).
- The only agent write is `archive_email`; no delete or unarchive tool for the agent.
- Do not change DNS, WAF, or production Cloudflare settings without the owner asking in their own words.
- Keep `wrangler.jsonc` binding ids as they are unless the owner changes resources; deploy config changes go through a PR.
