const locationService = require('../services/locationService');

async function search(req, res, next) {
  try {
    const results = await locationService.search(req.query.q);
    return res.json({ results });
  } catch (error) {
    return next(error);
  }
}

async function reverse(req, res, next) {
  try {
    const result = await locationService.reverse(req.query.latitude ?? req.query.lat, req.query.longitude ?? req.query.lon);
    return res.json(result);
  } catch (error) {
    return next(error);
  }
}

module.exports = { search, reverse };
