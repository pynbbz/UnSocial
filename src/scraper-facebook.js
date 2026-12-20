const { BrowserWindow } = require('electron');
const { getRealisticUserAgent } = require('./user-agent');

/**
 * Scrape a Facebook page, group, or event using a hidden Electron BrowserWindow.
 * Uses the user's authenticated session to load the page, wait for JS
 * rendering, then extract posts from the DOM.
 *
 * Supports three page types (based on real DOM analysis):
 *   1. Facebook Pages  (e.g. "example-page")
 *      - Posts wrapped in div[aria-posinset] with data-virtualized="false"
 *      - Post body in [data-ad-rendering-role="story_message"]
 *      - Author in [data-ad-rendering-role="profile_name"] h2
 *   2. Group Event pages (e.g. "groups/example-group/events")
 *      - h2 headings "Upcoming events" / "Past events" separate sections
 *      - Event cards have <a aria-label="EventName" href="/events/ID/...">
 *      - Date in small spans, "Shared by" info
 *   3. My Events / standalone events page (facebook.com/events)
 *      - Cards in data-virtualized="false" wrappers
 *      - Title in <object type="nested/pressable"><a href="/events/ID/">
 *      - Date/location in nested spans
 */
async function scrapeFacebookProfile(identifier, subTab, fullUrl) {
  const isGroup = identifier.startsWith('groups/');
  const isEvent = identifier === 'events' || identifier.startsWith('events/') || subTab === 'my_events';
  let profileUrl;
  if (fullUrl) {
    profileUrl = fullUrl;
  } else if (isGroup && subTab) {
    profileUrl = `https://www.facebook.com/${identifier}/${subTab}`;
  } else {
    profileUrl = `https://www.facebook.com/${identifier}`;
  }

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
    const result = await loadAndExtract(hidden, profileUrl, identifier, { isGroup, isEvent, subTab });
    return result;
  } finally {
    if (!hidden.isDestroyed()) hidden.destroy();
  }
}

function loadAndExtract(win, profileUrl, identifier, { isGroup, isEvent, subTab }) {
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
      finish(new Error(`Timed out loading Facebook page: ${identifier}`));
    }, 60000);

    win.webContents.on('did-finish-load', async () => {
      if (handled) return;
      handled = true;

      // Mask automation signals
      await win.webContents.executeJavaScript(`
        try {
          Object.defineProperty(navigator, 'webdriver', { get: () => undefined });
        } catch (_) {}
      `).catch(() => {});

      // Facebook is JS-heavy; wait for rendering with slight random jitter
      const baseWait = (isGroup || isEvent) ? 9000 : 7000;
      await sleep(baseWait + Math.floor(Math.random() * 2000));
      if (settled || win.isDestroyed()) return;

      try {
        // Check for login wall
        const currentUrl = win.webContents.getURL();
        if (currentUrl.includes('/login') || currentUrl.includes('checkpoint')) {
          finish(new Error('Facebook requires login or verification checkpoint. Please check your Facebook login in UnSocial.'));
          return;
        }

        // Scroll with varied offsets and human-like pauses to trigger lazy content loading
        const scroll1 = Math.floor(500 + Math.random() * 200);
        await win.webContents.executeJavaScript(`window.scrollBy(0, ${scroll1})`);
        await sleep(1800 + Math.floor(Math.random() * 600));
        if (settled || win.isDestroyed()) return;

        const scroll2 = Math.floor(550 + Math.random() * 200);
        await win.webContents.executeJavaScript(`window.scrollBy(0, ${scroll2})`);
        await sleep(1800 + Math.floor(Math.random() * 600));
        if (settled || win.isDestroyed()) return;

        const scroll3 = Math.floor(500 + Math.random() * 200);
        await win.webContents.executeJavaScript(`window.scrollBy(0, ${scroll3})`);
        await sleep(1800 + Math.floor(Math.random() * 600));
        if (settled || win.isDestroyed()) return;

        // Scroll back to top so position-based filtering works correctly
        await win.webContents.executeJavaScript('window.scrollTo(0, 0)');
        await sleep(1000 + Math.floor(Math.random() * 400));
        if (settled || win.isDestroyed()) return;

        // Determine page type for extraction
        const pageType = isGroup && subTab === 'events' ? 'group_events'
          : isEvent ? 'my_events'
          : 'page';

        const data = await win.webContents.executeJavaScript(`
          (function() {
            try {
              var PAGE_TYPE = ${JSON.stringify(pageType)};

              // ── Extract page/group name ──
              var pageName = '';
              var h1 = document.querySelector('h1');
              if (h1) pageName = h1.innerText.trim();
              if (!pageName) {
                var ogTitle = document.querySelector('meta[property="og:title"]');
                if (ogTitle) pageName = ogTitle.content || '';
              }

              // ── Extract profile picture ──
              var profilePic = '';
              var profileImg = document.querySelector('image[preserveAspectRatio]')
                || document.querySelector('svg image');
              if (profileImg) {
                profilePic = profileImg.getAttribute('xlink:href') || profileImg.src || '';
              }

              // ════════════════════════════════════════════
              // TYPE 1: Facebook Page posts (e.g. example-page)
              // Posts are inside div[aria-posinset] containers
              // ════════════════════════════════════════════
              if (PAGE_TYPE === 'page') {
                var postWrappers = document.querySelectorAll('div[aria-posinset]');
                var posts = [];
                var seen = new Set();

                for (var i = 0; i < postWrappers.length && posts.length < 15; i++) {
                  try {
                    var wrapper = postWrappers[i];
                    // Skip virtualized (off-screen) posts that have no real content
                    var inner = wrapper.querySelector('div[data-virtualized="false"]');
                    if (!inner) continue;

                    // ── Post body text ──
                    var textContent = '';
                    // Primary: [data-ad-comet-preview="message"] or [data-ad-preview="message"]
                    var msgDiv = inner.querySelector('div[data-ad-comet-preview="message"], div[data-ad-preview="message"]');
                    if (msgDiv) {
                      textContent = msgDiv.innerText.trim();
                    }
                    // Fallback: div[dir="auto"][style*="text-align"] inside the post
                    if (!textContent) {
                      var dirAutos = inner.querySelectorAll('div[dir="auto"]');
                      for (var d = 0; d < dirAutos.length; d++) {
                        var txt = dirAutos[d].innerText.trim();
                        if (txt.length > 15 && txt.length > textContent.length) {
                          textContent = txt;
                        }
                      }
                    }
                    if (!textContent || textContent.length < 5) continue;

                    // Dedup
                    var key = textContent.substring(0, 80);
                    if (seen.has(key)) continue;
                    seen.add(key);

                    // ── Author name ──
                    var authorName = '';
                    var profileNameEl = inner.querySelector('[data-ad-rendering-role="profile_name"]');
                    if (profileNameEl) {
                      var h2 = profileNameEl.querySelector('h2');
                      if (h2) authorName = h2.innerText.trim();
                    }

                    // ── Image ──
                    var imageUrl = '';
                    var imgs = inner.querySelectorAll('img[src*="scontent"], img[src*="fbcdn"]');
                    for (var im = 0; im < imgs.length; im++) {
                      var src = imgs[im].src || '';
                      // Skip profile pic thumbnails (small SVG mask images)
                      if (src.includes('_s120x120') || src.includes('_s74x74')) continue;
                      var w = imgs[im].width || imgs[im].naturalWidth || 0;
                      if (w > 80 || src.includes('/p') || src.includes('s960x960')) {
                        imageUrl = src;
                        break;
                      }
                    }

                    // ── Permalink ──
                    var permalink = '';
                    var photoLink = inner.querySelector('a[href*="/photo/"], a[href*="/photos/"], a[href*="/videos/"]');
                    if (photoLink) permalink = photoLink.href;
                    if (!permalink) {
                      var postLinks = inner.querySelectorAll('a[href*="/posts/"], a[href*="story_fbid"], a[href*="permalink"]');
                      if (postLinks.length > 0) permalink = postLinks[0].href;
                    }

                    // ── Timestamp ── (Facebook obfuscates these; best-effort)
                    var timestamp = null;
                    var timestampEstimated = false;
                    // Look for relative time text in the header area
                    var headerSpans = inner.querySelectorAll('span[class] > a[role="link"] span');
                    for (var hs = 0; hs < headerSpans.length; hs++) {
                      var hsTxt = headerSpans[hs].innerText.trim();
                      var relMs = parseRelativeTime(hsTxt);
                      if (relMs !== null) {
                        timestamp = Date.now() - relMs;
                        break;
                      }
                    }
                    if (!timestamp) {
                      timestamp = Date.now() - (posts.length * 3600000);
                      timestampEstimated = true;
                    }

                    // ── Engagement counts ──
                    var likes = 0, comments = 0;
                    var engagementBtns = inner.querySelectorAll('div[role="button"] span[class]');
                    for (var eb = 0; eb < engagementBtns.length; eb++) {
                      var eTxt = engagementBtns[eb].innerText.trim();
                      var cMatch = eTxt.match(/(\\d+)\\s*comment/i);
                      if (cMatch) { comments = parseInt(cMatch[1], 10); continue; }
                    }

                    var videoEl = inner.querySelector('video');
                    var isVideo = videoEl !== null;
                    var rawVidSrc = isVideo && videoEl.src ? videoEl.src : '';
                    var safeVidSrc = /^https?:\\/\\//i.test(rawVidSrc) ? rawVidSrc : '';

                    // Stable fallback ID derived from post text so refreshes don't duplicate RSS items
                    var stableFallbackId = 'fb-page-' + simpleHash(textContent.substring(0, 120));
                    var cleanPermalinkPath = permalink ? permalink.split(/[?#]/)[0] : '';

                    posts.push({
                      id: permalink || stableFallbackId,
                      shortcode: cleanPermalinkPath ? cleanPermalinkPath.split('/').filter(Boolean).pop() : '',
                      caption: textContent,
                      timestamp: new Date(timestamp).toISOString(),
                      timestampEstimated: timestampEstimated,
                      imageUrl: imageUrl,
                      isVideo: isVideo,
                      videoUrl: safeVidSrc,
                      likes: likes,
                      comments: comments,
                      permalink: permalink || ${JSON.stringify(profileUrl)},
                      author: authorName,
                    });
                  } catch(e) {}
                }

                return {
                  username: ${JSON.stringify(identifier)},
                  fullName: pageName || ${JSON.stringify(identifier)},
                  biography: '',
                  profilePicUrl: profilePic,
                  posts: posts,
                };
              }

              // ════════════════════════════════════════════
              // TYPE 2: Group Events page
              // Sections separated by h2 "Upcoming events" / "Past events"
              // Event cards: <a aria-label="EventName" href="/events/ID/...">
              // ════════════════════════════════════════════
              if (PAGE_TYPE === 'group_events') {
                // Find the "Upcoming events" and "Past events" h2 headings
                var allH2 = document.querySelectorAll('h2');
                var upcomingH2 = null;
                var pastH2 = null;
                for (var hi = 0; hi < allH2.length; hi++) {
                  var hText = allH2[hi].innerText.trim().toLowerCase();
                  if (hText === 'upcoming events') upcomingH2 = allH2[hi];
                  if (hText === 'past events') pastH2 = allH2[hi];
                }

                // Position-based filtering: keep only event links between the two headings
                var upcomingTop = upcomingH2 ? upcomingH2.getBoundingClientRect().top : -Infinity;
                var pastEventsTop = pastH2 ? pastH2.getBoundingClientRect().top : Infinity;
                var eventLinks = document.querySelectorAll('a[href*="/events/"]');

                var events = [];
                var seenEvents = new Set();

                for (var ei = 0; ei < eventLinks.length; ei++) {
                  try {
                    var a = eventLinks[ei];
                    var href = a.href || '';
                    var evMatch = href.match(/facebook\\.com\\/events\\/(\\d+)/);
                    if (!evMatch) continue;
                    var eventId = evMatch[1];
                    if (seenEvents.has(eventId)) continue;

                    // Skip links outside the "Upcoming events" section
                    var linkTop = a.getBoundingClientRect().top;
                    if (linkTop < upcomingTop) continue;
                    if (linkTop >= pastEventsTop) continue;

                    // Skip "Create event" and navigation links
                    if (href.includes('/create')) continue;

                    seenEvents.add(eventId);

                    // Event name from aria-label or link text
                    var eventName = a.getAttribute('aria-label') || a.innerText.trim() || 'Event ' + eventId;
                    // Clean up: if name is very long, it's probably the whole card text
                    if (eventName.length > 150) {
                      var nameLines = eventName.split('\\n');
                      eventName = nameLines[0].trim();
                    }

                    // Walk up to the card container to get date and other info
                    var card = a;
                    for (var up = 0; up < 8; up++) {
                      if (card.parentElement) card = card.parentElement;
                      // Stop when we hit a container that has the full card width
                      if (card.offsetWidth > 300 && card.querySelectorAll('a[href*="/events/"]').length <= 3) break;
                    }

                    // Extract date & "Shared by" info in a single pass over spans
                    var eventDate = '';
                    var sharedBy = '';
                    var allSpans = card.querySelectorAll('span');
                    for (var si = 0; si < allSpans.length; si++) {
                      var spanText = allSpans[si].innerText.trim();
                      if (!eventDate && spanText.length > 3 && spanText.length < 60 &&
                          spanText.match(/(this |next )?(monday|tuesday|wednesday|thursday|friday|saturday|sunday|today|tomorrow|jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)/i) &&
                          spanText.match(/\\d|at|pm|am/i)) {
                        eventDate = spanText;
                      }
                      if (!sharedBy && spanText.startsWith('Shared by ')) {
                        sharedBy = spanText;
                      }
                      if (eventDate && sharedBy) break;
                    }

                    // Extract image (background-image on a div, or img tag)
                    var img = '';
                    var bgDiv = card.querySelector('div[style*="background-image"]');
                    if (bgDiv) {
                      var bgMatch = bgDiv.style.backgroundImage.match(/url\\(["']?([^"')]+)["']?\\)/);
                      if (bgMatch) img = bgMatch[1];
                    }
                    if (!img) {
                      var imgEl = card.querySelector('img[src*="scontent"], img[src*="fbcdn"]');
                      if (imgEl) img = imgEl.src || '';
                    }

                    // Build caption
                    var caption = eventName;
                    if (eventDate) caption += ' \\u2014 ' + eventDate;
                    if (sharedBy) caption += ' (' + sharedBy + ')';

                    // Parse date for timestamp (guard against yearless strings parsing as 2001)
                    var timestamp = parseEventDateMs(eventDate);
                    var timestampEstimated = !timestamp;
                    if (!timestamp) timestamp = Date.now() - (events.length * 86400000);

                    events.push({
                      id: 'fb-event-' + eventId,
                      shortcode: eventId,
                      caption: caption,
                      timestamp: new Date(timestamp).toISOString(),
                      timestampEstimated: timestampEstimated,
                      imageUrl: img,
                      isVideo: false,
                      videoUrl: '',
                      likes: 0,
                      comments: 0,
                      permalink: 'https://www.facebook.com/events/' + eventId,
                      author: sharedBy.replace('Shared by ', ''),
                    });
                  } catch(e) {}
                }

                return {
                  username: ${JSON.stringify(identifier)},
                  fullName: pageName || ${JSON.stringify(identifier)},
                  biography: 'Group Events (Upcoming)',
                  profilePicUrl: profilePic,
                  posts: events.slice(0, 15),
                };
              }

              // ════════════════════════════════════════════
              // TYPE 3: My Events / standalone events page
              // Cards with <object type="nested/pressable"><a href="/events/ID/">
              // Also works for facebook.com/events bookmark page
              // ════════════════════════════════════════════
              if (PAGE_TYPE === 'my_events') {
                // Find event cards via the nested/pressable pattern or direct links
                var eventAnchors = document.querySelectorAll('object[type="nested/pressable"] a[href*="/events/"]');
                // Fallback: any link to /events/ID
                if (eventAnchors.length === 0) {
                  eventAnchors = document.querySelectorAll('a[href*="/events/"][role="link"]');
                }

                var events = [];
                var seenEvents = new Set();

                for (var mi = 0; mi < eventAnchors.length; mi++) {
                  try {
                    var a = eventAnchors[mi];
                    var href = a.href || '';
                    var evMatch = href.match(/\\/events\\/(\\d+)/);
                    if (!evMatch) continue;
                    var eventId = evMatch[1];
                    if (seenEvents.has(eventId)) continue;
                    if (href.includes('/create')) continue;
                    seenEvents.add(eventId);

                    // Event title is the link text itself
                    var eventName = a.innerText.trim() || 'Event ' + eventId;

                    // Walk up to the card root
                    var card = a;
                    for (var up = 0; up < 12; up++) {
                      if (card.parentElement) card = card.parentElement;
                      if (card.querySelector('img') && card.offsetWidth > 250) break;
                    }

                    // Extract date, location, and interest count in a single pass
                    var eventDate = '';
                    var eventLocation = '';
                    var interestText = '';
                    var allSpans = card.querySelectorAll('span');
                    for (var si = 0; si < allSpans.length; si++) {
                      var spanText = allSpans[si].innerText.trim();
                      if (!interestText && spanText.match(/\\d+\\s*interested/i)) {
                        interestText = spanText;
                        continue;
                      }
                      if (!eventDate && spanText.length > 5 && spanText.length < 60 &&
                          spanText.match(/(mon|tue|wed|thu|fri|sat|sun|jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec|today|tomorrow)/i) &&
                          spanText.match(/\\d/)) {
                        eventDate = spanText;
                        continue;
                      }
                      // Location: text that isn't the title, date, or engagement
                      if (!eventLocation && spanText.length > 2 && spanText.length < 80 &&
                          spanText !== eventName && spanText !== eventDate &&
                          !spanText.match(/interested|going|invite|share|more/i) &&
                          !spanText.match(/^\\d+ interested/)) {
                        if (allSpans[si].closest('div[class*="xu06os2"]')) {
                          eventLocation = spanText;
                        }
                      }
                    }

                    // Image
                    var img = '';
                    var imgEl = card.querySelector('img[src*="scontent"], img[src*="fbcdn"]');
                    if (imgEl) img = imgEl.src || '';

                    // Build caption
                    var caption = eventName;
                    if (eventDate) caption += ' \\u2014 ' + eventDate;
                    if (eventLocation) caption += ' @ ' + eventLocation;
                    if (interestText) caption += ' (' + interestText + ')';

                    // Timestamp
                    var timestamp = parseEventDateMs(eventDate);
                    var timestampEstimated = !timestamp;
                    if (!timestamp) timestamp = Date.now() - (events.length * 86400000);

                    events.push({
                      id: 'fb-event-' + eventId,
                      shortcode: eventId,
                      caption: caption,
                      timestamp: new Date(timestamp).toISOString(),
                      timestampEstimated: timestampEstimated,
                      imageUrl: img,
                      isVideo: false,
                      videoUrl: '',
                      likes: 0,
                      comments: 0,
                      permalink: 'https://www.facebook.com/events/' + eventId,
                      author: '',
                    });
                  } catch(e) {}
                }

                return {
                  username: ${JSON.stringify(identifier)},
                  fullName: pageName || ${JSON.stringify(identifier)},
                  biography: 'Events',
                  profilePicUrl: profilePic,
                  posts: events.slice(0, 15),
                };
              }

              // Should not reach here, but safety net
              return {
                username: ${JSON.stringify(identifier)},
                fullName: pageName || ${JSON.stringify(identifier)},
                biography: '',
                profilePicUrl: profilePic,
                posts: [],
              };

            } catch(e) {
              return {
                username: ${JSON.stringify(identifier)},
                fullName: ${JSON.stringify(identifier)},
                biography: '',
                profilePicUrl: '',
                posts: [],
                error: e.message,
              };
            }

            function simpleHash(str) {
              var h = 5381;
              for (var k = 0; k < str.length; k++) {
                h = ((h << 5) + h) + str.charCodeAt(k);
                h = h & h;
              }
              return Math.abs(h).toString(36);
            }

            function parseEventDateMs(eventDate) {
              if (!eventDate) return null;
              var parsed = Date.parse(eventDate);
              if (!isNaN(parsed) && new Date(parsed).getFullYear() >= 2020) {
                return parsed;
              }
              return null;
            }

            function parseRelativeTime(str) {
              if (!str) return null;
              str = str.toLowerCase().trim();
              if (str === 'just now' || str === 'now') return 0;
              var match = str.match(/^(\\d+)\\s*(months?|mo|years?|yrs?|y|weeks?|w|days?|d|hours?|hrs?|h|minutes?|mins?|m|seconds?|secs?|s)\\b/);
              if (!match) return null;
              var n = parseInt(match[1], 10);
              var unit = match[2];
              if (unit.startsWith('mo')) return n * 2592000000;
              if (unit.startsWith('y')) return n * 31536000000;
              if (unit.startsWith('w')) return n * 604800000;
              if (unit.startsWith('d')) return n * 86400000;
              if (unit.startsWith('h')) return n * 3600000;
              if (unit.startsWith('m')) return n * 60000;
              if (unit.startsWith('s')) return n * 1000;
              return null;
            }
          })();
        `);

        finish(null, data);
      } catch (err) {
        finish(new Error(`Failed to extract Facebook data: ${err.message}`));
      }
    });

    win.webContents.on('did-fail-load', (_e, code, desc, _url, isMainFrame) => {
      if (isMainFrame === false) return;
      if (code === -3 || code === -2 || code === -30 || code === 'ERR_ABORTED' || code === 'ERR_FAILED' || code === 'ERR_BLOCKED_BY_CSP') return;
      if (handled) return;
      finish(new Error(`Failed to load Facebook page: ${desc} (${code})`));
    });

    win.loadURL(profileUrl).catch((err) => {
      if (err && (err.code === 'ERR_ABORTED' || err.errno === -3 || err.code === 'ERR_FAILED' || err.errno === -2 || err.code === 'ERR_BLOCKED_BY_CSP' || err.errno === -30)) return;
      if (!handled) {
        finish(err);
      }
    });
  });
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

module.exports = { scrapeFacebookProfile };
