const { Feed } = require('feed');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { app } = require('electron');
const { resolveFeedBaseUrl } = require('./feed-url-base');
const { getTwitterProfileUrl, normalizeTwitterUsername } = require('./scraper-twitter');
const { isMobilismUrl, extractMobilismAuthorFromText, formatMobilismTitle } = require('./scraper-custom');

// Strip XML 1.0 illegal control characters (keeps tab \x09, LF \x0A, CR \x0D)
const XML_ILLEGAL_CHARS_RE = /[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g;

function cleanXmlText(val) {
  if (val === null || val === undefined) return '';
  return String(val).replace(XML_ILLEGAL_CHARS_RE, '');
}

function sanitizeFeedKey(raw) {
  const cleaned = String(raw || '')
    .replace(/\.\./g, '-')
    .replace(/[\/\\?%*:|"<>#\0]/g, '-')
    .replace(/^-+|-+$/g, '');
  return cleaned || 'feed';
}

function sanitizeSafeUrl(url) {
  if (!url || typeof url !== 'string') return '';
  const trimmed = url.trim();
  if (!trimmed) return '';
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  return '';
}

async function writeFileAtomic(filePath, content) {
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  await fs.promises.writeFile(tmpPath, content, 'utf-8');
  try {
    await fs.promises.rename(tmpPath, filePath);
  } catch (err) {
    // Fallback for platforms where rename over an existing file can fail transiently
    try { await fs.promises.unlink(tmpPath); } catch (_) {}
    await fs.promises.writeFile(filePath, content, 'utf-8');
  }
}

function getPlatformMeta(platform, username, profileData, twitterHandle) {
  switch (platform) {
    case 'twitter':
      return {
        siteUrl: getTwitterProfileUrl(twitterHandle || username),
        favicon: 'https://abs.twimg.com/icons/apple-touch-icon-192x192.png',
        label: 'Twitter / X',
      };
    case 'facebook':
      return {
        siteUrl: `https://www.facebook.com/${username}`,
        favicon: 'https://www.facebook.com/images/fb_icon_325x325.png',
        label: username.startsWith('groups/')
          ? 'Facebook Group'
          : username.startsWith('events/')
            ? 'Facebook Event'
            : 'Facebook',
      };
    case 'linkedin':
      return {
        siteUrl: (username.startsWith('company/') || username.startsWith('showcase/') || username.startsWith('school/'))
          ? `https://www.linkedin.com/${username}`
          : `https://www.linkedin.com/in/${username}`,
        favicon: 'https://upload.wikimedia.org/wikipedia/commons/c/ca/LinkedIn_logo_initials.png',
        label: username.startsWith('company/')
          ? 'LinkedIn Company'
          : username.startsWith('showcase/')
            ? 'LinkedIn Showcase'
            : username.startsWith('school/')
              ? 'LinkedIn School'
              : 'LinkedIn',
      };
    case 'txt':
      return {
        siteUrl: profileData.biography || '',
        favicon: 'https://cdn-icons-png.flaticon.com/512/337/337956.png',
        label: 'Text',
      };
    case 'custom':
      return {
        siteUrl: profileData.biography || `https://${username}`,
        favicon: 'https://cdn-icons-png.flaticon.com/512/1006/1006771.png',
        label: 'Custom',
      };
    case 'reddit':
      return {
        siteUrl: profileData.fullUrl || profileData.siteUrl || (username.startsWith('http') ? username : `https://www.reddit.com/${username}`),
        favicon: 'https://www.redditstatic.com/shreddit/assets/favicon/192x192.png',
        label: 'Reddit',
      };
    case 'telegram':
      return {
        siteUrl: profileData.fullUrl || (username.startsWith('c/') ? `https://t.me/${username}` : `https://t.me/s/${username}`),
        favicon: 'https://telegram.org/img/apple-touch-icon.png',
        label: (username.startsWith('c/') || username.startsWith('invite/') || profileData.isPrivate)
          ? 'Telegram Private Channel'
          : 'Telegram',
      };
    case 'calendar':
      return {
        siteUrl: profileData.siteUrl || profileData.fullUrl || '',
        favicon: 'https://cdn-icons-png.flaticon.com/512/2693/2693507.png',
        label: profileData.calendarProviderLabel || 'Calendar',
      };
    case 'instagram-stories':
      return {
        siteUrl: `https://www.instagram.com/stories/${username}/`,
        favicon: 'https://www.instagram.com/static/images/ico/favicon-192.png/68d99ba29cc8.png',
        label: 'Instagram Stories',
      };
    case 'instagram':
    default:
      return {
        siteUrl: `https://www.instagram.com/${username}/`,
        favicon: 'https://www.instagram.com/static/images/ico/favicon-192.png/68d99ba29cc8.png',
        label: 'Instagram',
      };
  }
}

/**
 * Compile filter phrases once per feed generation instead of re-compiling
 * a RegExp for every (post, phrase) pair.
 */
function compileFilterMatchers(filterKeywords) {
  const phrases = (Array.isArray(filterKeywords) ? filterKeywords : [])
    .map((w) => String(w).trim())
    .filter(Boolean);

  return phrases.map((cleanPhrase) => {
    const escaped = cleanPhrase.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const startsWithWordChar = /^[\p{L}\p{N}_]/u.test(cleanPhrase);
    const endsWithWordChar = /[\p{L}\p{N}_]$/u.test(cleanPhrase);
    const startPattern = startsWithWordChar ? '(?<![\\p{L}\\p{N}_])' : '';
    const endPattern = endsWithWordChar ? '(?![\\p{L}\\p{N}_])' : '';
    try {
      const regex = new RegExp(`${startPattern}${escaped}${endPattern}`, 'iu');
      return (text) => typeof text === 'string' && text.length > 0 && regex.test(text);
    } catch (_) {
      const lower = cleanPhrase.toLowerCase();
      return (text) => typeof text === 'string' && text.length > 0 && text.toLowerCase().includes(lower);
    }
  });
}

/**
 * Generate an RSS/Atom feed XML file for a given profile.
 * Feeds are stored in the app's userData directory under `feeds/`.
 * @param {string} username
 * @param {object} profileData
 * @param {object} store
 * @param {string} platform
 */
async function generateFeed(username, profileData, store, platform) {
  platform = platform || 'instagram';
  username = String(username || '');
  profileData = profileData && typeof profileData === 'object' ? profileData : {};

  const feedDir = getFeedDir();
  await fs.promises.mkdir(feedDir, { recursive: true });

  const twitterHandle = platform === 'twitter'
    ? ((profileData.fullUrl && /(?:x|twitter)\.com\//i.test(profileData.fullUrl)
        ? normalizeTwitterUsername(profileData.fullUrl)
        : '') || normalizeTwitterUsername(profileData.username || username))
    : '';

  const meta = getPlatformMeta(platform, username, profileData, twitterHandle);
  const siteUrl = meta.siteUrl;
  const feedBase = resolveFeedBaseUrl(store);
  const feedToken = (store && typeof store.get === 'function') ? (store.get('feedToken') || '') : '';
  const mediaTokenSuffix = feedToken ? `?token=${encodeURIComponent(feedToken)}` : '';
  const resolveStoryOrRemoteUrl = (rawUrl) => {
    if (!rawUrl || typeof rawUrl !== 'string') return '';
    const trimmed = rawUrl.trim();
    if (!trimmed) return '';
    if (trimmed.startsWith('/feed/media/')) {
      return `${feedBase}${trimmed}${mediaTokenSuffix}`;
    }
    return sanitizeSafeUrl(trimmed);
  };
  const feedKey = sanitizeFeedKey(profileData.feedKey || username);
  const selfUrl = `${feedBase}/feed/${encodeURIComponent(feedKey)}`;

  const feedTitle = cleanXmlText(
    platform === 'reddit' || platform === 'calendar'
      ? (profileData.alias || profileData.fullName || username)
      : `${profileData.fullName || username} (@${username}) – ${meta.label}`
  );

  const rawPosts = Array.isArray(profileData.posts) ? profileData.posts : [];

  // Cache raw/unfiltered profile data to disk for fast regeneration on filter or alias updates
  try {
    const dataPath = path.join(feedDir, `${feedKey}.data.json`);
    const dataToSave = {
      username: (platform === 'twitter' && twitterHandle) ? twitterHandle : username,
      platform,
      fullName: profileData.fullName,
      biography: profileData.biography,
      profilePicUrl: profileData.profilePicUrl,
      fullUrl: profileData.fullUrl,
      siteUrl,
      alias: profileData.alias,
      feedKey,
      directExternalLink: profileData.directExternalLink,
      calendarProvider: profileData.calendarProvider,
      calendarProviderLabel: profileData.calendarProviderLabel,
      eventFirstSeenMap: profileData.eventFirstSeenMap,
      posts: rawPosts,
    };
    await writeFileAtomic(dataPath, JSON.stringify(dataToSave));
  } catch (err) {
    console.warn(`[RSS] Failed to write cache ${feedKey}.data.json:`, err.message);
  }

  // Resolve filter phrases from profileData or stored feed (platform-aware match)
  const storedFeeds = (store && typeof store.get === 'function') ? (store.get('feeds') || []) : [];
  const feedEntry = storedFeeds.find(
    (f) => (f.platform || 'instagram') === platform && ((f.feedKey || f.username) === feedKey || f.username === username)
  ) || storedFeeds.find((f) => (f.feedKey || f.username) === feedKey);

  const filterKeywords = profileData.filterKeywords || (feedEntry && feedEntry.filterKeywords) || [];
  const filterMatchers = compileFilterMatchers(filterKeywords);

  const isMobilismFeed = platform === 'custom' && (
    isMobilismUrl(profileData.fullUrl) ||
    isMobilismUrl(profileData.siteUrl) ||
    isMobilismUrl(profileData.biography) ||
    isMobilismUrl(feedEntry && (feedEntry.fullUrl || feedEntry.url)) ||
    rawPosts.some((p) => isMobilismUrl(p && p.permalink))
  );

  const resolvePostTitle = (post, displayCaption) => {
    let resolved = post.title || truncate(displayCaption || `Post by ${username}`, 120);
    if (isMobilismFeed) {
      const mobAuthor = (post.author && String(post.author).trim()) ||
        extractMobilismAuthorFromText(post.caption || '', post.title || '');
      if (mobAuthor) {
        resolved = formatMobilismTitle(resolved, mobAuthor);
      }
    }
    return cleanXmlText(resolved);
  };

  // Pre-compute caption & title once per post during filtering
  const preparedPosts = [];
  for (const post of rawPosts) {
    if (!post || typeof post !== 'object') continue;
    const rawCaption = cleanXmlText(post.caption || '');
    const isAiGuess = isAccessibilityCaption(rawCaption);
    const displayCaption = isAiGuess ? '' : rawCaption;
    const title = resolvePostTitle(post, displayCaption);

    if (filterMatchers.length > 0) {
      let excluded = false;
      for (const matches of filterMatchers) {
        if (matches(title) || (post.title && matches(post.title))) {
          excluded = true;
          break;
        }
      }
      if (excluded) continue;
    }

    const tsMs = post.timestamp ? new Date(post.timestamp).getTime() : NaN;
    preparedPosts.push({
      post,
      rawCaption,
      isAiGuess,
      displayCaption,
      title,
      tsMs: Number.isFinite(tsMs) ? tsMs : NaN,
    });
  }

  let latestTs = -Infinity;
  for (const entry of preparedPosts) {
    if (Number.isFinite(entry.tsMs) && entry.tsMs > latestTs) {
      latestTs = entry.tsMs;
    }
  }
  const feedUpdated = Number.isFinite(latestTs) ? new Date(latestTs) : new Date();

  const feed = new Feed({
    title: feedTitle,
    description: cleanXmlText(profileData.biography || `${meta.label} posts from ${username}`),
    id: siteUrl || selfUrl,
    link: siteUrl || selfUrl,
    language: 'en',
    image: meta.favicon,
    favicon: meta.favicon,
    updated: feedUpdated,
    feedLinks: {
      rss: selfUrl,
      atom: `${selfUrl}?format=atom`,
    },
    author: {
      name: cleanXmlText(profileData.fullName || username),
      link: siteUrl || selfUrl,
    },
  });

  const maxItems = platform === 'instagram-stories' ? 200 : (platform === 'calendar' ? 50 : 25);
  const itemLimit = Math.min(preparedPosts.length, maxItems);
  for (let i = 0; i < itemLimit; i++) {
    const { post, rawCaption, isAiGuess, displayCaption, title, tsMs } = preparedPosts[i];
    const altText = isAiGuess ? escapeHtml(rawCaption) : (post.accessibilityCaption ? escapeHtml(post.accessibilityCaption) : 'Post image');
    const mediaList = Array.isArray(post.media) ? post.media : null;
    const rawPostImg =
      post.localImagePath ||
      post.imageUrl ||
      post.displayUrl ||
      (Array.isArray(post.images) && post.images[0]) ||
      (mediaList && mediaList.find((m) => m && m.type === 'image')?.url);
    let postImg = platform === 'instagram-stories' ? resolveStoryOrRemoteUrl(rawPostImg) : rawPostImg;
    const rawPostVid = post.localVideoPath || post.videoUrl || (mediaList && mediaList.find((m) => m && m.type === 'video')?.url);
    const postVid = platform === 'instagram-stories' ? resolveStoryOrRemoteUrl(rawPostVid) : rawPostVid;
    const postAud = post.audioUrl || (mediaList && mediaList.find((m) => m && m.type === 'audio')?.url);
    const isVideo = Boolean(post.isVideo || postVid);
    const isAudio = Boolean(post.isAudio || postAud);

    const extractedAuthor = (post.author && String(post.author).trim()) ||
      (isMobilismFeed ? extractMobilismAuthorFromText(rawCaption, post.title || '') : '');
    const cleanAuthor = cleanXmlText(extractedAuthor.replace(/^u\//i, ''));
    const authorLine = cleanAuthor
      ? (platform === 'reddit' ? `Posted by u/${escapeHtml(cleanAuthor)} · ` : `Posted by ${escapeHtml(cleanAuthor)} · `)
      : '';
    const rawLikes = (post.score !== undefined ? post.score : post.likes) ?? 0;
    const rawComments = (post.commentCount !== undefined ? post.commentCount : post.comments) ?? 0;
    const likesNum = Number(rawLikes);
    const commentsNum = Number(rawComments);
    const formattedLikes = Number.isFinite(likesNum) ? likesNum.toLocaleString() : escapeHtml(rawLikes);
    const formattedComments = Number.isFinite(commentsNum) ? commentsNum.toLocaleString() : escapeHtml(rawComments);
    let statsHtml = `<p><small>${authorLine}${platform === 'reddit' ? '🔺' : '❤️'} ${formattedLikes} · 💬 ${formattedComments}</small></p>`;

    const safePermalink = sanitizeSafeUrl(post.permalink);
    const safeExternalUrl = sanitizeSafeUrl(post.externalUrl);
    const isDirectExternal = Boolean(profileData.directExternalLink && safeExternalUrl && safeExternalUrl !== safePermalink);
    const primaryLink = isDirectExternal ? safeExternalUrl : (safePermalink || siteUrl || selfUrl);
    const primaryId = (platform === 'calendar' && post.id)
      ? cleanXmlText(post.id)
      : (platform === 'instagram-stories' && post.id)
        ? cleanXmlText(safePermalink || `ig-story:${username}:${post.id}`)
        : (safePermalink || `${siteUrl || selfUrl}#${post.id || i}`);

    const ytId = extractYouTubeId(safeExternalUrl || post.contentHref);

    let imageHtml = '';
    if (Array.isArray(post.images) && post.images.length > 1) {
      imageHtml = post.images
        .map((imgUrl) => sanitizeSafeUrl(imgUrl))
        .filter(Boolean)
        .map((imgUrl) => `<p><img src="${escapeHtml(imgUrl)}" alt="${altText}" style="max-width:100%;" /></p>`)
        .join('');
    } else if (postImg && sanitizeSafeUrl(postImg)) {
      // For video stories with a local/remote video player, use the image as <video poster="...">
      // instead of rendering a duplicate full-size image above the video player.
      if (!(platform === 'instagram-stories' && isVideo && postVid && sanitizeSafeUrl(postVid))) {
        imageHtml = `<p><img src="${escapeHtml(sanitizeSafeUrl(postImg))}" alt="${altText}" style="max-width:100%;" /></p>`;
      }
    }
    let videoHtml = '';
    if (isVideo && postVid && sanitizeSafeUrl(postVid)) {
      const safeVid = sanitizeSafeUrl(postVid);
      const safePoster = postImg && sanitizeSafeUrl(postImg) ? sanitizeSafeUrl(postImg) : '';
      if (platform === 'instagram-stories') {
        const durLabel = post.videoDuration ? ` (${escapeHtml(post.videoDuration)}s)` : '';
        videoHtml = `<p><video src="${escapeHtml(safeVid)}"${safePoster ? ` poster="${escapeHtml(safePoster)}"` : ''} controls playsinline preload="metadata" style="max-width:100%; border-radius:8px;"></video></p><p>🎬 <a href="${escapeHtml(safeVid)}" target="_blank" rel="noopener"><strong>Open Story Video${durLabel}</strong></a></p>`;
      } else {
        videoHtml = `<p><video src="${escapeHtml(safeVid)}" controls style="max-width:100%;"></video></p>`;
      }
    }

    let storyMetaHtml = '';
    if (platform === 'instagram-stories') {
      const durLabel = post.videoDuration ? ` (${post.videoDuration}s)` : '';
      const metaParts = [isVideo ? `🎬 Video Story${durLabel}` : '📸 Photo Story'];
      if (post.stickers && typeof post.stickers === 'object') {
        if (Array.isArray(post.stickers.locations) && post.stickers.locations.length > 0) {
          metaParts.push(`📍 ${post.stickers.locations.join(', ')}`);
        }
        if (post.stickers.music) {
          metaParts.push(`🎵 ${post.stickers.music}`);
        }
        if (Array.isArray(post.stickers.mentions) && post.stickers.mentions.length > 0) {
          metaParts.push(post.stickers.mentions.map((m) => `@${m}`).join(' '));
        }
        if (Array.isArray(post.stickers.hashtags) && post.stickers.hashtags.length > 0) {
          metaParts.push(post.stickers.hashtags.map((h) => `#${h}`).join(' '));
        }
      }
      statsHtml = `<p><small>${escapeHtml(metaParts.join(' · '))}</small></p>`;

      if (Array.isArray(post.storyLinks) && post.storyLinks.length > 0) {
        storyMetaHtml = post.storyLinks
          .map((l) => {
            const u = sanitizeSafeUrl(l && l.url);
            if (!u) return '';
            const lbl = (l.title && String(l.title).trim()) || u;
            return `<p>🔗 <a href="${escapeHtml(u)}" target="_blank" rel="noopener">${escapeHtml(lbl)}</a></p>`;
          })
          .filter(Boolean)
          .join('');
      }
    }
    const audioHtml = isAudio && postAud && sanitizeSafeUrl(postAud)
      ? `<p><audio src="${escapeHtml(sanitizeSafeUrl(postAud))}" controls style="width:100%;"></audio></p>`
      : '';
    let telegramMediaActionHtml = '';
    if (platform === 'telegram' && safePermalink) {
      if (isVideo) {
        const durSuffix = post.videoDuration ? ` (${escapeHtml(post.videoDuration)})` : '';
        telegramMediaActionHtml = `<p>🎬 <a href="${escapeHtml(safePermalink)}" target="_blank" rel="noopener"><strong>Watch Video on Telegram${durSuffix}</strong></a></p>`;
      } else if (isAudio) {
        const audSuffix = post.audioTitle ? `: ${escapeHtml(post.audioTitle)}` : '';
        telegramMediaActionHtml = `<p>🎵 <a href="${escapeHtml(safePermalink)}" target="_blank" rel="noopener"><strong>Listen to Audio on Telegram${audSuffix}</strong></a></p>`;
      }
    }
    let bodyTextForHtml = displayCaption;
    if (telegramMediaActionHtml && bodyTextForHtml) {
      bodyTextForHtml = bodyTextForHtml.replace(/^(?:🎬|🎵|🎤)\s+[^\n]+(?:\n\n|\n|$)/, '').trim();
    }
    const captionHtml = bodyTextForHtml && bodyTextForHtml !== post.title && bodyTextForHtml !== `u/${post.author}` && bodyTextForHtml !== post.externalUrl
      ? `<p>${escapeHtml(bodyTextForHtml).replace(/\n/g, '<br/>')}</p>`
      : '';

    let externalMediaHtml = '';
    if (isDirectExternal) {
      const discussionLabel = platform === 'reddit' ? 'View Discussion on Reddit' : 'View Discussion';
      const discussionHtml = safePermalink
        ? `<p>💬 <a href="${escapeHtml(safePermalink)}" target="_blank" rel="noopener">${discussionLabel} (${formattedComments} comments)</a></p>`
        : '';
      if (ytId) {
        if (!postImg) {
          postImg = `https://img.youtube.com/vi/${ytId}/hqdefault.jpg`;
        }
        externalMediaHtml = `
<p><iframe width="100%" height="360" src="https://www.youtube-nocookie.com/embed/${ytId}" frameborder="0" allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture" allowfullscreen style="max-width:100%; aspect-ratio:16/9; border-radius:8px;"></iframe></p>
<p><a href="${escapeHtml(safeExternalUrl)}" target="_blank" rel="noopener"><img src="https://img.youtube.com/vi/${ytId}/hqdefault.jpg" alt="${escapeHtml(title)}" style="max-width:100%; border-radius:8px;" /></a></p>
<p>▶️ <a href="${escapeHtml(safeExternalUrl)}" target="_blank" rel="noopener"><strong>Watch Video (${escapeHtml(safeExternalUrl)})</strong></a></p>
${discussionHtml}
`;
        imageHtml = '';
        videoHtml = '';
      } else {
        externalMediaHtml = `
<p>🔗 <a href="${escapeHtml(safeExternalUrl)}" target="_blank" rel="noopener"><strong>Open Source: ${escapeHtml(safeExternalUrl)}</strong></a></p>
${discussionHtml}
`;
      }
    } else if (platform !== 'instagram-stories') {
      const extUrl = safeExternalUrl && safeExternalUrl !== safePermalink ? safeExternalUrl : null;
      if (extUrl) {
        externalMediaHtml = `<p><a href="${escapeHtml(extUrl)}" target="_blank" rel="noopener">🔗 View Source Article</a></p>`;
      }
    }

    const itemContent = (platform === 'calendar' && post.contentHtml)
      ? cleanXmlText(post.contentHtml)
      : `${imageHtml}${videoHtml}${audioHtml}${telegramMediaActionHtml}${storyMetaHtml}${externalMediaHtml}${captionHtml}${statsHtml}`;

    const safePostImg = sanitizeSafeUrl(postImg) || undefined;
    const safePostVid = sanitizeSafeUrl(postVid) || undefined;
    const feedItem = {
      title,
      id: primaryId,
      link: primaryLink,
      description: truncate(displayCaption || title, 300),
      content: itemContent,
      date: Number.isFinite(tsMs) ? new Date(tsMs) : feedUpdated,
      author: [
        {
          name: cleanAuthor
            ? (platform === 'reddit' ? `u/${cleanAuthor}` : cleanAuthor)
            : cleanXmlText(profileData.fullName || username),
          link: (cleanAuthor && platform === 'reddit')
            ? `https://www.reddit.com/user/${encodeURIComponent(cleanAuthor)}`
            : (siteUrl || selfUrl),
        },
      ],
    };

    if (platform === 'instagram-stories') {
      if (isVideo && safePostVid) {
        feedItem.video = {
          url: safePostVid,
          type: post.localVideoMime || 'video/mp4',
          length: Number(post.localVideoSize) || 0,
        };
      } else if (safePostImg) {
        feedItem.image = {
          url: safePostImg,
          type: post.localImageMime || 'image/jpeg',
          length: Number(post.localImageSize) || 0,
        };
      }
    } else {
      feedItem.image = safePostImg;
    }

    feed.addItem(feedItem);
  }

  // Write both RSS 2.0 and Atom atomically
  let rssXml = cleanXmlText(feed.rss2());
  // Fix unescaped ampersands in enclosure URLs (preserving existing valid entities)
  // and normalize invalid image MIME types for extensionless CDN URLs
  rssXml = rssXml.replace(/<enclosure\s+url="([^"]+)"/g, (_match, url) => {
    const fixedUrl = url.replace(/&(?!amp;|lt;|gt;|quot;|apos;|#\d+;|#x[0-9a-fA-F]+;)/g, '&amp;');
    return `<enclosure url="${fixedUrl}"`;
  });
  rssXml = rssXml.replace(/type="image\/(?!(?:jpeg|png|gif|webp|svg\+xml|avif|bmp)")[^"]*"/g, 'type="image/jpeg"');
  const atomXml = cleanXmlText(feed.atom1());

  await Promise.all([
    writeFileAtomic(path.join(feedDir, `${feedKey}.rss.xml`), rssXml),
    writeFileAtomic(path.join(feedDir, `${feedKey}.atom.xml`), atomXml),
  ]);

  return { rss: rssXml, atom: atomXml, postCount: preparedPosts.length, rawPostCount: rawPosts.length };
}

function getFeedDir() {
  if (app && typeof app.getPath === 'function') {
    return path.join(app.getPath('userData'), 'feeds');
  }
  return path.join(os.tmpdir(), 'unsocial-feeds');
}

function truncate(str, max) {
  const s = String(str || '');
  if (s.length <= max) return s;
  return s.slice(0, max - 1) + '…';
}

function escapeHtml(text) {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function isAccessibilityCaption(text) {
  if (!text || typeof text !== 'string') return false;
  const trimmed = text.trim();
  if (/^Photo (?:by|shared by) .+ on [A-Za-z]+ \d{1,2}, \d{4}\./i.test(trimmed)) return true;
  if (/^May be (?:an? |the )?(?:image|cartoon|graphic|photo|illustration|drawing|poster|text) of /i.test(trimmed)) return true;
  if (/^No photo description available/i.test(trimmed)) return true;
  return false;
}

function extractYouTubeId(url) {
  if (!url || typeof url !== 'string') return null;
  const m = url.match(/(?:youtu\.be\/|youtube\.com\/(?:watch\?(?:.*&)?v=|(?:embed|v|shorts)\/))([a-zA-Z0-9_-]{11})/i);
  return m ? m[1] : null;
}

module.exports = { generateFeed, getFeedDir };

