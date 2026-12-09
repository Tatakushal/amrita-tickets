/**
 * Production Security Middleware (Zero-dependency, serverless-safe)
 *  - Sliding-window IP rate limiters (Auth brute-force, Public booking/lookup, General API)
 *  - Cross-Origin Request Forgery (CSRF) Origin/Referer validation on mutating API calls
 *  - Strict CSV Formula Injection sanitizer
 *  - Strong password validator
 */

function getClientIp(req) {
  const xff = req.headers['x-forwarded-for'];
  if (typeof xff === 'string' && xff.trim()) {
    return xff.split(',')[0].trim();
  }
  return req.ip || req.socket?.remoteAddress || 'unknown';
}

/**
 * Creates a memory-bounded sliding-window rate limiter middleware.
 */
function createRateLimiter({ windowMs, max, message, keyPrefix = 'rl' }) {
  const hits = new Map();
  let lastSweep = Date.now();

  function sweep(now) {
    if (now - lastSweep < windowMs) return;
    lastSweep = now;
    for (const [key, entry] of hits.entries()) {
      if (now - entry.start >= windowMs) hits.delete(key);
    }
  }

  return function rateLimitMiddleware(req, res, next) {
    // Allow internal automated tests to bypass only when explicitly running local verification
    if (process.env.DISABLE_RATE_LIMIT === 'true') return next();

    const now = Date.now();
    sweep(now);

    const key = `${keyPrefix}:${getClientIp(req)}`;
    let entry = hits.get(key);
    if (!entry || now - entry.start >= windowMs) {
      entry = { count: 0, start: now };
      hits.set(key, entry);
    }

    entry.count += 1;
    const remaining = Math.max(0, max - entry.count);
    const resetSec = Math.ceil((entry.start + windowMs - now) / 1000);

    res.setHeader('X-RateLimit-Limit', String(max));
    res.setHeader('X-RateLimit-Remaining', String(remaining));
    res.setHeader('X-RateLimit-Reset', String(Math.max(1, resetSec)));

    if (entry.count > max) {
      res.setHeader('Retry-After', String(Math.max(1, resetSec)));
      return res.status(429).json({
        error: message || 'Too many requests. Please wait a moment and try again.',
      });
    }

    // Cap map size to prevent memory exhaustion under spoofed-IP floods
    if (hits.size > 10000) {
      const oldestKey = hits.keys().next().value;
      if (oldestKey) hits.delete(oldestKey);
    }

    next();
  };
}

/**
 * Auth brute-force limiter: max 15 login/register attempts per IP per 15 minutes.
 */
const authRateLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 15,
  keyPrefix: 'auth',
  message: 'Too many sign-in attempts from this network. Please wait 15 minutes and try again.',
});

/**
 * Booking & public lookup limiter: max 2500 requests per IP per 5 minutes.
 * Sized for shared college campus Wi-Fi (NAT) where 700–1000+ students register simultaneously.
 */
const publicActionLimiter = createRateLimiter({
  windowMs: 5 * 60 * 1000,
  max: 2500,
  keyPrefix: 'pub',
  message: 'Too many booking or lookup requests from this network. Please wait a moment and try again.',
});

/**
 * General API limiter: max 6000 requests per IP per minute.
 * Sized for simultaneous campus-wide traffic (700–1000+ students + Super Admin + clubs + council + door scanners on shared Wi-Fi).
 */
const generalApiLimiter = createRateLimiter({
  windowMs: 60 * 1000,
  max: 6000,
  keyPrefix: 'api',
  message: 'Network rate limit exceeded. Please wait a moment and retry.',
});

/**
 * Builds the list of trusted browser origins for CORS & CSRF protection.
 */
function isAllowedOrigin(origin, reqHost = '') {
  if (!origin) return true; // Same-origin navigations or server-to-server requests without Origin
  try {
    const u = new URL(origin);
    if (reqHost && u.host.toLowerCase() === reqHost.toLowerCase()) return true;
    if (u.hostname === 'localhost' || u.hostname === '127.0.0.1') return true;
    if (process.env.APP_URL) {
      const appU = new URL(process.env.APP_URL);
      if (u.host.toLowerCase() === appU.host.toLowerCase()) return true;
    }
    if (process.env.VERCEL_URL && u.host.toLowerCase() === process.env.VERCEL_URL.toLowerCase()) {
      return true;
    }
    if (process.env.RAILWAY_PUBLIC_DOMAIN && u.host.toLowerCase() === process.env.RAILWAY_PUBLIC_DOMAIN.toLowerCase()) {
      return true;
    }
    if (process.env.ALLOWED_ORIGINS) {
      const extras = process.env.ALLOWED_ORIGINS.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
      if (extras.includes(origin.toLowerCase()) || extras.includes(u.host.toLowerCase())) return true;
    }
  } catch (_) {
    return false;
  }
  return false;
}

/**
 * CSRF protection for cookie-authenticated mutating API endpoints.
 * Verifies Origin/Referer matches the server host or trusted origins.
 */
function csrfOriginGuard(req, res, next) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  const origin = req.headers.origin;
  const referer = req.headers.referer;
  const host = req.headers.host || '';

  if (origin && !isAllowedOrigin(origin, host)) {
    return res.status(403).json({ error: 'Blocked cross-origin request (CSRF protection).' });
  }
  if (!origin && referer) {
    try {
      const refOrigin = new URL(referer).origin;
      if (!isAllowedOrigin(refOrigin, host)) {
        return res.status(403).json({ error: 'Blocked cross-origin referer (CSRF protection).' });
      }
    } catch (_) {
      return res.status(403).json({ error: 'Invalid request referer.' });
    }
  }
  next();
}

/**
 * Neutralizes CSV/Excel formula injection (=, +, -, @, tab, CR) and quotes safely.
 */
function safeCsvCell(val) {
  let str = String(val ?? '');
  if (/^[=+\-@\t\r]/.test(str)) {
    str = `'${str}`;
  }
  return /[",\n\r]/.test(str) ? `"${str.replace(/"/g, '""')}"` : str;
}

/**
 * Validates strong password policy for production admin/staff accounts.
 */
function validateStrongPassword(password) {
  const s = String(password || '');
  if (s.length < 8) return 'Password must be at least 8 characters long.';
  if (!/[A-Z]/.test(s)) return 'Password must include at least one uppercase letter.';
  if (!/[a-z]/.test(s)) return 'Password must include at least one lowercase letter.';
  if (!/[0-9]/.test(s)) return 'Password must include at least one number.';
  return null;
}

/**
 * Sanitizes user-supplied URLs to block javascript:, data:, CSS breakout, and XSS payloads.
 * Strictly allows only relative /uploads/ paths or valid http(s):// URLs without quotes/parens.
 */
function sanitizeSafeUrl(raw) {
  const s = String(raw || '').trim();
  if (!s) return '';
  if (/^\/uploads\/[A-Za-z0-9._-]+$/.test(s)) return s;
  try {
    const u = new URL(s);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return '';
    const href = u.href;
    if (/['"()<>\\\s]/.test(href)) return '';
    return href;
  } catch (_) {
    return '';
  }
}

/**
 * Normalizes a student roll number (removes all whitespace, uppercases).
 */
function normalizeRollNumber(raw) {
  return String(raw || '').replace(/\s+/g, '').trim().toUpperCase();
}

/**
 * Canonical alphanumeric-only key for strict duplicate roll number detection
 * (prevents bypasses using dots vs hyphens vs spaces, e.g. AV.SC.U4CSE22001 vs AV-SC-U4CSE22001).
 */
function canonicalRollKey(raw) {
  return normalizeRollNumber(raw).replace(/[^A-Z0-9]/g, '');
}

/**
 * Global form/API input sanitizer middleware.
 * Recursively strips null bytes (\0) and unsafe ASCII control characters from req.body and req.query
 * while preserving newlines/tabs for descriptions and CSV imports.
 */
function cleanValue(val, depth = 0) {
  if (depth > 8) return val;
  if (typeof val === 'string') {
    // Strip NUL and C0 control chars except \t (0x09), \n (0x0A), \r (0x0D)
    return val.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '');
  }
  if (Array.isArray(val)) {
    return val.map((item) => cleanValue(item, depth + 1));
  }
  if (val && typeof val === 'object') {
    for (const key of Object.keys(val)) {
      // Block prototype pollution keys
      if (key === '__proto__' || key === 'constructor' || key === 'prototype') {
        delete val[key];
        continue;
      }
      val[key] = cleanValue(val[key], depth + 1);
    }
  }
  return val;
}

function sanitizeInputs(req, _res, next) {
  if (req.body && typeof req.body === 'object') cleanValue(req.body);
  if (req.query && typeof req.query === 'object') cleanValue(req.query);
  next();
}

module.exports = {
  authRateLimiter,
  publicActionLimiter,
  generalApiLimiter,
  isAllowedOrigin,
  csrfOriginGuard,
  safeCsvCell,
  validateStrongPassword,
  sanitizeSafeUrl,
  normalizeRollNumber,
  canonicalRollKey,
  sanitizeInputs,
};
