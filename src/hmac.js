// Machine-to-machine signatures between Arena and Moment (HMAC-SHA256), one key set per direction and per environment.
// Signed string, one field per line:
//   <protocol version>\n<HTTP METHOD>\n<path and query>\n<unix timestamp>\n<nonce>\n<hex sha256 of the raw body>
// Headers: X-<Side>-Key-Id, X-<Side>-Timestamp, X-<Side>-Nonce, X-<Side>-Signature (base64url HMAC, no prefix).
// Arena → Moment uses side "Arena" and version "arena-hmac-v1"; Moment → Arena uses side "Moment" and "moment-hmac-v1".
const crypto = require('node:crypto');

const WINDOW_S = 300;
const bodyHash = raw => crypto.createHash('sha256').update(raw ?? '').digest('hex');
const base = ({ version, method, path, ts, nonce, raw }) => [version, method.toUpperCase(), path, ts, nonce, bodyHash(raw)].join('\n');
const mac = (secret, s) => crypto.createHmac('sha256', secret).update(s).digest('base64url');

// keys: "id1:secret1,id2:secret2" (several during a rotation; the first one signs)
const parseKeys = s => Object.fromEntries(String(s || '').split(',').map(x => x.trim()).filter(Boolean).map(x => { const i = x.indexOf(':'); return [x.slice(0, i), x.slice(i + 1)]; }).filter(([k, v]) => k && v));

function signer({ side, version, keys }) {
  const [id, secret] = Object.entries(keys)[0] || [];
  if (!id) return null;
  return ({ method, path, raw, now = Date.now() }) => {
    const ts = String(Math.floor(now / 1000)), nonce = crypto.randomBytes(16).toString('base64url');
    return { [`x-${side}-key-id`]: id, [`x-${side}-timestamp`]: ts, [`x-${side}-nonce`]: nonce, [`x-${side}-signature`]: mac(secret, base({ version, method, path, ts, nonce, raw })) };
  };
}

// verify(headers, method, path, raw) -> { ok, keyId } or { ok: false, error }. Nonces are remembered for the window.
function verifier({ side, version, keys, now = Date.now }) {
  if (!Object.keys(keys).length) return null;
  const seen = new Map();
  return (headers, method, path, raw) => {
    const h = k => headers[`x-${side}-${k}`];
    const keyId = h('key-id'), ts = h('timestamp'), nonce = h('nonce'), sig = h('signature'), t = now() / 1000;
    for (const [n, x] of seen) if (x < t - WINDOW_S) seen.delete(n);
    if (!keyId || !ts || !nonce || !sig) return { ok: false, error: 'missing signature headers' };
    const secret = keys[keyId];
    if (!secret) return { ok: false, error: 'unknown key id' };
    if (!/^\d{1,12}$/.test(ts) || Math.abs(t - +ts) > WINDOW_S) return { ok: false, error: 'timestamp outside the window' };
    if (!/^[\w-]{16,128}$/.test(nonce)) return { ok: false, error: 'bad nonce' };
    const want = Buffer.from(mac(secret, base({ version, method, path, ts, nonce, raw }))), got = Buffer.from(String(sig));
    if (want.length !== got.length || !crypto.timingSafeEqual(want, got)) return { ok: false, error: 'bad signature' };
    if (seen.has(keyId + ':' + nonce)) return { ok: false, error: 'replayed nonce' };
    seen.set(keyId + ':' + nonce, +ts);
    return { ok: true, keyId };
  };
}

// Moment's integration signature (external agreements, "moment-integration-hmac-v1"): the key id is also signed, between
// the path and the timestamp, and the headers are X-Moment-Integration-Key-Id / -Timestamp / -Nonce / -Signature.
const INTEGRATION_V1 = 'moment-integration-hmac-v1';
const integrationBase = ({ method, path, keyId, ts, nonce, raw }) => [INTEGRATION_V1, method.toUpperCase(), path, keyId, ts, nonce, bodyHash(raw)].join('\n');
const IH = 'x-moment-integration-';
function integrationSigner(keys) {
  const [id, secret] = Object.entries(keys)[0] || [];
  if (!id) return null;
  return ({ method, path, raw, now = Date.now() }) => {
    const ts = String(Math.floor(now / 1000)), nonce = crypto.randomBytes(24).toString('base64url');
    return { [IH + 'key-id']: id, [IH + 'timestamp']: ts, [IH + 'nonce']: nonce, [IH + 'signature']: mac(secret, integrationBase({ method, path, keyId: id, ts, nonce, raw })) };
  };
}
// the receiving side (Moment; the mock uses it): same checks as verifier()
function integrationVerifier(keys, { now = Date.now } = {}) {
  const seen = new Map();
  return (headers, method, path, raw) => {
    const h = k => headers[IH + k];
    const keyId = h('key-id'), ts = h('timestamp'), nonce = h('nonce'), sig = h('signature'), t = now() / 1000;
    for (const [n, x] of seen) if (x < t - WINDOW_S) seen.delete(n);
    if (!keyId || !ts || !nonce || !sig) return { ok: false, error: 'missing signature headers' };
    const secret = keys[keyId];
    if (!secret) return { ok: false, error: 'unknown key id' };
    if (!/^\d{1,12}$/.test(ts) || Math.abs(t - +ts) > WINDOW_S) return { ok: false, error: 'timestamp outside the window' };
    if (!/^[\w-]{16,128}$/.test(nonce)) return { ok: false, error: 'bad nonce' };
    const want = Buffer.from(mac(secret, integrationBase({ method, path, keyId, ts, nonce, raw }))), got = Buffer.from(String(sig));
    if (want.length !== got.length || !crypto.timingSafeEqual(want, got)) return { ok: false, error: 'bad signature' };
    if (seen.has(keyId + ':' + nonce)) return { ok: false, error: 'replayed nonce' };
    seen.set(keyId + ':' + nonce, +ts);
    return { ok: true, keyId };
  };
}

module.exports = { signer, verifier, integrationSigner, integrationVerifier, integrationBase, INTEGRATION_V1, parseKeys, bodyHash, WINDOW_S };
