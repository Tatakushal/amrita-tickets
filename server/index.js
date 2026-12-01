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

async function startServer() {
  await db.initDatabase();
  await seedIfEmpty();

  const app = express();
  app.set('trust proxy', 1); // Required for HTTPS reverse proxies (Render, Railway, Koyeb)
  const server = http.createServer(app);
  const io = new Server(server, {
    cors: { origin: true, credentials: true },
  });

  app.set('io', io);

  // Security & middleware (CSP disabled for external CDN html5-qrcode & inline theme vars)
  app.use(helmet({ contentSecurityPolicy: false, crossOriginEmbedderPolicy: false }));
  app.use(cors({ origin: true, credentials: true }));
  app.use(cookieParser());
  app.use(express.json({ limit: '2mb' }));
  app.use(express.urlencoded({ extended: true }));

  // Static assets & uploaded hall images / event banners
  app.use('/uploads', express.static(UPLOAD_ROOT));
  app.use(express.static(path.resolve(process.cwd(), 'public')));

  // API Routes
  app.use('/api/public', publicRoutes);
  app.use('/api/auth', authRoutes);
  app.use('/api/student', studentRoutes);
  app.use('/api/club', clubRoutes);
  app.use('/api/scanner', scannerRoutes);
  app.use('/api/council', councilRoutes);
  app.use('/api/admin', adminRoutes);

  // Health check for Render / Railway / Fly.io
  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, status: 'running', timestamp: new Date().toISOString() });
  });

  // Socket.IO rooms for real-time student seat reveal & live club dashboards
  io.on('connection', (socket) => {
    socket.on('join:ticket', (qrToken) => {
      if (qrToken) socket.join(`ticket:${String(qrToken).trim()}`);
    });
    socket.on('join:event', (eventId) => {
      if (eventId) socket.join(`event:${Number(eventId)}`);
    });
  });

  // Global error handler
  app.use((err, _req, res, _next) => {
    console.error('[Server Error]', err);
    res.status(err.statusCode || 500).json({ error: err.message || 'Internal server error' });
  });

  server.listen(config.port, () => {
    console.log(`\n=============================================================`);
    console.log(`  Amrita Vishwa Vidyapeetham Ticketing Platform`);
    console.log(`  Running at: http://localhost:${config.port}`);
    console.log(`  Student Portal : http://localhost:${config.port}/`);
    console.log(`  Club Portal    : http://localhost:${config.port}/club.html`);
    console.log(`  Door Scanner   : http://localhost:${config.port}/scanner.html`);
    console.log(`  Super Admin    : http://localhost:${config.port}/admin.html`);
    console.log(`=============================================================\n`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
