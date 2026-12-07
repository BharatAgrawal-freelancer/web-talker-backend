const http = require('http');
const express = require('express');
const cors = require('cors');
const { Server } = require('socket.io');
const config = require('./config/env');
const connectDB = require('./config/db');
const { initSocket } = require('./socket');

const authRoutes = require('./routes/auth');
const userRoutes = require('./routes/users');
const chatRoutes = require('./routes/chats');
const canvasRoutes = require('./routes/canvas');
const callRoutes = require('./routes/calls');
const gameRoutes = require('./routes/games');
const watchRoutes = require('./routes/watch');

const app = express();
const server = http.createServer(app);

const corsOriginValidator = (origin, callback) => {
  if (!origin) return callback(null, true);
  if (config.allowedOrigins.length === 0 || config.allowedOrigins.includes('*')) {
    return callback(null, true);
  }
  if (config.allowedOrigins.includes(origin)) {
    return callback(null, true);
  }
  // Allow Vercel preview subdomains when *.vercel.app is configured or in general local dev
  if (/^https?:\/\/localhost(:\d+)?$/.test(origin)) {
    return callback(null, true);
  }
  return callback(new Error(`Origin ${origin} not allowed by CORS`));
};

app.use(
  cors({
    origin: corsOriginValidator,
    credentials: true,
  })
);
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true }));

app.get('/api/health', (_req, res) => {
  res.json({
    status: 'ok',
    service: 'WebTalker API',
    timestamp: new Date().toISOString(),
  });
});

app.use('/api/auth', authRoutes);
app.use('/api/users', userRoutes);
app.use('/api/chats', chatRoutes);
app.use('/api/chats', canvasRoutes);
app.use('/api/calls', callRoutes);
app.use('/api/games', gameRoutes);
app.use('/api/watch', watchRoutes);

app.use((err, _req, res, _next) => {
  if (err && err.name === 'MulterError') {
    return res.status(400).json({ message: err.message });
  }
  if (err) {
    return res.status(400).json({ message: err.message || 'Request failed.' });
  }
  return res.status(500).json({ message: 'Internal server error.' });
});

const io = new Server(server, {
  cors: {
    origin: corsOriginValidator,
    credentials: true,
    methods: ['GET', 'POST', 'PATCH', 'DELETE'],
  },
});

app.set('io', io);
initSocket(io);

const start = async () => {
  try {
    await connectDB();
    server.listen(config.port, () => {
      console.log(`WebTalker backend listening on port ${config.port} (${config.nodeEnv})`);
    });
  } catch (err) {
    console.error('Failed to start WebTalker backend:', err);
    process.exit(1);
  }
};

start();
