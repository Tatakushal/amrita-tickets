(() => {
  const { api, escapeHtml, showToast, loadBranding, formatDate } = window.App;

  const authView = document.getElementById('admin-auth-view');
  const appView = document.getElementById('admin-app-view');
  const logoutBtn = document.getElementById('btn-logout');

  let editingVenueId = null;
  let activeBrush = 'male';

  async function checkSession() {
    const { authenticated, user } = await api('/api/auth/me');
    if (authenticated && user?.role === 'super_admin') {
      authView.classList.add('hidden');
      appView.classList.remove('hidden');
      logoutBtn.classList.remove('hidden');
      await loadAllTabs();
    } else {
      authView.classList.remove('hidden');
      appView.classList.add('hidden');
      logoutBtn.classList.add('hidden');
    }
  }

  async function loadAllTabs() {
    await Promise.all([loadAnalytics(), loadVenues(), loadClubs(), loadEvents(), loadSettings()]);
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
                    <button class="btn btn-secondary btn-sm" data-reset-club="${c.id}" data-club-name="${escapeHtml(c.name)}">Reset Pass</button>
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
  }

  async function loadEvents() {
    const { events } = await api('/api/admin/events');
    const el = document.getElementById('admin-events-table');
    el.innerHTML = `
      <table>
        <thead><tr><th>Event</th><th>Club / Venue</th><th>Status</th><th>Seating Policy</th><th>Group Booking</th><th>Save</th></tr></thead>
        <tbody>
          ${events
            .map(
              (ev) => `
              <tr data-ev-row="${ev.id}">
                <td><strong>${escapeHtml(ev.title)}</strong><br /><span class="muted" style="font-size:0.76rem;">${escapeHtml(ev.event_date)} • ${ev.booked_count}/${ev.capacity}</span></td>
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
                <td><button class="btn btn-primary btn-sm btn-save-ev">Apply</button></td>
              </tr>`
            )
            .join('')}
        </tbody>
      </table>
    `;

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

  document.getElementById('admin-login-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    try {
      await api('/api/auth/login', {
        method: 'POST',
        body: { role: 'super_admin', email: fd.get('email'), password: fd.get('password') },
      });
      showToast('Signed in as Super Admin', 'success');
      await checkSession();
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  logoutBtn.addEventListener('click', async () => {
    await api('/api/auth/logout', { method: 'POST' });
    location.reload();
  });

  document.querySelectorAll('.tab-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.tab-btn').forEach((b) => b.classList.remove('active'));
      document.querySelectorAll('.tab-panel').forEach((p) => p.classList.add('hidden'));
      btn.classList.add('active');
      document.getElementById(`tab-${btn.dataset.tab}`).classList.remove('hidden');
    });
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
    await loadBranding();
    await checkSession();
  })();
})();
