// ── UnSocial Remote Web Application ──────────────────────────────────────────

(function () {
  'use strict';

  // State
  let authToken = localStorage.getItem('unsocial_remote_token') || sessionStorage.getItem('unsocial_remote_token') || '';
  let activeWizardId = null;
  let wizardTapInFlight = false;
  let cachedFeeds = [];
  let cachedLogins = {};
  let feedSearchQuery = '';
  let activeCategory = 'All';
  let editingFeedId = null;
  let reconfiguringFeedId = null;
  let reconfigureCustomTarget = null;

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

  if (loginRemember) {
    const savedPref = localStorage.getItem('unsocial_remember_pref');
    loginRemember.checked = savedPref === null ? true : savedPref === 'true';
    loginRemember.addEventListener('change', () => {
      localStorage.setItem('unsocial_remember_pref', String(loginRemember.checked));
    });
  }

  const navTabs = document.querySelectorAll('.tab-button');
  const tabPanes = document.querySelectorAll('.tab-pane');
  const modePills = document.querySelectorAll('.mode-pill');
  const modeSections = document.querySelectorAll('.mode-section');

  const feedsCountBadge = document.getElementById('feeds-count-badge');
  const feedsListContainer = document.getElementById('feeds-list-container');
  const btnRefreshAll = document.getElementById('btn-refresh-all-feeds');
  const feedTabsBar = document.getElementById('feed-tabs-bar');
  const feedSearchInput = document.getElementById('feed-search-input');
  const btnClearSearch = document.getElementById('btn-clear-search');
  const feedCategoryTabs = document.getElementById('feed-category-tabs');

  const formQuickAdd = document.getElementById('form-quick-add');
  const quickUrlInput = document.getElementById('quick-url-input');
  const quickAddStatus = document.getElementById('quick-add-status');

  // Reddit Builder Elements
  const redditTabs = document.querySelectorAll('.reddit-tab');
  const redditViews = document.querySelectorAll('.reddit-view');
  const redditSubSortPills = document.querySelectorAll('#reddit-sub-sort-pills .pill');
  const redditSubTimeGroup = document.getElementById('reddit-sub-timeframe-group');
  const redditSubTimePills = document.querySelectorAll('#reddit-sub-timeframe-pills .pill');
  const redditSearchSortPills = document.querySelectorAll('#reddit-search-sort-pills .pill');
  const redditSearchTimeGroup = document.getElementById('reddit-search-timeframe-group');
  const redditSearchTimePills = document.querySelectorAll('#reddit-search-timeframe-pills .pill');
  const redditUserSortPills = document.querySelectorAll('#reddit-user-sort-pills .pill');
  const btnSubmitReddit = document.getElementById('btn-submit-reddit');
  const redditStatus = document.getElementById('reddit-builder-status');

  // Custom Website Elements
  const formCustomStart = document.getElementById('form-custom-start');
  const customTargetUrl = document.getElementById('custom-target-url');
  const customStartStatus = document.getElementById('custom-start-status');
  const customStepUrl = document.getElementById('custom-step-url');
  const customStepInteractive = document.getElementById('custom-step-interactive');
  const studioScreenshot = document.getElementById('studio-screenshot');
  const touchMarker = document.getElementById('touch-marker');
  const studioLoader = document.getElementById('studio-loader');
  const studioLoaderText = document.getElementById('studio-loader-text');
  const studioPageTitle = document.getElementById('studio-page-title');
  const studioPageUrl = document.getElementById('studio-page-url');
  const btnCustomCancel = document.getElementById('btn-custom-cancel');
  const selectionDrawer = document.getElementById('selection-drawer');
  const drawerMatchCount = document.getElementById('drawer-match-count');
  const drawerSelectorDisplay = document.getElementById('drawer-selector-display');
  const drawerItemsPreview = document.getElementById('drawer-items-preview');
  const customFeedName = document.getElementById('custom-feed-name');
  const btnConfirmCustom = document.getElementById('btn-confirm-custom-feed');
  const btnScrollPage = document.getElementById('btn-scroll-page');
  const studioCandidatesRow = document.getElementById('studio-candidates-row');
  const studioCandidatesList = document.getElementById('studio-candidates-list');
  const customReconfigureBanner = document.getElementById('custom-reconfigure-banner');
  const customReconfigureLabel = document.getElementById('custom-reconfigure-label');
  const btnCancelCustomReconfigure = document.getElementById('btn-cancel-custom-reconfigure');

  const toastEl = document.getElementById('toast');

  // ── Helper: API Request ───────────────────────────────────────────────────
  function resolveEndpoint(endpoint) {
    if (endpoint.startsWith('http')) return endpoint;
    const clean = endpoint.startsWith('/') ? endpoint : `/${endpoint}`;
    return window.location.pathname.startsWith('/remote') ? `/remote${clean}` : clean;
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
      // Auth expired or invalid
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
    const ms = typeof duration === 'number' && Number.isFinite(duration) && duration > 0 ? duration : 3000;
    if (toastTimer) clearTimeout(toastTimer);
    toastEl.textContent = msg;
    toastEl.style.display = 'block';
    toastTimer = setTimeout(() => {
      toastEl.style.display = 'none';
      toastTimer = null;
    }, ms);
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

  async function showMain() {
    viewLogin.style.display = 'none';
    viewMain.style.display = 'flex';
    await Promise.all([
      loadPlatforms({ skipRender: true }),
      loadFeeds({ skipRender: true }),
    ]);
    renderFeedsList();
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
    if (activeWizardId) {
      const wizId = activeWizardId;
      activeWizardId = null;
      try {
        await api('/api/custom-wizard/cancel', {
          method: 'POST',
          body: JSON.stringify({ wizardId: wizId }),
        });
      } catch (_) {}
      clearCustomReconfigureState();
      if (customStepInteractive) customStepInteractive.style.display = 'none';
      if (customStepUrl) customStepUrl.style.display = 'block';
    }
    try {
      await api('/api/logout', { method: 'POST' });
    } catch (_) {}
    showLogin(true);
    showToast('Signed out');
  });

  // Check initial session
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
        // Network error — keep saved token intact and inform the user
        showLogin(false);
        loginError.textContent = 'Could not reach UnSocial server. Refresh to retry.';
        loginError.style.display = 'block';
      }
    }
  }

  // ── Navigation Tabs ───────────────────────────────────────────────────────
  navTabs.forEach((tab) => {
    tab.addEventListener('click', () => {
      navTabs.forEach((t) => t.classList.remove('active'));
      tabPanes.forEach((p) => p.classList.remove('active'));

      tab.classList.add('active');
      const targetPane = document.getElementById(tab.dataset.tab);
      if (targetPane) targetPane.classList.add('active');

      if (tab.dataset.tab === 'tab-feeds') {
        loadFeeds();
      }
    });
  });

  // ── Add Modes (Quick / Reddit / Custom) ────────────────────────────────────
  modePills.forEach((pill) => {
    pill.addEventListener('click', () => {
      modePills.forEach((p) => p.classList.remove('active'));
      modeSections.forEach((s) => s.style.display = 'none');

      pill.classList.add('active');
      const targetSection = document.getElementById(`mode-${pill.dataset.mode}`);
      if (targetSection) targetSection.style.display = 'block';
    });
  });

  // ── Load Platform Statuses ────────────────────────────────────────────────
  async function loadPlatforms({ skipRender = false } = {}) {
    try {
      const data = await api('/api/platforms');
      const logins = data.logins || {};
      cachedLogins = logins;

      const map = {
        reddit: 'pbadge-reddit',
        twitter: 'pbadge-twitter',
        instagram: 'pbadge-instagram',
        facebook: 'pbadge-facebook',
        linkedin: 'pbadge-linkedin',
        telegram: 'pbadge-telegram',
      };

      for (const [platform, id] of Object.entries(map)) {
        const el = document.getElementById(id);
        if (el) {
          if (logins[platform]) {
            el.classList.add('is-logged-in');
            el.title = `${platform}: Logged in on host`;
          } else {
            el.classList.remove('is-logged-in');
            el.title = `${platform}: Not logged in on host`;
          }
        }
      }
      if (!skipRender && cachedFeeds.length > 0) {
        renderFeedsList();
      }
    } catch (_) {}
  }

  // ── Load Feeds List ───────────────────────────────────────────────────────
  async function loadFeeds({ skipRender = false } = {}) {
    try {
      const data = await api('/api/feeds');
      cachedFeeds = data.feeds || [];
      feedsCountBadge.textContent = cachedFeeds.length;

      if (!skipRender) {
        renderFeedsList();
      }
    } catch (err) {
      console.error('Failed to load feeds:', err);
    }
  }

  function getPlatformIcon(platform) {
    switch (platform) {
      case 'telegram': return '✈️';
      case 'reddit': return '🔥';
      case 'calendar': return '📅';
      case 'twitter': return '🐦';
      case 'instagram-stories': return '⭕';
      case 'instagram': return '📷';
      case 'facebook': return '👥';
      case 'linkedin': return '💼';
      case 'custom': return '🌐';
      case 'txt': return '📄';
      default: return '📡';
    }
  }

  function getFeedCategory(feed) {
    const p = (feed.platform || 'instagram').toLowerCase();
    switch (p) {
      case 'telegram': return 'Telegram';
      case 'reddit': return 'Reddit';
      case 'calendar': return 'Calendar';
      case 'twitter': return 'Twitter';
      case 'facebook': return 'Facebook';
      case 'linkedin': return 'LinkedIn';
      case 'custom': return 'Custom';
      case 'txt': return 'Text';
      case 'instagram-stories':
      case 'instagram':
      default: return 'Instagram';
    }
  }

  // Search input event listeners
  if (feedSearchInput) {
    feedSearchInput.addEventListener('input', () => {
      feedSearchQuery = feedSearchInput.value.trim().toLowerCase();
      if (btnClearSearch) {
        btnClearSearch.style.display = feedSearchInput.value ? 'flex' : 'none';
      }
      renderFeedsList();
    });

    feedSearchInput.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        feedSearchInput.value = '';
        feedSearchQuery = '';
        if (btnClearSearch) btnClearSearch.style.display = 'none';
        feedSearchInput.blur();
        renderFeedsList();
      }
    });
  }

  if (btnClearSearch) {
    btnClearSearch.addEventListener('click', () => {
      if (feedSearchInput) {
        feedSearchInput.value = '';
        feedSearchQuery = '';
        btnClearSearch.style.display = 'none';
        feedSearchInput.focus();
      }
      renderFeedsList();
    });
  }

  function feedHasIssue(feed) {
    const plat = feed.platform || 'instagram';
    const parsedLastChecked = feed.lastChecked ? new Date(feed.lastChecked).getTime() : 0;
    const lastCheckedMs = Number.isNaN(parsedLastChecked) ? 0 : parsedLastChecked;
    const staleThresholdMs = feed.boosted ? 2 * 60 * 60 * 1000 : 6 * 60 * 60 * 1000;
    const isStale = (Date.now() - lastCheckedMs) > staleThresholdMs;
    const hasError = Boolean(feed.hasErrorNotification);
    const isPrivateTgFeed = plat === 'telegram' && Boolean(feed.isPrivate || String(feed.username || '').startsWith('c/') || String(feed.username || '').startsWith('invite/'));
    const customNeedsRelogin = plat === 'custom' && Boolean(feed.loginError || feed.loginPaused || (feed.usesLogin && feed.loggedIn === false));
    const customHasError = plat === 'custom' && Boolean(feed.lastError);
    const hasLoginData = Object.keys(cachedLogins).length > 0;
    const platformLoggedOut = customNeedsRelogin || (hasLoginData && (
      ((plat === 'instagram' || plat === 'instagram-stories') && !cachedLogins.instagram) ||
      (plat === 'twitter' && !cachedLogins.twitter) ||
      (plat === 'facebook' && !cachedLogins.facebook) ||
      (plat === 'linkedin' && !cachedLogins.linkedin) ||
      (plat === 'reddit' && !cachedLogins.reddit) ||
      (isPrivateTgFeed && !cachedLogins.telegram)
    ));
    return Boolean(isStale || hasError || customHasError || (platformLoggedOut && plat !== 'txt' && plat !== 'calendar'));
  }

  function renderFeedsList() {
    const feeds = cachedFeeds;
    if (!feeds || feeds.length === 0) {
      if (feedTabsBar) feedTabsBar.style.display = 'none';
      feedsListContainer.innerHTML = `
        <div class="card" style="text-align: center; padding: 32px 16px;">
          <p style="color: var(--text-muted); margin-bottom: 12px;">No feeds yet.</p>
          <button type="button" class="btn btn-primary btn-sm" id="btn-empty-add-first">+ Add Your First Feed</button>
        </div>
      `;
      feedsListContainer.querySelector('#btn-empty-add-first')?.addEventListener('click', () => {
        document.querySelector('[data-tab="tab-add"]')?.click();
      });
      return;
    }

    if (feedTabsBar) feedTabsBar.style.display = 'flex';

    // 1. Filter by search query
    const query = feedSearchQuery;
    const searchedFeeds = query ? feeds.filter((feed) => {
      const u = (feed.username || '').toLowerCase();
      const a = (feed.alias || '').toLowerCase();
      const p = (feed.platform || '').toLowerCase();
      const fk = (feed.feedKey || '').toLowerCase();
      const url = (feed.url || '').toLowerCase();
      const fullUrl = (feed.fullUrl || '').toLowerCase();
      return u.includes(query) || a.includes(query) || p.includes(query) || fk.includes(query) || url.includes(query) || fullUrl.includes(query);
    }) : feeds;

    // 2. Group by category and precompute issue flag once per feed
    const groups = {};
    const hasIssueByFeed = new Map();
    const issueFeeds = [];
    const groupOrder = ['Telegram', 'Reddit', 'Calendar', 'Instagram', 'Twitter', 'Facebook', 'LinkedIn', 'Custom', 'Text'];
    for (const feed of searchedFeeds) {
      const cat = getFeedCategory(feed);
      if (!groups[cat]) groups[cat] = [];
      groups[cat].push(feed);
      const hasIssue = feedHasIssue(feed);
      hasIssueByFeed.set(feed, hasIssue);
      if (hasIssue) issueFeeds.push(feed);
    }

    const orderedCategories = groupOrder.filter((c) => groups[c]);
    for (const cat of Object.keys(groups)) {
      if (!orderedCategories.includes(cat)) orderedCategories.push(cat);
    }

    const validCategories = ['All', ...orderedCategories, ...(issueFeeds.length > 0 ? ['Issues'] : [])];
    if (!activeCategory || !validCategories.includes(activeCategory)) {
      activeCategory = 'All';
    }

    // 3. Render Category Tabs
    if (feedCategoryTabs) {
      const tabsFragment = document.createDocumentFragment();

      // "All" Tab
      const allTab = document.createElement('button');
      allTab.type = 'button';
      allTab.className = 'feed-category-tab' + (activeCategory === 'All' ? ' is-active' : '');
      allTab.innerHTML = `
        <span class="feed-tab-label">All</span>
        <span class="feed-tab-count">${searchedFeeds.length}</span>
      `;
      allTab.addEventListener('click', () => {
        activeCategory = 'All';
        renderFeedsList();
      });
      tabsFragment.appendChild(allTab);

      // Specific Category Tabs
      for (const cat of orderedCategories) {
        const tab = document.createElement('button');
        tab.type = 'button';
        tab.className = 'feed-category-tab' + (cat === activeCategory ? ' is-active' : '');
        tab.innerHTML = `
          <span class="feed-tab-label">${escapeHtml(cat)}</span>
          <span class="feed-tab-count">${groups[cat].length}</span>
        `;
        tab.addEventListener('click', () => {
          activeCategory = cat;
          renderFeedsList();
        });
        tabsFragment.appendChild(tab);
      }

      // "Issues" Tab at the end — only shown when there are feeds with issues
      if (issueFeeds.length > 0) {
        const issuesTab = document.createElement('button');
        issuesTab.type = 'button';
        issuesTab.className = 'feed-category-tab feed-category-tab-issues' + (activeCategory === 'Issues' ? ' is-active' : '');
        issuesTab.innerHTML = `
          <span class="feed-tab-label">Issues</span>
          <span class="feed-tab-count">${issueFeeds.length}</span>
        `;
        issuesTab.addEventListener('click', () => {
          activeCategory = 'Issues';
          renderFeedsList();
        });
        tabsFragment.appendChild(issuesTab);
      }

      feedCategoryTabs.innerHTML = '';
      feedCategoryTabs.appendChild(tabsFragment);
    }

    // 4. If query provided but 0 results found
    if (searchedFeeds.length === 0 && query) {
      feedsListContainer.innerHTML = `
        <div class="card empty-search-state" style="text-align: center; padding: 36px 16px;">
          <div style="font-size: 32px; margin-bottom: 10px;">🔍</div>
          <p style="color: var(--text-main); font-weight: 600; margin-bottom: 6px;">
            No subscribed feeds match "<strong>${escapeHtml(feedSearchInput ? feedSearchInput.value : query)}</strong>"
          </p>
          <p style="color: var(--text-muted); font-size: 13px; margin-bottom: 16px;">
            Try searching by alias, username, platform, or URL
          </p>
          <button type="button" class="btn btn-outline btn-sm" id="btn-clear-search-empty">Clear search</button>
        </div>
      `;
      const btnClearEmpty = feedsListContainer.querySelector('#btn-clear-search-empty');
      if (btnClearEmpty) {
        btnClearEmpty.addEventListener('click', () => {
          if (feedSearchInput) {
            feedSearchInput.value = '';
            feedSearchQuery = '';
            if (btnClearSearch) btnClearSearch.style.display = 'none';
            feedSearchInput.focus();
          }
          renderFeedsList();
        });
      }
      return;
    }

    // 5. Select feeds to display based on activeCategory
    const feedsToShow = activeCategory === 'All'
      ? searchedFeeds
      : activeCategory === 'Issues'
        ? issueFeeds
        : (groups[activeCategory] || []);

    feedsListContainer.innerHTML = feedsToShow.map((feed) => {
      const plat = feed.platform || 'instagram';
      const usernameStr = String(feed.username || '');
      const feedKey = String(feed.feedKey || usernameStr).replace(/\//g, '-');
      const feedIdentity = `${plat}:${usernameStr}`;
      const domId = `${plat}-${feedKey}`.replace(/[^a-zA-Z0-9_-]/g, '_');
      const alias = feed.alias || usernameStr;
      const count = typeof feed.postCount === 'number' ? feed.postCount : 0;
      const parsedLastCheckedDate = feed.lastChecked ? new Date(feed.lastChecked) : null;
      const lastChecked = parsedLastCheckedDate && !Number.isNaN(parsedLastCheckedDate.getTime())
        ? parsedLastCheckedDate.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
        : 'Never';
      const currentKeywords = (Array.isArray(feed.filterKeywords) ? feed.filterKeywords : []).join(', ');
      const isEditing = editingFeedId === feedIdentity;
      const isReconfiguring = reconfiguringFeedId === feedIdentity;
      const customNeedsRelogin = plat === 'custom' && Boolean(feed.loginError || feed.loginPaused || (feed.usesLogin && feed.loggedIn === false));
      const hasIssue = Boolean(hasIssueByFeed.get(feed));

      if (isEditing) {
        return `
          <div class="feed-item-card is-editing" data-username="${escapeHtml(usernameStr)}" data-platform="${escapeHtml(plat)}" data-feedkey="${escapeHtml(feedKey)}" data-domid="${escapeHtml(domId)}">
            <div class="feed-item-top">
              <div class="feed-item-info">
                <div class="feed-platform-icon ${escapeHtml(plat)}">
                  ${getPlatformIcon(plat)}
                </div>
                <div class="feed-name-block">
                  <div class="feed-alias">Editing: ${escapeHtml(alias)}</div>
                  <div class="feed-handle">${plat === 'reddit' ? 'r/' : (plat === 'custom' || plat === 'calendar' || plat === 'txt') ? '' : '@'}${escapeHtml(usernameStr)}</div>
                </div>
              </div>
            </div>

            <div class="feed-edit-container">
              <div class="feed-edit-row">
                <label class="feed-edit-label" for="rename-input-${domId}">Feed Name</label>
                <input type="text" id="rename-input-${domId}" class="input-field rename-input" value="${escapeHtml(alias)}" placeholder="Feed alias" />
                <span class="feed-edit-hint">Renaming updates the feed title and automatically changes the feed URL key.</span>
              </div>
              <div class="feed-edit-row">
                <label class="feed-edit-label" for="filter-input-${domId}">Exclude Titles Containing (optional)</label>
                <input type="text" id="filter-input-${domId}" class="input-field feed-filter-input" value="${escapeHtml(currentKeywords)}" placeholder="e.g. sponsor, giveaway (comma-separated)" />
                <span class="feed-edit-hint">Articles with titles containing these words or phrases will be excluded from the generated RSS.</span>
              </div>
              ${plat === 'custom' ? `
              <div class="feed-edit-row">
                <label class="feed-edit-label" style="display:flex;align-items:center;gap:6px;cursor:pointer;">
                  <input type="checkbox" id="uses-login-input-${domId}" ${feed.usesLogin ? 'checked' : ''} />
                  <span>🔐 Uses login credentials (track login status & alert if re-login is needed)</span>
                </label>
              </div>
              ` : ''}
              <div class="feed-edit-actions">
                <button type="button" class="btn btn-primary btn-sm btn-save-rename">
                  <span class="btn-text">Save</span>
                  <span class="spinner" style="display: none;"></span>
                </button>
                <button type="button" class="btn btn-outline btn-sm btn-cancel-rename">Cancel</button>
              </div>
            </div>
          </div>
        `;
      }

      if (isReconfiguring) {
        const sourceUrl = feed.fullUrl || feed.url || '';
        return `
          <div class="feed-item-card is-editing is-reconfiguring" data-username="${escapeHtml(usernameStr)}" data-platform="${escapeHtml(plat)}" data-feedkey="${escapeHtml(feedKey)}" data-domid="${escapeHtml(domId)}">
            <div class="feed-item-top">
              <div class="feed-item-info">
                <div class="feed-platform-icon ${escapeHtml(plat)}">
                  ${getPlatformIcon(plat)}
                </div>
                <div class="feed-name-block">
                  <div class="feed-alias">Re-do Setup: ${escapeHtml(alias)}</div>
                  <div class="feed-handle">RSS link stays unchanged</div>
                </div>
              </div>
            </div>

            <div class="feed-edit-container">
              <div class="feed-edit-row">
                <label class="feed-edit-label" for="reconfig-url-${domId}">Source URL or Handle</label>
                <input type="text" id="reconfig-url-${domId}" class="input-field reconfig-url-input" value="${escapeHtml(sourceUrl)}" placeholder="https://..." spellcheck="false" />
                <span class="feed-edit-hint">Modify the URL or handle and re-scrape in place without changing your RSS feed link.</span>
              </div>
              <div class="feed-edit-row">
                <label class="feed-edit-label" for="reconfig-alias-${domId}">Feed Title / Alias (optional)</label>
                <input type="text" id="reconfig-alias-${domId}" class="input-field reconfig-alias-input" value="${escapeHtml(alias)}" placeholder="Keep current name" />
              </div>
              ${plat === 'reddit' ? `
              <div class="feed-edit-row">
                <label class="feed-edit-label" style="display:flex;align-items:center;gap:6px;cursor:pointer;">
                  <input type="checkbox" id="reconfig-direct-link-${domId}" ${feed.directExternalLink ? 'checked' : ''} />
                  <span>▶ Direct Media Link (open external video/link directly)</span>
                </label>
              </div>
              ` : ''}
              <div class="feed-edit-actions">
                <button type="button" class="btn btn-primary btn-sm btn-save-reconfigure">
                  <span class="btn-text">Save Setup</span>
                  <span class="spinner" style="display: none;"></span>
                </button>
                <button type="button" class="btn btn-outline btn-sm btn-cancel-reconfigure">Cancel</button>
              </div>
            </div>
          </div>
        `;
      }

      const customStatusMeta = plat === 'custom'
        ? customNeedsRelogin
          ? `<span class="badge-warning" title="${escapeHtml(feed.lastError || 'Re-login needed on desktop app')}">⚠️ Re-login Needed</span>`
          : feed.usesLogin
            ? feed.loggedIn === true
              ? `<span class="badge badge-success" title="Using authenticated login session">🔐 Logged In</span>`
              : `<span class="badge" title="Login credentials configured (unverified)">🔐 Login Active</span>`
            : `<span class="badge" title="Public website scrape (no login required)">🔓 No Login</span>`
        : '';

      return `
        <div class="feed-item-card${hasIssue ? ' feed-has-issue' : ''}" data-username="${escapeHtml(usernameStr)}" data-platform="${escapeHtml(plat)}" data-feedkey="${escapeHtml(feedKey)}" data-domid="${escapeHtml(domId)}">
          <div class="feed-item-top">
            <div class="feed-item-info">
              <div class="feed-platform-icon ${escapeHtml(plat)}">
                ${getPlatformIcon(plat)}
              </div>
              <div class="feed-name-block">
                <div class="feed-alias">${escapeHtml(alias)}</div>
                <div class="feed-handle">${plat === 'reddit' ? 'r/' : (plat === 'custom' || plat === 'calendar' || plat === 'txt') ? '' : '@'}${escapeHtml(usernameStr)}</div>
              </div>
            </div>
            <span class="badge ${count > 0 ? 'badge-success' : ''}">${count} ${plat === 'calendar' ? 'events' : (plat === 'instagram-stories' ? 'stories' : 'items')}</span>
          </div>

          <div class="feed-url-row">
            <span class="feed-url-icon">🔗</span>
            <code class="feed-url-code" title="${escapeHtml(feed.rssUrl || '')}">${escapeHtml(feed.rssUrl || '')}</code>
          </div>

          <div class="feed-item-meta">
            <span>Checked: ${escapeHtml(lastChecked)}</span>
            <span>Type: ${escapeHtml(plat === 'instagram-stories' ? 'IG Stories (Anonymous)' : plat)}</span>
            ${customStatusMeta}
            ${feed.filterKeywords && feed.filterKeywords.length > 0 ? `<span class="badge-filter" title="Excluded keywords: ${escapeHtml(currentKeywords)}">Filtered (${feed.filterKeywords.length})</span>` : ''}
          </div>

          <div class="feed-item-actions">
            <button type="button" class="btn btn-outline btn-sm btn-copy-feed" data-url="${escapeHtml(feed.rssUrl || '')}">
              📋 Copy RSS
            </button>
            <button type="button" class="btn btn-outline btn-sm btn-rename-feed" data-feedid="${escapeHtml(feedIdentity)}" data-domid="${escapeHtml(domId)}" title="Rename feed and auto-update URL">
              ✏️ Rename
            </button>
            <button type="button" class="btn btn-outline btn-sm btn-reconfigure-feed" data-username="${escapeHtml(usernameStr)}" data-platform="${escapeHtml(plat)}" data-feedid="${escapeHtml(feedIdentity)}" data-domid="${escapeHtml(domId)}" title="Re-do setup (edit URL or items)">
              ⚙️ Setup
            </button>
            ${(plat === 'custom' && customNeedsRelogin) ? `
            <button type="button" class="btn btn-outline btn-sm btn-confirm-custom-login" data-username="${escapeHtml(usernameStr)}" title="Manually confirm login and refresh feed">
              ✓ Confirm Logged In
            </button>
            ` : ''}
            <button type="button" class="btn btn-outline btn-sm btn-refresh-feed" data-username="${escapeHtml(usernameStr)}" data-platform="${escapeHtml(plat)}">
              ↻ Refresh
            </button>
          </div>
        </div>
      `;
    }).join('');

    // Attach card event listeners
    attachFeedCardActions();
  }

  function attachFeedCardActions() {
    // 1. Copy RSS actions
    feedsListContainer.querySelectorAll('.btn-copy-feed').forEach((btn) => {
      btn.addEventListener('click', () => {
        const url = btn.dataset.url;
        if (!url) return;
        navigator.clipboard.writeText(url).then(() => {
          showToast('Copied RSS URL to clipboard!');
        }).catch(() => {
          prompt('Copy RSS URL:', url);
        });
      });
    });

    // 2. Single Feed Refresh actions
    feedsListContainer.querySelectorAll('.btn-refresh-feed').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const username = btn.dataset.username;
        const platform = btn.dataset.platform;
        btn.disabled = true;
        btn.classList.add('rotating');
        try {
          await api('/api/feed/refresh', {
            method: 'POST',
            body: JSON.stringify({ username, platform }),
          });
          showToast(`Refreshed ${username}!`);
          await loadFeeds();
        } catch (err) {
          showToast(`Refresh failed: ${err.message}`);
        } finally {
          btn.disabled = false;
          btn.classList.remove('rotating');
        }
      });
    });

    // 2b. Confirm Custom Feed Login actions
    feedsListContainer.querySelectorAll('.btn-confirm-custom-login').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const username = btn.dataset.username;
        btn.disabled = true;
        btn.textContent = 'Verifying…';
        try {
          const res = await api('/api/feed/confirm-login', {
            method: 'POST',
            body: JSON.stringify({ username }),
          });
          if (res?.refreshError) {
            showToast(`Marked logged in, but refresh failed: ${res.refreshError}`, 4500);
          } else if (res?.confirmedCount > 1 && res?.domain) {
            showToast(`Confirmed login for ${res.confirmedCount} feeds on ${res.domain}!`);
          } else {
            showToast(`Confirmed login for @${username}!`);
          }
          await loadFeeds();
        } catch (err) {
          showToast(`Confirm failed: ${err.message}`, 4500);
          btn.disabled = false;
          btn.textContent = '✓ Confirm Logged In';
        }
      });
    });

    // 3. Rename Feed actions (open editing mode)
    feedsListContainer.querySelectorAll('.btn-rename-feed').forEach((btn) => {
      btn.addEventListener('click', () => {
        const feedId = btn.dataset.feedid;
        const domId = btn.dataset.domid;
        reconfiguringFeedId = null;
        editingFeedId = feedId;
        renderFeedsList();
        const input = document.getElementById(`rename-input-${domId}`);
        if (input) {
          input.focus();
          input.select();
        }
      });
    });

    // 3b. Re-do Setup actions
    feedsListContainer.querySelectorAll('.btn-reconfigure-feed').forEach((btn) => {
      btn.addEventListener('click', () => {
        const username = btn.dataset.username;
        const platform = btn.dataset.platform;
        const feedId = btn.dataset.feedid;
        const domId = btn.dataset.domid;
        const feed = cachedFeeds.find(
          (f) => f.username === username && (f.platform || 'instagram') === platform
        );
        if (!feed) return;

        if (platform === 'custom') {
          startCustomReconfigureUI(feed);
          return;
        }

        editingFeedId = null;
        reconfiguringFeedId = feedId;
        renderFeedsList();
        const urlInput = document.getElementById(`reconfig-url-${domId}`);
        if (urlInput) {
          urlInput.focus();
          urlInput.select();
        }
      });
    });

    // 4. Editing card actions (Save / Cancel for Rename)
    const editingCard = feedsListContainer.querySelector('.feed-item-card.is-editing:not(.is-reconfiguring)');
    if (editingCard) {
      const domId = editingCard.dataset.domid;
      const username = editingCard.dataset.username;
      const platform = editingCard.dataset.platform;
      const renameInput = document.getElementById(`rename-input-${domId}`);
      const filterInput = document.getElementById(`filter-input-${domId}`);
      const usesLoginInput = document.getElementById(`uses-login-input-${domId}`);
      const btnSave = editingCard.querySelector('.btn-save-rename');
      const btnCancel = editingCard.querySelector('.btn-cancel-rename');

      const doSave = async () => {
        if (!renameInput) return;
        const newAlias = renameInput.value.trim();
        const filterVal = filterInput ? filterInput.value.trim() : '';
        const filterKeywords = filterVal
          ? filterVal.split(/[,\n]+/).map((s) => s.trim()).filter(Boolean)
          : [];
        const usesLogin = usesLoginInput ? usesLoginInput.checked : undefined;

        if (btnSave) {
          btnSave.disabled = true;
          const textSpan = btnSave.querySelector('.btn-text');
          const spinner = btnSave.querySelector('.spinner');
          if (textSpan) textSpan.textContent = 'Saving…';
          if (spinner) spinner.style.display = 'inline-block';
        }

        try {
          const res = await api('/api/feed/rename', {
            method: 'POST',
            body: JSON.stringify({
              username,
              platform,
              newAlias,
              filterKeywords,
              usesLogin,
            }),
          });

          editingFeedId = null;
          showToast('Feed renamed! Feed URL updated.');
          if (res && res.feeds) {
            cachedFeeds = res.feeds;
            feedsCountBadge.textContent = cachedFeeds.length;
            renderFeedsList();
          } else {
            await loadFeeds();
          }
        } catch (err) {
          showToast(`Rename failed: ${err.message}`);
          if (btnSave) {
            btnSave.disabled = false;
            const textSpan = btnSave.querySelector('.btn-text');
            const spinner = btnSave.querySelector('.spinner');
            if (textSpan) textSpan.textContent = 'Save';
            if (spinner) spinner.style.display = 'none';
          }
        }
      };

      if (btnSave) {
        btnSave.addEventListener('click', doSave);
      }

      if (btnCancel) {
        btnCancel.addEventListener('click', () => {
          editingFeedId = null;
          renderFeedsList();
        });
      }

      const handleKey = (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          doSave();
        } else if (e.key === 'Escape') {
          e.preventDefault();
          editingFeedId = null;
          renderFeedsList();
        }
      };

      if (renameInput) renameInput.addEventListener('keydown', handleKey);
      if (filterInput) filterInput.addEventListener('keydown', handleKey);
    }

    // 5. Reconfiguring card actions (Save / Cancel for Re-do Setup)
    const reconfigCard = feedsListContainer.querySelector('.feed-item-card.is-reconfiguring');
    if (reconfigCard) {
      const domId = reconfigCard.dataset.domid;
      const username = reconfigCard.dataset.username;
      const platform = reconfigCard.dataset.platform;
      const urlInput = document.getElementById(`reconfig-url-${domId}`);
      const aliasInput = document.getElementById(`reconfig-alias-${domId}`);
      const directLinkInput = document.getElementById(`reconfig-direct-link-${domId}`);
      const btnSave = reconfigCard.querySelector('.btn-save-reconfigure');
      const btnCancel = reconfigCard.querySelector('.btn-cancel-reconfigure');

      const doSaveReconfig = async () => {
        const newUrl = urlInput ? urlInput.value.trim() : '';
        if (!newUrl) {
          showToast('Please enter a source URL or handle');
          return;
        }
        const alias = aliasInput ? aliasInput.value.trim() : '';
        const payload = {
          oldUsername: username,
          oldPlatform: platform,
          targetUrl: newUrl,
          url: newUrl,
          fullUrl: newUrl,
          alias: alias || undefined,
        };
        if (platform === 'reddit' && directLinkInput) {
          payload.platform = 'reddit';
          payload.directExternalLink = Boolean(directLinkInput.checked);
        } else if (platform === 'calendar') {
          payload.platform = 'calendar';
        }

        if (btnSave) {
          btnSave.disabled = true;
          const textSpan = btnSave.querySelector('.btn-text');
          const spinner = btnSave.querySelector('.spinner');
          if (textSpan) textSpan.textContent = 'Saving…';
          if (spinner) spinner.style.display = 'inline-block';
        }

        try {
          await api('/api/feed/reconfigure', {
            method: 'POST',
            body: JSON.stringify(payload),
          });
          reconfiguringFeedId = null;
          showToast('Feed setup updated!');
          await loadFeeds();
        } catch (err) {
          showToast(`Setup update failed: ${err.message}`);
          if (btnSave) {
            btnSave.disabled = false;
            const textSpan = btnSave.querySelector('.btn-text');
            const spinner = btnSave.querySelector('.spinner');
            if (textSpan) textSpan.textContent = 'Save Setup';
            if (spinner) spinner.style.display = 'none';
          }
        }
      };

      if (btnSave) btnSave.addEventListener('click', doSaveReconfig);
      if (btnCancel) {
        btnCancel.addEventListener('click', () => {
          reconfiguringFeedId = null;
          renderFeedsList();
        });
      }

      const handleReconfigKey = (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          doSaveReconfig();
        } else if (e.key === 'Escape') {
          e.preventDefault();
          reconfiguringFeedId = null;
          renderFeedsList();
        }
      };
      if (urlInput) urlInput.addEventListener('keydown', handleReconfigKey);
      if (aliasInput) aliasInput.addEventListener('keydown', handleReconfigKey);
    }
  }

  btnRefreshAll.addEventListener('click', async () => {
    btnRefreshAll.disabled = true;
    const spinner = btnRefreshAll.querySelector('.spinner');
    spinner.style.display = 'inline-block';
    try {
      await api('/api/feed/refresh-all', { method: 'POST' });
      showToast('All feeds refreshed!');
      await loadFeeds();
    } catch (err) {
      showToast(`Refresh error: ${err.message}`);
    } finally {
      btnRefreshAll.disabled = false;
      spinner.style.display = 'none';
    }
  });

  // ── Quick Add Feed ────────────────────────────────────────────────────────
  formQuickAdd.addEventListener('submit', async (e) => {
    e.preventDefault();
    quickAddStatus.style.display = 'none';

    const rawUrl = quickUrlInput.value.trim();
    if (!rawUrl) return;

    const btn = document.getElementById('btn-quick-add');
    const spanText = btn.querySelector('span:first-child');
    const spinner = btn.querySelector('.spinner');

    btn.disabled = true;
    spanText.style.display = 'none';
    spinner.style.display = 'inline-block';

    try {
      const res = await api('/api/feed/add', {
        method: 'POST',
        body: JSON.stringify({ targetUrl: rawUrl }),
      });

      quickUrlInput.value = '';
      quickAddStatus.className = 'status-msg success';
      quickAddStatus.innerHTML = `✓ Feed added! <br><code style="font-size:12px;word-break:break-all;">${escapeHtml(res.rssUrl || '')}</code>`;
      quickAddStatus.style.display = 'block';

      showToast('Feed added successfully!');
      loadFeeds();
    } catch (err) {
      quickAddStatus.className = 'status-msg error';
      quickAddStatus.textContent = err.message;
      quickAddStatus.style.display = 'block';
    } finally {
      btn.disabled = false;
      spanText.style.display = 'inline';
      spinner.style.display = 'none';
    }
  });

  // ── Instagram Stories Builder Logic ───────────────────────────────────────
  const formIgStoriesAdd = document.getElementById('form-ig-stories-add');
  const igStoriesUserInput = document.getElementById('remote-ig-stories-username');
  const igStoriesAliasInput = document.getElementById('remote-ig-stories-alias');
  const igStoriesBuilderStatus = document.getElementById('ig-stories-builder-status');

  if (formIgStoriesAdd) {
    formIgStoriesAdd.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (igStoriesBuilderStatus) igStoriesBuilderStatus.style.display = 'none';

      const rawUser = igStoriesUserInput ? igStoriesUserInput.value.trim() : '';
      const alias = igStoriesAliasInput ? igStoriesAliasInput.value.trim() : '';
      if (!rawUser) return;

      const btn = document.getElementById('btn-submit-ig-stories');
      const spanText = btn.querySelector('span:first-child');
      const spinner = btn.querySelector('.spinner');

      btn.disabled = true;
      spanText.style.display = 'none';
      spinner.style.display = 'inline-block';

      try {
        const res = await api('/api/feed/add', {
          method: 'POST',
          body: JSON.stringify({
            platform: 'instagram-stories',
            username: rawUser,
            alias: alias || undefined,
          }),
        });

        if (igStoriesUserInput) igStoriesUserInput.value = '';
        if (igStoriesAliasInput) igStoriesAliasInput.value = '';
        if (igStoriesBuilderStatus) {
          igStoriesBuilderStatus.className = 'status-msg success';
          igStoriesBuilderStatus.innerHTML = `✓ Stories feed generated! <br><code style="font-size:12px;word-break:break-all;">${escapeHtml(res.rssUrl || '')}</code>`;
          igStoriesBuilderStatus.style.display = 'block';
        }

        showToast('Instagram Stories feed added!');
        loadFeeds();
      } catch (err) {
        if (igStoriesBuilderStatus) {
          igStoriesBuilderStatus.className = 'status-msg error';
          igStoriesBuilderStatus.textContent = err.message;
          igStoriesBuilderStatus.style.display = 'block';
        }
      } finally {
        btn.disabled = false;
        spanText.style.display = 'inline';
        spinner.style.display = 'none';
      }
    });
  }

  // ── Calendar Builder Logic ────────────────────────────────────────────────
  const formCalendarAdd = document.getElementById('form-calendar-add');
  const calendarUrlInput = document.getElementById('remote-calendar-url');
  const calendarCustomAlias = document.getElementById('remote-calendar-alias');
  const calendarBuilderStatus = document.getElementById('calendar-builder-status');

  if (formCalendarAdd) {
    formCalendarAdd.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (calendarBuilderStatus) calendarBuilderStatus.style.display = 'none';

      const rawUrl = calendarUrlInput ? calendarUrlInput.value.trim() : '';
      const alias = calendarCustomAlias ? calendarCustomAlias.value.trim() : '';
      if (!rawUrl) return;

      const btn = document.getElementById('btn-submit-calendar');
      const spanText = btn.querySelector('span:first-child');
      const spinner = btn.querySelector('.spinner');

      btn.disabled = true;
      spanText.style.display = 'none';
      spinner.style.display = 'inline-block';

      try {
        const res = await api('/api/feed/add', {
          method: 'POST',
          body: JSON.stringify({
            targetUrl: rawUrl,
            url: rawUrl,
            alias,
            platform: 'calendar',
          }),
        });

        if (calendarUrlInput) calendarUrlInput.value = '';
        if (calendarCustomAlias) calendarCustomAlias.value = '';
        if (calendarBuilderStatus) {
          calendarBuilderStatus.className = 'status-msg success';
          calendarBuilderStatus.innerHTML = `✓ Calendar feed generated! <br><code style="font-size:12px;word-break:break-all;">${escapeHtml(res.rssUrl || '')}</code>`;
          calendarBuilderStatus.style.display = 'block';
        }

        showToast('Calendar feed added!');
        loadFeeds();
      } catch (err) {
        if (calendarBuilderStatus) {
          calendarBuilderStatus.className = 'status-msg error';
          calendarBuilderStatus.textContent = err.message;
          calendarBuilderStatus.style.display = 'block';
        }
      } finally {
        btn.disabled = false;
        spanText.style.display = 'inline';
        spinner.style.display = 'none';
      }
    });
  }

  // ── Reddit Builder Logic ──────────────────────────────────────────────────
  redditTabs.forEach((tab) => {
    tab.addEventListener('click', () => {
      redditTabs.forEach((t) => t.classList.remove('active'));
      redditViews.forEach((v) => v.style.display = 'none');

      tab.classList.add('active');
      const targetView = document.getElementById(`reddit-view-${tab.dataset.rtype}`);
      if (targetView) targetView.style.display = 'block';
    });
  });

  // Pills toggle helper
  function setupPills(pills, onChange) {
    pills.forEach((p) => {
      p.addEventListener('click', () => {
        pills.forEach((item) => item.classList.remove('active'));
        p.classList.add('active');
        if (onChange) onChange(p);
      });
    });
  }

  setupPills(redditSubSortPills, (active) => {
    const isTop = active.dataset.sort === 'top';
    redditSubTimeGroup.style.display = isTop ? 'block' : 'none';
  });

  setupPills(redditSubTimePills);

  setupPills(redditSearchSortPills, (active) => {
    const needsTime = active.dataset.sort === 'top' || active.dataset.sort === 'relevance';
    redditSearchTimeGroup.style.display = needsTime ? 'block' : 'none';
  });
  // Sync initial timeframe visibility with the default active search sort pill
  if (redditSearchTimeGroup) {
    const initialSearchSort = document.querySelector('#reddit-search-sort-pills .pill.active')?.dataset.sort || 'relevance';
    redditSearchTimeGroup.style.display = (initialSearchSort === 'top' || initialSearchSort === 'relevance') ? 'block' : 'none';
  }

  setupPills(redditSearchTimePills);
  setupPills(redditUserSortPills);

  btnSubmitReddit.addEventListener('click', async () => {
    redditStatus.style.display = 'none';

    // Find active tab
    const activeTab = document.querySelector('.reddit-tab.active');
    const rType = activeTab ? activeTab.dataset.rtype : 'subreddit';

    let targetUrl = '';
    let alias = document.getElementById('reddit-custom-alias').value.trim();
    let directExternalLink = document.getElementById('reddit-direct-link').checked;

    if (rType === 'subreddit') {
      const sub = document.getElementById('reddit-sub-name').value.trim().replace(/^r\//i, '');
      if (!sub) {
        alert('Please enter a subreddit name');
        return;
      }
      const sort = document.querySelector('#reddit-sub-sort-pills .pill.active')?.dataset.sort || 'hot';
      const time = document.querySelector('#reddit-sub-timeframe-pills .pill.active')?.dataset.time || 'day';

      targetUrl = `https://www.reddit.com/r/${encodeURIComponent(sub)}/${sort}/`;
      if (sort === 'top') {
        targetUrl += `?t=${time}`;
      }
      if (!alias) alias = `r/${sub}`;
    } else if (rType === 'search') {
      const rawSub = document.getElementById('reddit-search-sub').value.trim().replace(/^r\//i, '');
      const sub = rawSub && rawSub.toLowerCase() !== 'all' ? rawSub : '';
      const q = document.getElementById('reddit-search-query').value.trim();
      if (!q) {
        alert('Please enter a search query');
        return;
      }
      const sort = document.querySelector('#reddit-search-sort-pills .pill.active')?.dataset.sort || 'relevance';
      const needsTime = sort === 'top' || sort === 'relevance';
      const time = document.querySelector('#reddit-search-timeframe-pills .pill.active')?.dataset.time || 'all';
      const timeParam = needsTime ? `&t=${time}` : '';

      targetUrl = sub
        ? `https://www.reddit.com/r/${encodeURIComponent(sub)}/search/?q=${encodeURIComponent(q)}&restrict_sr=1&sort=${sort}${timeParam}`
        : `https://www.reddit.com/search/?q=${encodeURIComponent(q)}&sort=${sort}${timeParam}`;
      if (!alias) alias = sub ? `r/${sub}: ${q}` : `Search: ${q}`;
    } else if (rType === 'user') {
      const u = document.getElementById('reddit-user-name').value.trim().replace(/^(?:u|user)\//i, '');
      if (!u) {
        alert('Please enter a username');
        return;
      }
      const sort = document.querySelector('#reddit-user-sort-pills .pill.active')?.dataset.sort || 'new';
      targetUrl = `https://www.reddit.com/user/${encodeURIComponent(u)}/submitted/?sort=${sort}`;
      if (!alias) alias = `u/${u}`;
    } else {
      targetUrl = document.getElementById('reddit-direct-url').value.trim();
      if (!targetUrl) {
        alert('Please enter a Reddit URL');
        return;
      }
    }

    const flairRaw = rType === 'subreddit' ? document.getElementById('reddit-flair-input').value.trim() : '';
    const flairs = flairRaw ? flairRaw.split(',').map((s) => s.trim()).filter(Boolean) : [];

    const kwRaw = rType === 'subreddit' ? document.getElementById('reddit-keyword-input').value.trim() : '';
    const filterKeywords = kwRaw ? kwRaw.split(',').map((s) => s.trim()).filter(Boolean) : [];

    const btnText = btnSubmitReddit.querySelector('span:first-child');
    const spinner = btnSubmitReddit.querySelector('.spinner');
    btnSubmitReddit.disabled = true;
    btnText.style.display = 'none';
    spinner.style.display = 'inline-block';

    try {
      const res = await api('/api/feed/add', {
        method: 'POST',
        body: JSON.stringify({
          platform: 'reddit',
          targetUrl,
          alias,
          flairs,
          filterKeywords,
          directExternalLink,
        }),
      });

      redditStatus.className = 'status-msg success';
      redditStatus.innerHTML = `✓ Reddit Feed Created! <br><code style="font-size:12px;word-break:break-all;">${escapeHtml(res.rssUrl || '')}</code>`;
      redditStatus.style.display = 'block';

      showToast('Reddit feed created!');
      loadFeeds();
    } catch (err) {
      redditStatus.className = 'status-msg error';
      redditStatus.textContent = err.message;
      redditStatus.style.display = 'block';
    } finally {
      btnSubmitReddit.disabled = false;
      btnText.style.display = 'inline';
      spinner.style.display = 'none';
    }
  });

  // ── Custom Website Studio Logic ───────────────────────────────────────────
  function clearCustomReconfigureState() {
    reconfigureCustomTarget = null;
    if (customReconfigureBanner) customReconfigureBanner.style.display = 'none';
    const confirmText = btnConfirmCustom?.querySelector('span:first-child');
    if (confirmText) confirmText.textContent = 'Create RSS Feed';
  }

  function startCustomReconfigureUI(feed) {
    reconfigureCustomTarget = feed;
    if (customReconfigureBanner && customReconfigureLabel) {
      customReconfigureLabel.textContent = `⚙️ Reconfiguring: ${feed.alias || feed.username}`;
      customReconfigureBanner.style.display = 'flex';
    }
    const confirmText = btnConfirmCustom?.querySelector('span:first-child');
    if (confirmText) confirmText.textContent = 'Save Feed Setup';

    // Switch to Add Feed tab -> Custom Site mode
    document.querySelector('[data-tab="tab-add"]')?.click();
    document.querySelector('.mode-pill[data-mode="custom"]')?.click();

    customStepInteractive.style.display = 'none';
    customStepUrl.style.display = 'block';
    customStartStatus.style.display = 'none';
    if (customTargetUrl) {
      customTargetUrl.value = feed.fullUrl || feed.url || '';
      customTargetUrl.focus();
      customTargetUrl.select();
    }
    showToast('Edit the URL if needed, then tap Load Site to re-select articles.');
  }

  if (btnCancelCustomReconfigure) {
    btnCancelCustomReconfigure.addEventListener('click', () => {
      clearCustomReconfigureState();
      if (customTargetUrl) customTargetUrl.value = '';
      document.querySelector('[data-tab="tab-feeds"]')?.click();
    });
  }

  formCustomStart.addEventListener('submit', async (e) => {
    e.preventDefault();
    customStartStatus.style.display = 'none';

    const url = customTargetUrl.value.trim();
    if (!url) return;

    const btn = document.getElementById('btn-custom-start');
    const spanText = btn.querySelector('span:first-child');
    const spinner = btn.querySelector('.spinner');

    btn.disabled = true;
    spanText.style.display = 'none';
    spinner.style.display = 'inline-block';

    try {
      const res = await api('/api/custom-wizard/start', {
        method: 'POST',
        body: JSON.stringify({ url }),
      });

      activeWizardId = res.wizardId;

      // Render step B
      studioPageTitle.textContent = res.pageTitle || 'Custom Site';
      studioPageUrl.textContent = res.pageUrl;
      customFeedName.value = (reconfigureCustomTarget && reconfigureCustomTarget.alias) || res.pageTitle || '';
      studioScreenshot.src = res.screenshot;

      // Render candidates pills if any
      if (res.candidates && res.candidates.length > 0) {
        studioCandidatesList.innerHTML = res.candidates.map((c) => {
          return `<button type="button" class="candidate-pill" data-sel="${escapeHtml(c.selector)}">${escapeHtml(c.selector)} (${c.count})</button>`;
        }).join('');
        studioCandidatesRow.style.display = 'flex';

        studioCandidatesList.querySelectorAll('.candidate-pill').forEach((pill) => {
          pill.addEventListener('click', () => {
            selectCustomSelector(pill.dataset.sel);
          });
        });
      } else {
        studioCandidatesRow.style.display = 'none';
      }

      customStepUrl.style.display = 'none';
      customStepInteractive.style.display = 'flex';
      selectionDrawer.style.display = 'none';
      touchMarker.style.display = 'none';

      showToast('Page loaded! Tap an element to select it.');
    } catch (err) {
      customStartStatus.className = 'status-msg error';
      customStartStatus.textContent = err.message;
      customStartStatus.style.display = 'block';
    } finally {
      btn.disabled = false;
      spanText.style.display = 'inline';
      spinner.style.display = 'none';
    }
  });

  // Handle tap on the visual screenshot
  studioScreenshot.addEventListener('click', async (e) => {
    if (!activeWizardId || wizardTapInFlight) return;

    const rect = studioScreenshot.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const clickX = e.clientX - rect.left;
    const clickY = e.clientY - rect.top;

    const percentX = Math.max(0, Math.min(1, clickX / rect.width));
    const percentY = Math.max(0, Math.min(1, clickY / rect.height));

    // Show touch marker ripple
    touchMarker.style.left = `${clickX}px`;
    touchMarker.style.top = `${clickY}px`;
    touchMarker.style.display = 'block';

    // Show loader
    wizardTapInFlight = true;
    studioLoaderText.textContent = 'Analyzing repeating element…';
    studioLoader.style.display = 'flex';

    try {
      const res = await api('/api/custom-wizard/click', {
        method: 'POST',
        body: JSON.stringify({
          wizardId: activeWizardId,
          percentX,
          percentY,
        }),
      });

      if (res.error) {
        showToast(res.error, 4000);
        return;
      }

      handleCustomSelectionResult(res);
    } catch (err) {
      showToast(`Selection error: ${err.message}`);
    } finally {
      wizardTapInFlight = false;
      studioLoader.style.display = 'none';
    }
  });

  async function selectCustomSelector(selector) {
    if (!activeWizardId || !selector) return;

    studioLoaderText.textContent = `Analyzing ${selector}…`;
    studioLoader.style.display = 'flex';

    try {
      const res = await api('/api/custom-wizard/click', {
        method: 'POST',
        body: JSON.stringify({
          wizardId: activeWizardId,
          selector,
        }),
      });

      if (res.error) {
        showToast(res.error, 4000);
        return;
      }

      handleCustomSelectionResult(res);
    } catch (err) {
      showToast(`Error: ${err.message}`);
    } finally {
      studioLoader.style.display = 'none';
    }
  }

  function handleCustomSelectionResult(res) {
    // Update screenshot with green highlights
    if (res.screenshot) {
      studioScreenshot.src = res.screenshot;
    }

    drawerMatchCount.textContent = `✓ ${res.count} Items Found`;
    drawerSelectorDisplay.textContent = res.selector;

    // Render preview list
    const items = res.items || [];
    drawerItemsPreview.innerHTML = items.slice(0, 8).map((item, i) => `
      <div class="preview-item">
        <div class="preview-item-title">${i + 1}. ${escapeHtml(item.title || '(No title)')}</div>
        <div class="preview-item-meta">
          <span>${typeof item.date === 'string' && item.date ? escapeHtml(item.date.slice(0, 10)) : 'No date'}</span>
          <span>${item.link ? '🔗 Has link' : ''}</span>
        </div>
      </div>
    `).join('');

    if (items.length > 8) {
      drawerItemsPreview.innerHTML += `
        <div style="text-align: center; font-size: 12px; color: var(--text-dim); padding: 4px;">
          + ${items.length - 8} more items
        </div>
      `;
    }

    selectionDrawer.style.display = 'block';
    showToast(`Found ${res.count} items! Review and confirm below.`);
  }

  btnScrollPage.addEventListener('click', async () => {
    if (!activeWizardId) return;

    btnScrollPage.disabled = true;
    studioLoaderText.textContent = 'Scrolling down to load more items…';
    studioLoader.style.display = 'flex';

    try {
      const res = await api('/api/custom-wizard/scroll', {
        method: 'POST',
        body: JSON.stringify({
          wizardId: activeWizardId,
          scrollCount: 2,
        }),
      });

      handleCustomSelectionResult(res);
      showToast('Scrolled page! Updated items count.');
    } catch (err) {
      showToast(`Scroll error: ${err.message}`);
    } finally {
      btnScrollPage.disabled = false;
      studioLoader.style.display = 'none';
    }
  });

  btnConfirmCustom.addEventListener('click', async () => {
    if (!activeWizardId) return;

    const feedName = customFeedName.value.trim();
    const isReconfiguring = Boolean(reconfigureCustomTarget);

    const btnText = btnConfirmCustom.querySelector('span:first-child');
    const spinner = btnConfirmCustom.querySelector('.spinner');

    btnConfirmCustom.disabled = true;
    btnText.style.display = 'none';
    spinner.style.display = 'inline-block';

    try {
      await api('/api/custom-wizard/confirm', {
        method: 'POST',
        body: JSON.stringify({
          wizardId: activeWizardId,
          feedName,
          reconfigureUsername: isReconfiguring ? reconfigureCustomTarget.username : undefined,
        }),
      });

      activeWizardId = null;
      clearCustomReconfigureState();

      // Reset studio view
      customStepInteractive.style.display = 'none';
      customStepUrl.style.display = 'block';
      customTargetUrl.value = '';

      showToast(isReconfiguring ? 'Custom feed setup updated!' : 'Custom feed created successfully!');

      // Switch to Feeds tab (its click handler reloads feeds)
      document.querySelector('[data-tab="tab-feeds"]')?.click();
    } catch (err) {
      showToast(`Failed to ${isReconfiguring ? 'update' : 'create'} feed: ${err.message}`);
    } finally {
      btnConfirmCustom.disabled = false;
      btnText.style.display = 'inline';
      spinner.style.display = 'none';
    }
  });

  btnCustomCancel.addEventListener('click', async () => {
    if (activeWizardId) {
      try {
        await api('/api/custom-wizard/cancel', {
          method: 'POST',
          body: JSON.stringify({ wizardId: activeWizardId }),
        });
      } catch (_) {}
    }
    activeWizardId = null;
    clearCustomReconfigureState();
    customStepInteractive.style.display = 'none';
    customStepUrl.style.display = 'block';
    showToast('Cancelled setup');
  });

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
