const fs = require('fs');
const os = require('os');
const path = require('path');
const { getRealisticUserAgent } = require('./user-agent');

let electronApp = null;
try {
  ({ app: electronApp } = require('electron'));
} catch (_) {
  electronApp = null;
}

/**
 * Default retention duration (in days) for locally downloaded Instagram Story
 * images and videos. Stories expire on Instagram after 24 hours; UnSocial
 * keeps local copies for at least this many days before deleting them to keep
 * storage usage low.
 *
 * Easily changed by:
 *   1. Editing DEFAULT_STORY_RETENTION_DAYS below, OR
 *   2. Setting the `storyRetentionDays` value in Settings / config.json, OR
 *   3. Setting the `UNSOCIAL_STORY_RETENTION_DAYS` environment variable.
 */
const DEFAULT_STORY_RETENTION_DAYS = 7;

const MIN_STORY_RETENTION_DAYS = 1;
const MAX_STORY_RETENTION_DAYS = 365;
const MS_PER_DAY = 24 * 60 * 60 * 1000;

// Safety caps for individual story media downloads
const MAX_MEDIA_BYTES = 100 * 1024 * 1024; // 100 MB
const IMAGE_DOWNLOAD_TIMEOUT_MS = 20000;
const VIDEO_DOWNLOAD_TIMEOUT_MS = 45000;

const MIME_TO_EXT = {
  'image/jpeg': '.jpg',
  'image/jpg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
  'image/gif': '.gif',
  'image/avif': '.avif',
  'video/mp4': '.mp4',
  'video/webm': '.webm',
  'video/quicktime': '.mov',
};

const EXT_TO_MIME = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.avif': 'image/avif',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime',
};

/**
 * Parse a retention-days value into a bounded number, or return null if invalid.
 */
function parseRetentionDays(value) {
  if (value === null || value === undefined || value === '') return null;
  const num = Number(value);
  if (!Number.isFinite(num) || num < MIN_STORY_RETENTION_DAYS) return null;
  return Math.min(MAX_STORY_RETENTION_DAYS, Math.round(num * 100) / 100);
}

/**
 * Resolve the effective story media retention duration in days.
 * Priority: UNSOCIAL_STORY_RETENTION_DAYS env var > store setting > DEFAULT_STORY_RETENTION_DAYS.
 */
function getStoryRetentionDays(store) {
  const envDays = parseRetentionDays(process.env.UNSOCIAL_STORY_RETENTION_DAYS);
  if (envDays !== null) return envDays;

  if (store && typeof store.get === 'function') {
    const storeDays = parseRetentionDays(store.get('storyRetentionDays'));
    if (storeDays !== null) return storeDays;
  }

  return DEFAULT_STORY_RETENTION_DAYS;
}

function getStoryRetentionMs(store) {
  return Math.round(getStoryRetentionDays(store) * MS_PER_DAY);
}

/**
 * Root directory for locally archived Instagram story media.
 */
function getStoryMediaRootDir() {
  if (electronApp && typeof electronApp.getPath === 'function') {
    try {
      return path.join(electronApp.getPath('userData'), 'story-media');
    } catch (_) {}
  }
  return path.join(os.tmpdir(), 'unsocial-story-media');
}

/**
 * Sanitize an Instagram username into a safe directory segment.
 */
function sanitizeStoryUserKey(username) {
  const cleaned = String(username || '')
    .trim()
    .toLowerCase()
    .replace(/^@+/, '')
    .replace(/[^a-z0-9._-]/g, '-')
    .replace(/\.{2,}/g, '-')
    .replace(/^-+|-+$/g, '');
  return cleaned || 'unknown-user';
}

/**
 * Sanitize a story ID into a safe filename stem.
 */
function sanitizeStoryId(rawId) {
  const cleaned = String(rawId || '')
    .trim()
    .split('_')[0]
    .replace(/[^a-zA-Z0-9_-]/g, '');
  return cleaned || `story-${Date.now()}`;
}

function getUserStoryMediaDir(username, rootDir = getStoryMediaRootDir()) {
  return path.join(rootDir, sanitizeStoryUserKey(username));
}

function getUserStoryIndexPath(username, rootDir = getStoryMediaRootDir()) {
  return path.join(getUserStoryMediaDir(username, rootDir), 'stories.json');
}

async function writeFileAtomic(filePath, data, encoding) {
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  if (encoding) {
    await fs.promises.writeFile(tmpPath, data, encoding);
  } else {
    await fs.promises.writeFile(tmpPath, data);
  }
  try {
    await fs.promises.rename(tmpPath, filePath);
  } catch (_) {
    try { await fs.promises.unlink(tmpPath); } catch (_) {}
    if (encoding) {
      await fs.promises.writeFile(filePath, data, encoding);
    } else {
      await fs.promises.writeFile(filePath, data);
    }
  }
}

function guessExtension(contentType, url, isVideo) {
  if (contentType && typeof contentType === 'string') {
    const cleanMime = contentType.split(';')[0].trim().toLowerCase();
    if (MIME_TO_EXT[cleanMime]) return MIME_TO_EXT[cleanMime];
  }
  if (url && typeof url === 'string') {
    try {
      const ext = path.extname(new URL(url).pathname).toLowerCase();
      if (EXT_TO_MIME[ext]) return ext;
    } catch (_) {}
  }
  return isVideo ? '.mp4' : '.jpg';
}

function getMimeForFilename(filename, fallback = 'application/octet-stream') {
  const ext = path.extname(String(filename || '')).toLowerCase();
  return EXT_TO_MIME[ext] || fallback;
}

/**
 * Download a story image or video anonymously (NO Instagram session cookies)
 * directly from Instagram's pre-signed CDN URL and save it atomically to disk.
 *
 * @param {string} url - Pre-signed CDN URL
 * @param {string} dir - Target user directory
 * @param {string} baseName - Filename stem without extension (e.g. "<storyId>" or "<storyId>.poster")
 * @param {object} [opts]
 * @param {boolean} [opts.isVideo=false]
 * @param {Function} [opts.fetchImpl=global.fetch]
 * @returns {Promise<{ filename: string, mime: string, size: number } | null>}
 */
async function downloadStoryMediaAnonymous(url, dir, baseName, { isVideo = false, fetchImpl = null } = {}) {
  if (!url || typeof url !== 'string' || !/^https?:\/\//i.test(url)) {
    return null;
  }

  const doFetch = fetchImpl || global.fetch;
  if (typeof doFetch !== 'function') {
    throw new Error('fetch is not available for downloading story media');
  }

  await fs.promises.mkdir(dir, { recursive: true });

  const timeoutMs = isVideo ? VIDEO_DOWNLOAD_TIMEOUT_MS : IMAGE_DOWNLOAD_TIMEOUT_MS;
  const attempts = [
    // Attempt 1: completely clean, cookieless, no referer
    {
      'User-Agent': getRealisticUserAgent(),
      'Accept': isVideo ? 'video/mp4,video/*;q=0.9,*/*;q=0.8' : 'image/avif,image/webp,image/jpeg,image/*,*/*;q=0.8',
    },
    // Attempt 2: cookieless with bare origin referer in case CDN checks referer
    {
      'User-Agent': getRealisticUserAgent(),
      'Accept': '*/*',
      'Referer': 'https://www.instagram.com/',
    },
  ];

  let lastErr = null;
  for (const headers of attempts) {
    try {
      const res = await doFetch(url, {
        method: 'GET',
        headers,
        credentials: 'omit', // Strictly anonymous: never send Instagram session cookies to CDN
        redirect: 'follow',
        signal: AbortSignal.timeout(timeoutMs),
      });

      if (!res.ok) {
        lastErr = new Error(`HTTP ${res.status}`);
        if (res.status === 403 || res.status === 401) {
          continue; // Try fallback headers
        }
        break;
      }

      const contentType = res.headers && typeof res.headers.get === 'function'
        ? (res.headers.get('content-type') || '')
        : '';

      // Reject HTML error pages masquerading as 200 OK
      if (/^text\/html/i.test(contentType)) {
        lastErr = new Error('CDN returned HTML instead of media');
        continue;
      }

      const contentLength = res.headers && typeof res.headers.get === 'function'
        ? Number(res.headers.get('content-length') || 0)
        : 0;
      if (Number.isFinite(contentLength) && contentLength > MAX_MEDIA_BYTES) {
        lastErr = new Error(`Media exceeds max size (${contentLength} bytes)`);
        break;
      }

      const arrayBuf = await res.arrayBuffer();
      const buffer = Buffer.from(arrayBuf);
      if (buffer.length === 0) {
        lastErr = new Error('Empty media response');
        continue;
      }
      if (buffer.length > MAX_MEDIA_BYTES) {
        lastErr = new Error(`Media exceeds max size (${buffer.length} bytes)`);
        break;
      }

      const ext = guessExtension(contentType, url, isVideo);
      const filename = `${baseName}${ext}`;
      const filePath = path.join(dir, filename);
      await writeFileAtomic(filePath, buffer);

      const mime = getMimeForFilename(filename, isVideo ? 'video/mp4' : 'image/jpeg');
      return { filename, mime, size: buffer.length };
    } catch (err) {
      lastErr = err;
    }
  }

  console.warn(`[StoryStorage] Failed to download ${isVideo ? 'video' : 'image'} for ${baseName}:`, lastErr ? lastErr.message : 'unknown error');
  return null;
}

async function fileExistsNonEmpty(filePath) {
  try {
    const stat = await fs.promises.stat(filePath);
    return stat.isFile() && stat.size > 0 ? stat.size : 0;
  } catch (_) {
    return 0;
  }
}

async function safeUnlink(filePath) {
  try {
    const stat = await fs.promises.stat(filePath);
    await fs.promises.unlink(filePath);
    return stat.size || 0;
  } catch (_) {
    return 0;
  }
}

/**
 * Load a user's persisted story archive index from disk.
 */
async function loadUserStoryArchive(username, rootDir = getStoryMediaRootDir()) {
  const indexPath = getUserStoryIndexPath(username, rootDir);
  try {
    const raw = await fs.promises.readFile(indexPath, 'utf-8');
    const parsed = JSON.parse(raw);
    if (parsed && Array.isArray(parsed.stories)) {
      return parsed;
    }
  } catch (_) {}
  return {
    username: sanitizeStoryUserKey(username),
    fullName: username,
    biography: '',
    profilePicUrl: '',
    igUserId: null,
    updatedAt: null,
    stories: [],
  };
}

/**
 * Determine whether an archived story is still within the retention window.
 * Anchors on the later of `savedAt` and `timestamp` so locally downloaded media
 * is always kept for at least the full retention period from download time.
 */
function isStoryWithinRetention(story, cutoffMs) {
  if (!story || typeof story !== 'object') return false;
  const savedMs = story.savedAt ? new Date(story.savedAt).getTime() : NaN;
  const takenMs = story.timestamp ? new Date(story.timestamp).getTime() : NaN;
  const anchorMs = Math.max(
    Number.isFinite(savedMs) ? savedMs : -Infinity,
    Number.isFinite(takenMs) ? takenMs : -Infinity
  );
  if (!Number.isFinite(anchorMs)) return false;
  return anchorMs >= cutoffMs;
}

/**
 * Build the relative media route path served by feed-server.js.
 * Example: "/feed/media/stories/natgeo/34567890.mp4"
 */
function buildStoryMediaRelativePath(username, filename) {
  if (!filename) return '';
  const safeUser = sanitizeStoryUserKey(username);
  return `/feed/media/stories/${encodeURIComponent(safeUser)}/${encodeURIComponent(filename)}`;
}

/**
 * Synchronize newly scraped active stories for a user with local disk storage:
 *  1. Loads previously archived stories for this user.
 *  2. Downloads images/videos (and video posters) locally for any new stories
 *     or stories whose local files are missing.
 *  3. Merges active stories with still-retained older stories (which have
 *     already expired on Instagram after 24h).
 *  4. Prunes stories older than the retention window and deletes their local
 *     media files (plus any unreferenced orphan files in the user's folder).
 *  5. Saves updated stories.json and returns the retained stories sorted newest-first.
 */
async function syncUserStories(username, profileMeta, activeStories, store, options = {}) {
  const rootDir = options.rootDir || getStoryMediaRootDir();
  const fetchImpl = options.fetchImpl || null;
  const nowMs = typeof options.nowMs === 'number' ? options.nowMs : Date.now();
  const retentionMs = typeof options.retentionMs === 'number'
    ? options.retentionMs
    : getStoryRetentionMs(store);
  const cutoffMs = nowMs - retentionMs;

  const safeUser = sanitizeStoryUserKey(username);
  const userDir = getUserStoryMediaDir(safeUser, rootDir);
  await fs.promises.mkdir(userDir, { recursive: true });

  const archive = await loadUserStoryArchive(safeUser, rootDir);
  const byId = new Map();
  for (const existing of archive.stories) {
    if (!existing || !existing.id) continue;
    byId.set(String(existing.id), { ...existing });
  }

  const nowIso = new Date(nowMs).toISOString();

  for (const rawStory of (Array.isArray(activeStories) ? activeStories : [])) {
    if (!rawStory) continue;
    const storyId = sanitizeStoryId(rawStory.storyPk || rawStory.id);
    const existing = byId.get(storyId);

    const record = existing
      ? {
          ...existing,
          // Refresh mutable metadata while keeping original savedAt & local files
          title: rawStory.title || existing.title,
          caption: rawStory.caption || existing.caption || '',
          accessibilityCaption: rawStory.accessibilityCaption || existing.accessibilityCaption || '',
          timestamp: rawStory.timestamp || existing.timestamp || nowIso,
          expiringAt: rawStory.expiringAt || existing.expiringAt || null,
          videoDuration: rawStory.videoDuration ?? existing.videoDuration ?? null,
          permalink: rawStory.permalink || existing.permalink,
          externalUrl: rawStory.externalUrl || existing.externalUrl || null,
          storyLinks: Array.isArray(rawStory.storyLinks) && rawStory.storyLinks.length > 0
            ? rawStory.storyLinks
            : (existing.storyLinks || []),
          stickers: rawStory.stickers || existing.stickers || null,
          remoteImageUrl: rawStory.imageUrl || existing.remoteImageUrl || '',
          remoteVideoUrl: rawStory.videoUrl || existing.remoteVideoUrl || '',
          isVideo: Boolean(rawStory.isVideo || existing.isVideo),
        }
      : {
          id: storyId,
          storyPk: storyId,
          username: profileMeta?.username || username,
          isVideo: Boolean(rawStory.isVideo),
          title: rawStory.title || '',
          caption: rawStory.caption || '',
          accessibilityCaption: rawStory.accessibilityCaption || '',
          timestamp: rawStory.timestamp || nowIso,
          savedAt: nowIso,
          expiringAt: rawStory.expiringAt || null,
          videoDuration: rawStory.videoDuration ?? null,
          permalink: rawStory.permalink || `https://www.instagram.com/stories/${encodeURIComponent(username)}/${storyId}/`,
          externalUrl: rawStory.externalUrl || null,
          storyLinks: Array.isArray(rawStory.storyLinks) ? rawStory.storyLinks : [],
          stickers: rawStory.stickers || null,
          localImageFile: null,
          localImageMime: null,
          localImageSize: 0,
          localVideoFile: null,
          localVideoMime: null,
          localVideoSize: 0,
          remoteImageUrl: rawStory.imageUrl || '',
          remoteVideoUrl: rawStory.videoUrl || '',
        };

    // Ensure local video is downloaded (for video stories)
    if (record.isVideo && record.remoteVideoUrl) {
      const existingVidSize = record.localVideoFile
        ? await fileExistsNonEmpty(path.join(userDir, record.localVideoFile))
        : 0;
      if (existingVidSize > 0) {
        record.localVideoSize = existingVidSize;
      } else {
        const downloadedVid = await downloadStoryMediaAnonymous(
          record.remoteVideoUrl,
          userDir,
          storyId,
          { isVideo: true, fetchImpl }
        );
        if (downloadedVid) {
          record.localVideoFile = downloadedVid.filename;
          record.localVideoMime = downloadedVid.mime;
          record.localVideoSize = downloadedVid.size;
        }
      }
    }

    // Ensure local image (photo story OR poster thumbnail for video story) is downloaded
    if (record.remoteImageUrl) {
      const existingImgSize = record.localImageFile
        ? await fileExistsNonEmpty(path.join(userDir, record.localImageFile))
        : 0;
      if (existingImgSize > 0) {
        record.localImageSize = existingImgSize;
      } else {
        const stem = record.isVideo ? `${storyId}.poster` : storyId;
        const downloadedImg = await downloadStoryMediaAnonymous(
          record.remoteImageUrl,
          userDir,
          stem,
          { isVideo: false, fetchImpl }
        );
        if (downloadedImg) {
          record.localImageFile = downloadedImg.filename;
          record.localImageMime = downloadedImg.mime;
          record.localImageSize = downloadedImg.size;
        }
      }
    }

    byId.set(storyId, record);
  }

  // Separate retained vs expired stories
  const retained = [];
  const referencedFiles = new Set(['stories.json']);
  let deletedFiles = 0;
  let freedBytes = 0;

  for (const story of byId.values()) {
    if (isStoryWithinRetention(story, cutoffMs)) {
      // Refresh on-disk file presence check so broken links aren't emitted
      if (story.localImageFile) {
        const sz = await fileExistsNonEmpty(path.join(userDir, story.localImageFile));
        if (sz > 0) {
          story.localImageSize = sz;
          referencedFiles.add(story.localImageFile);
        } else {
          story.localImageFile = null;
          story.localImageSize = 0;
        }
      }
      if (story.localVideoFile) {
        const sz = await fileExistsNonEmpty(path.join(userDir, story.localVideoFile));
        if (sz > 0) {
          story.localVideoSize = sz;
          referencedFiles.add(story.localVideoFile);
        } else {
          story.localVideoFile = null;
          story.localVideoSize = 0;
        }
      }
      retained.push(story);
    } else {
      if (story.localImageFile) {
        const freed = await safeUnlink(path.join(userDir, story.localImageFile));
        if (freed > 0) {
          deletedFiles += 1;
          freedBytes += freed;
        }
      }
      if (story.localVideoFile) {
        const freed = await safeUnlink(path.join(userDir, story.localVideoFile));
        if (freed > 0) {
          deletedFiles += 1;
          freedBytes += freed;
        }
      }
    }
  }

  // Sweep any unreferenced/orphan files in this user's directory
  try {
    const dirFiles = await fs.promises.readdir(userDir);
    for (const file of dirFiles) {
      if (referencedFiles.has(file)) continue;
      const freed = await safeUnlink(path.join(userDir, file));
      if (freed > 0) {
        deletedFiles += 1;
        freedBytes += freed;
      }
    }
  } catch (_) {}

  // Sort newest first
  retained.sort((a, b) => {
    const aMs = new Date(a.timestamp || a.savedAt || 0).getTime();
    const bMs = new Date(b.timestamp || b.savedAt || 0).getTime();
    return bMs - aMs;
  });

  const nextArchive = {
    username: profileMeta?.username || archive.username || username,
    fullName: profileMeta?.fullName || archive.fullName || username,
    biography: profileMeta?.biography ?? archive.biography ?? '',
    profilePicUrl: profileMeta?.profilePicUrl || archive.profilePicUrl || '',
    igUserId: profileMeta?.igUserId || archive.igUserId || null,
    updatedAt: nowIso,
    stories: retained,
  };

  await writeFileAtomic(getUserStoryIndexPath(safeUser, rootDir), JSON.stringify(nextArchive, null, 2), 'utf-8');

  // Map retained archive records into standard UnSocial post objects for rss-generator
  const posts = retained.map((story) => mapArchiveStoryToPost(safeUser, story));

  return {
    archive: nextArchive,
    posts,
    deletedFiles,
    freedBytes,
  };
}

/**
 * Convert an archived story record into the post object shape expected by rss-generator.js.
 */
function mapArchiveStoryToPost(username, story) {
  const safeUser = sanitizeStoryUserKey(username);
  const localImagePath = story.localImageFile ? buildStoryMediaRelativePath(safeUser, story.localImageFile) : '';
  const localVideoPath = story.localVideoFile ? buildStoryMediaRelativePath(safeUser, story.localVideoFile) : '';

  return {
    id: story.id,
    storyPk: story.storyPk || story.id,
    title: story.title || '',
    caption: story.caption || '',
    accessibilityCaption: story.accessibilityCaption || '',
    timestamp: story.timestamp,
    savedAt: story.savedAt,
    expiringAt: story.expiringAt || null,
    isVideo: Boolean(story.isVideo),
    videoDuration: story.videoDuration ?? null,
    permalink: story.permalink,
    externalUrl: story.externalUrl || null,
    storyLinks: Array.isArray(story.storyLinks) ? story.storyLinks : [],
    stickers: story.stickers || null,
    // Relative local paths resolved to full URLs (with feedBase & token) in rss-generator.js
    localImagePath,
    localVideoPath,
    localImageMime: story.localImageMime || (story.localImageFile ? getMimeForFilename(story.localImageFile, 'image/jpeg') : null),
    localVideoMime: story.localVideoMime || (story.localVideoFile ? getMimeForFilename(story.localVideoFile, 'video/mp4') : null),
    localImageSize: story.localImageSize || 0,
    localVideoSize: story.localVideoSize || 0,
    // Fallback remote URLs only if local download failed
    imageUrl: localImagePath || story.remoteImageUrl || '',
    videoUrl: localVideoPath || story.remoteVideoUrl || null,
  };
}

/**
 * Global cleanup sweep across all user story directories.
 * Prunes stories & media files older than the retention duration, and removes
 * orphaned directories for deleted feeds (when activeStoryUsernames is provided).
 */
async function cleanupExpiredStoryMedia(store, activeStoryUsernames = null, options = {}) {
  const rootDir = options.rootDir || getStoryMediaRootDir();
  const nowMs = typeof options.nowMs === 'number' ? options.nowMs : Date.now();
  const retentionMs = typeof options.retentionMs === 'number'
    ? options.retentionMs
    : getStoryRetentionMs(store);
  const cutoffMs = nowMs - retentionMs;

  const activeSet = Array.isArray(activeStoryUsernames)
    ? new Set(activeStoryUsernames.map((u) => sanitizeStoryUserKey(u)))
    : null;

  let deletedFiles = 0;
  let freedBytes = 0;
  const affectedUsers = [];

  let entries = [];
  try {
    entries = await fs.promises.readdir(rootDir, { withFileTypes: true });
  } catch (_) {
    return { deletedFiles: 0, freedBytes: 0, affectedUsers: [] };
  }

  for (const entry of entries) {
    const entryPath = path.join(rootDir, entry.name);
    if (!entry.isDirectory()) {
      // Stray file at root level older than retention
      try {
        const stat = await fs.promises.stat(entryPath);
        if (stat.mtimeMs < cutoffMs) {
          freedBytes += await safeUnlink(entryPath);
          deletedFiles += 1;
        }
      } catch (_) {}
      continue;
    }

    const userKey = entry.name;
    // Remove entire folder if its feed was deleted
    if (activeSet && !activeSet.has(userKey)) {
      const stats = await computeDirStats(entryPath);
      try {
        await fs.promises.rm(entryPath, { recursive: true, force: true });
        deletedFiles += stats.fileCount;
        freedBytes += stats.totalBytes;
      } catch (_) {}
      continue;
    }

    const indexPath = path.join(entryPath, 'stories.json');
    let archive = null;
    try {
      archive = JSON.parse(await fs.promises.readFile(indexPath, 'utf-8'));
    } catch (_) {}

    if (archive && Array.isArray(archive.stories)) {
      const originalCount = archive.stories.length;
      const retained = [];
      const referencedFiles = new Set(['stories.json']);

      for (const story of archive.stories) {
        if (isStoryWithinRetention(story, cutoffMs)) {
          if (story.localImageFile) referencedFiles.add(story.localImageFile);
          if (story.localVideoFile) referencedFiles.add(story.localVideoFile);
          retained.push(story);
        } else {
          if (story.localImageFile) {
            const freed = await safeUnlink(path.join(entryPath, story.localImageFile));
            if (freed > 0) {
              deletedFiles += 1;
              freedBytes += freed;
            }
          }
          if (story.localVideoFile) {
            const freed = await safeUnlink(path.join(entryPath, story.localVideoFile));
            if (freed > 0) {
              deletedFiles += 1;
              freedBytes += freed;
            }
          }
        }
      }

      // Sweep any unreferenced files in the user folder
      try {
        const files = await fs.promises.readdir(entryPath);
        for (const f of files) {
          if (referencedFiles.has(f)) continue;
          const freed = await safeUnlink(path.join(entryPath, f));
          if (freed > 0) {
            deletedFiles += 1;
            freedBytes += freed;
          }
        }
      } catch (_) {}

      if (retained.length !== originalCount) {
        archive.stories = retained;
        archive.updatedAt = new Date(nowMs).toISOString();
        try {
          await writeFileAtomic(indexPath, JSON.stringify(archive, null, 2), 'utf-8');
        } catch (_) {}
        affectedUsers.push({
          userKey,
          username: archive.username || userKey,
          archive,
          posts: retained.map((s) => mapArchiveStoryToPost(userKey, s)),
        });
      }
    } else {
      // No valid stories.json: prune any files with mtime older than retention
      try {
        const files = await fs.promises.readdir(entryPath);
        for (const f of files) {
          const full = path.join(entryPath, f);
          const stat = await fs.promises.stat(full);
          if (stat.isFile() && stat.mtimeMs < cutoffMs) {
            freedBytes += await safeUnlink(full);
            deletedFiles += 1;
          }
        }
      } catch (_) {}
    }
  }

  return { deletedFiles, freedBytes, affectedUsers };
}

/**
 * Delete all locally archived story media for a given Instagram username
 * (called when the user deletes an instagram-stories feed).
 */
async function deleteUserStoryMedia(username, rootDir = getStoryMediaRootDir()) {
  const userDir = getUserStoryMediaDir(username, rootDir);
  try {
    await fs.promises.rm(userDir, { recursive: true, force: true });
    return true;
  } catch (_) {
    return false;
  }
}

async function computeDirStats(dirPath) {
  let fileCount = 0;
  let totalBytes = 0;
  try {
    const entries = await fs.promises.readdir(dirPath, { withFileTypes: true });
    for (const entry of entries) {
      const full = path.join(dirPath, entry.name);
      if (entry.isDirectory()) {
        const sub = await computeDirStats(full);
        fileCount += sub.fileCount;
        totalBytes += sub.totalBytes;
      } else if (entry.isFile() && entry.name !== 'stories.json') {
        try {
          const st = await fs.promises.stat(full);
          fileCount += 1;
          totalBytes += st.size || 0;
        } catch (_) {}
      }
    }
  } catch (_) {}
  return { fileCount, totalBytes };
}

async function getStoryStorageStats(store, rootDir = getStoryMediaRootDir()) {
  const stats = await computeDirStats(rootDir);
  return {
    fileCount: stats.fileCount,
    totalBytes: stats.totalBytes,
    retentionDays: getStoryRetentionDays(store),
    defaultRetentionDays: DEFAULT_STORY_RETENTION_DAYS,
    envOverride: parseRetentionDays(process.env.UNSOCIAL_STORY_RETENTION_DAYS) !== null,
  };
}

module.exports = {
  DEFAULT_STORY_RETENTION_DAYS,
  MIN_STORY_RETENTION_DAYS,
  MAX_STORY_RETENTION_DAYS,
  MS_PER_DAY,
  parseRetentionDays,
  getStoryRetentionDays,
  getStoryRetentionMs,
  getStoryMediaRootDir,
  sanitizeStoryUserKey,
  sanitizeStoryId,
  getUserStoryMediaDir,
  getUserStoryIndexPath,
  getMimeForFilename,
  buildStoryMediaRelativePath,
  downloadStoryMediaAnonymous,
  loadUserStoryArchive,
  isStoryWithinRetention,
  mapArchiveStoryToPost,
  syncUserStories,
  cleanupExpiredStoryMedia,
  deleteUserStoryMedia,
  getStoryStorageStats,
};
