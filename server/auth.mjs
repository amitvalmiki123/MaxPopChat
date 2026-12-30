import crypto from 'node:crypto';

const SECRET = process.env.SESSION_SECRET || 'maxpopchat-dev-secret-change-me';

// ---- Password hashing (scrypt, no native deps) ----
export function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${hash}`;
}

export function verifyPassword(password, stored) {
  if (!stored || !stored.includes(':')) return false;
  const [salt, hash] = stored.split(':');
  const candidate = crypto.scryptSync(password, salt, 64).toString('hex');
  const a = Buffer.from(candidate, 'hex');
  const b = Buffer.from(hash, 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// ---- Signed session token (stateless) ----
// Format (base64url): userId.timestamp.hmac(userId.timestamp)
export function createToken(userId) {
  const payload = `${userId}.${Date.now()}`;
  const sig = crypto.createHmac('sha256', SECRET).update(payload).digest('hex');
  return Buffer.from(`${payload}.${sig}`).toString('base64url');
}

export function verifyToken(token) {
  if (!token) return null;
  try {
    const decoded = Buffer.from(token, 'base64url').toString('utf8');
    const [userId, ts, sig] = decoded.split('.');
    if (!userId || !ts || !sig) return null;
    const expected = crypto.createHmac('sha256', SECRET).update(`${userId}.${ts}`).digest('hex');
    if (!crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) return null;
    return Number(userId);
  } catch {
    return null;
  }
}
