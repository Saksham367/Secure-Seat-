const express = require('express');
const router = express.Router();
const { lockSeat, releaseSeat, confirmBooking, getMyTickets } = require('../controllers/bookingController');
const { protect } = require('../middlewares/authMiddleware');

// protect verifies the JWT and populates req.user
router.post('/lock-seat', protect, lockSeat);
router.post('/release-seat', protect, releaseSeat);
router.post('/confirm', protect, confirmBooking);
router.get('/my-tickets', protect, getMyTickets);

module.exports = router;
