(() => {
  const { api, escapeHtml, showToast, loadBranding, formatDate, policyLabel } = window.App;

  const grid = document.getElementById('events-grid');
  const countEl = document.getElementById('event-count');
  const filterQ = document.getElementById('filter-q');
  const filterCat = document.getElementById('filter-category');
  const filterClub = document.getElementById('filter-club');
  const filterVenue = document.getElementById('filter-venue');
  const filterDate = document.getElementById('filter-date');

  const modal = document.getElementById('my-tickets-modal');
  const lookupInput = document.getElementById('lookup-query');
  const lookupResults = document.getElementById('lookup-results');

  async function initFilters() {
    const data = await api('/api/public/filters');
    const pillsWrap = document.getElementById('category-pills');

    data.categories.forEach((cat) => {
      filterCat.insertAdjacentHTML('beforeend', `<option value="${escapeHtml(cat)}">${escapeHtml(cat)}</option>`);
      if (pillsWrap) {
        pillsWrap.insertAdjacentHTML(
          'beforeend',
          `<button type="button" class="cat-pill" data-cat="${escapeHtml(cat)}">${escapeHtml(cat)}</button>`
        );
      }
    });

    if (pillsWrap) {
      pillsWrap.querySelectorAll('.cat-pill').forEach((btn) => {
        btn.addEventListener('click', () => {
          pillsWrap.querySelectorAll('.cat-pill').forEach((b) => b.classList.remove('active'));
          btn.classList.add('active');
          filterCat.value = btn.dataset.cat;
          loadEvents();
        });
      });
    }

    data.clubs.forEach((c) => {
      filterClub.insertAdjacentHTML('beforeend', `<option value="${c.id}">${escapeHtml(c.name)}</option>`);
    });
    data.venues.forEach((v) => {
      filterVenue.insertAdjacentHTML('beforeend', `<option value="${v.id}">${escapeHtml(v.name)}</option>`);
    });
  }

  async function loadEvents() {
    const params = new URLSearchParams();
    if (filterQ.value.trim()) params.set('q', filterQ.value.trim());
    if (filterCat.value) params.set('category', filterCat.value);
    if (filterClub.value) params.set('club_id', filterClub.value);
    if (filterVenue.value) params.set('venue_id', filterVenue.value);
    if (filterDate.value) params.set('date', filterDate.value);

    grid.innerHTML = '<div class="skeleton-card"></div><div class="skeleton-card"></div><div class="skeleton-card"></div>';
    try {
      const { events } = await api(`/api/public/events?${params.toString()}`);
      countEl.textContent = `${events.length} event${events.length === 1 ? '' : 's'} available`;

      if (!events.length) {
        grid.innerHTML = `
          <div class="card" style="grid-column:1/-1;text-align:center;padding:42px;">
            <h3 style="margin:0 0 8px;">No matching events found</h3>
            <p class="muted" style="margin:0;">Try clearing your filters or check back soon for new club events.</p>
          </div>`;
        return;
      }

      grid.innerHTML = events
        .map((ev, idx) => {
          const remaining = Math.max(0, ev.capacity - ev.booked_count);
          const soldOut = remaining === 0;
          const pct = ev.capacity > 0 ? Math.min(100, Math.round((ev.booked_count / ev.capacity) * 100)) : 0;
          const priceBadge = ev.is_paid ? `₹${ev.ticket_price}` : 'FREE';
          const catClass = `cat-${String(ev.category || 'tech').toLowerCase()}`;
          const bannerHtml = ev.banner
            ? `<img src="${escapeHtml(ev.banner)}" alt="${escapeHtml(ev.title)}" />`
            : '';

          return `
            <article class="event-card">
              <div class="event-poster ${catClass}">
                ${bannerHtml}
                <div class="poster-top">
                  <span class="date-chip">${escapeHtml(formatDate(ev.event_date))}</span>
                  <span class="pill pill-warning">${priceBadge}</span>
                </div>
                <div class="poster-badges">
                  <span class="pill pill-primary">${escapeHtml(ev.category)}</span>
                  <span class="pill ${soldOut ? 'pill-danger' : 'pill-success'}">${soldOut ? 'Sold Out' : `${remaining} left`}</span>
                </div>
              </div>
              <div class="event-body">
                <div class="event-club-line">${escapeHtml(ev.club_name)}</div>
                <h3 class="event-title">${escapeHtml(ev.title)}</h3>
                <div class="event-meta">
                  <span>${escapeHtml(ev.start_time)} – ${escapeHtml(ev.end_time)} &middot; ${escapeHtml(ev.venue_name)}</span>
                  <span>${escapeHtml(policyLabel(ev.seating_policy))}${ev.allow_group_booking ? ` &middot; Groups up to ${ev.max_group_size}` : ''}</span>
                </div>
                <div class="event-footer">
                  <span class="muted" style="font-size:0.8rem;">${ev.booked_count} / ${ev.capacity} booked</span>
                  <a href="/event.html?id=${ev.id}" class="btn btn-primary btn-sm">
                    ${soldOut ? 'View' : 'Book'}
                  </a>
                </div>
              </div>
            </article>
          `;
        })
        .join('');
    } catch (err) {
      showToast(err.message, 'error');
    }
  }

  // Filter bindings
  filterCat.addEventListener('change', () => {
    document.querySelectorAll('#category-pills .cat-pill').forEach((b) => {
      b.classList.toggle('active', b.dataset.cat === filterCat.value);
    });
    loadEvents();
  });
  [filterClub, filterVenue, filterDate].forEach((el) => el.addEventListener('change', loadEvents));
  let searchTimer;
  filterQ.addEventListener('input', () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(loadEvents, 250);
  });
  document.getElementById('btn-clear-filters').addEventListener('click', () => {
    filterQ.value = '';
    filterCat.value = '';
    filterClub.value = '';
    filterVenue.value = '';
    filterDate.value = '';
    document.querySelectorAll('#category-pills .cat-pill').forEach((b) => {
      b.classList.toggle('active', b.dataset.cat === '');
    });
    loadEvents();
  });

  // My Tickets modal
  document.getElementById('btn-my-tickets').addEventListener('click', () => {
    modal.classList.add('open');
    const saved = localStorage.getItem('amrita_last_student_query');
    if (saved && !lookupInput.value) lookupInput.value = saved;
    lookupInput.focus();
  });
  document.getElementById('close-my-tickets').addEventListener('click', () => modal.classList.remove('open'));
  modal.addEventListener('click', (e) => {
    if (e.target === modal) modal.classList.remove('open');
  });

  document.getElementById('lookup-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const q = lookupInput.value.trim();
    if (!q) return;
    localStorage.setItem('amrita_last_student_query', q);

    try {
      const [{ tickets }, updates] = await Promise.all([
        api(`/api/student/tickets?query=${encodeURIComponent(q)}`),
        api(`/api/affairs/public/student-updates?query=${encodeURIComponent(q)}`).catch(() => ({ notifications: [], grace_awards: [], total_grace_marks: 0 })),
      ]);

      let html = '';

      // Grace Marks & Student Affairs Updates section
      if (updates.notifications?.length || updates.grace_awards?.length) {
        html += `
          <div class="card" style="margin-bottom:14px;padding:14px;background:#e7f6ee;border-color:#9dd4be;">
            <div class="flex-between" style="margin-bottom:8px;">
              <strong>Grace Marks Updates</strong>
              <span class="pill pill-success">Total: +${updates.total_grace_marks || 0} Marks</span>
            </div>
            ${(updates.notifications || [])
              .slice(0, 6)
              .map(
                (n) => `
              <div style="padding:8px 10px;background:#ffffff;border:1px solid #cce7d8;border-radius:8px;margin-bottom:6px;font-size:0.84rem;">
                <div class="flex-between">
                  <strong>${escapeHtml(n.title)}</strong>
                  <span class="muted" style="font-size:0.74rem;">${escapeHtml(n.semester_label || '')}</span>
                </div>
                <div style="margin-top:3px;">${escapeHtml(n.message)}</div>
              </div>`
              )
              .join('')}
          </div>`;
      }

      if (!tickets.length && !html) {
        lookupResults.innerHTML = '<div class="card muted" style="text-align:center;">No tickets or grace marks updates found for that roll number or email.</div>';
        return;
      }

      if (tickets.length) {
        html += tickets
          .map((t) => {
            const statusBadge =
              t.status === 'checked_in'
                ? `<span class="pill pill-success">Checked In • Seat ${escapeHtml(t.seat_label)}</span>`
                : t.status === 'cancelled'
                ? `<span class="pill pill-danger">Cancelled</span>`
                : `<span class="pill pill-warning">Booked • Seat on Check-In</span>`;

            return `
              <div class="card" style="margin-bottom:10px;padding:14px;">
                <div class="flex-between">
                  <strong>${escapeHtml(t.event_title)}</strong>
                  ${statusBadge}
                </div>
                <div class="muted" style="font-size:0.82rem;margin:6px 0 10px;">
                  ${escapeHtml(formatDate(t.event_date))} &bull; ${escapeHtml(t.start_time)} &bull; ${escapeHtml(t.venue_name)}
                </div>
                <div class="flex-gap">
                  <a href="/ticket.html?token=${encodeURIComponent(t.qr_token)}" class="btn btn-primary btn-sm">Open Live Ticket</a>
                </div>
              </div>
            `;
          })
          .join('');
      }
      lookupResults.innerHTML = html;
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  (async () => {
    await loadBranding();
    await initFilters();
    await loadEvents();

    // Live auto-refresh whenever an event is published, approved, updated, or booked
    if (typeof window.io === 'function') {
      const socket = window.io();
      socket.on('events:changed', () => {
        loadEvents();
      });
    }
  })();
})();
