-- Orientation portal schema (Cloudflare D1 / SQLite). Safe to run more than once.
CREATE TABLE IF NOT EXISTS students (
  id TEXT PRIMARY KEY,
  first_name TEXT NOT NULL,
  last_name TEXT NOT NULL,
  email TEXT, phone TEXT, dob TEXT,
  student_number TEXT, usi TEXT,
  nationality TEXT, address TEXT,
  course_code TEXT, course_name TEXT,
  orientation_date TEXT,
  enrol_start TEXT, enrol_end TEXT,
  timetable_id TEXT,
  status TEXT DEFAULT 'orientation',
  progress TEXT DEFAULT '{}',
  notes TEXT,
  access_code TEXT,              -- student portal unlock code (no dash, upper case)
  code_expires TEXT,
  code_created_at TEXT,
  code_last_used TEXT,
  created_at TEXT DEFAULT (datetime('now')),
  updated_at TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_students_created ON students(created_at);
CREATE INDEX IF NOT EXISTS idx_students_course ON students(course_code);

CREATE TABLE IF NOT EXISTS submissions (
  id TEXT PRIMARY KEY,
  student_id TEXT NOT NULL,
  kind TEXT NOT NULL,            -- 'llnd' | 'ptr'
  form_code TEXT,
  data TEXT NOT NULL,            -- JSON: { fields, answers }
  signature TEXT,                -- data URL (PNG)
  marking TEXT DEFAULT '{}',     -- JSON: assessor marking sheet
  outcomes TEXT DEFAULT '{}',    -- JSON: { question_id: 'y' | 'n' }
  status TEXT DEFAULT 'submitted',
  notify TEXT DEFAULT '{}',      -- JSON: delivery results (email / teams / flow)
  file_url TEXT,                 -- SharePoint / OneDrive link of the filled document
  file_item_id TEXT,
  handover_at TEXT,
  created_at TEXT DEFAULT (datetime('now')),
  updated_at TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_sub_student ON submissions(student_id);

CREATE TABLE IF NOT EXISTS uploads (
  id TEXT PRIMARY KEY,
  submission_id TEXT, student_id TEXT, question_id TEXT,
  filename TEXT, mime TEXT, size INTEGER,
  data BLOB,
  created_at TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_up_sub ON uploads(submission_id);

CREATE TABLE IF NOT EXISTS timetables (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  course_code TEXT,
  location TEXT,
  start_date TEXT, end_date TEXT,
  sessions TEXT DEFAULT '[]',    -- JSON: [{ day, start, end, unit, trainer, room, mode }]
  breaks TEXT DEFAULT '[]',      -- JSON: [{ from, to, label }]
  notes TEXT,
  created_at TEXT DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS payment_plans (
  id TEXT PRIMARY KEY,
  student_id TEXT NOT NULL,
  title TEXT,
  total REAL, deposit REAL,
  frequency TEXT, count INTEGER,
  start_date TEXT,
  schedule TEXT DEFAULT '[]',    -- JSON: [{ n, due, amount, paid }]
  request_notes TEXT,
  status TEXT DEFAULT 'draft',
  created_at TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_pp_student ON payment_plans(student_id);

CREATE TABLE IF NOT EXISTS key_dates (
  id TEXT PRIMARY KEY,
  student_id TEXT NOT NULL,
  title TEXT NOT NULL,
  date TEXT NOT NULL,
  category TEXT,
  notes TEXT,
  done INTEGER DEFAULT 0,
  created_at TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_kd_date ON key_dates(date);

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT
);

CREATE TABLE IF NOT EXISTS activity (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT DEFAULT (datetime('now')),
  student_id TEXT,
  action TEXT,
  detail TEXT
);

-- Staff logins (master admin + staff) and sessions
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'staff',   -- 'master' | 'staff'
  pass_hash TEXT NOT NULL,              -- PBKDF2-SHA256, base64
  salt TEXT NOT NULL,
  active INTEGER DEFAULT 1,
  last_login TEXT,
  created_at TEXT DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY,               -- SHA-256 of the cookie value
  user_id TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  created_at TEXT DEFAULT (datetime('now'))
);
-- API keys entered in the portal (Microsoft 365, Teams, Power Automate, AI tools). Never returned in full.
CREATE TABLE IF NOT EXISTS secrets (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_by TEXT,
  updated_at TEXT DEFAULT (datetime('now'))
);

-- Audio and video uploaded in the staff portal, stored in chunks (D1 rows, or R2 objects when the MEDIA bucket is bound)
CREATE TABLE IF NOT EXISTS media (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,                  -- 'video' | 'audio'
  title TEXT NOT NULL,
  filename TEXT, mime TEXT NOT NULL,
  size INTEGER NOT NULL,
  chunk_size INTEGER NOT NULL,
  chunks INTEGER NOT NULL,
  storage TEXT NOT NULL,               -- 'd1' | 'r2'
  status TEXT DEFAULT 'uploading',     -- 'uploading' | 'ready'
  created_by TEXT,
  created_at TEXT DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS media_chunks (
  media_id TEXT NOT NULL,
  n INTEGER NOT NULL,
  data BLOB NOT NULL,
  PRIMARY KEY (media_id, n)
);
-- Failed access-code attempts (brute-force protection)
CREATE TABLE IF NOT EXISTS access_attempts (
  ip TEXT NOT NULL,
  at TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_attempts ON access_attempts(ip, at);
