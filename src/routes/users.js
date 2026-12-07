const express = require('express');
const User = require('../models/User');
const { requireAuth } = require('../middleware/auth');
const upload = require('../middleware/upload');
const { cloudinary, uploadBufferToCloudinary } = require('../config/cloudinary');

const router = express.Router();

router.get('/search', requireAuth, async (req, res) => {
  try {
    const q = String(req.query.q || '').trim().toLowerCase();
    if (!q) {
      return res.json({ users: [] });
    }

    const escaped = q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const regex = new RegExp(escaped, 'i');

    const users = await User.find({
      _id: { $ne: req.user._id },
      isVerified: true,
      $or: [{ username: regex }, { displayName: regex }],
    })
      .select('username displayName avatar assignedColor lastSeen')
      .limit(15);

    return res.json({
      users: users.map((u) => ({
        id: u._id.toString(),
        username: u.username,
        displayName: u.displayName || u.username,
        avatar: u.avatar,
        assignedColor: u.assignedColor,
        lastSeen: u.lastSeen,
      })),
    });
  } catch (err) {
    console.error('User search error:', err);
    return res.status(500).json({ message: 'Failed to search users.' });
  }
});

router.put('/profile', requireAuth, upload.single('avatar'), async (req, res) => {
  try {
    const { displayName } = req.body;

    if (typeof displayName === 'string' && displayName.trim().length > 0) {
      req.user.displayName = displayName.trim().slice(0, 40);
    }

    if (req.file) {
      const uploaded = await uploadBufferToCloudinary(req.file.buffer, 'webtalker/avatars');
      if (req.user.avatarPublicId) {
        await cloudinary.uploader.destroy(req.user.avatarPublicId).catch(() => {});
      }
      req.user.avatar = uploaded.secure_url;
      req.user.avatarPublicId = uploaded.public_id;
    }

    await req.user.save();
    return res.json({
      message: 'Profile updated.',
      user: req.user.toSafeObject(),
    });
  } catch (err) {
    console.error('Profile update error:', err);
    return res.status(500).json({ message: err.message || 'Unable to update profile.' });
  }
});

module.exports = router;
