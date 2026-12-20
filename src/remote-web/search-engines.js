// ── UnSocial Search Engines Web Application ──────────────────────────────────

(function () {
  'use strict';

  const SELECTED_STORAGE_KEY = 'unsocial_se_selected_ids';

  // State
  let authToken = localStorage.getItem('unsocial_remote_token') || sessionStorage.getItem('unsocial_remote_token') || '';
  let engines = [];
  let groups = [];
  let selectedEngineIds = loadSavedSelection();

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
  const selectionSummary = document.getElementById('selection-summary');
  const btnSelectAll = document.getElementById('btn-select-all');
  const btnClearSelection = document.getElementById('btn-clear-selection');

  const popupBlockedBanner = document.getElementById('popup-blocked-banner');
  const popupBlockedTitle = document.getElementById('popup-blocked-title');
  const popupBlockedLinks = document.getElementById('popup-blocked-links');
  const btnDismissPopupBanner = document.getElementById('btn-dismiss-popup-banner');

  const groupsList = document.getElementById('groups-list');
  const groupsCountBadge = document.getElementById('groups-count-badge');
  const btnAddGroup = document.getElementById('btn-add-group');

  const enginesList = document.getElementById('engines-list');
  const enginesCountBadge = document.getElementById('engines-count-badge');
  const btnAddEngine = document.getElementById('btn-add-engine');

  // Engine modal
  const modalEngine = document.getElementById('modal-engine');
  const modalEngineTitle = document.getElementById('modal-engine-title');
  const formEngine = document.getElementById('form-engine');
  const engineEditId = document.getElementById('engine-edit-id');
  const engineNameInput = document.getElementById('engine-name-input');
  const engineUrlInput = document.getElementById('engine-url-input');
  const engineUrlPreviewWrap = document.getElementById('engine-url-preview-wrap');
  const engineUrlPreviewText = document.getElementById('engine-url-preview-text');
  const engineGroupsPickerWrap = document.getElementById('engine-groups-picker-wrap');
  const engineGroupsPicker = document.getElementById('engine-groups-picker');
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

  // ── Persistence Helpers ───────────────────────────────────────────────────
  function loadSavedSelection() {
    try {
      const raw = localStorage.getItem(SELECTED_STORAGE_KEY);
      if (!raw) return new Set();
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? new Set(parsed) : new Set();
    } catch {
      return new Set();
    }
  }

  function persistSelection() {
    try {
      localStorage.setItem(SELECTED_STORAGE_KEY, JSON.stringify([...selectedEngineIds]));
    } catch (_) {}
  }

  function pruneSelection() {
    const validIds = new Set(engines.map((e) => e.id));
    let changed = false;
    for (const id of [...selectedEngineIds]) {
      if (!validIds.has(id)) {
        selectedEngineIds.delete(id);
        changed = true;
      }
    }
    if (changed) persistSelection();
  }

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
  function showToast(msg, duration = 3000) {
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
    setTimeout(() => {
      try { searchQueryInput.focus(); } catch (_) {}
    }, 30);
  }

  // ── Password Visibility Toggle ────────────────────────────────────────────
  btnTogglePass.addEventListener('click', () => {
    const isPass = loginPass.type === 'password';
    loginPass.type = isPass ? 'text' : 'password';
    btnTogglePass.textContent = isPass ? '🙈' : '👁️';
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
      showToast('Signed in successfully');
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
      pruneSelection();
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
    renderEngines();
  }

  function syncSelectionUI() {
    renderSelectionSummary();

    const groupMap = new Map(groups.map((g) => [g.id, g]));
    groupsList.querySelectorAll('.se-item-card[data-group-id]').forEach((card) => {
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
      card.querySelectorAll('.se-tag[data-engine-id]').forEach((tag) => {
        tag.classList.toggle('is-active', selectedEngineIds.has(tag.dataset.engineId));
      });
    });

    enginesList.querySelectorAll('.se-item-card[data-engine-id]').forEach((card) => {
      const isChecked = selectedEngineIds.has(card.dataset.engineId);
      card.classList.toggle('is-checked', isChecked);
      const cb = card.querySelector('.js-engine-checkbox');
      if (cb) {
        cb.checked = isChecked;
      }
    });
  }

  function renderSelectionSummary() {
    const count = selectedEngineIds.size;
    if (count > 0) {
      searchCountPill.textContent = String(count);
      searchCountPill.style.display = 'inline-block';
      selectionSummary.textContent = `${count} search ${count === 1 ? 'engine' : 'engines'} selected`;
      selectionSummary.classList.add('has-selection');
    } else {
      searchCountPill.style.display = 'none';
      selectionSummary.textContent = engines.length > 0
        ? 'Tick groups or individual engines below'
        : 'Add a search engine below to get started';
      selectionSummary.classList.remove('has-selection');
    }

    btnSelectAll.style.display = engines.length > 0 && count < engines.length ? 'inline-block' : 'none';
    btnClearSelection.style.display = count > 0 ? 'inline-block' : 'none';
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

  function renderGroups() {
    groupsCountBadge.textContent = String(groups.length);

    if (groups.length === 0) {
      groupsList.innerHTML = `
        <div class="se-empty-card">
          No groups yet. Create a group to select multiple search engines with one checkmark.
        </div>
      `;
      return;
    }

    const engineMap = new Map(engines.map((e) => [e.id, e]));
    const groupMap = new Map(groups.map((g) => [g.id, g]));
    groupsList.innerHTML = groups.map((group) => {
      const state = getGroupCheckState(group);
      const memberEngines = (group.engineIds || []).map((id) => engineMap.get(id)).filter(Boolean);
      const cardClass = state === 'all' ? ' is-checked' : state === 'partial' ? ' is-partial' : '';
      const tagsHtml = memberEngines.length > 0
        ? `<div class="se-tags-row">${memberEngines.map((eng) =>
            `<span class="se-tag${selectedEngineIds.has(eng.id) ? ' is-active' : ''}" data-engine-id="${escapeHtml(eng.id)}">${escapeHtml(eng.name)}</span>`
          ).join('')}</div>`
        : `<div class="se-item-sub">No engines assigned yet — click edit to add engines</div>`;

      return `
        <div class="se-item-card${cardClass}" data-group-id="${escapeHtml(group.id)}">
          <label class="se-check-area">
            <input type="checkbox" class="se-native-checkbox js-group-checkbox" data-group-id="${escapeHtml(group.id)}" ${state === 'all' ? 'checked' : ''} />
            <span class="se-checkmark" aria-hidden="true"></span>
            <div class="se-item-body">
              <div class="se-item-title-row">
                <span class="se-item-name">${escapeHtml(group.name)}</span>
                <span class="badge">${memberEngines.length} ${memberEngines.length === 1 ? 'engine' : 'engines'}</span>
              </div>
              ${tagsHtml}
            </div>
          </label>
          <div class="se-item-actions">
            <button type="button" class="se-icon-btn js-edit-group" data-group-id="${escapeHtml(group.id)}" title="Edit group" aria-label="Edit group">✏️</button>
            <button type="button" class="se-icon-btn danger js-delete-group" data-group-id="${escapeHtml(group.id)}" title="Delete group" aria-label="Delete group">🗑️</button>
          </div>
        </div>
      `;
    }).join('');

    // Apply indeterminate state & attach listeners
    groupsList.querySelectorAll('.js-group-checkbox').forEach((cb) => {
      const group = groupMap.get(cb.dataset.groupId);
      if (!group) return;
      cb.indeterminate = getGroupCheckState(group) === 'partial';

      cb.addEventListener('change', () => {
        const ids = Array.isArray(group.engineIds) ? group.engineIds : [];
        if (ids.length === 0) {
          cb.checked = false;
          cb.indeterminate = false;
          showToast(`Group "${group.name}" has no search engines assigned yet`);
          return;
        }
        const currentState = getGroupCheckState(group);
        if (currentState === 'all') {
          for (const id of ids) selectedEngineIds.delete(id);
        } else {
          for (const id of ids) selectedEngineIds.add(id);
        }
        persistSelection();
        syncSelectionUI();
      });
    });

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
  }

  function renderEngines() {
    enginesCountBadge.textContent = String(engines.length);

    if (engines.length === 0) {
      enginesList.innerHTML = `
        <div class="se-empty-card">
          <div>No custom search engines yet. Add one with <strong>%s</strong> as the query placeholder:</div>
          <code>https://en.wikipedia.org/w/index.php?search=%s</code>
        </div>
      `;
      return;
    }

    const engineMap = new Map(engines.map((e) => [e.id, e]));
    const groupsByEngineId = new Map();
    for (const g of groups) {
      for (const engId of (g.engineIds || [])) {
        let list = groupsByEngineId.get(engId);
        if (!list) {
          list = [];
          groupsByEngineId.set(engId, list);
        }
        list.push(g);
      }
    }

    enginesList.innerHTML = engines.map((engine) => {
      const isChecked = selectedEngineIds.has(engine.id);
      const memberOfGroups = groupsByEngineId.get(engine.id) || [];
      const highlightedUrl = escapeHtml(engine.urlTemplate).replace(
        /%s/g,
        '<span class="se-token-highlight">%s</span>'
      );
      const groupTags = memberOfGroups.length > 0
        ? `<div class="se-tags-row">${memberOfGroups.map((g) =>
            `<span class="se-tag">${escapeHtml(g.name)}</span>`
          ).join('')}</div>`
        : '';

      return `
        <div class="se-item-card${isChecked ? ' is-checked' : ''}" data-engine-id="${escapeHtml(engine.id)}">
          <label class="se-check-area">
            <input type="checkbox" class="se-native-checkbox js-engine-checkbox" data-engine-id="${escapeHtml(engine.id)}" ${isChecked ? 'checked' : ''} />
            <span class="se-checkmark" aria-hidden="true"></span>
            <div class="se-item-body">
              <div class="se-item-title-row">
                <span class="se-item-name">${escapeHtml(engine.name)}</span>
              </div>
              <div class="se-item-sub" title="${escapeHtml(engine.urlTemplate)}">${highlightedUrl}</div>
              ${groupTags}
            </div>
          </label>
          <div class="se-item-actions">
            <button type="button" class="se-icon-btn js-edit-engine" data-engine-id="${escapeHtml(engine.id)}" title="Edit search engine" aria-label="Edit search engine">✏️</button>
            <button type="button" class="se-icon-btn danger js-delete-engine" data-engine-id="${escapeHtml(engine.id)}" title="Delete search engine" aria-label="Delete search engine">🗑️</button>
          </div>
        </div>
      `;
    }).join('');

    enginesList.querySelectorAll('.js-engine-checkbox').forEach((cb) => {
      cb.addEventListener('change', () => {
        const id = cb.dataset.engineId;
        if (cb.checked) {
          selectedEngineIds.add(id);
        } else {
          selectedEngineIds.delete(id);
        }
        persistSelection();
        syncSelectionUI();
      });
    });

    enginesList.querySelectorAll('.js-edit-engine').forEach((btn) => {
      btn.addEventListener('click', () => {
        const engine = engineMap.get(btn.dataset.engineId);
        if (engine) openEngineModal(engine);
      });
    });

    enginesList.querySelectorAll('.js-delete-engine').forEach((btn) => {
      btn.addEventListener('click', () => {
        const engine = engineMap.get(btn.dataset.engineId);
        if (engine) deleteEngine(engine);
      });
    });
  }

  // ── Search Execution (Open Tabs + Close /search_engines Tab) ──────────────
  function buildSearchUrl(template, query) {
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

  btnSelectAll.addEventListener('click', () => {
    for (const eng of engines) selectedEngineIds.add(eng.id);
    persistSelection();
    syncSelectionUI();
  });

  btnClearSelection.addEventListener('click', () => {
    selectedEngineIds.clear();
    persistSelection();
    syncSelectionUI();
  });

  btnDismissPopupBanner.addEventListener('click', () => {
    popupBlockedBanner.style.display = 'none';
  });

  formSearch.addEventListener('submit', (e) => {
    e.preventDefault();
    popupBlockedBanner.style.display = 'none';

    const query = searchQueryInput.value.trim();
    if (!query) {
      showToast('Enter a search query first');
      searchQueryInput.focus();
      return;
    }

    const targets = engines.filter((eng) => selectedEngineIds.has(eng.id));
    if (targets.length === 0) {
      showToast('Select at least one search engine or group');
      return;
    }

    const items = targets.map((eng) => ({
      name: eng.name,
      url: buildSearchUrl(eng.urlTemplate, query),
    }));

    // Must open tabs synchronously inside the user gesture to minimize popup blocking.
    // If this tab was opened by a script (window.opener != null), open ALL tabs via
    // window.open() and call window.close().
    // If this tab was opened directly by the user (bookmark / address bar), browsers block
    // window.close(), so we open items[0..n-2] in new tabs and replace this tab with the last
    // search URL — yielding N search tabs total and no leftover /search_engines tab.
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
      // Include the remaining last item as well if we hadn't navigated yet
      const remaining = canSelfClose ? blocked : [...blocked, items[items.length - 1]];
      showPopupBlockedFallback(remaining);
      return;
    }

    if (canSelfClose) {
      try { window.close(); } catch (_) {}
      // Fallback in case browser still blocks closing
      setTimeout(() => {
        if (!window.closed) {
          showToast(`Opened ${items.length} search ${items.length === 1 ? 'tab' : 'tabs'}. You can close this tab now.`);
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
        <span>↗ ${escapeHtml(item.name)}</span>
      </a>
    `).join('');
    popupBlockedBanner.style.display = 'block';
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
    if (raw && raw.includes('%s')) {
      const sample = searchQueryInput.value.trim() || 'example query';
      engineUrlPreviewText.textContent = buildSearchUrl(raw, sample);
      engineUrlPreviewWrap.style.display = 'flex';
    } else {
      engineUrlPreviewWrap.style.display = 'none';
    }
  }

  engineUrlInput.addEventListener('input', updateEngineUrlPreview);

  function openEngineModal(engine = null) {
    engineFormError.style.display = 'none';
    if (engine) {
      modalEngineTitle.textContent = 'Edit Search Engine';
      engineEditId.value = engine.id;
      engineNameInput.value = engine.name;
      engineUrlInput.value = engine.urlTemplate;
    } else {
      modalEngineTitle.textContent = 'Add Search Engine';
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
            <span class="se-checkmark" aria-hidden="true"></span>
            <span>${escapeHtml(g.name)}</span>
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
      pruneSelection();
      renderAll();
      closeModal('modal-engine');
      showToast(id ? 'Search engine updated' : 'Search engine added');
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
    if (!confirm(`Delete search engine "${engine.name}"?`)) return;
    try {
      const res = await api('/api/search-engines/engine/delete', {
        method: 'POST',
        body: JSON.stringify({ id: engine.id }),
      });
      engines = res.engines || [];
      groups = res.groups || [];
      selectedEngineIds.delete(engine.id);
      persistSelection();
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
      groupEnginesPicker.innerHTML = `<div class="se-checklist-empty">No search engines created yet. You can add engines later and assign them to this group.</div>`;
    } else {
      const memberSet = new Set(group ? (group.engineIds || []) : []);
      groupEnginesPicker.innerHTML = engines.map((eng) => `
        <label class="se-checklist-option">
          <input type="checkbox" class="se-native-checkbox js-group-engine-pick" value="${escapeHtml(eng.id)}" ${memberSet.has(eng.id) ? 'checked' : ''} />
          <span class="se-checkmark" aria-hidden="true"></span>
          <span>${escapeHtml(eng.name)}</span>
        </label>
      `).join('');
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
      pruneSelection();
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
    if (!confirm(`Delete group "${group.name}"? (Search engines in it will not be deleted.)`)) return;
    try {
      const res = await api('/api/search-engines/group/delete', {
        method: 'POST',
        body: JSON.stringify({ id: group.id }),
      });
      engines = res.engines || [];
      groups = res.groups || [];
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
