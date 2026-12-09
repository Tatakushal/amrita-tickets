(() => {
  const { api, escapeHtml, showToast, loadBranding, formatDate, formatTime, policyLabel, showNewEventNotice, checkAndShowLatestEventNotice } = window.App;

  const grid = document.getElementById('events-grid');
  const festSection = document.getElementById('fest-section');
  const festGrid = document.getElementById('fest-grid');
  const festCountEl = document.getElementById('fest-count');
  const regularHeader = document.getElementById('regular-events-header');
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

      // Show subtle student notification banner for newly published events (when unfiltered)
      if (!params.toString() && events.length) {
        checkAndShowLatestEventNotice(events);
      }

      const isFlagship = (ev) => ['fest', 'celebration'].includes(String(ev.category || '').toLowerCase());
      const festEvents = events.filter(isFlagship);
      const regularEvents = events.filter((ev) => !isFlagship(ev));

      // Render separate flagship Fest & Festival Celebration Showcase section
      if (festSection && festGrid) {
        if (festEvents.length) {
          festSection.style.display = 'block';
          const hasFests = festEvents.some((e) => String(e.category || '').toLowerCase() === 'fest');
          const hasCels = festEvents.some((e) => String(e.category || '').toLowerCase() === 'celebration');
          const titleEl = document.getElementById('fest-section-title');
          if (titleEl) {
            titleEl.textContent =
              hasFests && hasCels
                ? 'Campus Fests & Festival Celebrations'
                : hasCels
                ? 'Campus Festival Celebrations'
                : 'Campus Fests';
          }
          if (festCountEl) {
            festCountEl.textContent = `${festEvents.length} Official ${hasCels && !hasFests ? 'Celebration' : hasFests && !hasCels ? 'Fest' : 'Flagship'}${festEvents.length === 1 ? '' : 's'}`;
          }
          festGrid.innerHTML = festEvents
            .map((ev) => {
              const isCelebration = String(ev.category || '').toLowerCase() === 'celebration';
              const isOpenEntry = ev.requires_qr === 0;
              const isNoSeating = ev.requires_seating === 0;
              const isUnlimited = Boolean(ev.unlimited_capacity);
              const yearsList = String(ev.allowed_years || '').split(',').map((y) => y.trim()).filter(Boolean);
              const yearBadgeHtml = yearsList.length
                ? `<span class="pill pill-info">${escapeHtml(yearsList.join(', '))} Only</span>`
                : '';
              const compulsoryBadgeHtml = ev.is_compulsory
                ? `<span class="pill pill-danger">Compulsory: ${escapeHtml(ev.compulsory_for || 'All Students')}</span>`
                : '';
              const remaining = Math.max(0, ev.capacity - ev.booked_count);
              const soldOut = !isOpenEntry && !isUnlimited && remaining === 0;
              const pct = !isUnlimited && ev.capacity > 0 ? Math.min(100, Math.round((ev.booked_count / ev.capacity) * 100)) : 0;
              const priceBadge = isCelebration
                ? 'FESTIVAL CELEBRATION'
                : isOpenEntry
                ? 'OPEN ENTRY'
                : ev.is_paid
                ? `₹${ev.ticket_price}`
                : 'FREE PASS';
              const bannerHtml = ev.banner
                ? `<img src="${escapeHtml(ev.banner)}" alt="${escapeHtml(ev.title)}" />`
                : '';

              const compulsoryCornerHtml = ev.is_compulsory
                ? `<span class="compulsory-corner-tag" title="Compulsory for ${escapeHtml(ev.compulsory_for || 'All Students')}">Compulsory${ev.compulsory_for && ev.compulsory_for !== 'All Students' ? ` &middot; ${escapeHtml(ev.compulsory_for)}` : ''}</span>`
                : '';

              return `
                <article class="fest-card ${ev.is_compulsory ? 'is-compulsory' : ''} ${isCelebration ? 'is-celebration' : ''}">
                  ${compulsoryCornerHtml}
                  <div class="fest-poster ${isCelebration ? 'is-celebration' : ''}">
                    ${bannerHtml}
                    <div class="poster-top">
                      <span class="fest-ribbon ${isCelebration ? 'is-celebration' : ''}">${isCelebration ? '&#10022; Festival Celebration' : '&#9733; Official Fest'}</span>
                      <span class="date-chip">${escapeHtml(formatDate(ev.event_date))}</span>
                    </div>
                    <div class="poster-badges">
                      ${
                        isOpenEntry
                          ? `<span class="pill pill-success">No QR Needed &middot; Walk-In</span>`
                          : `<span class="pill ${soldOut ? 'pill-danger' : 'pill-success'}">${isUnlimited ? 'Unlimited Passes' : soldOut ? 'Sold Out' : `${remaining} passes left`}</span>
                             <span class="pill pill-primary">${isNoSeating ? 'No Seating Plan' : escapeHtml(policyLabel(ev.seating_policy))}</span>`
                      }
                    </div>
                  </div>
                  <div class="fest-body">
                    <div class="fest-host-row">
                      <span class="fest-host-tag">Presented by ${escapeHtml(ev.club_name || 'Student Council')}</span>
                      <div class="flex-gap">
                        ${compulsoryBadgeHtml}
                        ${yearBadgeHtml}
                        ${!isOpenEntry && ev.allow_group_booking ? `<span class="pill pill-info">Groups up to ${ev.max_group_size}</span>` : ''}
                      </div>
                    </div>
                    <h3 class="fest-title">${escapeHtml(ev.title)}</h3>
                    ${ev.description ? `<p class="fest-desc">${escapeHtml(ev.description)}</p>` : ''}
                    <div class="fest-meta-grid">
                      <div class="fest-meta-box">
                        <span class="fest-meta-label">Date &amp; Time</span>
                        <span class="fest-meta-val">${escapeHtml(formatDate(ev.event_date))} &middot; ${escapeHtml(formatTime(ev.start_time))} – ${escapeHtml(formatTime(ev.end_time))}</span>
                      </div>
                      <div class="fest-meta-box">
                        <span class="fest-meta-label">${isCelebration ? 'Place' : 'Venue'}</span>
                        <span class="fest-meta-val">${escapeHtml(ev.venue_name)}</span>
                      </div>
                    </div>
                    ${
                      isOpenEntry
                        ? `<div class="muted" style="font-size:0.84rem;">${isCelebration ? 'Campus-wide festival celebration — no QR pass required, join directly at the venue.' : 'Open campus celebration / selection — no QR pass required, simply walk in at the venue.'}</div>`
                        : isUnlimited
                        ? `<div class="muted" style="font-size:0.84rem;"><strong>${ev.booked_count}</strong> students registered &middot; <strong>No student limit</strong> (Unlimited passes)</div>`
                        : `<div class="fest-progress-wrap">
                             <div class="flex-between" style="font-size:0.78rem;">
                               <span class="muted"><strong>${ev.booked_count}</strong> / ${ev.capacity} passes claimed</span>
                               <strong style="color:var(--primary);">${pct}% filled</strong>
                             </div>
                             <div class="fest-progress-bar">
                               <div class="fest-progress-fill" style="width:${pct}%;"></div>
                             </div>
                           </div>`
                    }
                    <div class="fest-footer">
                      <span class="fest-price-stamp">${priceBadge}</span>
                      <a href="/event.html?id=${ev.id}" class="btn btn-primary fest-cta">
                        ${isCelebration ? 'View Celebration Details &rarr;' : isOpenEntry || soldOut ? 'View Fest Details &rarr;' : 'Book Fest Pass &rarr;'}
                      </a>
                    </div>
                  </div>
                </article>
              `;
            })
            .join('');
        } else {
          festSection.style.display = 'none';
          festGrid.innerHTML = '';
        }
      }

      // If no events match at all
      if (!events.length) {
        if (regularHeader) regularHeader.style.display = 'flex';
        countEl.textContent = '0 events available';
        grid.innerHTML = `
          <div class="card" style="grid-column:1/-1;text-align:center;padding:42px;">
            <h3 style="margin:0 0 8px;">No matching events found</h3>
            <p class="muted" style="margin:0;">Try clearing your filters or check back soon for new campus events.</p>
          </div>`;
        return;
      }

      // If only Fest events matched (e.g. user clicked "Fest" category pill), hide empty regular section
      if (!regularEvents.length) {
        if (regularHeader) regularHeader.style.display = 'none';
        grid.innerHTML = '';
        return;
      }

      if (regularHeader) regularHeader.style.display = 'flex';
      countEl.textContent = `${regularEvents.length} event${regularEvents.length === 1 ? '' : 's'} available`;

      grid.innerHTML = regularEvents
        .map((ev) => {
          const isOpenEntry = ev.requires_qr === 0;
          const isNoSeating = ev.requires_seating === 0;
          const isUnlimited = Boolean(ev.unlimited_capacity);
          const yearsList = String(ev.allowed_years || '').split(',').map((y) => y.trim()).filter(Boolean);
          const remaining = Math.max(0, ev.capacity - ev.booked_count);
          const soldOut = !isOpenEntry && !isUnlimited && remaining === 0;
          const priceBadge = isOpenEntry ? 'OPEN ENTRY' : ev.is_paid ? `₹${ev.ticket_price}` : 'FREE';
          const catClass = `cat-${String(ev.category || 'tech').toLowerCase()}`;
          const bannerHtml = ev.banner
            ? `<img src="${escapeHtml(ev.banner)}" alt="${escapeHtml(ev.title)}" />`
            : '';

          const compulsoryCornerHtml = ev.is_compulsory
            ? `<span class="compulsory-corner-tag" title="Compulsory for ${escapeHtml(ev.compulsory_for || 'All Students')}">Compulsory</span>`
            : '';

          return `
            <article class="event-card ${ev.is_compulsory ? 'is-compulsory' : ''}">
              ${compulsoryCornerHtml}
              <div class="event-poster ${catClass}">
                ${bannerHtml}
                <div class="poster-top">
                  <span class="date-chip">${escapeHtml(formatDate(ev.event_date))}</span>
                  <span class="pill ${isOpenEntry ? 'pill-info' : 'pill-warning'}">${priceBadge}</span>
                </div>
                <div class="poster-badges">
                  <span class="pill pill-primary">${escapeHtml(ev.category)}</span>
                  <span class="pill ${soldOut ? 'pill-danger' : 'pill-success'}">${isOpenEntry ? 'No QR Needed' : isUnlimited ? 'Unlimited' : soldOut ? 'Sold Out' : `${remaining} left`}</span>
                </div>
              </div>
              <div class="event-body">
                <div class="flex-between" style="gap:6px;">
                  <div class="event-club-line">${escapeHtml(ev.club_name)}</div>
                  <div class="flex-gap" style="gap:4px;">
                    ${ev.is_compulsory ? `<span class="pill pill-danger" style="font-size:0.65rem;">Compulsory${ev.compulsory_for ? `: ${escapeHtml(ev.compulsory_for)}` : ''}</span>` : ''}
                    ${yearsList.length ? `<span class="pill pill-info" style="font-size:0.65rem;">${escapeHtml(yearsList.join(', '))}</span>` : ''}
                  </div>
                </div>
                <h3 class="event-title">${escapeHtml(ev.title)}</h3>
                <div class="event-meta">
                  <span>${escapeHtml(formatTime(ev.start_time))} – ${escapeHtml(formatTime(ev.end_time))} &middot; ${escapeHtml(ev.venue_name)}</span>
                  <span>${isOpenEntry ? 'Open walk-in &middot; No QR pass required' : isNoSeating ? `QR Pass &middot; No Seating Plan${ev.allow_group_booking ? ` &middot; Groups up to ${ev.max_group_size}` : ''}` : `${escapeHtml(policyLabel(ev.seating_policy))}${ev.allow_group_booking ? ` &middot; Groups up to ${ev.max_group_size}` : ''}`}</span>
                </div>
                <div class="event-footer">
                  <span class="muted" style="font-size:0.8rem;">${isOpenEntry ? 'Walk-in entry' : isUnlimited ? `${ev.booked_count} registered · Unlimited` : `${ev.booked_count} / ${ev.capacity} booked`}</span>
                  <a href="/event.html?id=${ev.id}" class="btn ${isOpenEntry ? 'btn-secondary' : 'btn-primary'} btn-sm">
                    ${isOpenEntry ? 'View Details' : soldOut ? 'View' : 'Book'}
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
                  ${escapeHtml(formatDate(t.event_date))} &bull; ${escapeHtml(formatTime(t.start_time))} &bull; ${escapeHtml(t.venue_name)}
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

    // Live auto-refresh + subtle notification whenever a new event is published or approved
    if (typeof window.io === 'function') {
      const socket = window.io();
      let reloadTimer = null;
      socket.on('events:changed', (payload) => {
        if (payload?.type === 'published' && payload?.event) {
          showNewEventNotice(payload.event, { live: true });
        }
        // Debounce + random jitter so 700+ simultaneous student browsers don't stampede /api/public/events
        if (reloadTimer) clearTimeout(reloadTimer);
        const delay = payload?.type === 'booking' ? 1500 + Math.floor(Math.random() * 2000) : 300;
        reloadTimer = setTimeout(() => {
          reloadTimer = null;
          loadEvents();
        }, delay);
      });
    }
  })();
})();
