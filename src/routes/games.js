const express = require('express');
const Conversation = require('../models/Conversation');
const GameRecord = require('../models/GameRecord');
const { requireAuth } = require('../middleware/auth');

const router = express.Router();

router.get('/records/:conversationId', requireAuth, async (req, res) => {
  try {
    const conv = await Conversation.findById(req.params.conversationId).select('participants');
    if (!conv) return res.status(404).json({ message: 'Conversation not found.' });
    const allowed = conv.participants.some((id) => id.toString() === req.user._id.toString());
    if (!allowed) return res.status(403).json({ message: 'Access denied.' });

    const gameId = req.query.gameId ? String(req.query.gameId) : 'scribble';
    const records = await GameRecord.find({
      conversation: conv._id,
      gameId,
    })
      .sort({ createdAt: -1 })
      .limit(20);

    const winCounts = {};
    let draws = 0;

    for (const rec of records) {
      if (rec.isDraw) {
        draws += 1;
      } else if (rec.winner) {
        const wId = rec.winner.toString();
        winCounts[wId] = (winCounts[wId] || 0) + 1;
      }
    }

    return res.json({
      totalMatches: records.length,
      draws,
      winCounts,
      recentMatches: records.map((r) => ({
        id: r._id.toString(),
        gameId: r.gameId,
        rounds: r.rounds,
        players: r.players.map((p) => ({
          userId: p.user.toString(),
          username: p.username,
          score: p.score,
        })),
        winnerId: r.winner ? r.winner.toString() : null,
        winnerUsername: r.winnerUsername,
        isDraw: r.isDraw,
        createdAt: r.createdAt,
      })),
    });
  } catch (err) {
    console.error('Fetch game records error:', err);
    return res.status(500).json({ message: 'Unable to load game records.' });
  }
});

module.exports = router;
