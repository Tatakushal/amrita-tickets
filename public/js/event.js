(() => {
  const { api, escapeHtml, showToast, loadBranding, formatDate, formatTime, policyLabel } = window.App;

  const params = new URLSearchParams(window.location.search);
  const eventId = Number(params.get('id'));
  let currentEvent = null;
  let currentSeats = [];
  let selectedSeatId = null;
  let memberCount = 0;

  const heroEl = document.getElementById('event-hero');
  const descEl = document.getElementById('event-description');
  const capPill = document.getElementById('venue-cap-pill');
  const pricePill = document.getElementById('booking-price-pill');
  const attendeesContainer = document.getElementById('attendees-container');
  const groupControls = document.getElementById('group-controls');
  const btnAddMember = document.getElementById('btn-add-member');
  const bookingForm = document.getElementById('booking-form');
  const bookingSuccess = document.getElementById('booking-success');

  function addAttendeeFields(isFirst = false) {
    if (currentEvent && memberCount >= (currentEvent.allow_group_booking ? currentEvent.max_group_size : 1)) {
      showToast(`Maximum ${currentEvent.max_group_size} students per group booking.`, 'error');
      return;
    }
    memberCount += 1;
    const idx = memberCount;

    const card = document.createElement('div');
    card.className = 'attendee-block';
    card.style.cssText = 'padding:14px;border:1px solid var(--border);border-radius:12px;margin-bottom:12px;background:var(--bg-elevated);';
    card.innerHTML = `
      <div class="flex-between" style="margin-bottom:10px;">
        <strong style="font-size:0.9rem;">Student ${idx}</strong>
        ${!isFirst ? `<button type="button" class="btn btn-danger btn-sm btn-remove-member">Remove</button>` : ''}
      </div>
      <div class="form-row">
        <div class="form-group">
          <label>Full Name *</label>
          <input name="name" required placeholder="e.g. Aarav Nair" />
        </div>
        <div class="form-group">
          <label>Roll Number *</label>
          <input name="roll_number" required placeholder="e.g. AV.SC.U4CSE22001" />
        </div>
      </div>
      <div class="form-row">
        <div class="form-group">
          <label>College Email * (<code>@av.students.amrita.edu</code>)</label>
          <input name="email" type="email" required placeholder="av.sc.u4cse24001@av.students.amrita.edu" pattern="^[A-Za-z0-9._%+-]+@av\.students\.amrita\.edu$" title="Use your official Amrita college student email ending with @av.students.amrita.edu" />
        </div>
        <div class="form-group">
          <label>Phone *</label>
          <input name="phone" type="tel" required placeholder="10-digit mobile" />
        </div>
      </div>
      <div class="form-row">
        <div class="form-group">
          <label>Domain / Branch *</label>
          <select name="department" required>
            <option value="CSE">CSE</option>
            <option value="CCE">CCE</option>
            <option value="AIE">AIE (AI &amp; Engineering)</option>
            <option value="AID">AID (AI &amp; Data Science)</option>
            <option value="ECE">ECE</option>
            <option value="QC">QC</option>
            <option value="BBA/MBA">BBA / MBA</option>
          </select>
        </div>
        <div class="form-group">
          <label>Section *</label>
          <select name="section" required>
            <option value="A">Section A</option>
            <option value="B">Section B</option>
            <option value="C">Section C</option>
            <option value="D">Section D</option>
            <option value="E">Section E</option>
            <option value="F">Section F</option>
          </select>
        </div>
      </div>
      <div class="form-row">
        <div class="form-group">
          <label>Year</label>
          <select name="year">
            ${(() => {
              const allYears = [
                { v: '1st Year', l: '1st Year' },
                { v: '2nd Year', l: '2nd Year' },
                { v: '3rd Year', l: '3rd Year' },
                { v: '4th Year', l: '4th Year' },
                { v: 'PG', l: 'PG / M.Tech' },
              ];
              const allowed = String(currentEvent?.allowed_years || '')
                .split(',')
                .map((y) => y.trim())
                .filter(Boolean);
              const opts = allowed.length ? allYears.filter((o) => allowed.includes(o.v)) : allYears;
              return opts.map((o) => `<option value="${o.v}">${o.l}</option>`).join('');
            })()}
          </select>
        </div>
        <div class="form-group">
          <label>Gender (for seating)</label>
          <select name="gender">
            <option value="M">Male</option>
            <option value="F">Female</option>
            <option value="Other">Other</option>
          </select>
        </div>
      </div>
    `;

    const rmBtn = card.querySelector('.btn-remove-member');
    if (rmBtn) {
      rmBtn.addEventListener('click', () => {
        card.remove();
        memberCount -= 1;
      });
    }
    attendeesContainer.appendChild(card);
  }

  function renderMap() {
    const isDesignated = currentEvent.allocation_mode === 'designated';
    window.SeatMap.render(seatContainer, {
      seats: currentSeats,
      seatsPerRow: currentEvent.venue_seats_per_row,
      layoutImage: currentEvent.venue_layout_image,
      previewGreyed: !isDesignated,
      selectedSeatId,
      showZones: currentEvent.seating_policy !== 'mixed',
      onSeatClick: isDesignated
        ? (seat) => {
            if (seat.status !== 'available') {
              showToast(`Seat ${seat.label} is not available.`, 'error');
              return;
            }
            selectedSeatId = seat.id;
            showToast(`Selected seat ${seat.label}`, 'success');
            renderMap();
          }
        : null,
    });
  }

  async function loadEvent() {
    if (!eventId) {
      heroEl.innerHTML = '<h2>Missing event ID</h2><a href="/" class="btn btn-primary">Back to Events</a>';
      return;
    }

    try {
      const data = await api(`/api/public/events/${eventId}`);
      currentEvent = data.event;
      currentSeats = data.seats;
      if (currentEvent?.title) {
        document.title = `${currentEvent.title} — Amrita Events`;
      }

      const isOpenEntry = currentEvent.requires_qr === 0;
      const isNoSeating = currentEvent.requires_seating === 0;
      const isUnlimited = Boolean(currentEvent.unlimited_capacity);
      const yearsList = String(currentEvent.allowed_years || '')
        .split(',')
        .map((y) => y.trim())
        .filter(Boolean);
      const remaining = Math.max(0, currentEvent.capacity - currentEvent.booked_count);
      const soldOut = !isOpenEntry && !isUnlimited && (remaining === 0 || currentEvent.status !== 'published');

      if (currentEvent.banner && (/^\/uploads\/[A-Za-z0-9._-]+$/.test(currentEvent.banner) || /^https?:\/\/[^'"()<>\\\s]+$/.test(currentEvent.banner))) {
        heroEl.style.backgroundImage = `linear-gradient(to right, rgba(11,15,25,0.92), rgba(11,15,25,0.68)), url('${encodeURI(currentEvent.banner)}')`;
        heroEl.style.backgroundSize = 'cover';
        heroEl.style.backgroundPosition = 'center';
      }

      heroEl.classList.toggle('is-compulsory', Boolean(currentEvent.is_compulsory));
      heroEl.innerHTML = `
        ${currentEvent.is_compulsory ? `<span class="compulsory-corner-tag" title="Compulsory for ${escapeHtml(currentEvent.compulsory_for || 'All Students')}">Compulsory &middot; ${escapeHtml(currentEvent.compulsory_for || 'All Students')}</span>` : ''}
        <div class="flex-gap" style="margin-bottom:10px;">
          <span class="pill pill-primary">${escapeHtml(currentEvent.category)}</span>
          <span class="pill pill-muted">${escapeHtml(currentEvent.club_name)}</span>
          ${currentEvent.is_compulsory ? `<span class="pill pill-danger">Compulsory: ${escapeHtml(currentEvent.compulsory_for || 'All Students')}</span>` : ''}
          ${yearsList.length ? `<span class="pill pill-info">Eligible: ${escapeHtml(yearsList.join(', '))}</span>` : ''}
          <span class="pill ${soldOut ? 'pill-danger' : 'pill-success'}">${isOpenEntry ? 'Open Entry • No QR Pass Needed' : isUnlimited ? 'Unlimited Passes (No Student Limit)' : soldOut ? 'Closed / Sold Out' : `${remaining} ${isNoSeating ? 'passes' : 'seats'} remaining`}</span>
        </div>
        <h1>${escapeHtml(currentEvent.title)}</h1>
        <p style="margin-top:8px;">
          📅 <strong>${escapeHtml(formatDate(currentEvent.event_date))}</strong> &bull; ${escapeHtml(formatTime(currentEvent.start_time))} – ${escapeHtml(formatTime(currentEvent.end_time))}<br />
          📍 <strong>${escapeHtml(currentEvent.venue_name)}</strong> (${escapeHtml(currentEvent.venue_location)})<br />
          ${
            isOpenEntry
              ? '🎟️ <strong>Open Campus Walk-In</strong> &bull; No QR ticket or prior seat booking required'
              : isNoSeating
              ? '🎟️ <strong>QR Pass Entry</strong> &bull; General Entry / Open Ground (No Seating Plan)'
              : `💺 ${escapeHtml(policyLabel(currentEvent.seating_policy))} &bull; Mode: <strong>${currentEvent.allocation_mode === 'designated' ? 'Designated Seat' : 'Next-Available at Check-In'}</strong>`
          }
          ${yearsList.length ? `<br />🎓 <strong>Restricted to:</strong> ${escapeHtml(yearsList.join(', '))}` : ''}
          ${currentEvent.is_compulsory ? `<br />⚠️ <strong>Mandatory Attendance:</strong> Compulsory for ${escapeHtml(currentEvent.compulsory_for || 'All Students')}` : ''}
        </p>
      `;

      descEl.textContent = currentEvent.description || 'No description provided.';
      if (capPill) {
        capPill.textContent = isOpenEntry
          ? 'Open Entry • No QR'
          : isUnlimited
          ? `${currentEvent.booked_count} Registered • Unlimited`
          : `${currentEvent.booked_count} / ${currentEvent.capacity} Booked`;
      }
      pricePill.textContent = isOpenEntry ? 'OPEN ENTRY' : currentEvent.is_paid ? `₹${currentEvent.ticket_price}` : 'FREE';

      if (isOpenEntry) {
        const panel = document.getElementById('booking-panel');
        if (panel) {
          panel.innerHTML = `
            <div class="flex-between" style="margin-bottom:12px;">
              <h3 style="margin:0;">Open Campus Entry</h3>
              <span class="pill pill-success">No QR Needed</span>
            </div>
            <div class="seat-reveal-box" style="text-align:left;margin-bottom:14px;">
              <div style="font-size:0.78rem;text-transform:uppercase;color:#24664b;font-weight:700;">Walk-In Event</div>
              <h3 style="margin:6px 0 8px;color:#1a4d38;">No QR ticket booking is required!</h3>
              <p style="margin:0;font-size:0.88rem;color:var(--text);">
                Simply arrive at <strong>${escapeHtml(currentEvent.venue_name)}</strong> (${escapeHtml(currentEvent.venue_location)}) on
                <strong>${escapeHtml(formatDate(currentEvent.event_date))}</strong> between <strong>${escapeHtml(formatTime(currentEvent.start_time))} – ${escapeHtml(formatTime(currentEvent.end_time))}</strong>.
              </p>
            </div>
            <p class="muted" style="font-size:0.84rem;margin:0 0 14px;">
              Check the event description on the left for any reporting instructions, audition/interview guidelines, or items to bring.
            </p>
            <div class="flex-gap">
              <a href="/" class="btn btn-secondary btn-sm">&larr; Back to All Events</a>
              <a href="/campus.html" class="btn btn-primary btn-sm">View on Academic Calendar</a>
            </div>
          `;
        }
        return;
      }

      if (currentEvent.allow_group_booking && currentEvent.max_group_size > 1) {
        groupControls.classList.remove('hidden');
      }

      if (soldOut) {
        document.getElementById('btn-book-submit').disabled = true;
        document.getElementById('btn-book-submit').textContent = 'Event Sold Out / Closed';
      }

      if (memberCount === 0) addAttendeeFields(true);
    } catch (err) {
      heroEl.innerHTML = `<h2>${escapeHtml(err.message)}</h2><a href="/" class="btn btn-primary">Back to Events</a>`;
    }
  }

  btnAddMember.addEventListener('click', () => addAttendeeFields(false));

  bookingForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = document.getElementById('btn-book-submit');
    btn.disabled = true;
    btn.textContent = 'Booking...';

    const blocks = Array.from(attendeesContainer.querySelectorAll('.attendee-block'));
    const attendees = blocks.map((b, i) => ({
      name: b.querySelector('[name="name"]').value.trim(),
      roll_number: b.querySelector('[name="roll_number"]').value.trim(),
      email: b.querySelector('[name="email"]').value.trim(),
      phone: b.querySelector('[name="phone"]').value.trim(),
      department: b.querySelector('[name="department"]').value,
      section: b.querySelector('[name="section"]').value.trim(),
      year: b.querySelector('[name="year"]').value,
      gender: b.querySelector('[name="gender"]').value,
      designated_seat_id: i === 0 ? selectedSeatId : null,
    }));

    try {
      const res = await api('/api/student/book', {
        method: 'POST',
        body: { event_id: eventId, attendees },
      });

      if (attendees[0]?.roll_number) {
        localStorage.setItem('amrita_last_student_query', attendees[0].roll_number);
      }

      showToast(res.message, 'success');
      bookingForm.classList.add('hidden');
      groupControls.classList.add('hidden');
      bookingSuccess.classList.remove('hidden');

      const previewLinks = (res.emailPreviews || [])
        .map(
          (p) =>
            `<a href="${escapeHtml(p.previewUrl)}" target="_blank" rel="noopener" class="btn btn-secondary btn-sm">Preview Email (${escapeHtml(p.email)})</a>`
        )
        .join(' ');

      bookingSuccess.innerHTML = `
        <div class="seat-reveal-box" style="text-align:left;">
          <div style="font-size:0.8rem;text-transform:uppercase;color:#24664b;font-weight:700;">Booking Confirmed</div>
          <h3 style="margin:6px 0 12px;color:#1a4d38;">${escapeHtml(res.message)}</h3>
          ${res.tickets
            .map(
              (t) => `
              <div style="background:#ffffff;border:1px solid var(--border);padding:12px;border-radius:10px;margin-bottom:10px;" class="flex-between">
                <div>
                  <strong style="color:var(--text);">${escapeHtml(t.student_name)}</strong> (${escapeHtml(t.roll_number)})<br />
                  <span class="mono" style="font-size:0.78rem;color:var(--primary);">${escapeHtml(t.qr_token)}</span>
                </div>
                <a href="/ticket.html?token=${encodeURIComponent(t.qr_token)}" class="btn btn-primary btn-sm">Open Live Ticket &rarr;</a>
              </div>`
            )
            .join('')}
          ${previewLinks ? `<div style="margin-top:12px;"><div class="muted" style="font-size:0.78rem;margin-bottom:6px;">Dev Email Preview (Ethereal):</div><div class="flex-gap">${previewLinks}</div></div>` : ''}
        </div>
      `;

      // Reload event stats
      await loadEvent();
    } catch (err) {
      showToast(err.message, 'error');
      btn.disabled = false;
      btn.textContent = 'Confirm & Get QR Pass';
    }
  });

  (async () => {
    await loadBranding();
    await loadEvent();
  })();
})();
