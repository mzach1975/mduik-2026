-- MDUIK School Administration System - D1 schema
-- All school-owned records carry school_id. Dates are ISO-8601 (Gregorian).
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS schools (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  short_name TEXT,
  slug TEXT UNIQUE,
  category TEXT NOT NULL CHECK (category IN ('tahfiz','islamic_studies')),
  state TEXT,
  address TEXT,
  phone TEXT,
  email TEXT,
  logo_url TEXT,
  status TEXT NOT NULL DEFAULT 'active',
  created_at TEXT NOT NULL,
  updated_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_schools_status ON schools(status);

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  full_name TEXT NOT NULL,
  ic_hash TEXT UNIQUE,
  ic_enc TEXT,
  ic_masked TEXT,
  phone TEXT,
  password_hash TEXT NOT NULL,
  must_change_password INTEGER NOT NULL DEFAULT 0,
  language TEXT NOT NULL DEFAULT 'bm',
  status TEXT NOT NULL DEFAULT 'active',
  parent_id TEXT,
  last_login_at TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS user_roles (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  school_id TEXT REFERENCES schools(id),
  role TEXT NOT NULL CHECK (role IN ('super_admin','school_admin','teacher','parent')),
  started_at TEXT NOT NULL,
  ended_at TEXT,
  status TEXT NOT NULL DEFAULT 'active',
  UNIQUE (user_id, school_id, role)
);
CREATE INDEX IF NOT EXISTS idx_user_roles_user ON user_roles(user_id);

CREATE TABLE IF NOT EXISTS login_attempts (
  id TEXT PRIMARY KEY,
  identifier TEXT NOT NULL,
  ip TEXT,
  success INTEGER NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_login_attempts ON login_attempts(identifier, created_at);

CREATE TABLE IF NOT EXISTS students (
  id TEXT PRIMARY KEY,
  school_id TEXT NOT NULL REFERENCES schools(id),
  full_name TEXT NOT NULL,
  ic_hash TEXT,
  ic_enc TEXT,
  ic_masked TEXT,
  dob TEXT,
  gender TEXT,
  address TEXT,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('applicant','active','withdrawn','graduated')),
  application_id TEXT,
  import_batch_id TEXT,
  registration_date TEXT,
  class_id TEXT,
  placement TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_students_school ON students(school_id, status);

-- CR-PR 2026-11-18: classes per school (a label only, no fee effect).
CREATE TABLE IF NOT EXISTS classes (
  id TEXT PRIMARY KEY,
  school_id TEXT NOT NULL REFERENCES schools(id),
  name TEXT NOT NULL,
  description TEXT,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','inactive')),
  created_at TEXT NOT NULL,
  updated_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_students_ic ON students(ic_hash);

-- One record per person, found by the keyed IC hash. Indexes on columns added
-- after the first release (ic_hash, phone_norm, school_id) are created by
-- worker/src/lib/migrate.js so this file stays valid for existing databases.
CREATE TABLE IF NOT EXISTS parents (
  id TEXT PRIMARY KEY,
  full_name TEXT NOT NULL,
  email TEXT,
  phone TEXT,
  phone_norm TEXT,
  ic_hash TEXT,
  ic_enc TEXT,
  ic_masked TEXT,
  address TEXT,
  user_id TEXT,
  status TEXT NOT NULL DEFAULT 'active',
  duplicate_reason TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_parents_user ON parents(user_id);

CREATE TABLE IF NOT EXISTS parent_students (
  id TEXT PRIMARY KEY,
  parent_id TEXT NOT NULL REFERENCES parents(id),
  student_id TEXT NOT NULL REFERENCES students(id),
  relationship TEXT NOT NULL DEFAULT 'guardian',
  school_id TEXT REFERENCES schools(id),
  UNIQUE (parent_id, student_id)
);
CREATE INDEX IF NOT EXISTS idx_parent_students_student ON parent_students(student_id);

-- One record per teacher across schools; school_id is the school that added
-- the teacher first, and teacher_schools holds each school membership.
CREATE TABLE IF NOT EXISTS teachers (
  id TEXT PRIMARY KEY,
  school_id TEXT NOT NULL REFERENCES schools(id),
  user_id TEXT,
  full_name TEXT NOT NULL,
  email TEXT,
  phone TEXT,
  phone_norm TEXT,
  ic_hash TEXT,
  ic_enc TEXT,
  ic_masked TEXT,
  duplicate_reason TEXT,
  status TEXT NOT NULL DEFAULT 'active',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_teachers_school ON teachers(school_id);

CREATE TABLE IF NOT EXISTS teacher_schools (
  id TEXT PRIMARY KEY,
  teacher_id TEXT NOT NULL REFERENCES teachers(id),
  school_id TEXT NOT NULL REFERENCES schools(id),
  status TEXT NOT NULL DEFAULT 'active',
  created_at TEXT NOT NULL,
  UNIQUE (teacher_id, school_id)
);
CREATE INDEX IF NOT EXISTS idx_teacher_schools_school ON teacher_schools(school_id, status);

CREATE TABLE IF NOT EXISTS applications (
  id TEXT PRIMARY KEY,
  school_id TEXT NOT NULL REFERENCES schools(id),
  reference TEXT NOT NULL UNIQUE,
  category TEXT NOT NULL,
  student_name TEXT NOT NULL,
  ic_masked TEXT,
  ic_hash TEXT,
  ic_enc TEXT,
  dob TEXT,
  gender TEXT,
  address TEXT,
  education TEXT,
  reason TEXT,
  parent_name TEXT,
  parent_email TEXT,
  parent_phone TEXT,
  language TEXT NOT NULL DEFAULT 'bm',
  status TEXT NOT NULL DEFAULT 'submitted',
  flags TEXT,
  documents TEXT,
  offer_status TEXT,
  offer_deadline TEXT,
  submitted_at TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_applications_school ON applications(school_id, status);
CREATE INDEX IF NOT EXISTS idx_applications_ref ON applications(reference);

CREATE TABLE IF NOT EXISTS interviews (
  id TEXT PRIMARY KEY,
  school_id TEXT NOT NULL REFERENCES schools(id),
  application_id TEXT NOT NULL REFERENCES applications(id),
  scheduled_at TEXT NOT NULL,
  mode TEXT NOT NULL DEFAULT 'in_person',
  location TEXT,
  status TEXT NOT NULL DEFAULT 'scheduled',
  notes TEXT,
  created_by TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_interviews_school ON interviews(school_id, scheduled_at);

CREATE TABLE IF NOT EXISTS interview_assessors (
  id TEXT PRIMARY KEY,
  interview_id TEXT NOT NULL REFERENCES interviews(id),
  assessor_id TEXT NOT NULL REFERENCES users(id),
  UNIQUE (interview_id, assessor_id)
);

CREATE TABLE IF NOT EXISTS scores (
  id TEXT PRIMARY KEY,
  interview_id TEXT NOT NULL REFERENCES interviews(id),
  assessor_id TEXT NOT NULL REFERENCES users(id),
  marks TEXT NOT NULL,
  total REAL NOT NULL,
  submitted_at TEXT NOT NULL,
  UNIQUE (interview_id, assessor_id)
);

CREATE TABLE IF NOT EXISTS decisions (
  id TEXT PRIMARY KEY,
  school_id TEXT NOT NULL REFERENCES schools(id),
  application_id TEXT NOT NULL REFERENCES applications(id),
  decision TEXT NOT NULL CHECK (decision IN ('accepted','not_accepted','waiting_list')),
  reason TEXT NOT NULL,
  decided_by TEXT,
  decided_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS notifications (
  id TEXT PRIMARY KEY,
  school_id TEXT,
  user_id TEXT,
  recipient_email TEXT,
  recipient_name TEXT,
  type TEXT NOT NULL,
  subject TEXT NOT NULL,
  body TEXT NOT NULL,
  language TEXT NOT NULL DEFAULT 'bm',
  channel TEXT NOT NULL DEFAULT 'portal',
  read_at TEXT,
  email_status TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_notifications_user ON notifications(user_id, read_at);

CREATE TABLE IF NOT EXISTS announcements (
  id TEXT PRIMARY KEY,
  title_bm TEXT NOT NULL,
  title_en TEXT,
  body_bm TEXT NOT NULL,
  body_en TEXT,
  category TEXT NOT NULL DEFAULT 'general',
  status TEXT NOT NULL DEFAULT 'draft',
  link_url TEXT,
  link_label_bm TEXT,
  link_label_en TEXT,
  starts_at TEXT,
  ends_at TEXT,
  is_pinned INTEGER NOT NULL DEFAULT 0,
  created_by TEXT,
  updated_by TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_announcements_public ON announcements(status, starts_at, ends_at);
CREATE INDEX IF NOT EXISTS idx_announcements_pinned ON announcements(is_pinned, created_at);

CREATE TABLE IF NOT EXISTS audit_logs (
  id TEXT PRIMARY KEY,
  school_id TEXT,
  actor_id TEXT,
  actor_name TEXT,
  actor_role TEXT,
  action TEXT NOT NULL,
  entity TEXT NOT NULL,
  entity_id TEXT,
  before_json TEXT,
  after_json TEXT,
  ip TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_audit_school ON audit_logs(school_id, created_at);
CREATE INDEX IF NOT EXISTS idx_audit_entity ON audit_logs(entity, entity_id);

CREATE TABLE IF NOT EXISTS import_batches (
  id TEXT PRIMARY KEY,
  school_id TEXT NOT NULL REFERENCES schools(id),
  type TEXT NOT NULL,
  filename TEXT,
  status TEXT NOT NULL DEFAULT 'dry_run',
  total_rows INTEGER NOT NULL DEFAULT 0,
  ok_rows INTEGER NOT NULL DEFAULT 0,
  error_rows INTEGER NOT NULL DEFAULT 0,
  report_json TEXT,
  created_by TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS retention_config (
  id TEXT PRIMARY KEY,
  data_type TEXT NOT NULL UNIQUE,
  months INTEGER,
  description_bm TEXT,
  description_en TEXT
);

CREATE TABLE IF NOT EXISTS retention_records (
  id TEXT PRIMARY KEY,
  school_id TEXT NOT NULL REFERENCES schools(id),
  entity TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  label TEXT,
  flagged_at TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  action TEXT,
  approved_by TEXT,
  resolved_at TEXT,
  note TEXT
);

CREATE TABLE IF NOT EXISTS counters (
  school_id TEXT NOT NULL,
  name TEXT NOT NULL,
  value INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (school_id, name)
);

CREATE TABLE IF NOT EXISTS documents (
  id TEXT PRIMARY KEY,
  school_id TEXT,
  owner_type TEXT NOT NULL,
  owner_id TEXT NOT NULL,
  filename TEXT NOT NULL,
  content_type TEXT,
  size INTEGER,
  r2_key TEXT,
  data_b64 TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_documents_owner ON documents(owner_type, owner_id);

CREATE TABLE IF NOT EXISTS backups (
  id TEXT PRIMARY KEY,
  type TEXT NOT NULL,
  status TEXT NOT NULL,
  size_bytes INTEGER,
  r2_key TEXT,
  requested_by TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

-- Revoked sessions. A row with jti ends one session (logout); a row with
-- not_before ends every session of the user issued before that time
-- (password change/reset, deactivation). Times are epoch milliseconds.
CREATE TABLE IF NOT EXISTS session_revocations (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  jti TEXT,
  not_before INTEGER,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_session_revocations_user ON session_revocations(user_id);
CREATE INDEX IF NOT EXISTS idx_session_revocations_jti ON session_revocations(jti);

-- Copies of data removed by runtime migrations (worker/src/lib/migrate.js),
-- kept so a dropped column or table can be restored.
CREATE TABLE IF NOT EXISTS migration_backups (
  id TEXT PRIMARY KEY,
  migration TEXT NOT NULL,
  table_name TEXT NOT NULL,
  row_id TEXT,
  data_json TEXT NOT NULL,
  created_at TEXT NOT NULL
);

-- Global email notification templates (CR-PR 2026-11-20). Defaults are in
-- worker/src/lib/templates.js; a row overrides the text and/or switches the
-- email off. Deleting the row restores the default.
CREATE TABLE IF NOT EXISTS email_templates (
  key TEXT PRIMARY KEY,
  subject_bm TEXT,
  subject_en TEXT,
  body_bm TEXT,
  body_en TEXT,
  enabled INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT,
  updated_by TEXT
);

-- CR-PR 2026-11-21 CR-2: system feedback (improvement / complaint) from the public and users; Super Admin only.
CREATE TABLE IF NOT EXISTS feedback (
  id TEXT PRIMARY KEY,
  reference TEXT NOT NULL UNIQUE,
  type TEXT NOT NULL CHECK (type IN ('improvement','complaint')),
  feedback_group TEXT NOT NULL CHECK (feedback_group IN ('parent','asatizah','public')),
  description TEXT NOT NULL,
  user_id TEXT,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','resolved','kiv')),
  remark TEXT,
  ip TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT,
  updated_by TEXT
);
