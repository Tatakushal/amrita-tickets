const express = require('express');
const db = require('../db/database');
const config = require('../config');
const { generateQrDataUrl, generateQrBuffer } = require('../services/qrService');

const router = express.Router();

/**
 * GET /api/public/config
 * Returns college branding, theme colors, categories, and public validation hints.
 */
router.get('/config', (_req, res) => {
  const settings = db.getSettings();
  res.json({
    college_name: settings.college_name,
    college_short_name: settings.college_short_name,
    college_logo_url: settings.college_logo_url,
    theme_primary: settings.theme_primary,
    theme_accent: settings.theme_accent,
    theme_bg: settings.theme_bg,
    roll_number_regex: settings.roll_number_regex,
    allowed_email_domain: settings.allowed_email_domain,
    categories: config.categories,
    ga_measurement_id: config.gaMeasurementId || '',
  });
});

/**
 * GET /api/public/filters
 * Returns active clubs, venues, and categories for the event discovery filter bar.
 */
router.get('/filters', (_req, res) => {
  const clubs = db.all(
    `SELECT id, name, category FROM clubs WHERE approved = 1 ORDER BY name ASC`
  );
  const venues = db.all(
    `SELECT id, name, location, capacity FROM venues ORDER BY name ASC`
  );
  res.json({ clubs, venues, categories: config.categories });
});

/**
 * GET /api/public/events
 * Browse published events with optional filters: date, club_id, category, venue_id, q (search).
 */
router.get('/events', (req, res) => {
  const { date, club_id, category, venue_id, q } = req.query;
  const conditions = [`e.status = 'published'`];
  const params = [];

  if (date) {
    conditions.push('e.event_date = ?');
    params.push(date);
  }
  if (club_id) {
    conditions.push('e.club_id = ?');
    params.push(Number(club_id));
  }
  if (category) {
    conditions.push('e.category = ?');
    params.push(category);
  }
  if (venue_id) {
    conditions.push('e.venue_id = ?');
    params.push(Number(venue_id));
  }
  if (q) {
    conditions.push('(e.title LIKE ? OR e.description LIKE ? OR c.name LIKE ?)');
    const like = `%${q.trim()}%`;
    params.push(like, like, like);
  }

  const events = db.all(
    `SELECT
       e.*,
       c.name AS club_name,
       c.category AS club_category,
       CASE WHEN COALESCE(e.custom_place, '') != '' THEN e.custom_place ELSE v.name END AS venue_name,
       CASE WHEN COALESCE(e.custom_place, '') != '' THEN 'Campus' ELSE v.location END AS venue_location,
       v.layout_image AS venue_layout_image,
       v.rows AS venue_rows,
       v.seats_per_row AS venue_seats_per_row,
       (SELECT COUNT(*) FROM tickets t WHERE t.event_id = e.id AND t.status != 'cancelled') AS booked_count,
       (SELECT COUNT(*) FROM tickets t WHERE t.event_id = e.id AND t.status = 'checked_in') AS checked_in_count
     FROM events e
     JOIN clubs c ON c.id = e.club_id
     JOIN venues v ON v.id = e.venue_id
     WHERE ${conditions.join(' AND ')}
     ORDER BY e.event_date ASC, e.start_time ASC`,
    params
  );

  res.json({ events });
});

/**
 * GET /api/public/events/:id
 * Full event detail + venue layout metadata + seat preview grid.
 */
router.get('/events/:id', (req, res) => {
  const eventId = Number(req.params.id);
  const event = db.get(
    `SELECT
       e.*,
       c.name AS club_name,
       c.description AS club_description,
       CASE WHEN COALESCE(e.custom_place, '') != '' THEN e.custom_place ELSE v.name END AS venue_name,
       CASE WHEN COALESCE(e.custom_place, '') != '' THEN 'Campus' ELSE v.location END AS venue_location,
       v.layout_image AS venue_layout_image,
       v.rows AS venue_rows,
       v.seats_per_row AS venue_seats_per_row,
       v.default_layout AS venue_default_layout,
       (SELECT COUNT(*) FROM tickets t WHERE t.event_id = e.id AND t.status != 'cancelled') AS booked_count,
       (SELECT COUNT(*) FROM tickets t WHERE t.event_id = e.id AND t.status = 'checked_in') AS checked_in_count
     FROM events e
     JOIN clubs c ON c.id = e.club_id
     JOIN venues v ON v.id = e.venue_id
     WHERE e.id = ? AND e.status = 'published'`,
    [eventId]
  );

  if (!event) {
    return res.status(404).json({ error: 'Event not found.' });
  }

  const seats = db.all(
    `SELECT id, row_label, seat_number, label, zone, status
     FROM event_seats
     WHERE event_id = ?
     ORDER BY LENGTH(row_label) ASC, row_label ASC, seat_number ASC`,
    [eventId]
  );

  res.json({ event, seats });
});

/**
 * GET /api/public/tickets/:token
 * Student's live ticket view (QR code, event details, live seat assignment, and venue preview map).
 */
router.get('/tickets/:token', async (req, res) => {
  const token = String(req.params.token || '').trim();
  const ticket = db.get(
    `SELECT
       t.*,
       u.name AS student_name,
       u.department,
       u.section,
       u.year,
       u.phone,
       e.title AS event_title,
       e.category AS event_category,
       e.event_date,
       e.start_time,
       e.end_time,
       e.banner AS event_banner,
       e.seating_policy,
       e.allocation_mode,
       e.requires_qr,
       e.requires_seating,
       e.recheck_mode,
       e.recheck_window_label,
       e.status AS event_status,
       c.name AS club_name,
       CASE WHEN COALESCE(e.custom_place, '') != '' THEN e.custom_place ELSE v.name END AS venue_name,
       CASE WHEN COALESCE(e.custom_place, '') != '' THEN 'Campus' ELSE v.location END AS venue_location,
       v.layout_image AS venue_layout_image,
       v.rows AS venue_rows,
       v.seats_per_row AS venue_seats_per_row,
       v.default_layout AS venue_default_layout,
       es.row_label AS seat_row,
       es.seat_number AS seat_num,
       es.zone AS seat_zone
     FROM tickets t
     JOIN users u ON u.id = t.user_id
     JOIN events e ON e.id = t.event_id
     JOIN clubs c ON c.id = e.club_id
     JOIN venues v ON v.id = e.venue_id
     LEFT JOIN event_seats es ON es.id = t.assigned_seat_id
     WHERE t.qr_token = ?`,
    [token]
  );

  if (!ticket) {
    return res.status(404).json({ error: 'Ticket not found.' });
  }

  const seats =
    ticket.requires_seating === 0
      ? []
      : db.all(
          `SELECT id, row_label, seat_number, label, zone, status
           FROM event_seats
           WHERE event_id = ?
           ORDER BY LENGTH(row_label) ASC, row_label ASC, seat_number ASC`,
          [ticket.event_id]
        );

  const qrDataUrl = await generateQrDataUrl(ticket.qr_token);
  res.json({ ticket, qrDataUrl, seats });
});

/**
 * GET /api/public/qr/:token.png
 * Serves a crisp PNG QR code for a real issued ticket token so Gmail/Outlook/Apple Mail
 * render the QR code reliably via HTTPS without stripping inline data URIs.
 */
router.get('/qr/:token.png', async (req, res) => {
  const token = String(req.params.token || '').trim();
  if (!token || token.length > 120) {
    return res.status(404).end();
  }
  const ticket = db.get('SELECT qr_token FROM tickets WHERE qr_token = ?', [token]);
  if (!ticket) {
    return res.status(404).end();
  }
  try {
    const png = await generateQrBuffer(ticket.qr_token);
    res.setHeader('Content-Type', 'image/png');
    res.setHeader('Cache-Control', 'public, max-age=86400');
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
    return res.send(png);
  } catch (_) {
    return res.status(500).end();
  }
});

module.exports = router;
