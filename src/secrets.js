// Data encryption key (AES-256-GCM) for KYC files and 2FA secrets. Set KYC_ENCRYPTION_KEY (64 hex chars)
// outside play mode and back it up somewhere other than the server: losing it makes that data unreadable.
const crypto = require('node:crypto');
const config = require('./config');

function dataKey() {
  const hex = config.kyc.encryptionKey;
  if (/^[0-9a-f]{64}$/i.test(hex)) return Buffer.from(hex, 'hex');
  if (config.MODE !== 'play') throw new Error('KYC_ENCRYPTION_KEY must be 64 hex chars outside play mode');
  return crypto.createHash('sha256').update('dev-only-kyc-key').digest();
}

// Small values (2FA secrets): "iv.tag.ciphertext" in base64url.
function seal(text) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', dataKey(), iv);
  const enc = Buffer.concat([c.update(String(text), 'utf8'), c.final()]);
  return [iv, c.getAuthTag(), enc].map((b) => b.toString('base64url')).join('.');
}
function open(sealed) {
  const [iv, tag, enc] = String(sealed).split('.').map((p) => Buffer.from(p, 'base64url'));
  const d = crypto.createDecipheriv('aes-256-gcm', dataKey(), iv);
  d.setAuthTag(tag);
  return Buffer.concat([d.update(enc), d.final()]).toString('utf8');
}

module.exports = { dataKey, seal, open };
