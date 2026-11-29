-- WhatsApp Manager (admin only). Apply once:
--   npx wrangler d1 migrations apply yom-beyomo --remote
-- or paste into Workers & Pages → D1 → yom-beyomo → Console.
-- Only additive statements: nothing existing is dropped or altered.

-- Global settings (key/value, JSON values).
CREATE TABLE IF NOT EXISTS wa_settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated TEXT NOT NULL DEFAULT (datetime('now'))
);

-- One row per (day, slot). The UNIQUE key and the CHECK on slot are the
-- persistent anti-duplicate guard: at most 2 channel posts + 1 status per day.
CREATE TABLE IF NOT EXISTS wa_posts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  day TEXT NOT NULL CHECK (day GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  slot TEXT NOT NULL CHECK (slot IN ('channel_morning','status_morning','channel_evening')),
  target TEXT NOT NULL CHECK (target IN ('channel','status')),
  scheduled_at TEXT NOT NULL,              -- UTC ISO, computed from Asia/Jerusalem local time
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN (
    'draft','approved','sending','sent','failed','unknown',
    'cancelled','expired','blocked','manual_due','manual_done')),
  text TEXT NOT NULL DEFAULT '',
  style TEXT NOT NULL DEFAULT '{}',        -- JSON: colors HEX, font, background asset id
  source_ref TEXT,                         -- where the text comes from (required for the evening thought)
  source_url TEXT,
  hebrew_date TEXT,
  version INTEGER NOT NULL DEFAULT 1,      -- bumped on every edit; approval is tied to a version
  approved_version INTEGER,
  approved_at TEXT,
  approved_by TEXT,
  claim_token TEXT,
  claimed_at TEXT,
  sent_at TEXT,
  provider_message_id TEXT,
  reminded_at TEXT,
  last_error TEXT,
  created TEXT NOT NULL DEFAULT (datetime('now')),
  updated TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (day, slot)
);
CREATE INDEX IF NOT EXISTS idx_wa_posts_status ON wa_posts(status, scheduled_at);

-- Rendered image of a post (JPEG, generated in the admin page at approval time).
CREATE TABLE IF NOT EXISTS wa_media (
  post_id INTEGER PRIMARY KEY REFERENCES wa_posts(id),
  version INTEGER NOT NULL,
  mime TEXT NOT NULL CHECK (mime IN ('image/jpeg','image/png')),
  width INTEGER NOT NULL,
  height INTEGER NOT NULL,
  sha256 TEXT NOT NULL,
  data BLOB NOT NULL,
  created TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Uploaded background images (optional).
CREATE TABLE IF NOT EXISTS wa_assets (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  mime TEXT NOT NULL CHECK (mime IN ('image/jpeg','image/png')),
  sha256 TEXT NOT NULL UNIQUE,
  data BLOB NOT NULL,
  created TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Append-only history of everything that happened (sends, errors, approvals).
CREATE TABLE IF NOT EXISTS wa_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  created TEXT NOT NULL DEFAULT (datetime('now')),
  post_id INTEGER,
  day TEXT,
  slot TEXT,
  kind TEXT NOT NULL,                      -- approve, cancel, claim, sent, error, blocked, ...
  level TEXT NOT NULL DEFAULT 'info' CHECK (level IN ('info','warn','error')),
  detail TEXT
);
CREATE INDEX IF NOT EXISTS idx_wa_events_created ON wa_events(created);
CREATE INDEX IF NOT EXISTS idx_wa_events_level ON wa_events(level, created);

-- Second, independent guard: one ledger row per real send. If a post row were
-- ever recreated, this still refuses a second send for the same day/slot.
CREATE TABLE IF NOT EXISTS wa_send_ledger (
  day TEXT NOT NULL,
  slot TEXT NOT NULL,
  post_id INTEGER NOT NULL,
  claim_token TEXT NOT NULL,
  created TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (day, slot)
);

-- Capabilities reported by n8n after probing the installed Evolution API.
CREATE TABLE IF NOT EXISTS wa_capabilities (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  checked TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Older automations found by n8n (its own workflows that look WhatsApp-related).
-- They are only listed here; deactivation needs an explicit admin request.
CREATE TABLE IF NOT EXISTS wa_legacy_triggers (
  id TEXT PRIMARY KEY,                     -- "n8n:<workflowId>"
  name TEXT NOT NULL,
  source TEXT NOT NULL,
  active INTEGER NOT NULL,
  detail TEXT,
  action TEXT NOT NULL DEFAULT 'none' CHECK (action IN ('none','deactivate_requested','deactivated','keep')),
  seen TEXT NOT NULL DEFAULT (datetime('now')),
  updated TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Safe defaults: everything disabled until the admin turns it on.
INSERT OR IGNORE INTO wa_settings (key, value) VALUES
  ('enabled', '{"channel_morning":false,"status_morning":false,"channel_evening":false}'),
  ('channel_mode', '"manual"'),
  ('channel_link', '""'),
  ('site_url', '"https://yombeyomo.com"'),
  ('default_style', '{"bg":"#151B30","accent":"#D9AE57","text":"#F4EDDF","font":"Frank Ruhl Libre","bodyFont":"Assistant","asset":null}');
