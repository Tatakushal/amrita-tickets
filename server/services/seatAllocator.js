/**
 * =============================================================================
 * SEAT ALLOCATION ENGINE
 * =============================================================================
 * Handles deterministic, transaction-safe seat assignment for events.
 *
 * Supported Modes & Policies:
 * 1. Allocation Mode (`event.allocation_mode`):
 *    - 'next_available' (Default):
 *        Students receive a QR pass with no seat at booking time.
 *        When scanned at the door, the engine assigns the next free seat in
 *        arrival order: front row to back row (A -> Z -> AA), left to right (1..N).
 *    - 'designated':
 *        If a seat was already pre-assigned or reserved on the ticket (`assigned_seat_id`),
 *        check-in confirms that exact seat and marks it `checked_in`.
 *
 * 2. Seating Policy (`event.seating_policy`):
 *    - 'mixed':
 *        Any available non-VIP, non-disabled seat is eligible in standard order.
 *    - 'gender_split_lr' / 'venue_zones':
 *        Respects seat zones ('male', 'female', 'general', 'vip'):
 *        - Male ('M')   -> prefers 'male' zone first, then 'general' (never 'female').
 *        - Female ('F') -> prefers 'female' zone first, then 'general' (never 'male').
 *        - 'Other'      -> prefers 'general' first, then any non-VIP available seat.
 *
 * 3. Group Seating Affinity (`ticket.group_code`):
 *    - If the student booked as part of a group and a group-mate has already
 *      checked in to an eligible zone, the allocator first looks for an adjacent
 *      available seat in that same row (seat_number + 1 or - 1) before falling
 *      back to the standard front-to-back next-available order.
 * =============================================================================
 */

/**
 * Returns the ordered list of allowed seat zones for a given gender & policy.
 */
function getEligibleZones(seatingPolicy, gender) {
  if (seatingPolicy === 'mixed') {
    return ['general', 'male', 'female'];
  }

  // Gender-segregated seating ('gender_split_lr' or custom 'venue_zones')
  if (gender === 'M') {
    return ['male', 'general'];
  }
  if (gender === 'F') {
    return ['female', 'general'];
  }
  return ['general', 'male', 'female'];
}

/**
 * Finds and locks (marks `checked_in`) the best available seat for a ticket
 * inside an active SQLite transaction (`tx`).
 *
 * @param {object} tx     - Transaction handle from database.transaction()
 * @param {object} event  - Event record
 * @param {object} ticket - Ticket record
 * @returns {object}      - The assigned `event_seats` row
 * @throws {Error}        - If no eligible seats remain
 */
function allocateSeatAtCheckIn(tx, event, ticket) {
  // Case A: Designated-seat mode (or club pre-assigned a specific seat)
  if (ticket.assigned_seat_id) {
    const preAssigned = tx.get(
      `SELECT * FROM event_seats WHERE id = ? AND event_id = ?`,
      [ticket.assigned_seat_id, event.id]
    );
    if (preAssigned && preAssigned.status !== 'disabled') {
      tx.run(`UPDATE event_seats SET status = 'checked_in' WHERE id = ?`, [preAssigned.id]);
      return { ...preAssigned, status: 'checked_in' };
    }
  }

  // Case B: Next-available allocation with gender-zone & group-affinity support
  const eligibleZones = getEligibleZones(event.seating_policy, ticket.gender);
  const zonePlaceholders = eligibleZones.map(() => '?').join(', ');

  // Build CASE expression so preferred zone (e.g. 'male' before 'general') wins priority
  const zonePrioritySql = eligibleZones
    .map((_, idx) => `WHEN zone = ? THEN ${idx}`)
    .join(' ');

  // Step 1: Group affinity check — if a group-mate already has a seat in an eligible zone,
  // try to seat this student right next to them in the same row.
  if (ticket.group_code) {
    const groupSeats = tx.all(
      `SELECT es.row_label, es.seat_number, es.zone
       FROM tickets t
       JOIN event_seats es ON es.id = t.assigned_seat_id
       WHERE t.event_id = ? AND t.group_code = ? AND t.id != ? AND t.status = 'checked_in'
         AND es.zone IN (${zonePlaceholders})
       ORDER BY t.checked_in_at DESC`,
      [event.id, ticket.group_code, ticket.id, ...eligibleZones]
    );

    for (const mateSeat of groupSeats) {
      const adjacent = tx.get(
        `SELECT * FROM event_seats
         WHERE event_id = ? AND row_label = ? AND status = 'available'
           AND zone IN (${zonePlaceholders})
           AND seat_number IN (?, ?)
         ORDER BY ABS(seat_number - ?) ASC
         LIMIT 1`,
        [
          event.id,
          mateSeat.row_label,
          ...eligibleZones,
          mateSeat.seat_number + 1,
          mateSeat.seat_number - 1,
          mateSeat.seat_number,
        ]
      );
      if (adjacent) {
        tx.run(`UPDATE event_seats SET status = 'checked_in' WHERE id = ?`, [adjacent.id]);
        return { ...adjacent, status: 'checked_in' };
      }
    }
  }

  // Step 2: Standard deterministic front-to-back, left-to-right next-available seat.
  // Ordering by LENGTH(row_label), row_label ensures 'A'..'Z' come before 'AA'..'AZ'.
  const nextSeat = tx.get(
    `SELECT * FROM event_seats
     WHERE event_id = ? AND status = 'available' AND zone IN (${zonePlaceholders})
     ORDER BY
       CASE ${zonePrioritySql} ELSE 99 END ASC,
       LENGTH(row_label) ASC,
       row_label ASC,
       seat_number ASC
     LIMIT 1`,
    [event.id, ...eligibleZones, ...eligibleZones]
  );

  if (!nextSeat) {
    const zoneHint =
      event.seating_policy !== 'mixed' && (ticket.gender === 'M' || ticket.gender === 'F')
        ? ` in the ${ticket.gender === 'M' ? 'Male' : 'Female'} seating section`
        : '';
    const err = new Error(`No available seats remaining${zoneHint} for this event.`);
    err.statusCode = 409;
    throw err;
  }

  // Atomically mark the seat as checked_in inside this transaction
  tx.run(`UPDATE event_seats SET status = 'checked_in' WHERE id = ?`, [nextSeat.id]);
  return { ...nextSeat, status: 'checked_in' };
}

/**
 * Helper to check if a venue already has an overlapping non-cancelled event
 * on the same date.
 * Overlap rule: existing.start_time < new.end_time AND existing.end_time > new.start_time
 */
function findVenueOverlap(dbConn, { venueId, eventDate, startTime, endTime, excludeEventId = null }) {
  const params = [venueId, eventDate, endTime, startTime];
  let excludeSql = '';
  if (excludeEventId) {
    excludeSql = 'AND id != ?';
    params.push(excludeEventId);
  }
  return dbConn.get(
    `SELECT id, title, start_time, end_time
     FROM events
     WHERE venue_id = ?
       AND event_date = ?
       AND status != 'cancelled'
       AND start_time < ?
       AND end_time > ?
       ${excludeSql}
     LIMIT 1`,
    params
  );
}

module.exports = {
  getEligibleZones,
  allocateSeatAtCheckIn,
  findVenueOverlap,
};
