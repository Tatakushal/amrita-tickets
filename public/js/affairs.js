/**
 * Amrita Amaravati — Student Affairs Workspace Controller
 * Supports Super Admin & Student Council Head (full edit/verify) + Regular Council Members (view-only)
 */
(() => {
  const { api, escapeHtml, showToast, formatDate } = window.App;

  const CATEGORIES = [
    'Placements',
    'Competitions',
    'Hackathons',
    'Internships',
    'Certifications',
    'Higher studies',
    'Awards',
    'Events',
    'Technical',
    'Research / publications',
    'Cultural',
    'Sports',
    'Seva',
    'Other achievements',
  ];

  const TAB_TITLES = {
    overview: 'Overview',
    achievements: 'Achievements',
    verification: 'Verification',
    reports: 'Reports & slides',
    corrections: 'Corrections',
    formats: 'Reusable formats',
    calendar: 'Calendar & reviews',
    placements: 'Placements',
    hackathons: 'Hackathons',
    grace: 'Grace marks engine',
  };

  const state = {
    user: null,
    canEdit: false,
    activeAY: '2026-2027',
    calYear: new Date().getFullYear(),
    calMonth: new Date().getMonth(),
    calListView: false,
    overview: null,
    events: [],
    hackathons: [],
    placements: [],
    placementStats: null,
    achievements: [],
    graceRules: [],
    graceCap: 10,
    lastGraceCalc: null,
    reportTasks: [],
    corrections: [],
  };

  // --- Helpers ---
  function getCurrentAcademicYear() {
    const now = new Date();
    const y = now.getFullYear();
    const m = now.getMonth() + 1; // 1-12
    return m >= 6 ? `${y}-${y + 1}` : `${y - 1}-${y}`;
  }

  function buildDynamicAcademicYears() {
    const now = new Date();
    const maxStartYear = now.getFullYear() + 1;
    const currentAY = getCurrentAcademicYear();
    state.activeAY = currentAY;

    const ayList = [];
    for (let y = maxStartYear; y >= 2022; y--) {
      ayList.push(`${y}-${y + 1}`);
    }

    const globalSel = document.getElementById('global-ay-select');
    if (globalSel) {
      globalSel.innerHTML =
        `<option value="all">All Years (2022–Present)</option>` +
        ayList
          .map((ay) => `<option value="${ay}" ${ay === currentAY ? 'selected' : ''}>AY ${ay.replace('-', '–')}</option>`)
          .join('');
    }
    const regSel = document.getElementById('reg-filter-ay');
    if (regSel) {
      regSel.innerHTML =
        `<option value="">All academic years</option>` +
        ayList.map((ay) => `<option value="${ay}">${ay}</option>`).join('') +
        `<option value="Unknown">Unknown</option>`;
    }
    const ayVal = document.getElementById('sidebar-ay-val');
    if (ayVal) ayVal.textContent = currentAY.replace('-', '–');
  }

  function buildYearOptions(selectEl, startYear = 2022) {
    if (!selectEl) return;
    const now = new Date().getFullYear();
    const years = [];
    for (let y = now + 2; y >= startYear; y--) years.push(y);
    selectEl.innerHTML = years.map((y) => `<option value="${y}" ${y === now ? 'selected' : ''}>${y}</option>`).join('');
  }

  function downloadFile(filename, content, mime = 'text/csv;charset=utf-8') {
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  function csvEsc(v) {
    const s = String(v ?? '');
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  }

  function applyEditorVisibility() {
    document.querySelectorAll('.editor-only').forEach((el) => {
      el.classList.toggle('hidden', !state.canEdit);
    });
  }

  const isIntegrated = document.body.dataset.integratedAdmin === 'true';

  function switchTab(tab) {
    if (isIntegrated) {
      window.dispatchEvent(new CustomEvent('sa:switch-tab', { detail: { tab } }));
      if (tab === 'reports') generateReport();
      return;
    }
    document.querySelectorAll('.sa-nav-btn[data-tab]').forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
    document.querySelectorAll('.sa-tab-panel').forEach((p) => p.classList.toggle('hidden', p.id !== `sa-tab-${tab}`));
    const bc = document.getElementById('sa-breadcrumb-cur');
    if (bc) bc.textContent = TAB_TITLES[tab] || tab;
    document.getElementById('sa-sidebar')?.classList.remove('open');
    if (tab === 'reports') generateReport();
    if (tab === 'calendar') loadShowcaseData();
  }

  // --- Populate category dropdowns ---
  function populateCategorySelects() {
    const regCat = document.getElementById('reg-filter-cat');
    if (regCat) regCat.innerHTML = `<option value="">All categories</option>` + CATEGORIES.map((c) => `<option value="${escapeHtml(c)}">${escapeHtml(c)}</option>`).join('');
    const modalCat = document.getElementById('ach-f-category');
    if (modalCat) modalCat.innerHTML = CATEGORIES.map((c) => `<option value="${escapeHtml(c)}">${escapeHtml(c)}</option>`).join('');
  }

  // --- Auth & Session ---
  async function checkSession() {
    try {
      const res = await api('/api/auth/me');
      const me = res?.user;
      if (res?.authenticated && me && (me.role === 'super_admin' || me.role === 'council')) {
        state.user = me;
        state.canEdit = me.role === 'super_admin' || (me.role === 'council' && Boolean(me.is_head));
        enterWorkspace();
        return;
      }
    } catch (_) {}
    if (!isIntegrated) {
      document.getElementById('affairs-auth-view')?.classList.remove('hidden');
      document.getElementById('affairs-app-view')?.classList.add('hidden');
    }
  }

  function enterWorkspace() {
    if (!isIntegrated) {
      document.getElementById('affairs-auth-view')?.classList.add('hidden');
      document.getElementById('affairs-app-view')?.classList.remove('hidden');
    }

    const badge = document.getElementById('affairs-user-badge');
    if (badge) {
      badge.innerHTML = state.canEdit
        ? `<span class="sa-badge sa-badge-ok">${escapeHtml(state.user.name)} &middot; Editor</span>`
        : `<span class="sa-badge sa-badge-warn">${escapeHtml(state.user.name)} &middot; View-Only</span>`;
    }

    applyEditorVisibility();
    loadAllData();
  }

  document.getElementById('affairs-login-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    try {
      await api('/api/auth/login', {
        method: 'POST',
        body: { role: fd.get('role'), email: fd.get('email'), password: fd.get('password') },
      });
      showToast('Signed in!', 'success');
      checkSession();
    } catch (err) {
      showToast(err.message || 'Sign in failed.', 'error');
    }
  });

  if (!isIntegrated) {
    document.getElementById('btn-logout')?.addEventListener('click', async () => {
      await api('/api/auth/logout', { method: 'POST' });
      state.user = null;
      state.canEdit = false;
      checkSession();
    });

    document.querySelectorAll('.sa-nav-btn[data-tab]').forEach((btn) => {
      btn.addEventListener('click', () => switchTab(btn.dataset.tab));
    });
    document.getElementById('sa-mobile-menu')?.addEventListener('click', () => {
      document.getElementById('sa-sidebar')?.classList.toggle('open');
    });
  } else {
    window.addEventListener('sa:auth-ready', () => checkSession());
    window.addEventListener('sa:tab-activated', (e) => {
      if (e.detail?.tab === 'reports') generateReport();
      if (e.detail?.tab === 'calendar') loadShowcaseData();
    });
  }

  document.getElementById('global-ay-select')?.addEventListener('change', (e) => {
    state.activeAY = e.target.value;
    const ayVal = document.getElementById('sidebar-ay-val');
    if (ayVal) ayVal.textContent = state.activeAY === 'all' ? '2022–Present' : state.activeAY.replace('-', '–');
    loadOverview();
  });
  document.getElementById('btn-ov-review')?.addEventListener('click', () => switchTab('verification'));

  // --- Load All Data ---
  async function loadAllData() {
    await Promise.all([
      loadOverview(),
      loadAchievements(),
      loadShowcaseData(),
      loadGraceRules(),
      loadGraceAwards(),
      loadReportTasks(),
      loadCorrections(),
    ]);
    generateReport();
  }

  // =========================================================================
  // 1. OVERVIEW + VERIFICATION QUEUE + TALKING POINTS + STUDENT SUMMARY
  // =========================================================================
  async function loadOverview() {
    try {
      const data = await api(`/api/affairs/overview?academic_year=${encodeURIComponent(state.activeAY)}`);
      state.overview = data;

      document.getElementById('nav-count-ach').textContent = data.counts.total;
      document.getElementById('nav-count-ver').textContent = data.counts.needs_review;
      document.getElementById('ov-review-count').textContent = data.counts.needs_review;

      document.getElementById('kpi-confirmed').textContent = data.counts.confirmed;
      document.getElementById('kpi-needs-review').textContent = data.counts.needs_review;
      document.getElementById('kpi-students-rep').textContent = data.counts.students_represented;
      document.getElementById('kpi-duplicates').textContent = data.counts.possible_duplicates;

      const ayLabel = state.activeAY === 'all' ? 'All Years (2022–Present)' : state.activeAY.replace('-', '–');
      document.getElementById('ov-cat-sub').textContent = `Confirmed achievements · ${ayLabel}`;
      document.getElementById('ov-month-pill').textContent = ayLabel;

      // Category horizontal bars
      const maxCat = Math.max(1, ...Object.values(data.byCategory || {}));
      document.getElementById('ov-category-bars').innerHTML = (data.categories || CATEGORIES)
        .map((cat) => {
          const val = data.byCategory?.[cat] || 0;
          const pct = Math.round((val / maxCat) * 100);
          return `
            <div class="sa-cat-row">
              <span>${escapeHtml(cat)}</span>
              <div class="sa-cat-bar-track"><div class="sa-cat-bar-fill" style="width:${pct}%;"></div></div>
              <strong style="text-align:right;">${val}</strong>
            </div>`;
        })
        .join('');

      // Monthly activity chart (Jul-Jun)
      const months = data.monthsOrder || ['Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec', 'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun'];
      const maxM = Math.max(1, ...months.map((m) => data.byMonth?.[m] || 0));
      document.getElementById('ov-monthly-chart').innerHTML = months
        .map((m) => {
          const val = data.byMonth?.[m] || 0;
          const hPct = val > 0 ? Math.max(8, Math.round((val / maxM) * 100)) : 2;
          return `
            <div class="sa-month-col" title="${m}: ${val}">
              <span style="font-size:0.7rem;font-weight:700;color:${val ? 'var(--sa-accent)' : 'transparent'};">${val}</span>
              <div class="sa-month-bar" style="height:${hPct}%;opacity:${val ? 1 : 0.25};"></div>
              <span class="sa-month-lbl">${m}</span>
            </div>`;
        })
        .join('');

      renderVerificationQueue(data.verificationQueue || []);
      renderTalkingPoints(data.talkingPoints || []);
      renderStudentSummary(data.studentSummary || []);
    } catch (err) {
      showToast(err.message || 'Failed to load overview.', 'error');
    }
  }

  function renderVerificationQueue(items) {
    document.getElementById('ver-queue-num').textContent = items.length;
    const wrap = document.getElementById('ver-queue-list');
    if (!items.length) {
      wrap.innerHTML = `<div class="sa-card"><p class="muted" style="margin:0;">All records are verified! No items require attention right now.</p></div>`;
      return;
    }

    wrap.innerHTML = items
      .map((r) => {
        const issues = [];
        if (!r.month_label || r.month_label === 'Unknown') issues.push('Month not provided');
        if (!r.roll_number) issues.push('Roll number missing');
        if (r.status === 'needs_confirmation') issues.push('Status: needs confirmation');
        if (r.is_possible_duplicate) issues.push('Possible duplicate');
        return `
          <div class="sa-queue-item">
            <div class="flex-gap">
              <div class="sa-queue-icon">!</div>
              <div>
                <strong>${escapeHtml(r.title)}</strong> &mdash; <span>${escapeHtml(r.student_name)}</span>
                ${r.roll_number ? `<code>(${escapeHtml(r.roll_number)})</code>` : ''}
                <div class="muted" style="font-size:0.8rem;margin-top:2px;">${escapeHtml(issues.join(' · '))}</div>
              </div>
            </div>
            <div class="flex-gap">
              ${r.is_possible_duplicate ? '<span class="sa-badge sa-badge-dup">Duplicate</span>' : ''}
              ${
                state.canEdit
                  ? `<button type="button" class="sa-btn sa-btn-sm btn-review-ach" data-id="${r.id}">Review record</button>
                     <button type="button" class="sa-btn sa-btn-primary sa-btn-sm btn-quick-confirm" data-id="${r.id}">Confirm</button>`
                  : `<span class="sa-badge sa-badge-warn">Needs review</span>`
              }
            </div>
          </div>`;
      })
      .join('');

    wrap.querySelectorAll('.btn-review-ach').forEach((btn) => {
      btn.addEventListener('click', () => openAchModal(Number(btn.dataset.id)));
    });
    wrap.querySelectorAll('.btn-quick-confirm').forEach((btn) => {
      btn.addEventListener('click', async () => {
        await api(`/api/affairs/achievements/${btn.dataset.id}`, { method: 'PATCH', body: { status: 'confirmed' } });
        showToast('Record confirmed!', 'success');
        await Promise.all([loadAchievements(), loadOverview()]);
      });
    });
  }

  document.getElementById('btn-export-review-csv').addEventListener('click', () => {
    const items = state.overview?.verificationQueue || [];
    const header = 'ID,Student,Roll Number,Category,Title,Month,Academic Year,Status,Possible Duplicate,Source';
    const lines = items.map((r) =>
      [r.id, r.student_name, r.roll_number, r.category, r.title, r.month_label, r.academic_year, r.status, r.is_possible_duplicate ? 'Yes' : 'No', r.source]
        .map(csvEsc)
        .join(',')
    );
    downloadFile('verification-review-list.csv', [header, ...lines].join('\r\n'));
  });

  function renderTalkingPoints(points) {
    const box = document.getElementById('talking-points-box');
    if (!points.length) {
      box.innerHTML = `<span class="muted">No confirmed achievements with a known month and year yet. Add records and mark them confirmed after checking the evidence. Slide totals will appear here automatically.</span>`;
      return;
    }
    box.innerHTML = `<ul style="margin:0;padding-left:18px;">${points.map((p) => `<li style="margin-bottom:6px;">${escapeHtml(p)}</li>`).join('')}</ul>`;
  }

  document.getElementById('btn-copy-slides').addEventListener('click', async () => {
    const pts = state.overview?.talkingPoints || [];
    if (!pts.length) return showToast('No verified talking points yet.', 'info');
    await navigator.clipboard.writeText(pts.map((p) => `• ${p}`).join('\n'));
    showToast('Slide talking points copied to clipboard!', 'success');
  });

  document.getElementById('btn-download-talking').addEventListener('click', () => {
    const pts = state.overview?.talkingPoints || [];
    const txt = pts.length ? pts.map((p) => `- ${p}`).join('\n') : 'No confirmed achievements yet.';
    downloadFile(`presentation-talking-points-${state.activeAY}.txt`, txt, 'text/plain;charset=utf-8');
  });

  function renderStudentSummary(rows) {
    const q = (document.getElementById('student-summary-search').value || '').trim().toLowerCase();
    const filtered = rows.filter(
      (r) => !q || r.student_name.toLowerCase().includes(q) || String(r.roll_number).toLowerCase().includes(q)
    );
    const wrap = document.getElementById('student-summary-table');
    if (!filtered.length) {
      wrap.innerHTML = `<p class="muted" style="margin:0;">No student records match this filter.</p>`;
      return;
    }
    wrap.innerHTML = `
      <table>
        <thead>
          <tr><th>Student</th><th>Roll Number</th><th>Records</th><th>Grace Marks</th><th>Categories</th><th>Academic Years</th><th>Needs Review</th></tr>
        </thead>
        <tbody>
          ${filtered
            .map(
              (s) => `
            <tr>
              <td><strong>${escapeHtml(s.student_name)}</strong></td>
              <td><code>${escapeHtml(s.roll_number)}</code></td>
              <td>${s.records}</td>
              <td><strong>${s.grace_marks}</strong></td>
              <td>${escapeHtml(s.categories)}</td>
              <td>${escapeHtml(s.academic_years)}</td>
              <td>${s.needs_review ? `<span class="sa-badge sa-badge-warn">${s.needs_review}</span>` : '0'}</td>
            </tr>`
            )
            .join('')}
        </tbody>
      </table>`;
  }

  document.getElementById('student-summary-search').addEventListener('input', () => {
    renderStudentSummary(state.overview?.studentSummary || []);
  });

  // =========================================================================
  // 2. ACHIEVEMENT REGISTER (Add / Edit / Bulk Import / Filter / Export)
  // =========================================================================
  async function loadAchievements() {
    try {
      const data = await api('/api/affairs/achievements');
      state.achievements = data.achievements || [];
      renderAchievementRegister();
    } catch (_) {}
  }

  function getFilteredAchievements() {
    const q = (document.getElementById('reg-search').value || '').trim().toLowerCase();
    const ay = document.getElementById('reg-filter-ay').value;
    const cat = document.getElementById('reg-filter-cat').value;
    const st = document.getElementById('reg-filter-status').value;
    const mo = document.getElementById('reg-filter-month').value;

    return state.achievements.filter((a) => {
      if (ay && a.academic_year !== ay) return false;
      if (cat && a.category !== cat) return false;
      if (st && a.status !== st) return false;
      if (mo && a.month_label !== mo) return false;
      if (q) {
        const hay = `${a.title} ${a.student_name} ${a.roll_number} ${a.source} ${a.program} ${a.category}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }

  function renderAchievementRegister() {
    const rows = getFilteredAchievements();
    document.getElementById('reg-total-pill').textContent = rows.length;
    const wrap = document.getElementById('reg-table-wrap');
    if (!rows.length) {
      wrap.innerHTML = `<p class="muted" style="margin:0;">No achievement records found. Click "+ Add achievement" or "Import CSV / JSON" to add records.</p>`;
      return;
    }

    wrap.innerHTML = `
      <table>
        <thead>
          <tr>
            <th>Achievement</th><th>Category</th><th>Month / Year</th><th>Student</th><th>Grace Marks</th>
            <th>Status</th><th>Roll Number</th><th>Program</th><th>Source</th>
            ${state.canEdit ? '<th>Actions</th>' : ''}
          </tr>
        </thead>
        <tbody>
          ${rows
            .map(
              (a) => `
            <tr>
              <td style="min-width:190px;">
                <strong>${escapeHtml(a.title)}</strong>
                ${a.is_major ? '<span class="sa-badge sa-badge-info" style="margin-left:4px;">Major</span>' : ''}
                ${a.is_possible_duplicate ? '<span class="sa-badge sa-badge-dup" style="margin-left:4px;">Duplicate?</span>' : ''}
                ${a.description ? `<div class="muted" style="font-size:0.76rem;margin-top:2px;">${escapeHtml(a.description)}</div>` : ''}
              </td>
              <td>${escapeHtml(a.category)}</td>
              <td><strong>${escapeHtml(a.month_label || 'Unknown')}</strong><div class="muted" style="font-size:0.75rem;">${escapeHtml(a.academic_year || 'Unknown')}</div></td>
              <td>${escapeHtml(a.student_name)}</td>
              <td><strong>${Number(a.grace_marks || 0)}</strong></td>
              <td><span class="sa-badge ${a.status === 'confirmed' ? 'sa-badge-ok' : 'sa-badge-warn'}">${a.status === 'confirmed' ? 'confirmed' : 'needs confirmation'}</span></td>
              <td><code>${escapeHtml(a.roll_number || 'Unknown')}</code></td>
              <td>${escapeHtml(a.program || a.department || '—')}</td>
              <td class="muted" style="font-size:0.76rem;max-width:160px;">${escapeHtml(a.source || 'Manual')}</td>
              ${
                state.canEdit
                  ? `<td style="white-space:nowrap;">
                      <button type="button" class="sa-btn sa-btn-sm btn-edit-ach" data-id="${a.id}">Edit</button>
                      <button type="button" class="sa-btn sa-btn-sm sa-btn-danger btn-del-ach" data-id="${a.id}">Delete</button>
                    </td>`
                  : ''
              }
            </tr>`
            )
            .join('')}
        </tbody>
      </table>`;

    wrap.querySelectorAll('.btn-edit-ach').forEach((btn) => {
      btn.addEventListener('click', () => openAchModal(Number(btn.dataset.id)));
    });
    wrap.querySelectorAll('.btn-del-ach').forEach((btn) => {
      btn.addEventListener('click', async () => {
        if (!confirm('Delete this achievement record?')) return;
        await api(`/api/affairs/achievements/${btn.dataset.id}`, { method: 'DELETE' });
        showToast('Record deleted.', 'info');
        await Promise.all([loadAchievements(), loadOverview()]);
      });
    });
  }

  ['reg-search', 'reg-filter-ay', 'reg-filter-cat', 'reg-filter-status', 'reg-filter-month'].forEach((id) => {
    document.getElementById(id).addEventListener(id === 'reg-search' ? 'input' : 'change', renderAchievementRegister);
  });

  document.getElementById('btn-export-reg-csv').addEventListener('click', () => {
    const rows = getFilteredAchievements();
    const header = 'Student Name,Roll Number,Program,Category,Title,Date,Month,Academic Year,Grace Marks,Status,Source';
    const lines = rows.map((a) =>
      [a.student_name, a.roll_number, a.program, a.category, a.title, a.achievement_date, a.month_label, a.academic_year, a.grace_marks, a.status, a.source]
        .map(csvEsc)
        .join(',')
    );
    downloadFile('amrita-achievements-register.csv', [header, ...lines].join('\r\n'));
  });

  document.getElementById('btn-export-reg-json').addEventListener('click', () => {
    downloadFile('amrita-achievements-backup.json', JSON.stringify(state.achievements, null, 2), 'application/json');
  });

  // Add / Edit Achievement Modal
  function openAchModal(editId = null) {
    const form = document.getElementById('ach-modal-form');
    form.reset();
    document.getElementById('ach-edit-id').value = editId || '';
    document.getElementById('ach-modal-title').textContent = editId ? 'Edit / Verify Achievement Record' : 'Add Achievement Record';

    if (editId) {
      const rec = state.achievements.find((a) => a.id === editId);
      if (rec) {
        document.getElementById('ach-f-student').value = rec.student_name || '';
        document.getElementById('ach-f-roll').value = rec.roll_number || '';
        document.getElementById('ach-f-program').value = rec.program || rec.department || '';
        document.getElementById('ach-f-category').value = CATEGORIES.includes(rec.category) ? rec.category : 'Other achievements';
        document.getElementById('ach-f-date').value = rec.achievement_date || '';
        document.getElementById('ach-f-ay').value = rec.academic_year && rec.academic_year !== 'Unknown' ? rec.academic_year : '';
        document.getElementById('ach-f-title').value = rec.title || '';
        document.getElementById('ach-f-grace').value = rec.grace_marks ?? 0;
        document.getElementById('ach-f-status').value = rec.status || 'confirmed';
        document.getElementById('ach-f-source').value = rec.source || '';
        document.getElementById('ach-f-desc').value = rec.description || '';
        document.getElementById('ach-f-major').checked = Boolean(rec.is_major);
      }
    } else {
      document.getElementById('ach-f-ay').value = state.activeAY === 'all' ? '2026-2027' : state.activeAY;
    }
    document.getElementById('ach-modal').classList.add('open');
  }

  ['btn-top-add-ach', 'btn-ov-add', 'btn-reg-add'].forEach((id) => {
    document.getElementById(id).addEventListener('click', () => openAchModal(null));
  });
  document.getElementById('close-ach-modal').addEventListener('click', () => {
    document.getElementById('ach-modal').classList.remove('open');
  });

  document.getElementById('ach-modal-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const editId = document.getElementById('ach-edit-id').value;
    const body = Object.fromEntries(new FormData(e.target).entries());
    body.is_major = document.getElementById('ach-f-major').checked ? 1 : 0;
    try {
      if (editId) {
        await api(`/api/affairs/achievements/${editId}`, { method: 'PATCH', body });
        showToast('Record updated!', 'success');
      } else {
        await api('/api/affairs/achievements', { method: 'POST', body });
        showToast('Achievement added!', 'success');
      }
      document.getElementById('ach-modal').classList.remove('open');
      await Promise.all([loadAchievements(), loadOverview()]);
    } catch (err) {
      showToast(err.message || 'Save failed.', 'error');
    }
  });

  // Bulk Import Modal
  ['btn-ov-import', 'btn-reg-import'].forEach((id) => {
    document.getElementById(id).addEventListener('click', () => {
      document.getElementById('import-ach-modal').classList.add('open');
    });
  });
  document.getElementById('close-import-modal').addEventListener('click', () => {
    document.getElementById('import-ach-modal').classList.remove('open');
  });
  document.getElementById('import-ach-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const body = Object.fromEntries(new FormData(e.target).entries());
    try {
      const res = await api('/api/affairs/achievements/bulk', { method: 'POST', body });
      showToast(res.message || 'Imported!', 'success');
      e.target.reset();
      document.getElementById('import-ach-modal').classList.remove('open');
      await Promise.all([loadAchievements(), loadOverview()]);
    } catch (err) {
      showToast(err.message || 'Import failed.', 'error');
    }
  });

  // =========================================================================
  // 3. REPORT TASKS CHECKLIST & CORRECTIONS LOG & REUSABLE FORMATS
  // =========================================================================
  async function loadReportTasks() {
    try {
      const data = await api('/api/affairs/report-tasks');
      state.reportTasks = data.tasks || [];
      const wrap = document.getElementById('report-tasks-list');
      wrap.innerHTML = state.reportTasks
        .map(
          (t) => `
          <div class="flex-between" style="padding:8px 0;border-bottom:1px solid #f0ece8;">
            <strong style="font-size:0.86rem;">${escapeHtml(t.title)}</strong>
            <div class="flex-gap">
              <select class="task-status-sel" data-id="${t.id}" ${state.canEdit ? '' : 'disabled'} style="padding:5px 8px;border:1px solid var(--sa-border);border-radius:7px;font-size:0.8rem;">
                <option ${t.status === 'Not started' ? 'selected' : ''}>Not started</option>
                <option ${t.status === 'In progress' ? 'selected' : ''}>In progress</option>
                <option ${t.status === 'Ready' ? 'selected' : ''}>Ready</option>
              </select>
              ${state.canEdit ? `<button type="button" class="sa-btn sa-btn-sm btn-del-task" data-id="${t.id}">&times;</button>` : ''}
            </div>
          </div>`
        )
        .join('');

      wrap.querySelectorAll('.task-status-sel').forEach((sel) => {
        sel.addEventListener('change', async () => {
          await api(`/api/affairs/report-tasks/${sel.dataset.id}`, { method: 'PATCH', body: { status: sel.value } });
          showToast('Report status updated.', 'info');
        });
      });
      wrap.querySelectorAll('.btn-del-task').forEach((btn) => {
        btn.addEventListener('click', async () => {
          await api(`/api/affairs/report-tasks/${btn.dataset.id}`, { method: 'DELETE' });
          loadReportTasks();
        });
      });
    } catch (_) {}
  }

  document.getElementById('add-report-task-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const title = new FormData(e.target).get('title');
    await api('/api/affairs/report-tasks', { method: 'POST', body: { title } });
    e.target.reset();
    loadReportTasks();
  });

  async function loadCorrections() {
    try {
      const data = await api('/api/affairs/corrections');
      state.corrections = data.corrections || [];
      const wrap = document.getElementById('corrections-list');
      if (!state.corrections.length) {
        wrap.innerHTML = `<p class="muted" style="font-size:0.84rem;">No corrections recorded. Use this log for duplicate decisions and report edits.</p>`;
        return;
      }
      wrap.innerHTML = state.corrections
        .map(
          (c) => `
          <div style="padding:10px 0;border-bottom:1px solid #f0ece8;">
            <div class="flex-between">
              <span class="sa-badge sa-badge-info">${escapeHtml(c.correction_type)}</span>
              <span class="muted" style="font-size:0.74rem;">${escapeHtml(c.created_by)} &middot; ${escapeHtml(c.created_at)}</span>
            </div>
            ${c.related_item ? `<div style="font-size:0.82rem;margin-top:4px;"><strong>Related:</strong> ${escapeHtml(c.related_item)}</div>` : ''}
            <div style="font-size:0.85rem;margin-top:4px;">${escapeHtml(c.note)}</div>
          </div>`
        )
        .join('');
    } catch (_) {}
  }

  document.getElementById('add-correction-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const body = Object.fromEntries(new FormData(e.target).entries());
    try {
      await api('/api/affairs/corrections', { method: 'POST', body });
      showToast('Correction logged!', 'success');
      e.target.reset();
      loadCorrections();
    } catch (err) {
      showToast(err.message || 'Failed to log correction.', 'error');
    }
  });

  document.getElementById('btn-clear-corrections').addEventListener('click', async () => {
    if (!confirm('Clear the entire corrections audit log?')) return;
    await api('/api/affairs/corrections', { method: 'DELETE' });
    showToast('Corrections log cleared.', 'info');
    loadCorrections();
  });

  document.querySelectorAll('.btn-dl-template').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (btn.dataset.tpl === 'achievements') {
        downloadFile(
          'amrita-achievements-template.csv',
          'Student Name,Roll Number,Program,Category,Title,Date(YYYY-MM-DD),AcademicYear,GraceMarks,Status,Source\r\n' +
            'Chava Jahnavi,AV.SC.U4CSE24035,2nd CSE-A,Seva,Grace marks register entry,,2025-2026,4,needs_confirmation,GRACE MARKS 2025-2026.xlsx\r\n' +
            'Ananya Sharma,AV.SC.U4CSE22001,4th CSE-A,Hackathons,Smart India Hackathon Winner,2026-08-20,2026-2027,4,confirmed,SIH Certificate\r\n'
        );
      } else {
        downloadFile(
          'amrita-placements-template.csv',
          'Name,Roll No,Branch,Company,MNC,Package,Batch,Role,OfferDate\r\n' +
            'Ananya Sharma,AV.SC.U4CSE22001,CSE,Microsoft,Yes,42.5,2026,SDE-1,2026-02-15\r\n'
        );
      }
    });
  });

  // =========================================================================
  // 4. CALENDAR, PLACEMENTS, HACKATHONS, GRACE MARKS & OFFICIAL REPORT
  // =========================================================================
  async function loadShowcaseData() {
    try {
      const data = await api('/api/affairs/public/showcase');
      state.events = data.calendarEvents || [];
      state.hackathons = data.hackathons || [];
      state.placements = data.placements || [];
      state.placementStats = data.placementStats || null;

      renderCalendar();
      renderPlacements();
      renderHackathons();
    } catch (_) {}
  }

  function renderCalendar() {
    const monthNames = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
    document.getElementById('cal-month-label').textContent = `${monthNames[state.calMonth]} ${state.calYear}`;
    const gridWrap = document.getElementById('cal-grid-wrap');
    const listWrap = document.getElementById('cal-list-wrap');
    gridWrap.classList.toggle('hidden', state.calListView);
    listWrap.classList.toggle('hidden', !state.calListView);

    const byDate = new Map();
    const pushItem = (d, it) => {
      if (!d) return;
      const k = String(d).slice(0, 10);
      if (!byDate.has(k)) byDate.set(k, []);
      byDate.get(k).push(it);
    };
    state.events.forEach((ev) => pushItem(ev.event_date, { kind: 'event', data: ev }));
    state.hackathons.forEach((h) => pushItem(h.event_date, { kind: 'hackathon', data: h }));

    if (state.calListView) {
      const all = [
        ...state.events.map((ev) => ({ kind: 'event', date: ev.event_date, data: ev })),
        ...state.hackathons.map((h) => ({ kind: 'hackathon', date: h.event_date, data: h })),
      ].sort((a, b) => String(b.date).localeCompare(String(a.date)));

      listWrap.innerHTML = all.length
        ? all
            .map((it) => {
              if (it.kind === 'event') {
                const isFest = String(it.data.category || '').toLowerCase() === 'fest';
                return `<div class="sa-queue-item"><div><span class="pill ${isFest ? 'pill-warning' : 'pill-primary'}">${isFest ? '★ Fest' : escapeHtml(it.data.category || 'Event')}</span> <strong style="margin-left:6px;">${escapeHtml(it.data.title)}</strong><div class="muted" style="font-size:0.8rem;">${formatDate(it.data.event_date)} &middot; ${escapeHtml(it.data.club_name)}</div></div><button type="button" class="sa-btn sa-btn-sm btn-open-event-rev" data-id="${it.data.id}">Review &amp; Photos</button></div>`;
              }
              return `<div class="sa-queue-item"><div><span class="pill pill-success">Hackathon</span> <strong style="margin-left:6px;">${escapeHtml(it.data.title)}</strong><div class="muted" style="font-size:0.8rem;">${formatDate(it.data.event_date)} &middot; ${escapeHtml(it.data.prize)}</div></div><button type="button" class="sa-btn sa-btn-sm btn-open-hack" data-id="${it.data.id}">Details</button></div>`;
            })
            .join('')
        : `<p class="muted">No events or hackathons scheduled yet.</p>`;
      bindCalendarClicks(listWrap);
      return;
    }

    const first = new Date(state.calYear, state.calMonth, 1);
    const startW = first.getDay();
    const days = new Date(state.calYear, state.calMonth + 1, 0).getDate();
    const todayStr = new Date().toISOString().slice(0, 10);
    const headers = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((d) => `<div class="cal-day-name">${d}</div>`).join('');
    let cells = '';
    const total = Math.ceil((startW + days) / 7) * 7;
    for (let i = 0; i < total; i++) {
      const dObj = new Date(state.calYear, state.calMonth, i - startW + 1);
      const iso = `${dObj.getFullYear()}-${String(dObj.getMonth() + 1).padStart(2, '0')}-${String(dObj.getDate()).padStart(2, '0')}`;
      const chips = (byDate.get(iso) || [])
        .map((it) => {
          if (it.kind === 'event') {
            const isFest = String(it.data.category || '').toLowerCase() === 'fest';
            const tip = `${it.data.title} — ${it.data.club_name} (${it.data.venue_name}, ${it.data.start_time})`;
            return `<button type="button" class="cal-chip ${isFest ? 'fest' : 'event'} btn-open-event-rev" data-id="${it.data.id}" title="${escapeHtml(tip)}">${isFest ? '★ ' : ''}${escapeHtml(it.data.title)}</button>`;
          }
          return `<button type="button" class="cal-chip hackathon btn-open-hack" data-id="${it.data.id}">${escapeHtml(it.data.title)}</button>`;
        })
        .join('');
      cells += `<div class="cal-cell ${dObj.getMonth() !== state.calMonth ? 'other-month' : ''} ${iso === todayStr ? 'is-today' : ''}"><div class="cal-day-num"><span>${dObj.getDate()}</span></div>${chips}</div>`;
    }
    gridWrap.innerHTML = `<div class="cal-grid">${headers}${cells}</div>`;
    bindCalendarClicks(gridWrap);
  }

  function bindCalendarClicks(el) {
    el.querySelectorAll('.btn-open-event-rev').forEach((b) => b.addEventListener('click', () => openEventReviewModal(Number(b.dataset.id))));
    el.querySelectorAll('.btn-open-hack').forEach((b) => b.addEventListener('click', () => openHackathonModal(Number(b.dataset.id))));
  }

  document.getElementById('cal-prev').addEventListener('click', () => {
    state.calMonth -= 1;
    if (state.calMonth < 0) { state.calMonth = 11; state.calYear -= 1; }
    renderCalendar();
  });
  document.getElementById('cal-next').addEventListener('click', () => {
    state.calMonth += 1;
    if (state.calMonth > 11) { state.calMonth = 0; state.calYear += 1; }
    renderCalendar();
  });
  document.getElementById('cal-today').addEventListener('click', () => {
    const n = new Date();
    state.calYear = n.getFullYear();
    state.calMonth = n.getMonth();
    renderCalendar();
  });
  document.getElementById('cal-toggle-view').addEventListener('click', (e) => {
    state.calListView = !state.calListView;
    e.target.textContent = state.calListView ? 'Calendar Grid' : 'List View';
    renderCalendar();
  });

  function openEventReviewModal(eventId) {
    const ev = state.events.find((x) => x.id === eventId);
    if (!ev) return;
    document.getElementById('rev-modal-title').textContent = ev.title;
    document.getElementById('rev-modal-meta').textContent = `${formatDate(ev.event_date)} • ${ev.club_name} • ${ev.venue_name}`;
    document.getElementById('rev-event-id').value = ev.id;
    document.getElementById('rev-summary').value = ev.review_summary || '';
    document.getElementById('rev-highlights').value = ev.review_highlights || '';
    const pics = (ev.review_photos || []).length
      ? `<div class="photo-gallery">${ev.review_photos.map((p) => `<a href="${escapeHtml(p)}" target="_blank" rel="noopener"><img src="${escapeHtml(p)}" class="photo-thumb" alt="Event photo" /></a>`).join('')}</div>`
      : `<div class="muted" style="font-size:0.82rem;">No photos uploaded yet.</div>`;
    document.getElementById('rev-modal-existing').innerHTML = `${ev.review_summary ? `<p><strong>Review:</strong> ${escapeHtml(ev.review_summary)}</p>` : ''}${pics}`;
    document.getElementById('event-review-modal').classList.add('open');
  }
  document.getElementById('close-rev-modal').addEventListener('click', () => document.getElementById('event-review-modal').classList.remove('open'));
  document.getElementById('event-review-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const id = document.getElementById('rev-event-id').value;
    try {
      const res = await api(`/api/affairs/events/${id}/review`, { method: 'POST', body: new FormData(e.target) });
      showToast(res.message || 'Saved!', 'success');
      await loadShowcaseData();
      openEventReviewModal(Number(id));
    } catch (err) {
      showToast(err.message || 'Save failed.', 'error');
    }
  });

  function openHackathonModal(id) {
    const h = state.hackathons.find((x) => x.id === id);
    if (!h) return;
    document.getElementById('hack-modal-title').textContent = h.title;
    const students = (h.students || []).map((s) => `<span class="pill pill-muted">${escapeHtml(s.name)}${s.roll_number ? ` (${escapeHtml(s.roll_number)})` : ''}</span>`).join('');
    const pics = (h.photos || []).length
      ? `<div class="photo-gallery">${h.photos.map((p) => `<a href="${escapeHtml(p)}" target="_blank" rel="noopener"><img src="${escapeHtml(p)}" class="photo-thumb" alt="Hackathon photo" /></a>`).join('')}</div>`
      : '';
    document.getElementById('hack-modal-body').innerHTML = `
      <div class="flex-gap" style="margin-bottom:8px;"><span class="pill pill-success">${escapeHtml(h.prize)}</span><span class="pill pill-info">${escapeHtml(h.scope)} · ${escapeHtml(h.mode)}</span><span class="pill pill-muted">${formatDate(h.event_date)}</span></div>
      ${h.team_name ? `<p><strong>Team:</strong> ${escapeHtml(h.team_name)}</p>` : ''}
      ${h.project_title ? `<p><strong>Project:</strong> ${escapeHtml(h.project_title)}</p>` : ''}
      ${h.summary ? `<p>${escapeHtml(h.summary)}</p>` : ''}
      ${students ? `<div class="flex-gap" style="margin-top:8px;">${students}</div>` : ''}
      ${pics}
    `;
    document.getElementById('hackathon-detail-modal').classList.add('open');
  }
  document.getElementById('close-hack-modal').addEventListener('click', () => document.getElementById('hackathon-detail-modal').classList.remove('open'));

  // Placements
  function renderPlacements() {
    const st = state.placementStats || { total_placed: 0, highest_lpa: 0, average_lpa: 0, mnc_offers: 0, unique_companies: 0 };
    document.getElementById('placements-kpis').innerHTML = `
      <div class="kpi"><div class="kpi-value">${st.highest_lpa} LPA</div><div class="kpi-label">Highest Package</div></div>
      <div class="kpi"><div class="kpi-value">${st.average_lpa} LPA</div><div class="kpi-label">Average Package</div></div>
      <div class="kpi"><div class="kpi-value">${st.total_placed}</div><div class="kpi-label">Total Offers</div></div>
      <div class="kpi"><div class="kpi-value">${st.mnc_offers}</div><div class="kpi-label">MNC Offers</div></div>
      <div class="kpi"><div class="kpi-value">${st.unique_companies}</div><div class="kpi-label">Companies Visited</div></div>
    `;
    const q = (document.getElementById('placement-search').value || '').trim().toLowerCase();
    const rows = state.placements.filter((p) => !q || `${p.student_name} ${p.roll_number} ${p.company} ${p.department}`.toLowerCase().includes(q));
    document.getElementById('placements-table').innerHTML = rows.length
      ? `<table><thead><tr><th>Student</th><th>Roll No</th><th>Branch</th><th>Company</th><th>Type</th><th>Package</th><th>Batch</th>${state.canEdit ? '<th>Action</th>' : ''}</tr></thead><tbody>${rows
          .map(
            (p) => `<tr><td><strong>${escapeHtml(p.student_name)}</strong></td><td><code>${escapeHtml(p.roll_number)}</code></td><td>${escapeHtml(p.department)}</td><td><strong>${escapeHtml(p.company)}</strong></td><td><span class="sa-badge ${p.is_mnc ? 'sa-badge-ok' : 'sa-badge-info'}">${p.is_mnc ? 'MNC' : 'Domestic'}</span></td><td><strong>${Number(p.package_lpa).toFixed(2)} LPA</strong></td><td>${escapeHtml(p.batch_year)}</td>${state.canEdit ? `<td><button type="button" class="sa-btn sa-btn-sm sa-btn-danger btn-del-placement" data-id="${p.id}">Delete</button></td>` : ''}</tr>`
          )
          .join('')}</tbody></table>`
      : `<p class="muted">No placement records found.</p>`;

    document.querySelectorAll('.btn-del-placement').forEach((btn) => {
      btn.addEventListener('click', async () => {
        if (!confirm('Delete placement record?')) return;
        await api(`/api/affairs/placements/${btn.dataset.id}`, { method: 'DELETE' });
        loadShowcaseData();
      });
    });
  }
  document.getElementById('placement-search').addEventListener('input', renderPlacements);
  document.getElementById('add-placement-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await api('/api/affairs/placements', { method: 'POST', body: Object.fromEntries(new FormData(e.target).entries()) });
      showToast('Placement added!', 'success');
      e.target.reset();
      loadShowcaseData();
    } catch (err) {
      showToast(err.message || 'Failed.', 'error');
    }
  });
  document.getElementById('btn-sample-placement-csv').addEventListener('click', () => {
    document.getElementById('bulk-placement-csv').value =
      'Name, Roll No, Branch, Company, MNC, Package, Batch, Role, OfferDate\nAnanya Sharma, AV.SC.U4CSE22001, CSE, Microsoft, Yes, 42.5, 2026, SDE-1, 2026-02-15';
  });
  document.getElementById('bulk-placement-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const res = await api('/api/affairs/placements/bulk', { method: 'POST', body: { csv_text: document.getElementById('bulk-placement-csv').value } });
      showToast(res.message || 'Imported!', 'success');
      document.getElementById('bulk-placement-csv').value = '';
      loadShowcaseData();
    } catch (err) {
      showToast(err.message || 'Import failed.', 'error');
    }
  });

  // Hackathons
  function renderHackathons() {
    const wrap = document.getElementById('hackathons-list');
    if (!state.hackathons.length) {
      wrap.innerHTML = `<div class="sa-card"><p class="muted" style="margin:0;">No hackathons recorded yet.</p></div>`;
      return;
    }
    wrap.innerHTML = state.hackathons
      .map((h) => {
        const students = (h.students || []).map((s) => `<span class="pill pill-muted">${escapeHtml(s.name)}${s.roll_number ? ` (${escapeHtml(s.roll_number)})` : ''}</span>`).join('');
        const pics = (h.photos || []).length
          ? `<div class="photo-gallery">${h.photos.map((p) => `<a href="${escapeHtml(p)}" target="_blank" rel="noopener"><img src="${escapeHtml(p)}" class="photo-thumb" alt="Hackathon" /></a>`).join('')}</div>`
          : '';
        return `<div class="sa-card" style="margin-bottom:14px;"><div class="flex-between"><div><h3 style="margin:0;">${escapeHtml(h.title)}</h3><div class="muted" style="font-size:0.82rem;">${formatDate(h.event_date)} &middot; ${escapeHtml(h.organizer || h.scope)} (${escapeHtml(h.mode)})</div></div><div class="flex-gap"><span class="sa-badge sa-badge-ok">${escapeHtml(h.prize)}</span>${state.canEdit ? `<button type="button" class="sa-btn sa-btn-sm sa-btn-danger btn-del-hack" data-id="${h.id}">Delete</button>` : ''}</div></div>${h.summary ? `<p style="font-size:0.86rem;">${escapeHtml(h.summary)}</p>` : ''}${students ? `<div class="flex-gap" style="margin-top:8px;">${students}</div>` : ''}${pics}</div>`;
      })
      .join('');
    wrap.querySelectorAll('.btn-del-hack').forEach((btn) => {
      btn.addEventListener('click', async () => {
        if (!confirm('Delete hackathon?')) return;
        await api(`/api/affairs/hackathons/${btn.dataset.id}`, { method: 'DELETE' });
        loadShowcaseData();
      });
    });
  }
  document.getElementById('add-hackathon-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await api('/api/affairs/hackathons', { method: 'POST', body: new FormData(e.target) });
      showToast('Hackathon added!', 'success');
      e.target.reset();
      loadShowcaseData();
    } catch (err) {
      showToast(err.message || 'Failed.', 'error');
    }
  });

  // Grace Marks Engine
  async function loadGraceRules() {
    try {
      const data = await api('/api/affairs/grace/rules');
      state.graceRules = data.rules || [];
      state.graceCap = data.semester_cap ?? 10;
      document.getElementById('grace-sem-cap-input').value = state.graceCap;
      document.getElementById('grace-rules-table').innerHTML = state.graceRules.length
        ? `<table><thead><tr><th>Rule</th><th>Marks</th><th>Max / Sem</th><th>Status</th>${state.canEdit ? '<th>Actions</th>' : ''}</tr></thead><tbody>${state.graceRules
            .map(
              (r) => `<tr><td><strong>${escapeHtml(r.title)}</strong><div class="muted" style="font-size:0.76rem;">${escapeHtml(r.description)}</div></td><td><strong>${r.marks}</strong></td><td>${r.max_per_sem}</td><td><span class="sa-badge ${r.active ? 'sa-badge-ok' : 'sa-badge-warn'}">${r.active ? 'Active' : 'Disabled'}</span></td>${state.canEdit ? `<td class="flex-gap"><button type="button" class="sa-btn sa-btn-sm btn-edit-rule" data-id="${r.id}">Edit</button><button type="button" class="sa-btn sa-btn-sm btn-toggle-rule" data-id="${r.id}" data-active="${r.active ? 0 : 1}">${r.active ? 'Disable' : 'Enable'}</button><button type="button" class="sa-btn sa-btn-sm sa-btn-danger btn-del-rule" data-id="${r.id}">Delete</button></td>` : ''}</tr>`
            )
            .join('')}</tbody></table>`
        : `<p class="muted" style="margin:0;">No grace marks rules added yet. Add your custom rules below.</p>`;

      document.querySelectorAll('.btn-del-rule').forEach((btn) => {
        btn.addEventListener('click', async () => {
          if (!confirm('Delete this grace marks rule?')) return;
          await api(`/api/affairs/grace/rules/${btn.dataset.id}`, { method: 'DELETE' });
          showToast('Rule deleted.', 'info');
          loadGraceRules();
        });
      });

      document.querySelectorAll('.btn-edit-rule').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const rule = state.graceRules.find((x) => x.id === Number(btn.dataset.id));
          if (!rule) return;
          const m = prompt(`Marks for "${rule.title}":`, rule.marks);
          if (m === null) return;
          const mx = prompt(`Max per semester:`, rule.max_per_sem);
          if (mx === null) return;
          await api(`/api/affairs/grace/rules/${rule.id}`, { method: 'PATCH', body: { marks: Number(m), max_per_sem: Number(mx) } });
          showToast('Rule updated!', 'success');
          loadGraceRules();
        });
      });
      document.querySelectorAll('.btn-toggle-rule').forEach((btn) => {
        btn.addEventListener('click', async () => {
          await api(`/api/affairs/grace/rules/${btn.dataset.id}`, { method: 'PATCH', body: { active: Number(btn.dataset.active) === 1 } });
          loadGraceRules();
        });
      });
    } catch (_) {}
  }

  document.getElementById('grace-cap-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    await api('/api/affairs/grace/cap', { method: 'PUT', body: { semester_cap: Number(document.getElementById('grace-sem-cap-input').value) } });
    showToast('Semester cap updated!', 'success');
    loadGraceRules();
  });
  document.getElementById('add-grace-rule-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    await api('/api/affairs/grace/rules', { method: 'POST', body: Object.fromEntries(new FormData(e.target).entries()) });
    showToast('Rule added!', 'success');
    e.target.reset();
    loadGraceRules();
  });

  async function runGraceCalculation() {
    const semType = document.getElementById('grace-calc-sem').value;
    const year = document.getElementById('grace-calc-year').value;
    const data = await api(`/api/affairs/grace/calculate?semType=${encodeURIComponent(semType)}&year=${encodeURIComponent(year)}`);
    state.lastGraceCalc = data;
    document.getElementById('manual-grace-sem').value = data.range.semesterKey;
    document.getElementById('grace-calc-summary').innerHTML = `<strong>${escapeHtml(data.range.label)}</strong> &middot; Cap: <strong>${data.semesterCap}</strong> &middot; Found <strong>${data.recommendations.length}</strong> eligible student(s).`;
    const wrap = document.getElementById('grace-calc-table');
    if (!data.recommendations.length) {
      wrap.innerHTML = `<p class="muted">No eligible activities found in this semester.</p>`;
      return;
    }
    wrap.innerHTML = `<table><thead><tr><th>Student</th><th>Roll No</th><th>Breakdown</th><th>Awarded</th><th>Recommended</th>${state.canEdit ? '<th>Approve</th>' : ''}</tr></thead><tbody>${data.recommendations
      .map(
        (r, i) => `<tr><td><strong>${escapeHtml(r.student_name)}</strong></td><td><code>${escapeHtml(r.roll_number)}</code></td><td style="font-size:0.78rem;">${r.items.map((it) => `<div>&bull; ${escapeHtml(it.reason)} (+${it.marks})</div>`).join('')}</td><td>${r.already_awarded}</td><td><strong>+${r.recommended_marks}</strong></td>${state.canEdit ? `<td>${r.recommended_marks > 0 ? `<button type="button" class="sa-btn sa-btn-primary sa-btn-sm btn-approve-rec" data-idx="${i}">Award +${r.recommended_marks}</button>` : 'Cap Reached'}</td>` : ''}</tr>`
      )
      .join('')}</tbody></table>`;

    wrap.querySelectorAll('.btn-approve-rec').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const rec = state.lastGraceCalc.recommendations[Number(btn.dataset.idx)];
        await api('/api/affairs/grace/awards', {
          method: 'POST',
          body: {
            roll_number: rec.roll_number,
            student_name: rec.student_name,
            department: rec.department,
            semester_label: state.lastGraceCalc.range.semesterKey,
            rule_code: 'auto_algorithm',
            reason: rec.items.map((x) => x.reason).slice(0, 3).join('; '),
            marks: rec.recommended_marks,
          },
        });
        showToast(`Awarded +${rec.recommended_marks} to ${rec.student_name}!`, 'success');
        loadGraceAwards();
        runGraceCalculation();
      });
    });
  }
  document.getElementById('btn-run-grace-calc').addEventListener('click', runGraceCalculation);

  document.getElementById('manual-grace-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await api('/api/affairs/grace/awards', { method: 'POST', body: Object.fromEntries(new FormData(e.target).entries()) });
      showToast('Grace marks awarded!', 'success');
      e.target.reset();
      loadGraceAwards();
    } catch (err) {
      showToast(err.message || 'Award failed.', 'error');
    }
  });

  async function loadGraceAwards() {
    try {
      const data = await api('/api/affairs/grace/awards');
      const rows = data.awards || [];
      document.getElementById('grace-awards-table').innerHTML = rows.length
        ? `<table><thead><tr><th>Student</th><th>Roll No</th><th>Semester</th><th>Reason</th><th>Marks</th><th>Awarded By</th>${state.canEdit ? '<th>Action</th>' : ''}</tr></thead><tbody>${rows
            .map(
              (a) => `<tr><td><strong>${escapeHtml(a.student_name)}</strong></td><td><code>${escapeHtml(a.roll_number)}</code></td><td>${escapeHtml(a.semester_label)}</td><td>${escapeHtml(a.reason)}</td><td><strong>+${a.marks}</strong></td><td class="muted">${escapeHtml(a.awarded_by)}</td>${state.canEdit ? `<td><button type="button" class="sa-btn sa-btn-sm sa-btn-danger btn-del-award" data-id="${a.id}">Revoke</button></td>` : ''}</tr>`
            )
            .join('')}</tbody></table>`
        : `<p class="muted">No grace marks awarded yet.</p>`;
      document.querySelectorAll('.btn-del-award').forEach((btn) => {
        btn.addEventListener('click', async () => {
          if (!confirm('Revoke award?')) return;
          await api(`/api/affairs/grace/awards/${btn.dataset.id}`, { method: 'DELETE' });
          loadGraceAwards();
        });
      });
    } catch (_) {}
  }

  // Official Report
  function syncReportControls() {
    const p = document.getElementById('rep-period').value;
    document.getElementById('rep-sem-wrap').classList.toggle('hidden', p !== 'semester');
    document.getElementById('rep-year-wrap').classList.toggle('hidden', p === 'all');
  }
  document.getElementById('rep-period').addEventListener('change', syncReportControls);
  document.getElementById('btn-gen-report').addEventListener('click', generateReport);
  document.getElementById('btn-print-report').addEventListener('click', () => window.print());

  async function generateReport() {
    const period = document.getElementById('rep-period').value;
    const semType = document.getElementById('rep-sem-type').value;
    const year = document.getElementById('rep-year').value;
    const qs = `period=${encodeURIComponent(period)}&semType=${encodeURIComponent(semType)}&year=${encodeURIComponent(year)}`;
    document.getElementById('btn-csv-report').href = `/api/affairs/report.csv?${qs}`;

    try {
      const rep = await api(`/api/affairs/report?${qs}`);
      const s = rep.summary;
      const ps = rep.placementStats;
      document.getElementById('report-preview').innerHTML = `
        <div class="report-header">
          <div>
            <div style="font-size:0.75rem;text-transform:uppercase;letter-spacing:0.08em;font-weight:700;color:var(--sa-accent);">Amrita Vishwa Vidyapeetham &middot; Amaravati Campus (Est. 2022)</div>
            <h2 style="margin:4px 0 0;">Official Student Affairs Report</h2>
            <div class="muted" style="font-size:0.86rem;">Scope: <strong>${escapeHtml(rep.range.label)}</strong></div>
          </div>
          <div class="muted" style="font-size:0.78rem;">Generated: ${new Date(rep.generated_at).toLocaleString('en-IN')}</div>
        </div>
        <div class="kpi-grid">
          <div class="kpi"><div class="kpi-value">${s.total_events}</div><div class="kpi-label">Events</div></div>
          <div class="kpi"><div class="kpi-value">${s.unique_students}</div><div class="kpi-label">Unique Students</div></div>
          <div class="kpi"><div class="kpi-value">${s.total_hackathons}</div><div class="kpi-label">Hackathons</div></div>
          <div class="kpi"><div class="kpi-value">${s.major_achievements_count}</div><div class="kpi-label">Major Honors</div></div>
          <div class="kpi"><div class="kpi-value">${ps.highest_lpa} LPA</div><div class="kpi-label">Highest Package</div></div>
          <div class="kpi"><div class="kpi-value">${ps.average_lpa} LPA</div><div class="kpi-label">Avg Package</div></div>
          <div class="kpi"><div class="kpi-value">${ps.mnc_offers} / ${ps.unique_companies}</div><div class="kpi-label">MNC / Companies</div></div>
          <div class="kpi"><div class="kpi-value">${s.grace_marks_total}</div><div class="kpi-label">Grace Marks</div></div>
        </div>
        <div class="report-sign-grid">
          <div><div class="report-sign-box"></div><div class="muted" style="font-size:0.8rem;margin-top:6px;">Student Council Head &middot; Amrita Amaravati</div></div>
          <div><div class="report-sign-box"></div><div class="muted" style="font-size:0.8rem;margin-top:6px;">Office of Student Affairs &middot; Amrita Amaravati</div></div>
        </div>`;
    } catch (_) {}
  }

  // --- Init ---
  if (new URLSearchParams(window.location.search).get('embed') === '1') {
    document.querySelectorAll('.sa-sidebar-links, .sa-embed-hide').forEach((el) => el.classList.add('hidden'));
  }
  buildDynamicAcademicYears();
  populateCategorySelects();
  buildYearOptions(document.getElementById('grace-calc-year'), 2022);
  buildYearOptions(document.getElementById('rep-year'), 2022);
  syncReportControls();
  checkSession();

  // Live auto-refresh calendar whenever any club posts a published event or Super Admin / Council Head approves or updates an event
  if (typeof window.io === 'function') {
    const socket = window.io();
    let affairsTimer = null;
    socket.on('events:changed', (payload) => {
      if (payload?.type === 'booking') return;
      if (affairsTimer) clearTimeout(affairsTimer);
      affairsTimer = setTimeout(() => {
        affairsTimer = null;
        if (state.user) loadShowcaseData();
      }, 500);
    });
  }
})();
