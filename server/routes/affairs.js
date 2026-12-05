const express = require('express');
const db = require('../db/database');
const { requireAuth } = require('../middleware/auth');
const { upload, persistUploadedFile } = require('../middleware/upload');
const { resolvePeriodRange, computeGraceRecommendations } = require('../services/graceCalculator');
const { sendGraceMarksEmail } = require('../services/emailService');
const { safeCsvCell } = require('../middleware/security');

const router = express.Router();

/**
 * Guard: Only Super Admin or Student Council Head (Madam) can mutate Student Affairs records.
 */
function requireAffairsEditor(req, res, next) {
  if (req.auth?.role === 'super_admin' || (req.auth?.role === 'council' && req.auth?.is_head)) {
    return next();
  }
  return res.status(403).json({
    error: 'Only Super Admin or Student Council Head (Madam) can make changes here. Regular council members have view-only access.',
  });
}

function safeJsonArray(str) {
  try {
    const arr = JSON.parse(str || '[]');
    return Array.isArray(arr) ? arr : [];
  } catch (_) {
    return [];
  }
}

function computePlacementStats(rows) {
  if (!rows.length) {
    return {
      total_placed: 0,
      highest_lpa: 0,
      average_lpa: 0,
      mnc_offers: 0,
      unique_companies: 0,
      companies: [],
    };
  }
  let highest = 0;
  let sum = 0;
  let mnc = 0;
  const companySet = new Set();
  for (const r of rows) {
    const pkg = Number(r.package_lpa || 0);
    if (pkg > highest) highest = pkg;
    sum += pkg;
    if (r.is_mnc) mnc += 1;
    if (r.company) companySet.add(r.company.trim());
  }
  return {
    total_placed: rows.length,
    highest_lpa: Number(highest.toFixed(2)),
    average_lpa: Number((sum / rows.length).toFixed(2)),
    mnc_offers: mnc,
    unique_companies: companySet.size,
    companies: Array.from(companySet).sort(),
  };
}

// =============================================================================
// 1. PUBLIC SHOWCASE (Calendar + Reviews/Pics + Placements + Hackathons + Achievements)
// =============================================================================
router.get('/public/showcase', (_req, res) => {
  const events = db.all(
    `SELECT e.id, e.title, e.category, e.description, e.banner, e.event_date, e.start_time, e.end_time,
            e.status, e.capacity, c.name AS club_name,
            CASE WHEN COALESCE(e.custom_place, '') != '' THEN e.custom_place ELSE v.name END AS venue_name,
            r.summary AS review_summary, r.highlights AS review_highlights, r.photos AS review_photos, r.updated_by AS review_by,
            (SELECT COUNT(*) FROM tickets t WHERE t.event_id = e.id AND t.status != 'cancelled') AS booked_count,
            (SELECT COUNT(*) FROM tickets t WHERE t.event_id = e.id AND t.status = 'checked_in') AS checked_in_count
     FROM events e
     JOIN clubs c ON c.id = e.club_id
     JOIN venues v ON v.id = e.venue_id
     LEFT JOIN event_reviews r ON r.event_id = e.id
     WHERE e.status = 'published'
     ORDER BY e.event_date DESC`
  ).map((ev) => ({
    ...ev,
    type: 'event',
    review_photos: safeJsonArray(ev.review_photos),
  }));

  const hackathons = db.all(`SELECT * FROM hackathons ORDER BY event_date DESC`).map((h) => ({
    ...h,
    type: 'hackathon',
    students: safeJsonArray(h.students),
    photos: safeJsonArray(h.photos),
  }));

  const placements = db.all(`SELECT * FROM placements ORDER BY package_lpa DESC, offer_date DESC`);
  const placementStats = computePlacementStats(placements);

  const achievements = db.all(`SELECT * FROM achievements ORDER BY is_major DESC, achievement_date DESC`);

  res.json({
    calendarEvents: events,
    hackathons,
    placements,
    placementStats,
    achievements,
  });
});

// =============================================================================
// 2. EVENT REVIEWS & PHOTOS (Everyone authenticated: Club, Council, Super Admin)
// =============================================================================
router.post(
  '/events/:eventId/review',
  requireAuth(['club', 'council', 'super_admin']),
  upload.array('photo_files', 5),
  async (req, res) => {
    const eventId = Number(req.params.eventId);
    const event = db.get('SELECT * FROM events WHERE id = ?', [eventId]);
    if (!event) return res.status(404).json({ error: 'Event not found.' });

    const { summary = '', highlights = '', photo_urls = '', keep_existing = 'true' } = req.body || {};
    const existing = db.get('SELECT * FROM event_reviews WHERE event_id = ?', [eventId]);

    let photos = keep_existing === 'true' && existing ? safeJsonArray(existing.photos) : [];

    // Upload attached files
    if (Array.isArray(req.files)) {
      for (const f of req.files) {
        const url = await persistUploadedFile(f);
        if (url) photos.push(url);
      }
    }

    // Add optional pasted URLs (comma or newline separated)
    if (photo_urls && String(photo_urls).trim()) {
      const urls = String(photo_urls)
        .split(/[\n,]+/)
        .map((u) => u.trim())
        .filter((u) => u.startsWith('http://') || u.startsWith('https://') || u.startsWith('/uploads/'));
      photos.push(...urls);
    }

    // Deduplicate & cap at 10 photos per event
    photos = Array.from(new Set(photos)).slice(0, 10);
    const actor = `${req.auth.name} (${req.auth.role})`;

    db.run(
      `INSERT INTO event_reviews (event_id, summary, highlights, photos, updated_by, updated_at)
       VALUES (?, ?, ?, ?, ?, datetime('now'))
       ON CONFLICT(event_id) DO UPDATE SET
         summary = excluded.summary,
         highlights = excluded.highlights,
         photos = excluded.photos,
         updated_by = excluded.updated_by,
         updated_at = datetime('now')`,
      [eventId, String(summary).trim(), String(highlights).trim(), JSON.stringify(photos), actor]
    );

    const io = req.app.get('io');
    if (io) {
      io.emit('events:changed', { eventId, type: 'review_updated' });
    }

    res.json({ ok: true, message: 'Event review & photos saved!', photos });
  }
);

// =============================================================================
// 3. PLACEMENTS (Individual + Bulk CSV Import)
// =============================================================================
router.get('/placements', requireAuth(['council', 'super_admin']), (_req, res) => {
  const placements = db.all('SELECT * FROM placements ORDER BY package_lpa DESC, offer_date DESC');
  res.json({ placements, stats: computePlacementStats(placements) });
});

router.post('/placements', requireAuth(['council', 'super_admin']), requireAffairsEditor, (req, res) => {
  const {
    student_name,
    roll_number,
    department = 'CSE',
    company,
    is_mnc = true,
    package_lpa = 0,
    role_title = '',
    batch_year = new Date().getFullYear(),
    offer_date = new Date().toISOString().slice(0, 10),
  } = req.body || {};

  if (!student_name || !roll_number || !company) {
    return res.status(400).json({ error: 'Student name, roll number, and company are required.' });
  }

  const mncFlag = is_mnc === true || is_mnc === 'true' || is_mnc === '1' || is_mnc === 1 || String(is_mnc).toLowerCase() === 'yes' ? 1 : 0;
  const result = db.run(
    `INSERT INTO placements (student_name, roll_number, department, company, is_mnc, package_lpa, role_title, batch_year, offer_date)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      String(student_name).trim(),
      String(roll_number).trim().toUpperCase(),
      String(department || 'CSE').trim().toUpperCase(),
      String(company).trim(),
      mncFlag,
      Math.max(0, Number(package_lpa) || 0),
      String(role_title || '').trim(),
      Number(batch_year) || new Date().getFullYear(),
      String(offer_date || new Date().toISOString().slice(0, 10)).trim(),
    ]
  );

  res.status(201).json({ id: result.lastInsertRowid, message: 'Placement record added!' });
});

router.post('/placements/bulk', requireAuth(['council', 'super_admin']), requireAffairsEditor, (req, res) => {
  const { csv_text = '' } = req.body || {};
  const lines = String(csv_text)
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  if (!lines.length) return res.status(400).json({ error: 'Paste CSV/Excel rows to import.' });

  let added = 0;
  let skipped = 0;

  db.transaction((tx) => {
    for (let i = 0; i < lines.length; i++) {
      const delim = lines[i].includes('\t') ? '\t' : ',';
      const cols = lines[i].split(delim).map((c) => c.trim().replace(/^"|"$/g, ''));
      if (i === 0 && /company/i.test(cols.join(' ')) && /roll/i.test(cols.join(' '))) continue;

      const [name, roll, dept, company, mncRaw, lpaRaw, batchRaw, role, offerDate] = cols;
      if (!name || !roll || !company) {
        skipped += 1;
        continue;
      }
      const isMnc = /^(1|yes|true|y|mnc)$/i.test(mncRaw || 'yes') ? 1 : 0;
      tx.run(
        `INSERT INTO placements (student_name, roll_number, department, company, is_mnc, package_lpa, role_title, batch_year, offer_date)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          name,
          roll.toUpperCase(),
          (dept || 'CSE').toUpperCase(),
          company,
          isMnc,
          Math.max(0, parseFloat(lpaRaw) || 0),
          role || '',
          parseInt(batchRaw, 10) || new Date().getFullYear(),
          offerDate || new Date().toISOString().slice(0, 10),
        ]
      );
      added += 1;
    }
  });

  res.status(201).json({ message: `Imported ${added} placement(s)${skipped ? `, skipped ${skipped}` : ''}.`, added, skipped });
});

router.delete('/placements/:id', requireAuth(['council', 'super_admin']), requireAffairsEditor, (req, res) => {
  db.run('DELETE FROM placements WHERE id = ?', [Number(req.params.id)]);
  res.json({ ok: true });
});

// =============================================================================
// 4. HACKATHONS (Clear info + participating students + photos)
// =============================================================================
router.get('/hackathons', requireAuth(['council', 'super_admin']), (_req, res) => {
  const hackathons = db.all('SELECT * FROM hackathons ORDER BY event_date DESC').map((h) => ({
    ...h,
    students: safeJsonArray(h.students),
    photos: safeJsonArray(h.photos),
  }));
  res.json({ hackathons });
});

router.post(
  '/hackathons',
  requireAuth(['council', 'super_admin']),
  requireAffairsEditor,
  upload.array('photo_files', 5),
  async (req, res) => {
    const {
      title,
      organizer = '',
      event_date,
      mode = 'Offline',
      scope = 'External',
      team_name = '',
      prize = 'Participant',
      project_title = '',
      summary = '',
      students_text = '',
      photo_urls = '',
    } = req.body || {};

    if (!title || !event_date) {
      return res.status(400).json({ error: 'Hackathon title and date are required.' });
    }

    // Parse students list: one per line "Name, Roll Number, Branch"
    const students = String(students_text || '')
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean)
      .map((line) => {
        const parts = line.split(/[,\t|]+/).map((p) => p.trim());
        return {
          name: parts[0] || '',
          roll_number: (parts[1] || '').toUpperCase(),
          department: (parts[2] || '').toUpperCase(),
        };
      })
      .filter((s) => s.name);

    const photos = [];
    if (Array.isArray(req.files)) {
      for (const f of req.files) {
        const url = await persistUploadedFile(f);
        if (url) photos.push(url);
      }
    }
    if (photo_urls && String(photo_urls).trim()) {
      photos.push(
        ...String(photo_urls)
          .split(/[\n,]+/)
          .map((u) => u.trim())
          .filter(Boolean)
      );
    }

    const safeMode = ['Offline', 'Online', 'Hybrid'].includes(mode) ? mode : 'Offline';
    const safeScope = ['Internal', 'External', 'National', 'International'].includes(scope) ? scope : 'External';

    const result = db.run(
      `INSERT INTO hackathons
        (title, organizer, event_date, mode, scope, team_name, prize, project_title, summary, students, photos, created_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        String(title).trim(),
        String(organizer).trim(),
        String(event_date).trim(),
        safeMode,
        safeScope,
        String(team_name).trim(),
        String(prize).trim(),
        String(project_title).trim(),
        String(summary).trim(),
        JSON.stringify(students),
        JSON.stringify(photos),
        req.auth.name,
      ]
    );

    res.status(201).json({ id: result.lastInsertRowid, message: `Hackathon "${String(title).trim()}" added!` });
  }
);

router.delete('/hackathons/:id', requireAuth(['council', 'super_admin']), requireAffairsEditor, (req, res) => {
  db.run('DELETE FROM hackathons WHERE id = ?', [Number(req.params.id)]);
  res.json({ ok: true });
});

// =============================================================================
// 5. STUDENT ACHIEVEMENTS (All 14 Categories + Verification + Bulk Import)
// =============================================================================
const ACHIEVEMENT_CATEGORIES = [
  'Placements',
  'Competitions',
  'Hackathons',
  'Internships',
  'Certifications',
  'Higher studies',
  'Awards',
  'Events',
  'Technical',
  'Research / publications',
  'Cultural',
  'Sports',
  'Seva',
  'Other achievements',
];

const MONTHS_AY = ['Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec', 'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun'];
const MONTH_INDEX_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function deriveMonthAndAY(dateStr, explicitMonth = '', explicitAY = '') {
  let monthLabel = String(explicitMonth || '').trim();
  let academicYear = String(explicitAY || '').trim();
  if (dateStr && /^\d{4}-\d{2}-\d{2}$/.test(dateStr)) {
    const [yStr, mStr] = dateStr.split('-');
    const y = Number(yStr);
    const m = Number(mStr); // 1-12
    if (!monthLabel && m >= 1 && m <= 12) monthLabel = MONTH_INDEX_NAMES[m - 1];
    if (!academicYear) {
      academicYear = m >= 6 ? `${y}-${y + 1}` : `${y - 1}-${y}`;
    }
  }
  return {
    month_label: monthLabel || 'Unknown',
    academic_year: academicYear || 'Unknown',
  };
}

function detectPossibleDuplicates(rows) {
  const seen = new Map();
  const dupIds = new Set();
  for (const r of rows) {
    const key = [
      String(r.roll_number || r.student_name || '').trim().toUpperCase(),
      String(r.category || '').trim().toLowerCase(),
      String(r.title || '').trim().toLowerCase(),
      String(r.academic_year || '').trim(),
    ].join('|');
    if (seen.has(key)) {
      dupIds.add(seen.get(key));
      dupIds.add(r.id);
    } else {
      seen.set(key, r.id);
    }
  }
  return dupIds;
}

router.get('/achievements', requireAuth(['council', 'super_admin']), (_req, res) => {
  const achievements = db.all('SELECT * FROM achievements ORDER BY id DESC');
  const dupIds = detectPossibleDuplicates(achievements);
  res.json({
    categories: ACHIEVEMENT_CATEGORIES,
    achievements: achievements.map((a) => ({ ...a, is_possible_duplicate: dupIds.has(a.id) })),
  });
});

router.post(
  '/achievements',
  requireAuth(['council', 'super_admin']),
  requireAffairsEditor,
  upload.single('photo_file'),
  async (req, res) => {
    const {
      student_name,
      roll_number = '',
      department = '',
      program = '',
      category = 'Technical',
      title,
      description = '',
      achievement_date = '',
      month_label = '',
      academic_year = '',
      grace_marks = 0,
      status = '',
      source = 'Manual entry',
      is_major = '0',
      photo_url = '',
    } = req.body || {};

    if (!student_name || !title) {
      return res.status(400).json({ error: 'Student name and achievement title are required.' });
    }

    const finalPhoto = req.file ? await persistUploadedFile(req.file) : String(photo_url || '').trim();
    const majorFlag = is_major === true || is_major === 'true' || is_major === '1' || is_major === 1 ? 1 : 0;
    const derived = deriveMonthAndAY(String(achievement_date || '').trim(), month_label, academic_year);
    const hasGaps = !String(roll_number).trim() || derived.month_label === 'Unknown';
    const finalStatus =
      status === 'confirmed' || status === 'needs_confirmation'
        ? status
        : hasGaps
        ? 'needs_confirmation'
        : 'confirmed';

    const result = db.run(
      `INSERT INTO achievements
        (student_name, roll_number, department, program, category, title, description,
         achievement_date, month_label, academic_year, grace_marks, status, source, is_major, photo_url, created_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        String(student_name).trim(),
        String(roll_number || '').trim().toUpperCase(),
        String(department || '').trim().toUpperCase(),
        String(program || '').trim(),
        String(category || 'Technical').trim(),
        String(title).trim(),
        String(description || '').trim(),
        String(achievement_date || '').trim(),
        derived.month_label,
        derived.academic_year,
        Math.max(0, Number(grace_marks) || 0),
        finalStatus,
        String(source || 'Manual entry').trim(),
        majorFlag,
        finalPhoto,
        req.auth.name,
      ]
    );

    res.status(201).json({ id: result.lastInsertRowid, status: finalStatus, message: 'Student achievement added!' });
  }
);

router.patch('/achievements/:id', requireAuth(['council', 'super_admin']), requireAffairsEditor, (req, res) => {
  const id = Number(req.params.id);
  const existing = db.get('SELECT * FROM achievements WHERE id = ?', [id]);
  if (!existing) return res.status(404).json({ error: 'Achievement record not found.' });

  const b = req.body || {};
  const nextDate = b.achievement_date !== undefined ? String(b.achievement_date).trim() : existing.achievement_date;
  const derived = deriveMonthAndAY(
    nextDate,
    b.month_label !== undefined ? b.month_label : existing.month_label,
    b.academic_year !== undefined ? b.academic_year : existing.academic_year
  );

  db.run(
    `UPDATE achievements SET
       student_name = ?, roll_number = ?, department = ?, program = ?, category = ?,
       title = ?, description = ?, achievement_date = ?, month_label = ?, academic_year = ?,
       grace_marks = ?, status = ?, source = ?, is_major = ?
     WHERE id = ?`,
    [
      b.student_name !== undefined ? String(b.student_name).trim() : existing.student_name,
      b.roll_number !== undefined ? String(b.roll_number).trim().toUpperCase() : existing.roll_number,
      b.department !== undefined ? String(b.department).trim().toUpperCase() : existing.department,
      b.program !== undefined ? String(b.program).trim() : existing.program,
      b.category !== undefined ? String(b.category).trim() : existing.category,
      b.title !== undefined ? String(b.title).trim() : existing.title,
      b.description !== undefined ? String(b.description).trim() : existing.description,
      nextDate,
      derived.month_label,
      derived.academic_year,
      b.grace_marks !== undefined ? Math.max(0, Number(b.grace_marks) || 0) : existing.grace_marks,
      b.status === 'confirmed' || b.status === 'needs_confirmation' ? b.status : existing.status,
      b.source !== undefined ? String(b.source).trim() : existing.source,
      b.is_major !== undefined ? (b.is_major ? 1 : 0) : existing.is_major,
      id,
    ]
  );

  res.json({ ok: true, message: 'Achievement record updated!' });
});

router.post('/achievements/bulk', requireAuth(['council', 'super_admin']), requireAffairsEditor, (req, res) => {
  const { csv_text = '', json_records = null, source = 'Bulk import', default_academic_year = '' } = req.body || {};
  let rows = [];

  if (Array.isArray(json_records)) {
    rows = json_records;
  } else {
    const raw = String(csv_text || '').trim();
    if (!raw) return res.status(400).json({ error: 'Provide CSV rows or JSON records to import.' });
    if (raw.startsWith('[') || raw.startsWith('{')) {
      try {
        const parsed = JSON.parse(raw);
        rows = Array.isArray(parsed) ? parsed : parsed.achievements || [];
      } catch (_) {
        return res.status(400).json({ error: 'Invalid JSON format.' });
      }
    } else {
      const lines = raw.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
      for (let i = 0; i < lines.length; i++) {
        const delim = lines[i].includes('\t') ? '\t' : ',';
        const cols = lines[i].split(delim).map((c) => c.trim().replace(/^"|"$/g, ''));
        if (i === 0 && /student|name/i.test(cols[0]) && /roll|category|title/i.test(cols.join(' '))) continue;
        // Format: Student Name, Roll Number, Program/Branch, Category, Title, Date(YYYY-MM-DD), AcademicYear, GraceMarks, Status, Source
        rows.push({
          student_name: cols[0] || '',
          roll_number: cols[1] || '',
          program: cols[2] || '',
          category: cols[3] || 'Other achievements',
          title: cols[4] || 'Grace marks register entry',
          achievement_date: cols[5] || '',
          academic_year: cols[6] || default_academic_year,
          grace_marks: parseFloat(cols[7]) || 0,
          status: cols[8] || '',
          source: cols[9] || source,
        });
      }
    }
  }

  let added = 0;
  let needsReview = 0;
  db.transaction((tx) => {
    for (const item of rows) {
      if (!item.student_name) continue;
      const derived = deriveMonthAndAY(
        String(item.achievement_date || '').trim(),
        item.month_label || '',
        item.academic_year || default_academic_year
      );
      const incomplete = !String(item.roll_number || '').trim() || derived.month_label === 'Unknown';
      const st =
        item.status === 'confirmed'
          ? 'confirmed'
          : item.status === 'needs_confirmation' || incomplete
          ? 'needs_confirmation'
          : 'confirmed';
      if (st === 'needs_confirmation') needsReview += 1;

      tx.run(
        `INSERT INTO achievements
          (student_name, roll_number, department, program, category, title, description,
           achievement_date, month_label, academic_year, grace_marks, status, source, is_major, created_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          String(item.student_name).trim(),
          String(item.roll_number || '').trim().toUpperCase(),
          String(item.department || '').trim().toUpperCase(),
          String(item.program || '').trim(),
          String(item.category || 'Other achievements').trim(),
          String(item.title || 'Grace marks register entry').trim(),
          String(item.description || '').trim(),
          String(item.achievement_date || '').trim(),
          derived.month_label,
          derived.academic_year,
          Math.max(0, Number(item.grace_marks) || 0),
          st,
          String(item.source || source).trim(),
          item.is_major ? 1 : 0,
          req.auth.name,
        ]
      );
      added += 1;
    }
  });

  res.status(201).json({
    added,
    needs_review: needsReview,
    message: `Imported ${added} record(s) (${needsReview} flagged for verification).`,
  });
});

router.delete('/achievements/:id', requireAuth(['council', 'super_admin']), requireAffairsEditor, (req, res) => {
  db.run('DELETE FROM achievements WHERE id = ?', [Number(req.params.id)]);
  res.json({ ok: true });
});

// =============================================================================
// 5B. OVERVIEW, VERIFICATION QUEUE, CORRECTIONS LOG & REPORT TASKS
// =============================================================================
router.get('/overview', requireAuth(['council', 'super_admin']), (req, res) => {
  const activeAY = String(req.query.academic_year || '').trim();
  const allRows = db.all('SELECT * FROM achievements ORDER BY id DESC');
  const dupIds = detectPossibleDuplicates(allRows);

  const scoped = activeAY && activeAY !== 'all'
    ? allRows.filter((r) => !r.academic_year || r.academic_year === activeAY || r.academic_year === 'Unknown')
    : allRows;

  const confirmed = scoped.filter((r) => r.status === 'confirmed');
  const needsReview = scoped.filter(
    (r) => r.status === 'needs_confirmation' || !r.roll_number || r.month_label === 'Unknown' || dupIds.has(r.id)
  );

  const uniqueStudents = new Set(
    confirmed.map((r) => (r.roll_number || r.student_name || '').trim().toUpperCase()).filter(Boolean)
  );

  const byCategory = {};
  for (const cat of ACHIEVEMENT_CATEGORIES) byCategory[cat] = 0;
  for (const r of confirmed) {
    const c = ACHIEVEMENT_CATEGORIES.includes(r.category) ? r.category : 'Other achievements';
    byCategory[c] = (byCategory[c] || 0) + 1;
  }

  const byMonth = {};
  for (const m of MONTHS_AY) byMonth[m] = 0;
  for (const r of confirmed) {
    if (byMonth[r.month_label] !== undefined) byMonth[r.month_label] += 1;
  }

  // Student-wise summary (grouped by student)
  const studentMap = new Map();
  for (const r of scoped) {
    const key = (r.roll_number || r.student_name).trim().toUpperCase();
    if (!studentMap.has(key)) {
      studentMap.set(key, {
        student_name: r.student_name,
        roll_number: r.roll_number || 'Unknown',
        records: 0,
        grace_marks: 0,
        categories: new Set(),
        academic_years: new Set(),
        needs_review: 0,
      });
    }
    const entry = studentMap.get(key);
    entry.records += 1;
    entry.grace_marks += Number(r.grace_marks || 0);
    if (r.category) entry.categories.add(r.category);
    if (r.academic_year) entry.academic_years.add(r.academic_year);
    if (r.status === 'needs_confirmation' || !r.roll_number || r.month_label === 'Unknown') {
      entry.needs_review += 1;
    }
  }

  const studentSummary = Array.from(studentMap.values())
    .map((s) => ({
      student_name: s.student_name,
      roll_number: s.roll_number,
      records: s.records,
      grace_marks: Number(s.grace_marks.toFixed(2)),
      categories: Array.from(s.categories).join(', '),
      academic_years: Array.from(s.academic_years).join(', '),
      needs_review: s.needs_review,
    }))
    .sort((a, b) => a.student_name.localeCompare(b.student_name));

  // Verified-only presentation talking points
  const talkingPoints = [];
  if (confirmed.length > 0) {
    talkingPoints.push(
      `Amrita Amaravati verified ${confirmed.length} student achievement(s) representing ${uniqueStudents.size} unique student(s)${activeAY && activeAY !== 'all' ? ` in AY ${activeAY}` : ''}.`
    );
    const topCats = Object.entries(byCategory)
      .filter(([, count]) => count > 0)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 4);
    if (topCats.length) {
      talkingPoints.push(`Top categories: ${topCats.map(([k, v]) => `${k} (${v})`).join(', ')}.`);
    }
    const confirmedMajor = confirmed.filter((r) => r.is_major === 1);
    if (confirmedMajor.length) {
      talkingPoints.push(
        `Major highlights (${confirmedMajor.length}): ${confirmedMajor
          .slice(0, 3)
          .map((m) => `${m.student_name} — ${m.title}`)
          .join('; ')}.`
      );
    }
  }

  res.json({
    academic_year: activeAY || 'all',
    counts: {
      total: scoped.length,
      confirmed: confirmed.length,
      needs_review: needsReview.length,
      students_represented: uniqueStudents.size,
      possible_duplicates: Array.from(dupIds).filter((id) => scoped.some((r) => r.id === id)).length,
    },
    categories: ACHIEVEMENT_CATEGORIES,
    byCategory,
    monthsOrder: MONTHS_AY,
    byMonth,
    verificationQueue: needsReview.map((r) => ({ ...r, is_possible_duplicate: dupIds.has(r.id) })),
    studentSummary,
    talkingPoints,
  });
});

router.get('/corrections', requireAuth(['council', 'super_admin']), (_req, res) => {
  const corrections = db.all('SELECT * FROM corrections_log ORDER BY id DESC LIMIT 200');
  res.json({ corrections });
});

router.post('/corrections', requireAuth(['council', 'super_admin']), requireAffairsEditor, (req, res) => {
  const { correction_type = 'Duplicate entry decision', related_item = '', note } = req.body || {};
  if (!note || !String(note).trim()) return res.status(400).json({ error: 'Correction note is required.' });
  const result = db.run(
    `INSERT INTO corrections_log (correction_type, related_item, note, created_by) VALUES (?, ?, ?, ?)`,
    [String(correction_type).trim(), String(related_item).trim(), String(note).trim(), req.auth.name]
  );
  res.status(201).json({ id: result.lastInsertRowid, message: 'Correction logged!' });
});

router.delete('/corrections', requireAuth(['council', 'super_admin']), requireAffairsEditor, (_req, res) => {
  db.run('DELETE FROM corrections_log');
  res.json({ ok: true });
});

router.get('/report-tasks', requireAuth(['council', 'super_admin']), (_req, res) => {
  res.json({ tasks: db.all('SELECT * FROM report_tasks ORDER BY id ASC') });
});

router.post('/report-tasks', requireAuth(['council', 'super_admin']), requireAffairsEditor, (req, res) => {
  const { title } = req.body || {};
  if (!title || !String(title).trim()) return res.status(400).json({ error: 'Report title is required.' });
  const result = db.run(`INSERT INTO report_tasks (title, status) VALUES (?, 'Not started')`, [String(title).trim()]);
  res.status(201).json({ id: result.lastInsertRowid });
});

router.patch('/report-tasks/:id', requireAuth(['council', 'super_admin']), requireAffairsEditor, (req, res) => {
  const { status } = req.body || {};
  if (!['Not started', 'In progress', 'Ready'].includes(status)) {
    return res.status(400).json({ error: 'Invalid status.' });
  }
  db.run(`UPDATE report_tasks SET status = ?, updated_at = datetime('now') WHERE id = ?`, [status, Number(req.params.id)]);
  res.json({ ok: true });
});

router.delete('/report-tasks/:id', requireAuth(['council', 'super_admin']), requireAffairsEditor, (req, res) => {
  db.run('DELETE FROM report_tasks WHERE id = ?', [Number(req.params.id)]);
  res.json({ ok: true });
});

// =============================================================================
// 6. GRACE MARKS RULES, AUTO-CALCULATION ALGORITHM & AWARDS
// =============================================================================
router.get('/grace/rules', requireAuth(['council', 'super_admin']), (_req, res) => {
  const rules = db.all('SELECT * FROM grace_rules ORDER BY id ASC');
  const settings = db.getSettings();
  res.json({ rules, semester_cap: parseFloat(settings.grace_marks_sem_cap || '10') });
});

router.put('/grace/cap', requireAuth(['council', 'super_admin']), requireAffairsEditor, (req, res) => {
  const cap = Math.max(0, parseFloat(req.body?.semester_cap ?? '10'));
  db.setSetting('grace_marks_sem_cap', String(cap));
  res.json({ ok: true, semester_cap: cap, message: `Semester grace marks cap set to ${cap}.` });
});

router.post('/grace/rules', requireAuth(['council', 'super_admin']), requireAffairsEditor, (req, res) => {
  const { code, title, description = '', marks = 1, max_per_sem = 10 } = req.body || {};
  if (!title) return res.status(400).json({ error: 'Rule title is required.' });
  const cleanCode = String(code || title)
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .slice(0, 40);

  db.run(
    `INSERT INTO grace_rules (code, title, description, marks, max_per_sem, active)
     VALUES (?, ?, ?, ?, ?, 1)
     ON CONFLICT(code) DO UPDATE SET
       title = excluded.title, description = excluded.description,
       marks = excluded.marks, max_per_sem = excluded.max_per_sem, active = 1, updated_at = datetime('now')`,
    [cleanCode, String(title).trim(), String(description).trim(), Number(marks) || 1, Number(max_per_sem) || 10]
  );
  res.status(201).json({ ok: true, message: `Grace rule "${String(title).trim()}" saved!` });
});

router.patch('/grace/rules/:id', requireAuth(['council', 'super_admin']), requireAffairsEditor, (req, res) => {
  const rule = db.get('SELECT * FROM grace_rules WHERE id = ?', [Number(req.params.id)]);
  if (!rule) return res.status(404).json({ error: 'Grace rule not found.' });
  const { marks, max_per_sem, active, title } = req.body || {};
  db.run(
    `UPDATE grace_rules SET title = ?, marks = ?, max_per_sem = ?, active = ?, updated_at = datetime('now') WHERE id = ?`,
    [
      title !== undefined ? String(title).trim() : rule.title,
      marks !== undefined ? Number(marks) : rule.marks,
      max_per_sem !== undefined ? Number(max_per_sem) : rule.max_per_sem,
      active !== undefined ? (active ? 1 : 0) : rule.active,
      rule.id,
    ]
  );
  res.json({ ok: true });
});

router.delete('/grace/rules/:id', requireAuth(['council', 'super_admin']), requireAffairsEditor, (req, res) => {
  db.run('DELETE FROM grace_rules WHERE id = ?', [Number(req.params.id)]);
  res.json({ ok: true });
});

router.get('/grace/calculate', requireAuth(['council', 'super_admin']), (req, res) => {
  const { semType = 'odd', year = new Date().getFullYear() } = req.query;
  const result = computeGraceRecommendations({ semType, year });
  res.json(result);
});

router.get('/grace/awards', requireAuth(['council', 'super_admin']), (req, res) => {
  const { semester } = req.query;
  const awards = semester
    ? db.all('SELECT * FROM grace_awards WHERE semester_label = ? ORDER BY created_at DESC', [semester])
    : db.all('SELECT * FROM grace_awards ORDER BY created_at DESC LIMIT 200');
  res.json({ awards });
});

router.post('/grace/awards', requireAuth(['council', 'super_admin']), requireAffairsEditor, (req, res) => {
  const {
    roll_number,
    student_name,
    department = '',
    semester_label,
    rule_code = 'manual',
    reason,
    marks,
  } = req.body || {};

  if (!roll_number || !student_name || !semester_label || !reason || marks === undefined) {
    return res.status(400).json({ error: 'Roll number, student name, semester, reason, and marks are required.' });
  }

  const settings = db.getSettings();
  const cap = parseFloat(settings.grace_marks_sem_cap || '10');
  const existingTotal =
    db.get(
      `SELECT COALESCE(SUM(marks), 0) AS total FROM grace_awards WHERE UPPER(roll_number) = UPPER(?) AND semester_label = ? AND status = 'approved'`,
      [roll_number.trim(), semester_label.trim()]
    )?.total || 0;

  const grantMarks = Math.max(0, Number(marks));
  if (existingTotal + grantMarks > cap) {
    return res.status(400).json({
      error: `Exceeds semester cap (${cap}). Student already has ${existingTotal} marks in ${semester_label}.`,
    });
  }

  const cleanRoll = String(roll_number).trim().toUpperCase();
  const cleanName = String(student_name).trim();
  const cleanSem = String(semester_label).trim();
  const cleanReason = String(reason).trim();
  const actor = `${req.auth.name} (${req.auth.position || req.auth.role})`;

  const result = db.run(
    `INSERT INTO grace_awards (roll_number, student_name, department, semester_label, rule_code, reason, marks, status, awarded_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'approved', ?)`,
    [
      cleanRoll,
      cleanName,
      String(department || '').trim().toUpperCase(),
      cleanSem,
      String(rule_code || 'manual').trim(),
      cleanReason,
      grantMarks,
      actor,
    ]
  );

  // Notify the respective student (persistent student notification + real-time socket + optional email)
  const notifTitle = `Grace Marks Awarded (+${grantMarks})`;
  const notifMsg = `You have been awarded +${grantMarks} grace marks for ${cleanSem}. Reason: ${cleanReason} (Awarded by ${actor}).`;
  db.run(
    `INSERT INTO student_notifications (roll_number, student_name, type, title, message, marks, semester_label, created_by)
     VALUES (?, ?, 'grace_awarded', ?, ?, ?, ?, ?)`,
    [cleanRoll, cleanName, notifTitle, notifMsg, grantMarks, cleanSem, actor]
  );

  const studentUser = db.get('SELECT email FROM users WHERE UPPER(roll_number) = UPPER(?)', [cleanRoll]);
  let emailSent = false;
  if (studentUser?.email) {
    emailSent = true;
    sendGraceMarksEmail({
      to: studentUser.email,
      studentName: cleanName,
      rollNumber: cleanRoll,
      semesterLabel: cleanSem,
      marks: grantMarks,
      reason: cleanReason,
      awardedBy: actor,
    }).catch(() => {});
  }

  const io = req.app.get('io');
  if (io) {
    io.emit(`student:update:${cleanRoll}`, {
      roll_number: cleanRoll,
      title: notifTitle,
      message: notifMsg,
      marks: grantMarks,
      semester_label: cleanSem,
    });
  }

  res.status(201).json({
    id: result.lastInsertRowid,
    notified: true,
    email_dispatched: emailSent,
    message: `Awarded +${grantMarks} grace marks to ${cleanName}! Student has been notified.`,
  });
});

// Public student lookup for their Grace Marks & Student Affairs updates (by Roll Number or Email)
router.get('/public/student-updates', (req, res) => {
  const q = String(req.query.query || '').trim();
  if (!q) return res.status(400).json({ error: 'Enter your roll number or college email.' });

  let roll = q.toUpperCase();
  if (q.includes('@')) {
    const u = db.get('SELECT roll_number FROM users WHERE LOWER(email) = LOWER(?)', [q]);
    if (u?.roll_number) roll = u.roll_number.toUpperCase();
  }

  const notifications = db.all(
    `SELECT * FROM student_notifications WHERE UPPER(roll_number) = UPPER(?) ORDER BY id DESC LIMIT 50`,
    [roll]
  );
  const graceAwards = db.all(
    `SELECT * FROM grace_awards WHERE UPPER(roll_number) = UPPER(?) AND status = 'approved' ORDER BY id DESC`,
    [roll]
  );
  const totalGraceMarks = Number(graceAwards.reduce((s, g) => s + Number(g.marks || 0), 0).toFixed(2));

  res.json({
    roll_number: roll,
    total_grace_marks: totalGraceMarks,
    notifications,
    grace_awards: graceAwards,
  });
});

router.delete('/grace/awards/:id', requireAuth(['council', 'super_admin']), requireAffairsEditor, (req, res) => {
  db.run('DELETE FROM grace_awards WHERE id = ?', [Number(req.params.id)]);
  res.json({ ok: true });
});

// =============================================================================
// 7. STUDENT AFFAIRS REPORT GENERATOR (Semester-wise / Yearly / Since 2022)
// =============================================================================
function buildStudentAffairsReport(query) {
  const range = resolvePeriodRange({
    period: query.period || 'all',
    semType: query.semType || 'odd',
    year: query.year || new Date().getFullYear(),
  });

  const events = db.all(
    `SELECT e.id, e.title, e.category, e.event_date, e.status, e.capacity,
            c.name AS club_name, v.name AS venue_name,
            (SELECT COUNT(*) FROM tickets t WHERE t.event_id = e.id AND t.status != 'cancelled') AS booked,
            (SELECT COUNT(*) FROM tickets t WHERE t.event_id = e.id AND t.status = 'checked_in') AS checked_in
     FROM events e
     JOIN clubs c ON c.id = e.club_id
     JOIN venues v ON v.id = e.venue_id
     WHERE e.status != 'cancelled' AND e.event_date BETWEEN ? AND ?
     ORDER BY e.event_date DESC`,
    [range.startDate, range.endDate]
  );

  const uniqueStudentsRow = db.get(
    `SELECT COUNT(DISTINCT UPPER(t.roll_number)) AS cnt
     FROM tickets t
     JOIN events e ON e.id = t.event_id
     WHERE t.status != 'cancelled' AND e.event_date BETWEEN ? AND ?`,
    [range.startDate, range.endDate]
  );

  const totalBooked = events.reduce((s, e) => s + (e.booked || 0), 0);
  const totalCheckedIn = events.reduce((s, e) => s + (e.checked_in || 0), 0);

  const placements = db.all(
    `SELECT * FROM placements WHERE offer_date BETWEEN ? AND ? ORDER BY package_lpa DESC`,
    [range.startDate, range.endDate]
  );
  const placementStats = computePlacementStats(placements);

  const hackathons = db
    .all(`SELECT * FROM hackathons WHERE event_date BETWEEN ? AND ? ORDER BY event_date DESC`, [
      range.startDate,
      range.endDate,
    ])
    .map((h) => ({ ...h, students: safeJsonArray(h.students) }));

  const achievements = db.all(
    `SELECT * FROM achievements WHERE achievement_date BETWEEN ? AND ? ORDER BY is_major DESC, achievement_date DESC`,
    [range.startDate, range.endDate]
  );

  const majorAchievements = achievements.filter((a) => a.is_major === 1);

  const graceAwards = db.all(
    `SELECT * FROM grace_awards WHERE status = 'approved' AND awarded_date BETWEEN ? AND ? ORDER BY awarded_date DESC`,
    [range.startDate, range.endDate]
  );

  const categoryBreakdown = {};
  for (const ev of events) {
    categoryBreakdown[ev.category] = (categoryBreakdown[ev.category] || 0) + 1;
  }

  return {
    range,
    generated_at: new Date().toISOString(),
    summary: {
      total_events: events.length,
      total_bookings: totalBooked,
      total_checked_in: totalCheckedIn,
      unique_students: uniqueStudentsRow?.cnt || 0,
      total_hackathons: hackathons.length,
      total_achievements: achievements.length,
      major_achievements_count: majorAchievements.length,
      grace_awards_count: graceAwards.length,
      grace_marks_total: Number(graceAwards.reduce((s, g) => s + Number(g.marks || 0), 0).toFixed(2)),
    },
    categoryBreakdown,
    placementStats,
    topPlacements: placements.slice(0, 15),
    events,
    hackathons,
    majorAchievements,
    achievements,
    graceAwards,
  };
}

router.get('/report', requireAuth(['council', 'super_admin']), (req, res) => {
  res.json(buildStudentAffairsReport(req.query));
});

router.get('/report.csv', requireAuth(['council', 'super_admin']), (req, res) => {
  const rep = buildStudentAffairsReport(req.query);
  const esc = safeCsvCell;

  const lines = [
    `Amrita Vishwa Vidyapeetham (Amaravati) - Student Affairs Report`,
    `Period,${esc(rep.range.label)}`,
    `Generated At,${esc(rep.generated_at)}`,
    ``,
    `SUMMARY METRICS`,
    `Total Events Conducted,${rep.summary.total_events}`,
    `Total Student Registrations,${rep.summary.total_bookings}`,
    `Total Verified Check-Ins,${rep.summary.total_checked_in}`,
    `Unique Students Participated,${rep.summary.unique_students}`,
    `Total Hackathons,${rep.summary.total_hackathons}`,
    `Total Achievements,${rep.summary.total_achievements}`,
    `Major Achievements,${rep.summary.major_achievements_count}`,
    `Placements - Students Placed,${rep.placementStats.total_placed}`,
    `Placements - Highest Package (LPA),${rep.placementStats.highest_lpa}`,
    `Placements - Average Package (LPA),${rep.placementStats.average_lpa}`,
    `Placements - MNC Offers,${rep.placementStats.mnc_offers}`,
    `Placements - Companies Visited,${rep.placementStats.unique_companies}`,
    `Grace Marks Awarded Total,${rep.summary.grace_marks_total}`,
    ``,
    `EVENTS CONDUCTED`,
    `Title,Category,Club,Venue,Date,Booked,Checked In`,
    ...rep.events.map((e) => [e.title, e.category, e.club_name, e.venue_name, e.event_date, e.booked, e.checked_in].map(esc).join(',')),
    ``,
    `MAJOR ACHIEVEMENTS`,
    `Student,Roll Number,Branch,Category,Title,Date`,
    ...rep.majorAchievements.map((a) => [a.student_name, a.roll_number, a.department, a.category, a.title, a.achievement_date].map(esc).join(',')),
    ``,
    `TOP PLACEMENTS`,
    `Student,Roll Number,Branch,Company,MNC,Package (LPA),Batch`,
    ...rep.topPlacements.map((p) => [p.student_name, p.roll_number, p.department, p.company, p.is_mnc ? 'Yes' : 'No', p.package_lpa, p.batch_year].map(esc).join(',')),
  ];

  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="student-affairs-report-${rep.range.semesterKey.replace(/\s+/g, '-')}.csv"`);
  res.send(lines.join('\r\n'));
});

module.exports = router;
