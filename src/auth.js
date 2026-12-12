import { createHmac, timingSafeEqual, createHash, randomBytes } from 'node:crypto';

const sha = s => createHash('sha256').update(s).digest();
export function checkPassword(given, expected) {
  if (!expected) return false;
  return timingSafeEqual(sha(String(given)), sha(expected));
}
export function makeSession(secret, days = 30, now = Date.now()) {
  const exp = String(now + days * 864e5);
  return exp + '.' + createHmac('sha256', secret).update(exp).digest('hex');
}
export function verifySession(token, secret, now = Date.now()) {
  if (!token || !secret) return false;
  const [exp, mac] = String(token).split('.');
  if (!exp || !mac || Number(exp) < now) return false;
  const good = createHmac('sha256', secret).update(exp).digest('hex');
  return mac.length === good.length && timingSafeEqual(Buffer.from(mac), Buffer.from(good));
}
export const newSecret = () => randomBytes(32).toString('hex');

// Einfache Bremse gegen Passwort-Raten: 5 Fehlversuche je IP in 15 Minuten.
export function makeLimiter(max = 5, windowMs = 15 * 60e3) {
  const hits = new Map();
  return {
    blocked(ip, now = Date.now()) { const a = (hits.get(ip) || []).filter(t => now - t < windowMs); hits.set(ip, a); return a.length >= max; },
    fail(ip, now = Date.now()) { hits.set(ip, [...(hits.get(ip) || []), now]); },
    reset(ip) { hits.delete(ip); },
  };
}
