# Amrita Vishwa Vidyapeetham — Campus Ticketing Platform

A lightweight, BookMyShow-inspired, multi-event and multi-venue ticketing platform built for **Amrita Vishwa Vidyapeetham** with three role-based portals (**Student**, **Club + Event Door Scanner**, and **Super Admin**).

---

## 1. Key Features & Assumptions

- **Three Role-Based Portals:**
  - **Student Portal (`/`)**: Discover upcoming campus events with filters (search, category, club, venue, date), instant fast-flow booking (individual or group when enabled), greyed-out seat preview map, real-time Socket.IO seat reveal upon check-in, email QR pass, and self-cancellation before check-in.
  - **Club Portal (`/club.html`)**: Register/sign in, create events with server-side venue double-booking protection, live color-coded seat grid dashboard with per-seat attendee details, re-check window toggle, CSV attendee export, and dedicated **event-scoped door scanner accounts** per event.
  - **Door Scanner (`/scanner.html`)**: Mobile-first camera QR scanner (`html5-qrcode`) + manual token fallback, clear audio/visual feedback (`VALID`, `RE-CHECK VERIFIED`, `ALREADY SCANNED`, `INVALID`), and live occupancy counters.
  - **Super Admin Portal (`/admin.html`)**: Manage reusable venues (with hall layout image upload and interactive **Seat Zone Painter** for Male/Female/VIP/General/Disabled seats), approve clubs, moderate events & override seating/group-booking policies, view campus-wide analytics, and live-edit branding & roll-number/email validation rules.

- **Stated Defaults & Assumptions:**
  - Default venue grid: `10 rows × 12 seats` (`A1`–`J12`, 120 capacity).
  - New club registrations default to `approved = 0` (`pending`). Once approved by Super Admin, clubs can publish events directly (`can_publish_directly = 1`).
  - One active ticket per student per event is strictly enforced at both application and SQLite unique-index levels (`event_id + roll_number` and `event_id + email`), while allowing re-booking if a student cancels.
  - Events default to **Free** (`is_paid = 0`, `ticket_price = 0`), with schema & UI ready for future paid events.
  - Roll number regex (`^[A-Za-z0-9._-]{4,30}$`) and allowed email domain (blank by default) are configurable live in **Super Admin → Branding & Rules** so you can plug in Amrita's exact pattern (e.g., `^CB\.EN\.U4[A-Z]{3}\d{5}$` and `cb.students.amrita.edu`) anytime.

---

## 2. Project Structure

```text
amrita-tickets/
├── package.json
├── .env.example
├── README.md
├── server/
│   ├── index.js                 # Express + Socket.IO entry point
│   ├── config.js                # Central config & branding defaults
│   ├── db/
│   │   ├── schema.sql           # Complete SQL schema (SQLite, PG-portable)
│   │   ├── database.js          # sql.js (zero-native-build SQLite) wrapper + atomic persistence
│   │   └── seed.js              # Amrita Vishwa Vidyapeetham sample venues, clubs, events & scanners
│   ├── middleware/
│   │   ├── auth.js              # JWT auth (httpOnly cookies + Bearer fallback) & role guards
│   │   └── upload.js            # Multer image uploads for hall layouts & event banners
│   ├── services/
│   │   ├── seatAllocator.js     # Transaction-safe seat allocation (next-avail, gender-split, group, designated)
│   │   ├── emailService.js      # Nodemailer + dark HTML email templates (Booking QR & Seat Assigned)
│   │   └── qrService.js         # Cryptographic QR token & PNG/DataURL generator
│   └── routes/
│       ├── public.js            # Event discovery, filters, venue maps, live ticket data
│       ├── auth.js              # Login/logout for super_admin, club, scanner + club signup
│       ├── student.js           # Fast booking (single/group), ticket lookup, self-cancel
│       ├── club.js              # Owned events CRUD, live dashboard, event scanners, CSV export
│       ├── scanner.js           # QR scan check-in, re-check mode, event-scoped validation
│       └── admin.js             # Venues + seat zones, club approvals, moderation, settings, analytics
├── public/
│   ├── index.html               # Student Portal
│   ├── event.html               # Event Detail & Fast Booking
│   ├── ticket.html              # Live Student Ticket & Real-Time Seat Map
│   ├── club.html                # Club Organizer Portal
│   ├── scanner.html             # Mobile-First Door QR Scanner
│   ├── admin.html               # Super Admin Console
│   ├── css/styles.css           # Configurable dark theme & seat grid styles
│   └── js/                      # Modular client scripts (api, seatMap, student, event, ticket, club, scanner, admin)
└── uploads/                     # Uploaded hall background images & event banners
```

---

## 3. Quick Start (Local Setup)

### Prerequisites
- **Node.js 18+** (LTS recommended: https://nodejs.org) — uses pure-JS `sql.js` and `bcryptjs`, so **no C++ build tools or Python are required on Windows**.

### Run Locally
```bash
cd amrita-tickets
cp .env.example .env      # On Windows PowerShell: copy .env.example .env
npm install
npm start
```

Open **http://localhost:3000** in your browser. On first boot, the database initializes and seeds automatically!

### Seeded Demo Credentials
| Role | Portal URL | Login / Email | Password |
|---|---|---|---|
| **Super Admin** | `/admin.html` | `admin@amrita.edu` | `Admin@123` |
| **Approved Clubs** | `/club.html` | `acm@amrita.edu` / `cultural@amrita.edu` / `anokha@amrita.edu` | `Club@123` |
| **Pending Club** | `/club.html` | `robotics@amrita.edu` | `Club@123` |
| **Event Door Scanner** | `/scanner.html` | `scan_ai_summit` (or `scan_swara`, `scan_anokha`, `scan_workshop`) | `Scan@123` |

---

## 4. Backend API Reference (Grouped by Role)

### Public
- `GET /api/public/config` — College branding, theme colors, categories, validation hints.
- `GET /api/public/filters` — Approved clubs, venues, and categories for discovery filters.
- `GET /api/public/events` — Browse published events (`?q=&category=&club_id=&venue_id=&date=`).
- `GET /api/public/events/:id` — Event details and seat preview grid.
- `GET /api/public/tickets/:token` — Live ticket pass, QR DataURL, and seat map.

### Authentication
- `POST /api/auth/login` — Unified login (`role`: `super_admin` | `club` | `scanner`).
- `POST /api/auth/club/register` — Register a new campus club (starts as `pending`).
- `GET /api/auth/me` — Current authenticated user session.
- `POST /api/auth/logout` — Clear auth cookie.

### Student (Fast Flow)
- `POST /api/student/book` — Book individual or group ticket(s); validates roll/email, duplicates, and capacity; emails QR pass.
- `GET /api/student/tickets?query=` — Look up tickets by roll number or email.
- `POST /api/student/tickets/:token/cancel` — Cancel a booked ticket before check-in, freeing capacity.

### Club Portal (Club Auth Required, Ownership Enforced)
- `GET /api/club/profile` — Authenticated club profile & approval status.
- `GET /api/club/venues` — Available venue templates.
- `GET /api/club/events` — List events owned by this club.
- `POST /api/club/events` — Create event (multipart banner upload, server-side venue overlap check, clones venue seats).
- `PATCH /api/club/events/:id` — Update event, toggle `recheck_mode`, `allow_group_booking`, or `seating_policy`.
- `GET /api/club/events/:id/dashboard` — Live KPIs, color-coded seat grid with attendee details, and ticket list.
- `GET|POST /api/club/events/:id/scanners` & `DELETE /api/club/events/:id/scanners/:scannerId` — Manage event-scoped volunteer scanner accounts.
- `GET /api/club/events/:id/export.csv` — Download CSV of attendees, seat labels, check-in times, and re-check counts.

### Door Scanner (`scanner`, `club`, or `super_admin`)
- `GET /api/scanner/context?event_id=` — Event metadata, live check-in counts, re-check banner, recent scans.
- `POST /api/scanner/scan` — Validate QR, atomically allocate next-available seat (respecting gender-split & group affinity), emit Socket.IO live update, email seat number, or log re-check verification.
- `POST /api/scanner/recheck-toggle` — Toggle re-check window mode.

### Super Admin (`super_admin` Only)
- `GET /api/admin/analytics` — Campus-wide metrics & event utilization.
- `GET|POST /api/admin/venues` & `PATCH /api/admin/venues/:id` — Create/edit reusable venues with hall image upload.
- `GET|PATCH /api/admin/venues/:id/seats` — Paint seat zones (`male`, `female`, `vip`, `general`, `disabled`) or apply one-click gender-split presets.
- `GET /api/admin/clubs` & `PATCH /api/admin/clubs/:id` — Approve/revoke clubs & direct-publish permission.
- `GET /api/admin/events` & `PATCH /api/admin/events/:id` — Moderate any event & override group booking / seating policy.
- `GET|PUT /api/admin/settings` — Live-update college name, logo, colors, roll number regex, and email domain.

---

## 5. Free Deployment Notes

1. **Free Hosting (Render.com / Railway / Koyeb):**
   - Connect your GitHub repo as a **Node Web Service**.
   - Build command: `npm install`
   - Start command: `npm start`
   - Set environment variables from `.env.example` (especially a strong `JWT_SECRET`, `NODE_ENV=production`, and `APP_URL=https://your-app.onrender.com`).
   - Attach a small persistent disk (or switch to free **Neon / Supabase PostgreSQL** when scaling beyond a single instance).
2. **HTTPS is Mandatory for Camera QR Scanning:**
   - Mobile browsers block `getUserMedia` camera access on plain `http://` (except `localhost`). Hosting on Render/Railway/Cloudflare Tunnel automatically provides free HTTPS so `html5-qrcode` works on any volunteer's phone camera.
3. **Free Email Setup (Nodemailer):**
   - **Local Dev:** Leave `SMTP_HOST` empty — the server automatically creates a free **Ethereal** preview inbox and returns clickable preview URLs right in the UI & terminal.
   - **Production (Free):** Use **Brevo** (free 300 emails/day via SMTP `smtp-relay.brevo.com:587`) or a **Gmail App Password** (`smtp.gmail.com:587`) in `.env`.

---

## 6. Phased Campus Rollout Roadmap

- **Phase 1 — Single-Event Pilot (Ready Today):**
  - Deploy with one hall (e.g., Amriteshwari Hall) and one club event.
  - Plug in Amrita's exact roll number regex & email domain in **Super Admin → Branding & Rules**.
  - Test end-to-end with 2 volunteer phones logged into `/scanner.html`.
- **Phase 2 — Multi-Club & Multi-Venue Expansion (Config Only, Zero Rewrites):**
  - Super Admin adds all campus halls + uploads hall floor-plan images and configures gender-split/VIP zones.
  - Campus clubs self-register via `/club.html`; Super Admin approves them with one click.
  - Server-side overlap checks prevent double-booking any auditorium across clubs.
- **Phase 3 — Scale & Paid Fests (Anokha / Gokulashtami):**
  - Migrate SQLite (`schema.sql`) to managed PostgreSQL (Supabase/Neon).
  - Connect Razorpay/Cashfree webhook to the existing `is_paid`, `ticket_price`, and `payment_status` columns.
  - Add college Google/Microsoft SSO if desired.
