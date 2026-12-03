import OAuthProvider from "@cloudflare/workers-oauth-provider";
import { createMcpHandler } from "agents/mcp/server";
import type { AuthProps, Env } from "./env";
import { authHandler } from "./github-auth";
import { handleEmail, purgeExpired } from "./ingest";
import { createServer } from "./mcp";

// /mcp is reachable only with a valid OAuth access token; OAuthProvider rejects everything else
// with a 401 before this handler runs.
const mcpApi = {
  async fetch(request: Request, env: Env, ctx: ExecutionContext) {
    // Defense in depth: the token must belong to the owner configured now, so changing
    // OWNER_GITHUB_ID cuts off every token issued to anyone else.
    const props = (ctx as ExecutionContext & { props?: AuthProps }).props;
    if (!props || props.githubId !== env.OWNER_GITHUB_ID) {
      console.log(JSON.stringify({ event: "mcp_refused", github_id: props?.githubId ?? null }));
      return new Response("Forbidden", { status: 403 });
    }
    await auditToolCall(request, props);
    const scopes = (ctx as ExecutionContext & { auth?: { scope?: string[] } }).auth?.scope ?? [];
    return createMcpHandler(() => createServer(env, scopes), { route: "/mcp" })(request, env, ctx);
  },
};

/** Logs every tool call (name only, never arguments or results) to Workers Logs. */
async function auditToolCall(request: Request, props: AuthProps) {
  if (request.method !== "POST") return;
  try {
    const body = (await request.clone().json()) as unknown;
    const calls = (Array.isArray(body) ? body : [body]) as { method?: string; params?: { name?: string } }[];
    for (const call of calls) {
      if (call?.method !== "tools/call") continue;
      console.log(
        JSON.stringify({
          event: "mcp_tool_call",
          tool: String(call.params?.name ?? "").slice(0, 64),
          login: props.login,
          ip: request.headers.get("CF-Connecting-IP"),
          ua: (request.headers.get("User-Agent") ?? "").slice(0, 120),
        })
      );
    }
  } catch {
    // Not JSON: the MCP handler answers it with an error.
  }
}

// Endpoints anyone can call without a token. Each request here can write to KV (client
// registration, consent state), and the Free plan allows 1,000 KV writes a day shared with
// mail ingest, so they get a tight per-IP limit.
const OPEN_ENDPOINTS = new Set(["/authorize", "/callback", "/oauth/register", "/oauth/token"]);

async function rateLimited(request: Request, env: Env): Promise<boolean> {
  const { pathname } = new URL(request.url);
  const ip = request.headers.get("CF-Connecting-IP") ?? "unknown";
  const limiter = OPEN_ENDPOINTS.has(pathname) ? env.AUTH_LIMITER : env.API_LIMITER;
  if (!limiter) return false; // binding missing (e.g. some local setups): fail open
  const { success } = await limiter.limit({ key: ip });
  if (!success) console.log(JSON.stringify({ event: "rate_limited", path: pathname, ip }));
  return !success;
}

let provider: OAuthProvider<Env> | undefined;
const getProvider = (env: Env) =>
  (provider ??= new OAuthProvider<Env>({
  apiRoute: "/mcp",
  apiHandler: mcpApi,
  defaultHandler: authHandler,
  authorizeEndpoint: "/authorize",
  tokenEndpoint: "/oauth/token",
  clientRegistrationEndpoint: "/oauth/register",
  clientIdMetadataDocumentEnabled: true,
  // mail:archive is the only write: it sets archived_at on a message. There is no delete scope
  // because the agent cannot delete anything.
  scopesSupported: ["mail:read", "mail:archive"],
  requiredScopes: ["mail:read", "mail:archive"],
  accessTokenTTL: 3600,
  // A connection that goes unused for 14 days expires; an active one lasts at most 30 days
  // before the owner signs in with GitHub again.
  refreshTokenTTL: 30 * 24 * 3600,
  refreshTokenIdleTTL: 14 * 24 * 3600,
  // Self-registered clients that never finish sign-in are dropped after a week.
  clientRegistrationTTL: 7 * 24 * 3600,
  resourceMetadata: {
    resource: new URL("/mcp", env.PUBLIC_URL).href,
    authorization_servers: [new URL(env.PUBLIC_URL).origin],
  },
}));

export default {
  fetch: async (request, env, ctx) => {
    if (await rateLimited(request, env)) {
      return new Response("Too many requests", { status: 429, headers: { "Retry-After": "60" } });
    }
    return getProvider(env).fetch(request, env, ctx);
  },
  email: (message, env) => handleEmail(message, env),
  scheduled: async (_controller, env) => {
    await purgeExpired(env);
  },
} satisfies ExportedHandler<Env>;
