const { BrowserWindow } = require('electron');
const crypto = require('crypto');
const { getRealisticUserAgent } = require('./user-agent');
const { EXTRACT_ITEM_JS, buildProfileData, deriveFeedName } = require('./scraper-custom');

/**
 * Remote Custom Wizard Session Manager.
 *
 * Runs interactive custom website selection in a headless Electron BrowserWindow
 * on the host, streaming snapshots and touch coordinates to the mobile Web UI.
 */

const activeSessions = new Map();
const SESSION_TTL_MS = 15 * 60 * 1000; // 15 minutes idle timeout
const MAX_ACTIVE_SESSIONS = 5;

function destroySessionWindow(session) {
  try {
    if (session && session.win && !session.win.isDestroyed()) {
      session.win.destroy();
    }
  } catch (_) {}
}

// Periodic cleanup of abandoned sessions
const cleanupInterval = setInterval(() => {
  const now = Date.now();
  for (const [id, session] of activeSessions.entries()) {
    if (now - session.lastActive > SESSION_TTL_MS) {
      console.log(`[RemoteWizard] Cleaning up timed-out session ${id}`);
      destroySessionWindow(session);
      activeSessions.delete(id);
    }
  }
}, 60 * 1000);
if (typeof cleanupInterval.unref === 'function') {
  cleanupInterval.unref();
}

function closeAllRemoteWizards() {
  for (const session of activeSessions.values()) {
    destroySessionWindow(session);
  }
  activeSessions.clear();
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

// ── Injected Helper Script for Remote Inspection ─────────────────────────────
const REMOTE_INJECT_JS = `
(function() {
  window.__unsocial = window.__unsocial || {};

  window.__unsocial.clearHighlights = function() {
    document.querySelectorAll('[data-__unsocial-highlight]').forEach(function(el) {
      el.style.outline = '';
      el.style.outlineOffset = '';
      delete el.dataset.__unsocialHighlight;
    });
  };

  window.__unsocial.highlightElements = function(els, color) {
    window.__unsocial.clearHighlights();
    var c = color || '#4ade80';
    els.forEach(function(el) {
      var rect = el.getBoundingClientRect();
      var targetEl = (rect.width < 10 || rect.height < 10) && el.children.length === 1 ? el.children[0] : el;
      if (el.tagName === 'A' && window.getComputedStyle(el).display === 'inline' && el.children.length > 0) {
        targetEl = el.children.length === 1 ? el.children[0] : el;
      }
      targetEl.style.outline = '3px solid ' + c;
      targetEl.style.outlineOffset = '-2px';
      targetEl.dataset.__unsocialHighlight = '1';
    });
  };

  window.__unsocial.getStructuralSelector = function(el) {
    var direct = window.__unsocial.getSimpleSelector(el);
    if (direct) return direct;

    var parts = [];
    var cur = el;
    var depth = 0;
    while (cur && cur !== document.body && cur !== document.documentElement && depth < 8) {
      var simple = window.__unsocial.getSimpleSelector(cur);
      if (simple && document.querySelectorAll(simple).length === 1) {
        parts.unshift(simple);
        var candidate = parts.join(' > ');
        try { if (document.querySelectorAll(candidate).length === 1) return candidate; } catch(e) {}
        break;
      }
      var p = cur.parentElement;
      if (!p) break;
      var tag = cur.tagName.toLowerCase();
      var sameTagSibs = Array.from(p.children).filter(function(c) { return c.tagName === cur.tagName; });
      if (sameTagSibs.length > 1) {
        var idx = sameTagSibs.indexOf(cur) + 1;
        parts.unshift(tag + ':nth-of-type(' + idx + ')');
      } else {
        parts.unshift(tag);
      }
      var candidatePath = parts.join(' > ');
      try { if (document.querySelectorAll(candidatePath).length === 1) return candidatePath; } catch(e) {}
      cur = p;
      depth++;
    }
    if (parts.length > 0) {
      var full = 'body > ' + parts.join(' > ');
      try { if (document.querySelectorAll(full).length === 1) return full; } catch(e) {}
    }
    return null;
  };

  window.__unsocial.getSimpleSelector = function(el) {
    if (el.id) return '#' + CSS.escape(el.id);
    var testId = el.getAttribute('data-testid');
    if (testId) {
      var sel = el.tagName.toLowerCase() + '[data-testid="' + testId.replace(/\\\\/g, '\\\\\\\\').replace(/"/g, '\\\\"') + '"]';
      try { if (document.querySelectorAll(sel).length <= 3) return sel; } catch(e) {}
    }
    if (el.classList.length > 0) {
      var sel = el.tagName.toLowerCase() + '.' + Array.from(el.classList).map(function(c) { return CSS.escape(c); }).join('.');
      try { if (document.querySelectorAll(sel).length === 1) return sel; } catch(e) {}
    }
    if (el.classList.length > 0) {
      for (var i = 0; i < el.classList.length; i++) {
        var sel = el.tagName.toLowerCase() + '.' + CSS.escape(el.classList[i]);
        try { if (document.querySelectorAll(sel).length <= 3) return sel; } catch(e) {}
      }
    }
    return null;
  };

  window.__unsocial.isSubItemSplit = function(el, siblings) {
    var parent = el.parentElement;
    if (!parent) return false;
    if (/^(ARTICLE|A|TR)$/.test(parent.tagName)) return true;
    var repeatingAncestor = parent.closest('li, article, tr, [class*="event-row" i], [class*="item" i], [class*="card" i]');
    if (repeatingAncestor && repeatingAncestor !== document.body && repeatingAncestor.parentElement) {
      var ancTag = repeatingAncestor.tagName;
      var ancSibs = Array.from(repeatingAncestor.parentElement.children).filter(function(c) { return c.tagName === ancTag; });
      if (ancSibs.length >= 2 && siblings.length <= 3) {
        var withLinks = siblings.filter(function(s) {
          return (s.tagName === 'A' && s.href) || !!s.querySelector('a[href]');
        }).length;
        if (withLinks < siblings.length) return true;
      }
    }
    return false;
  };

  window.__unsocial.findRepeatingContainer = function(el) {
    var current = el;
    var maxDepth = 15;
    var depth = 0;
    var bestResult = null;

    while (current && current !== document.body && current !== document.documentElement && depth < maxDepth) {
      var parent = current.parentElement;
      if (!parent) break;

      var tag = current.tagName;
      var siblings = Array.from(parent.children).filter(function(c) { return c.tagName === tag; });

      if (siblings.length >= 2 && !window.__unsocial.isSubItemSplit(current, siblings)) {
        // Strategy 1: data attributes
        var dataAttrs = ['data-testid', 'data-element-name', 'data-type', 'role', 'data-qa', 'data-id', 'ng-repeat', 'data-ng-repeat'];
        for (var ai = 0; ai < dataAttrs.length; ai++) {
          var attr = dataAttrs[ai];
          var attrVal = current.getAttribute(attr);
          if (attr === 'role' && /^(tabpanel|tab|tablist|region|main|navigation|banner|contentinfo|dialog|menu|menubar|presentation|none|group)$/i.test(attrVal || '')) {
            continue;
          }
          if (attrVal) {
            var siblingsWithAttr = siblings.filter(function(s) { return s.getAttribute(attr) === attrVal; });
            if (siblingsWithAttr.length >= 2) {
              var sel = tag.toLowerCase() + '[' + attr + '="' + attrVal.replace(/\\\\/g, '\\\\\\\\').replace(/"/g, '\\\\"') + '"]';
              try {
                var matches = document.querySelectorAll(sel);
                if (matches.length >= 2 && matches.length <= 500) {
                  if (!bestResult) {
                    return { container: current, selector: sel, count: matches.length };
                  }
                }
              } catch(e) {}
            }
          }
        }

        // Strategy 2: stable classes
        var currentClasses = Array.from(current.classList);
        var stableClasses = currentClasses.filter(function(cls) {
          return !/^(hover:|active:|focus:|focus-within:|group-hover:|group-focus:|disabled:|visited:|checked:|open:|sm:|md:|lg:|xl:|2xl:|xs:|dark:|motion-|aria-|data-\\[|ng-|post-\\d+|cat_|tribe_events_cat-|status-|has-|hentry$|type-)/.test(cls) &&
                 !/--(featured|active|selected|current|first|last|odd|even|sticky)$/i.test(cls) &&
                 !/^(col|row|g-col|g-row|grid-col|flex-col|tribe-common-g-col|tribe-common-g-row)$/i.test(cls);
        });

        if (stableClasses.length > 0) {
          var sharedClasses = stableClasses.filter(function(cls) {
            var count = siblings.filter(function(s) { return s.classList.contains(cls); }).length;
            return count >= Math.max(2, siblings.length * 0.5);
          });

          if (sharedClasses.length > 0) {
            var sel = tag.toLowerCase() + '.' + sharedClasses.map(function(c) { return CSS.escape(c); }).join('.');
            try {
              var matches = document.querySelectorAll(sel);
              if (matches.length > siblings.length) {
                var parentSelForScope = window.__unsocial.getSimpleSelector(parent);
                if (parentSelForScope) {
                  var scopedCandidate = parentSelForScope + ' > ' + sel;
                  try {
                    var scopedCandidateMatches = document.querySelectorAll(scopedCandidate);
                    if (scopedCandidateMatches.length >= 2 && scopedCandidateMatches.length <= 500) {
                      sel = scopedCandidate;
                      matches = scopedCandidateMatches;
                    }
                  } catch(eScope) {}
                }
              }
              if (matches.length >= 2 && matches.length <= 500) {
                if (!bestResult || matches.length <= bestResult.count) {
                  bestResult = { container: current, selector: sel, count: matches.length };
                }
                var hasLink = (current.tagName === 'A' && (current.hasAttribute('href') || current.href)) || !!current.querySelector('a[href]');
                var hasImgOrHeading = !!current.querySelector('img') || !!current.querySelector('h1, h2, h3, h4, h5, h6, [class*="title" i], [class*="-name" i]');
                if (hasLink && hasImgOrHeading) {
                  return bestResult;
                }
              }
              if (matches.length > 500) {
                var parentSel = window.__unsocial.getSimpleSelector(parent);
                if (parentSel) {
                  var scopedSel = parentSel + ' > ' + sel;
                  try {
                    var scopedMatches = document.querySelectorAll(scopedSel);
                    if (scopedMatches.length >= 2 && scopedMatches.length <= 500) {
                      return { container: current, selector: scopedSel, count: scopedMatches.length };
                    }
                  } catch(e2) {}
                }
              }
            } catch(e) {}
          }
        }

        // Strategy 3: parent > tag
        var parentSel = window.__unsocial.getSimpleSelector(parent) || window.__unsocial.getStructuralSelector(parent);
        if (parentSel) {
          var sel = parentSel + ' > ' + tag.toLowerCase();
          try {
            var matches = document.querySelectorAll(sel);
            if (matches.length >= 2 && matches.length <= 500) {
              var isCellInRow = /^(TD|TH)$/.test(tag) && parent.tagName === 'TR' && parent.parentElement &&
                Array.from(parent.parentElement.children).filter(function(r) { return r.tagName === 'TR'; }).length >= 2;
              if (!isCellInRow) {
                if (!bestResult || matches.length <= bestResult.count) {
                  bestResult = { container: current, selector: sel, count: matches.length };
                }
                var hasLink3 = (current.tagName === 'A' && (current.hasAttribute('href') || current.href)) || !!current.querySelector('a[href]');
                if (hasLink3) {
                  return bestResult;
                }
              }
            }
          } catch(e) {}
        }

        // Strategy 3b: table structures — when parent is TBODY/THEAD/TFOOT
        if (/^(TBODY|THEAD|TFOOT)$/.test(parent.tagName)) {
          var tableEl = parent.parentElement;
          if (tableEl && tableEl.tagName === 'TABLE') {
            var tableSel = window.__unsocial.getSimpleSelector(tableEl) || window.__unsocial.getStructuralSelector(tableEl);
            if (tableSel) {
              var sel = tableSel + ' > ' + parent.tagName.toLowerCase() + ' > ' + tag.toLowerCase();
              try {
                var matches = document.querySelectorAll(sel);
                if (matches.length >= 2 && matches.length <= 500) {
                  if (!bestResult || matches.length <= bestResult.count) {
                    bestResult = { container: current, selector: sel, count: matches.length };
                  }
                  if (current.querySelector('a[href]')) {
                    return bestResult;
                  }
                }
              } catch(e) {}
            }
          }
        }
      }

      current = parent;
      depth++;
    }

    return bestResult;
  };

  // Auto-detect common candidate selectors on initial load
  window.__unsocial.detectCandidates = function() {
    var candidates = [];
    var commonSelectors = [
      'article',
      '[class*="post" i]',
      '[class*="card" i]',
      '[class*="item" i]',
      '[class*="article" i]',
      '[class*="story" i]',
      '[class*="entry" i]',
      'main li',
      'ul > li',
      '.thing' // old reddit
    ];

    commonSelectors.forEach(function(sel) {
      try {
        var matches = Array.from(document.querySelectorAll(sel));
        if (matches.length >= 3 && matches.length <= 60) {
          // Check if at least 2 have links
          var withLinks = matches.filter(function(m) { return m.querySelector('a[href]'); });
          if (withLinks.length >= 2) {
            candidates.push({
              selector: sel,
              count: matches.length,
              sampleTitle: (withLinks[0].innerText || '').substring(0, 50).trim()
            });
          }
        }
      } catch(_) {}
    });

    return candidates.slice(0, 5);
  };
})();
`;

/**
 * Capture high-resolution JPEG snapshot from a BrowserWindow.
 */
async function captureSnapshot(win) {
  const image = await win.webContents.capturePage();
  const buffer = image.toJPEG(80);
  return 'data:image/jpeg;base64,' + buffer.toString('base64');
}

/**
 * Start a new remote wizard session for a custom site.
 */
async function startRemoteWizard(siteUrl) {
  if (!siteUrl || typeof siteUrl !== 'string') {
    throw new Error('Valid URL is required');
  }
  siteUrl = siteUrl.trim();
  if (!/^https?:\/\//i.test(siteUrl)) {
    siteUrl = 'https://' + siteUrl;
  }

  let parsedUrl;
  try {
    parsedUrl = new URL(siteUrl);
  } catch {
    throw new Error('Invalid URL format');
  }
  if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
    throw new Error('Only http:// and https:// URLs are supported');
  }
  const hostLower = parsedUrl.hostname.toLowerCase();
  if (
    hostLower === 'localhost' ||
    hostLower === '127.0.0.1' ||
    hostLower === '0.0.0.0' ||
    hostLower === '::1' ||
    hostLower === '[::1]' ||
    hostLower === '169.254.169.254'
  ) {
    throw new Error('Loopback and metadata addresses cannot be opened in the remote wizard');
  }

  // Enforce a cap on concurrent wizard windows by evicting the oldest idle session
  if (activeSessions.size >= MAX_ACTIVE_SESSIONS) {
    let oldestId = null;
    let oldestTime = Infinity;
    for (const [id, sess] of activeSessions.entries()) {
      if (sess.lastActive < oldestTime) {
        oldestTime = sess.lastActive;
        oldestId = id;
      }
    }
    if (oldestId) {
      destroySessionWindow(activeSessions.get(oldestId));
      activeSessions.delete(oldestId);
    }
  }

  const wizardId = crypto.randomBytes(12).toString('hex');

  const win = new BrowserWindow({
    width: 1280,
    height: 900,
    useContentSize: true,
    show: false,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
    },
  });

  // Prevent untrusted websites from opening visible pop-up windows on the host
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));

  const chromeUA = getRealisticUserAgent();
  win.webContents.setUserAgent(chromeUA);

  try {
    // Load URL with timeout and proper listener cleanup
    await new Promise((resolve, reject) => {
      let settled = false;
      const cleanup = () => {
        clearTimeout(timeout);
        if (!win.isDestroyed()) {
          win.webContents.removeListener('did-finish-load', onFinish);
          win.webContents.removeListener('did-fail-load', onFail);
        }
      };
      const done = (err) => {
        if (settled) return;
        settled = true;
        cleanup();
        if (err) reject(err);
        else resolve();
      };

      const timeout = setTimeout(() => {
        done(new Error(`Timed out loading ${siteUrl}`));
      }, 30000);

      const onFinish = () => done(null);
      const onFail = (_e, code, desc, _url, isMainFrame) => {
        if (!isMainFrame) return;
        if (code === -3 || code === -2 || code === -30) return;
        done(new Error(`Failed to load page: ${desc} (${code})`));
      };

      win.webContents.on('did-finish-load', onFinish);
      win.webContents.on('did-fail-load', onFail);

      win.loadURL(siteUrl).catch((err) => {
        if (err && (err.code === 'ERR_ABORTED' || err.errno === -3)) return;
        done(new Error(`Failed to load page: ${err ? err.message : 'unknown error'}`));
      });
    });

    // Wait 3.5s for dynamic content / SPAs to render
    await sleep(3500);
    if (win.isDestroyed()) throw new Error('Wizard window closed during load');

    // Inject helper script and gather initial page metadata in a single IPC round-trip
    const pageInfo = await win.webContents.executeJavaScript(`
      ${REMOTE_INJECT_JS}
      ({
        title: document.title || '',
        url: window.location.href || ${JSON.stringify(siteUrl)},
        candidates: window.__unsocial.detectCandidates(),
        scrollHeight: document.documentElement.scrollHeight || 900
      })
    `);

    const screenshot = await captureSnapshot(win);

    const session = {
      wizardId,
      win,
      siteUrl,
      pageUrl: pageInfo.url,
      pageTitle: pageInfo.title,
      lastActive: Date.now(),
      currentSelector: null,
      currentItems: [],
      scrollCount: 0,
      scrollSelector: null,
    };

    activeSessions.set(wizardId, session);

    return {
      wizardId,
      pageUrl: pageInfo.url,
      pageTitle: pageInfo.title,
      viewport: { width: 1280, height: 900, scrollHeight: pageInfo.scrollHeight },
      screenshot,
      candidates: pageInfo.candidates || [],
    };
  } catch (err) {
    try {
      if (!win.isDestroyed()) win.destroy();
    } catch (_) {}
    throw err;
  }
}

async function ensureHelpersInjected(win) {
  const hasHelpers = await win.webContents.executeJavaScript('Boolean(window.__unsocial && window.__unsocial.clearHighlights)');
  if (!hasHelpers) {
    await win.webContents.executeJavaScript(REMOTE_INJECT_JS);
  }
}

/**
 * Handle a tap or selector click on the remote custom wizard.
 */
async function clickRemoteWizard(wizardId, { x, y, percentX, percentY, selector }) {
  const session = activeSessions.get(wizardId);
  if (!session) throw new Error('Wizard session expired or not found. Please restart.');
  session.lastActive = Date.now();

  const win = session.win;
  if (!win || win.isDestroyed()) throw new Error('Wizard window is no longer active.');

  await ensureHelpersInjected(win);
  if (win.isDestroyed()) throw new Error('Wizard window is no longer active.');

  // Calculate target coordinates if finite percentages were sent
  let targetX = Number.isFinite(x) ? Math.round(x) : null;
  let targetY = Number.isFinite(y) ? Math.round(y) : null;
  if (Number.isFinite(percentX) && Number.isFinite(percentY)) {
    targetX = Math.round(Math.min(Math.max(percentX, 0), 1) * 1280);
    targetY = Math.round(Math.min(Math.max(percentY, 0), 1) * 900);
  }

  const result = await win.webContents.executeJavaScript(`
    (function() {
      var sel = ${JSON.stringify(selector || null)};
      var targetX = ${targetX !== null ? targetX : 'null'};
      var targetY = ${targetY !== null ? targetY : 'null'};

      window.__unsocial.clearHighlights();

      if (!sel && targetX !== null && targetY !== null) {
        var el = document.elementFromPoint(targetX, targetY);
        if (!el || el === document.body || el === document.documentElement) {
          return { error: 'No item found at tap point. Try tapping directly on a headline, image, or card.' };
        }
        var rep = window.__unsocial.findRepeatingContainer(el);
        if (!rep && el.parentElement) rep = window.__unsocial.findRepeatingContainer(el.parentElement);
        if (!rep && el.parentElement && el.parentElement.parentElement) {
          rep = window.__unsocial.findRepeatingContainer(el.parentElement.parentElement);
        }
        if (!rep) {
          return { error: 'Could not detect repeating pattern from this element. Try tapping another element.' };
        }
        sel = rep.selector;
        if (rep.container && rep.container.scrollIntoView) {
          rep.container.scrollIntoView({ behavior: 'instant', block: 'center' });
        }
      }

      if (!sel) return { error: 'No selector provided or detected' };

      var matches;
      try {
        matches = Array.from(document.querySelectorAll(sel));
      } catch (e) {
        return { error: 'Invalid CSS selector: ' + sel };
      }
      if (matches.length === 0) return { error: 'No items match selector: ' + sel };

      window.__unsocial.highlightElements(matches, '#4ade80');

      var items = [];
      matches.forEach(function(el) {
        ${EXTRACT_ITEM_JS}
        items.push(item);
      });

      return {
        selector: sel,
        count: matches.length,
        items: items
      };
    })();
  `);

  if (result.error) {
    return { error: result.error };
  }

  // Small pause for visual highlight outline to render before capturing
  await sleep(120);
  if (win.isDestroyed()) throw new Error('Wizard window is no longer active.');
  const screenshot = await captureSnapshot(win);

  session.currentSelector = result.selector;
  session.currentItems = result.items;

  return {
    selector: result.selector,
    count: result.count,
    items: result.items,
    screenshot,
  };
}

/**
 * Scroll down the page in the remote custom wizard.
 */
async function scrollRemoteWizard(wizardId, { scrollCount = 1 }) {
  const session = activeSessions.get(wizardId);
  if (!session) throw new Error('Wizard session expired or not found.');
  session.lastActive = Date.now();

  const win = session.win;
  if (!win || win.isDestroyed()) throw new Error('Wizard window is no longer active.');

  await ensureHelpersInjected(win);
  if (win.isDestroyed()) throw new Error('Wizard window is no longer active.');

  const scrolls = Math.min(Math.max(parseInt(scrollCount, 10) || 1, 1), 10);
  session.scrollCount = (session.scrollCount || 0) + scrolls;

  let detectedScrollSel = null;
  for (let i = 0; i < scrolls; i++) {
    if (win.isDestroyed()) throw new Error('Wizard window is no longer active.');
    const foundSel = await win.webContents.executeJavaScript(`
      (function() {
        var prevY = window.scrollY;
        window.scrollBy({ top: 750, behavior: 'instant' });
        if (window.scrollY > prevY) {
          return (window.__unsocial && window.__unsocial.detectedScrollContainer) || null;
        }
        window.__unsocial = window.__unsocial || {};
        var bestEl = window.__unsocial._scrollEl;
        if (!bestEl || !bestEl.isConnected || bestEl.scrollHeight <= bestEl.clientHeight + 50) {
          var allEls = document.querySelectorAll('md-content, main, [class*="scroll" i], [class*="wrapper" i], [class*="content" i], div');
          bestEl = null;
          var bestArea = 0;
          for (var j = 0; j < allEls.length; j++) {
            var el = allEls[j];
            if (el === document.body || el === document.documentElement) continue;
            if (el.scrollHeight > el.clientHeight + 50 && el.clientHeight > 200) {
              var area = el.clientWidth * el.clientHeight;
              if (area <= bestArea) continue;
              var style = window.getComputedStyle(el);
              if (style.overflowY === 'auto' || style.overflowY === 'scroll' || el.tagName === 'MD-CONTENT') {
                bestArea = area;
                bestEl = el;
              }
            }
          }
          window.__unsocial._scrollEl = bestEl;
          if (bestEl && window.__unsocial.getSimpleSelector) {
            window.__unsocial.detectedScrollContainer = window.__unsocial.getSimpleSelector(bestEl);
          }
        }
        if (bestEl) {
          bestEl.scrollBy({ top: 750, behavior: 'instant' });
        }
        return window.__unsocial.detectedScrollContainer || null;
      })();
    `);
    if (foundSel) detectedScrollSel = foundSel;
    await sleep(1500);
  }

  if (win.isDestroyed()) throw new Error('Wizard window is no longer active.');

  if (detectedScrollSel) {
    session.scrollSelector = detectedScrollSel;
  }

  // If we already have a selector, re-extract and re-highlight
  let updatedData = null;
  if (session.currentSelector) {
    updatedData = await win.webContents.executeJavaScript(`
      (function() {
        var sel = ${JSON.stringify(session.currentSelector)};
        var matches;
        try {
          matches = Array.from(document.querySelectorAll(sel));
        } catch (e) {
          return { count: 0, items: [] };
        }
        window.__unsocial.highlightElements(matches, '#4ade80');
        var items = [];
        matches.forEach(function(el) {
          ${EXTRACT_ITEM_JS}
          items.push(item);
        });
        return { count: matches.length, items: items };
      })();
    `);
    session.currentItems = updatedData.items;
  }

  await sleep(150);
  if (win.isDestroyed()) throw new Error('Wizard window is no longer active.');
  const screenshot = await captureSnapshot(win);

  return {
    selector: session.currentSelector,
    count: updatedData ? updatedData.count : 0,
    items: session.currentItems || [],
    screenshot,
    scrollCount: session.scrollCount,
  };
}

/**
 * Confirm and finalize the remote wizard session, returning data ready to create a feed.
 */
async function confirmRemoteWizard(wizardId, { feedName }) {
  const session = activeSessions.get(wizardId);
  if (!session) throw new Error('Wizard session expired or not found.');

  const win = session.win;
  const pageUrl = session.pageUrl;
  const selector = session.currentSelector;
  const items = session.currentItems || [];
  const scrollCount = session.scrollCount || 0;
  const finalFeedName = (feedName || '').trim() || deriveFeedName(pageUrl);

  if (!selector || items.length === 0) {
    throw new Error('Please select at least one item on the page first.');
  }

  const profileData = buildProfileData(items, finalFeedName, pageUrl);

  // Destroy window and cleanup
  try {
    if (win && !win.isDestroyed()) win.destroy();
  } catch (_) {}
  activeSessions.delete(wizardId);

  return {
    pageUrl,
    selector,
    feedName: finalFeedName,
    scrollSelector: session.scrollSelector || null,
    scrollCount,
    profileData,
  };
}

/**
 * Cancel and close a remote wizard session.
 */
function cancelRemoteWizard(wizardId) {
  const session = activeSessions.get(wizardId);
  if (session) {
    try {
      if (session.win && !session.win.isDestroyed()) session.win.destroy();
    } catch (_) {}
    activeSessions.delete(wizardId);
  }
  return { success: true };
}

module.exports = {
  startRemoteWizard,
  clickRemoteWizard,
  scrollRemoteWizard,
  confirmRemoteWizard,
  cancelRemoteWizard,
  closeAllRemoteWizards,
};
