const express = require('express');
const db = require('../db/database');
const { requireAuth } = require('../middleware/auth');
const { allocateSeatAtCheckIn } = require('../services/seatAllocator');
const { sendSeatAssignedEmail } = require('../services/emailService');

const router = express.Router();

// Accessible by event-scoped scanners, owning clubs, student council, or super_admin
router.use(requireAuth(['scanner', 'club', 'council', 'super_admin']));

/**
 * Resolves and authorizes the target event for the current staff member.
 * - Scanners are strictly locked to their assigned event_id.
 * - Clubs can only scan events they own.
 * - Super Admin can scan any event.
 */
function resolveAuthorizedEvent(auth, requestedEventId) {
  let eventId = requestedEventId ? Number(requestedEventId) : null;

  if (auth.role === 'scanner') {
    eventId = auth.event_id;
  }
  if (!eventId) return null;

  const event = db.get(
    `SELECT e.*, v.name AS venue_name, v.location AS venue_location, c.name AS club_name
     FROM events e
     JOIN venues v ON v.id = e.venue_id
     JOIN clubs c ON c.id = e.club_id
     WHERE e.id = ?`,
    [eventId]
  );

  if (!event) return null;
  if (auth.role === 'club' && event.club_id !== auth.id) return null;
  return event;
}

/**
 * GET /api/scanner/context?event_id=
 * Returns event metadata, live check-in stats, re-check mode status, and recent scans.
 */
router.get('/context', (req, res) => {
  const event = resolveAuthorizedEvent(req.auth, req.query.event_id);
  if (!event) {
    // If club/admin hasn't selected an event yet, return their scannable events list
    if (req.auth.role === 'club') {
      const events = db.all(
        `SELECT id, title, event_date, start_time, end_time, recheck_mode FROM events WHERE club_id = ? AND status != 'cancelled' ORDER BY event_date DESC`,
        [req.auth.id]
      );
      return res.json({ event: null, availableEvents: events });
    }
    if (req.auth.role === 'super_admin' || req.auth.role === 'council') {
      const events = db.all(
        `SELECT id, title, event_date, start_time, end_time, recheck_mode FROM events WHERE status != 'cancelled' ORDER BY event_date DESC`
      );
      return res.json({ event: null, availableEvents: events });
    }
    return res.status(403).json({ error: 'Not authorized for this event.' });
  }

  const booked = db.get(
    `SELECT COUNT(*) AS cnt FROM tickets WHERE event_id = ? AND status != 'cancelled'`,
    [event.id]
  )?.cnt || 0;
  const checkedIn = db.get(
    `SELECT COUNT(*) AS cnt FROM tickets WHERE event_id = ? AND status = 'checked_in'`,
    [event.id]
  )?.cnt || 0;
  const recheckCount = db.get(
    `SELECT COUNT(*) AS cnt FROM recheck_logs WHERE event_id = ?`,
    [event.id]
  )?.cnt || 0;

  const recentScans = db.all(
    `SELECT ch.id, ch.mode, ch.assigned_seat_label, ch.timestamp, ch.staff_name,
            t.roll_number, u.name AS attendee_name
     FROM checkins ch
     JOIN tickets t ON t.id = ch.ticket_id
     JOIN users u ON u.id = t.user_id
     WHERE ch.event_id = ?
     ORDER BY ch.id DESC
     LIMIT 12`,
    [event.id]
  );

  const checkedInList = db.all(
    `SELECT t.id, t.roll_number, t.seat_label, t.checked_in_at, t.gender,
            u.name AS attendee_name, u.department, u.section, u.year
     FROM tickets t
     JOIN users u ON u.id = t.user_id
     WHERE t.event_id = ? AND t.status = 'checked_in'
     ORDER BY t.checked_in_at DESC, t.id DESC`,
    [event.id]
  );

  res.json({
    event,
    stats: {
      capacity: event.capacity,
      booked,
      checked_in: checkedIn,
      pending: Math.max(0, booked - checkedIn),
      rechecks: recheckCount,
    },
    recentScans,
    checkedInList,
  });
});

/**
 * POST /api/scanner/recheck-toggle
 * Enables or disables re-check mode for an event (club or super_admin).
 */
router.post('/recheck-toggle', (req, res) => {
  if (!['club', 'council', 'super_admin'].includes(req.auth.role)) {
    return res.status(403).json({ error: 'Only Club organizers, Student Council, or Super Admin can toggle re-check mode.' });
  }

  const { event_id, enabled, window_label } = req.body || {};
  const event = resolveAuthorizedEvent(req.auth, event_id);
  if (!event) return res.status(404).json({ error: 'Event not found or unauthorized.' });

  const flag = enabled ? 1 : 0;
  const label = String(window_label || event.recheck_window_label || 'Post-Break Re-Check').trim();
  db.run(
    `UPDATE events SET recheck_mode = ?, recheck_window_label = ?, updated_at = datetime('now') WHERE id = ?`,
    [flag, label, event.id]
  );

  const io = req.app.get('io');
  if (io) {
    io.to(`event:${event.id}`).emit('event:updated', { eventId: event.id, type: 'recheck_toggle' });
  }

  res.json({ ok: true, recheck_mode: Boolean(flag), recheck_window_label: label });
});

/**
 * POST /api/scanner/scan
 * Core QR check-in & re-check endpoint.
 * Returns structured status:
 *  - 'valid'           (fresh check-in + newly assigned seat)
 *  - 'recheck_valid'   (re-check mode ON & previously checked-in ticket verified)
 *  - 'already_scanned' (already checked in while re-check mode is OFF)
 *  - 'invalid'         (unknown QR, wrong event, cancelled, or not yet checked in during re-check)
 */
router.post('/scan', async (req, res) => {
  const { qr_token, event_id } = req.body || {};
  const token = String(qr_token || '').trim();

  if (!token) {
    return res.status(400).json({ status: 'invalid', message: 'QR token is empty.' });
  }

  const event = resolveAuthorizedEvent(req.auth, event_id);
  if (!event) {
    return res.status(403).json({ status: 'invalid', message: 'No authorized event selected for scanner.' });
  }

  const ticket = db.get(
    `SELECT t.*, u.name AS attendee_name, u.section, u.year, u.phone
     FROM tickets t
     JOIN users u ON u.id = t.user_id
     WHERE t.qr_token = ?`,
    [token]
  );

  if (!ticket) {
    return res.status(404).json({
      status: 'invalid',
      message: 'Invalid QR code — ticket not found in system.',
    });
  }

  if (ticket.event_id !== event.id) {
    const otherEvent = db.get('SELECT title FROM events WHERE id = ?', [ticket.event_id]);
    return res.status(400).json({
      status: 'invalid',
      message: `Wrong event! This ticket is for "${otherEvent?.title || 'another event'}", not "${event.title}".`,
    });
  }

  if (ticket.status === 'cancelled') {
    return res.status(400).json({
      status: 'invalid',
      message: 'This ticket was cancelled by the student.',
    });
  }

  // Case 1: Ticket already checked in
  if (ticket.status === 'checked_in') {
    if (event.recheck_mode) {
      // Log re-check verification with timestamp
      db.transaction((tx) => {
        tx.run(
          `INSERT INTO recheck_logs (ticket_id, event_id, staff_id, staff_role, staff_name, window_label, mode)
           VALUES (?, ?, ?, ?, ?, ?, 'recheck')`,
          [
            ticket.id,
            event.id,
            req.auth.id,
            req.auth.role,
            req.auth.name,
            event.recheck_window_label || 'Re-Check Window',
          ]
        );
        tx.run(
          `INSERT INTO checkins (ticket_id, event_id, staff_id, staff_role, staff_name, assigned_seat_label, mode)
           VALUES (?, ?, ?, ?, ?, ?, 'recheck')`,
          [ticket.id, event.id, req.auth.id, req.auth.role, req.auth.name, ticket.seat_label]
        );
      });

      const io = req.app.get('io');
      if (io) {
        io.to(`event:${event.id}`).emit('event:updated', { eventId: event.id, type: 'recheck' });
      }

      return res.json({
        status: 'recheck_valid',
        message: `Re-Check Verified (${event.recheck_window_label || 'Re-Check Window'})`,
        attendee: {
          name: ticket.attendee_name,
          roll_number: ticket.roll_number,
          section: ticket.section,
          year: ticket.year,
          gender: ticket.gender,
          seat_label: ticket.seat_label,
          checked_in_at: ticket.checked_in_at,
        },
      });
    }

    // Re-check mode is OFF -> flag duplicate scan
    return res.status(409).json({
      status: 'already_scanned',
      message: `Already checked in at ${ticket.checked_in_at} (Seat ${ticket.seat_label}).`,
      attendee: {
        name: ticket.attendee_name,
        roll_number: ticket.roll_number,
        section: ticket.section,
        year: ticket.year,
        gender: ticket.gender,
        seat_label: ticket.seat_label,
        checked_in_at: ticket.checked_in_at,
      },
    });
  }

  // Case 2: First-time check-in -> Atomically allocate seat & update ticket
  let assignedSeat;
  let checkedInAt;
  try {
    const result = db.transaction((tx) => {
      // Re-verify inside transaction to prevent concurrent double check-in
      const freshTicket = tx.get('SELECT * FROM tickets WHERE id = ?', [ticket.id]);
      if (freshTicket.status === 'checked_in') {
        const err = new Error(`Already checked in (Seat ${freshTicket.seat_label}).`);
        err.statusCode = 409;
        err.code = 'ALREADY_SCANNED';
        throw err;
      }

      const seat =
        event.requires_seating === 0
          ? { id: null, label: 'General Entry', row_label: '', seat_number: '', zone: 'general' }
          : allocateSeatAtCheckIn(tx, event, freshTicket);
      const nowIso = new Date().toISOString().replace('T', ' ').slice(0, 19);

      tx.run(
        `UPDATE tickets
         SET status = 'checked_in', assigned_seat_id = ?, seat_label = ?, checked_in_at = ?
         WHERE id = ?`,
        [seat.id, seat.label, nowIso, ticket.id]
      );

      tx.run(
        `INSERT INTO checkins (ticket_id, event_id, staff_id, staff_role, staff_name, assigned_seat_label, mode)
         VALUES (?, ?, ?, ?, ?, ?, 'checkin')`,
        [ticket.id, event.id, req.auth.id, req.auth.role, req.auth.name, seat.label]
      );

      return { seat, nowIso };
    });
    assignedSeat = result.seat;
    checkedInAt = result.nowIso;
  } catch (err) {
    if (err.code === 'ALREADY_SCANNED') {
      return res.status(409).json({ status: 'already_scanned', message: err.message });
    }
    return res.status(err.statusCode || 500).json({ status: 'invalid', message: err.message });
  }

  // Real-time Socket.IO broadcasts:
  // 1) Push instant seat assignment to the student's live ticket page
  // 2) Refresh the club's live seat grid & dashboard counters
  const io = req.app.get('io');
  if (io) {
    io.to(`ticket:${ticket.qr_token}`).emit('ticket:seat_assigned', {
      qr_token: ticket.qr_token,
      status: 'checked_in',
      seat_label: assignedSeat.label,
      seat_row: assignedSeat.row_label,
      seat_num: assignedSeat.seat_number,
      seat_zone: assignedSeat.zone,
      checked_in_at: checkedInAt,
    });
    io.to(`event:${event.id}`).emit('event:updated', {
      eventId: event.id,
      type: 'checkin',
      seatLabel: assignedSeat.label,
    });
  }

  // Send seat assignment confirmation email asynchronously
  sendSeatAssignedEmail({
    student: { name: ticket.attendee_name, roll_number: ticket.roll_number, email: ticket.email },
    event,
    venue: { name: event.venue_name, location: event.venue_location },
    ticket,
    seat: assignedSeat,
  }).catch(() => {});

  res.json({
    status: 'valid',
    message: `Checked In! Assigned Seat: Row ${assignedSeat.row_label}, Seat ${assignedSeat.seat_number} (${assignedSeat.label})`,
    attendee: {
      name: ticket.attendee_name,
      roll_number: ticket.roll_number,
      section: ticket.section,
      year: ticket.year,
      gender: ticket.gender,
      seat_label: assignedSeat.label,
      seat_row: assignedSeat.row_label,
      seat_num: assignedSeat.seat_number,
      seat_zone: assignedSeat.zone,
      checked_in_at: checkedInAt,
    },
  });
});

module.exports = router;
