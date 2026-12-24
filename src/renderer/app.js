// ── DOM References ──────────────────────────────────────────────────────

const $ = (sel) => document.querySelector(sel);

// Platform status badges (clickable for login/logout)
const igStatusEl = $('#ig-login-status');
const twStatusEl = $('#tw-login-status');
const fbStatusEl = $('#fb-login-status');
const liStatusEl = $('#li-login-status');
const rdStatusEl = $('#rd-login-status');
const tgStatusEl = $('#tg-login-status');

const inputUrl = $('#input-url');
const btnAdd = $('#btn-add');
const addError = $('#add-error');
const feedsList = $('#feeds-list');
const feedTabsBar = $('#feed-tabs-bar');
const feedTabs = $('#feed-tabs');
const feedSearchInput = $('#feed-search-input');
const btnClearSearch = $('#btn-clear-search');
const feedCount = $('#feed-count');
const btnRefreshAll = $('#btn-refresh-all');
const btnCopyOpml = $('#btn-copy-opml');
const btnBlurToggle = $('#btn-blur-toggle');
let urlsBlurred = false;
let feedSearchQuery = '';


// Tunnel elements
const tunnelStatusBadge = $('#tunnel-status-badge');
const tunnelStatusText = $('#tunnel-status-text');
const btnTunnelToggle = $('#btn-tunnel-toggle');
const btnTunnelSetup = $('#btn-tunnel-setup');
const logoLink = $('#logo-link');
const tunnelWizard = $('#tunnel-setup-wizard');
const btnCfLogin = $('#btn-cf-login');
const btnCfCreate = $('#btn-cf-create');
const btnCfDns = $('#btn-cf-dns');
const linkCloudflared = $('#link-cloudflared');

// Provider switcher
const providerButtons = document.querySelectorAll('.tunnel-provider-option');
const wizardProviderSections = document.querySelectorAll('.wizard-provider-steps');
let tunnelProvider = 'cloudflare';

// Tailscale wizard elements
const btnTsLogin = $('#btn-ts-login');
const btnTsVerify = $('#btn-ts-verify');
const linkTailscale = $('#link-tailscale');
const linkTailscaleFunnel = $('#link-tailscale-funnel');

// Public Access overlay elements
const btnPublicAccess = $('#btn-public-access');
const publicAccessOverlay = $('#public-access-overlay');
const btnCloseOverlay = $('#btn-close-overlay');
let publicAccessOpen = false;
let currentTunnelStatus = 'stopped';

// Notification elements
const btnBell = $('#btn-bell');
const bellBadge = $('#bell-badge');
const notifPanel = $('#notification-panel');
const notifList = $('#notif-panel-list');
const btnNotifClear = $('#btn-notif-clear');
let notifPanelOpen = false;
let notifications = [];

let serverPort = 3845;
let igLoggedIn = false;
let twLoggedIn = false;
let fbLoggedIn = false;
let liLoggedIn = false;
let rdLoggedIn = false;
let tgLoggedIn = false;
let tunnelDomain = '';
let tunnelRunning = false;
let feedToken = '';
/** Resolved origin for local feed links (localhost or optional LAN base). */
let resolvedFeedBase = '';

// Active platform tab in feed list
let activeGroup = null;
let isInitializing = true;
let cachedFeeds = null;
let renderFeedsSeq = 0;

// ── Init ────────────────────────────────────────────────────────────────

(async function init() {
  try {
    const [
      port,
      feedBase,
      version,
      initialNotifications,
      initialToken,
      publicBaseUrl,
      tunnelSettings,
      tState,
    ] = await Promise.all([
      window.api.getServerPort(),
      window.api.getResolvedFeedBaseUrl(),
      window.api.getAppVersion(),
      window.api.getNotifications(),
      window.api.getFeedToken(),
      window.api.getFeedPublicBaseUrl(),
      window.api.tunnelGetSettings(),
      window.api.tunnelState(),
    ]);

    serverPort = port || 3845;
    resolvedFeedBase = feedBase || '';

    // Display app version
    const versionEl = $('#app-version');
    if (versionEl && version) versionEl.textContent = `v${version}`;

    // Load notifications
    notifications = Array.isArray(initialNotifications) ? initialNotifications : [];
    renderNotifications();

    // Load feed token
    feedToken = initialToken || '';

    const feedPublicBaseInput = $('#feed-public-base-input');
    if (feedPublicBaseInput) {
      feedPublicBaseInput.value = publicBaseUrl || '';
    }

    // Load tunnel settings
    tunnelProvider = tunnelSettings?.provider || 'cloudflare';
    tunnelDomain = tunnelSettings?.domain || '';
    updateProviderUI();
    updateDomainDisplay();

    // Populate domain input
    const domainInput = $('#tunnel-domain-input');
    if (domainInput) domainInput.value = tunnelDomain;
    const tunnelNameInput = $('#tunnel-name-input');
    if (tunnelNameInput) tunnelNameInput.value = tunnelSettings?.tunnelName || 'unsocial-tunnel';

    $('#wizard-domain').textContent = tunnelDomain || '<your-domain>';
    $('#wizard-tunnel-name').textContent = tunnelSettings?.tunnelName || 'unsocial-tunnel';

    // Check tunnel state — for Tailscale the domain comes from the daemon,
    // not from user settings, so pull it from the live state too.
    if (tunnelProvider === 'tailscale' && tState?.domain) {
      tunnelDomain = tState.domain;
      updateTailscaleHostnameDisplay();
    }
    updateTokenUI({ skipUrls: true });
    updateTunnelUI(tState?.status || 'stopped', { skipRemoteWeb: true });
    updatePublicAccessIcon();

    // Setup Reddit, Telegram, Calendar, IG Stories & Reconfigure modals
    setupRedditModal();
    setupTelegramModal();
    setupCalendarModal();
    setupIgStoriesModal();
    setupReconfigureModal();

    // Load Remote Web Access settings, story retention settings & check logins in parallel
    await Promise.allSettled([
      updateRemoteWebUI(),
      loadStoryRetentionSettings(),
      window.api.checkLogin(),
      window.api.checkTwitterLogin(),
      window.api.checkFacebookLogin(),
      window.api.checkLinkedInLogin(),
      window.api.checkRedditLogin(),
      window.api.checkTelegramLogin(),
    ]);
  } catch (err) {
    console.error('Failed to initialize app:', err);
    toast('Failed to load some settings', 'error');
  } finally {
    isInitializing = false;
  }

  // Load feeds once after initial state is ready
  await renderFeeds();
})();

// ── Login Status Updates ────────────────────────────────────────────────

window.api.onLoginStatus(({ platform, loggedIn, confirmed }) => {
  const platformNames = {
    instagram: 'Instagram',
    twitter: 'Twitter / X',
    facebook: 'Facebook',
    linkedin: 'LinkedIn',
    reddit: 'Reddit',
    telegram: 'Telegram',
  };
  if (platform === 'twitter') {
    twLoggedIn = loggedIn;
    updatePlatformLoginUI('twitter', loggedIn);
  } else if (platform === 'facebook') {
    fbLoggedIn = loggedIn;
    updatePlatformLoginUI('facebook', loggedIn);
  } else if (platform === 'linkedin') {
    liLoggedIn = loggedIn;
    updatePlatformLoginUI('linkedin', loggedIn);
  } else if (platform === 'reddit') {
    rdLoggedIn = loggedIn;
    updatePlatformLoginUI('reddit', loggedIn);
  } else if (platform === 'telegram') {
    tgLoggedIn = loggedIn;
    updatePlatformLoginUI('telegram', loggedIn);
    updateTelegramModalAuthUI();
  } else {
    igLoggedIn = loggedIn;
    updatePlatformLoginUI('instagram', loggedIn);
  }
  if (confirmed && loggedIn) {
    const label = platformNames[platform] || 'Instagram';
    toast(`${label} session verified — you are logged in!`, 'success');
  }
  // Re-render feeds so logged-out platforms show red background
  if (!isInitializing) {
    renderFeeds({ useCache: true });
  }
});

window.api.onTunnelStatus(async ({ status, provider }) => {
  // Ignore stray events from an inactive provider
  if (provider && provider !== tunnelProvider) return;
  updateTunnelUI(status);

  if (status === 'running') {
    if (tunnelProvider === 'cloudflare') {
      // Update DNS step checkmark when the tunnel connects
      const dnsStatus = $('#step-dns-status');
      if (dnsStatus) {
        dnsStatus.textContent = '✓ Routed';
        dnsStatus.className = 'step-status ok';
        const dnsStep = $('#wizard-step-dns');
        if (dnsStep) dnsStep.classList.add('done');
      }
    } else if (tunnelProvider === 'tailscale') {
      // Tailscale publishes the hostname when funnel is active; refresh it.
      try {
        const tState = await window.api.tunnelState();
        if (tState.domain) {
          tunnelDomain = tState.domain;
          updateDomainDisplay();
          updateTunnelUrls();
          renderFeeds({ useCache: true });
        }
        const verify = $('#step-ts-verify-status');
        if (verify) {
          verify.textContent = '✓ Funnel live';
          verify.className = 'step-status ok';
          const step = $('#wizard-ts-step-verify');
          if (step) step.classList.add('done');
        }
      } catch (_) {}
    }
  }
});

// Auto-refresh: re-render feeds when main process refreshes them
if (window.api.onFeedsUpdated) {
  window.api.onFeedsUpdated(() => renderFeeds());
}

// Live notification updates from main process
if (window.api.onNotificationsUpdated) {
  window.api.onNotificationsUpdated((data) => {
    notifications = Array.isArray(data) ? data : [];
    renderNotifications();
    if (!isInitializing && !document.querySelector('.feed-edit-container')) {
      renderFeeds({ useCache: true });
    }
  });
}

function updateTunnelUI(status, { skipRemoteWeb = false } = {}) {
  currentTunnelStatus = status;
  tunnelRunning = status === 'running';
  tunnelStatusText.textContent =
    status === 'running' ? 'Connected' :
    status === 'starting' ? 'Connecting…' :
    status === 'error' ? 'Error' : 'Stopped';
  tunnelStatusBadge.className =
    'status-badge ' + (status === 'running' ? 'online' : 'offline');
  btnTunnelToggle.textContent =
    status === 'running' ? '⏹ Stop Tunnel' :
    status === 'starting' ? '⏳ Connecting…' : '▶ Start Tunnel';
  btnTunnelToggle.disabled = status === 'starting';
  updateTunnelUrls({ skipRemoteWeb });
  updatePublicAccessIcon();
}

function updatePublicAccessIcon() {
  btnPublicAccess.classList.remove('status-green', 'status-yellow', 'status-red');

  if (currentTunnelStatus === 'error') {
    btnPublicAccess.classList.add('status-red');
  } else if (currentTunnelStatus === 'running') {
    btnPublicAccess.classList.add('status-green');
  } else if (currentTunnelStatus === 'starting') {
    btnPublicAccess.classList.add('status-yellow');
  }
}

function updateDomainDisplay() {
  const wizardDomain = $('#wizard-domain');
  if (wizardDomain) wizardDomain.textContent = tunnelDomain || '<your-domain>';
  updateTailscaleHostnameDisplay();
}

function updateTailscaleHostnameDisplay() {
  const el = $('#wizard-ts-hostname');
  if (!el) return;
  el.textContent = (tunnelProvider === 'tailscale' && tunnelDomain)
    ? tunnelDomain
    : '<machine>.<tailnet>.ts.net';
}

function updateProviderUI() {
  providerButtons.forEach((btn) => {
    const isActive = btn.dataset.provider === tunnelProvider;
    btn.classList.toggle('is-active', isActive);
    btn.setAttribute('aria-selected', isActive ? 'true' : 'false');
  });
  wizardProviderSections.forEach((section) => {
    section.style.display = section.dataset.provider === tunnelProvider ? '' : 'none';
  });
}

providerButtons.forEach((btn) => {
  btn.addEventListener('click', async () => {
    const newProvider = btn.dataset.provider;
    if (newProvider === tunnelProvider) return;
    try {
      const res = await window.api.tunnelSetProvider(newProvider);
      tunnelProvider = res.provider || newProvider;
      updateProviderUI();

      // Pull fresh state + settings for the new provider (domain may change).
      const [settings, tState] = await Promise.all([
        window.api.tunnelGetSettings(),
        window.api.tunnelState(),
      ]);
      tunnelDomain = settings.domain || '';
      if (tunnelProvider === 'tailscale' && tState.domain) {
        tunnelDomain = tState.domain;
      }
      updateDomainDisplay();
      updateTunnelUI(tState.status);
      await renderFeeds({ useCache: true });
      if (tunnelWizard.style.display !== 'none') {
        runSetupChecks();
      }
      toast(`Switched to ${newProvider === 'tailscale' ? 'Tailscale' : 'Cloudflare'}`, 'success');
    } catch (err) {
      toast('Failed to switch tunnel provider: ' + (err.message || err), 'error');
    }
  });
});

function tokenQueryString(prefix) {
  if (!feedToken) return '';
  return prefix + 'token=' + encodeURIComponent(feedToken);
}

function updateTunnelUrls({ skipRemoteWeb = false } = {}) {
  const urlsEl = $('#tunnel-urls');
  if (!urlsEl) return;
  const tokenSuffix = tokenQueryString('?');
  const localUrl = `${resolvedFeedBase || `http://localhost:${serverPort}`}/feed/<username>${tokenSuffix}`;
  const publicUrl = tunnelDomain ? `https://${tunnelDomain}/feed/<username>${tokenSuffix}` : 'Set a domain above to enable public URLs';
  urlsEl.innerHTML = `
    <div class="tunnel-url-row">
      <span class="tunnel-url-label">Local:</span>
      <a class="tunnel-url-value tunnel-url-local" title="Click to copy">${escapeHtml(localUrl)}</a>
    </div>
    <div class="tunnel-url-row">
      <span class="tunnel-url-label">Public:</span>
      <span class="tunnel-url-value tunnel-url-public ${tunnelRunning ? 'active' : 'inactive'}" title="${tunnelRunning ? 'Click to copy' : 'Start tunnel to activate'}">${escapeHtml(publicUrl)}</span>
    </div>
  `;
  urlsEl.querySelector('.tunnel-url-local')?.addEventListener('click', () => {
    copyToClipboard(localUrl);
    toast('Local URL copied!', 'success');
  });
  if (tunnelDomain) {
    urlsEl.querySelector('.tunnel-url-public')?.addEventListener('click', () => {
      if (tunnelRunning) {
        copyToClipboard(`https://${tunnelDomain}/feed/<username>${tokenSuffix}`);
        toast('Public URL copied!', 'success');
      }
    });
  }
  if (!skipRemoteWeb) {
    updateRemoteWebUI();
  }
}

function updatePlatformLoginUI(platform, loggedIn) {
  let badgeEl, reconnectEl;
  if (platform === 'twitter') {
    badgeEl = twStatusEl;
    reconnectEl = $('#tw-reconnect');
  } else if (platform === 'facebook') {
    badgeEl = fbStatusEl;
    reconnectEl = $('#fb-reconnect');
  } else if (platform === 'linkedin') {
    badgeEl = liStatusEl;
    reconnectEl = $('#li-reconnect');
  } else if (platform === 'reddit') {
    badgeEl = rdStatusEl;
    reconnectEl = $('#rd-reconnect');
  } else if (platform === 'telegram') {
    badgeEl = tgStatusEl;
    reconnectEl = $('#tg-reconnect');
  } else {
    badgeEl = igStatusEl;
    reconnectEl = $('#ig-reconnect');
  }

  if (badgeEl) {
    badgeEl.className = 'status-badge platform-clickable ' + (loggedIn ? 'online' : 'offline');
  }
  if (reconnectEl) {
    reconnectEl.style.display = loggedIn ? 'inline-flex' : 'none';
  }
}

// ── Event Listeners ─────────────────────────────────────────────────────

// Click platform badge: login if offline, confirm logout if online
igStatusEl.addEventListener('click', () => {
  if (igLoggedIn) {
    if (confirm('Log out of Instagram?')) window.api.logout();
  } else {
    window.api.openLogin();
  }
});

twStatusEl.addEventListener('click', () => {
  if (twLoggedIn) {
    if (confirm('Log out of Twitter / X?')) window.api.logoutTwitter();
  } else {
    window.api.openTwitterLogin();
  }
});

fbStatusEl.addEventListener('click', () => {
  if (fbLoggedIn) {
    if (confirm('Log out of Facebook?')) window.api.logoutFacebook();
  } else {
    window.api.openFacebookLogin();
  }
});

liStatusEl.addEventListener('click', () => {
  if (liLoggedIn) {
    if (confirm('Log out of LinkedIn?')) window.api.logoutLinkedIn();
  } else {
    window.api.openLinkedInLogin();
  }
});

rdStatusEl?.addEventListener('click', () => {
  if (rdLoggedIn) {
    if (confirm('Log out of Reddit?')) window.api.logoutReddit();
  } else {
    window.api.openRedditLogin();
  }
});

tgStatusEl?.addEventListener('click', () => {
  if (tgLoggedIn) {
    if (confirm('Log out of Telegram?')) window.api.logoutTelegram();
  } else {
    window.api.openTelegramLogin();
  }
});

// Click reconnect buttons directly: open login window without logging out
$('#ig-reconnect')?.addEventListener('click', (e) => {
  e.stopPropagation();
  window.api.openLogin();
});
$('#tw-reconnect')?.addEventListener('click', (e) => {
  e.stopPropagation();
  window.api.openTwitterLogin();
});
$('#fb-reconnect')?.addEventListener('click', (e) => {
  e.stopPropagation();
  window.api.openFacebookLogin();
});
$('#li-reconnect')?.addEventListener('click', (e) => {
  e.stopPropagation();
  window.api.openLinkedInLogin();
});
$('#rd-reconnect')?.addEventListener('click', (e) => {
  e.stopPropagation();
  window.api.openRedditLogin();
});
$('#tg-reconnect')?.addEventListener('click', (e) => {
  e.stopPropagation();
  window.api.openTelegramLogin();
});

// Right-click platform badge: force reset (clears all cookies & storage)
for (const [el, platform, name] of [
  [igStatusEl, 'instagram', 'Instagram'],
  [twStatusEl, 'twitter', 'Twitter / X'],
  [fbStatusEl, 'facebook', 'Facebook'],
  [liStatusEl, 'linkedin', 'LinkedIn'],
  [rdStatusEl, 'reddit', 'Reddit'],
  [tgStatusEl, 'telegram', 'Telegram'],
]) {
  if (!el) continue;
  el.addEventListener('contextmenu', async (e) => {
    e.preventDefault();
    if (confirm(`Force reset ${name}? This will clear ALL cookies and stored data for ${name}. You will need to log in again.`)) {
      await window.api.forceResetPlatform(platform);
      toast(`${name} fully reset`, 'success');
    }
  });
  el.title += ' · Right-click to force reset';
}

btnAdd.addEventListener('click', addFeed);
inputUrl.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') addFeed();
});

btnRefreshAll.addEventListener('click', refreshAll);
btnCopyOpml.addEventListener('click', exportOpml);

btnBlurToggle.addEventListener('click', () => {
  urlsBlurred = !urlsBlurred;
  document.getElementById('app').classList.toggle('urls-blurred', urlsBlurred);
  btnBlurToggle.classList.toggle('is-active', urlsBlurred);
  btnBlurToggle.dataset.state = urlsBlurred ? 'on' : 'off';
  btnBlurToggle.title = urlsBlurred ? 'Show URLs' : 'Blur URLs';
  btnBlurToggle.setAttribute('aria-label', urlsBlurred ? 'Show URLs' : 'Blur URLs');
});

logoLink.addEventListener('click', (e) => {
  e.preventDefault();
  window.api.openExternal('https://github.com/pynbbz/UnSocial');
});

// ── Search Input Handlers ──────────────────────────────────────────────────

if (feedSearchInput) {
  feedSearchInput.addEventListener('input', () => {
    feedSearchQuery = feedSearchInput.value.trim().toLowerCase();
    if (btnClearSearch) {
      btnClearSearch.style.display = feedSearchInput.value ? 'flex' : 'none';
    }
    renderFeeds({ useCache: true });
  });

  feedSearchInput.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      feedSearchInput.value = '';
      feedSearchQuery = '';
      if (btnClearSearch) btnClearSearch.style.display = 'none';
      feedSearchInput.blur();
      renderFeeds({ useCache: true });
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
      renderFeeds({ useCache: true });
    }
  });
}

function isAnyModalOpen() {
  return Boolean(
    publicAccessOpen ||
    (redditModalOverlay && redditModalOverlay.style.display !== 'none') ||
    (telegramModalOverlay && telegramModalOverlay.style.display !== 'none') ||
    (calendarModalOverlay && calendarModalOverlay.style.display !== 'none') ||
    (reconfigureModalOverlay && reconfigureModalOverlay.style.display !== 'none')
  );
}

// Global shortcuts: Escape closes active modal/overlay; '/' or Cmd/Ctrl+F focuses feed searchbar
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    if (reconfigureModalOverlay && reconfigureModalOverlay.style.display !== 'none') {
      closeReconfigureModal();
      return;
    }
    if (calendarModalOverlay && calendarModalOverlay.style.display !== 'none') {
      closeCalendarModal();
      return;
    }
    if (telegramModalOverlay && telegramModalOverlay.style.display !== 'none') {
      closeTelegramModal();
      return;
    }
    if (redditModalOverlay && redditModalOverlay.style.display !== 'none') {
      closeRedditModal();
      return;
    }
    if (publicAccessOpen) {
      publicAccessOpen = false;
      publicAccessOverlay.style.display = 'none';
      return;
    }
  }

  if (
    !isAnyModalOpen() &&
    ((e.key === '/' && document.activeElement?.tagName !== 'INPUT' && document.activeElement?.tagName !== 'TEXTAREA') ||
     ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'f')) &&
    feedSearchInput &&
    feedTabsBar &&
    feedTabsBar.style.display !== 'none'
  ) {
    e.preventDefault();
    feedSearchInput.focus();
    feedSearchInput.select();
  }
});

// ── Notification Bell ────────────────────────────────────────────────────────

btnBell.addEventListener('click', (e) => {
  e.stopPropagation();
  notifPanelOpen = !notifPanelOpen;
  notifPanel.style.display = notifPanelOpen ? '' : 'none';
});

// Close panel when clicking outside
document.addEventListener('click', (e) => {
  if (notifPanelOpen && !e.target.closest('.notification-wrapper')) {
    notifPanelOpen = false;
    notifPanel.style.display = 'none';
  }
});

btnNotifClear.addEventListener('click', async () => {
  try {
    notifications = await window.api.clearNotifications();
    renderNotifications();
    if (!document.querySelector('.feed-edit-container')) {
      renderFeeds({ useCache: true });
    }
  } catch (err) {
    toast('Failed to clear notifications: ' + (err.message || err), 'error');
  }
});

// ── Public Access Overlay ───────────────────────────────────────────────────

btnPublicAccess.addEventListener('click', (e) => {
  e.stopPropagation();
  publicAccessOpen = true;
  publicAccessOverlay.style.display = '';
  loadStoryRetentionSettings();
});

btnCloseOverlay.addEventListener('click', () => {
  publicAccessOpen = false;
  publicAccessOverlay.style.display = 'none';
});

publicAccessOverlay.addEventListener('click', (e) => {
  if (e.target === publicAccessOverlay) {
    publicAccessOpen = false;
    publicAccessOverlay.style.display = 'none';
  }
});

function renderNotifications() {
  const unresolved = notifications.filter(n => !n.resolved);
  const unresolvedErrors = unresolved.filter(n => n.type === 'error');

  // Update badge
  if (unresolved.length > 0) {
    bellBadge.style.display = '';
    bellBadge.textContent = unresolved.length;
  } else {
    bellBadge.style.display = 'none';
  }

  // Pulse bell if active errors
  if (unresolvedErrors.length > 0) {
    btnBell.classList.add('has-errors');
  } else {
    btnBell.classList.remove('has-errors');
  }

  updatePublicAccessIcon();

  // Render list
  if (notifications.length === 0) {
    notifList.innerHTML = '<div class="notif-empty">No notifications</div>';
    return;
  }

  const fragment = document.createDocumentFragment();
  for (const n of notifications) {
    const item = document.createElement('div');
    item.className = 'notif-item' + (n.resolved ? ' resolved' : '');
    const icon = n.type === 'error' ? '❌' : n.type === 'warning' ? '⚠️' : 'ℹ️';
    const timeStr = formatNotifTime(n.timestamp);
    item.innerHTML = `
      <span class="notif-icon">${icon}</span>
      <div class="notif-body">
        <div class="notif-message">${escapeHtml(n.message)}</div>
        <div class="notif-time">${escapeHtml(timeStr)}</div>
      </div>
      ${!n.resolved ? '<button class="notif-dismiss" title="Dismiss">✕</button>' : ''}
    `;
    if (!n.resolved) {
      item.querySelector('.notif-dismiss').addEventListener('click', async (e) => {
        e.stopPropagation();
        try {
          notifications = await window.api.resolveNotification(n.id);
          renderNotifications();
          if (!document.querySelector('.feed-edit-container')) {
            renderFeeds({ useCache: true });
          }
        } catch (err) {
          toast('Failed to dismiss notification: ' + (err.message || err), 'error');
        }
      });
    }
    fragment.appendChild(item);
  }
  notifList.innerHTML = '';
  notifList.appendChild(fragment);
}

function formatNotifTime(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const diff = Date.now() - d.getTime();
  const mins = Math.floor(diff / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  return d.toLocaleDateString();
}



// Tunnel controls
btnTunnelToggle.addEventListener('click', async () => {
  try {
    const state = await window.api.tunnelState();
    if (state.status === 'running' || state.status === 'starting') {
      updateTunnelUI('stopped');
      toast('Tunnel stopped', 'success');
      await window.api.tunnelStop();
    } else {
      updateTunnelUI('starting');
      toast('Starting tunnel…', 'success');
      const result = await window.api.tunnelStart();
      if (result && result.status === 'error') {
        updateTunnelUI('error');
        toast('Tunnel failed: ' + (result.error || 'Unknown error'), 'error');
      }
    }
  } catch (err) {
    updateTunnelUI('error');
    toast('Tunnel action failed: ' + (err.message || err), 'error');
  }
});

btnTunnelSetup.addEventListener('click', () => {
  const wizard = tunnelWizard;
  if (wizard.style.display === 'none') {
    wizard.style.display = '';
    runSetupChecks();
  } else {
    wizard.style.display = 'none';
  }
});

// Domain & tunnel name save
const btnSaveTunnelSettings = $('#btn-save-tunnel-settings');
if (btnSaveTunnelSettings) {
  btnSaveTunnelSettings.addEventListener('click', async () => {
    try {
      const domainInput = $('#tunnel-domain-input');
      const tunnelNameInput = $('#tunnel-name-input');
      const newDomain = (domainInput?.value || '').trim().replace(/^https?:\/\//, '').replace(/\/+$/, '');
      const newTunnelName = (tunnelNameInput?.value || '').trim() || 'unsocial-tunnel';
      await window.api.tunnelSaveSettings({ domain: newDomain, tunnelName: newTunnelName });
      tunnelDomain = newDomain;
      updateDomainDisplay();
      updateTunnelUrls();
      $('#wizard-tunnel-name').textContent = newTunnelName;
      await renderFeeds({ useCache: true });
      toast('Tunnel settings saved!', 'success');
    } catch (err) {
      toast('Failed to save tunnel settings: ' + (err.message || err), 'error');
    }
  });
}

linkCloudflared.addEventListener('click', (e) => {
  e.preventDefault();
  window.api.openExternal('https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/');
});

if (linkTailscale) {
  linkTailscale.addEventListener('click', (e) => {
    e.preventDefault();
    window.api.openExternal('https://tailscale.com/download');
  });
}

if (linkTailscaleFunnel) {
  linkTailscaleFunnel.addEventListener('click', (e) => {
    e.preventDefault();
    window.api.openExternal('https://login.tailscale.com/admin/dns');
  });
}

if (btnTsLogin) {
  btnTsLogin.addEventListener('click', async () => {
    btnTsLogin.disabled = true;
    btnTsLogin.textContent = '⏳ Opening login…';
    try {
      const r = await window.api.tunnelRunSetup('login');
      const ok = Boolean(r?.success);
      $('#step-ts-login-status').textContent = ok ? '✓ Done' : '✗ ' + truncate(r?.output || 'Failed', 80);
      $('#step-ts-login-status').className = 'step-status ' + (ok ? 'ok' : 'fail');
      if (ok) runSetupChecks();
    } catch (err) {
      $('#step-ts-login-status').textContent = '✗ ' + truncate(err?.message || 'Failed', 80);
      $('#step-ts-login-status').className = 'step-status fail';
    } finally {
      btnTsLogin.disabled = false;
      btnTsLogin.textContent = 'Run Login';
    }
  });
}

if (btnTsVerify) {
  btnTsVerify.addEventListener('click', async () => {
    btnTsVerify.disabled = true;
    btnTsVerify.textContent = '⏳ Checking…';
    const statusEl = $('#step-ts-verify-status');
    try {
      const setup = await window.api.tunnelCheckSetup();
      if (setup?.exists) {
        statusEl.textContent = '✓ Ready';
        statusEl.className = 'step-status ok';
        $('#wizard-ts-step-verify').classList.add('done');
        $('#wizard-ts-step-enable').classList.add('done');
        $('#step-ts-enable-status').textContent = '✓ Funnel allowed';
        $('#step-ts-enable-status').className = 'step-status ok';
        if (setup.hostname) {
          tunnelDomain = setup.hostname;
          updateDomainDisplay();
          updateTunnelUrls();
          renderFeeds({ useCache: true });
        }
      } else {
        statusEl.textContent = '✗ ' + truncate(setup?.output || 'Funnel not configured', 80);
        statusEl.className = 'step-status fail';
      }
    } catch (err) {
      statusEl.textContent = '✗ ' + truncate(err?.message || 'Check failed', 80);
      statusEl.className = 'step-status fail';
    } finally {
      btnTsVerify.disabled = false;
      btnTsVerify.textContent = 'Verify';
    }
  });
}

// ── Token Authentication ────────────────────────────────────────────────

const tokenDisplay = $('#token-display');
const tokenStatus = $('#token-status');
const btnTokenGenerate = $('#btn-token-generate');
const btnTokenCopy = $('#btn-token-copy');
const btnTokenClear = $('#btn-token-clear');

function updateTokenUI({ skipUrls = false } = {}) {
  if (feedToken) {
    tokenDisplay.value = feedToken;
    tokenStatus.textContent = 'Enabled';
    tokenStatus.className = 'token-status enabled';
    btnTokenClear.style.display = '';
    btnTokenCopy.style.display = '';
  } else {
    tokenDisplay.value = '';
    tokenDisplay.placeholder = 'No token set — feeds are public';
    tokenStatus.textContent = 'Disabled';
    tokenStatus.className = 'token-status disabled';
    btnTokenClear.style.display = 'none';
    btnTokenCopy.style.display = 'none';
  }
  if (!skipUrls) {
    updateTunnelUrls();
  }
}

btnTokenGenerate.addEventListener('click', async () => {
  try {
    feedToken = await window.api.generateFeedToken();
    updateTokenUI();
    await renderFeeds({ useCache: true });
    toast('Token generated — feed URLs now require authentication', 'success');
  } catch (err) {
    toast('Failed to generate token: ' + (err.message || err), 'error');
  }
});

btnTokenCopy.addEventListener('click', () => {
  if (feedToken) {
    copyToClipboard(feedToken);
    toast('Token copied!', 'success');
  }
});

btnTokenClear.addEventListener('click', async () => {
  if (!confirm('Remove authentication token? All feed URLs will become publicly accessible.')) return;
  try {
    feedToken = '';
    await window.api.setFeedToken('');
    updateTokenUI();
    await renderFeeds({ useCache: true });
    toast('Token removed — feeds are now public', 'success');
  } catch (err) {
    toast('Failed to clear token: ' + (err.message || err), 'error');
  }
});

const btnSaveFeedPublicBase = $('#btn-save-feed-public-base');
if (btnSaveFeedPublicBase) {
  btnSaveFeedPublicBase.addEventListener('click', async () => {
    try {
      const inp = $('#feed-public-base-input');
      await window.api.setFeedPublicBaseUrl((inp && inp.value) || '');
      if (inp) inp.value = await window.api.getFeedPublicBaseUrl();
      resolvedFeedBase = await window.api.getResolvedFeedBaseUrl();
      updateTunnelUrls();
      await renderFeeds({ useCache: true });
      toast('LAN base URL saved. Refresh feeds to rewrite RSS/Atom files.', 'success');
    } catch (err) {
      toast('Failed to save LAN base URL: ' + (err.message || err), 'error');
    }
  });
}

// ── Remote Web Access ───────────────────────────────────────────────────

const remoteUsernameInput = $('#remote-username-input');
const remotePasswordInput = $('#remote-password-input');
const remoteWebUrlDisplay = $('#remote-web-url-display');
const btnSaveRemoteAuth = $('#btn-save-remote-auth');
const btnGenerateRemotePassword = $('#btn-generate-remote-password');
const btnCopyRemoteWebUrl = $('#btn-copy-remote-web-url');
const btnOpenRemoteWebUrl = $('#btn-open-remote-web-url');
const remoteAuthSaveStatus = $('#remote-auth-save-status');

let defaultRemoteWebUrl = '';

async function updateRemoteWebUI() {
  if (!window.api || !window.api.getRemoteAuthSettings) return;
  try {
    const auth = await window.api.getRemoteAuthSettings();
    defaultRemoteWebUrl = auth.defaultWebUrl || '';

    if (remoteUsernameInput && document.activeElement !== remoteUsernameInput) {
      remoteUsernameInput.value = auth.username || 'admin';
    }
    if (remotePasswordInput && document.activeElement !== remotePasswordInput) {
      remotePasswordInput.value = auth.password || '';
    }

    if (remoteWebUrlDisplay && document.activeElement !== remoteWebUrlDisplay) {
      remoteWebUrlDisplay.value = auth.customWebUrl || auth.webUrl || auth.defaultWebUrl || '';
    }
  } catch (err) {
    console.warn('Failed to load remote auth settings:', err);
  }
}

const btnResetRemoteWebUrl = $('#btn-reset-remote-web-url');
if (btnResetRemoteWebUrl) {
  btnResetRemoteWebUrl.addEventListener('click', async () => {
    try {
      if (remoteWebUrlDisplay) {
        remoteWebUrlDisplay.value = defaultRemoteWebUrl || '';
      }
      await window.api.setRemoteAuthSettings({ webUrl: defaultRemoteWebUrl });
      toast('Web URL reset to default', 'success');
    } catch (err) {
      toast('Failed to reset Web URL: ' + (err.message || err), 'error');
    }
  });
}

if (btnSaveRemoteAuth) {
  btnSaveRemoteAuth.addEventListener('click', async () => {
    const username = (remoteUsernameInput?.value || '').trim() || 'admin';
    const password = (remotePasswordInput?.value || '').trim();
    const webUrl = (remoteWebUrlDisplay?.value || '').trim();
    if (!password) {
      toast('Please provide a password to protect remote access', 'error');
      return;
    }
    try {
      await window.api.setRemoteAuthSettings({ username, password, webUrl });
      if (remoteAuthSaveStatus) {
        remoteAuthSaveStatus.style.display = 'inline';
        setTimeout(() => {
          remoteAuthSaveStatus.style.display = 'none';
        }, 2500);
      }
      toast('Remote credentials & URL saved successfully!', 'success');
    } catch (err) {
      toast('Failed to save remote credentials: ' + (err.message || err), 'error');
    }
  });
}

if (btnGenerateRemotePassword) {
  btnGenerateRemotePassword.addEventListener('click', async () => {
    try {
      const newPass = await window.api.generateRemotePassword();
      if (remotePasswordInput) remotePasswordInput.value = newPass;
      toast('New secure password generated & saved!', 'success');
    } catch (err) {
      toast('Failed to generate password: ' + (err.message || err), 'error');
    }
  });
}

if (btnCopyRemoteWebUrl) {
  btnCopyRemoteWebUrl.addEventListener('click', () => {
    const url = remoteWebUrlDisplay?.value;
    if (url) {
      copyToClipboard(url);
      toast('Remote Web URL copied!', 'success');
    }
  });
}

if (btnOpenRemoteWebUrl) {
  btnOpenRemoteWebUrl.addEventListener('click', () => {
    const url = remoteWebUrlDisplay?.value;
    if (url) {
      window.api.openExternal(url);
    }
  });
}

btnCfLogin.addEventListener('click', async () => {
  btnCfLogin.disabled = true;
  btnCfLogin.textContent = '⏳ Running…';
  try {
    const r = await window.api.tunnelRunSetup('login');
    const ok = Boolean(r?.success);
    $('#step-login-status').textContent = ok ? '✓ Done' : '✗ Failed';
    $('#step-login-status').className = 'step-status ' + (ok ? 'ok' : 'fail');
    if (ok) runSetupChecks();
  } catch (_) {
    $('#step-login-status').textContent = '✗ Failed';
    $('#step-login-status').className = 'step-status fail';
  } finally {
    btnCfLogin.disabled = false;
    btnCfLogin.textContent = 'Run Login';
  }
});

btnCfCreate.addEventListener('click', async () => {
  btnCfCreate.disabled = true;
  btnCfCreate.textContent = '⏳ Creating…';
  try {
    const r = await window.api.tunnelRunSetup('create');
    const out = String(r?.output || '');
    const alreadyExists = out.includes('already exists');
    $('#step-create-status').textContent = r?.success ? '✓ Created' : alreadyExists ? '✓ Already exists' : '✗ Failed';
    $('#step-create-status').className = 'step-status ' + (r?.success || alreadyExists ? 'ok' : 'fail');
    runSetupChecks();
  } catch (_) {
    $('#step-create-status').textContent = '✗ Failed';
    $('#step-create-status').className = 'step-status fail';
  } finally {
    btnCfCreate.disabled = false;
    btnCfCreate.textContent = 'Create Tunnel';
  }
});

btnCfDns.addEventListener('click', async () => {
  btnCfDns.disabled = true;
  btnCfDns.textContent = '⏳ Routing…';
  try {
    const r = await window.api.tunnelRunSetup('dns');
    const out = String(r?.output || '');
    const alreadyExists = out.includes('already exists');
    $('#step-dns-status').textContent = r?.success ? '✓ Routed' : alreadyExists ? '✓ Already routed' : '✗ Failed';
    $('#step-dns-status').className = 'step-status ' + (r?.success || alreadyExists ? 'ok' : 'fail');
  } catch (_) {
    $('#step-dns-status').textContent = '✗ Failed';
    $('#step-dns-status').className = 'step-status fail';
  } finally {
    btnCfDns.disabled = false;
    btnCfDns.textContent = 'Route DNS';
  }
});

async function runSetupChecks() {
  if (tunnelProvider === 'tailscale') {
    return runTailscaleSetupChecks();
  }

  // Step 1: Check cloudflared installed
  const installed = await window.api.tunnelCheckInstalled();
  const installStatus = $('#step-install-status');
  installStatus.textContent = installed.installed ? `✓ ${installed.version}` : '✗ Not found';
  installStatus.className = 'step-status ' + (installed.installed ? 'ok' : 'fail');
  if (installed.installed) {
    $('#wizard-step-install').classList.add('done');
  }

  if (installed.installed) {
    // Step 2: Check authentication (cert.pem exists)
    const auth = await window.api.tunnelCheckAuthenticated();
    if (auth.authenticated) {
      $('#step-login-status').textContent = '✓ Authenticated';
      $('#step-login-status').className = 'step-status ok';
      $('#wizard-step-login').classList.add('done');
    }

    // Step 3: Check tunnel exists
    const setup = await window.api.tunnelCheckSetup();
    if (setup.exists) {
      $('#step-create-status').textContent = '✓ Exists';
      $('#step-create-status').className = 'step-status ok';
      $('#wizard-step-create').classList.add('done');
    }

    // Step 4: If tunnel is running or was previously set up, DNS is routed
    // (DNS route is idempotent and auto-run on every launch by main process)
    if (setup.exists && auth.authenticated) {
      const tState = await window.api.tunnelState();
      if (tState.status === 'running' || tState.status === 'starting') {
        $('#step-dns-status').textContent = '✓ Routed';
        $('#step-dns-status').className = 'step-status ok';
        $('#wizard-step-dns').classList.add('done');
      }
    }
  }
}

async function runTailscaleSetupChecks() {
  // Step 1: Tailscale CLI installed?
  const installed = await window.api.tunnelCheckInstalled();
  const installStatus = $('#step-ts-install-status');
  if (installStatus) {
    installStatus.textContent = installed.installed ? `✓ ${installed.version}` : '✗ Not found';
    installStatus.className = 'step-status ' + (installed.installed ? 'ok' : 'fail');
  }
  const installStep = $('#wizard-ts-step-install');
  if (installStep) installStep.classList.toggle('done', installed.installed);

  if (!installed.installed) return;

  // Step 2: Logged in?
  const auth = await window.api.tunnelCheckAuthenticated();
  const loginStatus = $('#step-ts-login-status');
  if (loginStatus) {
    if (auth.authenticated) {
      loginStatus.textContent = '✓ Logged in';
      loginStatus.className = 'step-status ok';
    } else {
      loginStatus.textContent = '✗ Not logged in';
      loginStatus.className = 'step-status fail';
    }
  }
  const loginStep = $('#wizard-ts-step-login');
  if (loginStep) loginStep.classList.toggle('done', auth.authenticated);

  if (!auth.authenticated) return;

  // Step 3 & 4: Funnel policy + HTTPS enabled
  const setup = await window.api.tunnelCheckSetup();
  const enableStatus = $('#step-ts-enable-status');
  const verifyStatus = $('#step-ts-verify-status');
  if (setup.exists) {
    if (enableStatus) {
      enableStatus.textContent = '✓ Funnel allowed';
      enableStatus.className = 'step-status ok';
    }
    if (verifyStatus) {
      verifyStatus.textContent = '✓ Ready';
      verifyStatus.className = 'step-status ok';
    }
    const enableStep = $('#wizard-ts-step-enable');
    const verifyStep = $('#wizard-ts-step-verify');
    if (enableStep) enableStep.classList.add('done');
    if (verifyStep) verifyStep.classList.add('done');

    // Populate hostname into the UI now that we know it
    if (setup.hostname) {
      tunnelDomain = setup.hostname;
      updateDomainDisplay();
      updateTunnelUrls();
    }
  } else {
    if (enableStatus) {
      enableStatus.textContent = setup.output ? '✗ ' + truncate(setup.output, 80) : 'Needs admin-console setup';
      enableStatus.className = 'step-status fail';
    }
    if (verifyStatus) {
      verifyStatus.textContent = '';
      verifyStatus.className = 'step-status';
    }
  }
}

function truncate(str, max) {
  if (!str) return '';
  return str.length > max ? str.slice(0, max - 1) + '…' : str;
}

// ── Unified Smart URL Detection & Add Feed Routing ──────────────────────

const addUrlBadge = $('#add-url-badge');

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

  // 5. Instagram profile URL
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

  // 9. Calendar URL (.ics, webcal://, Google Calendar, Outlook Calendar, local .ics file)
  if (
    /^webcals?:\/\//i.test(trimmed) ||
    /^calendar:/i.test(trimmed) ||
    /\.ics(?:[?#].*)?$/i.test(trimmed) ||
    /^(?:https?:\/\/)?calendar\.google\.com(?:\/|$)/i.test(noTrail) ||
    /^(?:https?:\/\/)?outlook\.(?:live|office365|office)\.com\/owa\/calendar(?:\/|$)/i.test(noTrail) ||
    /@(?:group(?:\.v)?|import)\.calendar\.google\.com$/i.test(noTrail) ||
    /^(?:file:\/\/|\/|[a-zA-Z]:[\\/]).*\.ics$/i.test(trimmed)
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

function updateDetectedUrlBadge() {
  if (!addUrlBadge || !inputUrl) return;
  const intent = detectAddUrlIntent(inputUrl.value);
  if (!intent) {
    addUrlBadge.style.display = 'none';
    addUrlBadge.textContent = '';
    addUrlBadge.removeAttribute('data-kind');
    return;
  }
  const kind = intent.type === 'direct' ? intent.platform : intent.type;
  addUrlBadge.textContent = intent.label;
  addUrlBadge.setAttribute('data-kind', kind);
  addUrlBadge.style.display = 'inline-flex';
}

inputUrl?.addEventListener('input', updateDetectedUrlBadge);

async function addFeed() {
  const url = inputUrl.value.trim();
  if (!url) return;

  addError.textContent = '';

  const intent = detectAddUrlIntent(url);
  if (intent) {
    if (intent.type === 'instagram') {
      openInstagramModal(intent.username, intent.mode);
      return;
    }
    if (intent.type === 'reddit') {
      openRedditModal(url);
      return;
    }
    if (intent.type === 'telegram') {
      openTelegramModal(null, url);
      return;
    }
    if (intent.type === 'calendar') {
      openCalendarModal(null, url);
      return;
    }
  }

  const normalizedUrl =
    intent && intent.type === 'custom' && !/^https?:\/\//i.test(url)
      ? `https://${url}`
      : url;

  setBtnLoading(btnAdd, true);

  try {
    await window.api.addFeed(normalizedUrl);
    inputUrl.value = '';
    updateDetectedUrlBadge();
    await renderFeeds();
    toast('Feed added successfully!', 'success');
  } catch (err) {
    addError.textContent = err.message || 'Failed to add feed';
    toast(err.message || 'Failed to add feed', 'error');
  } finally {
    setBtnLoading(btnAdd, false);
    // Re-ensure input is interactive after hidden scraper windows close
    inputUrl.disabled = false;
    inputUrl.style.pointerEvents = 'auto';
    window.focus();
  }
}

// ── Feed Issue Detection ────────────────────────────────────────────────

function escapeRegExp(str) {
  return String(str || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function matchesNotificationUsername(message, username) {
  if (!message || !username) return false;
  const re = new RegExp(`@${escapeRegExp(username)}(?![\\w./-])`);
  return re.test(message);
}

function getFeedIssueInfo(feed) {
  const platform = feed.platform || 'instagram';
  const parsedLastChecked = feed.lastChecked ? new Date(feed.lastChecked).getTime() : 0;
  const lastCheckedMs = Number.isNaN(parsedLastChecked) ? 0 : parsedLastChecked;
  const staleThresholdMs = feed.boosted ? 2 * 60 * 60 * 1000 : 6 * 60 * 60 * 1000;
  const isStale = (Date.now() - lastCheckedMs) > staleThresholdMs;
  const hasError = notifications.some(n => !n.resolved && n.type === 'error' && matchesNotificationUsername(n.message, feed.username));
  const isPrivateTgFeed = platform === 'telegram' && Boolean(feed.isPrivate || String(feed.username || '').startsWith('c/') || String(feed.username || '').startsWith('invite/'));
  const customNeedsRelogin = platform === 'custom' && Boolean(feed.loginError || feed.loginPaused || (feed.usesLogin && feed.loggedIn === false));
  const customHasError = platform === 'custom' && Boolean(feed.lastError);
  const platformLoggedOut = ((platform === 'instagram' || platform === 'instagram-stories') && !igLoggedIn) ||
                            (platform === 'twitter' && !twLoggedIn) ||
                            (platform === 'facebook' && !fbLoggedIn) ||
                            (platform === 'linkedin' && !liLoggedIn) ||
                            (platform === 'reddit' && !rdLoggedIn) ||
                            (isPrivateTgFeed && !tgLoggedIn) ||
                            customNeedsRelogin;
  // txt, calendar, and public telegram/custom feeds don't require login, so only flag for actual staleness, errors, or expired custom login
  const hasIssue = Boolean(isStale || hasError || customHasError || (platformLoggedOut && platform !== 'txt' && platform !== 'calendar'));
  return {
    hasIssue,
    isStale,
    hasError,
    isPrivateTgFeed,
    customNeedsRelogin,
    customHasError,
    platformLoggedOut,
  };
}

// ── Render Feeds ────────────────────────────────────────────────────────

async function renderFeeds({ useCache = false } = {}) {
  const seq = ++renderFeedsSeq;
  let feeds;
  if (useCache && Array.isArray(cachedFeeds)) {
    feeds = cachedFeeds;
  } else {
    try {
      const fetched = await window.api.getFeeds();
      if (seq !== renderFeedsSeq) return;
      feeds = Array.isArray(fetched) ? fetched : [];
      cachedFeeds = feeds;
    } catch (err) {
      console.error('Failed to load feeds:', err);
      return;
    }
  }

  feedCount.textContent = `${feeds.length} feed${feeds.length !== 1 ? 's' : ''}`;

  if (feeds.length === 0) {
    if (feedTabsBar) feedTabsBar.style.display = 'none';
    feedsList.innerHTML = '';
    feedsList.appendChild(createEmptyState());
    return;
  }

  if (feedTabsBar) feedTabsBar.style.display = 'flex';

  // Filter feeds by search query if present
  const query = feedSearchQuery;
  const filteredFeeds = query ? feeds.filter(feed => {
    const u = (feed.username || '').toLowerCase();
    const a = (feed.alias || '').toLowerCase();
    const p = (feed.platform || '').toLowerCase();
    const url = (feed.url || '').toLowerCase();
    const fullUrl = (feed.fullUrl || '').toLowerCase();
    return u.includes(query) || a.includes(query) || p.includes(query) || url.includes(query) || fullUrl.includes(query);
  }) : feeds;

  // Group feeds by category and precompute issue info once per feed
  const groups = {};
  const issueInfoByFeed = new Map();
  const issueFeeds = [];
  const groupOrder = ['Telegram', 'Reddit', 'Calendar', 'Instagram', 'Twitter', 'Facebook', 'LinkedIn', 'Custom', 'Text'];
  for (const feed of filteredFeeds) {
    const platform = feed.platform || 'instagram';
    const category = platform === 'telegram' ? 'Telegram' :
      platform === 'reddit' ? 'Reddit' :
      platform === 'calendar' ? 'Calendar' :
      platform === 'twitter' ? 'Twitter' :
      platform === 'facebook' ? 'Facebook' :
      platform === 'linkedin' ? 'LinkedIn' :
      platform === 'txt' ? 'Text' :
      platform === 'custom' ? 'Custom' : 'Instagram';
    if (!groups[category]) groups[category] = [];
    groups[category].push(feed);

    const issueInfo = getFeedIssueInfo(feed);
    issueInfoByFeed.set(feed, issueInfo);
    if (issueInfo.hasIssue) {
      issueFeeds.push(feed);
    }
  }

  // Render in defined order, then any extras
  const orderedCategories = groupOrder.filter(c => groups[c]);
  for (const cat of Object.keys(groups)) {
    if (!orderedCategories.includes(cat)) orderedCategories.push(cat);
  }

  const validGroups = ['All', ...orderedCategories, ...(issueFeeds.length > 0 ? ['Issues'] : [])];
  if (!activeGroup || !validGroups.includes(activeGroup)) {
    activeGroup = 'All';
  }

  // Render category tabs into #feed-tabs (or fallback to feedTabsBar)
  const tabsContainer = feedTabs || feedTabsBar;
  const tabsFragment = document.createDocumentFragment();

  // "All" tab first
  const allTab = document.createElement('button');
  allTab.type = 'button';
  allTab.className = 'feed-tab' + (activeGroup === 'All' ? ' is-active' : '');
  allTab.innerHTML = `
    <span class="feed-tab-label">All</span>
    <span class="feed-group-count">${filteredFeeds.length}</span>
  `;
  allTab.addEventListener('click', () => {
    activeGroup = 'All';
    renderFeeds({ useCache: true });
  });
  tabsFragment.appendChild(allTab);

  for (const category of orderedCategories) {
    const tab = document.createElement('button');
    tab.type = 'button';
    tab.className = 'feed-tab' + (category === activeGroup ? ' is-active' : '');
    tab.innerHTML = `
      <span class="feed-tab-label">${escapeHtml(category)}</span>
      <span class="feed-group-count">${groups[category].length}</span>
    `;
    tab.addEventListener('click', () => {
      activeGroup = category;
      renderFeeds({ useCache: true });
    });
    tabsFragment.appendChild(tab);
  }

  // "Issues" tab at the end — only shown when there are feeds with issues
  if (issueFeeds.length > 0) {
    const issuesTab = document.createElement('button');
    issuesTab.type = 'button';
    issuesTab.className = 'feed-tab feed-tab-issues' + (activeGroup === 'Issues' ? ' is-active' : '');
    issuesTab.title = 'Filter feeds with errors, stale updates, or expired logins';
    issuesTab.innerHTML = `
      <span class="feed-tab-label">Issues</span>
      <span class="feed-group-count">${issueFeeds.length}</span>
    `;
    issuesTab.addEventListener('click', () => {
      activeGroup = 'Issues';
      renderFeeds({ useCache: true });
    });
    tabsFragment.appendChild(issuesTab);
  }

  tabsContainer.innerHTML = '';
  tabsContainer.appendChild(tabsFragment);

  feedsList.innerHTML = '';

  if (filteredFeeds.length === 0 && query) {
    const searchEmpty = document.createElement('div');
    searchEmpty.className = 'empty-state';
    searchEmpty.innerHTML = `
      <div class="empty-icon">🔍</div>
      <p>No subscribed feeds match "<strong>${escapeHtml(feedSearchInput ? feedSearchInput.value : query)}</strong>"</p>
      <p class="subtle" style="margin-top: 10px;">
        <button type="button" class="btn btn-outline btn-sm" id="btn-clear-search-empty">Clear search</button>
      </p>
    `;
    searchEmpty.querySelector('#btn-clear-search-empty')?.addEventListener('click', () => {
      if (feedSearchInput) {
        feedSearchInput.value = '';
        feedSearchQuery = '';
        if (btnClearSearch) btnClearSearch.style.display = 'none';
        feedSearchInput.focus();
      }
      renderFeeds({ useCache: true });
    });
    feedsList.appendChild(searchEmpty);
    return;
  }

  const activeFeedsGrid = document.createElement('div');
  activeFeedsGrid.className = 'group-feeds-grid';

  const feedsToShow = activeGroup === 'All'
    ? filteredFeeds
    : activeGroup === 'Issues'
      ? issueFeeds
      : (groups[activeGroup] || []);
  for (const feed of feedsToShow) {
    const card = buildFeedCard(feed, issueInfoByFeed.get(feed));
    activeFeedsGrid.appendChild(card);
  }

  feedsList.appendChild(activeFeedsGrid);
}

function buildFeedCard(feed, precomputedIssueInfo = null) {
    const card = document.createElement('div');
    card.className = 'feed-card';
    const usernameStr = String(feed.username || '');
    card.dataset.username = usernameStr;
    const platform = feed.platform || 'instagram';
    card.dataset.platform = platform;

    // Detect stale (>6h), errored feeds, or logged-out platform
    const {
      hasIssue,
      isPrivateTgFeed,
      customNeedsRelogin,
      customHasError,
    } = precomputedIssueInfo || getFeedIssueInfo(feed);
    if (hasIssue) {
      card.classList.add('feed-stale');
    }

    const customSourceUrl = feed.fullUrl || feed.url || '';
    const customFavicon = getDomainFaviconUrl(customSourceUrl);
    const customFallbackLogo = 'https://cdn-icons-png.flaticon.com/512/1006/1006771.png';
    const platformLogo = platform === 'telegram'
      ? 'https://telegram.org/img/apple-touch-icon.png'
      : platform === 'reddit'
        ? 'https://www.redditstatic.com/shreddit/assets/favicon/192x192.png'
        : platform === 'calendar'
          ? 'https://cdn-icons-png.flaticon.com/512/2693/2693507.png'
          : platform === 'twitter'
            ? 'https://abs.twimg.com/icons/apple-touch-icon-192x192.png'
            : platform === 'facebook'
              ? 'https://www.facebook.com/images/fb_icon_325x325.png'
              : platform === 'linkedin'
                ? 'https://upload.wikimedia.org/wikipedia/commons/c/ca/LinkedIn_logo_initials.png'
                : platform === 'txt'
                  ? 'https://cdn-icons-png.flaticon.com/512/337/337956.png'
                  : platform === 'custom'
                    ? (customFavicon || customFallbackLogo)
                    : 'https://cdn-icons-png.flaticon.com/512/2111/2111463.png';
    const isGroup = usernameStr.startsWith('groups/');
    const isEvent = usernameStr.startsWith('events/') || usernameStr === 'events';
    const platformLabel = platform === 'telegram' ? (isPrivateTgFeed ? 'Telegram Private' : 'Telegram') :
                          platform === 'reddit' ? 'Reddit' :
                          platform === 'calendar' ? (feed.calendarProviderLabel || 'Calendar') :
                          platform === 'twitter' ? 'Twitter' :
                          platform === 'facebook' ? (isGroup ? 'FB Group' : isEvent ? 'FB Event' : 'Facebook') :
                          platform === 'linkedin' ? 'LinkedIn' :
                          platform === 'txt' ? 'Text' :
                          platform === 'custom' ? 'Custom' :
                          platform === 'instagram-stories' ? 'IG Stories' : 'Instagram';
    const feedKey = feed.feedKey || usernameStr.replace(/\//g, '-');
    const domFeedId = `${platform}-${feedKey}`.replace(/[^a-zA-Z0-9_-]/g, '_');
    const tokenSuffix = tokenQueryString('?');
    const feedOrigin = tunnelDomain
      ? `https://${tunnelDomain}`
      : (resolvedFeedBase || `http://localhost:${serverPort}`);
    const publicUrl = `${feedOrigin}/feed/${encodeURIComponent(feedKey)}${tokenSuffix}`;
    const timeAgo = formatTimeAgo(feed.lastChecked);
    const avatarFallbackChar = escapeHtml((feed.alias || usernameStr).charAt(0).toUpperCase() || '@');

    const customLoginBadgeHtml = platform === 'custom'
      ? customNeedsRelogin
        ? `<span class="feed-tag-badge feed-custom-login-badge is-error" title="${escapeHtml(feed.lastError ? `${feed.lastError} — Click to open setup & login (Right-click for options)` : 'Login session expired or failed — Click to open setup & login (Right-click for options)')}">⚠️ Re-login</span>`
        : feed.usesLogin
          ? feed.loggedIn === true
            ? `<span class="feed-tag-badge feed-custom-login-badge is-logged-in" title="Using verified login credentials${Array.isArray(feed.authCookieNames) && feed.authCookieNames.length ? ` (${feed.authCookieNames.length} cookie${feed.authCookieNames.length === 1 ? '' : 's'})` : ''}. Click to open setup & login, right-click for options.">🔐 Logged In</span>`
            : `<span class="feed-tag-badge feed-custom-login-badge is-unverified" title="Uses login credentials (session unverified). Click to open setup & login.">🔐 Login Active</span>`
          : `<span class="feed-tag-badge feed-custom-login-badge is-public" title="No login credentials tracked. Click to open setup & login, or right-click for options.">🔓 No Login</span>`
      : '';
    const badgesHtml = [
      platform === 'instagram-stories' ? '<span class="feed-tag-badge feed-stories-badge" title="Anonymous Instagram Stories feed — media cached locally without marking stories as seen">⭕ Stories</span>' : '',
      isPrivateTgFeed ? '<span class="feed-tag-badge" title="Private Telegram channel (uses authenticated Telegram session)">🔒 Private</span>' : '',
      customLoginBadgeHtml,
      (platform === 'reddit' && feed.directExternalLink) ? '<span class="feed-tag-badge" title="Direct Media Link active (primary RSS link opens external video directly)">▶ Direct Video</span>' : '',
      (Array.isArray(feed.filterKeywords) && feed.filterKeywords.length > 0) ? `<span class="feed-tag-badge feed-filter-badge" title="Filtered titles containing: ${escapeHtml(feed.filterKeywords.join(', '))}">🚫 ${feed.filterKeywords.length} filter${feed.filterKeywords.length > 1 ? 's' : ''}</span>` : '',
    ].filter(Boolean).join('');

    const setupStateClass = platform === 'custom'
      ? (customNeedsRelogin
          ? ' needs-relogin'
          : (feed.usesLogin && feed.loggedIn === true ? ' is-logged-in' : ''))
      : '';
    const setupTooltip = platform === 'custom'
      ? (customNeedsRelogin ? 'Re-login & Setup' : 'Setup & Login')
      : 'Edit Setup';
    const setupAriaLabel = platform === 'custom'
      ? 'Open site to log in or redo scraping setup'
      : 'Edit feed setup';

    card.innerHTML = `
      <div class="feed-card-header">
        <div class="feed-avatar${platform === 'instagram-stories' ? ' feed-avatar-stories' : ''}">
          <img src="${escapeHtml(platformLogo)}" alt="${escapeHtml(platformLabel)}" data-fallback="${platform === 'custom' ? escapeHtml(customFallbackLogo) : ''}" onerror="if(this.dataset.fallback && this.src !== this.dataset.fallback){this.src=this.dataset.fallback;return;}this.style.display='none';this.nextElementSibling.style.display=''">
          <span style="display:none">${avatarFallbackChar}</span>
        </div>
        <div class="feed-info">
          <div class="feed-name">
            <span class="feed-alias-text" title="${escapeHtml(feed.alias || usernameStr)}">${escapeHtml(feed.alias || usernameStr)}</span>
          </div>
          ${badgesHtml ? `<div class="feed-badges">${badgesHtml}</div>` : ''}
        </div>
        <button class="btn feed-delete-btn btn-remove" data-tooltip="Delete" aria-label="Delete feed">
          <span class="btn-icon" aria-hidden="true">
            <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
              <line x1="18" y1="6" x2="6" y2="18"/>
              <line x1="6" y1="6" x2="18" y2="18"/>
            </svg>
          </span>
        </button>
      </div>
      <div class="feed-card-body">
        <div class="feed-meta feed-meta-stats">
          <span>${feed.postCount || 0} ${platform === 'calendar' ? 'events' : (platform === 'instagram-stories' ? 'stories' : 'posts')}</span>
          <span class="feed-meta-dot" aria-hidden="true">·</span>
          <span>Updated ${escapeHtml(timeAgo)}</span>
        </div>
        <div class="feed-meta feed-meta-latest">
          <span>Latest ${platform === 'instagram-stories' ? 'story' : 'post'} ${escapeHtml(formatTimeAgo(feed.latestPostDate))}</span>
        </div>
        ${(platform === 'custom' && (customNeedsRelogin || customHasError)) ? `
        <div class="feed-custom-error-banner">
          <span class="feed-custom-error-text" title="${escapeHtml(feed.lastError || 'Login session expired or selector matched 0 items')}">
            ${escapeHtml(feed.lastError || 'Session expired — re-login needed to refresh feed')}
          </span>
          <div class="feed-custom-error-actions">
            <button type="button" class="btn-inline-relogin">🔑 Fix / Log In</button>
            <button type="button" class="btn-inline-confirm-login" title="Manually confirm you are logged in and refresh this feed">✓ Confirm Logged In</button>
          </div>
        </div>
        ` : ''}
        <div class="feed-urls">
          <a class="feed-url feed-url-public" title="Click to copy RSS URL">${escapeHtml(publicUrl)}</a>
        </div>
      </div>
      <div class="feed-actions">
        <button class="btn btn-outline btn-icon-action feed-action-btn btn-rename" data-tooltip="Rename & Filters" aria-label="Rename and filter feed">
          <span class="btn-icon" aria-hidden="true">
            <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <path d="M12 20h9"/>
              <path d="M16.5 3.5a2.1 2.1 0 1 1 3 3L7 19l-4 1 1-4 12.5-12.5z"/>
            </svg>
          </span>
        </button>
        <button class="btn btn-outline btn-icon-action feed-action-btn btn-reconfigure${setupStateClass}" data-tooltip="${escapeHtml(setupTooltip)}" aria-label="${escapeHtml(setupAriaLabel)}">
          <span class="btn-icon" aria-hidden="true">
            <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z"/>
            </svg>
          </span>
          <span class="btn-spinner" aria-hidden="true">
            <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">
              <path d="M21 12a9 9 0 1 1-2.64-6.36"/>
            </svg>
          </span>
        </button>
        <button class="btn btn-outline btn-icon-action feed-action-btn btn-refresh" data-tooltip="Refresh" aria-label="Refresh feed">
          <span class="btn-icon" aria-hidden="true">
            <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <path d="M21 2v6h-6"/>
              <path d="M3 12a9 9 0 0 1 15-6.7L21 8"/>
              <path d="M3 22v-6h6"/>
              <path d="M21 12a9 9 0 0 1-15 6.7L3 16"/>
            </svg>
          </span>
          <span class="btn-spinner" aria-hidden="true">
            <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">
              <path d="M21 12a9 9 0 1 1-2.64-6.36"/>
            </svg>
          </span>
        </button>
        <button class="btn btn-outline btn-icon-action feed-action-btn btn-boost${feed.boosted ? ' is-active' : ''}" data-tooltip="${feed.boosted ? 'Boosted' : 'Boost'}" aria-label="${feed.boosted ? 'Disable boost' : 'Boost feed'}" aria-pressed="${feed.boosted ? 'true' : 'false'}">
          <span class="btn-icon" aria-hidden="true">
            <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <path d="M4.5 16.5c-1.5 1.26-2 5-2 5s3.74-.5 5-2c.71-.84.7-2.13-.09-2.91a2.18 2.18 0 0 0-2.91-.09z"/>
              <path d="m12 15-3-3a22 22 0 0 1 2-3.95A12.88 12.88 0 0 1 22 2c0 2.72-.78 7.5-6 11a22.35 22.35 0 0 1-4 2z"/>
              <path d="M9 12H4s.55-3.03 2-4c1.62-1.08 5 0 5 0"/>
              <path d="M12 15v5s3.03-.55 4-2c1.08-1.62 0-5 0-5"/>
            </svg>
          </span>
        </button>
      </div>
    `;

    // Copy URL on click
    card.querySelector('.feed-url-public').addEventListener('click', (e) => {
      e.preventDefault();
      copyToClipboard(publicUrl);
      toast('RSS URL copied!', 'success');
    });

    card.querySelector('.btn-rename').addEventListener('click', async () => {
      const feedHeader = card.querySelector('.feed-card-header');
      const feedInfo = card.querySelector('.feed-info');
      // If already in edit mode, toggle it off
      if (feedInfo.querySelector('.feed-edit-container')) {
        await renderFeeds({ useCache: true });
        return;
      }

      const currentAlias = feed.alias || usernameStr;
      const currentKeywords = (Array.isArray(feed.filterKeywords) ? feed.filterKeywords : []).join(', ');

      feedHeader.classList.add('is-editing');
      feedInfo.innerHTML = `
        <div class="feed-edit-container">
          <div class="feed-edit-row">
            <label class="feed-edit-label" for="rename-input-${domFeedId}">Feed Name</label>
            <input type="text" id="rename-input-${domFeedId}" class="rename-input" value="${escapeHtml(currentAlias)}" placeholder="Feed alias" />
          </div>
          <div class="feed-edit-row feed-filter-row">
            <label class="feed-edit-label" for="filter-input-${domFeedId}">Exclude Titles Containing (words or phrases)</label>
            <input type="text" id="filter-input-${domFeedId}" class="feed-filter-input" value="${escapeHtml(currentKeywords)}" placeholder="e.g. sponsor, giveaway, breaking news (comma-separated)" />
            <span class="feed-edit-hint">Articles with titles containing these words or whole phrases will be excluded from the generated RSS.</span>
          </div>
          ${platform === 'custom' ? `
          <div class="feed-edit-row feed-custom-auth-row">
            <label class="feed-custom-auth-checkbox-label">
              <input type="checkbox" class="feed-custom-uses-login-checkbox" ${feed.usesLogin ? 'checked' : ''} />
              <span>🔐 Uses login credentials (track login session & alert if re-login is needed)</span>
            </label>
            <div class="feed-custom-auth-actions">
              <button type="button" class="btn btn-outline btn-sm btn-edit-open-login">🔑 Log In</button>
              <button type="button" class="btn btn-outline btn-sm btn-edit-confirm-login">✓ Confirm Logged In</button>
              <button type="button" class="btn btn-outline btn-sm btn-edit-clear-cookies">🧹 Clear Site Cookies</button>
            </div>
          </div>
          ` : ''}
          <div class="feed-edit-actions">
            <button type="button" class="btn btn-primary btn-sm btn-save-edit">Save</button>
            <button type="button" class="btn btn-outline btn-sm btn-cancel-edit">Cancel</button>
          </div>
        </div>
      `;

      const renameInput = feedInfo.querySelector('.rename-input');
      const filterInput = feedInfo.querySelector('.feed-filter-input');
      const usesLoginCheckbox = feedInfo.querySelector('.feed-custom-uses-login-checkbox');
      const openLoginEditBtn = feedInfo.querySelector('.btn-edit-open-login');
      const confirmLoginEditBtn = feedInfo.querySelector('.btn-edit-confirm-login');
      const clearCookiesEditBtn = feedInfo.querySelector('.btn-edit-clear-cookies');
      const saveBtn = feedInfo.querySelector('.btn-save-edit');
      const cancelBtn = feedInfo.querySelector('.btn-cancel-edit');

      if (openLoginEditBtn) {
        openLoginEditBtn.addEventListener('click', async () => {
          const url = feed.fullUrl || feed.url;
          openLoginEditBtn.disabled = true;
          openLoginEditBtn.textContent = 'Logging in…';
          try {
            const res = await window.api.openCustomLogin(url, feed.username);
            if (res?.refreshError) {
              toast(`Login saved, but refresh failed: ${res.refreshError}`, 'error');
            } else {
              toast(`Re-logged in & refreshed @${feed.username}!`, 'success');
            }
          } catch (err) {
            toast('Login failed: ' + (err.message || err), 'error');
          } finally {
            await renderFeeds();
          }
        });
      }

      if (confirmLoginEditBtn) {
        confirmLoginEditBtn.addEventListener('click', async () => {
          confirmLoginEditBtn.disabled = true;
          confirmLoginEditBtn.textContent = 'Confirming…';
          try {
            const res = await window.api.confirmCustomLogin(feed.username);
            if (res?.refreshError) {
              toast(`Confirmed login, but refresh failed: ${res.refreshError}`, 'error');
            } else if (res?.confirmedCount > 1 && res?.domain) {
              toast(`Confirmed login for ${res.confirmedCount} feeds on ${res.domain} & refreshed @${feed.username}!`, 'success');
            } else {
              toast(`Confirmed login & refreshed @${feed.username}!`, 'success');
            }
          } catch (err) {
            toast('Failed to confirm login: ' + (err.message || err), 'error');
          } finally {
            await renderFeeds();
          }
        });
      }

      if (clearCookiesEditBtn) {
        clearCookiesEditBtn.addEventListener('click', async () => {
          if (!confirm(`Clear all login cookies and storage for "${feed.alias || feed.username}"? You will need to log in again if this site requires authentication.`)) return;
          try {
            await window.api.logoutCustomFeed(feed.username);
            toast(`Cleared site cookies for @${feed.username}`, 'info');
            await renderFeeds();
          } catch (err) {
            toast('Failed to clear cookies: ' + (err.message || err), 'error');
          }
        });
      }

      renameInput.focus();
      renameInput.select();

      const doSave = async () => {
        const newAlias = renameInput.value.trim() || currentAlias;
        const filterVal = filterInput.value.trim();
        const filterKeywords = filterVal
          ? filterVal.split(/[,\n]+/).map(s => s.trim()).filter(Boolean)
          : [];
        const usesLoginVal = usesLoginCheckbox ? usesLoginCheckbox.checked : undefined;

        saveBtn.disabled = true;
        saveBtn.textContent = 'Saving…';
        try {
          await window.api.renameFeed(feed.username, platform, newAlias, filterKeywords, usesLoginVal);
          toast('Feed updated!', 'success');
        } catch (err) {
          toast('Failed to update feed: ' + (err.message || err), 'error');
        } finally {
          await renderFeeds();
        }
      };

      saveBtn.addEventListener('click', doSave);
      cancelBtn.addEventListener('click', () => renderFeeds({ useCache: true }));

      const handleKey = (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          doSave();
        } else if (e.key === 'Escape') {
          e.preventDefault();
          renderFeeds({ useCache: true });
        }
      };

      renameInput.addEventListener('keydown', handleKey);
      filterInput.addEventListener('keydown', handleKey);
    });

    const handleCustomSetupAndLogin = async (triggerBtn = null) => {
      const setupBtn = triggerBtn || card.querySelector('.btn-reconfigure');
      const inlineReloginBtn = card.querySelector('.btn-inline-relogin');
      if (setupBtn) setBtnLoading(setupBtn, true);
      if (inlineReloginBtn) {
        inlineReloginBtn.disabled = true;
        inlineReloginBtn.textContent = 'Opening…';
      }
      try {
        const res = await window.api.reconfigureCustomFeed(feed.username);
        if (res?.loginOnly) {
          if (res.refreshError) {
            toast(`Login saved, but refresh failed: ${res.refreshError}`, 'error');
          } else {
            toast(`Login saved & refreshed "${feed.alias || feed.username}"!`, 'success');
          }
        } else {
          toast(`Feed setup updated for "${feed.alias || feed.username}"!`, 'success');
        }
        await renderFeeds();
      } catch (err) {
        const msg = err?.message || String(err || '');
        if (msg.includes('cancelled') || msg.includes('closed')) {
          toast('Setup closed', 'info');
        } else {
          toast(msg || 'Failed to update feed setup', 'error');
        }
      } finally {
        if (setupBtn) setBtnLoading(setupBtn, false);
        if (inlineReloginBtn) {
          inlineReloginBtn.disabled = false;
          inlineReloginBtn.textContent = '🔑 Fix / Log In';
        }
        window.focus();
      }
    };

    card.querySelector('.btn-reconfigure').addEventListener('click', async (e) => {
      const btn = e.currentTarget;
      if (platform === 'custom') {
        await handleCustomSetupAndLogin(btn);
      } else if (platform === 'reddit') {
        openRedditModal(feed.fullUrl || feed.url, feed);
      } else if (platform === 'telegram') {
        openTelegramModal(feed);
      } else if (platform === 'calendar') {
        openCalendarModal(feed);
      } else {
        openReconfigureModal(feed);
      }
    });

    card.querySelector('.btn-refresh').addEventListener('click', async (e) => {
      const btn = e.currentTarget;
      setBtnLoading(btn, true);
      try {
        await window.api.refreshFeed(feed.username, platform);
        toast(`@${feed.username} refreshed!`, 'success');
        await renderFeeds();
      } catch (err) {
        toast(`Failed to refresh @${feed.username}`, 'error');
      } finally {
        setBtnLoading(btn, false);
        window.focus();
      }
    });

    card.querySelector('.btn-boost').addEventListener('click', async () => {
      try {
        const updated = await window.api.toggleFeedBoost(feed.username, platform);
        toast(updated.boosted ? `@${feed.username} boosted` : `@${feed.username} boost off`, 'success');
        await renderFeeds();
      } catch (err) {
        toast(`Failed to toggle boost for @${feed.username}`, 'error');
      } finally {
        window.focus();
      }
    });

    card.querySelector('.btn-remove').addEventListener('click', async () => {
      if (!confirm(`Remove feed @${feed.username}?`)) return;
      try {
        await window.api.removeFeed(feed.username, platform);
        toast(`@${feed.username} removed`, 'success');
        await renderFeeds();
      } catch (err) {
        toast(`Failed to remove @${feed.username}: ${err.message || err}`, 'error');
      } finally {
        window.focus();
      }
    });

    if (platform === 'custom') {
      const setupBtn = card.querySelector('.btn-reconfigure');
      const loginBadge = card.querySelector('.feed-custom-login-badge');
      const inlineReloginBtn = card.querySelector('.btn-inline-relogin');
      const inlineConfirmBtn = card.querySelector('.btn-inline-confirm-login');

      const handleConfirmLogin = async () => {
        if (inlineConfirmBtn) {
          inlineConfirmBtn.disabled = true;
          inlineConfirmBtn.textContent = 'Verifying & refreshing…';
        }
        if (setupBtn) setBtnLoading(setupBtn, true);
        toast(`Confirming login & refreshing @${feed.username}…`, 'info');
        try {
          const res = await window.api.confirmCustomLogin(feed.username);
          if (res?.refreshError) {
            toast(`Confirmed login, but refresh failed: ${res.refreshError}`, 'error');
          } else if (res?.confirmedCount > 1 && res?.domain) {
            toast(`Confirmed login for ${res.confirmedCount} feeds on ${res.domain} & refreshed @${feed.username}!`, 'success');
          } else {
            toast(`Confirmed login & refreshed @${feed.username}!`, 'success');
          }
        } catch (err) {
          toast(`Failed to confirm login: ${err.message || err}`, 'error');
        } finally {
          if (inlineConfirmBtn) {
            inlineConfirmBtn.disabled = false;
            inlineConfirmBtn.textContent = '✓ Confirm Logged In';
          }
          if (setupBtn) setBtnLoading(setupBtn, false);
          await renderFeeds();
          window.focus();
        }
      };

      const handleCustomLoginContextMenu = async (e) => {
        e.preventDefault();
        const feedLabel = feed.alias || feed.username;

        const confirmDirect = confirm(
          `Custom Website Login for "${feedLabel}":\n\n` +
          `• Click OK to manually confirm this feed is LOGGED IN and refresh now.\n` +
          `• Click Cancel for other options (open website, clear cookies, toggle).`
        );
        if (confirmDirect) {
          await handleConfirmLogin();
          return;
        }

        const openSetup = confirm(
          `Open setup & login window for "${feedLabel}"?\n\n` +
          `• Click OK to open the website to sign in or redo item selection.\n` +
          `• Click Cancel for cookie and public/private options.`
        );
        if (openSetup) {
          handleCustomSetupAndLogin(setupBtn);
          return;
        }

        if (feed.usesLogin) {
          const action = confirm(
            `Session options for "${feedLabel}":\n\n` +
            `• Click OK to clear site cookies & log out.\n` +
            `• Click Cancel to mark as a public feed (🔓 No Login required).`
          );
          try {
            if (action) {
              await window.api.logoutCustomFeed(feed.username);
              toast(`Cleared site cookies for @${feed.username}`, 'info');
              await renderFeeds();
            } else {
              await window.api.toggleCustomLogin(feed.username, false);
              toast(`Marked @${feed.username} as public (no login)`, 'info');
              await renderFeeds();
            }
          } catch (err) {
            toast(`Failed to update custom feed session: ${err.message || err}`, 'error');
          }
        } else {
          if (confirm(`Mark "${feedLabel}" as requiring login credentials (🔐 Uses Login)?`)) {
            try {
              await window.api.toggleCustomLogin(feed.username, true);
              toast(`Marked @${feed.username} as using login credentials`, 'success');
              await renderFeeds();
            } catch (err) {
              toast(`Failed to update custom feed login state: ${err.message || err}`, 'error');
            }
          }
        }
      };

      if (setupBtn) {
        setupBtn.addEventListener('contextmenu', handleCustomLoginContextMenu);
      }
      if (loginBadge) {
        loginBadge.addEventListener('click', () => handleCustomSetupAndLogin(setupBtn));
        loginBadge.addEventListener('contextmenu', handleCustomLoginContextMenu);
      }
      if (inlineReloginBtn) {
        inlineReloginBtn.addEventListener('click', () => handleCustomSetupAndLogin(setupBtn));
      }
      if (inlineConfirmBtn) {
        inlineConfirmBtn.addEventListener('click', handleConfirmLogin);
      }
    }

    return card;
}

function getDomainFaviconUrl(rawUrl) {
  if (!rawUrl) return null;
  try {
    const parsed = new URL(rawUrl);
    const host = parsed.hostname;
    if (!host) return null;
    return `https://www.google.com/s2/favicons?domain=${encodeURIComponent(host)}&sz=128`;
  } catch {
    return null;
  }
}

function createEmptyState() {
  const div = document.createElement('div');
  div.className = 'empty-state';
  div.id = 'empty-state';
  div.innerHTML = `
    <div class="empty-icon">📡</div>
    <p>No feeds yet.</p>
    <p class="subtle">Login to a platform, then add a profile URL above — or paste any website URL to create a custom feed.</p>
  `;
  return div;
}

// ── Refresh All ─────────────────────────────────────────────────────────

async function refreshAll() {
  setBtnLoading(btnRefreshAll, true);
  try {
    const results = await window.api.refreshAll();
    const ok = results.filter((r) => r.success).length;
    const fail = results.filter((r) => !r.success).length;
    toast(`Refreshed ${ok} feed(s)${fail ? `, ${fail} failed` : ''}`, fail ? 'error' : 'success');
    await renderFeeds();
  } catch (err) {
    toast('Failed to refresh feeds', 'error');
  } finally {
    setBtnLoading(btnRefreshAll, false);
  }
}

// ── Export OPML ─────────────────────────────────────────────────────────

async function exportOpml() {
  setBtnLoading(btnCopyOpml, true);
  try {
    const feeds = await window.api.getFeeds();
    if (feeds.length === 0) {
      toast('No feeds to export', 'error');
      return;
    }

    // Group feeds by platform
    const groups = {};
    for (const feed of feeds) {
      const platform = feed.platform || 'instagram';
      const category = platform === 'telegram' ? 'Telegram' :
        platform === 'reddit' ? 'Reddit' :
        platform === 'calendar' ? 'Calendar' :
        platform === 'twitter' ? 'Twitter' :
        platform === 'facebook' ? 'Facebook' :
        platform === 'linkedin' ? 'LinkedIn' :
        platform === 'txt' ? 'Text' :
        platform === 'custom' ? 'Custom' : 'Instagram';
      if (!groups[category]) groups[category] = [];
      groups[category].push(feed);
    }

    const result = await window.api.exportOpml(groups, tunnelDomain);
    if (result.success) {
      const folderName = result.exportDir ? result.exportDir.split(/[/\\]/).pop() : 'folder';
      toast(`Exported ${result.fileCount} OPML file(s) to ${folderName}`, 'success');
      pulseSuccess(btnCopyOpml);
    } else {
      toast(result.error || 'Export failed', 'error');
    }
  } finally {
    setBtnLoading(btnCopyOpml, false);
  }
}

// ── Helpers ─────────────────────────────────────────────────────────────

function setBtnLoading(btn, loading) {
  if (!btn) return;
  const spinner = btn.querySelector('.btn-spinner');
  const text = btn.querySelector('.btn-text');
  btn.disabled = loading;
  if (btn.classList.contains('btn-icon-action')) {
    if (spinner) {
      btn.classList.toggle('is-busy', loading);
    }
    return;
  }
  btn.classList.toggle('is-busy', loading);
  if (spinner) spinner.style.display = loading ? '' : 'none';
  if (text) text.style.display = loading ? 'none' : '';
}

function pulseSuccess(btn) {
  btn.classList.add('is-success');
  setTimeout(() => btn.classList.remove('is-success'), 700);
}

function copyToClipboard(text) {
  navigator.clipboard.writeText(text).catch(() => {
    // Fallback
    const el = document.createElement('textarea');
    el.value = text;
    document.body.appendChild(el);
    el.select();
    document.execCommand('copy');
    document.body.removeChild(el);
  });
}

function formatTimeAgo(isoString) {
  if (!isoString) return 'never';
  const ts = new Date(isoString).getTime();
  if (Number.isNaN(ts)) return 'never';
  const diff = Date.now() - ts;
  const mins = Math.floor(diff / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  return `${days}d ago`;
}

function escapeHtml(text) {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function toast(message, type = 'success') {
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.textContent = message;
  document.body.appendChild(el);
  setTimeout(() => {
    el.style.opacity = '0';
    el.style.transition = 'opacity 0.3s';
    setTimeout(() => el.remove(), 300);
  }, 3000);
}

// ── Reddit Feed Builder Modal ───────────────────────────────────────────

const redditModalOverlay = $('#reddit-modal-overlay');
const btnOpenRedditModal = $('#btn-open-reddit-modal');
const btnCloseRedditModal = $('#btn-close-reddit-modal');
const btnCancelRedditModal = $('#btn-cancel-reddit-modal');
const btnSubmitRedditModal = $('#btn-submit-reddit-modal');

const redditTypeTabs = document.querySelectorAll('.reddit-type-tab');
const redditViews = {
  subreddit: $('#reddit-view-subreddit'),
  search: $('#reddit-view-search'),
  user: $('#reddit-view-user'),
  direct: $('#reddit-view-direct'),
};

const redditSubName = $('#reddit-sub-name');
const redditSubSortPills = document.querySelectorAll('#reddit-sub-sort-pills .reddit-pill');
const redditSubTimeframeGroup = $('#reddit-sub-timeframe-group');
const redditSubTimeframePills = document.querySelectorAll('#reddit-sub-timeframe-pills .reddit-pill');

const redditSearchSub = $('#reddit-search-sub');
const redditSearchQuery = $('#reddit-search-query');
const redditSearchSortPills = document.querySelectorAll('#reddit-search-sort-pills .reddit-pill');
const redditSearchTimeframeGroup = $('#reddit-search-timeframe-group');
const redditSearchTimeframePills = document.querySelectorAll('#reddit-search-timeframe-pills .reddit-pill');

const redditFlairInput = $('#reddit-flair-input');
const btnAddFlairTag = $('#btn-add-flair-tag');
const redditFlairsList = $('#reddit-flairs-list');
const redditFlairModeRow = $('#reddit-flair-mode-row');
const redditFlairModeRadios = document.querySelectorAll('input[name="reddit-flair-mode"]');

const redditKeywordInput = $('#reddit-keyword-input');
const btnAddKeywordTag = $('#btn-add-keyword-tag');
const redditKeywordsList = $('#reddit-keywords-list');

const btnToggleRawQuery = $('#btn-toggle-raw-query');

const redditUserName = $('#reddit-user-name');
const redditUserSortPills = document.querySelectorAll('#reddit-user-sort-pills .reddit-pill');

const redditPasteUrl = $('#reddit-paste-url');
const redditDirectLink = $('#reddit-direct-link');
const redditCustomAlias = $('#reddit-custom-alias');
const redditPreviewUrl = $('#reddit-preview-url');
const redditModalError = $('#reddit-modal-error');

let activeRedditTab = 'subreddit';
let userCustomizedAlias = false;
let editingRedditFeed = null;

let selectedFlairs = [];
let selectedKeywords = [];
let flairMatchMode = 'OR';
let isManualQueryEditing = false;

function extractTagsFromQuery(queryStr) {
  if (!queryStr || typeof queryStr !== 'string') return { flairs: [], keywords: [], mode: 'OR' };
  const flairs = [];
  const flairRegex = /flair:(?:"([^"]+)"|(\S+))/gi;
  let match;
  while ((match = flairRegex.exec(queryStr)) !== null) {
    const flairVal = match[1] || match[2];
    if (flairVal && !flairs.includes(flairVal)) {
      flairs.push(flairVal);
    }
  }

  let mode = 'OR';
  if (flairs.length > 1 && (/\)\s*AND\s*\(|flair:[^)]+\s+AND\s+flair:/i.test(queryStr))) {
    mode = 'AND';
  }

  const remaining = queryStr
    .replace(/\(\s*flair:[^)]+\)/gi, '')
    .replace(/flair:(?:"[^"]+"|\S+)/gi, '')
    .replace(/\b(OR|AND)\b/gi, ' ')
    .replace(/[()]/g, ' ')
    .trim();

  const keywords = [];
  if (remaining) {
    const kwRegex = /"([^"]+)"|(\S+)/g;
    let kwMatch;
    while ((kwMatch = kwRegex.exec(remaining)) !== null) {
      const kw = kwMatch[1] || kwMatch[2];
      if (kw && !keywords.includes(kw)) {
        keywords.push(kw);
      }
    }
  }
  return { flairs, keywords, mode };
}

function buildSearchQueryString(flairs, keywords, mode = 'OR') {
  let flairPart = '';
  if (flairs.length === 1) {
    flairPart = `flair:"${flairs[0]}"`;
  } else if (flairs.length > 1) {
    const joined = flairs.map((f) => `flair:"${f}"`).join(` ${mode} `);
    flairPart = `(${joined})`;
  }

  let keywordPart = '';
  if (keywords.length > 0) {
    keywordPart = keywords.map((kw) => {
      if (kw.includes(' ') && !kw.startsWith('"')) {
        return `"${kw}"`;
      }
      return kw;
    }).join(' ');
  }

  if (flairPart && keywordPart) {
    return `${flairPart} ${keywordPart}`;
  }
  return flairPart || keywordPart || '';
}

function rebuildSearchQueryFromTags() {
  if (!isManualQueryEditing && redditSearchQuery) {
    redditSearchQuery.value = buildSearchQueryString(selectedFlairs, selectedKeywords, flairMatchMode);
  }
  userCustomizedAlias = false;
  updateRedditBuilder();
}

function renderFlairTags() {
  if (!redditFlairsList) return;
  redditFlairsList.innerHTML = '';
  if (redditFlairModeRow) {
    redditFlairModeRow.style.display = selectedFlairs.length > 1 ? 'flex' : 'none';
  }
  selectedFlairs.forEach((flair) => {
    const chip = document.createElement('span');
    chip.className = 'reddit-tag-chip flair-chip';
    chip.innerHTML = `<span class="chip-icon">🏷️</span><span class="chip-text">${escapeHtml(flair)}</span><button type="button" class="chip-remove" title="Remove flair" aria-label="Remove flair">✕</button>`;
    chip.querySelector('.chip-remove')?.addEventListener('click', (e) => {
      e.stopPropagation();
      removeFlairTag(flair);
    });
    redditFlairsList.appendChild(chip);
  });
}

function renderKeywordTags() {
  if (!redditKeywordsList) return;
  redditKeywordsList.innerHTML = '';
  selectedKeywords.forEach((kw) => {
    const chip = document.createElement('span');
    chip.className = 'reddit-tag-chip keyword-chip';
    chip.innerHTML = `<span class="chip-icon">🔍</span><span class="chip-text">${escapeHtml(kw)}</span><button type="button" class="chip-remove" title="Remove keyword" aria-label="Remove keyword">✕</button>`;
    chip.querySelector('.chip-remove')?.addEventListener('click', (e) => {
      e.stopPropagation();
      removeKeywordTag(kw);
    });
    redditKeywordsList.appendChild(chip);
  });
}

function addFlairTag(flair) {
  const clean = flair.trim().replace(/^flair:\s*/i, '').replace(/^"|"$/g, '').trim();
  if (!clean) return;
  if (!selectedFlairs.some((f) => f.toLowerCase() === clean.toLowerCase())) {
    selectedFlairs.push(clean);
    isManualQueryEditing = false;
    renderFlairTags();
    rebuildSearchQueryFromTags();
  }
  if (redditFlairInput) redditFlairInput.value = '';
}

function removeFlairTag(flair) {
  selectedFlairs = selectedFlairs.filter((f) => f !== flair);
  isManualQueryEditing = false;
  renderFlairTags();
  rebuildSearchQueryFromTags();
}

function addKeywordTag(kw) {
  const clean = kw.trim().replace(/^"|"$/g, '').trim();
  if (!clean) return;
  if (!selectedKeywords.some((k) => k.toLowerCase() === clean.toLowerCase())) {
    selectedKeywords.push(clean);
    isManualQueryEditing = false;
    renderKeywordTags();
    rebuildSearchQueryFromTags();
  }
  if (redditKeywordInput) redditKeywordInput.value = '';
}

function removeKeywordTag(kw) {
  selectedKeywords = selectedKeywords.filter((k) => k !== kw);
  isManualQueryEditing = false;
  renderKeywordTags();
  rebuildSearchQueryFromTags();
}

function cleanSubName(str) {
  if (!str) return '';
  return str.trim().replace(/^https?:\/\/(?:www\.|old\.|new\.)?reddit\.com\/r\//i, '').replace(/^[\\/]?r[\\/]/i, '').replace(/[\\/].*$/, '').trim();
}

function cleanUserName(str) {
  if (!str) return '';
  return str.trim().replace(/^https?:\/\/(?:www\.|old\.|new\.)?reddit\.com\/(?:user|u)\//i, '').replace(/^[\\/]?(?:user|u)[\\/]/i, '').replace(/[\\/].*$/, '').trim();
}

function getActivePillValue(pills, dataAttr) {
  for (const pill of pills) {
    if (pill.classList.contains('is-active')) {
      return pill.dataset[dataAttr];
    }
  }
  return '';
}

function setActivePill(pills, dataAttr, value) {
  pills.forEach((p) => {
    if (p.dataset[dataAttr] === value) {
      p.classList.add('is-active');
    } else {
      p.classList.remove('is-active');
    }
  });
}

function updateRedditBuilder() {
  if (!redditPreviewUrl) return;
  let targetUrl = '';
  let suggestedAlias = '';

  if (activeRedditTab === 'subreddit') {
    const rawSub = (redditSubName ? redditSubName.value : '') || '';
    const sub = cleanSubName(rawSub) || 'technology';
    const sort = getActivePillValue(redditSubSortPills, 'sort') || 'hot';

    if (sort === 'top') {
      if (redditSubTimeframeGroup) redditSubTimeframeGroup.style.display = 'flex';
      const time = getActivePillValue(redditSubTimeframePills, 'time') || 'week';
      targetUrl = `https://www.reddit.com/r/${sub}/top/?t=${time}`;
    } else {
      if (redditSubTimeframeGroup) redditSubTimeframeGroup.style.display = 'none';
      targetUrl = `https://www.reddit.com/r/${sub}/${sort === 'hot' ? '' : sort + '/'}`;
    }
    suggestedAlias = `r/${sub}`;
  } else if (activeRedditTab === 'search') {
    const rawSub = redditSearchSub ? redditSearchSub.value : '';
    const sub = cleanSubName(rawSub);
    const query = (redditSearchQuery ? redditSearchQuery.value : '').trim();
    const sort = getActivePillValue(redditSearchSortPills, 'sort') || 'new';

    const needsTime = sort === 'top' || sort === 'relevance';
    if (redditSearchTimeframeGroup) redditSearchTimeframeGroup.style.display = needsTime ? 'flex' : 'none';
    const time = getActivePillValue(redditSearchTimeframePills, 'time') || 'all';

    const qParam = encodeURIComponent(query || 'query');
    const timeParam = needsTime ? `&t=${time}` : '';

    if (sub) {
      targetUrl = `https://www.reddit.com/r/${sub}/search/?q=${qParam}&restrict_sr=1&sort=${sort}${timeParam}`;
      suggestedAlias = `r/${sub}`;
    } else {
      targetUrl = `https://www.reddit.com/search/?q=${qParam}&sort=${sort}${timeParam}`;
      suggestedAlias = `Reddit`;
    }
  } else if (activeRedditTab === 'user') {
    const rawUser = redditUserName ? redditUserName.value : '';
    const user = cleanUserName(rawUser) || 'username';
    const sort = getActivePillValue(redditUserSortPills, 'sort') || 'submitted';
    targetUrl = `https://www.reddit.com/user/${user}/${sort === 'submitted' ? 'submitted/' : sort + '/'}`;
    suggestedAlias = `u/${user}`;
  } else if (activeRedditTab === 'direct') {
    targetUrl = (redditPasteUrl ? redditPasteUrl.value : '').trim() || 'https://www.reddit.com/';
    suggestedAlias = (redditCustomAlias ? redditCustomAlias.value : '') || 'Reddit Feed';
  }

  redditPreviewUrl.textContent = targetUrl;
  if (!userCustomizedAlias && redditCustomAlias) {
    redditCustomAlias.value = suggestedAlias;
  }
}

async function openRedditModal(initialUrl = '', editFeed = null) {
  if (!redditModalOverlay) return;
  editingRedditFeed = editFeed || null;
  const redditModalTitle = redditModalOverlay.querySelector('.public-access-title h2');
  const redditSubmitText = btnSubmitRedditModal?.querySelector('.btn-text');
  if (redditModalTitle) {
    redditModalTitle.textContent = editingRedditFeed ? 'Reconfigure Reddit Feed' : 'Reddit Feed Builder';
  }
  if (redditSubmitText) {
    redditSubmitText.textContent = editingRedditFeed ? 'Save Feed Setup' : 'Add Reddit Feed';
  }
  if (redditModalError) {
    redditModalError.style.display = 'none';
    redditModalError.textContent = '';
  }
  userCustomizedAlias = false;
  if (redditDirectLink) redditDirectLink.checked = Boolean(editingRedditFeed && editingRedditFeed.directExternalLink);

  selectedFlairs = [];
  selectedKeywords = [];
  flairMatchMode = 'OR';
  isManualQueryEditing = false;
  if (redditFlairInput) redditFlairInput.value = '';
  if (redditKeywordInput) redditKeywordInput.value = '';
  if (redditSubName) redditSubName.value = '';
  if (redditSearchSub) redditSearchSub.value = '';
  if (redditSearchQuery) redditSearchQuery.value = '';
  if (redditUserName) redditUserName.value = '';
  if (redditPasteUrl) redditPasteUrl.value = '';
  if (redditCustomAlias) redditCustomAlias.value = '';
  setActivePill(redditSubSortPills, 'sort', 'hot');
  setActivePill(redditSubTimeframePills, 'time', 'week');
  setActivePill(redditSearchSortPills, 'sort', 'new');
  setActivePill(redditSearchTimeframePills, 'time', 'all');
  setActivePill(redditUserSortPills, 'sort', 'submitted');
  redditFlairModeRadios.forEach((r) => {
    r.checked = (r.value === 'OR');
  });

  const urlToParse = initialUrl || (editingRedditFeed ? (editingRedditFeed.fullUrl || editingRedditFeed.url || '') : (inputUrl ? inputUrl.value.trim() : ''));
  if (urlToParse && (urlToParse.includes('reddit.com') || /^r\/|^u\//i.test(urlToParse))) {
    try {
      const parsed = await window.api.parseRedditUrl(urlToParse);
      if (parsed) {
        const parsedType = parsed.redditType || parsed.type;
        const parsedTarget = parsed.subName || parsed.targetName || '';
        if (parsedType === 'subreddit') {
          switchRedditTab('subreddit');
          if (redditSubName) redditSubName.value = parsedTarget;
          if (parsed.sort) setActivePill(redditSubSortPills, 'sort', parsed.sort);
          if (parsed.timeframe) setActivePill(redditSubTimeframePills, 'time', parsed.timeframe);
        } else if (parsedType === 'search') {
          switchRedditTab('search');
          if (redditSearchSub) redditSearchSub.value = parsedTarget === 'all' ? '' : parsedTarget;
          if (parsed.query) {
            if (redditSearchQuery) redditSearchQuery.value = parsed.query;
            const extracted = extractTagsFromQuery(parsed.query);
            if (extracted.flairs.length > 0 || extracted.keywords.length > 0) {
              selectedFlairs = extracted.flairs;
              selectedKeywords = extracted.keywords;
              flairMatchMode = extracted.mode;
              redditFlairModeRadios.forEach((r) => {
                r.checked = (r.value === flairMatchMode);
              });
            }
          } else {
            if (redditSearchQuery) redditSearchQuery.value = '';
          }
          if (parsed.sort) setActivePill(redditSearchSortPills, 'sort', parsed.sort);
          if (parsed.timeframe) setActivePill(redditSearchTimeframePills, 'time', parsed.timeframe);
        } else if (parsedType === 'user') {
          switchRedditTab('user');
          if (redditUserName) redditUserName.value = parsedTarget.replace(/^u\//i, '');
          if (parsed.sort) setActivePill(redditUserSortPills, 'sort', parsed.sort);
        } else {
          switchRedditTab('direct');
          if (redditPasteUrl) redditPasteUrl.value = urlToParse;
        }
        const initialAlias = (editingRedditFeed && editingRedditFeed.alias) || parsed.alias;
        if (initialAlias && redditCustomAlias) {
          redditCustomAlias.value = initialAlias;
          userCustomizedAlias = true;
        }
      }
    } catch (e) {
      // Fallback: direct tab
      switchRedditTab('direct');
      if (redditPasteUrl) redditPasteUrl.value = urlToParse;
      if (editingRedditFeed && editingRedditFeed.alias && redditCustomAlias) {
        redditCustomAlias.value = editingRedditFeed.alias;
        userCustomizedAlias = true;
      }
    }
  } else {
    switchRedditTab('subreddit');
  }

  renderFlairTags();
  renderKeywordTags();
  updateRedditBuilder();
  redditModalOverlay.style.display = 'flex';

  // Focus appropriate input
  setTimeout(() => {
    if (activeRedditTab === 'subreddit' && redditSubName) redditSubName.focus();
    else if (activeRedditTab === 'search' && redditSearchQuery) redditSearchQuery.focus();
    else if (activeRedditTab === 'user' && redditUserName) redditUserName.focus();
    else if (activeRedditTab === 'direct' && redditPasteUrl) redditPasteUrl.focus();
  }, 100);
}

function closeRedditModal() {
  editingRedditFeed = null;
  if (redditModalOverlay) redditModalOverlay.style.display = 'none';
}

function switchRedditTab(tabName) {
  activeRedditTab = tabName;
  redditTypeTabs.forEach((tab) => {
    tab.classList.toggle('is-active', tab.dataset.tab === tabName);
  });
  Object.keys(redditViews).forEach((key) => {
    if (redditViews[key]) {
      redditViews[key].style.display = key === tabName ? 'flex' : 'none';
    }
  });
  updateRedditBuilder();
}

function setupRedditModal() {
  if (!redditModalOverlay) return;

  btnOpenRedditModal?.addEventListener('click', () => openRedditModal());
  btnCloseRedditModal?.addEventListener('click', closeRedditModal);
  btnCancelRedditModal?.addEventListener('click', closeRedditModal);

  redditModalOverlay.addEventListener('click', (e) => {
    if (e.target === redditModalOverlay) closeRedditModal();
  });

  // Tab buttons
  redditTypeTabs.forEach((tab) => {
    tab.addEventListener('click', () => {
      switchRedditTab(tab.dataset.tab);
    });
  });

  // Pill groups
  function wirePillGroup(pills) {
    pills.forEach((pill) => {
      pill.addEventListener('click', () => {
        pills.forEach((p) => p.classList.remove('is-active'));
        pill.classList.add('is-active');
        updateRedditBuilder();
      });
    });
  }

  wirePillGroup(redditSubSortPills);
  wirePillGroup(redditSubTimeframePills);
  wirePillGroup(redditSearchSortPills);
  wirePillGroup(redditSearchTimeframePills);
  wirePillGroup(redditUserSortPills);

  // Input events
  redditSubName?.addEventListener('input', () => {
    userCustomizedAlias = false;
    updateRedditBuilder();
  });
  redditSearchSub?.addEventListener('input', () => {
    userCustomizedAlias = false;
    updateRedditBuilder();
  });
  redditSearchQuery?.addEventListener('input', () => {
    isManualQueryEditing = true;
    userCustomizedAlias = false;
    updateRedditBuilder();
  });

  // Flair input events
  redditFlairInput?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      addFlairTag(redditFlairInput.value);
    }
  });
  btnAddFlairTag?.addEventListener('click', (e) => {
    e.preventDefault();
    if (redditFlairInput) addFlairTag(redditFlairInput.value);
  });

  // Keyword input events
  redditKeywordInput?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      addKeywordTag(redditKeywordInput.value);
    }
  });
  btnAddKeywordTag?.addEventListener('click', (e) => {
    e.preventDefault();
    if (redditKeywordInput) addKeywordTag(redditKeywordInput.value);
  });

  // Flair mode radios (OR vs AND)
  redditFlairModeRadios.forEach((radio) => {
    radio.addEventListener('change', () => {
      if (radio.checked) {
        flairMatchMode = radio.value;
        isManualQueryEditing = false;
        rebuildSearchQueryFromTags();
      }
    });
  });

  // Toggle raw query focus
  btnToggleRawQuery?.addEventListener('click', () => {
    if (redditSearchQuery) {
      redditSearchQuery.focus();
      redditSearchQuery.select();
    }
  });

  redditUserName?.addEventListener('input', () => {
    userCustomizedAlias = false;
    updateRedditBuilder();
  });

  let redditPasteDebounce = null;
  let redditPasteSeq = 0;
  redditPasteUrl?.addEventListener('input', () => {
    updateRedditBuilder();
    clearTimeout(redditPasteDebounce);
    const val = redditPasteUrl.value.trim();
    const seq = ++redditPasteSeq;
    if (!val) return;
    redditPasteDebounce = setTimeout(async () => {
      try {
        const parsed = await window.api.parseRedditUrl(val);
        if (seq !== redditPasteSeq) return;
        if (parsed && parsed.alias && redditCustomAlias && !userCustomizedAlias) {
          redditCustomAlias.value = parsed.alias;
        }
      } catch (_) {}
      if (seq === redditPasteSeq) updateRedditBuilder();
    }, 150);
  });

  redditCustomAlias?.addEventListener('input', () => {
    userCustomizedAlias = (redditCustomAlias.value.trim().length > 0);
  });

  // Submit button
  btnSubmitRedditModal?.addEventListener('click', async () => {
    if (redditModalError) {
      redditModalError.style.display = 'none';
      redditModalError.textContent = '';
    }

    const targetUrl = (redditPreviewUrl ? redditPreviewUrl.textContent : '').trim();
    if (!targetUrl || targetUrl === 'https://www.reddit.com/') {
      if (redditModalError) {
        redditModalError.textContent = 'Please configure a valid Reddit feed.';
        redditModalError.style.display = 'block';
      }
      return;
    }

    if (activeRedditTab === 'subreddit' && !cleanSubName(redditSubName ? redditSubName.value : '')) {
      if (redditModalError) {
        redditModalError.textContent = 'Please enter a subreddit name.';
        redditModalError.style.display = 'block';
      }
      redditSubName?.focus();
      return;
    }

    if (activeRedditTab === 'user' && !cleanUserName(redditUserName ? redditUserName.value : '')) {
      if (redditModalError) {
        redditModalError.textContent = 'Please enter a username.';
        redditModalError.style.display = 'block';
      }
      redditUserName?.focus();
      return;
    }

    const alias = (redditCustomAlias ? redditCustomAlias.value : '').trim() || undefined;
    const directExternalLink = Boolean(redditDirectLink && redditDirectLink.checked);
    const isEditing = Boolean(editingRedditFeed);

    btnSubmitRedditModal.disabled = true;
    const spinner = btnSubmitRedditModal.querySelector('.btn-spinner');
    const textSpan = btnSubmitRedditModal.querySelector('.btn-text');
    if (spinner) spinner.style.display = 'inline-block';
    if (textSpan) textSpan.textContent = isEditing ? 'Saving Setup…' : 'Adding Feed…';

    try {
      const payload = {
        targetUrl,
        fullUrl: targetUrl,
        alias,
        directExternalLink,
        category: 'Reddit',
        platform: 'reddit',
      };
      if (isEditing) {
        await window.api.reconfigureFeed(editingRedditFeed.username, 'reddit', payload);
      } else {
        await window.api.addFeed(payload);
      }
      closeRedditModal();
      await renderFeeds();
      toast(isEditing ? 'Reddit feed setup updated!' : 'Reddit feed added successfully!', 'success');
      if (!isEditing && inputUrl) {
        inputUrl.value = '';
        updateDetectedUrlBadge();
      }
    } catch (err) {
      if (redditModalError) {
        redditModalError.textContent = err.message || (isEditing ? 'Failed to update Reddit feed.' : 'Failed to add Reddit feed.');
        redditModalError.style.display = 'block';
      }
      toast(err.message || (isEditing ? 'Failed to update Reddit feed' : 'Failed to add Reddit feed'), 'error');
    } finally {
      btnSubmitRedditModal.disabled = false;
      if (spinner) spinner.style.display = 'none';
      if (textSpan) textSpan.textContent = editingRedditFeed ? 'Save Feed Setup' : 'Add Reddit Feed';
    }
  });

  updateRedditBuilder();
}

// ── Telegram Feed Builder & Channel Picker Modal ────────────────────────

const telegramModalOverlay = $('#telegram-modal');
const btnOpenTelegramModal = $('#btn-open-telegram-modal');
const btnCloseTelegramModal = $('#btn-close-telegram-modal');
const btnCancelTelegramModal = $('#btn-cancel-telegram-modal');
const btnSubmitTelegramModal = $('#btn-submit-telegram-modal');
const telegramModeTabs = document.querySelectorAll('#telegram-mode-tabs .reddit-mode-tab');
const telegramViewPublic = $('#telegram-view-public');
const telegramViewPrivate = $('#telegram-view-private');
const telegramPublicInput = $('#telegram-public-input');
const telegramPrivateInput = $('#telegram-private-input');
const telegramCustomAlias = $('#telegram-custom-alias');
const telegramModalError = $('#telegram-modal-error');
const btnTelegramModalLogin = $('#btn-telegram-modal-login');
const telegramAuthHint = $('#telegram-auth-hint');
const btnLoadTelegramChannels = $('#btn-load-telegram-channels');
const telegramChannelsPicker = $('#telegram-channels-picker');

let activeTelegramTab = 'public';
let editingTelegramFeed = null;

function updateTelegramModalAuthUI() {
  if (btnTelegramModalLogin) {
    btnTelegramModalLogin.textContent = tgLoggedIn ? '✓ Logged into Telegram' : 'Log into Telegram';
    btnTelegramModalLogin.classList.toggle('btn-primary', !tgLoggedIn);
  }
  if (telegramAuthHint) {
    telegramAuthHint.innerHTML = tgLoggedIn
      ? '<span class="subtle" style="color: #52c41a;">✓ Connected to Telegram — you can paste a private channel link or load your joined channels below.</span>'
      : '<span class="subtle">Log in once via QR code or phone number to fetch private channels you have joined.</span>';
  }
}

function switchTelegramTab(mode) {
  activeTelegramTab = mode;
  telegramModeTabs.forEach((tab) => {
    tab.classList.toggle('is-active', tab.dataset.mode === mode);
  });
  if (telegramViewPublic) telegramViewPublic.style.display = mode === 'public' ? 'flex' : 'none';
  if (telegramViewPrivate) telegramViewPrivate.style.display = mode === 'private' ? 'flex' : 'none';
  if (telegramModalError) {
    telegramModalError.style.display = 'none';
    telegramModalError.textContent = '';
  }
}

function openTelegramModal(editFeed = null, initialUrl = '') {
  if (!telegramModalOverlay) return;
  editingTelegramFeed = editFeed || null;
  const tgModalTitle = telegramModalOverlay.querySelector('.public-access-title h2');
  const tgSubmitText = btnSubmitTelegramModal?.querySelector('.btn-text');
  if (tgModalTitle) {
    tgModalTitle.textContent = editingTelegramFeed ? 'Reconfigure Telegram Feed' : 'Telegram Channel Feed';
  }
  if (tgSubmitText) {
    tgSubmitText.textContent = editingTelegramFeed ? 'Save Feed Setup' : 'Add Telegram Feed';
  }
  if (telegramModalError) {
    telegramModalError.style.display = 'none';
    telegramModalError.textContent = '';
  }
  if (telegramPublicInput) telegramPublicInput.value = '';
  if (telegramPrivateInput) telegramPrivateInput.value = '';
  if (telegramCustomAlias) telegramCustomAlias.value = '';
  updateTelegramModalAuthUI();

  if (editingTelegramFeed) {
    const isPriv = Boolean(
      editingTelegramFeed.isPrivate ||
      String(editingTelegramFeed.username || '').startsWith('c/') ||
      String(editingTelegramFeed.username || '').startsWith('invite/')
    );
    const existingUrl = editingTelegramFeed.fullUrl || editingTelegramFeed.url || '';
    if (isPriv) {
      switchTelegramTab('private');
      if (telegramPrivateInput) telegramPrivateInput.value = existingUrl;
    } else {
      switchTelegramTab('public');
      if (telegramPublicInput) telegramPublicInput.value = existingUrl;
    }
    if (telegramCustomAlias) telegramCustomAlias.value = editingTelegramFeed.alias || '';
  } else {
    const prefill = initialUrl || (inputUrl ? inputUrl.value.trim() : '');
    if (prefill && (prefill.includes('t.me') || prefill.includes('telegram') || /^tg:/i.test(prefill))) {
      if (prefill.includes('/c/') || prefill.includes('/+') || prefill.includes('joinchat/') || prefill.includes('#-')) {
        switchTelegramTab('private');
        if (telegramPrivateInput) telegramPrivateInput.value = prefill;
      } else {
        switchTelegramTab('public');
        if (telegramPublicInput) telegramPublicInput.value = prefill;
      }
    } else {
      switchTelegramTab('public');
    }
  }

  telegramModalOverlay.style.display = 'flex';
  setTimeout(() => {
    if (activeTelegramTab === 'public' && telegramPublicInput) telegramPublicInput.focus();
    else if (activeTelegramTab === 'private' && telegramPrivateInput) telegramPrivateInput.focus();
  }, 80);
}

function closeTelegramModal() {
  editingTelegramFeed = null;
  if (telegramModalOverlay) telegramModalOverlay.style.display = 'none';
}

function setupTelegramModal() {
  if (!telegramModalOverlay) return;

  btnOpenTelegramModal?.addEventListener('click', () => openTelegramModal());
  btnCloseTelegramModal?.addEventListener('click', closeTelegramModal);
  btnCancelTelegramModal?.addEventListener('click', closeTelegramModal);

  telegramModalOverlay.addEventListener('click', (e) => {
    if (e.target === telegramModalOverlay) closeTelegramModal();
  });

  telegramModeTabs.forEach((tab) => {
    tab.addEventListener('click', () => {
      switchTelegramTab(tab.dataset.mode);
    });
  });

  btnTelegramModalLogin?.addEventListener('click', () => {
    window.api.openTelegramLogin();
  });

  btnLoadTelegramChannels?.addEventListener('click', async () => {
    if (!tgLoggedIn) {
      toast('Please log into Telegram first', 'error');
      window.api.openTelegramLogin();
      return;
    }
    btnLoadTelegramChannels.disabled = true;
    btnLoadTelegramChannels.textContent = '⏳ Loading channels…';
    if (telegramChannelsPicker) {
      telegramChannelsPicker.style.display = 'block';
      telegramChannelsPicker.innerHTML = '<div class="subtle" style="padding: 8px;">Fetching your joined Telegram channels…</div>';
    }

    try {
      const channels = await window.api.listTelegramChannels();
      if (!channels || channels.length === 0) {
        telegramChannelsPicker.innerHTML = '<div class="subtle" style="padding: 8px;">No channels found in your Telegram dialog list.</div>';
      } else {
        telegramChannelsPicker.innerHTML = '';
        for (const ch of channels) {
          const row = document.createElement('div');
          row.style.cssText = 'display: flex; align-items: center; justify-content: space-between; padding: 6px 8px; border-radius: 6px; cursor: pointer; gap: 8px;';
          row.onmouseenter = () => { row.style.background = 'rgba(255,255,255,0.06)'; };
          row.onmouseleave = () => { row.style.background = 'transparent'; };

          const badge = ch.isPrivate
            ? '<span style="font-size: 11px; padding: 2px 6px; border-radius: 4px; background: rgba(250,173,20,0.18); color: #faad14;">🔒 Private</span>'
            : '<span style="font-size: 11px; padding: 2px 6px; border-radius: 4px; background: rgba(38,165,228,0.18); color: #26A5E4;">Public</span>';

          row.innerHTML = `
            <div style="min-width: 0; flex: 1;">
              <div style="font-weight: 600; font-size: 13px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;">${escapeHtml(ch.title)}</div>
              <div class="subtle" style="font-size: 11px;">${escapeHtml(ch.url)}</div>
            </div>
            ${badge}
          `;
          row.addEventListener('click', () => {
            if (telegramPrivateInput) telegramPrivateInput.value = ch.url;
            if (telegramCustomAlias) telegramCustomAlias.value = ch.title;
            toast(`Selected "${ch.title}"`, 'info');
          });
          telegramChannelsPicker.appendChild(row);
        }
      }
    } catch (err) {
      if (telegramChannelsPicker) {
        telegramChannelsPicker.innerHTML = `<div class="subtle" style="padding: 8px; color: #ff4d4f;">${escapeHtml(err.message || 'Failed to load channels')}</div>`;
      }
    } finally {
      btnLoadTelegramChannels.disabled = false;
      btnLoadTelegramChannels.textContent = 'Load My Channels';
    }
  });

  btnSubmitTelegramModal?.addEventListener('click', async () => {
    if (telegramModalError) {
      telegramModalError.style.display = 'none';
      telegramModalError.textContent = '';
    }

    let rawTarget = activeTelegramTab === 'public'
      ? (telegramPublicInput ? telegramPublicInput.value.trim() : '')
      : (telegramPrivateInput ? telegramPrivateInput.value.trim() : '');

    if (!rawTarget) {
      if (telegramModalError) {
        telegramModalError.textContent = activeTelegramTab === 'public'
          ? 'Please enter a public Telegram channel URL or @handle (e.g. t.me/example_channel).'
          : 'Please enter a private channel link (e.g. https://t.me/c/123456789/1 or https://t.me/+InviteHash) or select one from your channels.';
        telegramModalError.style.display = 'block';
      }
      return;
    }

    // If user typed a bare channel handle in the public tab (e.g. "example_channel" or "@example_channel"), normalize to t.me/<handle>
    if (activeTelegramTab === 'public' && !rawTarget.includes('/') && !rawTarget.startsWith('tg:')) {
      rawTarget = `https://t.me/${rawTarget.replace(/^@/, '')}`;
    }

    const alias = (telegramCustomAlias ? telegramCustomAlias.value.trim() : '') || undefined;
    const isEditing = Boolean(editingTelegramFeed);

    btnSubmitTelegramModal.disabled = true;
    const spinner = btnSubmitTelegramModal.querySelector('.btn-spinner');
    const textSpan = btnSubmitTelegramModal.querySelector('.btn-text');
    if (spinner) spinner.style.display = 'inline-block';
    if (textSpan) textSpan.textContent = isEditing ? 'Saving Setup…' : 'Adding Feed…';

    try {
      const payload = alias ? { url: rawTarget, alias } : rawTarget;
      if (isEditing) {
        await window.api.reconfigureFeed(editingTelegramFeed.username, 'telegram', payload);
      } else {
        await window.api.addFeed(payload);
      }
      closeTelegramModal();
      if (telegramPublicInput) telegramPublicInput.value = '';
      if (telegramPrivateInput) telegramPrivateInput.value = '';
      if (telegramCustomAlias) telegramCustomAlias.value = '';
      if (!isEditing && inputUrl) {
        inputUrl.value = '';
        updateDetectedUrlBadge();
      }
      await renderFeeds();
      toast(isEditing ? 'Telegram feed setup updated!' : 'Telegram channel feed added!', 'success');
    } catch (err) {
      if (telegramModalError) {
        telegramModalError.textContent = err.message || (isEditing ? 'Failed to update Telegram feed.' : 'Failed to add Telegram feed.');
        telegramModalError.style.display = 'block';
      }
      toast(err.message || (isEditing ? 'Failed to update Telegram feed' : 'Failed to add Telegram feed'), 'error');
    } finally {
      btnSubmitTelegramModal.disabled = false;
      if (spinner) spinner.style.display = 'none';
      if (textSpan) textSpan.textContent = editingTelegramFeed ? 'Save Feed Setup' : 'Add Telegram Feed';
    }
  });
}

// ── Calendar Feed Builder Modal ─────────────────────────────────────────

const calendarModalOverlay = $('#calendar-modal');
const btnOpenCalendarModal = $('#btn-open-calendar-modal');
const btnCloseCalendarModal = $('#btn-close-calendar-modal');
const btnCancelCalendarModal = $('#btn-cancel-calendar-modal');
const btnSubmitCalendarModal = $('#btn-submit-calendar-modal');
const calendarModeTabs = document.querySelectorAll('#calendar-mode-tabs .reddit-mode-tab');
const calendarViewOnline = $('#calendar-view-online');
const calendarViewFile = $('#calendar-view-file');
const calendarUrlInput = $('#calendar-url-input');
const calendarFileInput = $('#calendar-file-input');
const btnBrowseCalendarFile = $('#btn-browse-calendar-file');
const calendarCustomAlias = $('#calendar-custom-alias');
const calendarPreviewCard = $('#calendar-preview-card');
const calendarPreviewUrl = $('#calendar-preview-url');
const calendarModalError = $('#calendar-modal-error');

let activeCalendarTab = 'online';
let editingCalendarFeed = null;
let calendarPreviewSeq = 0;
let calendarPreviewDebounce = null;

function switchCalendarTab(mode) {
  activeCalendarTab = mode;
  calendarModeTabs.forEach((tab) => {
    tab.classList.toggle('is-active', tab.dataset.mode === mode);
  });
  if (calendarViewOnline) calendarViewOnline.style.display = mode === 'online' ? 'flex' : 'none';
  if (calendarViewFile) calendarViewFile.style.display = mode === 'file' ? 'flex' : 'none';
  if (calendarModalError) {
    calendarModalError.style.display = 'none';
    calendarModalError.textContent = '';
  }
  updateCalendarPreview();
}

function scheduleCalendarPreview() {
  clearTimeout(calendarPreviewDebounce);
  calendarPreviewDebounce = setTimeout(() => {
    updateCalendarPreview();
  }, 150);
}

async function updateCalendarPreview() {
  if (!calendarPreviewCard || !calendarPreviewUrl) return;
  const seq = ++calendarPreviewSeq;
  const raw = activeCalendarTab === 'online'
    ? (calendarUrlInput ? calendarUrlInput.value.trim() : '')
    : (calendarFileInput ? calendarFileInput.value.trim() : '');

  if (!raw) {
    calendarPreviewCard.style.display = 'none';
    calendarPreviewUrl.textContent = '';
    return;
  }

  try {
    const parsed = await window.api.parseCalendarUrl(raw);
    if (seq !== calendarPreviewSeq) return;
    if (parsed && parsed.fullUrl) {
      calendarPreviewCard.style.display = '';
      calendarPreviewUrl.textContent = `${parsed.calendarProviderLabel || 'Calendar'}: ${parsed.fullUrl}`;
    } else {
      calendarPreviewCard.style.display = 'none';
    }
  } catch (_) {
    if (seq === calendarPreviewSeq) {
      calendarPreviewCard.style.display = 'none';
    }
  }
}

function openCalendarModal(editFeed = null, initialUrl = '') {
  if (!calendarModalOverlay) return;
  editingCalendarFeed = editFeed || null;
  const calModalTitle = calendarModalOverlay.querySelector('.public-access-title h2');
  const calSubmitText = btnSubmitCalendarModal?.querySelector('.btn-text');
  if (calModalTitle) {
    calModalTitle.textContent = editingCalendarFeed ? 'Reconfigure Calendar Feed' : 'Calendar to RSS Feed';
  }
  if (calSubmitText) {
    calSubmitText.textContent = editingCalendarFeed ? 'Save Feed Setup' : 'Add Calendar Feed';
  }
  if (calendarModalError) {
    calendarModalError.style.display = 'none';
    calendarModalError.textContent = '';
  }
  if (calendarUrlInput) calendarUrlInput.value = '';
  if (calendarFileInput) calendarFileInput.value = '';
  if (calendarCustomAlias) calendarCustomAlias.value = '';

  const prefill = editingCalendarFeed
    ? (editingCalendarFeed.fullUrl || editingCalendarFeed.url || '')
    : (initialUrl || (inputUrl ? inputUrl.value.trim() : ''));

  if (editingCalendarFeed) {
    if (prefill.startsWith('/') || prefill.startsWith('file://') || /^[a-zA-Z]:[\\/]/.test(prefill)) {
      switchCalendarTab('file');
      if (calendarFileInput) calendarFileInput.value = prefill;
    } else {
      switchCalendarTab('online');
      if (calendarUrlInput) calendarUrlInput.value = prefill;
    }
    if (calendarCustomAlias) calendarCustomAlias.value = editingCalendarFeed.alias || '';
  } else if (prefill) {
    const cleanPrefill = prefill.replace(/^calendar:/i, '').trim();
    if (cleanPrefill.startsWith('/') || cleanPrefill.startsWith('file://') || /^[a-zA-Z]:[\\/]/.test(cleanPrefill)) {
      switchCalendarTab('file');
      if (calendarFileInput) calendarFileInput.value = cleanPrefill;
    } else {
      switchCalendarTab('online');
      if (calendarUrlInput) calendarUrlInput.value = cleanPrefill;
    }
  } else {
    switchCalendarTab('online');
  }

  updateCalendarPreview();
  calendarModalOverlay.style.display = 'flex';
  setTimeout(() => {
    if (activeCalendarTab === 'online' && calendarUrlInput) calendarUrlInput.focus();
    else if (activeCalendarTab === 'file' && calendarFileInput) calendarFileInput.focus();
  }, 80);
}

function closeCalendarModal() {
  editingCalendarFeed = null;
  if (calendarModalOverlay) calendarModalOverlay.style.display = 'none';
}

function setupCalendarModal() {
  if (!calendarModalOverlay) return;

  btnOpenCalendarModal?.addEventListener('click', () => openCalendarModal());
  btnCloseCalendarModal?.addEventListener('click', closeCalendarModal);
  btnCancelCalendarModal?.addEventListener('click', closeCalendarModal);

  calendarModalOverlay.addEventListener('click', (e) => {
    if (e.target === calendarModalOverlay) closeCalendarModal();
  });

  calendarModeTabs.forEach((tab) => {
    tab.addEventListener('click', () => {
      switchCalendarTab(tab.dataset.mode);
    });
  });

  calendarUrlInput?.addEventListener('input', scheduleCalendarPreview);
  calendarFileInput?.addEventListener('input', scheduleCalendarPreview);

  btnBrowseCalendarFile?.addEventListener('click', async () => {
    try {
      const filePath = await window.api.pickCalendarFile();
      if (filePath && calendarFileInput) {
        calendarFileInput.value = filePath;
        updateCalendarPreview();
      }
    } catch (err) {
      toast(err.message || 'Could not pick file', 'error');
    }
  });

  btnSubmitCalendarModal?.addEventListener('click', async () => {
    if (calendarModalError) {
      calendarModalError.style.display = 'none';
      calendarModalError.textContent = '';
    }

    const rawTarget = activeCalendarTab === 'online'
      ? (calendarUrlInput ? calendarUrlInput.value.trim() : '')
      : (calendarFileInput ? calendarFileInput.value.trim() : '');

    if (!rawTarget) {
      if (calendarModalError) {
        calendarModalError.textContent = activeCalendarTab === 'online'
          ? 'Please enter a Google Calendar URL/ID, Outlook Live/365 published calendar link, or .ics URL.'
          : 'Please select or enter a path to a local .ics file.';
        calendarModalError.style.display = 'block';
      }
      return;
    }

    const alias = (calendarCustomAlias ? calendarCustomAlias.value.trim() : '') || undefined;
    const isEditing = Boolean(editingCalendarFeed);

    btnSubmitCalendarModal.disabled = true;
    const spinner = btnSubmitCalendarModal.querySelector('.btn-spinner');
    const textSpan = btnSubmitCalendarModal.querySelector('.btn-text');
    if (spinner) spinner.style.display = 'inline-block';
    if (textSpan) textSpan.textContent = isEditing ? 'Saving Setup…' : 'Adding Feed…';

    try {
      const payload = {
        url: rawTarget,
        targetUrl: rawTarget,
        alias,
        platform: 'calendar',
      };
      if (isEditing) {
        await window.api.reconfigureFeed(editingCalendarFeed.username, 'calendar', payload);
      } else {
        await window.api.addFeed(payload);
      }
      closeCalendarModal();
      if (calendarUrlInput) calendarUrlInput.value = '';
      if (calendarFileInput) calendarFileInput.value = '';
      if (calendarCustomAlias) calendarCustomAlias.value = '';
      if (!isEditing && inputUrl) {
        inputUrl.value = '';
        updateDetectedUrlBadge();
      }
      await renderFeeds();
      toast(isEditing ? 'Calendar feed setup updated!' : 'Calendar feed added!', 'success');
    } catch (err) {
      if (calendarModalError) {
        calendarModalError.textContent = err.message || (isEditing ? 'Failed to update Calendar feed.' : 'Failed to add Calendar feed.');
        calendarModalError.style.display = 'block';
      }
      toast(err.message || (isEditing ? 'Failed to update Calendar feed' : 'Failed to add Calendar feed'), 'error');
    } finally {
      btnSubmitCalendarModal.disabled = false;
      if (spinner) spinner.style.display = 'none';
      if (textSpan) textSpan.textContent = editingCalendarFeed ? 'Save Feed Setup' : 'Add Calendar Feed';
    }
  });
}

// ── Reconfigure Feed Modal (URL-based feeds) ────────────────────────────

const reconfigureModalOverlay = $('#reconfigure-modal');
const reconfigureModalTitle = $('#reconfigure-modal-title');
const btnCloseReconfigureModal = $('#btn-close-reconfigure-modal');
const btnCancelReconfigureModal = $('#btn-cancel-reconfigure-modal');
const btnSubmitReconfigureModal = $('#btn-submit-reconfigure-modal');
const reconfigureUrlInput = $('#reconfigure-url-input');
const reconfigureUrlHint = $('#reconfigure-url-hint');
const reconfigureAliasInput = $('#reconfigure-alias-input');
const reconfigureModalError = $('#reconfigure-modal-error');

let editingGenericFeed = null;

function openReconfigureModal(feed) {
  if (!reconfigureModalOverlay || !feed) return;
  editingGenericFeed = feed;
  const plat = feed.platform || 'instagram';
  const platLabel = plat === 'twitter' ? 'Twitter / X' :
    plat === 'facebook' ? 'Facebook' :
    plat === 'linkedin' ? 'LinkedIn' :
    plat === 'txt' ? 'Text (.txt)' :
    plat === 'instagram-stories' ? 'Instagram Stories' : 'Instagram';

  if (reconfigureModalTitle) {
    reconfigureModalTitle.textContent = `Reconfigure ${platLabel} Feed`;
  }
  if (reconfigureUrlInput) {
    reconfigureUrlInput.value = feed.fullUrl || feed.url || '';
  }
  if (reconfigureAliasInput) {
    reconfigureAliasInput.value = feed.alias || '';
  }
  if (reconfigureUrlHint) {
    reconfigureUrlHint.textContent = plat === 'facebook'
      ? 'Update the Facebook page, group, or events URL (including sub-tabs like /events or /discussion). Your RSS feed link stays the same.'
      : plat === 'txt'
        ? 'Update the .txt changelog URL. Your RSS feed link stays the same.'
        : 'Update the source URL or profile handle. Your RSS feed link, filters, and boost settings are preserved.';
  }
  if (reconfigureModalError) {
    reconfigureModalError.style.display = 'none';
    reconfigureModalError.textContent = '';
  }

  reconfigureModalOverlay.style.display = 'flex';
  setTimeout(() => {
    if (reconfigureUrlInput) {
      reconfigureUrlInput.focus();
      reconfigureUrlInput.select();
    }
  }, 80);
}

function closeReconfigureModal() {
  editingGenericFeed = null;
  if (reconfigureModalOverlay) reconfigureModalOverlay.style.display = 'none';
}

function setupReconfigureModal() {
  if (!reconfigureModalOverlay) return;

  btnCloseReconfigureModal?.addEventListener('click', closeReconfigureModal);
  btnCancelReconfigureModal?.addEventListener('click', closeReconfigureModal);

  reconfigureModalOverlay.addEventListener('click', (e) => {
    if (e.target === reconfigureModalOverlay) closeReconfigureModal();
  });

  const submitReconfigure = async () => {
    if (!editingGenericFeed) return;
    if (reconfigureModalError) {
      reconfigureModalError.style.display = 'none';
      reconfigureModalError.textContent = '';
    }

    const rawUrl = (reconfigureUrlInput ? reconfigureUrlInput.value.trim() : '');
    if (!rawUrl) {
      if (reconfigureModalError) {
        reconfigureModalError.textContent = 'Please enter a valid URL or handle.';
        reconfigureModalError.style.display = 'block';
      }
      reconfigureUrlInput?.focus();
      return;
    }

    const alias = (reconfigureAliasInput ? reconfigureAliasInput.value.trim() : '') || undefined;
    const origFeed = editingGenericFeed;

    btnSubmitReconfigureModal.disabled = true;
    const spinner = btnSubmitReconfigureModal.querySelector('.btn-spinner');
    const textSpan = btnSubmitReconfigureModal.querySelector('.btn-text');
    if (spinner) spinner.style.display = 'inline-block';
    if (textSpan) textSpan.textContent = 'Saving Setup…';

    try {
      await window.api.reconfigureFeed(
        origFeed.username,
        origFeed.platform || 'instagram',
        alias ? { url: rawUrl, alias } : rawUrl
      );
      closeReconfigureModal();
      await renderFeeds();
      toast('Feed setup updated!', 'success');
    } catch (err) {
      const msg = err?.message || 'Failed to update feed setup.';
      if (msg.includes('cancelled') || msg.includes('closed')) {
        toast('Setup cancelled', 'info');
      } else {
        if (reconfigureModalError) {
          reconfigureModalError.textContent = msg;
          reconfigureModalError.style.display = 'block';
        }
        toast(msg, 'error');
      }
    } finally {
      btnSubmitReconfigureModal.disabled = false;
      if (spinner) spinner.style.display = 'none';
      if (textSpan) textSpan.textContent = 'Save Feed Setup';
    }
  };

  btnSubmitReconfigureModal?.addEventListener('click', submitReconfigure);
  reconfigureUrlInput?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      submitReconfigure();
    }
  });
  reconfigureAliasInput?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      submitReconfigure();
    }
  });
}

// ── Instagram Stories Modal & Retention Settings ────────────────────────

function formatBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function updateStoryStorageSummaryUI(stats) {
  if (!stats) return;
  const days = stats.retentionDays ?? 7;
  const input = $('#story-retention-days-input');
  if (input) {
    input.value = String(days);
    input.disabled = Boolean(stats.envOverride);
  }
  const envNote = $('#story-retention-env-note');
  if (envNote) envNote.style.display = stats.envOverride ? '' : 'none';

  const summary = $('#story-storage-summary');
  if (summary) {
    const fileLabel = `${stats.fileCount || 0} file${(stats.fileCount || 0) === 1 ? '' : 's'} · ${formatBytes(stats.totalBytes || 0)}`;
    summary.textContent = `${days}d · ${fileLabel}`;
  }

  const modalRetentionLabel = $('#ig-stories-retention-label');
  if (modalRetentionLabel) {
    modalRetentionLabel.textContent = `${days} day${days === 1 ? '' : 's'}`;
  }
}

async function loadStoryRetentionSettings() {
  if (!window.api.getStoryRetentionSettings) return;
  try {
    const stats = await window.api.getStoryRetentionSettings();
    updateStoryStorageSummaryUI(stats);
  } catch (err) {
    console.warn('Failed to load story retention settings:', err);
  }
}

const btnSaveStoryRetention = $('#btn-save-story-retention');
if (btnSaveStoryRetention) {
  btnSaveStoryRetention.addEventListener('click', async () => {
    const input = $('#story-retention-days-input');
    const days = Number(input ? input.value : 7);
    if (!Number.isFinite(days) || days < 1 || days > 365) {
      toast('Retention days must be between 1 and 365', 'error');
      return;
    }
    btnSaveStoryRetention.disabled = true;
    try {
      const res = await window.api.setStoryRetentionSettings(days);
      updateStoryStorageSummaryUI(res);
      const freedNote = res.deletedFiles > 0 ? ` (removed ${res.deletedFiles} expired file(s))` : '';
      toast(`Story media retention saved: ${res.retentionDays} day(s)${freedNote}`, 'success');
    } catch (err) {
      toast(err.message || 'Failed to save story retention setting', 'error');
    } finally {
      btnSaveStoryRetention.disabled = false;
    }
  });
}

const btnCleanupStoryMedia = $('#btn-cleanup-story-media');
if (btnCleanupStoryMedia) {
  btnCleanupStoryMedia.addEventListener('click', async () => {
    btnCleanupStoryMedia.disabled = true;
    try {
      const res = await window.api.cleanupStoryMedia();
      updateStoryStorageSummaryUI(res);
      if (res.deletedFiles > 0) {
        toast(`Cleaned up ${res.deletedFiles} expired story file(s), freed ${formatBytes(res.freedBytes)}`, 'success');
      } else {
        toast('No expired story media to remove', 'info');
      }
    } catch (err) {
      toast(err.message || 'Failed to clean up story media', 'error');
    } finally {
      btnCleanupStoryMedia.disabled = false;
    }
  });
}

let activeInstagramMode = 'posts';

function openInstagramModal(initialUsername = '', initialMode = 'posts') {
  const modal = $('#ig-stories-modal');
  const usernameInput = $('#ig-stories-username-input');
  const aliasInput = $('#ig-stories-alias-input');
  const errorEl = $('#ig-stories-modal-error');
  if (!modal) return;

  if (errorEl) {
    errorEl.style.display = 'none';
    errorEl.textContent = '';
  }
  if (usernameInput) {
    usernameInput.value = initialUsername ? `@${String(initialUsername).replace(/^@+/, '')}` : '';
  }
  if (aliasInput) aliasInput.value = '';
  setInstagramModalMode(initialMode || 'posts');
  modal.style.display = 'flex';
  loadStoryRetentionSettings();
  setTimeout(() => {
    if (usernameInput && !usernameInput.value) usernameInput.focus();
    else $('#btn-submit-ig-stories-modal')?.focus();
  }, 60);
}

function setInstagramModalMode(mode) {
  activeInstagramMode = ['posts', 'stories', 'both'].includes(mode) ? mode : 'posts';
  const modeBtns = document.querySelectorAll('#ig-feed-mode-group .ig-mode-card');
  modeBtns.forEach((btn) => {
    const active = btn.dataset.igMode === activeInstagramMode;
    btn.classList.toggle('is-active', active);
    btn.setAttribute('aria-pressed', active ? 'true' : 'false');
  });

  const hintEl = $('#ig-stories-mode-hint');
  if (hintEl) {
    hintEl.style.display = (activeInstagramMode === 'stories' || activeInstagramMode === 'both') ? 'block' : 'none';
  }

  const aliasInput = $('#ig-stories-alias-input');
  if (aliasInput) {
    if (activeInstagramMode === 'stories') {
      aliasInput.placeholder = 'Leave blank for "username (Stories)"';
    } else if (activeInstagramMode === 'both') {
      aliasInput.placeholder = 'Optional base name (stories feed adds " (Stories)")';
    } else {
      aliasInput.placeholder = 'Leave blank to use username';
    }
  }

  const submitText = $('#btn-submit-ig-stories-modal .btn-text');
  if (submitText) {
    if (activeInstagramMode === 'stories') submitText.textContent = 'Add Stories Feed';
    else if (activeInstagramMode === 'both') submitText.textContent = 'Add Posts & Stories';
    else submitText.textContent = 'Add Posts Feed';
  }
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

function setupIgStoriesModal() {
  const modal = $('#ig-stories-modal');
  const closeBtn = $('#btn-close-ig-stories-modal');
  const cancelBtn = $('#btn-cancel-ig-stories-modal');
  const submitBtn = $('#btn-submit-ig-stories-modal');
  const usernameInput = $('#ig-stories-username-input');
  const aliasInput = $('#ig-stories-alias-input');
  const errorEl = $('#ig-stories-modal-error');
  const modeBtns = document.querySelectorAll('#ig-feed-mode-group .ig-mode-card');

  if (!modal) return;

  const closeModal = () => {
    modal.style.display = 'none';
  };

  modeBtns.forEach((btn) => {
    btn.addEventListener('click', () => {
      setInstagramModalMode(btn.dataset.igMode);
    });
  });

  closeBtn?.addEventListener('click', closeModal);
  cancelBtn?.addEventListener('click', closeModal);
  modal.addEventListener('click', (e) => {
    if (e.target === modal) closeModal();
  });

  const submitInstagramFeeds = async () => {
    if (errorEl) {
      errorEl.style.display = 'none';
      errorEl.textContent = '';
    }
    const rawUser = usernameInput ? usernameInput.value.trim() : '';
    const cleanUser = extractCleanInstagramHandle(rawUser);
    const alias = aliasInput ? aliasInput.value.trim() : '';
    if (!cleanUser) {
      if (errorEl) {
        errorEl.textContent = 'Please enter an Instagram username or profile/story URL.';
        errorEl.style.display = 'block';
      }
      usernameInput?.focus();
      return;
    }

    const mode = activeInstagramMode;
    submitBtn.disabled = true;
    const spinner = submitBtn.querySelector('.btn-spinner');
    const textSpan = submitBtn.querySelector('.btn-text');
    if (spinner) spinner.style.display = 'inline-block';
    if (textSpan) {
      textSpan.textContent = mode === 'both'
        ? 'Adding Posts & Stories…'
        : mode === 'stories'
          ? 'Fetching Stories…'
          : 'Fetching Posts…';
    }

    try {
      if (mode === 'posts') {
        const entry = await window.api.addFeed({
          targetUrl: `https://www.instagram.com/${cleanUser}/`,
          alias: alias || undefined,
        });
        closeModal();
        if (inputUrl) {
          inputUrl.value = '';
          updateDetectedUrlBadge();
        }
        await renderFeeds();
        toast(`Added Instagram posts feed for @${entry?.username || cleanUser}!`, 'success');
      } else if (mode === 'stories') {
        const entry = await window.api.addFeed({
          platform: 'instagram-stories',
          username: cleanUser,
          alias: alias || undefined,
        });
        closeModal();
        if (inputUrl) {
          inputUrl.value = '';
          updateDetectedUrlBadge();
        }
        await renderFeeds();
        const count = entry?.postCount || 0;
        toast(
          count > 0
            ? `Added IG Stories feed for @${entry.username} (${count} story item${count === 1 ? '' : 's'})`
            : `Added IG Stories feed for @${entry.username} (no active stories right now — will archive new ones automatically)`,
          'success'
        );
      } else {
        // Both Posts and Stories
        const results = { posts: null, stories: null, errors: [] };
        try {
          results.posts = await window.api.addFeed({
            targetUrl: `https://www.instagram.com/${cleanUser}/`,
            alias: alias || undefined,
          });
        } catch (err) {
          results.errors.push(`Posts: ${err?.message || err}`);
        }
        try {
          results.stories = await window.api.addFeed({
            platform: 'instagram-stories',
            username: cleanUser,
            alias: alias ? `${alias} (Stories)` : undefined,
          });
        } catch (err) {
          results.errors.push(`Stories: ${err?.message || err}`);
        }

        await renderFeeds();
        if (results.posts || results.stories) {
          if (inputUrl) {
            inputUrl.value = '';
            updateDetectedUrlBadge();
          }
          if (results.errors.length === 0) {
            closeModal();
            toast(`Added Posts & Stories feeds for @${cleanUser}!`, 'success');
          } else {
            const okPart = results.posts ? 'Posts feed added' : 'Stories feed added';
            if (errorEl) {
              errorEl.textContent = `${okPart}, but ${results.errors.join('; ')}`;
              errorEl.style.display = 'block';
            }
            toast(`${okPart} (partial error)`, 'info');
          }
        } else {
          throw new Error(results.errors.join(' | ') || 'Failed to add Instagram feeds.');
        }
      }
    } catch (err) {
      const msg = err?.message || 'Failed to add Instagram feed.';
      if (errorEl) {
        errorEl.textContent = msg;
        errorEl.style.display = 'block';
      }
      toast(msg, 'error');
    } finally {
      submitBtn.disabled = false;
      if (spinner) spinner.style.display = 'none';
      setInstagramModalMode(activeInstagramMode);
    }
  };

  submitBtn?.addEventListener('click', submitInstagramFeeds);
  usernameInput?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      submitInstagramFeeds();
    }
  });
  aliasInput?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      submitInstagramFeeds();
    }
  });
}


