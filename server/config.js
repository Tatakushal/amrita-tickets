require('dotenv').config();
const path = require('path');
const crypto = require('crypto');

/**
 * Central platform configuration with sensible defaults.
 * Branding and validation rules can also be overridden live from the
 * Super Admin Portal (stored in the `platform_settings` table).
 */
const isVercel = Boolean(process.env.VERCEL);
const isProduction = process.env.NODE_ENV === 'production' || isVercel;

function resolveJwtSecret() {
  if (process.env.JWT_SECRET && process.env.JWT_SECRET.length >= 24) {
    return process.env.JWT_SECRET;
  }
  if (isProduction) {
    // Derive a deterministic strong secret from private deployment credentials if JWT_SECRET wasn't explicitly set
    const seed = process.env.BLOB_READ_WRITE_TOKEN || process.env.VERCEL_PROJECT_ID || process.env.ADMIN_PASSWORD || '';
    if (seed) {
      console.warn('[SECURITY] JWT_SECRET env var not set; using derived production secret. Set JWT_SECRET in your deployment env vars.');
      return crypto.createHash('sha256').update(`amrita-tickets-jwt:${seed}`).digest('hex');
    }
    console.warn('[SECURITY] JWT_SECRET not set in production! Generating ephemeral random secret (sessions will reset on restart).');
    return crypto.randomBytes(32).toString('hex');
  }
  return 'dev-amrita-tickets-secret-change-in-prod';
}

const config = {
  port: parseInt(process.env.PORT || '3000', 10),
  nodeEnv: process.env.NODE_ENV || 'development',
  isProduction,
  appUrl: process.env.APP_URL || (process.env.VERCEL_URL ? `https://${process.env.VERCEL_URL}` : 'http://localhost:3000'),
  gaMeasurementId: String(process.env.GA_MEASUREMENT_ID || '').trim(),
  jwtSecret: resolveJwtSecret(),
  dbPath: isVercel
    ? '/tmp/amrita_tickets.sqlite'
    : path.resolve(process.cwd(), process.env.DB_PATH || './data/amrita_tickets.sqlite'),

  defaults: {
    college_name: process.env.COLLEGE_NAME || 'Amrita Vishwa Vidyapeetham',
    college_short_name: process.env.COLLEGE_SHORT_NAME || 'Amrita Events',
    college_logo_url: process.env.COLLEGE_LOGO_URL || '',
    theme_primary: process.env.THEME_PRIMARY || '#a4123f',
    theme_accent: process.env.THEME_ACCENT || '#d98a18',
    theme_bg: process.env.THEME_BG || '#faf7f2',
    roll_number_regex: process.env.ROLL_NUMBER_REGEX || '^[A-Za-z0-9._-]{4,30}$',
    allowed_email_domain: process.env.ALLOWED_EMAIL_DOMAIN || 'av.students.amrita.edu',
    default_venue_rows: 10,
    default_seats_per_row: 12,
    allow_group_booking_default: 'false',
    max_group_size_default: '4',
    default_seating_policy: 'mixed', // mixed | gender_split_lr | venue_zones
    require_event_approval: 'true',  // Events queue as 'pending' for Student Council Head approval
    campus_opening_year: '2022',     // Amrita Amaravati opening year
    grace_marks_sem_cap: '10',       // Max total grace marks per student per semester (editable by Super Admin)
  },

  categories: ['Tech', 'Cultural', 'Workshop', 'Seminar', 'Sports', 'Fest', 'Celebration'],

  smtp: {
    host: process.env.SMTP_HOST || '',
    port: parseInt(process.env.SMTP_PORT || '587', 10),
    secure: process.env.SMTP_SECURE === 'true',
    user: process.env.SMTP_USER || '',
    pass: process.env.SMTP_PASS || '',
    from: process.env.EMAIL_FROM || 'Amrita Events <noreply@amrita-events.local>',
  },

  initialAdmin: {
    email: process.env.ADMIN_EMAIL || 'admin@amrita.edu',
    password: process.env.ADMIN_PASSWORD || 'Admin@123',
  },
};

module.exports = config;
