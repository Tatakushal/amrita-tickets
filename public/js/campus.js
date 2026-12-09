/**
 * Public Read-Only Campus Hub (Calendar with Reviews & Photos, Placements, Hackathons, Achievements)
 */
(() => {
  const { api, escapeHtml, formatDate, formatTime, showToast, showNewEventNotice, checkAndShowLatestEventNotice } = window.App;

  const state = {
    authUser: null,
    calYear: new Date().getFullYear(),
    calMonth: new Date().getMonth(),
    listView: false,
    events: [],
    hackathons: [],
    placements: [],
    placementStats: null,
    achievements: [],
  };

  // Tabs
  document.querySelectorAll('.pub-tab-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const tab = btn.dataset.tab;
      document.querySelectorAll('.pub-tab-btn').forEach((b) => b.classList.toggle('active', b === btn));
      document.querySelectorAll('.pub-tab-panel').forEach((p) => {
        p.classList.toggle('hidden', p.id !== `pub-tab-${tab}`);
      });
    });
  });

  async function loadShowcase() {
    try {
      const data = await api('/api/affairs/public/showcase');
      state.events = data.calendarEvents || [];
      checkAndShowLatestEventNotice(state.events);
      state.hackathons = data.hackathons || [];
      state.placements = data.placements || [];
      state.placementStats = data.placementStats || null;
      state.achievements = data.achievements || [];

      renderCalendar();
      renderPlacements();
      renderHackathons();
      renderAchievements();
    } catch (_) {
      document.getElementById('pub-cal-grid').innerHTML = `<p class="muted">Unable to load campus showcase right now.</p>`;
    }
  }

  function renderCalendar() {
    const monthNames = [
      'January', 'February', 'March', 'April', 'May', 'June',
      'July', 'August', 'September', 'October', 'November', 'December',
    ];
    document.getElementById('pub-cal-month').textContent = `${monthNames[state.calMonth]} ${state.calYear}`;

    const grid = document.getElementById('pub-cal-grid');
    const list = document.getElementById('pub-cal-list');
    grid.classList.toggle('hidden', state.listView);
    list.classList.toggle('hidden', !state.listView);

    const byDate = new Map();
    const push = (d, item) => {
      if (!d) return;
      const k = String(d).slice(0, 10);
      if (!byDate.has(k)) byDate.set(k, []);
      byDate.get(k).push(item);
    };
    state.events.forEach((ev) => push(ev.event_date, { kind: 'event', data: ev }));
    state.hackathons.forEach((h) => push(h.event_date, { kind: 'hackathon', data: h }));

    if (state.listView) {
      const items = [
        ...state.events.map((ev) => ({ kind: 'event', date: ev.event_date, data: ev })),
        ...state.hackathons.map((h) => ({ kind: 'hackathon', date: h.event_date, data: h })),
      ].sort((a, b) => String(b.date).localeCompare(String(a.date)));

      if (!items.length) {
        list.innerHTML = `<p class="muted">No campus events or hackathons posted yet.</p>`;
        return;
      }

      list.innerHTML = items
        .map((it) => {
          if (it.kind === 'event') {
            const ev = it.data;
            return `
              <div class="card" style="margin-bottom:12px;padding:14px;">
                <div class="flex-between">
                  <div>
                    <span class="pill ${String(ev.category || '').toLowerCase() === 'fest' ? 'pill-warning' : 'pill-primary'}">${String(ev.category || '').toLowerCase() === 'fest' ? '★ Fest' : escapeHtml(ev.category || 'Event')}</span>
                    <strong style="margin-left:8px;">${escapeHtml(ev.title)}</strong>
                    <div class="muted" style="font-size:0.82rem;margin-top:4px;">${formatDate(ev.event_date)} &middot; ${escapeHtml(ev.club_name)} &middot; ${escapeHtml(ev.venue_name)}</div>
                  </div>
                  <button type="button" class="btn btn-secondary btn-sm pub-open-ev" data-id="${ev.id}">Review &amp; Photos</button>
                </div>
                ${ev.review_summary ? `<p style="margin:8px 0 0;font-size:0.86rem;">${escapeHtml(ev.review_summary)}</p>` : ''}
              </div>`;
          }
          const h = it.data;
          return `
            <div class="card" style="margin-bottom:12px;padding:14px;">
              <div class="flex-between">
                <div>
                  <span class="pill pill-success">Hackathon</span>
                  <strong style="margin-left:8px;">${escapeHtml(h.title)}</strong>
                  <div class="muted" style="font-size:0.82rem;margin-top:4px;">${formatDate(h.event_date)} &middot; ${escapeHtml(h.organizer || h.scope)} &middot; ${escapeHtml(h.prize)}</div>
                </div>
                <button type="button" class="btn btn-secondary btn-sm pub-open-hack" data-id="${h.id}">View Details</button>
              </div>
            </div>`;
        })
        .join('');
      bindCalClicks(list);
      return;
    }

    const first = new Date(state.calYear, state.calMonth, 1);
    const startW = first.getDay();
    const days = new Date(state.calYear, state.calMonth + 1, 0).getDate();
    const todayStr = new Date().toISOString().slice(0, 10);

    const headers = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
      .map((d) => `<div class="cal-day-name">${d}</div>`)
      .join('');

    let cells = '';
    const total = Math.ceil((startW + days) / 7) * 7;
    for (let i = 0; i < total; i++) {
      const dObj = new Date(state.calYear, state.calMonth, i - startW + 1);
      const other = dObj.getMonth() !== state.calMonth;
      const iso = `${dObj.getFullYear()}-${String(dObj.getMonth() + 1).padStart(2, '0')}-${String(dObj.getDate()).padStart(2, '0')}`;
      const listDay = byDate.get(iso) || [];
      const chips = listDay
        .map((it) => {
          if (it.kind === 'event') {
            const isFest = String(it.data.category || '').toLowerCase() === 'fest';
            const tip = `${it.data.title} — ${it.data.club_name} (${it.data.venue_name}, ${formatTime(it.data.start_time)})`;
            return `<button type="button" class="cal-chip ${isFest ? 'fest' : 'event'} pub-open-ev" data-id="${it.data.id}" title="${escapeHtml(tip)}">${isFest ? '★ ' : ''}${escapeHtml(it.data.title)}</button>`;
          }
          return `<button type="button" class="cal-chip hackathon pub-open-hack" data-id="${it.data.id}">${escapeHtml(it.data.title)}</button>`;
        })
        .join('');
      cells += `<div class="cal-cell ${other ? 'other-month' : ''} ${iso === todayStr ? 'is-today' : ''}"><div class="cal-day-num"><span>${dObj.getDate()}</span></div>${chips}</div>`;
    }
    grid.innerHTML = `<div class="cal-grid">${headers}${cells}</div>`;
    bindCalClicks(grid);
  }

  function bindCalClicks(el) {
    el.querySelectorAll('.pub-open-ev').forEach((b) =>
      b.addEventListener('click', () => openEventModal(Number(b.dataset.id)))
    );
    el.querySelectorAll('.pub-open-hack').forEach((b) =>
      b.addEventListener('click', () => openHackModal(Number(b.dataset.id)))
    );
  }

  function openEventModal(id) {
    const ev = state.events.find((e) => e.id === id);
    if (!ev) return;
    document.getElementById('pub-modal-title').textContent = ev.title;
    const pics = (ev.review_photos || []).length
      ? `<div class="photo-gallery">${ev.review_photos
          .map((p) => `<a href="${escapeHtml(p)}" target="_blank" rel="noopener"><img src="${escapeHtml(p)}" class="photo-thumb" alt="Event photo" /></a>`)
          .join('')}</div>`
      : `<p class="muted" style="font-size:0.84rem;">No event photos posted yet.</p>`;

    const canUploadCalendarPhotos =
      state.authUser && ['club', 'council', 'super_admin'].includes(state.authUser.role);

    const uploadFormHtml = canUploadCalendarPhotos
      ? `
      <form id="pub-cal-review-form" enctype="multipart/form-data" style="margin-top:16px;padding-top:14px;border-top:1px solid var(--border);">
        <h4 style="margin:0 0 8px;">Add / Update Calendar Review &amp; Photos</h4>
        <div class="form-group">
          <label>Short Event Review</label>
          <textarea name="summary" rows="2" placeholder="Share a quick recap of this event...">${escapeHtml(ev.review_summary || '')}</textarea>
        </div>
        <div class="form-group">
          <label>Highlights (Optional)</label>
          <input name="highlights" value="${escapeHtml(ev.review_highlights || '')}" placeholder="e.g. 120+ attendees, Guest talk" />
        </div>
        <div class="form-row">
          <div class="form-group">
            <label>Upload Event Photos (up to 5)</label>
            <input name="photo_files" type="file" accept="image/*" multiple />
          </div>
          <div class="form-group">
            <label>Or Photo URLs</label>
            <input name="photo_urls" placeholder="https://..." />
          </div>
        </div>
        <button type="submit" class="btn btn-primary btn-sm">Upload to Academic Calendar</button>
      </form>`
      : '';

    document.getElementById('pub-modal-body').innerHTML = `
      <div class="flex-gap" style="margin-bottom:10px;">
        <span class="pill pill-primary">${escapeHtml(ev.category)}</span>
        <span class="pill pill-muted">${formatDate(ev.event_date)}</span>
        <span class="pill pill-muted">${escapeHtml(ev.venue_name)}</span>
      </div>
      <p class="muted" style="font-size:0.86rem;">Hosted by <strong>${escapeHtml(ev.club_name)}</strong></p>
      ${ev.review_summary ? `<p><strong>Event Review:</strong> ${escapeHtml(ev.review_summary)}</p>` : `<p>${escapeHtml(ev.description || '')}</p>`}
      ${ev.review_highlights ? `<p><strong>Highlights:</strong> ${escapeHtml(ev.review_highlights)}</p>` : ''}
      ${pics}
      <div style="margin-top:14px;"><a href="/event.html?id=${ev.id}" class="btn btn-secondary btn-sm">Open Event Page &rarr;</a></div>
      ${uploadFormHtml}
    `;

    const reviewForm = document.getElementById('pub-cal-review-form');
    if (reviewForm) {
      reviewForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        try {
          const res = await api(`/api/affairs/events/${ev.id}/review`, {
            method: 'POST',
            body: new FormData(e.target),
          });
          showToast(res.message || 'Photos & review uploaded to calendar!', 'success');
          await loadShowcase();
          openEventModal(ev.id);
        } catch (err) {
          showToast(err.message || 'Upload failed.', 'error');
        }
      });
    }

    document.getElementById('pub-detail-modal').classList.add('open');
  }

  function openHackModal(id) {
    const h = state.hackathons.find((x) => x.id === id);
    if (!h) return;
    document.getElementById('pub-modal-title').textContent = h.title;
    const students = (h.students || [])
      .map((s) => `<span class="pill pill-muted">${escapeHtml(s.name)}${s.department ? ` (${escapeHtml(s.department)})` : ''}</span>`)
      .join('');
    const pics = (h.photos || []).length
      ? `<div class="photo-gallery">${h.photos
          .map((p) => `<a href="${escapeHtml(p)}" target="_blank" rel="noopener"><img src="${escapeHtml(p)}" class="photo-thumb" alt="Hackathon photo" /></a>`)
          .join('')}</div>`
      : '';
    document.getElementById('pub-modal-body').innerHTML = `
      <div class="flex-gap" style="margin-bottom:10px;">
        <span class="pill pill-success">${escapeHtml(h.prize || 'Participant')}</span>
        <span class="pill pill-info">${escapeHtml(h.scope)} &middot; ${escapeHtml(h.mode)}</span>
        <span class="pill pill-muted">${formatDate(h.event_date)}</span>
      </div>
      ${h.organizer ? `<p><strong>Organizer:</strong> ${escapeHtml(h.organizer)}</p>` : ''}
      ${h.team_name ? `<p><strong>Team:</strong> ${escapeHtml(h.team_name)}</p>` : ''}
      ${h.project_title ? `<p><strong>Project:</strong> ${escapeHtml(h.project_title)}</p>` : ''}
      ${h.summary ? `<p>${escapeHtml(h.summary)}</p>` : ''}
      ${students ? `<div><strong>Team Members:</strong><div class="flex-gap" style="margin-top:6px;">${students}</div></div>` : ''}
      ${pics}
    `;
    document.getElementById('pub-detail-modal').classList.add('open');
  }

  document.getElementById('close-pub-modal').addEventListener('click', () => {
    document.getElementById('pub-detail-modal').classList.remove('open');
  });

  document.getElementById('pub-cal-prev').addEventListener('click', () => {
    state.calMonth -= 1;
    if (state.calMonth < 0) { state.calMonth = 11; state.calYear -= 1; }
    renderCalendar();
  });
  document.getElementById('pub-cal-next').addEventListener('click', () => {
    state.calMonth += 1;
    if (state.calMonth > 11) { state.calMonth = 0; state.calYear += 1; }
    renderCalendar();
  });
  document.getElementById('pub-cal-today').addEventListener('click', () => {
    const n = new Date();
    state.calYear = n.getFullYear();
    state.calMonth = n.getMonth();
    renderCalendar();
  });
  document.getElementById('pub-cal-toggle').addEventListener('click', (e) => {
    state.listView = !state.listView;
    e.target.textContent = state.listView ? 'Calendar Grid' : 'List View';
    renderCalendar();
  });

  function renderPlacements() {
    const st = state.placementStats || { total_placed: 0, highest_lpa: 0, average_lpa: 0, mnc_offers: 0, unique_companies: 0, companies: [] };
    document.getElementById('pub-placements-kpis').innerHTML = `
      <div class="kpi"><div class="kpi-value">${st.highest_lpa} LPA</div><div class="kpi-label">Highest Package</div></div>
      <div class="kpi"><div class="kpi-value">${st.average_lpa} LPA</div><div class="kpi-label">Average Package</div></div>
      <div class="kpi"><div class="kpi-value">${st.total_placed}</div><div class="kpi-label">Students Placed</div></div>
      <div class="kpi"><div class="kpi-value">${st.mnc_offers}</div><div class="kpi-label">MNC Offers</div></div>
      <div class="kpi"><div class="kpi-value">${st.unique_companies}</div><div class="kpi-label">Companies Visited</div></div>
    `;

    document.getElementById('pub-companies-chips').innerHTML = st.companies?.length
      ? st.companies.map((c) => `<span class="pill pill-info">${escapeHtml(c)}</span>`).join('')
      : `<span class="muted">No companies recorded yet.</span>`;

    document.getElementById('pub-placements-table').innerHTML = state.placements.length
      ? `<table><thead><tr><th>Student</th><th>Branch</th><th>Company</th><th>Type</th><th>Package</th><th>Batch</th></tr></thead><tbody>${state.placements
          .map(
            (p) => `<tr><td><strong>${escapeHtml(p.student_name)}</strong></td><td>${escapeHtml(p.department)}</td><td><strong>${escapeHtml(p.company)}</strong></td><td><span class="pill ${p.is_mnc ? 'pill-success' : 'pill-muted'}">${p.is_mnc ? 'MNC' : 'Domestic'}</span></td><td><strong>${Number(p.package_lpa).toFixed(2)} LPA</strong></td><td>${escapeHtml(p.batch_year)}</td></tr>`
          )
          .join('')}</tbody></table>`
      : `<p class="muted">No placement records published yet.</p>`;
  }

  function renderHackathons() {
    const wrap = document.getElementById('pub-hackathons-list');
    if (!state.hackathons.length) {
      wrap.innerHTML = `<div class="card"><p class="muted" style="margin:0;">No hackathons published yet.</p></div>`;
      return;
    }
    wrap.innerHTML = state.hackathons
      .map((h) => {
        const students = (h.students || [])
          .map((s) => `<span class="pill pill-muted">${escapeHtml(s.name)}${s.department ? ` (${escapeHtml(s.department)})` : ''}</span>`)
          .join('');
        const pics = (h.photos || []).length
          ? `<div class="photo-gallery">${h.photos
              .map((p) => `<a href="${escapeHtml(p)}" target="_blank" rel="noopener"><img src="${escapeHtml(p)}" class="photo-thumb" alt="Hackathon photo" /></a>`)
              .join('')}</div>`
          : '';
        return `
          <div class="card" style="margin-bottom:16px;">
            <div class="flex-between" style="margin-bottom:8px;">
              <div>
                <h3 style="margin:0;">${escapeHtml(h.title)}</h3>
                <div class="muted" style="font-size:0.84rem;margin-top:3px;">${formatDate(h.event_date)} ${h.organizer ? `&middot; ${escapeHtml(h.organizer)}` : ''} &middot; ${escapeHtml(h.scope)} (${escapeHtml(h.mode)})</div>
              </div>
              <span class="pill pill-success">${escapeHtml(h.prize || 'Participant')}</span>
            </div>
            ${h.team_name || h.project_title ? `<div style="font-size:0.88rem;margin-bottom:6px;">${h.team_name ? `<strong>Team:</strong> ${escapeHtml(h.team_name)}` : ''} ${h.project_title ? `&nbsp;&middot;&nbsp;<strong>Project:</strong> ${escapeHtml(h.project_title)}` : ''}</div>` : ''}
            ${h.summary ? `<p style="margin:6px 0;font-size:0.88rem;">${escapeHtml(h.summary)}</p>` : ''}
            ${students ? `<div class="flex-gap" style="margin-top:8px;">${students}</div>` : ''}
            ${pics}
          </div>`;
      })
      .join('');
  }

  function renderAchievements() {
    const cat = document.getElementById('pub-ach-filter').value;
    const rows = state.achievements.filter((a) => !cat || a.category === cat);
    document.getElementById('pub-achievements-table').innerHTML = rows.length
      ? `<table><thead><tr><th>Student</th><th>Branch</th><th>Category</th><th>Achievement</th><th>Date</th></tr></thead><tbody>${rows
          .map(
            (a) => `<tr><td><strong>${escapeHtml(a.student_name)}</strong></td><td>${escapeHtml(a.department)}</td><td><span class="pill pill-info">${escapeHtml(a.category)}</span> ${a.is_major ? '<span class="pill pill-warning">Major</span>' : ''}</td><td><strong>${escapeHtml(a.title)}</strong>${a.description ? `<div class="muted" style="font-size:0.8rem;">${escapeHtml(a.description)}</div>` : ''}</td><td>${formatDate(a.achievement_date)}</td></tr>`
          )
          .join('')}</tbody></table>`
      : `<p class="muted">No student achievements published for this category yet.</p>`;
  }

  document.getElementById('pub-ach-filter').addEventListener('change', renderAchievements);

  document.getElementById('pub-grace-lookup-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const q = document.getElementById('pub-grace-query').value.trim();
    if (!q) return;
    const out = document.getElementById('pub-grace-results');
    try {
      const data = await api(`/api/affairs/public/student-updates?query=${encodeURIComponent(q)}`);
      if (!data.notifications?.length && !data.grace_awards?.length) {
        out.innerHTML = `<p class="muted">No grace marks updates found for <strong>${escapeHtml(data.roll_number || q)}</strong> yet.</p>`;
        return;
      }
      out.innerHTML = `
        <div style="margin-bottom:12px;">
          <span class="pill pill-success">Roll No: ${escapeHtml(data.roll_number)} &middot; Total Approved Grace Marks: +${data.total_grace_marks}</span>
        </div>
        ${(data.notifications || [])
          .map(
            (n) => `
          <div class="card" style="margin-bottom:10px;padding:14px;background:#e7f6ee;border-color:#9dd4be;">
            <div class="flex-between">
              <strong>${escapeHtml(n.title)}</strong>
              <span class="muted" style="font-size:0.78rem;">${escapeHtml(n.semester_label)} &middot; ${escapeHtml(n.created_at)}</span>
            </div>
            <div style="margin-top:4px;font-size:0.88rem;">${escapeHtml(n.message)}</div>
          </div>`
          )
          .join('')}
      `;
    } catch (err) {
      out.innerHTML = `<p class="muted">${escapeHtml(err.message || 'Lookup failed.')}</p>`;
    }
  });

  (async () => {
    try {
      const me = await api('/api/auth/me');
      if (me?.authenticated) state.authUser = me.user;
    } catch (_) {}
    await loadShowcase();

    // Live auto-update calendar + student notification whenever a club posts or Super Admin approves an event
    if (typeof window.io === 'function') {
      const socket = window.io();
      let showcaseTimer = null;
      socket.on('events:changed', (payload) => {
        if (payload?.type === 'booking') return; // Calendar showcase doesn't need reload on every individual booking
        if (payload?.type === 'published' && payload?.event) {
          showNewEventNotice(payload.event, { live: true });
        }
        if (showcaseTimer) clearTimeout(showcaseTimer);
        showcaseTimer = setTimeout(() => {
          showcaseTimer = null;
          loadShowcase();
        }, 400 + Math.floor(Math.random() * 600));
      });
    }
  })();
})();
