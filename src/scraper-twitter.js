const { BrowserWindow } = require('electron');
const { getRealisticUserAgent } = require('./user-agent');

/**
 * Normalize a Twitter/X username or profile URL down to a clean handle.
 * Handles inputs like "exampleuser", "@exampleuser",
 * "https://x.com/exampleuser", or "https://x.com/exampleuser/all".
 */
function normalizeTwitterUsername(username) {
  return String(username || '')
    .trim()
    .replace(/^@+/, '')
    .replace(/^(?:https?:\/\/)?(?:(?:www|mobile)\.)?(?:x|twitter)\.com\//i, '')
    .split(/[/?#]/)[0]
    .trim();
}

/**
 * Build the canonical Twitter/X profile URL that shows all posts,
 * replies, and reposts in a single unified timeline.
 */
function getTwitterProfileUrl(username) {
  const cleanUsername = normalizeTwitterUsername(username);
  return `https://x.com/${cleanUsername}/all`;
}

/**
 * Scrape a Twitter/X profile using a hidden Electron BrowserWindow.
 * Works the same way as the Instagram scraper — loads the real page in
 * Chromium with the user's authenticated session, waits for JS to render,
 * then extracts tweets from the DOM and any embedded JSON.
 */
async function scrapeTwitterProfile(username) {
  const cleanUsername = normalizeTwitterUsername(username);
  if (!cleanUsername) {
    throw new Error('Invalid Twitter/X username');
  }
  const profileUrl = getTwitterProfileUrl(cleanUsername);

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

  hidden.webContents.setUserAgent(getRealisticUserAgent());

  try {
    const result = await loadAndExtract(hidden, profileUrl, cleanUsername);
    return result;
  } finally {
    if (!hidden.isDestroyed()) hidden.destroy();
  }
}

const TWITTER_EXTRACT_SCRIPT = `
  (function() {
    try {
      // ── Extract tweets from the timeline (/all includes posts, replies, and reposts) ──
      // Twitter renders tweets as article elements
      var articles = document.querySelectorAll('article[data-testid="tweet"]');
      var tweets = [];
      var seen = new Set();

      articles.forEach(function(article) {
        try {
          // Find the tweet link (contains /status/)
          // Prefer the timestamp anchor so quoted tweets don't shadow the main tweet's link
          var timeEl = article.querySelector('time');
          var tweetLink = null;
          if (timeEl) {
            var timeAnchor = timeEl.closest('a[href*="/status/"]');
            if (timeAnchor) {
              var timeHref = timeAnchor.getAttribute('href');
              if (timeHref && timeHref.match(/\\/status\\/\\d+$/)) {
                tweetLink = timeHref;
              }
            }
          }
          if (!tweetLink) {
            var linkEls = article.querySelectorAll('a[href*="/status/"]');
            for (var i = 0; i < linkEls.length; i++) {
              var href = linkEls[i].getAttribute('href');
              if (href && href.match(/\\/status\\/\\d+$/)) {
                tweetLink = href;
                break;
              }
            }
          }

          if (!tweetLink) return;

          var statusMatch = tweetLink.match(/\\/status\\/(\\d+)/);
          if (!statusMatch) return;
          var tweetId = statusMatch[1];

          if (seen.has(tweetId)) return;
          seen.add(tweetId);

          // Get tweet text
          var textEl = article.querySelector('[data-testid="tweetText"]');
          var tweetText = textEl ? textEl.innerText : '';

          // Get timestamp
          var timestamp = timeEl ? timeEl.getAttribute('datetime') : null;

          // Get images
          var images = [];
          var imgEls = article.querySelectorAll('[data-testid="tweetPhoto"] img');
          imgEls.forEach(function(img) {
            if (img.src && !img.src.includes('emoji')) {
              images.push(img.src);
            }
          });

          // Get video indicator
          var hasVideo = article.querySelector('[data-testid="videoPlayer"]') !== null;

          // Get metrics (supports commas and K/M suffixes)
          function parseMetricCount(raw) {
            if (!raw) return 0;
            var s = String(raw).replace(/,/g, '').trim().toLowerCase();
            if (s.endsWith('k')) return Math.round(parseFloat(s) * 1000);
            if (s.endsWith('m')) return Math.round(parseFloat(s) * 1000000);
            return parseInt(s, 10) || 0;
          }
          var likes = 0;
          var retweets = 0;
          var replies = 0;
          var metricGroups = article.querySelectorAll('[role="group"] button');
          metricGroups.forEach(function(btn) {
            var label = btn.getAttribute('aria-label') || '';
            var replyMatch = label.match(/([\\d,.]+[kKmM]?)\\s*repl/i);
            var rtMatch = label.match(/([\\d,.]+[kKmM]?)\\s*re(?:post|tweet)/i);
            var likeMatch = label.match(/([\\d,.]+[kKmM]?)\\s*like/i);
            if (replyMatch) replies = parseMetricCount(replyMatch[1]);
            if (rtMatch) retweets = parseMetricCount(rtMatch[1]);
            if (likeMatch) likes = parseMetricCount(likeMatch[1]);
          });

          var fullPermalink = /^https?:\\/\\//i.test(tweetLink)
            ? tweetLink
            : 'https://x.com' + (tweetLink.startsWith('/') ? '' : '/') + tweetLink;

          tweets.push({
            id: tweetId,
            text: tweetText,
            timestamp: timestamp,
            images: images,
            hasVideo: hasVideo,
            likes: likes,
            retweets: retweets,
            replies: replies,
            permalink: fullPermalink,
          });
        } catch(_) {}
      });

      // ── Profile info ──
      var ogTitle = '';
      var ogDesc = '';
      var ogImage = '';
      var el;
      el = document.querySelector('meta[property="og:title"]');
      if (el) ogTitle = el.content || '';
      el = document.querySelector('meta[property="og:description"], meta[name="description"]');
      if (el) ogDesc = el.content || '';
      el = document.querySelector('meta[property="og:image"]');
      if (el) ogImage = el.content || '';

      // Try to get display name from the page header
      var headerName = '';
      var headerEl = document.querySelector('[data-testid="UserName"]');
      if (headerEl) {
        var nameSpans = headerEl.querySelectorAll('span');
        if (nameSpans.length > 0) headerName = nameSpans[0].innerText;
      }
      // Fallback: page title
      if (!headerName) {
        var titleMatch = document.title.match(/^(.+?)\\s*[\\(\\/@]/);
        if (titleMatch) headerName = titleMatch[1].trim();
      }

      // Try profile avatar
      var avatarEl = document.querySelector('img[alt="Opens profile photo"]');
      var avatarUrl = avatarEl ? avatarEl.src : ogImage;

      return {
        tweets: tweets,
        ogTitle: ogTitle || headerName,
        ogDesc: ogDesc,
        ogImage: avatarUrl || ogImage,
        headerName: headerName,
      };
    } catch(e) {
      return { error: e.message, tweets: [] };
    }
  })();
`;

function loadAndExtract(win, profileUrl, username) {
  return new Promise((resolve, reject) => {
    let handled = false;
    let settled = false;
    const finish = (err, value) => {
      if (settled) return;
      settled = true;
      handled = true;
      clearTimeout(timeout);
      if (err) reject(err);
      else resolve(value);
    };

    const timeout = setTimeout(() => {
      finish(new Error(`Timed out loading @${username}'s Twitter profile`));
    }, 35000);

    win.webContents.on('did-finish-load', async () => {
      if (handled) return;
      handled = true;
      // Twitter/X is very JS-heavy; give extra time for tweets to render
      await sleep(5000);
      if (settled || win.isDestroyed()) return;

      try {
        let data = await win.webContents.executeJavaScript(TWITTER_EXTRACT_SCRIPT);
        if (settled || win.isDestroyed()) return;

        // If no tweets found, scroll and retry with full extraction
        if (!data.tweets || data.tweets.length === 0) {
          await win.webContents.executeJavaScript('window.scrollTo(0, 800)');
          await sleep(3000);
          if (settled || win.isDestroyed()) return;

          const retryData = await win.webContents.executeJavaScript(TWITTER_EXTRACT_SCRIPT);
          if (settled) return;

          if (retryData && retryData.tweets && retryData.tweets.length > 0) {
            data = {
              ...data,
              ...retryData,
              ogTitle: retryData.ogTitle || data.ogTitle,
              ogDesc: retryData.ogDesc || data.ogDesc,
              ogImage: retryData.ogImage || data.ogImage,
              headerName: retryData.headerName || data.headerName,
            };
          }
        }

        const profileData = buildTwitterProfile(username, data);
        finish(null, profileData);
      } catch (err) {
        finish(new Error(`Failed to extract Twitter data for @${username}: ${err.message}`));
      }
    });

    win.webContents.on('did-fail-load', (_e, code, desc, _url, isMainFrame) => {
      // Ignore subframes and non-critical navigation codes
      if (isMainFrame === false) return;
      if (code === -3 || code === -2 || code === -30 || code === 'ERR_ABORTED' || code === 'ERR_FAILED' || code === 'ERR_BLOCKED_BY_CSP') return;
      if (handled) return;
      finish(new Error(`Failed to load @${username}'s Twitter profile: ${desc} (${code})`));
    });

    win.loadURL(profileUrl).catch((err) => {
      if (err && (err.code === 'ERR_ABORTED' || err.errno === -3 || err.code === 'ERR_FAILED' || err.errno === -2 || err.code === 'ERR_BLOCKED_BY_CSP' || err.errno === -30)) return;
      if (!handled) {
        finish(err);
      }
    });
  });
}

function buildTwitterProfile(username, data) {
  let fullName = username;
  if (data.headerName) {
    fullName = data.headerName;
  } else if (data.ogTitle) {
    const m = data.ogTitle.match(/^(.+?)\s*[\(\/@]/);
    fullName = m ? m[1].trim() : data.ogTitle;
  }

  const posts = [];
  for (const tweet of (data.tweets || []).slice(0, 20)) {
    const caption = tweet.text || '';

    posts.push({
      id: tweet.id,
      shortcode: tweet.id,
      caption,
      timestamp: tweet.timestamp || new Date().toISOString(),
      timestampEstimated: !tweet.timestamp,
      imageUrl: tweet.images && tweet.images.length > 0 ? tweet.images[0] : '',
      images: tweet.images || [],
      isVideo: tweet.hasVideo || false,
      videoUrl: null,
      likes: tweet.likes || 0,
      comments: tweet.replies || 0,
      retweets: tweet.retweets || 0,
      permalink: tweet.permalink || `https://x.com/${username}/status/${tweet.id}`,
    });
  }

  return {
    username,
    fullName,
    biography: data.ogDesc || '',
    profilePicUrl: data.ogImage || '',
    posts,
  };
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

module.exports = { scrapeTwitterProfile, getTwitterProfileUrl, normalizeTwitterUsername };
