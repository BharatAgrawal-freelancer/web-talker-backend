const mongoose = require('mongoose');
const config = require('./env');

const connectDB = async () => {
  if (!config.mongodbUri) {
    throw new Error('MONGODB_URI is missing in environment variables.');
  }
  const conn = await mongoose.connect(config.mongodbUri);
  console.log(`MongoDB connected: ${conn.connection.host}`);
  return conn;
};

module.exports = connectDB;
