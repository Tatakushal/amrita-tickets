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
      // Google App Passwords are often pasted with spaces (e.g. "abcd efgh ijkl mnop")
      const cleanPass = /gmail\.com$/i.test(config.smtp.host)
        ? String(config.smtp.pass).replace(/\s+/g, '')
        : config.smtp.pass;
      return nodemailer.createTransport({
        host: config.smtp.host,
        port: config.smtp.port,
        secure: config.smtp.secure,
        pool: true,
        maxConnections: 3,
        maxMessages: 100,
        rateDelta: 1000,
        rateLimit: 3,
        connectionTimeout: 10000,
        greetingTimeout: 10000,
        auth: {
          user: config.smtp.user,
          pass: cleanPass,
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

function parseFromAddress(rawFrom) {
  const s = String(rawFrom || config.smtp.from || '').trim();
  const match = s.match(/^(.*?)<([^>]+)>$/);
  if (match) {
    return {
      name: match[1].replace(/^["']|["']$/g, '').trim() || 'Amrita Events',
      email: match[2].trim(),
    };
  }
  return {
    name: 'Amrita Events',
    email: s.includes('@') ? s : config.smtp.user || 'noreply@amrita-events.local',
  };
}

/**
 * Unified email delivery helper:
 *  1) Brevo HTTPS API (BREVO_API_KEY) — port 443, works on ALL Railway plans including Trial (300 free/day)
 *  2) Resend HTTPS API (RESEND_API_KEY) — port 443, works on ALL Railway plans (100 free/day)
 *  3) Nodemailer pooled SMTP (SMTP_HOST + SMTP_USER + SMTP_PASS)
 *  4) Ethereal dev inbox fallback
 */
async function deliverEmail({ to, subject, html, attachments = [] }) {
  const brevoKey = String(process.env.BREVO_API_KEY || '').trim();
  const resendKey = String(process.env.RESEND_API_KEY || '').trim();
  const fromObj = parseFromAddress(process.env.EMAIL_FROM || config.smtp.from);

  // 1) Brevo Transactional Email HTTPS API (port 443 — never blocked on Railway Trial)
  if (brevoKey) {
    let finalHtml = html;
    const brevoAttachments = [];
    for (const att of attachments) {
      if (att.content && att.filename) {
        const b64 = Buffer.isBuffer(att.content) ? att.content.toString('base64') : String(att.content);
        if (att.cid) {
          finalHtml = finalHtml.replace(`cid:${att.cid}`, `data:image/png;base64,${b64}`);
        }
        brevoAttachments.push({ name: att.filename, content: b64 });
      }
    }
    const payload = {
      sender: fromObj,
      to: [{ email: to }],
      subject,
      htmlContent: finalHtml,
    };
    if (brevoAttachments.length) payload.attachment = brevoAttachments;

    const res = await fetch('https://api.brevo.com/v3/smtp/email', {
      method: 'POST',
      headers: {
        'api-key': brevoKey,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify(payload),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(`Brevo API error (${res.status}): ${data.message || JSON.stringify(data)}`);
    }
    return { ok: true, provider: 'brevo', messageId: data.messageId || null, previewUrl: null };
  }

  // 2) Resend HTTPS API (port 443 — never blocked on Railway Trial)
  if (resendKey) {
    let finalHtml = html;
    const resendAttachments = [];
    for (const att of attachments) {
      if (att.content && att.filename) {
        const b64 = Buffer.isBuffer(att.content) ? att.content.toString('base64') : String(att.content);
        if (att.cid) {
          finalHtml = finalHtml.replace(`cid:${att.cid}`, `data:image/png;base64,${b64}`);
        }
        resendAttachments.push({ filename: att.filename, content: b64 });
      }
    }
    const payload = {
      from: `${fromObj.name} <${fromObj.email}>`,
      to: [to],
      subject,
      html: finalHtml,
    };
    if (resendAttachments.length) payload.attachments = resendAttachments;

    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${resendKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(`Resend API error (${res.status}): ${data.message || JSON.stringify(data)}`);
    }
    return { ok: true, provider: 'resend', messageId: data.id || null, previewUrl: null };
  }

  // 3) Nodemailer SMTP / Ethereal fallback
  const transporter = await getTransporter();
  const info = await transporter.sendMail({
    from: config.smtp.from,
    to,
    subject,
    html,
    attachments,
  });
  const previewUrl = nodemailer.getTestMessageUrl(info) || null;
  return { ok: true, provider: config.smtp.host ? 'smtp' : 'ethereal', messageId: info.messageId || null, previewUrl };
}

/**
 * Sends booking confirmation email with embedded QR code (no seat assigned yet in default mode).
 */
async function sendBookingConfirmationEmail({ student, event, venue, ticket }) {
  try {
    const settings = db.getSettings();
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

    const baseUrl = String(config.appUrl || '').replace(/\/+$/, '');
    const useHttpsQrUrl = /^https:\/\//i.test(baseUrl);
    const qrImgSrc = useHttpsQrUrl
      ? `${baseUrl}/api/public/qr/${encodeURIComponent(ticket.qr_token)}.png`
      : 'cid:ticket-qr-code';

    const qrSectionHtml = `
      <div style="text-align:center;background:#ffffff;border-radius:12px;padding:18px;margin-bottom:16px;">
        <img src="${qrImgSrc}" alt="Ticket QR Code" width="210" height="210" style="display:block;margin:0 auto;border:0;" />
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

    const res = await deliverEmail({
      to: student.email,
      subject: `[Ticket Confirmed] ${event.title} – ${settings.college_short_name}`,
      html,
      attachments: [
        {
          filename: 'ticket-qr.png',
          content: qrBuffer,
          contentType: 'image/png',
          cid: 'ticket-qr-code',
        },
      ],
    });

    if (res.previewUrl) {
      console.log(`[Email] Booking confirmation preview for ${student.email}: ${res.previewUrl}`);
    }
    return { ok: true, previewUrl: res.previewUrl };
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

    const res = await deliverEmail({
      to: student.email,
      subject: `[Seat ${seat.label}] Checked In – ${event.title}`,
      html,
    });

    if (res.previewUrl) {
      console.log(`[Email] Seat assigned preview for ${student.email}: ${res.previewUrl}`);
    }
    return { ok: true, previewUrl: res.previewUrl };
  } catch (err) {
    console.error('[Email] Failed to send seat email:', err.message);
    return { ok: false, error: err.message };
  }
}

/**
 * Sends a notification email to a student when Grace Marks are awarded.
 */
async function sendGraceMarksEmail({ to, studentName, rollNumber, semesterLabel, marks, reason, awardedBy }) {
  if (!to) return { ok: false, skipped: true };
  try {
    const settings = db.getSettings();
    const collegeName = settings.college_name || 'Amrita Vishwa Vidyapeetham (Amaravati)';
    const html = `
      <div style="font-family:system-ui,-apple-system,sans-serif;max-width:560px;margin:0 auto;padding:24px;border:1px solid #e6e1dc;border-radius:12px;">
        <div style="font-size:12px;text-transform:uppercase;letter-spacing:0.08em;color:#7c1d3d;font-weight:700;">${collegeName} · Student Affairs</div>
        <h2 style="margin:8px 0 12px;color:#1f1b1c;">Grace Marks Awarded (+${marks})</h2>
        <p style="margin:0 0 10px;">Dear <strong>${studentName}</strong> (${rollNumber}),</p>
        <p style="margin:0 0 12px;">You have been awarded <strong>+${marks} grace marks</strong> for <strong>${semesterLabel}</strong>.</p>
        <div style="background:#f7f6f4;border-left:4px solid #7c1d3d;padding:12px 14px;border-radius:6px;margin-bottom:14px;">
          <div><strong>Reason:</strong> ${reason}</div>
          <div style="margin-top:4px;font-size:13px;color:#555;"><strong>Awarded by:</strong> ${awardedBy}</div>
        </div>
        <p style="font-size:12px;color:#6f6669;margin:0;">You can also view all your grace marks updates anytime on the Campus Hub using your roll number.</p>
      </div>`;
    const res = await deliverEmail({
      to,
      subject: `[Grace Marks +${marks}] ${semesterLabel} – ${collegeName}`,
      html,
    });
    if (res.previewUrl) console.log(`[Email] Grace marks preview for ${to}: ${res.previewUrl}`);
    return { ok: true, previewUrl: res.previewUrl };
  } catch (err) {
    console.error('[Email] Failed to send grace marks email:', err.message);
    return { ok: false, error: err.message };
  }
}

/**
 * Sends a 6-digit password reset code to Super Admin, Club, Club Member, or Student Council.
 */
async function sendPasswordResetEmail({ to, name, code }) {
  if (!to) return { ok: false, skipped: true };
  try {
    const settings = db.getSettings();
    const collegeName = settings.college_name || 'Amrita Vishwa Vidyapeetham (Amaravati)';
    const html = `
      <div style="font-family:system-ui,-apple-system,sans-serif;max-width:520px;margin:0 auto;padding:24px;border:1px solid #e6dfd4;border-radius:12px;">
        <div style="font-size:12px;text-transform:uppercase;letter-spacing:0.08em;color:#a9264b;font-weight:700;">${collegeName} · Account Security</div>
        <h2 style="margin:8px 0 12px;color:#1f1b1a;">Password Reset Code</h2>
        <p style="margin:0 0 12px;">Hello <strong>${name || 'User'}</strong>,</p>
        <p style="margin:0 0 14px;">Use this 6-digit verification code to reset your password. It expires in <strong>15 minutes</strong>:</p>
        <div style="background:#faf5ec;border:2px solid #a9264b;border-radius:10px;padding:16px;text-align:center;font-size:28px;font-weight:800;letter-spacing:8px;color:#1f1b1a;margin-bottom:14px;">
          ${code}
        </div>
        <p style="font-size:12px;color:#665f58;margin:0;">If you did not request a password reset, you can safely ignore this email.</p>
      </div>`;
    const res = await deliverEmail({
      to,
      subject: `[Password Reset Code] ${collegeName}`,
      html,
    });
    if (res.previewUrl) console.log(`[Email] Password reset preview for ${to}: ${res.previewUrl}`);
    return { ok: true, previewUrl: res.previewUrl };
  } catch (err) {
    console.error('[Email] Failed to send password reset email:', err.message);
    return { ok: false, error: err.message };
  }
}

/**
 * Sends an email notification to a club when their event is approved or rejected.
 */
async function sendEventDecisionEmail({ to, clubName, eventTitle, eventDate, decision, reviewer, note }) {
  if (!to) return { ok: false, skipped: true };
  try {
    const settings = db.getSettings();
    const collegeName = settings.college_name || 'Amrita Vishwa Vidyapeetham (Amaravati)';
    const isApproved = decision === 'approved';
    const accent = isApproved ? '#1f7a5c' : '#b91c1c';
    const heading = isApproved ? `Event Approved: ${eventTitle}` : `Event Not Approved: ${eventTitle}`;
    const html = `
      <div style="font-family:system-ui,-apple-system,sans-serif;max-width:560px;margin:0 auto;padding:24px;border:1px solid #e6dfd4;border-radius:12px;">
        <div style="font-size:12px;text-transform:uppercase;letter-spacing:0.08em;color:${accent};font-weight:700;">${collegeName} · Event Review Update</div>
        <h2 style="margin:8px 0 12px;color:#1f1b1a;">${heading}</h2>
        <p style="margin:0 0 10px;">Hello <strong>${clubName || 'Club Organizer'}</strong>,</p>
        <p style="margin:0 0 12px;">Your event <strong>${eventTitle}</strong> (${eventDate}) has been <strong>${isApproved ? 'approved and published live' : 'rejected'}</strong> by ${reviewer}.</p>
        ${note ? `<div style="background:#faf5ec;border-left:4px solid ${accent};padding:12px 14px;border-radius:6px;margin-bottom:12px;"><strong>${isApproved ? 'Note' : 'Reason'}:</strong> ${note}</div>` : ''}
        <p style="font-size:12px;color:#665f58;margin:0;">Open your Club Portal to view details and notifications.</p>
      </div>`;
    const res = await deliverEmail({
      to,
      subject: `[${isApproved ? 'Approved' : 'Not Approved'}] ${eventTitle} – ${collegeName}`,
      html,
    });
    if (res.previewUrl) console.log(`[Email] Event decision preview for ${to}: ${res.previewUrl}`);
    return { ok: true, previewUrl: res.previewUrl };
  } catch (err) {
    console.error('[Email] Failed to send event decision email:', err.message);
    return { ok: false, error: err.message };
  }
}

async function sendTestEmail(to) {
  const hasBrevo = Boolean(String(process.env.BREVO_API_KEY || '').trim());
  const hasResend = Boolean(String(process.env.RESEND_API_KEY || '').trim());
  const hasSmtp = Boolean(config.smtp.host && config.smtp.user && config.smtp.pass);
  if (!hasBrevo && !hasResend && !hasSmtp) {
    return {
      ok: false,
      configured: false,
      error: 'No email provider configured (set BREVO_API_KEY, RESEND_API_KEY, or SMTP_* in Railway Variables).',
    };
  }
  try {
    const settings = db.getSettings();
    const collegeName = settings.college_name || 'Amrita Vishwa Vidyapeetham';
    const via = hasBrevo ? 'Brevo HTTPS API' : hasResend ? 'Resend HTTPS API' : `${config.smtp.host}:${config.smtp.port}`;
    const res = await deliverEmail({
      to,
      subject: `[Test Email] ${collegeName} Ticketing Platform`,
      html: `<div style="font-family:system-ui,sans-serif;padding:20px;">
        <h2 style="color:#a4123f;margin-top:0;">Email Delivery is Working!</h2>
        <p>Your <strong>${collegeName}</strong> portal successfully sent this test email via <code>${via}</code>.</p>
        <p style="font-size:12px;color:#666;">Students will automatically receive booking confirmations with their embedded QR ticket pass.</p>
      </div>`,
    });
    return { ok: true, configured: true, provider: res.provider, messageId: res.messageId };
  } catch (err) {
    console.error('[Email] Test email failed:', err.message);
    return { ok: false, configured: true, error: err.message };
  }
}

/**
 * Notifies each Faculty / Class Advisor when a campus club registers listing them as advisor.
 */
async function sendClubAdvisorRegistrationEmail({
  to,
  advisorName,
  advisorDesignation,
  clubName,
  clubCategory,
  clubEmail,
  presidentName,
  presidentRoll,
  presidentEmail,
  presidentPhone,
}) {
  if (!to || !String(to).includes('@')) return { ok: false, skipped: true };
  try {
    const settings = db.getSettings();
    const collegeName = settings.college_name || 'Amrita Vishwa Vidyapeetham (Amaravati)';
    const html = `
      <div style="font-family:system-ui,-apple-system,sans-serif;max-width:560px;margin:0 auto;padding:24px;border:1px solid #e6dfd4;border-radius:12px;">
        <div style="font-size:12px;text-transform:uppercase;letter-spacing:0.08em;color:#a9264b;font-weight:700;">${collegeName} · Club Registration Alert</div>
        <h2 style="margin:8px 0 12px;color:#1f1b1a;">New Club Registered: ${clubName}</h2>
        <p style="margin:0 0 12px;">Dear <strong>${advisorName || 'Faculty Advisor'}</strong>,</p>
        <p style="margin:0 0 14px;">A new campus club has registered on the <strong>${collegeName}</strong> Events Portal with you listed as <strong>${advisorDesignation || 'Faculty Advisor'}</strong>.</p>
        <div style="background:#faf5ec;border-left:4px solid #a9264b;padding:12px 14px;border-radius:6px;margin-bottom:14px;font-size:14px;line-height:1.6;">
          <div><strong>Club Name:</strong> ${clubName} (${clubCategory})</div>
          <div><strong>Official Club Email:</strong> ${clubEmail}</div>
          <div><strong>Club President:</strong> ${presidentName}${presidentRoll ? ` (${presidentRoll})` : ''}</div>
          ${presidentEmail || presidentPhone ? `<div><strong>President Contact:</strong> ${[presidentEmail, presidentPhone].filter(Boolean).join(' · ')}</div>` : ''}
          <div><strong>Status:</strong> Pending Super Admin Approval</div>
        </div>
        <p style="font-size:12px;color:#665f58;margin:0;">If you did not authorize this club registration, please inform the Student Affairs / Super Admin office immediately.</p>
      </div>`;
    const res = await deliverEmail({
      to,
      subject: `[Club Registration] ${clubName} listed you as ${advisorDesignation || 'Advisor'} – ${collegeName}`,
      html,
    });
    if (res.previewUrl) console.log(`[Email] Club advisor alert preview for ${to}: ${res.previewUrl}`);
    return { ok: true, previewUrl: res.previewUrl };
  } catch (err) {
    console.error('[Email] Failed to send club advisor registration email:', err.message);
    return { ok: false, error: err.message };
  }
}

module.exports = {
  sendBookingConfirmationEmail,
  sendSeatAssignedEmail,
  sendGraceMarksEmail,
  sendPasswordResetEmail,
  sendEventDecisionEmail,
  sendClubAdvisorRegistrationEmail,
  sendTestEmail,
};
