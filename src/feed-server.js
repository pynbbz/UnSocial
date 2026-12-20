const express = require('express');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { getFeedDir } = require('./rss-generator');
const { resolveFeedBaseUrl } = require('./feed-url-base');
const {
  startRemoteWizard,
  clickRemoteWizard,
  scrollRemoteWizard,
  confirmRemoteWizard,
  cancelRemoteWizard,
} = require('./remote-custom-wizard');

let server = null;

function getOrCreateSessionSecret(store) {
  let secret = store.get('remoteSessionSecret');
  if (!secret || typeof secret !== 'string' || secret.length < 32) {
    secret = crypto.randomBytes(32).toString('hex');
    store.set('remoteSessionSecret', secret);
  }
  return secret;
}

function getCredentialVersion(store, secret) {
  const user = store.get('remoteUsername') || 'admin';
  const pass = store.get('remotePassword') || '';
  return crypto
    .createHmac('sha256', secret)
    .update(`${user}:${pass}`)
    .digest('base64url')
    .slice(0, 16);
}

function createSessionToken(store, secret, username, rememberMe = false) {
  const ttlMs = rememberMe ? 365 * 86400 * 1000 : 12 * 3600 * 1000;
  const payload = Buffer.from(
    JSON.stringify({
      u: username,
      rem: Boolean(rememberMe),
      pv: getCredentialVersion(store, secret),
      exp: Date.now() + ttlMs,
    })
  ).toString('base64url');
  const hmac = crypto
    .createHmac('sha256', secret)
    .update(payload)
    .digest('base64url');
  return `${payload}.${hmac}`;
}

function verifySessionToken(store, secret, token) {
  if (!token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [payload, hmac] = parts;
  const expectedHmac = crypto
    .createHmac('sha256', secret)
    .update(payload)
    .digest('base64url');
  const hmacBuf = Buffer.from(hmac);
  const expectedBuf = Buffer.from(expectedHmac);
  if (hmacBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(hmacBuf, expectedBuf)) {
    return null;
  }
  try {
    const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    if (data.exp && data.exp < Date.now()) return null;
    if (data.pv && data.pv !== getCredentialVersion(store, secret)) return null;
    return data;
  } catch {
    return null;
  }
}

function parseCookies(header) {
  const list = {};
  if (!header) return list;
  header.split(';').forEach((cookie) => {
    let [name, ...rest] = cookie.split('=');
    name = name?.trim();
    if (!name) return;
    const value = rest.join('=').trim();
    list[name] = decodeURIComponent(value);
  });
  return list;
}

/**
 * Start the Express server that serves generated RSS feeds and the
 * remote mobile Web UI.
 *
 * @param {object} store - electron-store instance
 * @param {object} bridge - bridge object with main process callbacks
 */
function startFeedServer(store, bridge = {}) {
  const port = store.get('serverPort') || 3845;
  const sessionSecret = getOrCreateSessionSecret(store);
  const app = express();

  // Parse body
  app.use(express.json({ limit: '15mb' }));
  app.use(express.urlencoded({ extended: true, limit: '15mb' }));

  // CORS
  app.use((_req, res, next) => {
    res.header('Access-Control-Allow-Origin', '*');
    res.header('Access-Control-Allow-Headers', 'Origin, X-Requested-With, Content-Type, Accept, Authorization');
    res.header('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    next();
  });

  // Transparently normalize /remote and /search_engines sub-paths for API and Feed requests
  app.use((req, _res, next) => {
    if (req.url.startsWith('/search_engines//')) {
      req.url = req.url.replace(/^\/search_engines\/+/, '/search_engines/');
    }
    if (req.url.startsWith('/remote/api/') || req.url.startsWith('/remote/feed/')) {
      req.url = req.url.slice('/remote'.length);
    } else if (req.url === '/remote/feeds.json') {
      req.url = '/feeds.json';
    } else if (req.url.startsWith('/search_engines/api/')) {
      req.url = req.url.slice('/search_engines'.length);
    } else if (req.url.startsWith('/engines/api/')) {
      req.url = req.url.slice('/engines'.length);
    }
    next();
  });

  // Serve remote web static assets on /remote-assets, /remote/remote-assets, and /search_engines/assets.
  // In packaged builds with asarUnpack, resolve to app.asar.unpacked to avoid temporary file extraction.
  const unpackedWebDir = path.join(__dirname.replace(/app\.asar$/, 'app.asar.unpacked'), 'remote-web');
  const remoteWebDir = fs.existsSync(unpackedWebDir)
    ? unpackedWebDir
    : path.join(__dirname, 'remote-web');
  const staticMiddleware = express.static(remoteWebDir);
  app.use('/remote-assets', staticMiddleware);
  app.use('/remote/remote-assets', staticMiddleware);
  app.use('/search_engines/assets', staticMiddleware);

  // Serve favicons directly so browser /favicon.ico probes succeed
  app.get(['/favicon.ico', '/remote/favicon.ico'], (_req, res) => {
    const pngPath = path.join(remoteWebDir, 'favicon.png');
    if (fs.existsSync(pngPath)) {
      res.type('image/png');
      return res.sendFile(pngPath);
    }
    return res.status(204).end();
  });

  app.get('/search_engines/favicon.ico', (_req, res) => {
    const svgPath = path.join(remoteWebDir, 'search-favicon.svg');
    const pngPath = path.join(remoteWebDir, 'favicon.png');
    if (fs.existsSync(svgPath)) {
      res.type('image/svg+xml');
      return res.sendFile(svgPath);
    }
    if (fs.existsSync(pngPath)) {
      res.type('image/png');
      return res.sendFile(pngPath);
    }
    return res.status(204).end();
  });

  // ── Public RSS Feed Endpoint ───────────────────────────────────────────────
  const feedHandler = (req, res, next) => {
    const expectedToken = store.get('feedToken');
    if (expectedToken) {
      const queryToken = req.query.token;
      const headerToken = (req.headers.authorization || '').startsWith('Bearer ')
        ? req.headers.authorization.slice(7)
        : null;
      if (queryToken !== expectedToken && headerToken !== expectedToken) {
        return res.status(401).json({ error: 'Unauthorized — valid token required' });
      }
    }

    let { username } = req.params;
    if (username.endsWith('.rss.xml')) username = username.slice(0, -8);
    else if (username.endsWith('.atom.xml')) username = username.slice(0, -9);
    else if (username.endsWith('.xml')) username = username.slice(0, -4);

    const format = req.query.format === 'atom' || (req.params.username && req.params.username.endsWith('.atom.xml')) ? 'atom' : 'rss';
    const ext = format === 'atom' ? 'atom.xml' : 'rss.xml';
    const filePath = path.join(getFeedDir(), `${username}.${ext}`);

    if (!fs.existsSync(filePath)) {
      if (typeof next === 'function') return next();
      return res.status(404).send(`Feed not found for @${username}`);
    }

    const contentType =
      format === 'atom' ? 'application/atom+xml' : 'application/rss+xml';
    res.header('Content-Type', `${contentType}; charset=utf-8`);
    res.sendFile(filePath);
  };

  app.get('/feed/:username', feedHandler);
  app.get('/remote/feed/:username', feedHandler);
  // Also match when Tailscale Funnel /feed strips the /feed prefix:
  app.get('/:username([a-zA-Z0-9_.-]+)', (req, res, next) => {
    const u = req.params.username;
    if (
      u === 'feeds.json' ||
      u === 'remote' ||
      u === 'remote-assets' ||
      u === 'search_engines' ||
      u === 'engines' ||
      u === 'favicon.ico' ||
      u.startsWith('api')
    ) {
      return next();
    }
    return feedHandler(req, res, next);
  });

  // ── Auth Endpoints ────────────────────────────────────────────────────────
  app.post('/api/login', (req, res) => {
    const { username, password, rememberMe } = req.body || {};
    const expectedUser = store.get('remoteUsername') || 'admin';
    const expectedPass = store.get('remotePassword') || '';

    if (!expectedPass) {
      return res.status(500).json({ error: 'Remote password not configured on Mac Mini' });
    }

    if (username === expectedUser && password === expectedPass) {
      const stayLoggedIn = Boolean(rememberMe);
      const token = createSessionToken(store, sessionSecret, username, stayLoggedIn);
      const cookieOpts = {
        httpOnly: true,
        sameSite: 'lax',
        path: '/',
      };
      if (stayLoggedIn) {
        cookieOpts.maxAge = 365 * 24 * 3600 * 1000;
      }
      res.cookie('unsocial_session', token, cookieOpts);
      return res.json({ success: true, token, username, rememberMe: stayLoggedIn });
    }

    return res.status(401).json({ error: 'Invalid username or password' });
  });

  app.post('/api/logout', (_req, res) => {
    res.clearCookie('unsocial_session', { path: '/' });
    res.json({ success: true });
  });

  // ── Auth Middleware for Remote API ────────────────────────────────────────
  function requireWebAuth(req, res, next) {
    const cookies = parseCookies(req.headers.cookie);
    const cookieToken = cookies['unsocial_session'];
    const headerToken = (req.headers.authorization || '').startsWith('Bearer ')
      ? req.headers.authorization.slice(7)
      : null;
    const token = cookieToken || headerToken;

    const session = verifySessionToken(store, sessionSecret, token);
    if (session) {
      req.user = session;
      return next();
    }

    return res.status(401).json({ error: 'Unauthorized — valid session required' });
  }

  app.get('/api/session', requireWebAuth, (req, res) => {
    const response = {
      authenticated: true,
      username: req.user.u,
      rememberMe: Boolean(req.user.rem),
    };
    // Sliding refresh for "Stay logged in" sessions older than 30 days
    if (req.user.rem && req.user.exp && req.user.exp - Date.now() < 335 * 86400 * 1000) {
      const refreshedToken = createSessionToken(store, sessionSecret, req.user.u, true);
      res.cookie('unsocial_session', refreshedToken, {
        httpOnly: true,
        sameSite: 'lax',
        path: '/',
        maxAge: 365 * 24 * 3600 * 1000,
      });
      response.token = refreshedToken;
    }
    res.json(response);
  });

  // ── Search Engines API (protected by same credentials as /remote) ─────────
  function getSearchEngineState() {
    const rawEngines = Array.isArray(store.get('searchEngines')) ? store.get('searchEngines') : [];
    const rawGroups = Array.isArray(store.get('searchEngineGroups')) ? store.get('searchEngineGroups') : [];
    const validEngineIds = new Set(rawEngines.map((e) => e.id));
    const groups = rawGroups.map((g) => ({
      ...g,
      engineIds: Array.isArray(g.engineIds)
        ? [...new Set(g.engineIds.filter((id) => validEngineIds.has(id)))]
        : [],
    }));
    return { engines: rawEngines, groups };
  }

  function validateEngineInput(name, urlTemplate) {
    const cleanName = typeof name === 'string' ? name.trim() : '';
    const cleanUrl = typeof urlTemplate === 'string' ? urlTemplate.trim() : '';
    if (!cleanName) throw new Error('Search engine name is required');
    if (!cleanUrl) throw new Error('Search URL template is required');
    if (!/^https?:\/\//i.test(cleanUrl)) {
      throw new Error('URL template must start with http:// or https://');
    }
    if (!cleanUrl.includes('%s')) {
      throw new Error('URL template must include %s where the search query goes');
    }
    return { cleanName, cleanUrl };
  }

  app.get('/api/search-engines', requireWebAuth, (_req, res) => {
    res.json(getSearchEngineState());
  });

  app.post('/api/search-engines/engine', requireWebAuth, (req, res) => {
    try {
      const { name, urlTemplate, groupIds } = req.body || {};
      const { cleanName, cleanUrl } = validateEngineInput(name, urlTemplate);

      const { engines, groups } = getSearchEngineState();
      const newEngine = {
        id: `se_${crypto.randomBytes(6).toString('hex')}`,
        name: cleanName,
        urlTemplate: cleanUrl,
        createdAt: new Date().toISOString(),
      };
      const nextEngines = [...engines, newEngine];

      let nextGroups = groups;
      if (Array.isArray(groupIds) && groupIds.length > 0) {
        const targetGroupIds = new Set(groupIds);
        nextGroups = groups.map((g) =>
          targetGroupIds.has(g.id)
            ? { ...g, engineIds: [...new Set([...g.engineIds, newEngine.id])] }
            : g
        );
      }

      store.set('searchEngines', nextEngines);
      store.set('searchEngineGroups', nextGroups);
      res.json({ success: true, engine: newEngine, engines: nextEngines, groups: nextGroups });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.post('/api/search-engines/engine/update', requireWebAuth, (req, res) => {
    try {
      const { id, name, urlTemplate, groupIds } = req.body || {};
      if (!id) throw new Error('Engine ID is required');
      const { cleanName, cleanUrl } = validateEngineInput(name, urlTemplate);

      const { engines, groups } = getSearchEngineState();
      const idx = engines.findIndex((e) => e.id === id);
      if (idx === -1) throw new Error('Search engine not found');

      const updatedEngine = {
        ...engines[idx],
        name: cleanName,
        urlTemplate: cleanUrl,
        updatedAt: new Date().toISOString(),
      };
      const nextEngines = engines.slice();
      nextEngines[idx] = updatedEngine;

      let nextGroups = groups;
      if (Array.isArray(groupIds)) {
        const targetGroupIds = new Set(groupIds);
        nextGroups = groups.map((g) => {
          const without = g.engineIds.filter((eid) => eid !== id);
          return {
            ...g,
            engineIds: targetGroupIds.has(g.id) ? [...without, id] : without,
          };
        });
      }

      store.set('searchEngines', nextEngines);
      store.set('searchEngineGroups', nextGroups);
      res.json({ success: true, engine: updatedEngine, engines: nextEngines, groups: nextGroups });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.post('/api/search-engines/engine/delete', requireWebAuth, (req, res) => {
    try {
      const { id } = req.body || {};
      if (!id) throw new Error('Engine ID is required');

      const { engines, groups } = getSearchEngineState();
      const nextEngines = engines.filter((e) => e.id !== id);
      const nextGroups = groups.map((g) => ({
        ...g,
        engineIds: g.engineIds.filter((eid) => eid !== id),
      }));

      store.set('searchEngines', nextEngines);
      store.set('searchEngineGroups', nextGroups);
      res.json({ success: true, engines: nextEngines, groups: nextGroups });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.post('/api/search-engines/group', requireWebAuth, (req, res) => {
    try {
      const { name, engineIds } = req.body || {};
      const cleanName = typeof name === 'string' ? name.trim() : '';
      if (!cleanName) throw new Error('Group name is required');

      const { engines, groups } = getSearchEngineState();
      const validIds = new Set(engines.map((e) => e.id));
      const cleanEngineIds = Array.isArray(engineIds)
        ? [...new Set(engineIds.filter((eid) => validIds.has(eid)))]
        : [];

      const newGroup = {
        id: `grp_${crypto.randomBytes(6).toString('hex')}`,
        name: cleanName,
        engineIds: cleanEngineIds,
        createdAt: new Date().toISOString(),
      };
      const nextGroups = [...groups, newGroup];
      store.set('searchEngineGroups', nextGroups);
      res.json({ success: true, group: newGroup, engines, groups: nextGroups });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.post('/api/search-engines/group/update', requireWebAuth, (req, res) => {
    try {
      const { id, name, engineIds } = req.body || {};
      if (!id) throw new Error('Group ID is required');
      const cleanName = typeof name === 'string' ? name.trim() : '';
      if (!cleanName) throw new Error('Group name is required');

      const { engines, groups } = getSearchEngineState();
      const idx = groups.findIndex((g) => g.id === id);
      if (idx === -1) throw new Error('Group not found');

      const validIds = new Set(engines.map((e) => e.id));
      const cleanEngineIds = Array.isArray(engineIds)
        ? [...new Set(engineIds.filter((eid) => validIds.has(eid)))]
        : groups[idx].engineIds;

      const updatedGroup = {
        ...groups[idx],
        name: cleanName,
        engineIds: cleanEngineIds,
        updatedAt: new Date().toISOString(),
      };
      const nextGroups = groups.slice();
      nextGroups[idx] = updatedGroup;

      store.set('searchEngineGroups', nextGroups);
      res.json({ success: true, group: updatedGroup, engines, groups: nextGroups });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.post('/api/search-engines/group/delete', requireWebAuth, (req, res) => {
    try {
      const { id } = req.body || {};
      if (!id) throw new Error('Group ID is required');

      const { engines, groups } = getSearchEngineState();
      const nextGroups = groups.filter((g) => g.id !== id);
      store.set('searchEngineGroups', nextGroups);
      res.json({ success: true, engines, groups: nextGroups });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  // ── Remote API: Platforms Status ──────────────────────────────────────────
  app.get('/api/platforms', requireWebAuth, async (_req, res) => {
    try {
      const logins = bridge.checkPlatforms ? await bridge.checkPlatforms() : {};
      res.json({ logins });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  app.get('/api/telegram/channels', requireWebAuth, async (_req, res) => {
    try {
      if (!bridge.listTelegramChannels) {
        throw new Error('Telegram channel listing not available');
      }
      const channels = await bridge.listTelegramChannels();
      res.json({ channels });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  // ── Remote API: Feeds List ────────────────────────────────────────────────
  app.get('/api/feeds', requireWebAuth, (_req, res) => {
    const feeds = store.get('feeds') || [];
    const feedBase = resolveFeedBaseUrl(store);
    const token = store.get('feedToken');
    const tokenSuffix = token ? `?token=${token}` : '';
    const atomTokenSuffix = token ? `&token=${token}` : '';
    const notifications = bridge.getNotifications ? (bridge.getNotifications() || []) : [];

    const enrichedFeeds = feeds.map((f) => {
      const key = f.feedKey || f.username;
      const hasErrorNotification = notifications.some(
        (n) => !n.resolved && n.type === 'error' && String(n.message || '').includes(`@${f.username}`)
      );
      return {
        ...f,
        hasErrorNotification,
        rssUrl: `${feedBase}/feed/${key}${tokenSuffix}`,
        atomUrl: `${feedBase}/feed/${key}?format=atom${atomTokenSuffix}`,
      };
    });

    res.json({ feeds: enrichedFeeds });
  });

  // ── Remote API: Add Feed ──────────────────────────────────────────────────
  app.post('/api/feed/add', requireWebAuth, async (req, res) => {
    try {
      if (!bridge.addFeed) {
        throw new Error('Feed addition not available in current process');
      }
      const entry = await bridge.addFeed(req.body);
      const feedBase = resolveFeedBaseUrl(store);
      const token = store.get('feedToken');
      const tokenSuffix = token ? `?token=${token}` : '';
      const key = entry.feedKey || entry.username;

      res.json({
        success: true,
        feed: entry,
        rssUrl: `${feedBase}/feed/${key}${tokenSuffix}`,
      });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  // ── Remote API: Reconfigure Feed (Re-do Setup) ────────────────────────────
  app.post('/api/feed/reconfigure', requireWebAuth, async (req, res) => {
    try {
      const { oldUsername, oldPlatform, ...payload } = req.body || {};
      if (!oldUsername) throw new Error('oldUsername required');
      if (!bridge.reconfigureFeed) {
        throw new Error('Feed reconfiguration not available in current process');
      }
      const entry = await bridge.reconfigureFeed(oldUsername, oldPlatform, payload);
      const feedBase = resolveFeedBaseUrl(store);
      const token = store.get('feedToken');
      const tokenSuffix = token ? `?token=${token}` : '';
      const key = entry.feedKey || entry.username;

      res.json({
        success: true,
        feed: entry,
        rssUrl: `${feedBase}/feed/${key}${tokenSuffix}`,
      });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  // ── Remote API: Refresh Feed ──────────────────────────────────────────────
  app.post('/api/feed/refresh', requireWebAuth, async (req, res) => {
    try {
      const { username, platform } = req.body || {};
      if (!username) throw new Error('Username required');
      if (!bridge.refreshFeed) throw new Error('Feed refresh not available');

      const updated = await bridge.refreshFeed(username, platform);
      res.json({ success: true, feed: updated });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.post('/api/feed/refresh-all', requireWebAuth, async (_req, res) => {
    try {
      if (!bridge.refreshAll) throw new Error('Refresh all not available');
      const results = await bridge.refreshAll();
      res.json({ success: true, results });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // ── Remote API: Rename Feed ───────────────────────────────────────────────
  app.post('/api/feed/rename', requireWebAuth, async (req, res) => {
    try {
      const { username, platform, newAlias, filterKeywords, usesLogin } = req.body || {};
      if (!username) throw new Error('Username required');
      if (!bridge.renameFeed) throw new Error('Feed rename not available in bridge');

      const feeds = await bridge.renameFeed(username, platform, newAlias, filterKeywords, usesLogin);
      const plat = platform || 'instagram';
      const target = (feeds || []).find(
        (f) => f.username === username && (f.platform || 'instagram') === plat
      );

      const feedBase = resolveFeedBaseUrl(store);
      const token = store.get('feedToken');
      const tokenSuffix = token ? `?token=${token}` : '';
      const atomTokenSuffix = token ? `&token=${token}` : '';
      const key = target ? (target.feedKey || target.username) : username;

      res.json({
        success: true,
        feed: target ? {
          ...target,
          rssUrl: `${feedBase}/feed/${key}${tokenSuffix}`,
          atomUrl: `${feedBase}/feed/${key}?format=atom${atomTokenSuffix}`,
        } : null,
        feeds: (feeds || []).map((f) => {
          const k = f.feedKey || f.username;
          return {
            ...f,
            rssUrl: `${feedBase}/feed/${k}${tokenSuffix}`,
            atomUrl: `${feedBase}/feed/${k}?format=atom${atomTokenSuffix}`,
          };
        }),
      });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  // ── Remote API: Confirm Custom Feed Login ─────────────────────────────────
  app.post('/api/feed/confirm-login', requireWebAuth, async (req, res) => {
    try {
      const { username } = req.body || {};
      if (!username) throw new Error('Username required');
      if (!bridge.confirmCustomLogin) throw new Error('Confirm custom login not available in bridge');

      const result = await bridge.confirmCustomLogin(username);
      res.json(result);
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // ── Remote Custom Website Studio Endpoints ────────────────────────────────
  app.post('/api/custom-wizard/start', requireWebAuth, async (req, res) => {
    try {
      const { url } = req.body || {};
      if (!url) throw new Error('URL required');
      const result = await startRemoteWizard(url);
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.post('/api/custom-wizard/click', requireWebAuth, async (req, res) => {
    try {
      const { wizardId, x, y, percentX, percentY, selector } = req.body || {};
      if (!wizardId) throw new Error('wizardId required');
      const result = await clickRemoteWizard(wizardId, { x, y, percentX, percentY, selector });
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.post('/api/custom-wizard/scroll', requireWebAuth, async (req, res) => {
    try {
      const { wizardId, scrollCount } = req.body || {};
      if (!wizardId) throw new Error('wizardId required');
      const result = await scrollRemoteWizard(wizardId, { scrollCount });
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.post('/api/custom-wizard/confirm', requireWebAuth, async (req, res) => {
    try {
      const { wizardId, feedName, reconfigureUsername } = req.body || {};
      if (!wizardId) throw new Error('wizardId required');
      const confirmedData = await confirmRemoteWizard(wizardId, { feedName });

      let entry;
      if (reconfigureUsername) {
        if (!bridge.updateCustomFeed) {
          throw new Error('Update custom feed not available in bridge');
        }
        entry = await bridge.updateCustomFeed(reconfigureUsername, confirmedData);
      } else {
        if (!bridge.saveCustomFeed) {
          throw new Error('Save custom feed not available in bridge');
        }
        entry = await bridge.saveCustomFeed(confirmedData);
      }
      const feedBase = resolveFeedBaseUrl(store);
      const token = store.get('feedToken');
      const tokenSuffix = token ? `?token=${token}` : '';
      const key = entry.feedKey || entry.username;

      res.json({
        success: true,
        feed: entry,
        rssUrl: `${feedBase}/feed/${key}${tokenSuffix}`,
      });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.post('/api/custom-wizard/cancel', requireWebAuth, (req, res) => {
    try {
      const { wizardId } = req.body || {};
      if (wizardId) cancelRemoteWizard(wizardId);
      res.json({ success: true });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  // ── Feeds Discovery (JSON) & Root Web Handler ─────────────────────────────
  app.get('/feeds.json', (req, res) => {
    const expectedToken = store.get('feedToken');
    if (expectedToken) {
      const queryToken = req.query.token;
      const headerToken = (req.headers.authorization || '').startsWith('Bearer ')
        ? req.headers.authorization.slice(7)
        : null;
      if (queryToken !== expectedToken && headerToken !== expectedToken) {
        return res.status(401).json({ error: 'Unauthorized — valid token required' });
      }
    }

    const feedDir = getFeedDir();
    if (!fs.existsSync(feedDir)) return res.json({ feeds: [] });

    const files = fs
      .readdirSync(feedDir)
      .filter((f) => f.endsWith('.rss.xml'))
      .map((f) => f.replace('.rss.xml', ''));

    const feedBase = resolveFeedBaseUrl(store);
    const token = store.get('feedToken');
    const tokenSuffix = token ? `?token=${token}` : '';
    const atomTokenSuffix = token ? `&token=${token}` : '';
    const feeds = files.map((username) => ({
      username,
      rss: `${feedBase}/feed/${username}${tokenSuffix}`,
      atom: `${feedBase}/feed/${username}?format=atom${atomTokenSuffix}`,
    }));

    res.json({ feeds });
  });

  // Root route: Serve HTML Web App for browsers, or JSON discovery for automated tools
  app.get('/', (req, res) => {
    const accept = req.headers.accept || '';
    if (accept.includes('application/json') && !accept.includes('text/html')) {
      return res.redirect(307, '/feeds.json');
    }

    // Serve Mobile Web UI
    const indexPath = path.join(remoteWebDir, 'index.html');
    if (fs.existsSync(indexPath)) {
      res.sendFile(indexPath);
    } else {
      res.redirect('/feeds.json');
    }
  });

  app.get(['/remote', '/remote/'], (_req, res) => {
    const indexPath = path.join(remoteWebDir, 'index.html');
    if (fs.existsSync(indexPath)) {
      res.sendFile(indexPath);
    } else {
      res.redirect('/');
    }
  });

  app.get(['/search_engines', '/search_engines/'], (_req, res) => {
    const searchEnginesPath = path.join(remoteWebDir, 'search-engines.html');
    if (fs.existsSync(searchEnginesPath)) {
      res.sendFile(searchEnginesPath);
    } else {
      res.status(404).send('Search Engines UI not found');
    }
  });

  app.get(['/engines', '/engines/'], (req, res) => {
    const qs = req.originalUrl.includes('?') ? req.originalUrl.slice(req.originalUrl.indexOf('?')) : '';
    res.redirect(302, `/search_engines/${qs}`);
  });

  // Listen on 0.0.0.0 so Tailscale Funnel / Tailscale IP and LAN can connect
  server = app.listen(port, '0.0.0.0', () => {
    console.log(`UnSocial feed & remote server running at http://localhost:${port}/ and network interfaces`);
  });

  server.on('error', (err) => {
    console.error('Feed server error:', err.message);
  });
}

function stopFeedServer() {
  if (server) {
    server.close();
    server = null;
  }
}

module.exports = { startFeedServer, stopFeedServer };
