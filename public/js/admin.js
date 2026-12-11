(() => {
  const { api, escapeHtml, showToast, loadBranding, formatDate } = window.App;

  const authView = document.getElementById('admin-auth-view');
  const appView = document.getElementById('admin-app-view');
  const logoutBtn = document.getElementById('btn-logout');

  let editingVenueId = null;
  let activeBrush = 'male';

  let adminSocket = null;

  async function checkSession() {
    const { authenticated, user } = await api('/api/auth/me');
    if (authenticated && user?.role === 'super_admin') {
      authView.classList.add('hidden');
      appView.classList.remove('hidden');
      logoutBtn.classList.remove('hidden');
      await loadAllTabs();
      if (typeof window.io === 'function' && !adminSocket) {
        adminSocket = window.io();
        adminSocket.on('admin:notification', (notif) => {
          showToast(notif?.title || 'Club updated an event seating plan!', 'info');
          loadAdminNotifications();
          loadEvents();
          loadAnalytics();
        });
      }
      window.dispatchEvent(new Event('sa:auth-ready'));
    } else {
      authView.classList.remove('hidden');
      appView.classList.add('hidden');
      logoutBtn.classList.add('hidden');
    }
  }

  let cachedAdminNotifications = [];
  let adminNotifsExpanded = false;

  function renderAdminNotifications() {
    const card = document.getElementById('admin-notifications-card');
    const list = document.getElementById('admin-notifications-list');
    if (!card || !list) return;
    if (!cachedAdminNotifications.length) {
      card.classList.add('hidden');
      return;
    }
    card.classList.remove('hidden');
    const visible = adminNotifsExpanded ? cachedAdminNotifications : cachedAdminNotifications.slice(0, 1);
    const extraCount = cachedAdminNotifications.length - 1;

    list.innerHTML =
      visible
        .map(
          (n, idx) => `
          <div class="admin-notif-item" data-toggle-notifs="${idx === 0 && extraCount > 0 ? '1' : '0'}" style="padding:10px 12px;border:1px solid var(--border);border-radius:10px;margin-bottom:8px;background:${n.is_read ? 'var(--bg-elevated)' : '#fdf6e9'};${n.is_read ? 'opacity:0.85;' : ''}${idx === 0 && extraCount > 0 ? 'cursor:pointer;' : ''}">
            <div class="flex-between">
              <strong>${escapeHtml(n.title)}</strong>
              <span class="muted" style="font-size:0.75rem;">${escapeHtml(n.created_at)}</span>
            </div>
            <div style="font-size:0.84rem;margin-top:4px;">${escapeHtml(n.message)}</div>
            ${
              idx === 0 && !adminNotifsExpanded && extraCount > 0
                ? `<div style="margin-top:6px;font-size:0.78rem;font-weight:700;color:var(--primary);">+ ${extraCount} more alert${extraCount === 1 ? '' : 's'} — click to expand &#9662;</div>`
                : ''
            }
          </div>`
        )
        .join('') +
      (extraCount > 0 && adminNotifsExpanded
        ? `<button type="button" id="btn-collapse-admin-notifs" class="sa-btn sa-btn-sm" style="margin-top:2px;">Show less &#9652;</button>`
        : '');

    list.querySelector('[data-toggle-notifs="1"]')?.addEventListener('click', () => {
      adminNotifsExpanded = !adminNotifsExpanded;
      renderAdminNotifications();
    });
    document.getElementById('btn-collapse-admin-notifs')?.addEventListener('click', () => {
      adminNotifsExpanded = false;
      renderAdminNotifications();
    });
  }

  async function loadAdminNotifications() {
    try {
      const { notifications, unread_count } = await api('/api/admin/notifications');
      cachedAdminNotifications = notifications || [];
      const badge = document.getElementById('admin-notif-unread');
      if (badge) {
        badge.textContent = unread_count ? `${unread_count} unread` : 'All read';
        badge.className = `sa-badge ${unread_count ? 'sa-badge-warn' : 'sa-badge-info'}`;
      }
      renderAdminNotifications();
    } catch (_) {}
  }

  document.getElementById('btn-admin-mark-notifs-read')?.addEventListener('click', async () => {
    try {
      await api('/api/admin/notifications/read', { method: 'POST' });
      await loadAdminNotifications();
    } catch (err) {
      showToast(err.message || 'Failed to mark notifications read.', 'error');
    }
  });

  async function loadAllTabs() {
    await Promise.all([loadAnalytics(), loadVenues(), loadClubs(), loadEvents(), loadSettings(), loadAdminNotifications()]);
  }

  async function loadAnalytics() {
    const { totals, eventBreakdown } = await api('/api/admin/analytics');
    document.getElementById('admin-kpis').innerHTML = `
      <div class="kpi-card"><div class="kpi-label">Venues</div><div class="kpi-value">${totals.venues}</div></div>
      <div class="kpi-card"><div class="kpi-label">Clubs (Pending)</div><div class="kpi-value">${totals.clubs_total} <span class="muted" style="font-size:1rem;">(${totals.clubs_pending})</span></div></div>
      <div class="kpi-card"><div class="kpi-label">Published Events</div><div class="kpi-value" style="color:#60a5fa">${totals.events_published}</div></div>
      <div class="kpi-card"><div class="kpi-label">Tickets Booked</div><div class="kpi-value" style="color:#fbbf24">${totals.tickets_booked}</div></div>
      <div class="kpi-card"><div class="kpi-label">Checked In</div><div class="kpi-value" style="color:#34d399">${totals.tickets_checked_in}</div></div>
      <div class="kpi-card"><div class="kpi-label">Unique Students</div><div class="kpi-value">${totals.unique_students}</div></div>
    `;

    document.getElementById('admin-analytics-table').innerHTML = eventBreakdown.length
      ? `<table>
          <thead><tr><th>Event</th><th>Club</th><th>Venue</th><th>Date</th><th>Status</th><th>Booked / Cap</th><th>Checked In</th></tr></thead>
          <tbody>
            ${eventBreakdown
              .map(
                (e) => `
                <tr>
                  <td><strong>${escapeHtml(e.title)}</strong></td>
                  <td>${escapeHtml(e.club_name)}</td>
                  <td>${escapeHtml(e.venue_name)}</td>
                  <td>${escapeHtml(formatDate(e.event_date))}</td>
                  <td><span class="pill ${e.status === 'published' ? 'pill-success' : 'pill-warning'}">${escapeHtml(e.status)}</span></td>
                  <td>${e.booked} / ${e.capacity}</td>
                  <td><strong>${e.checked_in}</strong></td>
                </tr>`
              )
              .join('')}
          </tbody>
        </table>`
      : '<div style="padding:18px;" class="muted">No events yet.</div>';
  }

  async function loadVenues() {
    const { venues } = await api('/api/admin/venues');
    const el = document.getElementById('admin-venues-list');
    el.innerHTML = `
      <table>
        <thead><tr><th>Venue</th><th>Location</th><th>Grid</th><th>Active Seats</th><th>Default Policy</th><th>Hall Image</th><th>Actions</th></tr></thead>
        <tbody>
          ${venues
            .map(
              (v) => `
              <tr>
                <td><strong>${escapeHtml(v.name)}</strong></td>
                <td>${escapeHtml(v.location)}</td>
                <td>${v.rows} rows &times; ${v.seats_per_row}</td>
                <td>${v.active_seats}</td>
                <td><span class="pill pill-info">${escapeHtml(v.gender_split_default)}</span></td>
                <td>${v.layout_image ? `<a href="${escapeHtml(v.layout_image)}" target="_blank" class="pill pill-success">Uploaded</a>` : '<span class="muted">None</span>'}</td>
                <td>
                  <div class="flex-gap">
                    <button class="btn btn-primary btn-sm" data-edit-seats="${v.id}">Edit Seat Zones</button>
                    <button class="btn btn-danger btn-sm" data-del-venue="${v.id}" data-venue-name="${escapeHtml(v.name)}">Delete</button>
                  </div>
                </td>
              </tr>`
            )
            .join('')}
        </tbody>
      </table>
    `;

    el.querySelectorAll('[data-edit-seats]').forEach((btn) => {
      btn.addEventListener('click', () => openVenueSeatEditor(Number(btn.dataset.editSeats)));
    });

    el.querySelectorAll('[data-del-venue]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        if (!confirm(`Delete venue "${btn.dataset.venueName}"?`)) return;
        try {
          await api(`/api/admin/venues/${btn.dataset.delVenue}`, { method: 'DELETE' });
          showToast('Venue deleted.', 'success');
          loadVenues();
          loadAnalytics();
        } catch (err) {
          showToast(err.message, 'error');
        }
      });
    });
  }

  async function openVenueSeatEditor(venueId) {
    editingVenueId = venueId;
    const { venue, seats } = await api(`/api/admin/venues/${venueId}/seats`);
    document.getElementById('venue-editor-card').classList.remove('hidden');
    document.getElementById('editor-venue-title').textContent = `Seat Layout Editor — ${venue.name}`;

    window.SeatMap.render(document.getElementById('admin-venue-seat-map'), {
      seats: seats.map((s) => ({ ...s, status: s.status === 'disabled' ? 'disabled' : 'available' })),
      seatsPerRow: venue.seats_per_row,
      layoutImage: venue.layout_image,
      showZones: true,
      onSeatClick: async (seat) => {
        const update =
          activeBrush === 'disabled'
            ? { id: seat.id, status: seat.status === 'disabled' ? 'active' : 'disabled' }
            : { id: seat.id, zone: activeBrush, status: 'active' };
        await api(`/api/admin/venues/${venueId}/seats`, {
          method: 'PATCH',
          body: { updates: [update] },
        });
        openVenueSeatEditor(venueId);
        loadVenues();
      },
    });
  }

  async function loadClubs() {
    const { clubs } = await api('/api/admin/clubs');
    const el = document.getElementById('admin-clubs-table');
    if (!clubs.length) {
      el.innerHTML = '<div style="padding:18px;" class="muted">No clubs registered yet. Create one above or let clubs self-register at /club.html.</div>';
      return;
    }
    el.innerHTML = `
      <table>
        <thead><tr><th>Club</th><th>Category</th><th>Email</th><th>Events</th><th>Status</th><th>Actions</th></tr></thead>
        <tbody>
          ${clubs
            .map(
              (c) => `
              <tr>
                <td><strong>${escapeHtml(c.name)}</strong></td>
                <td>${escapeHtml(c.category)}</td>
                <td>${escapeHtml(c.contact_email)}</td>
                <td>${c.event_count}</td>
                <td><span class="pill ${c.approved ? 'pill-success' : 'pill-warning'}">${c.approved ? 'Approved' : 'Pending Approval'}</span></td>
                <td>
                  <div class="flex-gap">
                    <button class="btn btn-primary btn-sm" data-login-club="${c.id}">Login as Club</button>
                    <button class="btn ${c.approved ? 'btn-danger' : 'btn-success'} btn-sm" data-toggle-club="${c.id}" data-next="${c.approved ? 0 : 1}">
                      ${c.approved ? 'Revoke' : 'Approve'}
                    </button>
                    <button class="btn btn-secondary btn-sm" data-edit-club-email="${c.id}" data-club-name="${escapeHtml(c.name)}" data-club-email="${escapeHtml(c.contact_email)}">Edit Email</button>
                    <button class="btn btn-secondary btn-sm" data-reset-club="${c.id}" data-club-name="${escapeHtml(c.name)}">Reset Pass</button>
                    ${
                      String(c.name || '').trim().toLowerCase() !== 'student council'
                        ? `<button class="btn btn-danger btn-sm" data-del-club="${c.id}" data-club-name="${escapeHtml(c.name)}" data-event-count="${c.event_count || 0}">Remove</button>`
                        : ''
                    }
                  </div>
                </td>
              </tr>`
            )
            .join('')}
        </tbody>
      </table>
    `;

    el.querySelectorAll('[data-login-club]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        try {
          await api(`/api/admin/clubs/${btn.dataset.loginClub}/impersonate`, { method: 'POST' });
          window.location.href = '/club.html';
        } catch (err) {
          showToast(err.message, 'error');
        }
      });
    });

    el.querySelectorAll('[data-toggle-club]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        btn.disabled = true;
        try {
          await api(`/api/admin/clubs/${btn.dataset.toggleClub}`, {
            method: 'PATCH',
            body: { approved: btn.dataset.next === '1' },
          });
          showToast(btn.dataset.next === '1' ? 'Club approved!' : 'Club approval revoked.', 'success');
          await Promise.all([loadClubs(), loadAnalytics()]);
        } catch (err) {
          showToast(err.message || 'Failed to update club status.', 'error');
          btn.disabled = false;
        }
      });
    });

    el.querySelectorAll('[data-edit-club-email]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const nextEmail = prompt(`Update login email for ${btn.dataset.clubName}:`, btn.dataset.clubEmail || '');
        if (!nextEmail || nextEmail.trim().toLowerCase() === (btn.dataset.clubEmail || '').trim().toLowerCase()) return;
        try {
          const res = await api(`/api/admin/clubs/${btn.dataset.editClubEmail}`, {
            method: 'PATCH',
            body: { contact_email: nextEmail.trim() },
          });
          showToast(`Updated email for ${btn.dataset.clubName} to ${res.contact_email}`, 'success');
          await loadClubs();
        } catch (err) {
          showToast(err.message || 'Failed to update club email.', 'error');
        }
      });
    });

    el.querySelectorAll('[data-reset-club]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const newPass = prompt(`Enter a new password (min 6 chars) for ${btn.dataset.clubName}:`);
        if (!newPass) return;
        try {
          const res = await api(`/api/admin/clubs/${btn.dataset.resetClub}/reset-password`, {
            method: 'POST',
            body: { password: newPass },
          });
          showToast(res.message, 'success');
        } catch (err) {
          showToast(err.message, 'error');
        }
      });
    });

    el.querySelectorAll('[data-del-club]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const clubName = btn.dataset.clubName || 'this club';
        const evCount = Number(btn.dataset.eventCount || 0);
        const warning = evCount > 0
          ? `Permanently remove "${clubName}"?\n\nThis will also delete its ${evCount} event(s), tickets, members, advisors, and scanner accounts. This cannot be undone.`
          : `Permanently remove "${clubName}"?\n\nThis will delete the club account, members, and advisors. This cannot be undone.`;
        if (!confirm(warning)) return;
        btn.disabled = true;
        try {
          const res = await api(`/api/admin/clubs/${btn.dataset.delClub}`, { method: 'DELETE' });
          showToast(res.message || `Removed "${clubName}".`, 'success');
          await Promise.all([loadClubs(), loadEvents(), loadAnalytics()]);
        } catch (err) {
          showToast(err.message || 'Failed to remove club.', 'error');
          btn.disabled = false;
        }
      });
    });
  }

  let cachedAdminEvents = [];
  let activeReviewEventId = null;

  function openAdminEventDetailModal(eventId) {
    const ev = cachedAdminEvents.find((x) => x.id === eventId);
    if (!ev) return;
    activeReviewEventId = ev.id;
    document.getElementById('adm-ev-modal-title').textContent = ev.title;
    document.getElementById('adm-ev-review-note').value = ev.review_note || '';

    const organizersHtml = (ev.organizers || []).length
      ? ev.organizers
          .map((o) => `<span class="pill pill-muted">${escapeHtml(o.name)}${o.event_role ? ` — ${escapeHtml(o.event_role)}` : ''}${o.roll_number ? ` (${escapeHtml(o.roll_number)})` : ''}</span>`)
          .join('')
      : '<span class="muted">None specified</span>';

    const advisorsHtml = (ev.advisors || []).length
      ? ev.advisors
          .map((a) => `<span class="pill pill-info">${escapeHtml(a.name)}${a.department ? ` (${escapeHtml(a.department)})` : ''}</span>`)
          .join('')
      : ev.club_faculty_advisor
      ? `<span class="pill pill-info">${escapeHtml(ev.club_faculty_advisor)}</span>`
      : '<span class="muted">None listed</span>';

    const statusBadgeClass =
      ev.status === 'published' ? 'pill-success' : ev.status === 'pending' ? 'pill-warning' : 'pill-danger';

    document.getElementById('adm-ev-modal-body').innerHTML = `
      ${ev.banner ? `<img src="${escapeHtml(ev.banner)}" alt="Event banner" style="width:100%;max-height:190px;object-fit:cover;border-radius:12px;margin-bottom:12px;border:1px solid var(--border);" />` : ''}
      <div class="flex-gap" style="margin-bottom:12px;">
        <span class="pill ${statusBadgeClass}">${escapeHtml(ev.status.toUpperCase())}</span>
        <span class="pill pill-info">${escapeHtml(ev.category)}</span>
        <span class="pill pill-muted">${escapeHtml(ev.event_date)} &middot; ${escapeHtml(ev.start_time)} – ${escapeHtml(ev.end_time)}</span>
        <span class="pill pill-muted">${ev.is_paid ? `Paid (₹${ev.ticket_price})` : 'Free Entry'}</span>
      </div>
      <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:10px;padding:12px;background:var(--bg-elevated);border:1px solid var(--border);border-radius:10px;font-size:0.86rem;margin-bottom:12px;">
        <div><strong>Club:</strong> ${escapeHtml(ev.club_name)}<br/><span class="muted">${escapeHtml(ev.club_email || '')}${ev.club_phone ? ` · ${escapeHtml(ev.club_phone)}` : ''}</span></div>
        <div><strong>Venue:</strong> ${escapeHtml(ev.venue_name)}<br/><span class="muted">${escapeHtml(ev.venue_location || '')} (Hall cap: ${ev.venue_capacity})</span></div>
        <div><strong>Event Capacity:</strong> ${ev.capacity} seats<br/><span class="muted">Booked: ${ev.booked_count} · Checked-in: ${ev.checked_in_count}</span></div>
        <div><strong>Seating &amp; Groups:</strong> ${escapeHtml(ev.seating_policy)}<br/><span class="muted">${ev.allow_group_booking ? `Groups up to ${ev.max_group_size}` : 'Individual bookings only'}</span></div>
      </div>
      <div style="margin-bottom:10px;">
        <strong>Full Description:</strong>
        <p style="margin:4px 0 0;font-size:0.88rem;white-space:pre-wrap;">${escapeHtml(ev.description || 'No description provided.')}</p>
      </div>
      <div style="margin-bottom:10px;">
        <strong>Club Members / Organizers Involved:</strong>
        <div class="flex-gap" style="margin-top:6px;">${organizersHtml}</div>
      </div>
      <div style="margin-bottom:10px;">
        <strong>Faculty Advisors:</strong>
        <div class="flex-gap" style="margin-top:6px;">${advisorsHtml}</div>
      </div>
      ${
        ev.review_note
          ? `<div style="padding:10px 12px;border-radius:10px;background:#fdf6e9;border:1px solid var(--accent);font-size:0.84rem;">
              <strong>Previous Review Note (${escapeHtml(ev.reviewed_by || 'Admin')}):</strong> ${escapeHtml(ev.review_note)}
            </div>`
          : ''
      }
    `;

    document.getElementById('admin-event-detail-modal').classList.add('open');
  }

  document.getElementById('close-adm-ev-modal')?.addEventListener('click', () => {
    document.getElementById('admin-event-detail-modal').classList.remove('open');
  });

  const admAttModal = document.getElementById('admin-attendees-modal');
  document.getElementById('close-adm-att-modal')?.addEventListener('click', () => admAttModal?.classList.remove('open'));
  admAttModal?.addEventListener('click', (e) => {
    if (e.target === admAttModal) admAttModal.classList.remove('open');
  });

  async function openAdminAttendeesModal(eventId) {
    const titleEl = document.getElementById('adm-att-modal-title');
    const bodyEl = document.getElementById('adm-att-modal-body');
    if (!admAttModal || !bodyEl) return;
    titleEl.textContent = 'Loading Attendees...';
    bodyEl.innerHTML = '<div class="muted" style="padding:14px;">Loading event attendees...</div>';
    admAttModal.classList.add('open');
    try {
      const { event, tickets } = await api(`/api/council/events/${eventId}/tickets`);
      titleEl.textContent = `Attendees — ${event.title}`;
      if (!tickets.length) {
        bodyEl.innerHTML = '<div class="muted" style="padding:14px;">No registrations yet for this event.</div>';
        return;
      }
      bodyEl.innerHTML = `
        <table>
          <thead><tr><th>#</th><th>Name</th><th>Roll No</th><th>Dept/Sec/Yr</th><th>Seat</th><th>Status</th><th>Checked In</th><th>Action</th></tr></thead>
          <tbody>
            ${tickets
              .map(
                (t, i) => `
                <tr>
                  <td class="muted">${i + 1}</td>
                  <td><strong>${escapeHtml(t.student_name)}</strong><br /><span class="muted" style="font-size:0.76rem;">${escapeHtml(t.email)}</span></td>
                  <td><code>${escapeHtml(t.roll_number)}</code></td>
                  <td style="font-size:0.8rem;">${escapeHtml(t.department || '—')} / ${escapeHtml(t.section || '—')} / ${escapeHtml(t.year || '—')}</td>
                  <td><strong>${escapeHtml(t.seat_label || '—')}</strong></td>
                  <td><span class="pill ${t.status === 'checked_in' ? 'pill-success' : t.status === 'cancelled' ? 'pill-danger' : 'pill-warning'}">${escapeHtml(t.status)}</span></td>
                  <td style="font-size:0.78rem;">${escapeHtml(t.checked_in_at || '—')}</td>
                  <td>${
                    t.status === 'checked_in' || t.status === 'cancelled'
                      ? `<button type="button" class="btn btn-danger btn-sm btn-adm-rm-att" data-tid="${t.id}" data-status="${escapeHtml(t.status)}" data-name="${escapeHtml(t.student_name)}" data-roll="${escapeHtml(t.roll_number)}" data-seat="${escapeHtml(t.seat_label || '')}">Remove</button>`
                      : '<span class="muted">—</span>'
                  }</td>
                </tr>`
              )
              .join('')}
          </tbody>
        </table>`;
      bodyEl.querySelectorAll('.btn-adm-rm-att').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const seatNote = btn.dataset.seat ? ` Seat ${btn.dataset.seat} will be freed.` : '';
          if (btn.dataset.status === 'checked_in' && !confirm(`Remove checked-in attendee ${btn.dataset.name} (${btn.dataset.roll})?${seatNote}`)) return;
          btn.disabled = true;
          try {
            const res = await api(`/api/council/events/${eventId}/tickets/${btn.dataset.tid}`, { method: 'DELETE' });
            showToast(res.message || 'Attendee removed.', 'success');
            await openAdminAttendeesModal(eventId);
            await Promise.all([loadEvents(), loadAnalytics()]);
          } catch (err) {
            showToast(err.message || 'Failed to remove attendee.', 'error');
            btn.disabled = false;
          }
        });
      });
    } catch (err) {
      bodyEl.innerHTML = `<div class="muted" style="padding:14px;color:var(--danger);">${escapeHtml(err.message || 'Failed to load attendees.')}</div>`;
    }
  }

  async function submitAdminEventDecision(decision) {
    if (!activeReviewEventId) return;
    const note = document.getElementById('adm-ev-review-note').value.trim();
    if (decision === 'reject' && !note) {
      showToast('Please write a reason in the notes before rejecting this event.', 'error');
      document.getElementById('adm-ev-review-note').focus();
      return;
    }
    const btnAccept = document.getElementById('btn-adm-ev-accept');
    const btnReject = document.getElementById('btn-adm-ev-reject');
    btnAccept.disabled = true;
    btnReject.disabled = true;
    try {
      const res = await api(`/api/admin/events/${activeReviewEventId}/review`, {
        method: 'POST',
        body: { decision, note },
      });
      showToast(res.message, 'success');
      document.getElementById('admin-event-detail-modal').classList.remove('open');
      await Promise.all([loadEvents(), loadAnalytics()]);
    } catch (err) {
      showToast(err.message || 'Failed to submit review.', 'error');
    } finally {
      btnAccept.disabled = false;
      btnReject.disabled = false;
    }
  }

  document.getElementById('btn-adm-ev-accept')?.addEventListener('click', () => submitAdminEventDecision('accept'));
  document.getElementById('btn-adm-ev-reject')?.addEventListener('click', () => submitAdminEventDecision('reject'));

  async function loadEvents() {
    const { events } = await api('/api/admin/events');
    cachedAdminEvents = events || [];

    // Pending Event Approvals Queue
    const pending = cachedAdminEvents.filter((e) => e.status === 'pending');
    const pendingCard = document.getElementById('admin-pending-events-card');
    const pendingCount = document.getElementById('admin-pending-count');
    const navPendingBadge = document.getElementById('nav-count-pending-ev');
    const pendingList = document.getElementById('admin-pending-events-list');

    if (navPendingBadge) {
      navPendingBadge.textContent = String(pending.length);
      navPendingBadge.classList.toggle('hidden', pending.length === 0);
    }

    if (pendingCard && pendingList) {
      pendingCard.classList.toggle('hidden', pending.length === 0);
      if (pendingCount) pendingCount.textContent = String(pending.length);
      pendingList.innerHTML = pending
        .map(
          (ev) => `
          <div style="padding:14px;border:1.5px solid var(--border);border-radius:12px;background:var(--bg-elevated);margin-bottom:10px;" class="flex-between">
            <div>
              <strong>${escapeHtml(ev.title)}</strong>
              <span class="pill pill-info" style="margin-left:6px;">${escapeHtml(ev.category)}</span>
              <div class="muted" style="font-size:0.82rem;margin-top:4px;">
                Club: <strong>${escapeHtml(ev.club_name)}</strong> &middot; Venue: ${escapeHtml(ev.venue_name)} &middot; ${escapeHtml(ev.event_date)} (${escapeHtml(ev.start_time)}–${escapeHtml(ev.end_time)}) &middot; Cap: ${ev.capacity}
              </div>
              ${ev.description ? `<div class="muted" style="font-size:0.8rem;margin-top:4px;">${escapeHtml(ev.description.slice(0, 140))}${ev.description.length > 140 ? '...' : ''}</div>` : ''}
            </div>
            <div class="flex-gap">
              <button type="button" class="btn btn-primary btn-sm btn-view-ev-detail" data-id="${ev.id}">Review Full Details &amp; Decide</button>
            </div>
          </div>`
        )
        .join('');
    }

    const el = document.getElementById('admin-events-table');
    el.innerHTML = `
      <table>
        <thead><tr><th>Event</th><th>Club / Venue</th><th>Status</th><th>Seating Policy</th><th>Group Booking</th><th>Actions</th></tr></thead>
        <tbody>
          ${cachedAdminEvents
            .map(
              (ev) => `
              <tr data-ev-row="${ev.id}">
                <td>
                  <strong>${escapeHtml(ev.title)}</strong><br />
                  <span class="muted" style="font-size:0.76rem;">${escapeHtml(ev.event_date)} (${escapeHtml(ev.start_time)}–${escapeHtml(ev.end_time)}) • ${ev.booked_count}/${ev.capacity}</span>
                  ${ev.review_note ? `<div class="muted" style="font-size:0.74rem;color:var(--primary);">Note: ${escapeHtml(ev.review_note)}</div>` : ''}
                </td>
                <td>${escapeHtml(ev.club_name)}<br /><span class="muted" style="font-size:0.76rem;">${escapeHtml(ev.venue_name)}</span></td>
                <td>
                  <select class="ev-status">
                    <option value="published" ${ev.status === 'published' ? 'selected' : ''}>Published</option>
                    <option value="pending" ${ev.status === 'pending' ? 'selected' : ''}>Pending</option>
                    <option value="draft" ${ev.status === 'draft' ? 'selected' : ''}>Draft</option>
                    <option value="cancelled" ${ev.status === 'cancelled' ? 'selected' : ''}>Cancelled</option>
                  </select>
                </td>
                <td>
                  <select class="ev-policy">
                    <option value="mixed" ${ev.seating_policy === 'mixed' ? 'selected' : ''}>Mixed</option>
                    <option value="gender_split_lr" ${ev.seating_policy === 'gender_split_lr' ? 'selected' : ''}>Gender-Split (M/F)</option>
                    <option value="venue_zones" ${ev.seating_policy === 'venue_zones' ? 'selected' : ''}>Venue Zones</option>
                  </select>
                </td>
                <td>
                  <select class="ev-group">
                    <option value="0" ${!ev.allow_group_booking ? 'selected' : ''}>Individual Only</option>
                    <option value="1" ${ev.allow_group_booking ? 'selected' : ''}>Allow Groups (${ev.max_group_size})</option>
                  </select>
                </td>
                <td class="flex-gap">
                  <button type="button" class="btn btn-secondary btn-sm btn-view-ev-detail" data-id="${ev.id}">Details &amp; Review</button>
                  <button type="button" class="btn btn-secondary btn-sm btn-view-ev-att" data-id="${ev.id}">Attendees</button>
                  <button class="btn btn-primary btn-sm btn-save-ev">Apply</button>
                  <button type="button" class="btn btn-danger btn-sm btn-del-ev" data-id="${ev.id}" data-title="${escapeHtml(ev.title)}" data-booked="${ev.booked_count || 0}">Remove</button>
                </td>
              </tr>`
            )
            .join('')}
        </tbody>
      </table>
    `;

    document.querySelectorAll('.btn-view-ev-detail').forEach((btn) => {
      btn.addEventListener('click', () => openAdminEventDetailModal(Number(btn.dataset.id)));
    });

    el.querySelectorAll('.btn-view-ev-att').forEach((btn) => {
      btn.addEventListener('click', () => openAdminAttendeesModal(Number(btn.dataset.id)));
    });

    el.querySelectorAll('.btn-del-ev').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const title = btn.dataset.title || 'this event';
        const booked = Number(btn.dataset.booked || 0);
        const msg = booked > 0
          ? `Permanently remove "${title}"?\n\nThis will also delete ${booked} active student ticket(s), seat assignments, check-in logs, and scanners. This cannot be undone.`
          : `Permanently remove "${title}"?\n\nThis cannot be undone.`;
        if (!confirm(msg)) return;
        btn.disabled = true;
        try {
          const res = await api(`/api/admin/events/${btn.dataset.id}`, { method: 'DELETE' });
          showToast(res.message || `Removed "${title}".`, 'success');
          await Promise.all([loadEvents(), loadAnalytics()]);
        } catch (err) {
          showToast(err.message || 'Failed to remove event.', 'error');
          btn.disabled = false;
        }
      });
    });

    el.querySelectorAll('.btn-save-ev').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const row = btn.closest('tr');
        const id = row.dataset.evRow;
        btn.disabled = true;
        try {
          await api(`/api/admin/events/${id}`, {
            method: 'PATCH',
            body: {
              status: row.querySelector('.ev-status').value,
              seating_policy: row.querySelector('.ev-policy').value,
              allow_group_booking: row.querySelector('.ev-group').value === '1',
            },
          });
          showToast('Event settings updated!', 'success');
          await Promise.all([loadEvents(), loadAnalytics()]);
        } catch (err) {
          showToast(err.message || 'Failed to update event.', 'error');
        } finally {
          btn.disabled = false;
        }
      });
    });
  }

  async function loadSettings() {
    const { settings } = await api('/api/admin/settings');
    const form = document.getElementById('settings-form');
    for (const [key, val] of Object.entries(settings)) {
      const input = form.querySelector(`[name="${key}"]`);
      if (input) input.value = val;
    }
  }

  let pendingHwCreds = null;

  document.getElementById('admin-login-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const email = String(fd.get('email') || '').trim();
    const password = String(fd.get('password') || '');
    const hwBox = document.getElementById('admin-hw-approval-box');
    hwBox?.classList.add('hidden');
    try {
      const res = await api('/api/auth/login', {
        method: 'POST',
        body: { role: 'super_admin', email, password },
      });
      showToast('Signed in as Super Admin', 'success');
      await checkSession();
      if (res?.prompt_save_hardware) {
        document.getElementById('save-hw-prompt-modal')?.classList.add('open');
      }
    } catch (err) {
      if (err?.data?.requires_hardware_approval || /locked to approved hardware/i.test(err.message || '')) {
        pendingHwCreds = { email, password };
        hwBox?.classList.remove('hidden');
      }
      showToast(err.message, 'error');
    }
  });

  // New Hardware Approval Flow (when Super Admin signs in from an unsaved laptop/phone)
  document.getElementById('btn-request-hw-otp')?.addEventListener('click', async () => {
    if (!pendingHwCreds) return;
    try {
      const res = await api('/api/auth/admin-hardware/request-approval', {
        method: 'POST',
        body: pendingHwCreds,
      });
      showToast(res.message || '6-digit hardware approval code sent!', 'success');
      document.getElementById('admin-hw-verify-form')?.classList.remove('hidden');
      document.getElementById('hw-verify-code')?.focus();
    } catch (err) {
      showToast(err.message || 'Failed to request approval code.', 'error');
    }
  });

  document.getElementById('admin-hw-verify-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!pendingHwCreds) return;
    try {
      const res = await api('/api/auth/admin-hardware/verify-approval', {
        method: 'POST',
        body: {
          ...pendingHwCreds,
          code: document.getElementById('hw-verify-code').value.trim(),
          device_name: document.getElementById('hw-verify-name').value.trim(),
          save_hardware: document.getElementById('hw-verify-save').checked,
        },
      });
      showToast(res.message || 'Hardware verified!', 'success');
      pendingHwCreds = null;
      document.getElementById('admin-hw-approval-box')?.classList.add('hidden');
      await checkSession();
    } catch (err) {
      showToast(err.message || 'Verification failed.', 'error');
    }
  });

  // "Should we save this hardware?" Confirmation Modal
  const saveHwPromptModal = document.getElementById('save-hw-prompt-modal');
  const closeSaveHwPrompt = () => saveHwPromptModal?.classList.remove('open');
  document.getElementById('close-save-hw-prompt')?.addEventListener('click', closeSaveHwPrompt);
  document.getElementById('btn-skip-save-hw')?.addEventListener('click', closeSaveHwPrompt);
  document.getElementById('save-hw-prompt-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const device_name = new FormData(e.target).get('device_name') || '';
    try {
      const res = await api('/api/auth/admin-hardware/trust', { method: 'POST', body: { device_name } });
      showToast(res.message || 'Hardware saved!', 'success');
      e.target.reset();
      closeSaveHwPrompt();
    } catch (err) {
      showToast(err.message || 'Could not save hardware.', 'error');
    }
  });

  // Trusted Hardware Manager Modal
  const adminHwModal = document.getElementById('admin-hardware-modal');
  async function loadAdminHardwareList() {
    const statusBar = document.getElementById('admin-hw-status-bar');
    const listEl = document.getElementById('admin-hw-list');
    try {
      const data = await api('/api/auth/admin-hardware');
      statusBar.innerHTML = data.hardware_lock_active
        ? `<span class="pill pill-success">Hardware Lock ACTIVE (${data.devices.length} saved device${data.devices.length === 1 ? '' : 's'})</span>`
        : `<span class="pill pill-warning">Hardware Lock OFF — Save this device below to enable hardware-only Super Admin login</span>`;

      listEl.innerHTML = data.devices.length
        ? data.devices
            .map(
              (d) => `
              <div class="flex-between" style="padding:10px 12px;border:1px solid var(--border);border-radius:10px;margin-bottom:8px;background:var(--bg-elevated);">
                <div>
                  <strong>${escapeHtml(d.device_name)}</strong>
                  ${d.is_current ? '<span class="pill pill-info" style="margin-left:6px;">This Device</span>' : ''}
                  <div class="muted" style="font-size:0.75rem;margin-top:2px;">Saved: ${escapeHtml(d.created_at)} &middot; Last used: ${escapeHtml(d.last_used_at)}</div>
                </div>
                <button type="button" class="sa-btn sa-btn-sm btn-revoke-hw" data-id="${d.id}" style="color:#b71c1c;">Remove</button>
              </div>`
            )
            .join('')
        : `<p class="muted" style="font-size:0.84rem;margin:0;">No hardware devices saved yet.</p>`;

      listEl.querySelectorAll('.btn-revoke-hw').forEach((btn) => {
        btn.addEventListener('click', async () => {
          if (!confirm('Remove this device from Super Admin trusted hardware?')) return;
          try {
            const res = await api(`/api/auth/admin-hardware/${btn.dataset.id}`, { method: 'DELETE' });
            showToast(res.message || 'Device removed.', 'info');
            await loadAdminHardwareList();
          } catch (err) {
            showToast(err.message, 'error');
          }
        });
      });
    } catch (err) {
      statusBar.innerHTML = `<span class="muted">${escapeHtml(err.message)}</span>`;
    }
  }

  document.getElementById('btn-open-hw-lock')?.addEventListener('click', async () => {
    adminHwModal?.classList.add('open');
    await loadAdminHardwareList();
  });
  document.getElementById('close-admin-hw-modal')?.addEventListener('click', () => adminHwModal?.classList.remove('open'));
  document.getElementById('admin-hw-add-current-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const device_name = new FormData(e.target).get('device_name') || '';
    try {
      const res = await api('/api/auth/admin-hardware/trust', { method: 'POST', body: { device_name } });
      showToast(res.message || 'Current hardware saved!', 'success');
      e.target.reset();
      await loadAdminHardwareList();
    } catch (err) {
      showToast(err.message || 'Failed to save hardware.', 'error');
    }
  });

  logoutBtn.addEventListener('click', async () => {
    await api('/api/auth/logout', { method: 'POST' });
    location.reload();
  });

  // Super Admin Live SMTP Test Email Button
  document.getElementById('btn-test-email')?.addEventListener('click', async () => {
    const to = prompt('Enter an email address to send a live test email to:');
    if (!to || !to.trim()) return;
    const btn = document.getElementById('btn-test-email');
    btn.disabled = true;
    btn.textContent = 'Sending...';
    try {
      const res = await api('/api/admin/test-email', { method: 'POST', body: { to: to.trim() } });
      showToast(res.message || `Test email sent to ${to.trim()}!`, 'success');
    } catch (err) {
      showToast(err.message || 'Test email failed.', 'error');
    } finally {
      btn.disabled = false;
      btn.textContent = 'Test Email';
    }
  });

  // Super Admin Email Change Modal
  const changeEmailModal = document.getElementById('change-email-modal');
  document.getElementById('btn-open-change-email')?.addEventListener('click', () => changeEmailModal?.classList.add('open'));
  document.getElementById('close-change-email')?.addEventListener('click', () => changeEmailModal?.classList.remove('open'));
  document.getElementById('change-email-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const body = Object.fromEntries(new FormData(e.target).entries());
    try {
      const res = await api('/api/admin/change-email', { method: 'POST', body });
      showToast(res.message || 'Super Admin email updated!', 'success');
      e.target.reset();
      changeEmailModal?.classList.remove('open');
    } catch (err) {
      showToast(err.message || 'Email update failed.', 'error');
    }
  });

  // Super Admin Password Change Modal
  const changePwModal = document.getElementById('change-pw-modal');
  document.getElementById('btn-open-change-pw')?.addEventListener('click', () => changePwModal?.classList.add('open'));
  document.getElementById('close-change-pw')?.addEventListener('click', () => changePwModal?.classList.remove('open'));
  document.getElementById('change-pw-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const body = Object.fromEntries(new FormData(e.target).entries());
    try {
      const res = await api('/api/auth/change-password', { method: 'POST', body });
      showToast(res.message || 'Password updated securely!', 'success');
      e.target.reset();
      changePwModal?.classList.remove('open');
    } catch (err) {
      showToast(err.message || 'Password update failed.', 'error');
    }
  });

  const UNIFIED_TITLES = {
    command: ['Super Admin', 'Command Center'],
    venues: ['Operations', 'Venues & Seating'],
    'clubs-events': ['Operations', 'Clubs & Event Approvals'],
    settings: ['Operations', 'Branding & Rules'],
    calendar: ['Student Affairs', 'Calendar & Reviews'],
    'achievements-hub': ['Student Affairs', 'Achievements'],
    placements: ['Student Affairs', 'Placements'],
    hackathons: ['Student Affairs', 'Hackathons'],
    'grace-reports': ['Student Affairs', 'Grace Marks & Reports'],
  };

  function activateSubtab(subtabId) {
    const btn = document.querySelector(`.sa-subtab-btn[data-subtab="${subtabId}"]`);
    if (!btn) return;
    const container = btn.closest('.unified-panel');
    if (!container) return;
    container.querySelectorAll('.sa-subtab-btn').forEach((b) => b.classList.toggle('active', b === btn));
    container.querySelectorAll('.sa-subpanel').forEach((p) => p.classList.toggle('hidden', p.id !== `subpanel-${subtabId}`));
    if (subtabId === 'gr-reports') {
      window.dispatchEvent(new CustomEvent('sa:tab-activated', { detail: { tab: 'reports' } }));
    }
  }

  function activateUnifiedTab(tab) {
    // Map legacy sub-tab names gracefully
    if (tab === 'verification') {
      activateUnifiedTab('achievements-hub');
      activateSubtab('ach-verify');
      return;
    }
    if (tab === 'reports') {
      activateUnifiedTab('grace-reports');
      activateSubtab('gr-reports');
      return;
    }

    const btn = document.querySelector(`.sa-nav-btn[data-tab="${tab}"]`);
    const group = btn?.dataset.group || 'admin';

    document.querySelectorAll('.sa-nav-btn[data-tab]').forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
    document.querySelectorAll('.unified-panel').forEach((p) => p.classList.add('hidden'));

    const targetId =
      document.getElementById(`tab-${tab}`)
        ? `tab-${tab}`
        : `sa-tab-${tab}`;
    document.getElementById(targetId)?.classList.remove('hidden');

    const [rootLbl, curLbl] = UNIFIED_TITLES[tab] || ['Super Admin', tab];
    const bcRoot = document.getElementById('sa-breadcrumb-root');
    const bcCur = document.getElementById('sa-breadcrumb-cur');
    if (bcRoot) bcRoot.textContent = rootLbl;
    if (bcCur) bcCur.textContent = curLbl;

    document.getElementById('sa-sidebar')?.classList.remove('open');

    if (group === 'affairs' || tab === 'grace-reports') {
      window.dispatchEvent(new CustomEvent('sa:tab-activated', { detail: { tab } }));
    }
  }

  document.querySelectorAll('.sa-nav-btn[data-tab]').forEach((btn) => {
    btn.addEventListener('click', () => activateUnifiedTab(btn.dataset.tab));
  });

  document.querySelectorAll('.sa-subtab-btn').forEach((btn) => {
    btn.addEventListener('click', () => activateSubtab(btn.dataset.subtab));
  });

  document.getElementById('sa-mobile-menu')?.addEventListener('click', () => {
    document.getElementById('sa-sidebar')?.classList.toggle('open');
  });

  window.addEventListener('sa:switch-tab', (e) => {
    if (e.detail?.tab) activateUnifiedTab(e.detail.tab);
  });

  document.getElementById('admin-create-club-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    try {
      const res = await api('/api/admin/clubs', {
        method: 'POST',
        body: { ...Object.fromEntries(fd.entries()), approved: true },
      });
      showToast(res.message, 'success');
      e.target.reset();
      await loadClubs();
      await loadAnalytics();
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  document.getElementById('create-venue-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    try {
      const res = await api('/api/admin/venues', { method: 'POST', body: fd });
      showToast(`Venue "${res.venue.name}" created!`, 'success');
      e.target.reset();
      await loadVenues();
      await loadAnalytics();
      openVenueSeatEditor(res.venue.id);
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  document.querySelectorAll('.brush-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      activeBrush = btn.dataset.brush;
      document.querySelectorAll('.brush-btn').forEach((b) => {
        b.className = `btn ${b.dataset.brush === 'disabled' ? 'btn-danger' : 'btn-secondary'} btn-sm brush-btn`;
      });
      btn.className = 'btn btn-primary btn-sm brush-btn';
    });
  });

  async function applyPreset(preset) {
    if (!editingVenueId) return;
    await api(`/api/admin/venues/${editingVenueId}/seats`, { method: 'PATCH', body: { preset } });
    showToast('Seat layout preset applied!', 'success');
    openVenueSeatEditor(editingVenueId);
    loadVenues();
  }

  document.getElementById('btn-preset-lr').addEventListener('click', () => applyPreset('gender_split_lr'));
  document.getElementById('btn-preset-rl').addEventListener('click', () => applyPreset('gender_split_rl'));
  document.getElementById('btn-preset-reset').addEventListener('click', () => applyPreset('reset_general'));

  document.getElementById('settings-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    try {
      await api('/api/admin/settings', { method: 'PUT', body: Object.fromEntries(fd.entries()) });
      showToast('Platform branding & rules saved!', 'success');
      await loadBranding();
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  (async () => {
    await Promise.all([loadBranding(), checkSession()]);
  })();
})();
