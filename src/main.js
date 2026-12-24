const { app, BrowserWindow, ipcMain, session, shell, Tray, Menu, nativeImage, dialog } = require('electron');
const path = require('path');
const fs = require('fs');
const Store = require('electron-store');
const { startFeedServer, stopFeedServer } = require('./feed-server');

// Force a consistent userData path so data persists across exe replacements.
// For portable builds, electron-builder sets PORTABLE_EXECUTABLE_DIR.
// IMPORTANT: Must NOT be the same as portable.unpackDirName ('UnSocial-data')
// because the portable launcher wipes that directory on update.
const portableDir = process.env.PORTABLE_EXECUTABLE_DIR;
if (portableDir) {
  const newUserData = path.join(portableDir, 'UnSocial-userdata');
  const oldUserData = path.join(portableDir, 'UnSocial-data');

  // One-time migration: copy persisted data from the old location
  if (!fs.existsSync(newUserData) && fs.existsSync(oldUserData)) {
    try {
      fs.mkdirSync(newUserData, { recursive: true });
      // Copy electron-store config
      const oldConfig = path.join(oldUserData, 'config.json');
      if (fs.existsSync(oldConfig)) {
        fs.copyFileSync(oldConfig, path.join(newUserData, 'config.json'));
      }
      // Copy Local Storage, Session Storage, feeds, story-media (directories)
      const dirsToCopy = ['Local Storage', 'Session Storage', 'feeds', 'story-media', 'GPUCache', 'Network'];
      for (const dir of dirsToCopy) {
        const src = path.join(oldUserData, dir);
        if (fs.existsSync(src) && fs.statSync(src).isDirectory()) {
          copyDirSync(src, path.join(newUserData, dir));
        }
      }
      // Copy cookie-related files and other Chromium DB files at root level
      const filesToCopy = ['Cookies', 'Cookies-journal', 'Preferences', 'Local State',
                           'TransportSecurity', 'Trust Tokens', 'QuotaManager',
                           'QuotaManager-journal', 'DIPS'];
      for (const f of filesToCopy) {
        const src = path.join(oldUserData, f);
        if (fs.existsSync(src) && !fs.statSync(src).isDirectory()) {
          fs.copyFileSync(src, path.join(newUserData, f));
        }
      }
      console.log('[Migration] Copied user data from UnSocial-data → UnSocial-userdata');
    } catch (err) {
      console.error('[Migration] Failed to migrate old data:', err.message);
    }
  }

  app.setPath('userData', newUserData);
} else if (process.platform === 'darwin') {
  // Resolve optional user-configured data directory (e.g. a cloud-synced folder)
  // without hardcoding any machine-specific paths in the repository:
  // 1) UNSOCIAL_USER_DATA environment variable
  // 2) Local pointer file `userdata-path.txt` inside Electron's default userData dir
  //    (works for both /Applications/UnSocial.app and local `npm start` runs)
  // 3) Portable mode: `UnSocial-userdata` beside the .app bundle when launched outside /Applications
  const os = require('os');
  const expandHome = (p) => (p.startsWith('~/') ? path.join(os.homedir(), p.slice(2)) : p);

  let customUserData = (process.env.UNSOCIAL_USER_DATA || '').trim();
  if (!customUserData) {
    try {
      const pointerFile = path.join(app.getPath('userData'), 'userdata-path.txt');
      if (fs.existsSync(pointerFile)) {
        const targetDir = fs.readFileSync(pointerFile, 'utf-8').trim();
        if (targetDir) customUserData = targetDir;
      }
    } catch (_) {}
  }

  if (customUserData) {
    const resolvedDir = path.resolve(expandHome(customUserData));
    try {
      fs.mkdirSync(resolvedDir, { recursive: true });
      app.setPath('userData', resolvedDir);
    } catch (err) {
      console.error('[UserData] Failed to use custom userData directory:', err.message);
    }
  } else if (app.isPackaged) {
    const appBundlePath = app.getAppPath().replace(/\/Contents\/Resources\/app(\.asar)?$/, '');
    const appDir = path.dirname(appBundlePath);
    if (!appDir.startsWith('/Applications')) {
      const newUserData = path.join(appDir, 'UnSocial-userdata');
      try {
        if (!fs.existsSync(newUserData)) {
          fs.mkdirSync(newUserData, { recursive: true });
        }
        app.setPath('userData', newUserData);
      } catch (err) {
        console.warn('[UserData] Portable directory not writable, using default userData:', err.message);
      }
    }
  }
}


function copyDirSync(src, dest) {
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const srcPath = path.join(src, entry.name);
    const destPath = path.join(dest, entry.name);
    if (entry.isDirectory()) {
      copyDirSync(srcPath, destPath);
    } else {
      fs.copyFileSync(srcPath, destPath);
    }
  }
}
// ── Single Instance Lock ───────────────────────────────────────────────────
const gotTheLock = app.requestSingleInstanceLock();
if (!gotTheLock) {
  app.exit(0);
}
app.on('second-instance', () => {
  showMainWindow();
});

const { scrapeInstagramProfile } = require('./scraper');
const {
  scrapeInstagramStories,
  parseInstagramStoriesInput,
  normalizeInstagramUsername,
  installAnonymousStoryBlocker,
} = require('./scraper-instagram-stories');
const {
  DEFAULT_STORY_RETENTION_DAYS,
  parseRetentionDays,
  sanitizeStoryUserKey,
  cleanupExpiredStoryMedia,
  deleteUserStoryMedia,
  getStoryStorageStats,
} = require('./story-storage');
const { scrapeTwitterProfile, getTwitterProfileUrl, normalizeTwitterUsername } = require('./scraper-twitter');
const { scrapeFacebookProfile } = require('./scraper-facebook');
const { scrapeLinkedInProfile } = require('./scraper-linkedin');
const { scrapeTxtFile } = require('./scraper-txt');
const { scrapeReddit } = require('./scraper-reddit');
const { scrapeTelegramChannel, parseTelegramInput, listTelegramChannels } = require('./scraper-telegram');
const { scrapeCalendar, parseCalendarInput } = require('./scraper-calendar');
const { startCustomWizard, scrapeCustomSiteHeadless, getSiteCookies, clearSiteCookiesAndStorage, getDomainPartsFromUrl, detectLoginState, isPhpBBSite, isCloudflareChallenge } = require('./scraper-custom');
const { generateFeed, getFeedDir } = require('./rss-generator');
const { normalizeFeedPublicBaseUrlInput, resolveFeedBaseUrl } = require('./feed-url-base');
const { getRealisticUserAgent } = require('./user-agent');
const tunnel = require('./tunnel');

// Disable Blink AutomationControlled feature so Chromium does not expose automation
// flags (navigator.webdriver) to Cloudflare Turnstile / anti-bot challenges.
app.commandLine.appendSwitch('disable-blink-features', 'AutomationControlled');
// Set realistic desktop Chrome UA fallback for Web Workers and sub-contexts (prevents Turnstile worker UA mismatch)
app.userAgentFallback = getRealisticUserAgent();

const crypto = require('crypto');

const store = new Store({
  defaults: {
    feeds: [],       // Array of { url, username, alias, lastChecked }
    serverPort: 3845,
    tunnelProvider: 'cloudflare', // 'cloudflare' | 'tailscale'
    tunnelDomain: '',
    tunnelName: 'unsocial-tunnel',
    tunnelAutoStart: false,
    feedToken: '',   // When non-empty, all feed-server requests require this token
    feedPublicBaseUrl: '', // Optional origin for RSS/Atom self-links (LAN / port proxy); empty = localhost
    storyRetentionDays: DEFAULT_STORY_RETENTION_DAYS, // Days to retain locally downloaded IG story images/videos
    remoteUsername: 'admin',
    remotePassword: '',
    remoteSessionSecret: '',
    remoteWebUrl: '',
    searchEngines: [],
    searchEngineGroups: [],
    windowState: {
      width: 960,
      height: 700,
      x: null,
      y: null,
      isMaximized: true,
      hasSavedState: false,
    },
  }
});

const initStoreUpdates = {};
if (!store.get('remotePassword')) {
  initStoreUpdates.remotePassword = crypto.randomBytes(12).toString('hex');
}
if (!store.get('remoteUsername')) {
  initStoreUpdates.remoteUsername = 'admin';
}
if (Object.keys(initStoreUpdates).length > 0) {
  store.set(initStoreUpdates);
}

let mainWindow = null;
let loginWindow = null;
let tray = null;
let isQuitting = false;

function sendToMain(channel, ...args) {
  try {
    if (mainWindow && !mainWindow.isDestroyed() && mainWindow.webContents) {
      mainWindow.webContents.send(channel, ...args);
    }
  } catch (err) {
    console.error(`[sendToMain:${channel}] Error:`, err.message);
  }
}

// ── Notification / Error Log ───────────────────────────────────────────────

const notificationLog = [];  // { id, timestamp, type, message, resolved }
let notifIdCounter = 0;

function escapeRegExp(str) {
  return String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function matchesFeedMention(message, username) {
  if (!message || !username) return false;
  const re = new RegExp(`@${escapeRegExp(username)}(?![A-Za-z0-9_.-])`);
  return re.test(message);
}

function addNotification(type, message) {
  const entry = {
    id: ++notifIdCounter,
    timestamp: new Date().toISOString(),
    type,       // 'error' | 'warning' | 'info'
    message,
    resolved: false,
  };
  notificationLog.unshift(entry); // newest first
  // Cap at 100 entries
  if (notificationLog.length > 100) notificationLog.pop();
  console.log(`[Notification] ${type}: ${message}`);
  sendNotificationsToRenderer();
  recalcTrayIcon();
  return entry.id;
}

function addNotificationIfUnique(type, message, dedupKey) {
  const exists = notificationLog.some(
    (n) => !n.resolved && n.type === type && n.message.includes(dedupKey)
  );
  if (exists) return null;
  return addNotification(type, message);
}

function resolveNotification(id) {
  const n = notificationLog.find((item) => item.id === id);
  if (!n || n.resolved) return;
  n.resolved = true;
  sendNotificationsToRenderer();
  recalcTrayIcon();
}

function resolveNotificationsBySubstring(substr) {
  let changed = false;
  for (const n of notificationLog) {
    if (!n.resolved && n.message.includes(substr)) {
      n.resolved = true;
      changed = true;
    }
  }
  if (!changed) return;
  sendNotificationsToRenderer();
  recalcTrayIcon();
}

function resolveNotificationsForFeed(username) {
  let changed = false;
  for (const n of notificationLog) {
    if (!n.resolved && matchesFeedMention(n.message, username)) {
      n.resolved = true;
      changed = true;
    }
  }
  if (!changed) return;
  sendNotificationsToRenderer();
  recalcTrayIcon();
}

function removeNotificationsBySubstring(substr) {
  let changed = false;
  for (let i = notificationLog.length - 1; i >= 0; i--) {
    if (notificationLog[i].message.includes(substr)) {
      notificationLog.splice(i, 1);
      changed = true;
    }
  }
  if (!changed) return;
  sendNotificationsToRenderer();
  recalcTrayIcon();
}

function removeStaleNotificationsForFeed(username) {
  let changed = false;
  for (let i = notificationLog.length - 1; i >= 0; i--) {
    const n = notificationLog[i];
    if (matchesFeedMention(n.message, username) && n.message.includes('stale')) {
      notificationLog.splice(i, 1);
      changed = true;
    }
  }
  if (!changed) return;
  sendNotificationsToRenderer();
  recalcTrayIcon();
}

function sendNotificationsToRenderer() {
  sendToMain('notifications-updated', notificationLog);
}

// Last known tunnel status, mirrored from provider callbacks so the tray
// icon can be recalculated synchronously.
let lastTunnelStatus = 'stopped';

function recalcTrayIcon() {
  try {
    const tunnelOk = lastTunnelStatus === 'running';
    const unresolvedErrors = notificationLog.some((n) => !n.resolved && n.type === 'error');
    updateTrayIcon(tunnelOk && !unresolvedErrors);
  } catch (err) {
    console.error('[recalcTrayIcon] Error:', err.message);
  }
}

// ── Internet connectivity check ────────────────────────────────────────────

let internetDown = false;
let internetCheckInterval = null;

async function checkInternetConnectivity() {
  const { net } = require('electron');
  return new Promise((resolve) => {
    let settled = false;
    let request = null;
    let timer = null;
    const done = (ok) => {
      if (settled) return;
      settled = true;
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      resolve(ok);
    };
    try {
      request = net.request('https://www.google.com/generate_204');
      request.on('response', (res) => {
        try { res.on('data', () => {}); } catch (_) {}
        done(true);
      });
      request.on('error', () => done(false));
      timer = setTimeout(() => {
        try { if (request) request.abort(); } catch (_) {}
        done(false);
      }, 8000);
      request.end();
    } catch {
      done(false);
    }
  });
}

function startInternetMonitor() {
  internetCheckInterval = setInterval(async () => {
    const online = await checkInternetConnectivity();
    if (!online && !internetDown) {
      internetDown = true;
      addNotification('error', 'Internet connection lost');
    } else if (online && internetDown) {
      internetDown = false;
      removeNotificationsBySubstring('Internet connection');
    }
  }, 30000); // check every 30s
}

// ── Stale Feed Notification Checker ────────────────────────────────────────

let staleFeedCheckInterval = null;

const MAX_STALE_MS = 6 * 60 * 60 * 1000; // 6 hours hard cap
const BOOST_MAX_STALE_MS = 2 * 60 * 60 * 1000; // 2 hours for boosted feeds
const BOOST_PRIORITY_MS = 45 * 60 * 1000; // boosted feeds sort ~45 min older

function getMaxStaleMs(feed) {
  return feed.boosted ? BOOST_MAX_STALE_MS : MAX_STALE_MS;
}

function checkStaleFeedsNotifications() {
  try {
    const feeds = store.get('feeds');
    const now = Date.now();
    for (const feed of feeds) {
      if (isCustomFeedPaused(feed)) continue; // paused feeds already show a login warning
      if (!feed.lastChecked) continue; // never-checked feeds are queued for initial refresh
      const lastChecked = new Date(feed.lastChecked).getTime();
      if (!Number.isFinite(lastChecked)) continue;
      const age = now - lastChecked;
      if (age > getMaxStaleMs(feed)) {
        // Only add notification if there isn't already an unresolved one for this feed about staleness
        const existing = notificationLog.find((n) =>
          !n.resolved && matchesFeedMention(n.message, feed.username) && n.message.includes('stale')
        );
        if (!existing) {
          const hoursAgo = Math.floor(age / (60 * 60 * 1000));
          addNotification('warning', `@${feed.username} feed is stale (last updated ${hoursAgo}h ago)`);
        }
      } else {
        // Feed is no longer stale — remove stale-only notifications for it.
        removeStaleNotificationsForFeed(feed.username);
      }
    }
  } catch (err) {
    console.error('[StaleFeedCheck] Error:', err.message);
  }
}

function startStaleFeedMonitor() {
  checkStaleFeedsNotifications();
  staleFeedCheckInterval = setInterval(checkStaleFeedsNotifications, 15 * 60 * 1000);
}

// ── Periodic Story Media Retention Cleanup ────────────────────────────────

let storyCleanupStartupTimer = null;
let storyCleanupInterval = null;
const STORY_CLEANUP_INTERVAL_MS = 6 * 60 * 60 * 1000; // every 6 hours

async function runStoryMediaCleanup() {
  try {
    const feeds = store.get('feeds') || [];
    const activeStoryUsernames = feeds
      .filter((f) => f.platform === 'instagram-stories')
      .map((f) => f.username);

    const result = await cleanupExpiredStoryMedia(store, activeStoryUsernames);

    if (result.deletedFiles > 0) {
      console.log(
        `[StoryCleanup] Deleted ${result.deletedFiles} expired media file(s) (${Math.round(result.freedBytes / 1024)} KB)`
      );
    }

    // Regenerate RSS/Atom feeds for any story feed whose expired items were pruned
    if (Array.isArray(result.affectedUsers) && result.affectedUsers.length > 0) {
      let feedsUpdated = false;
      for (const affected of result.affectedUsers) {
        const currentFeeds = store.get('feeds') || [];
        const idx = currentFeeds.findIndex(
          (f) => f.platform === 'instagram-stories' && sanitizeStoryUserKey(f.username) === affected.userKey
        );
        if (idx === -1) continue;
        const targetFeed = currentFeeds[idx];
        const feedKey = sanitizeFeedKey(targetFeed.feedKey || targetFeed.username);
        const profileData = {
          username: targetFeed.username,
          fullName: affected.archive?.fullName || targetFeed.username,
          biography: affected.archive?.biography || '',
          profilePicUrl: affected.archive?.profilePicUrl || '',
          igUserId: affected.archive?.igUserId || targetFeed.igUserId || null,
          feedKey,
          alias: targetFeed.alias,
          fullUrl: targetFeed.fullUrl || targetFeed.url,
          filterKeywords: targetFeed.filterKeywords || [],
          posts: affected.posts,
        };
        try {
          const genRes = await generateFeed(feedKey, profileData, store, 'instagram-stories');
          const freshFeeds = store.get('feeds') || [];
          const freshIdx = freshFeeds.findIndex(
            (f) => f.platform === 'instagram-stories' && f.username === targetFeed.username
          );
          if (freshIdx !== -1) {
            freshFeeds[freshIdx].postCount = genRes?.postCount ?? affected.posts.length;
            freshFeeds[freshIdx].latestPostDate = computeLatestPostDate(affected.posts, null);
            store.set('feeds', freshFeeds);
            feedsUpdated = true;
          }
        } catch (err) {
          console.error(`[StoryCleanup] Failed to regenerate feed for @${targetFeed.username}:`, err.message);
        }
      }
      if (feedsUpdated) {
        notifyFeedsUpdated();
      }
    }

    return result;
  } catch (err) {
    console.error('[StoryCleanup] Error during cleanup sweep:', err.message);
    return { deletedFiles: 0, freedBytes: 0, affectedUsers: [] };
  }
}

function startStoryMediaCleanupMonitor() {
  if (storyCleanupStartupTimer) clearTimeout(storyCleanupStartupTimer);
  if (storyCleanupInterval) clearInterval(storyCleanupInterval);
  storyCleanupStartupTimer = setTimeout(() => {
    storyCleanupStartupTimer = null;
    runStoryMediaCleanup();
  }, 15_000);
  storyCleanupInterval = setInterval(() => {
    runStoryMediaCleanup();
  }, STORY_CLEANUP_INTERVAL_MS);
}

// ── Smart Staggered Feed Refresher ─────────────────────────────────────────

let refreshTimeout = null;
let tunnelPollTimer = null;
let isRefreshing = false;
let isPostTunnelRefreshing = false;
let customLoginWindowCount = 0;

function isAnyCustomLoginWindowOpen() {
  return customLoginWindowCount > 0;
}

const SCRAPE_TIMEOUT_MS = 180_000; // 3-minute hard cap per scrape

function withTimeout(promise, ms, label) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`${label} timed out after ${Math.round(ms / 1000)}s`)), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

function sanitizeFeedKey(raw) {
  return String(raw || '')
    .replace(/[^a-zA-Z0-9_-]/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '') || 'feed';
}

function computeLatestPostDate(posts, fallback = null) {
  if (!Array.isArray(posts) || posts.length === 0) return fallback;
  const realPosts = posts.filter((p) => p && !p.timestampEstimated && p.timestamp);
  const candidates = realPosts.length > 0 ? realPosts : posts.filter((p) => p && p.timestamp);
  let maxMs = -Infinity;
  for (const p of candidates) {
    const ms = new Date(p.timestamp).getTime();
    if (Number.isFinite(ms) && ms > maxMs) {
      maxMs = ms;
    }
  }
  return Number.isFinite(maxMs) ? new Date(maxMs).toISOString() : fallback;
}

async function scrapeFeedByPlatform(feed, labelPrefix = 'Scrape') {
  const platform = feed.platform || 'instagram';
  const scrapeLabel = `${labelPrefix} @${feed.username}`;
  let promise;
  if (platform === 'twitter') {
    promise = scrapeTwitterProfile(feed.username);
  } else if (platform === 'facebook') {
    promise = scrapeFacebookProfile(feed.username, feed.subTab, feed.fullUrl);
  } else if (platform === 'linkedin') {
    promise = scrapeLinkedInProfile(feed.username);
  } else if (platform === 'txt') {
    promise = scrapeTxtFile(feed.fullUrl || feed.url);
  } else if (platform === 'reddit') {
    promise = scrapeReddit(feed.fullUrl || feed.url);
  } else if (platform === 'telegram') {
    promise = scrapeTelegramChannel(feed, {
      telegramLoggedIn: Boolean(store.get('telegramLoggedIn')),
    });
  } else if (platform === 'calendar') {
    promise = scrapeCalendar(feed, { feedDir: getFeedDir() });
  } else if (platform === 'custom') {
    promise = scrapeCustomSiteHeadless(
      feed.fullUrl || feed.url,
      feed.selector,
      feed.alias || feed.username,
      feed.scrollSelector,
      feed.scrollCount,
      { usesLogin: Boolean(feed.usesLogin) }
    );
  } else if (platform === 'instagram-stories') {
    promise = scrapeInstagramStories(feed.username, {
      store,
      cachedUserId: feed.igUserId || null,
    });
  } else {
    promise = scrapeInstagramProfile(feed.username);
  }
  return withTimeout(promise, SCRAPE_TIMEOUT_MS, scrapeLabel);
}

function applyCustomSuccessFields(entry, loginState) {
  entry.loginError = false;
  entry.lastError = null;
  entry.loginPaused = false;
  entry.loginPausedAt = null;
  entry.loginLockedOut = false;
  if (entry.usesLogin) {
    if (loginState === 'logged-in') {
      entry.loggedIn = true;
      entry.loginVerifiedAt = new Date().toISOString();
    }
  } else {
    entry.loggedIn = false;
  }
}

function getFeedLastCheckedMs(feed) {
  if (!feed.lastChecked) return 0;
  const ms = new Date(feed.lastChecked).getTime();
  return Number.isFinite(ms) ? ms : 0;
}

function getEffectiveLastCheckedMs(feed) {
  const base = getFeedLastCheckedMs(feed);
  return feed.boosted ? base - BOOST_PRIORITY_MS : base;
}

function sortFeedsByRefreshPriority(feeds) {
  return [...feeds].sort((a, b) => {
    const aPriority = a.needsTwitterAllRefresh ? 1 : 0;
    const bPriority = b.needsTwitterAllRefresh ? 1 : 0;
    if (aPriority !== bPriority) return bPriority - aPriority;
    return getEffectiveLastCheckedMs(a) - getEffectiveLastCheckedMs(b);
  });
}

function getRandomInterval(forBoosted = false, activeFeeds = null) {
  const feeds = activeFeeds || (store.get('feeds') || []).filter((f) => !isCustomFeedPaused(f));
  const feedCount = Math.max(feeds.length, 1);

  // If any active feed is boosted, the whole queue must cycle within the tighter
  // boosted threshold (2 h) since we refresh one feed at a time.
  const hasBoosted = feeds.some((f) => f.boosted);
  const tightestStaleMs = hasBoosted ? BOOST_MAX_STALE_MS : MAX_STALE_MS;
  const maxSafeMinutes = (tightestStaleMs / 60000) / feedCount * 0.7;

  const baseMax = forBoosted ? 20 : 65;
  const maxMinutes = Math.min(baseMax, Math.max(maxSafeMinutes, 1));
  const minMinutes = Math.max(1, maxMinutes * 0.4);

  const minutes = minMinutes + Math.random() * (maxMinutes - minMinutes);
  return Math.round(minutes * 60 * 1000);
}

function scheduleNextRefresh() {
  if (refreshTimeout) clearTimeout(refreshTimeout);

  const activeFeeds = (store.get('feeds') || []).filter((f) => !isCustomFeedPaused(f));
  let interval = getRandomInterval(false, activeFeeds);

  try {
    if (activeFeeds.length > 0) {
      const nextFeed = sortFeedsByRefreshPriority(activeFeeds)[0];
      interval = getRandomInterval(!!nextFeed.boosted, activeFeeds);

      if (nextFeed.needsTwitterAllRefresh) {
        interval = 15 * 1000;
      } else {
        const oldestTime = getFeedLastCheckedMs(nextFeed);
        const age = Date.now() - oldestTime;
        const timeUntilStale = getMaxStaleMs(nextFeed) - age;

        const minGap = nextFeed.platform === 'facebook' ? 45 * 1000 : 5 * 1000;
        if (timeUntilStale <= 0) {
          interval = minGap;
        } else if (timeUntilStale < interval) {
          interval = Math.max(timeUntilStale - 2 * 60 * 1000, minGap);
        }
      }
    }
  } catch (err) {
    console.error('[Smart-refresh] Error computing staleness cap:', err.message);
  }

  const mins = (interval / 60000).toFixed(1);
  console.log(`[Smart-refresh] Next feed refresh in ${mins} minutes`);
  refreshTimeout = setTimeout(() => refreshOldestFeed(), interval);
}

async function refreshOldestFeed() {
  if (isRefreshing || isPostTunnelRefreshing || isAnyCustomLoginWindowOpen()) {
    scheduleNextRefresh();
    return;
  }
  isRefreshing = true;
  let feed = null;

  try {
    // Feeds paused because of a login problem are skipped until the user re-logs in,
    // so we don't keep hitting the site (and trigger "too many attempts" lockouts).
    const feeds = (store.get('feeds') || []).filter((f) => !isCustomFeedPaused(f));
    if (feeds.length === 0) {
      return;
    }

    feed = sortFeedsByRefreshPriority(feeds)[0];
    const platform = feed.platform || 'instagram';
    console.log(`[Smart-refresh] Refreshing @${feed.username} (${platform}), last checked: ${feed.lastChecked || 'never'}`);

    const profileData = await scrapeFeedByPlatform(feed, 'Auto-refresh');

    const feedKey = sanitizeFeedKey(feed.feedKey || feed.username);
    profileData.feedKey = feedKey;
    profileData.alias = feed.alias;
    profileData.fullUrl = feed.fullUrl || feed.url;
    profileData.directExternalLink = Boolean(feed.directExternalLink);
    profileData.filterKeywords = feed.filterKeywords || [];
    const feedResult = await generateFeed(feedKey, profileData, store, platform);

    // Update only this entry in a single store write
    const currentFeeds = store.get('feeds');
    const idx = currentFeeds.findIndex((f) => f.username === feed.username && (f.platform || 'instagram') === platform);
    if (idx !== -1) {
      currentFeeds[idx].lastChecked = new Date().toISOString();
      currentFeeds[idx].postCount = feedResult?.postCount ?? profileData.posts.length;
      delete currentFeeds[idx].needsTwitterAllRefresh;
      currentFeeds[idx].latestPostDate = computeLatestPostDate(profileData.posts, currentFeeds[idx].latestPostDate || null);
      if (platform === 'instagram-stories' && profileData.igUserId) {
        currentFeeds[idx].igUserId = profileData.igUserId;
      }
      if (platform === 'custom') {
        applyCustomSuccessFields(currentFeeds[idx], profileData.loginState);
      }
      store.set('feeds', currentFeeds);
    }

    // Resolve any previous error for this feed
    resolveNotificationsForFeed(feed.username);
    removeStaleNotificationsForFeed(feed.username);

    notifyFeedsUpdated();
    console.log(`[Smart-refresh] @${feed.username} done (${profileData.posts.length} posts)`);
  } catch (err) {
    const msg = `Failed to refresh @${feed?.username || 'unknown'}: ${err.message}`;
    console.error('[Smart-refresh]', msg);
    addNotification('error', msg);

    // Move the failing feed to the back of the queue so other feeds get
    // their turn.  Setting lastChecked to "now" means this feed won't be
    // retried until every other feed has been refreshed first.
    if (feed) {
      try {
        const currentFeeds = store.get('feeds');
        const idx = currentFeeds.findIndex((f) => f.username === feed.username && (f.platform || 'instagram') === (feed.platform || 'instagram'));
        if (idx !== -1) {
          currentFeeds[idx].lastChecked = new Date().toISOString();
          delete currentFeeds[idx].needsTwitterAllRefresh;
          store.set('feeds', currentFeeds);
          console.log(`[Smart-refresh] Moved @${feed.username} to back of queue after failure`);
        }
        if ((feed.platform || 'instagram') === 'custom') recordCustomFeedFailure(feed.username, err);
      } catch (e) {
        console.error('[Smart-refresh] Failed to bump lastChecked:', e.message);
      }
    }
  } finally {
    isRefreshing = false;
    scheduleNextRefresh();
  }
}

// ── Startup Feed Migrations ────────────────────────────────────────────────

/**
 * Migrate any existing Twitter/X feeds from the legacy https://x.com/<user> URL
 * to the unified https://x.com/<user>/all timeline URL (posts, replies, and reposts).
 * Runs idempotently on startup so previously added Twitter feeds automatically adopt
 * the new URL structure upon updating the app.
 */
async function migrateExistingTwitterFeeds() {
  try {
    const feeds = store.get('feeds') || [];
    if (!Array.isArray(feeds) || feeds.length === 0) return;

    const migrated = [];
    let changed = false;

    for (const feed of feeds) {
      const isTwitterFeed =
        feed.platform === 'twitter' ||
        (!feed.platform && typeof feed.url === 'string' && /^https?:\/\/(?:(?:www|mobile)\.)?(?:x|twitter)\.com\//i.test(feed.url));
      if (!isTwitterFeed) continue;

      const cleanUsername = normalizeTwitterUsername(feed.username || feed.url || feed.fullUrl);
      if (!cleanUsername) continue;

      const targetUrl = getTwitterProfileUrl(cleanUsername);
      const needsUpdate =
        feed.platform !== 'twitter' ||
        feed.username !== cleanUsername ||
        feed.url !== targetUrl ||
        feed.fullUrl !== targetUrl;

      if (needsUpdate) {
        if (!feed.feedKey) {
          feed.feedKey = cleanUsername
            .replace(/[^a-zA-Z0-9_-]/g, '-')
            .replace(/-+/g, '-')
            .replace(/^-|-$/g, '');
        }
        feed.platform = 'twitter';
        feed.username = cleanUsername;
        feed.url = targetUrl;
        feed.fullUrl = targetUrl;
        feed.needsTwitterAllRefresh = true;
        changed = true;
        migrated.push({ ...feed });
      }
    }

    if (!changed) return;

    store.set('feeds', feeds);
    console.log(`[Migration] Updated ${migrated.length} existing Twitter/X feed(s) to use /all profile URL`);

    // Update cached .data.json and regenerate RSS/Atom XML so feed links point to /all immediately
    const feedDir = getFeedDir();
    for (const feed of migrated) {
      try {
        const feedKey = (feed.feedKey || feed.username).replace(/\//g, '-');
        const dataFile = path.join(feedDir, `${feedKey}.data.json`);
        if (fs.existsSync(dataFile)) {
          const cachedData = JSON.parse(fs.readFileSync(dataFile, 'utf8'));
          if (cachedData && Array.isArray(cachedData.posts)) {
            cachedData.username = feed.username;
            cachedData.feedKey = feedKey;
            cachedData.alias = feed.alias;
            cachedData.fullUrl = feed.fullUrl;
            cachedData.siteUrl = feed.url;
            cachedData.filterKeywords = feed.filterKeywords || [];
            await generateFeed(feedKey, cachedData, store, 'twitter');
          }
        }
      } catch (err) {
        console.error(`[Migration] Failed to update cached feed XML for @${feed.username}:`, err.message);
      }
    }
  } catch (err) {
    console.error('[Migration] Failed to migrate existing Twitter/X feeds:', err.message);
  }
}

// ── App Lifecycle ──────────────────────────────────────────────────────────

app.whenReady().then(async () => {
  await migrateExistingTwitterFeeds();

  // Persist cookies across restarts
  const ses = session.defaultSession;
  const realisticUA = getRealisticUserAgent();
  ses.setUserAgent(realisticUA);

  // Defense-in-depth: block any Instagram story-seen request from hidden story scraper windows
  installAnonymousStoryBlocker(ses);

  // Strip restrictive Content-Security-Policy on LinkedIn so embedded resources and subframes don't trigger ERR_BLOCKED_BY_CSP
  ses.webRequest.onHeadersReceived(
    { urls: ['*://*.linkedin.com/*', '*://*.licdn.com/*'] },
    (details, callback) => {
      const responseHeaders = {};
      for (const [k, v] of Object.entries(details.responseHeaders || {})) {
        const lower = k.toLowerCase();
        if (lower === 'content-security-policy' || lower === 'content-security-policy-report-only') {
          continue;
        }
        responseHeaders[k] = v;
      }
      callback({ responseHeaders });
    }
  );

  createMainWindow();
  createTray();
  startFeedServer(store, {
    addFeed: (input) => addFeedCore(input),
    reconfigureFeed: (oldUsername, oldPlatform, input) => reconfigureFeedCore(oldUsername, oldPlatform, input),
    saveCustomFeed: (data) => saveCustomFeedCore(data),
    updateCustomFeed: (existingUsername, data) => updateCustomFeedCore(existingUsername, data),
    refreshFeed: (username, platform) => refreshFeedCore(username, platform),
    refreshAll: () => refreshAllCore(),
    checkPlatforms: () => checkAllPlatforms(),
    renameFeed: (username, platform, newAlias, filterKeywords, usesLogin) => renameFeedCore(username, platform, newAlias, filterKeywords, usesLogin),
    removeFeed: (username, platform) => removeFeedCore(username, platform),
    confirmCustomLogin: (username) => confirmCustomLoginCore(username),
    getNotifications: () => notificationLog,
  });
  startInternetMonitor();
  startStaleFeedMonitor();
  startStoryMediaCleanupMonitor();
  scheduleNextRefresh();

  // Forward tunnel status changes to the renderer + update tray icon
  tunnel.onTunnelStatusChange((data) => {
    try {
      // Only track status updates from the currently active provider so a
      // backgrounded one doesn't clobber the tray icon.
      if (!data.provider || data.provider === tunnel.getProviderId(store)) {
        if (data.status) lastTunnelStatus = data.status;
      }
      sendToMain('tunnel-status', data);
      if (data.status === 'error') {
        addNotification('error', 'Tunnel disconnected: ' + (data.message || 'unknown error'));
        if (data.message) {
          const match = data.message.match(/https:\/\/login\.tailscale\.com\/f\/[^\s]+/);
          if (match) {
            shell.openExternal(match[0]).catch((err) => {
              console.error('[Tunnel] Failed to open external URL:', err.message);
            });
          }
        }
      } else if (data.status === 'running') {
        resolveNotificationsBySubstring('Tunnel disconnected');
      }
      recalcTrayIcon();
    } catch (err) {
      console.error('[TunnelCallback] Error:', err.message);
    }
  });

  // Auto-start tunnel — run through full setup chain automatically when configured
  (async () => {
    const providerId = tunnel.getProviderId(store);

    // Kill any orphaned child processes from a previous session (cloudflared
    // specifically; tailscale runs as a daemon and doesn't need this).
    tunnel.killOrphaned(store);

    const sendStatus = (msg) => {
      console.log(`[Tunnel:${providerId}] ` + msg);
      sendToMain('tunnel-status', { status: 'starting', message: msg, provider: providerId });
    };

    try {
      const installed = await tunnel.checkInstalled(store);
      if (!installed.installed) {
        const binName = providerId === 'tailscale' ? 'tailscale' : 'cloudflared';
        console.log(`[Tunnel] ${binName} not installed — skipping auto-start`);
        return;
      }
      sendStatus(`${providerId} client found (` + installed.version + ')');

      if (providerId === 'cloudflare') {
        const domain = (store.get('tunnelDomain') || '').trim();
        if (!domain) {
          console.log('[Tunnel] Cloudflare domain not configured — skipping auto-start');
          return;
        }
        // Check authentication (cert.pem)
        if (!(await tunnel.checkAuthenticated(store))) {
          sendStatus('Not authenticated — opening login...');
          const loginResult = await tunnel.runWizardStep(store, 'login');
          if (!loginResult.success) {
            console.log('[Tunnel] Login failed:', loginResult.output);
            return;
          }
          sendStatus('Authentication complete');
        }

        // Check if tunnel exists, create if needed
        const tunnelName = store.get('tunnelName');
        const setup = await tunnel.checkSetup(store);
        if (!setup.exists) {
          sendStatus('Creating tunnel "' + tunnelName + '"...');
          const createResult = await tunnel.runWizardStep(store, 'create');
          if (!createResult.success && !createResult.output.includes('already exists')) {
            console.log('[Tunnel] Create failed:', createResult.output);
            return;
          }
          sendStatus('Tunnel created');
        }

        // Route DNS (idempotent — safe to re-run)
        sendStatus('Routing DNS for ' + domain + '...');
        await tunnel.runWizardStep(store, 'dns');
      } else if (providerId === 'tailscale') {
        // For Tailscale the only prerequisite we can verify is that the node
        // is logged in — funnel policy / HTTPS must be enabled in the admin
        // console beforehand. We surface errors via the tunnel log.
        if (!(await tunnel.checkAuthenticated(store))) {
          console.log('[Tunnel] tailscale not logged in — skipping auto-start');
          sendStatus('Tailscale not logged in');
          return;
        }
      }

      // Start tunnel
      sendStatus('Starting tunnel...');
      await tunnel.startTunnel(store);

      // Non-overlapping poll waiting for tunnel to connect, then refresh all feeds once
      let tunnelPollAttempts = 0;
      const pollTunnelConnected = async () => {
        tunnelPollTimer = null;
        if (isQuitting) return;
        tunnelPollAttempts += 1;

        let tState;
        try {
          tState = await tunnel.getTunnelState(store);
        } catch (_) {
          tState = { status: 'stopped' };
        }
        if (isQuitting) return;

        if (tState.status === 'running') {
          console.log('[Tunnel] Connected — refreshing all feeds');
          isPostTunnelRefreshing = true;
          try {
            const feedsSnapshot = store.get('feeds') || [];
            for (const snap of feedsSnapshot) {
              if (isQuitting) break;
              // Re-check the live store: a login failure on one feed pauses every feed on that domain.
              const liveFeed = (store.get('feeds') || []).find(
                (f) => f.username === snap.username && (f.platform || 'instagram') === (snap.platform || 'instagram')
              );
              if (!liveFeed || isCustomFeedPaused(liveFeed)) continue;
              const plat = liveFeed.platform || 'instagram';
              try {
                const profileData = await scrapeFeedByPlatform(liveFeed, 'Post-tunnel refresh');
                const fk = sanitizeFeedKey(liveFeed.feedKey || liveFeed.username);
                profileData.feedKey = fk;
                profileData.alias = liveFeed.alias;
                profileData.fullUrl = liveFeed.fullUrl || liveFeed.url;
                profileData.directExternalLink = Boolean(liveFeed.directExternalLink);
                profileData.filterKeywords = liveFeed.filterKeywords || [];
                const genResult = await generateFeed(fk, profileData, store, plat);

                // Re-read store and update only this entry in one write
                const currentFeeds = store.get('feeds') || [];
                const idx = currentFeeds.findIndex((f) => f.username === liveFeed.username && (f.platform || 'instagram') === plat);
                if (idx !== -1) {
                  currentFeeds[idx].lastChecked = new Date().toISOString();
                  currentFeeds[idx].postCount = genResult?.postCount ?? profileData.posts.length;
                  delete currentFeeds[idx].needsTwitterAllRefresh;
                  currentFeeds[idx].latestPostDate = computeLatestPostDate(profileData.posts, currentFeeds[idx].latestPostDate || null);
                  if (plat === 'instagram-stories' && profileData.igUserId) {
                    currentFeeds[idx].igUserId = profileData.igUserId;
                  }
                  if (plat === 'custom') {
                    applyCustomSuccessFields(currentFeeds[idx], profileData.loginState);
                  }
                  store.set('feeds', currentFeeds);
                }
              } catch (err) {
                console.error('[Post-tunnel refresh] Failed @' + liveFeed.username + ':', err.message);
                addNotification('error', 'Post-tunnel refresh failed @' + liveFeed.username + ': ' + err.message);
                if (plat === 'custom') recordCustomFeedFailure(liveFeed.username, err);
              }
            }
            notifyFeedsUpdated();
            console.log('[Post-tunnel refresh] Done.');
          } finally {
            isPostTunnelRefreshing = false;
          }
          return;
        }

        if (tunnelPollAttempts < 60 && !isQuitting) {
          tunnelPollTimer = setTimeout(pollTunnelConnected, 1000);
        }
      };

      tunnelPollTimer = setTimeout(pollTunnelConnected, 1000);
    } catch (err) {
      console.error('[Tunnel] Auto-start failed:', err.message);
    }
  })();

  // Smart staggered refresh is handled by scheduleNextRefresh() above
});

let shutdownCleanedUp = false;
function cleanupOnShutdown() {
  if (shutdownCleanedUp) return;
  shutdownCleanedUp = true;
  if (refreshTimeout) { clearTimeout(refreshTimeout); refreshTimeout = null; }
  if (tunnelPollTimer) { clearTimeout(tunnelPollTimer); tunnelPollTimer = null; }
  if (internetCheckInterval) { clearInterval(internetCheckInterval); internetCheckInterval = null; }
  if (staleFeedCheckInterval) { clearInterval(staleFeedCheckInterval); staleFeedCheckInterval = null; }
  if (storyCleanupStartupTimer) { clearTimeout(storyCleanupStartupTimer); storyCleanupStartupTimer = null; }
  if (storyCleanupInterval) { clearInterval(storyCleanupInterval); storyCleanupInterval = null; }
  stopFeedServer();
  Promise.resolve(tunnel.stopTunnel(store)).catch(() => {});
}

app.on('before-quit', () => {
  isQuitting = true;
  cleanupOnShutdown();
});

app.on('window-all-closed', () => {
  isQuitting = true;
  cleanupOnShutdown();
  app.quit();
});

// ── Main Window ────────────────────────────────────────────────────────────

function createMainWindow() {
  const savedWindowState = store.get('windowState') || {};
  const hasValidPosition = Number.isInteger(savedWindowState.x) && Number.isInteger(savedWindowState.y);

  const windowOptions = {
    width: Number.isInteger(savedWindowState.width) ? savedWindowState.width : 960,
    height: Number.isInteger(savedWindowState.height) ? savedWindowState.height : 700,
    minWidth: 700,
    minHeight: 500,
    show: false,
    title: 'UnSocial',
    icon: path.join(__dirname, '..', 'assets', 'icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  };

  if (hasValidPosition) {
    windowOptions.x = savedWindowState.x;
    windowOptions.y = savedWindowState.y;
  }

  mainWindow = new BrowserWindow({
    ...windowOptions,
  });

  mainWindow.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  mainWindow.setMenuBarVisibility(false);

  if (savedWindowState.isMaximized || !savedWindowState.hasSavedState) {
    mainWindow.maximize();
  } else {
    mainWindow.once('ready-to-show', () => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.show();
      }
    });
  }

  let saveWindowStateTimer = null;
  const saveWindowStateImmediate = () => {
    if (saveWindowStateTimer) {
      clearTimeout(saveWindowStateTimer);
      saveWindowStateTimer = null;
    }
    if (!mainWindow || mainWindow.isDestroyed()) return;

    const isMaximized = mainWindow.isMaximized();
    const bounds = isMaximized ? mainWindow.getNormalBounds() : mainWindow.getBounds();

    store.set('windowState', {
      width: bounds.width,
      height: bounds.height,
      x: bounds.x,
      y: bounds.y,
      isMaximized,
      hasSavedState: true,
    });
  };

  const saveWindowStateDebounced = () => {
    if (saveWindowStateTimer) clearTimeout(saveWindowStateTimer);
    saveWindowStateTimer = setTimeout(saveWindowStateImmediate, 350);
  };

  mainWindow.on('maximize', saveWindowStateImmediate);
  mainWindow.on('unmaximize', saveWindowStateImmediate);
  mainWindow.on('resize', saveWindowStateDebounced);
  mainWindow.on('move', saveWindowStateDebounced);

  // Minimize to tray instead of taskbar
  mainWindow.on('minimize', (e) => {
    saveWindowStateImmediate();
    e.preventDefault();
    mainWindow.hide();
  });

  // Close button truly quits (default behavior)
  mainWindow.on('close', () => {
    saveWindowStateImmediate();
    if (!isQuitting) {
      isQuitting = true;
      if (tray) { tray.destroy(); tray = null; }
    }
  });
}

function showMainWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) return;

  const savedWindowState = store.get('windowState') || {};
  if (savedWindowState.isMaximized || !savedWindowState.hasSavedState) {
    mainWindow.maximize();
  }

  mainWindow.show();
  mainWindow.focus();
}

// ── System Tray ────────────────────────────────────────────────────────────

let trayIconHealthy = null;
let trayIconError = null;
let lastTrayHealthy = null;

function getCachedTrayIcon(healthy) {
  if (healthy && trayIconHealthy) return trayIconHealthy;
  if (!healthy && trayIconError) return trayIconError;
  const iconFile = healthy ? 'icon.png' : 'icon_error.png';
  const iconPath = path.join(__dirname, '..', 'assets', iconFile);
  let img;
  try {
    img = nativeImage.createFromPath(iconPath).resize({ width: 16, height: 16 });
  } catch {
    img = nativeImage.createEmpty();
  }
  if (healthy) trayIconHealthy = img;
  else trayIconError = img;
  return img;
}

function createTray() {
  tray = new Tray(getCachedTrayIcon(false));
  tray.setToolTip('UnSocial');
  lastTrayHealthy = null;

  // Start with error icon since tunnel isn't connected yet
  updateTrayIcon(false);

  const contextMenu = Menu.buildFromTemplate([
    { label: 'Show', click: () => showMainWindow() },
    { type: 'separator' },
    { label: 'Quit', click: () => { isQuitting = true; app.quit(); } },
  ]);
  tray.setContextMenu(contextMenu);

  tray.on('click', () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    if (mainWindow.isVisible()) {
      mainWindow.hide();
    } else {
      showMainWindow();
    }
  });
}

function updateTrayIcon(healthy) {
  if (!tray || tray.isDestroyed()) return;
  const isHealthy = Boolean(healthy);
  if (lastTrayHealthy === isHealthy) return;
  lastTrayHealthy = isHealthy;
  try {
    tray.setImage(getCachedTrayIcon(isHealthy));
    tray.setToolTip(isHealthy ? 'UnSocial' : 'UnSocial — issues detected');
  } catch (_) {}
}

// ── Instagram Login Window ─────────────────────────────────────────────────

let twitterLoginWindow = null;
let facebookLoginWindow = null;
let linkedinLoginWindow = null;
let redditLoginWindow = null;

function openLoginWindow() {
  if (loginWindow && !loginWindow.isDestroyed()) {
    loginWindow.focus();
    return;
  }

  loginWindow = new BrowserWindow({
    width: 460,
    height: 720,
    parent: mainWindow || undefined,
    modal: false,
    title: 'Login to Instagram',
    webPreferences: {
      partition: undefined,
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
    },
  });

  loginWindow.setMenuBarVisibility(false);
  loginWindow.webContents.setUserAgent(getRealisticUserAgent());
  loginWindow.loadURL('https://www.instagram.com/accounts/login/').catch(() => {});

  loginWindow.webContents.on('did-navigate', (_e, url) => {
    if (
      url === 'https://www.instagram.com/' ||
      url === 'https://www.instagram.com'
    ) {
      sendToMain('login-status', { platform: 'instagram', loggedIn: true, confirmed: true });
      if (loginWindow && !loginWindow.isDestroyed()) loginWindow.close();
    }
  });

  loginWindow.on('closed', () => {
    loginWindow = null;
    checkLoginStatus();
  });
}

// ── Twitter / X Login Window ───────────────────────────────────────────────

function openTwitterLoginWindow() {
  if (twitterLoginWindow && !twitterLoginWindow.isDestroyed()) {
    twitterLoginWindow.focus();
    return;
  }

  twitterLoginWindow = new BrowserWindow({
    width: 650,
    height: 780,
    parent: mainWindow || undefined,
    modal: false,
    title: 'Login to Twitter / X',
    webPreferences: {
      partition: undefined,
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
    },
  });

  twitterLoginWindow.setMenuBarVisibility(false);
  twitterLoginWindow.webContents.setUserAgent(getRealisticUserAgent());

  // Allow HTTPS popups for Google and Apple OAuth only
  twitterLoginWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (!/^https?:\/\//i.test(url || '')) return { action: 'deny' };
    return {
      action: 'allow',
      overrideBrowserWindowOptions: {
        width: 520,
        height: 680,
        webPreferences: {
          contextIsolation: true,
          nodeIntegration: false,
        },
      },
    };
  });

  // Inject helper banner explaining that Twitter/X web requires Username (@handle), not email
  const injectTwitterBanner = `
    (function() {
      if (document.getElementById('unsocial-twitter-tip')) return;
      const bar = document.createElement('div');
      bar.id = 'unsocial-twitter-tip';
      bar.innerHTML = '<strong>Tip:</strong> Please enter your <strong>Twitter username (@handle)</strong>, NOT your email address. X blocks email logins on desktop web browsers.';
      bar.style.cssText = 'position:fixed; top:0; left:0; right:0; z-index:9999999; background:#1d9bf0; color:#fff; padding:10px 16px; font-family:-apple-system,BlinkMacSystemFont,Segoe UI,Roboto,sans-serif; font-size:13px; line-height:1.4; text-align:center; box-shadow:0 2px 10px rgba(0,0,0,0.35); transition:background 0.3s;';
      if (document.body) document.body.appendChild(bar);

      // Watch for X's download_app_pivot redirect which happens if an email is entered
      setInterval(() => {
        const hash = window.location.hash || '';
        const bodyText = document.body ? document.body.innerText : '';
        if (hash.includes('download_app_pivot') || bodyText.includes('Get the app to finish signing up using email')) {
          bar.style.background = '#e0245e';
          bar.innerHTML = '<strong>⚠️ X blocked this email address!</strong> Please click the back arrow (←) above and enter your <strong>Twitter username (@handle)</strong> instead.';
        }
      }, 500);
    })();
  `;

  twitterLoginWindow.webContents.on('did-finish-load', () => {
    if (twitterLoginWindow && !twitterLoginWindow.isDestroyed()) {
      twitterLoginWindow.webContents.executeJavaScript(injectTwitterBanner).catch(() => {});
    }
  });

  twitterLoginWindow.webContents.on('did-navigate-in-page', () => {
    if (twitterLoginWindow && !twitterLoginWindow.isDestroyed()) {
      twitterLoginWindow.webContents.executeJavaScript(injectTwitterBanner).catch(() => {});
    }
  });

  twitterLoginWindow.loadURL('https://x.com/i/flow/login').catch(() => {});

  let twitterLoginClosed = false;
  let twitterPollInFlight = false;
  let twitterPollTimer = null;

  const tryCloseIfLoggedIn = async () => {
    if (twitterLoginClosed || twitterPollInFlight) return false;
    twitterPollInFlight = true;
    try {
      const [xCookies, twCookies] = await Promise.all([
        session.defaultSession.cookies.get({ domain: 'x.com', name: 'auth_token' }),
        session.defaultSession.cookies.get({ domain: 'twitter.com', name: 'auth_token' }),
      ]);
      const authCookie = [...xCookies, ...twCookies].find((c) => c.value.length > 0);
      if (authCookie && !twitterLoginClosed) {
        twitterLoginClosed = true;
        if (twitterPollTimer) { clearInterval(twitterPollTimer); twitterPollTimer = null; }
        sendToMain('login-status', { platform: 'twitter', loggedIn: true, confirmed: true });
        if (twitterLoginWindow && !twitterLoginWindow.isDestroyed()) twitterLoginWindow.close();
        return true;
      }
    } catch (_) {
    } finally {
      twitterPollInFlight = false;
    }
    return false;
  };

  twitterPollTimer = setInterval(tryCloseIfLoggedIn, 1500);

  const checkUrl = (url) => {
    if (url.startsWith('https://x.com/home') || url.startsWith('https://twitter.com/home')) {
      tryCloseIfLoggedIn();
    }
  };

  twitterLoginWindow.webContents.on('did-navigate', (_e, url) => checkUrl(url));
  twitterLoginWindow.webContents.on('did-navigate-in-page', (_e, url) => checkUrl(url));

  twitterLoginWindow.on('closed', () => {
    twitterLoginClosed = true;
    if (twitterPollTimer) { clearInterval(twitterPollTimer); twitterPollTimer = null; }
    twitterLoginWindow = null;
    checkTwitterLoginStatus();
  });
}

// ── Facebook Login Window ──────────────────────────────────────────────────

function openFacebookLoginWindow() {
  if (facebookLoginWindow && !facebookLoginWindow.isDestroyed()) {
    facebookLoginWindow.focus();
    return;
  }

  facebookLoginWindow = new BrowserWindow({
    width: 500,
    height: 720,
    parent: mainWindow || undefined,
    modal: false,
    title: 'Login to Facebook',
    webPreferences: {
      partition: undefined,
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
    },
  });

  facebookLoginWindow.setMenuBarVisibility(false);
  facebookLoginWindow.webContents.setUserAgent(getRealisticUserAgent());
  facebookLoginWindow.loadURL('https://www.facebook.com/login/').catch(() => {});

  facebookLoginWindow.webContents.on('did-navigate', (_e, url) => {
    if (
      url === 'https://www.facebook.com/' ||
      url === 'https://www.facebook.com' ||
      url.startsWith('https://www.facebook.com/?') ||
      url.startsWith('https://www.facebook.com/home')
    ) {
      sendToMain('login-status', { platform: 'facebook', loggedIn: true, confirmed: true });
      if (facebookLoginWindow && !facebookLoginWindow.isDestroyed()) facebookLoginWindow.close();
    }
  });

  facebookLoginWindow.on('closed', () => {
    facebookLoginWindow = null;
    checkFacebookLoginStatus();
  });
}

// ── LinkedIn Login Window ──────────────────────────────────────────────────

function openLinkedInLoginWindow() {
  if (linkedinLoginWindow && !linkedinLoginWindow.isDestroyed()) {
    linkedinLoginWindow.focus();
    return;
  }

  linkedinLoginWindow = new BrowserWindow({
    width: 500,
    height: 720,
    parent: mainWindow || undefined,
    modal: false,
    title: 'Login to LinkedIn',
    webPreferences: {
      partition: undefined,
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
    },
  });

  linkedinLoginWindow.setMenuBarVisibility(false);
  linkedinLoginWindow.webContents.setUserAgent(getRealisticUserAgent());
  linkedinLoginWindow.loadURL('https://www.linkedin.com/login').catch(() => {});

  // LinkedIn redirects through various URLs after login. Only close the
  // window when we can confirm the li_at session cookie is actually set.
  let linkedinLoginClosed = false;
  let linkedinPollInFlight = false;
  let linkedinPollTimer = null;

  const tryCloseIfLoggedIn = async () => {
    if (linkedinLoginClosed || linkedinPollInFlight) return false;
    linkedinPollInFlight = true;
    try {
      const liCookies = await session.defaultSession.cookies.get({ name: 'li_at' });
      const authCookie = liCookies.find((c) => c.value.length > 0 && c.domain.includes('linkedin'));
      if (authCookie && !linkedinLoginClosed) {
        linkedinLoginClosed = true;
        if (linkedinPollTimer) { clearInterval(linkedinPollTimer); linkedinPollTimer = null; }
        sendToMain('login-status', { platform: 'linkedin', loggedIn: true, confirmed: true });
        if (linkedinLoginWindow && !linkedinLoginWindow.isDestroyed()) linkedinLoginWindow.close();
        return true;
      }
    } catch (_) {
    } finally {
      linkedinPollInFlight = false;
    }
    return false;
  };

  const checkLinkedInUrl = (url) => {
    return url.startsWith('https://www.linkedin.com/feed') ||
           url.startsWith('https://www.linkedin.com/mynetwork') ||
           url.startsWith('https://www.linkedin.com/in/') ||
           (url.startsWith('https://www.linkedin.com/') && !url.includes('/login') && !url.includes('/checkpoint'));
  };

  // When we navigate to a logged-in-looking URL, start polling for the cookie
  const startPolling = () => {
    if (linkedinPollTimer || linkedinLoginClosed) return;
    linkedinPollTimer = setInterval(tryCloseIfLoggedIn, 1500);
    // Also try immediately
    tryCloseIfLoggedIn();
  };

  linkedinLoginWindow.webContents.on('did-navigate', (_e, url) => {
    if (checkLinkedInUrl(url)) startPolling();
  });

  linkedinLoginWindow.webContents.on('will-redirect', (_e, url) => {
    if (checkLinkedInUrl(url)) startPolling();
  });

  linkedinLoginWindow.webContents.on('did-finish-load', () => {
    if (!linkedinLoginWindow || linkedinLoginWindow.isDestroyed()) return;
    const url = linkedinLoginWindow.webContents.getURL();
    if (checkLinkedInUrl(url)) startPolling();
  });

  linkedinLoginWindow.on('closed', () => {
    linkedinLoginClosed = true;
    if (linkedinPollTimer) { clearInterval(linkedinPollTimer); linkedinPollTimer = null; }
    linkedinLoginWindow = null;
    checkLinkedInLoginStatus();
  });
}

// ── Reddit Login Window ───────────────────────────────────────────────────

function openRedditLoginWindow() {
  if (redditLoginWindow && !redditLoginWindow.isDestroyed()) {
    redditLoginWindow.focus();
    return;
  }

  redditLoginWindow = new BrowserWindow({
    width: 520,
    height: 720,
    parent: mainWindow || undefined,
    modal: false,
    title: 'Login to Reddit',
    webPreferences: {
      partition: undefined,
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  redditLoginWindow.setMenuBarVisibility(false);
  redditLoginWindow.webContents.setUserAgent(getRealisticUserAgent());

  redditLoginWindow.loadURL('https://www.reddit.com/login/').catch(() => {});

  const checkClose = async (url) => {
    try {
      const cookies = await session.defaultSession.cookies.get({ domain: 'reddit.com' });
      const authCookie = cookies.find((c) => (c.name === 'reddit_session' || c.name === 'token' || c.name === 'session') && c.value.length > 0);
      if (authCookie && !url.includes('/login') && !url.includes('/register') && !url.includes('/password')) {
        sendToMain('login-status', { platform: 'reddit', loggedIn: true, confirmed: true });
        if (redditLoginWindow && !redditLoginWindow.isDestroyed()) redditLoginWindow.close();
      }
    } catch (_) {}
  };

  redditLoginWindow.webContents.on('did-navigate', (_e, url) => {
    checkClose(url);
  });

  redditLoginWindow.on('closed', () => {
    redditLoginWindow = null;
    checkRedditLoginStatus();
  });
}

let telegramLoginWindow = null;
function openTelegramLoginWindow() {
  if (telegramLoginWindow && !telegramLoginWindow.isDestroyed()) {
    telegramLoginWindow.focus();
    return;
  }

  telegramLoginWindow = new BrowserWindow({
    width: 520,
    height: 700,
    parent: mainWindow || undefined,
    modal: false,
    title: 'Log into Telegram (for Private Channels)',
    backgroundColor: '#1a1a2e',
    webPreferences: {
      partition: undefined,
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  telegramLoginWindow.setMenuBarVisibility(false);
  telegramLoginWindow.webContents.setUserAgent(getRealisticUserAgent());

  telegramLoginWindow.loadURL('https://web.telegram.org/k/').catch(() => {});

  // Poll localStorage inside Telegram Web K to detect when QR/phone login completes
  let telegramLoginClosed = false;
  let telegramPollInFlight = false;
  const authPollInterval = setInterval(async () => {
    if (telegramLoginClosed || telegramPollInFlight) return;
    if (!telegramLoginWindow || telegramLoginWindow.isDestroyed()) {
      clearInterval(authPollInterval);
      return;
    }
    telegramPollInFlight = true;
    try {
      const isAuthed = await telegramLoginWindow.webContents.executeJavaScript(`
        (function() {
          try {
            const raw = localStorage.getItem('user_auth') || localStorage.getItem('account1');
            if (!raw) return false;
            const parsed = JSON.parse(raw);
            return Boolean(parsed && (parsed.id || parsed.userId));
          } catch (_) {
            return false;
          }
        })()
      `);
      if (isAuthed && !telegramLoginClosed) {
        telegramLoginClosed = true;
        clearInterval(authPollInterval);
        store.set('telegramLoggedIn', true);
        resolveNotificationsBySubstring('Telegram session');
        sendToMain('login-status', { platform: 'telegram', loggedIn: true });
        if (telegramLoginWindow && !telegramLoginWindow.isDestroyed()) {
          telegramLoginWindow.close();
        }
      }
    } catch (_) {
    } finally {
      telegramPollInFlight = false;
    }
  }, 1200);

  telegramLoginWindow.on('closed', () => {
    telegramLoginClosed = true;
    clearInterval(authPollInterval);
    telegramLoginWindow = null;
    checkTelegramLoginStatus();
  });
}

// ── Login Status Checks ────────────────────────────────────────────────────

async function checkLoginStatus() {
  try {
    const cookies = await session.defaultSession.cookies.get({
      domain: '.instagram.com',
      name: 'sessionid',
    });
    const loggedIn = cookies.length > 0 && cookies[0].value.length > 0;
    sendToMain('login-status', { platform: 'instagram', loggedIn });
    if (!loggedIn) {
      const feeds = store.get('feeds');
      if (feeds.some((f) => (f.platform || 'instagram') === 'instagram' || f.platform === 'instagram-stories')) {
        addNotificationIfUnique('warning', 'Instagram session expired — please log in again', 'Instagram session');
      }
    } else {
      resolveNotificationsBySubstring('Instagram session');
    }
    return loggedIn;
  } catch {
    return false;
  }
}

async function checkTwitterLoginStatus() {
  try {
    const [xCookies, twCookies] = await Promise.all([
      session.defaultSession.cookies.get({ domain: 'x.com', name: 'auth_token' }),
      session.defaultSession.cookies.get({ domain: 'twitter.com', name: 'auth_token' }),
    ]);
    const authCookie = [...xCookies, ...twCookies].find((c) => c.value.length > 0);
    const loggedIn = !!authCookie;
    sendToMain('login-status', { platform: 'twitter', loggedIn });
    if (!loggedIn) {
      const feeds = store.get('feeds');
      if (feeds.some((f) => f.platform === 'twitter')) {
        addNotificationIfUnique('warning', 'Twitter/X session expired — please log in again', 'Twitter/X session');
      }
    } else {
      resolveNotificationsBySubstring('Twitter/X session');
    }
    return loggedIn;
  } catch {
    return false;
  }
}

async function checkFacebookLoginStatus() {
  try {
    const cookies = await session.defaultSession.cookies.get({
      domain: '.facebook.com',
      name: 'c_user',
    });
    const loggedIn = cookies.length > 0 && cookies[0].value.length > 0;
    sendToMain('login-status', { platform: 'facebook', loggedIn });
    if (!loggedIn) {
      const feeds = store.get('feeds');
      if (feeds.some((f) => f.platform === 'facebook')) {
        addNotificationIfUnique('warning', 'Facebook session expired — please log in again', 'Facebook session');
      }
    } else {
      resolveNotificationsBySubstring('Facebook session');
    }
    return loggedIn;
  } catch {
    return false;
  }
}

async function checkLinkedInLoginStatus() {
  try {
    const liCookies = await session.defaultSession.cookies.get({ name: 'li_at' });
    const authCookie = liCookies.find((c) => c.value.length > 0 && c.domain.includes('linkedin'));
    const loggedIn = !!authCookie;
    sendToMain('login-status', { platform: 'linkedin', loggedIn });
    if (!loggedIn) {
      const feeds = store.get('feeds');
      if (feeds.some((f) => f.platform === 'linkedin')) {
        addNotificationIfUnique('warning', 'LinkedIn session expired — please log in again', 'LinkedIn session');
      }
    } else {
      resolveNotificationsBySubstring('LinkedIn session');
    }
    return loggedIn;
  } catch {
    return false;
  }
}

async function checkRedditLoginStatus() {
  try {
    const cookies = await session.defaultSession.cookies.get({ domain: 'reddit.com' });
    const authCookie = cookies.find((c) => (c.name === 'reddit_session' || c.name === 'token' || c.name === 'session') && c.value.length > 0);
    const loggedIn = !!authCookie;
    sendToMain('login-status', { platform: 'reddit', loggedIn });
    if (!loggedIn) {
      const feeds = store.get('feeds');
      if (feeds.some((f) => f.platform === 'reddit')) {
        addNotificationIfUnique('warning', 'Reddit session expired — please log in again', 'Reddit session');
      }
    } else {
      resolveNotificationsBySubstring('Reddit session');
    }
    return loggedIn;
  } catch {
    return false;
  }
}

async function checkTelegramLoginStatus() {
  try {
    const loggedIn = Boolean(store.get('telegramLoggedIn'));
    sendToMain('login-status', { platform: 'telegram', loggedIn });
    if (!loggedIn) {
      const feeds = store.get('feeds');
      // Only warn if user has private Telegram channels (public channels do not require login)
      if (feeds.some((f) => f.platform === 'telegram' && (f.isPrivate || String(f.username || '').startsWith('c/') || String(f.username || '').startsWith('invite/')))) {
        addNotificationIfUnique('warning', 'Telegram session required for private channels — please log in', 'Telegram session');
      }
    } else {
      resolveNotificationsBySubstring('Telegram session');
    }
    return loggedIn;
  } catch {
    return false;
  }
}

// ── Custom Website Login State ─────────────────────────────────────────────
//
// loggedIn semantics for custom feeds with usesLogin:
//   true  -> the page itself showed a logged-in session (e.g. a "Log out" link)
//   false -> the page showed a login form / login link / "must be logged in"
//   null  -> not yet verified (site gives no clear signal either way)
// Cookies are NOT trusted to mean "logged in": many sites (such as phpBB forums)
// set "session" cookies for guests too.

function getFeedBaseDomain(f) {
  return getDomainPartsFromUrl(f.fullUrl || f.url || '').baseDomain || '';
}

function isCustomFeedPaused(f) {
  return (f.platform || 'instagram') === 'custom' && Boolean(f.loginPaused);
}

function notifyFeedsUpdated() {
  sendToMain('feeds-updated');
}

/**
 * Record a failed custom-feed scrape. Login failures pause auto-refresh for the
 * feed AND every other login-based feed on the same domain, so we stop hitting
 * the site until the user re-logs in.
 */
function recordCustomFeedFailure(username, err) {
  const feeds = store.get('feeds');
  const target = feeds.find(f => f.username === username && (f.platform || 'instagram') === 'custom');
  if (!target) return;

  target.lastError = err.message;

  if (err.isLoginError) {
    const domain = getFeedBaseDomain(target);
    const nowIso = new Date().toISOString();
    const pausedNames = [];
    for (const f of feeds) {
      if ((f.platform || 'instagram') !== 'custom') continue;
      const sameGroup = f === target || (domain && f.usesLogin && getFeedBaseDomain(f) === domain);
      if (!sameGroup) continue;
      f.loginError = true;
      f.loggedIn = false;
      if (!f.loginPaused) f.loginPausedAt = nowIso;
      f.loginPaused = true;
      if (err.lockedOut) f.loginLockedOut = true;
      if (f !== target) {
        f.lastError = `Paused — login problem detected on ${domain} (via "${target.alias || target.username}"). Re-login to resume.`;
      }
      pausedNames.push(f.alias || f.username);
    }
    addNotification(
      'warning',
      `${domain || 'Custom site'} login ${err.lockedOut ? 'locked (too many attempts)' : 'expired'} — auto-refresh paused for ${pausedNames.length} feed${pausedNames.length === 1 ? '' : 's'} until you re-login (@${username})`
    );
  }

  store.set('feeds', feeds);
  notifyFeedsUpdated();
}

/** Record a successful custom-feed scrape and its page-detected login state. */
function recordCustomFeedSuccess(username, loginState) {
  const feeds = store.get('feeds').map((f) => {
    if (!(f.username === username && (f.platform || 'instagram') === 'custom')) return f;
    const next = {
      ...f,
      loginError: false,
      lastError: null,
      loginPaused: false,
      loginPausedAt: null,
      loginLockedOut: false,
    };
    if (f.usesLogin) {
      if (loginState === 'logged-in') {
        next.loggedIn = true;
        next.loginVerifiedAt = new Date().toISOString();
      }
      // If scrape succeeded, retain current loggedIn state and do not pause feed
    }
    return next;
  });
  store.set('feeds', feeds);
  notifyFeedsUpdated();
}

/** Clear pause / error state for all custom feeds on a domain after a verified or confirmed login. */
function markCustomDomainLoggedIn(domain, username, authCookieNames) {
  const nowIso = new Date().toISOString();
  const updatedUsernames = [];
  const feeds = (store.get('feeds') || []).map((f) => {
    if ((f.platform || 'instagram') !== 'custom') return f;
    const isTarget = Boolean(username && f.username === username);
    const sameDomain = Boolean(domain && getFeedBaseDomain(f) === domain);
    if (!isTarget && !sameDomain) return f;
    updatedUsernames.push(f.username);
    return {
      ...f,
      usesLogin: true,
      loggedIn: true,
      loginVerifiedAt: nowIso,
      loginError: false,
      loginPaused: false,
      loginPausedAt: null,
      loginLockedOut: false,
      lastError: null,
      authCookieNames: authCookieNames && authCookieNames.length ? authCookieNames : (f.authCookieNames || []),
    };
  });
  store.set('feeds', feeds);
  for (const u of updatedUsernames) {
    resolveNotificationsForFeed(u);
  }
  notifyFeedsUpdated();
  return { updatedCount: updatedUsernames.length, updatedUsernames };
}

/**
 * Lightweight, request-free status check (runs on get-feeds / platform checks).
 * Groups feeds by domain so all feeds from the same website stay in sync.
 */
async function checkCustomFeedsLoginStatus() {
  try {
    const initialFeeds = store.get('feeds') || [];

    // Pre-fetch cookies once for all custom domains before mutating live store
    const domainStatusCache = new Map();
    const hasCustomLoginFeeds = initialFeeds.some(
      (f) => (f.platform || 'instagram') === 'custom' && f.usesLogin
    );
    if (hasCustomLoginFeeds) {
      const allCookies = await session.defaultSession.cookies.get({});
      for (const f of initialFeeds) {
        if ((f.platform || 'instagram') !== 'custom' || !f.usesLogin) continue;
        const domain = getFeedBaseDomain(f);
        if (!domain || domainStatusCache.has(domain)) continue;
        domainStatusCache.set(domain, await getSiteCookies(f.fullUrl || f.url, allCookies));
      }
    }

    // Re-read latest feeds after async cookie queries so concurrent writes are never clobbered
    const feeds = store.get('feeds') || [];
    let changed = false;
    const nowIso = new Date().toISOString();

    for (const f of feeds) {
      if ((f.platform || 'instagram') !== 'custom') continue;

      if (f.usesLogin === undefined) {
        f.usesLogin = false;
        f.loggedIn = false;
        changed = true;
        continue;
      }

      if (!f.usesLogin) {
        if (f.loggedIn !== false) {
          f.loggedIn = false;
          changed = true;
        }
        continue;
      }

      const domain = getFeedBaseDomain(f);
      if (!domain) continue;

      const status = domainStatusCache.get(domain);
      if (!status) continue;

      // If site is a phpBB forum, verify registered user ID
      const isPhpBB = isPhpBBSite(status.all, domain);
      if (isPhpBB) {
        if (status.isPhpBBLoggedIn && !f.loginLockedOut) {
          if (f.loggedIn !== true || f.loginError || f.loginPaused) {
            f.loggedIn = true;
            f.loginError = false;
            f.loginPaused = false;
            f.loginPausedAt = null;
            f.lastError = null;
            changed = true;
          }
          continue;
        } else {
          // phpBB guest session or missing authenticated user cookie
          if (f.loggedIn !== false || !f.loginError || !f.loginPaused) {
            f.loggedIn = false;
            f.loginError = true;
            if (!f.loginPaused) f.loginPausedAt = nowIso;
            f.loginPaused = true;
            if (!f.lastError || f.lastError.includes('guest session')) {
              f.lastError = 'Session expired — not logged in. Re-login needed.';
            }
            changed = true;
          }
          continue;
        }
      }

      // If saved session cookies disappeared entirely -> definitely logged out.
      const names = Array.isArray(f.authCookieNames) ? f.authCookieNames : [];
      if (names.length > 0 && f.loggedIn !== false) {
        const present = new Set(status.all.map((c) => c.name));
        if (!names.some((n) => present.has(n))) {
          f.loggedIn = false;
          f.loginError = true;
          if (!f.loginPaused) f.loginPausedAt = nowIso;
          f.loginPaused = true;
          f.lastError = 'Session expired — login cookies missing. Re-login needed.';
          changed = true;
        }
      }
    }

    if (changed) {
      store.set('feeds', feeds);
    }
    return feeds;
  } catch (err) {
    console.error('[Custom Login Check] Error:', err.message);
    return store.get('feeds');
  }
}

async function checkAllPlatforms() {
  const [, instagram, twitter, facebook, linkedin, reddit, telegram] = await Promise.all([
    checkCustomFeedsLoginStatus(),
    checkLoginStatus(),
    checkTwitterLoginStatus(),
    checkFacebookLoginStatus(),
    checkLinkedInLoginStatus(),
    checkRedditLoginStatus(),
    checkTelegramLoginStatus(),
  ]);
  return { instagram, twitter, facebook, linkedin, reddit, telegram };
}

async function clearOriginsStorage(origins) {
  for (const origin of origins) {
    await session.defaultSession.clearStorageData({ origin });
  }
}

// ── IPC Handlers ───────────────────────────────────────────────────────────

// Instagram auth
ipcMain.handle('get-app-version', () => app.getVersion());
ipcMain.handle('open-login', () => openLoginWindow());
ipcMain.handle('check-login', () => checkLoginStatus());
ipcMain.handle('logout', async () => {
  await clearOriginsStorage(['https://www.instagram.com', 'https://instagram.com']);
  sendToMain('login-status', { platform: 'instagram', loggedIn: false });
});

// Twitter auth
ipcMain.handle('open-twitter-login', () => openTwitterLoginWindow());
ipcMain.handle('check-twitter-login', () => checkTwitterLoginStatus());
ipcMain.handle('logout-twitter', async () => {
  await clearOriginsStorage(['https://x.com', 'https://twitter.com']);
  sendToMain('login-status', { platform: 'twitter', loggedIn: false });
});

// Facebook auth
ipcMain.handle('open-facebook-login', () => openFacebookLoginWindow());
ipcMain.handle('check-facebook-login', () => checkFacebookLoginStatus());
ipcMain.handle('logout-facebook', async () => {
  await clearOriginsStorage(['https://www.facebook.com', 'https://facebook.com']);
  sendToMain('login-status', { platform: 'facebook', loggedIn: false });
});

// LinkedIn auth
ipcMain.handle('open-linkedin-login', () => openLinkedInLoginWindow());
ipcMain.handle('check-linkedin-login', () => checkLinkedInLoginStatus());
ipcMain.handle('logout-linkedin', async () => {
  await clearOriginsStorage(['https://www.linkedin.com', 'https://linkedin.com']);
  sendToMain('login-status', { platform: 'linkedin', loggedIn: false });
});

// Reddit auth
ipcMain.handle('open-reddit-login', () => openRedditLoginWindow());
ipcMain.handle('check-reddit-login', () => checkRedditLoginStatus());
ipcMain.handle('logout-reddit', async () => {
  await clearOriginsStorage(['https://www.reddit.com', 'https://reddit.com']);
  sendToMain('login-status', { platform: 'reddit', loggedIn: false });
});

ipcMain.handle('parse-reddit-url', (_e, input) => {
  return parseRedditInput(input);
});

// Telegram auth (needed only for private channels)
ipcMain.handle('open-telegram-login', () => openTelegramLoginWindow());
ipcMain.handle('check-telegram-login', () => checkTelegramLoginStatus());
ipcMain.handle('logout-telegram', async () => {
  store.set('telegramLoggedIn', false);
  await clearOriginsStorage(['https://web.telegram.org', 'https://t.me']);
  sendToMain('login-status', { platform: 'telegram', loggedIn: false });
});
ipcMain.handle('list-telegram-channels', async () => {
  return await listTelegramChannels();
});

// Calendar helpers
ipcMain.handle('parse-calendar-url', (_e, input) => {
  return parseCalendarInput(input, { forceCalendar: true });
});

ipcMain.handle('pick-calendar-file', async () => {
  const result = await dialog.showOpenDialog(mainWindow || undefined, {
    title: 'Select iCalendar (.ics) File',
    properties: ['openFile'],
    filters: [
      { name: 'iCalendar Files (.ics)', extensions: ['ics', 'ical', 'ifb', 'vcs'] },
      { name: 'All Files', extensions: ['*'] },
    ],
  });
  if (result.canceled || !result.filePaths || result.filePaths.length === 0) {
    return null;
  }
  return result.filePaths[0];
});

// Force reset: clear ALL cookies + storage for a platform (nuclear option)
ipcMain.handle('force-reset-platform', async (_e, platform) => {
  const domainMap = {
    instagram: ['https://www.instagram.com', 'https://instagram.com'],
    twitter: ['https://x.com', 'https://twitter.com', 'https://api.twitter.com'],
    facebook: ['https://www.facebook.com', 'https://facebook.com'],
    linkedin: ['https://www.linkedin.com', 'https://linkedin.com'],
    reddit: ['https://www.reddit.com', 'https://reddit.com'],
    telegram: ['https://web.telegram.org', 'https://t.me', 'https://telegram.org'],
  };
  const origins = domainMap[platform];
  if (!origins) return;

  if (platform === 'telegram') {
    store.set('telegramLoggedIn', false);
  }

  // Clear all storage types for these origins
  for (const origin of origins) {
    await session.defaultSession.clearStorageData({ origin });
  }

  // Also nuke cookies by domain (catches subdomains the origin-based clear might miss)
  const domainParts = {
    instagram: ['instagram.com'],
    twitter: ['x.com', 'twitter.com'],
    facebook: ['facebook.com'],
    linkedin: ['linkedin.com'],
    reddit: ['reddit.com'],
    telegram: ['telegram.org', 't.me'],
  };
  for (const domain of (domainParts[platform] || [])) {
    const cookies = await session.defaultSession.cookies.get({ domain });
    for (const cookie of cookies) {
      const url = `https://${cookie.domain.replace(/^\./, '')}${cookie.path}`;
      await session.defaultSession.cookies.remove(url, cookie.name).catch(() => {});
    }
  }

  sendToMain('login-status', { platform, loggedIn: false });
  return true;
});

ipcMain.handle('get-feeds', async () => {
  return await checkCustomFeedsLoginStatus();
});

function parseFeedCoreInput(input, fallbackFeedKey = '') {
  if (typeof input === 'object' && input !== null) {
    const rawUrl = String(input.targetUrl || input.fullUrl || input.url || '').trim();
    const isRedditUrl = /^https?:\/\/(?:[a-zA-Z0-9-]+\.)?reddit\.com(?:\/|$)/i.test(rawUrl)
      || /^(?:[a-zA-Z0-9-]+\.)?reddit\.com(?:\/|$)/i.test(rawUrl);
    if (input.platform === 'calendar') {
      return parseCalendarInput(input, { forceCalendar: true });
    }
    if (input.platform === 'instagram-stories') {
      const rawStoryInput = String(input.username || rawUrl || '').trim();
      const fromStories = parseInstagramStoriesInput(rawStoryInput);
      let uname = fromStories ? fromStories.username : '';
      if (!uname) {
        const igProfileMatch = rawStoryInput.match(
          /^(?:https?:\/\/)?(?:(?:www|m)\.)?instagram\.com\/([a-zA-Z0-9._]+)(?:[/?#].*)?$/i
        );
        uname = igProfileMatch ? igProfileMatch[1] : normalizeInstagramUsername(rawStoryInput);
      }
      if (
        !uname ||
        !/^[a-zA-Z0-9._]{1,30}$/.test(uname) ||
        ['stories', 'explore', 'reels', 'accounts', 'direct', 'p', 'reel'].includes(uname.toLowerCase())
      ) {
        return null;
      }
      const feedKey = fallbackFeedKey || input.feedKey || sanitizeFeedKey(`${uname}-stories`);
      return {
        username: uname,
        platform: 'instagram-stories',
        feedKey,
        alias: (input.alias && String(input.alias).trim()) || `${uname} (Stories)`,
        fullUrl: `https://www.instagram.com/stories/${uname}/`,
      };
    }
    if (input.platform === 'reddit' || isRedditUrl || /^\/?(?:r|u|user)\//i.test(rawUrl)) {
      const fromUrl = parseRedditInput(rawUrl) || {};
      const username = input.username || fromUrl.username || 'r-reddit-feed';
      const fullUrl = rawUrl || fromUrl.fullUrl || '';
      return {
        ...fromUrl,
        ...input,
        platform: 'reddit',
        username,
        fullUrl,
        alias: input.alias || fromUrl.alias || username,
        feedKey: fallbackFeedKey || input.feedKey || fromUrl.username || sanitizeFeedKey(username),
      };
    }
    if (input.platform && input.username) {
      return input;
    }
    if (!rawUrl) return null;
    const parsed = parseProfileInput(rawUrl);
    if (parsed && input.alias) parsed.alias = input.alias;
    return parsed;
  }
  return parseProfileInput(input);
}

function buildEmptyPostsErrorMessage(platform, parsed, username) {
  if (platform === 'txt') {
    return `Found no entries in ${parsed.fullUrl}. Make sure the file is a valid changelog.`;
  }
  if (platform === 'calendar') {
    return `Found no events in calendar (${parsed.fullUrl}). Make sure the calendar has events and is publicly accessible.`;
  }
  if (platform === 'reddit') {
    return `Found no posts for ${parsed.alias || username} on Reddit. Make sure the subreddit exists or check your search/sort options.`;
  }
  if (platform === 'telegram') {
    return `Found no posts for ${parsed.alias || username} on Telegram. If this is a private channel, make sure you are logged into Telegram.`;
  }
  return `Found no posts for @${username} on ${platform}. Make sure you are logged in and the profile is accessible.`;
}

function resolveProfileUrl(platform, username, parsed, profileData, input, isPrivateTg) {
  const isOrg = Boolean(
    username &&
    typeof username === 'string' &&
    (username.startsWith('company/') || username.startsWith('showcase/') || username.startsWith('school/'))
  );
  const rawFallback = typeof input === 'string' ? input : '';
  switch (platform) {
    case 'twitter':
      return getTwitterProfileUrl(username);
    case 'facebook':
      return `https://www.facebook.com/${username}`;
    case 'linkedin':
      return isOrg ? `https://www.linkedin.com/${username}` : `https://www.linkedin.com/in/${username}`;
    case 'txt':
    case 'reddit':
      return parsed.fullUrl || rawFallback;
    case 'calendar':
      return profileData.siteUrl || parsed.siteUrl || parsed.fullUrl || rawFallback;
    case 'telegram':
      return isPrivateTg ? `https://t.me/${username}` : `https://t.me/s/${username}`;
    case 'instagram-stories':
      return `https://www.instagram.com/stories/${username}/`;
    case 'instagram':
    default:
      return `https://www.instagram.com/${username}/`;
  }
}

async function addFeedCore(input) {
  const hasExplicitAlias = Boolean(typeof input === 'object' && input !== null && input.alias && String(input.alias).trim());
  const parsed = parseFeedCoreInput(input);

  if (!parsed) throw new Error('Invalid URL or username. Supported: Telegram, Reddit, Calendar (.ics / Google / Outlook), Instagram, Twitter/X, Facebook, LinkedIn, any website URL, or .txt URLs');

  let { username, platform } = parsed;
  if (platform === 'twitter') {
    username = normalizeTwitterUsername(username);
  }
  if (platform === 'custom') {
    return await handleAddCustomFeed(parsed);
  }

  const initialFeeds = store.get('feeds') || [];
  // Use platform+username as unique key so same username on different platforms is allowed
  if (initialFeeds.find((f) => f.username === username && (f.platform || 'instagram') === platform)) {
    throw new Error(`Already tracking ${parsed.alias || username} on ${platform}`);
  }

  const profileData = await scrapeFeedByPlatform({ ...parsed, username, platform }, 'Add feed');
  // If a Telegram invite link resolved to a permanent channel username, adopt it
  if (platform === 'telegram' && profileData && profileData.username && profileData.username !== username) {
    username = profileData.username;
    const latestFeeds = store.get('feeds') || [];
    if (latestFeeds.find((f) => f.username === username && f.platform === platform)) {
      throw new Error(`Already tracking ${profileData.fullName || username} on Telegram`);
    }
  }

  if (!profileData || !Array.isArray(profileData.posts) || (platform !== 'instagram-stories' && profileData.posts.length < 1)) {
    throw new Error(buildEmptyPostsErrorMessage(platform, parsed, username));
  }

  // Re-focus main window after hidden scraper window was destroyed
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.focus();

  const isPrivateTg = platform === 'telegram' && Boolean(profileData.isPrivate ?? parsed.isPrivate ?? username.startsWith('c/'));
  const profileUrl = resolveProfileUrl(platform, username, parsed, profileData, input, isPrivateTg);
  const feedKey = sanitizeFeedKey(parsed.feedKey || (platform === 'instagram-stories' ? `${username}-stories` : username));
  const latestPostDate = computeLatestPostDate(profileData.posts, null);

  const defaultAlias =
    (platform === 'calendar' && !hasExplicitAlias && profileData.fullName ? profileData.fullName : null) ||
    parsed.alias ||
    (platform === 'instagram-stories' ? `${username} (Stories)` : null) ||
    (platform === 'telegram' && isPrivateTg && profileData.fullName ? profileData.fullName : username);

  const entry = {
    url: profileUrl,
    username,
    feedKey,
    platform,
    igUserId: platform === 'instagram-stories' ? (profileData.igUserId || parsed.igUserId || null) : undefined,
    isPrivate: platform === 'telegram' ? isPrivateTg : undefined,
    chatId: platform === 'telegram' ? (profileData.chatId || parsed.chatId || null) : undefined,
    calendarProvider: platform === 'calendar' ? (profileData.calendarProvider || parsed.calendarProvider || 'ics') : undefined,
    calendarProviderLabel: platform === 'calendar' ? (profileData.calendarProviderLabel || parsed.calendarProviderLabel || 'Calendar') : undefined,
    siteUrl: platform === 'calendar' ? (profileData.siteUrl || parsed.siteUrl || parsed.fullUrl) : undefined,
    subTab: parsed.subTab || null,
    fullUrl: platform === 'twitter'
      ? profileUrl
      : (parsed.fullUrl || (platform === 'txt' || platform === 'reddit' || platform === 'telegram' || platform === 'calendar' || platform === 'instagram-stories' ? profileUrl : null)),
    alias: defaultAlias,
    directExternalLink: Boolean(parsed.directExternalLink),
    filterKeywords: parsed.filterKeywords || [],
    lastChecked: new Date().toISOString(),
    postCount: profileData.posts.length,
    latestPostDate,
  };

  profileData.feedKey = feedKey;
  profileData.alias = entry.alias;
  profileData.fullUrl = entry.fullUrl;
  profileData.directExternalLink = entry.directExternalLink;
  profileData.filterKeywords = entry.filterKeywords;
  const genResultAdd = await generateFeed(feedKey, profileData, store, platform);
  if (genResultAdd && typeof genResultAdd.postCount === 'number') {
    entry.postCount = genResultAdd.postCount;
  }

  // Re-read latest feeds right before writing so concurrent updates aren't clobbered
  const freshFeeds = store.get('feeds') || [];
  if (freshFeeds.find((f) => f.username === username && (f.platform || 'instagram') === platform)) {
    throw new Error(`Already tracking ${parsed.alias || username} on ${platform}`);
  }
  freshFeeds.push(entry);
  store.set('feeds', freshFeeds);

  notifyFeedsUpdated();
  return entry;
}

ipcMain.handle('add-feed', async (_e, input) => {
  return await addFeedCore(input);
});

/**
 * Re-do setup / reconfigure an existing feed in place without removing it.
 * Preserves feedKey (so RSS reader subscriptions keep working), filterKeywords, and boosted flag.
 */
async function reconfigureFeedCore(oldUsername, oldPlatform, input) {
  const origPlat = oldPlatform || 'instagram';
  const existingFeeds = store.get('feeds') || [];
  const existingIdx = existingFeeds.findIndex(
    (f) => f.username === oldUsername && (f.platform || 'instagram') === origPlat
  );
  if (existingIdx === -1) {
    throw new Error('Feed not found');
  }
  const existing = existingFeeds[existingIdx];

  const hasExplicitAlias = Boolean(typeof input === 'object' && input !== null && input.alias && String(input.alias).trim());
  const parsed = parseFeedCoreInput(input, existing.feedKey || '');

  if (!parsed) {
    throw new Error('Invalid URL or username. Supported: Telegram, Reddit, Calendar (.ics / Google / Outlook), Instagram, Twitter/X, Facebook, LinkedIn, any website URL, or .txt URLs');
  }

  let { username, platform } = parsed;
  if (platform === 'twitter') {
    username = normalizeTwitterUsername(username);
  }

  // Custom websites get routed to the custom reconfigure wizard flow
  if (platform === 'custom') {
    return await handleReconfigureCustomFeed(oldUsername, origPlat, parsed.fullUrl);
  }

  // Duplicate check excluding the feed being reconfigured
  if (existingFeeds.some((f, idx) => idx !== existingIdx && f.username === username && (f.platform || 'instagram') === platform)) {
    throw new Error(`Already tracking ${parsed.alias || username} on ${platform}`);
  }

  const profileData = await scrapeFeedByPlatform({ ...parsed, username, platform }, 'Reconfigure feed');
  if (platform === 'telegram' && profileData && profileData.username && profileData.username !== username) {
    username = profileData.username;
    const latestFeeds = store.get('feeds') || [];
    if (latestFeeds.some((f) => !(f.username === oldUsername && (f.platform || 'instagram') === origPlat) && f.username === username && f.platform === platform)) {
      throw new Error(`Already tracking ${profileData.fullName || username} on Telegram`);
    }
  }

  if (!profileData || !Array.isArray(profileData.posts) || (platform !== 'instagram-stories' && profileData.posts.length < 1)) {
    throw new Error(buildEmptyPostsErrorMessage(platform, parsed, username));
  }

  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.focus();

  const isPrivateTg = platform === 'telegram' && Boolean(profileData.isPrivate ?? parsed.isPrivate ?? username.startsWith('c/'));
  const profileUrl = resolveProfileUrl(platform, username, parsed, profileData, input, isPrivateTg);

  // Preserve the existing feedKey so RSS reader subscriptions never break
  const feedKey = sanitizeFeedKey(existing.feedKey || existing.username || username);
  const latestPostDate = computeLatestPostDate(profileData.posts, null);

  const resolvedAlias =
    (hasExplicitAlias ? String(input.alias).trim() : null) ||
    existing.alias ||
    (platform === 'calendar' && profileData.fullName ? profileData.fullName : null) ||
    parsed.alias ||
    (platform === 'instagram-stories' ? `${username} (Stories)` : null) ||
    (platform === 'telegram' && isPrivateTg && profileData.fullName ? profileData.fullName : username);

  const updatedEntry = {
    url: profileUrl,
    username,
    feedKey,
    platform,
    igUserId: platform === 'instagram-stories' ? (profileData.igUserId || parsed.igUserId || existing.igUserId || null) : undefined,
    isPrivate: platform === 'telegram' ? isPrivateTg : undefined,
    chatId: platform === 'telegram' ? (profileData.chatId || parsed.chatId || null) : undefined,
    calendarProvider: platform === 'calendar' ? (profileData.calendarProvider || parsed.calendarProvider || 'ics') : undefined,
    calendarProviderLabel: platform === 'calendar' ? (profileData.calendarProviderLabel || parsed.calendarProviderLabel || 'Calendar') : undefined,
    siteUrl: platform === 'calendar' ? (profileData.siteUrl || parsed.siteUrl || parsed.fullUrl) : undefined,
    subTab: parsed.subTab || null,
    fullUrl: platform === 'twitter'
      ? profileUrl
      : (parsed.fullUrl || (platform === 'txt' || platform === 'reddit' || platform === 'telegram' || platform === 'calendar' || platform === 'instagram-stories' ? profileUrl : null)),
    alias: resolvedAlias,
    directExternalLink: typeof parsed.directExternalLink === 'boolean'
      ? parsed.directExternalLink
      : Boolean(existing.directExternalLink),
    filterKeywords: Array.isArray(existing.filterKeywords) ? existing.filterKeywords : [],
    boosted: Boolean(existing.boosted),
    lastChecked: new Date().toISOString(),
    postCount: profileData.posts.length,
    latestPostDate,
  };

  profileData.feedKey = feedKey;
  profileData.alias = updatedEntry.alias;
  profileData.fullUrl = updatedEntry.fullUrl || updatedEntry.url;
  profileData.directExternalLink = Boolean(updatedEntry.directExternalLink);
  profileData.filterKeywords = updatedEntry.filterKeywords;
  const genResult = await generateFeed(feedKey, profileData, store, platform);
  if (genResult && typeof genResult.postCount === 'number') {
    updatedEntry.postCount = genResult.postCount;
  }

  // Re-read store right before writing so concurrent updates aren't clobbered (single write)
  const freshFeeds = store.get('feeds') || [];
  const freshIdx = freshFeeds.findIndex(
    (f) => f.username === oldUsername && (f.platform || 'instagram') === origPlat
  );
  if (freshIdx !== -1) {
    freshFeeds[freshIdx] = updatedEntry;
  } else {
    freshFeeds.push(updatedEntry);
  }
  store.set('feeds', freshFeeds);

  // Resolve any previous errors or stale warnings for old and new usernames
  resolveNotificationsForFeed(oldUsername);
  removeStaleNotificationsForFeed(oldUsername);
  if (origPlat === 'instagram-stories' && (platform !== 'instagram-stories' || username !== oldUsername)) {
    deleteUserStoryMedia(oldUsername).catch(() => {});
  }
  if (username !== oldUsername) {
    resolveNotificationsForFeed(username);
    removeStaleNotificationsForFeed(username);
  }

  notifyFeedsUpdated();
  return updatedEntry;
}

ipcMain.handle('reconfigure-feed', async (_e, oldUsername, oldPlatform, input) => {
  return await reconfigureFeedCore(oldUsername, oldPlatform, input);
});

// ── Custom Website Feed (wizard-based) ─────────────────────────────────────

async function saveCustomFeedCore({ pageUrl, selector, feedName, scrollSelector, scrollCount, usesLogin, authCookieNames, loginState, profileData }) {
  if (!profileData || profileData.posts.length < 1) {
    throw new Error('No items were found. Try clicking on a different element.');
  }

  // Re-focus main window
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.focus();

  const initialFeeds = store.get('feeds') || [];

  // Prevent exact duplicate custom URL tracking while allowing multiple feeds from the same domain.
  const normalizedPageUrl = normalizeUrlForComparison(pageUrl);
  if (initialFeeds.find((f) =>
    f.platform === 'custom' && normalizeUrlForComparison(f.fullUrl || f.url) === normalizedPageUrl
  )) {
    throw new Error(`Already tracking this custom URL: ${pageUrl}`);
  }

  // Keep a stable internal username (ID) derived from URL, not display feedName.
  const baseUsername = (feedName || 'custom-feed')
    .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'custom-feed';
  const username = ensureUniqueCustomUsername(baseUsername, initialFeeds, normalizedPageUrl);
  const feedKey = sanitizeFeedKey(username);
  const latestPostDate = computeLatestPostDate(profileData.posts, null);

  const isCustomLoggedIn = Boolean(usesLogin) && loginState === 'logged-in';
  const isCustomLoggedOut = Boolean(usesLogin) && loginState === 'logged-out';

  const entry = {
    url: pageUrl,
    username,
    feedKey,
    platform: 'custom',
    subTab: null,
    fullUrl: pageUrl,
    selector,
    scrollSelector: scrollSelector || null,
    scrollCount: scrollCount || 0,
    usesLogin: Boolean(usesLogin),
    loggedIn: isCustomLoggedIn,
    loginError: isCustomLoggedOut,
    loginPaused: isCustomLoggedOut,
    loginPausedAt: isCustomLoggedOut ? new Date().toISOString() : null,
    authCookieNames: Array.isArray(authCookieNames) ? authCookieNames : [],
    lastError: isCustomLoggedOut ? 'Login session required. Click Re-login to sign in.' : null,
    alias: feedName || username,
    filterKeywords: [],
    lastChecked: new Date().toISOString(),
    postCount: profileData.posts.length,
    latestPostDate,
  };

  profileData.feedKey = feedKey;
  profileData.alias = entry.alias;
  profileData.fullUrl = entry.fullUrl;
  profileData.filterKeywords = entry.filterKeywords;
  const genResultCustom = await generateFeed(feedKey, profileData, store, 'custom');
  if (genResultCustom && typeof genResultCustom.postCount === 'number') {
    entry.postCount = genResultCustom.postCount;
  }

  const freshFeeds = store.get('feeds') || [];
  freshFeeds.push(entry);
  store.set('feeds', freshFeeds);

  notifyFeedsUpdated();
  return entry;
}

async function handleAddCustomFeed(parsed) {
  customLoginWindowCount += 1;
  try {
    const result = await startCustomWizard(parsed.fullUrl, mainWindow);
    return await saveCustomFeedCore({ ...result, pageUrl: result.pageUrl || parsed.fullUrl });
  } finally {
    customLoginWindowCount = Math.max(0, customLoginWindowCount - 1);
  }
}

async function updateCustomFeedCore(existingUsername, { pageUrl, selector, feedName, scrollSelector, scrollCount, usesLogin, authCookieNames, loginState, profileData }, existingPlatform = 'custom') {
  if (!profileData || profileData.posts.length < 1) {
    throw new Error('No items were found. Try clicking on a different element.');
  }

  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.focus();

  const origPlat = existingPlatform || 'custom';
  const initialFeeds = store.get('feeds') || [];
  const existingIdx = initialFeeds.findIndex(
    (f) => f.username === existingUsername && (f.platform || 'instagram') === origPlat
  );
  if (existingIdx === -1) {
    throw new Error('Feed not found');
  }
  const existing = initialFeeds[existingIdx];

  // Prevent colliding with a DIFFERENT custom feed's URL
  const normalizedPageUrl = normalizeUrlForComparison(pageUrl);
  if (initialFeeds.some((f, idx) =>
    idx !== existingIdx &&
    f.platform === 'custom' &&
    normalizeUrlForComparison(f.fullUrl || f.url) === normalizedPageUrl
  )) {
    throw new Error(`Already tracking this custom URL: ${pageUrl}`);
  }

  // Keep existing username and feedKey so RSS reader subscriptions never break
  const username = existing.username;
  const feedKey = sanitizeFeedKey(existing.feedKey || username);
  const latestPostDate = computeLatestPostDate(profileData.posts, null);

  const resolvedUsesLogin = typeof usesLogin === 'boolean' ? usesLogin : Boolean(existing.usesLogin);
  const isCustomLoggedIn = resolvedUsesLogin && loginState === 'logged-in';
  const isCustomLoggedOut = resolvedUsesLogin && loginState === 'logged-out';

  const updatedEntry = {
    url: pageUrl,
    username,
    feedKey,
    platform: 'custom',
    subTab: null,
    fullUrl: pageUrl,
    selector,
    scrollSelector: scrollSelector || null,
    scrollCount: scrollCount || 0,
    usesLogin: resolvedUsesLogin,
    loggedIn: isCustomLoggedIn,
    loginError: isCustomLoggedOut,
    loginPaused: isCustomLoggedOut,
    loginPausedAt: isCustomLoggedOut ? new Date().toISOString() : null,
    loginLockedOut: false,
    authCookieNames: Array.isArray(authCookieNames) ? authCookieNames : (resolvedUsesLogin ? (existing.authCookieNames || []) : []),
    lastError: isCustomLoggedOut ? 'Login session required. Click Re-login to sign in.' : null,
    alias: (feedName && String(feedName).trim()) || existing.alias || username,
    filterKeywords: Array.isArray(existing.filterKeywords) ? existing.filterKeywords : [],
    boosted: Boolean(existing.boosted),
    lastChecked: new Date().toISOString(),
    postCount: profileData.posts.length,
    latestPostDate,
  };

  profileData.feedKey = feedKey;
  profileData.alias = updatedEntry.alias;
  profileData.fullUrl = updatedEntry.fullUrl;
  profileData.filterKeywords = updatedEntry.filterKeywords;
  const genResultCustom = await generateFeed(feedKey, profileData, store, 'custom');
  if (genResultCustom && typeof genResultCustom.postCount === 'number') {
    updatedEntry.postCount = genResultCustom.postCount;
  }

  const freshFeeds = store.get('feeds') || [];
  const idx = freshFeeds.findIndex((f) => f.username === existingUsername && (f.platform || 'instagram') === origPlat);
  if (idx !== -1) {
    freshFeeds[idx] = updatedEntry;
  } else {
    freshFeeds.push(updatedEntry);
  }
  store.set('feeds', freshFeeds);

  resolveNotificationsForFeed(existingUsername);
  removeStaleNotificationsForFeed(existingUsername);
  notifyFeedsUpdated();

  return updatedEntry;
}

async function handleReconfigureCustomFeed(existingUsername, existingPlatform = 'custom', overrideUrl = null) {
  const origPlat = existingPlatform || 'custom';
  const feeds = store.get('feeds') || [];
  const existing = feeds.find((f) => f.username === existingUsername && (f.platform || 'instagram') === origPlat);
  if (!existing) {
    throw new Error('Feed not found');
  }

  const startUrl = overrideUrl || existing.fullUrl || existing.url;
  customLoginWindowCount += 1;
  try {
    const result = await startCustomWizard(startUrl, mainWindow, {
      isReconfigure: true,
      existingFeedName: existing.alias || existing.username,
      existingUsesLogin: Boolean(existing.usesLogin),
      existingScrollCount: existing.scrollCount || 0,
      existingScrollSelector: existing.scrollSelector || null,
    });

    if (result && result.loginOnly) {
      try {
        await session.defaultSession.cookies.flushStore();
      } catch (_) {}
      const targetDomain = getDomainPartsFromUrl(startUrl).baseDomain;
      const { nonNoise, authLike } = await getSiteCookies(startUrl);
      const authCookieNames = (authLike.length > 0 ? authLike : nonNoise).map((c) => c.name);
      markCustomDomainLoggedIn(targetDomain, existingUsername, authCookieNames);

      let refreshed = false;
      let refreshError = null;
      try {
        await refreshFeedCore(existingUsername, 'custom');
        refreshed = true;
      } catch (err) {
        refreshError = err.message;
      }

      notifyFeedsUpdated();

      return {
        loginOnly: true,
        usesLogin: true,
        loggedIn: !refreshError,
        refreshed,
        refreshError,
        cookieCount: nonNoise.length,
      };
    }

    return await updateCustomFeedCore(
      existingUsername,
      { ...result, pageUrl: result.pageUrl || startUrl },
      origPlat
    );
  } finally {
    customLoginWindowCount = Math.max(0, customLoginWindowCount - 1);
  }
}

function normalizeUrlForComparison(rawUrl) {
  if (!rawUrl) return '';
  try {
    const u = new URL(rawUrl);
    u.hostname = u.hostname.toLowerCase();
    if ((u.protocol === 'https:' && u.port === '443') || (u.protocol === 'http:' && u.port === '80')) {
      u.port = '';
    }
    u.hash = '';
    u.pathname = u.pathname.replace(/\/+$/, '') || '/';

    const sortedParams = [...u.searchParams.entries()].sort(([a], [b]) => a.localeCompare(b));
    u.search = '';
    for (const [key, value] of sortedParams) {
      u.searchParams.append(key, value);
    }
    return u.toString();
  } catch {
    return String(rawUrl).trim();
  }
}

function ensureUniqueCustomUsername(baseUsername, feeds, uniquenessSeed) {
  const existing = new Set(
    feeds
      .filter((f) => (f.platform || 'instagram') === 'custom')
      .map((f) => f.username)
  );

  if (!existing.has(baseUsername)) return baseUsername;

  const shortHash = crypto
    .createHash('sha1')
    .update(uniquenessSeed || baseUsername)
    .digest('hex')
    .slice(0, 6);

  let candidate = `${baseUsername}-${shortHash}`;
  let counter = 2;
  while (existing.has(candidate)) {
    candidate = `${baseUsername}-${shortHash}-${counter}`;
    counter += 1;
  }
  return candidate;
}

ipcMain.handle('reconfigure-custom-feed', async (_e, username) => {
  return await handleReconfigureCustomFeed(username, 'custom');
});

ipcMain.handle('toggle-feed-boost', (_e, username, platform) => {
  const plat = platform || 'instagram';
  const feeds = store.get('feeds');
  const idx = feeds.findIndex((f) => f.username === username && (f.platform || 'instagram') === plat);
  if (idx === -1) throw new Error('Feed not found');
  feeds[idx].boosted = !feeds[idx].boosted;
  store.set('feeds', feeds);
  scheduleNextRefresh();
  return feeds[idx];
});

function unescapeXmlEntities(str) {
  return String(str || '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&');
}

async function renameFeedCore(username, platform, newAlias, filterKeywords, usesLogin) {
  const feedDir = getFeedDir();
  const plat = platform || 'instagram';
  const currentFeeds = store.get('feeds') || [];
  let targetFeed = null;
  let oldFeedKey = '';
  let newFeedKey = '';
  let aliasToUse = '';

  // Parse and clean filterKeywords
  let parsedKeywords = null;
  if (Array.isArray(filterKeywords)) {
    parsedKeywords = filterKeywords.map((k) => String(k).trim()).filter(Boolean);
  } else if (typeof filterKeywords === 'string') {
    parsedKeywords = filterKeywords.split(/[,\n]+/).map((k) => k.trim()).filter(Boolean);
  }

  // Track existing feed keys owned by OTHER feeds so we never overwrite another feed's files
  const otherFeedKeys = new Set(
    currentFeeds
      .filter((f) => !(f.username === username && (f.platform || 'instagram') === plat))
      .map((f) => sanitizeFeedKey(f.feedKey || f.username))
  );

  const feeds = currentFeeds.map((f) => {
    if (f.username === username && (f.platform || 'instagram') === plat) {
      aliasToUse = (newAlias && typeof newAlias === 'string' && newAlias.trim()) ? newAlias.trim() : (f.alias || f.username);
      oldFeedKey = sanitizeFeedKey(f.feedKey || f.username);
      // Sanitize alias to create a unique URL-safe feed key
      const candidateBase = aliasToUse
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '') || oldFeedKey;
      newFeedKey = candidateBase;
      if (newFeedKey !== oldFeedKey && otherFeedKeys.has(newFeedKey)) {
        let suffix = 2;
        while (otherFeedKeys.has(`${candidateBase}-${suffix}`)) suffix += 1;
        newFeedKey = `${candidateBase}-${suffix}`;
      }

      const oldRss = path.join(feedDir, `${oldFeedKey}.rss.xml`);
      const oldAtom = path.join(feedDir, `${oldFeedKey}.atom.xml`);
      const oldData = path.join(feedDir, `${oldFeedKey}.data.json`);
      const newRss = path.join(feedDir, `${newFeedKey}.rss.xml`);
      const newAtom = path.join(feedDir, `${newFeedKey}.atom.xml`);
      const newData = path.join(feedDir, `${newFeedKey}.data.json`);

      if (oldFeedKey !== newFeedKey) {
        try { if (fs.existsSync(oldRss)) fs.renameSync(oldRss, newRss); } catch (_) {}
        try { if (fs.existsSync(oldAtom)) fs.renameSync(oldAtom, newAtom); } catch (_) {}
        try { if (fs.existsSync(oldData)) fs.renameSync(oldData, newData); } catch (_) {}
      }

      const activeKeywords = parsedKeywords !== null ? parsedKeywords : (f.filterKeywords || []);
      const customLoginUpdates = {};
      if ((f.platform || 'instagram') === 'custom' && usesLogin !== undefined) {
        customLoginUpdates.usesLogin = Boolean(usesLogin);
        if (!usesLogin) {
          customLoginUpdates.loggedIn = false;
          customLoginUpdates.loginError = false;
          customLoginUpdates.loginPaused = false;
          customLoginUpdates.loginPausedAt = null;
          customLoginUpdates.loginLockedOut = false;
          customLoginUpdates.lastError = null;
        }
      }
      f = { ...f, alias: aliasToUse, feedKey: newFeedKey, filterKeywords: activeKeywords, ...customLoginUpdates };
      targetFeed = f;
      return f;
    }
    return f;
  });
  store.set('feeds', feeds);

  // If target feed was updated, regenerate RSS/Atom feeds with updated alias and filterKeywords
  if (targetFeed) {
    try {
      const dataFile = path.join(feedDir, `${targetFeed.feedKey}.data.json`);
      let profileData = null;

      if (fs.existsSync(dataFile)) {
        try {
          profileData = JSON.parse(fs.readFileSync(dataFile, 'utf8'));
        } catch (_) {}
      }

      // If data.json does not exist yet, fallback to extracting posts from existing RSS XML
      if (!profileData || !Array.isArray(profileData.posts) || profileData.posts.length === 0) {
        const rssFile = path.join(feedDir, `${targetFeed.feedKey}.rss.xml`);
        if (fs.existsSync(rssFile)) {
          const rawXml = fs.readFileSync(rssFile, 'utf8');
          const parsedPosts = [];
          const itemMatches = rawXml.matchAll(/<item>([\s\S]*?)<\/item>/gi);
          for (const m of itemMatches) {
            const itemXml = m[1];
            const titleMatch = itemXml.match(/<title>(?:<!\[CDATA\[)?([\s\S]*?)(?:\]\]>)?<\/title>/i);
            const linkMatch = itemXml.match(/<link>(?:<!\[CDATA\[)?([\s\S]*?)(?:\]\]>)?<\/link>/i);
            const descMatch = itemXml.match(/<description>(?:<!\[CDATA\[)?([\s\S]*?)(?:\]\]>)?<\/description>/i);
            const dateMatch = itemXml.match(/<pubDate>([\s\S]*?)<\/pubDate>/i);
            const contentMatch = itemXml.match(/<content:encoded>(?:<!\[CDATA\[)?([\s\S]*?)(?:\]\]>)?<\/content:encoded>/i);
            const parsedDateMs = dateMatch ? new Date(dateMatch[1]).getTime() : NaN;
            parsedPosts.push({
              title: titleMatch ? unescapeXmlEntities(titleMatch[1].trim()) : '',
              permalink: linkMatch ? unescapeXmlEntities(linkMatch[1].trim()) : '',
              description: descMatch ? unescapeXmlEntities(descMatch[1].trim()) : '',
              caption: descMatch ? unescapeXmlEntities(descMatch[1].trim()) : '',
              timestamp: Number.isFinite(parsedDateMs) ? new Date(parsedDateMs).toISOString() : new Date().toISOString(),
              content: contentMatch ? contentMatch[1].trim() : ''
            });
          }
          if (parsedPosts.length > 0) {
            profileData = {
              username: targetFeed.username,
              platform: targetFeed.platform || 'instagram',
              fullName: targetFeed.alias,
              biography: '',
              fullUrl: targetFeed.fullUrl || targetFeed.url,
              posts: parsedPosts
            };
          }
        }
      }

      if (profileData && Array.isArray(profileData.posts)) {
        profileData.username = targetFeed.username;
        profileData.feedKey = targetFeed.feedKey;
        profileData.alias = targetFeed.alias;
        profileData.fullUrl = targetFeed.fullUrl || targetFeed.url;
        profileData.directExternalLink = Boolean(targetFeed.directExternalLink);
        profileData.filterKeywords = targetFeed.filterKeywords || [];
        const result = await generateFeed(targetFeed.feedKey, profileData, store, targetFeed.platform || plat);

        if (result && typeof result.postCount === 'number') {
          const freshFeeds = store.get('feeds') || [];
          const idx = freshFeeds.findIndex((f) => f.username === username && (f.platform || 'instagram') === plat);
          if (idx !== -1) {
            freshFeeds[idx].postCount = result.postCount;
            store.set('feeds', freshFeeds);
          }
        }
      }
    } catch (err) {
      console.error('[rename-feed] Error regenerating feed with updated filters:', err);
    }
  }

  notifyFeedsUpdated();
  return await checkCustomFeedsLoginStatus();
}

ipcMain.handle('rename-feed', (_e, username, platform, newAlias, filterKeywords, usesLogin) => {
  return renameFeedCore(username, platform, newAlias, filterKeywords, usesLogin);
});

function removeFeedCore(username, platform) {
  const plat = platform || 'instagram';
  const currentFeeds = store.get('feeds') || [];
  const removed = currentFeeds.find(
    (f) => f.username === username && (f.platform || 'instagram') === plat
  );
  const feeds = currentFeeds.filter(
    (f) => !(f.username === username && (f.platform || 'instagram') === plat)
  );
  store.set('feeds', feeds);

  // Clean up orphaned XML/data files on disk if no other feed shares this feedKey
  if (removed) {
    const key = sanitizeFeedKey(removed.feedKey || removed.username);
    const keyStillUsed = feeds.some((f) => sanitizeFeedKey(f.feedKey || f.username) === key);
    if (!keyStillUsed) {
      const feedDir = getFeedDir();
      for (const ext of ['.rss.xml', '.atom.xml', '.data.json']) {
        try {
          const filePath = path.join(feedDir, `${key}${ext}`);
          if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
        } catch (_) {}
      }
    }
    if (plat === 'instagram-stories') {
      deleteUserStoryMedia(removed.username).catch(() => {});
    }
    resolveNotificationsForFeed(username);
    removeStaleNotificationsForFeed(username);
  }

  notifyFeedsUpdated();
  return feeds;
}

ipcMain.handle('remove-feed', (_e, username, platform) => {
  return removeFeedCore(username, platform);
});

async function refreshFeedCore(username, platform) {
  platform = platform || 'instagram';
  const initialFeed = (store.get('feeds') || []).find(
    (f) => f.username === username && (f.platform || 'instagram') === platform
  );
  const scrapeTarget = initialFeed || { username, platform };

  let profileData;
  try {
    profileData = await scrapeFeedByPlatform(scrapeTarget, 'Refresh');
  } catch (err) {
    if (platform === 'custom') {
      recordCustomFeedFailure(username, err);
    }
    addNotification('error', `Failed to refresh @${username}: ${err.message}`);
    throw err;
  }

  const storedFeed = (store.get('feeds') || []).find(
    (f) => f.username === username && (f.platform || 'instagram') === platform
  );
  const feedKey = sanitizeFeedKey(storedFeed?.feedKey || username);
  profileData.feedKey = feedKey;
  profileData.alias = storedFeed?.alias;
  profileData.fullUrl = storedFeed?.fullUrl || storedFeed?.url;
  profileData.directExternalLink = Boolean(storedFeed?.directExternalLink);
  profileData.filterKeywords = storedFeed?.filterKeywords || [];
  const genResultRef = await generateFeed(feedKey, profileData, store, platform);

  // Re-focus main window after hidden scraper window was destroyed
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.focus();

  // Resolve any previous errors for this feed
  resolveNotificationsForFeed(username);
  removeStaleNotificationsForFeed(username);

  const latestPostDate = computeLatestPostDate(profileData.posts, null);

  const targetDomain = platform === 'custom' && storedFeed ? getFeedBaseDomain(storedFeed) : '';
  const shouldSyncSiblingDomain = platform === 'custom' && targetDomain && profileData.loginState === 'logged-in';
  const siblingResolvedUsernames = [];
  const nowIso = new Date().toISOString();

  let updatedEntry = null;
  const feeds = (store.get('feeds') || []).map((f) => {
    if (f.username === username && (f.platform || 'instagram') === platform) {
      const { needsTwitterAllRefresh: _clearedMigrationFlag, ...restFeed } = f;
      const next = {
        ...restFeed,
        lastChecked: nowIso,
        postCount: genResultRef?.postCount ?? profileData.posts.length,
        latestPostDate: latestPostDate || f.latestPostDate || null,
      };
      if (platform === 'instagram-stories' && profileData.igUserId) {
        next.igUserId = profileData.igUserId;
      }
      if (platform === 'custom') {
        applyCustomSuccessFields(next, profileData.loginState);
      }
      updatedEntry = next;
      return next;
    }
    if (
      shouldSyncSiblingDomain &&
      (f.platform || 'instagram') === 'custom' &&
      getFeedBaseDomain(f) === targetDomain &&
      (f.loginError || f.loginPaused || (f.usesLogin && f.loggedIn !== true))
    ) {
      siblingResolvedUsernames.push(f.username);
      return {
        ...f,
        usesLogin: true,
        loggedIn: true,
        loginVerifiedAt: nowIso,
        loginError: false,
        loginPaused: false,
        loginPausedAt: null,
        loginLockedOut: false,
        lastError: null,
      };
    }
    return f;
  });
  store.set('feeds', feeds);
  for (const u of siblingResolvedUsernames) {
    resolveNotificationsForFeed(u);
  }

  notifyFeedsUpdated();
  return updatedEntry;
}

ipcMain.handle('refresh-feed', async (_e, username, platform) => {
  return await refreshFeedCore(username, platform);
});

async function refreshAllCore() {
  const feedsSnapshot = store.get('feeds') || [];
  const results = [];

  for (const snap of feedsSnapshot) {
    const plat = snap.platform || 'instagram';
    const liveFeed = (store.get('feeds') || []).find(
      (f) => f.username === snap.username && (f.platform || 'instagram') === plat
    );
    if (!liveFeed) continue;
    if (isCustomFeedPaused(liveFeed)) {
      console.log(`[Refresh-all] Skipping @${liveFeed.username} (custom feed login paused)`);
      results.push({ username: liveFeed.username, platform: liveFeed.platform, success: false, error: 'Login paused' });
      continue;
    }
    try {
      const profileData = await scrapeFeedByPlatform(liveFeed, 'Refresh all');
      const feedKey = sanitizeFeedKey(liveFeed.feedKey || liveFeed.username);
      profileData.feedKey = feedKey;
      profileData.alias = liveFeed.alias;
      profileData.fullUrl = liveFeed.fullUrl || liveFeed.url;
      profileData.directExternalLink = Boolean(liveFeed.directExternalLink);
      profileData.filterKeywords = liveFeed.filterKeywords || [];
      const genResultAll = await generateFeed(feedKey, profileData, store, plat);

      // Re-read store and update only this entry in a single store write
      const currentFeeds = store.get('feeds') || [];
      const idx = currentFeeds.findIndex((f) => f.username === liveFeed.username && (f.platform || 'instagram') === plat);
      if (idx !== -1) {
        currentFeeds[idx].lastChecked = new Date().toISOString();
        currentFeeds[idx].postCount = genResultAll?.postCount ?? profileData.posts.length;
        delete currentFeeds[idx].needsTwitterAllRefresh;
        currentFeeds[idx].latestPostDate = computeLatestPostDate(profileData.posts, currentFeeds[idx].latestPostDate || null);
        if (plat === 'instagram-stories' && profileData.igUserId) {
          currentFeeds[idx].igUserId = profileData.igUserId;
        }
        if (plat === 'custom') {
          applyCustomSuccessFields(currentFeeds[idx], profileData.loginState);
        }
        store.set('feeds', currentFeeds);
      }
      resolveNotificationsForFeed(liveFeed.username);
      removeStaleNotificationsForFeed(liveFeed.username);
      results.push({ username: liveFeed.username, success: true });
    } catch (err) {
      if (plat === 'custom') {
        recordCustomFeedFailure(liveFeed.username, err);
      }
      results.push({ username: liveFeed.username, success: false, error: err.message });
      addNotification('error', `Refresh failed @${liveFeed.username}: ${err.message}`);
    }
  }

  notifyFeedsUpdated();
  return results;
}

ipcMain.handle('refresh-all', async () => {
  return await refreshAllCore();
});

ipcMain.handle('get-server-port', () => {
  return store.get('serverPort') || 3845;
});

ipcMain.handle('open-external', async (_e, url) => {
  if (typeof url !== 'string' || !/^https?:\/\//i.test(url.trim())) {
    return false;
  }
  try {
    await shell.openExternal(url.trim());
    return true;
  } catch (err) {
    console.error('[open-external] Failed to open URL:', err.message);
    return false;
  }
});

ipcMain.handle('open-custom-login', (_e, url, username) => {
  return new Promise((resolve) => {
    const feeds = store.get('feeds') || [];
    const targetFeed = username
      ? feeds.find((f) => f.username === username && (f.platform || 'instagram') === 'custom')
      : feeds.find((f) => (f.platform || 'instagram') === 'custom' && (f.fullUrl === url || f.url === url));
    const targetUrl = String(url || targetFeed?.fullUrl || targetFeed?.url || '').trim();
    if (!targetUrl) {
      resolve({ success: false, error: 'Missing target URL' });
      return;
    }

    const siteLabel = targetFeed?.alias || targetFeed?.username || targetUrl || 'Custom Website';
    const domainParts = getDomainPartsFromUrl(targetUrl);
    const targetDomain = domainParts.baseDomain;

    // Open base domain homepage so user can log in naturally without broken /login URLs
    let baseWebsiteUrl = targetUrl;
    try {
      const u = new URL(/^https?:\/\//i.test(targetUrl) ? targetUrl : 'https://' + targetUrl);
      if (u.protocol !== 'http:' && u.protocol !== 'https:') {
        resolve({ success: false, error: 'Unsupported URL protocol' });
        return;
      }
      baseWebsiteUrl = u.origin;
    } catch (_) {
      baseWebsiteUrl = domainParts.origin || targetUrl;
    }
    const initialUrl = baseWebsiteUrl || targetUrl;
    if (!/^https?:\/\//i.test(initialUrl)) {
      resolve({ success: false, error: 'Unsupported URL protocol' });
      return;
    }

    customLoginWindowCount += 1;
    let releasedCount = false;
    const releaseLoginCount = () => {
      if (releasedCount) return;
      releasedCount = true;
      customLoginWindowCount = Math.max(0, customLoginWindowCount - 1);
    };

    let loginWin = new BrowserWindow({
      width: 1100,
      height: 820,
      parent: mainWindow || undefined,
      modal: false,
      title: `Login — ${siteLabel}`,
      webPreferences: {
        preload: path.join(__dirname, 'preload-custom.js'),
        contextIsolation: true,
        nodeIntegration: false,
        backgroundThrottling: false,
      },
    });
    const loginWebContents = loginWin.webContents;

    loginWin.setMenuBarVisibility(false);
    loginWin.webContents.setUserAgent(getRealisticUserAgent());

    // Allow HTTPS OAuth/SSO popup windows (Google, Apple, GitHub, etc.)
    loginWin.webContents.setWindowOpenHandler(({ url: popupUrl }) => {
      if (!/^https?:\/\//i.test(popupUrl || '')) return { action: 'deny' };
      return {
        action: 'allow',
        overrideBrowserWindowOptions: {
          width: 600,
          height: 720,
          parent: loginWin && !loginWin.isDestroyed() ? loginWin : undefined,
          webPreferences: {
            contextIsolation: true,
            nodeIntegration: false,
          },
        },
      };
    });

    let cfPollTimer = null;
    let injectDebounceTimer = null;
    let injectInFlight = false;
    let injectPending = false;

    const cleanupCfPollTimer = () => {
      if (cfPollTimer) {
        clearInterval(cfPollTimer);
        cfPollTimer = null;
      }
    };

    const cleanupTimers = () => {
      cleanupCfPollTimer();
      if (injectDebounceTimer) {
        clearTimeout(injectDebounceTimer);
        injectDebounceTimer = null;
      }
    };

    const injectLoginHelperBar = async () => {
      if (!loginWin || loginWin.isDestroyed()) {
        cleanupTimers();
        return;
      }
      if (injectInFlight) {
        injectPending = true;
        return;
      }
      injectInFlight = true;
      try {
        // Check if current page is Cloudflare challenge (Turnstile / managed challenge)
        const isCf = await isCloudflareChallenge(loginWin.webContents);
        if (!loginWin || loginWin.isDestroyed()) return;

        if (isCf) {
          console.log('[Custom Login] Cloudflare challenge active — withholding toolbar injection to prevent challenge loop.');
          try {
            await loginWin.webContents.executeJavaScript(`(function() {
              var existing = document.getElementById('__unsocial_relogin_bar');
              if (existing) existing.remove();
              if (document.body && document.body.style && document.body.style.marginTop === '44px') {
                document.body.style.removeProperty('margin-top');
              }
            })()`).catch(() => {});
          } catch (_) {}
          if (loginWin && !loginWin.isDestroyed()) {
            try {
              loginWin.setTitle(`Cloudflare Verification — ${siteLabel} (Complete check to continue)`);
            } catch (_) {}
          }

          if (!cfPollTimer) {
            cfPollTimer = setInterval(async () => {
              if (!loginWin || loginWin.isDestroyed()) {
                cleanupCfPollTimer();
                return;
              }
              const stillCf = await isCloudflareChallenge(loginWin.webContents);
              if (!stillCf) {
                cleanupCfPollTimer();
                console.log('[Custom Login] Cloudflare challenge cleared! Injecting login helper bar.');
                scheduleInjectBar();
              }
            }, 1500);
          }
          return;
        }

        cleanupCfPollTimer();
        try {
          loginWin.setTitle(`Login — ${siteLabel}`);
        } catch (_) {}

        const currentUrl = loginWin.webContents.getURL() || targetUrl;
        const cookies = await getSiteCookies(currentUrl);
        if (!loginWin || loginWin.isDestroyed()) return;
        const loginInfo = await detectLoginState(loginWin.webContents);
        if (!loginWin || loginWin.isDestroyed()) return;

        const isActuallyLoggedIn = loginInfo.state === 'logged-in' || cookies.isPhpBBLoggedIn;
        const isLockedOut = Boolean(loginInfo.lockedOut);
        const isGuest = cookies.isGuest || loginInfo.state === 'logged-out';

        let statusHtml = '';
        if (isActuallyLoggedIn) {
          statusHtml = '<span id="__unsocial_relogin_status" style="background:rgba(52,211,153,0.18);color:#34d399;border:1px solid rgba(52,211,153,0.45);padding:3px 9px;border-radius:5px;font-weight:700;font-size:11px;white-space:nowrap;flex-shrink:0;">✅ LOGGED IN</span>';
        } else if (isLockedOut) {
          statusHtml = '<span id="__unsocial_relogin_status" style="background:rgba(239,68,68,0.22);color:#fca5a5;border:1px solid rgba(239,68,68,0.55);padding:3px 9px;border-radius:5px;font-weight:700;font-size:11px;white-space:nowrap;flex-shrink:0;" title="Website reports too many login attempts. Enter username, password AND solve the CAPTCHA image below to unlock.">⚠️ LOCKED OUT — SOLVE CAPTCHA</span>';
        } else if (isGuest) {
          statusHtml = '<span id="__unsocial_relogin_status" style="background:rgba(251,191,36,0.18);color:#fbbf24;border:1px solid rgba(251,191,36,0.45);padding:3px 9px;border-radius:5px;font-weight:600;font-size:11px;white-space:nowrap;flex-shrink:0;">🔓 NOT LOGGED IN</span>';
        } else {
          statusHtml = `<span id="__unsocial_relogin_status" style="background:rgba(148,163,184,0.15);color:#cbd5e1;border:1px solid rgba(148,163,184,0.3);padding:3px 9px;border-radius:5px;font-size:11px;white-space:nowrap;flex-shrink:0;">🍪 ${cookies.nonNoise.length} cookie${cookies.nonNoise.length === 1 ? '' : 's'}</span>`;
        }

        const hasFeedPageBtn = Boolean(targetUrl && targetUrl !== baseWebsiteUrl);
        const js = `(function() {
          if (!document.documentElement) return;
          var existing = document.getElementById('__unsocial_relogin_bar');
          if (existing) existing.remove();
          var bar = document.createElement('div');
          bar.id = '__unsocial_relogin_bar';
          bar.style.cssText = 'position:fixed;top:0;left:0;right:0;z-index:2147483647;background:linear-gradient(135deg,#1a1a2e 0%,#16213e 100%);color:#e8e8f0;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;font-size:12px;padding:7px 12px;display:flex;align-items:center;gap:8px;box-shadow:0 4px 20px rgba(0,0,0,0.5);border-bottom:2px solid #7c5cfc;user-select:none;';
          bar.innerHTML =
            '<span style="background:#7c5cfc;color:#fff;font-weight:700;font-size:11px;padding:3px 7px;border-radius:5px;letter-spacing:0.3px;flex-shrink:0;">CUSTOM LOGIN</span>' +
            '<button id="__unsocial_relogin_back" title="Back" style="background:rgba(255,255,255,0.08);color:#ccc;border:1px solid rgba(255,255,255,0.15);padding:4px 8px;border-radius:5px;cursor:pointer;font-size:12px;">←</button>' +
            '<button id="__unsocial_relogin_reload" title="Reload" style="background:rgba(255,255,255,0.08);color:#ccc;border:1px solid rgba(255,255,255,0.15);padding:4px 8px;border-radius:5px;cursor:pointer;font-size:12px;">↻</button>' +
            '<button id="__unsocial_relogin_goto_base" title="Navigate to website base domain homepage" style="background:rgba(99,102,241,0.2);color:#a5b4fc;border:1px solid rgba(99,102,241,0.45);padding:4px 9px;border-radius:5px;cursor:pointer;font-weight:600;font-size:11px;white-space:nowrap;flex-shrink:0;">🏠 Base Site</button>' +
            (${JSON.stringify(hasFeedPageBtn)} ? '<button id="__unsocial_relogin_goto_feed" title="Navigate to feed content page" style="background:rgba(255,255,255,0.08);color:#e2e8f0;border:1px solid rgba(255,255,255,0.18);padding:4px 9px;border-radius:5px;cursor:pointer;font-size:11px;white-space:nowrap;flex-shrink:0;">📄 Feed Page</button>' : '') +
            '<input id="__unsocial_relogin_url" type="text" style="flex:1;min-width:120px;background:rgba(0,0,0,0.35);color:#e8e8f0;border:1px solid rgba(255,255,255,0.16);border-radius:5px;padding:4px 8px;font-size:11px;outline:none;" />' +
            ${JSON.stringify(statusHtml)} +
            '<button id="__unsocial_relogin_clear" title="Clear website session cookies (preserves Cloudflare) and reload base site" style="background:rgba(248,113,113,0.15);color:#fca5a5;border:1px solid rgba(248,113,113,0.35);padding:5px 9px;border-radius:5px;font-weight:600;font-size:11px;cursor:pointer;white-space:nowrap;flex-shrink:0;">🧹 Clear Cookies</button>' +
            '<button id="__unsocial_relogin_confirm" style="background:#10b981;color:#fff;border:none;padding:5px 12px;border-radius:5px;font-weight:700;font-size:11px;cursor:pointer;white-space:nowrap;flex-shrink:0;" title="Click once you have logged in to save cookies, mark feed as logged in, and refresh">✓ Confirm Logged In &amp; Refresh</button>' +
            '<button id="__unsocial_relogin_close" style="background:rgba(255,255,255,0.08);color:#bbb;border:1px solid rgba(255,255,255,0.18);padding:5px 10px;border-radius:5px;font-size:11px;cursor:pointer;white-space:nowrap;flex-shrink:0;" title="Close window without changing login status">✕ Close</button>';
          document.documentElement.appendChild(bar);
          if (document.body && document.body.style) {
            document.body.style.setProperty('margin-top', '44px', 'important');
          }

          var urlInput = document.getElementById('__unsocial_relogin_url');
          if (urlInput) {
            urlInput.value = location.href;
            urlInput.addEventListener('keydown', function(e) {
              if (e.key === 'Enter' && urlInput.value.trim()) {
                var v = urlInput.value.trim();
                if (!/^https?:\\/\\//i.test(v)) v = 'https://' + v;
                location.href = v;
              }
            });
          }
          var backBtn = document.getElementById('__unsocial_relogin_back');
          if (backBtn) backBtn.addEventListener('click', function() { history.back(); });
          var reloadBtn = document.getElementById('__unsocial_relogin_reload');
          if (reloadBtn) reloadBtn.addEventListener('click', function() { location.reload(); });
          var baseBtn = document.getElementById('__unsocial_relogin_goto_base');
          if (baseBtn) baseBtn.addEventListener('click', function() { location.href = ${JSON.stringify(baseWebsiteUrl || '')}; });
          var btnFeed = document.getElementById('__unsocial_relogin_goto_feed');
          if (btnFeed) btnFeed.addEventListener('click', function() { location.href = ${JSON.stringify(targetUrl || '')}; });
          var clearBtn = document.getElementById('__unsocial_relogin_clear');
          if (clearBtn) clearBtn.addEventListener('click', function() {
            clearBtn.textContent = 'Clearing...';
            clearBtn.disabled = true;
            window.unsocial.send('custom-relogin-clear');
          });
          var confirmBtn = document.getElementById('__unsocial_relogin_confirm');
          if (confirmBtn) confirmBtn.addEventListener('click', function() {
            confirmBtn.textContent = 'Saving…';
            confirmBtn.disabled = true;
            window.unsocial.send('custom-relogin-confirm');
          });
          var closeBtn = document.getElementById('__unsocial_relogin_close');
          if (closeBtn) closeBtn.addEventListener('click', function() {
            window.unsocial.send('custom-relogin-close');
          });
        })();`;

        if (loginWin && !loginWin.isDestroyed()) {
          loginWin.webContents.executeJavaScript(js).catch(() => {});
        }
      } catch (_) {
      } finally {
        injectInFlight = false;
        if (injectPending && loginWin && !loginWin.isDestroyed()) {
          injectPending = false;
          scheduleInjectBar();
        }
      }
    };

    const scheduleInjectBar = () => {
      if (injectDebounceTimer) clearTimeout(injectDebounceTimer);
      injectDebounceTimer = setTimeout(() => {
        injectDebounceTimer = null;
        injectLoginHelperBar();
      }, 120);
    };

    loginWin.webContents.on('did-finish-load', scheduleInjectBar);
    loginWin.webContents.on('did-navigate', scheduleInjectBar);
    loginWin.webContents.on('did-navigate-in-page', scheduleInjectBar);
    loginWin.webContents.on('page-title-updated', (_event, title) => {
      const t = (title || '').toLowerCase();
      if (!t.includes('just a moment') && !t.includes('attention required! | cloudflare')) {
        scheduleInjectBar();
      }
    });

    let finalized = false;
    const finalizeLogin = async (isLoggedIn, shouldRefresh = true, skipStateChange = false) => {
      if (finalized) return;
      finalized = true;
      cleanupTimers();
      releaseLoginCount();
      ipcMain.removeListener('custom-wizard-msg', onReloginMsg);

      try {
        await session.defaultSession.cookies.flushStore();
      } catch (_) {}

      const { nonNoise, authLike } = await getSiteCookies(targetUrl);
      const authCookieNames = (authLike.length > 0 ? authLike : nonNoise).map((c) => c.name);

      if (!skipStateChange) {
        if (isLoggedIn) {
          markCustomDomainLoggedIn(targetDomain, targetFeed?.username, authCookieNames);
        } else if (targetFeed?.username) {
          recordCustomFeedFailure(targetFeed.username, new Error('Login not completed — session remains logged out.'));
        }
      }

      let refreshed = false;
      let refreshError = null;
      if (!skipStateChange && shouldRefresh && isLoggedIn && targetFeed?.username) {
        try {
          await refreshFeedCore(targetFeed.username, 'custom');
          refreshed = true;
        } catch (err) {
          refreshError = err.message;
        }
      }

      resolve({
        success: true,
        usesLogin: true,
        loggedIn: skipStateChange ? Boolean(targetFeed?.loggedIn) : (isLoggedIn && !refreshError),
        refreshed,
        refreshError,
        cookieCount: nonNoise.length,
      });
    };

    const onReloginMsg = async (event, channel) => {
      try {
        if (!loginWin || loginWin.isDestroyed()) return;
        if (event.sender !== loginWebContents) return;
        if (channel === 'custom-relogin-clear') {
          const currentUrl = loginWin.webContents.getURL() || targetUrl;
          await clearSiteCookiesAndStorage(currentUrl, true);
          if (targetUrl && targetUrl !== currentUrl) {
            await clearSiteCookiesAndStorage(targetUrl, true);
          }
          if (loginWin && !loginWin.isDestroyed()) {
            loginWin.loadURL(baseWebsiteUrl || initialUrl).catch(() => {});
          }
        } else if (channel === 'custom-relogin-confirm') {
          const winToClose = loginWin;
          loginWin = null;
          if (winToClose && !winToClose.isDestroyed()) {
            winToClose.close();
          }
          await finalizeLogin(true, true, false);
        } else if (channel === 'custom-relogin-close') {
          const winToClose = loginWin;
          loginWin = null;
          if (winToClose && !winToClose.isDestroyed()) {
            winToClose.close();
          }
          await finalizeLogin(Boolean(targetFeed?.loggedIn), false, true);
        }
      } catch (err) {
        console.error('[Custom Login] IPC handler error:', err.message);
      }
    };

    ipcMain.on('custom-wizard-msg', onReloginMsg);

    loginWin.loadURL(initialUrl).catch((err) => {
      console.error('[Custom Login] Failed to load URL:', err.message);
    });

    loginWin.on('closed', async () => {
      try {
        cleanupTimers();
        loginWin = null;
        releaseLoginCount();
        if (finalized) return;
        const cookies = await getSiteCookies(targetUrl);
        const isPhpBB = isPhpBBSite(cookies.all, targetDomain);
        const isLogged = isPhpBB
          ? Boolean(cookies.isPhpBBLoggedIn)
          : ((cookies.authLike.length > 0 || (cookies.nonNoise.length > 0 && targetFeed?.loggedIn)) && !cookies.isGuest);
        await finalizeLogin(isLogged, isLogged, false);
      } catch (err) {
        console.error('[Custom Login] Closed handler error:', err.message);
        if (!finalized) {
          finalized = true;
          ipcMain.removeListener('custom-wizard-msg', onReloginMsg);
          resolve({ success: false, error: err.message });
        }
      }
    });
  });
});

async function confirmCustomLoginCore(username) {
  const feeds = store.get('feeds') || [];
  const targetFeed = feeds.find((f) => f.username === username && (f.platform || 'instagram') === 'custom');
  if (!targetFeed) throw new Error('Custom feed not found');

  const targetUrl = targetFeed.fullUrl || targetFeed.url;
  const targetDomain = getFeedBaseDomain(targetFeed);
  const { nonNoise, authLike } = await getSiteCookies(targetUrl);
  const authCookieNames = (authLike.length > 0 ? authLike : nonNoise).map((c) => c.name);

  const { updatedCount } = markCustomDomainLoggedIn(targetDomain, username, authCookieNames);

  let refreshed = false;
  let refreshError = null;
  try {
    await refreshFeedCore(username, 'custom');
    refreshed = true;
  } catch (err) {
    refreshError = err.message;
  }

  // Wake up background scheduler so any newly unpaused sibling feeds on this domain refresh on schedule
  scheduleNextRefresh();

  return {
    success: true,
    usesLogin: true,
    loggedIn: !refreshError,
    refreshed,
    refreshError,
    cookieCount: nonNoise.length,
    confirmedCount: updatedCount,
    domain: targetDomain,
  };
}

ipcMain.handle('confirm-custom-login', async (_e, username) => {
  return confirmCustomLoginCore(username);
});

ipcMain.handle('toggle-custom-login', async (_e, username, usesLogin) => {
  const initialFeeds = store.get('feeds') || [];
  const initialFeed = initialFeeds.find((f) => f.username === username && (f.platform || 'instagram') === 'custom');
  if (!initialFeed) throw new Error('Custom feed not found');

  const nextUsesLogin = usesLogin !== undefined ? Boolean(usesLogin) : !initialFeed.usesLogin;
  let cookieState = null;
  if (nextUsesLogin) {
    cookieState = await getSiteCookies(initialFeed.fullUrl || initialFeed.url);
  }

  // Re-read latest store after async cookie query so concurrent updates aren't clobbered
  const feeds = store.get('feeds') || [];
  const idx = feeds.findIndex((f) => f.username === username && (f.platform || 'instagram') === 'custom');
  if (idx === -1) throw new Error('Custom feed not found');

  feeds[idx].usesLogin = nextUsesLogin;
  if (nextUsesLogin && cookieState) {
    const { nonNoise, authLike } = cookieState;
    feeds[idx].loggedIn = (nonNoise.length > 0 || authLike.length > 0) && !feeds[idx].loginError;
    if (authLike.length > 0 || nonNoise.length > 0) {
      feeds[idx].authCookieNames = (authLike.length > 0 ? authLike : nonNoise).map((c) => c.name);
    }
  } else if (!nextUsesLogin) {
    feeds[idx].loggedIn = false;
    feeds[idx].loginError = false;
    feeds[idx].loginPaused = false;
    feeds[idx].loginPausedAt = null;
    feeds[idx].loginLockedOut = false;
    feeds[idx].lastError = null;
    resolveNotificationsForFeed(username);
  }

  store.set('feeds', feeds);
  notifyFeedsUpdated();
  return feeds[idx];
});

ipcMain.handle('logout-custom-feed', async (_e, username) => {
  const initialFeeds = store.get('feeds') || [];
  const initialFeed = initialFeeds.find((f) => f.username === username && (f.platform || 'instagram') === 'custom');
  if (!initialFeed) throw new Error('Custom feed not found');

  const targetUrl = initialFeed.fullUrl || initialFeed.url;
  const targetDomain = getFeedBaseDomain(initialFeed);
  await clearSiteCookiesAndStorage(targetUrl);

  const feeds = store.get('feeds') || [];
  let resultFeed = initialFeed;
  for (let i = 0; i < feeds.length; i++) {
    if ((feeds[i].platform || 'instagram') !== 'custom') continue;
    const fDomain = getFeedBaseDomain(feeds[i]);
    if (feeds[i].username === username || (targetDomain && fDomain === targetDomain)) {
      feeds[i].loggedIn = false;
      feeds[i].authCookieNames = [];
      if (feeds[i].username === username) resultFeed = feeds[i];
    }
  }

  store.set('feeds', feeds);
  notifyFeedsUpdated();
  return resultFeed;
});

ipcMain.handle('export-opml', (_e, groups, tunnelDomain) => {
  try {
    if (!groups || typeof groups !== 'object') {
      return { success: false, error: 'Invalid export groups' };
    }

    // Determine export directory: beside the exe for portable, or Downloads folder
    let exportDir = process.env.PORTABLE_EXECUTABLE_DIR;
    if (!exportDir) {
      try {
        exportDir = app.getPath('downloads');
      } catch (_) {
        try {
          exportDir = app.getPath('documents');
        } catch (_) {
          exportDir = app.getPath('home');
        }
      }
    }

    const feedTokenExport = store.get('feedToken');
    const tokenSuffix = feedTokenExport ? `?token=${encodeURIComponent(feedTokenExport)}` : '';
    const cleanDomain = typeof tunnelDomain === 'string' ? tunnelDomain.trim() : '';
    const feedOrigin = cleanDomain ? `https://${cleanDomain}` : resolveFeedBaseUrl(store);
    const platformUrlBase = {
      'Instagram': 'https://www.instagram.com/',
      'Twitter': 'https://x.com/',
      'Facebook': 'https://www.facebook.com/',
      'LinkedIn': 'https://www.linkedin.com/in/',
      'Telegram': 'https://t.me/',
      'Reddit': 'https://www.reddit.com/',
      'Calendar': '',
      'Text': '',
      'Custom': '',
    };

    const resolvedExportDir = path.resolve(exportDir);
    let fileCount = 0;

    for (const [category, feeds] of Object.entries(groups)) {
      if (!Array.isArray(feeds)) continue;
      const safeFileBase = String(category || 'feeds')
        .replace(/[^a-zA-Z0-9 _-]/g, '_')
        .trim() || 'feeds';
      const escapedCategory = escapeXml(category);

      let outlines = '';
      for (const feed of feeds) {
        const uname = String(feed.username || '');
        const feedKey = sanitizeFeedKey(feed.feedKey || uname);
        const xmlUrl = `${feedOrigin}/feed/${encodeURIComponent(feedKey)}${tokenSuffix}`;
        const isOrg = uname.startsWith('company/') || uname.startsWith('showcase/') || uname.startsWith('school/');
        const htmlUrl = (feed.platform === 'txt' || feed.platform === 'custom' || feed.platform === 'reddit' || feed.platform === 'telegram' || feed.platform === 'calendar')
          ? (feed.siteUrl || feed.fullUrl || feed.url || `${platformUrlBase[category] || ''}${uname}`)
          : feed.platform === 'instagram-stories'
            ? `https://www.instagram.com/stories/${uname}/`
            : feed.platform === 'twitter'
              ? getTwitterProfileUrl(uname)
              : feed.platform === 'linkedin'
                ? (isOrg ? `https://www.linkedin.com/${uname}/` : `https://www.linkedin.com/in/${uname}/`)
                : `${platformUrlBase[category] || ''}${uname}/`;
        const title = escapeXml(feed.alias || uname);
        outlines += `      <outline text="${title}" title="${title}" type="rss" xmlUrl="${escapeXml(xmlUrl)}" htmlUrl="${escapeXml(htmlUrl)}"/>\n`;
      }

      const opml = `<?xml version="1.0" encoding="UTF-8"?>\n<opml version="1.0">\n  <head>\n    <title>${escapedCategory} feeds from UnSocial</title>\n  </head>\n  <body>\n    <outline text="${escapedCategory}" title="${escapedCategory}">\n${outlines}    </outline>\n  </body>\n</opml>\n`;

      const filePath = path.resolve(resolvedExportDir, `${safeFileBase}.xml`);
      if (!filePath.startsWith(resolvedExportDir + path.sep)) continue;
      fs.writeFileSync(filePath, opml, 'utf-8');
      fileCount++;
    }

    if (exportDir) {
      shell.openPath(exportDir).catch((err) => {
        console.error('[Export OPML] Failed to open folder:', err.message);
      });
    }

    return { success: true, fileCount, exportDir };
  } catch (err) {
    console.error('[Export OPML] Error:', err.message);
    return { success: false, error: err.message };
  }
});

function escapeXml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

// ── Tunnel IPC Handlers ────────────────────────────────────────────────────

ipcMain.handle('tunnel-check-installed', async () => {
  return tunnel.checkInstalled(store);
});

ipcMain.handle('tunnel-check-authenticated', async () => {
  return { authenticated: await tunnel.checkAuthenticated(store) };
});

ipcMain.handle('tunnel-check-setup', async () => {
  return tunnel.checkSetup(store);
});

ipcMain.handle('tunnel-run-setup', async (_e, step) => {
  return tunnel.runWizardStep(store, step);
});

ipcMain.handle('tunnel-start', async () => {
  return tunnel.startTunnel(store);
});

ipcMain.handle('tunnel-stop', async () => {
  await tunnel.stopTunnel(store);
  return { status: 'stopped' };
});

ipcMain.handle('tunnel-state', async () => {
  return tunnel.getTunnelState(store);
});

ipcMain.handle('tunnel-get-settings', () => {
  return {
    provider: tunnel.getProviderId(store),
    availableProviders: tunnel.getAvailableProviders(),
    domain: store.get('tunnelDomain'),
    tunnelName: store.get('tunnelName'),
    autoStart: store.get('tunnelAutoStart'),
  };
});

ipcMain.handle('tunnel-save-settings', (_e, settings) => {
  if (!settings || typeof settings !== 'object') return false;
  const updates = {};
  if (typeof settings.domain === 'string') updates.tunnelDomain = settings.domain.trim();
  if (typeof settings.tunnelName === 'string' && settings.tunnelName.trim()) {
    updates.tunnelName = settings.tunnelName.trim();
  }
  if (typeof settings.autoStart === 'boolean') updates.tunnelAutoStart = settings.autoStart;
  if (Object.keys(updates).length > 0) store.set(updates);
  return true;
});

ipcMain.handle('tunnel-set-provider', async (_e, providerId) => {
  const result = await tunnel.setProvider(store, providerId);
  // Notify the renderer so it can re-read state for the new provider.
  sendToMain('tunnel-status', {
    status: 'stopped',
    provider: result.provider,
  });
  return result;
});

// ── Feed Token IPC Handlers ───────────────────────────────────────────

ipcMain.handle('get-feed-token', () => {
  return store.get('feedToken') || '';
});

ipcMain.handle('set-feed-token', (_e, token) => {
  store.set('feedToken', token || '');
  return store.get('feedToken');
});

ipcMain.handle('generate-feed-token', () => {
  const token = crypto.randomBytes(32).toString('hex');
  store.set('feedToken', token);
  return token;
});

ipcMain.handle('get-feed-public-base-url', () => {
  return store.get('feedPublicBaseUrl') || '';
});

ipcMain.handle('set-feed-public-base-url', (_e, raw) => {
  const normalized = normalizeFeedPublicBaseUrlInput(raw);
  store.set('feedPublicBaseUrl', normalized);
  return normalized;
});

ipcMain.handle('get-resolved-feed-base-url', () => {
  return resolveFeedBaseUrl(store);
});

// ── Instagram Stories Retention Settings IPC Handlers ─────────────────────

ipcMain.handle('get-story-retention-settings', async () => {
  return await getStoryStorageStats(store);
});

ipcMain.handle('set-story-retention-settings', async (_e, days) => {
  const parsed = parseRetentionDays(days);
  if (parsed === null) {
    throw new Error('Retention period must be at least 1 day (up to 365 days).');
  }
  store.set('storyRetentionDays', parsed);
  const cleanup = await runStoryMediaCleanup();
  const stats = await getStoryStorageStats(store);
  return {
    ...stats,
    deletedFiles: cleanup.deletedFiles,
    freedBytes: cleanup.freedBytes,
  };
});

ipcMain.handle('cleanup-story-media', async () => {
  const cleanup = await runStoryMediaCleanup();
  const stats = await getStoryStorageStats(store);
  return {
    ...stats,
    deletedFiles: cleanup.deletedFiles,
    freedBytes: cleanup.freedBytes,
  };
});

// ── Remote Web Access IPC Handlers ─────────────────────────────────────────

ipcMain.handle('get-remote-auth-settings', async () => {
  const username = store.get('remoteUsername') || 'admin';
  const password = store.get('remotePassword') || '';
  const customWebUrl = store.get('remoteWebUrl') || '';
  const port = store.get('serverPort') || 3845;
  const feedPublicBase = store.get('feedPublicBaseUrl') || '';

  let tunnelUrl = '';
  try {
    tunnelUrl = await tunnel.getPublicUrl(store);
  } catch (_) {}

  let defaultUrl = '';
  if (tunnelUrl) {
    defaultUrl = `${tunnelUrl.replace(/\/+$/, '')}/remote`;
  } else if (feedPublicBase) {
    defaultUrl = `${feedPublicBase.replace(/\/+$/, '')}/remote`;
  } else {
    defaultUrl = `http://localhost:${port}/remote`;
  }

  const bestUrl = customWebUrl || defaultUrl;

  return {
    username,
    password,
    webUrl: bestUrl,
    customWebUrl,
    defaultWebUrl: defaultUrl,
    tunnelProvider: tunnel.getProviderId(store),
  };
});

ipcMain.handle('set-remote-auth-settings', (_e, settings) => {
  if (settings && typeof settings === 'object') {
    const updates = {};
    if (typeof settings.username === 'string' && settings.username.trim()) {
      updates.remoteUsername = settings.username.trim();
    }
    if (typeof settings.password === 'string' && settings.password.trim()) {
      updates.remotePassword = settings.password.trim();
    }
    if (typeof settings.webUrl === 'string') {
      updates.remoteWebUrl = settings.webUrl.trim();
    }
    if (Object.keys(updates).length > 0) {
      store.set(updates);
    }
  }
  return {
    username: store.get('remoteUsername') || 'admin',
    password: store.get('remotePassword') || '',
    webUrl: store.get('remoteWebUrl') || '',
  };
});

ipcMain.handle('generate-remote-password', () => {
  const newPass = crypto.randomBytes(12).toString('hex');
  store.set('remotePassword', newPass);
  return newPass;
});

// ── Notification IPC Handlers ─────────────────────────────────────────────

ipcMain.handle('get-notifications', () => {
  return notificationLog;
});

ipcMain.handle('resolve-notification', (_e, id) => {
  resolveNotification(id);
  return notificationLog;
});

ipcMain.handle('clear-notifications', () => {
  notificationLog.length = 0;
  recalcTrayIcon();
  sendNotificationsToRenderer();
  return [];
});

// ── Helpers ────────────────────────────────────────────────────────────────

function parseProfileInput(input) {
  if (typeof input !== 'string') return null;
  input = input.trim().replace(/\/+$/, '');
  if (!input) return null;

  // Facebook group URL: https://www.facebook.com/groups/groupname
  // Also handles sub-pages: /groups/groupname/events, /groups/groupname/discussion, etc.
  const fbGroupMatch = input.match(
    /^(?:https?:\/\/)?(?:(?:www|m|mobile)\.)?facebook\.com\/(groups\/[a-zA-Z0-9._-]+)(?:\/(events|discussion|members|about|media|buy_sell_discussion))?(?:[/?#].*)?$/i
  );
  if (fbGroupMatch) {
    const groupPath = fbGroupMatch[1]; // e.g. "groups/example-group"
    const subTab = fbGroupMatch[2] ? fbGroupMatch[2].toLowerCase() : null;
    return { username: groupPath, platform: 'facebook', subTab };
  }

  // Facebook "My Events" page (bare /events with optional query params)
  //  e.g. https://www.facebook.com/events/?date_filter_option=ANY_DATE&...
  const fbMyEventsMatch = input.match(
    /^(?:https?:\/\/)?(?:(?:www|m|mobile)\.)?facebook\.com\/events\/?(?:\?.*)?$/i
  );
  if (fbMyEventsMatch) {
    const fullUrl = input.startsWith('http') ? input : 'https://www.facebook.com/events/';
    return { username: 'events', platform: 'facebook', subTab: 'my_events', fullUrl };
  }

  // Facebook event URL: https://www.facebook.com/events/123456789
  const fbEventMatch = input.match(
    /^(?:https?:\/\/)?(?:(?:www|m|mobile)\.)?facebook\.com\/(events\/[a-zA-Z0-9._-]+)(?:[/?#].*)?$/i
  );
  if (fbEventMatch) return { username: fbEventMatch[1], platform: 'facebook' };

  // Facebook page URL: https://www.facebook.com/pagename
  const fbMatch = input.match(
    /^(?:https?:\/\/)?(?:(?:www|m|mobile)\.)?facebook\.com\/([a-zA-Z0-9._-]+)(?:[/?#].*)?$/i
  );
  if (fbMatch) {
    const page = fbMatch[1];
    if (['login', 'groups', 'events', 'watch', 'marketplace', 'gaming', 'pages', 'profile.php'].includes(page.toLowerCase())) return null;
    return { username: page, platform: 'facebook' };
  }

  // Twitter / X URL: https://x.com/username, https://x.com/username/all, or https://twitter.com/username
  const twitterMatch = input.match(
    /^(?:https?:\/\/)?(?:(?:www|mobile)\.)?(?:x|twitter)\.com\/([a-zA-Z0-9_]+)(?:[/?#].*)?$/i
  );
  if (twitterMatch) {
    const user = twitterMatch[1];
    if (['i', 'home', 'explore', 'search', 'settings', 'messages', 'compose', 'notifications', 'bookmarks', 'lists'].includes(user.toLowerCase())) return null;
    return { username: user, platform: 'twitter', fullUrl: getTwitterProfileUrl(user) };
  }

  // LinkedIn profile URL: https://www.linkedin.com/in/username/
  const liProfileMatch = input.match(
    /^(?:https?:\/\/)?(?:www\.)?linkedin\.com\/in\/([a-zA-Z0-9._-]+)(?:[/?#].*)?$/i
  );
  if (liProfileMatch) return { username: liProfileMatch[1], platform: 'linkedin' };

  // LinkedIn company/showcase/school URL: https://www.linkedin.com/company/companyname/ or showcase/school
  const liOrgMatch = input.match(
    /^(?:https?:\/\/)?(?:www\.)?linkedin\.com\/((?:company|showcase|school)\/[a-zA-Z0-9._-]+)(?:[/?#].*)?$/i
  );
  if (liOrgMatch) return { username: liOrgMatch[1], platform: 'linkedin' };

  // Instagram Stories URL or shorthand (MUST be checked before generic Instagram profile URL!)
  const igStoriesParsed = parseInstagramStoriesInput(input);
  if (igStoriesParsed) return igStoriesParsed;

  // Instagram URL: https://www.instagram.com/username/
  const igMatch = input.match(
    /^(?:https?:\/\/)?(?:www\.)?instagram\.com\/([a-zA-Z0-9._]+)(?:[/?#].*)?$/i
  );
  if (igMatch) {
    const igUser = igMatch[1];
    if (['stories', 'explore', 'direct', 'accounts', 'reels', 'p', 'reel', 'tv'].includes(igUser.toLowerCase())) {
      return null;
    }
    return { username: igUser, platform: 'instagram' };
  }

  // .txt URL — any http(s) URL whose path ends in .txt (with optional query/hash)
  const txtMatch = input.match(/^(https?:\/\/[^?#]+\.txt(?:[?#].*)?)$/i);
  if (txtMatch) {
    const fullUrl = txtMatch[1];
    let fileName;
    try {
      const u = new URL(fullUrl);
      const pathParts = u.pathname.split('/').filter(Boolean);
      fileName = (pathParts.pop() || 'feed').replace(/\.txt$/i, '');
      const host = u.hostname.replace(/^www\./, '').replace(/\./g, '-');
      fileName = `${host}-${fileName}`;
    } catch (_) {
      fileName = 'txt-feed';
    }
    return { username: fileName, platform: 'txt', fullUrl };
  }

  // Telegram channel URL or shorthand (public t.me/..., private t.me/c/..., invite t.me/+..., web.telegram.org)
  const telegramParsed = parseTelegramInput(input);
  if (telegramParsed) return telegramParsed;

  // Reddit URL or shorthand
  const redditParsed = parseRedditInput(input);
  if (redditParsed) return redditParsed;

  // Calendar URL (.ics, webcal://, Google Calendar public/embed/share URL, Outlook Live/365 published calendar, or local .ics file)
  const calendarParsed = parseCalendarInput(input);
  if (calendarParsed) return calendarParsed;

  // Bare @username or username — default to Instagram
  const bare = input.replace(/^@/, '');
  if (/^[a-zA-Z0-9._]{1,30}$/.test(bare)) return { username: bare, platform: 'instagram' };

  // Any other URL — treat as custom website (catch-all)
  // Also match URLs without protocol (e.g. "example.com/page")
  const anyUrlMatch = input.match(/^(https?:\/\/.+)/i) || input.match(/^([a-zA-Z0-9][-a-zA-Z0-9]*\.[a-zA-Z]{2,}\/.+)/i);
  if (anyUrlMatch) {
    const fullUrl = anyUrlMatch[1].startsWith('http') ? anyUrlMatch[1] : 'https://' + anyUrlMatch[1];
    let siteName;
    try {
      const u = new URL(fullUrl);
      const host = u.hostname.replace(/^www\./, '').replace(/\./g, '-');
      const pathSlug = u.pathname.replace(/^\/|\/$|\.[^.]+$/g, '').replace(/\//g, '-') || '';
      siteName = pathSlug ? `${host}-${pathSlug}` : host;
    } catch (_) {
      siteName = 'custom-feed';
    }
    return { username: siteName, platform: 'custom', fullUrl };
  }

  return null;
}

function parseRedditInput(input) {
  if (typeof input !== 'string') return null;
  input = input.trim();

  // Strip .rss extension if present (e.g. .rss, top.rss, search.rss)
  const clean = input.replace(/\.rss(?=[?#]|$)/i, '');

  // Match anchored reddit URLs or shorthand r/ or u/
  const isRedditDomain = /^(?:https?:\/\/)?(?:[a-zA-Z0-9-]+\.)?reddit\.com(?:\/|$)/i.test(clean);
  const isRedditShorthand = /^\/?(?:r|u|user)\/[a-zA-Z0-9_+]+/i.test(clean);

  if (!isRedditDomain && !isRedditShorthand) return null;

  let fullUrl = clean;
  if (!fullUrl.startsWith('http')) {
    fullUrl = 'https://www.reddit.com/' + fullUrl.replace(/^\/+/, '');
  }

  let u;
  try {
    u = new URL(fullUrl);
  } catch (_) {
    return null;
  }

  // 1. Search in subreddit or global search: /r/subname/search or /search
  const searchMatch = u.pathname.match(/(?:\/r\/([a-zA-Z0-9_+]+))?\/search\/?/i);
  if (searchMatch) {
    const subName = searchMatch[1] || 'all';
    const q = u.searchParams.get('q') || '';
    const sort = u.searchParams.get('sort') || 'new';
    const t = u.searchParams.get('t') || '';

    const alias = subName && subName !== 'all' ? `r/${subName}` : 'Reddit';
    const qSlug = q.replace(/[^a-zA-Z0-9_-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 35);
    const username = `r-${subName}-search-${qSlug || 'query'}-${sort}${t ? '-' + t : ''}`;

    return {
      platform: 'reddit',
      redditType: 'search',
      subName,
      query: q,
      sort,
      timeframe: t,
      username,
      alias,
      fullUrl: u.toString(),
    };
  }

  // 2. Subreddit posts: /r/subname/(top|new|hot|rising|controversial)?
  const subMatch = u.pathname.match(/\/r\/([a-zA-Z0-9_+]+)(?:\/(top|new|hot|rising|controversial))?/i);
  if (subMatch) {
    const subName = subMatch[1];
    const sort = subMatch[2] ? subMatch[2].toLowerCase() : (u.pathname.includes('/top') ? 'top' : 'hot');
    const t = u.searchParams.get('t') || '';

    const alias = `r/${subName}`;
    let username = `r-${subName}`;
    if (sort !== 'hot' || t) {
      username += `-${sort}${t ? '-' + t : ''}`;
    }

    return {
      platform: 'reddit',
      redditType: 'subreddit',
      subName,
      sort,
      timeframe: t,
      username,
      alias,
      fullUrl: u.toString(),
    };
  }

  // 3. User posts: /(?:user|u)/username(/submitted)?
  const userMatch = u.pathname.match(/\/(?:user|u)\/([a-zA-Z0-9_-]+)/i);
  if (userMatch) {
    const userName = userMatch[1];
    return {
      platform: 'reddit',
      redditType: 'user',
      subName: `u/${userName}`,
      username: `u-${userName}-submitted`,
      alias: `u/${userName}`,
      fullUrl: u.toString(),
    };
  }

  return null;
}
