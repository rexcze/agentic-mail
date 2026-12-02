import type { OAuthHelpers } from "@cloudflare/workers-oauth-provider";

export interface Env {
  DB: D1Database;
  BLOBS: KVNamespace; // raw .eml and attachments
  OAUTH_KV: KVNamespace; // used by @cloudflare/workers-oauth-provider
  OAUTH_PROVIDER: OAuthHelpers; // injected by OAuthProvider

  MAILBOX_ADDRESS: string; // agent@ai.jakubbittner.cz
  PUBLIC_URL: string; // https://agent-mail.<subdomain>.workers.dev
  OWNER_GITHUB_ID: string; // numeric GitHub user id allowed to sign in
  QUARANTINE_DAYS: string;

  GITHUB_CLIENT_ID: string; // public OAuth App id

  // Secrets (wrangler secret put / dashboard), never in the repo
  GITHUB_CLIENT_SECRET: string;
}

/** What a signed-in MCP session carries (stored encrypted by the OAuth provider). */
export type AuthProps = { githubId: string; login: string };
