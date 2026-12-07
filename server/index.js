const path = require('path');
const http = require('http');
const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const cookieParser = require('cookie-parser');
const { Server } = require('socket.io');

const config = require('./config');
const db = require('./db/database');
const { seedIfEmpty } = require('./db/seed');
const { UPLOAD_ROOT } = require('./middleware/upload');
const {
  authRateLimiter,
  publicActionLimiter,
  generalApiLimiter,
  isAllowedOrigin,
  csrfOriginGuard,
  sanitizeInputs,
} = require('./middleware/security');

const publicRoutes = require('./routes/public');
const authRoutes = require('./routes/auth');
const studentRoutes = require('./routes/student');
const clubRoutes = require('./routes/club');
const scannerRoutes = require('./routes/scanner');
const councilRoutes = require('./routes/council');
const adminRoutes = require('./routes/admin');
const affairsRoutes = require('./routes/affairs');

let appPromise = null;

async function createApp() {
  if (appPromise) return appPromise;
  appPromise = (async () => {
    await db.initDatabase();
    await seedIfEmpty();
    await db.flushToBlob();

    const app = express();
    app.disable('x-powered-by');
    app.set('trust proxy', 1); // Required for HTTPS reverse proxies (Render, Railway, Vercel)

    // Enforce HTTP -> HTTPS redirect in production (behind Railway/proxy)
    app.use((req, res, next) => {
      if (config.isProduction) {
        const proto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
        const host = String(req.headers.host || '').toLowerCase();
        if (proto === 'http' && host && !host.startsWith('localhost') && !host.startsWith('127.0.0.1')) {
          return res.redirect(301, `https://${req.headers.host}${req.originalUrl}`);
        }
      }
      next();
    });

    app.use(
      helmet({
        crossOriginEmbedderPolicy: false,
        referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
        hsts: config.isProduction
          ? { maxAge: 31536000, includeSubDomains: true, preload: true }
          : false,
        contentSecurityPolicy: {
          directives: {
            defaultSrc: ["'self'"],
            scriptSrc: ["'self'", "'unsafe-inline'", 'https://unpkg.com', 'https://www.googletagmanager.com', 'https://www.google-analytics.com'],
            styleSrc: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
            fontSrc: ["'self'", 'https://fonts.gstatic.com', 'data:'],
            imgSrc: ["'self'", 'data:', 'blob:', 'https:'],
            connectSrc: ["'self'", 'ws:', 'wss:', 'https://www.google-analytics.com', 'https://region1.google-analytics.com', 'https://www.googletagmanager.com'],
            frameAncestors: ["'self'"],
            objectSrc: ["'none'"],
            baseUri: ["'self'"],
            formAction: ["'self'"],
            ...(config.isProduction ? { upgradeInsecureRequests: [] } : {}),
          },
        },
      })
    );

    // Restrict browser hardware APIs (camera allowed only on same-origin for Door QR Scanner)
    app.use((_req, res, next) => {
      res.setHeader('Permissions-Policy', 'camera=(self), microphone=(), geolocation=()');
      next();
    });

    app.use(
      cors({
        origin: (origin, cb) => {
          if (isAllowedOrigin(origin)) return cb(null, true);
          const err = new Error('Origin not allowed by CORS policy');
          err.statusCode = 403;
          return cb(err);
        },
        credentials: true,
      })
    );

    app.use(cookieParser());
    app.use(express.json({ limit: '2mb' }));
    app.use(express.urlencoded({ extended: true, limit: '2mb' }));

    // API security layers: no-store cache headers, general rate limit, and CSRF origin guard
    app.use('/api', (_req, res, next) => {
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
      res.setHeader('Pragma', 'no-cache');
      res.setHeader('Expires', '0');
      next();
    });
    app.use('/api', generalApiLimiter);
    app.use('/api', sanitizeInputs);
    app.use('/api', csrfOriginGuard);
    app.use('/api/auth/login', authRateLimiter);
    app.use('/api/auth/club/register', authRateLimiter);
    app.use('/api/auth/forgot-password', authRateLimiter);
    app.use('/api/auth/reset-password', authRateLimiter);
    app.use('/api/auth/change-password', authRateLimiter);
    app.use('/api/auth/admin-hardware/request-approval', authRateLimiter);
    app.use('/api/auth/admin-hardware/verify-approval', authRateLimiter);
    app.use('/api/student/book', publicActionLimiter);
    app.use('/api/student/tickets', publicActionLimiter);
    app.use('/api/affairs/public/student-updates', publicActionLimiter);

    // On Vercel serverless, serialize API requests per container with a mutex so
    // parallel Promise.all() reads can NEVER overwrite an in-flight write before flushToBlob()!
    if (db.isBlobSyncEnabled()) {
      let apiLock = Promise.resolve();

      app.use('/api', (req, res, next) => {
        const prev = apiLock;
        let releaseLock;
        apiLock = new Promise((resolve) => {
          releaseLock = resolve;
        });

        let released = false;
        const release = () => {
          if (!released) {
            released = true;
            releaseLock();
          }
        };

        res.on('finish', release);
        res.on('close', release);

        prev
          .then(async () => {
            await db.syncFromBlob();

            const origJson = res.json.bind(res);
            const origSend = res.send.bind(res);
            let flushed = false;

            async function ensureFlushed() {
              if (!flushed && db.isDirty()) {
                flushed = true;
                await db.flushToBlob();
              }
            }

            res.json = (body) => {
              ensureFlushed()
                .then(() => origJson(body))
                .catch(() => origJson(body));
              return res;
            };

            res.send = (body) => {
              ensureFlushed()
                .then(() => origSend(body))
                .catch(() => origSend(body));
              return res;
            };

            next();
          })
          .catch((err) => {
            release();
            next(err);
          });
      });
    }

    // Sandbox uploaded files so images can never execute scripts if opened directly
    app.use('/uploads', (_req, res, next) => {
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Content-Security-Policy', 'sandbox');
      next();
    });
    app.use('/uploads', express.static(UPLOAD_ROOT, { dotfiles: 'deny', index: false }));
    // Fallback: stream persisted uploads from private Vercel Blob if not in local /tmp
    app.get('/uploads/:filename', async (req, res) => {
      if (!db.isBlobSyncEnabled()) return res.status(404).end();
      try {
        const { get: blobGet } = await import('@vercel/blob');
        const safeName = path.basename(req.params.filename);
        const result = await blobGet(`uploads/${safeName}`, { access: 'private' });
        if (!result || result.statusCode !== 200 || !result.stream) return res.status(404).end();
        res.setHeader('Content-Type', result.blob?.contentType || 'image/png');
        res.setHeader('Cache-Control', 'public, max-age=3600');
        const reader = result.stream.getReader();
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          res.write(Buffer.from(value));
        }
        res.end();
      } catch (_) {
        res.status(404).end();
      }
    });
    app.use(express.static(path.resolve(process.cwd(), 'public'), { dotfiles: 'deny' }));

    app.use('/api/public', publicRoutes);
    app.use('/api/auth', authRoutes);
    app.use('/api/student', studentRoutes);
    app.use('/api/club', clubRoutes);
    app.use('/api/scanner', scannerRoutes);
    app.use('/api/council', councilRoutes);
    app.use('/api/admin', adminRoutes);
    app.use('/api/affairs', affairsRoutes);

    app.get('/api/health', (_req, res) => {
      res.json({ ok: true, status: 'running', timestamp: new Date().toISOString() });
    });

    // Dynamic robots.txt for search engines (blocks private portals & API, points to sitemap.xml)
    app.get('/robots.txt', (req, res) => {
      const proto = String(req.headers['x-forwarded-proto'] || req.protocol || 'https').split(',')[0].trim();
      const base = config.isProduction && process.env.APP_URL
        ? process.env.APP_URL.replace(/\/+$/, '')
        : `${proto}://${req.get('host')}`;
      res.type('text/plain').send(
        [
          'User-agent: *',
          'Allow: /',
          'Allow: /campus.html',
          'Allow: /event.html',
          'Allow: /images/',
          'Disallow: /admin.html',
          'Disallow: /club.html',
          'Disallow: /council.html',
          'Disallow: /scanner.html',
          'Disallow: /affairs.html',
          'Disallow: /ticket.html',
          'Disallow: /api/',
          '',
          `Sitemap: ${base}/sitemap.xml`,
          '',
        ].join('\n')
      );
    });

    // Dynamic sitemap.xml for Google Search Console (includes static public pages + all live published events)
    app.get('/sitemap.xml', (req, res) => {
      const proto = String(req.headers['x-forwarded-proto'] || req.protocol || 'https').split(',')[0].trim();
      const base = config.isProduction && process.env.APP_URL
        ? process.env.APP_URL.replace(/\/+$/, '')
        : `${proto}://${req.get('host')}`;
      const today = new Date().toISOString().slice(0, 10);
      const publishedEvents = db.all(
        `SELECT id, updated_at, event_date FROM events WHERE status = 'published' ORDER BY event_date DESC LIMIT 500`
      );
      const urls = [
        { loc: `${base}/`, lastmod: today, changefreq: 'daily', priority: '1.0' },
        { loc: `${base}/campus.html`, lastmod: today, changefreq: 'daily', priority: '0.9' },
        { loc: `${base}/staff.html`, lastmod: today, changefreq: 'monthly', priority: '0.4' },
        ...publishedEvents.map((ev) => ({
          loc: `${base}/event.html?id=${ev.id}`,
          lastmod: String(ev.updated_at || ev.event_date || today).slice(0, 10),
          changefreq: 'daily',
          priority: '0.8',
        })),
      ];
      const xml =
        `<?xml version="1.0" encoding="UTF-8"?>\n` +
        `<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n` +
        urls
          .map(
            (u) =>
              `  <url>\n    <loc>${u.loc}</loc>\n    <lastmod>${u.lastmod}</lastmod>\n    <changefreq>${u.changefreq}</changefreq>\n    <priority>${u.priority}</priority>\n  </url>`
          )
          .join('\n') +
        `\n</urlset>\n`;
      res.setHeader('Content-Type', 'application/xml; charset=utf-8');
      res.send(xml);
    });

    // Custom 404 handler (JSON for unknown API routes, branded 404.html for unknown pages)
    app.use('/api', (_req, res) => {
      res.status(404).json({ error: 'API endpoint not found.' });
    });
    app.use((_req, res) => {
      res.status(404).sendFile(path.resolve(process.cwd(), 'public', '404.html'));
    });

    app.use((err, _req, res, _next) => {
      const status = err.statusCode || (err.message?.includes('Only safe raster images') ? 400 : 500);
      if (config.isProduction) {
        console.error('[Server Error]', status, err.message || 'Unknown error');
      } else {
        console.error('[Server Error]', err);
      }
      const safeMsg =
        status >= 500 && config.isProduction
          ? 'Internal server error. Please try again.'
          : err.message || 'Internal server error';
      res.status(status).json({ error: safeMsg });
    });

    return app;
  })();
  return appPromise;
}

async function startServer() {
  const app = await createApp();
  const server = http.createServer(app);
  const io = new Server(server, {
    cors: {
      origin: (origin, cb) => (isAllowedOrigin(origin) ? cb(null, true) : cb(new Error('Origin not allowed by CORS'))),
      credentials: true,
    },
  });

  app.set('io', io);

  io.on('connection', (socket) => {
    socket.on('join:ticket', (qrToken) => {
      if (qrToken) socket.join(`ticket:${String(qrToken).trim()}`);
    });
    socket.on('join:event', (eventId) => {
      if (eventId) socket.join(`event:${Number(eventId)}`);
    });
  });

  server.listen(config.port, () => {
    // Run daily rolling DB backup & expired-token cleanup on startup and every 24h
    db.runDailyBackupAndMaintenance();
    setInterval(() => db.runDailyBackupAndMaintenance(), 24 * 60 * 60 * 1000).unref();

    console.log(`\n=============================================================`);
    console.log(`  Amrita Vishwa Vidyapeetham Ticketing Platform`);
    console.log(`  Running at: http://localhost:${config.port}`);
    console.log(`  Student Portal : http://localhost:${config.port}/`);
    console.log(`  Staff Hub      : http://localhost:${config.port}/staff.html`);
    console.log(`=============================================================\n`);
  });
}

if (require.main === module) {
  startServer().catch((err) => {
    console.error('Failed to start server:', err);
    process.exit(1);
  });
}

module.exports = { createApp, startServer };
