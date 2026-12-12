(() => {
  const { api, escapeHtml, showToast, loadBranding, formatDate, policyLabel } = window.App;

  const authView = document.getElementById('club-auth-view');
  const appView = document.getElementById('club-app-view');
  const logoutBtn = document.getElementById('btn-logout');
  const switchClubBtn = document.getElementById('btn-switch-club');
  const returnAdminBtn = document.getElementById('btn-return-admin');
  const adminSwitcher = document.getElementById('admin-club-switcher');
  const createCard = document.getElementById('create-event-card');
  const dashSection = document.getElementById('event-dashboard-section');

  let activeEventId = null;
  let activeEventData = null;
  let activeEventTickets = [];
  let activeEventSeats = [];
  let dashSeatingEditMode = false;
  let dashActiveBrush = 'disabled';
  let dashSeatOverrides = {};
  let socket = null;
  let createVenueData = null;
  let createVenueSeats = [];
  let createSeatOverrides = {}; // seatId -> { status, zone }
  let activeCreateBrush = 'disabled';
  let cachedClubMembers = [];
  let cachedClubEvents = [];

  async function checkSession() {
    let { authenticated, user } = await api('/api/auth/me');
    const wantPicker = new URLSearchParams(window.location.search).get('choose') === '1';
    if (wantPicker && authenticated && user?.role === 'club' && user?.impersonatedByAdmin) {
      await api('/api/auth/return-to-admin', { method: 'POST' });
      const cleanUrl = window.location.pathname;
      window.history.replaceState({}, '', cleanUrl);
      ({ authenticated, user } = await api('/api/auth/me'));
    }

    if (authenticated && user?.role === 'club') {
      authView.classList.add('hidden');
      adminSwitcher.classList.add('hidden');
      appView.classList.remove('hidden');
      logoutBtn.classList.remove('hidden');
      if (user.impersonatedByAdmin) {
        returnAdminBtn.classList.remove('hidden');
        switchClubBtn?.classList.remove('hidden');
      } else {
        returnAdminBtn.classList.add('hidden');
        switchClubBtn?.classList.add('hidden');
      }
      await initClubPortal();
    } else if (authenticated && user?.role === 'super_admin') {
      authView.classList.remove('hidden');
      appView.classList.add('hidden');
      logoutBtn.classList.remove('hidden');
      returnAdminBtn.classList.add('hidden');
      switchClubBtn?.classList.add('hidden');
      await loadAdminClubSwitcher();
    } else {
      authView.classList.remove('hidden');
      adminSwitcher.classList.add('hidden');
      appView.classList.add('hidden');
      logoutBtn.classList.add('hidden');
      returnAdminBtn.classList.add('hidden');
      switchClubBtn?.classList.add('hidden');
    }
  }

  async function loadAdminClubSwitcher() {
    try {
      const { clubs } = await api('/api/admin/clubs');
      adminSwitcher.classList.remove('hidden');
      const sel = document.getElementById('admin-switcher-select');
      if (!clubs.length) {
        sel.innerHTML = '<option value="">No clubs created yet (add one in Super Admin)</option>';
        document.getElementById('btn-admin-enter-club').disabled = true;
      } else {
        document.getElementById('btn-admin-enter-club').disabled = false;
        sel.innerHTML = clubs
          .map((c) => `<option value="${c.id}">${escapeHtml(c.name)} (${escapeHtml(c.contact_email)})</option>`)
          .join('');
      }
    } catch (_) {}
  }

  switchClubBtn?.addEventListener('click', async () => {
    try {
      await api('/api/auth/return-to-admin', { method: 'POST' });
      await checkSession();
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  returnAdminBtn.addEventListener('click', async () => {
    try {
      await api('/api/auth/return-to-admin', { method: 'POST' });
      window.location.href = '/admin.html';
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  document.getElementById('btn-admin-enter-club').addEventListener('click', async () => {
    const clubId = document.getElementById('admin-switcher-select').value;
    if (!clubId) return;
    try {
      await api(`/api/admin/clubs/${clubId}/impersonate`, { method: 'POST' });
      showToast('Entered club portal as Super Admin.', 'success');
      await checkSession();
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  async function initClubPortal() {
    const [{ club, session }, { venues }] = await Promise.all([
      api('/api/club/profile'),
      api('/api/club/venues'),
    ]);

    document.getElementById('club-heading').textContent = club.name;
    const whoBadge = session?.memberName && session.memberName !== club.name
      ? `<span class="pill pill-info">Signed in as ${escapeHtml(session.memberName)} (${escapeHtml(session.memberDesignation || 'Member')})</span> `
      : '';
    document.getElementById('club-approval-badge').innerHTML =
      whoBadge +
      (club.approved
        ? `<span class="pill pill-success">Approved Club &bull; Direct Publishing Enabled</span>`
        : `<span class="pill pill-warning">Pending Super Admin Approval (events will queue for review)</span>`);

    // Populate Club Profile form
    const profForm = document.getElementById('club-profile-form');
    if (profForm) {
      [
        'name', 'category', 'tagline', 'description', 'logo_url',
        'faculty_advisor', 'advisor_email', 'department', 'contact_phone',
        'meeting_venue', 'founded_year', 'instagram_url', 'website_url',
      ].forEach((field) => {
        const input = profForm.querySelector(`[name="${field}"]`);
        if (input) input.value = club[field] || '';
      });
    }

    const venueSelect = document.getElementById('event-venue-select');
    const createForm = document.getElementById('create-event-form');
    const capInput = createForm?.querySelector('[name="capacity"]');
    const policySelect = createForm?.querySelector('[name="seating_policy"]');

    if (!venues.length) {
      venueSelect.innerHTML = '<option value="">No venues added yet (ask Super Admin to add venues)</option>';
    } else {
      venueSelect.innerHTML = venues
        .map(
          (v) =>
            `<option value="${v.id}" data-cap="${v.capacity}" data-policy="${escapeHtml(v.gender_split_default || 'mixed')}">${escapeHtml(v.name)} — ${v.capacity} seats (${v.rows}×${v.seats_per_row}) • ${escapeHtml(v.location)}</option>`
        )
        .join('');

      const renderCreateSeatMap = () => {
        const container = document.getElementById('create-event-seat-map');
        const countBadge = document.getElementById('create-excluded-count');
        if (!container || !createVenueData) return;

        const displaySeats = createVenueSeats.map((s) => {
          const ov = createSeatOverrides[s.id];
          if (s.status === 'disabled') return { ...s, status: 'disabled' };
          if (ov?.status === 'disabled') return { ...s, status: 'disabled' };
          return { ...s, zone: ov?.zone || s.zone, status: 'available' };
        });

        const excludedCount = displaySeats.filter((s) => s.status === 'disabled').length;
        const reservedCount = displaySeats.filter(
          (s) => s.status !== 'disabled' && (s.zone === 'faculty' || s.zone === 'vip')
        ).length;
        const remainingActive = displaySeats.filter(
          (s) => s.status !== 'disabled' && s.zone !== 'faculty' && s.zone !== 'vip'
        ).length;

        if (countBadge) {
          countBadge.textContent = `${excludedCount} excluded • ${reservedCount} faculty/VIP • ${remainingActive} student seats`;
        }
        if (capInput) {
          capInput.max = String(Math.max(1, remainingActive));
          capInput.value = String(Math.max(1, remainingActive));
          capInput.placeholder = `Max ${remainingActive} student seats`;
        }

        window.SeatMap.render(container, {
          seats: displaySeats,
          seatsPerRow: createVenueData.seats_per_row,
          layoutImage: createVenueData.layout_image,
          showZones: true,
          onSeatClick: (seat) => {
            const orig = createVenueSeats.find((s) => s.id === seat.id);
            if (!orig || orig.status === 'disabled') return;
            const current = createSeatOverrides[seat.id];

            if (activeCreateBrush === 'disabled') {
              if (current?.status === 'disabled') {
                delete createSeatOverrides[seat.id];
              } else {
                createSeatOverrides[seat.id] = { status: 'disabled' };
              }
            } else {
              // Paint zone: faculty | vip | male | female | general
              if (current?.zone === activeCreateBrush && current?.status !== 'disabled') {
                delete createSeatOverrides[seat.id];
              } else {
                createSeatOverrides[seat.id] = { zone: activeCreateBrush, status: 'available' };
              }
            }
            renderCreateSeatMap();
          },
        });
      };

      const syncVenueDefaults = async () => {
        const opt = venueSelect.selectedOptions[0];
        if (!opt || !opt.value) return;
        createSeatOverrides = {};
        if (policySelect && opt.dataset.policy) {
          policySelect.value = opt.dataset.policy;
        }
        try {
          const data = await api(`/api/club/venues/${opt.value}/seats`);
          createVenueData = data.venue;
          createVenueSeats = data.seats;
          renderCreateSeatMap();
        } catch (_) {}
      };

      document.querySelectorAll('.create-brush-btn').forEach((btn) => {
        btn.onclick = () => {
          activeCreateBrush = btn.dataset.brush;
          document.querySelectorAll('.create-brush-btn').forEach((b) => {
            b.className = `btn ${b.dataset.brush === 'disabled' ? 'btn-secondary' : 'btn-secondary'} btn-sm create-brush-btn`;
          });
          btn.className = `btn ${activeCreateBrush === 'disabled' ? 'btn-danger' : 'btn-primary'} btn-sm create-brush-btn`;
        };
      });

      const resetExclBtn = document.getElementById('btn-reset-excluded');
      if (resetExclBtn) {
        resetExclBtn.onclick = () => {
          createSeatOverrides = {};
          renderCreateSeatMap();
        };
      }

      venueSelect.onchange = syncVenueDefaults;
      syncVenueDefaults();
    }

    await Promise.all([loadClubEvents(), loadClubMembers(), loadClubAdvisors()]);

    if (typeof window.io === 'function' && !socket) {
      socket = window.io();
      socket.on('event:updated', (payload) => {
        if (activeEventId && Number(payload.eventId) === Number(activeEventId)) {
          loadEventDashboard(activeEventId);
        }
      });
      socket.on(`club:notification:${club.id}`, (notif) => {
        showToast(notif.title || 'New notification from Super Admin', notif.type === 'approved' ? 'success' : 'error');
        loadClubNotifications();
        loadClubEvents();
      });
    }
    await loadClubNotifications();
  }

  async function loadClubNotifications() {
    try {
      const { notifications, unread_count } = await api('/api/club/notifications');
      const card = document.getElementById('club-notifications-card');
      const list = document.getElementById('club-notifications-list');
      const badge = document.getElementById('club-notif-unread');
      if (!card || !list) return;

      if (!notifications || !notifications.length) {
        card.classList.add('hidden');
        return;
      }

      card.classList.remove('hidden');
      if (badge) {
        badge.textContent = unread_count ? `${unread_count} unread` : 'All read';
        badge.className = `pill ${unread_count ? 'pill-warning' : 'pill-muted'}`;
      }

      list.innerHTML = notifications
        .slice(0, 8)
        .map((n) => {
          const bg =
            n.type === 'approved'
              ? 'background:#e7f6ee;border-color:#9dd4be;'
              : n.type === 'rejected'
              ? 'background:#fce8ea;border-color:#e6a4ab;'
              : 'background:var(--bg-elevated);border-color:var(--border);';
          return `
            <div style="padding:11px 14px;border:1.5px solid;border-radius:10px;margin-bottom:8px;${bg}${n.is_read ? 'opacity:0.78;' : ''}">
              <div class="flex-between">
                <strong>${escapeHtml(n.title)}</strong>
                <span class="muted" style="font-size:0.76rem;">${escapeHtml(n.created_at)}</span>
              </div>
              <div style="font-size:0.86rem;margin-top:4px;">${escapeHtml(n.message)}</div>
            </div>`;
        })
        .join('');
    } catch (_) {}
  }

  document.getElementById('btn-mark-notifs-read')?.addEventListener('click', async () => {
    await api('/api/club/notifications/read', { method: 'POST' });
    showToast('Notifications marked as read.', 'info');
    loadClubNotifications();
  });

  async function loadClubMembers() {
    const { members } = await api('/api/club/members');
    cachedClubMembers = members;

    // Populate "Club Members Involved" checkboxes in Create Event form & Dashboard dropdown
    const picker = document.getElementById('create-event-members-picker');
    if (picker) {
      picker.innerHTML = members.length
        ? members
            .map(
              (m) => `
              <label style="display:inline-flex;align-items:center;gap:6px;padding:6px 10px;border:1px solid var(--border);border-radius:8px;background:var(--bg-card);cursor:pointer;margin:0;font-size:0.82rem;">
                <input type="checkbox" class="create-org-cb" value="${m.id}" style="width:auto;min-height:auto;" />
                <span><strong>${escapeHtml(m.name)}</strong> (${escapeHtml(m.designation)})</span>
              </label>`
            )
            .join('')
        : '<span class="muted" style="font-size:0.82rem;">No club members added yet.</span>';
    }
    const dashSelect = document.getElementById('dash-organizer-select');
    if (dashSelect) {
      dashSelect.innerHTML = members.length
        ? members.map((m) => `<option value="${m.id}">${escapeHtml(m.name)} (${escapeHtml(m.designation)})</option>`).join('')
        : '<option value="">Add members in Club Members tab first</option>';
    }

    // Populate "Pass Down Club Position" dropdowns
    const passFrom = document.getElementById('club-pass-from');
    const passTo = document.getElementById('club-pass-to');
    if (passFrom && passTo) {
      const opts = members.length
        ? members.map((m) => `<option value="${m.id}">${escapeHtml(m.name)} — ${escapeHtml(m.designation)}</option>`).join('')
        : '<option value="">Add at least 2 club members first</option>';
      passFrom.innerHTML = opts;
      passTo.innerHTML = opts;
      if (members.length >= 2) passTo.selectedIndex = 1;
    }

    // Populate "Assign from Club Member" dropdown in Event Door Scanner card
    const scanPick = document.getElementById('scanner-member-pick');
    if (scanPick) {
      scanPick.innerHTML =
        '<option value="">-- Pick a Club Member or type custom Gate Scanner --</option>' +
        members
          .map(
            (m) =>
              `<option value="${m.id}" data-name="${escapeHtml(m.name)}" data-roll="${escapeHtml(m.roll_number || '')}" data-email="${escapeHtml(m.email || '')}">${escapeHtml(m.name)} (${escapeHtml(m.designation)})</option>`
          )
          .join('');
    }

    const el = document.getElementById('club-members-table');
    if (!members.length) {
      el.innerHTML = '<div style="padding:18px;" class="muted">No club members added yet. Add your office bearers &amp; coordinators above.</div>';
      return;
    }

    el.innerHTML = `
      <table>
        <thead>
          <tr><th>Member</th><th>Designation</th><th>Roll / Dept / Yr</th><th>Contact</th><th>Portal Login</th><th>Actions</th></tr>
        </thead>
        <tbody>
          ${members
            .map(
              (m) => `
              <tr>
                <td><strong>${escapeHtml(m.name)}</strong></td>
                <td><span class="pill pill-info">${escapeHtml(m.designation)}</span></td>
                <td style="font-size:0.82rem;">${escapeHtml(m.roll_number || '—')}<br /><span class="muted">${escapeHtml(m.department || '')} ${escapeHtml(m.year || '')}</span></td>
                <td style="font-size:0.82rem;">${escapeHtml(m.email)}<br /><span class="muted">${escapeHtml(m.phone || '')}</span></td>
                <td><span class="pill ${m.can_login ? 'pill-success' : 'pill-muted'}">${m.can_login ? 'Login Active' : 'Roster Only'}</span></td>
                <td>
                  <div class="flex-gap">
                    <button class="btn btn-secondary btn-sm" data-edit-member="${m.id}">Edit</button>
                    <button class="btn btn-primary btn-sm" data-member-scanner="${m.id}" data-member-name="${escapeHtml(m.name)}" data-member-roll="${escapeHtml(m.roll_number || '')}" data-member-email="${escapeHtml(m.email || '')}">+ Door Scanner</button>
                    <button class="btn btn-danger btn-sm" data-del-member="${m.id}">Remove</button>
                  </div>
                </td>
              </tr>`
            )
            .join('')}
        </tbody>
      </table>
    `;

    el.querySelectorAll('[data-set-member-pass]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const pwd = prompt(`Set a Club Portal login password (min 6 chars) for ${btn.dataset.memberName}:`);
        if (!pwd) return;
        try {
          await api(`/api/club/members/${btn.dataset.setMemberPass}`, {
            method: 'PATCH',
            body: { can_login: true, password: pwd },
          });
          showToast('Member login enabled / password updated!', 'success');
          loadClubMembers();
        } catch (err) {
          showToast(err.message, 'error');
        }
      });
    });

    el.querySelectorAll('[data-revoke-member]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        await api(`/api/club/members/${btn.dataset.revokeMember}`, {
          method: 'PATCH',
          body: { can_login: false },
        });
        showToast('Member portal login disabled.', 'info');
        loadClubMembers();
      });
    });

    el.querySelectorAll('[data-edit-member]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const mem = cachedClubMembers.find((x) => Number(x.id) === Number(btn.dataset.editMember));
        if (!mem) return;
        const modal = document.getElementById('club-edit-member-modal');
        const form = document.getElementById('club-edit-member-form');
        if (!modal || !form) return;
        ['id', 'name', 'designation', 'roll_number', 'department', 'year', 'email', 'phone'].forEach((k) => {
          const inp = form.querySelector(`[name="${k}"]`);
          if (inp) inp.value = mem[k] || '';
        });
        modal.classList.add('open');
      });
    });

    el.querySelectorAll('[data-member-scanner]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const events = cachedClubEvents || [];
        if (!events.length) {
          showToast('Create an event first before assigning a Door Scanner.', 'error');
          return;
        }
        let targetEv = events[0];
        if (events.length > 1) {
          const listStr = events.map((ev, i) => `${i + 1}. ${ev.title} (${ev.event_date})`).join('\n');
          const choice = prompt(`Assign ${btn.dataset.memberName} as Door Scanner for which event?\n\n${listStr}\n\nEnter event number (1-${events.length}):`, '1');
          if (!choice) return;
          const idx = Number(choice) - 1;
          if (!Number.isInteger(idx) || idx < 0 || idx >= events.length) {
            showToast('Invalid event selection.', 'error');
            return;
          }
          targetEv = events[idx];
        }

        const rawBase = (btn.dataset.memberRoll || btn.dataset.memberEmail.split('@')[0] || btn.dataset.memberName || 'scanner')
          .toLowerCase()
          .replace(/[^a-z0-9]/g, '')
          .slice(0, 18);
        const suggestedUser = `${rawBase || 'gate'}_ev${targetEv.id}`;
        const username = prompt(`Door Scanner username for ${btn.dataset.memberName} (${targetEv.title}):`, suggestedUser);
        if (!username || !username.trim()) return;
        const password = prompt(`Set Door Scanner PIN / Password (min 4 chars) for ${btn.dataset.memberName}:`);
        if (!password || password.length < 4) {
          showToast('Scanner PIN/Password must be at least 4 characters.', 'error');
          return;
        }
        try {
          await api(`/api/club/events/${targetEv.id}/scanners`, {
            method: 'POST',
            body: {
              name: `${btn.dataset.memberName} (Door Scanner)`,
              username: username.trim(),
              password,
            },
          });
          showToast(`Door Scanner created for ${btn.dataset.memberName}! Username: ${username.trim()}`, 'success');
          if (activeEventId === targetEv.id) await loadEventDashboard(activeEventId);
          await loadClubEvents();
        } catch (err) {
          showToast(err.message || 'Failed to create Door Scanner.', 'error');
        }
      });
    });

    el.querySelectorAll('[data-del-member]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        if (!confirm('Remove this member from the club?')) return;
        await api(`/api/club/members/${btn.dataset.delMember}`, { method: 'DELETE' });
        showToast('Member removed.', 'success');
        loadClubMembers();
      });
    });
  }

  async function loadClubEvents() {
    const { events } = await api('/api/club/events');
    cachedClubEvents = events || [];
    const container = document.getElementById('club-events-list');

    if (!events.length) {
      container.innerHTML = '<div style="padding:20px;" class="muted">No events created yet. Click "+ Create New Event" to schedule one.</div>';
      return;
    }

    container.innerHTML = `
      <table>
        <thead>
          <tr>
            <th>Event</th>
            <th>Venue &amp; Schedule</th>
            <th>Status</th>
            <th>Booked / Checked In</th>
            <th>Scanners</th>
            <th>Actions</th>
          </tr>
        </thead>
        <tbody>
          ${events
            .map(
              (ev) => `
              <tr>
                <td>
                  <strong>${escapeHtml(ev.title)}</strong><br />
                  <span class="muted" style="font-size:0.78rem;">${escapeHtml(ev.category)} &bull; ${escapeHtml(policyLabel(ev.seating_policy))}</span>
                </td>
                <td>
                  ${escapeHtml(ev.venue_name)}<br />
                  <span class="muted" style="font-size:0.78rem;">${escapeHtml(formatDate(ev.event_date))} (${ev.start_time}–${ev.end_time})</span>
                </td>
                <td><span class="pill ${ev.status === 'published' ? 'pill-success' : ev.status === 'cancelled' ? 'pill-danger' : 'pill-warning'}">${escapeHtml(ev.status)}</span></td>
                <td><strong>${ev.booked_count}</strong> / ${ev.capacity} <span class="muted">(${ev.checked_in_count} in)</span></td>
                <td>${ev.scanner_count}</td>
                <td>
                  <div class="flex-gap">
                    <button class="btn btn-primary btn-sm" data-open-dash="${ev.id}">Dashboard</button>
                    <button class="btn btn-secondary btn-sm" data-open-review="${ev.id}">Calendar Photos</button>
                    <a href="/scanner.html?event_id=${ev.id}" class="btn btn-secondary btn-sm">Scan</a>
                    <button type="button" class="btn btn-danger btn-sm" data-del-club-ev="${ev.id}" data-title="${escapeHtml(ev.title)}" data-booked="${ev.booked_count || 0}">Remove</button>
                  </div>
                </td>
              </tr>`
            )
            .join('')}
        </tbody>
      </table>
    `;

    container.querySelectorAll('[data-open-dash]').forEach((btn) => {
      btn.addEventListener('click', () => loadEventDashboard(Number(btn.dataset.openDash)));
    });
    container.querySelectorAll('[data-open-review]').forEach((btn) => {
      btn.addEventListener('click', () => {
        activeEventId = Number(btn.dataset.openReview);
        document.getElementById('club-review-modal')?.classList.add('open');
      });
    });
    container.querySelectorAll('[data-del-club-ev]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const evId = Number(btn.dataset.delClubEv);
        const title = btn.dataset.title || 'this event';
        const booked = Number(btn.dataset.booked || 0);
        const msg = booked > 0
          ? `Permanently remove "${title}"?\n\nThis will delete ${booked} active student booking(s), seat assignments, and scanner accounts, and notify Super Admin. This cannot be undone.`
          : `Permanently remove "${title}"?\n\nSuper Admin will be notified. This cannot be undone.`;
        if (!confirm(msg)) return;
        btn.disabled = true;
        try {
          const res = await api(`/api/club/events/${evId}`, { method: 'DELETE' });
          showToast(res.message || `Removed "${title}".`, 'success');
          if (activeEventId === evId) {
            activeEventId = null;
            activeEventData = null;
            dashSection.classList.add('hidden');
          }
          await loadClubEvents();
        } catch (err) {
          showToast(err.message || 'Failed to remove event.', 'error');
          btn.disabled = false;
        }
      });
    });
  }

  async function loadEventDashboard(eventId) {
    activeEventId = eventId;
    if (socket) socket.emit('join:event', eventId);

    const data = await api(`/api/club/events/${eventId}/dashboard`);
    const { scanners } = await api(`/api/club/events/${eventId}/scanners`);
    activeEventData = data.event;

    dashSection.classList.remove('hidden');
    document.getElementById('dash-event-title').textContent = data.event.title;
    document.getElementById('dash-event-meta').textContent = `${data.event.venue_name} • ${formatDate(data.event.event_date)} • ${data.event.start_time}–${data.event.end_time} • ${policyLabel(data.event.seating_policy)}`;
    document.getElementById('dash-scanner-link').href = `/scanner.html?event_id=${eventId}`;
    document.getElementById('dash-csv-link').href = `/api/club/events/${eventId}/export.csv`;
    const tableCsvLink = document.getElementById('dash-table-csv-link');
    if (tableCsvLink) tableCsvLink.href = `/api/club/events/${eventId}/export.csv`;

    const s = data.stats;
    document.getElementById('dash-kpis').innerHTML = `
      <div class="kpi-card"><div class="kpi-label">Total Capacity</div><div class="kpi-value">${s.total_seats}</div></div>
      <div class="kpi-card"><div class="kpi-label">Booked</div><div class="kpi-value" style="color:#fbbf24">${s.booked}</div></div>
      <div class="kpi-card"><div class="kpi-label">Checked In</div><div class="kpi-value" style="color:#34d399">${s.checked_in}</div></div>
      <div class="kpi-card"><div class="kpi-label">Pending Scan</div><div class="kpi-value" style="color:#60a5fa">${s.pending_scan}</div></div>
      <div class="kpi-card"><div class="kpi-label">Remaining</div><div class="kpi-value">${s.remaining}</div></div>
      <div class="kpi-card"><div class="kpi-label">Re-Checks</div><div class="kpi-value" style="color:#c084fc">${s.recheck_scans}</div></div>
    `;

    const recheckInput = document.getElementById('recheck-label-input');
    const recheckBtn = document.getElementById('btn-toggle-recheck');
    recheckInput.value = data.event.recheck_window_label || 'Post-Lunch Session';
    recheckBtn.textContent = data.event.recheck_mode ? 'Disable Re-Check (ACTIVE)' : 'Enable Re-Check';
    recheckBtn.className = data.event.recheck_mode ? 'btn btn-success btn-sm' : 'btn btn-secondary btn-sm';

    activeEventSeats = data.seats || [];
    dashSeatOverrides = {};
    dashSeatingEditMode = false;
    document.getElementById('dash-seating-editor')?.classList.add('hidden');
    const toggleSeatingBtn = document.getElementById('btn-toggle-dash-seating');
    if (toggleSeatingBtn) {
      const noSeatsYet = data.event.requires_seating === 0 || activeEventSeats.length === 0;
      toggleSeatingBtn.textContent = noSeatsYet ? 'Enable Venue Seating Plan' : 'Edit Seating Plan';
      toggleSeatingBtn.classList.toggle('hidden', data.event.requires_qr === 0);
    }
    const editPolicySel = document.getElementById('dash-edit-policy');
    const editAllocSel = document.getElementById('dash-edit-alloc');
    if (editPolicySel) editPolicySel.value = data.event.seating_policy || 'mixed';
    if (editAllocSel) editAllocSel.value = data.event.allocation_mode || 'next_available';

    renderDashSeatMap();

    const scannersEl = document.getElementById('event-scanners-list');
    scannersEl.innerHTML = scanners.length
      ? scanners
          .map(
            (sc) => `
            <div class="flex-between" style="padding:8px 10px;border:1px solid var(--border);border-radius:8px;margin-bottom:6px;font-size:0.84rem;">
              <div><strong>${escapeHtml(sc.name)}</strong> <span class="muted">(@${escapeHtml(sc.username)})</span></div>
              <button class="btn btn-danger btn-sm" data-del-scanner="${sc.id}">Remove</button>
            </div>`
          )
          .join('')
      : '<div class="muted" style="font-size:0.82rem;">No dedicated door scanners yet. Add one above for gate volunteers.</div>';

    scannersEl.querySelectorAll('[data-del-scanner]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        await api(`/api/club/events/${eventId}/scanners/${btn.dataset.delScanner}`, { method: 'DELETE' });
        showToast('Scanner removed.', 'success');
        loadEventDashboard(eventId);
      });
    });

    // Club Members Involved in this Event
    const orgsEl = document.getElementById('event-organizers-list');
    if (orgsEl) {
      const orgs = data.organizers || [];
      orgsEl.innerHTML = orgs.length
        ? orgs
            .map(
              (o) => `
              <div class="flex-between" style="padding:8px 10px;border:1px solid var(--border);border-radius:8px;margin-bottom:6px;font-size:0.84rem;background:var(--bg-card);">
                <div>
                  <strong>${escapeHtml(o.name)}</strong> <span class="pill pill-info">${escapeHtml(o.role_in_event)}</span><br />
                  <span class="muted" style="font-size:0.75rem;">${escapeHtml(o.roll_number || o.email)}</span>
                </div>
                <button class="btn btn-danger btn-sm" data-del-org="${o.id}">Remove</button>
              </div>`
            )
            .join('')
        : '<div class="muted" style="font-size:0.82rem;">No club members assigned to this event yet.</div>';

      orgsEl.querySelectorAll('[data-del-org]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          await api(`/api/club/events/${eventId}/organizers/${btn.dataset.delOrg}`, { method: 'DELETE' });
          showToast('Member removed from event team.', 'success');
          loadEventDashboard(eventId);
        });
      });
    }

    activeEventTickets = data.tickets || [];
    const deptSel = document.getElementById('dash-attendee-dept');
    if (deptSel) {
      const prevDept = deptSel.value || 'all';
      const depts = [...new Set(activeEventTickets.map((t) => (t.department || '').trim()).filter(Boolean))].sort();
      deptSel.innerHTML = `<option value="all">All Depts</option>${depts
        .map((d) => `<option value="${escapeHtml(d)}">${escapeHtml(d)}</option>`)
        .join('')}`;
      if (depts.includes(prevDept)) deptSel.value = prevDept;
    }
    renderAttendeesTable();
  }

  function renderAttendeesTable() {
    const attTable = document.getElementById('dash-attendees-table');
    const countBadge = document.getElementById('dash-attendees-count');
    const q = (document.getElementById('dash-attendee-search')?.value || '').trim().toLowerCase();
    const statusFilter = document.getElementById('dash-attendee-status')?.value || 'all';
    const deptFilter = document.getElementById('dash-attendee-dept')?.value || 'all';
    const sortBy = document.getElementById('dash-attendee-sort')?.value || 'booked_asc';

    const filtered = activeEventTickets
      .filter((t) => {
        if (statusFilter !== 'all' && t.status !== statusFilter) return false;
        if (deptFilter !== 'all' && (t.department || '').trim() !== deptFilter) return false;
        if (!q) return true;
        const hay = [
          t.attendee_name,
          t.roll_number,
          t.email,
          t.phone,
          t.department,
          t.section,
          t.year,
          t.seat_label,
          t.status,
        ]
          .join(' ')
          .toLowerCase();
        return hay.includes(q);
      })
      .sort((a, b) => {
        if (sortBy === 'booked_asc') {
          return String(a.booked_at || '').localeCompare(String(b.booked_at || '')) || (a.id - b.id);
        }
        if (sortBy === 'booked_desc') {
          return String(b.booked_at || '').localeCompare(String(a.booked_at || '')) || (b.id - a.id);
        }
        if (sortBy === 'name_asc') {
          return String(a.attendee_name || '').localeCompare(String(b.attendee_name || ''));
        }
        if (sortBy === 'roll_asc') {
          return String(a.roll_number || '').localeCompare(String(b.roll_number || ''));
        }
        if (sortBy === 'seat_asc') {
          return String(a.seat_label || 'ZZZ').localeCompare(String(b.seat_label || 'ZZZ'), undefined, { numeric: true });
        }
        if (sortBy === 'checkin_asc') {
          if (a.checked_in_at && !b.checked_in_at) return -1;
          if (!a.checked_in_at && b.checked_in_at) return 1;
          return String(a.checked_in_at || '').localeCompare(String(b.checked_in_at || ''));
        }
        return 0;
      });

    if (countBadge) {
      countBadge.textContent =
        filtered.length === activeEventTickets.length
          ? `${activeEventTickets.length} students`
          : `${filtered.length} of ${activeEventTickets.length}`;
    }

    const cancelledCount = activeEventTickets.filter((t) => t.status === 'cancelled').length;
    const checkedInCount = activeEventTickets.filter((t) => t.status === 'checked_in').length;
    const bookedOnlyCount = activeEventTickets.filter((t) => t.status === 'booked').length;
    const setTxt = (id, val) => { const n = document.getElementById(id); if (n) n.textContent = String(val); };
    setTxt('pill-cnt-all', activeEventTickets.length);
    setTxt('pill-cnt-checkedin', checkedInCount);
    setTxt('pill-cnt-booked', bookedOnlyCount);
    setTxt('pill-cnt-cancelled', cancelledCount);
    document.querySelectorAll('.dash-status-pill').forEach((p) => {
      const isActive = p.dataset.statusPill === statusFilter;
      p.className = `btn ${isActive ? 'btn-primary' : 'btn-secondary'} btn-sm dash-status-pill`;
    });

    const clearBtn = document.getElementById('btn-clear-cancelled-tickets');
    if (clearBtn) {
      clearBtn.classList.toggle('hidden', cancelledCount === 0);
      clearBtn.textContent = `Clear Cancelled (${cancelledCount})`;
    }

    attTable.innerHTML = filtered.length
      ? `<table>
          <thead>
            <tr>
              <th>#</th>
              <th>Name</th>
              <th>Roll Number</th>
              <th>Email</th>
              <th>Phone</th>
              <th>Dept</th>
              <th>Sec</th>
              <th>Year</th>
              <th>Gender</th>
              <th>Seat</th>
              <th>Status</th>
              <th>Booked At</th>
              <th>Checked In</th>
              <th>Action</th>
            </tr>
          </thead>
          <tbody>
            ${filtered
              .map(
                (t, idx) => `
                <tr>
                  <td class="muted">${idx + 1}</td>
                  <td><strong>${escapeHtml(t.attendee_name)}</strong></td>
                  <td><code>${escapeHtml(t.roll_number)}</code></td>
                  <td style="font-size:0.82rem;">${escapeHtml(t.email)}</td>
                  <td style="font-size:0.82rem;">${escapeHtml(t.phone || '—')}</td>
                  <td>${escapeHtml(t.department || '—')}</td>
                  <td>${escapeHtml(t.section || '—')}</td>
                  <td>${escapeHtml(t.year || '—')}</td>
                  <td>${escapeHtml(t.gender || '—')}</td>
                  <td><strong>${escapeHtml(t.seat_label || '—')}</strong></td>
                  <td><span class="pill ${t.status === 'checked_in' ? 'pill-success' : t.status === 'cancelled' ? 'pill-danger' : 'pill-warning'}">${escapeHtml(t.status)}</span></td>
                  <td style="font-size:0.78rem;">${escapeHtml(t.booked_at || '—')}</td>
                  <td style="font-size:0.78rem;">${escapeHtml(t.checked_in_at || '—')}</td>
                  <td>${
                    t.status === 'cancelled' || t.status === 'checked_in'
                      ? `<button type="button" class="btn btn-danger btn-sm" data-del-ticket="${t.id}" data-status="${escapeHtml(t.status)}" data-name="${escapeHtml(t.attendee_name)}" data-roll="${escapeHtml(t.roll_number)}" data-seat="${escapeHtml(t.seat_label || '')}">Remove</button>`
                      : '<span class="muted">—</span>'
                  }</td>
                </tr>`
              )
              .join('')}
          </tbody>
        </table>`
      : `<div style="padding:18px;" class="muted">${activeEventTickets.length ? 'No students match your search/filter.' : 'No bookings yet for this event.'}</div>`;

    attTable.querySelectorAll('[data-del-ticket]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        if (!activeEventId) return;
        const isCheckedIn = btn.dataset.status === 'checked_in';
        if (isCheckedIn) {
          const seatMsg = btn.dataset.seat ? ` Their assigned seat (${btn.dataset.seat}) will be freed back to available.` : '';
          if (!confirm(`Remove checked-in attendee ${btn.dataset.name} (${btn.dataset.roll})?${seatMsg}`)) return;
        }
        btn.disabled = true;
        try {
          const res = await api(`/api/club/events/${activeEventId}/tickets/${btn.dataset.delTicket}`, { method: 'DELETE' });
          showToast(res.message || 'Record removed.', 'success');
          await loadEventDashboard(activeEventId);
        } catch (err) {
          showToast(err.message || 'Failed to remove record.', 'error');
          btn.disabled = false;
        }
      });
    });
  }

  document.getElementById('btn-clear-cancelled-tickets')?.addEventListener('click', async () => {
    if (!activeEventId) return;
    if (!confirm('Remove all cancelled ticket records from this event table? Active and checked-in students will not be affected.')) return;
    const btn = document.getElementById('btn-clear-cancelled-tickets');
    btn.disabled = true;
    try {
      const res = await api(`/api/club/events/${activeEventId}/tickets/cancelled`, { method: 'DELETE' });
      showToast(res.message || 'Cancelled records cleared.', 'success');
      await loadEventDashboard(activeEventId);
    } catch (err) {
      showToast(err.message || 'Failed to clear cancelled records.', 'error');
    } finally {
      btn.disabled = false;
    }
  });

  document.getElementById('dash-attendee-search')?.addEventListener('input', renderAttendeesTable);
  document.getElementById('dash-attendee-sort')?.addEventListener('change', renderAttendeesTable);
  document.getElementById('dash-attendee-dept')?.addEventListener('change', renderAttendeesTable);
  document.getElementById('dash-attendee-status')?.addEventListener('change', renderAttendeesTable);
  document.querySelectorAll('.dash-status-pill').forEach((btn) => {
    btn.addEventListener('click', () => {
      const sel = document.getElementById('dash-attendee-status');
      if (sel) sel.value = btn.dataset.statusPill || 'all';
      renderAttendeesTable();
    });
  });

  function renderDashSeatMap() {
    if (!activeEventData) return;
    const displaySeats = activeEventSeats.map((s) => {
      if (s.status === 'booked' || s.status === 'checked_in') return s;
      const ov = dashSeatOverrides[s.id];
      if (!ov) return s;
      if (ov.status === 'disabled') return { ...s, status: 'disabled' };
      return { ...s, zone: ov.zone || s.zone, status: 'available' };
    });

    window.SeatMap.render(document.getElementById('dash-seat-map'), {
      seats: displaySeats,
      seatsPerRow: activeEventData.venue_seats_per_row,
      layoutImage: activeEventData.venue_layout_image,
      showZones: true,
      onSeatClick: (seat) => {
        const orig = activeEventSeats.find((s) => s.id === seat.id);
        if (dashSeatingEditMode && orig && orig.status !== 'booked' && orig.status !== 'checked_in') {
          const cur = dashSeatOverrides[seat.id];
          if (dashActiveBrush === 'disabled') {
            if (cur?.status === 'disabled' || (!cur && orig.status === 'disabled')) {
              dashSeatOverrides[seat.id] = { zone: orig.zone || 'general', status: 'available' };
            } else {
              dashSeatOverrides[seat.id] = { status: 'disabled' };
            }
          } else {
            dashSeatOverrides[seat.id] = { zone: dashActiveBrush, status: 'available' };
          }
          renderDashSeatMap();
          return;
        }
        const box = document.getElementById('seat-inspector-body');
        if (!seat.attendee_name) {
          box.innerHTML = `<strong>Seat ${escapeHtml(seat.label)}</strong><br />Zone: ${escapeHtml(seat.zone.toUpperCase())}<br />Status: ${escapeHtml(seat.status.toUpperCase())}<br /><span class="muted">No attendee assigned yet.</span>`;
        } else {
          box.innerHTML = `
            <div style="font-size:1.1rem;font-weight:800;margin-bottom:6px;">Seat ${escapeHtml(seat.label)}</div>
            <div><strong>Attendee:</strong> ${escapeHtml(seat.attendee_name)}</div>
            <div><strong>Roll No:</strong> ${escapeHtml(seat.roll_number)}</div>
            <div><strong>Domain / Sec / Year:</strong> ${escapeHtml(seat.department || '-')} / ${escapeHtml(seat.section || '-')} / ${escapeHtml(seat.year || '-')}</div>
            <div><strong>Gender:</strong> ${escapeHtml(seat.gender)}</div>
            <div><strong>Checked In:</strong> ${escapeHtml(seat.checked_in_at || 'Not yet')}</div>
          `;
        }
      },
    });
  }

  document.getElementById('btn-toggle-dash-seating')?.addEventListener('click', async () => {
    if (!activeEventId || !activeEventData) return;
    // If event currently has no seat map (created as QR Pass Only), clone the venue's seat grid in 1 click!
    if (activeEventData.requires_seating === 0 || activeEventSeats.length === 0) {
      const btn = document.getElementById('btn-toggle-dash-seating');
      if (btn) {
        btn.disabled = true;
        btn.textContent = 'Loading Venue Seats...';
      }
      try {
        const res = await api(`/api/club/events/${activeEventId}/seating`, {
          method: 'PATCH',
          body: {
            enable_seating: true,
            seating_policy: activeEventData.seating_policy || 'mixed',
            allocation_mode: activeEventData.allocation_mode || 'next_available',
          },
        });
        showToast(res.message || 'Venue seating plan enabled!', 'success');
        await loadEventDashboard(activeEventId);
      } catch (err) {
        showToast(err.message || 'Failed to enable seating plan.', 'error');
      } finally {
        if (btn) btn.disabled = false;
      }
      return;
    }

    dashSeatingEditMode = !dashSeatingEditMode;
    document.getElementById('dash-seating-editor')?.classList.toggle('hidden', !dashSeatingEditMode);
    const btn = document.getElementById('btn-toggle-dash-seating');
    if (btn) btn.textContent = dashSeatingEditMode ? 'Close Editor' : 'Edit Seating Plan';
    if (!dashSeatingEditMode) {
      dashSeatOverrides = {};
      renderDashSeatMap();
    }
  });

  document.getElementById('btn-cancel-dash-seating')?.addEventListener('click', () => {
    dashSeatingEditMode = false;
    dashSeatOverrides = {};
    document.getElementById('dash-seating-editor')?.classList.add('hidden');
    const btn = document.getElementById('btn-toggle-dash-seating');
    if (btn) btn.textContent = 'Edit Seating Plan';
    renderDashSeatMap();
  });

  document.querySelectorAll('.dash-brush-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      dashActiveBrush = btn.dataset.brush;
      document.querySelectorAll('.dash-brush-btn').forEach((b) => {
        b.className = 'btn btn-secondary btn-sm dash-brush-btn';
      });
      btn.className = `btn ${dashActiveBrush === 'disabled' ? 'btn-danger' : 'btn-primary'} btn-sm dash-brush-btn`;
    });
  });

  document.getElementById('btn-save-dash-seating')?.addEventListener('click', async () => {
    if (!activeEventId) return;
    const btn = document.getElementById('btn-save-dash-seating');
    btn.disabled = true;
    try {
      const res = await api(`/api/club/events/${activeEventId}/seating`, {
        method: 'PATCH',
        body: {
          seating_policy: document.getElementById('dash-edit-policy')?.value,
          allocation_mode: document.getElementById('dash-edit-alloc')?.value,
          seat_overrides: dashSeatOverrides,
        },
      });
      showToast(res.message || 'Seating plan updated & Super Admin notified!', 'success');
      await loadEventDashboard(activeEventId);
    } catch (err) {
      showToast(err.message || 'Failed to update seating plan.', 'error');
    } finally {
      btn.disabled = false;
    }
  });

  document.getElementById('club-login-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    try {
      await api('/api/auth/login', {
        method: 'POST',
        body: { role: 'club', email: fd.get('email'), password: fd.get('password') },
      });
      showToast('Signed in to Club Portal!', 'success');
      await checkSession();
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  // Dynamic "+ Add Another Advisor" row on New Club Registration
  document.getElementById('btn-reg-add-advisor')?.addEventListener('click', () => {
    const list = document.getElementById('reg-advisors-list');
    if (!list) return;
    const row = document.createElement('div');
    row.className = 'reg-advisor-row';
    row.style.cssText = 'padding:10px;border:1px solid var(--border);border-radius:10px;background:#fff;margin-bottom:8px;';
    row.innerHTML = `
      <div class="flex-between" style="margin-bottom:6px;">
        <span class="muted" style="font-size:0.78rem;font-weight:700;">Additional Faculty Advisor</span>
        <button type="button" class="btn btn-danger btn-sm btn-rm-reg-adv">Remove</button>
      </div>
      <div class="form-row">
        <div class="form-group"><label>Advisor Name *</label><input class="reg-adv-name" required placeholder="e.g. Dr. Suresh Babu" /></div>
        <div class="form-group"><label>Designation</label><input class="reg-adv-desig" value="Co-Advisor" placeholder="Faculty Advisor / Co-Advisor" /></div>
      </div>
      <div class="form-row">
        <div class="form-group"><label>Department</label><input class="reg-adv-dept" placeholder="e.g. CSE / ECE" /></div>
        <div class="form-group"><label>Advisor Email</label><input class="reg-adv-email" type="email" placeholder="advisor@amrita.edu" /></div>
        <div class="form-group"><label>Advisor Phone</label><input class="reg-adv-phone" type="tel" placeholder="Mobile" /></div>
      </div>
    `;
    row.querySelector('.btn-rm-reg-adv')?.addEventListener('click', () => row.remove());
    list.appendChild(row);
  });

  document.getElementById('club-register-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const advisors = Array.from(document.querySelectorAll('#reg-advisors-list .reg-advisor-row'))
      .map((row) => ({
        name: row.querySelector('.reg-adv-name')?.value.trim() || '',
        designation: row.querySelector('.reg-adv-desig')?.value.trim() || 'Faculty Advisor',
        department: row.querySelector('.reg-adv-dept')?.value.trim() || '',
        email: row.querySelector('.reg-adv-email')?.value.trim() || '',
        phone: row.querySelector('.reg-adv-phone')?.value.trim() || '',
      }))
      .filter((a) => a.name);
    fd.set('advisors', JSON.stringify(advisors));

    try {
      const res = await api('/api/auth/club/register', {
        method: 'POST',
        body: fd,
      });
      showToast(res.message, 'success');
      e.target.reset();
      // Remove any extra advisor rows beyond the first
      document.querySelectorAll('#reg-advisors-list .reg-advisor-row').forEach((r, idx) => {
        if (idx > 0) r.remove();
      });
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  logoutBtn.addEventListener('click', async () => {
    await api('/api/auth/logout', { method: 'POST' });
    location.reload();
  });

  document.getElementById('btn-toggle-create').addEventListener('click', () => createCard.classList.toggle('hidden'));
  document.getElementById('btn-close-create').addEventListener('click', () => createCard.classList.add('hidden'));

  document.getElementById('create-event-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    fd.set('seat_overrides', JSON.stringify(createSeatOverrides));
    const selectedOrgs = Array.from(document.querySelectorAll('.create-org-cb:checked')).map((cb) => Number(cb.value));
    fd.set('organizer_member_ids', JSON.stringify(selectedOrgs));
    try {
      const res = await api('/api/club/events', { method: 'POST', body: fd });
      showToast(res.message, 'success');
      e.target.reset();
      createSeatOverrides = {};
      createCard.classList.add('hidden');
      await loadClubEvents();
      if (res.event?.id) await loadEventDashboard(res.event.id);
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  document.getElementById('btn-toggle-recheck').addEventListener('click', async () => {
    if (!activeEventId || !activeEventData) return;
    const enabled = !activeEventData.recheck_mode;
    const label = document.getElementById('recheck-label-input').value.trim();
    try {
      await api(`/api/club/events/${activeEventId}`, {
        method: 'PATCH',
        body: { recheck_mode: enabled, recheck_window_label: label },
      });
      showToast(enabled ? 'Re-Check Mode Enabled!' : 'Re-Check Mode Disabled.', 'success');
      await loadEventDashboard(activeEventId);
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  document.getElementById('scanner-member-pick')?.addEventListener('change', (e) => {
    const opt = e.target.selectedOptions[0];
    if (!opt || !opt.value) return;
    const mName = opt.dataset.name || '';
    const rawBase = (opt.dataset.roll || (opt.dataset.email || '').split('@')[0] || mName)
      .toLowerCase()
      .replace(/[^a-z0-9]/g, '')
      .slice(0, 18);
    const nameIn = document.getElementById('scanner-name-input');
    const userIn = document.getElementById('scanner-user-input');
    const passIn = document.getElementById('scanner-pass-input');
    if (nameIn) nameIn.value = `${mName} (Door Scanner)`;
    if (userIn) userIn.value = `${rawBase || 'gate'}_ev${activeEventId || ''}`;
    if (passIn) passIn.focus();
  });

  document.getElementById('create-scanner-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!activeEventId) return;
    const fd = new FormData(e.target);
    try {
      await api(`/api/club/events/${activeEventId}/scanners`, {
        method: 'POST',
        body: Object.fromEntries(fd.entries()),
      });
      showToast('Event scanner account created!', 'success');
      e.target.reset();
      await loadEventDashboard(activeEventId);
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  document.getElementById('assign-event-organizer-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!activeEventId) return;
    const fd = new FormData(e.target);
    const body = Object.fromEntries(fd.entries());
    if (!body.club_member_id) {
      showToast('Add club members in the Club Members tab first.', 'error');
      return;
    }
    try {
      const res = await api(`/api/club/events/${activeEventId}/organizers`, {
        method: 'POST',
        body,
      });
      showToast(res.message, 'success');
      await loadEventDashboard(activeEventId);
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  // ---- Club Add Single Student & Bulk CSV Import ----
  const bulkFileInput = document.getElementById('bulk-csv-file');
  const bulkTextInput = document.getElementById('bulk-csv-text');
  const bulkResultEl = document.getElementById('bulk-import-result');

  bulkFileInput.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const text = await file.text();
    bulkTextInput.value = text;
    showToast(`Loaded ${file.name} into import box.`, 'info');
  });

  document.getElementById('btn-download-sample-csv').addEventListener('click', () => {
    const sample = [
      'Name,Roll Number,Email,Section,Year,Gender,Phone',
      'Aarav Nair,AV.SC.U4CSE22001,aarav@amrita.edu,A,3rd Year,M,9876543210',
      'Meera Menon,AV.SC.U4CSE22002,meera@amrita.edu,B,3rd Year,F,9876543211',
    ].join('\r\n');
    const blob = new Blob([sample], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'sample-student-list.csv';
    a.click();
    URL.revokeObjectURL(url);
  });

  function renderImportResult(res) {
    bulkResultEl.classList.remove('hidden');
    const skippedHtml = (res.skipped || []).length
      ? `<div style="margin-top:8px;font-size:0.82rem;color:#8c5a14;">
           <strong>Skipped rows:</strong>
           <ul style="margin:4px 0 0 18px;padding:0;">
             ${res.skipped.map((s) => `<li>Row ${s.row} (${escapeHtml(s.roll_number || s.email || 'blank')}): ${escapeHtml(s.reason)}</li>`).join('')}
           </ul>
         </div>`
      : '';
    bulkResultEl.innerHTML = `
      <div style="padding:12px 14px;border-radius:10px;background:rgba(16,185,129,0.14);border:1px solid rgba(16,185,129,0.4);">
        <strong>${escapeHtml(res.message)}</strong>
        ${skippedHtml}
      </div>
    `;
  }

  document.getElementById('club-add-single-student-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!activeEventId) return;
    const fd = new FormData(e.target);
    const student = Object.fromEntries(fd.entries());
    try {
      const res = await api(`/api/club/events/${activeEventId}/students/bulk`, {
        method: 'POST',
        body: { students: [student], send_emails: document.getElementById('bulk-send-emails').checked },
      });
      showToast(res.message, res.addedCount ? 'success' : 'error');
      renderImportResult(res);
      if (res.addedCount) e.target.reset();
      await loadEventDashboard(activeEventId);
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  document.getElementById('club-bulk-import-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!activeEventId) return;
    const csv_text = bulkTextInput.value.trim();
    if (!csv_text) {
      showToast('Paste student rows or upload a CSV file first.', 'error');
      return;
    }
    try {
      const res = await api(`/api/club/events/${activeEventId}/students/bulk`, {
        method: 'POST',
        body: { csv_text, send_emails: document.getElementById('bulk-send-emails').checked },
      });
      showToast(res.message, res.addedCount ? 'success' : 'error');
      renderImportResult(res);
      if (res.addedCount) {
        bulkTextInput.value = '';
        bulkFileInput.value = '';
      }
      await loadEventDashboard(activeEventId);
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  // ---- Club Portal Tabs, Members & Profile Forms ----
  document.querySelectorAll('.club-tab-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.club-tab-btn').forEach((b) => b.classList.remove('active'));
      document.querySelectorAll('.club-tab-panel').forEach((p) => p.classList.add('hidden'));
      btn.classList.add('active');
      document.getElementById(`club-tab-${btn.dataset.clubTab}`).classList.remove('hidden');
    });
  });

  document.getElementById('add-club-member-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const body = Object.fromEntries(fd.entries());
    body.can_login = e.target.querySelector('[name="can_login"]').checked;
    try {
      const res = await api('/api/club/members', { method: 'POST', body });
      showToast(res.message, 'success');
      e.target.reset();
      await loadClubMembers();
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  document.getElementById('club-pass-down-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const fromId = fd.get('from_member_id');
    const toId = fd.get('to_member_id');
    if (!fromId || !toId || fromId === toId) {
      showToast('Please select two different club members for handover.', 'error');
      return;
    }
    const fromTxt = document.getElementById('club-pass-from')?.selectedOptions[0]?.textContent || 'outgoing member';
    const toTxt = document.getElementById('club-pass-to')?.selectedOptions[0]?.textContent || 'incoming member';
    if (!confirm(`Pass down position from:\n${fromTxt}\n\nto:\n${toTxt}?`)) return;
    try {
      const res = await api('/api/club/members/pass-down', {
        method: 'POST',
        body: Object.fromEntries(fd.entries()),
      });
      showToast(res.message || 'Position passed down!', 'success');
      e.target.reset();
      await loadClubMembers();
    } catch (err) {
      showToast(err.message || 'Failed to pass down position.', 'error');
    }
  });

  async function loadClubAdvisors() {
    const { advisors } = await api('/api/club/advisors');
    const el = document.getElementById('club-advisors-table');
    if (!el) return;
    if (!advisors.length) {
      el.innerHTML = '<div style="padding:16px;" class="muted">No faculty advisors added yet. Use the form above to add one or more advisors.</div>';
      return;
    }
    el.innerHTML = `
      <table>
        <thead>
          <tr><th>Advisor Name</th><th>Role</th><th>Department</th><th>Email / Phone</th><th>Action</th></tr>
        </thead>
        <tbody>
          ${advisors
            .map(
              (a) => `
              <tr>
                <td><strong>${escapeHtml(a.name)}</strong></td>
                <td><span class="pill pill-info">${escapeHtml(a.designation)}</span></td>
                <td>${escapeHtml(a.department || '—')}</td>
                <td style="font-size:0.82rem;">${escapeHtml(a.email || '—')}<br /><span class="muted">${escapeHtml(a.phone || '')}</span></td>
                <td><button class="btn btn-danger btn-sm" data-del-advisor="${a.id}">Remove</button></td>
              </tr>`
            )
            .join('')}
        </tbody>
      </table>
    `;
    el.querySelectorAll('[data-del-advisor]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        if (!confirm('Remove this faculty advisor?')) return;
        await api(`/api/club/advisors/${btn.dataset.delAdvisor}`, { method: 'DELETE' });
        showToast('Advisor removed.', 'success');
        loadClubAdvisors();
      });
    });
  }

  document.getElementById('add-advisor-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    try {
      const res = await api('/api/club/advisors', {
        method: 'POST',
        body: Object.fromEntries(fd.entries()),
      });
      showToast(res.message, 'success');
      e.target.reset();
      await loadClubAdvisors();
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  document.getElementById('club-profile-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    try {
      const res = await api('/api/club/profile', { method: 'PUT', body: fd });
      showToast(res.message, 'success');
      document.getElementById('club-heading').textContent = res.club.name;
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  // Edit Club Member Modal
  const editMemberModal = document.getElementById('club-edit-member-modal');
  document.getElementById('close-club-edit-member')?.addEventListener('click', () => {
    editMemberModal?.classList.remove('open');
  });
  editMemberModal?.addEventListener('click', (e) => {
    if (e.target === editMemberModal) editMemberModal.classList.remove('open');
  });
  document.getElementById('club-edit-member-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const body = Object.fromEntries(new FormData(e.target).entries());
    const memberId = body.id;
    delete body.id;
    try {
      const res = await api(`/api/club/members/${memberId}`, { method: 'PATCH', body });
      showToast(res.message || 'Member updated!', 'success');
      editMemberModal?.classList.remove('open');
      await loadClubMembers();
    } catch (err) {
      showToast(err.message || 'Failed to update member.', 'error');
    }
  });

  // Club Post-Event Review & Photos Modal
  const clubReviewModal = document.getElementById('club-review-modal');
  document.getElementById('btn-club-event-review')?.addEventListener('click', () => {
    if (!activeEventId) return;
    clubReviewModal?.classList.add('open');
  });
  document.getElementById('close-club-review-modal')?.addEventListener('click', () => {
    clubReviewModal?.classList.remove('open');
  });
  document.getElementById('club-review-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!activeEventId) return;
    const fd = new FormData(e.target);
    try {
      const res = await api(`/api/affairs/events/${activeEventId}/review`, { method: 'POST', body: fd });
      showToast(res.message || 'Event review & photos saved!', 'success');
      e.target.reset();
      clubReviewModal?.classList.remove('open');
    } catch (err) {
      showToast(err.message || 'Failed to save review.', 'error');
    }
  });

  // Toggle QR and Seating Plan sections based on Entry & Seating Mode
  const clubEntryMode = document.getElementById('club-entry-mode');
  const clubQrWrap = document.getElementById('club-qr-settings-wrap');
  const clubUnlimitedWrap = document.getElementById('club-unlimited-wrap');
  const clubUnlimitedChk = document.getElementById('club-unlimited-cap');
  const clubCapInput = document.getElementById('club-capacity-input');
  if (clubEntryMode && clubQrWrap) {
    const syncEntryMode = () => {
      const mode = clubEntryMode.value;
      clubQrWrap.classList.toggle('hidden', mode === 'open_entry');
      if (clubUnlimitedWrap) {
        clubUnlimitedWrap.classList.toggle('hidden', mode !== 'qr_unseated');
        if (mode === 'qr_seated' && clubUnlimitedChk) {
          clubUnlimitedChk.checked = false;
          if (clubCapInput) clubCapInput.disabled = false;
        }
      }
      document.querySelectorAll('.club-seating-only').forEach((el) => {
        el.classList.toggle('hidden', mode !== 'qr_seated');
      });
    };
    clubEntryMode.addEventListener('change', syncEntryMode);
    if (clubUnlimitedChk && clubCapInput) {
      clubUnlimitedChk.addEventListener('change', () => {
        clubCapInput.disabled = clubUnlimitedChk.checked;
        if (clubUnlimitedChk.checked) clubCapInput.value = '';
      });
    }
    syncEntryMode();
  }

  const clubCompMode = document.getElementById('club-compulsory-mode');
  const clubCompWrap = document.getElementById('club-compulsory-for-wrap');
  if (clubCompMode && clubCompWrap) {
    const syncComp = () => clubCompWrap.classList.toggle('hidden', clubCompMode.value !== 'selected');
    clubCompMode.addEventListener('change', syncComp);
    syncComp();
  }

  // Hide "Max Group Size" whenever "Individual Only" is selected
  const clubAllowGroup = document.getElementById('club-allow-group');
  const clubMaxGroupWrap = document.getElementById('club-max-group-wrap');
  if (clubAllowGroup && clubMaxGroupWrap) {
    const syncGroupSize = () => clubMaxGroupWrap.classList.toggle('hidden', clubAllowGroup.value !== '1');
    clubAllowGroup.addEventListener('change', syncGroupSize);
    document.getElementById('create-event-form')?.addEventListener('reset', () => setTimeout(syncGroupSize, 0));
    syncGroupSize();
  }

  // Hide "Price (₹)" whenever "Free Event" is selected
  const clubIsPaid = document.getElementById('club-is-paid');
  const clubPriceWrap = document.getElementById('club-price-wrap');
  const clubTicketPrice = document.getElementById('club-ticket-price');
  if (clubIsPaid && clubPriceWrap) {
    const syncPricing = () => {
      const isFree = clubIsPaid.value !== '1';
      clubPriceWrap.classList.toggle('hidden', isFree);
      if (isFree && clubTicketPrice) clubTicketPrice.value = '0';
    };
    clubIsPaid.addEventListener('change', syncPricing);
    document.getElementById('create-event-form')?.addEventListener('reset', () => setTimeout(syncPricing, 0));
    syncPricing();
  }

  (async () => {
    await loadBranding();
    await checkSession();
  })();
})();
