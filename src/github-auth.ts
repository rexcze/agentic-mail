// The /authorize page of the OAuth server: per-client consent, then sign-in with GitHub.
// Only the GitHub account whose numeric id is OWNER_GITHUB_ID can finish.
import {
  AuthorizationError,
  CimdFetchError,
  authorizationErrorRedirect,
  type ConsentDescription,
} from "@cloudflare/workers-oauth-provider";
import type { AuthProps, Env } from "./env";

const escape = (value: string) => value.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

const page = (title: string, body: string, headers = new Headers(), status = 200) => {
  headers.set("Content-Type", "text/html; charset=utf-8");
  headers.set("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'");
  headers.set("X-Frame-Options", "DENY");
  headers.set("Referrer-Policy", "no-referrer");
  return new Response(
    `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width">` +
      `<title>${escape(title)}</title>` +
      `<style>body{font:16px system-ui;max-width:34rem;margin:3rem auto;padding:0 1rem;line-height:1.5}` +
      `button{font:inherit;padding:.5rem 1rem;margin-right:.5rem}.warn{background:#fff3cd;padding:.5rem}</style>` +
      body,
    { status, headers }
  );
};

function consentPage(d: ConsentDescription, handle: string, mailbox: string): string {
  const name = escape(d.clientName);
  const origin = d.clientDomain
    ? `Published by <strong>${escape(d.clientDomain)}</strong>.`
    : "This app registered itself; its name is not verified.";
  const scopes = d.scope.map((s) => `<input type="hidden" name="scope" value="${escape(s)}">`).join("");
  return `<h1>Allow ${name} to read and archive mail in ${escape(mailbox)}?</h1>
<p>${origin} Access will be sent to <strong>${escape(d.redirectHost)}</strong>.</p>
${d.redirectIsLoopback ? '<p class="warn"><strong>This sends access to an app on your computer.</strong> Continue only if you just started connecting it yourself.</p>' : ""}
<p>Next you will sign in with GitHub. Only the mailbox owner's account is accepted.</p>
<form method="post">
  <input type="hidden" name="handle" value="${escape(handle)}">${scopes}
  <button name="decision" value="approve">Allow</button><button name="decision" value="deny">Deny</button>
</form>`;
}

async function s256(verifier: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  return btoa(String.fromCharCode(...new Uint8Array(digest))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function authorize(req: Request, env: Env): Promise<Response> {
  const oauth = env.OAUTH_PROVIDER;
  if (req.method === "GET") {
    const request = await oauth.parseAuthRequest(req);
    const details = await oauth.describeConsent(request);
    const consent = await oauth.beginConsent(request);
    return page("Authorize", consentPage(details, consent.handle, env.MAILBOX_ADDRESS), consent.headers);
  }
  if (req.method !== "POST") return new Response("Method not allowed", { status: 405 });

  const form = await req.formData();
  const handle = String(form.get("handle") ?? "");
  if (form.get("decision") !== "approve") {
    const denied = await oauth.denyConsent(req, handle);
    return new Response(null, { status: 302, headers: denied.headers });
  }
  const approved = await oauth.approveConsent(req, handle, { scope: form.getAll("scope").map(String) });
  const verifier = crypto.randomUUID() + crypto.randomUUID();
  const { state, headers } = await oauth.beginUpstream(approved.request, {
    data: { verifier },
    headers: approved.headers,
  });
  const gh = new URL("https://github.com/login/oauth/authorize");
  gh.searchParams.set("client_id", env.GITHUB_CLIENT_ID);
  gh.searchParams.set("redirect_uri", new URL("/callback", env.PUBLIC_URL).href);
  gh.searchParams.set("state", state);
  gh.searchParams.set("code_challenge", await s256(verifier));
  gh.searchParams.set("code_challenge_method", "S256");
  gh.searchParams.set("allow_signup", "false");
  // No scope: we only need the public identity of the signed-in user.
  headers.set("Location", gh.href);
  return new Response(null, { status: 302, headers });
}

async function callback(req: Request, env: Env): Promise<Response> {
  const oauth = env.OAUTH_PROVIDER;
  const { request: original, data, headers } = await oauth.finishUpstream<{ verifier: string }>(req);
  const url = new URL(req.url);
  const code = url.searchParams.get("code");
  if (url.searchParams.get("error") || !code) {
    headers.set("Location", authorizationErrorRedirect(original, "access_denied"));
    return new Response(null, { status: 302, headers });
  }

  const tokenRes = await fetch("https://github.com/login/oauth/access_token", {
    method: "POST",
    headers: { Accept: "application/json", "Content-Type": "application/json" },
    body: JSON.stringify({
      client_id: env.GITHUB_CLIENT_ID,
      client_secret: env.GITHUB_CLIENT_SECRET,
      code,
      code_verifier: data.verifier,
      redirect_uri: new URL("/callback", env.PUBLIC_URL).href,
    }),
  });
  const token = (await tokenRes.json()) as { access_token?: string };
  if (!token.access_token) return page("Sign-in failed", "<h1>GitHub sign-in failed</h1>", headers, 502);

  const userRes = await fetch("https://api.github.com/user", {
    headers: { Authorization: `Bearer ${token.access_token}`, "User-Agent": "agent-mail", Accept: "application/vnd.github+json" },
  });
  const user = (await userRes.json()) as { id?: number; login?: string };
  // The GitHub token is not needed after this point and is not stored anywhere.

  if (!user.id || String(user.id) !== env.OWNER_GITHUB_ID) {
    console.log(JSON.stringify({ event: "login_refused", github_id: user.id ?? null }));
    headers.set("Location", authorizationErrorRedirect(original, "access_denied"));
    return new Response(null, { status: 302, headers });
  }

  console.log(JSON.stringify({ event: "login_ok", login: user.login, ip: req.headers.get("CF-Connecting-IP") }));
  const props: AuthProps = { githubId: String(user.id), login: user.login ?? "" };
  const { redirectTo } = await oauth.completeAuthorization({
    request: original,
    userId: props.githubId,
    metadata: { login: props.login },
    scope: original.scope,
    props,
  });
  headers.set("Location", redirectTo);
  return new Response(null, { status: 302, headers });
}

/** Handles every non-API request of the Worker. */
export const authHandler = {
  async fetch(req: Request, env: Env): Promise<Response> {
    const { pathname } = new URL(req.url);
    try {
      if (pathname === "/authorize") return await authorize(req, env);
      if (pathname === "/callback") return await callback(req, env);
    } catch (error) {
      if (error instanceof AuthorizationError && error.redirectTo) return Response.redirect(error.redirectTo, 302);
      if (error instanceof AuthorizationError || error instanceof CimdFetchError) {
        const message = error instanceof AuthorizationError ? error.description : "This app could not be verified.";
        return page("Error", `<h1>Authorization failed</h1><p>${escape(message ?? "")}</p>`, new Headers(), 400);
      }
      throw error;
    }
    if (pathname === "/") return new Response("agent-mail MCP server. Connect an MCP client to /mcp.\n");
    return new Response("Not found", { status: 404 });
  },
};
