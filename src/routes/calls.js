const express = require('express');
const config = require('../config/env');
const { requireAuth } = require('../middleware/auth');

const router = express.Router();

const DEFAULT_STUN_SERVERS = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' },
  { urls: 'stun:stun2.l.google.com:19302' },
  { urls: 'stun:stun3.l.google.com:19302' },
];

router.get('/ice-servers', requireAuth, async (_req, res) => {
  const iceServers = [...DEFAULT_STUN_SERVERS];

  if (config.turn.url) {
    const turnUrls = config.turn.url
      .split(',')
      .map((u) => u.trim())
      .filter(Boolean);

    if (turnUrls.length > 0) {
      iceServers.push({
        urls: turnUrls.length === 1 ? turnUrls[0] : turnUrls,
        ...(config.turn.username ? { username: config.turn.username } : {}),
        ...(config.turn.credential ? { credential: config.turn.credential } : {}),
      });
    }
  } else if (config.turn.meteredDomain && config.turn.meteredApiKey) {
    try {
      const endpoint = `https://${config.turn.meteredDomain}/api/v1/turn/credentials?apiKey=${encodeURIComponent(
        config.turn.meteredApiKey
      )}`;
      const response = await fetch(endpoint);
      if (response.ok) {
        const dynamicServers = await response.json();
        if (Array.isArray(dynamicServers)) {
          return res.json({ iceServers: [...iceServers, ...dynamicServers] });
        }
      }
    } catch (_err) {
      // Fall back cleanly to default STUN servers
    }
  }

  return res.json({ iceServers });
});

module.exports = router;
