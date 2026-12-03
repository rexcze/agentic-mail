-- Agent mailbox schema
CREATE TABLE emails (
  id              TEXT PRIMARY KEY,          -- time-sortable id
  received_at     TEXT NOT NULL,             -- ISO 8601 UTC
  folder          TEXT NOT NULL CHECK (folder IN ('inbox', 'quarantine')),
  quarantine_reason TEXT,
  envelope_from   TEXT NOT NULL,
  envelope_to     TEXT NOT NULL,
  from_address    TEXT,
  from_name       TEXT,
  to_addresses    TEXT,                      -- JSON array
  cc_addresses    TEXT,                      -- JSON array
  subject         TEXT,
  date_header     TEXT,
  message_id      TEXT,
  in_reply_to     TEXT,
  spf             TEXT,
  dkim            TEXT,
  dmarc           TEXT,
  text_body       TEXT,                      -- plain text (HTML converted when no text part)
  text_truncated  INTEGER NOT NULL DEFAULT 0,
  raw_key         TEXT,                      -- KV key of the original .eml
  raw_size        INTEGER NOT NULL,
  attachment_count INTEGER NOT NULL DEFAULT 0,
  read_at         TEXT
);
CREATE INDEX emails_folder_received ON emails (folder, received_at DESC);

CREATE TABLE attachments (
  id            TEXT PRIMARY KEY,
  email_id      TEXT NOT NULL REFERENCES emails(id) ON DELETE CASCADE,
  idx           INTEGER NOT NULL,
  filename      TEXT,
  content_type  TEXT,
  disposition   TEXT,
  size          INTEGER NOT NULL,
  sha256        TEXT NOT NULL,
  encrypted     INTEGER NOT NULL DEFAULT 0,  -- 1 = looks password protected (PDF /Encrypt, ZIP flag)
  kv_key        TEXT                         -- NULL when too large to store
);
CREATE INDEX attachments_email ON attachments (email_id);

-- Senders whose authenticated mail goes to the inbox.
-- pattern: exact address (user@example.com) or a whole domain (@example.com)
CREATE TABLE allowlist (
  pattern   TEXT PRIMARY KEY,
  note      TEXT,
  added_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
-- No seed row: add yourself after deploying with `npm run admin -- allow you@example.com owner`.
