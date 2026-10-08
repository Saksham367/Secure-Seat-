const crypto = require('crypto');
const dbPool = require('../config/db');
const pricing = require('../services/pricing');

// Test payment gateway: no real money moves. Swap in Razorpay/Stripe for production.

const createPaymentOrder = async (req, res) => {
    const matchId = Number(req.body.matchId);
    const seatId = Number(req.body.seatId);
    const { amount } = req.body;
    const userId = req.user.id;

    try {
        if (!Number.isInteger(matchId) || !Number.isInteger(seatId) || amount === undefined) {
            return res.status(400).json({ message: 'matchId, seatId, and amount are required' });
        }

        // Price is always computed on the server (demand-based surge included);
        // the client's amount is only accepted if it matches, so a tampered
        // request cannot buy a seat cheaper.
        const quote = await pricing.quoteSeat(matchId, seatId);
        if (!quote) {
            return res.status(404).json({ message: 'Seat or match configuration not found' });
        }
        if (Math.abs(Number(amount) - quote.price) > 0.01) {
            return res.status(409).json({
                message: 'Price changed. Please refresh and try again.',
                expectedPrice: quote.price,
            });
        }

        const orderId = `order_${matchId}_${seatId}_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
        const paymentRecord = await dbPool.query(
            `INSERT INTO Payments (user_id, order_id, amount, currency, status)
             VALUES ($1, $2, $3, 'INR', 'pending')
             RETURNING id, order_id, amount`,
            [userId, orderId, quote.price]
        );

        return res.status(200).json({
            orderId,
            paymentId: paymentRecord.rows[0].id,
            amount: quote.price,
            currency: 'INR',
            message: 'Payment order created (test payment gateway)',
        });
    } catch (error) {
        console.error('Error creating payment order:', error);
        return res.status(500).json({ message: 'Failed to create payment order' });
    }
};

// @desc    Verify a test-gateway payment
// @route   POST /api/payments/verify-payment
// @access  Private
const verifyPayment = async (req, res) => {
    const { orderId, paymentId, signature, cardName, cardNumber, cardType } = req.body;
    const userId = req.user.id;

    try {
        if (!orderId || !paymentId) {
            return res.status(400).json({ message: 'orderId and paymentId are required' });
        }
        if (!String(orderId).startsWith('order_')) {
            return res.status(400).json({ message: 'Invalid payment order ID format' });
        }

        const paymentUpdate = await dbPool.query(
            `UPDATE Payments
                SET payment_id = $1, signature = $2, status = 'completed', updated_at = NOW()
              WHERE order_id = $3 AND user_id = $4 AND status = 'pending'
              RETURNING id, amount`,
            [paymentId, signature || 'test_signature', orderId, userId]
        );
        if (paymentUpdate.rowCount === 0) {
            return res.status(404).json({ message: 'Pending payment not found for this user' });
        }

        // Record the transaction for the receipt. Only the last four digits
        // of the card are kept; the full number and CVV are never stored or logged.
        if (cardName && cardNumber) {
            const digits = String(cardNumber).replace(/\D/g, '');
            await dbPool.query(
                `INSERT INTO Bank (user_id, payment_id, card_holder_name, bank_name, card_number,
                                   card_type, transaction_amount, transaction_reference, transaction_date)
                 VALUES ($1, $2, $3, 'Test Mock Bank', $4, $5, $6, $7, NOW())`,
                [userId, paymentUpdate.rows[0].id, cardName, digits.slice(-4), cardType || 'Visa',
                 paymentUpdate.rows[0].amount, paymentId]
            ).catch((bankErr) => console.error('Receipt record failed (non-fatal):', bankErr.message));
        }

        return res.status(200).json({
            message: 'Payment verified successfully',
            paymentId: paymentUpdate.rows[0].id,
            fakePaymentId: paymentId,
        });
    } catch (error) {
        console.error('Error verifying payment:', error);
        return res.status(500).json({ message: 'Payment verification failed' });
    }
};

// @desc    Handle failed payment
// @route   POST /api/payments/handle-payment-failure
// @access  Private
const handlePaymentFailure = async (req, res) => {
    const { orderId, error } = req.body;
    const userId = req.user.id;

    try {
        // Update payment status to failed
        await dbPool.query(
            `UPDATE Payments 
             SET status = 'failed', updated_at = NOW()
             WHERE order_id = $1 AND user_id = $2`,
            [orderId, userId]
        );

        res.status(200).json({
            message: 'Payment failure recorded',
            error: error
        });

    } catch (error) {
        console.error('Error handling payment failure:', error);
        res.status(500).json({ 
            message: 'Error processing payment failure',
            error: error.message 
        });
    }
};

// @desc    Get payment history for user
// @route   GET /api/payments/history
// @access  Private
const getPaymentHistory = async (req, res) => {
    const userId = req.user.id;

    try {
        const payments = await dbPool.query(
            `SELECT id, order_id, amount, currency, status, payment_method, created_at
             FROM Payments
             WHERE user_id = $1
             ORDER BY created_at DESC`,
            [userId]
        );

        res.status(200).json({
            payments: payments.rows
        });

    } catch (error) {
        console.error('Error fetching payment history:', error);
        res.status(500).json({ 
            message: 'Failed to fetch payment history',
            error: error.message 
        });
    }
};

module.exports = {
    createPaymentOrder,
    verifyPayment,
    handlePaymentFailure,
    getPaymentHistory
};
