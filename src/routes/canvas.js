const express = require('express');
const Conversation = require('../models/Conversation');
const CanvasItem = require('../models/CanvasItem');
const { requireAuth } = require('../middleware/auth');

const router = express.Router();

const CANVAS_TTL_MS = 60 * 1000;

const formatCanvasItem = (item) => ({
  id: item._id.toString(),
  conversationId: item.conversation.toString(),
  authorId: item.author.toString(),
  authorUsername: item.authorUsername,
  color: item.color,
  text: item.text,
  x: item.x,
  y: item.y,
  createdAt: item.createdAt,
  expiresAt: item.expiresAt,
});

const ensureMember = async (conversationId, userId) => {
  const conv = await Conversation.findById(conversationId);
  if (!conv) return null;
  const ok = conv.participants.some((id) => id.toString() === String(userId));
  return ok ? conv : false;
};

router.post('/:conversationId/canvas/create', requireAuth, async (req, res) => {
  try {
    const conv = await ensureMember(req.params.conversationId, req.user._id);
    if (conv === null) return res.status(404).json({ message: 'Conversation not found.' });
    if (conv === false) return res.status(403).json({ message: 'Access denied.' });

    conv.canvaCreated = true;
    if (!conv.canvaCreatedBy) {
      conv.canvaCreatedBy = req.user._id;
    }
    await conv.save();

    const io = req.app.get('io');
    if (io) {
      const payload = {
        conversationId: conv._id.toString(),
        createdBy: req.user.username,
      };
      io.to(`conv:${conv._id.toString()}`).emit('canvas:created', payload);
      conv.participants.forEach((pId) => {
        io.to(`user:${pId.toString()}`).emit('canvas:created', payload);
      });
    }

    return res.json({ canvaCreated: true, conversationId: conv._id.toString() });
  } catch (err) {
    console.error('Create canvas error:', err);
    return res.status(500).json({ message: 'Unable to create Canva.' });
  }
});

router.get('/:conversationId/canvas', requireAuth, async (req, res) => {
  try {
    const conv = await ensureMember(req.params.conversationId, req.user._id);
    if (conv === null) return res.status(404).json({ message: 'Conversation not found.' });
    if (conv === false) return res.status(403).json({ message: 'Access denied.' });

    const now = new Date();
    await CanvasItem.deleteMany({
      conversation: conv._id,
      expiresAt: { $lte: now },
    });

    const items = await CanvasItem.find({
      conversation: conv._id,
      expiresAt: { $gt: now },
    }).sort({ createdAt: 1 });

    return res.json({
      canvaCreated: Boolean(conv.canvaCreated),
      items: items.map(formatCanvasItem),
    });
  } catch (err) {
    console.error('Get canvas error:', err);
    return res.status(500).json({ message: 'Unable to fetch Canva items.' });
  }
});

router.post('/:conversationId/canvas/items', requireAuth, async (req, res) => {
  try {
    const conv = await ensureMember(req.params.conversationId, req.user._id);
    if (conv === null) return res.status(404).json({ message: 'Conversation not found.' });
    if (conv === false) return res.status(403).json({ message: 'Access denied.' });

    const text = typeof req.body.text === 'string' ? req.body.text.trim() : '';
    const x = Number(req.body.x);
    const y = Number(req.body.y);

    if (!text) {
      return res.status(400).json({ message: 'Text is required.' });
    }
    if (!Number.isFinite(x) || !Number.isFinite(y)) {
      return res.status(400).json({ message: 'Valid coordinates are required.' });
    }

    if (!conv.canvaCreated) {
      conv.canvaCreated = true;
      conv.canvaCreatedBy = req.user._id;
      await conv.save();
    }

    const clampedX = Math.max(2, Math.min(92, x));
    const clampedY = Math.max(4, Math.min(90, y));
    const expiresAt = new Date(Date.now() + CANVAS_TTL_MS);

    const item = await CanvasItem.create({
      conversation: conv._id,
      author: req.user._id,
      authorUsername: req.user.username,
      color: req.user.assignedColor,
      text: text.slice(0, 300),
      x: clampedX,
      y: clampedY,
      expiresAt,
    });

    const formatted = formatCanvasItem(item);
    const io = req.app.get('io');
    if (io) {
      io.to(`conv:${conv._id.toString()}`).emit('canvas:item_added', { item: formatted });
    }

    return res.status(201).json({ item: formatted });
  } catch (err) {
    console.error('Add canvas item error:', err);
    return res.status(500).json({ message: 'Unable to place note on Canva.' });
  }
});

router.patch('/:conversationId/canvas/items/:itemId', requireAuth, async (req, res) => {
  try {
    const conv = await ensureMember(req.params.conversationId, req.user._id);
    if (conv === null) return res.status(404).json({ message: 'Conversation not found.' });
    if (conv === false) return res.status(403).json({ message: 'Access denied.' });

    const item = await CanvasItem.findOne({
      _id: req.params.itemId,
      conversation: conv._id,
    });
    if (!item) {
      return res.status(404).json({ message: 'Canvas note not found or expired.' });
    }

    if (Number.isFinite(Number(req.body.x))) {
      item.x = Math.max(2, Math.min(92, Number(req.body.x)));
    }
    if (Number.isFinite(Number(req.body.y))) {
      item.y = Math.max(4, Math.min(90, Number(req.body.y)));
    }
    if (typeof req.body.text === 'string' && req.body.text.trim()) {
      item.text = req.body.text.trim().slice(0, 300);
    }
    await item.save();

    const formatted = formatCanvasItem(item);
    const io = req.app.get('io');
    if (io) {
      io.to(`conv:${conv._id.toString()}`).emit('canvas:item_updated', { item: formatted });
    }

    return res.json({ item: formatted });
  } catch (err) {
    console.error('Update canvas item error:', err);
    return res.status(500).json({ message: 'Unable to update Canva note.' });
  }
});

router.delete('/:conversationId/canvas/items/:itemId', requireAuth, async (req, res) => {
  try {
    const conv = await ensureMember(req.params.conversationId, req.user._id);
    if (conv === null) return res.status(404).json({ message: 'Conversation not found.' });
    if (conv === false) return res.status(403).json({ message: 'Access denied.' });

    await CanvasItem.deleteOne({
      _id: req.params.itemId,
      conversation: conv._id,
    });

    const io = req.app.get('io');
    if (io) {
      io.to(`conv:${conv._id.toString()}`).emit('canvas:item_deleted', {
        conversationId: conv._id.toString(),
        itemId: req.params.itemId,
      });
    }

    return res.json({ deletedId: req.params.itemId });
  } catch (err) {
    console.error('Delete canvas item error:', err);
    return res.status(500).json({ message: 'Unable to delete Canva note.' });
  }
});

router.delete('/:conversationId/canvas/items', requireAuth, async (req, res) => {
  try {
    const conv = await ensureMember(req.params.conversationId, req.user._id);
    if (conv === null) return res.status(404).json({ message: 'Conversation not found.' });
    if (conv === false) return res.status(403).json({ message: 'Access denied.' });

    await CanvasItem.deleteMany({ conversation: conv._id });

    const io = req.app.get('io');
    if (io) {
      io.to(`conv:${conv._id.toString()}`).emit('canvas:cleared', {
        conversationId: conv._id.toString(),
      });
    }

    return res.json({ cleared: true });
  } catch (err) {
    console.error('Clear canvas error:', err);
    return res.status(500).json({ message: 'Unable to clear Canva.' });
  }
});

module.exports = router;
