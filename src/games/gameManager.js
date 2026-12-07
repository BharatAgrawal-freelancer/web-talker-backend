const Conversation = require('../models/Conversation');
const {
  BOARD,
  createInitialPucks,
  clampPuckToSide,
  isPuckOnSide,
  computeLaunchVelocity,
  stepPhysics,
} = require('./slingPuckEngine');

const rooms = new Map(); // roomKey -> room state

const getRoomKey = (conversationId, gameId) => `${conversationId}:${gameId}`;

const serializeRoom = (room) => {
  const players = {};
  room.players.forEach((p, side) => {
    players[side] = {
      id: p.id,
      username: p.username,
      displayName: p.displayName,
      avatar: p.avatar,
      assignedColor: p.assignedColor,
      side,
    };
  });

  return {
    roomKey: room.roomKey,
    conversationId: room.conversationId,
    gameId: room.gameId,
    status: room.status, // 'waiting' | 'countdown' | 'playing' | 'finished'
    countdown: room.countdown,
    winnerSide: room.winnerSide,
    winnerId: room.winnerId,
    counts: room.counts,
    players,
    rematchUserIds: Array.from(room.rematchVotes),
    board: {
      width: BOARD.width,
      height: BOARD.height,
      wall: BOARD.wall,
      puckRadius: BOARD.puckRadius,
      centerY: BOARD.centerY,
      centerX: BOARD.centerX,
      dividerHalf: BOARD.dividerHalf,
      gateWidth: BOARD.gateWidth,
      bandRestOffset: BOARD.bandRestOffset,
    },
    pucks: room.pucks.map((p) => ({
      id: p.id,
      ownerSide: p.ownerSide,
      x: Math.round(p.x * 100) / 100,
      y: Math.round(p.y * 100) / 100,
      vx: Math.round(p.vx * 10) / 10,
      vy: Math.round(p.vy * 10) / 10,
      grabbedBy: p.grabbedBy,
    })),
  };
};

const clearRoomTimers = (room) => {
  if (room.countdownTimer) {
    clearInterval(room.countdownTimer);
    room.countdownTimer = null;
  }
  if (room.physicsTimer) {
    clearInterval(room.physicsTimer);
    room.physicsTimer = null;
  }
};

const startCountdown = (io, room) => {
  clearRoomTimers(room);
  room.pucks = createInitialPucks();
  room.counts = { bottom: 5, top: 5 };
  room.winnerSide = null;
  room.winnerId = null;
  room.rematchVotes.clear();
  room.status = 'countdown';
  room.countdown = 3;
  room.dirty = true;

  io.to(`game:${room.roomKey}`).emit('game:state', serializeRoom(room));
  io.to(`game:${room.roomKey}`).emit('game:countdown', {
    roomKey: room.roomKey,
    value: 3,
  });

  room.countdownTimer = setInterval(() => {
    if (room.players.size < 2) {
      clearRoomTimers(room);
      room.status = 'waiting';
      room.countdown = null;
      io.to(`game:${room.roomKey}`).emit('game:state', serializeRoom(room));
      return;
    }

    room.countdown -= 1;
    if (room.countdown > 0) {
      io.to(`game:${room.roomKey}`).emit('game:state', serializeRoom(room));
      io.to(`game:${room.roomKey}`).emit('game:countdown', {
        roomKey: room.roomKey,
        value: room.countdown,
      });
      return;
    }

    clearInterval(room.countdownTimer);
    room.countdownTimer = null;
    room.status = 'playing';
    room.countdown = 0;
    room.lastTickAt = Date.now();
    room.dirty = true;

    io.to(`game:${room.roomKey}`).emit('game:countdown', {
      roomKey: room.roomKey,
      value: 0,
    });
    io.to(`game:${room.roomKey}`).emit('game:state', serializeRoom(room));

    startPhysicsLoop(io, room);
  }, 1000);
};

const startPhysicsLoop = (io, room) => {
  if (room.physicsTimer) clearInterval(room.physicsTimer);
  room.lastTickAt = Date.now();

  room.physicsTimer = setInterval(() => {
    if (room.status !== 'playing') {
      clearInterval(room.physicsTimer);
      room.physicsTimer = null;
      return;
    }

    const now = Date.now();
    const dt = Math.min(0.035, Math.max(0.004, (now - room.lastTickAt) / 1000));
    room.lastTickAt = now;

    const { events, counts, winnerSide } = stepPhysics(room.pucks, dt);
    room.counts = counts;

    const anyMoving = room.pucks.some(
      (p) => p.grabbedBy !== null || Math.abs(p.vx) > 0.5 || Math.abs(p.vy) > 0.5
    );

    if (winnerSide) {
      room.status = 'finished';
      room.winnerSide = winnerSide;
      const winnerPlayer = room.players.get(winnerSide);
      room.winnerId = winnerPlayer ? winnerPlayer.id : null;
      clearRoomTimers(room);

      io.to(`game:${room.roomKey}`).emit('game:state', serializeRoom(room));
      io.to(`game:${room.roomKey}`).emit('game:finished', {
        roomKey: room.roomKey,
        winnerSide,
        winnerId: room.winnerId,
        winnerUsername: winnerPlayer?.username || '',
      });
      return;
    }

    if (anyMoving || room.dirty || events.wallHits > 0 || events.puckHits > 0) {
      room.dirty = anyMoving;
      io.to(`game:${room.roomKey}`).emit('game:state', {
        ...serializeRoom(room),
        sfx: events.puckHits > 0 ? 'puck' : events.wallHits > 0 ? 'wall' : null,
      });
    }
  }, 1000 / 60);
};

const findPlayerSide = (room, userId) => {
  for (const [side, player] of room.players.entries()) {
    if (player.id === userId) return side;
  }
  return null;
};

const leaveRoom = (io, socket, roomKey) => {
  const room = rooms.get(roomKey);
  if (!room) return;

  socket.leave(`game:${roomKey}`);
  const side = findPlayerSide(room, socket.user.id);
  if (!side) return;

  const player = room.players.get(side);
  if (player && player.socketIds) {
    player.socketIds.delete(socket.id);
    if (player.socketIds.size > 0) {
      return;
    }
  }

  room.players.delete(side);
  room.rematchVotes.delete(socket.user.id);
  room.pucks.forEach((p) => {
    if (p.grabbedBy === side) p.grabbedBy = null;
  });

  if (room.players.size === 0) {
    clearRoomTimers(room);
    rooms.delete(roomKey);
    return;
  }

  clearRoomTimers(room);
  room.status = 'waiting';
  room.countdown = null;
  room.winnerSide = null;
  room.winnerId = null;
  room.pucks = createInitialPucks();
  room.counts = { bottom: 5, top: 5 };

  io.to(`game:${roomKey}`).emit('game:state', serializeRoom(room));
};

const initGameSockets = (io, socket) => {
  const userId = socket.user.id;

  socket.on('game:join', async ({ conversationId, gameId = 'sling_puck' }) => {
    if (!conversationId || gameId !== 'sling_puck') return;
    try {
      const conv = await Conversation.findById(conversationId).select('participants');
      if (!conv || !conv.participants.some((id) => id.toString() === userId)) {
        socket.emit('game:error', { message: 'Unauthorized game room.' });
        return;
      }
    } catch (_err) {
      socket.emit('game:error', { message: 'Invalid conversation.' });
      return;
    }

    const roomKey = getRoomKey(conversationId, gameId);
    let room = rooms.get(roomKey);
    if (!room) {
      room = {
        roomKey,
        conversationId,
        gameId,
        status: 'waiting',
        countdown: null,
        winnerSide: null,
        winnerId: null,
        counts: { bottom: 5, top: 5 },
        players: new Map(),
        rematchVotes: new Set(),
        pucks: createInitialPucks(),
        countdownTimer: null,
        physicsTimer: null,
        lastTickAt: Date.now(),
        dirty: false,
      };
      rooms.set(roomKey, room);
    }

    socket.join(`game:${roomKey}`);
    socket.data.activeGameRoom = roomKey;

    let assignedSide = findPlayerSide(room, userId);
    if (!assignedSide) {
      if (!room.players.has('bottom')) {
        assignedSide = 'bottom';
      } else if (!room.players.has('top')) {
        assignedSide = 'top';
      } else {
        socket.emit('game:error', { message: 'Game room is full.' });
        return;
      }

      room.players.set(assignedSide, {
        id: userId,
        username: socket.user.username,
        displayName: socket.user.displayName,
        avatar: socket.user.avatar,
        assignedColor: socket.user.assignedColor,
        socketIds: new Set([socket.id]),
      });
    } else {
      const existing = room.players.get(assignedSide);
      existing.socketIds.add(socket.id);
    }

    if (room.players.size === 2 && room.status === 'waiting') {
      startCountdown(io, room);
    } else {
      io.to(`game:${roomKey}`).emit('game:state', serializeRoom(room));
    }
  });

  socket.on('game:leave', ({ conversationId, gameId = 'sling_puck' }) => {
    if (!conversationId) return;
    const roomKey = getRoomKey(conversationId, gameId);
    if (socket.data.activeGameRoom === roomKey) {
      socket.data.activeGameRoom = null;
    }
    leaveRoom(io, socket, roomKey);
  });

  socket.on('game:invite', async ({ conversationId, recipientId, gameId = 'sling_puck' }) => {
    if (!conversationId || !recipientId) return;
    try {
      const conv = await Conversation.findById(conversationId).select('participants');
      if (!conv || !conv.participants.some((id) => id.toString() === userId)) return;
    } catch (_err) {
      return;
    }

    io.to(`user:${String(recipientId)}`).emit('game:invite', {
      conversationId,
      gameId,
      from: {
        id: userId,
        username: socket.user.username,
        displayName: socket.user.displayName,
        avatar: socket.user.avatar,
        assignedColor: socket.user.assignedColor,
      },
    });
  });

  socket.on('game:sling_grab', ({ roomKey, puckId, x, y }) => {
    const room = rooms.get(roomKey);
    if (!room || room.status !== 'playing') return;

    const side = findPlayerSide(room, userId);
    if (!side) return;

    // Release any other puck held by this side first
    room.pucks.forEach((p) => {
      if (p.grabbedBy === side) p.grabbedBy = null;
    });

    const puck = room.pucks.find((p) => p.id === puckId);
    if (!puck || puck.grabbedBy) return;
    if (!isPuckOnSide(puck, side)) return;

    puck.grabbedBy = side;
    puck.vx = 0;
    puck.vy = 0;
    if (Number.isFinite(x) && Number.isFinite(y)) {
      const clamped = clampPuckToSide(side, x, y);
      puck.x = clamped.x;
      puck.y = clamped.y;
    }
    room.dirty = true;
  });

  socket.on('game:sling_aim', ({ roomKey, puckId, x, y }) => {
    const room = rooms.get(roomKey);
    if (!room || room.status !== 'playing') return;

    const side = findPlayerSide(room, userId);
    if (!side) return;

    const puck = room.pucks.find((p) => p.id === puckId && p.grabbedBy === side);
    if (!puck) return;
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;

    const clamped = clampPuckToSide(side, x, y);
    puck.x = clamped.x;
    puck.y = clamped.y;
    puck.vx = 0;
    puck.vy = 0;
    room.dirty = true;
  });

  socket.on('game:sling_release', ({ roomKey, puckId, x, y }) => {
    const room = rooms.get(roomKey);
    if (!room || room.status !== 'playing') return;

    const side = findPlayerSide(room, userId);
    if (!side) return;

    const puck = room.pucks.find((p) => p.id === puckId && p.grabbedBy === side);
    if (!puck) return;

    if (Number.isFinite(x) && Number.isFinite(y)) {
      const clamped = clampPuckToSide(side, x, y);
      puck.x = clamped.x;
      puck.y = clamped.y;
    }

    puck.grabbedBy = null;
    const launch = computeLaunchVelocity(side, puck.x, puck.y);
    if (launch) {
      puck.vx = launch.vx;
      puck.vy = launch.vy;
      io.to(`game:${room.roomKey}`).emit('game:sfx', { type: 'sling', side });
    }
    room.dirty = true;
  });

  socket.on('game:rematch', ({ roomKey }) => {
    const room = rooms.get(roomKey);
    if (!room || room.players.size < 2) return;
    if (room.status !== 'finished') return;

    const side = findPlayerSide(room, userId);
    if (!side) return;

    room.rematchVotes.add(userId);
    if (room.rematchVotes.size >= 2) {
      startCountdown(io, room);
    } else {
      io.to(`game:${roomKey}`).emit('game:state', serializeRoom(room));
    }
  });

  socket.on('disconnect', () => {
    if (socket.data.activeGameRoom) {
      leaveRoom(io, socket, socket.data.activeGameRoom);
    }
  });
};

module.exports = { initGameSockets };
