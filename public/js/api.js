/**
 * Shared frontend API wrapper, theme loader, and UI helpers.
 */
window.App = (() => {
  let cachedConfig = null;

  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function showToast(message, type = 'info') {
    let container = document.getElementById('toast-container');
    if (!container) {
      container = document.createElement('div');
      container.id = 'toast-container';
      container.setAttribute('role', 'status');
      container.setAttribute('aria-live', 'polite');
      document.body.appendChild(container);
    }
    const el = document.createElement('div');
    el.className = `toast ${type}`;
    el.setAttribute('role', type === 'error' ? 'alert' : 'status');
    el.textContent = message;
    container.appendChild(el);
    setTimeout(() => el.remove(), 4200);
  }

  /**
   * Injects global WCAG accessibility enhancements on every page:
   *  - Skip-to-main-content keyboard link
   *  - Escape key handler for open modals
   *  - Floating Accessibility Toolbar (High Contrast, Text Size A-/A/A+, Reduce Motion)
   */
  function initAccessibility() {
    if (document.getElementById('a11y-fab')) return;

    // 1. Skip link
    const main = document.querySelector('main');
    if (main) {
      if (!main.id) main.id = 'main-content';
      const skip = document.createElement('a');
      skip.href = `#${main.id}`;
      skip.className = 'skip-link';
      skip.textContent = 'Skip to main content';
      document.body.prepend(skip);
    }

    // 2. Escape key closes any open modal
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        document.querySelectorAll('.modal-backdrop.open').forEach((m) => m.classList.remove('open'));
        const panel = document.getElementById('a11y-panel');
        if (panel) panel.classList.add('hidden');
      }
    });

    // 3. Apply persisted accessibility preferences
    const prefs = {
      contrast: localStorage.getItem('a11y_contrast') || 'normal',
      motion: localStorage.getItem('a11y_motion') || 'normal',
      scale: parseFloat(localStorage.getItem('a11y_scale') || '1'),
    };

    const applyPrefs = () => {
      document.documentElement.dataset.contrast = prefs.contrast === 'high' ? 'high' : '';
      document.documentElement.dataset.reduceMotion = prefs.motion === 'reduce' ? 'true' : '';
      document.documentElement.style.fontSize = `${Math.round(prefs.scale * 16)}px`;
    };
    applyPrefs();

    // 4. Separate Accessibility button mounted cleanly in the navbar (never overlaps cards)
    const fab = document.createElement('button');
    fab.id = 'a11y-fab';
    fab.type = 'button';
    fab.className = 'a11y-nav-btn';
    fab.setAttribute('aria-label', 'Accessibility options');
    fab.setAttribute('aria-expanded', 'false');
    fab.title = 'Accessibility Settings (Text Size, High Contrast, Reduce Motion)';
    fab.innerHTML = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="4.5" r="2"/><path d="M5 9.5h14"/><path d="M12 9.5v5.5"/><path d="M9 21l3-6 3 6"/></svg><span>Accessibility</span>`;

    const panel = document.createElement('div');
    panel.id = 'a11y-panel';
    panel.className = 'a11y-panel hidden';
    panel.setAttribute('role', 'region');
    panel.setAttribute('aria-label', 'Accessibility controls');
    panel.innerHTML = `
      <h4>Accessibility</h4>
      <div class="a11y-row">
        <span>Text Size</span>
        <div class="flex-gap" style="gap:6px;">
          <button type="button" class="btn btn-secondary btn-sm" id="a11y-dec" aria-label="Decrease text size">A-</button>
          <button type="button" class="btn btn-secondary btn-sm" id="a11y-reset" aria-label="Reset text size">A</button>
          <button type="button" class="btn btn-secondary btn-sm" id="a11y-inc" aria-label="Increase text size">A+</button>
        </div>
      </div>
      <div class="a11y-row">
        <span>High Contrast</span>
        <button type="button" class="btn btn-secondary btn-sm" id="a11y-contrast">${prefs.contrast === 'high' ? 'ON' : 'OFF'}</button>
      </div>
      <div class="a11y-row">
        <span>Reduce Motion</span>
        <button type="button" class="btn btn-secondary btn-sm" id="a11y-motion">${prefs.motion === 'reduce' ? 'ON' : 'OFF'}</button>
      </div>
    `;

    fab.addEventListener('click', (e) => {
      e.stopPropagation();
      const isHidden = panel.classList.toggle('hidden');
      fab.setAttribute('aria-expanded', String(!isHidden));
    });

    panel.addEventListener('click', (e) => e.stopPropagation());

    // Close accessibility panel when clicking/tapping anywhere outside it
    document.addEventListener('click', (e) => {
      if (!panel.classList.contains('hidden') && !panel.contains(e.target) && !fab.contains(e.target)) {
        panel.classList.add('hidden');
        fab.setAttribute('aria-expanded', 'false');
      }
    });

    panel.querySelector('#a11y-dec').addEventListener('click', () => {
      prefs.scale = Math.max(0.85, Number((prefs.scale - 0.1).toFixed(2)));
      localStorage.setItem('a11y_scale', String(prefs.scale));
      applyPrefs();
    });
    panel.querySelector('#a11y-reset').addEventListener('click', () => {
      prefs.scale = 1;
      localStorage.setItem('a11y_scale', '1');
      applyPrefs();
    });
    panel.querySelector('#a11y-inc').addEventListener('click', () => {
      prefs.scale = Math.min(1.35, Number((prefs.scale + 0.1).toFixed(2)));
      localStorage.setItem('a11y_scale', String(prefs.scale));
      applyPrefs();
    });
    panel.querySelector('#a11y-contrast').addEventListener('click', (e) => {
      prefs.contrast = prefs.contrast === 'high' ? 'normal' : 'high';
      localStorage.setItem('a11y_contrast', prefs.contrast);
      e.target.textContent = prefs.contrast === 'high' ? 'ON' : 'OFF';
      applyPrefs();
    });
    panel.querySelector('#a11y-motion').addEventListener('click', (e) => {
      prefs.motion = prefs.motion === 'reduce' ? 'normal' : 'reduce';
      localStorage.setItem('a11y_motion', prefs.motion);
      e.target.textContent = prefs.motion === 'reduce' ? 'ON' : 'OFF';
      applyPrefs();
    });

    const navLinks = document.querySelector('.nav-links');
    if (navLinks) {
      const wrap = document.createElement('div');
      wrap.className = 'a11y-wrap';
      wrap.appendChild(fab);
      wrap.appendChild(panel);
      navLinks.appendChild(wrap);
    } else {
      document.body.appendChild(fab);
      document.body.appendChild(panel);
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initAccessibility);
  } else {
    initAccessibility();
  }

  async function api(url, options = {}) {
    const opts = {
      credentials: 'include',
      headers: {},
      ...options,
    };

    if (opts.body && !(opts.body instanceof FormData) && typeof opts.body === 'object') {
      opts.headers['Content-Type'] = 'application/json';
      opts.body = JSON.stringify(opts.body);
    }

    const res = await fetch(url, opts);
    const contentType = res.headers.get('content-type') || '';
    const data = contentType.includes('application/json') ? await res.json() : await res.text();

    if (!res.ok) {
      const msg = typeof data === 'object' && data?.error ? data.error : `Request failed (${res.status})`;
      const err = new Error(msg);
      err.status = res.status;
      err.data = data;
      throw err;
    }
    return data;
  }

  /**
   * Loads live college branding & theme colors from /api/public/config
   * and applies them to CSS variables and navbar elements.
   */
  async function loadBranding() {
    try {
      cachedConfig = await api('/api/public/config');
      const root = document.documentElement;
      if (cachedConfig.theme_primary) root.style.setProperty('--primary', cachedConfig.theme_primary);
      if (cachedConfig.theme_accent) root.style.setProperty('--accent', cachedConfig.theme_accent);
      if (cachedConfig.theme_bg) root.style.setProperty('--bg', cachedConfig.theme_bg);

      document.querySelectorAll('[data-brand-name]').forEach((el) => {
        el.textContent = cachedConfig.college_short_name || 'Amrita Events';
      });
      document.querySelectorAll('[data-college-name]').forEach((el) => {
        el.textContent = cachedConfig.college_name || 'Amrita Vishwa Vidyapeetham';
      });
      if (cachedConfig.college_logo_url) {
        document.querySelectorAll('[data-brand-mark]').forEach((el) => {
          el.innerHTML = `<img src="${escapeHtml(cachedConfig.college_logo_url)}" alt="${escapeHtml(cachedConfig.college_name || 'Amrita Vishwa Vidyapeetham')} logo" />`;
        });
      }

      // Automatically initialize & sync Google Analytics 4 when GA_MEASUREMENT_ID is set
      const gaId = cachedConfig.ga_measurement_id;
      if (gaId && /^G-[A-Z0-9]+$/i.test(gaId) && !window.__AMRITA_GA_INIT) {
        window.__AMRITA_GA_INIT = true;
        window.dataLayer = window.dataLayer || [];
        window.gtag = function gtag() {
          window.dataLayer.push(arguments);
        };
        window.gtag('js', new Date());
        window.gtag('config', gaId, { anonymize_ip: true });
        const s = document.createElement('script');
        s.async = true;
        s.src = `https://www.googletagmanager.com/gtag/js?id=${encodeURIComponent(gaId)}`;
        document.head.appendChild(s);
      }

      return cachedConfig;
    } catch (_) {
      return null;
    }
  }

  function formatDate(dateStr) {
    if (!dateStr) return '';
    const d = new Date(`${dateStr}T00:00:00`);
    if (isNaN(d.getTime())) return dateStr;
    return d.toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
  }

  function policyLabel(policy) {
    if (policy === 'gender_split_lr') return 'Gender-Split Seating (M/F)';
    if (policy === 'venue_zones') return 'Custom Venue Zones';
    return 'Open / Mixed Seating';
  }

  function openForgotPasswordModal(role = 'club') {
    let backdrop = document.getElementById('global-forgot-pw-modal');
    if (!backdrop) {
      backdrop = document.createElement('div');
      backdrop.id = 'global-forgot-pw-modal';
      backdrop.className = 'modal-backdrop';
      backdrop.innerHTML = `
        <div class="modal" style="max-width:440px;">
          <div class="flex-between" style="margin-bottom:10px;">
            <h3 style="margin:0;">Reset Password</h3>
            <button type="button" id="close-forgot-pw-modal" class="btn btn-secondary btn-sm">Close</button>
          </div>
          <p class="muted" style="font-size:0.84rem;margin-top:0;">
            Enter your registered email to receive a 6-digit reset code (valid for 15 minutes).
          </p>
          <form id="forgot-pw-req-form" style="margin-bottom:14px;">
            <input type="hidden" id="forgot-pw-role" name="role" />
            <div class="form-group">
              <label>Registered Email *</label>
              <input id="forgot-pw-email" name="email" type="email" required placeholder="you@amrita.edu" />
            </div>
            <button type="submit" class="btn btn-primary" style="width:100%;">Send 6-Digit Reset Code</button>
          </form>
          <form id="forgot-pw-verify-form" class="hidden" style="padding-top:12px;border-top:1px solid var(--border);">
            <div class="form-group">
              <label>6-Digit Verification Code *</label>
              <input id="forgot-pw-code" name="code" type="text" inputmode="numeric" maxlength="6" required placeholder="123456" />
            </div>
            <div class="form-group">
              <label>New Strong Password * (min 8 chars, A-Z, a-z, 0-9)</label>
              <input id="forgot-pw-new" name="new_password" type="password" minlength="8" required placeholder="NewStrong@2026" />
            </div>
            <button type="submit" class="btn btn-primary" style="width:100%;">Verify Code &amp; Reset Password</button>
          </form>
        </div>
      `;
      document.body.appendChild(backdrop);

      backdrop.querySelector('#close-forgot-pw-modal').addEventListener('click', () => {
        backdrop.classList.remove('open');
      });
      backdrop.addEventListener('click', (e) => {
        if (e.target === backdrop) backdrop.classList.remove('open');
      });

      backdrop.querySelector('#forgot-pw-req-form').addEventListener('submit', async (e) => {
        e.preventDefault();
        const roleVal = backdrop.querySelector('#forgot-pw-role').value;
        const emailVal = backdrop.querySelector('#forgot-pw-email').value.trim();
        try {
          const res = await api('/api/auth/forgot-password', {
            method: 'POST',
            body: { role: roleVal, email: emailVal },
          });
          showToast(res.message || 'Reset code sent!', 'success');
          backdrop.querySelector('#forgot-pw-verify-form').classList.remove('hidden');
          backdrop.querySelector('#forgot-pw-code').focus();
        } catch (err) {
          showToast(err.message || 'Failed to send reset code.', 'error');
        }
      });

      backdrop.querySelector('#forgot-pw-verify-form').addEventListener('submit', async (e) => {
        e.preventDefault();
        const roleVal = backdrop.querySelector('#forgot-pw-role').value;
        const emailVal = backdrop.querySelector('#forgot-pw-email').value.trim();
        const codeVal = backdrop.querySelector('#forgot-pw-code').value.trim();
        const newPw = backdrop.querySelector('#forgot-pw-new').value;
        try {
          const res = await api('/api/auth/reset-password', {
            method: 'POST',
            body: { role: roleVal, email: emailVal, code: codeVal, new_password: newPw },
          });
          showToast(res.message || 'Password reset successfully!', 'success');
          backdrop.querySelector('#forgot-pw-req-form').reset();
          backdrop.querySelector('#forgot-pw-verify-form').reset();
          backdrop.querySelector('#forgot-pw-verify-form').classList.add('hidden');
          backdrop.classList.remove('open');
        } catch (err) {
          showToast(err.message || 'Reset failed.', 'error');
        }
      });
    }

    backdrop.querySelector('#forgot-pw-role').value = role;
    backdrop.querySelector('#forgot-pw-verify-form').classList.add('hidden');
    backdrop.classList.add('open');
    backdrop.querySelector('#forgot-pw-email').focus();
  }

  /**
   * Subtle, dismissible student notification banner whenever a new event is published.
   * Tracks the last dismissed event ID in localStorage so students see newly added events
   * both in real time (via Socket.IO) and on their next visit without nagging.
   */
  function showNewEventNotice(ev, { extraCount = 0, live = false } = {}) {
    if (!ev || !ev.id) return;
    const dismissedId = Number(localStorage.getItem('amrita_dismissed_event_id') || 0);
    if (!live && Number(ev.id) <= dismissedId) return;

    const main = document.querySelector('main.container');
    if (!main) return;

    let bar = document.getElementById('student-new-event-bar');
    if (!bar) {
      bar = document.createElement('div');
      bar.id = 'student-new-event-bar';
      bar.className = 'student-new-event-bar';
      bar.setAttribute('role', 'status');
      main.prepend(bar);
    }

    const isFest = String(ev.category || '').toLowerCase() === 'fest';
    const isComp = Boolean(ev.is_compulsory);
    const badgeClass = isComp ? 'pill-danger' : isFest ? 'pill-warning' : 'pill-primary';
    const badgeLabel = isComp
      ? `Compulsory${ev.compulsory_for ? ` · ${escapeHtml(ev.compulsory_for)}` : ''}`
      : isFest
      ? '★ New Fest'
      : 'New Event';
    const moreText = extraCount > 0 ? ` (+${extraCount} more new)` : '';
    bar.innerHTML = `
      <div class="new-ev-left">
        <span class="pill ${badgeClass}">${badgeLabel}</span>
        <span class="new-ev-text">
          <strong>${escapeHtml(ev.title)}</strong>
          <span class="muted"> &middot; ${escapeHtml(ev.club_name || ev.category || '')}${ev.event_date ? ` &middot; ${escapeHtml(formatDate(ev.event_date))}` : ''}${moreText}</span>
        </span>
      </div>
      <div class="new-ev-actions">
        <a href="/event.html?id=${ev.id}" class="btn btn-primary btn-sm">View &rarr;</a>
        <button type="button" class="btn btn-secondary btn-sm" id="btn-dismiss-new-ev" aria-label="Dismiss notification">&times;</button>
      </div>
    `;

    bar.querySelector('#btn-dismiss-new-ev')?.addEventListener('click', () => {
      localStorage.setItem('amrita_dismissed_event_id', String(ev.id));
      bar.remove();
    });

    if (live) {
      showToast(`New ${isFest ? 'Fest' : 'Event'} Added: ${ev.title}`, 'success');
    }
  }

  function checkAndShowLatestEventNotice(events) {
    if (!Array.isArray(events) || !events.length) return;
    const sorted = [...events].sort((a, b) => Number(b.id) - Number(a.id));
    const latest = sorted[0];
    const dismissedId = Number(localStorage.getItem('amrita_dismissed_event_id') || 0);
    if (Number(latest.id) <= dismissedId) return;
    const newCount = sorted.filter((e) => Number(e.id) > dismissedId).length;
    showNewEventNotice(latest, { extraCount: dismissedId > 0 ? Math.max(0, newCount - 1) : 0, live: false });
  }

  function formatTime(hhmm) {
    if (!hhmm) return '';
    const m = String(hhmm).trim().match(/^(\d{1,2}):(\d{2})/);
    if (!m) return String(hhmm);
    let h = parseInt(m[1], 10);
    const min = m[2];
    const ampm = h >= 12 ? 'PM' : 'AM';
    h = h % 12;
    if (h === 0) h = 12;
    return `${h}:${min} ${ampm}`;
  }

  /**
   * Automatically replaces native <input type="time"> controls with a clean
   * 12-hour (Hour : Minute + AM/PM) selector so every browser/OS uses 12-hour format
   * while submitting canonical 24-hour HH:MM values to the backend for exact overlap checks.
   */
  function init12HourTimePickers() {
    document.querySelectorAll('input[type="time"]').forEach((orig) => {
      if (orig.dataset.time12Init === '1') return;
      orig.dataset.time12Init = '1';

      const wrap = document.createElement('div');
      wrap.className = 'time12-picker';

      const hrSel = document.createElement('select');
      hrSel.setAttribute('aria-label', 'Hour');
      for (let h = 1; h <= 12; h++) {
        const opt = document.createElement('option');
        opt.value = String(h);
        opt.textContent = String(h).padStart(2, '0');
        hrSel.appendChild(opt);
      }

      const minSel = document.createElement('select');
      minSel.setAttribute('aria-label', 'Minute');
      for (let m = 0; m < 60; m += 5) {
        const opt = document.createElement('option');
        opt.value = String(m).padStart(2, '0');
        opt.textContent = String(m).padStart(2, '0');
        minSel.appendChild(opt);
      }

      const ampmSel = document.createElement('select');
      ampmSel.setAttribute('aria-label', 'AM or PM');
      ['AM', 'PM'].forEach((p) => {
        const opt = document.createElement('option');
        opt.value = p;
        opt.textContent = p;
        ampmSel.appendChild(opt);
      });

      const syncFromOrig = () => {
        const val = orig.value || orig.getAttribute('value') || '10:00';
        const m = String(val).match(/^(\d{1,2}):(\d{2})/);
        let h24 = m ? parseInt(m[1], 10) : 10;
        let minVal = m ? Math.round(parseInt(m[2], 10) / 5) * 5 : 0;
        if (minVal >= 60) minVal = 55;
        const ampm = h24 >= 12 ? 'PM' : 'AM';
        let h12 = h24 % 12;
        if (h12 === 0) h12 = 12;
        hrSel.value = String(h12);
        minSel.value = String(minVal).padStart(2, '0');
        ampmSel.value = ampm;
      };

      const syncToOrig = () => {
        let h24 = parseInt(hrSel.value, 10) % 12;
        if (ampmSel.value === 'PM') h24 += 12;
        orig.value = `${String(h24).padStart(2, '0')}:${minSel.value}`;
        orig.dispatchEvent(new Event('change', { bubbles: true }));
      };

      syncFromOrig();
      syncToOrig();

      [hrSel, minSel, ampmSel].forEach((sel) => sel.addEventListener('change', syncToOrig));

      const form = orig.closest('form');
      if (form) {
        form.addEventListener('reset', () => setTimeout(() => { syncFromOrig(); syncToOrig(); }, 0));
      }

      orig.type = 'hidden';
      orig.parentNode.insertBefore(wrap, orig);
      wrap.appendChild(hrSel);
      const colon = document.createElement('span');
      colon.className = 'time12-sep';
      colon.textContent = ':';
      wrap.appendChild(colon);
      wrap.appendChild(minSel);
      wrap.appendChild(ampmSel);
      wrap.appendChild(orig);
    });
  }

  return {
    api,
    escapeHtml,
    showToast,
    loadBranding,
    formatDate,
    formatTime,
    policyLabel,
    openForgotPasswordModal,
    showNewEventNotice,
    checkAndShowLatestEventNotice,
    init12HourTimePickers,
    getConfig: () => cachedConfig,
  };
})();

// Global convenience aliases used across portal scripts
window.apiRequest = window.App.api;
window.escapeHtml = window.App.escapeHtml;
window.showToast = window.App.showToast;
window.loadBranding = window.App.loadBranding;

document.addEventListener('DOMContentLoaded', () => {
  window.App.loadBranding();
  window.App.init12HourTimePickers();
  document.querySelectorAll('[data-forgot-role]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.preventDefault();
      window.App.openForgotPasswordModal(btn.dataset.forgotRole || 'club');
    });
  });

  // Defense-in-depth Inspect Element guard on staff/admin/council/club portals:
  // If an unauthenticated student tries to unhide a protected dashboard container via DevTools,
  // immediately re-hide it. All actual data & mutations remain strictly server-enforced via HttpOnly JWTs.
  const protectedIds = [
    { id: 'admin-app-view', roles: ['super_admin'] },
    { id: 'admin-dashboard', roles: ['super_admin'] },
    { id: 'council-dashboard', roles: ['council', 'super_admin'] },
    { id: 'club-dashboard', roles: ['club', 'super_admin'] },
    { id: 'scanner-app', roles: ['scanner', 'club', 'council', 'super_admin'] },
    { id: 'affairs-app-view', roles: ['council', 'super_admin'] },
  ];
  const presentProtected = protectedIds.filter((p) => document.getElementById(p.id));
  if (presentProtected.length) {
    window.App.api('/api/auth/me')
      .then((me) => {
        const authedRole = me?.authenticated ? me.user?.role : null;
        presentProtected.forEach(({ id, roles }) => {
          const el = document.getElementById(id);
          if (!el) return;
          if (authedRole && roles.includes(authedRole)) return; // Legitimately authenticated

          const enforceHide = () => {
            if (!el.classList.contains('hidden')) {
              el.classList.add('hidden');
            }
            if (el.style.display && el.style.display !== 'none') {
              el.style.display = '';
            }
          };
          enforceHide();
          const obs = new MutationObserver(() => {
            // Re-check auth only if user hasn't just logged in on the page
            window.App.api('/api/auth/me')
              .then((cur) => {
                if (!cur?.authenticated || !roles.includes(cur.user?.role)) {
                  enforceHide();
                } else {
                  obs.disconnect();
                }
              })
              .catch(() => enforceHide());
          });
          obs.observe(el, { attributes: true, attributeFilter: ['class', 'style'] });
        });
      })
      .catch(() => {});
  }
});
