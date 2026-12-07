const mongoose = require('mongoose');

const gameRecordSchema = new mongoose.Schema(
  {
    conversation: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Conversation',
      required: true,
      index: true,
    },
    gameId: {
      type: String,
      required: true,
      enum: ['scribble', 'sling_puck'],
    },
    rounds: {
      type: Number,
      default: 5,
    },
    players: [
      {
        user: {
          type: mongoose.Schema.Types.ObjectId,
          ref: 'User',
          required: true,
        },
        username: {
          type: String,
          required: true,
        },
        score: {
          type: Number,
          default: 0,
        },
      },
    ],
    winner: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
    winnerUsername: {
      type: String,
      default: '',
    },
    isDraw: {
      type: Boolean,
      default: false,
    },
  },
  { timestamps: true }
);

gameRecordSchema.index({ conversation: 1, gameId: 1, createdAt: -1 });

module.exports = mongoose.model('GameRecord', gameRecordSchema);
