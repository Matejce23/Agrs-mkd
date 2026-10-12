// Website session auth (separate from the Skalio token). Signs a short JWT that
// identifies which website user is calling; the server then loads that user's
// Skalio token from the store to talk to Skalio.

import jwt from 'jsonwebtoken';

const SECRET = process.env.SESSION_SECRET || 'dev-only-insecure-secret';
const TTL = '12h';

export function issueSession(user) {
  return jwt.sign({ sub: user.username, name: user.displayName }, SECRET, { expiresIn: TTL });
}

// Site access allow-list. Only these website users can use the dashboard; everyone else sees a generic
// "503 Service Unavailable" page (looks like the site is down) — at login AND on any request made with
// an older session. Change with SITE_USERS=mat,tale,… in the env; SITE_USERS=* opens it to everyone.
const SITE_USERS = (process.env.SITE_USERS || 'mat,tale').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
export const siteAllowed = (username) => SITE_USERS.includes('*') || SITE_USERS.includes(String(username || '').trim().toLowerCase());
export const UNAVAILABLE = { error: 'Service Unavailable', unavailable: true };

export function requireAuth(req, res, next) {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : null;
  if (!token) return res.status(401).json({ error: 'Not authenticated' });
  try {
    req.user = jwt.verify(token, SECRET);
  } catch {
    return res.status(401).json({ error: 'Session expired' });
  }
  if (!siteAllowed(req.user.sub)) return res.status(503).json(UNAVAILABLE);
  next();
}
