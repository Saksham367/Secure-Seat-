const express = require('express');
const router = express.Router();
const { getTicketForVerification } = require('../controllers/securityController');
const { protect } = require('../middlewares/authMiddleware');
const { requireRole } = require('../middlewares/roleMiddleware');

// Face embeddings are biometric data: only gate staff and admins may read them.
router.get('/ticket/:ticketId', protect, requireRole('Security', 'Admin'), getTicketForVerification);

module.exports = router;
