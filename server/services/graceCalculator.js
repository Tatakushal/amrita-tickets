/**
 * =============================================================================
 * AMRITA AMARAVATI — ACADEMIC CALENDAR & GRACE MARKS ENGINE
 * =============================================================================
 * Academic Calendar Rules (Amrita Amaravati — Opened 2022):
 *  - Odd Semester  : June 1 – September 30  (e.g. "Odd 2026"  => 2026-06-01 .. 2026-09-30)
 *  - Even Semester : December 1 – April 30  (e.g. "Even 2026" => 2025-12-01 .. 2026-04-30)
 *  - Academic Year : June 1 – May 31        (e.g. "2025-26"   => 2025-06-01 .. 2026-05-31)
 *  - Since Opening : 2022-01-01 to present
 *
 * Grace Marks Calculation Algorithm:
 *  1. Loads all active Super-Admin-configured `grace_rules` + `grace_marks_sem_cap`.
 *  2. Scans verified activity within the target semester's date range:
 *     - Verified Event Check-ins (`tickets.status = 'checked_in'`)  -> `event_attend`
 *     - Club Event Organizers (`event_organizers`)                  -> `event_organize`
 *     - Hackathon Participation / Wins (`hackathons`)               -> `hackathon_participate` / `hackathon_win`
 *     - Major Achievements (`achievements.is_major = 1`)            -> `major_achievement`
 *  3. Caps each rule at `rule.max_per_sem` and caps each student's total at
 *     `grace_marks_sem_cap`, while also showing any manually awarded marks
 *     already approved by Super Admin / Student Council Head.
 * =============================================================================
 */

const db = require('../db/database');

/**
 * Resolves a report period into { startDate, endDate, label }.
 * @param {object} opts - { period: 'semester'|'yearly'|'all', semType: 'odd'|'even', year: 2026 }
 */
function resolvePeriodRange({ period = 'all', semType = 'odd', year } = {}) {
  const settings = db.getSettings();
  const openingYear = parseInt(settings.campus_opening_year || '2022', 10);
  const currentYear = new Date().getFullYear();
  const yr = parseInt(year || String(currentYear), 10);

  if (period === 'semester') {
    if (String(semType).toLowerCase() === 'even') {
      // Even Sem: December (prev year) to April (year)
      return {
        startDate: `${yr - 1}-12-01`,
        endDate: `${yr}-04-30`,
        label: `Even Sem ${yr} (Dec ${yr - 1} – Apr ${yr})`,
        semesterKey: `Even ${yr}`,
      };
    }
    // Odd Sem: June to September (year)
    return {
      startDate: `${yr}-06-01`,
      endDate: `${yr}-09-30`,
      label: `Odd Sem ${yr} (Jun – Sep ${yr})`,
      semesterKey: `Odd ${yr}`,
    };
  }

  if (period === 'yearly') {
    return {
      startDate: `${yr}-06-01`,
      endDate: `${yr + 1}-05-31`,
      label: `Academic Year ${yr}–${String(yr + 1).slice(-2)}`,
      semesterKey: `AY ${yr}-${yr + 1}`,
    };
  }

  // All-time / Since Opening (2022)
  return {
    startDate: `${openingYear}-01-01`,
    endDate: '2099-12-31',
    label: `Since Opening (${openingYear} – Present)`,
    semesterKey: `Since ${openingYear}`,
  };
}

/**
 * Computes recommended grace marks per student for a given semester based on
 * Super Admin's active rules and per-semester cap.
 */
function computeGraceRecommendations({ semType = 'odd', year }) {
  const range = resolvePeriodRange({ period: 'semester', semType, year });
  const settings = db.getSettings();
  const totalCap = Math.max(0, parseFloat(settings.grace_marks_sem_cap || '10'));

  const rules = db.all('SELECT * FROM grace_rules WHERE active = 1');
  const ruleMap = {};
  for (const r of rules) ruleMap[r.code] = r;

  // Student accumulator keyed by UPPER(roll_number)
  const students = new Map();
  const ensureStudent = (roll, name, department = '') => {
    const key = String(roll || '').trim().toUpperCase();
    if (!key) return null;
    if (!students.has(key)) {
      students.set(key, {
        roll_number: key,
        student_name: name || key,
        department: department || '',
        ruleTotals: {}, // code -> marks
        breakdown: [],  // [{ rule_code, reason, marks }]
        existingApproved: 0,
      });
    } else {
      const s = students.get(key);
      if (name && s.student_name === key) s.student_name = name;
      if (department && !s.department) s.department = department;
    }
    return students.get(key);
  };

  const addCredit = (stu, code, reason) => {
    if (!stu || !ruleMap[code]) return;
    const rule = ruleMap[code];
    const currentForRule = stu.ruleTotals[code] || 0;
    const remainingForRule = Math.max(0, rule.max_per_sem - currentForRule);
    const grant = Math.min(rule.marks, remainingForRule);
    if (grant <= 0) return;
    stu.ruleTotals[code] = Number((currentForRule + grant).toFixed(2));
    stu.breakdown.push({ rule_code: code, reason, marks: grant });
  };

  // 1. Verified Event Check-ins in this semester
  if (ruleMap.event_attend) {
    const checkins = db.all(
      `SELECT t.roll_number, u.name, u.department, e.title
       FROM tickets t
       JOIN users u ON u.id = t.user_id
       JOIN events e ON e.id = t.event_id
       WHERE t.status = 'checked_in' AND e.event_date BETWEEN ? AND ?`,
      [range.startDate, range.endDate]
    );
    for (const c of checkins) {
      addCredit(ensureStudent(c.roll_number, c.name, c.department), 'event_attend', `Attended: ${c.title}`);
    }
  }

  // 2. Club Event Organizers in this semester
  if (ruleMap.event_organize) {
    const orgs = db.all(
      `SELECT m.roll_number, m.name, m.department, eo.role_in_event, e.title
       FROM event_organizers eo
       JOIN club_members m ON m.id = eo.club_member_id
       JOIN events e ON e.id = eo.event_id
       WHERE m.roll_number != '' AND e.event_date BETWEEN ? AND ?`,
      [range.startDate, range.endDate]
    );
    for (const o of orgs) {
      addCredit(
        ensureStudent(o.roll_number, o.name, o.department),
        'event_organize',
        `Organized (${o.role_in_event}): ${o.title}`
      );
    }
  }

  // 3. Hackathons in this semester
  const hacks = db.all(
    `SELECT * FROM hackathons WHERE event_date BETWEEN ? AND ?`,
    [range.startDate, range.endDate]
  );
  for (const h of hacks) {
    let list = [];
    try { list = JSON.parse(h.students || '[]'); } catch (_) {}
    const isWin = /win|1st|2nd|3rd|first|second|third|prize|runner/i.test(h.prize || '');
    for (const st of list) {
      const stu = ensureStudent(st.roll_number, st.name, st.department);
      if (isWin && ruleMap.hackathon_win) {
        addCredit(stu, 'hackathon_win', `Hackathon (${h.prize}): ${h.title}`);
      } else if (ruleMap.hackathon_participate) {
        addCredit(stu, 'hackathon_participate', `Hackathon Participant: ${h.title}`);
      }
    }
  }

  // 4. Major Achievements in this semester
  if (ruleMap.major_achievement) {
    const achs = db.all(
      `SELECT * FROM achievements WHERE is_major = 1 AND achievement_date BETWEEN ? AND ?`,
      [range.startDate, range.endDate]
    );
    for (const a of achs) {
      addCredit(
        ensureStudent(a.roll_number, a.student_name, a.department),
        'major_achievement',
        `Major Achievement (${a.category}): ${a.title}`
      );
    }
  }

  // 5. Merge already-approved awards for this semester so Madam sees what's already granted
  const existing = db.all(
    `SELECT roll_number, student_name, department, SUM(marks) AS total
     FROM grace_awards
     WHERE semester_label = ? AND status = 'approved'
     GROUP BY UPPER(roll_number)`,
    [range.semesterKey]
  );
  for (const ex of existing) {
    const stu = ensureStudent(ex.roll_number, ex.student_name, ex.department);
    if (stu) stu.existingApproved = Number((ex.total || 0).toFixed(2));
  }

  const recommendations = Array.from(students.values()).map((stu) => {
    const rawTotal = stu.breakdown.reduce((sum, b) => sum + b.marks, 0);
    const cappedTotal = Math.min(totalCap, Number(rawTotal.toFixed(2)));
    return {
      roll_number: stu.roll_number,
      student_name: stu.student_name,
      department: stu.department,
      raw_marks: Number(rawTotal.toFixed(2)),
      recommended_marks: cappedTotal,
      already_awarded: stu.existingApproved,
      breakdown: stu.breakdown,
    };
  });

  recommendations.sort((a, b) => b.recommended_marks - a.recommended_marks);

  return {
    range,
    semester_cap: totalCap,
    active_rules: rules,
    recommendations,
  };
}

module.exports = {
  resolvePeriodRange,
  computeGraceRecommendations,
};
