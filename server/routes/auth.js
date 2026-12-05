const express = require('express');
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const db = require('../db/database');
const config = require('../config');
const { signToken, setAuthCookie, clearAuthCookie, optionalAuth, requireAuth } = require('../middleware/auth');
const { validateStrongPassword } = require('../middleware/security');
const { sendPasswordResetEmail } = require('../services/emailService');

const router = express.Router();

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
    const user = { id: admin.id, role: 'super_admin', name: admin.name, email: admin.email };
    const token = signToken(user);
    setAuthCookie(res, token);
    return res.json({ user, token });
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
 * Registers a new campus club. Defaults to approved = 0 (pending Super Admin approval).
 */
router.post('/club/register', (req, res) => {
  const { name, category, description, contact_email, password } = req.body || {};

  if (!name || !contact_email || !password) {
    return res.status(400).json({ error: 'Club name, contact email, and password are required.' });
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
    return res.status(409).json({ error: 'A club with that name or email is already registered.' });
  }

  const hash = bcrypt.hashSync(password, 10);
  const result = db.run(
    `INSERT INTO clubs (name, category, description, contact_email, password_hash, approved, can_publish_directly)
     VALUES (?, ?, ?, ?, ?, 0, 1)`,
    [name.trim(), safeCategory, (description || '').trim(), contact_email.trim().toLowerCase(), hash]
  );

  res.status(201).json({
    id: result.lastInsertRowid,
    message: 'Club registered successfully! Your account is pending Super Admin approval before you can publish events.',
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

module.exports = router;
