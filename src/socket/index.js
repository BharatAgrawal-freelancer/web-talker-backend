const jwt = require('jsonwebtoken');
const config = require('../config/env');
const User = require('../models/User');
const Conversation = require('../models/Conversation');
const CanvasItem = require('../models/CanvasItem');

const onlineSockets = new Map(); // userId -> Set<socketId>

const getOnlineUserIds = () => Array.from(onlineSockets.keys());

const initSocket = (io) => {
  io.use(async (socket, next) => {
    try {
      const token = socket.handshake.auth?.token;
      if (!token) return next(new Error('Authentication token required'));

      const decoded = jwt.verify(token, config.jwtSecret);
      const user = await User.findById(decoded.userId).select(
        'username displayName assignedColor isVerified'
      );
      if (!user || !user.isVerified) {
        return next(new Error('Unauthorized user'));
      }

      socket.user = {
        id: user._id.toString(),
        username: user.username,
        displayName: user.displayName || user.username,
        assignedColor: user.assignedColor,
      };
      return next();
    } catch (_err) {
      return next(new Error('Invalid token'));
    }
  });

  io.on('connection', (socket) => {
    const userId = socket.user.id;
    socket.join(`user:${userId}`);

    if (!onlineSockets.has(userId)) {
      onlineSockets.set(userId, new Set());
    }
    onlineSockets.get(userId).add(socket.id);

    io.emit('presence:list', { onlineUserIds: getOnlineUserIds() });

    socket.on('chat:join', async ({ conversationId }) => {
      if (!conversationId) return;
      try {
        const conv = await Conversation.findById(conversationId).select('participants');
        if (!conv) return;
        const allowed = conv.participants.some((id) => id.toString() === userId);
        if (allowed) {
          socket.join(`conv:${conversationId}`);
        }
      } catch (_err) {
        // Ignore invalid room join attempts
      }
    });

    socket.on('chat:leave', ({ conversationId }) => {
      if (!conversationId) return;
      socket.leave(`conv:${conversationId}`);
    });

    socket.on('chat:typing', ({ conversationId, isTyping }) => {
      if (!conversationId) return;
      socket.to(`conv:${conversationId}`).emit('chat:typing', {
        conversationId,
        userId,
        username: socket.user.username,
        isTyping: Boolean(isTyping),
      });
    });

    socket.on('canvas:cursor', ({ conversationId, x, y, active }) => {
      if (!conversationId) return;
      socket.to(`conv:${conversationId}`).emit('canvas:cursor', {
        conversationId,
        userId,
        username: socket.user.username,
        color: socket.user.assignedColor,
        x,
        y,
        active: Boolean(active),
      });
    });

    socket.on('canvas:draft', ({ conversationId, x, y, text, active }) => {
      if (!conversationId) return;
      socket.to(`conv:${conversationId}`).emit('canvas:draft', {
        conversationId,
        userId,
        username: socket.user.username,
        color: socket.user.assignedColor,
        x,
        y,
        text: typeof text === 'string' ? text.slice(0, 300) : '',
        active: Boolean(active),
      });
    });

    socket.on('disconnect', async () => {
      const set = onlineSockets.get(userId);
      if (set) {
        set.delete(socket.id);
        if (set.size === 0) {
          onlineSockets.delete(userId);
          await User.updateOne({ _id: userId }, { lastSeen: new Date() }).catch(() => {});
        }
      }
      io.emit('presence:list', { onlineUserIds: getOnlineUserIds() });
    });
  });

  // Real-time 1-minute Canva auto-delete broadcast
  const expirySweep = setInterval(async () => {
    try {
      const now = new Date();
      const expired = await CanvasItem.find({ expiresAt: { $lte: now } }).select(
        '_id conversation'
      );
      if (expired.length === 0) return;

      const ids = expired.map((item) => item._id);
      await CanvasItem.deleteMany({ _id: { $in: ids } });

      expired.forEach((item) => {
        const convId = item.conversation.toString();
        io.to(`conv:${convId}`).emit('canvas:item_deleted', {
          conversationId: convId,
          itemId: item._id.toString(),
          expired: true,
        });
      });
    } catch (err) {
      console.error('Canvas expiry sweep error:', err.message);
    }
  }, 1000);

  return () => clearInterval(expirySweep);
};

module.exports = { initSocket };
