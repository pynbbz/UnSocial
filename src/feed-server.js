const express = require('express');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { getFeedDir } = require('./rss-generator');
const { resolveFeedBaseUrl } = require('./feed-url-base');
const { getStoryMediaRootDir, getMimeForFilename } = require('./story-storage');
const {
  startRemoteWizard,
  clickRemoteWizard,
  scrollRemoteWizard,
  confirmRemoteWizard,
  cancelRemoteWizard,
  closeAllRemoteWizards,
} = require('./remote-custom-wizard');

let server = null;

// Constant-time string comparison via fixed-length SHA-256 digests
function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const hashA = crypto.createHash('sha256').update(a).digest();
  const hashB = crypto.createHash('sha256').update(b).digest();
  return crypto.timingSafeEqual(hashA, hashB);
}

function getOrCreateSessionSecret(store) {
  let secret = store.get('remoteSessionSecret');
  if (!secret || typeof secret !== 'string' || secret.length < 32) {
    secret = crypto.randomBytes(32).toString('hex');
    store.set('remoteSessionSecret', secret);
  }
  return secret;
}

// Memoize credential version digest keyed on (secret, user, pass)
let _credVerCacheKey = '';
let _credVerCacheVal = '';
function getCredentialVersion(store, secret) {
  const user = store.get('remoteUsername') || 'admin';
  const pass = store.get('remotePassword') || '';
  const key = `${secret}\0${user}\0${pass}`;
  if (key === _credVerCacheKey && _credVerCacheVal) {
    return _credVerCacheVal;
  }
  _credVerCacheKey = key;
  _credVerCacheVal = crypto
    .createHmac('sha256', secret)
    .update(`${user}:${pass}`)
    .digest('base64url')
    .slice(0, 16);
  return _credVerCacheVal;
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
    if (typeof data.exp !== 'number' || data.exp < Date.now()) return null;
    if (typeof data.pv !== 'string' || data.pv !== getCredentialVersion(store, secret)) return null;
    return data;
  } catch {
    return null;
  }
}

function parseCookies(header) {
  const list = {};
  if (!header || typeof header !== 'string') return list;
  header.split(';').forEach((cookie) => {
    const eqIdx = cookie.indexOf('=');
    if (eqIdx === -1) return;
    const name = cookie.slice(0, eqIdx).trim();
    if (!name) return;
    const rawVal = cookie.slice(eqIdx + 1).trim();
    try {
      list[name] = decodeURIComponent(rawVal);
    } catch {
      list[name] = rawVal;
    }
  });
  return list;
}

function isRequestHttps(req) {
  const proto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
  return Boolean(req.secure || proto === 'https');
}

function isValidFeedToken(req, expectedToken) {
  if (!expectedToken) return true;
  const queryToken = typeof req.query.token === 'string' ? req.query.token : null;
  const authHeader = typeof req.headers.authorization === 'string' ? req.headers.authorization : '';
  const headerToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : null;
  return (queryToken !== null && safeEqual(queryToken, expectedToken))
    || (headerToken !== null && safeEqual(headerToken, expectedToken));
}

function buildFeedUrls(feedBase, key, token) {
  const encodedKey = encodeURIComponent(String(key || ''));
  const encodedToken = token ? encodeURIComponent(token) : '';
  const tokenSuffix = encodedToken ? `?token=${encodedToken}` : '';
  const atomTokenSuffix = encodedToken ? `&token=${encodedToken}` : '';
  return {
    rssUrl: `${feedBase}/feed/${encodedKey}${tokenSuffix}`,
    atomUrl: `${feedBase}/feed/${encodedKey}?format=atom${atomTokenSuffix}`,
  };
}

function escapeRegExp(str) {
  return String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function hasFeedErrorNotification(notifications, username) {
  if (!username || !Array.isArray(notifications) || notifications.length === 0) return false;
  const re = new RegExp(`@${escapeRegExp(username)}(?![A-Za-z0-9_.-])`);
  return notifications.some((n) => !n.resolved && n.type === 'error' && re.test(String(n.message || '')));
}

/**
 * Start the Express server that serves generated RSS feeds and the
 * remote mobile Web UI.
 *
 * @param {object} store - electron-store instance
 * @param {object} bridge - bridge object with main process callbacks
 */
function startFeedServer(store, bridge = {}) {
  if (server) {
    stopFeedServer();
  }

  const port = store.get('serverPort') || 3845;
  const sessionSecret = getOrCreateSessionSecret(store);
  const app = express();

  // Simple in-memory rate limiter for /api/login (15 failed attempts per 15 min per client)
  const loginAttempts = new Map();
  const LOGIN_WINDOW_MS = 15 * 60 * 1000;
  const MAX_LOGIN_ATTEMPTS = 15;

  function getClientKey(req) {
    const fwd = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
    return fwd || req.ip || (req.socket && req.socket.remoteAddress) || 'unknown';
  }

  function isLoginRateLimited(clientKey) {
    const now = Date.now();
    const rec = loginAttempts.get(clientKey);
    if (!rec) return false;
    if (now - rec.windowStart > LOGIN_WINDOW_MS) {
      loginAttempts.delete(clientKey);
      return false;
    }
    return rec.count >= MAX_LOGIN_ATTEMPTS;
  }

  function recordFailedLogin(clientKey) {
    const now = Date.now();
    const rec = loginAttempts.get(clientKey);
    if (!rec || now - rec.windowStart > LOGIN_WINDOW_MS) {
      if (loginAttempts.size > 500) {
        for (const [k, v] of loginAttempts.entries()) {
          if (now - v.windowStart > LOGIN_WINDOW_MS) loginAttempts.delete(k);
        }
      }
      loginAttempts.set(clientKey, { count: 1, windowStart: now });
    } else {
      rec.count += 1;
    }
  }

  // Parse JSON body (2MB is plenty for all API & wizard payloads)
  app.use(express.json({ limit: '2mb' }));

  // CORS + preflight
  app.use((req, res, next) => {
    res.header('Access-Control-Allow-Origin', '*');
    res.header('Access-Control-Allow-Headers', 'Origin, X-Requested-With, Content-Type, Accept, Authorization');
    res.header('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    if (req.method === 'OPTIONS') {
      return res.sendStatus(204);
    }
    next();
  });

  // Transparently normalize /remote and /search_engines sub-paths for API and Feed requests
  app.use((req, _res, next) => {
    if (req.url.startsWith('/search_engines//')) {
      req.url = req.url.replace(/^\/search_engines\/+/, '/search_engines/');
    }
    if (req.url.startsWith('/remote/api/') || req.url.startsWith('/remote/feed/')) {
      req.url = req.url.slice('/remote'.length);
    } else if (/^\/remote\/feeds\.json(?:\?|$)/.test(req.url)) {
      req.url = req.url.slice('/remote'.length);
    } else if (req.url.startsWith('/search_engines/api/')) {
      req.url = req.url.slice('/search_engines'.length);
    } else if (req.url.startsWith('/engines/api/')) {
      req.url = req.url.slice('/engines'.length);
    }
    next();
  });

  // Serve remote web static assets on /remote-assets, /remote/remote-assets, and /search_engines/assets.
  // In packaged builds with asarUnpack, resolve to app.asar.unpacked to avoid temporary file extraction.
  const unpackedWebDir = path.join(
    __dirname.replace(/app\.asar(?=[\\/]|$)/, 'app.asar.unpacked'),
    'remote-web'
  );
  const remoteWebDir = fs.existsSync(unpackedWebDir)
    ? unpackedWebDir
    : path.join(__dirname, 'remote-web');

  // Cache static file paths once at startup
  const indexHtmlPath = path.join(remoteWebDir, 'index.html');
  const hasIndexHtml = fs.existsSync(indexHtmlPath);
  const searchEnginesHtmlPath = path.join(remoteWebDir, 'search-engines.html');
  const hasSearchEnginesHtml = fs.existsSync(searchEnginesHtmlPath);
  const faviconPngPath = path.join(remoteWebDir, 'favicon.png');
  const hasFaviconPng = fs.existsSync(faviconPngPath);
  const searchFaviconSvgPath = path.join(remoteWebDir, 'search-favicon.svg');
  const hasSearchFaviconSvg = fs.existsSync(searchFaviconSvgPath);

  const staticMiddleware = express.static(remoteWebDir, { maxAge: '1h' });
  app.use('/remote-assets', staticMiddleware);
  app.use('/remote/remote-assets', staticMiddleware);
  app.use('/search_engines/assets', staticMiddleware);

  // Serve favicons directly so browser /favicon.ico probes succeed
  app.get(['/favicon.ico', '/remote/favicon.ico'], (_req, res) => {
    if (hasFaviconPng) {
      res.type('image/png');
      res.set('Cache-Control', 'public, max-age=86400');
      return res.sendFile(faviconPngPath);
    }
    return res.status(204).end();
  });

  app.get('/search_engines/favicon.ico', (_req, res) => {
    if (hasSearchFaviconSvg) {
      res.type('image/svg+xml');
      res.set('Cache-Control', 'public, max-age=86400');
      return res.sendFile(searchFaviconSvgPath);
    }
    if (hasFaviconPng) {
      res.type('image/png');
      res.set('Cache-Control', 'public, max-age=86400');
      return res.sendFile(faviconPngPath);
    }
    return res.status(204).end();
  });

  // ── Local Story Media Endpoint (Images & Videos) ───────────────────────────
  // Mounted on BOTH /feed/media/stories/:username/:filename (localhost, LAN, Cloudflare)
  // and /media/stories/:username/:filename (Tailscale Funnel strips the /feed prefix).
  const storyMediaHandler = (req, res, next) => {
    const expectedToken = store.get('feedToken');
    if (expectedToken && !isValidFeedToken(req, expectedToken)) {
      return res.status(401).json({ error: 'Unauthorized — valid token required' });
    }

    const rawUser = String(req.params.username || '');
    const rawFile = String(req.params.filename || '');

    if (
      !rawUser ||
      !rawFile ||
      rawUser.includes('/') || rawUser.includes('\\') || rawUser.includes('..') || rawUser.includes('\0') ||
      rawFile.includes('/') || rawFile.includes('\\') || rawFile.includes('..') || rawFile.includes('\0') ||
      rawFile === 'stories.json' ||
      rawFile.startsWith('.')
    ) {
      return res.status(400).json({ error: 'Invalid media identifier' });
    }

    const mediaRoot = path.resolve(getStoryMediaRootDir());
    const relPath = path.join(rawUser, rawFile);
    const resolvedPath = path.resolve(mediaRoot, relPath);

    if (!resolvedPath.startsWith(mediaRoot + path.sep)) {
      return res.status(400).json({ error: 'Invalid media path' });
    }

    const mime = getMimeForFilename(rawFile);
    res.set('Content-Type', mime);
    res.set('Cache-Control', expectedToken ? 'private, max-age=3600' : 'public, max-age=3600');
    res.sendFile(relPath, { root: mediaRoot }, (err) => {
      if (err && !res.headersSent) {
        if (err.code === 'ENOENT') {
          return res.status(404).type('text/plain').send('Media not found or expired');
        }
        return next(err);
      }
    });
  };

  app.get('/feed/media/stories/:username/:filename', storyMediaHandler);
  app.get('/media/stories/:username/:filename', storyMediaHandler);

  // ── Public RSS Feed Endpoint ───────────────────────────────────────────────
  const STORY_MEDIA_URL_RE = /https?:\/\/[^"'<\s]+(\/feed\/media\/stories\/[a-zA-Z0-9._%+-]+\/[a-zA-Z0-9._%+-]+)(?:\?token=[^"'<\s&]*)?/g;

  const feedHandler = (req, res, next) => {
    const expectedToken = store.get('feedToken');
    if (expectedToken && !isValidFeedToken(req, expectedToken)) {
      return res.status(401).json({ error: 'Unauthorized — valid token required' });
    }

    let rawUsername = String(req.params.username || '');
    // Reject path traversal attempts or path separators
    if (!rawUsername || rawUsername.includes('/') || rawUsername.includes('\\') || rawUsername.includes('..') || rawUsername.includes('\0')) {
      return res.status(400).json({ error: 'Invalid feed identifier' });
    }

    let username = rawUsername;
    if (username.endsWith('.rss.xml')) username = username.slice(0, -8);
    else if (username.endsWith('.atom.xml')) username = username.slice(0, -9);
    else if (username.endsWith('.xml')) username = username.slice(0, -4);

    if (!username || username === '.' || username === '..') {
      return res.status(400).json({ error: 'Invalid feed identifier' });
    }

    const format = req.query.format === 'atom' || rawUsername.endsWith('.atom.xml') ? 'atom' : 'rss';
    const ext = format === 'atom' ? 'atom.xml' : 'rss.xml';
    const feedDir = path.resolve(getFeedDir());
    const fileName = `${username}.${ext}`;
    const resolvedPath = path.resolve(feedDir, fileName);

    // Ensure resolved file stays strictly inside feedDir
    if (!resolvedPath.startsWith(feedDir + path.sep)) {
      return res.status(400).json({ error: 'Invalid feed path' });
    }

    const contentType =
      format === 'atom' ? 'application/atom+xml' : 'application/rss+xml';
    res.set('Content-Type', `${contentType}; charset=utf-8`);
    res.set('Cache-Control', expectedToken ? 'private, max-age=60' : 'public, max-age=60');

    fs.promises.readFile(resolvedPath, 'utf-8').then((xml) => {
      if (xml.includes('/feed/media/stories/')) {
        const fwdHost = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim();
        const proto = isRequestHttps(req) ? 'https' : 'http';
        const origin = fwdHost ? `${proto}://${fwdHost}` : resolveFeedBaseUrl(store);
        const tokenSuffix = expectedToken ? `?token=${encodeURIComponent(expectedToken)}` : '';
        xml = xml.replace(STORY_MEDIA_URL_RE, `${origin}$1${tokenSuffix}`);
      }
      res.send(xml);
    }).catch((err) => {
      if (res.headersSent) return;
      if (err && err.code === 'ENOENT') {
        return res.status(404).type('text/plain').send('Feed not found');
      }
      return next(err);
    });
  };

  app.get('/feed/:username', feedHandler);
  // Also match when Tailscale Funnel /feed strips the /feed prefix:
  const RESERVED_ROOT_SEGMENTS = new Set([
    'feeds.json',
    'remote',
    'media',
    'search_engines',
    'search_engine',
    'engines',
    'api',
    'robots.txt',
    'apple-touch-icon.png',
    'apple-touch-icon-precomposed.png',
  ]);
  app.get('/:username([a-zA-Z0-9_.-]+)', (req, res, next) => {
    const u = req.params.username;
    if (RESERVED_ROOT_SEGMENTS.has(u)) {
      return next();
    }
    return feedHandler(req, res, next);
  });

  // ── Auth Endpoints ────────────────────────────────────────────────────────
  app.post('/api/login', (req, res) => {
    const clientKey = getClientKey(req);
    if (isLoginRateLimited(clientKey)) {
      return res.status(429).json({ error: 'Too many login attempts. Please wait a few minutes and try again.' });
    }

    const { username, password, rememberMe } = req.body || {};
    const expectedUser = store.get('remoteUsername') || 'admin';
    const expectedPass = store.get('remotePassword') || '';

    if (!expectedPass) {
      return res.status(500).json({ error: 'Remote password not configured on host' });
    }

    if (
      typeof username === 'string' &&
      typeof password === 'string' &&
      safeEqual(username, expectedUser) &&
      safeEqual(password, expectedPass)
    ) {
      loginAttempts.delete(clientKey);
      const stayLoggedIn = Boolean(rememberMe);
      const token = createSessionToken(store, sessionSecret, username, stayLoggedIn);
      const cookieOpts = {
        httpOnly: true,
        sameSite: 'lax',
        secure: isRequestHttps(req),
        path: '/',
      };
      if (stayLoggedIn) {
        cookieOpts.maxAge = 365 * 24 * 3600 * 1000;
      }
      res.cookie('unsocial_session', token, cookieOpts);
      return res.json({ success: true, token, username, rememberMe: stayLoggedIn });
    }

    recordFailedLogin(clientKey);
    return res.status(401).json({ error: 'Invalid username or password' });
  });

  app.post('/api/logout', (req, res) => {
    res.clearCookie('unsocial_session', { path: '/', secure: isRequestHttps(req), sameSite: 'lax' });
    res.json({ success: true });
  });

  // ── Auth Middleware for Remote API ────────────────────────────────────────
  function requireWebAuth(req, res, next) {
    const cookies = parseCookies(req.headers.cookie);
    const cookieToken = cookies['unsocial_session'];
    const authHeader = typeof req.headers.authorization === 'string' ? req.headers.authorization : '';
    const headerToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : null;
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
        secure: isRequestHttps(req),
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
    if (!cleanUrl) throw new Error('URL is required');
    if (!/^https?:\/\//i.test(cleanUrl)) {
      throw new Error('URL must start with http:// or https://');
    }
    try {
      new URL(cleanUrl.replace(/%s/g, 'query'));
    } catch {
      throw new Error('Please enter a valid http:// or https:// URL');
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

      store.set({ searchEngines: nextEngines, searchEngineGroups: nextGroups });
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

      store.set({ searchEngines: nextEngines, searchEngineGroups: nextGroups });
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

      store.set({ searchEngines: nextEngines, searchEngineGroups: nextGroups });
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

  function enrichFeedsList(feeds) {
    const feedBase = resolveFeedBaseUrl(store);
    const token = store.get('feedToken');
    const notifications = bridge.getNotifications ? (bridge.getNotifications() || []) : [];

    return (feeds || []).map((f) => {
      const key = f.feedKey || f.username;
      const urls = buildFeedUrls(feedBase, key, token);
      return {
        ...f,
        hasErrorNotification: hasFeedErrorNotification(notifications, f.username),
        ...urls,
      };
    });
  }

  // ── Remote API: Feeds List ────────────────────────────────────────────────
  app.get('/api/feeds', requireWebAuth, (_req, res) => {
    const feeds = store.get('feeds') || [];
    res.json({ feeds: enrichFeedsList(feeds) });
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
      const { rssUrl } = buildFeedUrls(feedBase, entry.feedKey || entry.username, token);

      res.json({ success: true, feed: entry, rssUrl });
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
      const { rssUrl } = buildFeedUrls(feedBase, entry.feedKey || entry.username, token);

      res.json({ success: true, feed: entry, rssUrl });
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
      const enriched = enrichFeedsList(feeds);
      const plat = platform || 'instagram';
      const target = enriched.find(
        (f) => f.username === username && (f.platform || 'instagram') === plat
      ) || null;

      res.json({
        success: true,
        feed: target,
        feeds: enriched,
      });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  // ── Remote API: Delete Feed ───────────────────────────────────────────────
  app.post('/api/feed/delete', requireWebAuth, async (req, res) => {
    try {
      const { username, platform } = req.body || {};
      if (!username || typeof username !== 'string') throw new Error('Username required');
      if (!bridge.removeFeed) throw new Error('Feed delete not available in bridge');

      const feeds = await bridge.removeFeed(username, platform);
      res.json({
        success: true,
        feeds: enrichFeedsList(feeds),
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
      const { rssUrl } = buildFeedUrls(feedBase, entry.feedKey || entry.username, token);

      res.json({ success: true, feed: entry, rssUrl });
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
  app.get('/feeds.json', async (req, res) => {
    const expectedToken = store.get('feedToken');
    if (expectedToken && !isValidFeedToken(req, expectedToken)) {
      return res.status(401).json({ error: 'Unauthorized — valid token required' });
    }

    const feedDir = getFeedDir();
    let dirEntries = [];
    try {
      dirEntries = await fs.promises.readdir(feedDir);
    } catch (_) {
      return res.json({ feeds: [] });
    }

    const files = dirEntries
      .filter((f) => f.endsWith('.rss.xml'))
      .map((f) => f.slice(0, -8));

    const feedBase = resolveFeedBaseUrl(store);
    const feeds = files.map((username) => {
      const { rssUrl, atomUrl } = buildFeedUrls(feedBase, username, expectedToken);
      return { username, rss: rssUrl, atom: atomUrl };
    });

    res.json({ feeds });
  });

  // Root route: Serve HTML Web App for browsers, or JSON discovery for automated tools
  app.get('/', (req, res) => {
    const accept = req.headers.accept || '';
    if (accept.includes('application/json') && !accept.includes('text/html')) {
      return res.redirect(307, '/feeds.json');
    }

    if (hasIndexHtml) {
      res.sendFile(indexHtmlPath);
    } else {
      res.redirect('/feeds.json');
    }
  });

  app.get(['/remote', '/remote/'], (_req, res) => {
    if (hasIndexHtml) {
      res.sendFile(indexHtmlPath);
    } else {
      res.redirect('/');
    }
  });

  app.get(['/search_engines', '/search_engines/'], (_req, res) => {
    if (hasSearchEnginesHtml) {
      res.sendFile(searchEnginesHtmlPath);
    } else {
      res.status(404).send('Search Engines UI not found');
    }
  });

  app.get(['/engines', '/engines/', '/search_engine', '/search_engine/'], (req, res) => {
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
  closeAllRemoteWizards();
  if (server) {
    server.close();
    server = null;
  }
}

module.exports = { startFeedServer, stopFeedServer };
