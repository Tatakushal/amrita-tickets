const nodemailer = require('nodemailer');
const config = require('../config');
const db = require('../db/database');
const { generateQrBuffer } = require('./qrService');

let transporterPromise = null;

/**
 * Lazily creates a Nodemailer transporter.
 * - If SMTP_HOST is configured in .env (e.g., Gmail App Password or Brevo free tier), uses it.
 * - Otherwise creates a free Ethereal test account automatically and logs preview URLs.
 */
async function getTransporter() {
  if (transporterPromise) return transporterPromise;

  transporterPromise = (async () => {
    if (config.smtp.host && config.smtp.user && config.smtp.pass) {
      return nodemailer.createTransport({
        host: config.smtp.host,
        port: config.smtp.port,
        secure: config.smtp.secure,
        auth: {
          user: config.smtp.user,
          pass: config.smtp.pass,
        },
      });
    }

    // Free zero-config dev preview via Ethereal
    try {
      const testAccount = await nodemailer.createTestAccount();
      console.log(`[Email] Using Ethereal test inbox: ${testAccount.user}`);
      return nodemailer.createTransport({
        host: 'smtp.ethereal.email',
        port: 587,
        secure: false,
        auth: {
          user: testAccount.user,
          pass: testAccount.pass,
        },
      });
    } catch (err) {
      // Offline fallback: JSON transport logs emails to console without failing bookings
      console.warn('[Email] Ethereal unavailable (offline). Logging emails to console.');
      return nodemailer.createTransport({ jsonTransport: true });
    }
  })();

  return transporterPromise;
}

/**
 * Reusable dark-themed HTML email wrapper matching the college portal branding.
 */
function buildEmailHtml({
  collegeName,
  primaryColor,
  badgeText,
  heading,
  studentName,
  rollNumber,
  eventTitle,
  venueName,
  venueLocation,
  eventDate,
  timeSlot,
  seatHighlightHtml = '',
  qrSectionHtml = '',
  ticketUrl,
  footerNote,
}) {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${heading}</title>
</head>
<body style="margin:0;padding:0;background-color:#0b0f19;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#f3f4f6;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color:#0b0f19;padding:28px 14px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:560px;background-color:#111827;border:1px solid #1f2937;border-radius:16px;overflow:hidden;">
          <!-- Header -->
          <tr>
            <td style="background:linear-gradient(135deg, ${primaryColor}, #7c3aed);padding:24px 28px;text-align:left;">
              <div style="font-size:11px;letter-spacing:1.5px;text-transform:uppercase;color:#fde68a;font-weight:700;">${collegeName}</div>
              <div style="margin-top:6px;font-size:22px;font-weight:800;color:#ffffff;">${heading}</div>
              <span style="display:inline-block;margin-top:10px;padding:4px 10px;background:rgba(0,0,0,0.3);border-radius:999px;font-size:12px;color:#ffffff;font-weight:600;">${badgeText}</span>
            </td>
          </tr>

          <!-- Body -->
          <tr>
            <td style="padding:24px 28px;">
              <p style="margin:0 0 16px;font-size:15px;color:#d1d5db;">
                Hi <strong style="color:#ffffff;">${studentName}</strong> (${rollNumber}),
              </p>

              ${seatHighlightHtml}

              <!-- Event Card -->
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#1f2937;border-radius:12px;padding:16px;margin-bottom:20px;">
                <tr>
                  <td style="padding:6px 0;font-size:18px;font-weight:700;color:#ffffff;">${eventTitle}</td>
                </tr>
                <tr>
                  <td style="padding:4px 0;font-size:13px;color:#9ca3af;">
                    <strong style="color:#e5e7eb;">Venue:</strong> ${venueName}${venueLocation ? ` (${venueLocation})` : ''}
                  </td>
                </tr>
                <tr>
                  <td style="padding:4px 0;font-size:13px;color:#9ca3af;">
                    <strong style="color:#e5e7eb;">Date &amp; Time:</strong> ${eventDate} &bull; ${timeSlot}
                  </td>
                </tr>
              </table>

              ${qrSectionHtml}

              <div style="text-align:center;margin:22px 0 8px;">
                <a href="${ticketUrl}" style="display:inline-block;background-color:${primaryColor};color:#ffffff;text-decoration:none;font-weight:700;font-size:14px;padding:12px 24px;border-radius:10px;">
                  Open Live Ticket &amp; Seat Map
                </a>
              </div>
              <p style="margin:16px 0 0;font-size:12px;color:#9ca3af;text-align:center;line-height:1.5;">
                ${footerNote}
              </p>
            </td>
          </tr>

          <!-- Footer -->
          <tr>
            <td style="background:#0f172a;padding:14px 28px;border-top:1px solid #1f2937;text-align:center;font-size:11px;color:#6b7280;">
              ${collegeName} &bull; Campus Ticketing Platform
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
}

/**
 * Sends booking confirmation email with embedded QR code (no seat assigned yet in default mode).
 */
async function sendBookingConfirmationEmail({ student, event, venue, ticket }) {
  try {
    const settings = db.getSettings();
    const transporter = await getTransporter();
    const qrBuffer = await generateQrBuffer(ticket.qr_token);
    const ticketUrl = `${config.appUrl}/ticket.html?token=${encodeURIComponent(ticket.qr_token)}`;

    const seatHighlightHtml = ticket.seat_label
      ? `<div style="background:#064e3b;border:1px solid #10b981;border-radius:12px;padding:16px;text-align:center;margin-bottom:20px;">
           <div style="font-size:12px;text-transform:uppercase;letter-spacing:1px;color:#a7f3d0;">Pre-Assigned Seat</div>
           <div style="font-size:28px;font-weight:800;color:#ffffff;margin-top:4px;">${ticket.seat_label}</div>
         </div>`
      : `<div style="background:#1e293b;border:1px dashed #475569;border-radius:12px;padding:14px;text-align:center;margin-bottom:20px;">
           <div style="font-size:13px;color:#cbd5e1;">Your seat will be automatically assigned when your QR code is scanned at the venue door.</div>
         </div>`;

    const qrSectionHtml = `
      <div style="text-align:center;background:#ffffff;border-radius:12px;padding:18px;margin-bottom:16px;">
        <img src="cid:ticket-qr-code" alt="Ticket QR Code" width="200" height="200" style="display:block;margin:0 auto;" />
        <div style="margin-top:10px;font-family:monospace;font-size:12px;color:#111827;font-weight:700;">${ticket.qr_token}</div>
      </div>`;

    const html = buildEmailHtml({
      collegeName: settings.college_name,
      primaryColor: settings.theme_primary,
      badgeText: 'BOOKING CONFIRMED',
      heading: 'Your Event Pass is Ready',
      studentName: student.name,
      rollNumber: student.roll_number,
      eventTitle: event.title,
      venueName: venue.name,
      venueLocation: venue.location,
      eventDate: event.event_date,
      timeSlot: `${event.start_time} – ${event.end_time}`,
      seatHighlightHtml,
      qrSectionHtml,
      ticketUrl,
      footerNote:
        'Present this QR code at the venue entrance. Keep your live ticket page open to see your seat appear in real time upon check-in.',
    });

    const info = await transporter.sendMail({
      from: config.smtp.from,
      to: student.email,
      subject: `[Ticket Confirmed] ${event.title} – ${settings.college_short_name}`,
      html,
      attachments: [
        {
          filename: 'ticket-qr.png',
          content: qrBuffer,
          cid: 'ticket-qr-code',
        },
      ],
    });

    const previewUrl = nodemailer.getTestMessageUrl(info);
    if (previewUrl) {
      console.log(`[Email] Booking confirmation preview for ${student.email}: ${previewUrl}`);
    }
    return { ok: true, previewUrl: previewUrl || null };
  } catch (err) {
    console.error('[Email] Failed to send booking email:', err.message);
    return { ok: false, error: err.message };
  }
}

/**
 * Sends seat assignment email right after QR check-in at the venue.
 */
async function sendSeatAssignedEmail({ student, event, venue, ticket, seat }) {
  try {
    const settings = db.getSettings();
    const transporter = await getTransporter();
    const ticketUrl = `${config.appUrl}/ticket.html?token=${encodeURIComponent(ticket.qr_token)}`;

    const seatHighlightHtml = `
      <div style="background:linear-gradient(135deg,#065f46,#047857);border:1px solid #34d399;border-radius:14px;padding:20px;text-align:center;margin-bottom:20px;">
        <div style="font-size:12px;text-transform:uppercase;letter-spacing:1.5px;color:#a7f3d0;font-weight:700;">Checked In &bull; Your Assigned Seat</div>
        <div style="font-size:36px;font-weight:900;color:#ffffff;margin:6px 0;">Row ${seat.row_label}, Seat ${seat.seat_number}</div>
        <div style="font-size:14px;color:#d1fae5;font-weight:600;">Seat Code: ${seat.label}${seat.zone && seat.zone !== 'general' ? ` &bull; ${seat.zone.toUpperCase()} Zone` : ''}</div>
      </div>`;

    const html = buildEmailHtml({
      collegeName: settings.college_name,
      primaryColor: settings.theme_primary,
      badgeText: 'CHECKED IN',
      heading: `Your Seat: Row ${seat.row_label}, Seat ${seat.seat_number}`,
      studentName: student.name,
      rollNumber: student.roll_number,
      eventTitle: event.title,
      venueName: venue.name,
      venueLocation: venue.location,
      eventDate: event.event_date,
      timeSlot: `${event.start_time} – ${event.end_time}`,
      seatHighlightHtml,
      qrSectionHtml: '',
      ticketUrl,
      footerNote:
        'Please proceed to your assigned seat. Keep your ticket handy in case a post-break re-check window is enabled.',
    });

    const info = await transporter.sendMail({
      from: config.smtp.from,
      to: student.email,
      subject: `[Seat ${seat.label}] Checked In – ${event.title}`,
      html,
    });

    const previewUrl = nodemailer.getTestMessageUrl(info);
    if (previewUrl) {
      console.log(`[Email] Seat assigned preview for ${student.email}: ${previewUrl}`);
    }
    return { ok: true, previewUrl: previewUrl || null };
  } catch (err) {
    console.error('[Email] Failed to send seat email:', err.message);
    return { ok: false, error: err.message };
  }
}

module.exports = {
  sendBookingConfirmationEmail,
  sendSeatAssignedEmail,
};
