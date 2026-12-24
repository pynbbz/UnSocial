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
  let activeRemoteIgMode = 'posts';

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
  const configSections = document.querySelectorAll('#mode-ig-stories, #mode-reddit, #mode-telegram, #mode-calendar, #mode-custom');
  const quickSection = document.getElementById('mode-quick');
  const remoteUrlBadge = document.getElementById('remote-url-badge');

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
      if (customStepInteractive) customStepInteractive.style.display = 'none';
      if (customStepUrl) customStepUrl.style.display = 'none';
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

  // ── Unified Smart URL Detection & Contextual Config Panels ────────────────
  function detectAddUrlIntent(rawInput) {
    const trimmed = String(rawInput || '').trim();
    if (!trimmed) return null;
    const noTrail = trimmed.replace(/\/+$/, '');

    // 1. Facebook
    if (/^(?:https?:\/\/)?(?:(?:www|m|mobile)\.)?facebook\.com(?:\/|$)/i.test(noTrail)) {
      return { type: 'direct', platform: 'facebook', label: 'Facebook' };
    }

    // 2. Twitter / X
    if (/^(?:https?:\/\/)?(?:(?:www|mobile)\.)?(?:x|twitter)\.com(?:\/|$)/i.test(noTrail)) {
      return { type: 'direct', platform: 'twitter', label: 'Twitter / X' };
    }

    // 3. LinkedIn
    if (/^(?:https?:\/\/)?(?:www\.)?linkedin\.com(?:\/|$)/i.test(noTrail)) {
      return { type: 'direct', platform: 'linkedin', label: 'LinkedIn' };
    }

    // 4. Instagram Stories URL or shorthand
    const igStoriesUrl = noTrail.match(
      /^(?:https?:\/\/)?(?:(?:www|m)\.)?instagram\.com\/stories\/([a-zA-Z0-9._]+)(?:\/[0-9]+)?(?:[?#].*)?$/i
    );
    if (igStoriesUrl && !['highlights', 'tags', 'locations', 'login', 'accounts'].includes(igStoriesUrl[1].toLowerCase())) {
      return { type: 'instagram', mode: 'stories', username: igStoriesUrl[1], label: 'Instagram Stories' };
    }
    const igStoriesPrefix = noTrail.match(/^(?:ig-?stories|stories)\s*:\s*@?([a-zA-Z0-9._]{1,30})$/i);
    if (igStoriesPrefix) {
      return { type: 'instagram', mode: 'stories', username: igStoriesPrefix[1], label: 'Instagram Stories' };
    }
    const igStoriesSuffix = noTrail.match(/^@([a-zA-Z0-9._]{1,30})\/stories$/i);
    if (igStoriesSuffix) {
      return { type: 'instagram', mode: 'stories', username: igStoriesSuffix[1], label: 'Instagram Stories' };
    }

    // 5. Instagram Profile URL
    const igProfileUrl = noTrail.match(
      /^(?:https?:\/\/)?(?:(?:www|m)\.)?instagram\.com\/([a-zA-Z0-9._]+)(?:[/?#].*)?$/i
    );
    if (igProfileUrl && !['stories', 'explore', 'direct', 'accounts', 'reels', 'p', 'reel', 'tv'].includes(igProfileUrl[1].toLowerCase())) {
      return { type: 'instagram', mode: 'posts', username: igProfileUrl[1], label: 'Instagram' };
    }
    if (/^(?:https?:\/\/)?(?:(?:www|m)\.)?instagram\.com\/?$/i.test(noTrail)) {
      return { type: 'instagram', mode: 'posts', username: '', label: 'Instagram' };
    }

    // 6. .txt changelog URL
    if (/^https?:\/\/[^?#]+\.txt(?:[?#].*)?$/i.test(trimmed)) {
      return { type: 'direct', platform: 'txt', label: 'Text Changelog' };
    }

    // 7. Telegram URL or shorthand
    if (
      /^(?:https?:\/\/)?(?:www\.)?(?:t\.me|telegram\.me|telegram\.dog|web\.telegram\.org)(?:\/|#|$)/i.test(noTrail) ||
      /^tg:/i.test(noTrail)
    ) {
      return { type: 'telegram', label: 'Telegram' };
    }

    // 8. Reddit URL or shorthand
    if (
      /^(?:https?:\/\/)?(?:[a-zA-Z0-9-]+\.)?reddit\.com(?:\/|$)/i.test(noTrail) ||
      /^\/?(?:r|u|user)\/[a-zA-Z0-9_+]*/i.test(noTrail)
    ) {
      return { type: 'reddit', label: 'Reddit' };
    }

    // 9. Calendar URL (.ics, webcal://, Google Calendar, Outlook Calendar)
    if (
      /^webcals?:\/\//i.test(trimmed) ||
      /^calendar:/i.test(trimmed) ||
      /\.ics(?:[?#].*)?$/i.test(trimmed) ||
      /^(?:https?:\/\/)?calendar\.google\.com(?:\/|$)/i.test(noTrail) ||
      /^(?:https?:\/\/)?outlook\.(?:live|office365|office)\.com\/owa\/calendar(?:\/|$)/i.test(noTrail) ||
      /@(?:group(?:\.v)?|import)\.calendar\.google\.com$/i.test(noTrail)
    ) {
      return { type: 'calendar', label: 'Calendar' };
    }

    // 10. Bare @username or username -> Instagram
    const bare = noTrail.replace(/^@/, '');
    if (/^[a-zA-Z0-9._]{1,30}$/.test(bare) && !bare.includes('..') && !/^[a-zA-Z0-9-]+\.(?:com|org|net|io|co|dev|app|ai|gov|edu|me|tv|gg|news|blog)$/i.test(bare)) {
      return { type: 'instagram', mode: 'posts', username: bare, label: 'Instagram' };
    }

    // 11. Any other website URL -> Custom Website
    if (/^https?:\/\/.+/i.test(trimmed) || /^[a-zA-Z0-9][-a-zA-Z0-9]*\.[a-zA-Z]{2,}(?:\/.*)?$/i.test(trimmed)) {
      return { type: 'custom', label: 'Custom Website' };
    }

    return null;
  }

  function updateRemoteUrlBadge() {
    if (!remoteUrlBadge || !quickUrlInput) return;
    const intent = detectAddUrlIntent(quickUrlInput.value);
    if (!intent) {
      remoteUrlBadge.style.display = 'none';
      remoteUrlBadge.textContent = '';
      remoteUrlBadge.removeAttribute('data-kind');
      return;
    }
    const kind = intent.type === 'direct' ? intent.platform : intent.type;
    remoteUrlBadge.textContent = intent.label;
    remoteUrlBadge.setAttribute('data-kind', kind);
    remoteUrlBadge.style.display = 'inline-block';
  }

  function closeConfigPanels({ keepQuickStatus = false } = {}) {
    configSections.forEach((s) => { s.style.display = 'none'; });
    if (quickSection) quickSection.style.display = 'block';
    if (!keepQuickStatus && quickAddStatus) quickAddStatus.style.display = 'none';
  }

  function showConfigPanel(sectionId, { hideQuick = false } = {}) {
    configSections.forEach((s) => {
      s.style.display = s.id === sectionId ? 'block' : 'none';
    });
    if (quickSection) quickSection.style.display = hideQuick ? 'none' : 'block';
  }

  document.querySelectorAll('.btn-close-config').forEach((btn) => {
    btn.addEventListener('click', () => {
      closeConfigPanels();
      quickUrlInput?.focus();
    });
  });

  if (quickUrlInput) {
    quickUrlInput.addEventListener('input', updateRemoteUrlBadge);
  }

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
                <div class="feed-alias-row">
                  <div class="feed-alias" title="${escapeHtml(alias)}">${escapeHtml(alias)}</div>
                  <button type="button" class="btn-card-icon btn-rename-feed" data-feedid="${escapeHtml(feedIdentity)}" data-domid="${escapeHtml(domId)}" title="Rename feed" aria-label="Rename feed">
                    <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                      <path d="M12 20h9"/>
                      <path d="M16.5 3.5a2.1 2.1 0 1 1 3 3L7 19l-4 1 1-4 12.5-12.5z"/>
                    </svg>
                  </button>
                </div>
                <div class="feed-handle">${plat === 'reddit' ? 'r/' : (plat === 'custom' || plat === 'calendar' || plat === 'txt') ? '' : '@'}${escapeHtml(usernameStr)}</div>
              </div>
            </div>
            <button type="button" class="btn-card-icon btn-delete-feed" data-username="${escapeHtml(usernameStr)}" data-platform="${escapeHtml(plat)}" data-alias="${escapeHtml(alias)}" title="Delete feed from UnSocial" aria-label="Delete feed">
              <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <polyline points="3 6 5 6 21 6"/>
                <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/>
                <path d="M10 11v6"/>
                <path d="M14 11v6"/>
                <path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/>
              </svg>
            </button>
          </div>

          <div class="feed-url-row">
            <span class="feed-url-icon">🔗</span>
            <code class="feed-url-code" title="${escapeHtml(feed.rssUrl || '')}">${escapeHtml(feed.rssUrl || '')}</code>
            <button type="button" class="btn-copy-inline btn-copy-feed" data-url="${escapeHtml(feed.rssUrl || '')}" title="Copy RSS URL" aria-label="Copy RSS URL">
              <svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <rect x="9" y="9" width="13" height="13" rx="2" ry="2"/>
                <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>
              </svg>
              <span class="copy-label">Copy</span>
            </button>
          </div>

          <div class="feed-item-meta">
            <span class="badge ${count > 0 ? 'badge-success' : ''}">${count} ${plat === 'calendar' ? 'events' : (plat === 'instagram-stories' ? 'stories' : 'items')}</span>
            <span>Checked: ${escapeHtml(lastChecked)}</span>
            <span>Type: ${escapeHtml(plat === 'instagram-stories' ? 'IG Stories (Anonymous)' : plat)}</span>
            ${customStatusMeta}
            ${feed.filterKeywords && feed.filterKeywords.length > 0 ? `<span class="badge-filter" title="Excluded keywords: ${escapeHtml(currentKeywords)}">Filtered (${feed.filterKeywords.length})</span>` : ''}
          </div>
        </div>
      `;
    }).join('');

    // Attach card event listeners
    attachFeedCardActions();
  }

  function copyTextToClipboard(text) {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      return navigator.clipboard.writeText(text);
    }
    return new Promise((resolve, reject) => {
      try {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.setAttribute('readonly', '');
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        const ok = document.execCommand('copy');
        document.body.removeChild(ta);
        if (ok) resolve();
        else reject(new Error('execCommand copy failed'));
      } catch (err) {
        reject(err);
      }
    });
  }

  function attachFeedCardActions() {
    // 1. Copy RSS actions (inline on right of URL)
    feedsListContainer.querySelectorAll('.btn-copy-feed').forEach((btn) => {
      btn.addEventListener('click', () => {
        const url = btn.dataset.url;
        if (!url) return;
        copyTextToClipboard(url).then(() => {
          showToast('Copied RSS URL to clipboard!');
          btn.classList.add('is-copied');
          const label = btn.querySelector('.copy-label');
          if (label) label.textContent = 'Copied';
          setTimeout(() => {
            btn.classList.remove('is-copied');
            if (label) label.textContent = 'Copy';
          }, 1500);
        }).catch(() => {
          prompt('Copy RSS URL:', url);
        });
      });
    });

    // 2. Delete Feed actions (top right inside card)
    feedsListContainer.querySelectorAll('.btn-delete-feed').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const username = btn.dataset.username;
        const platform = btn.dataset.platform;
        const alias = btn.dataset.alias || username;
        if (!confirm(`Remove "${alias}" from UnSocial?`)) return;

        btn.disabled = true;
        try {
          const res = await api('/api/feed/delete', {
            method: 'POST',
            body: JSON.stringify({ username, platform }),
          });
          if (editingFeedId === `${platform}:${username}`) {
            editingFeedId = null;
          }
          showToast(`Removed ${alias}`);
          if (res && Array.isArray(res.feeds)) {
            cachedFeeds = res.feeds;
            feedsCountBadge.textContent = cachedFeeds.length;
            renderFeedsList();
          } else {
            await loadFeeds();
          }
        } catch (err) {
          showToast(`Delete failed: ${err.message}`);
          btn.disabled = false;
        }
      });
    });

    // 3. Rename Feed actions (open editing mode)
    feedsListContainer.querySelectorAll('.btn-rename-feed').forEach((btn) => {
      btn.addEventListener('click', () => {
        const feedId = btn.dataset.feedid;
        const domId = btn.dataset.domid;
        editingFeedId = feedId;
        renderFeedsList();
        const input = document.getElementById(`rename-input-${domId}`);
        if (input) {
          input.focus();
          input.select();
        }
      });
    });

    // 4. Editing card actions (Save / Cancel for Rename)
    const editingCard = feedsListContainer.querySelector('.feed-item-card.is-editing');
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

  // ── Unified URL Entry & Smart Routing ─────────────────────────────────────
  function setActivePillValue(pills, attr, value) {
    if (!value) return;
    let matched = false;
    pills.forEach((p) => {
      const isMatch = p.dataset[attr] === value;
      p.classList.toggle('active', isMatch);
      if (isMatch) matched = true;
    });
    if (!matched && pills.length > 0) {
      pills[0].classList.add('active');
    }
  }

  function switchRemoteRedditTab(rtype) {
    redditTabs.forEach((t) => t.classList.toggle('active', t.dataset.rtype === rtype));
    redditViews.forEach((v) => {
      v.style.display = v.id === `reddit-view-${rtype}` ? 'block' : 'none';
    });
  }

  function openRemoteRedditBuilder(rawUrl) {
    redditStatus.style.display = 'none';
    document.getElementById('reddit-sub-name').value = '';
    document.getElementById('reddit-flair-input').value = '';
    document.getElementById('reddit-keyword-input').value = '';
    document.getElementById('reddit-search-sub').value = '';
    document.getElementById('reddit-search-query').value = '';
    document.getElementById('reddit-user-name').value = '';
    document.getElementById('reddit-direct-url').value = '';
    document.getElementById('reddit-custom-alias').value = '';
    document.getElementById('reddit-direct-link').checked = false;
    setActivePillValue(redditSubSortPills, 'sort', 'hot');
    setActivePillValue(redditSubTimePills, 'time', 'day');
    if (redditSubTimeGroup) redditSubTimeGroup.style.display = 'none';
    setActivePillValue(redditSearchSortPills, 'sort', 'relevance');
    setActivePillValue(redditSearchTimePills, 'time', 'all');
    if (redditSearchTimeGroup) redditSearchTimeGroup.style.display = 'block';
    setActivePillValue(redditUserSortPills, 'sort', 'new');

    const clean = String(rawUrl || '').trim().replace(/\.rss(?=[?#]|$)/i, '');
    let fullUrl = clean;
    if (!/^https?:\/\//i.test(fullUrl)) {
      if (/^\/?(?:r|u|user)\//i.test(fullUrl)) {
        fullUrl = 'https://www.reddit.com/' + fullUrl.replace(/^\/+/, '');
      } else {
        fullUrl = 'https://' + fullUrl;
      }
    }

    try {
      const u = new URL(fullUrl);
      const searchMatch = u.pathname.match(/(?:\/r\/([a-zA-Z0-9_+]+))?\/search\/?/i);
      const userMatch = u.pathname.match(/\/(?:u|user)\/([a-zA-Z0-9_-]+)/i);
      const subMatch = u.pathname.match(/\/r\/([a-zA-Z0-9_+]+)(?:\/(hot|top|new|rising))?/i);

      if (searchMatch) {
        switchRemoteRedditTab('search');
        const sub = searchMatch[1] || '';
        document.getElementById('reddit-search-sub').value = sub && sub.toLowerCase() !== 'all' ? sub : '';
        document.getElementById('reddit-search-query').value = u.searchParams.get('q') || '';
        const sort = (u.searchParams.get('sort') || 'relevance').toLowerCase();
        setActivePillValue(redditSearchSortPills, 'sort', sort);
        const needsTime = sort === 'top' || sort === 'relevance';
        if (redditSearchTimeGroup) redditSearchTimeGroup.style.display = needsTime ? 'block' : 'none';
        const t = (u.searchParams.get('t') || 'all').toLowerCase();
        setActivePillValue(redditSearchTimePills, 'time', t);
      } else if (userMatch) {
        switchRemoteRedditTab('user');
        document.getElementById('reddit-user-name').value = userMatch[1];
        const sort = (u.searchParams.get('sort') || 'new').toLowerCase();
        setActivePillValue(redditUserSortPills, 'sort', sort);
      } else if (subMatch) {
        switchRemoteRedditTab('subreddit');
        document.getElementById('reddit-sub-name').value = subMatch[1];
        const sort = (subMatch[2] || 'hot').toLowerCase();
        setActivePillValue(redditSubSortPills, 'sort', sort);
        if (redditSubTimeGroup) redditSubTimeGroup.style.display = sort === 'top' ? 'block' : 'none';
        const t = (u.searchParams.get('t') || 'day').toLowerCase();
        setActivePillValue(redditSubTimePills, 'time', t);
      } else {
        switchRemoteRedditTab('direct');
        document.getElementById('reddit-direct-url').value = fullUrl;
      }
    } catch (_) {
      switchRemoteRedditTab('direct');
      document.getElementById('reddit-direct-url').value = rawUrl;
    }

    showConfigPanel('mode-reddit');
  }

  function extractCleanInstagramHandle(raw) {
    const s = String(raw || '').trim().replace(/\/+$/, '');
    if (!s) return '';
    const storiesMatch = s.match(/^(?:https?:\/\/)?(?:(?:www|m)\.)?instagram\.com\/stories\/([a-zA-Z0-9._]+)/i);
    if (storiesMatch) return storiesMatch[1];
    const profileMatch = s.match(/^(?:https?:\/\/)?(?:(?:www|m)\.)?instagram\.com\/([a-zA-Z0-9._]+)/i);
    if (profileMatch) return profileMatch[1];
    const prefixMatch = s.match(/^(?:ig-?stories|stories)\s*:\s*@?([a-zA-Z0-9._]+)/i);
    if (prefixMatch) return prefixMatch[1];
    const suffixMatch = s.match(/^@?([a-zA-Z0-9._]+)\/stories$/i);
    if (suffixMatch) return suffixMatch[1];
    return s.replace(/^@+/, '');
  }

  function setRemoteIgMode(mode) {
    activeRemoteIgMode = ['posts', 'stories', 'both'].includes(mode) ? mode : 'posts';
    document.querySelectorAll('#remote-ig-mode-group .ig-mode-card').forEach((card) => {
      const active = card.dataset.igMode === activeRemoteIgMode;
      card.classList.toggle('active', active);
      card.setAttribute('aria-pressed', active ? 'true' : 'false');
    });
    const hint = document.getElementById('remote-ig-stories-hint');
    if (hint) {
      hint.style.display = (activeRemoteIgMode === 'stories' || activeRemoteIgMode === 'both') ? 'block' : 'none';
    }
    const aliasInput = document.getElementById('remote-ig-stories-alias');
    if (aliasInput) {
      if (activeRemoteIgMode === 'stories') aliasInput.placeholder = 'Leave blank for "username (Stories)"';
      else if (activeRemoteIgMode === 'both') aliasInput.placeholder = 'Optional base name (stories adds " (Stories)")';
      else aliasInput.placeholder = 'Leave blank for default name';
    }
    const submitLabel = document.querySelector('#btn-submit-ig-stories span:first-child');
    if (submitLabel) {
      if (activeRemoteIgMode === 'stories') submitLabel.textContent = 'Add Stories Feed';
      else if (activeRemoteIgMode === 'both') submitLabel.textContent = 'Add Posts & Stories';
      else submitLabel.textContent = 'Add Posts Feed';
    }
  }

  document.querySelectorAll('#remote-ig-mode-group .ig-mode-card').forEach((card) => {
    card.addEventListener('click', () => setRemoteIgMode(card.dataset.igMode));
  });

  function openRemoteInstagramBuilder(username, initialMode = 'posts') {
    const userInput = document.getElementById('remote-ig-stories-username');
    const aliasInput = document.getElementById('remote-ig-stories-alias');
    const statusEl = document.getElementById('ig-stories-builder-status');
    if (statusEl) statusEl.style.display = 'none';
    if (userInput) userInput.value = username ? `@${String(username).replace(/^@+/, '')}` : '';
    if (aliasInput) aliasInput.value = '';
    setRemoteIgMode(initialMode || 'posts');
    showConfigPanel('mode-ig-stories');
  }

  function openRemoteTelegramBuilder(rawUrl) {
    const urlInput = document.getElementById('remote-telegram-url');
    const aliasInput = document.getElementById('remote-telegram-alias');
    const statusEl = document.getElementById('telegram-builder-status');
    const badgeEl = document.getElementById('remote-telegram-type-badge');
    if (statusEl) statusEl.style.display = 'none';
    if (urlInput) urlInput.value = rawUrl || '';
    if (aliasInput) aliasInput.value = '';
    const isPrivate = /\/c\/|\/\+|joinchat\/|#-/i.test(rawUrl || '');
    if (badgeEl) {
      badgeEl.textContent = isPrivate ? 'Private' : 'Public';
    }
    showConfigPanel('mode-telegram');
  }

  function openRemoteCalendarBuilder(rawUrl) {
    const urlInput = document.getElementById('remote-calendar-url');
    const aliasInput = document.getElementById('remote-calendar-alias');
    const statusEl = document.getElementById('calendar-builder-status');
    if (statusEl) statusEl.style.display = 'none';
    if (urlInput) urlInput.value = String(rawUrl || '').replace(/^calendar:/i, '').trim();
    if (aliasInput) aliasInput.value = '';
    showConfigPanel('mode-calendar');
  }

  async function startCustomWizardForUrl(url) {
    customStartStatus.style.display = 'none';
    if (customTargetUrl) customTargetUrl.value = url;

    const quickBtn = document.getElementById('btn-quick-add');
    const quickText = quickBtn?.querySelector('span:first-child');
    const quickSpinner = quickBtn?.querySelector('.spinner');
    const startBtn = document.getElementById('btn-custom-start');
    const startText = startBtn?.querySelector('span:first-child');
    const startSpinner = startBtn?.querySelector('.spinner');

    if (quickBtn) quickBtn.disabled = true;
    if (quickText) quickText.style.display = 'none';
    if (quickSpinner) quickSpinner.style.display = 'inline-block';
    if (startBtn) startBtn.disabled = true;
    if (startText) startText.style.display = 'none';
    if (startSpinner) startSpinner.style.display = 'inline-block';

    try {
      const res = await api('/api/custom-wizard/start', {
        method: 'POST',
        body: JSON.stringify({ url }),
      });

      activeWizardId = res.wizardId;

      studioPageTitle.textContent = res.pageTitle || 'Custom Site';
      studioPageUrl.textContent = res.pageUrl;
      customFeedName.value = res.pageTitle || '';
      studioScreenshot.src = res.screenshot;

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
      showConfigPanel('mode-custom', { hideQuick: true });

      showToast('Page loaded! Tap an element to select it.');
    } catch (err) {
      showConfigPanel('mode-custom');
      customStepInteractive.style.display = 'none';
      customStepUrl.style.display = 'block';
      customStartStatus.className = 'status-msg error';
      customStartStatus.textContent = err.message;
      customStartStatus.style.display = 'block';
    } finally {
      if (quickBtn) quickBtn.disabled = false;
      if (quickText) quickText.style.display = 'inline';
      if (quickSpinner) quickSpinner.style.display = 'none';
      if (startBtn) startBtn.disabled = false;
      if (startText) startText.style.display = 'inline';
      if (startSpinner) startSpinner.style.display = 'none';
    }
  }

  formQuickAdd.addEventListener('submit', async (e) => {
    e.preventDefault();
    quickAddStatus.style.display = 'none';

    const rawUrl = quickUrlInput.value.trim();
    if (!rawUrl) return;

    const intent = detectAddUrlIntent(rawUrl);
    if (intent) {
      if (intent.type === 'instagram') {
        openRemoteInstagramBuilder(intent.username, intent.mode);
        return;
      }
      if (intent.type === 'reddit') {
        openRemoteRedditBuilder(rawUrl);
        return;
      }
      if (intent.type === 'telegram') {
        openRemoteTelegramBuilder(rawUrl);
        return;
      }
      if (intent.type === 'calendar') {
        openRemoteCalendarBuilder(rawUrl);
        return;
      }
      if (intent.type === 'custom') {
        const normalizedUrl = /^https?:\/\//i.test(rawUrl) ? rawUrl : `https://${rawUrl}`;
        await startCustomWizardForUrl(normalizedUrl);
        return;
      }
    }

    // Direct URLs (Twitter/X, Facebook, LinkedIn, .txt, etc.)
    closeConfigPanels();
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
      updateRemoteUrlBadge();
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

  // ── Unified Instagram Builder Logic (Posts, Stories, or Both) ─────────────
  const formIgStoriesAdd = document.getElementById('form-ig-stories-add');
  const igStoriesUserInput = document.getElementById('remote-ig-stories-username');
  const igStoriesAliasInput = document.getElementById('remote-ig-stories-alias');
  const igStoriesBuilderStatus = document.getElementById('ig-stories-builder-status');

  if (formIgStoriesAdd) {
    formIgStoriesAdd.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (igStoriesBuilderStatus) igStoriesBuilderStatus.style.display = 'none';

      const rawUser = igStoriesUserInput ? igStoriesUserInput.value.trim() : '';
      const cleanUser = extractCleanInstagramHandle(rawUser);
      const alias = igStoriesAliasInput ? igStoriesAliasInput.value.trim() : '';
      if (!cleanUser) return;

      const mode = activeRemoteIgMode;
      const btn = document.getElementById('btn-submit-ig-stories');
      const spanText = btn.querySelector('span:first-child');
      const spinner = btn.querySelector('.spinner');

      btn.disabled = true;
      spanText.style.display = 'none';
      spinner.style.display = 'inline-block';

      try {
        if (mode === 'posts') {
          const res = await api('/api/feed/add', {
            method: 'POST',
            body: JSON.stringify({
              targetUrl: `https://www.instagram.com/${cleanUser}/`,
              alias: alias || undefined,
            }),
          });
          quickUrlInput.value = '';
          updateRemoteUrlBadge();
          closeConfigPanels({ keepQuickStatus: true });
          quickAddStatus.className = 'status-msg success';
          quickAddStatus.innerHTML = `✓ Instagram Posts feed added!<br><code style="font-size:12px;word-break:break-all;">${escapeHtml(res.rssUrl || '')}</code>`;
          quickAddStatus.style.display = 'block';
          showToast('Instagram Posts feed added!');
          loadFeeds();
        } else if (mode === 'stories') {
          const res = await api('/api/feed/add', {
            method: 'POST',
            body: JSON.stringify({
              platform: 'instagram-stories',
              username: cleanUser,
              alias: alias || undefined,
            }),
          });
          quickUrlInput.value = '';
          updateRemoteUrlBadge();
          closeConfigPanels({ keepQuickStatus: true });
          quickAddStatus.className = 'status-msg success';
          quickAddStatus.innerHTML = `✓ Instagram Stories feed added!<br><code style="font-size:12px;word-break:break-all;">${escapeHtml(res.rssUrl || '')}</code>`;
          quickAddStatus.style.display = 'block';
          showToast('Instagram Stories feed added!');
          loadFeeds();
        } else {
          const urls = [];
          const errors = [];
          try {
            const pRes = await api('/api/feed/add', {
              method: 'POST',
              body: JSON.stringify({
                targetUrl: `https://www.instagram.com/${cleanUser}/`,
                alias: alias || undefined,
              }),
            });
            if (pRes?.rssUrl) urls.push(`Posts: ${pRes.rssUrl}`);
          } catch (err) {
            errors.push(`Posts: ${err.message}`);
          }
          try {
            const sRes = await api('/api/feed/add', {
              method: 'POST',
              body: JSON.stringify({
                platform: 'instagram-stories',
                username: cleanUser,
                alias: alias ? `${alias} (Stories)` : undefined,
              }),
            });
            if (sRes?.rssUrl) urls.push(`Stories: ${sRes.rssUrl}`);
          } catch (err) {
            errors.push(`Stories: ${err.message}`);
          }

          loadFeeds();
          if (urls.length > 0 && errors.length === 0) {
            quickUrlInput.value = '';
            updateRemoteUrlBadge();
            closeConfigPanels({ keepQuickStatus: true });
            quickAddStatus.className = 'status-msg success';
            quickAddStatus.innerHTML = `✓ Added Posts &amp; Stories feeds!<br>${urls.map((u) => `<code style="font-size:12px;word-break:break-all;display:block;margin-top:4px;">${escapeHtml(u)}</code>`).join('')}`;
            quickAddStatus.style.display = 'block';
            showToast('Instagram Posts & Stories feeds added!');
          } else if (urls.length > 0) {
            if (igStoriesBuilderStatus) {
              igStoriesBuilderStatus.className = 'status-msg error';
              igStoriesBuilderStatus.textContent = `Partially added. Failed — ${errors.join('; ')}`;
              igStoriesBuilderStatus.style.display = 'block';
            }
            showToast('One feed added, one failed');
          } else {
            throw new Error(errors.join(' | ') || 'Failed to add Instagram feeds');
          }
        }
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

  // ── Telegram Builder Logic ────────────────────────────────────────────────
  const formTelegramAdd = document.getElementById('form-telegram-add');
  const telegramUrlInput = document.getElementById('remote-telegram-url');
  const telegramAliasInput = document.getElementById('remote-telegram-alias');
  const telegramBuilderStatus = document.getElementById('telegram-builder-status');

  if (formTelegramAdd) {
    formTelegramAdd.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (telegramBuilderStatus) telegramBuilderStatus.style.display = 'none';

      const rawUrl = telegramUrlInput ? telegramUrlInput.value.trim() : '';
      const alias = telegramAliasInput ? telegramAliasInput.value.trim() : '';
      if (!rawUrl) return;

      const btn = document.getElementById('btn-submit-telegram');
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
            alias: alias || undefined,
          }),
        });

        quickUrlInput.value = '';
        updateRemoteUrlBadge();
        closeConfigPanels({ keepQuickStatus: true });
        quickAddStatus.className = 'status-msg success';
        quickAddStatus.innerHTML = `✓ Telegram feed added!<br><code style="font-size:12px;word-break:break-all;">${escapeHtml(res.rssUrl || '')}</code>`;
        quickAddStatus.style.display = 'block';

        showToast('Telegram feed added!');
        loadFeeds();
      } catch (err) {
        if (telegramBuilderStatus) {
          telegramBuilderStatus.className = 'status-msg error';
          telegramBuilderStatus.textContent = err.message;
          telegramBuilderStatus.style.display = 'block';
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

        quickUrlInput.value = '';
        updateRemoteUrlBadge();
        closeConfigPanels({ keepQuickStatus: true });
        quickAddStatus.className = 'status-msg success';
        quickAddStatus.innerHTML = `✓ Calendar feed added!<br><code style="font-size:12px;word-break:break-all;">${escapeHtml(res.rssUrl || '')}</code>`;
        quickAddStatus.style.display = 'block';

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
      switchRemoteRedditTab(tab.dataset.rtype);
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

      quickUrlInput.value = '';
      updateRemoteUrlBadge();
      closeConfigPanels({ keepQuickStatus: true });
      quickAddStatus.className = 'status-msg success';
      quickAddStatus.innerHTML = `✓ Reddit Feed Created!<br><code style="font-size:12px;word-break:break-all;">${escapeHtml(res.rssUrl || '')}</code>`;
      quickAddStatus.style.display = 'block';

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
  formCustomStart.addEventListener('submit', async (e) => {
    e.preventDefault();
    const url = customTargetUrl.value.trim();
    if (!url) return;
    await startCustomWizardForUrl(url);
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
        }),
      });

      activeWizardId = null;

      // Reset studio view and return to unified URL bar
      customStepInteractive.style.display = 'none';
      customStepUrl.style.display = 'none';
      customTargetUrl.value = '';
      quickUrlInput.value = '';
      updateRemoteUrlBadge();
      closeConfigPanels();

      showToast('Custom feed created successfully!');

      // Switch to Feeds tab (its click handler reloads feeds)
      document.querySelector('[data-tab="tab-feeds"]')?.click();
    } catch (err) {
      showToast(`Failed to create feed: ${err.message}`);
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
    customStepInteractive.style.display = 'none';
    customStepUrl.style.display = 'none';
    closeConfigPanels();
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
