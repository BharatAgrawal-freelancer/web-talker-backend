const express = require('express');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const config = require('../config/env');
const User = require('../models/User');
const { requireAuth } = require('../middleware/auth');
const { pickUserColor } = require('../utils/colors');
const { sendOtpEmail } = require('../utils/email');

const router = express.Router();

const generateOtp = () => String(Math.floor(100000 + Math.random() * 900000));

const signToken = (userId) =>
  jwt.sign({ userId: String(userId) }, config.jwtSecret, { expiresIn: '14d' });

router.post('/signup', async (req, res) => {
  try {
    const { username, email, password, displayName, stealthPassword } = req.body;

    if (!username || !email || !password) {
      return res.status(400).json({ message: 'Username, email, and password are required.' });
    }

    const cleanUsername = String(username).trim().toLowerCase();
    const cleanEmail = String(email).trim().toLowerCase();

    if (!/^[a-z0-9_.]{3,24}$/.test(cleanUsername)) {
      return res.status(400).json({
        message: 'Username must be 3-24 characters using letters, numbers, underscores, or dots.',
      });
    }

    if (String(password).length < 6) {
      return res.status(400).json({ message: 'Password must be at least 6 characters.' });
    }

    const existingVerifiedUsername = await User.findOne({
      username: cleanUsername,
      isVerified: true,
    });
    if (existingVerifiedUsername) {
      return res.status(409).json({ message: 'Username is already taken.' });
    }

    const existingVerifiedEmail = await User.findOne({
      email: cleanEmail,
      isVerified: true,
    });
    if (existingVerifiedEmail) {
      return res.status(409).json({ message: 'Email is already registered.' });
    }

    const passwordHash = await bcrypt.hash(String(password), 10);
    const stealthPasswordHash =
      stealthPassword && String(stealthPassword).trim().length >= 4
        ? await bcrypt.hash(String(stealthPassword).trim(), 10)
        : null;

    const otp = generateOtp();
    const otpExpiresAt = new Date(Date.now() + 10 * 60 * 1000);

    // Reuse unverified record if user restarted signup, else create a new one
    let user = await User.findOne({
      $or: [{ email: cleanEmail }, { username: cleanUsername }],
      isVerified: false,
    });

    if (user) {
      user.username = cleanUsername;
      user.email = cleanEmail;
      user.displayName = displayName ? String(displayName).trim() : cleanUsername;
      user.passwordHash = passwordHash;
      user.stealthPasswordHash = stealthPasswordHash;
      user.otpCode = otp;
      user.otpExpiresAt = otpExpiresAt;
      await user.save();
    } else {
      const totalUsers = await User.countDocuments();
      user = await User.create({
        username: cleanUsername,
        email: cleanEmail,
        displayName: displayName ? String(displayName).trim() : cleanUsername,
        passwordHash,
        stealthPasswordHash,
        assignedColor: pickUserColor(totalUsers),
        isVerified: false,
        otpCode: otp,
        otpExpiresAt,
      });
    }

    await sendOtpEmail({
      to: user.email,
      username: user.username,
      otp,
    });

    return res.status(201).json({
      message: 'Verification code sent to your email.',
      email: user.email,
      username: user.username,
    });
  } catch (err) {
    console.error('Signup error:', err);
    return res.status(500).json({ message: err.message || 'Unable to complete signup.' });
  }
});

router.post('/verify-otp', async (req, res) => {
  try {
    const { email, otp } = req.body;
    if (!email || !otp) {
      return res.status(400).json({ message: 'Email and verification code are required.' });
    }

    const user = await User.findOne({ email: String(email).trim().toLowerCase() });
    if (!user) {
      return res.status(404).json({ message: 'Account not found.' });
    }

    if (user.isVerified) {
      const token = signToken(user._id);
      return res.json({ token, user: user.toSafeObject() });
    }

    if (!user.otpCode || user.otpCode !== String(otp).trim()) {
      return res.status(400).json({ message: 'Invalid verification code.' });
    }

    if (!user.otpExpiresAt || user.otpExpiresAt.getTime() < Date.now()) {
      return res.status(400).json({ message: 'Verification code expired. Request a new code.' });
    }

    user.isVerified = true;
    user.otpCode = null;
    user.otpExpiresAt = null;
    user.lastSeen = new Date();
    await user.save();

    const token = signToken(user._id);
    return res.json({
      message: 'Account verified.',
      token,
      user: user.toSafeObject(),
    });
  } catch (err) {
    console.error('Verify OTP error:', err);
    return res.status(500).json({ message: 'Verification failed.' });
  }
});

router.post('/resend-otp', async (req, res) => {
  try {
    const { email } = req.body;
    if (!email) {
      return res.status(400).json({ message: 'Email is required.' });
    }

    const user = await User.findOne({ email: String(email).trim().toLowerCase() });
    if (!user) {
      return res.status(404).json({ message: 'Account not found.' });
    }
    if (user.isVerified) {
      return res.status(400).json({ message: 'Account is already verified.' });
    }

    const otp = generateOtp();
    user.otpCode = otp;
    user.otpExpiresAt = new Date(Date.now() + 10 * 60 * 1000);
    await user.save();

    await sendOtpEmail({
      to: user.email,
      username: user.username,
      otp,
    });

    return res.json({ message: 'A new verification code has been sent.' });
  } catch (err) {
    console.error('Resend OTP error:', err);
    return res.status(500).json({ message: 'Could not resend verification code.' });
  }
});

router.post('/login', async (req, res) => {
  try {
    const { identifier, password } = req.body;
    if (!identifier || !password) {
      return res.status(400).json({ message: 'Username/email and password are required.' });
    }

    const cleanId = String(identifier).trim().toLowerCase();
    const user = await User.findOne({
      $or: [{ email: cleanId }, { username: cleanId }],
    });

    if (!user) {
      return res.status(401).json({ message: 'Invalid credentials.' });
    }

    const matches = await bcrypt.compare(String(password), user.passwordHash);
    if (!matches) {
      return res.status(401).json({ message: 'Invalid credentials.' });
    }

    if (!user.isVerified) {
      const otp = generateOtp();
      user.otpCode = otp;
      user.otpExpiresAt = new Date(Date.now() + 10 * 60 * 1000);
      await user.save();
      await sendOtpEmail({ to: user.email, username: user.username, otp });

      return res.status(403).json({
        message: 'Account not verified. A fresh verification code was sent to your email.',
        needsVerification: true,
        email: user.email,
      });
    }

    user.lastSeen = new Date();
    await user.save();

    const token = signToken(user._id);
    return res.json({
      token,
      user: user.toSafeObject(),
    });
  } catch (err) {
    console.error('Login error:', err);
    return res.status(500).json({ message: 'Unable to sign in.' });
  }
});

router.get('/me', requireAuth, async (req, res) => {
  return res.json({ user: req.user.toSafeObject() });
});

router.post('/verify-stealth', requireAuth, async (req, res) => {
  try {
    const { password } = req.body;
    if (!password) {
      return res.status(400).json({ message: 'Password is required.' });
    }

    const hashToCheck = req.user.stealthPasswordHash || req.user.passwordHash;
    const isValid = await bcrypt.compare(String(password), hashToCheck);
    if (!isValid) {
      return res.status(401).json({ message: 'Incorrect password.' });
    }

    return res.json({ verified: true });
  } catch (err) {
    return res.status(500).json({ message: 'Unable to verify password.' });
  }
});

router.put('/stealth-password', requireAuth, async (req, res) => {
  try {
    const { currentPassword, newStealthPassword } = req.body;
    if (!currentPassword || !newStealthPassword) {
      return res.status(400).json({ message: 'Current and new stealth passwords are required.' });
    }
    if (String(newStealthPassword).trim().length < 4) {
      return res.status(400).json({ message: 'Stealth password must be at least 4 characters.' });
    }

    const activeHash = req.user.stealthPasswordHash || req.user.passwordHash;
    const ok = await bcrypt.compare(String(currentPassword), activeHash);
    if (!ok) {
      return res.status(401).json({ message: 'Current password is incorrect.' });
    }

    req.user.stealthPasswordHash = await bcrypt.hash(String(newStealthPassword).trim(), 10);
    await req.user.save();

    return res.json({
      message: 'Stealth password updated.',
      user: req.user.toSafeObject(),
    });
  } catch (err) {
    return res.status(500).json({ message: 'Could not update stealth password.' });
  }
});

module.exports = router;
