const { createApp } = require('../server/index');

/**
 * Vercel Serverless Function entry point.
 * Routes all /api/* and /uploads/* requests through Express.
 */
module.exports = async (req, res) => {
  const app = await createApp();
  return app(req, res);
};
