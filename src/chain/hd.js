// Watch-only HD wallets: derive one receive address per player from an extended PUBLIC key (xpub / zpub / Ltub ...).
// The server never sees a private key. The matching seed lives in your own wallet (hardware wallet, Electrum,
// Sparrow, MetaMask...), which is where you see, move and withdraw the funds.
//
// The key you paste is the ACCOUNT-level key (e.g. m/84'/0'/0' for BTC native segwit). Player n gets <account>/0/n,
// the same "receive" chain your wallet software shows, so deposits appear in your wallet too.
const { HDKey } = require('@scure/bip32');
const { secp256k1 } = require('@noble/curves/secp256k1');
const { sha256 } = require('@noble/hashes/sha256');
const { ripemd160 } = require('@noble/hashes/ripemd160');
const { keccak_256 } = require('@noble/hashes/sha3');
const { bech32, base58check, base58 } = require('@scure/base');

const b58c = base58check(sha256);
const hash160 = (b) => ripemd160(sha256(b));
const toHex = (b) => Buffer.from(b).toString('hex');

// Wallets export the same key under different version prefixes (xpub, ypub, zpub, Ltub, Mtub, dgub, tpub...).
// The derivation is identical, so swap the version bytes for the standard xpub ones before parsing.
const XPUB_VERSION = Uint8Array.from([0x04, 0x88, 0xb2, 0x1e]);
function parseExtendedPublicKey(str) {
  let raw;
  try { raw = b58c.decode(String(str).trim()); } catch { throw new Error('Not a valid extended public key (bad checksum)'); }
  if (raw.length !== 78) throw new Error('Not a valid extended public key (wrong length)');
  if (raw[45] !== 0x02 && raw[45] !== 0x03) throw new Error('That looks like a PRIVATE key. Only paste the public key (xpub/zpub). Never put a private key or seed on the server.');
  const fixed = Uint8Array.from(raw);
  fixed.set(XPUB_VERSION, 0);
  return HDKey.fromExtendedKey(b58c.encode(fixed));
}

// Address formats per chain.
const ENCODERS = {
  p2wpkh: (hrp) => (pub) => bech32.encode(hrp, [0, ...bech32.toWords(hash160(pub))]),
  p2pkh: (version) => (pub) => b58c.encode(Uint8Array.from([version, ...hash160(pub)])),
  evm: () => (pub) => {
    const full = secp256k1.ProjectivePoint.fromHex(pub).toRawBytes(false).slice(1);
    const addr = toHex(keccak_256(full).slice(-20));
    // EIP-55 checksum casing
    const h = toHex(keccak_256(addr));
    return '0x' + [...addr].map((c, i) => (parseInt(h[i], 16) >= 8 ? c.toUpperCase() : c)).join('');
  },
};

// One watch-only wallet per chain.
function createHdWallet(xpub, format) {
  const account = parseExtendedPublicKey(xpub);
  const receive = account.deriveChild(0);
  const encode = format;
  return {
    address: (index) => {
      if (!Number.isSafeInteger(index) || index < 0 || index >= 0x80000000) throw new Error('bad derivation index');
      return encode(receive.deriveChild(index).publicKey);
    },
  };
}

module.exports = { createHdWallet, parseExtendedPublicKey, ENCODERS, base58 };
