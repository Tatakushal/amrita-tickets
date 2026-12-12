(() => {
  const { api, escapeHtml, showToast, loadBranding, formatDate, formatTime } = window.App;

  const params = new URLSearchParams(window.location.search);
  const token = params.get('token');

  const cardEl = document.getElementById('ticket-card');
  const mapEl = document.getElementById('ticket-seat-map');
  const mapSub = document.getElementById('map-subtitle');

  let currentTicket = null;
  let currentSeats = [];

  function renderTicket(ticket, qrDataUrl, seats) {
    currentTicket = ticket;
    currentSeats = seats;

    const isCheckedIn = ticket.status === 'checked_in';
    const isCancelled = ticket.status === 'cancelled';
    const isNoSeating = ticket.requires_seating === 0;
    const isRecheckActive = Boolean(ticket.recheck_mode);
    const lockQr = (isCheckedIn && !isRecheckActive) || isCancelled;

    let seatBanner = '';
    if (isCheckedIn && isNoSeating) {
      seatBanner = `
        <div class="seat-reveal-box" style="margin-bottom:18px;">
          <div style="font-size:0.78rem;text-transform:uppercase;letter-spacing:1.4px;color:#24664b;font-weight:700;">
            Checked In &bull; Verified Entry
          </div>
          <div class="seat-reveal-big">General Entry</div>
          <div style="font-size:0.9rem;color:#1a4d38;font-weight:600;">
            No assigned seating plan for this event — enjoy!
          </div>
        </div>
      `;
    } else if (isCheckedIn && ticket.seat_label) {
      seatBanner = `
        <div class="seat-reveal-box" style="margin-bottom:18px;">
          <div style="font-size:0.78rem;text-transform:uppercase;letter-spacing:1.4px;color:#24664b;font-weight:700;">
            Checked In &bull; Live Seat Assignment
          </div>
          <div class="seat-reveal-big">Row ${escapeHtml(ticket.seat_row || ticket.seat_label[0])}, Seat ${escapeHtml(ticket.seat_num || ticket.seat_label.slice(1))}</div>
          <div style="font-size:0.9rem;color:#1a4d38;font-weight:600;">
            Seat Code: ${escapeHtml(ticket.seat_label)}${ticket.seat_zone && ticket.seat_zone !== 'general' ? ` &bull; ${ticket.seat_zone.toUpperCase()} Zone` : ''}
          </div>
        </div>
      `;
    } else if (isCancelled) {
      seatBanner = `
        <div class="scan-result invalid" style="margin:0 0 18px;">
          <strong>Ticket Cancelled</strong><br />
          <span class="muted" style="font-size:0.85rem;">This pass is no longer valid for entry.</span>
        </div>
      `;
    } else {
      seatBanner = `
        <div style="background:var(--bg-elevated);border:1.5px dashed var(--border);border-radius:12px;padding:16px;text-align:center;margin-bottom:18px;">
          <div style="font-weight:700;color:#8c5a14;">Awaiting Check-In at Venue Door</div>
          <div class="muted" style="font-size:0.84rem;margin-top:4px;">
            ${
              isNoSeating
                ? 'Show this QR pass at the entrance to mark your attendance. No assigned seating plan for this event.'
                : 'Show this QR code to the door scanner. Your exact seat will appear here automatically in real time.'
            }
          </div>
        </div>
      `;
    }

    cardEl.innerHTML = `
      <div class="flex-between" style="margin-bottom:12px;">
        <span class="pill pill-primary">${escapeHtml(ticket.event_category)}</span>
        <span class="pill ${isCheckedIn ? 'pill-success' : isCancelled ? 'pill-danger' : 'pill-warning'}">
          ${escapeHtml(ticket.status.replace('_', ' '))}
        </span>
      </div>

      <h2 style="margin:0 0 6px;">${escapeHtml(ticket.event_title)}</h2>
      <div class="muted" style="font-size:0.88rem;margin-bottom:16px;">
        ${escapeHtml(ticket.club_name)}<br />
        📅 ${escapeHtml(formatDate(ticket.event_date))} &bull; ${escapeHtml(formatTime(ticket.start_time))}–${escapeHtml(formatTime(ticket.end_time))}<br />
        📍 ${escapeHtml(ticket.venue_name)} (${escapeHtml(ticket.venue_location)})
      </div>

      ${seatBanner}

      <div style="background:#fff;border-radius:14px;padding:18px;text-align:center;margin-bottom:16px;position:relative;overflow:hidden;border:1.5px solid var(--border);">
        <div style="position:relative;display:inline-block;max-width:100%;">
          <img src="${qrDataUrl}" alt="Ticket QR Code" style="width:220px;max-width:100%;height:auto;display:block;margin:0 auto;${lockQr ? 'filter:blur(9px) grayscale(1);opacity:0.25;pointer-events:none;user-select:none;' : ''}" />
          ${
            lockQr
              ? `<div style="position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;pointer-events:none;">
                   <div style="padding:8px 18px;border:3.5px solid ${isCancelled ? '#b91c1c' : '#15803d'};border-radius:10px;background:rgba(255,255,255,0.96);color:${isCancelled ? '#b91c1c' : '#15803d'};font-size:1.35rem;font-weight:900;letter-spacing:0.12em;transform:rotate(-10deg);box-shadow:0 4px 14px rgba(0,0,0,0.12);">
                     ${isCancelled ? '&#10005; CANCELLED' : '&#10003; SCANNED'}
                   </div>
                   <div style="margin-top:12px;font-size:0.78rem;font-weight:700;color:${isCancelled ? '#991b1b' : '#166534'};background:rgba(255,255,255,0.92);padding:3px 10px;border-radius:999px;">
                     ${isCancelled ? 'Ticket Cancelled — Unscannable' : 'Checked In — QR Locked & Unscannable'}
                   </div>
                 </div>`
              : isCheckedIn && isRecheckActive
              ? `<div style="margin-top:8px;"><span class="pill pill-info">Re-Check Window Active — Ready to Re-Scan</span></div>`
              : ''
          }
        </div>
        <div style="margin-top:10px;font-family:monospace;font-size:0.82rem;color:#0f172a;font-weight:800;word-break:break-all;${lockQr ? 'opacity:0.45;text-decoration:line-through;' : ''}">
          ${escapeHtml(ticket.qr_token)}
        </div>
      </div>

      <div style="background:var(--bg-elevated);border-radius:12px;padding:14px;font-size:0.86rem;margin-bottom:16px;">
        <div><strong>Attendee:</strong> ${escapeHtml(ticket.student_name)}</div>
        <div><strong>Roll Number:</strong> ${escapeHtml(ticket.roll_number)} &bull; <strong>Domain:</strong> ${escapeHtml(ticket.department || '-')} &bull; <strong>Section:</strong> ${escapeHtml(ticket.section || '-')} &bull; <strong>Year:</strong> ${escapeHtml(ticket.year || '-')}</div>
        <div><strong>Email:</strong> ${escapeHtml(ticket.email)}</div>
        ${ticket.group_code ? `<div><strong>Group Code:</strong> <span class="pill pill-info">${escapeHtml(ticket.group_code)}</span></div>` : ''}
      </div>

      ${
        !isCheckedIn && !isCancelled
          ? `<button id="btn-cancel-ticket" class="btn btn-danger" style="width:100%;">Cancel Ticket</button>`
          : ''
      }
    `;

    const cancelBtn = document.getElementById('btn-cancel-ticket');
    if (cancelBtn) {
      cancelBtn.addEventListener('click', async () => {
        if (!confirm('Cancel this ticket? Your spot will be released for other students.')) return;
        try {
          await api(`/api/student/tickets/${encodeURIComponent(token)}/cancel`, { method: 'POST' });
          showToast('Ticket cancelled.', 'success');
          await loadTicket();
        } catch (err) {
          showToast(err.message, 'error');
        }
      });
    }

    const mapCard = mapEl?.closest('.card');
    if (isNoSeating) {
      if (mapCard) mapCard.classList.add('hidden');
      return;
    }
    if (mapCard) mapCard.classList.remove('hidden');

    mapSub.textContent = isCheckedIn
      ? `Your assigned seat (${ticket.seat_label}) is highlighted below.`
      : 'Seats remain greyed out until your QR code is scanned at the door.';

    window.SeatMap.render(mapEl, {
      seats,
      seatsPerRow: ticket.venue_seats_per_row,
      layoutImage: ticket.venue_layout_image,
      previewGreyed: !isCheckedIn,
      highlightSeatLabel: isCheckedIn ? ticket.seat_label : null,
      showZones: ticket.seating_policy !== 'mixed',
    });
  }

  async function loadTicket() {
    if (!token) {
      cardEl.innerHTML = '<h3>Missing ticket token</h3><a href="/" class="btn btn-primary">Back to Events</a>';
      return;
    }
    try {
      const { ticket, qrDataUrl, seats } = await api(`/api/public/tickets/${encodeURIComponent(token)}`);
      renderTicket(ticket, qrDataUrl, seats);
    } catch (err) {
      cardEl.innerHTML = `<h3>${escapeHtml(err.message)}</h3><a href="/" class="btn btn-primary">Back to Events</a>`;
    }
  }

  function connectLiveUpdates() {
    if (!token) return;

    // 1. Socket.IO instant push
    if (typeof window.io === 'function') {
      const socket = window.io();
      socket.on('connect', () => {
        socket.emit('join:ticket', token);
      });
      socket.on('ticket:seat_assigned', async (payload) => {
        showToast(`Seat Assigned: Row ${payload.seat_row}, Seat ${payload.seat_num} (${payload.seat_label})!`, 'success');
        await loadTicket();
      });
    }

    // 2. Lightweight polling fallback every 6 seconds while awaiting check-in
    setInterval(async () => {
      if (currentTicket && currentTicket.status === 'booked') {
        await loadTicket();
      }
    }, 6000);
  }

  (async () => {
    await loadBranding();
    await loadTicket();
    connectLiveUpdates();
  })();
})();
