const Conversation = require('../models/Conversation');

const watchRooms = new Map(); // conversationId -> room

const serializeWatchRoom = (room) => ({
  conversationId: room.conversationId,
  mode: room.mode, // 'transfer' | 'live' | 'youtube'
  participants: Array.from(room.participants.values()).map((p) => ({
    id: p.id,
    username: p.username,
    displayName: p.displayName,
    avatar: p.avatar,
    assignedColor: p.assignedColor,
  })),
  youtubeVideo: room.youtubeVideo,
  playback: room.playback,
});

const leaveWatchRoom = (io, socket, conversationId) => {
  const room = watchRooms.get(conversationId);
  if (!room) return;

  socket.leave(`watch:${conversationId}`);
  const participant = room.participants.get(socket.user.id);
  if (!participant) return;

  participant.socketIds.delete(socket.id);
  if (participant.socketIds.size > 0) return;

  room.participants.delete(socket.user.id);
  if (room.participants.size === 0) {
    watchRooms.delete(conversationId);
    return;
  }

  io.to(`watch:${conversationId}`).emit('watch:state', serializeWatchRoom(room));
  io.to(`watch:${conversationId}`).emit('watch:peer_left', {
    conversationId,
    userId: socket.user.id,
  });
};

const initWatchSockets = (io, socket) => {
  const userId = socket.user.id;

  socket.on('watch:join', async ({ conversationId }) => {
    if (!conversationId) return;
    try {
      const conv = await Conversation.findById(conversationId).select('participants');
      if (!conv || !conv.participants.some((id) => id.toString() === userId)) {
        socket.emit('watch:error', { message: 'Unauthorized watch room.' });
        return;
      }
    } catch (_err) {
      socket.emit('watch:error', { message: 'Invalid conversation.' });
      return;
    }

    let room = watchRooms.get(conversationId);
    if (!room) {
      room = {
        conversationId,
        mode: 'transfer',
        participants: new Map(),
        youtubeVideo: null,
        playback: {
          playing: false,
          currentTime: 0,
          playbackRate: 1,
          updatedAt: Date.now(),
        },
      };
      watchRooms.set(conversationId, room);
    }

    socket.join(`watch:${conversationId}`);
    socket.data.activeWatchRoom = conversationId;

    const existing = room.participants.get(userId);
    if (existing) {
      existing.socketIds.add(socket.id);
    } else {
      room.participants.set(userId, {
        id: userId,
        username: socket.user.username,
        displayName: socket.user.displayName,
        avatar: socket.user.avatar,
        assignedColor: socket.user.assignedColor,
        socketIds: new Set([socket.id]),
      });
    }

    io.to(`watch:${conversationId}`).emit('watch:state', serializeWatchRoom(room));
  });

  socket.on('watch:leave', ({ conversationId }) => {
    if (!conversationId) return;
    if (socket.data.activeWatchRoom === conversationId) {
      socket.data.activeWatchRoom = null;
    }
    leaveWatchRoom(io, socket, conversationId);
  });

  socket.on('watch:invite', async ({ conversationId, recipientId, mode }) => {
    if (!conversationId || !recipientId) return;
    try {
      const conv = await Conversation.findById(conversationId).select('participants');
      if (!conv || !conv.participants.some((id) => id.toString() === userId)) return;
    } catch (_err) {
      return;
    }

    io.to(`user:${String(recipientId)}`).emit('watch:invite', {
      conversationId,
      mode: mode || 'transfer',
      from: {
        id: userId,
        username: socket.user.username,
        displayName: socket.user.displayName,
        avatar: socket.user.avatar,
        assignedColor: socket.user.assignedColor,
      },
    });
  });

  socket.on('watch:mode_change', ({ conversationId, mode }) => {
    const room = watchRooms.get(conversationId);
    if (!room || !['transfer', 'live', 'youtube'].includes(mode)) return;
    room.mode = mode;
    room.playback = {
      playing: false,
      currentTime: 0,
      playbackRate: 1,
      updatedAt: Date.now(),
    };
    io.to(`watch:${conversationId}`).emit('watch:state', serializeWatchRoom(room));
  });

  socket.on('watch:youtube_select', ({ conversationId, video }) => {
    const room = watchRooms.get(conversationId);
    if (!room || !video?.videoId) return;
    room.mode = 'youtube';
    room.youtubeVideo = {
      videoId: String(video.videoId),
      title: String(video.title || 'YouTube Video'),
      link: String(video.link || `https://www.youtube.com/watch?v=${video.videoId}`),
      thumbnail: String(video.thumbnail || ''),
      channel: String(video.channel || ''),
    };
    room.playback = {
      playing: true,
      currentTime: 0,
      playbackRate: 1,
      updatedAt: Date.now(),
    };
    io.to(`watch:${conversationId}`).emit('watch:youtube_selected', {
      conversationId,
      video: room.youtubeVideo,
      byUserId: userId,
      byUsername: socket.user.username,
    });
    io.to(`watch:${conversationId}`).emit('watch:state', serializeWatchRoom(room));
  });

  socket.on('watch:sync_event', ({ conversationId, scope, action, currentTime, playbackRate }) => {
    const room = watchRooms.get(conversationId);
    if (!room) return;

    const cleanTime = Number.isFinite(Number(currentTime)) ? Math.max(0, Number(currentTime)) : 0;
    const cleanRate = Number.isFinite(Number(playbackRate))
      ? Math.max(0.25, Math.min(2, Number(playbackRate)))
      : 1;

    room.playback = {
      playing: action === 'play',
      currentTime: action === 'stop' ? 0 : cleanTime,
      playbackRate: cleanRate,
      updatedAt: Date.now(),
    };

    socket.to(`watch:${conversationId}`).emit('watch:sync_event', {
      conversationId,
      scope: scope || room.mode,
      action,
      currentTime: room.playback.currentTime,
      playbackRate: cleanRate,
      fromUserId: userId,
      fromUsername: socket.user.username,
      sentAt: Date.now(),
    });
  });

  // WebRTC Signaling dedicated to Watch Together (P2P File Transfer + P2P Live Stream)
  socket.on('watch:rtc_offer', ({ conversationId, targetUserId, purpose, sdp }) => {
    if (!conversationId || !targetUserId || !sdp) return;
    io.to(`user:${String(targetUserId)}`).emit('watch:rtc_offer', {
      conversationId,
      fromUserId: userId,
      purpose,
      sdp,
    });
  });

  socket.on('watch:rtc_answer', ({ conversationId, targetUserId, purpose, sdp }) => {
    if (!conversationId || !targetUserId || !sdp) return;
    io.to(`user:${String(targetUserId)}`).emit('watch:rtc_answer', {
      conversationId,
      fromUserId: userId,
      purpose,
      sdp,
    });
  });

  socket.on('watch:rtc_ice', ({ conversationId, targetUserId, purpose, candidate }) => {
    if (!conversationId || !targetUserId || !candidate) return;
    io.to(`user:${String(targetUserId)}`).emit('watch:rtc_ice', {
      conversationId,
      fromUserId: userId,
      purpose,
      candidate,
    });
  });

  socket.on('watch:transfer_meta', ({ conversationId, targetUserId, meta }) => {
    if (!conversationId || !targetUserId || !meta) return;
    io.to(`user:${String(targetUserId)}`).emit('watch:transfer_meta', {
      conversationId,
      fromUserId: userId,
      fromUsername: socket.user.username,
      meta,
    });
  });

  socket.on('watch:transfer_cancel', ({ conversationId, targetUserId, transferId }) => {
    if (!conversationId || !targetUserId) return;
    io.to(`user:${String(targetUserId)}`).emit('watch:transfer_cancel', {
      conversationId,
      transferId,
    });
  });

  socket.on('watch:live_stop', ({ conversationId, targetUserId }) => {
    if (!conversationId || !targetUserId) return;
    io.to(`user:${String(targetUserId)}`).emit('watch:live_stop', {
      conversationId,
      fromUserId: userId,
    });
  });

  socket.on('disconnect', () => {
    if (socket.data.activeWatchRoom) {
      leaveWatchRoom(io, socket, socket.data.activeWatchRoom);
    }
  });
};

module.exports = { initWatchSockets };
