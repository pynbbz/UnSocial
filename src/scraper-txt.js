const { net } = require('electron');

/**
 * Fetch and parse a remote .txt changelog file into RSS-compatible profile data.
 * No login required — uses a simple HTTP GET.
 *
 * Supports changelog formats where entries look like:
 *   VERSION - DATE
 *   Description line 1
 *   Description line 2
 *
 * The parser detects version headers by looking for lines that start with a
 * digit and contain " - " followed by a recognisable date.
 */
async function scrapeTxtFile(url) {
  const text = await fetchText(url);
  const entries = parseChangelog(text, url);

  // Derive a friendly name from the URL (without query/hash)
  let hostName = '';
  let fileName = 'changelog.txt';
  try {
    const u = new URL(url);
    hostName = u.hostname.replace(/^www\./, '');
    fileName = u.pathname.split('/').filter(Boolean).pop() || 'changelog.txt';
  } catch (_) {
    hostName = url;
    fileName = String(url).split(/[?#]/)[0].split('/').pop() || 'changelog.txt';
  }

  return {
    fullName: `${hostName} – ${fileName}`,
    biography: `Changelog from ${url}`,
    posts: entries,
  };
}

// ── HTTP fetch using Electron's net module ────────────────────────────────

function fetchText(url) {
  return new Promise((resolve, reject) => {
    let settled = false;
    let request = null;
    let timer = null;

    const finish = (err, value) => {
      if (settled) return;
      settled = true;
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      if (err) reject(err);
      else resolve(value);
    };

    try {
      request = net.request(url);
      const chunks = [];

      request.on('response', (response) => {
        if (response.statusCode >= 400) {
          try { request.abort(); } catch (_) {}
          finish(new Error(`HTTP ${response.statusCode} fetching ${url}`));
          return;
        }
        response.on('data', (chunk) => {
          chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
        });
        response.on('end', () => finish(null, Buffer.concat(chunks).toString('utf-8')));
        response.on('error', (err) => finish(err));
      });

      request.on('error', (err) => finish(new Error(`Network error fetching ${url}: ${err.message}`)));
      timer = setTimeout(() => {
        try { if (request) request.abort(); } catch (_) {}
        finish(new Error(`Timeout fetching ${url}`));
      }, 15000);
      request.end();
    } catch (err) {
      finish(err);
    }
  });
}

// ── Changelog parser ──────────────────────────────────────────────────────

// Matches lines like:
//   7.6.5.0 - 11 Feb 2026
//   v2.3.1 - January 5, 2025
//   1.0 - 2025-01-15
//   7.6.4.9 - 10 Feb 2026 (macOS)
const VERSION_LINE_RE = /^v?(\d+[\d.]*\S*)\s*[-–—]\s*(.+)/i;

// Date patterns we try to parse from the header
const MONTH_NAMES = {
  jan: 0, january: 0,
  feb: 1, february: 1,
  mar: 2, march: 2,
  apr: 3, april: 3,
  may: 4,
  jun: 5, june: 5,
  jul: 6, july: 6,
  aug: 7, august: 7,
  sep: 8, september: 8,
  oct: 9, october: 9,
  nov: 10, november: 10,
  dec: 11, december: 11,
};

function parseDateString(raw) {
  // Strip trailing parenthetical like "(macOS)" or "(Windows)"
  const cleaned = raw.replace(/\s*\(.*?\)\s*$/, '').trim();

  // Try ISO-style: 2025-01-15
  const isoMatch = cleaned.match(/(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (isoMatch) {
    return new Date(+isoMatch[1], +isoMatch[2] - 1, +isoMatch[3]);
  }

  // Try "11 Feb 2026" or "Feb 11, 2026" or "February 5, 2025"
  const dmy = cleaned.match(/(\d{1,2})\s+([A-Za-z]+)\s+(\d{4})/);
  if (dmy) {
    const m = MONTH_NAMES[dmy[2].toLowerCase()];
    if (m !== undefined) return new Date(+dmy[3], m, +dmy[1]);
  }

  const mdy = cleaned.match(/([A-Za-z]+)\s+(\d{1,2}),?\s+(\d{4})/);
  if (mdy) {
    const m = MONTH_NAMES[mdy[1].toLowerCase()];
    if (m !== undefined) return new Date(+mdy[3], m, +mdy[2]);
  }

  // Fallback: let JS try only if string contains a 4-digit year
  if (/\b\d{4}\b/.test(cleaned)) {
    const d = new Date(cleaned);
    if (!isNaN(d.getTime())) return d;
  }
  return null;
}

function parseChangelog(text, sourceUrl) {
  const lines = text.split(/\r?\n/);
  const entries = [];
  let current = null;
  const versionCounts = new Map();

  for (const line of lines) {
    const versionMatch = line.match(VERSION_LINE_RE);
    const parsedDate = versionMatch ? parseDateString(versionMatch[2]) : null;

    // Require a valid date on version headers when already inside an entry so
    // numbered body lines like "1 - Fixed bug" don't falsely split entries.
    if (versionMatch && (parsedDate || !current)) {
      if (current) entries.push(current);

      const version = versionMatch[1];
      const seenCount = (versionCounts.get(version) || 0) + 1;
      versionCounts.set(version, seenCount);
      const uniqueAnchor = seenCount > 1 ? `${version}-${seenCount}` : version;

      current = {
        id: uniqueAnchor,
        version,
        title: line.trim(),
        bodyLines: [],
        timestamp: parsedDate ? parsedDate.toISOString() : new Date().toISOString(),
        timestampEstimated: !parsedDate,
        permalink: `${sourceUrl}#${encodeURIComponent(uniqueAnchor)}`,
      };
    } else if (current) {
      // Continuation line — skip leading blanks before first content
      if (current.bodyLines.length === 0 && line.trim() === '') continue;
      current.bodyLines.push(line);
    }
    // Lines before the first version header are ignored (e.g. notes)
  }
  if (current) entries.push(current);

  // Trim trailing blank lines from each entry's body
  for (const e of entries) {
    while (e.bodyLines.length && e.bodyLines[e.bodyLines.length - 1].trim() === '') {
      e.bodyLines.pop();
    }
  }

  // Convert to the profileData.posts format used by the rest of the app
  return entries.map((e) => ({
    id: e.id,
    shortcode: e.id,
    title: e.title,
    caption: e.bodyLines.length > 0
      ? `${e.title}\n${e.bodyLines.join('\n')}`
      : e.title,
    timestamp: e.timestamp,
    timestampEstimated: e.timestampEstimated || false,
    permalink: e.permalink,
    imageUrl: '',
    isVideo: false,
    videoUrl: '',
    likes: 0,
    comments: 0,
  }));
}

module.exports = { scrapeTxtFile };
