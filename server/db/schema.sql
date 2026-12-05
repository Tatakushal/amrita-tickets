-- =============================================================================
-- Amrita Vishwa Vidyapeetham - Multi-Event, Multi-Venue Ticketing Platform
-- Database Schema (SQLite / Standard SQL - easily portable to PostgreSQL)
-- =============================================================================

PRAGMA foreign_keys = ON;

-- 1. Platform Settings (Super Admin configurable branding, validation & policies)
CREATE TABLE IF NOT EXISTS platform_settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- 2. Super Admins
CREATE TABLE IF NOT EXISTS admins (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  password_hash TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- 3. Venues (Reusable hall templates with optional layout image & seat grid)
CREATE TABLE IF NOT EXISTS venues (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE,
  location TEXT NOT NULL,
  capacity INTEGER NOT NULL DEFAULT 120,
  layout_image TEXT DEFAULT '',
  rows INTEGER NOT NULL DEFAULT 10,
  seats_per_row INTEGER NOT NULL DEFAULT 12,
  default_layout TEXT DEFAULT '{}', -- JSON: { aisles: [6], maleSide: 'left', femaleSide: 'right' }
  gender_split_default TEXT NOT NULL DEFAULT 'mixed' CHECK (gender_split_default IN ('mixed', 'gender_split_lr', 'venue_zones')),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- 4. Venue Seats (Master seat template generated from rows x seats_per_row)
CREATE TABLE IF NOT EXISTS seats (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  venue_id INTEGER NOT NULL,
  row_label TEXT NOT NULL,         -- e.g. 'A', 'B', 'C'
  seat_number INTEGER NOT NULL,    -- e.g. 1..12
  label TEXT NOT NULL,             -- e.g. 'C7'
  zone TEXT NOT NULL DEFAULT 'general' CHECK (zone IN ('general', 'male', 'female', 'vip', 'faculty')),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled')),
  FOREIGN KEY (venue_id) REFERENCES venues(id) ON DELETE CASCADE,
  UNIQUE (venue_id, label)
);

CREATE INDEX IF NOT EXISTS idx_seats_venue ON seats(venue_id);

-- 5. Clubs (Registered campus organizations; require Super Admin approval)
CREATE TABLE IF NOT EXISTS clubs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE,
  category TEXT NOT NULL DEFAULT 'Tech',
  tagline TEXT DEFAULT '',
  description TEXT DEFAULT '',
  logo_url TEXT DEFAULT '',
  faculty_advisor TEXT DEFAULT '',
  advisor_email TEXT DEFAULT '',
  department TEXT DEFAULT '',
  contact_phone TEXT DEFAULT '',
  meeting_venue TEXT DEFAULT '',
  founded_year TEXT DEFAULT '',
  instagram_url TEXT DEFAULT '',
  website_url TEXT DEFAULT '',
  contact_email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  password_hash TEXT NOT NULL,
  approved INTEGER NOT NULL DEFAULT 0,             -- 0 = pending, 1 = approved
  can_publish_directly INTEGER NOT NULL DEFAULT 1, -- 1 = approved club publishes directly
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- 5b. Club Members & Multiple Portal Logins per Club
CREATE TABLE IF NOT EXISTS club_members (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  club_id INTEGER NOT NULL,
  name TEXT NOT NULL,
  roll_number TEXT DEFAULT '',
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  phone TEXT DEFAULT '',
  designation TEXT NOT NULL DEFAULT 'Member', -- e.g. President, Secretary, Coordinator, Member
  department TEXT DEFAULT '',
  year TEXT DEFAULT '',
  can_login INTEGER NOT NULL DEFAULT 0,       -- 1 = has own login to Club Portal
  password_hash TEXT DEFAULT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (club_id) REFERENCES clubs(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_club_members_club ON club_members(club_id);

-- 5c. Club Faculty Advisors (supports multiple advisors/mentors per club)
CREATE TABLE IF NOT EXISTS club_advisors (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  club_id INTEGER NOT NULL,
  name TEXT NOT NULL,
  designation TEXT NOT NULL DEFAULT 'Faculty Advisor',
  department TEXT DEFAULT '',
  email TEXT DEFAULT '',
  phone TEXT DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (club_id) REFERENCES clubs(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_club_advisors_club ON club_advisors(club_id);

-- 5d. Student Council Members & Multiple Council Logins
CREATE TABLE IF NOT EXISTS council_members (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  roll_number TEXT DEFAULT '',
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  phone TEXT DEFAULT '',
  position TEXT NOT NULL DEFAULT 'Council Member', -- e.g. President, General Secretary, Cultural Secretary
  department TEXT DEFAULT '',
  year TEXT DEFAULT '',
  can_login INTEGER NOT NULL DEFAULT 1,
  is_head INTEGER NOT NULL DEFAULT 0,          -- 1 = Student Council Head (can approve/reject events)
  password_hash TEXT DEFAULT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- 6. Users (Students - unique on roll_number and email)
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  roll_number TEXT NOT NULL UNIQUE COLLATE NOCASE,
  department TEXT NOT NULL DEFAULT '',
  section TEXT NOT NULL DEFAULT '',
  year TEXT NOT NULL DEFAULT '',
  gender TEXT NOT NULL DEFAULT 'Other' CHECK (gender IN ('M', 'F', 'Other')),
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  phone TEXT NOT NULL DEFAULT '',
  password_hash TEXT DEFAULT NULL, -- Optional for fast-flow booking
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- 7. Events (Owned by a club, scheduled in a venue with time-slot conflict checks)
CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  club_id INTEGER NOT NULL,
  venue_id INTEGER NOT NULL,
  title TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'Tech',
  description TEXT NOT NULL DEFAULT '',
  banner TEXT DEFAULT '',
  event_date TEXT NOT NULL,         -- YYYY-MM-DD
  start_time TEXT NOT NULL,         -- HH:MM (24-hour)
  end_time TEXT NOT NULL,           -- HH:MM (24-hour)
  status TEXT NOT NULL DEFAULT 'published' CHECK (status IN ('draft', 'pending', 'published', 'cancelled')),
  capacity INTEGER NOT NULL,
  allocation_mode TEXT NOT NULL DEFAULT 'next_available' CHECK (allocation_mode IN ('next_available', 'designated')),
  seating_policy TEXT NOT NULL DEFAULT 'mixed' CHECK (seating_policy IN ('mixed', 'gender_split_lr', 'venue_zones')),
  allow_group_booking INTEGER NOT NULL DEFAULT 0,
  max_group_size INTEGER NOT NULL DEFAULT 4,
  recheck_mode INTEGER NOT NULL DEFAULT 0,
  recheck_window_label TEXT DEFAULT 'Re-Check Window',
  is_paid INTEGER NOT NULL DEFAULT 0,
  ticket_price REAL NOT NULL DEFAULT 0,
  currency TEXT NOT NULL DEFAULT 'INR',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (club_id) REFERENCES clubs(id) ON DELETE CASCADE,
  FOREIGN KEY (venue_id) REFERENCES venues(id) ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS idx_events_venue_date ON events(venue_id, event_date);
CREATE INDEX IF NOT EXISTS idx_events_club ON events(club_id);

-- 8. Event Seats (Per-event seat instances cloned from venue template)
CREATE TABLE IF NOT EXISTS event_seats (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  event_id INTEGER NOT NULL,
  seat_id INTEGER NOT NULL,
  row_label TEXT NOT NULL,
  seat_number INTEGER NOT NULL,
  label TEXT NOT NULL,
  zone TEXT NOT NULL DEFAULT 'general' CHECK (zone IN ('general', 'male', 'female', 'vip', 'faculty')),
  status TEXT NOT NULL DEFAULT 'available' CHECK (status IN ('available', 'booked', 'checked_in', 'disabled')),
  FOREIGN KEY (event_id) REFERENCES events(id) ON DELETE CASCADE,
  FOREIGN KEY (seat_id) REFERENCES seats(id) ON DELETE CASCADE,
  UNIQUE (event_id, seat_id)
);

CREATE INDEX IF NOT EXISTS idx_event_seats_event_status ON event_seats(event_id, status);

-- 8b. Event Organizers (Which club members are involved in each event)
CREATE TABLE IF NOT EXISTS event_organizers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  event_id INTEGER NOT NULL,
  club_member_id INTEGER NOT NULL,
  role_in_event TEXT NOT NULL DEFAULT 'Organizer',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (event_id) REFERENCES events(id) ON DELETE CASCADE,
  FOREIGN KEY (club_member_id) REFERENCES club_members(id) ON DELETE CASCADE,
  UNIQUE (event_id, club_member_id)
);

CREATE INDEX IF NOT EXISTS idx_event_organizers_event ON event_organizers(event_id);

-- 9. Event Scanners (Separate door-scanner accounts per event of each club)
CREATE TABLE IF NOT EXISTS event_scanners (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  event_id INTEGER NOT NULL,
  club_id INTEGER NOT NULL,
  name TEXT NOT NULL,
  username TEXT NOT NULL UNIQUE COLLATE NOCASE,
  password_hash TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (event_id) REFERENCES events(id) ON DELETE CASCADE,
  FOREIGN KEY (club_id) REFERENCES clubs(id) ON DELETE CASCADE
);

-- 10. Tickets (Enforces 1 active ticket per user per event on roll_number & email)
CREATE TABLE IF NOT EXISTS tickets (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  event_id INTEGER NOT NULL,
  user_id INTEGER NOT NULL,
  roll_number TEXT NOT NULL COLLATE NOCASE,
  email TEXT NOT NULL COLLATE NOCASE,
  gender TEXT NOT NULL DEFAULT 'Other' CHECK (gender IN ('M', 'F', 'Other')),
  group_code TEXT DEFAULT NULL,
  qr_token TEXT NOT NULL UNIQUE,
  assigned_seat_id INTEGER DEFAULT NULL,
  seat_label TEXT DEFAULT NULL,
  status TEXT NOT NULL DEFAULT 'booked' CHECK (status IN ('booked', 'checked_in', 'cancelled')),
  payment_status TEXT NOT NULL DEFAULT 'free' CHECK (payment_status IN ('free', 'pending', 'paid')),
  booked_at TEXT NOT NULL DEFAULT (datetime('now')),
  checked_in_at TEXT DEFAULT NULL,
  cancelled_at TEXT DEFAULT NULL,
  FOREIGN KEY (event_id) REFERENCES events(id) ON DELETE CASCADE,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  FOREIGN KEY (assigned_seat_id) REFERENCES event_seats(id) ON DELETE SET NULL
);

-- Strict server/DB-level one-ticket-per-student-per-event constraints (allows rebooking if cancelled)
CREATE UNIQUE INDEX IF NOT EXISTS idx_unique_active_ticket_roll
  ON tickets(event_id, roll_number) WHERE status != 'cancelled';

CREATE UNIQUE INDEX IF NOT EXISTS idx_unique_active_ticket_email
  ON tickets(event_id, email) WHERE status != 'cancelled';

CREATE INDEX IF NOT EXISTS idx_tickets_event ON tickets(event_id);
CREATE INDEX IF NOT EXISTS idx_tickets_qr ON tickets(qr_token);
CREATE INDEX IF NOT EXISTS idx_tickets_group ON tickets(group_code);

-- 11. Check-ins (Primary entry log)
CREATE TABLE IF NOT EXISTS checkins (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ticket_id INTEGER NOT NULL,
  event_id INTEGER NOT NULL,
  staff_id INTEGER NOT NULL,
  staff_role TEXT NOT NULL DEFAULT 'scanner',
  staff_name TEXT NOT NULL DEFAULT '',
  assigned_seat_label TEXT DEFAULT NULL,
  timestamp TEXT NOT NULL DEFAULT (datetime('now')),
  mode TEXT NOT NULL DEFAULT 'checkin' CHECK (mode IN ('checkin', 'recheck')),
  FOREIGN KEY (ticket_id) REFERENCES tickets(id) ON DELETE CASCADE,
  FOREIGN KEY (event_id) REFERENCES events(id) ON DELETE CASCADE
);

-- 12. Re-check Logs (Every re-verification scan during an active re-check window)
CREATE TABLE IF NOT EXISTS recheck_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ticket_id INTEGER NOT NULL,
  event_id INTEGER NOT NULL,
  staff_id INTEGER NOT NULL,
  staff_role TEXT NOT NULL DEFAULT 'scanner',
  staff_name TEXT NOT NULL DEFAULT '',
  window_label TEXT DEFAULT '',
  timestamp TEXT NOT NULL DEFAULT (datetime('now')),
  mode TEXT NOT NULL DEFAULT 'recheck',
  FOREIGN KEY (ticket_id) REFERENCES tickets(id) ON DELETE CASCADE,
  FOREIGN KEY (event_id) REFERENCES events(id) ON DELETE CASCADE
);

-- =============================================================================
-- STUDENT AFFAIRS & CAMPUS GOVERNANCE TABLES (Amrita Amaravati — Since 2022)
-- =============================================================================

-- 13. Event Reviews & Photos (Post-event summary + multiple photos for Calendar)
CREATE TABLE IF NOT EXISTS event_reviews (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  event_id INTEGER NOT NULL UNIQUE,
  summary TEXT NOT NULL DEFAULT '',
  highlights TEXT DEFAULT '',
  photos TEXT DEFAULT '[]', -- JSON array of image URLs (/uploads/... or https://...)
  updated_by TEXT DEFAULT '',
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (event_id) REFERENCES events(id) ON DELETE CASCADE
);

-- 14. Hackathons (Clear hackathon info, team, prize, participating students & photos)
CREATE TABLE IF NOT EXISTS hackathons (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  organizer TEXT NOT NULL DEFAULT '',
  event_date TEXT NOT NULL,           -- YYYY-MM-DD
  mode TEXT NOT NULL DEFAULT 'Offline' CHECK (mode IN ('Offline', 'Online', 'Hybrid')),
  scope TEXT NOT NULL DEFAULT 'External' CHECK (scope IN ('Internal', 'External', 'National', 'International')),
  team_name TEXT DEFAULT '',
  prize TEXT DEFAULT 'Participant',   -- e.g. 1st Prize, Winner, Finalist, Participant
  project_title TEXT DEFAULT '',
  summary TEXT DEFAULT '',
  students TEXT NOT NULL DEFAULT '[]', -- JSON array: [{ name, roll_number, department }]
  photos TEXT DEFAULT '[]',            -- JSON array of image URLs
  created_by TEXT DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_hackathons_date ON hackathons(event_date);

-- 15. Placements (Individual records; auto-computes Highest, Average, MNC, Companies)
CREATE TABLE IF NOT EXISTS placements (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  student_name TEXT NOT NULL,
  roll_number TEXT NOT NULL COLLATE NOCASE,
  department TEXT NOT NULL DEFAULT 'CSE',
  company TEXT NOT NULL,
  is_mnc INTEGER NOT NULL DEFAULT 1,   -- 1 = MNC, 0 = Non-MNC / Startup
  package_lpa REAL NOT NULL DEFAULT 0, -- CTC in LPA
  role_title TEXT DEFAULT '',
  batch_year INTEGER NOT NULL DEFAULT 2026,
  offer_date TEXT NOT NULL DEFAULT (date('now')),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_placements_date ON placements(offer_date);
CREATE INDEX IF NOT EXISTS idx_placements_batch ON placements(batch_year);

-- 16. Student Achievements (All categories + Verification & Grace Marks Register fields)
CREATE TABLE IF NOT EXISTS achievements (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  student_name TEXT NOT NULL,
  roll_number TEXT NOT NULL DEFAULT '' COLLATE NOCASE,
  department TEXT DEFAULT '',
  program TEXT DEFAULT '',            -- e.g. '2nd CSE-A'
  category TEXT NOT NULL DEFAULT 'Technical',
  title TEXT NOT NULL,
  description TEXT DEFAULT '',
  achievement_date TEXT NOT NULL DEFAULT '', -- YYYY-MM-DD (blank -> Unknown / needs review)
  month_label TEXT DEFAULT '',        -- e.g. 'Jul', 'Aug', or 'Unknown'
  academic_year TEXT DEFAULT '',      -- e.g. '2026-2027'
  grace_marks REAL NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'confirmed' CHECK (status IN ('confirmed', 'needs_confirmation')),
  source TEXT DEFAULT '',             -- e.g. 'GRACE MARKS 2025-2026 (ODD SEMESTER).xlsx'
  is_major INTEGER NOT NULL DEFAULT 0, -- 1 = Highlighted in Student Affairs Major Achievements
  photo_url TEXT DEFAULT '',
  created_by TEXT DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_achievements_date ON achievements(achievement_date);

-- 17. Grace Marks Rules (Super Admin / Council Head configurable formula)
CREATE TABLE IF NOT EXISTS grace_rules (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL UNIQUE,          -- e.g. 'event_attend', 'event_organize', 'hackathon_win'
  title TEXT NOT NULL,
  description TEXT DEFAULT '',
  marks REAL NOT NULL DEFAULT 1,
  max_per_sem REAL NOT NULL DEFAULT 10,
  active INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- 18. Grace Marks Awards (Approved / Manual / Auto-calculated student grace marks)
CREATE TABLE IF NOT EXISTS grace_awards (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  roll_number TEXT NOT NULL COLLATE NOCASE,
  student_name TEXT NOT NULL,
  department TEXT DEFAULT '',
  semester_label TEXT NOT NULL,       -- e.g. 'Odd 2026' or 'Even 2026'
  rule_code TEXT DEFAULT 'manual',
  reason TEXT NOT NULL,
  marks REAL NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'approved' CHECK (status IN ('pending', 'approved', 'rejected')),
  awarded_by TEXT DEFAULT '',
  awarded_date TEXT NOT NULL DEFAULT (date('now')),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_grace_awards_sem ON grace_awards(semester_label);
CREATE INDEX IF NOT EXISTS idx_grace_awards_roll ON grace_awards(roll_number);

-- 19. Corrections Log (Audit trail for duplicate decisions, edits, slide point changes)
CREATE TABLE IF NOT EXISTS corrections_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  correction_type TEXT NOT NULL DEFAULT 'Duplicate entry decision',
  related_item TEXT DEFAULT '',
  note TEXT NOT NULL,
  created_by TEXT DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- 20. Reporting Progress Checklist (Student Affairs deliverables tracker)
CREATE TABLE IF NOT EXISTS report_tasks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'Not started' CHECK (status IN ('Not started', 'In progress', 'Ready')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- 21. Club Notifications (Event approval/rejection alerts with review notes)
CREATE TABLE IF NOT EXISTS club_notifications (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  club_id INTEGER NOT NULL,
  event_id INTEGER DEFAULT NULL,
  type TEXT NOT NULL DEFAULT 'info' CHECK (type IN ('approved', 'rejected', 'info')),
  title TEXT NOT NULL,
  message TEXT NOT NULL,
  is_read INTEGER NOT NULL DEFAULT 0,
  created_by TEXT DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (club_id) REFERENCES clubs(id) ON DELETE CASCADE,
  FOREIGN KEY (event_id) REFERENCES events(id) ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS idx_club_notif_club ON club_notifications(club_id, is_read);

-- 22. Student Notifications (Grace marks updates & campus alerts by roll number)
CREATE TABLE IF NOT EXISTS student_notifications (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  roll_number TEXT NOT NULL COLLATE NOCASE,
  student_name TEXT NOT NULL DEFAULT '',
  type TEXT NOT NULL DEFAULT 'grace_awarded',
  title TEXT NOT NULL,
  message TEXT NOT NULL,
  marks REAL NOT NULL DEFAULT 0,
  semester_label TEXT DEFAULT '',
  is_read INTEGER NOT NULL DEFAULT 0,
  created_by TEXT DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_student_notif_roll ON student_notifications(roll_number);

-- 23. Password Reset Tokens (6-digit hashed OTP codes, 15-minute expiry)
CREATE TABLE IF NOT EXISTS password_reset_tokens (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  role TEXT NOT NULL CHECK (role IN ('super_admin', 'club', 'club_member', 'council')),
  account_id INTEGER NOT NULL,
  email TEXT NOT NULL COLLATE NOCASE,
  code_hash TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  used INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_pw_reset_email ON password_reset_tokens(email, used);
