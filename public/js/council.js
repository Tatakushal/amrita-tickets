(() => {
  const { api, escapeHtml, showToast, loadBranding, formatDate } = window.App;

  const authView = document.getElementById('council-auth-view');
  const appView = document.getElementById('council-app-view');
  const logoutBtn = document.getElementById('btn-logout');

  async function checkSession() {
    const { authenticated, user } = await api('/api/auth/me');
    if (authenticated && (user?.role === 'council' || user?.role === 'super_admin')) {
      authView.classList.add('hidden');
      appView.classList.remove('hidden');
      logoutBtn.classList.remove('hidden');
      document.getElementById('council-user-badge').innerHTML =
        user.role === 'super_admin'
          ? `<span class="pill pill-primary">Super Admin Access • Can Approve Events</span>`
          : `<span class="pill pill-success">${escapeHtml(user.name)} &bull; ${escapeHtml(user.position || 'Student Council')}${user.is_head ? ' • Event Approval Authority' : ''}</span>`;
      await loadAll();
    } else {
      authView.classList.remove('hidden');
      appView.classList.add('hidden');
      logoutBtn.classList.add('hidden');
    }
  }

  async function loadAll() {
    const [overview, { members }, { venues }] = await Promise.all([
      api('/api/council/overview'),
      api('/api/council/members'),
      api('/api/council/venues'),
    ]);

    const festVenueSel = document.getElementById('council-fest-venue');
    if (festVenueSel) {
      festVenueSel.innerHTML = venues.length
        ? venues.map((v) => `<option value="${v.id}">${escapeHtml(v.name)} (${v.capacity} seats · ${escapeHtml(v.location)})</option>`).join('')
        : '<option value="">No venues added yet</option>';
    }

    const t = overview.totals;
    const canApprove = Boolean(overview.canApproveEvents);

    document.getElementById('council-kpis').innerHTML = `
      <div class="kpi-card"><div class="kpi-label">Pending Approvals</div><div class="kpi-value" style="color:var(--primary)">${t.events_pending}</div></div>
      <div class="kpi-card"><div class="kpi-label">Published Events</div><div class="kpi-value" style="color:var(--sky)">${t.events_published}</div></div>
      <div class="kpi-card"><div class="kpi-label">Active Clubs</div><div class="kpi-value">${t.clubs}</div></div>
      <div class="kpi-card"><div class="kpi-label">Total Bookings</div><div class="kpi-value" style="color:var(--accent)">${t.tickets_booked}</div></div>
      <div class="kpi-card"><div class="kpi-label">Checked In</div><div class="kpi-value" style="color:var(--mint)">${t.tickets_checked_in}</div></div>
    `;

    // Pending Approvals Queue (for Student Council Head / Super Admin)
    const pendingEvents = overview.events.filter((ev) => ev.status === 'pending');
    const pendingCard = document.getElementById('council-pending-card');
    const pendingList = document.getElementById('council-pending-list');
    if (pendingEvents.length > 0) {
      pendingCard.classList.remove('hidden');
      pendingList.innerHTML = pendingEvents
        .map(
          (ev) => `
          <div style="padding:14px;border:1.5px solid var(--border);border-radius:12px;margin-bottom:10px;background:var(--bg-elevated);" class="flex-between">
            <div>
              <strong>${escapeHtml(ev.title)}</strong> <span class="pill pill-warning">${escapeHtml(ev.category)}</span><br />
              <span class="muted" style="font-size:0.84rem;">
                Club: <strong>${escapeHtml(ev.club_name)}</strong> &bull; Venue: ${escapeHtml(ev.venue_name)} (${ev.capacity} seats)<br />
                Schedule: ${escapeHtml(formatDate(ev.event_date))} (${ev.start_time}–${ev.end_time})
              </span>
              ${ev.description ? `<div style="margin-top:6px;font-size:0.84rem;">${escapeHtml(ev.description)}</div>` : ''}
            </div>
            <div class="flex-gap">
              ${
                canApprove
                  ? `<button class="btn btn-success btn-sm" data-council-pub="${ev.id}">Accept &amp; Publish</button>
                     <button class="btn btn-danger btn-sm" data-council-rej="${ev.id}" data-ev-title="${escapeHtml(ev.title)}">Reject</button>`
                  : `<span class="pill pill-muted">Awaiting Council Head</span>`
              }
            </div>
          </div>`
        )
        .join('');

      pendingList.querySelectorAll('[data-council-pub]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          await api(`/api/council/events/${btn.dataset.councilPub}`, {
            method: 'PATCH',
            body: { status: 'published', review_note: 'Approved by Student Council Head' },
          });
          showToast('Event accepted and published live!', 'success');
          loadAll();
        });
      });

      pendingList.querySelectorAll('[data-council-rej]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const note = prompt(`Reason for rejecting "${btn.dataset.evTitle}" (optional):`) ?? '';
          await api(`/api/council/events/${btn.dataset.councilRej}`, {
            method: 'PATCH',
            body: { status: 'cancelled', review_note: note },
          });
          showToast('Event rejected.', 'info');
          loadAll();
        });
      });
    } else {
      pendingCard.classList.add('hidden');
    }

    // Events table
    const evEl = document.getElementById('council-events-table');
    evEl.innerHTML = overview.events.length
      ? `<table>
          <thead><tr><th>Event</th><th>Club</th><th>Venue &amp; Date</th><th>Status</th><th>Booked / In</th><th>Council Actions</th></tr></thead>
          <tbody>
            ${overview.events
              .map(
                (ev) => `
                <tr>
                  <td><strong>${escapeHtml(ev.title)}</strong><br /><span class="muted" style="font-size:0.78rem;">${escapeHtml(ev.category)}</span></td>
                  <td>${escapeHtml(ev.club_name)}</td>
                  <td>${escapeHtml(ev.venue_name)}<br /><span class="muted" style="font-size:0.78rem;">${escapeHtml(formatDate(ev.event_date))} (${ev.start_time}–${ev.end_time})</span></td>
                  <td><span class="pill ${ev.status === 'published' ? 'pill-success' : ev.status === 'cancelled' ? 'pill-danger' : 'pill-warning'}">${escapeHtml(ev.status)}</span></td>
                  <td><strong>${ev.booked_count}</strong> / ${ev.capacity} <span class="muted">(${ev.checked_in_count} in)</span></td>
                  <td>
                    <div class="flex-gap">
                      ${canApprove && ev.status === 'pending' ? `<button class="btn btn-success btn-sm" data-council-pub="${ev.id}">Approve</button>` : ''}
                      <button class="btn btn-secondary btn-sm" data-council-recheck="${ev.id}" data-next="${ev.recheck_mode ? 0 : 1}">
                        ${ev.recheck_mode ? 'Re-Check: ON' : 'Re-Check: OFF'}
                      </button>
                      <button type="button" class="btn btn-secondary btn-sm" data-council-att="${ev.id}">Attendees</button>
                      <a href="/scanner.html?event_id=${ev.id}" class="btn btn-primary btn-sm">Scan</a>
                      <a href="/api/council/events/${ev.id}/export.csv" class="btn btn-secondary btn-sm">CSV</a>
                    </div>
                  </td>
                </tr>`
              )
              .join('')}
          </tbody>
        </table>`
      : '<div style="padding:18px;" class="muted">No campus events scheduled yet.</div>';

    evEl.querySelectorAll('[data-council-pub]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        await api(`/api/council/events/${btn.dataset.councilPub}`, {
          method: 'PATCH',
          body: { status: 'published' },
        });
        showToast('Event approved and published!', 'success');
        loadAll();
      });
    });

    evEl.querySelectorAll('[data-council-att]').forEach((btn) => {
      btn.addEventListener('click', () => openCouncilAttendeesModal(Number(btn.dataset.councilAtt)));
    });

    evEl.querySelectorAll('[data-council-recheck]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        await api(`/api/council/events/${btn.dataset.councilRecheck}`, {
          method: 'PATCH',
          body: { recheck_mode: btn.dataset.next === '1' },
        });
        showToast('Re-check mode toggled.', 'info');
        loadAll();
      });
    });

    // Clubs table
    const clubsEl = document.getElementById('council-clubs-table');
    clubsEl.innerHTML = overview.clubs.length
      ? `<table>
          <thead><tr><th>Club</th><th>Category</th><th>President &amp; Advisor</th><th>Members</th><th>Advisors</th><th>Events</th><th>Status</th><th>Details</th></tr></thead>
          <tbody>
            ${overview.clubs
              .map(
                (c) => `
                <tr>
                  <td><strong>${escapeHtml(c.name)}</strong><br /><span class="muted" style="font-size:0.78rem;">${escapeHtml(c.contact_email)}</span></td>
                  <td>${escapeHtml(c.category)}</td>
                  <td style="font-size:0.82rem;">${escapeHtml(c.president_name || '—')}<br /><span class="muted">${escapeHtml(c.faculty_advisor || 'No advisor listed')}</span></td>
                  <td>${c.member_count}</td>
                  <td>${c.advisor_count}</td>
                  <td>${c.event_count}</td>
                  <td><span class="pill ${c.approved ? 'pill-success' : 'pill-warning'}">${c.approved ? 'Approved' : 'Pending'}</span></td>
                  <td><button type="button" class="btn btn-primary btn-sm" data-view-club="${c.id}">View Details</button></td>
                </tr>`
              )
              .join('')}
          </tbody>
        </table>`
      : '<div style="padding:18px;" class="muted">No clubs registered yet.</div>';

    clubsEl.querySelectorAll('[data-view-club]').forEach((btn) => {
      btn.addEventListener('click', () => openCouncilClubDetail(Number(btn.dataset.viewClub)));
    });

    // Populate "Pass Down Student Council Position" dropdowns
    const cPassFrom = document.getElementById('council-pass-from');
    const cPassTo = document.getElementById('council-pass-to');
    if (cPassFrom && cPassTo) {
      const opts = members.length
        ? members
            .map(
              (m) =>
                `<option value="${m.id}">${escapeHtml(m.name)} — ${escapeHtml(m.position)}${m.is_head ? ' [Head]' : ''}</option>`
            )
            .join('')
        : '<option value="">Add at least 2 council members first</option>';
      cPassFrom.innerHTML = opts;
      cPassTo.innerHTML = opts;
      if (members.length >= 2) cPassTo.selectedIndex = 1;
    }

    // Council members table
    const memEl = document.getElementById('council-members-table');
    memEl.innerHTML = members.length
      ? `<table>
          <thead><tr><th>Member</th><th>Position</th><th>Roll / Dept / Yr</th><th>Contact</th><th>Login</th><th>Actions</th></tr></thead>
          <tbody>
            ${members
              .map(
                (m) => `
                <tr>
                  <td><strong>${escapeHtml(m.name)}</strong> ${m.is_head ? '<span class="pill pill-primary">Council Head</span>' : ''}</td>
                  <td><span class="pill pill-info">${escapeHtml(m.position)}</span></td>
                  <td style="font-size:0.82rem;">${escapeHtml(m.roll_number || '—')}<br /><span class="muted">${escapeHtml(m.department || '')} ${escapeHtml(m.year || '')}</span></td>
                  <td style="font-size:0.82rem;">${escapeHtml(m.email)}<br /><span class="muted">${escapeHtml(m.phone || '')}</span></td>
                  <td><span class="pill ${m.can_login ? 'pill-success' : 'pill-muted'}">${m.can_login ? 'Active' : 'Roster Only'}</span></td>
                  <td>
                    <div class="flex-gap">
                      <button class="btn btn-secondary btn-sm" data-toggle-head="${m.id}" data-next-head="${m.is_head ? 0 : 1}">${m.is_head ? 'Remove Head' : 'Make Head'}</button>
                      <button class="btn btn-secondary btn-sm" data-edit-council-email="${m.id}" data-name="${escapeHtml(m.name)}" data-email="${escapeHtml(m.email)}">Edit Email</button>
                      <button class="btn btn-secondary btn-sm" data-reset-council="${m.id}" data-name="${escapeHtml(m.name)}">${m.can_login ? 'Reset Pass' : 'Enable Login'}</button>
                      ${m.can_login ? `<button class="btn btn-secondary btn-sm" data-disable-council="${m.id}">Disable</button>` : ''}
                      <button class="btn btn-danger btn-sm" data-del-council="${m.id}">Remove</button>
                    </div>
                  </td>
                </tr>`
              )
              .join('')}
          </tbody>
        </table>`
      : '<div style="padding:18px;" class="muted">No council members added yet. Add your office bearers above.</div>';

    memEl.querySelectorAll('[data-toggle-head]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        await api(`/api/council/members/${btn.dataset.toggleHead}`, {
          method: 'PATCH',
          body: { is_head: btn.dataset.nextHead === '1' },
        });
        showToast('Council Head approval authority updated.', 'success');
        loadAll();
      });
    });

    memEl.querySelectorAll('[data-edit-council-email]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const nextEmail = prompt(`Update Student Council login email for ${btn.dataset.name}:`, btn.dataset.email || '');
        if (!nextEmail || nextEmail.trim().toLowerCase() === (btn.dataset.email || '').trim().toLowerCase()) return;
        try {
          const res = await api(`/api/council/members/${btn.dataset.editCouncilEmail}`, {
            method: 'PATCH',
            body: { email: nextEmail.trim() },
          });
          showToast(`Updated email for ${btn.dataset.name} to ${res.email}`, 'success');
          await loadAll();
        } catch (err) {
          showToast(err.message || 'Failed to update council email.', 'error');
        }
      });
    });

    memEl.querySelectorAll('[data-reset-council]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const pwd = prompt(`Set Student Council login password (min 6 chars) for ${btn.dataset.name}:`);
        if (!pwd) return;
        try {
          await api(`/api/council/members/${btn.dataset.resetCouncil}`, {
            method: 'PATCH',
            body: { can_login: true, password: pwd },
          });
          showToast('Council member password updated!', 'success');
          loadAll();
        } catch (err) {
          showToast(err.message, 'error');
        }
      });
    });

    memEl.querySelectorAll('[data-disable-council]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        await api(`/api/council/members/${btn.dataset.disableCouncil}`, {
          method: 'PATCH',
          body: { can_login: false },
        });
        showToast('Council member login disabled.', 'info');
        loadAll();
      });
    });

    memEl.querySelectorAll('[data-del-council]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        if (!confirm('Remove this Student Council member?')) return;
        await api(`/api/council/members/${btn.dataset.delCouncil}`, { method: 'DELETE' });
        showToast('Member removed.', 'success');
        loadAll();
      });
    });
  }

  document.getElementById('council-login-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    try {
      await api('/api/auth/login', {
        method: 'POST',
        body: { role: 'council', email: fd.get('email'), password: fd.get('password') },
      });
      showToast('Signed in to Student Council Portal!', 'success');
      await checkSession();
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  document.getElementById('btn-toggle-fest-form')?.addEventListener('click', () => {
    document.getElementById('council-celebration-form')?.classList.add('hidden');
    document.getElementById('council-fest-form')?.classList.toggle('hidden');
  });

  document.getElementById('btn-toggle-celebration-form')?.addEventListener('click', () => {
    document.getElementById('council-fest-form')?.classList.add('hidden');
    document.getElementById('council-celebration-form')?.classList.toggle('hidden');
  });

  document.getElementById('council-celebration-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const res = await api('/api/council/events', { method: 'POST', body: new FormData(e.target) });
      showToast(res.message || 'Festival celebration posted!', 'success');
      e.target.reset();
      document.getElementById('council-celebration-form')?.classList.add('hidden');
      await loadAll();
    } catch (err) {
      showToast(err.message || 'Failed to post festival celebration.', 'error');
    }
  });

  document.getElementById('council-fest-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const res = await api('/api/council/events', { method: 'POST', body: new FormData(e.target) });
      showToast(res.message || 'Fest event created!', 'success');
      e.target.reset();
      document.getElementById('council-fest-form')?.classList.add('hidden');
      await loadAll();
    } catch (err) {
      showToast(err.message || 'Failed to upload Fest event.', 'error');
    }
  });

  document.getElementById('add-council-member-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const body = Object.fromEntries(fd.entries());
    body.can_login = e.target.querySelector('[name="can_login"]').checked;
    body.is_head = e.target.querySelector('[name="is_head"]').checked;
    try {
      const res = await api('/api/council/members', { method: 'POST', body });
      showToast(res.message, 'success');
      e.target.reset();
      await loadAll();
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  document.querySelectorAll('.council-tab-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.council-tab-btn').forEach((b) => b.classList.remove('active'));
      document.querySelectorAll('.council-tab-panel').forEach((p) => p.classList.add('hidden'));
      btn.classList.add('active');
      document.getElementById(`council-tab-${btn.dataset.tab}`).classList.remove('hidden');
      if (btn.dataset.tab === 'affairs') {
        const frame = document.getElementById('council-affairs-iframe');
        if (frame && !frame.getAttribute('src')) {
          frame.setAttribute('src', frame.dataset.src);
        }
      }
    });
  });

  logoutBtn.addEventListener('click', async () => {
    await api('/api/auth/logout', { method: 'POST' });
    location.reload();
  });

  const councilAttModal = document.getElementById('council-attendees-modal');
  document.getElementById('close-council-att-modal')?.addEventListener('click', () => councilAttModal?.classList.remove('open'));
  councilAttModal?.addEventListener('click', (e) => {
    if (e.target === councilAttModal) councilAttModal.classList.remove('open');
  });

  async function openCouncilAttendeesModal(eventId) {
    const titleEl = document.getElementById('council-att-modal-title');
    const bodyEl = document.getElementById('council-att-modal-body');
    if (!councilAttModal || !bodyEl) return;
    titleEl.textContent = 'Loading Attendees...';
    bodyEl.innerHTML = '<div class="muted" style="padding:14px;">Loading event attendees...</div>';
    councilAttModal.classList.add('open');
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
                      ? `<button type="button" class="btn btn-danger btn-sm btn-council-rm-att" data-tid="${t.id}" data-status="${escapeHtml(t.status)}" data-name="${escapeHtml(t.student_name)}" data-roll="${escapeHtml(t.roll_number)}" data-seat="${escapeHtml(t.seat_label || '')}">Remove</button>`
                      : '<span class="muted">—</span>'
                  }</td>
                </tr>`
              )
              .join('')}
          </tbody>
        </table>`;
      bodyEl.querySelectorAll('.btn-council-rm-att').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const seatNote = btn.dataset.seat ? ` Seat ${btn.dataset.seat} will be freed.` : '';
          if (btn.dataset.status === 'checked_in' && !confirm(`Remove checked-in attendee ${btn.dataset.name} (${btn.dataset.roll})?${seatNote}`)) return;
          btn.disabled = true;
          try {
            const res = await api(`/api/council/events/${eventId}/tickets/${btn.dataset.tid}`, { method: 'DELETE' });
            showToast(res.message || 'Attendee removed.', 'success');
            await openCouncilAttendeesModal(eventId);
            await loadAll();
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

  const clubDetailModal = document.getElementById('council-club-detail-modal');
  document.getElementById('close-council-club-modal')?.addEventListener('click', () => {
    clubDetailModal?.classList.remove('open');
  });
  clubDetailModal?.addEventListener('click', (e) => {
    if (e.target === clubDetailModal) clubDetailModal.classList.remove('open');
  });

  async function openCouncilClubDetail(clubId) {
    const titleEl = document.getElementById('council-club-modal-title');
    const bodyEl = document.getElementById('council-club-modal-body');
    if (!clubDetailModal || !bodyEl) return;
    titleEl.textContent = 'Loading Club Details...';
    bodyEl.innerHTML = '<div class="muted" style="padding:18px;">Fetching club profile, advisors, members, and events...</div>';
    clubDetailModal.classList.add('open');

    try {
      const { club, advisors, members, events } = await api(`/api/council/clubs/${clubId}`);
      titleEl.textContent = club.name;

      const advisorsHtml = advisors.length
        ? `<table>
            <thead><tr><th>Advisor</th><th>Role</th><th>Dept</th><th>Email / Phone</th></tr></thead>
            <tbody>${advisors
              .map(
                (a) => `<tr>
                  <td><strong>${escapeHtml(a.name)}</strong></td>
                  <td><span class="pill pill-info">${escapeHtml(a.designation || 'Advisor')}</span></td>
                  <td>${escapeHtml(a.department || '—')}</td>
                  <td style="font-size:0.82rem;">${escapeHtml(a.email || '—')}${a.phone ? `<br /><span class="muted">${escapeHtml(a.phone)}</span>` : ''}</td>
                </tr>`
              )
              .join('')}</tbody>
          </table>`
        : `<div class="muted" style="font-size:0.84rem;">${club.faculty_advisor ? escapeHtml(club.faculty_advisor) : 'No faculty advisors listed.'}</div>`;

      const membersHtml = members.length
        ? `<table>
            <thead><tr><th>Name</th><th>Role</th><th>Roll Number</th><th>Dept / Yr</th><th>Contact</th></tr></thead>
            <tbody>${members
              .map(
                (m) => `<tr>
                  <td><strong>${escapeHtml(m.name)}</strong></td>
                  <td><span class="pill ${/president/i.test(m.designation || '') ? 'pill-primary' : 'pill-muted'}">${escapeHtml(m.designation || 'Member')}</span></td>
                  <td><code>${escapeHtml(m.roll_number || '—')}</code></td>
                  <td style="font-size:0.82rem;">${escapeHtml([m.department, m.year].filter(Boolean).join(' · ') || '—')}</td>
                  <td style="font-size:0.82rem;">${escapeHtml(m.email || '—')}${m.phone ? `<br /><span class="muted">${escapeHtml(m.phone)}</span>` : ''}</td>
                </tr>`
              )
              .join('')}</tbody>
          </table>`
        : '<div class="muted" style="font-size:0.84rem;">No club members listed yet.</div>';

      const eventsHtml = events.length
        ? `<table>
            <thead><tr><th>Event</th><th>Date &amp; Venue</th><th>Booked / Cap</th><th>Checked In</th><th>Status</th></tr></thead>
            <tbody>${events
              .map(
                (ev) => `<tr>
                  <td><strong>${escapeHtml(ev.title)}</strong> <span class="pill pill-muted">${escapeHtml(ev.category)}</span></td>
                  <td style="font-size:0.82rem;">${escapeHtml(formatDate(ev.event_date))}<br /><span class="muted">${escapeHtml(ev.venue_name)}</span></td>
                  <td>${ev.booked_count} / ${ev.capacity}</td>
                  <td><strong>${ev.checked_in_count}</strong></td>
                  <td><span class="pill ${ev.status === 'published' ? 'pill-success' : ev.status === 'pending' ? 'pill-warning' : 'pill-danger'}">${escapeHtml(ev.status)}</span></td>
                </tr>`
              )
              .join('')}</tbody>
          </table>`
        : '<div class="muted" style="font-size:0.84rem;">No events hosted by this club yet.</div>';

      bodyEl.innerHTML = `
        <div style="display:flex;gap:14px;align-items:flex-start;padding:14px;border:1px solid var(--border);border-radius:12px;background:var(--bg-elevated);margin-bottom:14px;">
          ${club.logo_url ? `<img src="${escapeHtml(club.logo_url)}" alt="${escapeHtml(club.name)} logo" style="width:64px;height:64px;object-fit:cover;border-radius:12px;border:1px solid var(--border);flex-shrink:0;" />` : ''}
          <div style="flex:1;min-width:0;">
            <div class="flex-gap" style="margin-bottom:6px;flex-wrap:wrap;">
              <span class="pill pill-info">${escapeHtml(club.category)}</span>
              <span class="pill ${club.approved ? 'pill-success' : 'pill-warning'}">${club.approved ? 'Approved Club' : 'Pending Approval'}</span>
              ${club.founded_year ? `<span class="pill pill-muted">Est. ${escapeHtml(club.founded_year)}</span>` : ''}
            </div>
            <div style="font-size:0.86rem;"><strong>Official Club Email:</strong> ${escapeHtml(club.contact_email)}${club.contact_phone ? ` &middot; <strong>Phone:</strong> ${escapeHtml(club.contact_phone)}` : ''}</div>
            ${club.department || club.meeting_venue ? `<div class="muted" style="font-size:0.82rem;margin-top:3px;">${escapeHtml([club.department, club.meeting_venue].filter(Boolean).join(' · '))}</div>` : ''}
            ${club.description ? `<p style="margin:8px 0 0;font-size:0.86rem;white-space:pre-wrap;">${escapeHtml(club.description)}</p>` : ''}
          </div>
        </div>
        <div style="margin-bottom:16px;">
          <h4 style="margin:0 0 8px;">Faculty / Class Advisors (${advisors.length})</h4>
          <div class="table-wrap">${advisorsHtml}</div>
        </div>
        <div style="margin-bottom:16px;">
          <h4 style="margin:0 0 8px;">Club President &amp; Members (${members.length})</h4>
          <div class="table-wrap">${membersHtml}</div>
        </div>
        <div>
          <h4 style="margin:0 0 8px;">Club Events (${events.length})</h4>
          <div class="table-wrap">${eventsHtml}</div>
        </div>
      `;
    } catch (err) {
      bodyEl.innerHTML = `<div class="muted" style="padding:14px;color:var(--danger);">${escapeHtml(err.message || 'Failed to load club details.')}</div>`;
    }
  }

  document.getElementById('council-pass-down-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const fromId = fd.get('from_member_id');
    const toId = fd.get('to_member_id');
    if (!fromId || !toId || fromId === toId) {
      showToast('Please select two different Student Council members for handover.', 'error');
      return;
    }
    const fromTxt = document.getElementById('council-pass-from')?.selectedOptions[0]?.textContent || 'outgoing member';
    const toTxt = document.getElementById('council-pass-to')?.selectedOptions[0]?.textContent || 'incoming member';
    if (!confirm(`Pass down Student Council position from:\n${fromTxt}\n\nto:\n${toTxt}?`)) return;
    try {
      const res = await api('/api/council/members/pass-down', {
        method: 'POST',
        body: {
          from_member_id: fromId,
          to_member_id: toId,
          outgoing_position: fd.get('outgoing_position') || '',
          transfer_head: e.target.querySelector('[name="transfer_head"]')?.checked,
          revoke_outgoing_login: e.target.querySelector('[name="revoke_outgoing_login"]')?.checked,
        },
      });
      showToast(res.message || 'Council position passed down!', 'success');
      e.target.reset();
      await loadAll();
    } catch (err) {
      showToast(err.message || 'Failed to pass down council position.', 'error');
    }
  });

  (async () => {
    await loadBranding();
    await checkSession();
  })();
})();
