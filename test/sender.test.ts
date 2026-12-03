import { describe, expect, it } from "vitest";
import { classify, isAllowlisted, readAuthResults } from "../src/sender";

const cf = (v: string) => [{ key: "authentication-results", value: v }];
const pass = readAuthResults(cf("mx.cloudflare.net; spf=pass smtp.mailfrom=gmail.com; dkim=pass header.d=gmail.com; dmarc=pass header.from=gmail.com"));

describe("readAuthResults", () => {
  it("parses Cloudflare's header", () => {
    expect(pass).toEqual({ spf: "pass", dkim: "pass", dmarc: "pass", trusted: true });
  });
  it("ignores a header from another authserv-id", () => {
    expect(readAuthResults(cf("evil.example; dmarc=pass")).trusted).toBe(false);
  });
  it("only trusts the first header (sender-supplied ones come later)", () => {
    const r = readAuthResults([
      { key: "Authentication-Results", value: "mx.cloudflare.net; spf=fail; dkim=none; dmarc=fail" },
      { key: "Authentication-Results", value: "mx.cloudflare.net; spf=pass; dkim=pass; dmarc=pass" },
    ]);
    expect(r.dmarc).toBe("fail");
  });
  it("does not confuse header.from=... with a method", () => {
    const r = readAuthResults(cf("mx.cloudflare.net; dkim=pass header.d=dmarc=pass.example; dmarc=fail"));
    expect(r.dmarc).toBe("fail");
  });
});

describe("isAllowlisted", () => {
  it("matches exact addresses case-insensitively", () => {
    expect(isAllowlisted("Owner@Example.com", ["owner@example.com"])).toBe(true);
    expect(isAllowlisted("other@example.com", ["owner@example.com"])).toBe(false);
  });
  it("matches domain entries but not lookalikes", () => {
    expect(isAllowlisted("a@bank.cz", ["@bank.cz"])).toBe(true);
    expect(isAllowlisted("a@evilbank.cz", ["@bank.cz"])).toBe(false);
    expect(isAllowlisted("a@x.bank.cz", ["@bank.cz"])).toBe(false);
  });
});

describe("classify", () => {
  const allowlist = ["owner@example.com"];
  it("puts authenticated allowlisted mail in the inbox", () => {
    expect(classify({ fromAddress: "owner@example.com", envelopeFrom: "owner@example.com", auth: pass, allowlist }).folder).toBe("inbox");
  });
  it("quarantines unknown senders", () => {
    expect(classify({ fromAddress: "x@spam.com", envelopeFrom: "x@spam.com", auth: pass, allowlist })).toEqual({
      folder: "quarantine",
      reason: "sender not on allowlist",
    });
  });
  it("quarantines a spoofed allowlisted address (dmarc fail)", () => {
    const auth = readAuthResults(cf("mx.cloudflare.net; spf=fail; dkim=none; dmarc=fail"));
    expect(classify({ fromAddress: "owner@example.com", envelopeFrom: "a@evil.com", auth, allowlist }).folder).toBe("quarantine");
  });
  it("quarantines when Cloudflare's result is missing", () => {
    const auth = readAuthResults([]);
    expect(classify({ fromAddress: "owner@example.com", envelopeFrom: "owner@example.com", auth, allowlist }).folder).toBe("quarantine");
  });
  it("quarantines when the envelope domain differs", () => {
    expect(classify({ fromAddress: "owner@example.com", envelopeFrom: "bounce@evil.com", auth: pass, allowlist }).folder).toBe("quarantine");
  });
});
