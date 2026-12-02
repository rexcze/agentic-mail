import OAuthProvider from "@cloudflare/workers-oauth-provider";
import { createMcpHandler } from "agents/mcp/server";
import type { Env } from "./env";
import { authHandler } from "./github-auth";
import { handleEmail, purgeQuarantine } from "./ingest";
import { createServer } from "./mcp";

// /mcp is reachable only with a valid OAuth access token; OAuthProvider rejects everything else
// with a 401 before this handler runs.
const mcpApi = {
  fetch(request: Request, env: Env, ctx: ExecutionContext) {
    return createMcpHandler(() => createServer(env), { route: "/mcp" })(request, env, ctx);
  },
};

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
  scopesSupported: ["mail:read"],
  requiredScopes: ["mail:read"],
  accessTokenTTL: 3600,
  resourceMetadata: {
    resource: new URL("/mcp", env.PUBLIC_URL).href,
    authorization_servers: [new URL(env.PUBLIC_URL).origin],
  },
}));

export default {
  fetch: (request, env, ctx) => getProvider(env).fetch(request, env, ctx),
  email: (message, env) => handleEmail(message, env),
  scheduled: async (_controller, env) => {
    await purgeQuarantine(env);
  },
} satisfies ExportedHandler<Env>;
