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

const publicRoutes = require('./routes/public');
const authRoutes = require('./routes/auth');
const studentRoutes = require('./routes/student');
const clubRoutes = require('./routes/club');
const scannerRoutes = require('./routes/scanner');
const councilRoutes = require('./routes/council');
const adminRoutes = require('./routes/admin');

let appPromise = null;

async function createApp() {
  if (appPromise) return appPromise;
  appPromise = (async () => {
    await db.initDatabase();
    await seedIfEmpty();
    await db.flushToBlob();

    const app = express();
    app.set('trust proxy', 1); // Required for HTTPS reverse proxies (Render, Railway, Vercel)

    app.use(helmet({ contentSecurityPolicy: false, crossOriginEmbedderPolicy: false }));
    app.use(cors({ origin: true, credentials: true }));
    app.use(cookieParser());
    app.use(express.json({ limit: '2mb' }));
    app.use(express.urlencoded({ extended: true }));

    // Prevent browser/CDN caching on all API endpoints so live updates always reflect immediately
    app.use('/api', (_req, res, next) => {
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
      res.setHeader('Pragma', 'no-cache');
      res.setHeader('Expires', '0');
      next();
    });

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

    app.use('/uploads', express.static(UPLOAD_ROOT));
    app.use(express.static(path.resolve(process.cwd(), 'public')));

    app.use('/api/public', publicRoutes);
    app.use('/api/auth', authRoutes);
    app.use('/api/student', studentRoutes);
    app.use('/api/club', clubRoutes);
    app.use('/api/scanner', scannerRoutes);
    app.use('/api/council', councilRoutes);
    app.use('/api/admin', adminRoutes);

    app.get('/api/health', (_req, res) => {
      res.json({ ok: true, status: 'running', timestamp: new Date().toISOString() });
    });

    app.use((err, _req, res, _next) => {
      console.error('[Server Error]', err);
      res.status(err.statusCode || 500).json({ error: err.message || 'Internal server error' });
    });

    return app;
  })();
  return appPromise;
}

async function startServer() {
  const app = await createApp();
  const server = http.createServer(app);
  const io = new Server(server, {
    cors: { origin: true, credentials: true },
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
