import PostalMime from "postal-mime";
import type { Env } from "./env";
import { classify, normalizeAddress, readAuthResults } from "./sender";
import { htmlToText, looksEncrypted, newId, sha256Hex } from "./util";

const MAX_TEXT_CHARS = 500_000; // keeps a D1 row well under its 2 MB limit
const MAX_KV_VALUE = 25 * 1024 * 1024;

/**
 * Email Routing entry point. Stores the message and does nothing else:
 * no forwarding, no replies, nothing triggered by the content.
 */
export async function handleEmail(message: ForwardableEmailMessage, env: Env): Promise<void> {
  if (normalizeAddress(message.to) !== normalizeAddress(env.MAILBOX_ADDRESS)) {
    message.setReject("Unknown recipient");
    return;
  }

  const raw = new Uint8Array(await new Response(message.raw).arrayBuffer());
  const id = newId();
  const receivedAt = new Date().toISOString();

  // Keep the original first, so nothing is lost even if parsing fails.
  const rawKey = `raw/${id}.eml`;
  await env.BLOBS.put(rawKey, raw, { metadata: { contentType: "message/rfc822" } });

  let parsed: Awaited<ReturnType<typeof PostalMime.parse>> | null = null;
  try {
    parsed = await PostalMime.parse(raw);
  } catch (err) {
    console.error("parse failed", id, String(err));
  }

  const headerList = (parsed?.headers ?? []).map((h) => ({ key: h.key, value: h.value }));
  const auth = readAuthResults(headerList);
  const allowRows = await env.DB.prepare("SELECT pattern FROM allowlist").all<{ pattern: string }>();
  const allowlist = allowRows.results.map((r) => r.pattern);

  // The table comes from migration 0003; tolerate its absence so mail is never lost before it is applied.
  const forwarders = await env.DB.prepare("SELECT pattern FROM trusted_forwarders")
    .all<{ pattern: string }>()
    .then((r) => r.results.map((x) => x.pattern))
    .catch(() => [] as string[]);

  const fromAddress = parsed?.from?.address;
  const verdict = parsed
    ? classify({ fromAddress, envelopeFrom: message.from, auth, allowlist, forwarders })
    : { folder: "quarantine" as const, reason: "message could not be parsed" };

  let text = parsed?.text?.trim() || (parsed?.html ? htmlToText(parsed.html) : "");
  const truncated = text.length > MAX_TEXT_CHARS;
  if (truncated) text = text.slice(0, MAX_TEXT_CHARS);

  const addrList = (list?: { address?: string; name?: string }[]) =>
    JSON.stringify((list ?? []).map((a) => a.address).filter(Boolean));

  const statements: D1PreparedStatement[] = [];
  const attachments = parsed?.attachments ?? [];

  statements.push(
    env.DB.prepare(
      `INSERT INTO emails (id, received_at, folder, quarantine_reason, envelope_from, envelope_to,
         from_address, from_name, to_addresses, cc_addresses, subject, date_header, message_id, in_reply_to,
         spf, dkim, dmarc, text_body, text_truncated, raw_key, raw_size, attachment_count)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).bind(
      id,
      receivedAt,
      verdict.folder,
      verdict.reason,
      message.from,
      message.to,
      fromAddress ?? null,
      parsed?.from?.name ?? null,
      addrList(parsed?.to),
      addrList(parsed?.cc),
      parsed?.subject ?? null,
      parsed?.date ?? null,
      parsed?.messageId ?? null,
      parsed?.inReplyTo ?? null,
      auth.spf,
      auth.dkim,
      auth.dmarc,
      text,
      truncated ? 1 : 0,
      rawKey,
      raw.byteLength,
      attachments.length
    )
  );

  for (let i = 0; i < attachments.length; i++) {
    const a = attachments[i];
    const bytes =
      typeof a.content === "string"
        ? new TextEncoder().encode(a.content)
        : a.content instanceof Uint8Array
          ? a.content
          : new Uint8Array(a.content);
    const attId = `${id}-${i}`;
    const kvKey = bytes.byteLength <= MAX_KV_VALUE ? `att/${attId}` : null;
    if (kvKey) await env.BLOBS.put(kvKey, bytes, { metadata: { contentType: a.mimeType } });
    statements.push(
      env.DB.prepare(
        `INSERT INTO attachments (id, email_id, idx, filename, content_type, disposition, size, sha256, encrypted, kv_key)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).bind(
        attId,
        id,
        i,
        a.filename ?? null,
        a.mimeType ?? null,
        a.disposition ?? null,
        bytes.byteLength,
        await sha256Hex(bytes),
        looksEncrypted(bytes, a.filename ?? "", a.mimeType ?? "") ? 1 : 0,
        kvKey
      )
    );
  }

  await env.DB.batch(statements);
  // Log only metadata, never the content.
  console.log(JSON.stringify({ event: "stored", id, folder: verdict.folder, reason: verdict.reason, size: raw.byteLength }));
}

/** Deletes expired mail with its blobs: quarantine after QUARANTINE_DAYS, archive after ARCHIVE_DAYS. */
export async function purgeExpired(env: Env): Promise<number> {
  const cutoff = (days: string | undefined) => new Date(Date.now() - Number(days || "30") * 86_400_000).toISOString();
  const rows = [
    ...(
      await env.DB.prepare("SELECT id, raw_key FROM emails WHERE folder = 'quarantine' AND received_at < ? LIMIT 200")
        .bind(cutoff(env.QUARANTINE_DAYS))
        .all<{ id: string; raw_key: string | null }>()
    ).results,
    ...(
      await env.DB.prepare("SELECT id, raw_key FROM emails WHERE archived_at IS NOT NULL AND archived_at < ? LIMIT 200")
        .bind(cutoff(env.ARCHIVE_DAYS))
        .all<{ id: string; raw_key: string | null }>()
    ).results,
  ];
  for (const row of rows) {
    const atts = await env.DB.prepare("SELECT kv_key FROM attachments WHERE email_id = ?")
      .bind(row.id)
      .all<{ kv_key: string | null }>();
    for (const a of atts.results) if (a.kv_key) await env.BLOBS.delete(a.kv_key);
    if (row.raw_key) await env.BLOBS.delete(row.raw_key);
    await env.DB.batch([
      env.DB.prepare("DELETE FROM attachments WHERE email_id = ?").bind(row.id),
      env.DB.prepare("DELETE FROM emails WHERE id = ?").bind(row.id),
    ]);
  }
  if (rows.length) console.log(JSON.stringify({ event: "purged", count: rows.length }));
  return rows.length;
}
