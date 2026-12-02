// Decides whether an incoming message may reach the agent's inbox.
// Pure functions only, so they are easy to unit test.

export type AuthVerdict = { spf: string; dkim: string; dmarc: string; trusted: boolean };

const AUTHSERV_ID = "mx.cloudflare.net";

/**
 * Reads the FIRST Authentication-Results header, which Cloudflare Email Routing prepends.
 * Any later Authentication-Results header could have been written by the sender and is ignored.
 * `headers` must be in message order (postal-mime keeps that order).
 */
export function readAuthResults(headers: { key: string; value: string }[]): AuthVerdict {
  const first = headers.find((h) => h.key.toLowerCase() === "authentication-results");
  const none: AuthVerdict = { spf: "none", dkim: "none", dmarc: "none", trusted: false };
  if (!first) return none;
  const value = first.value.replace(/\s+/g, " ").trim();
  const authserv = value.split(";")[0]?.trim().toLowerCase();
  if (authserv !== AUTHSERV_ID) return none;
  const pick = (method: string) => {
    const m = value.match(new RegExp(`(?:^|;)\\s*${method}\\s*=\\s*([a-z]+)`, "i"));
    return m ? m[1].toLowerCase() : "none";
  };
  return { spf: pick("spf"), dkim: pick("dkim"), dmarc: pick("dmarc"), trusted: true };
}

export function normalizeAddress(address: string | undefined | null): string {
  return (address ?? "").trim().toLowerCase();
}

/** Exact address match, or a domain entry written as "@example.com". */
export function isAllowlisted(address: string, allowlist: string[]): boolean {
  const addr = normalizeAddress(address);
  if (!addr.includes("@")) return false;
  const domain = addr.slice(addr.lastIndexOf("@"));
  return allowlist.some((raw) => {
    const p = normalizeAddress(raw);
    return p.startsWith("@") ? domain === p : addr === p;
  });
}

export type Classification = { folder: "inbox" | "quarantine"; reason: string | null };

/**
 * Inbox only when ALL hold:
 *  - the visible From address is on the allowlist,
 *  - the envelope sender (MAIL FROM) is in the same domain as the From address,
 *  - Cloudflare's own Authentication-Results says dmarc=pass (From domain is authenticated).
 * Everything else goes to quarantine, which the MCP server never exposes.
 */
export function classify(opts: {
  fromAddress: string | undefined;
  envelopeFrom: string;
  auth: AuthVerdict;
  allowlist: string[];
}): Classification {
  const from = normalizeAddress(opts.fromAddress);
  if (!from) return { folder: "quarantine", reason: "missing From header" };
  if (!isAllowlisted(from, opts.allowlist)) return { folder: "quarantine", reason: "sender not on allowlist" };
  if (!opts.auth.trusted) return { folder: "quarantine", reason: "no Cloudflare authentication result" };
  if (opts.auth.dmarc !== "pass") return { folder: "quarantine", reason: `dmarc=${opts.auth.dmarc}` };
  const env = normalizeAddress(opts.envelopeFrom);
  const fromDomain = from.slice(from.lastIndexOf("@") + 1);
  const envDomain = env.slice(env.lastIndexOf("@") + 1);
  // Relaxed alignment: envelope domain equals or is a subdomain of the From domain.
  if (!(envDomain === fromDomain || envDomain.endsWith(`.${fromDomain}`))) {
    return { folder: "quarantine", reason: "envelope sender does not match From domain" };
  }
  return { folder: "inbox", reason: null };
}
