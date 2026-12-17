'use strict';

const { createBusTracker } = require('../lib/app');

const { handleRequest } = createBusTracker({ isServerless: true });

module.exports = async (req, res) => {
  return handleRequest(req, res);
};
