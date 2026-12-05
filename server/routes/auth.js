const express = require('express');
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const db = require('../db/database');
const config = require('../config');
const { signToken, setAuthCookie, clearAuthCookie, optionalAuth, requireAuth } = require('../middleware/auth');
const { validateStrongPassword, sanitizeSafeUrl } = require('../middleware/security');
const { upload, persistUploadedFile } = require('../middleware/upload');
const { sendPasswordResetEmail } = require('../services/emailService');

const router = express.Router();

const HW_COOKIE_NAME = 'amrita_hw_device';

function hashHwToken(raw) {
  return crypto.createHash('sha256').update(String(raw || '')).digest('hex');
}

function setHardwareCookie(res, rawToken) {
  res.cookie(HW_COOKIE_NAME, rawToken, {
    httpOnly: true,
    sameSite: 'lax',
    secure: config.isProduction,
    maxAge: 5 * 365 * 24 * 60 * 60 * 1000, // 5 years
    path: '/',
  });
}

function parseDeviceLabel(ua = '') {
  const s = String(ua);
  const os = /Windows/i.test(s)
    ? 'Windows PC'
    : /Macintosh|Mac OS/i.test(s)
    ? 'Mac'
    : /Android/i.test(s)
    ? 'Android'
    : /iPhone|iPad/i.test(s)
    ? 'iPhone / iPad'
    : /Linux/i.test(s)
    ? 'Linux PC'
    : 'Trusted Device';
  const browser = /Edg\//i.test(s)
    ? 'Edge'
    : /Chrome\//i.test(s)
    ? 'Chrome'
    : /Firefox\//i.test(s)
    ? 'Firefox'
    : /Safari\//i.test(s)
    ? 'Safari'
    : 'Browser';
  return `${os} (${browser})`;
}

/**
 * GET /api/auth/me
 * Returns current authenticated session identity (super_admin, club, or scanner).
 */
router.get('/me', optionalAuth, (req, res) => {
  if (!req.auth) {
    return res.json({ authenticated: false, user: null });
  }
  res.json({ authenticated: true, user: req.auth });
});

/**
 * POST /api/auth/logout
 */
router.post('/logout', (_req, res) => {
  clearAuthCookie(res);
  res.json({ ok: true });
});

/**
 * POST /api/auth/return-to-admin
 * Restores a Super Admin's session when they were logged into a club portal via impersonation.
 */
router.post('/return-to-admin', optionalAuth, (req, res) => {
  const adminInfo = req.auth?.impersonatedByAdmin;
  if (!adminInfo) {
    return res.status(403).json({ error: 'Not currently impersonating a club as Super Admin.' });
  }
  const admin = db.get('SELECT id, name, email FROM admins WHERE id = ?', [adminInfo.id]);
  if (!admin) {
    return res.status(404).json({ error: 'Super Admin account not found.' });
  }
  const user = { id: admin.id, role: 'super_admin', name: admin.name, email: admin.email };
  const token = signToken(user);
  setAuthCookie(res, token);
  res.json({ ok: true, user });
});

/**
 * POST /api/auth/login
 * Unified role-based login for:
 *  - role: 'super_admin' (email + password)
 *  - role: 'club'        (email + password)
 *  - role: 'scanner'     (username + password — event-scoped door scanner)
 */
router.post('/login', (req, res) => {
  const { role, identifier, email, username, password } = req.body || {};
  const loginId = String(identifier || email || username || '').trim();

  if (!role || !loginId || !password) {
    return res.status(400).json({ error: 'Role, email/username, and password are required.' });
  }

  if (role === 'super_admin') {
    const admin = db.get('SELECT * FROM admins WHERE LOWER(email) = LOWER(?)', [loginId]);
    if (!admin || !bcrypt.compareSync(password, admin.password_hash)) {
      return res.status(401).json({ error: 'Invalid Super Admin credentials.' });
    }

    // Super Admin Hardware Lock check
    const trustedCount =
      db.get('SELECT COUNT(*) AS cnt FROM admin_trusted_devices WHERE admin_id = ?', [admin.id])?.cnt || 0;
    const rawHw = req.cookies?.[HW_COOKIE_NAME] || '';
    const matchedDevice = rawHw
      ? db.get('SELECT * FROM admin_trusted_devices WHERE admin_id = ? AND device_hash = ?', [
          admin.id,
          hashHwToken(rawHw),
        ])
      : null;

    if (trustedCount > 0 && !matchedDevice) {
      return res.status(403).json({
        requires_hardware_approval: true,
        error:
          'Super Admin login is locked to approved hardware. This device is not saved as trusted hardware.',
      });
    }

    if (matchedDevice) {
      db.run("UPDATE admin_trusted_devices SET last_used_at = datetime('now') WHERE id = ?", [matchedDevice.id]);
    }

    const user = { id: admin.id, role: 'super_admin', name: admin.name, email: admin.email };
    const token = signToken(user);
    setAuthCookie(res, token);
    return res.json({
      user,
      token,
      hardware_trusted: Boolean(matchedDevice),
      prompt_save_hardware: !matchedDevice,
    });
  }

  if (role === 'club') {
    // 1) Try primary club account
    const club = db.get('SELECT * FROM clubs WHERE LOWER(contact_email) = LOWER(?)', [loginId]);
    if (club && bcrypt.compareSync(password, club.password_hash)) {
      const user = {
        id: club.id,
        role: 'club',
        name: club.name,
        email: club.contact_email,
        category: club.category,
        approved: Boolean(club.approved),
        can_publish_directly: Boolean(club.can_publish_directly),
        memberName: club.name,
        memberDesignation: 'Primary Club Account',
      };
      const token = signToken(user);
      setAuthCookie(res, token);
      return res.json({ user, token });
    }

    // 2) Try individual club member login (multiple logins per club)
    const member = db.get(
      `SELECT m.*, c.name AS club_name, c.category AS club_category, c.approved AS club_approved,
              c.can_publish_directly AS club_can_publish
       FROM club_members m
       JOIN clubs c ON c.id = m.club_id
       WHERE LOWER(m.email) = LOWER(?) AND m.can_login = 1`,
      [loginId]
    );
    if (member && member.password_hash && bcrypt.compareSync(password, member.password_hash)) {
      const user = {
        id: member.club_id,
        role: 'club',
        name: member.club_name,
        email: member.email,
        category: member.club_category,
        approved: Boolean(member.club_approved),
        can_publish_directly: Boolean(member.club_can_publish),
        memberId: member.id,
        memberName: member.name,
        memberDesignation: member.designation,
      };
      const token = signToken(user);
      setAuthCookie(res, token);
      return res.json({ user, token });
    }

    return res.status(401).json({ error: 'Invalid Club or Club Member credentials.' });
  }

  if (role === 'council') {
    const member = db.get(
      'SELECT * FROM council_members WHERE LOWER(email) = LOWER(?) AND can_login = 1',
      [loginId]
    );
    if (!member || !member.password_hash || !bcrypt.compareSync(password, member.password_hash)) {
      return res.status(401).json({ error: 'Invalid Student Council credentials.' });
    }
    const user = {
      id: member.id,
      role: 'council',
      name: member.name,
      email: member.email,
      position: member.position,
      is_head: Boolean(member.is_head),
    };
    const token = signToken(user);
    setAuthCookie(res, token);
    return res.json({ user, token });
  }

  if (role === 'scanner') {
    const scanner = db.get(
      `SELECT s.*, e.title AS event_title, c.name AS club_name
       FROM event_scanners s
       JOIN events e ON e.id = s.event_id
       JOIN clubs c ON c.id = s.club_id
       WHERE LOWER(s.username) = LOWER(?)`,
      [loginId]
    );
    if (!scanner || !bcrypt.compareSync(password, scanner.password_hash)) {
      return res.status(401).json({ error: 'Invalid Event Scanner credentials.' });
    }
    if (!scanner.active) {
      return res.status(403).json({ error: 'This scanner account has been deactivated by the club.' });
    }
    const user = {
      id: scanner.id,
      role: 'scanner',
      name: scanner.name,
      username: scanner.username,
      event_id: scanner.event_id,
      event_title: scanner.event_title,
      club_id: scanner.club_id,
      club_name: scanner.club_name,
    };
    const token = signToken(user, '24h');
    setAuthCookie(res, token);
    return res.json({ user, token });
  }

  return res.status(400).json({ error: 'Unsupported role.' });
});

/**
 * POST /api/auth/club/register
 * Registers a new campus club with its logo, Club President (in club_members),
 * and one or more Faculty Advisors (in club_advisors). Defaults to approved = 0.
 */
router.post('/club/register', upload.single('logo_file'), async (req, res) => {
  const {
    name,
    category,
    description,
    contact_email,
    password,
    logo_url = '',
    president_name = '',
    president_roll = '',
    president_email = '',
    president_phone = '',
    advisors = '[]',
  } = req.body || {};

  if (!name || !contact_email || !password) {
    return res.status(400).json({ error: 'Club name, contact email, and password are required.' });
  }
  if (password.length < 6) {
    return res.status(400).json({ error: 'Password must be at least 6 characters.' });
  }
  if (!String(president_name).trim()) {
    return res.status(400).json({ error: 'Club President name is required.' });
  }

  // Parse advisors array (JSON array from multipart form or direct array)
  let advisorList = [];
  try {
    const parsed = Array.isArray(advisors) ? advisors : JSON.parse(advisors || '[]');
    if (Array.isArray(parsed)) {
      advisorList = parsed
        .map((a) => ({
          name: String(a?.name || '').trim(),
          designation: String(a?.designation || 'Faculty Advisor').trim(),
          department: String(a?.department || '').trim(),
          email: String(a?.email || '').trim().toLowerCase(),
          phone: String(a?.phone || '').trim(),
        }))
        .filter((a) => a.name);
    }
  } catch (_) {
    advisorList = [];
  }

  if (!advisorList.length) {
    return res.status(400).json({ error: 'At least one Club Faculty Advisor is required.' });
  }

  const allowedClubCats = config.categories.filter((c) => !['Fest', 'Celebration'].includes(c));
  const safeCategory = allowedClubCats.includes(category) ? category : 'Tech';
  const existing = db.get(
    'SELECT id FROM clubs WHERE LOWER(contact_email) = LOWER(?) OR LOWER(name) = LOWER(?)',
    [contact_email.trim(), name.trim()]
  );
  if (existing) {
    return res.status(409).json({ error: 'A club with that name or email is already registered.' });
  }

  const finalLogo = req.file ? await persistUploadedFile(req.file) : sanitizeSafeUrl(logo_url);
  const primaryAdvisor = advisorList[0];
  const hash = bcrypt.hashSync(password, 10);

  let clubId;
  db.transaction((tx) => {
    const result = tx.run(
      `INSERT INTO clubs
        (name, category, description, logo_url, faculty_advisor, advisor_email, contact_email, password_hash, approved, can_publish_directly)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, 1)`,
      [
        name.trim(),
        safeCategory,
        (description || '').trim(),
        finalLogo,
        primaryAdvisor.name,
        primaryAdvisor.email,
        contact_email.trim().toLowerCase(),
        hash,
      ]
    );
    clubId = result.lastInsertRowid;

    // Save Club President into club_members
    tx.run(
      `INSERT INTO club_members (club_id, name, roll_number, email, phone, designation, can_login)
       VALUES (?, ?, ?, ?, ?, 'President', 0)`,
      [
        clubId,
        String(president_name).trim(),
        String(president_roll || '').trim().toUpperCase(),
        String(president_email || contact_email).trim().toLowerCase(),
        String(president_phone || '').trim(),
      ]
    );

    // Save all Club Advisors into club_advisors
    for (const adv of advisorList) {
      tx.run(
        `INSERT INTO club_advisors (club_id, name, designation, department, email, phone)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [clubId, adv.name, adv.designation, adv.department, adv.email, adv.phone]
      );
    }
  });

  res.status(201).json({
    id: clubId,
    logo_url: finalLogo,
    advisors_count: advisorList.length,
    message: 'Club registered with logo, President, and Faculty Advisor(s)! Your account is pending Super Admin approval.',
  });
});

/**
 * POST /api/auth/change-password
 * Allows an authenticated Super Admin, Council Member, or Club to rotate their password securely.
 */
router.post('/change-password', requireAuth(['super_admin', 'council', 'club']), (req, res) => {
  const { current_password, new_password } = req.body || {};
  if (!current_password || !new_password) {
    return res.status(400).json({ error: 'Current password and new password are required.' });
  }
  const policyErr = validateStrongPassword(new_password);
  if (policyErr) return res.status(400).json({ error: policyErr });

  let table = 'admins';
  let rowId = req.auth.id;
  if (req.auth.role === 'council') table = 'council_members';
  else if (req.auth.role === 'club') {
    table = req.auth.memberId ? 'club_members' : 'clubs';
    rowId = req.auth.memberId || req.auth.id;
  }

  const record = db.get(`SELECT id, password_hash FROM ${table} WHERE id = ?`, [rowId]);
  if (!record || !bcrypt.compareSync(String(current_password), record.password_hash)) {
    return res.status(401).json({ error: 'Current password is incorrect.' });
  }

  const nextHash = bcrypt.hashSync(String(new_password), 12);
  db.run(`UPDATE ${table} SET password_hash = ? WHERE id = ?`, [nextHash, rowId]);
  res.json({ ok: true, message: 'Password updated securely!' });
});

/**
 * Helper: resolves an email to a login account for forgot-password flows.
 */
function findAccountForReset(role, email) {
  const cleanEmail = String(email || '').trim().toLowerCase();
  if (!cleanEmail) return null;

  if (role === 'super_admin') {
    const a = db.get('SELECT id, name, email FROM admins WHERE LOWER(email) = LOWER(?)', [cleanEmail]);
    return a ? { table: 'admins', dbRole: 'super_admin', id: a.id, name: a.name, email: a.email } : null;
  }
  if (role === 'club') {
    const c = db.get('SELECT id, name, contact_email AS email FROM clubs WHERE LOWER(contact_email) = LOWER(?)', [cleanEmail]);
    if (c) return { table: 'clubs', dbRole: 'club', id: c.id, name: c.name, email: c.email };
    const m = db.get('SELECT id, name, email FROM club_members WHERE LOWER(email) = LOWER(?) AND can_login = 1', [cleanEmail]);
    if (m) return { table: 'club_members', dbRole: 'club_member', id: m.id, name: m.name, email: m.email };
    return null;
  }
  if (role === 'council') {
    const cm = db.get('SELECT id, name, email FROM council_members WHERE LOWER(email) = LOWER(?) AND can_login = 1', [cleanEmail]);
    return cm ? { table: 'council_members', dbRole: 'council', id: cm.id, name: cm.name, email: cm.email } : null;
  }
  return null;
}

/**
 * POST /api/auth/forgot-password
 * Generates a 6-digit hashed OTP code (15-min expiry) and emails it to the account.
 * Always returns a generic 200 message to prevent account enumeration.
 */
router.post('/forgot-password', async (req, res) => {
  const { role = 'club', email } = req.body || {};
  if (!email || !String(email).includes('@')) {
    return res.status(400).json({ error: 'Please enter a valid registered email address.' });
  }

  const acct = findAccountForReset(role, email);
  if (acct) {
    const code = String(crypto.randomInt(100000, 999999));
    const codeHash = crypto.createHash('sha256').update(code).digest('hex');
    const expiresAt = new Date(Date.now() + 15 * 60 * 1000).toISOString();

    // Invalidate any previous unused codes for this account
    db.run('UPDATE password_reset_tokens SET used = 1 WHERE role = ? AND account_id = ? AND used = 0', [
      acct.dbRole,
      acct.id,
    ]);
    db.run(
      `INSERT INTO password_reset_tokens (role, account_id, email, code_hash, expires_at)
       VALUES (?, ?, ?, ?, ?)`,
      [acct.dbRole, acct.id, acct.email, codeHash, expiresAt]
    );

    if (!config.smtp.host) {
      console.log(`[Password Reset] ${acct.dbRole} (${acct.email}) -> 6-digit code: ${code}`);
    }
    sendPasswordResetEmail({ to: acct.email, name: acct.name, code }).catch(() => {});
  }

  res.json({
    ok: true,
    message: 'If an account with that email exists, a 6-digit reset code has been sent (valid for 15 minutes).',
  });
});

/**
 * POST /api/auth/reset-password
 * Verifies the 6-digit OTP code and sets a new strong password.
 */
router.post('/reset-password', (req, res) => {
  const { role = 'club', email, code, new_password } = req.body || {};
  if (!email || !code || !new_password) {
    return res.status(400).json({ error: 'Email, 6-digit reset code, and new password are required.' });
  }

  const policyErr = validateStrongPassword(new_password);
  if (policyErr) return res.status(400).json({ error: policyErr });

  const acct = findAccountForReset(role, email);
  if (!acct) {
    return res.status(400).json({ error: 'Invalid or expired reset code.' });
  }

  const codeHash = crypto.createHash('sha256').update(String(code).trim()).digest('hex');
  const tokenRow = db.get(
    `SELECT * FROM password_reset_tokens
     WHERE role = ? AND account_id = ? AND code_hash = ? AND used = 0
     ORDER BY id DESC LIMIT 1`,
    [acct.dbRole, acct.id, codeHash]
  );

  if (!tokenRow || new Date(tokenRow.expires_at).getTime() < Date.now()) {
    return res.status(400).json({ error: 'Invalid or expired reset code. Please request a new code.' });
  }

  const nextHash = bcrypt.hashSync(String(new_password), 12);
  db.run(`UPDATE ${acct.table} SET password_hash = ? WHERE id = ?`, [nextHash, acct.id]);
  db.run('UPDATE password_reset_tokens SET used = 1 WHERE role = ? AND account_id = ?', [acct.dbRole, acct.id]);

  res.json({ ok: true, message: 'Password reset successfully! You can now sign in with your new password.' });
});

// =============================================================================
// SUPER ADMIN HARDWARE LOCK & TRUSTED DEVICE MANAGEMENT (Super Admin Only)
// =============================================================================

/**
 * GET /api/auth/admin-hardware
 * Lists all saved hardware devices for the logged-in Super Admin.
 */
router.get('/admin-hardware', requireAuth(['super_admin']), (req, res) => {
  const rawHw = req.cookies?.[HW_COOKIE_NAME] || '';
  const currentHash = rawHw ? hashHwToken(rawHw) : '';
  const devices = db
    .all(
      `SELECT id, device_name, user_agent, created_at, last_used_at, device_hash
       FROM admin_trusted_devices
       WHERE admin_id = ?
       ORDER BY last_used_at DESC`,
      [req.auth.id]
    )
    .map((d) => ({
      id: d.id,
      device_name: d.device_name,
      user_agent: d.user_agent,
      created_at: d.created_at,
      last_used_at: d.last_used_at,
      is_current: Boolean(currentHash && d.device_hash === currentHash),
    }));

  res.json({
    devices,
    hardware_lock_active: devices.length > 0,
    current_device_trusted: devices.some((d) => d.is_current),
  });
});

/**
 * POST /api/auth/admin-hardware/trust
 * Saves the current hardware device as trusted for Super Admin login.
 */
router.post('/admin-hardware/trust', requireAuth(['super_admin']), (req, res) => {
  const ua = String(req.headers['user-agent'] || '').slice(0, 220);
  const label = String(req.body?.device_name || '').trim() || parseDeviceLabel(ua);
  const rawToken = crypto.randomBytes(32).toString('hex');
  const devHash = hashHwToken(rawToken);

  db.run(
    `INSERT INTO admin_trusted_devices (admin_id, device_hash, device_name, user_agent)
     VALUES (?, ?, ?, ?)`,
    [req.auth.id, devHash, label, ua]
  );

  setHardwareCookie(res, rawToken);
  res.status(201).json({
    ok: true,
    device_name: label,
    message: `Hardware "${label}" saved! Super Admin login is now locked to approved hardware.`,
  });
});

/**
 * DELETE /api/auth/admin-hardware/:id
 * Revokes a saved hardware device.
 */
router.delete('/admin-hardware/:id', requireAuth(['super_admin']), (req, res) => {
  const devId = Number(req.params.id);
  const row = db.get('SELECT * FROM admin_trusted_devices WHERE id = ? AND admin_id = ?', [devId, req.auth.id]);
  if (!row) return res.status(404).json({ error: 'Trusted hardware device not found.' });

  const rawHw = req.cookies?.[HW_COOKIE_NAME] || '';
  if (rawHw && hashHwToken(rawHw) === row.device_hash) {
    res.clearCookie(HW_COOKIE_NAME, { path: '/' });
  }
  db.run('DELETE FROM admin_trusted_devices WHERE id = ? AND admin_id = ?', [devId, req.auth.id]);
  res.json({ ok: true, message: `Removed "${row.device_name}" from trusted hardware.` });
});

/**
 * POST /api/auth/admin-hardware/request-approval
 * Sends a 6-digit approval code to the Super Admin email when signing in from a new hardware device.
 */
router.post('/admin-hardware/request-approval', (req, res) => {
  const { email, password } = req.body || {};
  if (!email || !password) {
    return res.status(400).json({ error: 'Super Admin email and password are required.' });
  }
  const admin = db.get('SELECT * FROM admins WHERE LOWER(email) = LOWER(?)', [String(email).trim()]);
  if (!admin || !bcrypt.compareSync(password, admin.password_hash)) {
    return res.status(401).json({ error: 'Invalid Super Admin credentials.' });
  }

  const code = String(crypto.randomInt(100000, 999999));
  const codeHash = crypto.createHash('sha256').update(`hw:${code}`).digest('hex');
  const expiresAt = new Date(Date.now() + 15 * 60 * 1000).toISOString();

  db.run(
    `INSERT INTO password_reset_tokens (role, account_id, email, code_hash, expires_at)
     VALUES ('super_admin', ?, ?, ?, ?)`,
    [admin.id, admin.email, codeHash, expiresAt]
  );

  if (!config.isProduction || !config.smtp.host) {
    console.log(`[HARDWARE APPROVAL] Super Admin (${admin.email}) -> 6-digit code: ${code}`);
  }
  sendPasswordResetEmail({ to: admin.email, name: `${admin.name} (New Hardware Approval)`, code }).catch(() => {});

  res.json({
    ok: true,
    message: 'A 6-digit hardware approval code has been sent to the Super Admin email (valid for 15 minutes).',
  });
});

/**
 * POST /api/auth/admin-hardware/verify-approval
 * Verifies the 6-digit approval code and signs Super Admin in, optionally saving this new hardware.
 */
router.post('/admin-hardware/verify-approval', (req, res) => {
  const { email, password, code, save_hardware = true, device_name = '' } = req.body || {};
  if (!email || !password || !code) {
    return res.status(400).json({ error: 'Email, password, and 6-digit approval code are required.' });
  }
  const admin = db.get('SELECT * FROM admins WHERE LOWER(email) = LOWER(?)', [String(email).trim()]);
  if (!admin || !bcrypt.compareSync(password, admin.password_hash)) {
    return res.status(401).json({ error: 'Invalid Super Admin credentials.' });
  }

  const codeHash = crypto.createHash('sha256').update(`hw:${String(code).trim()}`).digest('hex');
  const tokenRow = db.get(
    `SELECT * FROM password_reset_tokens
     WHERE role = 'super_admin' AND account_id = ? AND code_hash = ? AND used = 0
     ORDER BY id DESC LIMIT 1`,
    [admin.id, codeHash]
  );
  if (!tokenRow || new Date(tokenRow.expires_at).getTime() < Date.now()) {
    return res.status(400).json({ error: 'Invalid or expired hardware approval code.' });
  }

  db.run(`UPDATE password_reset_tokens SET used = 1 WHERE id = ?`, [tokenRow.id]);

  let savedLabel = '';
  if (save_hardware === true || save_hardware === 'true' || save_hardware === '1') {
    const ua = String(req.headers['user-agent'] || '').slice(0, 220);
    savedLabel = String(device_name || '').trim() || parseDeviceLabel(ua);
    const rawToken = crypto.randomBytes(32).toString('hex');
    db.run(
      `INSERT INTO admin_trusted_devices (admin_id, device_hash, device_name, user_agent)
       VALUES (?, ?, ?, ?)`,
      [admin.id, hashHwToken(rawToken), savedLabel, ua]
    );
    setHardwareCookie(res, rawToken);
  }

  const user = { id: admin.id, role: 'super_admin', name: admin.name, email: admin.email };
  const jwtToken = signToken(user);
  setAuthCookie(res, jwtToken);
  res.json({
    ok: true,
    user,
    token: jwtToken,
    saved_hardware: Boolean(savedLabel),
    message: savedLabel
      ? `Signed in and saved "${savedLabel}" as trusted hardware!`
      : 'Signed in for this session only (hardware not saved).',
  });
});

module.exports = router;
