const { BrowserWindow } = require('electron');
const { getRealisticUserAgent } = require('./user-agent');

/**
 * Scrape a LinkedIn profile/company page using a hidden Electron BrowserWindow.
 * Works the same way as the other scrapers — loads the real page in
 * Chromium with the user's authenticated session, waits for JS to render,
 * then extracts posts from the DOM.
 */
async function scrapeLinkedInProfile(username) {
  // Support both company pages and personal profiles
  const isCompany = username.startsWith('company/') || username.startsWith('showcase/') || username.startsWith('school/');
  const profileUrl = `https://www.linkedin.com/${isCompany ? username : `in/${username}`}/recent-activity/all/`;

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
    const result = await loadAndExtract(hidden, profileUrl, username, isCompany);
    return result;
  } finally {
    if (!hidden.isDestroyed()) hidden.destroy();
  }
}

const LINKEDIN_EXTRACT_SCRIPT = `
  (function() {
    try {
      var posts = [];
      var seen = new Set();

      var postEls = document.querySelectorAll(
        '.feed-shared-update-v2, .occludable-update, ' +
        '[data-urn*="urn:li:activity"], [data-urn*="urn:li:ugcPost"], [data-urn*="urn:li:share"]'
      );

      for (var i = 0; i < postEls.length && posts.length < 20; i++) {
        try {
          var postEl = postEls[i];

          // ── Find the REAL permalink ──
          var permalink = '';
          var postUniqueId = '';

          // Strategy 1: Timestamp link — the <a> that wraps or is near <time>
          var timeEl = postEl.querySelector('time');
          if (timeEl) {
            var timeLink = timeEl.closest('a');
            if (!timeLink) {
              var timeParent = timeEl.parentElement;
              if (timeParent) timeLink = timeParent.closest('a') || timeParent.querySelector('a');
            }
            if (timeLink) {
              var timeLinkHref = timeLink.href || '';
              if (timeLinkHref.includes('/feed/update/')) {
                permalink = timeLinkHref;
                var urnFromTime = timeLinkHref.match(/\\/feed\\/update\\/(urn:li:[a-zA-Z]+:\\d+)/);
                if (urnFromTime) postUniqueId = urnFromTime[1];
              } else if (timeLinkHref.includes('/posts/')) {
                permalink = timeLinkHref;
                var actFromTime = timeLinkHref.match(/activity[:-](\\d+)/);
                if (actFromTime) postUniqueId = 'urn:li:activity:' + actFromTime[1];
              }
            }
          }

          // Strategy 2: CSS selector for <a> with /feed/update/ in href attribute
          if (!permalink) {
            var updateLinks = postEl.querySelectorAll('a[href*="/feed/update/"]');
            for (var a = 0; a < updateLinks.length; a++) {
              var href = updateLinks[a].href || '';
              var m = href.match(/\\/feed\\/update\\/(urn:li:[a-zA-Z]+:\\d+)/);
              if (m) {
                permalink = href.split('?')[0];
                postUniqueId = m[1];
                break;
              }
            }
          }

          // Strategy 3: Single pass over all <a> elements for LinkedIn post URL patterns
          if (!permalink) {
            var allPostLinks = postEl.querySelectorAll('a');
            var fallbackPostLink = '';
            var fallbackPostId = '';
            for (var al = 0; al < allPostLinks.length; al++) {
              var aHref = allPostLinks[al].href || '';
              if (!aHref) continue;
              var feedM = aHref.match(/linkedin\\.com\\/feed\\/update\\/(urn:li:[a-zA-Z]+:\\d+)/);
              if (feedM) {
                permalink = aHref.split('?')[0];
                postUniqueId = feedM[1];
                break;
              }
              if (!fallbackPostLink && aHref.includes('/posts/') && aHref.includes('linkedin.com')) {
                fallbackPostLink = aHref.split('?')[0];
                var actFromLink = aHref.match(/activity[:-](\\d+)/);
                if (actFromLink) fallbackPostId = 'urn:li:activity:' + actFromLink[1];
              }
            }
            if (!permalink && fallbackPostLink) {
              permalink = fallbackPostLink;
              if (fallbackPostId) postUniqueId = fallbackPostId;
            }
          }

          // Strategy 4: data-urn attribute on the container or ancestors
          if (!postUniqueId) {
            var urnEl = postEl.closest('[data-urn]') || postEl;
            var urn = urnEl.getAttribute('data-urn') || postEl.getAttribute('data-urn') || '';
            var urnMatch = urn.match(/(urn:li:[a-zA-Z]+:\\d+)/);
            if (urnMatch) {
              postUniqueId = urnMatch[1];
              if (!permalink) {
                permalink = 'https://www.linkedin.com/feed/update/' + postUniqueId + '/';
              }
            }
          }

          // Strategy 5: data-id attribute
          if (!postUniqueId) {
            var dataId = postEl.getAttribute('data-id') || '';
            var m4 = dataId.match(/(\\d{10,})/);
            if (m4) postUniqueId = m4[1];
          }

          // ── Post text ──
          var textContent = '';
          var textEl2 = postEl.querySelector(
            '.feed-shared-text, .feed-shared-update-v2__description, ' +
            '.update-components-text, [data-test-id="main-feed-activity-card__commentary"]'
          );
          if (textEl2) {
            textContent = textEl2.innerText.trim();
          }
          if (!textContent) {
            var spanEls = postEl.querySelectorAll('.break-words span[dir="ltr"], span.break-words');
            for (var s = 0; s < spanEls.length; s++) {
              var txt = spanEls[s].innerText.trim();
              if (txt.length > textContent.length) textContent = txt;
            }
          }

          // Last resort: content-based ID so nested wrappers don't duplicate
          if (!postUniqueId) {
            postUniqueId = permalink || ('li-' + simpleHash(textContent.substring(0, 120) || String(i)));
          }

          // Ensure permalink is absolute
          if (permalink && !permalink.startsWith('http')) {
            permalink = 'https://www.linkedin.com' + (permalink.startsWith('/') ? '' : '/') + permalink;
          }
          if (permalink) {
            permalink = permalink.split('?')[0];
            if (!permalink.endsWith('/')) permalink += '/';
          }

          if (seen.has(postUniqueId)) continue;
          seen.add(postUniqueId);

          // ── Timestamp ──
          var timestamp = null;
          if (timeEl) {
            timestamp = timeEl.getAttribute('datetime') || null;
          }
          if (!timestamp) {
            var timeSpans = postEl.querySelectorAll(
              '.feed-shared-actor__sub-description span, ' +
              '.update-components-actor__sub-description span, ' +
              'a[href*="/feed/update/"] span'
            );
            for (var t = 0; t < timeSpans.length; t++) {
              var timeText = timeSpans[t].innerText.trim();
              if (timeText.match(/^\\d+\\s*(?:mo|yr|m|h|d|w|y)$|^\\d+\\s*(?:minute|hour|day|week|month|year)s?/i)) {
                timestamp = approximateTimeFromRelative(timeText);
                break;
              }
            }
          }

          // ── Images ──
          var images = [];
          var imgEls = postEl.querySelectorAll(
            '.feed-shared-image img, .update-components-image img, ' +
            '.ivm-image-view-model img, .feed-shared-article img'
          );
          for (var j = 0; j < imgEls.length; j++) {
            var src = imgEls[j].src || imgEls[j].getAttribute('data-delayed-url') || '';
            if (src &&
                !src.includes('data:image') &&
                !src.includes('static.licdn.com/aero') &&
                !src.includes('profile-displayphoto-shrink') &&
                !src.includes('/aero-v1/')) {
              images.push(src);
            }
          }

          // ── Video ──
          var hasVideo = postEl.querySelector(
            'video, .feed-shared-linkedin-video, .update-components-linkedin-video'
          ) !== null;

          // ── Engagement metrics ──
          var likes = 0;
          var comments = 0;
          var socialCountEl = postEl.querySelector(
            '.social-details-social-counts, .feed-shared-social-counts'
          );
          if (socialCountEl) {
            var allSpans = socialCountEl.querySelectorAll('span, button');
            for (var sc = 0; sc < allSpans.length; sc++) {
              var scText = allSpans[sc].innerText || allSpans[sc].getAttribute('aria-label') || '';
              var likeM = scText.match(/(\\d[\\d,]*)\\s*(?:reaction|like)/i);
              if (likeM && !likes) likes = parseInt(likeM[1].replace(/,/g, ''), 10);
              var commentM = scText.match(/(\\d[\\d,]*)\\s*comment/i);
              if (commentM && !comments) comments = parseInt(commentM[1].replace(/,/g, ''), 10);
            }
          }
          if (!likes) {
            var reactBtn = postEl.querySelector('button[aria-label*="reaction"], button[aria-label*="like"]');
            if (reactBtn) {
              var m5 = (reactBtn.getAttribute('aria-label') || '').match(/(\\d[\\d,]*)/);
              if (m5) likes = parseInt(m5[1].replace(/,/g, ''), 10);
            }
          }

          if (!textContent && images.length === 0 && !hasVideo) continue;

          posts.push({
            id: postUniqueId,
            text: textContent,
            timestamp: timestamp,
            images: images,
            hasVideo: hasVideo,
            likes: likes,
            comments: comments,
            permalink: permalink,
          });
        } catch (_) {}
      }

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

      var headerName = '';
      var nameEl = document.querySelector('h1, .text-heading-xlarge');
      if (nameEl) headerName = nameEl.innerText.trim();

      return {
        posts: posts,
        ogTitle: ogTitle || headerName,
        ogDesc: ogDesc,
        ogImage: ogImage,
        headerName: headerName,
      };
    } catch (e) {
      return { error: e.message, posts: [] };
    }

    function simpleHash(str) {
      var h = 5381;
      for (var k = 0; k < str.length; k++) {
        h = ((h << 5) + h) + str.charCodeAt(k);
        h = h & h;
      }
      return Math.abs(h).toString(36);
    }

    function approximateTimeFromRelative(text) {
      var now = Date.now();
      var lower = String(text || '').toLowerCase().trim();
      var match;
      // Check months/years BEFORE minutes ("3mo" must not match "m")
      if ((match = lower.match(/(\\d+)\\s*(?:mo|month)/))) return new Date(now - parseInt(match[1], 10) * 2592000000).toISOString();
      if ((match = lower.match(/(\\d+)\\s*(?:yr|year|y)/))) return new Date(now - parseInt(match[1], 10) * 31536000000).toISOString();
      if ((match = lower.match(/(\\d+)\\s*(?:w|week)/))) return new Date(now - parseInt(match[1], 10) * 604800000).toISOString();
      if ((match = lower.match(/(\\d+)\\s*(?:d|day)/))) return new Date(now - parseInt(match[1], 10) * 86400000).toISOString();
      if ((match = lower.match(/(\\d+)\\s*(?:h|hour)/))) return new Date(now - parseInt(match[1], 10) * 3600000).toISOString();
      if ((match = lower.match(/(\\d+)\\s*(?:m|min)/))) return new Date(now - parseInt(match[1], 10) * 60000).toISOString();
      return null;
    }
  })();
`;

function loadAndExtract(win, profileUrl, username, isCompany) {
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
      finish(new Error(`Timed out loading LinkedIn profile: ${username}`));
    }, 45000);

    win.webContents.on('did-finish-load', async () => {
      if (handled) return;
      handled = true;

      // LinkedIn is JS-heavy; give time for posts to render
      await sleep(6000);
      if (settled || win.isDestroyed()) return;

      try {
        // Check for login wall
        const currentUrl = win.webContents.getURL();
        if (currentUrl.includes('/login') || currentUrl.includes('/checkpoint') || currentUrl.includes('authwall')) {
          finish(new Error('LinkedIn requires login. Please log in to LinkedIn first.'));
          return;
        }

        // Scroll to load more content
        await win.webContents.executeJavaScript('window.scrollBy(0, 800)');
        await sleep(2000);
        if (settled || win.isDestroyed()) return;
        await win.webContents.executeJavaScript('window.scrollBy(0, 800)');
        await sleep(2000);
        if (settled || win.isDestroyed()) return;
        await win.webContents.executeJavaScript('window.scrollBy(0, 800)');
        await sleep(2000);
        if (settled || win.isDestroyed()) return;
        await win.webContents.executeJavaScript('window.scrollTo(0, 0)');
        await sleep(1000);
        if (settled || win.isDestroyed()) return;

        let data = await win.webContents.executeJavaScript(LINKEDIN_EXTRACT_SCRIPT);
        if (settled || win.isDestroyed()) return;

        // If no posts found, scroll further and re-run the full extraction script
        if (!data.posts || data.posts.length === 0) {
          await win.webContents.executeJavaScript('window.scrollTo(0, 1200)');
          await sleep(4000);
          if (settled || win.isDestroyed()) return;

          const retry = await win.webContents.executeJavaScript(LINKEDIN_EXTRACT_SCRIPT);
          if (settled) return;

          if (retry && retry.posts && retry.posts.length > 0) {
            data = {
              ...data,
              ...retry,
              ogTitle: retry.ogTitle || data.ogTitle,
              ogDesc: retry.ogDesc || data.ogDesc,
              ogImage: retry.ogImage || data.ogImage,
              headerName: retry.headerName || data.headerName,
            };
          }
        }

        const profileData = buildLinkedInProfile(username, data, isCompany);
        finish(null, profileData);
      } catch (err) {
        finish(new Error(`Failed to extract LinkedIn data for ${username}: ${err.message}`));
      }
    });

    win.webContents.on('did-fail-load', (_e, code, desc, _url, isMainFrame) => {
      if (isMainFrame === false) return;
      if (code === -3 || code === -2 || code === -30 || code === 'ERR_ABORTED' || code === 'ERR_FAILED' || code === 'ERR_BLOCKED_BY_CSP') return;
      if (handled) return;
      finish(new Error(`Failed to load LinkedIn profile ${username}: ${desc} (${code})`));
    });

    win.loadURL(profileUrl).catch((err) => {
      if (err && (err.code === 'ERR_ABORTED' || err.errno === -3 || err.code === 'ERR_FAILED' || err.errno === -2 || err.code === 'ERR_BLOCKED_BY_CSP' || err.errno === -30)) return;
      if (!handled) {
        finish(err);
      }
    });
  });
}

function buildLinkedInProfile(username, data, isCompany) {
  let fullName = username;
  if (data.headerName) {
    fullName = data.headerName;
  } else if (data.ogTitle) {
    // LinkedIn og:title often is "Name | LinkedIn"
    const m = data.ogTitle.match(/^(.+?)\s*[|–]/);
    fullName = m ? m[1].trim() : data.ogTitle;
  }

  const fallbackActivityUrl = `https://www.linkedin.com/${isCompany ? username : `in/${username}`}/recent-activity/all/`;
  const posts = [];
  for (const post of (data.posts || []).slice(0, 20)) {
    const caption = post.text || '';

    let bestPermalink = post.permalink || '';
    if (!bestPermalink && post.id) {
      if (post.id.startsWith('urn:li:')) {
        bestPermalink = `https://www.linkedin.com/feed/update/${post.id}/`;
      } else if (/^\d+$/.test(post.id)) {
        bestPermalink = `https://www.linkedin.com/feed/update/urn:li:activity:${post.id}/`;
      } else {
        bestPermalink = fallbackActivityUrl;
      }
    }

    posts.push({
      id: post.id,
      shortcode: post.id,
      caption,
      timestamp: post.timestamp || new Date().toISOString(),
      timestampEstimated: !post.timestamp,
      imageUrl: post.images && post.images.length > 0 ? post.images[0] : '',
      images: post.images || [],
      isVideo: post.hasVideo || false,
      videoUrl: null,
      likes: post.likes || 0,
      comments: post.comments || 0,
      permalink: bestPermalink,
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

module.exports = { scrapeLinkedInProfile };
