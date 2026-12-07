const Conversation = require('../models/Conversation');
const GameRecord = require('../models/GameRecord');
const { pickRandomWords } = require('./scribbleWords');

const TOTAL_ROUNDS = 5;
const CHOOSE_SECONDS = 12;
const DRAW_SECONDS = 60;
const TURN_END_MS = 2800;

const scribbleRooms = new Map(); // conversationId -> room

const buildMaskedWord = (word, revealedIndices) => {
  return word
    .split('')
    .map((ch, idx) => {
      if (ch === ' ') return '   ';
      return revealedIndices.has(idx) ? ch.toUpperCase() : '_';
    })
    .join(' ');
};

const levenshtein = (a, b) => {
  const m = a.length;
  const n = b.length;
  const dp = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0));
  for (let i = 0; i <= m; i += 1) dp[i][0] = i;
  for (let j = 0; j <= n; j += 1) dp[0][j] = j;
  for (let i = 1; i <= m; i += 1) {
    for (let j = 1; j <= n; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost);
    }
  }
  return dp[m][n];
};

const clearRoomTimers = (room) => {
  if (room.intervalTimer) {
    clearInterval(room.intervalTimer);
    room.intervalTimer = null;
  }
  if (room.timeoutTimer) {
    clearTimeout(room.timeoutTimer);
    room.timeoutTimer = null;
  }
};

const serializeScribbleRoom = (room) => ({
  roomKey: room.roomKey,
  conversationId: room.conversationId,
  status: room.status, // 'waiting' | 'countdown' | 'choosing' | 'drawing' | 'turn_end' | 'finished'
  countdown: room.countdown,
  round: room.round,
  totalRounds: TOTAL_ROUNDS,
  turnIndex: room.turnIndex,
  drawerId: room.drawerId,
  timeLeft: room.timeLeft,
  canvasBg: room.canvasBg, // 'black' | 'white'
  maskedWord: room.secretWord ? buildMaskedWord(room.secretWord, room.revealedIndices) : '',
  wordLength: room.secretWord ? room.secretWord.replace(/\s+/g, '').length : 0,
  revealedWord: room.status === 'turn_end' || room.status === 'finished' ? room.secretWord : '',
  turnReason: room.turnReason || '',
  players: room.players.map((p) => ({
    id: p.id,
    username: p.username,
    displayName: p.displayName,
    avatar: p.avatar,
    assignedColor: p.assignedColor,
    score: p.score,
  })),
  strokes: room.strokes,
  guesses: room.guesses.slice(-40),
  winnerId: room.winnerId,
  winnerUsername: room.winnerUsername,
  isDraw: room.isDraw,
  rematchUserIds: Array.from(room.rematchVotes),
});

const broadcastState = (io, room) => {
  io.to(`scribble:${room.conversationId}`).emit('scribble:state', serializeScribbleRoom(room));
};

const revealRandomHintLetter = (room) => {
  if (!room.secretWord) return;
  const candidateIndices = [];
  for (let i = 0; i < room.secretWord.length; i += 1) {
    if (room.secretWord[i] !== ' ' && !room.revealedIndices.has(i)) {
      candidateIndices.push(i);
    }
  }
  // Keep at least 2 hidden characters
  if (candidateIndices.length <= 2) return;
  const pick = candidateIndices[Math.floor(Math.random() * candidateIndices.length)];
  room.revealedIndices.add(pick);
};

const finishMatch = async (io, room) => {
  clearRoomTimers(room);
  room.status = 'finished';

  const [p1, p2] = room.players;
  if (p1 && p2) {
    if (p1.score === p2.score) {
      room.isDraw = true;
      room.winnerId = null;
      room.winnerUsername = '';
    } else {
      const winner = p1.score > p2.score ? p1 : p2;
      room.isDraw = false;
      room.winnerId = winner.id;
      room.winnerUsername = winner.username;
    }

    try {
      await GameRecord.create({
        conversation: room.conversationId,
        gameId: 'scribble',
        rounds: TOTAL_ROUNDS,
        players: room.players.map((p) => ({
          user: p.id,
          username: p.username,
          score: p.score,
        })),
        winner: room.winnerId || null,
        winnerUsername: room.winnerUsername,
        isDraw: room.isDraw,
      });
    } catch (err) {
      console.error('Failed to save Scribble GameRecord:', err.message);
    }
  }

  broadcastState(io, room);
  io.to(`scribble:${room.conversationId}`).emit('scribble:finished', {
    winnerId: room.winnerId,
    winnerUsername: room.winnerUsername,
    isDraw: room.isDraw,
  });
};

const beginDrawingPhase = (io, room, chosenWord) => {
  clearRoomTimers(room);
  room.secretWord = chosenWord;
  room.usedWords.add(chosenWord);
  room.wordChoices = [];
  room.revealedIndices = new Set();
  room.strokes = [];
  room.canvasBg = 'black';
  room.status = 'drawing';
  room.timeLeft = DRAW_SECONDS;
  room.turnReason = '';

  broadcastState(io, room);
  io.to(`user:${room.drawerId}`).emit('scribble:secret_word', {
    conversationId: room.conversationId,
    word: chosenWord,
  });

  room.intervalTimer = setInterval(() => {
    if (room.status !== 'drawing' || room.players.length < 2) {
      clearRoomTimers(room);
      return;
    }

    room.timeLeft -= 1;

    if (room.timeLeft === 35 || room.timeLeft === 18) {
      revealRandomHintLetter(room);
    }

    if (room.timeLeft <= 0) {
      room.timeLeft = 0;
      endTurn(io, room, 'timeout');
      return;
    }

    broadcastState(io, room);
  }, 1000);
};

const endTurn = (io, room, reason) => {
  clearRoomTimers(room);
  room.status = 'turn_end';
  room.turnReason = reason;

  if (reason === 'timeout') {
    room.guesses.push({
      id: `sys_${Date.now()}`,
      type: 'system',
      text: `Time is up. The word was "${room.secretWord.toUpperCase()}".`,
    });
  }

  broadcastState(io, room);

  room.timeoutTimer = setTimeout(() => {
    if (room.players.length < 2) return;

    const totalTurns = TOTAL_ROUNDS * 2;
    if (room.turnIndex + 1 >= totalTurns) {
      finishMatch(io, room);
    } else {
      startNextTurn(io, room, room.turnIndex + 1);
    }
  }, TURN_END_MS);
};

const startNextTurn = (io, room, nextTurnIndex) => {
  clearRoomTimers(room);
  if (room.players.length < 2) return;

  room.turnIndex = nextTurnIndex;
  room.round = Math.floor(nextTurnIndex / 2) + 1;
  const drawer = room.players[nextTurnIndex % 2];
  room.drawerId = drawer.id;
  room.secretWord = '';
  room.revealedIndices = new Set();
  room.strokes = [];
  room.canvasBg = 'black';
  room.status = 'choosing';
  room.timeLeft = CHOOSE_SECONDS;
  room.turnReason = '';

  const choices = pickRandomWords(3, room.usedWords);
  room.wordChoices = choices;

  broadcastState(io, room);
  io.to(`user:${drawer.id}`).emit('scribble:word_choices', {
    conversationId: room.conversationId,
    choices,
  });

  room.intervalTimer = setInterval(() => {
    if (room.status !== 'choosing' || room.players.length < 2) {
      clearRoomTimers(room);
      return;
    }
    room.timeLeft -= 1;
    if (room.timeLeft <= 0) {
      const autoWord = room.wordChoices[0] || 'apple';
      beginDrawingPhase(io, room, autoWord);
      return;
    }
    broadcastState(io, room);
  }, 1000);
};

const startMatchCountdown = (io, room) => {
  clearRoomTimers(room);
  room.players.forEach((p) => {
    p.score = 0;
  });
  room.usedWords = new Set();
  room.guesses = [];
  room.strokes = [];
  room.secretWord = '';
  room.winnerId = null;
  room.winnerUsername = '';
  room.isDraw = false;
  room.rematchVotes.clear();
  room.round = 1;
  room.turnIndex = 0;
  room.status = 'countdown';
  room.countdown = 3;

  broadcastState(io, room);
  io.to(`scribble:${room.conversationId}`).emit('scribble:countdown', {
    conversationId: room.conversationId,
    value: 3,
  });

  room.intervalTimer = setInterval(() => {
    if (room.players.length < 2) {
      clearRoomTimers(room);
      room.status = 'waiting';
      room.countdown = null;
      broadcastState(io, room);
      return;
    }

    room.countdown -= 1;
    if (room.countdown > 0) {
      broadcastState(io, room);
      io.to(`scribble:${room.conversationId}`).emit('scribble:countdown', {
        conversationId: room.conversationId,
        value: room.countdown,
      });
      return;
    }

    clearInterval(room.intervalTimer);
    room.intervalTimer = null;
    room.countdown = 0;
    io.to(`scribble:${room.conversationId}`).emit('scribble:countdown', {
      conversationId: room.conversationId,
      value: 0,
    });
    startNextTurn(io, room, 0);
  }, 1000);
};

const leaveScribbleRoom = (io, socket, conversationId) => {
  const room = scribbleRooms.get(conversationId);
  if (!room) return;

  socket.leave(`scribble:${conversationId}`);
  const player = room.players.find((p) => p.id === socket.user.id);
  if (!player) return;

  player.socketIds.delete(socket.id);
  if (player.socketIds.size > 0) return;

  room.players = room.players.filter((p) => p.id !== socket.user.id);
  room.rematchVotes.delete(socket.user.id);
  clearRoomTimers(room);

  if (room.players.length === 0) {
    scribbleRooms.delete(conversationId);
    return;
  }

  room.status = 'waiting';
  room.countdown = null;
  room.secretWord = '';
  room.strokes = [];
  room.guesses = [];
  room.winnerId = null;
  room.winnerUsername = '';
  broadcastState(io, room);
};

const initScribbleSockets = (io, socket) => {
  const userId = socket.user.id;

  socket.on('scribble:join', async ({ conversationId }) => {
    if (!conversationId) return;
    try {
      const conv = await Conversation.findById(conversationId).select('participants');
      if (!conv || !conv.participants.some((id) => id.toString() === userId)) {
        socket.emit('scribble:error', { message: 'Unauthorized Scribble room.' });
        return;
      }
    } catch (_err) {
      socket.emit('scribble:error', { message: 'Invalid conversation.' });
      return;
    }

    let room = scribbleRooms.get(conversationId);
    if (!room) {
      room = {
        roomKey: `scribble:${conversationId}`,
        conversationId,
        status: 'waiting',
        countdown: null,
        round: 1,
        turnIndex: 0,
        drawerId: null,
        timeLeft: 0,
        canvasBg: 'black',
        secretWord: '',
        wordChoices: [],
        revealedIndices: new Set(),
        usedWords: new Set(),
        players: [],
        strokes: [],
        guesses: [],
        winnerId: null,
        winnerUsername: '',
        isDraw: false,
        rematchVotes: new Set(),
        intervalTimer: null,
        timeoutTimer: null,
      };
      scribbleRooms.set(conversationId, room);
    }

    socket.join(`scribble:${conversationId}`);
    socket.data.activeScribbleRoom = conversationId;

    let player = room.players.find((p) => p.id === userId);
    if (!player) {
      if (room.players.length >= 2) {
        socket.emit('scribble:error', { message: 'Scribble room is full.' });
        return;
      }
      player = {
        id: userId,
        username: socket.user.username,
        displayName: socket.user.displayName,
        avatar: socket.user.avatar,
        assignedColor: socket.user.assignedColor,
        score: 0,
        socketIds: new Set([socket.id]),
      };
      room.players.push(player);
    } else {
      player.socketIds.add(socket.id);
    }

    if (room.players.length === 2 && room.status === 'waiting') {
      startMatchCountdown(io, room);
    } else {
      socket.emit('scribble:state', serializeScribbleRoom(room));
      if (room.status === 'choosing' && room.drawerId === userId) {
        socket.emit('scribble:word_choices', {
          conversationId,
          choices: room.wordChoices,
        });
      }
      if (room.status === 'drawing' && room.drawerId === userId) {
        socket.emit('scribble:secret_word', {
          conversationId,
          word: room.secretWord,
        });
      }
      broadcastState(io, room);
    }
  });

  socket.on('scribble:leave', ({ conversationId }) => {
    if (!conversationId) return;
    if (socket.data.activeScribbleRoom === conversationId) {
      socket.data.activeScribbleRoom = null;
    }
    leaveScribbleRoom(io, socket, conversationId);
  });

  socket.on('scribble:choose_word', ({ conversationId, word }) => {
    const room = scribbleRooms.get(conversationId);
    if (!room || room.status !== 'choosing' || room.drawerId !== userId) return;
    if (!room.wordChoices.includes(word)) return;
    beginDrawingPhase(io, room, word);
  });

  socket.on('scribble:set_bg', ({ conversationId, bg }) => {
    const room = scribbleRooms.get(conversationId);
    if (!room || room.status !== 'drawing' || room.drawerId !== userId) return;
    const nextBg = bg === 'white' ? 'white' : 'black';
    room.canvasBg = nextBg;
    io.to(`scribble:${conversationId}`).emit('scribble:bg_changed', {
      conversationId,
      canvasBg: nextBg,
    });
  });

  socket.on('scribble:stroke_start', ({ conversationId, stroke }) => {
    const room = scribbleRooms.get(conversationId);
    if (!room || room.status !== 'drawing' || room.drawerId !== userId || !stroke) return;

    const cleanColor = stroke.color === '#000000' ? '#000000' : '#ffffff';
    const cleanWidth = Math.max(2, Math.min(28, Number(stroke.width) || 5));
    const newStroke = {
      id: String(stroke.id || Date.now()),
      color: cleanColor,
      isEraser: Boolean(stroke.isEraser),
      width: cleanWidth,
      points: Array.isArray(stroke.points) ? stroke.points.slice(0, 4) : [],
    };
    room.strokes.push(newStroke);
    socket.to(`scribble:${conversationId}`).emit('scribble:stroke_start', {
      conversationId,
      stroke: newStroke,
    });
  });

  socket.on('scribble:stroke_point', ({ conversationId, strokeId, point }) => {
    const room = scribbleRooms.get(conversationId);
    if (!room || room.status !== 'drawing' || room.drawerId !== userId || !point) return;

    const target = room.strokes.find((s) => s.id === strokeId);
    if (target) {
      target.points.push({ x: point.x, y: point.y });
    }
    socket.to(`scribble:${conversationId}`).emit('scribble:stroke_point', {
      conversationId,
      strokeId,
      point,
    });
  });

  socket.on('scribble:undo', ({ conversationId }) => {
    const room = scribbleRooms.get(conversationId);
    if (!room || room.status !== 'drawing' || room.drawerId !== userId) return;
    if (room.strokes.length === 0) return;
    room.strokes.pop();
    io.to(`scribble:${conversationId}`).emit('scribble:strokes_sync', {
      conversationId,
      strokes: room.strokes,
    });
  });

  socket.on('scribble:clear', ({ conversationId }) => {
    const room = scribbleRooms.get(conversationId);
    if (!room || room.status !== 'drawing' || room.drawerId !== userId) return;
    room.strokes = [];
    io.to(`scribble:${conversationId}`).emit('scribble:strokes_sync', {
      conversationId,
      strokes: [],
    });
  });

  socket.on('scribble:guess', ({ conversationId, text }) => {
    const room = scribbleRooms.get(conversationId);
    if (!room || room.status !== 'drawing') return;
    if (room.drawerId === userId) return;

    const cleanGuess = String(text || '').trim().replace(/\s+/g, ' ');
    if (!cleanGuess) return;

    const guessLower = cleanGuess.toLowerCase();
    const targetLower = room.secretWord.toLowerCase();

    if (guessLower === targetLower) {
      const guesser = room.players.find((p) => p.id === userId);
      const drawer = room.players.find((p) => p.id === room.drawerId);
      const guessPoints = 100 + room.timeLeft * 3;
      const drawerPoints = 60 + room.timeLeft * 2;

      if (guesser) guesser.score += guessPoints;
      if (drawer) drawer.score += drawerPoints;

      room.guesses.push({
        id: `g_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        type: 'correct',
        username: socket.user.username,
        text: `@${socket.user.username} guessed the word! (+${guessPoints} pts)`,
      });

      io.to(`scribble:${conversationId}`).emit('scribble:correct_guess', {
        conversationId,
        guesserId: userId,
        guesserUsername: socket.user.username,
      });

      endTurn(io, room, 'guessed');
      return;
    }

    const isClose =
      targetLower.length >= 4 &&
      Math.abs(guessLower.length - targetLower.length) <= 2 &&
      levenshtein(guessLower, targetLower) <= 2;

    room.guesses.push({
      id: `g_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      type: 'guess',
      username: socket.user.username,
      text: cleanGuess,
    });

    if (isClose) {
      socket.emit('scribble:close_guess', {
        conversationId,
        text: `"${cleanGuess}" is very close!`,
      });
    }

    broadcastState(io, room);
  });

  socket.on('scribble:rematch', ({ conversationId }) => {
    const room = scribbleRooms.get(conversationId);
    if (!room || room.status !== 'finished' || room.players.length < 2) return;
    if (!room.players.some((p) => p.id === userId)) return;

    room.rematchVotes.add(userId);
    if (room.rematchVotes.size >= 2) {
      startMatchCountdown(io, room);
    } else {
      broadcastState(io, room);
    }
  });

  socket.on('disconnect', () => {
    if (socket.data.activeScribbleRoom) {
      leaveScribbleRoom(io, socket, socket.data.activeScribbleRoom);
    }
  });
};

module.exports = { initScribbleSockets };
