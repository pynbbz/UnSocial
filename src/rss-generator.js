const { Feed } = require('feed');
const fs = require('fs');
const path = require('path');
const { app } = require('electron');
const { resolveFeedBaseUrl } = require('./feed-url-base');
const { getTwitterProfileUrl, normalizeTwitterUsername } = require('./scraper-twitter');
const { isMobilismUrl, extractMobilismAuthorFromText, formatMobilismTitle } = require('./scraper-custom');

/**
 * Generate an RSS/Atom feed XML file for a given profile.
 * Feeds are stored in the app's userData directory under `feeds/`.
 * @param {string} platform - 'instagram' or 'twitter'
 */
async function generateFeed(username, profileData, store, platform) {
  platform = platform || 'instagram';
  username = String(username || '');
  const feedDir = getFeedDir();
  if (!fs.existsSync(feedDir)) {
    fs.mkdirSync(feedDir, { recursive: true });
  }

  const twitterHandle = platform === 'twitter'
    ? ((profileData && profileData.fullUrl && /(?:x|twitter)\.com\//i.test(profileData.fullUrl)
        ? normalizeTwitterUsername(profileData.fullUrl)
        : '') || normalizeTwitterUsername((profileData && profileData.username) || username))
    : '';

  // Platform-specific metadata
  const platformMeta = {
    instagram: {
      siteUrl: `https://www.instagram.com/${username}/`,
      favicon: 'https://www.instagram.com/static/images/ico/favicon-192.png/68d99ba29cc8.png',
      label: 'Instagram',
    },
    twitter: {
      siteUrl: getTwitterProfileUrl(twitterHandle || username),
      favicon: 'https://abs.twimg.com/icons/apple-touch-icon-192x192.png',
      label: 'Twitter / X',
    },
    facebook: {
      siteUrl: `https://www.facebook.com/${username}`,
      favicon: 'https://www.facebook.com/images/fb_icon_325x325.png',
      label: username.startsWith('groups/') ? 'Facebook Group' :
             username.startsWith('events/') ? 'Facebook Event' : 'Facebook',
    },
    linkedin: {
      siteUrl: (username.startsWith('company/') || username.startsWith('showcase/') || username.startsWith('school/'))
        ? `https://www.linkedin.com/${username}`
        : `https://www.linkedin.com/in/${username}`,
      favicon: 'https://upload.wikimedia.org/wikipedia/commons/c/ca/LinkedIn_logo_initials.png',
      label: username.startsWith('company/') ? 'LinkedIn Company' :
             username.startsWith('showcase/') ? 'LinkedIn Showcase' :
             username.startsWith('school/') ? 'LinkedIn School' : 'LinkedIn',
    },
    txt: {
      siteUrl: profileData.biography || '',
      favicon: 'https://cdn-icons-png.flaticon.com/512/337/337956.png',
      label: 'Text',
    },
    custom: {
      siteUrl: profileData.biography || `https://${username}`,
      favicon: 'https://cdn-icons-png.flaticon.com/512/1006/1006771.png',
      label: 'Custom',
    },
    reddit: {
      siteUrl: profileData.fullUrl || profileData.siteUrl || (username.startsWith('http') ? username : `https://www.reddit.com/${username}`),
      favicon: 'https://www.redditstatic.com/shreddit/assets/favicon/192x192.png',
      label: 'Reddit',
    },
    telegram: {
      siteUrl: profileData.fullUrl || (username.startsWith('c/') ? `https://t.me/${username}` : `https://t.me/s/${username}`),
      favicon: 'https://telegram.org/img/apple-touch-icon.png',
      label: (username.startsWith('c/') || username.startsWith('invite/') || profileData.isPrivate)
        ? 'Telegram Private Channel'
        : 'Telegram',
    },
    calendar: {
      siteUrl: profileData.siteUrl || profileData.fullUrl || '',
      favicon: 'https://cdn-icons-png.flaticon.com/512/2693/2693507.png',
      label: profileData.calendarProviderLabel || 'Calendar',
    },
  };

  const meta = platformMeta[platform] || platformMeta.instagram;
  const siteUrl = meta.siteUrl;
  const feedBase = resolveFeedBaseUrl(store);
  const feedKey = profileData.feedKey || username.replace(/[\/\\?%*:|"<>]/g, '-');
  const selfUrl = `${feedBase}/feed/${feedKey}`;

  const feedTitle = platform === 'reddit' || platform === 'calendar'
    ? (profileData.alias || profileData.fullName || username)
    : `${profileData.fullName || username} (@${username}) – ${meta.label}`;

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
      posts: profileData.posts || []
    };
    fs.writeFileSync(dataPath, JSON.stringify(dataToSave), 'utf-8');
  } catch (_) {}

  // Resolve filter phrases from profileData or stored feed
  const feedEntry = (store && typeof store.get === 'function')
    ? (store.get('feeds') || []).find(f => (f.feedKey || f.username) === feedKey || f.username === username)
    : null;
  const filterKeywords = (profileData && profileData.filterKeywords)
    || (feedEntry && feedEntry.filterKeywords)
    || [];
  const activeFilters = (Array.isArray(filterKeywords) ? filterKeywords : [])
    .map(w => String(w).trim())
    .filter(Boolean);

  const rawPosts = Array.isArray(profileData.posts) ? profileData.posts : [];
  const isMobilismFeed = platform === 'custom' && (
    isMobilismUrl(profileData.fullUrl) ||
    isMobilismUrl(profileData.siteUrl) ||
    isMobilismUrl(profileData.biography) ||
    isMobilismUrl(feedEntry && (feedEntry.fullUrl || feedEntry.url)) ||
    rawPosts.some(p => isMobilismUrl(p && p.permalink))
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
    return resolved;
  };

  const filteredPosts = rawPosts.filter(post => {
    const rawCaption = post.caption || '';
    const isAiGuess = isAccessibilityCaption(rawCaption);
    const displayCaption = isAiGuess ? '' : rawCaption;
    const title = resolvePostTitle(post, displayCaption);

    if (activeFilters.length > 0) {
      for (const phrase of activeFilters) {
        if (matchesFilterPhrase(title, phrase) || (post.title && matchesFilterPhrase(post.title, phrase))) {
          return false;
        }
      }
    }
    return true;
  });

  const validTimestamps = filteredPosts
    .map(p => p.timestamp ? new Date(p.timestamp).getTime() : NaN)
    .filter(ms => !isNaN(ms));
  const feedUpdated = validTimestamps.length > 0
    ? new Date(Math.max(...validTimestamps))
    : new Date();

  const feed = new Feed({
    title: feedTitle,
    description: profileData.biography || `${meta.label} posts from ${username}`,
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
      name: profileData.fullName || username,
      link: siteUrl || selfUrl,
    },
  });

  const maxItems = platform === 'calendar' ? 50 : 25;
  for (let i = 0; i < Math.min(filteredPosts.length, maxItems); i++) {
    const post = filteredPosts[i];
    const rawCaption = post.caption || '';
    const isAiGuess = isAccessibilityCaption(rawCaption);
    const displayCaption = isAiGuess ? '' : rawCaption;

    const title = resolvePostTitle(post, displayCaption);
    const altText = isAiGuess ? escapeHtml(rawCaption) : 'Post image';
    let postImg =
      post.imageUrl ||
      post.displayUrl ||
      (Array.isArray(post.images) && post.images[0]) ||
      (post.media && post.media.find(m => m.type === 'image')?.url);
    const postVid = post.videoUrl || (post.media && post.media.find(m => m.type === 'video')?.url);
    const postAud = post.audioUrl || (post.media && post.media.find(m => m.type === 'audio')?.url);
    const isVideo = Boolean(post.isVideo || postVid);
    const isAudio = Boolean(post.isAudio || postAud);

    const extractedAuthor = (post.author && String(post.author).trim()) ||
      (isMobilismFeed ? extractMobilismAuthorFromText(rawCaption, post.title || '') : '');
    const cleanAuthor = extractedAuthor.replace(/^u\//i, '');
    const authorLine = cleanAuthor
      ? (platform === 'reddit' ? `Posted by u/${escapeHtml(cleanAuthor)} · ` : `Posted by ${escapeHtml(cleanAuthor)} · `)
      : '';
    const likesCount = (post.score !== undefined ? post.score : post.likes) ?? 0;
    const commentsCount = (post.commentCount !== undefined ? post.commentCount : post.comments) ?? 0;
    const formattedLikes = Number(likesCount).toLocaleString();
    const formattedComments = Number(commentsCount).toLocaleString();
    const statsHtml = `<p><small>${authorLine}${platform === 'reddit' ? '🔺' : '❤️'} ${formattedLikes} · 💬 ${formattedComments}</small></p>`;

    const isDirectExternal = Boolean(profileData.directExternalLink && post.externalUrl && post.externalUrl !== post.permalink);
    const primaryLink = isDirectExternal ? post.externalUrl : (post.permalink || siteUrl || selfUrl);
    const primaryId = (platform === 'calendar' && post.id)
      ? post.id
      : (post.permalink || `${siteUrl || selfUrl}#${post.id || i}`);

    const ytId = extractYouTubeId(post.externalUrl || post.contentHref);

    let imageHtml = '';
    if (Array.isArray(post.images) && post.images.length > 1) {
      imageHtml = post.images
        .map((imgUrl) => `<p><img src="${escapeHtml(imgUrl)}" alt="${altText}" style="max-width:100%;" /></p>`)
        .join('');
    } else if (postImg) {
      imageHtml = `<p><img src="${escapeHtml(postImg)}" alt="${altText}" style="max-width:100%;" /></p>`;
    }
    let videoHtml = isVideo && postVid
      ? `<p><video src="${escapeHtml(postVid)}" controls style="max-width:100%;"></video></p>`
      : '';
    let audioHtml = isAudio && postAud
      ? `<p><audio src="${escapeHtml(postAud)}" controls style="width:100%;"></audio></p>`
      : '';
    let telegramMediaActionHtml = '';
    if (platform === 'telegram' && post.permalink) {
      if (isVideo) {
        const durSuffix = post.videoDuration ? ` (${escapeHtml(post.videoDuration)})` : '';
        telegramMediaActionHtml = `<p>🎬 <a href="${escapeHtml(post.permalink)}" target="_blank" rel="noopener"><strong>Watch Video on Telegram${durSuffix}</strong></a></p>`;
      } else if (isAudio) {
        const audSuffix = post.audioTitle ? `: ${escapeHtml(post.audioTitle)}` : '';
        telegramMediaActionHtml = `<p>🎵 <a href="${escapeHtml(post.permalink)}" target="_blank" rel="noopener"><strong>Listen to Audio on Telegram${audSuffix}</strong></a></p>`;
      }
    }
    let bodyTextForHtml = displayCaption;
    if (telegramMediaActionHtml && bodyTextForHtml) {
      // Remove the leading media summary line if telegramMediaActionHtml already renders the clickable media header
      bodyTextForHtml = bodyTextForHtml.replace(/^(?:🎬|🎵|🎤)\s+[^\n]+(?:\n\n|\n|$)/, '').trim();
    }
    const captionHtml = bodyTextForHtml && bodyTextForHtml !== post.title && bodyTextForHtml !== `u/${post.author}` && bodyTextForHtml !== post.externalUrl
      ? `<p>${escapeHtml(bodyTextForHtml).replace(/\n/g, '<br/>')}</p>`
      : '';

    let externalMediaHtml = '';
    if (isDirectExternal) {
      if (ytId) {
        if (!postImg) {
          postImg = `https://img.youtube.com/vi/${ytId}/hqdefault.jpg`;
        }
        externalMediaHtml = `
<p><iframe width="100%" height="360" src="https://www.youtube-nocookie.com/embed/${ytId}" frameborder="0" allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture" allowfullscreen style="max-width:100%; aspect-ratio:16/9; border-radius:8px;"></iframe></p>
<p><a href="${escapeHtml(post.externalUrl)}" target="_blank" rel="noopener"><img src="https://img.youtube.com/vi/${ytId}/hqdefault.jpg" alt="${escapeHtml(title)}" style="max-width:100%; border-radius:8px;" /></a></p>
<p>▶️ <a href="${escapeHtml(post.externalUrl)}" target="_blank" rel="noopener"><strong>Watch Video (${escapeHtml(post.externalUrl)})</strong></a></p>
<p>💬 <a href="${escapeHtml(post.permalink)}" target="_blank" rel="noopener">View Discussion on Reddit (${formattedComments} comments)</a></p>
`;
        imageHtml = '';
        videoHtml = '';
      } else {
        externalMediaHtml = `
<p>🔗 <a href="${escapeHtml(post.externalUrl)}" target="_blank" rel="noopener"><strong>Open Source: ${escapeHtml(post.externalUrl)}</strong></a></p>
<p>💬 <a href="${escapeHtml(post.permalink)}" target="_blank" rel="noopener">View Discussion on Reddit (${formattedComments} comments)</a></p>
`;
      }
    } else {
      const extUrl = post.externalUrl && post.externalUrl !== post.permalink ? post.externalUrl : null;
      if (extUrl) {
        externalMediaHtml = `<p><a href="${escapeHtml(extUrl)}" target="_blank" rel="noopener">🔗 View Source Article</a></p>`;
      }
    }

    const itemContent = (platform === 'calendar' && post.contentHtml)
      ? post.contentHtml
      : `${imageHtml}${videoHtml}${audioHtml}${telegramMediaActionHtml}${externalMediaHtml}${captionHtml}${statsHtml}`;

    feed.addItem({
      title,
      id: primaryId,
      link: primaryLink,
      description: truncate(displayCaption || title, 300),
      content: itemContent,
      date: new Date(post.timestamp),
      image: postImg || undefined,
      author: [
        {
          name: cleanAuthor
            ? (platform === 'reddit' ? `u/${cleanAuthor}` : cleanAuthor)
            : (profileData.fullName || username),
          link: (cleanAuthor && platform === 'reddit')
            ? `https://www.reddit.com/user/${cleanAuthor}`
            : (siteUrl || selfUrl),
        },
      ],
    });
  }

  // Write both RSS 2.0 and Atom
  let rssXml = feed.rss2();
  // Fix unescaped ampersands in enclosure URLs and invalid image MIME types for extensionless CDN URLs
  rssXml = rssXml.replace(/<enclosure\s+url="([^"]+)"/g, (match, url) => {
    return `<enclosure url="${url.replace(/&/g, "&amp;").replace(/&amp;amp;/g, "&amp;")}"`;
  });
  rssXml = rssXml.replace(/type="image\/(?!(?:jpeg|jpg|png|gif|webp|svg\+xml|avif|bmp)"\s*\/?>)[^"]*"/g, 'type="image/jpeg"');
  const atomXml = feed.atom1();

  fs.writeFileSync(path.join(feedDir, `${feedKey}.rss.xml`), rssXml, 'utf-8');
  fs.writeFileSync(path.join(feedDir, `${feedKey}.atom.xml`), atomXml, 'utf-8');

  return { rss: rssXml, atom: atomXml, postCount: filteredPosts.length, rawPostCount: rawPosts.length };
}

/**
 * Test whether a title contains an excluded word or whole phrase.
 * If the phrase starts/ends with an alphanumeric character or underscore,
 * Unicode-aware boundary checks ensure whole-word/phrase matches without false positives.
 */
function matchesFilterPhrase(title, phrase) {
  if (!title || typeof title !== 'string' || !phrase || typeof phrase !== 'string') {
    return false;
  }
  const cleanPhrase = phrase.trim();
  if (!cleanPhrase) return false;

  const escaped = cleanPhrase.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const startsWithWordChar = /^[\p{L}\p{N}_]/u.test(cleanPhrase);
  const endsWithWordChar = /[\p{L}\p{N}_]$/u.test(cleanPhrase);

  const startPattern = startsWithWordChar ? '(?<![\\p{L}\\p{N}_])' : '';
  const endPattern = endsWithWordChar ? '(?![\\p{L}\\p{N}_])' : '';

  try {
    const regex = new RegExp(`${startPattern}${escaped}${endPattern}`, 'iu');
    return regex.test(title);
  } catch (_) {
    return title.toLowerCase().includes(cleanPhrase.toLowerCase());
  }
}

function getFeedDir() {
  if (app && typeof app.getPath === 'function') {
    return path.join(app.getPath('userData'), 'feeds');
  }
  return path.join(require('os').tmpdir(), 'unsocial-feeds');
}

function truncate(str, max) {
  if (str.length <= max) return str;
  return str.slice(0, max - 1) + '…';
}

function escapeHtml(text) {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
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

module.exports = { generateFeed, getFeedDir, extractYouTubeId, matchesFilterPhrase };

