(() => {
  const { api, escapeHtml, showToast, loadBranding } = window.App;

  const authView = document.getElementById('scanner-auth-view');
  const appView = document.getElementById('scanner-app-view');
  const logoutBtn = document.getElementById('btn-logout');
  const feedbackEl = document.getElementById('scan-feedback');
  const startCamBtn = document.getElementById('btn-start-cam');
  const stopCamBtn = document.getElementById('btn-stop-cam');

  const params = new URLSearchParams(window.location.search);
  let activeEventId = params.get('event_id') ? Number(params.get('event_id')) : null;
  let html5QrCode = null;
  let isProcessingScan = false;
  let lastToken = '';
  let lastScanTime = 0;
  let socket = null;
  let refreshTimer = null;
  let pollTimer = null;
  let cachedCheckedInList = [];

  function ensureLivePolling() {
    if (pollTimer) return;
    pollTimer = setInterval(() => {
      if (activeEventId && !isProcessingScan && document.visibilityState === 'visible') {
        loadContext({ silent: true }).catch(() => {});
      }
    }, 5000);
  }

  function connectScannerSocket(eventId) {
    ensureLivePolling();
    if (!eventId || typeof window.io !== 'function') return;
    if (!socket) {
      socket = window.io();
      socket.on('event:updated', (payload) => {
        if (activeEventId && Number(payload.eventId) === Number(activeEventId)) {
          // Debounced background stats refresh so multiple scanners stay synced without interrupting camera
          clearTimeout(refreshTimer);
          refreshTimer = setTimeout(() => loadContext({ silent: true }), 250);
        }
      });
    }
    socket.emit('join:event', eventId);
  }

  function playTone(freq, duration = 0.14) {
    try {
      const ctx = new (window.AudioContext || window.webkitAudioContext)();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.frequency.value = freq;
      gain.gain.value = 0.12;
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start();
      osc.stop(ctx.currentTime + duration);
    } catch (_) {}
  }

  async function checkSession() {
    const { authenticated, user } = await api('/api/auth/me');
    if (authenticated && ['scanner', 'club', 'council', 'super_admin'].includes(user.role)) {
      authView.classList.add('hidden');
      appView.classList.remove('hidden');
      logoutBtn.classList.remove('hidden');
      document.getElementById('scanner-role-pill').textContent = `${user.role.toUpperCase()} • ${user.name}`;
      if (user.role === 'scanner') {
        activeEventId = user.event_id;
      }
      await loadContext();
    } else {
      authView.classList.remove('hidden');
      appView.classList.add('hidden');
      logoutBtn.classList.add('hidden');
    }
  }

  async function loadContext() {
    const qs = activeEventId ? `?event_id=${activeEventId}` : '';
    const data = await api(`/api/scanner/context${qs}`);

    if (!data.event && data.availableEvents) {
      const pickerWrap = document.getElementById('event-picker-wrap');
      const picker = document.getElementById('scanner-event-picker');
      pickerWrap.classList.remove('hidden');
      picker.innerHTML =
        `<option value="">Select event to scan...</option>` +
        data.availableEvents
          .map((e) => `<option value="${e.id}">${escapeHtml(e.title)} (${e.event_date})</option>`)
          .join('');
      picker.onchange = () => {
        if (picker.value) {
          activeEventId = Number(picker.value);
          loadContext();
        }
      };
      document.getElementById('scanner-event-title').textContent = 'Select an Event';
      return;
    }

    const ev = data.event;
    activeEventId = ev.id;
    connectScannerSocket(ev.id);
    document.getElementById('scanner-event-title').textContent = ev.title;
    document.getElementById('scanner-event-meta').textContent = `${ev.club_name} • ${ev.venue_name} • ${ev.event_date} (${ev.start_time}–${ev.end_time})`;

    const recheckBanner = document.getElementById('scanner-recheck-banner');
    if (ev.recheck_mode) {
      recheckBanner.classList.remove('hidden');
      recheckBanner.innerHTML = `<strong>RE-CHECK MODE ACTIVE (${escapeHtml(ev.recheck_window_label || 'Re-Check')}):</strong> Previously checked-in tickets will be re-verified and logged.`;
    } else {
      recheckBanner.classList.add('hidden');
    }

    const s = data.stats;
    document.getElementById('scanner-kpis').innerHTML = `
      <div class="kpi-card"><div class="kpi-label">Booked</div><div class="kpi-value">${s.booked}</div></div>
      <div class="kpi-card"><div class="kpi-label">Checked In</div><div class="kpi-value" style="color:#34d399">${s.checked_in}</div></div>
      <div class="kpi-card"><div class="kpi-label">Pending</div><div class="kpi-value" style="color:#fbbf24">${s.pending}</div></div>
      <div class="kpi-card"><div class="kpi-label">Re-Checks</div><div class="kpi-value" style="color:#60a5fa">${s.rechecks}</div></div>
    `;

    const recentEl = document.getElementById('recent-scans-list');
    recentEl.innerHTML = data.recentScans.length
      ? data.recentScans
          .map(
            (r) => `
            <div style="padding:10px;border-bottom:1px solid var(--border);display:flex;justify-content:space-between;gap:8px;">
              <div>
                <strong>${escapeHtml(r.attendee_name)}</strong> (${escapeHtml(r.roll_number)})<br />
                <span class="muted" style="font-size:0.75rem;">${escapeHtml(r.timestamp)} &bull; by ${escapeHtml(r.staff_name)}</span>
              </div>
              <div style="text-align:right;">
                <span class="pill ${r.mode === 'recheck' ? 'pill-info' : 'pill-success'}">${r.mode === 'recheck' ? 'RE-CHECK' : `SEAT ${escapeHtml(r.assigned_seat_label || '-')}`}</span>
              </div>
            </div>`
          )
          .join('')
      : '<div class="muted">No scans yet for this event.</div>';

    cachedCheckedInList = data.checkedInList || [];
    const cntEl = document.getElementById('scanner-checkedin-count');
    if (cntEl) cntEl.textContent = String(cachedCheckedInList.length);
    renderScannerCheckedInList();
  }

  function renderScannerCheckedInList() {
    const box = document.getElementById('checkedin-full-list');
    if (!box) return;
    const q = (document.getElementById('scanner-checkedin-search')?.value || '').trim().toLowerCase();
    const list = cachedCheckedInList.filter((c) => {
      if (!q) return true;
      return [c.attendee_name, c.roll_number, c.seat_label, c.department, c.section, c.year]
        .join(' ')
        .toLowerCase()
        .includes(q);
    });
    box.innerHTML = list.length
      ? `<table>
          <thead><tr><th>#</th><th>Student</th><th>Roll No</th><th>Dept/Sec/Yr</th><th>Seat</th><th>Time</th></tr></thead>
          <tbody>
            ${list
              .map(
                (c, i) => `
                <tr>
                  <td class="muted">${i + 1}</td>
                  <td><strong>${escapeHtml(c.attendee_name)}</strong></td>
                  <td><code>${escapeHtml(c.roll_number)}</code></td>
                  <td style="font-size:0.78rem;">${escapeHtml(c.department || '-')} / ${escapeHtml(c.section || '-')} / ${escapeHtml(c.year || '-')}</td>
                  <td><span class="pill pill-success">${escapeHtml(c.seat_label || 'General')}</span></td>
                  <td style="font-size:0.76rem;">${escapeHtml(c.checked_in_at || '—')}</td>
                </tr>`
              )
              .join('')}
          </tbody>
        </table>`
      : `<div class="muted" style="padding:14px;">${cachedCheckedInList.length ? 'No checked-in student matches your search.' : 'No students checked in yet.'}</div>`;
  }

  document.querySelectorAll('.scanner-list-tab').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.scanner-list-tab').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      const showFull = btn.dataset.listTab === 'checkedin';
      document.getElementById('recent-scans-list')?.classList.toggle('hidden', showFull);
      document.getElementById('checkedin-full-list')?.classList.toggle('hidden', !showFull);
      document.getElementById('scanner-checkedin-search')?.classList.toggle('hidden', !showFull);
    });
  });
  document.getElementById('scanner-checkedin-search')?.addEventListener('input', renderScannerCheckedInList);

  function showFeedback(status, message, attendee) {
    feedbackEl.className = `scan-result ${status}`;
    feedbackEl.classList.remove('hidden');

    const titleMap = {
      valid: 'VALID — CHECKED IN',
      recheck_valid: 'RE-CHECK VERIFIED',
      already_scanned: 'ALREADY SCANNED',
      invalid: 'INVALID TICKET',
    };

    const seatBig =
      attendee?.seat_label && (status === 'valid' || status === 'recheck_valid')
        ? `<div style="font-size:2.2rem;font-weight:900;margin:8px 0;color:var(--text);">SEAT ${escapeHtml(attendee.seat_label)}</div>`
        : '';

    const attendeeHtml = attendee
      ? `<div style="margin-top:6px;font-size:0.9rem;">
           <strong>${escapeHtml(attendee.name)}</strong> (${escapeHtml(attendee.roll_number)})<br />
           <span class="muted">${escapeHtml(attendee.section || '')} ${escapeHtml(attendee.year || '')} &bull; ${escapeHtml(attendee.gender || '')}</span>
         </div>`
      : '';

    feedbackEl.innerHTML = `
      <div style="font-size:0.82rem;font-weight:800;letter-spacing:0.1em;">${titleMap[status] || status}</div>
      ${seatBig}
      <div style="font-size:0.92rem;font-weight:600;">${escapeHtml(message)}</div>
      ${attendeeHtml}
    `;
  }

  async function processToken(token) {
    const clean = String(token || '').trim();
    if (!clean || isProcessingScan) return;

    const now = Date.now();
    if (clean === lastToken && now - lastScanTime < 2500) return;

    isProcessingScan = true;
    lastToken = clean;
    lastScanTime = now;

    try {
      const res = await api('/api/scanner/scan', {
        method: 'POST',
        body: { qr_token: clean, event_id: activeEventId },
      });
      playTone(880, 0.14);
      showFeedback(res.status, res.message, res.attendee);
      await loadContext();
    } catch (err) {
      const status = err.data?.status || 'invalid';
      playTone(status === 'already_scanned' ? 440 : 220, 0.25);
      showFeedback(status, err.data?.message || err.message, err.data?.attendee);
    } finally {
      isProcessingScan = false;
    }
  }

  const camSelect = document.getElementById('camera-facing-select');
  const flipCamBtn = document.getElementById('btn-flip-cam');

  async function stopCamera() {
    if (html5QrCode) {
      try {
        await html5QrCode.stop();
      } catch (_) {}
      try {
        html5QrCode.clear();
      } catch (_) {}
      html5QrCode = null;
    }
    stopCamBtn.classList.add('hidden');
    flipCamBtn?.classList.add('hidden');
    startCamBtn.classList.remove('hidden');
  }

  async function pickCameraConfig(preferredFacing = 'environment') {
    try {
      const devices = await window.Html5Qrcode.getCameras();
      if (devices && devices.length > 0) {
        if (preferredFacing === 'environment') {
          const backCams = devices.filter((d) => /back|rear|environment/i.test(d.label || ''));
          if (backCams.length > 0) {
            const mainBack = backCams.find((d) => !/ultra|wide|macro|tele/i.test(d.label || '')) || backCams[0];
            return mainBack.id;
          }
          if (devices.length > 1) return devices[devices.length - 1].id;
        } else {
          const frontCam = devices.find((d) => /front|user|selfie/i.test(d.label || ''));
          if (frontCam) return frontCam.id;
          return devices[0].id;
        }
      }
    } catch (_) {}
    return { facingMode: preferredFacing };
  }

  async function startCamera() {
    if (typeof window.Html5Qrcode !== 'function') {
      showToast('Camera library failed to load. Use manual QR input below.', 'error');
      return;
    }
    const facing = camSelect?.value || 'environment';
    await stopCamera();
    try {
      html5QrCode = new window.Html5Qrcode('qr-reader');
      const camTarget = await pickCameraConfig(facing);
      const scanConfig = { fps: 12, qrbox: { width: 220, height: 220 } };
      try {
        await html5QrCode.start(
          camTarget,
          scanConfig,
          (decodedText) => processToken(decodedText),
          () => {}
        );
      } catch (_) {
        // Fallback to standard facingMode constraint if deviceId failed
        await html5QrCode.start(
          { facingMode: facing },
          scanConfig,
          (decodedText) => processToken(decodedText),
          () => {}
        );
      }
      startCamBtn.classList.add('hidden');
      stopCamBtn.classList.remove('hidden');
      flipCamBtn?.classList.remove('hidden');
    } catch (err) {
      await stopCamera();
      showToast(`Camera access error (HTTPS required on mobile): ${err}`, 'error');
    }
  }

  startCamBtn.addEventListener('click', startCamera);
  stopCamBtn.addEventListener('click', stopCamera);

  flipCamBtn?.addEventListener('click', async () => {
    if (camSelect) {
      camSelect.value = camSelect.value === 'environment' ? 'user' : 'environment';
    }
    await startCamera();
  });

  camSelect?.addEventListener('change', async () => {
    if (html5QrCode) {
      await startCamera();
    }
  });

  document.getElementById('manual-scan-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const input = document.getElementById('manual-token-input');
    await processToken(input.value);
    input.value = '';
    input.focus();
  });

  document.getElementById('scanner-login-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    try {
      await api('/api/auth/login', {
        method: 'POST',
        body: { role: 'scanner', username: fd.get('username'), password: fd.get('password') },
      });
      showToast('Scanner signed in!', 'success');
      await checkSession();
    } catch (err) {
      showToast(err.message, 'error');
    }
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
