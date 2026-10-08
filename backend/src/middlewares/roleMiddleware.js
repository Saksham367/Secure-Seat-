// requireRole('Security', 'Admin') lets only those roles through.
const requireRole = (...roles) => (req, res, next) => {
    if (req.user && roles.includes(req.user.role)) return next();
    return res.status(403).json({ message: `Access denied: requires role ${roles.join(' or ')}` });
};

module.exports = { requireRole };
