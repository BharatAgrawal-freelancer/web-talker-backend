const nodemailer = require('nodemailer');
const config = require('../config/env');

let transporter = null;

const getTransporter = () => {
  if (transporter) return transporter;
  if (!config.smtp.user || !config.smtp.pass) {
    throw new Error('SMTP credentials (OtpVerifyUser / OtpVerifyUserPassword) are missing.');
  }

  transporter = nodemailer.createTransport({
    service: 'gmail',
    auth: {
      user: config.smtp.user,
      pass: config.smtp.pass.replace(/\s+/g, ''),
    },
  });

  return transporter;
};

const sendOtpEmail = async ({ to, username, otp }) => {
  const mailer = getTransporter();
  const html = `
    <div style="background:#000000;color:#ffffff;font-family:Inter,Arial,sans-serif;padding:36px 24px;border:1px solid #262626;max-width:480px;margin:0 auto;">
      <div style="letter-spacing:0.22em;font-size:12px;text-transform:uppercase;color:#a3a3a3;margin-bottom:12px;">WEBTALKER // PRIVATE CHANNEL</div>
      <h1 style="margin:0 0 12px;font-size:22px;font-weight:600;color:#ffffff;">Verify your identity</h1>
      <p style="margin:0 0 24px;font-size:14px;line-height:1.6;color:#d4d4d4;">
        Hello <strong style="color:#ffffff;">@${username}</strong>, enter this one-time verification code to activate your WebTalker account:
      </p>
      <div style="background:#0d0d0d;border:1px solid #333333;padding:18px;text-align:center;font-size:30px;font-weight:700;letter-spacing:0.35em;color:#ffffff;margin-bottom:24px;">
        ${otp}
      </div>
      <p style="margin:0;font-size:12px;color:#737373;">
        This code expires in 10 minutes. If you did not request this, ignore this message.
      </p>
    </div>
  `;

  await mailer.sendMail({
    from: `"WebTalker Security" <${config.smtp.user}>`,
    to,
    subject: `${otp} is your WebTalker verification code`,
    text: `Your WebTalker verification code is ${otp}. It expires in 10 minutes.`,
    html,
  });
};

module.exports = { sendOtpEmail };
