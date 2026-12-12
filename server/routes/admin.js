const express = require('express');
const bcrypt = require('bcryptjs');
const db = require('../db/database');
const config = require('../config');
const { requireAuth, signToken, setAuthCookie } = require('../middleware/auth');
const { upload } = require('../middleware/upload');
const { sendEventDecisionEmail, sendTestEmail } = require('../services/emailService');
const { generateVenueSeats, parseCustomRowCounts } = require('../db/seed');

const router = express.Router();

// Strictly Super Admin only
router.use(requireAuth(['super_admin']));

/**
 * GET /api/admin/analytics
 * Campus-wide metrics across all venues, clubs, and events.
 */
router.get('/analytics', (_req, res) => {
  const totals = {
    venues: db.get('SELECT COUNT(*) AS cnt FROM venues')?.cnt || 0,
    clubs_total: db.get('SELECT COUNT(*) AS cnt FROM clubs')?.cnt || 0,
    clubs_pending: db.get('SELECT COUNT(*) AS cnt FROM clubs WHERE approved = 0')?.cnt || 0,
    events_total: db.get('SELECT COUNT(*) AS cnt FROM events')?.cnt || 0,
    events_published: db.get(`SELECT COUNT(*) AS cnt FROM events WHERE status = 'published'`)?.cnt || 0,
    events_pending: db.get(`SELECT COUNT(*) AS cnt FROM events WHERE status = 'pending'`)?.cnt || 0,
    tickets_booked: db.get(`SELECT COUNT(*) AS cnt FROM tickets WHERE status != 'cancelled'`)?.cnt || 0,
    tickets_checked_in: db.get(`SELECT COUNT(*) AS cnt FROM tickets WHERE status = 'checked_in'`)?.cnt || 0,
    unique_students: db.get('SELECT COUNT(*) AS cnt FROM users')?.cnt || 0,
  };

  const eventBreakdown = db.all(
    `SELECT
       e.id, e.title, e.category, e.event_date, e.status, e.capacity,
       c.name AS club_name, v.name AS venue_name,
       (SELECT COUNT(*) FROM tickets t WHERE t.event_id = e.id AND t.status != 'cancelled') AS booked,
       (SELECT COUNT(*) FROM tickets t WHERE t.event_id = e.id AND t.status = 'checked_in') AS checked_in
     FROM events e
     JOIN clubs c ON c.id = e.club_id
     JOIN venues v ON v.id = e.venue_id
     ORDER BY e.event_date DESC
     LIMIT 25`
  );

  res.json({ totals, eventBreakdown });
});

/**
 * GET /api/admin/venues
 */
router.get('/venues', (_req, res) => {
  const venues = db.all(
    `SELECT v.*,
       (SELECT COUNT(*) FROM seats s WHERE s.venue_id = v.id AND s.status = 'active') AS active_seats,
       (SELECT COUNT(*) FROM events e WHERE e.venue_id = v.id AND e.status != 'cancelled') AS event_count
     FROM venues v
     ORDER BY v.name ASC`
  );
  res.json({ venues });
});

/**
 * POST /api/admin/venues
 * Creates a reusable venue template with optional hall image upload and auto-generated seat grid.
 */
router.post('/venues', upload.single('layout_image_file'), (req, res) => {
  const {
    name,
    location,
    rows = 10,
    seats_per_row = 12,
    custom_row_counts = '',
    gender_split_default = 'mixed',
    layout_image_url = '',
  } = req.body || {};

  if (!name || !location) {
    return res.status(400).json({ error: 'Venue name and location are required.' });
  }

  const numRows = Math.min(100, Math.max(1, Number(rows) || 10));
  const numCols = Math.min(100, Math.max(1, Number(seats_per_row) || 12));
  const rowCountsMap = parseCustomRowCounts(custom_row_counts);
  const policy = ['mixed', 'gender_split_lr', 'venue_zones'].includes(gender_split_default)
    ? gender_split_default
    : 'mixed';
  const layoutImage = req.file ? `/uploads/${req.file.filename}` : String(layout_image_url || '').trim();

  const existing = db.get('SELECT id FROM venues WHERE name = ?', [name.trim()]);
  if (existing) {
    return res.status(409).json({ error: `Venue "${name.trim()}" already exists.` });
  }

  const venueId = db.transaction((tx) => {
    const result = tx.run(
      `INSERT INTO venues (name, location, capacity, layout_image, rows, seats_per_row, default_layout, gender_split_default)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        name.trim(),
        location.trim(),
        numRows * numCols,
        layoutImage,
        numRows,
        numCols,
        JSON.stringify({ rowCounts: rowCountsMap, maleSide: 'left', femaleSide: 'right' }),
        policy,
      ]
    );
    const actualCap = generateVenueSeats(tx, result.lastInsertRowid, numRows, numCols, policy, rowCountsMap);
    tx.run('UPDATE venues SET capacity = ? WHERE id = ?', [actualCap, result.lastInsertRowid]);
    return result.lastInsertRowid;
  });

  const venue = db.get('SELECT * FROM venues WHERE id = ?', [venueId]);
  res.status(201).json({ venue });
});

/**
 * PATCH /api/admin/venues/:id
 * Updates venue details, hall image, or regenerates grid dimensions.
 */
router.patch('/venues/:id', upload.single('layout_image_file'), (req, res) => {
  const venueId = Number(req.params.id);
  const venue = db.get('SELECT * FROM venues WHERE id = ?', [venueId]);
  if (!venue) return res.status(404).json({ error: 'Venue not found.' });

  const { name, location, rows, seats_per_row, gender_split_default, layout_image_url } = req.body || {};
  const nextRows = rows ? Math.min(100, Math.max(1, Number(rows))) : venue.rows;
  const nextCols = seats_per_row ? Math.min(100, Math.max(1, Number(seats_per_row))) : venue.seats_per_row;
  const nextPolicy = ['mixed', 'gender_split_lr', 'venue_zones'].includes(gender_split_default)
    ? gender_split_default
    : venue.gender_split_default;

  let nextImage = venue.layout_image;
  if (req.file) nextImage = `/uploads/${req.file.filename}`;
  else if (layout_image_url !== undefined) nextImage = String(layout_image_url).trim();

  const dimensionsChanged = nextRows !== venue.rows || nextCols !== venue.seats_per_row;

  db.transaction((tx) => {
    tx.run(
      `UPDATE venues
       SET name = ?, location = ?, rows = ?, seats_per_row = ?, capacity = ?,
           layout_image = ?, gender_split_default = ?, updated_at = datetime('now')
       WHERE id = ?`,
      [
        name ? name.trim() : venue.name,
        location ? location.trim() : venue.location,
        nextRows,
        nextCols,
        nextRows * nextCols,
        nextImage,
        nextPolicy,
        venueId,
      ]
    );
    if (dimensionsChanged) {
      tx.run('DELETE FROM seats WHERE venue_id = ?', [venueId]);
      generateVenueSeats(tx, venueId, nextRows, nextCols, nextPolicy);
    }
  });

  const updated = db.get('SELECT * FROM venues WHERE id = ?', [venueId]);
  res.json({ venue: updated });
});

/**
 * DELETE /api/admin/venues/:id
 * Deletes a venue only if no active events are scheduled in it.
 */
router.delete('/venues/:id', (req, res) => {
  const venueId = Number(req.params.id);
  const activeEvents = db.get(
    `SELECT COUNT(*) AS cnt FROM events WHERE venue_id = ? AND status != 'cancelled'`,
    [venueId]
  )?.cnt || 0;
  if (activeEvents > 0) {
    return res.status(409).json({
      error: `Cannot delete venue — it has ${activeEvents} active event(s) scheduled.`,
    });
  }
  db.run('DELETE FROM venues WHERE id = ?', [venueId]);
  res.json({ ok: true });
});

/**
 * GET /api/admin/venues/:id/seats
 */
router.get('/venues/:id/seats', (req, res) => {
  const venueId = Number(req.params.id);
  const venue = db.get('SELECT * FROM venues WHERE id = ?', [venueId]);
  if (!venue) return res.status(404).json({ error: 'Venue not found.' });

  const seats = db.all(
    `SELECT * FROM seats WHERE venue_id = ?
     ORDER BY LENGTH(row_label) ASC, row_label ASC, seat_number ASC`,
    [venueId]
  );
  res.json({ venue, seats });
});

/**
 * PATCH /api/admin/venues/:id/seats
 * Allows Super Admin to paint individual seat zones (male, female, vip, general)
 * or disable broken/aisle seats, OR apply one-click presets (gender_split_lr / reset_general).
 */
router.patch('/venues/:id/seats', (req, res) => {
  const venueId = Number(req.params.id);
  const venue = db.get('SELECT * FROM venues WHERE id = ?', [venueId]);
  if (!venue) return res.status(404).json({ error: 'Venue not found.' });

  const { preset, updates } = req.body || {};

  db.transaction((tx) => {
    if (preset === 'gender_split_lr' || preset === 'gender_split_rl') {
      const leftZone = preset === 'gender_split_lr' ? 'male' : 'female';
      const rightZone = preset === 'gender_split_lr' ? 'female' : 'male';
      const rowMaxes = tx.all(
        `SELECT row_label, MAX(seat_number) AS max_seat FROM seats WHERE venue_id = ? GROUP BY row_label`,
        [venueId]
      );
      for (const rm of rowMaxes) {
        const half = Math.ceil((rm.max_seat || 12) / 2);
        tx.run(
          `UPDATE seats SET zone = CASE WHEN seat_number <= ? THEN ? ELSE ? END WHERE venue_id = ? AND row_label = ?`,
          [half, leftZone, rightZone, venueId, rm.row_label]
        );
      }
    } else if (preset === 'reset_general') {
      tx.run(`UPDATE seats SET zone = 'general', status = 'active' WHERE venue_id = ?`, [venueId]);
    } else if (Array.isArray(updates)) {
      for (const u of updates) {
        if (!u.id) continue;
        if (u.zone && ['general', 'male', 'female', 'vip', 'faculty'].includes(u.zone)) {
          tx.run('UPDATE seats SET zone = ? WHERE id = ? AND venue_id = ?', [u.zone, Number(u.id), venueId]);
        }
        if (u.status && ['active', 'disabled'].includes(u.status)) {
          tx.run('UPDATE seats SET status = ? WHERE id = ? AND venue_id = ?', [u.status, Number(u.id), venueId]);
        }
      }
    }

    // Recompute active capacity
    const active = tx.get(`SELECT COUNT(*) AS cnt FROM seats WHERE venue_id = ? AND status = 'active'`, [venueId]);
    tx.run('UPDATE venues SET capacity = ? WHERE id = ?', [active?.cnt || 0, venueId]);
  });

  const seats = db.all(
    `SELECT * FROM seats WHERE venue_id = ? ORDER BY LENGTH(row_label) ASC, row_label ASC, seat_number ASC`,
    [venueId]
  );
  res.json({ ok: true, seats });
});

/**
 * GET /api/admin/clubs
 */
router.get('/clubs', (_req, res) => {
  const clubs = db.all(
    `SELECT id, name, category, description, contact_email, approved, can_publish_directly, created_at,
       (SELECT COUNT(*) FROM events e WHERE e.club_id = clubs.id) AS event_count
     FROM clubs
     ORDER BY approved ASC, created_at DESC`
  );
  res.json({ clubs });
});

/**
 * POST /api/admin/clubs
 * Super Admin can create a club account directly (approved by default).
 */
router.post('/clubs', (req, res) => {
  const { name, category, description, contact_email, password, approved = true } = req.body || {};
  if (!name || !contact_email || !password) {
    return res.status(400).json({ error: 'Club name, email, and password are required.' });
  }
  if (password.length < 6) {
    return res.status(400).json({ error: 'Password must be at least 6 characters.' });
  }

  const safeCategory = config.categories.includes(category) ? category : 'Tech';
  const existing = db.get(
    'SELECT id FROM clubs WHERE LOWER(contact_email) = LOWER(?) OR LOWER(name) = LOWER(?)',
    [contact_email.trim(), name.trim()]
  );
  if (existing) {
    return res.status(409).json({ error: 'A club with that name or email already exists.' });
  }

  const hash = bcrypt.hashSync(password, 10);
  const result = db.run(
    `INSERT INTO clubs (name, category, description, contact_email, password_hash, approved, can_publish_directly)
     VALUES (?, ?, ?, ?, ?, ?, 1)`,
    [name.trim(), safeCategory, (description || '').trim(), contact_email.trim().toLowerCase(), hash, approved ? 1 : 0]
  );

  res.status(201).json({
    id: result.lastInsertRowid,
    message: `Club "${name.trim()}" created successfully.`,
  });
});

/**
 * POST /api/admin/clubs/:id/impersonate
 * Allows Super Admin to log directly into any club's portal with one click,
 * storing the original admin identity so they can switch back anytime.
 */
router.post('/clubs/:id/impersonate', (req, res) => {
  const clubId = Number(req.params.id);
  const club = db.get('SELECT * FROM clubs WHERE id = ?', [clubId]);
  if (!club) return res.status(404).json({ error: 'Club not found.' });

  const user = {
    id: club.id,
    role: 'club',
    name: club.name,
    email: club.contact_email,
    category: club.category,
    approved: Boolean(club.approved),
    can_publish_directly: Boolean(club.can_publish_directly),
    impersonatedByAdmin: {
      id: req.auth.id,
      name: req.auth.name,
      email: req.auth.email,
    },
  };
  const token = signToken(user);
  setAuthCookie(res, token);
  res.json({ ok: true, user });
});

/**
 * POST /api/admin/clubs/:id/reset-password
 * Allows Super Admin to reset a club's login password.
 */
router.post('/clubs/:id/reset-password', (req, res) => {
  const clubId = Number(req.params.id);
  const { password } = req.body || {};
  if (!password || password.length < 6) {
    return res.status(400).json({ error: 'New password must be at least 6 characters.' });
  }
  const club = db.get('SELECT id, name FROM clubs WHERE id = ?', [clubId]);
  if (!club) return res.status(404).json({ error: 'Club not found.' });

  const hash = bcrypt.hashSync(password, 10);
  db.run('UPDATE clubs SET password_hash = ? WHERE id = ?', [hash, clubId]);
  res.json({ ok: true, message: `Password updated for ${club.name}.` });
});

/**
 * PATCH /api/admin/clubs/:id
 * Approve/revoke a club account or toggle direct-publish permission.
 */
router.patch('/clubs/:id', (req, res) => {
  const clubId = Number(req.params.id);
  const club = db.get('SELECT * FROM clubs WHERE id = ?', [clubId]);
  if (!club) return res.status(404).json({ error: 'Club not found.' });

  const { approved, can_publish_directly, contact_email } = req.body || {};
  const nextApproved = approved !== undefined ? (approved ? 1 : 0) : club.approved;
  const nextDirect =
    can_publish_directly !== undefined ? (can_publish_directly ? 1 : 0) : club.can_publish_directly;
  let nextEmail = club.contact_email;

  if (contact_email !== undefined) {
    const cleanEmail = String(contact_email || '').trim().toLowerCase();
    if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      return res.status(400).json({ error: 'Please enter a valid email address.' });
    }
    const dup = db.get('SELECT id FROM clubs WHERE LOWER(contact_email) = LOWER(?) AND id != ?', [cleanEmail, clubId]);
    if (dup) {
      return res.status(409).json({ error: `Email "${cleanEmail}" is already assigned to another club.` });
    }
    nextEmail = cleanEmail;
  }

  db.run('UPDATE clubs SET approved = ?, can_publish_directly = ?, contact_email = ? WHERE id = ?', [
    nextApproved,
    nextDirect,
    nextEmail,
    clubId,
  ]);
  res.json({
    ok: true,
    approved: Boolean(nextApproved),
    can_publish_directly: Boolean(nextDirect),
    contact_email: nextEmail,
  });
});

/**
 * DELETE /api/admin/clubs/:id
 * Permanently remove a club account along with its events, members, advisors, and scanners.
 */
router.delete('/clubs/:id', (req, res) => {
  const clubId = Number(req.params.id);
  const club = db.get('SELECT id, name FROM clubs WHERE id = ?', [clubId]);
  if (!club) return res.status(404).json({ error: 'Club not found.' });

  if (String(club.name || '').trim().toLowerCase() === 'student council') {
    return res.status(400).json({
      error: 'The system "Student Council" host club cannot be removed because it hosts campus Fests and Festival Celebrations.',
    });
  }

  const eventCountRow = db.get('SELECT COUNT(*) AS c FROM events WHERE club_id = ?', [clubId]);
  const removedEvents = Number(eventCountRow ? eventCountRow.c : 0);

  db.run('DELETE FROM clubs WHERE id = ?', [clubId]);

  const io = req.app.get('io');
  if (io) io.emit('events:changed', { type: 'club_deleted', club_id: clubId });

  res.json({
    ok: true,
    message: `Removed club "${club.name}"${removedEvents > 0 ? ` and ${removedEvents} associated event(s)` : ''}.`,
  });
});

/**
 * GET /api/admin/events
 * Returns full event details including club info, venue info, organizers, and faculty advisors.
 */
router.get('/events', (_req, res) => {
  const events = db.all(
    `SELECT e.*,
            c.name AS club_name, c.contact_email AS club_email, c.category AS club_category,
            c.contact_phone AS club_phone, c.faculty_advisor AS club_faculty_advisor,
            v.name AS venue_name, v.location AS venue_location, v.capacity AS venue_capacity,
            (SELECT COUNT(*) FROM tickets t WHERE t.event_id = e.id AND t.status != 'cancelled') AS booked_count,
            (SELECT COUNT(*) FROM tickets t WHERE t.event_id = e.id AND t.status = 'checked_in') AS checked_in_count
     FROM events e
     JOIN clubs c ON c.id = e.club_id
     JOIN venues v ON v.id = e.venue_id
     ORDER BY CASE WHEN e.status = 'pending' THEN 0 ELSE 1 END, e.created_at DESC`
  );

  const enriched = events.map((ev) => {
    const organizers = db.all(
      `SELECT m.name, m.roll_number, m.designation, eo.role_in_event AS event_role
       FROM event_organizers eo
       JOIN club_members m ON m.id = eo.club_member_id
       WHERE eo.event_id = ?`,
      [ev.id]
    );
    const advisors = db.all(
      `SELECT name, designation, department, email, phone FROM club_advisors WHERE club_id = ?`,
      [ev.club_id]
    );
    return { ...ev, organizers, advisors };
  });

  res.json({ events: enriched });
});

/**
 * POST /api/admin/events/:id/review
 * Super Admin accepts (publishes) or rejects (cancels) a club event.
 * - Accept: publishes the event & sends an approval notification to the club.
 * - Reject: requires a written reason in `note` & sends a rejection notification with the reason to the club.
 */
router.post('/events/:id/review', (req, res) => {
  const eventId = Number(req.params.id);
  const event = db.get(
    `SELECT e.*, c.name AS club_name, c.contact_email AS club_email
     FROM events e JOIN clubs c ON c.id = e.club_id
     WHERE e.id = ?`,
    [eventId]
  );
  if (!event) return res.status(404).json({ error: 'Event not found.' });

  const { decision, note = '' } = req.body || {};
  if (!['accept', 'reject'].includes(decision)) {
    return res.status(400).json({ error: 'Decision must be "accept" or "reject".' });
  }

  const cleanNote = String(note || '').trim();
  if (decision === 'reject' && !cleanNote) {
    return res.status(400).json({ error: 'Please write a reason in the notes before rejecting an event.' });
  }

  const nextStatus = decision === 'accept' ? 'published' : 'cancelled';
  const finalNote = cleanNote || (decision === 'accept' ? 'Approved by Super Admin' : '');
  const reviewer = `${req.auth.name} (Super Admin)`;

  db.run(
    `UPDATE events
     SET status = ?, review_note = ?, reviewed_by = ?, updated_at = datetime('now')
     WHERE id = ?`,
    [nextStatus, finalNote, reviewer, eventId]
  );

  // Create persistent notification for the respective club
  const notifType = decision === 'accept' ? 'approved' : 'rejected';
  const notifTitle =
    decision === 'accept'
      ? `Event Approved: ${event.title}`
      : `Event Not Approved: ${event.title}`;
  const notifMessage =
    decision === 'accept'
      ? `Your event "${event.title}" (${event.event_date}) has been accepted and published live by ${reviewer}.${cleanNote ? ` Note: ${cleanNote}` : ''}`
      : `Your event "${event.title}" (${event.event_date}) was not approved by ${reviewer}. Reason: ${cleanNote}`;

  db.run(
    `INSERT INTO club_notifications (club_id, event_id, type, title, message, created_by)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [event.club_id, eventId, notifType, notifTitle, notifMessage, reviewer]
  );

  // Also notify the club via email (non-blocking)
  if (event.club_email) {
    sendEventDecisionEmail({
      to: event.club_email,
      clubName: event.club_name,
      eventTitle: event.title,
      eventDate: event.event_date,
      decision: notifType,
      reviewer,
      note: cleanNote,
    }).catch(() => {});
  }

  const io = req.app.get('io');
  if (io) {
    io.to(`event:${eventId}`).emit('event:updated', { eventId, type: 'admin_review', status: nextStatus });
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
              club_name: event.club_name,
              requires_qr: event.requires_qr,
              is_compulsory: event.is_compulsory,
              compulsory_for: event.compulsory_for,
            }
          : null,
    });
    io.emit(`club:notification:${event.club_id}`, {
      eventId,
      type: notifType,
      title: notifTitle,
      message: notifMessage,
    });
  }

  res.json({
    ok: true,
    status: nextStatus,
    message:
      decision === 'accept'
        ? `Event "${event.title}" accepted & published! ${event.club_name} has been notified.`
        : `Event "${event.title}" rejected. ${event.club_name} has been notified with your reason.`,
  });
});

/**
 * PATCH /api/admin/events/:id
 * Super Admin can moderate any event status and override group bookings,
 * seating policy (e.g., gender_split_lr), or re-check mode.
 */
router.patch('/events/:id', (req, res) => {
  const eventId = Number(req.params.id);
  const event = db.get('SELECT * FROM events WHERE id = ?', [eventId]);
  if (!event) return res.status(404).json({ error: 'Event not found.' });

  const { status, allow_group_booking, max_group_size, seating_policy, recheck_mode } = req.body || {};
  const nextStatus = ['draft', 'pending', 'published', 'cancelled'].includes(status) ? status : event.status;
  const nextGroup = allow_group_booking !== undefined ? (allow_group_booking ? 1 : 0) : event.allow_group_booking;
  const nextMaxGroup = max_group_size !== undefined ? Math.min(10, Math.max(1, Number(max_group_size))) : event.max_group_size;
  const nextPolicy = ['mixed', 'gender_split_lr', 'venue_zones'].includes(seating_policy)
    ? seating_policy
    : event.seating_policy;
  const nextRecheck = recheck_mode !== undefined ? (recheck_mode ? 1 : 0) : event.recheck_mode;

  db.run(
    `UPDATE events
     SET status = ?, allow_group_booking = ?, max_group_size = ?, seating_policy = ?, recheck_mode = ?, updated_at = datetime('now')
     WHERE id = ?`,
    [nextStatus, nextGroup, nextMaxGroup, nextPolicy, nextRecheck, eventId]
  );

  // Sync available event seat zones if Super Admin switched seating_policy
  if (nextPolicy !== event.seating_policy) {
    const venue = db.get('SELECT seats_per_row FROM venues WHERE id = ?', [event.venue_id]);
    const half = Math.ceil((venue?.seats_per_row || 12) / 2);
    if (nextPolicy === 'gender_split_lr') {
      db.run(
        `UPDATE event_seats SET zone = CASE WHEN seat_number <= ? THEN 'male' ELSE 'female' END
         WHERE event_id = ? AND status = 'available'`,
        [half, eventId]
      );
    } else if (nextPolicy === 'mixed') {
      db.run(
        `UPDATE event_seats SET zone = 'general' WHERE event_id = ? AND status = 'available' AND zone != 'vip'`,
        [eventId]
      );
    }
  }

  const io = req.app.get('io');
  if (io) {
    io.to(`event:${eventId}`).emit('event:updated', { eventId, type: 'admin_update' });
    io.emit('events:changed', { eventId, status: nextStatus });
  }

  res.json({ ok: true, event: db.get('SELECT * FROM events WHERE id = ?', [eventId]) });
});

/**
 * DELETE /api/admin/events/:id
 * Permanently removes an event along with its seats, tickets, check-ins, organizers, scanners, and reviews.
 */
router.delete('/events/:id', (req, res) => {
  const eventId = Number(req.params.id);
  const event = db.get('SELECT id, title FROM events WHERE id = ?', [eventId]);
  if (!event) return res.status(404).json({ error: 'Event not found.' });

  const bookedCount =
    db.get(`SELECT COUNT(*) AS cnt FROM tickets WHERE event_id = ? AND status != 'cancelled'`, [eventId])?.cnt || 0;

  db.run('DELETE FROM events WHERE id = ?', [eventId]);

  const io = req.app.get('io');
  if (io) {
    io.emit('events:changed', { eventId, type: 'deleted' });
  }

  res.json({
    ok: true,
    message: `Removed event "${event.title}"${bookedCount > 0 ? ` (${bookedCount} ticket(s) cleared)` : ''}.`,
  });
});

/**
 * DELETE /api/admin/events/:eventId/tickets/:ticketId
 * Super Admin ONLY: removes any registered (booked), checked-in, or cancelled attendee from an event,
 * freeing their seat/capacity back to available immediately.
 */
router.delete('/events/:eventId/tickets/:ticketId', (req, res) => {
  const eventId = Number(req.params.eventId);
  const ticketId = Number(req.params.ticketId);
  const event = db.get('SELECT id, title FROM events WHERE id = ?', [eventId]);
  if (!event) return res.status(404).json({ error: 'Event not found.' });

  const ticket = db.get(
    `SELECT t.id, t.status, t.assigned_seat_id, t.seat_label, t.roll_number, u.name AS student_name
     FROM tickets t
     LEFT JOIN users u ON u.id = t.user_id
     WHERE t.id = ? AND t.event_id = ?`,
    [ticketId, eventId]
  );
  if (!ticket) return res.status(404).json({ error: 'Ticket record not found.' });

  db.transaction((tx) => {
    if (ticket.assigned_seat_id) {
      tx.run(`UPDATE event_seats SET status = 'available' WHERE id = ? AND event_id = ?`, [
        ticket.assigned_seat_id,
        eventId,
      ]);
    }
    tx.run('DELETE FROM tickets WHERE id = ? AND event_id = ?', [ticket.id, eventId]);
    tx.run(
      `INSERT INTO corrections_log (correction_type, related_item, note, created_by)
       VALUES ('Super Admin Attendee Removed', ?, ?, ?)`,
      [
        `${event.title} — ${ticket.roll_number}`,
        `Removed ${ticket.status} attendee ${ticket.student_name || ticket.roll_number}${ticket.seat_label ? ` (freed seat ${ticket.seat_label})` : ''}.`,
        req.auth.email || req.auth.name || 'super_admin',
      ]
    );
  });

  const io = req.app.get('io');
  if (io) {
    io.to(`event:${eventId}`).emit('event:updated', { eventId, type: 'attendee_removed' });
    io.emit('events:changed', { eventId, type: 'attendee_removed' });
  }

  res.json({
    ok: true,
    message: `Removed ${ticket.student_name || ticket.roll_number} (${ticket.status})${ticket.seat_label ? ` and freed seat ${ticket.seat_label}` : ''}.`,
  });
});

/**
 * GET /api/admin/settings & PUT /api/admin/settings
 * Live configuration for college branding, roll number regex, email domain, and policies.
 */
router.get('/settings', (_req, res) => {
  res.json({ settings: db.getSettings() });
});

/**
 * GET /api/admin/notifications
 * Returns recent club update alerts (e.g. post-publish seating plan edits) for Super Admin.
 */
router.get('/notifications', (_req, res) => {
  const notifications = db.all(
    `SELECT * FROM admin_notifications ORDER BY created_at DESC, id DESC LIMIT 30`
  );
  const unread_count = notifications.filter((n) => !n.is_read).length;
  res.json({ notifications, unread_count });
});

/**
 * POST /api/admin/notifications/read
 * Marks all Super Admin notifications as read.
 */
router.post('/notifications/read', (_req, res) => {
  db.run('UPDATE admin_notifications SET is_read = 1 WHERE is_read = 0');
  res.json({ ok: true });
});

/**
 * POST /api/admin/test-email
 * Sends a live test email using the active SMTP config and returns exact success or error details.
 */
router.post('/test-email', async (req, res) => {
  const to = String(req.body?.to || req.auth?.email || '').trim();
  if (!to || !to.includes('@')) {
    return res.status(400).json({ error: 'Please provide a valid recipient email address.' });
  }
  const result = await sendTestEmail(to);
  if (!result.ok) {
    return res.status(502).json({ error: result.error || 'Failed to send test email.', ...result });
  }
  res.json({ ok: true, message: `Test email sent successfully to ${to}! Check your inbox.` });
});

/**
 * POST /api/admin/change-email
 * Allows the signed-in Super Admin to update their login email (requires current password confirmation).
 */
router.post('/change-email', (req, res) => {
  const currentPassword = String(req.body?.current_password || '');
  const cleanEmail = String(req.body?.new_email || '').trim().toLowerCase();
  if (!currentPassword || !cleanEmail) {
    return res.status(400).json({ error: 'New email address and current password are required.' });
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
    return res.status(400).json({ error: 'Please enter a valid email address.' });
  }
  const admin = db.get('SELECT * FROM admins WHERE id = ?', [req.auth.id]);
  if (!admin || !bcrypt.compareSync(currentPassword, admin.password_hash)) {
    return res.status(401).json({ error: 'Current password is incorrect.' });
  }
  const dup = db.get('SELECT id FROM admins WHERE LOWER(email) = LOWER(?) AND id != ?', [cleanEmail, admin.id]);
  if (dup) {
    return res.status(409).json({ error: `Another Super Admin account already uses "${cleanEmail}".` });
  }

  db.run('UPDATE admins SET email = ? WHERE id = ?', [cleanEmail, admin.id]);
  const updatedUser = { id: admin.id, role: 'super_admin', name: admin.name, email: cleanEmail };
  const token = signToken(updatedUser);
  setAuthCookie(res, token);

  res.json({
    ok: true,
    email: cleanEmail,
    message: `Super Admin login email updated to ${cleanEmail}!`,
  });
});

router.put('/settings', (req, res) => {
  const allowedKeys = [
    'college_name',
    'college_short_name',
    'college_logo_url',
    'theme_primary',
    'theme_accent',
    'theme_bg',
    'roll_number_regex',
    'allowed_email_domain',
    'allow_group_booking_default',
    'max_group_size_default',
    'default_seating_policy',
    'require_event_approval',
  ];

  const body = req.body || {};
  for (const key of allowedKeys) {
    if (body[key] !== undefined) {
      db.setSetting(key, body[key]);
    }
  }

  res.json({ ok: true, settings: db.getSettings() });
});

/**
 * GET /api/admin/backup/sqlite
 * Downloads a complete snapshot of the live SQLite database for offline backups.
 */
router.get('/backup/sqlite', (_req, res) => {
  const buf = db.exportDatabaseBuffer();
  const stamp = new Date().toISOString().slice(0, 10);
  res.setHeader('Content-Type', 'application/octet-stream');
  res.setHeader('Content-Disposition', `attachment; filename="amrita-tickets-backup-${stamp}.sqlite"`);
  res.send(buf);
});

module.exports = router;
