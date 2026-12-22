// ── UnSocial Search Engines Web Application ──────────────────────────────────

(function () {
  'use strict';

  const SELECTED_STORAGE_KEY = 'unsocial_se_selected_ids';
  const EXPANDED_STORAGE_KEY = 'unsocial_se_expanded_groups';

  // Consistent Minimal Monochrome Outline SVG Icons
  const ICONS = {
    eye: `<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7Z"></path><circle cx="12" cy="12" r="3"></circle></svg>`,
    eyeOff: `<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9.88 9.88a3 3 0 1 0 4.24 4.24"></path><path d="M10.73 5.08A10.43 10.43 0 0 1 12 5c6.5 0 10 7 10 7a13.16 13.16 0 0 1-1.67 2.68"></path><path d="M6.61 6.61A13.52 13.52 0 0 0 2 12s3.5 7 10 7a9.74 9.74 0 0 0 5.39-1.61"></path><line x1="2" y1="2" x2="22" y2="22"></line></svg>`,
    chevronRight: `<svg class="se-chevron" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="9 18 15 12 9 6"></polyline></svg>`,
    chevronDown: `<svg class="se-chevron-down" viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="6 9 12 15 18 9"></polyline></svg>`,
    edit: `<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z"></path></svg>`,
    removeFromGroup: `<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"></circle><line x1="8" y1="12" x2="16" y2="12"></line></svg>`,
    trash: `<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="3 6 5 6 21 6"></polyline><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path></svg>`,
    externalLink: `<svg class="se-direct-icon" viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"></path><polyline points="15 3 21 3 21 9"></polyline><line x1="10" y1="14" x2="21" y2="3"></line></svg>`,
    globe: `<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"></circle><line x1="3" y1="12" x2="21" y2="12"></line><path d="M12 3a14 14 0 0 1 0 18 14 14 0 0 1 0-18Z"></path></svg>`,
  };

  // State (selections & expanded groups are session-only — never persisted across tab opens)
  let authToken = localStorage.getItem('unsocial_remote_token') || sessionStorage.getItem('unsocial_remote_token') || '';
  let engines = [];
  let groups = [];
  let selectedEngineIds = new Set();
  let expandedGroupIds = new Set();

  const mobileLayoutQuery = window.matchMedia('(max-width: 640px)');

  // DOM Elements
  const viewLogin = document.getElementById('view-login');
  const viewMain = document.getElementById('view-main');
  const formLogin = document.getElementById('form-login');
  const loginUser = document.getElementById('login-username');
  const loginPass = document.getElementById('login-password');
  const loginRemember = document.getElementById('login-remember');
  const loginError = document.getElementById('login-error');
  const btnTogglePass = document.getElementById('btn-toggle-password');
  const btnLogout = document.getElementById('btn-logout');

  const formSearch = document.getElementById('form-search');
  const searchQueryInput = document.getElementById('search-query-input');
  const btnClearQuery = document.getElementById('btn-clear-query');
  const searchCountPill = document.getElementById('search-count-pill');
  const selectionBar = document.getElementById('selection-bar');
  const selectionSummary = document.getElementById('selection-summary');
  const btnClearSelection = document.getElementById('btn-clear-selection');

  const popupBlockedBanner = document.getElementById('popup-blocked-banner');
  const popupBlockedTitle = document.getElementById('popup-blocked-title');
  const popupBlockedLinks = document.getElementById('popup-blocked-links');
  const btnDismissPopupBanner = document.getElementById('btn-dismiss-popup-banner');

  const groupsList = document.getElementById('groups-list');
  const groupsCountBadge = document.getElementById('groups-count-badge');
  const btnAddGroup = document.getElementById('btn-add-group');

  const ungroupedList = document.getElementById('ungrouped-list');
  const ungroupedCountBadge = document.getElementById('ungrouped-count-badge');
  const btnAddEngine = document.getElementById('btn-add-engine');

  // Engine modal
  const modalEngine = document.getElementById('modal-engine');
  const modalEngineTitle = document.getElementById('modal-engine-title');
  const formEngine = document.getElementById('form-engine');
  const engineEditId = document.getElementById('engine-edit-id');
  const engineNameInput = document.getElementById('engine-name-input');
  const engineUrlInput = document.getElementById('engine-url-input');
  const engineUrlPreviewWrap = document.getElementById('engine-url-preview-wrap');
  const engineUrlPreviewLabel = document.getElementById('engine-url-preview-label');
  const engineUrlPreviewText = document.getElementById('engine-url-preview-text');
  const engineGroupsPickerWrap = document.getElementById('engine-groups-picker-wrap');
  const engineGroupsPicker = document.getElementById('engine-groups-picker');
  const btnEnginePickAll = document.getElementById('btn-engine-pick-all');
  const btnEnginePickNone = document.getElementById('btn-engine-pick-none');
  const engineFormError = document.getElementById('engine-form-error');
  const btnSaveEngine = document.getElementById('btn-save-engine');

  // Group modal
  const modalGroup = document.getElementById('modal-group');
  const modalGroupTitle = document.getElementById('modal-group-title');
  const formGroup = document.getElementById('form-group');
  const groupEditId = document.getElementById('group-edit-id');
  const groupNameInput = document.getElementById('group-name-input');
  const groupEnginesPicker = document.getElementById('group-engines-picker');
  const btnGroupPickAll = document.getElementById('btn-group-pick-all');
  const btnGroupPickNone = document.getElementById('btn-group-pick-none');
  const groupFormError = document.getElementById('group-form-error');
  const btnSaveGroup = document.getElementById('btn-save-group');

  const toastEl = document.getElementById('toast');

  // Initialize remember-me checkbox preference
  if (loginRemember) {
    const savedPref = localStorage.getItem('unsocial_remember_pref');
    loginRemember.checked = savedPref === null ? true : savedPref === 'true';
    loginRemember.addEventListener('change', () => {
      localStorage.setItem('unsocial_remember_pref', String(loginRemember.checked));
    });
  }

  // ── Session State Helpers ─────────────────────────────────────────────────
  function clearLegacyStorage() {
    try {
      localStorage.removeItem(SELECTED_STORAGE_KEY);
      localStorage.removeItem(EXPANDED_STORAGE_KEY);
    } catch (_) {}
  }

  // Purge any previously persisted selections/expanded state from earlier versions
  clearLegacyStorage();

  function resetSessionState() {
    selectedEngineIds.clear();
    expandedGroupIds.clear();
    clearLegacyStorage();
    groupsList.querySelectorAll('.se-group-card.is-expanded').forEach((card) => {
      card.classList.remove('is-expanded');
      card.querySelectorAll('.js-toggle-group, .js-expand-group').forEach((btn) => {
        btn.setAttribute('aria-expanded', 'false');
      });
    });
    syncSelectionUI();
  }

  function pruneState() {
    const validEngineIds = new Set(engines.map((e) => e.id));
    for (const id of [...selectedEngineIds]) {
      if (!validEngineIds.has(id)) {
        selectedEngineIds.delete(id);
      }
    }

    const validGroupIds = new Set(groups.map((g) => g.id));
    for (const id of [...expandedGroupIds]) {
      if (!validGroupIds.has(id)) {
        expandedGroupIds.delete(id);
      }
    }
  }

  // Ensure browser back-forward cache restoration never shows stale selections
  window.addEventListener('pageshow', (event) => {
    if (event.persisted) {
      resetSessionState();
    }
  });

  // ── Helper: API Request ───────────────────────────────────────────────────
  function resolveEndpoint(endpoint) {
    if (endpoint.startsWith('http')) return endpoint;
    const clean = endpoint.startsWith('/') ? endpoint : `/${endpoint}`;
    if (window.location.pathname.startsWith('/search_engines')) {
      return `/search_engines${clean}`;
    }
    if (window.location.pathname.startsWith('/engines')) {
      return `/engines${clean}`;
    }
    return clean;
  }

  async function parseJsonSafe(res) {
    const text = await res.text();
    if (!text) return {};
    try {
      return JSON.parse(text);
    } catch {
      return { error: res.ok ? 'Invalid server response' : `HTTP error ${res.status}` };
    }
  }

  async function api(endpoint, options = {}) {
    const headers = {
      'Content-Type': 'application/json',
      ...(options.headers || {}),
    };
    if (authToken) {
      headers['Authorization'] = `Bearer ${authToken}`;
    }

    const res = await fetch(resolveEndpoint(endpoint), {
      credentials: 'same-origin',
      ...options,
      headers,
    });

    if (res.status === 401) {
      showLogin(true);
      const err = new Error('Unauthorized');
      err.status = 401;
      throw err;
    }

    const data = await parseJsonSafe(res);
    if (!res.ok) {
      throw new Error(data.error || `HTTP error ${res.status}`);
    }
    return data;
  }

  // ── Toast Notifications ───────────────────────────────────────────────────
  let toastTimer = null;
  function showToast(msg, duration = 2600) {
    if (toastTimer) clearTimeout(toastTimer);
    toastEl.textContent = msg;
    toastEl.style.display = 'block';
    toastTimer = setTimeout(() => {
      toastEl.style.display = 'none';
      toastTimer = null;
    }, duration);
  }

  // ── View Transitions ──────────────────────────────────────────────────────
  function clearStoredTokens() {
    authToken = '';
    localStorage.removeItem('unsocial_remote_token');
    sessionStorage.removeItem('unsocial_remote_token');
  }

  function showLogin(clearTokens = false) {
    if (clearTokens) {
      clearStoredTokens();
    }
    viewLogin.style.display = 'flex';
    viewMain.style.display = 'none';
  }

  function showMain() {
    viewLogin.style.display = 'none';
    viewMain.style.display = 'flex';
    loadSearchEngines();

    // Support optional ?q=... URL prefill
    const params = new URLSearchParams(window.location.search);
    const initialQ = params.get('q');
    if (initialQ && !searchQueryInput.value) {
      searchQueryInput.value = initialQ;
      btnClearQuery.style.display = 'flex';
    }
    // Only auto-focus on wider viewports so mobile doesn't pop up keyboard immediately
    if (window.innerWidth > 640) {
      setTimeout(() => {
        try { searchQueryInput.focus(); } catch (_) {}
      }, 30);
    }
  }

  // ── Password Visibility Toggle ────────────────────────────────────────────
  btnTogglePass.addEventListener('click', () => {
    const isPass = loginPass.type === 'password';
    loginPass.type = isPass ? 'text' : 'password';
    btnTogglePass.innerHTML = isPass ? ICONS.eyeOff : ICONS.eye;
  });

  // ── Auth Handling ─────────────────────────────────────────────────────────
  formLogin.addEventListener('submit', async (e) => {
    e.preventDefault();
    loginError.style.display = 'none';

    const username = loginUser.value.trim();
    const password = loginPass.value;
    const rememberMe = loginRemember ? Boolean(loginRemember.checked) : true;

    const btnSubmit = document.getElementById('btn-login-submit');
    const btnText = btnSubmit.querySelector('.btn-text');
    const spinner = btnSubmit.querySelector('.spinner');

    btnSubmit.disabled = true;
    btnText.style.display = 'none';
    spinner.style.display = 'inline-block';

    try {
      const res = await fetch(resolveEndpoint('/api/login'), {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password, rememberMe }),
      });

      const data = await parseJsonSafe(res);
      if (!res.ok || !data.success) {
        throw new Error(data.error || 'Login failed');
      }

      authToken = data.token;
      localStorage.setItem('unsocial_remember_pref', String(rememberMe));
      if (rememberMe) {
        localStorage.setItem('unsocial_remote_token', authToken);
        sessionStorage.removeItem('unsocial_remote_token');
      } else {
        sessionStorage.setItem('unsocial_remote_token', authToken);
        localStorage.removeItem('unsocial_remote_token');
      }
      showMain();
      showToast('Signed in');
    } catch (err) {
      loginError.textContent = err.message;
      loginError.style.display = 'block';
    } finally {
      btnSubmit.disabled = false;
      btnText.style.display = 'inline';
      spinner.style.display = 'none';
    }
  });

  btnLogout.addEventListener('click', async () => {
    try {
      await api('/api/logout', { method: 'POST' });
    } catch (_) {}
    showLogin(true);
    showToast('Signed out');
  });

  async function checkSession() {
    try {
      const data = await api('/api/session');
      if (data && data.authenticated) {
        if (data.token && data.rememberMe) {
          authToken = data.token;
          localStorage.setItem('unsocial_remote_token', authToken);
        }
        showMain();
      } else {
        showLogin(true);
      }
    } catch (err) {
      if (err && err.status === 401) {
        showLogin(true);
      } else {
        showLogin(false);
        loginError.textContent = 'Could not reach UnSocial server. Refresh to retry.';
        loginError.style.display = 'block';
      }
    }
  }

  // ── Data Loading & Rendering ──────────────────────────────────────────────
  async function loadSearchEngines() {
    try {
      const data = await api('/api/search-engines');
      engines = Array.isArray(data.engines) ? data.engines : [];
      groups = Array.isArray(data.groups) ? data.groups : [];
      pruneState();
      renderAll();
    } catch (err) {
      if (err.status !== 401) {
        showToast(`Failed to load search engines: ${err.message}`);
      }
    }
  }

  function renderAll() {
    renderSelectionSummary();
    renderGroups();
    renderUngrouped();
  }

  function syncSelectionUI() {
    renderSelectionSummary();

    const groupMap = new Map(groups.map((g) => [g.id, g]));
    groupsList.querySelectorAll('.se-group-card[data-group-id]').forEach((card) => {
      const group = groupMap.get(card.dataset.groupId);
      if (!group) return;
      const state = getGroupCheckState(group);
      card.classList.toggle('is-checked', state === 'all');
      card.classList.toggle('is-partial', state === 'partial');
      const cb = card.querySelector('.js-group-checkbox');
      if (cb) {
        cb.checked = state === 'all';
        cb.indeterminate = state === 'partial';
      }
      const countEl = card.querySelector('.se-group-count');
      if (countEl) {
        countEl.textContent = getGroupCountLabel(group);
      }
    });

    // Sync every engine row across all expanded groups & Not Grouped
    document.querySelectorAll('.se-engine-row[data-engine-id], .se-engine-card[data-engine-id]').forEach((row) => {
      const isChecked = selectedEngineIds.has(row.dataset.engineId);
      row.classList.toggle('is-checked', isChecked);
      const cb = row.querySelector('.js-engine-checkbox');
      if (cb) {
        cb.checked = isChecked;
      }
    });
  }

  function renderSelectionSummary() {
    const count = selectedEngineIds.size;
    if (count > 0) {
      searchCountPill.textContent = String(count);
      searchCountPill.style.display = 'inline-flex';
      selectionSummary.textContent = `${count} selected`;
      selectionBar.style.display = 'flex';
      viewMain.classList.add('has-selection-bar');
    } else {
      searchCountPill.style.display = 'none';
      selectionBar.style.display = 'none';
      viewMain.classList.remove('has-selection-bar');
    }
  }

  function getGroupCheckState(group) {
    const ids = Array.isArray(group.engineIds) ? group.engineIds : [];
    if (ids.length === 0) return 'none';
    let checkedCount = 0;
    for (const id of ids) {
      if (selectedEngineIds.has(id)) checkedCount++;
    }
    if (checkedCount === 0) return 'none';
    if (checkedCount === ids.length) return 'all';
    return 'partial';
  }

  function getGroupCountLabel(group) {
    const ids = Array.isArray(group.engineIds) ? group.engineIds : [];
    if (ids.length === 0) return '0';
    let checkedCount = 0;
    for (const id of ids) {
      if (selectedEngineIds.has(id)) checkedCount++;
    }
    if (checkedCount > 0 && checkedCount < ids.length) {
      return `${checkedCount}/${ids.length}`;
    }
    return String(ids.length);
  }

  function formatEngineUrlHtml(urlTemplate) {
    return escapeHtml(urlTemplate).replace(
      /%s/g,
      '<span class="se-token-highlight">%s</span>'
    );
  }

  function getEngineFaviconUrls(urlTemplate) {
    try {
      const parsed = new URL(String(urlTemplate || '').replace(/%s/g, 'query'));
      const hostname = parsed.hostname;
      const origin = parsed.origin;
      if (!hostname) return [];
      const isPrivate =
        hostname === 'localhost' ||
        hostname.endsWith('.local') ||
        /^(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[0-1])\.)/.test(hostname);
      if (isPrivate) {
        return [`${origin}/favicon.ico`];
      }
      return [
        `https://www.google.com/s2/favicons?domain=${encodeURIComponent(hostname)}&sz=64`,
        `https://icons.duckduckgo.com/ip3/${encodeURIComponent(hostname)}.ico`,
        `${origin}/favicon.ico`,
      ];
    } catch {
      return [];
    }
  }

  function renderFaviconHtml(urlTemplate, small = false) {
    const urls = getEngineFaviconUrls(urlTemplate);
    const wrapClass = `se-favicon-wrap${small ? ' se-favicon-wrap-sm' : ''}${urls.length === 0 ? ' is-fallback' : ''}`;
    if (urls.length === 0) {
      return `<span class="${wrapClass}" aria-hidden="true"><span class="se-favicon-fallback">${ICONS.globe}</span></span>`;
    }
    const [primary, ...rest] = urls;
    const fallbacksAttr = rest.length > 0 ? ` data-fallbacks="${escapeHtml(rest.join('|'))}"` : '';
    return `
      <span class="${wrapClass}" aria-hidden="true">
        <img class="se-favicon-img" src="${escapeHtml(primary)}"${fallbacksAttr} alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer" />
        <span class="se-favicon-fallback">${ICONS.globe}</span>
      </span>
    `;
  }

  function bindFaviconFallbacks(container) {
    container.querySelectorAll('img.se-favicon-img').forEach((img) => {
      img.addEventListener('error', () => {
        const raw = img.dataset.fallbacks || '';
        const nextList = raw ? raw.split('|').filter(Boolean) : [];
        if (nextList.length > 0) {
          const nextUrl = nextList.shift();
          img.dataset.fallbacks = nextList.join('|');
          img.src = nextUrl;
        } else {
          const wrap = img.closest('.se-favicon-wrap');
          if (wrap) wrap.classList.add('is-fallback');
        }
      });
    });
  }

  function renderEngineRowInsideGroup(engine, groupId) {
    const isChecked = selectedEngineIds.has(engine.id);
    const isDirect = !engine.urlTemplate.includes('%s');
    const directIconHtml = isDirect
      ? `<span title="Direct URL (opens without query)">${ICONS.externalLink}</span>`
      : '';

    return `
      <div class="se-engine-row${isChecked ? ' is-checked' : ''}" data-engine-id="${escapeHtml(engine.id)}">
        <label class="se-check-area">
          <input type="checkbox" class="se-native-checkbox js-engine-checkbox" data-engine-id="${escapeHtml(engine.id)}" autocomplete="off" ${isChecked ? 'checked' : ''} />
          <span class="se-checkmark se-checkmark-sm" aria-hidden="true"></span>
          ${renderFaviconHtml(engine.urlTemplate, true)}
          <div class="se-item-body">
            <div class="se-item-title-row">
              <span class="se-item-name">${escapeHtml(engine.name)}</span>
              ${directIconHtml}
            </div>
            <div class="se-item-sub" title="${escapeHtml(engine.urlTemplate)}">${formatEngineUrlHtml(engine.urlTemplate)}</div>
          </div>
        </label>
        <div class="se-item-actions">
          <button type="button" class="se-icon-btn js-edit-engine" data-engine-id="${escapeHtml(engine.id)}" title="Edit engine" aria-label="Edit engine">${ICONS.edit}</button>
          <button type="button" class="se-icon-btn js-remove-from-group" data-group-id="${escapeHtml(groupId)}" data-engine-id="${escapeHtml(engine.id)}" title="Remove from group" aria-label="Remove from group">${ICONS.removeFromGroup}</button>
          <button type="button" class="se-icon-btn js-delete-engine" data-engine-id="${escapeHtml(engine.id)}" title="Delete engine" aria-label="Delete engine">${ICONS.trash}</button>
        </div>
      </div>
    `;
  }

  function renderGroups() {
    groupsCountBadge.textContent = String(groups.length);

    if (groups.length === 0) {
      groupsList.innerHTML = `<div class="se-empty-line">No groups yet.</div>`;
      return;
    }

    const engineMap = new Map(engines.map((e) => [e.id, e]));
    const groupMap = new Map(groups.map((g) => [g.id, g]));

    groupsList.innerHTML = groups.map((group) => {
      const state = getGroupCheckState(group);
      const isExpanded = expandedGroupIds.has(group.id);
      const memberEngines = (group.engineIds || []).map((id) => engineMap.get(id)).filter(Boolean);
      const cardClasses = [
        'se-group-card',
        state === 'all' ? 'is-checked' : '',
        state === 'partial' ? 'is-partial' : '',
        isExpanded ? 'is-expanded' : '',
      ].filter(Boolean).join(' ');

      const bodyHtml = memberEngines.length > 0
        ? memberEngines.map((eng) => renderEngineRowInsideGroup(eng, group.id)).join('')
        : `
          <div class="se-group-empty-row">
            <span>No engines in this group</span>
            <button type="button" class="se-link-btn js-edit-group" data-group-id="${escapeHtml(group.id)}">Add engines</button>
          </div>
        `;

      return `
        <div class="${cardClasses}" data-group-id="${escapeHtml(group.id)}">
          <div class="se-group-header">
            <label class="se-checkbox-hit" title="Select group">
              <input type="checkbox" class="se-native-checkbox js-group-checkbox" data-group-id="${escapeHtml(group.id)}" autocomplete="off" ${state === 'all' ? 'checked' : ''} />
              <span class="se-checkmark" aria-hidden="true"></span>
            </label>
            <button type="button" class="se-group-toggle js-toggle-group" data-group-id="${escapeHtml(group.id)}" aria-expanded="${isExpanded ? 'true' : 'false'}">
              ${ICONS.chevronRight}
              <span class="se-item-name">${escapeHtml(group.name)}</span>
              <span class="se-group-count">${escapeHtml(getGroupCountLabel(group))}</span>
            </button>
            <button type="button" class="se-group-chip-expand js-expand-group" data-group-id="${escapeHtml(group.id)}" aria-expanded="${isExpanded ? 'true' : 'false'}" title="Expand group" aria-label="Expand ${escapeHtml(group.name)}">
              ${ICONS.chevronDown}
            </button>
            <div class="se-item-actions">
              <button type="button" class="se-icon-btn js-edit-group" data-group-id="${escapeHtml(group.id)}" title="Edit group" aria-label="Edit group">${ICONS.edit}</button>
              <button type="button" class="se-icon-btn js-delete-group" data-group-id="${escapeHtml(group.id)}" title="Delete group" aria-label="Delete group">${ICONS.trash}</button>
            </div>
          </div>
          <div class="se-group-body">
            ${bodyHtml}
          </div>
        </div>
      `;
    }).join('');

    function toggleGroupSelection(group) {
      const ids = Array.isArray(group.engineIds) ? group.engineIds : [];
      if (ids.length === 0) {
        showToast(`Group "${group.name}" has no engines yet`);
        syncSelectionUI();
        return;
      }
      const currentState = getGroupCheckState(group);
      if (currentState === 'all') {
        for (const id of ids) selectedEngineIds.delete(id);
      } else {
        for (const id of ids) selectedEngineIds.add(id);
      }
      syncSelectionUI();
    }

    function toggleGroupExpanded(group, card, { autoSelect = false } = {}) {
      const gid = group.id;
      const willExpand = !expandedGroupIds.has(gid);
      if (willExpand) {
        expandedGroupIds.add(gid);
        if (autoSelect) {
          const ids = Array.isArray(group.engineIds) ? group.engineIds : [];
          if (ids.length > 0 && getGroupCheckState(group) === 'none') {
            for (const id of ids) selectedEngineIds.add(id);
            syncSelectionUI();
          }
        }
      } else {
        expandedGroupIds.delete(gid);
      }
      card.classList.toggle('is-expanded', willExpand);
      card.querySelectorAll('.js-toggle-group, .js-expand-group').forEach((b) => {
        b.setAttribute('aria-expanded', willExpand ? 'true' : 'false');
      });
    }

    // Group checkboxes (apply indeterminate state & listeners)
    groupsList.querySelectorAll('.js-group-checkbox').forEach((cb) => {
      const group = groupMap.get(cb.dataset.groupId);
      if (!group) return;
      cb.indeterminate = getGroupCheckState(group) === 'partial';

      cb.addEventListener('change', () => {
        toggleGroupSelection(group);
      });
    });

    // Mobile collapsed chips: tapping the group name selects/deselects; expanded/desktop toggles expand
    groupsList.querySelectorAll('.js-toggle-group').forEach((btn) => {
      btn.addEventListener('click', () => {
        const gid = btn.dataset.groupId;
        const card = btn.closest('.se-group-card');
        const group = groupMap.get(gid);
        if (!card || !group) return;
        if (mobileLayoutQuery.matches && !expandedGroupIds.has(gid)) {
          toggleGroupSelection(group);
        } else {
          toggleGroupExpanded(group, card, { autoSelect: true });
        }
      });
    });

    // Dedicated expand button on compact mobile collapsed chips (expands without toggling selection)
    groupsList.querySelectorAll('.js-expand-group').forEach((btn) => {
      btn.addEventListener('click', () => {
        const gid = btn.dataset.groupId;
        const card = btn.closest('.se-group-card');
        const group = groupMap.get(gid);
        if (!card || !group) return;
        toggleGroupExpanded(group, card, { autoSelect: false });
      });
    });

    // Group edit / delete
    groupsList.querySelectorAll('.js-edit-group').forEach((btn) => {
      btn.addEventListener('click', () => {
        const group = groupMap.get(btn.dataset.groupId);
        if (group) openGroupModal(group);
      });
    });

    groupsList.querySelectorAll('.js-delete-group').forEach((btn) => {
      btn.addEventListener('click', () => {
        const group = groupMap.get(btn.dataset.groupId);
        if (group) deleteGroup(group);
      });
    });

    // Nested engine checkboxes, actions & favicon fallbacks inside expanded groups
    bindEngineInteractions(groupsList, engineMap, groupMap);
    bindFaviconFallbacks(groupsList);
  }

  function renderUngrouped() {
    const groupedEngineIds = new Set();
    for (const g of groups) {
      for (const id of (g.engineIds || [])) {
        groupedEngineIds.add(id);
      }
    }

    const ungrouped = engines.filter((e) => !groupedEngineIds.has(e.id));
    ungroupedCountBadge.textContent = String(ungrouped.length);

    if (engines.length === 0) {
      ungroupedList.innerHTML = `
        <div class="se-empty-line">
          <div>No search engines yet. Add a URL (use <strong>%s</strong> for queries, or omit it to open directly):</div>
          <code>https://en.wikipedia.org/w/index.php?search=%s</code>
        </div>
      `;
      return;
    }

    if (ungrouped.length === 0) {
      ungroupedList.innerHTML = `<div class="se-empty-line">All engines are assigned to groups.</div>`;
      return;
    }

    const engineMap = new Map(engines.map((e) => [e.id, e]));
    const groupMap = new Map(groups.map((g) => [g.id, g]));

    ungroupedList.innerHTML = ungrouped.map((engine) => {
      const isChecked = selectedEngineIds.has(engine.id);
      const isDirect = !engine.urlTemplate.includes('%s');
      const directIconHtml = isDirect
        ? `<span title="Direct URL (opens without query)">${ICONS.externalLink}</span>`
        : '';

      return `
        <div class="se-engine-card${isChecked ? ' is-checked' : ''}" data-engine-id="${escapeHtml(engine.id)}">
          <div class="se-engine-card-row">
            <label class="se-check-area">
              <input type="checkbox" class="se-native-checkbox js-engine-checkbox" data-engine-id="${escapeHtml(engine.id)}" autocomplete="off" ${isChecked ? 'checked' : ''} />
              <span class="se-checkmark" aria-hidden="true"></span>
              ${renderFaviconHtml(engine.urlTemplate)}
              <div class="se-item-body">
                <div class="se-item-title-row">
                  <span class="se-item-name">${escapeHtml(engine.name)}</span>
                  ${directIconHtml}
                </div>
                <div class="se-item-sub" title="${escapeHtml(engine.urlTemplate)}">${formatEngineUrlHtml(engine.urlTemplate)}</div>
              </div>
            </label>
            <div class="se-item-actions">
              <button type="button" class="se-icon-btn js-edit-engine" data-engine-id="${escapeHtml(engine.id)}" title="Edit engine" aria-label="Edit engine">${ICONS.edit}</button>
              <button type="button" class="se-icon-btn js-delete-engine" data-engine-id="${escapeHtml(engine.id)}" title="Delete engine" aria-label="Delete engine">${ICONS.trash}</button>
            </div>
          </div>
        </div>
      `;
    }).join('');

    bindEngineInteractions(ungroupedList, engineMap, groupMap);
    bindFaviconFallbacks(ungroupedList);
  }

  function bindEngineInteractions(container, engineMap, groupMap) {
    container.querySelectorAll('.js-engine-checkbox').forEach((cb) => {
      cb.addEventListener('change', () => {
        const id = cb.dataset.engineId;
        if (cb.checked) {
          selectedEngineIds.add(id);
        } else {
          selectedEngineIds.delete(id);
        }
        syncSelectionUI();
      });
    });

    container.querySelectorAll('.js-edit-engine').forEach((btn) => {
      btn.addEventListener('click', () => {
        const engine = engineMap.get(btn.dataset.engineId);
        if (engine) openEngineModal(engine);
      });
    });

    container.querySelectorAll('.js-remove-from-group').forEach((btn) => {
      btn.addEventListener('click', () => {
        const group = groupMap.get(btn.dataset.groupId);
        const engine = engineMap.get(btn.dataset.engineId);
        if (group && engine) removeEngineFromGroup(group, engine);
      });
    });

    container.querySelectorAll('.js-delete-engine').forEach((btn) => {
      btn.addEventListener('click', () => {
        const engine = engineMap.get(btn.dataset.engineId);
        if (engine) deleteEngine(engine);
      });
    });
  }

  async function removeEngineFromGroup(group, engine) {
    try {
      const nextEngineIds = (group.engineIds || []).filter((id) => id !== engine.id);
      const res = await api('/api/search-engines/group/update', {
        method: 'POST',
        body: JSON.stringify({ id: group.id, name: group.name, engineIds: nextEngineIds }),
      });
      engines = res.engines || [];
      groups = res.groups || [];
      pruneState();
      renderAll();
      showToast(`Removed "${engine.name}" from "${group.name}"`);
    } catch (err) {
      showToast(`Failed to update group: ${err.message}`);
    }
  }

  // ── Search Execution (Open Tabs + Close /search_engines Tab) ──────────────
  function buildSearchUrl(template, query) {
    if (!template.includes('%s')) return template;
    const encoded = encodeURIComponent(query);
    return template.replace(/%s/g, encoded);
  }

  searchQueryInput.addEventListener('input', () => {
    btnClearQuery.style.display = searchQueryInput.value ? 'flex' : 'none';
  });

  btnClearQuery.addEventListener('click', () => {
    searchQueryInput.value = '';
    btnClearQuery.style.display = 'none';
    searchQueryInput.focus();
  });

  btnClearSelection.addEventListener('click', () => {
    selectedEngineIds.clear();
    syncSelectionUI();
  });

  btnDismissPopupBanner.addEventListener('click', () => {
    popupBlockedBanner.style.display = 'none';
  });

  formSearch.addEventListener('submit', (e) => {
    e.preventDefault();
    popupBlockedBanner.style.display = 'none';

    const targets = engines.filter((eng) => selectedEngineIds.has(eng.id));
    if (targets.length === 0) {
      showToast('Select at least one engine or group');
      return;
    }

    const query = searchQueryInput.value.trim();
    const needsQuery = targets.some((eng) => eng.urlTemplate.includes('%s'));
    if (!query && needsQuery) {
      showToast('Enter a search query');
      searchQueryInput.focus();
      return;
    }

    const items = targets.map((eng) => ({
      name: eng.name,
      url: buildSearchUrl(eng.urlTemplate, query),
    }));

    // Must open tabs synchronously inside the user gesture to minimize popup blocking.
    const canSelfClose = Boolean(window.opener);
    const tabsToOpen = canSelfClose ? items : items.slice(0, -1);
    const blocked = [];

    for (const item of tabsToOpen) {
      const win = window.open(item.url, '_blank');
      if (win) {
        try { win.opener = null; } catch (_) {}
      } else {
        blocked.push(item);
      }
    }

    if (blocked.length > 0) {
      const remaining = canSelfClose ? blocked : [...blocked, items[items.length - 1]];
      showPopupBlockedFallback(remaining);
      return;
    }

    // Clear all selections & collapse groups before closing/navigating away
    resetSessionState();
    searchQueryInput.value = '';
    btnClearQuery.style.display = 'none';

    if (canSelfClose) {
      try { window.close(); } catch (_) {}
      setTimeout(() => {
        if (!window.closed) {
          showToast(`Opened ${items.length} ${items.length === 1 ? 'tab' : 'tabs'}. You can close this tab now.`);
        }
      }, 300);
    } else {
      const lastItem = items[items.length - 1];
      window.location.replace(lastItem.url);
    }
  });

  function showPopupBlockedFallback(items) {
    popupBlockedTitle.textContent = `Pop-up blocker blocked ${items.length} ${items.length === 1 ? 'tab' : 'tabs'}`;
    popupBlockedLinks.innerHTML = items.map((item) => `
      <a class="se-popup-link-pill" href="${escapeHtml(item.url)}" target="_blank" rel="noopener noreferrer">
        ${ICONS.externalLink}
        <span>${escapeHtml(item.name)}</span>
      </a>
    `).join('');
    popupBlockedBanner.style.display = 'block';
    window.scrollTo({ top: 0, behavior: 'smooth' });
    showToast('Browser blocked pop-up tabs — allow pop-ups for this site');
  }

  // ── Modal Helpers ─────────────────────────────────────────────────────────
  function closeModal(id) {
    const el = document.getElementById(id);
    if (el) el.style.display = 'none';
  }

  document.querySelectorAll('[data-close-modal]').forEach((btn) => {
    btn.addEventListener('click', () => closeModal(btn.dataset.closeModal));
  });

  [modalEngine, modalGroup].forEach((backdrop) => {
    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop) backdrop.style.display = 'none';
    });
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      modalEngine.style.display = 'none';
      modalGroup.style.display = 'none';
    }
  });

  // ── Engine CRUD Modal ─────────────────────────────────────────────────────
  function updateEngineUrlPreview() {
    const raw = engineUrlInput.value.trim();
    if (!raw || !/^https?:\/\//i.test(raw)) {
      engineUrlPreviewWrap.style.display = 'none';
      return;
    }
    if (raw.includes('%s')) {
      const sample = searchQueryInput.value.trim() || 'example query';
      engineUrlPreviewLabel.textContent = 'Search URL Preview';
      engineUrlPreviewText.textContent = buildSearchUrl(raw, sample);
    } else {
      engineUrlPreviewLabel.textContent = 'Direct URL (no query needed)';
      engineUrlPreviewText.textContent = raw;
    }
    engineUrlPreviewWrap.style.display = 'flex';
  }

  engineUrlInput.addEventListener('input', updateEngineUrlPreview);

  function openEngineModal(engine = null) {
    engineFormError.style.display = 'none';
    if (engine) {
      modalEngineTitle.textContent = 'Edit Engine';
      engineEditId.value = engine.id;
      engineNameInput.value = engine.name;
      engineUrlInput.value = engine.urlTemplate;
    } else {
      modalEngineTitle.textContent = 'Add Engine';
      engineEditId.value = '';
      engineNameInput.value = '';
      engineUrlInput.value = '';
    }
    updateEngineUrlPreview();

    if (groups.length > 0) {
      engineGroupsPickerWrap.style.display = 'flex';
      engineGroupsPicker.innerHTML = groups.map((g) => {
        const checked = engine ? (g.engineIds || []).includes(engine.id) : false;
        return `
          <label class="se-checklist-option">
            <input type="checkbox" class="se-native-checkbox js-engine-group-pick" value="${escapeHtml(g.id)}" ${checked ? 'checked' : ''} />
            <span class="se-checkmark se-checkmark-sm" aria-hidden="true"></span>
            <span class="se-checklist-option-main">${escapeHtml(g.name)}</span>
          </label>
        `;
      }).join('');
    } else {
      engineGroupsPickerWrap.style.display = 'none';
      engineGroupsPicker.innerHTML = '';
    }

    modalEngine.style.display = 'flex';
    setTimeout(() => engineNameInput.focus(), 30);
  }

  btnAddEngine.addEventListener('click', () => openEngineModal(null));

  btnEnginePickAll.addEventListener('click', () => {
    engineGroupsPicker.querySelectorAll('.js-engine-group-pick').forEach((cb) => { cb.checked = true; });
  });

  btnEnginePickNone.addEventListener('click', () => {
    engineGroupsPicker.querySelectorAll('.js-engine-group-pick').forEach((cb) => { cb.checked = false; });
  });

  formEngine.addEventListener('submit', async (e) => {
    e.preventDefault();
    engineFormError.style.display = 'none';

    const id = engineEditId.value.trim();
    const name = engineNameInput.value.trim();
    const urlTemplate = engineUrlInput.value.trim();
    const groupIds = Array.from(engineGroupsPicker.querySelectorAll('.js-engine-group-pick:checked'))
      .map((cb) => cb.value);

    const btnText = btnSaveEngine.querySelector('.btn-text');
    const spinner = btnSaveEngine.querySelector('.spinner');
    btnSaveEngine.disabled = true;
    btnText.style.display = 'none';
    spinner.style.display = 'inline-block';

    try {
      const endpoint = id ? '/api/search-engines/engine/update' : '/api/search-engines/engine';
      const payload = id
        ? { id, name, urlTemplate, groupIds }
        : { name, urlTemplate, groupIds };

      const res = await api(endpoint, {
        method: 'POST',
        body: JSON.stringify(payload),
      });

      engines = res.engines || [];
      groups = res.groups || [];
      pruneState();
      renderAll();
      closeModal('modal-engine');
      showToast(id ? 'Engine updated' : 'Engine added');
    } catch (err) {
      engineFormError.textContent = err.message;
      engineFormError.style.display = 'block';
    } finally {
      btnSaveEngine.disabled = false;
      btnText.style.display = 'inline';
      spinner.style.display = 'none';
    }
  });

  async function deleteEngine(engine) {
    if (!confirm(`Delete "${engine.name}"?`)) return;
    try {
      const res = await api('/api/search-engines/engine/delete', {
        method: 'POST',
        body: JSON.stringify({ id: engine.id }),
      });
      engines = res.engines || [];
      groups = res.groups || [];
      selectedEngineIds.delete(engine.id);
      pruneState();
      renderAll();
      showToast(`Deleted "${engine.name}"`);
    } catch (err) {
      showToast(`Delete failed: ${err.message}`);
    }
  }

  // ── Group CRUD Modal ──────────────────────────────────────────────────────
  function openGroupModal(group = null) {
    groupFormError.style.display = 'none';
    if (group) {
      modalGroupTitle.textContent = 'Edit Group';
      groupEditId.value = group.id;
      groupNameInput.value = group.name;
    } else {
      modalGroupTitle.textContent = 'Create Group';
      groupEditId.value = '';
      groupNameInput.value = '';
    }

    if (engines.length === 0) {
      groupEnginesPicker.innerHTML = `<div class="se-checklist-empty">No engines yet. Add engines first or assign them later.</div>`;
    } else {
      const memberSet = new Set(group ? (group.engineIds || []) : []);
      const otherGroupCounts = new Map();
      for (const g of groups) {
        if (group && g.id === group.id) continue;
        for (const eid of (g.engineIds || [])) {
          otherGroupCounts.set(eid, (otherGroupCounts.get(eid) || 0) + 1);
        }
      }

      groupEnginesPicker.innerHTML = engines.map((eng) => {
        const others = otherGroupCounts.get(eng.id) || 0;
        const metaHtml = others > 0
          ? `<span class="se-checklist-option-meta">+${others} ${others === 1 ? 'group' : 'groups'}</span>`
          : '';
        return `
          <label class="se-checklist-option">
            <input type="checkbox" class="se-native-checkbox js-group-engine-pick" value="${escapeHtml(eng.id)}" ${memberSet.has(eng.id) ? 'checked' : ''} />
            <span class="se-checkmark se-checkmark-sm" aria-hidden="true"></span>
            ${renderFaviconHtml(eng.urlTemplate, true)}
            <span class="se-checklist-option-main">${escapeHtml(eng.name)}</span>
            ${metaHtml}
          </label>
        `;
      }).join('');
      bindFaviconFallbacks(groupEnginesPicker);
    }

    modalGroup.style.display = 'flex';
    setTimeout(() => groupNameInput.focus(), 30);
  }

  btnAddGroup.addEventListener('click', () => openGroupModal(null));

  btnGroupPickAll.addEventListener('click', () => {
    groupEnginesPicker.querySelectorAll('.js-group-engine-pick').forEach((cb) => { cb.checked = true; });
  });

  btnGroupPickNone.addEventListener('click', () => {
    groupEnginesPicker.querySelectorAll('.js-group-engine-pick').forEach((cb) => { cb.checked = false; });
  });

  formGroup.addEventListener('submit', async (e) => {
    e.preventDefault();
    groupFormError.style.display = 'none';

    const id = groupEditId.value.trim();
    const name = groupNameInput.value.trim();
    const engineIds = Array.from(groupEnginesPicker.querySelectorAll('.js-group-engine-pick:checked'))
      .map((cb) => cb.value);

    const btnText = btnSaveGroup.querySelector('.btn-text');
    const spinner = btnSaveGroup.querySelector('.spinner');
    btnSaveGroup.disabled = true;
    btnText.style.display = 'none';
    spinner.style.display = 'inline-block';

    try {
      const endpoint = id ? '/api/search-engines/group/update' : '/api/search-engines/group';
      const payload = id ? { id, name, engineIds } : { name, engineIds };

      const res = await api(endpoint, {
        method: 'POST',
        body: JSON.stringify(payload),
      });

      engines = res.engines || [];
      groups = res.groups || [];
      pruneState();
      renderAll();
      closeModal('modal-group');
      showToast(id ? 'Group updated' : 'Group created');
    } catch (err) {
      groupFormError.textContent = err.message;
      groupFormError.style.display = 'block';
    } finally {
      btnSaveGroup.disabled = false;
      btnText.style.display = 'inline';
      spinner.style.display = 'none';
    }
  });

  async function deleteGroup(group) {
    if (!confirm(`Delete group "${group.name}"? (Engines inside will move to Not Grouped if not in another group.)`)) return;
    try {
      const res = await api('/api/search-engines/group/delete', {
        method: 'POST',
        body: JSON.stringify({ id: group.id }),
      });
      engines = res.engines || [];
      groups = res.groups || [];
      expandedGroupIds.delete(group.id);
      pruneState();
      renderAll();
      showToast(`Deleted group "${group.name}"`);
    } catch (err) {
      showToast(`Delete failed: ${err.message}`);
    }
  }

  function escapeHtml(str) {
    if (!str) return '';
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  // ── Init ──────────────────────────────────────────────────────────────────
  checkSession();

})();
