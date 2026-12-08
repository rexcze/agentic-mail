-- Mailboxes whose own auto-forwarding (e.g. a Gmail filter) may deliver mail from any sender.
-- pattern: exact address of the forwarding mailbox (no domains).
-- Add yourself with `npm run admin -- trust-forwarder you@gmail.com owner`.
CREATE TABLE trusted_forwarders (
  pattern   TEXT PRIMARY KEY,
  note      TEXT,
  added_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
