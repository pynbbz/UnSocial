const { BrowserWindow, session, net } = require('electron');
const { getRealisticUserAgent } = require('./user-agent');
const { syncUserStories, sanitizeStoryId } = require('./story-storage');

const IG_WEB_APP_ID = '936619743392459';
const IG_ASBD_ID = '129477';
const IG_STORIES_GRAPHQL_QUERY_HASH = 'de8017ee0a7c9c45ec4260735c814e57';

// Track any hidden BrowserWindow webContentsIds used for anonymous story scraping
// so our webRequest seen-blocker strictly enforces a fail-closed POST allowlist.
const anonymousStoryWebContentsIds = new Set();

// Patterns that mark an Instagram story as "seen" or send view telemetry — MUST NEVER be allowed.
const FORBIDDEN_SEEN_URL_RE = /(?:stories\/reel\/seen|story\/seen|reel\/seen|seen_state|mark_story_seen|viewSeenAt|\/ajax\/bz|logging_client_events|logging\/falco)/i;
const FORBIDDEN_SEEN_BODY_RE = /(?:PolarisStoriesV\d*Seen|StoriesUpdateSeenState|StorySeen|reel_seen|viewSeenAt|seen_at|reelMediaId|reel_item_id|stories\/reel\/seen|mark_seen|Mutation)/i;

// Strict read-only GraphQL query allowlist permitted for POST /graphql/query from
// an anonymous story scraper window. Every other POST/PUT/PATCH/DELETE is cancelled!
const ALLOWED_READONLY_GRAPHQL_FRIENDLY_RE = /(?:^|&)fb_api_req_friendly_name=(Polaris(?:StoriesV\d+(?:ReelPage|Tray|Highlights)|Profile)[A-Za-z0-9_]*Query)(?:&|$)/;

/**
 * Decode an Electron webRequest uploadData array into a UTF-8 string.
 */
function decodeUploadData(uploadData) {
  if (!Array.isArray(uploadData) || uploadData.length === 0) return '';
  const parts = [];
  for (const part of uploadData) {
    if (part && part.bytes) {
      parts.push(Buffer.isBuffer(part.bytes) ? part.bytes.toString('utf8') : String(part.bytes));
    }
  }
  return parts.join('');
}

/**
 * Inspect an Electron webRequest details object and return true if it MUST be
 * cancelled to guarantee anonymous story scraping (never marking stories as seen).
 *
 * Uses a FAIL-CLOSED POST ALLOWLIST:
 *  - All WebSockets (ws://, wss://) are blocked.
 *  - Any URL matching seen/telemetry endpoints is blocked.
 *  - Any non-GET/HEAD/OPTIONS request (POST, PUT, PATCH, DELETE) is BLOCKED by
 *    default UNLESS it is a GraphQL POST whose body explicitly specifies an
 *    allowlisted read-only `*Query` AND contains zero seen/mutation tokens.
 */
function shouldBlockStorySeenRequest(details) {
  if (!details || !anonymousStoryWebContentsIds.has(details.webContentsId)) {
    return false;
  }

  const url = String(details.url || '');

  // Block all WebSockets from the anonymous story window
  if (/^wss?:\/\//i.test(url)) {
    return true;
  }

  // Block any known seen / telemetry URL regardless of HTTP method
  if (FORBIDDEN_SEEN_URL_RE.test(url)) {
    return true;
  }

  const method = String(details.method || 'GET').toUpperCase();
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') {
    return false;
  }

  // Fail-closed: only allow explicitly allowlisted read-only GraphQL queries
  if (method === 'POST' && /^https?:\/\/(?:www\.|i\.|gateway\.)?instagram\.com\/(?:api\/)?graphql(?:\/query)?\/?(?:\?|$)/i.test(url)) {
    const rawBody = decodeUploadData(details.uploadData);
    if (!rawBody) return true;

    let decodedBody = rawBody;
    try {
      decodedBody = decodeURIComponent(rawBody.replace(/\+/g, ' '));
    } catch (_) {}

    // Never allow any seen or mutation payload
    if (FORBIDDEN_SEEN_BODY_RE.test(rawBody) || FORBIDDEN_SEEN_BODY_RE.test(decodedBody)) {
      return true;
    }

    // Only allow known read-only Polaris story/profile queries
    if (ALLOWED_READONLY_GRAPHQL_FRIENDLY_RE.test(rawBody)) {
      return false;
    }
  }

  // Block EVERY other POST / PUT / PATCH / DELETE request
  return true;
}

/**
 * Install the defense-in-depth story-seen blocker on a session's webRequest.
 * Scoped strictly to hidden story-scraper webContentsIds so normal windows are unaffected.
 */
function installAnonymousStoryBlocker(targetSession = session.defaultSession) {
  if (!targetSession || !targetSession.webRequest) return;
  targetSession.webRequest.onBeforeRequest(
    { urls: ['*://*.instagram.com/*', '*://*.facebook.com/*', 'wss://*/*', 'ws://*/*'] },
    (details, callback) => {
      if (shouldBlockStorySeenRequest(details)) {
        return callback({ cancel: true });
      }
      callback({ cancel: false });
    }
  );
}

/**
 * Normalize an Instagram username (strips leading @, whitespace, trailing slashes).
 */
function normalizeInstagramUsername(raw) {
  return String(raw || '').trim().replace(/^@+/, '').replace(/\/+$/, '');
}

/**
 * Parse an Instagram Stories input URL or shorthand into a feed descriptor.
 * Matches:
 *   - https://www.instagram.com/stories/username/
 *   - https://www.instagram.com/stories/username/1234567890/
 *   - instagram.com/stories/username
 *   - stories:@username  /  stories:username
 *   - ig-stories:username / ig-stories:@username
 *   - @username/stories
 */
function parseInstagramStoriesInput(input) {
  if (typeof input !== 'string') return null;
  const trimmed = input.trim().replace(/\/+$/, '');
  if (!trimmed) return null;

  let username = '';

  // 1. Standard Instagram stories URL: instagram.com/stories/<username>(/<storyId>)?
  const urlMatch = trimmed.match(
    /^(?:https?:\/\/)?(?:(?:www|m)\.)?instagram\.com\/stories\/([a-zA-Z0-9._]+)(?:\/[0-9]+)?(?:[?#].*)?$/i
  );
  if (urlMatch) {
    username = urlMatch[1];
  }

  // 2. Shorthand prefixes: stories:@username, stories:username, ig-stories:username
  if (!username) {
    const prefixMatch = trimmed.match(/^(?:ig-?stories|stories)\s*:\s*@?([a-zA-Z0-9._]{1,30})$/i);
    if (prefixMatch) {
      username = prefixMatch[1];
    }
  }

  // 3. Suffix shorthand: @username/stories
  if (!username) {
    const suffixMatch = trimmed.match(/^@([a-zA-Z0-9._]{1,30})\/stories$/i);
    if (suffixMatch) {
      username = suffixMatch[1];
    }
  }

  if (!username) return null;

  // Reject reserved Instagram routes under /stories/ (e.g. /stories/highlights/...)
  if (['highlights', 'tags', 'locations', 'login', 'accounts'].includes(username.toLowerCase())) {
    return null;
  }

  const clean = normalizeInstagramUsername(username);
  if (!/^[a-zA-Z0-9._]{1,30}$/.test(clean)) return null;

  const feedKey = `${clean}-stories`
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '') || 'instagram-stories';

  return {
    username: clean,
    platform: 'instagram-stories',
    feedKey,
    alias: `${clean} (Stories)`,
    fullUrl: `https://www.instagram.com/stories/${clean}/`,
  };
}

/**
 * Read authenticated Instagram session cookies from Electron's default session.
 */
async function getInstagramAuthContext() {
  const [urlCookies, domainCookies] = await Promise.all([
    session.defaultSession.cookies.get({ url: 'https://www.instagram.com' }).catch(() => []),
    session.defaultSession.cookies.get({ domain: '.instagram.com' }).catch(() => []),
  ]);

  const map = new Map();
  for (const c of [...domainCookies, ...urlCookies]) {
    if (c && c.name) map.set(c.name, c.value || '');
  }

  const sessionid = map.get('sessionid') || '';
  const csrftoken = map.get('csrftoken') || '';
  const dsUserId = map.get('ds_user_id') || '';
  const cookieHeader = Array.from(map.entries())
    .filter(([, v]) => v !== '')
    .map(([k, v]) => `${k}=${v}`)
    .join('; ');

  return {
    loggedIn: Boolean(sessionid),
    sessionid,
    csrftoken,
    dsUserId,
    cookieHeader,
  };
}

/**
 * Perform a strictly read-only authenticated GET request against Instagram's
 * web API using Electron's session stack (ZERO JavaScript execution, so it is
 * impossible for Instagram's frontend to trigger any "seen" mutation).
 */
async function igReadOnlyGet(url, auth, refererUsername, { accept = '*/*' } = {}) {
  if (FORBIDDEN_SEEN_URL_RE.test(url)) {
    throw new Error('Blocked forbidden Instagram story-seen URL');
  }

  const headers = {
    'User-Agent': getRealisticUserAgent(),
    'Accept': accept,
    'Accept-Language': 'en-US,en;q=0.9',
    'X-IG-App-ID': IG_WEB_APP_ID,
    'X-ASBD-ID': IG_ASBD_ID,
    'X-IG-WWW-Claim': '0',
    'X-Requested-With': 'XMLHttpRequest',
    'Referer': `https://www.instagram.com/${encodeURIComponent(refererUsername)}/`,
    'Origin': 'https://www.instagram.com',
    'Sec-Fetch-Dest': accept.includes('text/html') ? 'document' : 'empty',
    'Sec-Fetch-Mode': accept.includes('text/html') ? 'navigate' : 'cors',
    'Sec-Fetch-Site': 'same-origin',
  };
  if (auth.csrftoken) {
    headers['X-CSRFToken'] = auth.csrftoken;
  }

  // Prefer session.defaultSession.fetch with credentials: 'include' so Chromium
  // sends the authenticated Instagram session cookies.
  if (session.defaultSession && typeof session.defaultSession.fetch === 'function') {
    return await session.defaultSession.fetch(url, {
      method: 'GET',
      headers,
      credentials: 'include',
      redirect: 'follow',
      signal: AbortSignal.timeout(20000),
    });
  }

  // Fallback to Electron net.fetch with explicit Cookie header
  if (auth.cookieHeader) {
    headers['Cookie'] = auth.cookieHeader;
  }
  return await net.fetch(url, {
    method: 'GET',
    headers,
    credentials: 'include',
    redirect: 'follow',
    signal: AbortSignal.timeout(20000),
  });
}

async function readJsonSafe(res) {
  const text = await res.text();
  try {
    return { ok: true, json: JSON.parse(text), text };
  } catch (_) {
    return { ok: false, json: null, text };
  }
}

/**
 * Only treat a private account as inaccessible when Instagram explicitly reports
 * that the logged-in viewer is NOT following it.
 */
function isExplicitlyUnfollowedPrivate(user, isOwnAccount) {
  if (!user || !user.is_private || isOwnAccount) return false;
  if (user.followed_by_viewer === true) return false;
  if (user.friendship_status && user.friendship_status.following === true) return false;
  if (user.followed_by_viewer === false) return true;
  if (user.friendship_status && user.friendship_status.following === false) return true;
  return false;
}

/**
 * Extract numeric user ID from an Instagram profile HTML document.
 */
function extractUserIdFromProfileHtml(html, username) {
  if (!html || typeof html !== 'string') return null;

  const directMatch =
    html.match(/"profilePage_(\d{5,})"/) ||
    html.match(/"profile_id"\s*:\s*"?(\d{5,})"?/) ||
    html.match(/"target_id"\s*:\s*"?(\d{5,})"?/) ||
    html.match(/"props":\{"id":"(\d{5,})"/);
  if (directMatch && directMatch[1]) return directMatch[1];

  const escapedUser = String(username || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  if (escapedUser) {
    const nearBefore = new RegExp(
      `"(?:id|pk)"\\s*:\\s*"?(\\d{5,})"?[^\\n{}]{0,300}"username"\\s*:\\s*"${escapedUser}"`,
      'i'
    );
    const m1 = html.match(nearBefore);
    if (m1 && m1[1]) return m1[1];

    const nearAfter = new RegExp(
      `"username"\\s*:\\s*"${escapedUser}"[^\\n{}]{0,300}"(?:id|pk)"\\s*:\\s*"?(\\d{5,})"?`,
      'i'
    );
    const m2 = html.match(nearAfter);
    if (m2 && m2[1]) return m2[1];
  }

  return null;
}

/**
 * Recursively search embedded JSON blobs for a user object matching `targetUsername`.
 */
function findUserObjectInJson(obj, targetUsername, depth = 0) {
  if (depth > 14 || !obj || typeof obj !== 'object') return null;

  if (!Array.isArray(obj)) {
    const uname = typeof obj.username === 'string' ? obj.username.toLowerCase() : '';
    const rawId = obj.pk || obj.id;
    if (uname && uname === targetUsername && rawId && /^\d{5,}$/.test(String(rawId))) {
      return obj;
    }
    for (const key of Object.keys(obj)) {
      const found = findUserObjectInJson(obj[key], targetUsername, depth + 1);
      if (found) return found;
    }
    return null;
  }

  for (let i = 0; i < obj.length; i++) {
    const found = findUserObjectInJson(obj[i], targetUsername, depth + 1);
    if (found) return found;
  }
  return null;
}

/**
 * Recursively search arbitrary Polaris SSR / Relay JSON blobs for a reels_media
 * object or array belonging to `userId` or `username`.
 */
function findReelsMediaInNestedJson(obj, userId, username, depth = 0) {
  if (depth > 16 || !obj || typeof obj !== 'object') return null;

  const targetId = userId ? String(userId) : '';
  const targetUser = username ? String(username).toLowerCase() : '';

  const pickMatchingReel = (list) => {
    if (!Array.isArray(list)) return null;
    for (const r of list) {
      if (!r || typeof r !== 'object') continue;
      const rId = String(r.id || r.pk || r.user?.pk || r.user?.id || r.owner?.id || '');
      const rUser = String(r.user?.username || r.owner?.username || '').toLowerCase();
      if ((targetId && rId === targetId) || (targetUser && rUser === targetUser)) {
        if (Array.isArray(r.items)) {
          return { ok: true, items: r.items, reelUser: r.user || r.owner || null };
        }
      }
    }
    return null;
  };

  if (!Array.isArray(obj)) {
    if (obj.xdt_api__v1__feed__reels_media && Array.isArray(obj.xdt_api__v1__feed__reels_media.reels_media)) {
      const list = obj.xdt_api__v1__feed__reels_media.reels_media;
      const matched = pickMatchingReel(list);
      if (matched) return matched;
      if (list.length === 0) return { ok: true, items: [], reelUser: null };
    }
    if (Array.isArray(obj.reels_media)) {
      const matched = pickMatchingReel(obj.reels_media);
      if (matched) return matched;
    }
    if (obj.reels && typeof obj.reels === 'object' && !Array.isArray(obj.reels)) {
      const values = Object.values(obj.reels);
      const matched = pickMatchingReel(values);
      if (matched) return matched;
    }

    for (const key of Object.keys(obj)) {
      const res = findReelsMediaInNestedJson(obj[key], userId, username, depth + 1);
      if (res) return res;
    }
    return null;
  }

  for (let i = 0; i < obj.length; i++) {
    const res = findReelsMediaInNestedJson(obj[i], userId, username, depth + 1);
    if (res) return res;
  }
  return null;
}

/**
 * Parse embedded <script type="application/json"> tags from raw HTML for stories data.
 */
function extractStoriesFromSsrHtml(html, userId, username) {
  if (!html || typeof html !== 'string') return null;
  const re = /<script[^>]*type=["']application\/json["'][^>]*>([\s\S]*?)<\/script>/gi;
  let match;
  let emptyConfirmed = false;
  while ((match = re.exec(html)) !== null) {
    const txt = match[1];
    if (!txt || (!txt.includes('reels_media') && !txt.includes('xdt_api__v1__feed__reels_media'))) {
      continue;
    }
    try {
      const parsed = JSON.parse(txt);
      const found = findReelsMediaInNestedJson(parsed, userId, username);
      if (found && found.ok) {
        if (found.items.length > 0) return found;
        emptyConfirmed = true;
      }
    } catch (_) {}
  }
  return emptyConfirmed ? { ok: true, items: [], reelUser: null } : null;
}

/**
 * Resolve an Instagram username to profile metadata and numeric user ID (`pk`)
 * via fast read-only endpoints (without loading any story viewer).
 */
async function resolveInstagramUserDirect(username, auth, cachedUserId = null) {
  const lowerUser = username.toLowerCase();

  // 1. Primary: web_profile_info REST API (try both www and i hosts)
  for (const host of ['www.instagram.com', 'i.instagram.com']) {
    try {
      const res = await igReadOnlyGet(
        `https://${host}/api/v1/users/web_profile_info/?username=${encodeURIComponent(username)}`,
        auth,
        username
      );

      if (res.status === 401) {
        throw new Error('Instagram session expired — please log in to Instagram again.');
      }

      if (res.ok) {
        const parsed = await readJsonSafe(res);
        if (parsed.ok && parsed.json) {
          if (parsed.json.require_login) {
            throw new Error('Instagram session expired — please log in to Instagram again.');
          }
          const user = parsed.json?.data?.user;
          if (user && (user.id || user.pk)) {
            const userId = String(user.id || user.pk);
            const isOwnAccount = Boolean(auth.dsUserId && String(auth.dsUserId) === userId);
            if (isExplicitlyUnfollowedPrivate(user, isOwnAccount)) {
              throw new Error(`@${username} is a private account that you do not follow. Follow them on Instagram first to track their stories.`);
            }
            return {
              igUserId: userId,
              username: user.username || username,
              fullName: user.full_name || username,
              biography: user.biography || '',
              profilePicUrl: user.profile_pic_url_hd || user.profile_pic_url || '',
              isPrivate: Boolean(user.is_private),
            };
          }
        }
      }
    } catch (err) {
      if (/private account|session expired/i.test(err.message)) throw err;
    }
  }

  // 2. Fallback: reels_tray (lists followed accounts with active stories)
  for (const host of ['www.instagram.com', 'i.instagram.com']) {
    try {
      const res = await igReadOnlyGet(`https://${host}/api/v1/feed/reels_tray/`, auth, username);
      if (res.ok) {
        const parsed = await readJsonSafe(res);
        const tray = Array.isArray(parsed.json?.tray) ? parsed.json.tray : [];
        const match = tray.find(
          (r) => r?.user?.username && r.user.username.toLowerCase() === lowerUser
        );
        if (match && match.user && (match.user.pk || match.user.id || match.id)) {
          const u = match.user;
          const userId = String(u.pk || u.id || match.id);
          return {
            igUserId: userId,
            username: u.username || username,
            fullName: u.full_name || username,
            biography: '',
            profilePicUrl: u.profile_pic_url || '',
            isPrivate: Boolean(u.is_private),
            trayItems: Array.isArray(match.items) && match.items.length > 0 ? match.items : null,
          };
        }
      }
    } catch (_) {}
  }

  // 3. Fallback: topsearch / users search APIs
  const searchUrls = [
    `https://www.instagram.com/api/v1/web/search/topsearch/?context=blended&query=${encodeURIComponent(username)}`,
    `https://www.instagram.com/web/search/topsearch/?context=blended&query=${encodeURIComponent(username)}`,
    `https://i.instagram.com/api/v1/users/search/?q=${encodeURIComponent(username)}`,
  ];
  for (const searchUrl of searchUrls) {
    try {
      const res = await igReadOnlyGet(searchUrl, auth, username);
      if (!res.ok) continue;
      const parsed = await readJsonSafe(res);
      const rawUsers = Array.isArray(parsed.json?.users) ? parsed.json.users : [];
      for (const entry of rawUsers) {
        const u = entry && (entry.user || entry);
        if (u && typeof u.username === 'string' && u.username.toLowerCase() === lowerUser && (u.pk || u.id)) {
          const userId = String(u.pk || u.id);
          const isOwnAccount = Boolean(auth.dsUserId && String(auth.dsUserId) === userId);
          if (isExplicitlyUnfollowedPrivate(u, isOwnAccount)) {
            throw new Error(`@${username} is a private account that you do not follow. Follow them on Instagram first to track their stories.`);
          }
          return {
            igUserId: userId,
            username: u.username || username,
            fullName: u.full_name || username,
            biography: '',
            profilePicUrl: u.profile_pic_url || '',
            isPrivate: Boolean(u.is_private),
          };
        }
      }
    } catch (err) {
      if (/private account/i.test(err.message)) throw err;
    }
  }

  // 4. Fallback: raw profile HTML GET (no JS execution) to extract numeric user ID
  try {
    const res = await igReadOnlyGet(
      `https://www.instagram.com/${encodeURIComponent(username)}/`,
      auth,
      username,
      { accept: 'text/html,application/xhtml+xml' }
    );
    if (res.ok) {
      const html = await res.text();
      const userId = extractUserIdFromProfileHtml(html, username);
      if (userId) {
        return {
          igUserId: userId,
          username,
          fullName: username,
          biography: '',
          profilePicUrl: '',
          isPrivate: false,
        };
      }
    }
  } catch (_) {}

  // 5. Cached numeric user ID from previous successful scrape
  if (cachedUserId && /^\d{5,}$/.test(String(cachedUserId))) {
    return {
      igUserId: String(cachedUserId),
      username,
      fullName: username,
      biography: '',
      profilePicUrl: '',
      isPrivate: false,
    };
  }

  return null;
}

/**
 * Pick the highest-resolution candidate from an array of { width, height, url }.
 */
function pickBestMediaUrl(candidates) {
  if (!Array.isArray(candidates) || candidates.length === 0) return '';
  let best = null;
  let bestScore = -1;
  for (const c of candidates) {
    const url = c && (c.url || c.src);
    if (!url || typeof url !== 'string') continue;
    const w = Number(c.width || c.config_width || 0);
    const h = Number(c.height || c.config_height || 0);
    const score = (w * h) || 0;
    if (!best || score > bestScore) {
      best = url;
      bestScore = score;
    }
  }
  return best || '';
}

function formatStoryTimestampLabel(tsSeconds) {
  const d = new Date(tsSeconds * 1000);
  if (Number.isNaN(d.getTime())) return '';
  try {
    return d.toLocaleString('en-US', {
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    });
  } catch (_) {
    return d.toISOString();
  }
}

/**
 * Normalize a raw Instagram Story item (from REST v1 `reels_media` / `reel_media`
 * or Polaris / GraphQL `xdt_api__v1__feed__reels_media`) into a clean story object.
 */
function normalizeStoryItem(item, username) {
  if (!item || typeof item !== 'object') return null;

  const rawId = item.pk || item.id;
  if (!rawId) return null;
  const storyPk = sanitizeStoryId(rawId);

  const isVideo = Boolean(
    item.media_type === 2 ||
    item.is_video === true ||
    (Array.isArray(item.video_versions) && item.video_versions.length > 0) ||
    (Array.isArray(item.video_resources) && item.video_resources.length > 0)
  );

  const imageUrl =
    pickBestMediaUrl(item.image_versions2?.candidates) ||
    item.display_url ||
    pickBestMediaUrl(item.display_resources) ||
    '';

  const videoUrl = isVideo
    ? (pickBestMediaUrl(item.video_versions) ||
       pickBestMediaUrl(item.video_resources) ||
       item.video_url ||
       '')
    : '';

  if (!imageUrl && !videoUrl) return null;

  const takenAtSec = Number(item.taken_at || item.taken_at_timestamp || 0);
  const expiringAtSec = Number(item.expiring_at || item.expiring_at_timestamp || (takenAtSec ? takenAtSec + 86400 : 0));
  const timestamp = takenAtSec > 0 ? new Date(takenAtSec * 1000).toISOString() : new Date().toISOString();
  const expiringAt = expiringAtSec > 0 ? new Date(expiringAtSec * 1000).toISOString() : null;

  const captionText =
    (typeof item.caption === 'string' ? item.caption : item.caption?.text) || '';
  const accessibilityCaption = typeof item.accessibility_caption === 'string'
    ? item.accessibility_caption
    : '';

  const storyLinks = [];
  const seenLinks = new Set();
  const addLink = (url, label) => {
    if (!url || typeof url !== 'string' || !/^https?:\/\//i.test(url.trim())) return;
    const cleanUrl = url.trim();
    if (seenLinks.has(cleanUrl)) return;
    seenLinks.add(cleanUrl);
    storyLinks.push({ url: cleanUrl, title: (label && String(label).trim()) || '' });
  };

  if (Array.isArray(item.story_link_stickers)) {
    for (const s of item.story_link_stickers) {
      const linkObj = s && s.story_link;
      if (linkObj && linkObj.url) {
        addLink(linkObj.url, linkObj.link_title || linkObj.display_url || '');
      }
    }
  }
  if (Array.isArray(item.story_cta)) {
    for (const cta of item.story_cta) {
      for (const l of (cta?.links || [])) {
        if (l && l.webUri) addLink(l.webUri, l.linkTitle || '');
      }
    }
  }
  if (typeof item.story_cta_url === 'string' && item.story_cta_url) {
    addLink(item.story_cta_url, '');
  }

  const locations = [];
  if (Array.isArray(item.story_locations)) {
    for (const loc of item.story_locations) {
      const name = loc?.location?.name;
      if (name && !locations.includes(name)) locations.push(name);
    }
  }
  const mentions = [];
  if (Array.isArray(item.reel_mentions)) {
    for (const m of item.reel_mentions) {
      const u = m?.user?.username;
      if (u && !mentions.includes(u)) mentions.push(u);
    }
  }
  const hashtags = [];
  if (Array.isArray(item.story_hashtags)) {
    for (const h of item.story_hashtags) {
      const name = h?.hashtag?.name;
      if (name && !hashtags.includes(name)) hashtags.push(name);
    }
  }
  let music = '';
  const musicAsset =
    item.story_music_stickers?.[0]?.music_asset_info ||
    item.music_metadata?.music_info?.music_asset_info ||
    null;
  if (musicAsset && (musicAsset.title || musicAsset.display_artist)) {
    music = [musicAsset.display_artist, musicAsset.title].filter(Boolean).join(' – ');
  }

  const stickers = (locations.length || mentions.length || hashtags.length || music)
    ? { locations, mentions, hashtags, music }
    : null;

  const videoDuration = isVideo && Number.isFinite(Number(item.video_duration))
    ? Math.round(Number(item.video_duration) * 10) / 10
    : null;

  const kindLabel = isVideo ? 'Video Story' : 'Photo Story';
  const timeLabel = takenAtSec > 0 ? formatStoryTimestampLabel(takenAtSec) : '';
  let title = '';
  if (captionText.trim()) {
    title = captionText.trim().slice(0, 120);
  } else if (storyLinks.length > 0 && storyLinks[0].title) {
    title = `${kindLabel}: ${storyLinks[0].title}${timeLabel ? ` (${timeLabel})` : ''}`;
  } else if (locations.length > 0) {
    title = `${kindLabel} at ${locations[0]}${timeLabel ? ` (${timeLabel})` : ''}`;
  } else {
    title = timeLabel ? `${kindLabel} by @${username} – ${timeLabel}` : `${kindLabel} by @${username}`;
  }

  return {
    id: storyPk,
    storyPk,
    username,
    isVideo,
    title,
    caption: captionText.trim(),
    accessibilityCaption,
    timestamp,
    expiringAt,
    videoDuration,
    imageUrl,
    videoUrl,
    permalink: `https://www.instagram.com/stories/${encodeURIComponent(username)}/${storyPk}/`,
    externalUrl: storyLinks.length > 0 ? storyLinks[0].url : null,
    storyLinks,
    stickers,
  };
}

/**
 * Extract story items from a reels_media / reel_media / Polaris GraphQL JSON payload.
 * Returns { ok: boolean, items: Array, reelUser: object | null }.
 */
function extractItemsFromReelPayload(json, userId, username = '') {
  if (!json || typeof json !== 'object') {
    return { ok: false, items: [], reelUser: null };
  }
  if (json.require_login || json.message === 'login_required') {
    throw new Error('Instagram session expired — please log in to Instagram again.');
  }

  // Shape 1: /api/v1/feed/reels_media/?reel_ids=<id>
  if (json.reels && typeof json.reels === 'object') {
    const reel = json.reels[String(userId)] || Object.values(json.reels)[0] || null;
    if (reel && Array.isArray(reel.items)) {
      return { ok: true, items: reel.items, reelUser: reel.user || null };
    }
    if (json.status === 'ok') {
      return { ok: true, items: [], reelUser: null };
    }
  }

  if (Array.isArray(json.reels_media)) {
    const reel = json.reels_media.find((r) => String(r?.id) === String(userId)) || json.reels_media[0] || null;
    if (reel && Array.isArray(reel.items)) {
      return { ok: true, items: reel.items, reelUser: reel.user || null };
    }
    if (json.status === 'ok') {
      return { ok: true, items: [], reelUser: null };
    }
  }

  // Shape 2: /api/v1/feed/user/<id>/reel_media/
  if (Array.isArray(json.items)) {
    return { ok: true, items: json.items, reelUser: json.user || null };
  }
  if (json.reel && Array.isArray(json.reel.items)) {
    return { ok: true, items: json.reel.items, reelUser: json.reel.user || null };
  }
  if (json.status === 'ok' && json.reel === null) {
    return { ok: true, items: [], reelUser: null };
  }

  // Shape 3: GraphQL /graphql/query/?query_hash=...
  if (json.data && Array.isArray(json.data.reels_media)) {
    const reel = json.data.reels_media.find((r) => String(r?.id) === String(userId)) || json.data.reels_media[0] || null;
    return {
      ok: true,
      items: (reel && Array.isArray(reel.items)) ? reel.items : [],
      reelUser: reel?.owner || reel?.user || null,
    };
  }

  // Shape 4: Polaris / XDT GraphQL response (data.xdt_api__v1__feed__reels_media)
  const xdtReels = json.data?.xdt_api__v1__feed__reels_media?.reels_media;
  if (Array.isArray(xdtReels)) {
    const reel = xdtReels.find((r) => String(r?.id) === String(userId)) || xdtReels[0] || null;
    return {
      ok: true,
      items: (reel && Array.isArray(reel.items)) ? reel.items : [],
      reelUser: reel?.user || reel?.owner || null,
    };
  }

  // Shape 5: Nested Polaris / Relay SSR object
  const nested = findReelsMediaInNestedJson(json, userId, username);
  if (nested && nested.ok) {
    return nested;
  }

  return { ok: false, items: [], reelUser: null };
}

/**
 * Strategy 1: Fetch active stories anonymously via direct read-only GET endpoints
 * (ZERO JS execution). Tries i.instagram.com & www.instagram.com REST endpoints
 * plus raw SSR HTML of /stories/<username>/.
 */
async function fetchActiveStoriesDirectApi(userId, username, auth) {
  const endpoints = [];
  if (userId) {
    endpoints.push(
      `https://i.instagram.com/api/v1/feed/reels_media/?reel_ids=${encodeURIComponent(userId)}`,
      `https://www.instagram.com/api/v1/feed/reels_media/?reel_ids=${encodeURIComponent(userId)}`,
      `https://i.instagram.com/api/v1/feed/user/${encodeURIComponent(userId)}/reel_media/`,
      `https://www.instagram.com/api/v1/feed/user/${encodeURIComponent(userId)}/reel_media/`,
      `https://www.instagram.com/graphql/query/?query_hash=${IG_STORIES_GRAPHQL_QUERY_HASH}&variables=${encodeURIComponent(JSON.stringify({
        reel_ids: [String(userId)],
        tag_names: [],
        location_ids: [],
        highlight_reel_ids: [],
        precomposed_overlay: false,
        show_story_viewer_list: false,
      }))}`
    );
  }

  for (const url of endpoints) {
    try {
      const res = await igReadOnlyGet(url, auth, username);
      if (res.status === 401) {
        throw new Error('Instagram session expired — please log in to Instagram again.');
      }
      if (!res.ok) continue;

      const parsed = await readJsonSafe(res);
      if (!parsed.ok || !parsed.json) continue;

      const extracted = extractItemsFromReelPayload(parsed.json, userId, username);
      if (extracted.ok) {
        return extracted;
      }
    } catch (err) {
      if (/session expired/i.test(err.message)) throw err;
    }
  }

  // Also try raw SSR HTML fetch of /stories/<username>/ (ZERO JS executed -> 100% impossible to mark seen)
  try {
    const res = await igReadOnlyGet(
      `https://www.instagram.com/stories/${encodeURIComponent(username)}/`,
      auth,
      username,
      { accept: 'text/html,application/xhtml+xml' }
    );
    if (res.ok) {
      const html = await res.text();
      const ssr = extractStoriesFromSsrHtml(html, userId, username);
      if (ssr && ssr.ok && ssr.items.length > 0) {
        return ssr;
      }
    }
  } catch (_) {}

  return { ok: false, items: [], reelUser: null };
}

/**
 * Strategy 2: Anonymous BrowserWindow with FAIL-CLOSED POST ALLOWLIST + CDP
 * passive network capture.
 *
 * Guarantees anonymity:
 *  - `anonymousStoryWebContentsIds.add(wcId)` is active BEFORE loadURL so
 *    `shouldBlockStorySeenRequest` cancels ALL WebSockets, ALL seen/telemetry
 *    URLs, and EVERY POST request that is not an explicitly allowlisted
 *    read-only Polaris `*Query` (PolarisStoriesV3SeenMutation is ALWAYS blocked!).
 *  - Passively captures Instagram's own live Polaris GraphQL story response via
 *    Chrome DevTools Protocol (`Network.getResponseBody`) and SSR JSON blobs so
 *    it keeps working even when Meta rotates GraphQL `doc_id`s.
 *  - Accurately detects when a followed/public user currently has 0 active stories
 *    (Instagram redirects `/stories/<username>/` -> `/<username>/`).
 */
async function fetchStoriesViaAllowlistedBrowser(username, auth, existingUserMeta = null) {
  const lowerUser = username.toLowerCase();
  const storiesUrl = `https://www.instagram.com/stories/${encodeURIComponent(username)}/`;

  const hidden = new BrowserWindow({
    width: 1280,
    height: 900,
    show: false,
    webPreferences: {
      contextIsolation: false,
      nodeIntegration: false,
      backgroundThrottling: false,
    },
  });

  const wcId = hidden.webContents.id;
  // Activate fail-closed seen-blocker BEFORE any network activity
  anonymousStoryWebContentsIds.add(wcId);
  hidden.webContents.setUserAgent(getRealisticUserAgent());

  // Passively collect GraphQL / REST responses via CDP Network domain
  const trackedRequests = new Map();
  const capturedPayloads = [];
  let debuggerAttached = false;

  try {
    hidden.webContents.debugger.attach('1.3');
    debuggerAttached = true;
    await hidden.webContents.debugger.sendCommand('Network.enable');

    hidden.webContents.debugger.on('message', async (_event, method, params) => {
      try {
        if (method === 'Network.responseReceived') {
          const url = String(params?.response?.url || '');
          const status = Number(params?.response?.status || 0);
          if (
            status >= 200 &&
            status < 300 &&
            /instagram\.com\/(?:(?:api\/)?graphql|api\/v1\/(?:feed\/|users\/))/i.test(url)
          ) {
            trackedRequests.set(params.requestId, url);
          }
        } else if (method === 'Network.loadingFinished') {
          const reqId = params?.requestId;
          if (!reqId || !trackedRequests.has(reqId)) return;
          const reqUrl = trackedRequests.get(reqId);
          trackedRequests.delete(reqId);
          if (!debuggerAttached || hidden.isDestroyed()) return;
          const bodyRes = await hidden.webContents.debugger
            .sendCommand('Network.getResponseBody', { requestId: reqId })
            .catch(() => null);
          if (!bodyRes || !bodyRes.body) return;
          const raw = bodyRes.base64Encoded
            ? Buffer.from(bodyRes.body, 'base64').toString('utf8')
            : bodyRes.body;
          // Instagram GraphQL sometimes prefixes JSON with `for (;;);` or newline-delimited chunks
          const chunks = raw.split(/\r?\n/).map((line) => line.replace(/^for\s*\(;;\);/, '').trim()).filter(Boolean);
          for (const chunk of chunks) {
            if (!chunk.startsWith('{')) continue;
            try {
              const json = JSON.parse(chunk);
              capturedPayloads.push({ url: reqUrl, json });
            } catch (_) {}
          }
        }
      } catch (_) {}
    });
  } catch (err) {
    console.warn('[IG Stories] CDP Network capture unavailable:', err.message);
  }

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  const tryExtractFromCaptured = (targetUserId) => {
    let foundEmpty = false;
    let foundUser = null;
    for (const entry of capturedPayloads) {
      if (!foundUser) {
        const u = findUserObjectInJson(entry.json, lowerUser);
        if (u) foundUser = u;
      }
      const res = extractItemsFromReelPayload(entry.json, targetUserId, username);
      if (res.ok) {
        if (res.items.length > 0) return { reel: res, userObj: foundUser };
        foundEmpty = true;
      }
    }
    return {
      reel: foundEmpty ? { ok: true, items: [], reelUser: null } : { ok: false, items: [], reelUser: null },
      userObj: foundUser,
    };
  };

  try {
    await new Promise((resolve, reject) => {
      let done = false;
      const finish = (err) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        if (err) reject(err);
        else resolve();
      };
      const timer = setTimeout(() => finish(new Error('Timed out loading Instagram stories context')), 40000);
      hidden.webContents.once('did-finish-load', () => finish(null));
      hidden.webContents.once('did-fail-load', (_e, code, desc, _url, isMainFrame) => {
        if (isMainFrame === false) return;
        if (code === -3 || code === -2 || code === -30) return;
        finish(new Error(`Failed to load Instagram stories page: ${desc} (${code})`));
      });
      hidden.loadURL(storiesUrl).catch((err) => {
        if (err && (err.code === 'ERR_ABORTED' || err.errno === -3)) return;
        finish(err);
      });
    });

    // Wait briefly for Polaris hydration & initial read-only GraphQL query
    await sleep(3000);
    if (hidden.isDestroyed()) {
      throw new Error('Scraper window closed unexpectedly');
    }

    // If Instagram shows the "View story" interstitial button on /stories/<user>/ and
    // hasn't fetched reels_media yet, click it safely (our POST allowlist blocks all SeenMutations!)
    let currentCapture = tryExtractFromCaptured(existingUserMeta?.igUserId || '');
    if (currentCapture.reel.items.length === 0) {
      const clickedInterstitial = await hidden.webContents.executeJavaScript(`
        (function() {
          if (!/\\/stories\\//i.test(window.location.pathname || '')) return false;
          var btns = Array.from(document.querySelectorAll('button, [role="button"]'));
          var viewBtn = btns.find(function(b) {
            var t = (b.innerText || b.textContent || '').trim();
            return /^view\\s+story$/i.test(t) || /^continue\\s+as\\s+/i.test(t);
          });
          if (viewBtn) {
            viewBtn.click();
            return true;
          }
          return false;
        })();
      `).catch(() => false);

      if (clickedInterstitial) {
        await sleep(3000);
        if (hidden.isDestroyed()) throw new Error('Scraper window closed unexpectedly');
      }
    }

    // Inspect the rendered DOM, final URL, and embedded SSR JSON scripts
    const domSnapshot = await hidden.webContents.executeJavaScript(`
      (function() {
        var targetLower = ${JSON.stringify(lowerUser)};
        var currentUrl = window.location.href || '';
        var pathname = window.location.pathname || '';
        var bodyText = (document.body && document.body.innerText) ? document.body.innerText : '';
        var ogTitle = (document.querySelector('meta[property="og:title"]') || {}).content || '';
        var ogDesc = (document.querySelector('meta[property="og:description"], meta[name="description"]') || {}).content || '';
        var ogImage = (document.querySelector('meta[property="og:image"]') || {}).content || '';

        var loginRequired = /\\/accounts\\/login/i.test(pathname);
        var pageUnavailable = /Sorry,\\s*this\\s*page\\s*isn't\\s*available/i.test(bodyText)
          || /Profile\\s*isn't\\s*available/i.test(bodyText);
        var accountPrivateUnfollowed = /This\\s+account\\s+is\\s+private/i.test(bodyText)
          && /Follow\\s+to\\s+see\\s+their\\s+photos\\s+and\\s+videos/i.test(bodyText);

        var storyBlobs = [];
        var userBlobs = [];
        try {
          var scripts = document.querySelectorAll('script[type="application/json"]');
          scripts.forEach(function(s) {
            var txt = s.textContent || '';
            if (txt.includes('reels_media') || txt.includes('xdt_api__v1__feed__reels_media')) {
              try { storyBlobs.push(JSON.parse(txt)); } catch (_) {}
            } else if (
              txt.toLowerCase().includes(targetLower) ||
              txt.includes('profilePage_') ||
              txt.includes('"profile_id"') ||
              txt.includes('"target_id"')
            ) {
              try { userBlobs.push(JSON.parse(txt)); } catch (_) {}
            }
          });
        } catch (_) {}

        var htmlUserId = '';
        try {
          var fullHtml = document.documentElement ? document.documentElement.innerHTML : '';
          var escapedUser = ${JSON.stringify(lowerUser.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))};
          var nearBefore = new RegExp('"(?:id|pk)"\\\\s*:\\\\s*"?(\\\\d{5,})"?[^\\\\n{}]{0,300}"username"\\\\s*:\\\\s*"' + escapedUser + '"', 'i');
          var nearAfter = new RegExp('"username"\\\\s*:\\\\s*"' + escapedUser + '"[^\\\\n{}]{0,300}"(?:id|pk)"\\\\s*:\\\\s*"?(\\\\d{5,})"?', 'i');
          var m = fullHtml.match(/"profilePage_(\\d{5,})"/)
            || fullHtml.match(/"profile_id"\\s*:\\s*"?(\\d{5,})"?/)
            || fullHtml.match(/"target_id"\\s*:\\s*"?(\\d{5,})"?/)
            || fullHtml.match(/"props":\\{"id":"(\\d{5,})"/)
            || fullHtml.match(nearBefore)
            || fullHtml.match(nearAfter);
          if (m && m[1]) htmlUserId = m[1];
        } catch (_) {}

        return {
          currentUrl: currentUrl,
          pathname: pathname,
          loginRequired: loginRequired,
          pageUnavailable: pageUnavailable,
          accountPrivateUnfollowed: accountPrivateUnfollowed,
          ogTitle: ogTitle,
          ogDesc: ogDesc,
          ogImage: ogImage,
          storyBlobs: storyBlobs,
          userBlobs: userBlobs,
          htmlUserId: htmlUserId
        };
      })();
    `);

    if (domSnapshot?.loginRequired) {
      throw new Error('Instagram session expired — please log in to Instagram again.');
    }
    if (domSnapshot?.pageUnavailable) {
      throw new Error(`Instagram user @${username} not found.`);
    }
    if (domSnapshot?.accountPrivateUnfollowed) {
      throw new Error(`@${username} is a private account that you do not follow. Follow them on Instagram first to track their stories.`);
    }

    // Resolve user metadata from existingUserMeta, CDP captures, or DOM JSON blobs
    currentCapture = tryExtractFromCaptured(existingUserMeta?.igUserId || domSnapshot?.htmlUserId || '');
    const rawUserObj =
      currentCapture.userObj ||
      findUserObjectInJson(domSnapshot?.storyBlobs, lowerUser) ||
      findUserObjectInJson(domSnapshot?.userBlobs, lowerUser) ||
      null;

    const resolvedId = String(
      existingUserMeta?.igUserId ||
      rawUserObj?.id ||
      rawUserObj?.pk ||
      domSnapshot?.htmlUserId ||
      ''
    );

    const isOwnAccount = Boolean(auth.dsUserId && resolvedId && String(auth.dsUserId) === resolvedId);
    if (rawUserObj && isExplicitlyUnfollowedPrivate(rawUserObj, isOwnAccount)) {
      throw new Error(`@${username} is a private account that you do not follow. Follow them on Instagram first to track their stories.`);
    }

    let fullName = existingUserMeta?.fullName || rawUserObj?.full_name || username;
    if (fullName === username && domSnapshot?.ogTitle) {
      const nameMatch = domSnapshot.ogTitle.match(/^(.+?)(?:\s*\(@)/);
      if (nameMatch) fullName = nameMatch[1].trim();
    }

    const userMeta = {
      igUserId: resolvedId || null,
      username: rawUserObj?.username || existingUserMeta?.username || username,
      fullName,
      biography: existingUserMeta?.biography || rawUserObj?.biography || domSnapshot?.ogDesc || '',
      profilePicUrl: existingUserMeta?.profilePicUrl || rawUserObj?.profile_pic_url_hd || rawUserObj?.profile_pic_url || domSnapshot?.ogImage || '',
      isPrivate: Boolean(rawUserObj?.is_private ?? existingUserMeta?.isPrivate),
    };

    // 1. Check CDP-captured GraphQL/REST payloads
    let reelResult = tryExtractFromCaptured(userMeta.igUserId || '').reel;

    // 2. Check embedded SSR story JSON blobs in the DOM
    if (!reelResult.ok || reelResult.items.length === 0) {
      const domReel = findReelsMediaInNestedJson(domSnapshot?.storyBlobs, userMeta.igUserId, username);
      if (domReel && domReel.ok && (domReel.items.length > 0 || !reelResult.ok)) {
        reelResult = domReel;
      }
    }

    // 3. Check if Instagram redirected /stories/<username>/ -> /<username>/ (which
    //    is Instagram's exact behavior when an accessible user has 0 active stories!)
    if (!reelResult.ok) {
      const cleanPath = String(domSnapshot?.pathname || '').replace(/^\/+|\/+$/g, '').toLowerCase();
      if (cleanPath === lowerUser || cleanPath === '') {
        console.log(`[IG Stories] @${username} redirected from /stories/ to /${cleanPath} — 0 active stories right now`);
        reelResult = { ok: true, items: [], reelUser: rawUserObj };
      }
    }

    // 4. Last in-page read-only REST check if we have a numeric userId and still need confirmation
    if (!reelResult.ok && userMeta.igUserId && !hidden.isDestroyed()) {
      const restRes = await hidden.webContents.executeJavaScript(`
        (async function() {
          try {
            var userId = ${JSON.stringify(userMeta.igUserId)};
            var csrfMatch = document.cookie.match(/(?:^|;\\s*)csrftoken=([^;]+)/);
            var csrf = csrfMatch ? decodeURIComponent(csrfMatch[1]) : '';
            var claim = '0';
            try { claim = sessionStorage.getItem('www-claim-v2') || '0'; } catch (_) {}
            var headers = {
              'x-ig-app-id': '${IG_WEB_APP_ID}',
              'x-asbd-id': '${IG_ASBD_ID}',
              'x-ig-www-claim': claim,
              'x-requested-with': 'XMLHttpRequest',
              'x-csrftoken': csrf
            };
            var urls = [
              '/api/v1/feed/reels_media/?reel_ids=' + encodeURIComponent(userId),
              '/api/v1/feed/user/' + encodeURIComponent(userId) + '/reel_media/'
            ];
            for (var i = 0; i < urls.length; i++) {
              try {
                var r = await fetch(urls[i], { method: 'GET', credentials: 'include', headers: headers });
                if (r.ok) {
                  var j = await r.json();
                  if (j) return { ok: true, json: j };
                }
              } catch (_) {}
            }
          } catch (_) {}
          return { ok: false, json: null };
        })();
      `).catch(() => ({ ok: false, json: null }));

      if (restRes && restRes.json) {
        const extracted = extractItemsFromReelPayload(restRes.json, userMeta.igUserId, username);
        if (extracted.ok) reelResult = extracted;
      }
    }

    return { userMeta, reelResult };
  } finally {
    if (debuggerAttached && !hidden.isDestroyed()) {
      try { hidden.webContents.debugger.detach(); } catch (_) {}
    }
    anonymousStoryWebContentsIds.delete(wcId);
    if (!hidden.isDestroyed()) hidden.destroy();
  }
}

/**
 * Scrape Instagram Stories anonymously (WITHOUT marking them as seen),
 * download & archive story images/videos locally for the configured retention
 * period (default 7 days), and prune expired local media.
 *
 * @param {string} username
 * @param {object} [options]
 * @param {object} [options.store] - electron-store instance
 * @param {string|null} [options.cachedUserId] - previously resolved numeric IG user ID
 */
async function scrapeInstagramStories(username, { store = null, cachedUserId = null } = {}) {
  const cleanUsername = normalizeInstagramUsername(username);
  if (!cleanUsername) {
    throw new Error('Instagram username is required for stories.');
  }

  const auth = await getInstagramAuthContext();
  if (!auth.loggedIn) {
    throw new Error('Please log in to Instagram first to fetch stories.');
  }

  // Step 1: Try fast read-only direct API resolution & story fetch (zero JS)
  let userMeta = await resolveInstagramUserDirect(cleanUsername, auth, cachedUserId);
  let reelResult = { ok: false, items: [], reelUser: null };

  if (userMeta && userMeta.igUserId) {
    reelResult = await fetchActiveStoriesDirectApi(userMeta.igUserId, userMeta.username, auth);
    if (!reelResult.ok && Array.isArray(userMeta.trayItems)) {
      reelResult = { ok: true, items: userMeta.trayItems, reelUser: null };
    }
  }

  // Step 2: If direct API didn't yield an authoritative story response, run the
  // fail-closed allowlisted BrowserWindow + CDP passive capture
  if (!userMeta || !reelResult.ok) {
    console.log(`[IG Stories] Using anonymous allowlisted Polaris capture for @${cleanUsername}...`);
    const browserRes = await fetchStoriesViaAllowlistedBrowser(cleanUsername, auth, userMeta);
    userMeta = browserRes.userMeta;
    reelResult = browserRes.reelResult;
  }

  if (!reelResult.ok) {
    throw new Error(
      `Could not fetch stories for @${userMeta?.username || cleanUsername}. Make sure your Instagram session is active and you have access to this account.`
    );
  }

  if (reelResult.reelUser) {
    if (reelResult.reelUser.full_name && userMeta.fullName === userMeta.username) {
      userMeta.fullName = reelResult.reelUser.full_name;
    }
    if (reelResult.reelUser.profile_pic_url && !userMeta.profilePicUrl) {
      userMeta.profilePicUrl = reelResult.reelUser.profile_pic_url;
    }
    if (!userMeta.igUserId && (reelResult.reelUser.pk || reelResult.reelUser.id)) {
      userMeta.igUserId = String(reelResult.reelUser.pk || reelResult.reelUser.id);
    }
  }

  // Step 3: Normalize active story items
  const activeStories = [];
  for (const rawItem of (reelResult.items || [])) {
    const normalized = normalizeStoryItem(rawItem, userMeta.username);
    if (normalized) activeStories.push(normalized);
  }

  // Step 4: Download new story media locally, merge with locally retained stories,
  // and remove any media older than the retention window (default 7 days).
  const synced = await syncUserStories(userMeta.username, userMeta, activeStories, store);

  if (synced.deletedFiles > 0) {
    console.log(
      `[IG Stories] Pruned ${synced.deletedFiles} expired media file(s) (${Math.round(synced.freedBytes / 1024)} KB) for @${userMeta.username}`
    );
  }

  console.log(
    `[IG Stories] @${userMeta.username}: ${activeStories.length} active story(ies), ${synced.posts.length} retained in feed`
  );

  return {
    username: userMeta.username,
    igUserId: userMeta.igUserId || null,
    fullName: userMeta.fullName || userMeta.username,
    biography: userMeta.biography || `Instagram Stories from @${userMeta.username}`,
    profilePicUrl: userMeta.profilePicUrl || '',
    activeStoryCount: activeStories.length,
    posts: synced.posts,
  };
}

module.exports = {
  scrapeInstagramStories,
  parseInstagramStoriesInput,
  normalizeInstagramUsername,
  installAnonymousStoryBlocker,
  shouldBlockStorySeenRequest,
  normalizeStoryItem,
  extractItemsFromReelPayload,
  findReelsMediaInNestedJson,
  extractStoriesFromSsrHtml,
  extractUserIdFromProfileHtml,
  findUserObjectInJson,
  isExplicitlyUnfollowedPrivate,
  FORBIDDEN_SEEN_URL_RE,
  FORBIDDEN_SEEN_BODY_RE,
  ALLOWED_READONLY_GRAPHQL_FRIENDLY_RE,
  anonymousStoryWebContentsIds,
};
