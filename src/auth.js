import { createHmac, timingSafeEqual, createHash, randomBytes, scryptSync } from 'node:crypto';

// Passwort wird nur als Hash gespeichert: "scrypt$<salt>$<hash>" (Hex).
export function hashPassword(pw) {
  const salt = randomBytes(16);
  return 'scrypt$' + salt.toString('hex') + '$' + scryptSync(String(pw), salt, 32).toString('hex');
}
export function verifyHash(pw, stored) {
  const [kind, salt, hash] = String(stored || '').split('$');
  if (kind !== 'scrypt' || !salt || !hash) return false;
  const got = scryptSync(String(pw), Buffer.from(salt, 'hex'), 32), want = Buffer.from(hash, 'hex');
  return got.length === want.length && timingSafeEqual(got, want);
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
