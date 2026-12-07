const express = require('express');
const Conversation = require('../models/Conversation');
const Message = require('../models/Message');
const CanvasItem = require('../models/CanvasItem');
const User = require('../models/User');
const { requireAuth } = require('../middleware/auth');
const upload = require('../middleware/upload');
const { cloudinary, uploadBufferToCloudinary } = require('../config/cloudinary');
const { generateCoverText, generateCoverAttachmentName } = require('../utils/coverText');

const router = express.Router();

const formatUserBrief = (user) => ({
  id: user._id.toString(),
  username: user.username,
  displayName: user.displayName || user.username,
  avatar: user.avatar || '',
  assignedColor: user.assignedColor,
  lastSeen: user.lastSeen,
});

const formatConversation = (conv, currentUserId) => {
  const partner = conv.participants.find(
    (p) => p._id.toString() !== String(currentUserId)
  );
  return {
    id: conv._id.toString(),
    partner: partner ? formatUserBrief(partner) : null,
    canvaCreated: Boolean(conv.canvaCreated),
    lastMessageText: conv.lastMessageText || '',
    lastMessageCoverText: conv.lastMessageCoverText || '',
    lastMessageIsHidden: Boolean(conv.lastMessageIsHidden),
    lastMessageAt: conv.lastMessageAt,
    updatedAt: conv.updatedAt,
  };
};

const formatMessage = (msg) => ({
  id: msg._id.toString(),
  conversationId: msg.conversation.toString(),
  senderId: msg.sender.toString(),
  text: msg.text || '',
  coverText: msg.coverText || '',
  imageUrl: msg.imageUrl || '',
  coverAttachmentName: msg.coverAttachmentName || '',
  isHidden: Boolean(msg.isHidden),
  createdAt: msg.createdAt,
});

const ensureParticipant = async (conversationId, userId) => {
  const conv = await Conversation.findById(conversationId).populate(
    'participants',
    'username displayName avatar assignedColor lastSeen'
  );
  if (!conv) return null;
  const isMember = conv.participants.some((p) => p._id.toString() === String(userId));
  return isMember ? conv : false;
};

router.get('/', requireAuth, async (req, res) => {
  try {
    const conversations = await Conversation.find({ participants: req.user._id })
      .populate('participants', 'username displayName avatar assignedColor lastSeen')
      .sort({ lastMessageAt: -1, updatedAt: -1 });

    return res.json({
      conversations: conversations.map((c) => formatConversation(c, req.user._id)),
    });
  } catch (err) {
    console.error('Fetch chats error:', err);
    return res.status(500).json({ message: 'Failed to load conversations.' });
  }
});

router.post('/start', requireAuth, async (req, res) => {
  try {
    const { recipientId, username } = req.body;
    let partner = null;

    if (recipientId) {
      partner = await User.findById(recipientId);
    } else if (username) {
      partner = await User.findOne({
        username: String(username).trim().toLowerCase(),
        isVerified: true,
      });
    }

    if (!partner || !partner.isVerified) {
      return res.status(404).json({ message: 'User not found.' });
    }

    if (partner._id.toString() === req.user._id.toString()) {
      return res.status(400).json({ message: 'You cannot start a conversation with yourself.' });
    }

    const ids = [req.user._id.toString(), partner._id.toString()].sort();
    const participantKey = ids.join('_');

    let conv = await Conversation.findOne({ participantKey }).populate(
      'participants',
      'username displayName avatar assignedColor lastSeen'
    );

    if (!conv) {
      conv = await Conversation.create({
        participants: ids,
        participantKey,
        lastMessageAt: new Date(),
      });
      conv = await Conversation.findById(conv._id).populate(
        'participants',
        'username displayName avatar assignedColor lastSeen'
      );
    }

    const payload = formatConversation(conv, req.user._id);
    const io = req.app.get('io');
    if (io) {
      io.to(`user:${partner._id.toString()}`).emit('chat:conversation_updated', {
        conversation: formatConversation(conv, partner._id),
      });
    }

    return res.json({ conversation: payload });
  } catch (err) {
    console.error('Start chat error:', err);
    return res.status(500).json({ message: 'Unable to start conversation.' });
  }
});

router.get('/:conversationId/messages', requireAuth, async (req, res) => {
  try {
    const conv = await ensureParticipant(req.params.conversationId, req.user._id);
    if (conv === null) return res.status(404).json({ message: 'Conversation not found.' });
    if (conv === false) return res.status(403).json({ message: 'Access denied.' });

    const messages = await Message.find({ conversation: conv._id }).sort({ createdAt: 1 });
    return res.json({
      conversation: formatConversation(conv, req.user._id),
      messages: messages.map(formatMessage),
    });
  } catch (err) {
    console.error('Fetch messages error:', err);
    return res.status(500).json({ message: 'Unable to load messages.' });
  }
});

router.post('/:conversationId/messages', requireAuth, upload.single('image'), async (req, res) => {
  try {
    const conv = await ensureParticipant(req.params.conversationId, req.user._id);
    if (conv === null) return res.status(404).json({ message: 'Conversation not found.' });
    if (conv === false) return res.status(403).json({ message: 'Access denied.' });

    const rawText = typeof req.body.text === 'string' ? req.body.text.trim() : '';
    const isHidden = req.body.isHidden === true || req.body.isHidden === 'true';

    if (!rawText && !req.file) {
      return res.status(400).json({ message: 'Message text or image is required.' });
    }

    let imageUrl = '';
    let imagePublicId = '';
    let coverAttachmentName = '';

    if (req.file) {
      const uploaded = await uploadBufferToCloudinary(req.file.buffer, 'webtalker/messages');
      imageUrl = uploaded.secure_url;
      imagePublicId = uploaded.public_id;
      coverAttachmentName = generateCoverAttachmentName(uploaded.public_id);
    }

    const coverText = rawText
      ? generateCoverText(rawText, req.user._id.toString())
      : 'Attached the updated sprint specification document.';

    const message = await Message.create({
      conversation: conv._id,
      sender: req.user._id,
      text: rawText,
      coverText,
      imageUrl,
      imagePublicId,
      coverAttachmentName,
      isHidden,
    });

    conv.lastMessageText = rawText || 'Image attachment';
    conv.lastMessageCoverText = coverText;
    conv.lastMessageIsHidden = isHidden;
    conv.lastMessageAt = message.createdAt;
    await conv.save();

    const formatted = formatMessage(message);
    const io = req.app.get('io');
    if (io) {
      io.to(`conv:${conv._id.toString()}`).emit('chat:new_message', {
        message: formatted,
      });
      conv.participants.forEach((participant) => {
        io.to(`user:${participant._id.toString()}`).emit('chat:conversation_updated', {
          conversation: formatConversation(conv, participant._id),
          message: formatted,
        });
      });
    }

    return res.status(201).json({ message: formatted });
  } catch (err) {
    console.error('Send message error:', err);
    return res.status(500).json({ message: err.message || 'Unable to send message.' });
  }
});

router.delete('/:conversationId/messages/:messageId', requireAuth, async (req, res) => {
  try {
    const conv = await ensureParticipant(req.params.conversationId, req.user._id);
    if (conv === null) return res.status(404).json({ message: 'Conversation not found.' });
    if (conv === false) return res.status(403).json({ message: 'Access denied.' });

    const message = await Message.findOne({
      _id: req.params.messageId,
      conversation: conv._id,
    });

    if (!message) {
      return res.status(404).json({ message: 'Message not found.' });
    }

    if (message.imagePublicId) {
      await cloudinary.uploader.destroy(message.imagePublicId).catch(() => {});
    }

    await message.deleteOne();

    const latest = await Message.findOne({ conversation: conv._id }).sort({ createdAt: -1 });
    conv.lastMessageText = latest ? latest.text || 'Image attachment' : '';
    conv.lastMessageCoverText = latest ? latest.coverText || '' : '';
    conv.lastMessageIsHidden = latest ? Boolean(latest.isHidden) : false;
    conv.lastMessageAt = latest ? latest.createdAt : conv.createdAt;
    await conv.save();

    const io = req.app.get('io');
    if (io) {
      io.to(`conv:${conv._id.toString()}`).emit('chat:message_deleted', {
        conversationId: conv._id.toString(),
        messageId: req.params.messageId,
      });
      conv.participants.forEach((participant) => {
        io.to(`user:${participant._id.toString()}`).emit('chat:conversation_updated', {
          conversation: formatConversation(conv, participant._id),
        });
      });
    }

    return res.json({ deletedId: req.params.messageId });
  } catch (err) {
    console.error('Delete message error:', err);
    return res.status(500).json({ message: 'Unable to delete message.' });
  }
});

router.delete('/:conversationId', requireAuth, async (req, res) => {
  try {
    const conv = await ensureParticipant(req.params.conversationId, req.user._id);
    if (conv === null) return res.status(404).json({ message: 'Conversation not found.' });
    if (conv === false) return res.status(403).json({ message: 'Access denied.' });

    const messagesWithImages = await Message.find({
      conversation: conv._id,
      imagePublicId: { $ne: '' },
    }).select('imagePublicId');

    await Promise.all(
      messagesWithImages.map((m) =>
        cloudinary.uploader.destroy(m.imagePublicId).catch(() => {})
      )
    );

    await Message.deleteMany({ conversation: conv._id });
    await CanvasItem.deleteMany({ conversation: conv._id });
    await Conversation.deleteOne({ _id: conv._id });

    const io = req.app.get('io');
    if (io) {
      const payload = { conversationId: conv._id.toString() };
      io.to(`conv:${conv._id.toString()}`).emit('chat:deleted', payload);
      conv.participants.forEach((participant) => {
        io.to(`user:${participant._id.toString()}`).emit('chat:deleted', payload);
      });
    }

    return res.json({ deletedConversationId: conv._id.toString() });
  } catch (err) {
    console.error('Delete chat error:', err);
    return res.status(500).json({ message: 'Unable to delete chat.' });
  }
});

module.exports = router;
