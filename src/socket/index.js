const jwt = require('jsonwebtoken');
const config = require('../config/env');
const User = require('../models/User');
const Conversation = require('../models/Conversation');
const CanvasItem = require('../models/CanvasItem');
const { initGameSockets } = require('../games/gameManager');
const { initScribbleSockets } = require('../games/scribbleManager');
const { initWatchSockets } = require('../watch/watchManager');

const onlineSockets = new Map(); // userId -> Set<socketId>
const activeCalls = new Map(); // userId -> { callId, partnerId }

const getOnlineUserIds = () => Array.from(onlineSockets.keys());

const clearCallPair = (userA, userB) => {
  if (userA) activeCalls.delete(String(userA));
  if (userB) activeCalls.delete(String(userB));
};

const initSocket = (io) => {
  io.use(async (socket, next) => {
    try {
      const token = socket.handshake.auth?.token;
      if (!token) return next(new Error('Authentication token required'));

      const decoded = jwt.verify(token, config.jwtSecret);
      const user = await User.findById(decoded.userId).select(
        'username displayName avatar assignedColor isVerified'
      );
      if (!user || !user.isVerified) {
        return next(new Error('Unauthorized user'));
      }

      socket.user = {
        id: user._id.toString(),
        username: user.username,
        displayName: user.displayName || user.username,
        avatar: user.avatar || '',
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

    initGameSockets(io, socket);
    initScribbleSockets(io, socket);
    initWatchSockets(io, socket);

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

    // WebRTC Voice & Video Call Signaling
    socket.on('call:initiate', async ({ callId, conversationId, recipientId, callType }) => {
      if (!callId || !recipientId) return;
      const targetId = String(recipientId);

      try {
        if (conversationId) {
          const conv = await Conversation.findById(conversationId).select('participants');
          if (!conv || !conv.participants.some((id) => id.toString() === userId)) {
            socket.emit('call:unavailable', { callId, reason: 'Unauthorized conversation.' });
            return;
          }
        }
      } catch (_err) {
        socket.emit('call:unavailable', { callId, reason: 'Invalid conversation.' });
        return;
      }

      const recipientOnline = onlineSockets.has(targetId) && onlineSockets.get(targetId).size > 0;
      if (!recipientOnline) {
        socket.emit('call:unavailable', {
          callId,
          reason: 'Partner is offline right now.',
        });
        return;
      }

      if (activeCalls.has(userId)) {
        socket.emit('call:unavailable', {
          callId,
          reason: 'You already have an active call.',
        });
        return;
      }

      if (activeCalls.has(targetId)) {
        socket.emit('call:busy', {
          callId,
          reason: 'Partner is currently on another call.',
        });
        return;
      }

      activeCalls.set(userId, { callId, partnerId: targetId });
      activeCalls.set(targetId, { callId, partnerId: userId });

      io.to(`user:${targetId}`).emit('call:incoming', {
        callId,
        conversationId: conversationId || null,
        callType: callType === 'voice' ? 'voice' : 'video',
        caller: {
          id: userId,
          username: socket.user.username,
          displayName: socket.user.displayName,
          avatar: socket.user.avatar,
          assignedColor: socket.user.assignedColor,
        },
      });
    });

    socket.on('call:accept', ({ callId, targetUserId }) => {
      if (!callId || !targetUserId) return;
      socket.to(`user:${userId}`).emit('call:ended', {
        callId,
        reason: 'Answered on another tab.',
      });
      io.to(`user:${targetUserId}`).emit('call:accepted', {
        callId,
        acceptedBy: userId,
      });
    });

    socket.on('call:reject', ({ callId, targetUserId, reason }) => {
      if (!callId || !targetUserId) return;
      clearCallPair(userId, targetUserId);
      socket.to(`user:${userId}`).emit('call:ended', {
        callId,
        reason: 'Declined on another tab.',
      });
      io.to(`user:${targetUserId}`).emit('call:rejected', {
        callId,
        reason: reason || 'Call declined.',
      });
    });

    socket.on('call:offer', ({ callId, targetUserId, sdp }) => {
      if (!callId || !targetUserId || !sdp) return;
      io.to(`user:${targetUserId}`).emit('call:offer', {
        callId,
        fromUserId: userId,
        sdp,
      });
    });

    socket.on('call:answer', ({ callId, targetUserId, sdp }) => {
      if (!callId || !targetUserId || !sdp) return;
      io.to(`user:${targetUserId}`).emit('call:answer', {
        callId,
        fromUserId: userId,
        sdp,
      });
    });

    socket.on('call:ice-candidate', ({ callId, targetUserId, candidate }) => {
      if (!callId || !targetUserId || !candidate) return;
      io.to(`user:${targetUserId}`).emit('call:ice-candidate', {
        callId,
        fromUserId: userId,
        candidate,
      });
    });

    socket.on('call:media-state', ({ callId, targetUserId, audioEnabled, videoEnabled }) => {
      if (!callId || !targetUserId) return;
      io.to(`user:${targetUserId}`).emit('call:media-state', {
        callId,
        userId,
        audioEnabled: Boolean(audioEnabled),
        videoEnabled: Boolean(videoEnabled),
      });
    });

    socket.on('call:end', ({ callId, targetUserId, reason }) => {
      if (!callId) return;
      const existing = activeCalls.get(userId);
      const partnerId = targetUserId || existing?.partnerId;
      clearCallPair(userId, partnerId);
      if (partnerId) {
        io.to(`user:${partnerId}`).emit('call:ended', {
          callId,
          endedBy: userId,
          reason: reason || 'Call ended.',
        });
      }
    });

    socket.on('disconnect', async () => {
      const set = onlineSockets.get(userId);
      if (set) {
        set.delete(socket.id);
        if (set.size === 0) {
          onlineSockets.delete(userId);
          await User.updateOne({ _id: userId }, { lastSeen: new Date() }).catch(() => {});

          const ongoing = activeCalls.get(userId);
          if (ongoing) {
            clearCallPair(userId, ongoing.partnerId);
            io.to(`user:${ongoing.partnerId}`).emit('call:ended', {
              callId: ongoing.callId,
              endedBy: userId,
              reason: 'Partner disconnected.',
            });
          }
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
