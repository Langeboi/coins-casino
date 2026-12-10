// Manual KYC: users upload documents, an admin reviews them and approves or rejects.
// Files are stored outside the web root, encrypted with AES-256-GCM, under random names.
// Swapping in a vendor (Sumsub, Onfido, Veriff...) later only needs to set users.kyc_status from its webhook.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const config = require('./config');
const { AppError } = require('./errors');
const { dataKey } = require('./secrets');

const DOC_TYPES = {
  id_document: 'Passport, national ID or driving licence (front)',
  id_document_back: 'ID / driving licence (back)',
  proof_of_address: 'Proof of address (utility bill or bank statement, last 3 months)',
  selfie: 'Selfie holding your ID',
  other: 'Other (source of funds etc.)',
};

const encryptionKey = dataKey;
const LOCKED = ['pending', 'approved', 'rejected']; // rejected is final

// Detect the real file type from its first bytes; the browser-supplied type is not trusted.
function sniff(buf) {
  if (buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.length > 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (buf.length > 4 && buf.subarray(0, 5).toString() === '%PDF-') return 'application/pdf';
  return null;
}

function createKyc(db) {
  const dir = path.resolve(config.kyc.storageDir);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });

  function upload(user, docType, file) {
    if (!DOC_TYPES[docType]) throw new AppError('Unknown document type');
    if (LOCKED.includes(user.kyc_status)) throw new AppError(user.kyc_status === 'rejected' ? 'Verification was rejected. Contact support.' : 'Your documents are already submitted');
    if (!file || !file.buffer?.length) throw new AppError('Choose a file');
    if (file.buffer.length > config.kyc.maxFileBytes) throw new AppError('File is too large (max 10 MB)');
    const mime = sniff(file.buffer);
    if (!mime || !config.kyc.allowedTypes.includes(mime)) throw new AppError('Upload a JPG, PNG or PDF');
    const count = db.prepare('SELECT COUNT(*) AS n FROM kyc_documents WHERE user_id = ?').get(user.id).n;
    if (count >= 20) throw new AppError('Too many documents. Contact support.');
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', encryptionKey(), iv);
    const enc = Buffer.concat([cipher.update(file.buffer), cipher.final()]);
    const key = crypto.randomBytes(24).toString('hex');
    fs.writeFileSync(path.join(dir, key), enc, { mode: 0o600 });
    const name = String(file.originalname || 'document').replace(/[^\w.\- ]/g, '_').slice(0, 100);
    const r = db.prepare('INSERT INTO kyc_documents (user_id, doc_type, original_name, mime, size, storage_key, iv, auth_tag) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(user.id, docType, name, mime, file.buffer.length, key, iv.toString('hex'), cipher.getAuthTag().toString('hex'));
    return { id: Number(r.lastInsertRowid), docType, name, size: file.buffer.length };
  }

  function removeDocument(user, docId) {
    if (LOCKED.includes(user.kyc_status)) throw new AppError('Submitted documents cannot be removed');
    const d = db.prepare('SELECT * FROM kyc_documents WHERE id = ? AND user_id = ?').get(docId, user.id);
    if (!d) throw new AppError('Not found', 404);
    fs.rmSync(path.join(dir, d.storage_key), { force: true });
    db.prepare('DELETE FROM kyc_documents WHERE id = ?').run(d.id);
  }

  function submit(user) {
    if (LOCKED.includes(user.kyc_status)) throw new AppError(user.kyc_status === 'rejected' ? 'Verification was rejected. Contact support.' : 'Already submitted');
    const have = new Set(db.prepare('SELECT doc_type FROM kyc_documents WHERE user_id = ?').all(user.id).map((r) => r.doc_type));
    const missing = config.kyc.required.filter((t) => !have.has(t));
    if (missing.length) throw new AppError(`Still missing: ${missing.map((t) => DOC_TYPES[t]).join('; ')}`);
    db.prepare("UPDATE users SET kyc_status = 'pending', kyc_note = NULL WHERE id = ?").run(user.id);
    return { status: 'pending' };
  }

  const listDocuments = (userId) => db.prepare('SELECT id, doc_type, original_name, mime, size, created_at FROM kyc_documents WHERE user_id = ? ORDER BY id').all(userId);

  function status(user) {
    return { status: user.kyc_status, note: user.kyc_note, required: config.kyc.required, docTypes: DOC_TYPES, documents: listDocuments(user.id) };
  }

  // Admin side
  function queue() {
    return db.prepare(`SELECT id, email, first_name, last_name, date_of_birth, address_line1, city, postal_code, country, kyc_status, created_at
      FROM users WHERE kyc_status = 'pending' ORDER BY id`).all().map((u) => ({ ...u, documents: listDocuments(u.id) }));
  }

  function readDocument(docId) {
    const d = db.prepare('SELECT * FROM kyc_documents WHERE id = ?').get(docId);
    if (!d) throw new AppError('Not found', 404);
    const decipher = crypto.createDecipheriv('aes-256-gcm', encryptionKey(), Buffer.from(d.iv, 'hex'));
    decipher.setAuthTag(Buffer.from(d.auth_tag, 'hex'));
    const data = Buffer.concat([decipher.update(fs.readFileSync(path.join(dir, d.storage_key))), decipher.final()]);
    return { mime: d.mime, name: d.original_name, data };
  }

  // decision: approved | retry (user can re-upload) | rejected (final)
  function review(adminId, userId, decision, note) {
    if (!['approved', 'retry', 'rejected'].includes(decision)) throw new AppError('Bad decision');
    if ((decision !== 'approved') && !note) throw new AppError('Add a note telling the user why');
    if (adminId === userId) throw new AppError('You cannot review your own verification', 403);
    const u = db.prepare('SELECT id, kyc_status FROM users WHERE id = ?').get(userId);
    if (!u) throw new AppError('User not found', 404);
    // Approve / ask for more only for a submitted case. Rejecting is allowed any time (e.g. fraud found later).
    if (decision !== 'rejected' && u.kyc_status !== 'pending') throw new AppError('This user has not submitted documents for review', 409);
    note = note == null ? null : String(note).slice(0, 1000);
    db.prepare('UPDATE users SET kyc_status = ?, kyc_note = ? WHERE id = ?').run(decision, note || null, userId);
    db.prepare('INSERT INTO kyc_reviews (user_id, admin_id, decision, note) VALUES (?, ?, ?, ?)').run(userId, adminId, decision, note || null);
    return { status: decision };
  }

  return { upload, removeDocument, submit, status, queue, readDocument, review, DOC_TYPES };
}

module.exports = { createKyc, sniff };
