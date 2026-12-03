-- Archive: mail the agent has dealt with. It stays in folder 'inbox' but list_emails hides it
-- by default; the daily cron deletes it ARCHIVE_DAYS after archived_at.
ALTER TABLE emails ADD COLUMN archived_at TEXT;       -- ISO 8601 UTC, NULL = not archived
CREATE INDEX emails_archived ON emails (archived_at) WHERE archived_at IS NOT NULL;
