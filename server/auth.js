// Website session auth (separate from the Skalio token). Signs a short JWT that
// identifies which website user is calling; the server then loads that user's
// Skalio token from the store to talk to Skalio.

import jwt from 'jsonwebtoken';

const SECRET = process.env.SESSION_SECRET || 'dev-only-insecure-secret';
const TTL = '12h';

export function issueSession(user) {
  return jwt.sign({ sub: user.username, name: user.displayName }, SECRET, { expiresIn: TTL });
}

export function requireAuth(req, res, next) {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : null;
  if (!token) return res.status(401).json({ error: 'Not authenticated' });
  try {
    req.user = jwt.verify(token, SECRET);
    next();
  } catch {
    res.status(401).json({ error: 'Session expired' });
  }
}
