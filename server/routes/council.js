const express = require('express');
const bcrypt = require('bcryptjs');
const db = require('../db/database');
const { requireAuth } = require('../middleware/auth');
const { upload, persistUploadedFile } = require('../middleware/upload');
const { sendEventDecisionEmail } = require('../services/emailService');
const { findVenueOverlap } = require('../services/seatAllocator');
const { cloneVenueSeatsToEvent } = require('../db/seed');
const { safeCsvCell, sanitizeSafeUrl, normalizeRollNumber, canonicalRollKey } = require('../middleware/security');

const router = express.Router();

// Accessible by Student Council members AND Super Admin
router.use(requireAuth(['council', 'super_admin']));

/**
 * GET /api/council/overview
 * Campus-wide summary across all clubs and events for the Student Council.
 */
router.get('/overview', (req, res) => {
  const totals = {
    clubs: db.get('SELECT COUNT(*) AS cnt FROM clubs WHERE approved = 1')?.cnt || 0,
    events_published: db.get(`SELECT COUNT(*) AS cnt FROM events WHERE status = 'published'`)?.cnt || 0,
    events_pending: db.get(`SELECT COUNT(*) AS cnt FROM events WHERE status = 'pending'`)?.cnt || 0,
    tickets_booked: db.get(`SELECT COUNT(*) AS cnt FROM tickets WHERE status != 'cancelled'`)?.cnt || 0,
    tickets_checked_in: db.get(`SELECT COUNT(*) AS cnt FROM tickets WHERE status = 'checked_in'`)?.cnt || 0,
    council_members: db.get('SELECT COUNT(*) AS cnt FROM council_members')?.cnt || 0,
  };

  const canApproveEvents = req.auth.role === 'super_admin' || Boolean(req.auth.is_head);

  const events = db.all(
    `SELECT e.*, c.name AS club_name, v.name AS venue_name,
       (SELECT COUNT(*) FROM tickets t WHERE t.event_id = e.id AND t.status != 'cancelled') AS booked_count,
       (SELECT COUNT(*) FROM tickets t WHERE t.event_id = e.id AND t.status = 'checked_in') AS checked_in_count
     FROM events e
     JOIN clubs c ON c.id = e.club_id
     JOIN venues v ON v.id = e.venue_id
     ORDER BY e.event_date DESC, e.start_time DESC`
  );

  const clubs = db.all(
    `SELECT c.id, c.name, c.category, c.contact_email, c.approved, c.department, c.meeting_venue,
       c.faculty_advisor, c.logo_url,
       (SELECT m.name FROM club_members m WHERE m.club_id = c.id AND LOWER(m.designation) LIKE '%president%' ORDER BY m.id ASC LIMIT 1) AS president_name,
       (SELECT COUNT(*) FROM club_members m WHERE m.club_id = c.id) AS member_count,
       (SELECT COUNT(*) FROM club_advisors a WHERE a.club_id = c.id) AS advisor_count,
       (SELECT COUNT(*) FROM events e WHERE e.club_id = c.id) AS event_count
     FROM clubs c
     ORDER BY c.name ASC`
  );

  res.json({ totals, events, clubs, canApproveEvents });
});

/**
 * GET /api/council/clubs/:id
 * Full club profile, Faculty Advisors, Team Members (including President), and Events for Student Council.
 */
router.get('/clubs/:id', (req, res) => {
  const clubId = Number(req.params.id);
  const club = db.get(
    `SELECT id, name, category, tagline, description, logo_url, faculty_advisor, advisor_email,
            department, contact_phone, meeting_venue, founded_year, instagram_url, website_url,
            contact_email, approved, created_at
     FROM clubs WHERE id = ?`,
    [clubId]
  );
  if (!club) return res.status(404).json({ error: 'Club not found.' });

  const advisors = db.all(
    `SELECT id, name, designation, department, email, phone, created_at
     FROM club_advisors WHERE club_id = ? ORDER BY id ASC`,
    [clubId]
  );
  const members = db.all(
    `SELECT id, name, roll_number, email, phone, designation, department, year, created_at
     FROM club_members WHERE club_id = ?
     ORDER BY CASE WHEN LOWER(designation) LIKE '%president%' THEN 0 ELSE 1 END, id ASC`,
    [clubId]
  );
  const events = db.all(
    `SELECT e.id, e.title, e.category, e.event_date, e.start_time, e.end_time, e.status, e.capacity,
            CASE WHEN COALESCE(e.custom_place, '') != '' THEN e.custom_place ELSE v.name END AS venue_name,
            (SELECT COUNT(*) FROM tickets t WHERE t.event_id = e.id AND t.status != 'cancelled') AS booked_count,
            (SELECT COUNT(*) FROM tickets t WHERE t.event_id = e.id AND t.status = 'checked_in') AS checked_in_count
     FROM events e
     JOIN venues v ON v.id = e.venue_id
     WHERE e.club_id = ?
     ORDER BY e.event_date DESC, e.start_time DESC`,
    [clubId]
  );

  res.json({ club, advisors, members, events });
});

/**
 * GET /api/council/members
 */
router.get('/members', (_req, res) => {
  const members = db.all(
    `SELECT id, name, roll_number, email, phone, position, department, year, can_login, is_head, created_at
     FROM council_members
     ORDER BY is_head DESC, can_login DESC, id ASC`
  );
  res.json({ members });
});

function requireCouncilHead(req, res, next) {
  if (req.auth?.role === 'super_admin' || Boolean(req.auth?.is_head)) {
    return next();
  }
  return res.status(403).json({ error: 'Only Student Council Head (Super Admin) can manage Student Council accounts.' });
}

/**
 * POST /api/council/members/pass-down
 * Passes a Student Council position (and optionally Council Head authority) from one member to another.
 */
router.post('/members/pass-down', requireCouncilHead, (req, res) => {
  const fromId = Number(req.body?.from_member_id);
  const toId = Number(req.body?.to_member_id);
  const transferHead = req.body?.transfer_head !== false && req.body?.transfer_head !== 'false' && req.body?.transfer_head !== '0';
  const revokeOutgoingLogin =
    req.body?.revoke_outgoing_login === true ||
    req.body?.revoke_outgoing_login === 'true' ||
    req.body?.revoke_outgoing_login === '1';
  const customOutgoing = String(req.body?.outgoing_position || '').trim();

  if (!fromId || !toId || fromId === toId) {
    return res.status(400).json({ error: 'Please select two different Student Council members for the handover.' });
  }

  const fromMem = db.get('SELECT * FROM council_members WHERE id = ?', [fromId]);
  const toMem = db.get('SELECT * FROM council_members WHERE id = ?', [toId]);
  if (!fromMem || !toMem) {
    return res.status(404).json({ error: 'One or both selected Student Council members were not found.' });
  }

  const passedPosition = fromMem.position || 'Council Member';
  const nextOutgoingPosition =
    customOutgoing || (passedPosition.startsWith('Former ') ? passedPosition : `Former ${passedPosition}`);
  const shouldMoveHead = Boolean(fromMem.is_head) && transferHead;

  db.transaction((tx) => {
    tx.run(
      `UPDATE council_members SET position = ?, is_head = CASE WHEN ? = 1 THEN 1 ELSE is_head END WHERE id = ?`,
      [passedPosition, shouldMoveHead ? 1 : 0, toMem.id]
    );
    tx.run(
      `UPDATE council_members
       SET position = ?,
           is_head = CASE WHEN ? = 1 THEN 0 ELSE is_head END,
           can_login = CASE WHEN ? = 1 THEN 0 ELSE can_login END
       WHERE id = ?`,
      [nextOutgoingPosition, shouldMoveHead ? 1 : 0, revokeOutgoingLogin ? 1 : 0, fromMem.id]
    );
    tx.run(
      `INSERT INTO corrections_log (correction_type, related_item, note, created_by)
       VALUES ('Council Position Handover', ?, ?, ?)`,
      [
        passedPosition,
        `Passed "${passedPosition}"${shouldMoveHead ? ' (+ Council Head authority)' : ''} from ${fromMem.name} (${nextOutgoingPosition}) to ${toMem.name}.`,
        req.auth.email || req.auth.name || 'Student Council',
      ]
    );
  });

  res.json({
    ok: true,
    message: `Passed "${passedPosition}"${shouldMoveHead ? ' & Council Head authority' : ''} from ${fromMem.name} to ${toMem.name}!`,
  });
});

/**
 * POST /api/council/members
 * Add a Student Council office bearer (only Student Council Head / Super Admin).
 */
router.post('/members', requireCouncilHead, (req, res) => {
  const {
    name,
    roll_number = '',
    email,
    phone = '',
    position = 'Council Member',
    department = '',
    year = '',
    can_login = true,
    is_head = false,
    password = '',
  } = req.body || {};

  if (!name || !email) {
    return res.status(400).json({ error: 'Name and email are required.' });
  }

  const grantLogin = can_login === true || can_login === 'true' || can_login === '1' || can_login === 1;
  const headFlag = is_head === true || is_head === 'true' || is_head === '1' || is_head === 1;
  if (grantLogin && String(password).length < 6) {
    return res.status(400).json({ error: 'Password must be at least 6 characters when granting login.' });
  }

  const cleanEmail = String(email).trim().toLowerCase();
  const cleanRoll = normalizeRollNumber(roll_number);
  const rollKey = canonicalRollKey(cleanRoll);
  const existing = db.get('SELECT id FROM council_members WHERE LOWER(email) = LOWER(?)', [cleanEmail]);
  if (existing) {
    return res.status(409).json({ error: `A council member with email "${cleanEmail}" already exists.` });
  }
  if (rollKey) {
    const dupRoll = db.get(
      `SELECT id FROM council_members
       WHERE REPLACE(REPLACE(REPLACE(REPLACE(UPPER(roll_number), '.', ''), '-', ''), '_', ''), ' ', '') = ?`,
      [rollKey]
    );
    if (dupRoll) {
      return res.status(409).json({ error: `A council member with roll number "${cleanRoll}" already exists.` });
    }
  }

  const hash = grantLogin ? bcrypt.hashSync(String(password), 10) : null;
  const result = db.run(
    `INSERT INTO council_members
      (name, roll_number, email, phone, position, department, year, can_login, is_head, password_hash)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      String(name).trim(),
      cleanRoll,
      cleanEmail,
      String(phone).trim(),
      String(position || (headFlag ? 'Student Council Head' : 'Council Member')).trim(),
      String(department).trim(),
      String(year).trim(),
      grantLogin ? 1 : 0,
      headFlag ? 1 : 0,
      hash,
    ]
  );

  res.status(201).json({
    id: result.lastInsertRowid,
    message: `Added ${String(name).trim()}${headFlag ? ' as Student Council Head (Event Approval enabled)' : ' to Student Council'}.`,
  });
});

/**
 * PATCH /api/council/members/:id
 */
router.patch('/members/:id', requireCouncilHead, (req, res) => {
  const member = db.get('SELECT * FROM council_members WHERE id = ?', [Number(req.params.id)]);
  if (!member) return res.status(404).json({ error: 'Council member not found.' });

  const { can_login, is_head, password, position, email } = req.body || {};
  let nextCanLogin = can_login !== undefined ? (can_login ? 1 : 0) : member.can_login;
  const nextIsHead = is_head !== undefined ? (is_head ? 1 : 0) : member.is_head;
  let nextHash = member.password_hash;
  let nextEmail = member.email;

  if (email !== undefined) {
    const cleanEmail = String(email || '').trim().toLowerCase();
    if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      return res.status(400).json({ error: 'Please enter a valid email address.' });
    }
    const dup = db.get('SELECT id FROM council_members WHERE LOWER(email) = LOWER(?) AND id != ?', [cleanEmail, member.id]);
    if (dup) {
      return res.status(409).json({ error: `Email "${cleanEmail}" is already assigned to another council member.` });
    }
    nextEmail = cleanEmail;
  }

  if (password) {
    if (String(password).length < 6) {
      return res.status(400).json({ error: 'Password must be at least 6 characters.' });
    }
    nextHash = bcrypt.hashSync(String(password), 10);
    nextCanLogin = 1;
  }

  if (nextCanLogin === 1 && !nextHash) {
    return res.status(400).json({ error: 'Set a password (min 6 chars) to enable login.' });
  }

  db.run(
    `UPDATE council_members SET email = ?, can_login = ?, is_head = ?, password_hash = ?, position = ? WHERE id = ?`,
    [nextEmail, nextCanLogin, nextIsHead, nextHash, position !== undefined ? String(position).trim() : member.position, member.id]
  );
  res.json({ ok: true, email: nextEmail, message: 'Council member updated.' });
});

/**
 * DELETE /api/council/members/:id
 */
router.delete('/members/:id', requireCouncilHead, (req, res) => {
  db.run('DELETE FROM council_members WHERE id = ?', [Number(req.params.id)]);
  res.json({ ok: true });
});

/**
 * PATCH /api/council/events/:id
 * Allows Student Council to approve/publish pending events, toggle re-check mode,
 * or cancel an event across campus.
 */
router.patch('/events/:id', (req, res) => {
  const eventId = Number(req.params.id);
  const event = db.get('SELECT * FROM events WHERE id = ?', [eventId]);
  if (!event) return res.status(404).json({ error: 'Event not found.' });

  const { status, recheck_mode, review_note } = req.body || {};
  const canApprove = req.auth.role === 'super_admin' || Boolean(req.auth.is_head);

  if (status !== undefined && status !== event.status && !canApprove) {
    return res.status(403).json({
      error: 'Only the Student Council Head (Faculty Head) or Super Admin can approve or reject events.',
    });
  }

  const nextStatus = ['draft', 'pending', 'published', 'cancelled'].includes(status) ? status : event.status;
  const nextRecheck = recheck_mode !== undefined ? (recheck_mode ? 1 : 0) : event.recheck_mode;
  const nextNote = review_note !== undefined ? String(review_note).trim() : event.review_note || '';
  const reviewer = status && status !== event.status ? `${req.auth.name} (${req.auth.position || req.auth.role})` : event.reviewed_by || '';

  db.run(
    `UPDATE events
     SET status = ?, recheck_mode = ?, review_note = ?, reviewed_by = ?, updated_at = datetime('now')
     WHERE id = ?`,
    [nextStatus, nextRecheck, nextNote, reviewer, eventId]
  );

  // Notify the respective club whenever Student Council Head approves or rejects an event
  if (status && status !== event.status && (nextStatus === 'published' || nextStatus === 'cancelled')) {
    const clubRow = db.get('SELECT name, contact_email FROM clubs WHERE id = ?', [event.club_id]);
    const notifType = nextStatus === 'published' ? 'approved' : 'rejected';
    const notifTitle =
      nextStatus === 'published'
        ? `Event Approved: ${event.title}`
        : `Event Not Approved: ${event.title}`;
    const notifMessage =
      nextStatus === 'published'
        ? `Your event "${event.title}" (${event.event_date}) has been approved and published live by ${reviewer}.${nextNote ? ` Note: ${nextNote}` : ''}`
        : `Your event "${event.title}" (${event.event_date}) was not approved by ${reviewer}.${nextNote ? ` Reason: ${nextNote}` : ''}`;

    db.run(
      `INSERT INTO club_notifications (club_id, event_id, type, title, message, created_by)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [event.club_id, eventId, notifType, notifTitle, notifMessage, reviewer]
    );

    if (clubRow?.contact_email) {
      sendEventDecisionEmail({
        to: clubRow.contact_email,
        clubName: clubRow.name,
        eventTitle: event.title,
        eventDate: event.event_date,
        decision: notifType,
        reviewer,
        note: nextNote,
      }).catch(() => {});
    }

    const ioNotif = req.app.get('io');
    if (ioNotif) {
      ioNotif.emit(`club:notification:${event.club_id}`, {
        eventId,
        type: notifType,
        title: notifTitle,
        message: notifMessage,
      });
    }
  }

  const io = req.app.get('io');
  if (io) {
    const clubName = db.get('SELECT name FROM clubs WHERE id = ?', [event.club_id])?.name || 'Campus Club';
    io.to(`event:${eventId}`).emit('event:updated', { eventId, type: 'council_update' });
    io.emit('events:changed', {
      eventId,
      status: nextStatus,
      type: nextStatus === 'published' ? 'published' : 'updated',
      event:
        nextStatus === 'published'
          ? {
              id: event.id,
              title: event.title,
              category: event.category,
              event_date: event.event_date,
              club_name: clubName,
              requires_qr: event.requires_qr,
            }
          : null,
    });
  }
  res.json({ ok: true, status: nextStatus, recheck_mode: Boolean(nextRecheck), reviewed_by: reviewer });
});

/**
 * GET /api/council/events/:id/export.csv
 * Allows Student Council to export campus event attendance sheets.
 */
router.get('/events/:id/export.csv', (req, res) => {
  const event = db.get('SELECT * FROM events WHERE id = ?', [Number(req.params.id)]);
  if (!event) return res.status(404).json({ error: 'Event not found.' });

  const rows = db.all(
    `SELECT t.id, u.name, t.roll_number, u.section, u.year, t.gender, t.email, u.phone,
            t.status, COALESCE(t.seat_label, '') AS seat_label, t.booked_at, COALESCE(t.checked_in_at, '') AS checked_in_at
     FROM tickets t
     JOIN users u ON u.id = t.user_id
     WHERE t.event_id = ?
     ORDER BY t.status ASC, t.seat_label ASC`,
    [event.id]
  );

  const lines = ['Ticket ID,Name,Roll Number,Section,Year,Gender,Email,Phone,Status,Seat,Booked At,Checked In At'];
  for (const r of rows) {
    lines.push(
      [r.id, r.name, r.roll_number, r.section, r.year, r.gender, r.email, r.phone, r.status, r.seat_label, r.booked_at, r.checked_in_at]
        .map(safeCsvCell)
        .join(',')
    );
  }

  const slug = event.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 40);
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${slug}-council-report.csv"`);
  res.send(lines.join('\r\n'));
});

/**
 * GET /api/council/venues
 * Returns all campus venues so Student Council can schedule Fest events.
 */
router.get('/venues', (_req, res) => {
  const venues = db.all('SELECT id, name, location, capacity, rows, seats_per_row, gender_split_default FROM venues ORDER BY name ASC');
  res.json({ venues });
});

/**
 * POST /api/council/events
 * Exclusive endpoint for Student Council / Student Council Head (Super Admin) to upload Fest events.
 */
router.post('/events', upload.single('banner_file'), async (req, res) => {
  const {
    title,
    category = 'Fest',
    description = '',
    venue_id,
    custom_place = '',
    event_date,
    start_time,
    end_time,
    capacity,
    seating_policy = 'mixed',
    allow_group_booking = '0',
    max_group_size = '4',
    is_paid = '0',
    ticket_price = '0',
    entry_mode,
    requires_qr = '1',
    requires_seating = '1',
    unlimited_capacity = '0',
    allowed_years = '',
    compulsory_mode = 'optional',
    is_compulsory = '0',
    compulsory_for = '',
    banner_url = '',
  } = req.body || {};

  const safeCategory = String(category || '').trim().toLowerCase() === 'celebration' ? 'Celebration' : 'Fest';
  const cleanPlace = String(custom_place || '').trim();

  if (!title || (!venue_id && !cleanPlace) || !event_date || !start_time || !end_time) {
    return res.status(400).json({ error: 'Title, place/venue, event date, start time, and end time are required.' });
  }
  if (start_time >= end_time) {
    return res.status(400).json({ error: 'End time must be after start time.' });
  }

  let venue = venue_id ? db.get('SELECT * FROM venues WHERE id = ?', [Number(venue_id)]) : null;
  if (!venue && cleanPlace) {
    // Open-air / custom place celebration: bind FK to default campus venue while displaying custom_place
    venue = db.get('SELECT * FROM venues ORDER BY id ASC LIMIT 1');
  }
  if (!venue) return res.status(404).json({ error: 'Selected venue does not exist.' });

  if (!cleanPlace) {
    const overlap = findVenueOverlap(db, {
      venueId: venue.id,
      eventDate: event_date,
      startTime: start_time,
      endTime: end_time,
    });
    if (overlap) {
      return res.status(409).json({
        error: `Venue "${venue.name}" is already booked on ${event_date} from ${overlap.start_time} to ${overlap.end_time} ("${overlap.title}").`,
      });
    }
  }

  // Ensure an official "Student Council" host club record exists for Fest events
  let councilClub = db.get(`SELECT * FROM clubs WHERE LOWER(name) = 'student council'`);
  if (!councilClub) {
    const dummyHash = bcrypt.hashSync(String(Date.now()) + Math.random(), 10);
    const ins = db.run(
      `INSERT INTO clubs (name, category, description, contact_email, password_hash, approved, can_publish_directly)
       VALUES ('Student Council', 'Fest', 'Official Student Council of Amrita Vishwa Vidyapeetham (Amaravati)', 'studentcouncil@amrita.edu', ?, 1, 1)`,
      [dummyHash]
    );
    councilClub = db.get('SELECT * FROM clubs WHERE id = ?', [ins.lastInsertRowid]);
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

  const activeSeatsCount = db.get(`SELECT COUNT(*) AS cnt FROM seats WHERE venue_id = ? AND status = 'active'`, [venue.id])?.cnt || venue.capacity;
  const finalCapacity = unlimitedFlag
    ? 0
    : requiresSeatingFlag
    ? Math.min(Math.max(1, Number(capacity) || activeSeatsCount), activeSeatsCount)
    : Math.min(10000, Math.max(1, Number(capacity) || venue.capacity || 500));
  const canPublishDirect = req.auth.role === 'super_admin' || Boolean(req.auth.is_head);
  const finalStatus = canPublishDirect ? 'published' : 'pending';
  const finalPolicy = ['mixed', 'gender_split_lr', 'venue_zones'].includes(seating_policy) ? seating_policy : 'mixed';
  const finalBanner = req.file ? await persistUploadedFile(req.file) : sanitizeSafeUrl(banner_url);

  let eventId;
  db.transaction((tx) => {
    const result = tx.run(
      `INSERT INTO events
        (club_id, venue_id, title, category, description, banner, event_date, start_time, end_time,
         capacity, allocation_mode, seating_policy, allow_group_booking, max_group_size, is_paid, ticket_price, status, reviewed_by, requires_qr, requires_seating, unlimited_capacity, allowed_years, is_compulsory, compulsory_for, custom_place)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'next_available', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        councilClub.id,
        venue.id,
        String(title).trim(),
        safeCategory,
        String(description).trim(),
        finalBanner,
        String(event_date).trim(),
        String(start_time).trim(),
        String(end_time).trim(),
        finalCapacity,
        finalPolicy,
        requiresQrFlag && (allow_group_booking === '1' || allow_group_booking === true) ? 1 : 0,
        Math.min(10, Math.max(1, Number(max_group_size) || 4)),
        requiresQrFlag && (is_paid === '1' || is_paid === true) ? 1 : 0,
        requiresQrFlag ? Math.max(0, Number(ticket_price) || 0) : 0,
        finalStatus,
        canPublishDirect ? `${req.auth.name} (Council Head)` : '',
        requiresQrFlag,
        requiresSeatingFlag,
        unlimitedFlag,
        allowedYearsStr,
        compulsoryFlag,
        compulsoryForStr,
        cleanPlace,
      ]
    );
    eventId = result.lastInsertRowid;
    if (requiresSeatingFlag) {
      cloneVenueSeatsToEvent(tx, eventId, venue.id, finalPolicy);
    }
  });

  const createdEvent = db.get('SELECT * FROM events WHERE id = ?', [eventId]);
  const io = req.app.get('io');
  if (io) {
    io.emit('events:changed', {
      eventId,
      status: finalStatus,
      type: finalStatus === 'published' ? 'published' : 'updated',
      event:
        finalStatus === 'published' && createdEvent
          ? {
              id: createdEvent.id,
              title: createdEvent.title,
              category: createdEvent.category,
              event_date: createdEvent.event_date,
              club_name: councilClub.name,
              requires_qr: createdEvent.requires_qr,
              is_compulsory: createdEvent.is_compulsory,
              compulsory_for: createdEvent.compulsory_for,
            }
          : null,
    });
  }

  res.status(201).json({
    event: createdEvent,
    message:
      finalStatus === 'published'
        ? `Fest "${String(title).trim()}" published live!`
        : `Fest "${String(title).trim()}" submitted for Student Council Head approval.`,
  });
});

/**
 * GET /api/council/events/:id/tickets
 * Lists attendees for any campus event (accessible by Student Council and Super Admin).
 */
router.get('/events/:id/tickets', (req, res) => {
  const eventId = Number(req.params.id);
  const event = db.get('SELECT id, title, event_date FROM events WHERE id = ?', [eventId]);
  if (!event) return res.status(404).json({ error: 'Event not found.' });

  const tickets = db.all(
    `SELECT t.id, t.roll_number, t.email, t.gender, t.seat_label, t.status, t.booked_at, t.checked_in_at,
            u.name AS student_name, u.department, u.section, u.year, u.phone
     FROM tickets t
     JOIN users u ON u.id = t.user_id
     WHERE t.event_id = ?
     ORDER BY CASE WHEN t.status = 'checked_in' THEN 0 WHEN t.status = 'booked' THEN 1 ELSE 2 END, t.checked_in_at DESC, t.booked_at ASC`,
    [eventId]
  );
  res.json({ event, tickets });
});

/**
 * DELETE /api/council/events/:id/tickets/:ticketId
 * Allows Student Council or Super Admin to remove a checked-in (or cancelled) attendee and free their seat.
 */
router.delete('/events/:id/tickets/:ticketId', (req, res) => {
  const eventId = Number(req.params.id);
  const event = db.get('SELECT id, title FROM events WHERE id = ?', [eventId]);
  if (!event) return res.status(404).json({ error: 'Event not found.' });

  const ticket = db.get(
    `SELECT t.id, t.status, t.assigned_seat_id, t.seat_label, t.roll_number, u.name AS student_name
     FROM tickets t
     LEFT JOIN users u ON u.id = t.user_id
     WHERE t.id = ? AND t.event_id = ?`,
    [Number(req.params.ticketId), eventId]
  );
  if (!ticket) return res.status(404).json({ error: 'Ticket record not found.' });
  if (ticket.status !== 'checked_in' && ticket.status !== 'cancelled') {
    return res.status(400).json({ error: 'Only checked-in or cancelled attendees can be removed here.' });
  }

  db.transaction((tx) => {
    if (ticket.assigned_seat_id) {
      tx.run(`UPDATE event_seats SET status = 'available' WHERE id = ? AND event_id = ?`, [
        ticket.assigned_seat_id,
        eventId,
      ]);
    }
    tx.run('DELETE FROM tickets WHERE id = ? AND event_id = ?', [ticket.id, eventId]);
    if (ticket.status === 'checked_in') {
      tx.run(
        `INSERT INTO corrections_log (correction_type, related_item, note, created_by)
         VALUES ('Checked-In Attendee Removed', ?, ?, ?)`,
        [
          `${event.title} — ${ticket.roll_number}`,
          `Removed checked-in attendee ${ticket.student_name || ticket.roll_number}${ticket.seat_label ? ` (freed seat ${ticket.seat_label})` : ''}.`,
          `${req.auth.role}:${req.auth.email || req.auth.name}`,
        ]
      );
    }
  });

  const io = req.app.get('io');
  if (io) {
    io.to(`event:${eventId}`).emit('event:updated', { eventId, type: 'attendee_removed' });
    io.emit('events:changed', { eventId, type: 'attendee_removed' });
  }

  res.json({
    ok: true,
    message: `Removed ${ticket.status === 'checked_in' ? 'checked-in attendee' : 'cancelled record'} ${ticket.student_name || ticket.roll_number}${ticket.seat_label ? ` (freed seat ${ticket.seat_label})` : ''}.`,
  });
});

module.exports = router;
