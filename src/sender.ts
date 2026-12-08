// Decides whether an incoming message may reach the agent's inbox.
// Pure functions only, so they are easy to unit test.

export type AuthVerdict = {
  /** SPF result for the envelope sender (smtp.mailfrom). The HELO result is used only when there is none. */
  spf: string;
  dkim: string;
  dmarc: string;
  /** Result of Cloudflare's ARC chain validation. */
  arc: string;
  trusted: boolean;
};

const AUTHSERV_ID = "mx.cloudflare.net";

/**
 * Reads the FIRST Authentication-Results header, which Cloudflare Email Routing prepends.
 * Any later Authentication-Results header could have been written by the sender and is ignored.
 * `headers` must be in message order (postal-mime keeps that order).
 */
export function readAuthResults(headers: { key: string; value: string }[]): AuthVerdict {
  const first = headers.find((h) => h.key.toLowerCase() === "authentication-results");
  const none: AuthVerdict = { spf: "none", dkim: "none", dmarc: "none", arc: "none", trusted: false };
  if (!first) return none;
  const value = first.value.replace(/\s+/g, " ").trim();
  const authserv = value.split(";")[0]?.trim().toLowerCase();
  if (authserv !== AUTHSERV_ID) return none;
  const results = value.split(";").slice(1).map((r) => r.trim());
  const pick = (method: string, prefer?: string) => {
    const mine = results.filter((r) => new RegExp(`^${method}\\s*=`, "i").test(r));
    // Several results can exist (e.g. spf for HELO and for MAIL FROM): prefer the one naming `prefer`.
    const chosen = (prefer ? mine.find((r) => r.includes(prefer)) : undefined) ?? mine[0];
    const m = chosen?.match(/=\s*([a-z]+)/i);
    return m ? m[1].toLowerCase() : "none";
  };
  return {
    spf: pick("spf", "smtp.mailfrom"),
    dkim: pick("dkim"),
    dmarc: pick("dmarc"),
    arc: pick("arc"),
    trusted: true,
  };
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

/**
 * True when the envelope sender is the VERP-style address Gmail's own forwarding uses for `forwarder`:
 * same domain, and local part equal to the forwarder's or `<local>+tag` (e.g. `rexcze+caf_=agent=...@gmail.com`).
 * Gmail will not let another account use these envelope addresses on its infrastructure.
 */
export function envelopeMatchesForwarder(envelopeFrom: string, forwarder: string): boolean {
  const env = normalizeAddress(envelopeFrom);
  const fwd = normalizeAddress(forwarder);
  const [envLocal, envDomain] = [env.slice(0, env.lastIndexOf("@")), env.slice(env.lastIndexOf("@") + 1)];
  const [fwdLocal, fwdDomain] = [fwd.slice(0, fwd.lastIndexOf("@")), fwd.slice(fwd.lastIndexOf("@") + 1)];
  if (!env.includes("@") || !fwd.includes("@") || !fwdLocal || envDomain !== fwdDomain) return false;
  return envLocal === fwdLocal || envLocal.startsWith(`${fwdLocal}+`);
}

/**
 * Is this message relayed by a trusted forwarder? All must hold (all taken from Cloudflare's own
 * Authentication-Results, never from sender-supplied headers):
 *  - spf=pass for the envelope sender: the connection came from the forwarder's mail servers,
 *  - the envelope sender is that forwarder's own forwarding address (see envelopeMatchesForwarder),
 *  - arc=pass: the ARC chain added by the relaying servers validates,
 *  - dmarc is not "fail": a message that visibly fails the original domain's policy is not relayed.
 */
export function isTrustedForward(opts: { envelopeFrom: string; auth: AuthVerdict; forwarders: string[] }): boolean {
  const { auth } = opts;
  if (!auth.trusted || auth.spf !== "pass" || auth.arc !== "pass" || auth.dmarc === "fail") return false;
  return opts.forwarders.some((f) => !f.startsWith("@") && envelopeMatchesForwarder(opts.envelopeFrom, f));
}

export type Classification = { folder: "inbox" | "quarantine"; reason: string | null };

/**
 * Inbox only when ALL hold:
 *  - the visible From address is on the allowlist,
 *  - the envelope sender (MAIL FROM) is in the same domain as the From address,
 *  - Cloudflare's own Authentication-Results says dmarc=pass (From domain is authenticated).
 * Alternatively the message was relayed by a trusted forwarder (see isTrustedForward), in which case the
 * original From address does not need to be on the allowlist.
 * Everything else goes to quarantine, which the MCP server never exposes.
 */
export function classify(opts: {
  fromAddress: string | undefined;
  envelopeFrom: string;
  auth: AuthVerdict;
  allowlist: string[];
  forwarders?: string[];
}): Classification {
  const from = normalizeAddress(opts.fromAddress);
  if (!from) return { folder: "quarantine", reason: "missing From header" };
  if (isTrustedForward({ envelopeFrom: opts.envelopeFrom, auth: opts.auth, forwarders: opts.forwarders ?? [] })) {
    return { folder: "inbox", reason: null };
  }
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
