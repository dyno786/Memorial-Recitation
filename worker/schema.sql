-- Khatam database (Cloudflare D1). Safe to run more than once.

CREATE TABLE IF NOT EXISTS profiles (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  full_name TEXT,
  phone TEXT,
  city TEXT,
  mosque_attended TEXT,
  mosque_name TEXT,
  account_type TEXT NOT NULL DEFAULT 'public',
  mosque_status TEXT,
  marketing_opt_in INTEGER DEFAULT 0,
  discounts_opt_in INTEGER DEFAULT 0,
  created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS login_codes (
  email TEXT PRIMARY KEY,
  code_hash TEXT NOT NULL,
  salt TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  signup_data TEXT,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);

CREATE TABLE IF NOT EXISTS rate_limits (
  key TEXT PRIMARY KEY,
  window_start INTEGER NOT NULL,
  count INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS memorials (
  id TEXT PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  full_name TEXT NOT NULL,
  age INTEGER,
  date_of_passing TEXT,
  mosque_name TEXT,
  uk_city TEXT,
  pak_city TEXT,
  tribute TEXT,
  image_url TEXT,
  family_head_email TEXT,
  family_head_phone TEXT,
  family_head_user_id TEXT,
  created_by TEXT,
  created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS khatam_campaigns (
  id TEXT PRIMARY KEY,
  memorial_id TEXT NOT NULL REFERENCES memorials(id) ON DELETE CASCADE,
  title TEXT,
  deadline TEXT,
  campaign_type TEXT,
  created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_campaigns_memorial ON khatam_campaigns(memorial_id);

CREATE TABLE IF NOT EXISTS participants (
  id TEXT PRIMARY KEY,
  memorial_id TEXT NOT NULL REFERENCES memorials(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  uk_city TEXT,
  pak_city TEXT,
  relation TEXT,
  user_id TEXT,
  device_id TEXT,
  created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_participants_memorial ON participants(memorial_id);
CREATE INDEX IF NOT EXISTS idx_participants_device ON participants(memorial_id, device_id);
CREATE INDEX IF NOT EXISTS idx_participants_user ON participants(user_id);

-- One row per Juz per Khatam: the UNIQUE rule is what guarantees one person per Juz.
CREATE TABLE IF NOT EXISTS khatam_claims (
  id TEXT PRIMARY KEY,
  campaign_id TEXT NOT NULL REFERENCES khatam_campaigns(id) ON DELETE CASCADE,
  juz_number INTEGER NOT NULL CHECK (juz_number BETWEEN 1 AND 30),
  participant_id TEXT REFERENCES participants(id) ON DELETE SET NULL,
  status TEXT NOT NULL DEFAULT 'claimed',   -- held | claimed | completed
  held_until INTEGER,                         -- ms timestamp while status = held
  claimed_at TEXT,
  completed_at TEXT,
  created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (campaign_id, juz_number)
);

CREATE TABLE IF NOT EXISTS quick_recitations (
  id TEXT PRIMARY KEY,
  memorial_id TEXT NOT NULL REFERENCES memorials(id) ON DELETE CASCADE,
  participant_id TEXT REFERENCES participants(id) ON DELETE SET NULL,
  recitation_name TEXT NOT NULL,
  recitation_count INTEGER NOT NULL CHECK (recitation_count >= 0),
  device_id TEXT,
  created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_recitations_memorial ON quick_recitations(memorial_id, created_at);
CREATE INDEX IF NOT EXISTS idx_recitations_participant ON quick_recitations(participant_id);

CREATE TABLE IF NOT EXISTS fatiha_requests (
  id TEXT PRIMARY KEY,
  memorial_id TEXT NOT NULL REFERENCES memorials(id) ON DELETE CASCADE,
  participant_name TEXT,
  created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_fatiha_memorial ON fatiha_requests(memorial_id, created_at);

CREATE TABLE IF NOT EXISTS memory_notes (
  id TEXT PRIMARY KEY,
  memorial_id TEXT NOT NULL REFERENCES memorials(id) ON DELETE CASCADE,
  author_name TEXT NOT NULL,
  message TEXT NOT NULL,
  colour TEXT DEFAULT 'yellow',
  user_id TEXT,
  created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_notes_memorial ON memory_notes(memorial_id);

CREATE TABLE IF NOT EXISTS mosque_applications (
  id TEXT PRIMARY KEY,
  user_id TEXT REFERENCES profiles(id) ON DELETE CASCADE,
  mosque_name TEXT NOT NULL,
  mosque_address TEXT,
  mosque_postcode TEXT,
  mosque_city TEXT,
  contact_name TEXT NOT NULL,
  contact_email TEXT NOT NULL,
  contact_phone TEXT,
  status TEXT NOT NULL DEFAULT 'pending',
  admin_notes TEXT,
  applied_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  reviewed_at TEXT
);

CREATE TABLE IF NOT EXISTS businesses (
  id TEXT PRIMARY KEY,
  business_name TEXT NOT NULL,
  category TEXT NOT NULL,
  description TEXT,
  website TEXT,
  contact_name TEXT NOT NULL,
  contact_email TEXT NOT NULL,
  contact_phone TEXT,
  city TEXT,
  logo_url TEXT,
  status TEXT DEFAULT 'pending',
  created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  approved_at TEXT
);

CREATE TABLE IF NOT EXISTS rewards (
  id TEXT PRIMARY KEY,
  business_id TEXT REFERENCES businesses(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  description TEXT,
  milestone_type TEXT NOT NULL,
  milestone_label TEXT,
  discount_value TEXT,
  codes_available INTEGER DEFAULT 50,
  codes_claimed INTEGER DEFAULT 0,
  valid_until TEXT,
  is_active INTEGER DEFAULT 0,
  created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS reward_codes (
  id TEXT PRIMARY KEY,
  reward_id TEXT REFERENCES rewards(id) ON DELETE CASCADE,
  code TEXT NOT NULL,
  is_claimed INTEGER DEFAULT 0,
  claimed_by TEXT,
  claimed_at TEXT,
  created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS user_milestones (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  milestone_type TEXT NOT NULL,
  achieved_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  reward_code_id TEXT,
  UNIQUE (user_id, milestone_type)
);

CREATE TABLE IF NOT EXISTS notification_preferences (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  memorial_id TEXT REFERENCES memorials(id) ON DELETE CASCADE,
  email_enabled INTEGER DEFAULT 1,
  whatsapp_enabled INTEGER DEFAULT 0,
  whatsapp_number TEXT,
  frequency TEXT DEFAULT 'daily',
  preferred_time TEXT DEFAULT '21:00',
  include_recitations INTEGER DEFAULT 1,
  include_juz INTEGER DEFAULT 1,
  include_contributors INTEGER DEFAULT 1,
  include_notes INTEGER DEFAULT 1,
  include_deadline INTEGER DEFAULT 1,
  include_dua INTEGER DEFAULT 1,
  last_sent_at TEXT,
  created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (user_id, memorial_id)
);

CREATE TABLE IF NOT EXISTS memorial_access (
  id TEXT PRIMARY KEY,
  memorial_id TEXT NOT NULL REFERENCES memorials(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  access_level TEXT DEFAULT 'viewer',
  invited_by TEXT,
  created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (memorial_id, user_id)
);

CREATE TABLE IF NOT EXISTS memorial_shares (
  id TEXT PRIMARY KEY,
  from_memorial_id TEXT REFERENCES memorials(id) ON DELETE CASCADE,
  to_user_id TEXT REFERENCES profiles(id) ON DELETE CASCADE,
  from_user_id TEXT REFERENCES profiles(id) ON DELETE CASCADE,
  shared_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  reciprocal_done INTEGER DEFAULT 0,
  UNIQUE (from_memorial_id, to_user_id)
);

CREATE TABLE IF NOT EXISTS reading_sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  session_date TEXT,
  memorial_ids TEXT NOT NULL DEFAULT '[]',
  recitations TEXT NOT NULL DEFAULT '{}',
  whatsapp_sent INTEGER DEFAULT 0,
  created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
