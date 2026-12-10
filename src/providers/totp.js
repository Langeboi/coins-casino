// RFC 6238 TOTP (6 digits, 30s, SHA-1): NOWPayments payout 2FA, and 2FA for our own accounts.
const crypto = require('node:crypto');

function base32Decode(s) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = '';
  for (const ch of s.replace(/=+$/, '').replace(/\s/g, '').toUpperCase()) {
    const v = alphabet.indexOf(ch);
    if (v < 0) throw new Error('Invalid base32 secret');
    bits += v.toString(2).padStart(5, '0');
  }
  const bytes = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) bytes.push(parseInt(bits.slice(i, i + 8), 2));
  return Buffer.from(bytes);
}

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
function base32Encode(buf) {
  let bits = '';
  for (const b of buf) bits += b.toString(2).padStart(8, '0');
  let out = '';
  for (let i = 0; i < bits.length; i += 5) out += ALPHABET[parseInt(bits.slice(i, i + 5).padEnd(5, '0'), 2)];
  return out;
}
const generateSecret = () => base32Encode(crypto.randomBytes(20));
const stepOf = (now) => Math.floor(now / 1000 / 30);

function totp(secret, now = Date.now()) {
  return codeAt(secret, stepOf(now));
}
function codeAt(secret, step) {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const h = crypto.createHmac('sha1', base32Decode(secret)).update(counter).digest();
  const o = h[h.length - 1] & 0xf;
  const code = (h.readUInt32BE(o) & 0x7fffffff) % 1_000_000;
  return String(code).padStart(6, '0');
}

// Accepts the current code or one step either side (clock drift). Returns the matched step, or null.
// Callers store the step and reject any step <= the last one used, so a code can't be replayed.
function verifyTotp(secret, code, now = Date.now()) {
  if (typeof code !== 'string' || !/^\d{6}$/.test(code.trim())) return null;
  const want = Buffer.from(code.trim());
  const step = stepOf(now);
  for (const s of [step - 1, step, step + 1]) {
    if (crypto.timingSafeEqual(Buffer.from(codeAt(secret, s)), want)) return s;
  }
  return null;
}

module.exports = { totp, base32Decode, base32Encode, generateSecret, verifyTotp };
