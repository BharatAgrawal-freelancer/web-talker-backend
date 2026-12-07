const express = require('express');
const config = require('../config/env');
const { requireAuth } = require('../middleware/auth');

const router = express.Router();

const extractYouTubeId = (url = '') => {
  const str = String(url).trim();
  const patterns = [
    /[?&]v=([a-zA-Z0-9_-]{11})/,
    /youtu\.be\/([a-zA-Z0-9_-]{11})/,
    /youtube\.com\/embed\/([a-zA-Z0-9_-]{11})/,
    /youtube\.com\/shorts\/([a-zA-Z0-9_-]{11})/,
    /youtube\.com\/live\/([a-zA-Z0-9_-]{11})/,
  ];
  for (const re of patterns) {
    const match = str.match(re);
    if (match && match[1]) return match[1];
  }
  if (/^[a-zA-Z0-9_-]{11}$/.test(str)) return str;
  return null;
};

router.get('/youtube-search', requireAuth, async (req, res) => {
  try {
    const q = String(req.query.q || '').trim();
    if (!q) {
      return res.json({ videos: [] });
    }

    // If user pasted a direct YouTube URL/ID into the search box, resolve it immediately
    const directId = extractYouTubeId(q);
    if (directId) {
      return res.json({
        videos: [
          {
            videoId: directId,
            title: `YouTube Video (${directId})`,
            link: `https://www.youtube.com/watch?v=${directId}`,
            thumbnail: `https://i.ytimg.com/vi/${directId}/hqdefault.jpg`,
            duration: '',
            channel: 'Direct Link',
          },
        ],
      });
    }

    if (!config.serperApiKey) {
      return res.status(503).json({
        message: 'YouTube search API key is not configured. Paste a direct YouTube link instead.',
      });
    }

    const response = await fetch('https://google.serper.dev/videos', {
      method: 'POST',
      headers: {
        'X-API-KEY': config.serperApiKey,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ q: `${q} youtube`, num: 12 }),
    });

    if (!response.ok) {
      return res.status(502).json({ message: 'YouTube search service failed.' });
    }

    const data = await response.json();
    const seen = new Set();
    const videos = [];

    for (const item of data.videos || []) {
      const videoId = extractYouTubeId(item.link || '');
      if (!videoId || seen.has(videoId)) continue;
      seen.add(videoId);
      videos.push({
        videoId,
        title: item.title || 'YouTube Video',
        link: `https://www.youtube.com/watch?v=${videoId}`,
        thumbnail: item.imageUrl || `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
        duration: item.duration || '',
        channel: item.channel || item.source || 'YouTube',
      });
    }

    return res.json({ videos });
  } catch (err) {
    console.error('YouTube search error:', err);
    return res.status(500).json({ message: 'Unable to search YouTube.' });
  }
});

module.exports = router;
