const fs = require('fs');
const path = require('path');
const dotenv = require('dotenv');

// Load backend/.env if present, then fall back to workspace root .env for local dev
const localEnvPath = path.resolve(__dirname, '../../.env');
const rootEnvPath = path.resolve(__dirname, '../../../.env');

if (fs.existsSync(localEnvPath)) {
  dotenv.config({ path: localEnvPath });
}
if (fs.existsSync(rootEnvPath)) {
  dotenv.config({ path: rootEnvPath, override: false });
}

const parseAllowedOrigins = () => {
  const raw = process.env.CLIENT_URL || '';
  return raw
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
};

module.exports = {
  port: Number(process.env.PORT) || 5000,
  nodeEnv: (process.env.NODE_ENV || 'development').trim().replace(/^['"]|['"]$/g, ''),
  mongodbUri: process.env.MONGODB_URI,
  jwtSecret: process.env.JWT_SECRET,
  allowedOrigins: parseAllowedOrigins(),
  cloudinary: {
    cloudName: process.env.CLOUDINARY_CLOUD_NAME,
    apiKey: process.env.CLOUDINARY_API_KEY,
    apiSecret: process.env.CLOUDINARY_API_SECRET,
  },
  smtp: {
    user: process.env.OtpVerifyUser || process.env.SMTP_USER,
    pass: process.env.OtpVerifyUserPassword || process.env.SMTP_PASS,
  },
  turn: {
    url: process.env.TURN_URL || '',
    username: process.env.TURN_USERNAME || '',
    credential: process.env.TURN_CREDENTIAL || '',
    meteredDomain: process.env.METERED_DOMAIN || '',
    meteredApiKey: process.env.METERED_API_KEY || '',
  },
  serperApiKey: (process.env.SERPER_API_KEY || '').trim(),
};
