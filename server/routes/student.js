const express = require('express');
const crypto = require('crypto');
const db = require('../db/database');
const { generateQrToken } = require('../services/qrService');
const { sendBookingConfirmationEmail } = require('../services/emailService');
const { normalizeRollNumber, canonicalRollKey } = require('../middleware/security');

const router = express.Router();

/**
 * Validates a single student entry against live Super Admin platform settings
 * (configurable roll number regex and optional allowed college email domain).
 */
function validateStudentEntry(entry, settings) {
  const name = String(entry.name || '').trim();
  const roll_number = normalizeRollNumber(entry.roll_number);
  const email = String(entry.email || '').trim().toLowerCase();
  const department = String(entry.department || '').trim().toUpperCase();
  const section = String(entry.section || '').trim().toUpperCase();
  const year = String(entry.year || '').trim();
  const phone = String(entry.phone || '').trim();
  const gender = ['M', 'F', 'Other'].includes(entry.gender) ? entry.gender : 'Other';

  if (!name || !roll_number || !email) {
    return { error: 'Name, roll number, and email are required for every attendee.' };
  }

  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return { error: `Invalid email address: ${email}` };
  }

  const allowedDomain = (settings.allowed_email_domain || 'av.students.amrita.edu').trim().toLowerCase();
  if (allowedDomain && !email.endsWith(`@${allowedDomain}`) && !email.endsWith(`.${allowedDomain}`)) {
    return {
      error: `Please use your official college student email ending with @${allowedDomain} (e.g. av.sc.u4cse24001@${allowedDomain}).`,
    };
  }

  const rollPattern = (settings.roll_number_regex || '').trim();
  if (rollPattern) {
    try {
      const re = new RegExp(rollPattern, 'i');
      if (!re.test(roll_number)) {
        return {
          error: `Roll number "${roll_number}" does not match the required college format.`,
        };
      }
    } catch (_) {
      // Ignore malformed admin regex
    }
  }

  return {
    data: { name, roll_number, email, department, section, year, phone, gender },
  };
}

/**
 * POST /api/student/book
 * Fast-flow ticket booking (single attendee or group booking if enabled on the event).
 */
router.post('/book', async (req, res) => {
  const { event_id, attendees, ...singleAttendee } = req.body || {};
  const eventId = Number(event_id);

  if (!eventId) {
    return res.status(400).json({ error: 'event_id is required.' });
  }

  const event = db.get(
    `SELECT e.*, v.name AS venue_name, v.location AS venue_location
     FROM events e
     JOIN venues v ON v.id = e.venue_id
     WHERE e.id = ?`,
    [eventId]
  );

  if (!event || event.status !== 'published') {
    return res.status(404).json({ error: 'This event is not open for booking.' });
  }

  if (event.requires_qr === 0) {
    return res.status(400).json({
      error: 'This is an open-entry campus event — no QR ticket booking is required. Simply walk in at the venue!',
    });
  }

  const rawList = Array.isArray(attendees) && attendees.length > 0 ? attendees : [singleAttendee];

  if (rawList.length > 1) {
    if (!event.allow_group_booking) {
      return res.status(400).json({ error: 'Group bookings are not enabled for this event.' });
    }
    if (rawList.length > event.max_group_size) {
      return res.status(400).json({
        error: `Maximum group size for this event is ${event.max_group_size}.`,
      });
    }
  }

  const settings = db.getSettings();
  const validated = [];
  const seenRolls = new Set();
  const seenEmails = new Set();

  for (const item of rawList) {
    const check = validateStudentEntry(item, settings);
    if (check.error) {
      return res.status(400).json({ error: check.error });
    }
    const rollKey = canonicalRollKey(check.data.roll_number);
    if (seenRolls.has(rollKey)) {
      return res.status(400).json({
        error: `Duplicate roll number in group: ${check.data.roll_number}`,
      });
    }
    if (seenEmails.has(check.data.email)) {
      return res.status(400).json({
        error: `Duplicate email in group: ${check.data.email}`,
      });
    }
    seenRolls.add(rollKey);
    seenEmails.add(check.data.email);
    validated.push({
      ...check.data,
      designated_seat_id: item.designated_seat_id ? Number(item.designated_seat_id) : null,
    });
  }

  // Enforce Eligible Years restriction (if configured on the event)
  const allowedYearsList = String(event.allowed_years || '')
    .split(',')
    .map((y) => y.trim())
    .filter(Boolean);
  if (allowedYearsList.length > 0) {
    for (const stu of validated) {
      if (!allowedYearsList.includes(stu.year)) {
        return res.status(403).json({
          error: `This event is restricted to: ${allowedYearsList.join(', ')}. (${stu.year || 'Unspecified year'} is not eligible.)`,
        });
      }
    }
  }

  const groupCode = validated.length > 1 ? `GRP-${crypto.randomBytes(4).toString('hex').toUpperCase()}` : null;

  let createdTickets;
  try {
    createdTickets = db.transaction((tx) => {
      const countRow = tx.get(
        `SELECT COUNT(*) AS cnt FROM tickets WHERE event_id = ? AND status != 'cancelled'`,
        [eventId]
      );
      const currentBooked = countRow ? countRow.cnt : 0;
      if (!event.unlimited_capacity && currentBooked + validated.length > event.capacity) {
        const remaining = Math.max(0, event.capacity - currentBooked);
        const err = new Error(
          remaining === 0
            ? 'This event is sold out.'
            : `Only ${remaining} ticket(s) remaining for this event.`
        );
        err.statusCode = 409;
        throw err;
      }

      const results = [];
      for (const stu of validated) {
        const stuRollKey = canonicalRollKey(stu.roll_number);
        const dup = tx.get(
          `SELECT id, roll_number, email FROM tickets
           WHERE event_id = ? AND status != 'cancelled'
             AND (
               UPPER(roll_number) = UPPER(?)
               OR REPLACE(REPLACE(REPLACE(REPLACE(UPPER(roll_number), '.', ''), '-', ''), '_', ''), ' ', '') = ?
               OR LOWER(email) = LOWER(?)
             )
           LIMIT 1`,
          [eventId, stu.roll_number, stuRollKey, stu.email]
        );
        if (dup) {
          const err = new Error(
            `A ticket already exists for this event with roll number ${stu.roll_number} or email ${stu.email}. One ticket per student per event is enforced.`
          );
          err.statusCode = 409;
          throw err;
        }

        let user = tx.get(
          `SELECT * FROM users WHERE UPPER(roll_number) = UPPER(?) OR LOWER(email) = LOWER(?) LIMIT 1`,
          [stu.roll_number, stu.email]
        );
        if (user) {
          const conflict = tx.get(
            `SELECT id FROM users WHERE (UPPER(roll_number) = UPPER(?) OR LOWER(email) = LOWER(?)) AND id != ?`,
            [stu.roll_number, stu.email, user.id]
          );
          if (conflict) {
            const err = new Error(
              `Roll number ${stu.roll_number} and email ${stu.email} belong to different registered students.`
            );
            err.statusCode = 409;
            throw err;
          }
          tx.run(
            `UPDATE users SET name = ?, department = ?, section = ?, year = ?, gender = ?, phone = ? WHERE id = ?`,
            [stu.name, stu.department, stu.section, stu.year, stu.gender, stu.phone, user.id]
          );
        } else {
          const uRes = tx.run(
            `INSERT INTO users (name, roll_number, department, section, year, gender, email, phone)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
            [stu.name, stu.roll_number, stu.department, stu.section, stu.year, stu.gender, stu.email, stu.phone]
          );
          user = { id: uRes.lastInsertRowid, ...stu };
        }

        let assignedSeatId = null;
        let seatLabel = null;
        if (event.requires_seating !== 0 && event.allocation_mode === 'designated' && stu.designated_seat_id) {
          const seat = tx.get(
            `SELECT * FROM event_seats
             WHERE id = ? AND event_id = ? AND status = 'available' AND zone NOT IN ('vip', 'faculty')`,
            [stu.designated_seat_id, eventId]
          );
          if (!seat) {
            const err = new Error('Selected seat is unavailable or reserved for VIP/Faculty.');
            err.statusCode = 409;
            throw err;
          }
          if (event.seating_policy !== 'mixed') {
            if (stu.gender === 'M' && seat.zone === 'female') {
              const err = new Error('Selected seat is in the Female seating section.');
              err.statusCode = 403;
              throw err;
            }
            if (stu.gender === 'F' && seat.zone === 'male') {
              const err = new Error('Selected seat is in the Male seating section.');
              err.statusCode = 403;
              throw err;
            }
          }
          tx.run(`UPDATE event_seats SET status = 'booked' WHERE id = ?`, [seat.id]);
          assignedSeatId = seat.id;
          seatLabel = seat.label;
        }

        const qrToken = generateQrToken();
        const paymentStatus = event.is_paid ? 'pending' : 'free';
        const tRes = tx.run(
          `INSERT INTO tickets
            (event_id, user_id, roll_number, email, gender, group_code, qr_token,
             assigned_seat_id, seat_label, status, payment_status)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'booked', ?)`,
          [
            eventId,
            user.id,
            stu.roll_number,
            stu.email,
            stu.gender,
            groupCode,
            qrToken,
            assignedSeatId,
            seatLabel,
            paymentStatus,
          ]
        );

        results.push({
          ticket: {
            id: tRes.lastInsertRowid,
            event_id: eventId,
            qr_token: qrToken,
            seat_label: seatLabel,
            group_code: groupCode,
            status: 'booked',
            payment_status: paymentStatus,
          },
          student: stu,
        });
      }
      return results;
    });
  } catch (err) {
    return res.status(err.statusCode || 500).json({ error: err.message || 'Booking failed.' });
  }

  // Throttle Socket.IO broadcasts during high-concurrency rushes (e.g. 700+ students booking at once)
  // so 700 bookings never trigger 700 x 700 = 490,000 simultaneous client reloads.
  const io = req.app.get('io');
  if (io) {
    const now = Date.now();
    if (!router._lastEventEmit) router._lastEventEmit = new Map();
    const lastEv = router._lastEventEmit.get(eventId) || 0;
    if (now - lastEv >= 1500) {
      router._lastEventEmit.set(eventId, now);
      io.to(`event:${eventId}`).emit('event:updated', { eventId, type: 'booking' });
    }
    if (!router._lastGlobalEmit || now - router._lastGlobalEmit >= 3000) {
      router._lastGlobalEmit = now;
      io.emit('events:changed', { eventId, type: 'booking' });
    }
  }

  // Send confirmation emails asynchronously in the background so slow/throttled SMTP
  // NEVER delays or times out instant QR ticket generation during 700-student rushes.
  Promise.allSettled(
    createdTickets.map((item) =>
      sendBookingConfirmationEmail({
        student: item.student,
        event,
        venue: { name: event.venue_name, location: event.venue_location },
        ticket: item.ticket,
      })
    )
  ).catch(() => {});

  res.status(201).json({
    message:
      createdTickets.length > 1
        ? `Group booking confirmed for ${createdTickets.length} students!`
        : 'Ticket booked! Your live QR pass is ready below (confirmation email sent in background).',
    tickets: createdTickets.map((c) => ({ ...c.ticket, student_name: c.student.name, roll_number: c.student.roll_number })),
    emailPreviews: [],
  });
});

/**
 * GET /api/student/tickets?query=roll_or_email
 */
router.get('/tickets', (req, res) => {
  const query = String(req.query.query || '').trim();
  if (!query) {
    return res.status(400).json({ error: 'Enter your roll number or email to view your tickets.' });
  }

  const tickets = db.all(
    `SELECT
       t.*,
       u.name AS student_name,
       u.section,
       u.year,
       e.title AS event_title,
       e.category AS event_category,
       e.event_date,
       e.start_time,
       e.end_time,
       e.status AS event_status,
       c.name AS club_name,
       v.name AS venue_name,
       v.location AS venue_location
     FROM tickets t
     JOIN users u ON u.id = t.user_id
     JOIN events e ON e.id = t.event_id
     JOIN clubs c ON c.id = e.club_id
     JOIN venues v ON v.id = e.venue_id
     WHERE UPPER(t.roll_number) = UPPER(?) OR LOWER(t.email) = LOWER(?)
     ORDER BY e.event_date DESC, t.booked_at DESC`,
    [query, query]
  );

  res.json({ tickets });
});

/**
 * POST /api/student/tickets/:token/cancel
 */
router.post('/tickets/:token/cancel', (req, res) => {
  const token = String(req.params.token || '').trim();
  const ticket = db.get('SELECT * FROM tickets WHERE qr_token = ?', [token]);

  if (!ticket) {
    return res.status(404).json({ error: 'Ticket not found.' });
  }
  if (ticket.status === 'cancelled') {
    return res.status(400).json({ error: 'Ticket is already cancelled.' });
  }
  if (ticket.status === 'checked_in') {
    return res.status(400).json({ error: 'Checked-in tickets cannot be cancelled.' });
  }

  db.transaction((tx) => {
    tx.run(
      `UPDATE tickets SET status = 'cancelled', cancelled_at = datetime('now') WHERE id = ?`,
      [ticket.id]
    );
    if (ticket.assigned_seat_id) {
      tx.run(`UPDATE event_seats SET status = 'available' WHERE id = ?`, [ticket.assigned_seat_id]);
    }
  });

  const io = req.app.get('io');
  if (io) {
    io.to(`event:${ticket.event_id}`).emit('event:updated', {
      eventId: ticket.event_id,
      type: 'cancellation',
    });
  }

  res.json({ ok: true, message: 'Ticket cancelled successfully. Your spot has been released.' });
});

module.exports = router;
