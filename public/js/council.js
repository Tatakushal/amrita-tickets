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
          <thead><tr><th>Club</th><th>Category</th><th>Department / Room</th><th>Members</th><th>Advisors</th><th>Events</th><th>Status</th></tr></thead>
          <tbody>
            ${overview.clubs
              .map(
                (c) => `
                <tr>
                  <td><strong>${escapeHtml(c.name)}</strong><br /><span class="muted" style="font-size:0.78rem;">${escapeHtml(c.contact_email)}</span></td>
                  <td>${escapeHtml(c.category)}</td>
                  <td style="font-size:0.82rem;">${escapeHtml(c.department || '—')}<br /><span class="muted">${escapeHtml(c.meeting_venue || '')}</span></td>
                  <td>${c.member_count}</td>
                  <td>${c.advisor_count}</td>
                  <td>${c.event_count}</td>
                  <td><span class="pill ${c.approved ? 'pill-success' : 'pill-warning'}">${c.approved ? 'Approved' : 'Pending'}</span></td>
                </tr>`
              )
              .join('')}
          </tbody>
        </table>`
      : '<div style="padding:18px;" class="muted">No clubs registered yet.</div>';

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

  (async () => {
    await loadBranding();
    await checkSession();
  })();
})();
