const express = require('express');
const locationController = require('../controllers/locationController');

const router = express.Router();

router.get('/search', locationController.search);
router.get('/reverse', locationController.reverse);

module.exports = router;
