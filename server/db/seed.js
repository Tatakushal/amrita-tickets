/**
 * Clean Production Bootstrap for Amrita Vishwa Vidyapeetham Ticketing Platform
 * Only ensures the initial Super Admin account exists — NO dummy clubs, venues, or events.
 */
const bcrypt = require('bcryptjs');
const config = require('../config');
const db = require('./database');

/**
 * Parses custom per-row seat counts from either:
 *  - Labeled format: "A:10, B:14, G:8" (overrides specific rows; others use default)
 *  - Sequence format: "10, 12, 14, 16" (sets Row A=10, Row B=12, Row C=14, Row D=16)
 */
function parseCustomRowCounts(input) {
  const map = {};
  if (!input || !String(input).trim()) return map;
  const parts = String(input)
    .split(/[\n,;]+/)
    .map((p) => p.trim())
    .filter(Boolean);

  parts.forEach((part, idx) => {
    if (part.includes(':') || part.includes('=')) {
      const [rawRow, rawCount] = part.split(/[:=]/).map((s) => s.trim());
      const count = Math.min(100, Math.max(1, parseInt(rawCount, 10) || 0));
      if (rawRow && count > 0) {
        map[rawRow.toUpperCase()] = count;
      }
    } else {
      const count = Math.min(100, Math.max(1, parseInt(part, 10) || 0));
      if (count > 0) {
        map[db.indexToRowLabel(idx)] = count;
      }
    }
  });
  return map;
}

function generateVenueSeats(tx, venueId, rows, seatsPerRow, genderSplitDefault = 'mixed', customRowCounts = {}) {
  let totalGenerated = 0;
  for (let r = 0; r < rows; r++) {
    const rowLabel = db.indexToRowLabel(r);
    const countForRow = customRowCounts[rowLabel] || seatsPerRow;
    const half = Math.ceil(countForRow / 2);
    for (let s = 1; s <= countForRow; s++) {
      const label = `${rowLabel}${s}`;
      let zone = 'general';
      if (genderSplitDefault === 'gender_split_lr') {
        zone = s <= half ? 'male' : 'female';
      }
      tx.run(
        `INSERT OR IGNORE INTO seats (venue_id, row_label, seat_number, label, zone, status)
         VALUES (?, ?, ?, ?, ?, 'active')`,
        [venueId, rowLabel, s, label, zone]
      );
      totalGenerated += 1;
    }
  }
  return totalGenerated;
}

function cloneVenueSeatsToEvent(tx, eventId, venueId, seatingPolicy) {
  const venueSeats = tx.all('SELECT * FROM seats WHERE venue_id = ? ORDER BY id ASC', [venueId]);
  // Compute max seat_number per row so gender-split works accurately on variable-length rows
  const rowMax = {};
  for (const seat of venueSeats) {
    rowMax[seat.row_label] = Math.max(rowMax[seat.row_label] || 0, seat.seat_number);
  }

  for (const seat of venueSeats) {
    const half = Math.ceil((rowMax[seat.row_label] || 12) / 2);
    let zone = seat.zone;
    if (seatingPolicy === 'gender_split_lr') {
      zone = seat.seat_number <= half ? 'male' : 'female';
    } else if (seatingPolicy === 'mixed') {
      zone = seat.zone === 'vip' ? 'vip' : 'general';
    }
    const status = seat.status === 'disabled' ? 'disabled' : 'available';
    tx.run(
      `INSERT OR IGNORE INTO event_seats (event_id, seat_id, row_label, seat_number, label, zone, status)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [eventId, seat.id, seat.row_label, seat.seat_number, seat.label, zone, status]
    );
  }
}

/**
 * Ensures the Super Admin account exists without inserting any sample/test data.
 */
async function seedIfEmpty() {
  await db.initDatabase();

  const existingAdmin = db.get('SELECT id FROM admins LIMIT 1');
  if (existingAdmin) {
    return false;
  }

  const adminHash = bcrypt.hashSync(config.initialAdmin.password, 10);
  db.run(
    `INSERT OR IGNORE INTO admins (name, email, password_hash) VALUES (?, ?, ?)`,
    ['Campus Super Admin', config.initialAdmin.email, adminHash]
  );

  console.log(`Initialized clean database with Super Admin: ${config.initialAdmin.email}`);
  return true;
}

if (require.main === module) {
  seedIfEmpty()
    .then(() => process.exit(0))
    .catch((err) => {
      console.error('Initialization failed:', err);
      process.exit(1);
    });
}

module.exports = { seedIfEmpty, generateVenueSeats, cloneVenueSeatsToEvent, parseCustomRowCounts };
