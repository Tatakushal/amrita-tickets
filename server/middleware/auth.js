const jwt = require('jsonwebtoken');
const config = require('../config');

const COOKIE_NAME = 'amrita_auth';

/**
 * Signs a JWT payload and sets it as an httpOnly cookie.
 */
function signToken(payload, expiresIn = '7d') {
  return jwt.sign(payload, config.jwtSecret, { expiresIn });
}

function setAuthCookie(res, token) {
  res.cookie(COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: config.nodeEnv === 'production',
    maxAge: 7 * 24 * 60 * 60 * 1000, // 7 days
  });
}

function clearAuthCookie(res) {
  res.clearCookie(COOKIE_NAME);
}

/**
 * Extracts and verifies JWT from either httpOnly cookie or Authorization: Bearer header.
 */
function extractUser(req) {
  const cookieToken = req.cookies?.[COOKIE_NAME];
  const authHeader = req.headers.authorization || '';
  const bearerToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : null;
  const token = cookieToken || bearerToken;

  if (!token) return null;
  try {
    return jwt.verify(token, config.jwtSecret);
  } catch (_) {
    return null;
  }
}

/**
 * Attaches req.auth if a valid token exists, without blocking unauthenticated requests.
 */
function optionalAuth(req, _res, next) {
  req.auth = extractUser(req);
  next();
}

/**
 * Enforces authentication and optional role membership.
 * Roles: 'super_admin' | 'club' | 'scanner' | 'student'
 */
function requireAuth(allowedRoles = []) {
  return (req, res, next) => {
    const payload = extractUser(req);
    if (!payload) {
      return res.status(401).json({ error: 'Authentication required. Please sign in.' });
    }
    if (allowedRoles.length > 0 && !allowedRoles.includes(payload.role)) {
      return res.status(403).json({
        error: `Access denied. Required role: ${allowedRoles.join(' or ')}.`,
      });
    }
    req.auth = payload;
    next();
  };
}

module.exports = {
  COOKIE_NAME,
  signToken,
  setAuthCookie,
  clearAuthCookie,
  optionalAuth,
  requireAuth,
};
