const express = require('express');
const bcrypt = require('bcryptjs');
const db = require('../db/database');
const config = require('../config');
const { requireAuth } = require('../middleware/auth');
const { upload } = require('../middleware/upload');
const { findVenueOverlap } = require('../services/seatAllocator');
const { cloneVenueSeatsToEvent } = require('../db/seed');
const { generateQrToken } = require('../services/qrService');
const { sendBookingConfirmationEmail } = require('../services/emailService');
const { safeCsvCell, sanitizeSafeUrl, normalizeRollNumber, canonicalRollKey } = require('../middleware/security');

const router = express.Router();

// All routes in this module require Club authentication
router.use(requireAuth(['club']));

/**
 * Helper to verify that the authenticated club owns the requested event.
 */
function getOwnedEvent(clubId, eventId) {
  return db.get('SELECT * FROM events WHERE id = ? AND club_id = ?', [Number(eventId), clubId]);
}

/**
 * GET /api/club/profile
 */
router.get('/profile', (req, res) => {
  const club = db.get(
    `SELECT id, name, category, tagline, description, logo_url, faculty_advisor, advisor_email,
            department, contact_phone, meeting_venue, founded_year, instagram_url, website_url,
            contact_email, approved, can_publish_directly, created_at
     FROM clubs WHERE id = ?`,
    [req.auth.id]
  );
  res.json({ club, session: req.auth });
});

/**
 * PUT /api/club/profile
 * Allows club organizers to update all club details, advisor info, links, and logo.
 */
router.put('/profile', upload.single('logo_file'), (req, res) => {
  const club = db.get('SELECT * FROM clubs WHERE id = ?', [req.auth.id]);
  if (!club) return res.status(404).json({ error: 'Club not found.' });

  const {
    name,
    category,
    tagline,
    description,
    logo_url,
    faculty_advisor,
    advisor_email,
    department,
    contact_phone,
    meeting_venue,
    founded_year,
    instagram_url,
    website_url,
  } = req.body || {};

  const nextLogo = req.file
    ? `/uploads/${req.file.filename}`
    : logo_url !== undefined
    ? String(logo_url).trim()
    : club.logo_url;
  const safeCat = config.categories.includes(category) ? category : club.category;

  db.run(
    `UPDATE clubs
     SET name = ?, category = ?, tagline = ?, description = ?, logo_url = ?,
         faculty_advisor = ?, advisor_email = ?, department = ?, contact_phone = ?,
         meeting_venue = ?, founded_year = ?, instagram_url = ?, website_url = ?
     WHERE id = ?`,
    [
      name ? String(name).trim() : club.name,
      safeCat,
      tagline !== undefined ? String(tagline).trim() : club.tagline,
      description !== undefined ? String(description).trim() : club.description,
      nextLogo,
      faculty_advisor !== undefined ? String(faculty_advisor).trim() : club.faculty_advisor,
      advisor_email !== undefined ? String(advisor_email).trim() : club.advisor_email,
      department !== undefined ? String(department).trim() : club.department,
      contact_phone !== undefined ? String(contact_phone).trim() : club.contact_phone,
      meeting_venue !== undefined ? String(meeting_venue).trim() : club.meeting_venue,
      founded_year !== undefined ? String(founded_year).trim() : club.founded_year,
      instagram_url !== undefined ? String(instagram_url).trim() : club.instagram_url,
      website_url !== undefined ? String(website_url).trim() : club.website_url,
      club.id,
    ]
  );

  const updated = db.get(
    `SELECT id, name, category, tagline, description, logo_url, faculty_advisor, advisor_email,
            department, contact_phone, meeting_venue, founded_year, instagram_url, website_url,
            contact_email, approved, can_publish_directly, created_at
     FROM clubs WHERE id = ?`,
    [club.id]
  );
  res.json({ club: updated, message: 'Club profile updated!' });
});

/**
 * GET /api/club/members
 * Lists all club members & team accounts for this club.
 */
router.get('/members', (req, res) => {
  const members = db.all(
    `SELECT id, club_id, name, roll_number, email, phone, designation, department, year, can_login, created_at
     FROM club_members
     WHERE club_id = ?
     ORDER BY can_login DESC, id DESC`,
    [req.auth.id]
  );
  res.json({ members });
});

/**
 * POST /api/club/members
 * Adds a club member and optionally grants them their own Club Portal login (email + password).
 */
router.post('/members', (req, res) => {
  const {
    name,
    roll_number = '',
    email,
    phone = '',
    designation = 'Member',
    department = '',
    year = '',
    can_login = false,
    password = '',
  } = req.body || {};

  if (!name || !email) {
    return res.status(400).json({ error: 'Member name and email are required.' });
  }

  const grantLogin = can_login === true || can_login === 'true' || can_login === '1' || can_login === 1;
  if (grantLogin && String(password).length < 6) {
    return res.status(400).json({ error: 'Password must be at least 6 characters when granting portal login.' });
  }

  const cleanEmail = String(email).trim().toLowerCase();
  const cleanRoll = normalizeRollNumber(roll_number);
  const rollKey = canonicalRollKey(cleanRoll);
  const dupMember = db.get('SELECT id FROM club_members WHERE LOWER(email) = LOWER(?)', [cleanEmail]);
  const dupClub = db.get('SELECT id FROM clubs WHERE LOWER(contact_email) = LOWER(?)', [cleanEmail]);
  if (dupMember || dupClub) {
    return res.status(409).json({ error: `Email "${cleanEmail}" is already used by another club or member.` });
  }
  if (rollKey) {
    const dupRoll = db.get(
      `SELECT id FROM club_members
       WHERE club_id = ?
         AND REPLACE(REPLACE(REPLACE(REPLACE(UPPER(roll_number), '.', ''), '-', ''), '_', ''), ' ', '') = ?`,
      [req.auth.id, rollKey]
    );
    if (dupRoll) {
      return res.status(409).json({ error: `Roll number "${cleanRoll}" is already registered in this club.` });
    }
  }

  const hash = grantLogin ? bcrypt.hashSync(String(password), 10) : null;
  const result = db.run(
    `INSERT INTO club_members
      (club_id, name, roll_number, email, phone, designation, department, year, can_login, password_hash)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      req.auth.id,
      String(name).trim(),
      cleanRoll,
      cleanEmail,
      String(phone).trim(),
      String(designation || 'Member').trim(),
      String(department).trim(),
      String(year).trim(),
      grantLogin ? 1 : 0,
      hash,
    ]
  );

  res.status(201).json({
    id: result.lastInsertRowid,
    message: grantLogin
      ? `Member "${name.trim()}" added with Club Portal login access!`
      : `Member "${name.trim()}" added to club roster.`,
  });
});

/**
 * POST /api/club/members/pass-down
 * Passes a club leadership position (e.g. President, Secretary, Treasurer) from one member to another.
 */
router.post('/members/pass-down', (req, res) => {
  const fromId = Number(req.body?.from_member_id);
  const toId = Number(req.body?.to_member_id);
  const customOutgoing = String(req.body?.outgoing_designation || '').trim();

  if (!fromId || !toId || fromId === toId) {
    return res.status(400).json({ error: 'Please choose two different club members for the handover.' });
  }

  const fromMem = db.get('SELECT * FROM club_members WHERE id = ? AND club_id = ?', [fromId, req.auth.id]);
  const toMem = db.get('SELECT * FROM club_members WHERE id = ? AND club_id = ?', [toId, req.auth.id]);
  if (!fromMem || !toMem) {
    return res.status(404).json({ error: 'One or both selected club members were not found in your club.' });
  }

  const passedRole = fromMem.designation || 'Office Bearer';
  const nextOutgoingRole = customOutgoing || (passedRole.startsWith('Former ') ? passedRole : `Former ${passedRole}`);

  db.transaction((tx) => {
    tx.run('UPDATE club_members SET designation = ? WHERE id = ? AND club_id = ?', [passedRole, toMem.id, req.auth.id]);
    tx.run('UPDATE club_members SET designation = ? WHERE id = ? AND club_id = ?', [nextOutgoingRole, fromMem.id, req.auth.id]);
    tx.run(
      `INSERT INTO corrections_log (correction_type, related_item, note, created_by)
       VALUES ('Club Position Handover', ?, ?, ?)`,
      [
        `${req.auth.name || 'Club'} — ${passedRole}`,
        `Passed "${passedRole}" from ${fromMem.name} (${nextOutgoingRole}) to ${toMem.name}.`,
        req.auth.email || req.auth.name || 'Club',
      ]
    );
  });

  res.json({
    ok: true,
    message: `Passed "${passedRole}" from ${fromMem.name} to ${toMem.name}! (${fromMem.name} is now ${nextOutgoingRole}.)`,
  });
});

/**
 * PATCH /api/club/members/:memberId
 * Toggle portal login access or reset a club member's password.
 */
router.patch('/members/:memberId', (req, res) => {
  const member = db.get('SELECT * FROM club_members WHERE id = ? AND club_id = ?', [
    Number(req.params.memberId),
    req.auth.id,
  ]);
  if (!member) return res.status(404).json({ error: 'Club member not found.' });

  const {
    name,
    roll_number,
    email,
    phone,
    designation,
    department,
    year,
    can_login,
    password,
  } = req.body || {};

  let nextCanLogin = can_login !== undefined ? (can_login ? 1 : 0) : member.can_login;
  let nextHash = member.password_hash;

  const nextName = name !== undefined ? String(name).trim() : member.name;
  if (!nextName) return res.status(400).json({ error: 'Member name cannot be empty.' });

  let nextEmail = member.email;
  if (email !== undefined) {
    const cleanEmail = String(email || '').trim().toLowerCase();
    if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      return res.status(400).json({ error: 'Please enter a valid email address.' });
    }
    const dupMember = db.get('SELECT id FROM club_members WHERE LOWER(email) = LOWER(?) AND id != ?', [cleanEmail, member.id]);
    const dupClub = db.get('SELECT id FROM clubs WHERE LOWER(contact_email) = LOWER(?)', [cleanEmail]);
    if (dupMember || dupClub) {
      return res.status(409).json({ error: `Email "${cleanEmail}" is already used by another club or member.` });
    }
    nextEmail = cleanEmail;
  }

  let nextRoll = member.roll_number;
  if (roll_number !== undefined) {
    const cleanRoll = normalizeRollNumber(roll_number);
    const rollKey = canonicalRollKey(cleanRoll);
    if (rollKey) {
      const dupRoll = db.get(
        `SELECT id FROM club_members
         WHERE club_id = ? AND id != ?
           AND REPLACE(REPLACE(REPLACE(REPLACE(UPPER(roll_number), '.', ''), '-', ''), '_', ''), ' ', '') = ?`,
        [req.auth.id, member.id, rollKey]
      );
      if (dupRoll) {
        return res.status(409).json({ error: `Roll number "${cleanRoll}" is already registered in this club.` });
      }
    }
    nextRoll = cleanRoll;
  }

  const nextDesignation = designation !== undefined ? String(designation).trim() || 'Member' : member.designation;
  const nextDepartment = department !== undefined ? String(department).trim() : member.department;
  const nextYear = year !== undefined ? String(year).trim() : member.year;
  const nextPhone = phone !== undefined ? String(phone).trim() : member.phone;

  if (password) {
    if (String(password).length < 6) {
      return res.status(400).json({ error: 'Password must be at least 6 characters.' });
    }
    nextHash = bcrypt.hashSync(String(password), 10);
    nextCanLogin = 1;
  }

  if (nextCanLogin === 1 && !nextHash) {
    return res.status(400).json({ error: 'Set a password (min 6 chars) to enable login for this member.' });
  }

  db.run(
    `UPDATE club_members
     SET name = ?, roll_number = ?, email = ?, phone = ?, designation = ?, department = ?, year = ?, can_login = ?, password_hash = ?
     WHERE id = ?`,
    [nextName, nextRoll, nextEmail, nextPhone, nextDesignation, nextDepartment, nextYear, nextCanLogin, nextHash, member.id]
  );

  res.json({ ok: true, message: `Updated details for ${nextName}.` });
});

/**
 * DELETE /api/club/members/:memberId
 */
router.delete('/members/:memberId', (req, res) => {
  db.run('DELETE FROM club_members WHERE id = ? AND club_id = ?', [
    Number(req.params.memberId),
    req.auth.id,
  ]);
  res.json({ ok: true });
});

/**
 * GET /api/club/advisors
 * Lists all faculty advisors for this club.
 */
router.get('/advisors', (req, res) => {
  const advisors = db.all(
    `SELECT id, club_id, name, designation, department, email, phone, created_at
     FROM club_advisors
     WHERE club_id = ?
     ORDER BY id ASC`,
    [req.auth.id]
  );
  res.json({ advisors });
});

/**
 * POST /api/club/advisors
 * Adds a faculty advisor / co-advisor / mentor to this club.
 */
router.post('/advisors', (req, res) => {
  const { name, designation = 'Faculty Advisor', department = '', email = '', phone = '' } = req.body || {};
  if (!name || !String(name).trim()) {
    return res.status(400).json({ error: 'Advisor name is required.' });
  }
  const result = db.run(
    `INSERT INTO club_advisors (club_id, name, designation, department, email, phone)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [
      req.auth.id,
      String(name).trim(),
      String(designation || 'Faculty Advisor').trim(),
      String(department).trim(),
      String(email).trim().toLowerCase(),
      String(phone).trim(),
    ]
  );
  res.status(201).json({
    id: result.lastInsertRowid,
    message: `Added advisor "${String(name).trim()}".`,
  });
});

/**
 * DELETE /api/club/advisors/:advisorId
 */
router.delete('/advisors/:advisorId', (req, res) => {
  db.run('DELETE FROM club_advisors WHERE id = ? AND club_id = ?', [
    Number(req.params.advisorId),
    req.auth.id,
  ]);
  res.json({ ok: true });
});

/**
 * GET /api/club/venues
 * Reusable venue templates available for event scheduling.
 */
router.get('/venues', (_req, res) => {
  const venues = db.all(
    `SELECT id, name, location, capacity, layout_image, rows, seats_per_row, gender_split_default
     FROM venues ORDER BY name ASC`
  );
  res.json({ venues });
});

/**
 * GET /api/club/venues/:id/seats
 * Returns a venue's master seat grid so a club can exclude specific seats when creating an event.
 */
router.get('/venues/:id/seats', (req, res) => {
  const venue = db.get('SELECT * FROM venues WHERE id = ?', [Number(req.params.id)]);
  if (!venue) return res.status(404).json({ error: 'Venue not found.' });
  const seats = db.all(
    `SELECT id, row_label, seat_number, label, zone, status
     FROM seats
     WHERE venue_id = ?
     ORDER BY LENGTH(row_label) ASC, row_label ASC, seat_number ASC`,
    [venue.id]
  );
  res.json({ venue, seats });
});

/**
 * GET /api/club/events
 * Lists only events owned by the logged-in club.
 */
/**
 * GET /api/club/notifications
 * Returns event approval / rejection notifications for the logged-in club.
 */
router.get('/notifications', (req, res) => {
  const notifications = db.all(
    `SELECT * FROM club_notifications WHERE club_id = ? ORDER BY id DESC LIMIT 50`,
    [req.auth.id]
  );
  const unreadCount = notifications.filter((n) => !n.is_read).length;
  res.json({ notifications, unread_count: unreadCount });
});

/**
 * POST /api/club/notifications/read
 * Marks all notifications for the logged-in club as read.
 */
router.post('/notifications/read', (req, res) => {
  db.run('UPDATE club_notifications SET is_read = 1 WHERE club_id = ? AND is_read = 0', [req.auth.id]);
  res.json({ ok: true });
});

router.get('/events', (req, res) => {
  const events = db.all(
    `SELECT
       e.*,
       v.name AS venue_name,
       v.location AS venue_location,
       (SELECT COUNT(*) FROM tickets t WHERE t.event_id = e.id AND t.status != 'cancelled') AS booked_count,
       (SELECT COUNT(*) FROM tickets t WHERE t.event_id = e.id AND t.status = 'checked_in') AS checked_in_count,
       (SELECT COUNT(*) FROM event_scanners s WHERE s.event_id = e.id AND s.active = 1) AS scanner_count
     FROM events e
     JOIN venues v ON v.id = e.venue_id
     WHERE e.club_id = ?
     ORDER BY e.event_date DESC, e.start_time DESC`,
    [req.auth.id]
  );
  res.json({ events });
});

/**
 * POST /api/club/events
 * Creates a new event, validates venue double-booking server-side,
 * and clones venue seats into `event_seats`.
 */
router.post('/events', upload.single('banner_file'), (req, res) => {
  const club = db.get('SELECT * FROM clubs WHERE id = ?', [req.auth.id]);
  if (!club) return res.status(404).json({ error: 'Club account not found.' });

  const {
    title,
    category,
    description,
    venue_id,
    event_date,
    start_time,
    end_time,
    capacity,
    allocation_mode = 'next_available',
    seating_policy,
    allow_group_booking = '0',
    max_group_size = '4',
    is_paid = '0',
    ticket_price = '0',
    banner_url = '',
    status: requestedStatus,
    entry_mode,
    requires_qr = '1',
    requires_seating = '1',
    unlimited_capacity = '0',
    allowed_years = '',
    compulsory_mode = 'optional',
    is_compulsory = '0',
    compulsory_for = '',
    excluded_seat_ids = '[]',
    seat_overrides = '{}',
    organizer_member_ids = '[]',
  } = req.body || {};

  if (!title || !venue_id || !event_date || !start_time || !end_time) {
    return res.status(400).json({
      error: 'Title, venue, event date, start time, and end time are required.',
    });
  }

  const catLower = String(category || '').trim().toLowerCase();
  if (catLower === 'fest' || catLower === 'celebration') {
    return res.status(403).json({
      error: 'Fest and Festival Celebration events can only be posted by the Student Council.',
    });
  }

  if (start_time >= end_time) {
    return res.status(400).json({ error: 'End time must be after start time.' });
  }

  const venue = db.get('SELECT * FROM venues WHERE id = ?', [Number(venue_id)]);
  if (!venue) {
    return res.status(404).json({ error: 'Selected venue does not exist.' });
  }

  // Server-side venue double-booking prevention
  const overlap = findVenueOverlap(db, {
    venueId: venue.id,
    eventDate: event_date,
    startTime: start_time,
    endTime: end_time,
  });
  if (overlap) {
    return res.status(409).json({
      error: `Venue "${venue.name}" is already booked on ${event_date} from ${overlap.start_time} to ${overlap.end_time} ("${overlap.title}"). Choose another time slot or venue.`,
    });
  }

  // Parse per-event seat overrides (zone: male/female/vip/faculty/general, status: disabled/available)
  let overridesMap = {};
  try {
    overridesMap = typeof seat_overrides === 'object' ? seat_overrides : JSON.parse(seat_overrides || '{}');
  } catch (_) {
    overridesMap = {};
  }

  // Backward-compatible excluded_seat_ids support
  let excludedIds = [];
  try {
    const parsed = Array.isArray(excluded_seat_ids) ? excluded_seat_ids : JSON.parse(excluded_seat_ids || '[]');
    if (Array.isArray(parsed)) {
      excludedIds = parsed.map((id) => Number(id)).filter((n) => Number.isFinite(n) && n > 0);
    }
  } catch (_) {
    excludedIds = [];
  }
  for (const id of excludedIds) {
    overridesMap[id] = { ...(overridesMap[id] || {}), status: 'disabled' };
  }

  const requiresQrFlag =
    entry_mode === 'open_entry'
      ? 0
      : entry_mode === 'qr_seated' || entry_mode === 'qr_unseated'
      ? 1
      : requires_qr === false || requires_qr === 'false' || requires_qr === '0' || requires_qr === 0
      ? 0
      : 1;
  const requiresSeatingFlag =
    !requiresQrFlag || entry_mode === 'qr_unseated'
      ? 0
      : entry_mode === 'qr_seated'
      ? 1
      : requires_seating === false || requires_seating === 'false' || requires_seating === '0' || requires_seating === 0
      ? 0
      : 1;

  const unlimitedFlag =
    !requiresSeatingFlag &&
    (unlimited_capacity === true || unlimited_capacity === 'true' || unlimited_capacity === '1' || unlimited_capacity === 'on' || unlimited_capacity === 1)
      ? 1
      : 0;

  // Parse eligible years restriction (empty = open to all years)
  const VALID_YEARS = ['1st Year', '2nd Year', '3rd Year', '4th Year', 'PG'];
  let parsedYears = [];
  if (Array.isArray(allowed_years)) {
    parsedYears = allowed_years;
  } else if (typeof allowed_years === 'string' && allowed_years.trim()) {
    try {
      const maybeJson = JSON.parse(allowed_years);
      parsedYears = Array.isArray(maybeJson) ? maybeJson : allowed_years.split(',');
    } catch (_) {
      parsedYears = allowed_years.split(',');
    }
  }
  const cleanYears = Array.from(
    new Set(parsedYears.map((y) => String(y).trim()).filter((y) => VALID_YEARS.includes(y)))
  );
  const allowedYearsStr = cleanYears.length > 0 && cleanYears.length < VALID_YEARS.length ? cleanYears.join(',') : '';

  const compulsoryFlag =
    compulsory_mode === 'all' ||
    compulsory_mode === 'selected' ||
    is_compulsory === true ||
    is_compulsory === 'true' ||
    is_compulsory === '1' ||
    is_compulsory === 1
      ? 1
      : 0;
  const compulsoryForStr = !compulsoryFlag
    ? ''
    : compulsory_mode === 'all'
    ? 'All Students'
    : String(compulsory_for || '').trim() || (allowedYearsStr ? allowedYearsStr.replace(/,/g, ', ') : 'Selected Students');

  // Determine active student-bookable seats in venue (excluding disabled, faculty, and VIP seats)
  const activeVenueSeats = db.all(
    `SELECT id, zone FROM seats WHERE venue_id = ? AND status = 'active'`,
    [venue.id]
  );
  const availableCount = activeVenueSeats.filter((s) => {
    const ov = overridesMap[s.id];
    if (ov?.status === 'disabled') return false;
    const effectiveZone = ov?.zone || s.zone;
    if (effectiveZone === 'faculty' || effectiveZone === 'vip') return false;
    return true;
  }).length;
  if (requiresSeatingFlag && availableCount < 1) {
    return res.status(400).json({ error: 'At least 1 student seat must remain available for this event.' });
  }
  const finalCapacity = unlimitedFlag
    ? 0
    : requiresSeatingFlag
    ? Math.min(Math.max(1, Number(capacity) || availableCount), availableCount)
    : Math.min(10000, Math.max(1, Number(capacity) || venue.capacity || 200));

  // Determine event status based on club approval & direct-publish permission
  const settings = db.getSettings();
  let finalStatus = 'pending';
  if (requestedStatus === 'draft') {
    finalStatus = 'draft';
  } else if (club.approved) {
    const requireMod = settings.require_event_approval === 'true';
    finalStatus = club.can_publish_directly && !requireMod ? 'published' : 'pending';
  } else {
    // Unapproved clubs cannot publish directly
    finalStatus = 'pending';
  }

  const finalSeatingPolicy = ['mixed', 'gender_split_lr', 'venue_zones'].includes(seating_policy)
    ? seating_policy
    : venue.gender_split_default || 'mixed';
  const finalAllocMode = ['next_available', 'designated'].includes(allocation_mode)
    ? allocation_mode
    : 'next_available';
  const safeCategory = config.categories.includes(category) ? category : club.category || 'Tech';
  const banner = req.file ? `/uploads/${req.file.filename}` : sanitizeSafeUrl(banner_url);
  const groupAllowed = allow_group_booking === true || allow_group_booking === 'true' || allow_group_booking === '1' ? 1 : 0;
  const paidFlag = is_paid === true || is_paid === 'true' || is_paid === '1' ? 1 : 0;

  const createdId = db.transaction((tx) => {
    const result = tx.run(
      `INSERT INTO events
        (club_id, venue_id, title, category, description, banner, event_date, start_time, end_time,
         status, capacity, allocation_mode, seating_policy, allow_group_booking, max_group_size,
         is_paid, ticket_price, currency, requires_qr, requires_seating, unlimited_capacity, allowed_years, is_compulsory, compulsory_for)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'INR', ?, ?, ?, ?, ?, ?)`,
      [
        club.id,
        venue.id,
        title.trim(),
        safeCategory,
        (description || '').trim(),
        banner,
        event_date,
        start_time,
        end_time,
        finalStatus,
        finalCapacity,
        finalAllocMode,
        finalSeatingPolicy,
        requiresQrFlag ? groupAllowed : 0,
        Math.min(10, Math.max(1, Number(max_group_size) || 4)),
        requiresQrFlag ? paidFlag : 0,
        requiresQrFlag && paidFlag ? Math.max(0, Number(ticket_price) || 0) : 0,
        requiresQrFlag,
        requiresSeatingFlag,
        unlimitedFlag,
        allowedYearsStr,
        compulsoryFlag,
        compulsoryForStr,
      ]
    );
    const eventId = result.lastInsertRowid;
    if (requiresSeatingFlag) {
      cloneVenueSeatsToEvent(tx, eventId, venue.id, finalSeatingPolicy);
      for (const [rawId, ov] of Object.entries(overridesMap)) {
        const seatId = Number(rawId);
        if (!seatId || !ov) continue;
        if (ov.status === 'disabled') {
          tx.run(`UPDATE event_seats SET status = 'disabled' WHERE event_id = ? AND seat_id = ?`, [eventId, seatId]);
        } else if (ov.zone && ['general', 'male', 'female', 'vip', 'faculty'].includes(ov.zone)) {
          tx.run(`UPDATE event_seats SET zone = ?, status = 'available' WHERE event_id = ? AND seat_id = ?`, [
            ov.zone,
            eventId,
            seatId,
          ]);
        }
      }
    }

    // Attach selected club members involved in this event
    let orgIds = [];
    try {
      const parsedOrgs = Array.isArray(organizer_member_ids)
        ? organizer_member_ids
        : JSON.parse(organizer_member_ids || '[]');
      if (Array.isArray(parsedOrgs)) {
        orgIds = parsedOrgs.map((id) => Number(id)).filter((n) => Number.isFinite(n) && n > 0);
      }
    } catch (_) {
      orgIds = [];
    }
    for (const memberId of orgIds) {
      const m = tx.get('SELECT id, designation FROM club_members WHERE id = ? AND club_id = ?', [memberId, club.id]);
      if (m) {
        tx.run(
          `INSERT OR IGNORE INTO event_organizers (event_id, club_member_id, role_in_event) VALUES (?, ?, ?)`,
          [eventId, m.id, m.designation || 'Organizer']
        );
      }
    }
    return eventId;
  });

  const event = db.get('SELECT * FROM events WHERE id = ?', [createdId]);
  const io = req.app.get('io');
  if (io && finalStatus === 'published') {
    io.emit('events:changed', {
      eventId: createdId,
      status: 'published',
      type: 'published',
      event: {
        id: event.id,
        title: event.title,
        category: event.category,
        event_date: event.event_date,
        club_name: club.name,
        requires_qr: event.requires_qr,
        is_compulsory: event.is_compulsory,
        compulsory_for: event.compulsory_for,
      },
    });
  }
  res.status(201).json({
    event,
    message:
      finalStatus === 'published'
        ? 'Event created and published live!'
        : !club.approved
        ? 'Event saved as pending. Your club must be approved by the Super Admin before publishing.'
        : 'Event submitted for Super Admin review.',
  });
});

/**
 * PATCH /api/club/events/:id
 * Update event properties (re-check mode, status, seating policy, group booking, etc.)
 */
router.patch('/events/:id', (req, res) => {
  const event = getOwnedEvent(req.auth.id, req.params.id);
  if (!event) {
    return res.status(404).json({ error: 'Event not found or not owned by your club.' });
  }

  const club = db.get('SELECT * FROM clubs WHERE id = ?', [req.auth.id]);
  const {
    title,
    description,
    status,
    recheck_mode,
    recheck_window_label,
    allow_group_booking,
    max_group_size,
    seating_policy,
  } = req.body || {};

  let nextStatus = event.status;
  if (status && ['draft', 'pending', 'published', 'cancelled'].includes(status)) {
    if (status === 'published' && event.status !== 'published') {
      const settings = db.getSettings();
      if (!club.approved || !club.can_publish_directly || settings.require_event_approval === 'true') {
        return res.status(403).json({
          error: 'Events require Super Admin / Student Council Head approval before publishing.',
        });
      }
    }
    nextStatus = status;
  }

  const nextRecheck =
    recheck_mode !== undefined ? (recheck_mode ? 1 : 0) : event.recheck_mode;
  const nextGroup =
    allow_group_booking !== undefined ? (allow_group_booking ? 1 : 0) : event.allow_group_booking;
  const nextPolicy =
    seating_policy && ['mixed', 'gender_split_lr', 'venue_zones'].includes(seating_policy)
      ? seating_policy
      : event.seating_policy;

  db.run(
    `UPDATE events
     SET title = ?, description = ?, status = ?, recheck_mode = ?, recheck_window_label = ?,
         allow_group_booking = ?, max_group_size = ?, seating_policy = ?, updated_at = datetime('now')
     WHERE id = ?`,
    [
      title !== undefined ? String(title).trim() : event.title,
      description !== undefined ? String(description).trim() : event.description,
      nextStatus,
      nextRecheck,
      recheck_window_label !== undefined ? String(recheck_window_label).trim() : event.recheck_window_label,
      nextGroup,
      max_group_size !== undefined ? Math.min(10, Math.max(1, Number(max_group_size) || 4)) : event.max_group_size,
      nextPolicy,
      event.id,
    ]
  );

  // If seating policy changed and no one is checked in yet, refresh seat zones
  if (nextPolicy !== event.seating_policy) {
    const venue = db.get('SELECT seats_per_row FROM venues WHERE id = ?', [event.venue_id]);
    const half = Math.ceil((venue?.seats_per_row || 12) / 2);
    if (nextPolicy === 'gender_split_lr') {
      db.run(
        `UPDATE event_seats SET zone = CASE WHEN seat_number <= ? THEN 'male' ELSE 'female' END
         WHERE event_id = ? AND status = 'available'`,
        [half, event.id]
      );
    } else if (nextPolicy === 'mixed') {
      db.run(
        `UPDATE event_seats SET zone = 'general' WHERE event_id = ? AND status = 'available' AND zone != 'vip'`,
        [event.id]
      );
    }
  }

  const io = req.app.get('io');
  if (io) {
    io.to(`event:${event.id}`).emit('event:updated', { eventId: event.id, type: 'settings' });
    io.emit('events:changed', { eventId: event.id, status: nextStatus });
  }

  const updated = db.get('SELECT * FROM events WHERE id = ?', [event.id]);
  res.json({ event: updated });
});

/**
 * DELETE /api/club/events/:id
 * Permanently removes an event owned by this club and notifies Super Admin.
 */
router.delete('/events/:id', (req, res) => {
  const event = getOwnedEvent(req.auth.id, req.params.id);
  if (!event) return res.status(404).json({ error: 'Event not found.' });

  const club = db.get('SELECT name FROM clubs WHERE id = ?', [req.auth.id]);
  const clubName = club?.name || req.auth.name || 'Club';
  const bookedCount =
    db.get(`SELECT COUNT(*) AS cnt FROM tickets WHERE event_id = ? AND status != 'cancelled'`, [event.id])?.cnt || 0;

  db.run('DELETE FROM events WHERE id = ? AND club_id = ?', [event.id, req.auth.id]);

  const notifTitle = `Event Removed: ${event.title}`;
  const notifMsg = `${clubName} permanently removed "${event.title}" (${event.event_date}${bookedCount > 0 ? `, ${bookedCount} active ticket(s)` : ''}).`;
  const nRes = db.run(
    `INSERT INTO admin_notifications (type, title, message, club_id, event_id) VALUES ('event_deleted', ?, ?, ?, ?)`,
    [notifTitle, notifMsg, req.auth.id, event.id]
  );

  const io = req.app.get('io');
  if (io) {
    io.emit('events:changed', { eventId: event.id, type: 'deleted' });
    io.emit('admin:notification', {
      id: nRes.lastInsertRowid,
      type: 'event_deleted',
      title: notifTitle,
      message: notifMsg,
      club_id: req.auth.id,
      event_id: event.id,
      created_at: new Date().toISOString(),
    });
  }

  res.json({
    ok: true,
    message: `Removed event "${event.title}" and notified Super Admin.`,
  });
});

/**
 * PATCH /api/club/events/:id/seating
 * Allows a club to update the seating plan (policy, allocation mode, seat zones, or disabled seats)
 * even after an event is posted/published. Already booked/checked-in seats are strictly protected.
 * Always creates a Super Admin notification so Super Admin is alerted immediately.
 */
router.patch('/events/:id/seating', (req, res) => {
  const event = getOwnedEvent(req.auth.id, req.params.id);
  if (!event) return res.status(404).json({ error: 'Event not found.' });

  const { seating_policy, allocation_mode, seat_overrides = {}, enable_seating = false } = req.body || {};
  const nextPolicy = ['mixed', 'gender_split_lr', 'venue_zones'].includes(seating_policy)
    ? seating_policy
    : event.seating_policy;
  const nextAlloc = ['next_available', 'designated'].includes(allocation_mode)
    ? allocation_mode
    : event.allocation_mode;

  const existingSeatCount =
    db.get('SELECT COUNT(*) AS cnt FROM event_seats WHERE event_id = ?', [event.id])?.cnt || 0;
  const shouldEnableSeating = Boolean(enable_seating) || event.requires_seating === 0 || existingSeatCount === 0;

  const overridesObj = seat_overrides && typeof seat_overrides === 'object' ? seat_overrides : {};
  let updatedSeatCount = 0;
  let skippedBookedCount = 0;
  let clonedFromVenue = false;

  db.transaction((tx) => {
    // 1. Update event policy, allocation mode, and enable seating if needed
    tx.run(
      `UPDATE events
       SET requires_seating = 1, seating_policy = ?, allocation_mode = ?, updated_at = datetime('now')
       WHERE id = ?`,
      [nextPolicy, nextAlloc, event.id]
    );

    // 1b. If this event had no seat map cloned yet (e.g. created as Unseated), clone the venue's master seat grid now!
    if (shouldEnableSeating && existingSeatCount === 0) {
      cloneVenueSeatsToEvent(tx, event.id, event.venue_id, nextPolicy);
      clonedFromVenue = true;
    }

    // 2. If policy changed on an existing seat map, refresh available seats to match new policy
    if (!clonedFromVenue && nextPolicy !== event.seating_policy) {
      const venue = tx.get('SELECT seats_per_row FROM venues WHERE id = ?', [event.venue_id]);
      const half = Math.ceil((venue?.seats_per_row || 12) / 2);
      if (nextPolicy === 'gender_split_lr') {
        tx.run(
          `UPDATE event_seats SET zone = CASE WHEN seat_number <= ? THEN 'male' ELSE 'female' END
           WHERE event_id = ? AND status = 'available' AND zone NOT IN ('vip', 'faculty')`,
          [half, event.id]
        );
      } else if (nextPolicy === 'mixed') {
        tx.run(
          `UPDATE event_seats SET zone = 'general'
           WHERE event_id = ? AND status = 'available' AND zone NOT IN ('vip', 'faculty')`,
          [event.id]
        );
      }
    }

    // 3. Apply per-seat overrides (strictly protecting booked/checked-in seats)
    for (const [rawId, ov] of Object.entries(overridesObj)) {
      const esId = Number(rawId);
      if (!esId || !ov) continue;
      const seatRow = tx.get('SELECT id, status FROM event_seats WHERE id = ? AND event_id = ?', [esId, event.id]);
      if (!seatRow) continue;
      if (seatRow.status === 'booked' || seatRow.status === 'checked_in') {
        skippedBookedCount += 1;
        continue;
      }
      if (ov.status === 'disabled') {
        tx.run(`UPDATE event_seats SET status = 'disabled' WHERE id = ?`, [esId]);
        updatedSeatCount += 1;
      } else if (ov.zone && ['general', 'male', 'female', 'vip', 'faculty'].includes(ov.zone)) {
        tx.run(`UPDATE event_seats SET zone = ?, status = 'available' WHERE id = ?`, [ov.zone, esId]);
        updatedSeatCount += 1;
      }
    }

    // 4. Sync event capacity to active student-bookable seats (excluding disabled, faculty, and VIP seats; never below already-booked count)
    const activeSeats = tx.get(
      `SELECT COUNT(*) AS cnt FROM event_seats
       WHERE event_id = ? AND status != 'disabled' AND zone NOT IN ('faculty', 'vip')`,
      [event.id]
    )?.cnt || 0;
    const bookedCount = tx.get(
      `SELECT COUNT(*) AS cnt FROM tickets WHERE event_id = ? AND status != 'cancelled'`,
      [event.id]
    )?.cnt || 0;
    const nextCapacity = Math.max(bookedCount, activeSeats);
    if (!event.unlimited_capacity && nextCapacity !== event.capacity) {
      tx.run('UPDATE events SET capacity = ? WHERE id = ?', [nextCapacity, event.id]);
    }
  });

  // 5. Notify Super Admin about the seating plan update
  const club = db.get('SELECT name FROM clubs WHERE id = ?', [req.auth.id]);
  const clubName = club?.name || req.auth.name || 'Club';
  const changeParts = [];
  if (nextPolicy !== event.seating_policy) changeParts.push(`policy changed to "${nextPolicy}"`);
  if (nextAlloc !== event.allocation_mode) changeParts.push(`allocation changed to "${nextAlloc}"`);
  if (updatedSeatCount > 0) changeParts.push(`${updatedSeatCount} seat(s) updated`);
  const summary = changeParts.length ? changeParts.join(', ') : 'seating layout refreshed';

  const notifTitle = `Seating Plan Updated: ${event.title}`;
  const notifMsg = `${clubName} updated the seating plan for "${event.title}" (${event.status}) — ${summary}.`;

  const nRes = db.run(
    `INSERT INTO admin_notifications (type, title, message, club_id, event_id) VALUES ('seating_updated', ?, ?, ?, ?)`,
    [notifTitle, notifMsg, req.auth.id, event.id]
  );

  const io = req.app.get('io');
  if (io) {
    io.to(`event:${event.id}`).emit('event:updated', { eventId: event.id, type: 'seating_updated' });
    io.emit('events:changed', { eventId: event.id, type: 'seating_updated' });
    io.emit('admin:notification', {
      id: nRes.lastInsertRowid,
      type: 'seating_updated',
      title: notifTitle,
      message: notifMsg,
      club_id: req.auth.id,
      event_id: event.id,
      created_at: new Date().toISOString(),
    });
  }

  const updated = db.get('SELECT * FROM events WHERE id = ?', [event.id]);
  res.json({
    ok: true,
    event: updated,
    updated_seats: updatedSeatCount,
    skipped_booked_seats: skippedBookedCount,
    message: `Seating plan updated (${summary}) and Super Admin has been notified!`,
  });
});

/**
 * DELETE /api/club/events/:id/tickets/cancelled
 * Removes all cancelled ticket rows for an event owned by this club (active/checked-in tickets untouched).
 */
router.delete('/events/:id/tickets/cancelled', (req, res) => {
  const event = getOwnedEvent(req.auth.id, req.params.id);
  if (!event) return res.status(404).json({ error: 'Event not found.' });

  const countRow = db.get(
    `SELECT COUNT(*) AS cnt FROM tickets WHERE event_id = ? AND status = 'cancelled'`,
    [event.id]
  );
  const removed = countRow ? countRow.cnt : 0;
  db.run(`DELETE FROM tickets WHERE event_id = ? AND status = 'cancelled'`, [event.id]);

  res.json({
    ok: true,
    removed,
    message: removed > 0 ? `Removed ${removed} cancelled ticket record(s).` : 'No cancelled tickets to remove.',
  });
});

/**
 * DELETE /api/club/events/:id/tickets/:ticketId
 * Permanently removes a cancelled or checked-in ticket record from an event owned by this club
 * (Club President / official club account only; Door Scanners cannot call this).
 * If the student had checked in, their assigned seat is freed back to available.
 */
router.delete('/events/:id/tickets/:ticketId', (req, res) => {
  const event = getOwnedEvent(req.auth.id, req.params.id);
  if (!event) return res.status(404).json({ error: 'Event not found.' });

  const ticket = db.get(
    `SELECT t.id, t.status, t.assigned_seat_id, t.seat_label, t.roll_number, u.name AS student_name
     FROM tickets t
     LEFT JOIN users u ON u.id = t.user_id
     WHERE t.id = ? AND t.event_id = ?`,
    [Number(req.params.ticketId), event.id]
  );
  if (!ticket) return res.status(404).json({ error: 'Ticket record not found.' });
  if (ticket.status !== 'cancelled' && ticket.status !== 'checked_in') {
    return res.status(400).json({ error: 'Only cancelled or checked-in attendees can be removed here.' });
  }

  db.transaction((tx) => {
    if (ticket.assigned_seat_id) {
      tx.run(`UPDATE event_seats SET status = 'available' WHERE id = ? AND event_id = ?`, [
        ticket.assigned_seat_id,
        event.id,
      ]);
    }
    tx.run('DELETE FROM tickets WHERE id = ? AND event_id = ?', [ticket.id, event.id]);
    if (ticket.status === 'checked_in') {
      tx.run(
        `INSERT INTO corrections_log (correction_type, related_item, note, created_by)
         VALUES ('Checked-In Attendee Removed', ?, ?, ?)`,
        [
          `${event.title} — ${ticket.roll_number}`,
          `Removed checked-in attendee ${ticket.student_name || ticket.roll_number}${ticket.seat_label ? ` (freed seat ${ticket.seat_label})` : ''}.`,
          req.auth.email || req.auth.name || 'Club',
        ]
      );
    }
  });

  const io = req.app.get('io');
  if (io) {
    io.to(`event:${event.id}`).emit('event:updated', { eventId: event.id, type: 'attendee_removed' });
    io.emit('events:changed', { eventId: event.id, type: 'attendee_removed' });
  }

  res.json({
    ok: true,
    message:
      ticket.status === 'checked_in'
        ? `Removed checked-in attendee ${ticket.student_name || ticket.roll_number}${ticket.seat_label ? ` and freed seat ${ticket.seat_label}` : ''}.`
        : 'Cancelled ticket record removed.',
  });
});

/**
 * GET /api/club/events/:id/dashboard
 * Full live analytics, color-coded seat grid with per-seat attendee details, and ticket list.
 */
router.get('/events/:id/dashboard', (req, res) => {
  const event = db.get(
    `SELECT e.*, v.name AS venue_name, v.location AS venue_location, v.layout_image AS venue_layout_image,
            v.rows AS venue_rows, v.seats_per_row AS venue_seats_per_row, v.default_layout AS venue_default_layout
     FROM events e
     JOIN venues v ON v.id = e.venue_id
     WHERE e.id = ? AND e.club_id = ?`,
    [Number(req.params.id), req.auth.id]
  );

  if (!event) {
    return res.status(404).json({ error: 'Event not found or not owned by your club.' });
  }

  const seats = db.all(
    `SELECT
       es.id, es.row_label, es.seat_number, es.label, es.zone, es.status,
       t.id AS ticket_id, t.qr_token, t.roll_number, t.email, t.gender, t.checked_in_at, t.group_code,
       u.name AS attendee_name, u.department, u.section, u.year, u.phone
     FROM event_seats es
     LEFT JOIN tickets t ON t.assigned_seat_id = es.id AND t.status != 'cancelled'
     LEFT JOIN users u ON u.id = t.user_id
     WHERE es.event_id = ?
     ORDER BY LENGTH(es.row_label) ASC, es.row_label ASC, es.seat_number ASC`,
    [event.id]
  );

  const tickets = db.all(
    `SELECT
       t.*, u.name AS attendee_name, u.department, u.section, u.year, u.phone,
       (SELECT COUNT(*) FROM recheck_logs rl WHERE rl.ticket_id = t.id) AS recheck_count
     FROM tickets t
     JOIN users u ON u.id = t.user_id
     WHERE t.event_id = ?
     ORDER BY t.booked_at DESC`,
    [event.id]
  );

  const activeTickets = tickets.filter((t) => t.status !== 'cancelled');
  const checkedIn = activeTickets.filter((t) => t.status === 'checked_in');
  const pendingScan = activeTickets.filter((t) => t.status === 'booked');

  const stats = {
    total_seats: event.capacity,
    booked: activeTickets.length,
    checked_in: checkedIn.length,
    pending_scan: pendingScan.length,
    remaining: Math.max(0, event.capacity - activeTickets.length),
    cancelled: tickets.length - activeTickets.length,
    recheck_scans: db.get('SELECT COUNT(*) AS cnt FROM recheck_logs WHERE event_id = ?', [event.id])?.cnt || 0,
  };

  const organizers = db.all(
    `SELECT eo.id, eo.role_in_event, eo.club_member_id,
            m.name, m.roll_number, m.designation, m.email, m.phone, m.department, m.year
     FROM event_organizers eo
     JOIN club_members m ON m.id = eo.club_member_id
     WHERE eo.event_id = ?
     ORDER BY eo.id ASC`,
    [event.id]
  );

  res.json({ event, stats, seats, tickets, organizers });
});

/**
 * POST /api/club/events/:id/organizers
 * Assigns a club member to this event's organizing team with a specific role.
 */
router.post('/events/:id/organizers', (req, res) => {
  const event = getOwnedEvent(req.auth.id, req.params.id);
  if (!event) return res.status(404).json({ error: 'Event not found.' });

  const { club_member_id, role_in_event = 'Organizer' } = req.body || {};
  const member = db.get('SELECT * FROM club_members WHERE id = ? AND club_id = ?', [
    Number(club_member_id),
    req.auth.id,
  ]);
  if (!member) return res.status(404).json({ error: 'Club member not found.' });

  const existing = db.get(
    'SELECT id FROM event_organizers WHERE event_id = ? AND club_member_id = ?',
    [event.id, member.id]
  );
  if (existing) {
    db.run('UPDATE event_organizers SET role_in_event = ? WHERE id = ?', [
      String(role_in_event || 'Organizer').trim(),
      existing.id,
    ]);
    return res.json({ ok: true, message: `Updated ${member.name}'s role in this event.` });
  }

  db.run(
    `INSERT INTO event_organizers (event_id, club_member_id, role_in_event) VALUES (?, ?, ?)`,
    [event.id, member.id, String(role_in_event || 'Organizer').trim()]
  );
  res.status(201).json({ ok: true, message: `Added ${member.name} to this event's team.` });
});

/**
 * DELETE /api/club/events/:id/organizers/:orgId
 */
router.delete('/events/:id/organizers/:orgId', (req, res) => {
  const event = getOwnedEvent(req.auth.id, req.params.id);
  if (!event) return res.status(404).json({ error: 'Event not found.' });

  db.run('DELETE FROM event_organizers WHERE id = ? AND event_id = ?', [
    Number(req.params.orgId),
    event.id,
  ]);
  res.json({ ok: true });
});

/**
 * GET /api/club/events/:id/scanners
 * Lists event-scoped door scanner accounts for this event.
 */
router.get('/events/:id/scanners', (req, res) => {
  const event = getOwnedEvent(req.auth.id, req.params.id);
  if (!event) return res.status(404).json({ error: 'Event not found.' });

  const scanners = db.all(
    `SELECT id, event_id, name, username, active, created_at
     FROM event_scanners
     WHERE event_id = ? AND club_id = ?
     ORDER BY created_at DESC`,
    [event.id, req.auth.id]
  );
  res.json({ scanners });
});

/**
 * POST /api/club/events/:id/scanners
 * Creates a dedicated door-scanner login locked strictly to this event.
 */
router.post('/events/:id/scanners', (req, res) => {
  const event = getOwnedEvent(req.auth.id, req.params.id);
  if (!event) return res.status(404).json({ error: 'Event not found.' });

  const { name, username, password } = req.body || {};
  if (!name || !username || !password) {
    return res.status(400).json({ error: 'Scanner name, username, and password are required.' });
  }
  if (password.length < 4) {
    return res.status(400).json({ error: 'Scanner password/PIN must be at least 4 characters.' });
  }

  const cleanUser = String(username).trim().toLowerCase().replace(/\s+/g, '_');
  const existing = db.get('SELECT id FROM event_scanners WHERE username = ?', [cleanUser]);
  if (existing) {
    return res.status(409).json({ error: `Username "${cleanUser}" is already in use.` });
  }

  const hash = bcrypt.hashSync(password, 10);
  const result = db.run(
    `INSERT INTO event_scanners (event_id, club_id, name, username, password_hash, active)
     VALUES (?, ?, ?, ?, ?, 1)`,
    [event.id, req.auth.id, String(name).trim(), cleanUser, hash]
  );

  res.status(201).json({
    scanner: {
      id: result.lastInsertRowid,
      event_id: event.id,
      name: String(name).trim(),
      username: cleanUser,
      active: 1,
    },
  });
});

/**
 * DELETE /api/club/events/:id/scanners/:scannerId
 */
router.delete('/events/:id/scanners/:scannerId', (req, res) => {
  const event = getOwnedEvent(req.auth.id, req.params.id);
  if (!event) return res.status(404).json({ error: 'Event not found.' });

  db.run('DELETE FROM event_scanners WHERE id = ? AND event_id = ? AND club_id = ?', [
    Number(req.params.scannerId),
    event.id,
    req.auth.id,
  ]);
  res.json({ ok: true });
});

/**
 * Helper: parses CSV or tab-separated text pasted from Excel/Google Sheets into student objects.
 * Expected column order: Name, Roll Number, Email, Section, Year, Gender, Phone
 */
function parseStudentsCsv(csvText) {
  const lines = String(csvText || '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  const parsed = [];
  for (let i = 0; i < lines.length; i++) {
    const delimiter = lines[i].includes('\t') ? '\t' : ',';
    const cols = lines[i].split(delimiter).map((c) => c.trim().replace(/^"|"$/g, ''));

    // Skip header row if detected
    if (i === 0 && /roll/i.test(cols.join(' ')) && /name/i.test(cols.join(' '))) {
      continue;
    }

    parsed.push({
      line: i + 1,
      name: cols[0] || '',
      roll_number: cols[1] || '',
      email: cols[2] || '',
      section: cols[3] || '',
      year: cols[4] || '',
      gender: cols[5] || 'Other',
      phone: cols[6] || '',
    });
  }
  return parsed;
}

function normalizeGender(val) {
  const s = String(val || '').trim().toUpperCase();
  if (s === 'M' || s === 'MALE' || s === 'BOY') return 'M';
  if (s === 'F' || s === 'FEMALE' || s === 'GIRL') return 'F';
  return 'Other';
}

/**
 * POST /api/club/events/:id/students/bulk
 * Allows club organizers to pre-register a single student or bulk list of students
 * required for their event (via JSON array or pasted CSV/Excel rows).
 * Enforces capacity & 1-ticket-per-student-per-event uniqueness, issuing QR passes.
 */
router.post('/events/:id/students/bulk', async (req, res) => {
  const event = db.get(
    `SELECT e.*, v.name AS venue_name, v.location AS venue_location
     FROM events e
     JOIN venues v ON v.id = e.venue_id
     WHERE e.id = ? AND e.club_id = ?`,
    [Number(req.params.id), req.auth.id]
  );
  if (!event) {
    return res.status(404).json({ error: 'Event not found or not owned by your club.' });
  }

  const { students, csv_text, send_emails = true } = req.body || {};
  let rawList = [];
  if (Array.isArray(students) && students.length > 0) {
    rawList = students.map((s, idx) => ({ line: idx + 1, ...s }));
  } else if (csv_text) {
    rawList = parseStudentsCsv(csv_text);
  }

  if (!rawList.length) {
    return res.status(400).json({ error: 'Provide at least one student or paste CSV rows.' });
  }

  const added = [];
  const skipped = [];

  db.transaction((tx) => {
    let currentBooked =
      tx.get(`SELECT COUNT(*) AS cnt FROM tickets WHERE event_id = ? AND status != 'cancelled'`, [event.id])
        ?.cnt || 0;

    for (const item of rawList) {
      const name = String(item.name || '').trim();
      const roll_number = normalizeRollNumber(item.roll_number);
      const rollKey = canonicalRollKey(roll_number);
      const email = String(item.email || '').trim().toLowerCase();
      const section = String(item.section || '').trim().toUpperCase();
      const year = String(item.year || '').trim();
      const phone = String(item.phone || '').trim();
      const gender = normalizeGender(item.gender);

      if (!name || !roll_number || !email) {
        skipped.push({ row: item.line, roll_number, email, reason: 'Missing name, roll number, or email' });
        continue;
      }
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        skipped.push({ row: item.line, roll_number, email, reason: 'Invalid email format' });
        continue;
      }
      if (!event.unlimited_capacity && currentBooked >= event.capacity) {
        skipped.push({ row: item.line, roll_number, email, reason: 'Event capacity reached' });
        continue;
      }

      // Enforce 1 active ticket per student per event (canonical roll number check blocks dot/hyphen/space tricks)
      const dup = tx.get(
        `SELECT id FROM tickets
         WHERE event_id = ? AND status != 'cancelled'
           AND (
             UPPER(roll_number) = UPPER(?)
             OR REPLACE(REPLACE(REPLACE(REPLACE(UPPER(roll_number), '.', ''), '-', ''), '_', ''), ' ', '') = ?
             OR LOWER(email) = LOWER(?)
           )
         LIMIT 1`,
        [event.id, roll_number, rollKey, email]
      );
      if (dup) {
        skipped.push({ row: item.line, roll_number, email, reason: 'Already registered for this event' });
        continue;
      }

      // Upsert student in users table
      let user = tx.get(
        `SELECT * FROM users WHERE UPPER(roll_number) = UPPER(?) OR LOWER(email) = LOWER(?) LIMIT 1`,
        [roll_number, email]
      );
      if (user) {
        const conflict = tx.get(
          `SELECT id FROM users WHERE (UPPER(roll_number) = UPPER(?) OR LOWER(email) = LOWER(?)) AND id != ?`,
          [roll_number, email, user.id]
        );
        if (conflict) {
          skipped.push({
            row: item.line,
            roll_number,
            email,
            reason: 'Roll number and email belong to different existing students',
          });
          continue;
        }
        tx.run(
          `UPDATE users SET name = ?, section = COALESCE(NULLIF(?, ''), section), year = COALESCE(NULLIF(?, ''), year), gender = ?, phone = COALESCE(NULLIF(?, ''), phone) WHERE id = ?`,
          [name, section, year, gender, phone, user.id]
        );
      } else {
        const uRes = tx.run(
          `INSERT INTO users (name, roll_number, section, year, gender, email, phone)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
          [name, roll_number, section, year, gender, email, phone]
        );
        user = { id: uRes.lastInsertRowid };
      }

      const qrToken = generateQrToken();
      const tRes = tx.run(
        `INSERT INTO tickets
          (event_id, user_id, roll_number, email, gender, qr_token, status, payment_status)
         VALUES (?, ?, ?, ?, ?, ?, 'booked', ?)`,
        [event.id, user.id, roll_number, email, gender, qrToken, event.is_paid ? 'pending' : 'free']
      );

      currentBooked += 1;
      added.push({
        student: { name, roll_number, email, section, year, gender, phone },
        ticket: { id: tRes.lastInsertRowid, event_id: event.id, qr_token: qrToken, seat_label: null },
      });
    }
  });

  if (added.length > 0) {
    const io = req.app.get('io');
    if (io) {
      io.to(`event:${event.id}`).emit('event:updated', { eventId: event.id, type: 'bulk_import' });
    }
  }

  // Optionally email QR passes to added students
  if (send_emails && added.length > 0) {
    for (const item of added) {
      sendBookingConfirmationEmail({
        student: item.student,
        event,
        venue: { name: event.venue_name, location: event.venue_location },
        ticket: item.ticket,
      }).catch(() => {});
    }
  }

  res.status(201).json({
    message: `Added ${added.length} student(s)${skipped.length ? `, skipped ${skipped.length}` : ''}.`,
    addedCount: added.length,
    skippedCount: skipped.length,
    added: added.map((a) => ({
      name: a.student.name,
      roll_number: a.student.roll_number,
      email: a.student.email,
      qr_token: a.ticket.qr_token,
    })),
    skipped,
  });
});

/**
 * GET /api/club/events/:id/export.csv
 * Exports attendees, seat assignments, check-in timestamps, and re-check counts as CSV.
 */
router.get('/events/:id/export.csv', (req, res) => {
  const event = getOwnedEvent(req.auth.id, req.params.id);
  if (!event) return res.status(404).json({ error: 'Event not found.' });

  const rows = db.all(
    `SELECT
       t.id AS ticket_id,
       u.name AS attendee_name,
       t.roll_number,
       u.department,
       u.section,
       u.year,
       t.gender,
       t.email,
       u.phone,
       t.status,
       COALESCE(t.seat_label, '') AS seat_label,
       COALESCE(t.group_code, '') AS group_code,
       t.booked_at,
       COALESCE(t.checked_in_at, '') AS checked_in_at,
       (SELECT COUNT(*) FROM recheck_logs rl WHERE rl.ticket_id = t.id) AS recheck_count
     FROM tickets t
     JOIN users u ON u.id = t.user_id
     WHERE t.event_id = ?
     ORDER BY t.status ASC, t.seat_label ASC, t.booked_at ASC`,
    [event.id]
  );

  const headers = [
    'Ticket ID',
    'Name',
    'Roll Number',
    'Domain/Branch',
    'Section',
    'Year',
    'Gender',
    'Email',
    'Phone',
    'Status',
    'Seat',
    'Group Code',
    'Booked At',
    'Checked In At',
    'Re-Check Count',
  ];

  const lines = [headers.join(',')];
  for (const r of rows) {
    lines.push(
      [
        r.ticket_id,
        r.attendee_name,
        r.roll_number,
        r.department,
        r.section,
        r.year,
        r.gender,
        r.email,
        r.phone,
        r.status,
        r.seat_label,
        r.group_code,
        r.booked_at,
        r.checked_in_at,
        r.recheck_count,
      ]
        .map(safeCsvCell)
        .join(',')
    );
  }

  const slug = event.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 40);
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${slug}-attendees.csv"`);
  res.send(lines.join('\r\n'));
});

module.exports = router;
